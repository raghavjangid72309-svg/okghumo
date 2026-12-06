// Unofficial WhatsApp bot: links to a WhatsApp number by QR code (like WhatsApp Web)
// and answers incoming 1:1 text messages with the AI. Against WhatsApp's terms:
// use a spare number, it can get banned.
//
// Optional env: WA_ALLOW=919876543210,919812345678  -> only reply to these numbers.
import { makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion } from "@whiskeysockets/baileys";
import QRCode from "qrcode";
import pino from "pino";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const IMG_DIR = fileURLToPath(new URL("../public/img/", import.meta.url));
const PUBLIC_DIR = fileURLToPath(new URL("../public/", import.meta.url));
const readSafe = (dir, p) => { if (!p || p.includes("..")) return null; try { return readFileSync(dir + p); } catch { return null; } };
// Replies come from the main server's brain (same memory, tickets and booking rules as the website).
// [::1] (not "localhost"): other tools (e.g. Docker/Colima port forwards) can grab 127.0.0.1:3000.
const API = process.env.API_URL || `http://[::1]:${process.env.PORT || 3000}`;
const KEY = process.env.INTERNAL_KEY;
const toPhone = (jid) => (jid.endsWith("@s.whatsapp.net") ? jid.split("@")[0] : `wa:${jid}`);
const toJid = (phone) => (phone.startsWith("wa:") ? phone.slice(3) : `${phone}@s.whatsapp.net`);
let currentSock = null;
// WhatsApp often hides the number behind a LID (…@lid). The real number usually comes along in remoteJidAlt.
const bareJid = (jid) => (jid || "").replace(/:\d+@/, "@"); // drop the device part (…:12@s.whatsapp.net)
const realPhone = (key) => {
  const alt = bareJid(key.remoteJidAlt || key.senderPn || "");
  return alt.endsWith("@s.whatsapp.net") ? toPhone(alt) : toPhone(key.remoteJid);
};
// For a LID with no number attached, ask Baileys' own LID→number map.
async function phoneForJid(jid, hint) {
  const pn = bareJid(hint || "");
  if (pn.endsWith("@s.whatsapp.net")) return toPhone(pn);
  if (jid.endsWith("@lid")) {
    const found = bareJid(await currentSock?.signalRepository?.lidMapping?.getPNForLID(jid).catch(() => null));
    if (found?.endsWith("@s.whatsapp.net")) return toPhone(found);
  }
  return toPhone(bareJid(jid));
}

const AUTH_DIR = "wa-auth"; // login session is saved here; delete it to log out
const QR_FILE = "whatsapp-qr.png";
const allow = (process.env.WA_ALLOW || "").split(",").map((s) => s.trim()).filter(Boolean);
const queues = new Map();
const answeredCalls = new Map(); // call id -> when it was answered
const handledCalls = new Set();
const lastMissedMsg = new Map(); // caller -> time of the last missed-call message
const sentByBot = new Set(); // ids of messages the bot sent, so it never answers itself

// Live QR page at http://localhost:3001 - always shows the current code.
import http from "node:http";
let latestQr = null;
let linked = false;
http
  .createServer(async (_req, res) => {
    const body = linked
      ? `<h2>✅ WhatsApp linked. Bot is live!</h2>`
      : latestQr
        ? `<h2>Scan with WhatsApp → Linked devices → Link a device</h2><img src="${await QRCode.toDataURL(latestQr, { width: 360, margin: 2 })}">`
        : `<h2>Waiting for QR code…</h2>`;
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!DOCTYPE html><html><head><meta http-equiv="refresh" content="3"><title>WhatsApp QR</title></head>
<body style="font-family:system-ui;text-align:center;padding:24px">${body}<p style="color:#888">Refreshes every 3 seconds</p></body></html>`);
  })
  .listen(Number(process.env.QR_PORT || 3001), process.env.QR_HOST || undefined, () => console.log(`🌐 Live QR page: http://localhost:${process.env.QR_PORT || 3001}`));

async function start() {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const { version } = await fetchLatestBaileysVersion();
  // Shorter keep-alive and longer timeouts: fewer "Connection closed (408)" drops on a shaky connection.
  const sock = makeWASocket({ version, auth: state, logger: pino({ level: "silent" }), keepAliveIntervalMs: 15000, connectTimeoutMs: 60000, defaultQueryTimeoutMs: 60000 });
  currentSock = sock;

  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("connection.update", async ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      latestQr = qr;
      await QRCode.toFile(QR_FILE, qr, { width: 400, margin: 2 });
      console.log(`📷 New QR code saved to ${QR_FILE} - scan it in WhatsApp > Linked devices`);
    }
    if (connection === "open") { linked = true; setTimeout(reportStatus, 500); }
    if (connection === "open") console.log("✅ Connected to WhatsApp. Bot is live!");
    if (connection === "close") {
      linked = false;
      reportStatus();
      const code = lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        console.log("❌ Logged out. Delete the wa-auth folder and restart to scan again.");
        process.exit(1);
      }
      console.log(`Connection closed (${code}), reconnecting...`);
      start();
    }
  });

  // Missed WhatsApp calls -> the server sends the missed-call follow-up (booking-aware) on WhatsApp.
  sock.ws.on("CB:call", () => console.log("📞 (raw call signal received)"));
  sock.ev.on("call", async (calls) => {
    for (const c of calls) {
      if (c.isGroup) continue;
      console.log(`📞 call ${c.id} from ${c.from}: ${c.status}`);
      if (c.status === "accept") { answeredCalls.set(c.id, Date.now()); continue; }
      // Declining on the phone reaches us as "accept" + "terminate" in the same second: that's a missed call too.
      // A call counts as answered only if it lasted more than 5 seconds after "accept".
      const talked = answeredCalls.has(c.id) && Date.now() - answeredCalls.get(c.id) > 5000;
      const missed = c.status === "timeout" || c.status === "reject" || (c.status === "terminate" && !talked);
      if (!missed || handledCalls.has(c.id)) continue;
      handledCalls.add(c.id);
      const caller = await phoneForJid(c.from, c.callerPn); // real number, not the WhatsApp LID
      if (allow.length && !allow.includes(caller.replace(/^wa:/, "").split("@")[0])) continue;
      if (Date.now() - (lastMissedMsg.get(caller) || 0) < 2 * 60 * 1000) { console.log(`📵 Missed call from ${caller}: already messaged in the last 2 min`); continue; }
      lastMissedMsg.set(caller, Date.now());
      try {
        const res = await fetch(`${API}/api/internal/missed-call`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-internal-key": KEY },
          body: JSON.stringify({ phone: caller }),
        });
        console.log(res.ok ? `📵 Missed call from ${caller}: follow-up queued` : `Missed-call error ${res.status}`);
        await deliverOutbox();
      } catch (err) {
        console.error("Missed-call error:", err.message);
      }
    }
  });

  // Delivery receipts for the bot's own messages, so we can see if a reply reached the phone.
  sock.ev.on("messages.update", (updates) => {
    for (const { key, update } of updates) {
      if (!key?.fromMe || !sentByBot.has(key.id) || update?.status == null) continue;
      const st = { 2: "sent to WhatsApp", 3: "delivered to phone", 4: "read" }[update.status];
      if (st) console.log(`   ✓ ${String(key.remoteJid).split("@")[0].replace(/\d(?=\d{2})/g, "x")}: ${st}`);
    }
  });
  sock.ev.on("messages.upsert", ({ messages, type }) => {
    for (const m of messages) {
      const jid = m.key.remoteJid || "";
      if (type !== "notify") continue;
      if (sentByBot.has(m.key.id)) continue; // our own replies
      // Messages you type yourself are ignored, except in your "Message yourself" chat (handy for testing).
      const own = [sock.user?.id, sock.user?.lid].filter(Boolean).map((j) => j.split(":")[0].split("@")[0]);
      if (m.key.fromMe && !own.includes(jid.split("@")[0])) continue;
      // Bot replies always quote the question; skip those in the self chat in case the id isn't recorded yet.
      if (m.key.fromMe && m.message?.extendedTextMessage?.contextInfo?.quotedMessage) continue;
      if (!jid.endsWith("@s.whatsapp.net") && !jid.endsWith("@lid")) continue; // 1:1 chats only
      const number = realPhone(m.key).replace(/^wa:/, "").split("@")[0];
      if (allow.length && !allow.includes(number)) continue;

      const text = (m.message?.conversation || m.message?.extendedTextMessage?.text || "").trim();
      if (!text) continue;

      const prev = queues.get(jid) || Promise.resolve();
      const next = prev
        .then(() => handle(sock, jid, m, text))
        .catch((err) => console.error(`Error replying to ${number}:`, err.message));
      queues.set(jid, next);
    }
  });
}

async function handle(sock, jid, m, text) {
  console.log(`📩 ${jid}: ${text}`);
  await sock.sendPresenceUpdate("composing", jid).catch(() => {});
  // The server stores the reply in this customer's chat and queues it in the outbox; deliverOutbox() sends it.
  const res = await fetch(`${API}/api/internal/incoming`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-internal-key": KEY },
    body: JSON.stringify({ phone: await phoneForJid(m.key.remoteJid, m.key.remoteJidAlt || m.key.senderPn), text, name: m.pushName || null }),
  });
  if (!res.ok) throw new Error(`server ${res.status}: ${await res.text()}`);
  await deliverOutbox();
}

// Sends everything the server wants delivered on WhatsApp: bot replies, missed-call follow-ups,
// slot-cancellation notices and team replies from the operator screen.
let delivering = false;
async function deliverOutbox() {
  if (delivering || !currentSock?.user) return;
  delivering = true;
  try {
    const res = await fetch(`${API}/api/internal/outbox`, { headers: { "x-internal-key": KEY } });
    if (!res.ok) return;
    for (const item of await res.json()) {
      let jid = toJid(item.phone);
      let sent;
      // Phone-line callers may not have WhatsApp: say so in the log instead of failing silently.
      // onWhatsApp() leaves numbers without WhatsApp out of its list, so an empty list means "not on WhatsApp".
      if (jid.endsWith("@s.whatsapp.net")) {
        const found = await currentSock.onWhatsApp(jid).catch(() => null);
        if (Array.isArray(found) && !found.some((r) => r?.exists)) console.log(`⚠️ ${item.phone} does not look like a WhatsApp number, trying anyway`);
        // Newer WhatsApp accounts are reached through their LID; send there when we know it.
        const lid = await currentSock.signalRepository?.lidMapping?.getLIDForPN?.(jid).catch(() => null);
        if (lid) jid = bareJid(lid);
      }
      try {
      // Photo card: the reply rides along as the caption. Very long replies go as a separate text.
      const photo = item.image && !item.image.includes("..") ? (() => { try { return readFileSync(IMG_DIR + item.image); } catch { return null; } })() : null;
      // .mp4 files are short silent loops: WhatsApp plays them like a GIF.
      const media = photo && (/\.mp4$/.test(item.image) ? { video: photo, gifPlayback: true } : { image: photo });
      if (media && item.text.length <= 900) sent = await currentSock.sendMessage(jid, { ...media, caption: item.text });
      else {
        if (media) { const p = await currentSock.sendMessage(jid, media); if (p?.key?.id) sentByBot.add(p.key.id); }
        sent = await currentSock.sendMessage(jid, { text: item.text });
      }
      if (sent?.key?.id) sentByBot.add(sent.key.id);
      // Extras after the text: a sticker and/or a voice note.
      const sticker = readSafe(IMG_DIR, item.sticker);
      if (sticker) { const s = await currentSock.sendMessage(jid, { sticker }); if (s?.key?.id) sentByBot.add(s.key.id); }
      const voice = readSafe(PUBLIC_DIR, item.voice);
      if (voice) { const v = await currentSock.sendMessage(jid, { audio: voice, ptt: true, mimetype: "audio/ogg; codecs=opus" }); if (v?.key?.id) sentByBot.add(v.key.id); }
      console.log(`🤖 -> ${item.phone}${jid.endsWith("@lid") ? " (via LID)" : ""}: ${item.text.slice(0, 80)}${item.text.length > 80 ? "…" : ""}`);
      } catch (err) {
        console.error(`❌ Could not send to ${item.phone}: ${err.message}`);
      }
    }
  } catch (err) {
    console.error("Outbox error:", err.message);
  } finally {
    delivering = false;
  }
}
setInterval(deliverOutbox, 2000);

// Tell the server which number the bot runs on, so the website can show "Chat on WhatsApp".
async function reportStatus() {
  const number = linked && currentSock?.user?.id ? currentSock.user.id.split(":")[0].split("@")[0] : null;
  await fetch(`${API}/api/internal/whatsapp-status`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-internal-key": KEY },
    body: JSON.stringify({ linked: !!number, number }),
  }).catch(() => {});
}
setInterval(reportStatus, 10000);

start();
