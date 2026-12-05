// RushDesk server: customer chat (web / WhatsApp / Meta), operator screen and APIs.
import express from "express";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import QRCode from "qrcode";
import * as S from "./store.js";
import { handleIncoming, missedCall, cancelSlot, sendToCustomer, fmtSlot, photoFor } from "./brain.js";
import { markReadAndTyping, isValidSignature } from "./whatsapp.js";

S.load();
const app = express();
app.use(express.json({ verify: (req, _res, buf) => (req.rawBody = buf) }));
app.use(express.urlencoded({ extended: false }));
app.use(express.static(fileURLToPath(new URL("../public", import.meta.url))));

const safeEq = (a, b) => {
  const x = Buffer.from(String(a || "")), y = Buffer.from(String(b || ""));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
const needKey = (envName, header) => (req, res, next) =>
  process.env[envName] && safeEq(req.get(header), process.env[envName]) ? next() : res.status(401).json({ error: "unauthorised" });
const operatorOnly = needKey("OPERATOR_KEY", "x-operator-key");
const internalOnly = needKey("INTERNAL_KEY", "x-internal-key");
const wrap = (fn) => async (req, res) => {
  try {
    res.json(await fn(req, res));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

// WhatsApp QR page on the public site (for cloud hosting). Needs the operator passcode:
// whoever scans this QR takes over the bot. The passcode is typed into a box and kept in a cookie.
// Forgiving about copy-paste: spaces, quotes or the whole "OPERATOR_KEY=..." line.
const cleanKey = (v) => String(v || "").trim().replace(/^OPERATOR_KEY\s*=\s*/i, "").replace(/^["']|["']$/g, "").trim();
const qrKeyOk = (v) => !!process.env.OPERATOR_KEY && safeEq(cleanKey(v), cleanKey(process.env.OPERATOR_KEY));
const qrCookie = (req) => (req.get("cookie") || "").match(/(?:^|;\s*)qrkey=([^;]+)/)?.[1];
app.post("/whatsapp-qr", (req, res) => {
  const key = cleanKey(req.body?.key);
  if (!qrKeyOk(key)) return res.redirect(303, "/whatsapp-qr?wrong=1");
  res.setHeader("Set-Cookie", `qrkey=${encodeURIComponent(key)}; HttpOnly; Secure; SameSite=Strict; Path=/whatsapp-qr; Max-Age=3600`);
  res.redirect(303, "/whatsapp-qr");
});
app.get("/whatsapp-qr", async (req, res) => {
  const key = req.query.key || decodeURIComponent(qrCookie(req) || "");
  if (!qrKeyOk(key)) {
    return res.status(401).type("html").send(`<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>WhatsApp QR</title></head>
<body style="font-family:system-ui;text-align:center;padding:40px 16px">
<h2>Connect WhatsApp</h2><p>Enter the operator passcode to see the QR code.</p>
${req.query.wrong ? '<p style="color:#c00">Wrong passcode, try again.</p>' : ""}
<form method="post" action="/whatsapp-qr"><input name="key" type="text" placeholder="Operator passcode" autofocus style="padding:10px;font-size:16px;width:260px">
<button style="padding:10px 16px;font-size:16px">Show QR</button></form></body></html>`);
  }
  try {
    const page = await (await fetch(`http://127.0.0.1:${process.env.QR_PORT || 3001}/`)).text();
    res.type("html").send(page);
  } catch {
    res.status(503).type("html").send(`<meta http-equiv="refresh" content="3"><p style="font-family:system-ui;text-align:center;padding:40px">WhatsApp bot is starting, this page refreshes on its own…</p>`);
  }
});

// ---------------- customer side ----------------
app.post("/api/chat", wrap(async (req) => {
  const phone = S.normPhone(req.body?.phone);
  const text = String(req.body?.message || "").trim().slice(0, 2000);
  if (!/^\d{11,13}$/.test(phone)) throw new Error("Enter a 10-digit phone number");
  if (!text) throw new Error("Message is empty");
  return handleIncoming({ phone, channel: "web", text });
}));

app.get("/api/chat/history", wrap(async (req) => {
  const phone = S.normPhone(req.query.phone);
  const c = S.getCustomer(phone, false);
  return {
    phone,
    known: !!c,
    name: c?.name || null,
    messages: S.historyFor(phone, 100).map(({ id, from, text, at, image }) => ({ id, from, text, at, image: image || null })),
  };
}));

app.get("/api/public/operator", (_req, res) =>
  res.json({ name: S.operator.name, city: S.operator.city, day: S.operator.day }),
);

// ---------------- WhatsApp (QR bot process) ----------------
let wa = { linked: false, number: null, at: 0 };
app.post("/api/internal/whatsapp-status", internalOnly, (req, res) => {
  const n = String(req.body?.number || "").replace(/\D/g, "");
  wa = { linked: !!req.body?.linked && !!n, number: n || null, at: Date.now() };
  res.json({ ok: true });
});
const waLive = () => wa.linked && Date.now() - wa.at < 30000;
app.get("/api/public/whatsapp", (_req, res) =>
  res.json({ live: waLive(), number: waLive() ? wa.number : null }),
);
app.get("/api/public/whatsapp-qr.svg", async (req, res) => {
  if (!waLive()) return res.status(503).send("WhatsApp bot offline");
  const text = String(req.query.text || "Hi").slice(0, 300);
  const svg = await QRCode.toString(`https://wa.me/${wa.number}?text=${encodeURIComponent(text)}`, { type: "svg", margin: 1, color: { dark: "#13231b", light: "#ffffff" } });
  res.type("image/svg+xml").set("Cache-Control", "no-store").send(svg);
});

app.post("/api/internal/incoming", internalOnly, wrap(async (req) => {
  const { phone, text, name } = req.body || {};
  if (!phone || !text) throw new Error("phone and text required");
  return handleIncoming({ phone: S.normPhone(phone), channel: "whatsapp", text: String(text).slice(0, 2000), name });
}));

app.post("/api/internal/missed-call", internalOnly, wrap(async (req) => {
  if (!req.body?.phone) throw new Error("phone required");
  return missedCall(S.normPhone(req.body.phone), "whatsapp");
}));

app.get("/api/internal/outbox", internalOnly, (_req, res) => {
  const db = S.getDb();
  const items = db.outbox.filter((o) => o.channel === "whatsapp");
  db.outbox = db.outbox.filter((o) => o.channel !== "whatsapp");
  if (items.length) S.save();
  res.json(items);
});

// ---------------- Missed calls on a normal phone line ----------------
// An Android automation app (e.g. MacroDroid) on the operator's phone calls this when a call is missed.
// Secret via header "x-hook-key" or ?key=. Number via JSON/form field phone or number, or ?phone=.
const lastHook = new Map(); // phone -> when we last sent a missed-call message
const pendingRing = new Map(); // phone -> timer waiting to see if the call gets answered
const RING_WAIT_MS = Number(process.env.RING_WAIT_SECONDS || 20) * 1000;

function sendMissedCall(phone, why) {
  clearTimeout(pendingRing.get(phone));
  pendingRing.delete(phone);
  if (Date.now() - (lastHook.get(phone) || 0) < 2 * 60 * 1000) {
    console.log(`📵 Phone-line missed call from ${phone}: skipped, already messaged in the last 2 min`);
    return { ok: true, skipped: "already messaged in the last 2 min" };
  }
  lastHook.set(phone, Date.now());
  const { text } = missedCall(phone, "whatsapp");
  console.log(`📵 Phone-line missed call from ${phone} (${why}): WhatsApp follow-up queued`);
  return { ok: true, phone, sent: text.slice(0, 60) + "…" };
}

// event=ring      -> phone started ringing: message after RING_WAIT_MS unless answered first
// event=answered  -> call was picked up: cancel
// event=missed    -> (default) phone says the call was missed / cut: message now
app.all("/api/hooks/missed-call", wrap(async (req, res) => {
  console.log(`📞 Missed-call hook hit: ${req.method} ${req.originalUrl.replace(/key=[^&]*/, "key=***")}`);
  const key = req.get("x-hook-key") || req.query.key;
  if (!process.env.MISSED_CALL_KEY || !safeEq(key, process.env.MISSED_CALL_KEY)) {
    res.status(401);
    return { error: "unauthorised" };
  }
  const raw = req.body?.phone || req.body?.number || req.query.phone || req.query.number || "";
  const phone = S.normPhone(raw);
  if (!/^\d{11,13}$/.test(phone)) throw new Error(`Not a phone number: "${String(raw).slice(0, 30)}" (private/unknown caller?)`);
  const event = String(req.body?.event || req.query.event || "missed").toLowerCase();

  if (event === "answered") {
    const had = pendingRing.has(phone);
    clearTimeout(pendingRing.get(phone));
    pendingRing.delete(phone);
    return { ok: true, phone, cancelled: had };
  }
  if (event === "ring") {
    clearTimeout(pendingRing.get(phone));
    pendingRing.set(phone, setTimeout(() => {
      try { sendMissedCall(phone, `not answered in ${RING_WAIT_MS / 1000}s`); } catch (e) { console.error("Missed-call error:", e.message); }
    }, RING_WAIT_MS));
    return { ok: true, phone, waiting: RING_WAIT_MS / 1000 };
  }
  return sendMissedCall(phone, "phone reported missed");
}));

// ---------------- Meta WhatsApp Cloud API webhook ----------------
app.get("/webhook", (req, res) => {
  const { "hub.mode": mode, "hub.verify_token": token, "hub.challenge": challenge } = req.query;
  if (mode === "subscribe" && token === process.env.WHATSAPP_VERIFY_TOKEN) return res.status(200).send(challenge);
  res.sendStatus(403);
});
const seen = new Set();
app.post("/webhook", (req, res) => {
  if (!isValidSignature(req.rawBody, req.get("x-hub-signature-256"))) return res.sendStatus(401);
  res.sendStatus(200);
  for (const entry of req.body?.entry ?? [])
    for (const change of entry.changes ?? []) {
      for (const st of change.value?.statuses ?? []) {
        const err = st.errors?.[0];
        if (err) console.log(`📬 ${st.recipient_id}: ${st.status} (error ${err.code}: ${err.title})`);
      }
      for (const msg of change.value?.messages ?? []) {
        if (seen.has(msg.id) || msg.type !== "text") continue;
        seen.add(msg.id);
        markReadAndTyping(msg.id);
        const name = change.value?.contacts?.[0]?.profile?.name;
        handleIncoming({ phone: msg.from, channel: "meta", text: msg.text.body, name }).catch((e) => console.error(e));
      }
    }
});

// ---------------- operator screen ----------------
app.get("/api/operator/state", operatorOnly, (_req, res) => {
  const db = S.getDb();
  const A = S.operator.activities;
  const dayStart = new Date().setHours(0, 0, 0, 0);
  const customers = Object.values(db.customers);
  const lastMsg = {};
  for (const m of db.messages) lastMsg[m.phone] = m;
  res.json({
    operator: { name: S.operator.name, city: S.operator.city, day: S.operator.day, staff: S.operator.staff },
    activities: Object.fromEntries(Object.entries(A).map(([id, a]) => [id, { name: a.name, price: a.price }])),
    availability: S.availability(),
    stats: {
      enquiries: new Set(db.messages.filter((m) => m.from === "customer" && m.at >= dayStart).map((m) => m.phone)).size,
      messages: db.messages.filter((m) => m.at >= dayStart).length,
      openTickets: db.tickets.filter((t) => t.status !== "resolved").length,
      urgentTickets: db.tickets.filter((t) => t.status !== "resolved" && t.urgent).length,
      holds: db.bookings.filter((b) => b.status === "hold").length,
      needsReschedule: db.bookings.filter((b) => ["needs_reschedule", "refund_requested", "cancel_requested"].includes(b.status)).length,
      missedCalls: db.missedCalls.length,
      faqPending: db.faqSuggestions.filter((s) => s.status === "pending").length,
    },
    tickets: [...db.tickets].reverse(),
    bookings: db.bookings.map((b) => ({ ...b, name: db.customers[b.phone]?.name || null, activityName: A[b.activity]?.name, slotLabel: fmtSlot(b.slot) })).reverse(),
    faqSuggestions: [...db.faqSuggestions].sort((a, b) => b.count - a.count),
    faq: db.faq,
    missedCalls: [...db.missedCalls].reverse(),
    conversations: customers
      .filter((c) => lastMsg[c.phone])
      .map((c) => ({ phone: c.phone, name: c.name, registered: c.registered, channel: c.channel, memory: c.memory, last: lastMsg[c.phone] }))
      .sort((a, b) => b.last.at - a.last.at),
    events: db.events.slice(-80).reverse(),
  });
});

app.get("/api/operator/conversation", operatorOnly, wrap(async (req) => {
  const phone = S.normPhone(req.query.phone);
  return { customer: S.getCustomer(phone, false), messages: S.historyFor(phone, 200) };
}));

app.post("/api/operator/customers/demo-profile", operatorOnly, wrap(async (req) => {
  const phone = S.normPhone(req.body?.phone);
  const c = S.getCustomer(phone, false);
  if (!c) throw new Error("Customer not found");
  const first = (c.name || "Guest").split(" ")[0];
  c.registered = true;
  c.profile = {
    source: "Bucketlistt customer directory (demo)",
    city: "Jaipur", memberSince: "2025-02", tier: "Gold", walletPoints: 1250, preferredLanguage: "Hinglish",
    pastTrips: [
      { date: "2025-03-16", activity: "Rafting 16 km", operator: "Ganga Rapids", people: 5, rating: 5, review: "Guide was super fun" },
      { date: "2025-11-08", activity: "Bungee 83 m", operator: "Ganga Rapids", people: 1, rating: 4 },
    ],
    preferences: "Travels with a friends group; likes morning slots",
    notes: `Demo profile linked by the operator for ${first}`,
  };
  S.logEvent("demo_profile", `${c.name || phone} linked to a demo Bucketlistt profile`, phone);
  S.save();
  return c;
}));

app.post("/api/operator/missed-call", operatorOnly, wrap(async (req) => {
  const phone = S.normPhone(req.body?.phone);
  if (!/^\d{11,13}$/.test(phone)) throw new Error("Enter a 10-digit phone number");
  return missedCall(phone, req.body?.channel === "whatsapp" ? "whatsapp" : "web");
}));

app.post("/api/operator/slots/cancel", operatorOnly, wrap(async (req) => cancelSlot(req.body?.activity, req.body?.slot, req.body?.reason || "high river level")));

app.post("/api/operator/slots/restore", operatorOnly, wrap(async (req) => {
  const db = S.getDb();
  db.cancelledSlots = db.cancelledSlots.filter((k) => k !== `${req.body?.activity}@${req.body?.slot}`);
  S.logEvent("slot_restored", `${S.operator.activities[req.body?.activity]?.name} ${fmtSlot(req.body?.slot)} reopened`);
  S.save();
  return { ok: true };
}));

app.post("/api/operator/bookings/:id/:action", operatorOnly, wrap(async (req) => {
  const db = S.getDb();
  const b = db.bookings.find((x) => x.id === req.params.id);
  if (!b) throw new Error("Booking not found");
  const a = S.operator.activities[b.activity];
  const first = db.customers[b.phone]?.name?.split(" ")[0] || "there";
  if (req.params.action === "confirm") {
    b.status = "confirmed";
    sendToCustomer(b.phone, `✅ Confirmed, ${first}! *${a.name}* at *${fmtSlot(b.slot)}* for ${b.people} (${b.id}).\nPayment link for the 20% advance: (demo, no real payment)\nPlease reach the Shivpuri rafting point 30 min early. See you there! 🌊`, "team", { image: photoFor(b.activity, b.id) });
  } else if (req.params.action === "reject") {
    b.status = "rejected";
    sendToCustomer(b.phone, `Sorry ${first}, we couldn't confirm ${b.id} (${a.name}, ${fmtSlot(b.slot)}). ${req.body?.reason || "Our team will call you with other options."}`, "team");
  } else if (req.params.action === "refunded") {
    b.status = "refunded";
    sendToCustomer(b.phone, `Your refund for ${b.id} has been started (demo). It reaches your original payment method in 5–7 working days.`, "team");
  } else throw new Error("Unknown action");
  S.logEvent("booking_" + req.params.action, `${b.id} ${req.params.action} by team`, b.phone);
  S.save();
  return b;
}));

app.post("/api/operator/tickets/:id", operatorOnly, wrap(async (req) => {
  const t = S.getDb().tickets.find((x) => x.id === req.params.id);
  if (!t) throw new Error("Ticket not found");
  const { assignee, status, reply } = req.body || {};
  if (assignee !== undefined) t.assignee = assignee || null;
  if (status) t.status = status;
  if (reply) {
    sendToCustomer(t.phone, String(reply).slice(0, 2000), "team");
    t.notes.push({ at: Date.now(), by: t.assignee || "Team", text: reply });
    if (t.status === "open") t.status = "in_progress";
  }
  t.updatedAt = Date.now();
  S.logEvent("ticket_update", `${t.id} → ${t.status}${t.assignee ? ` (${t.assignee})` : ""}`, t.phone);
  S.save();
  return t;
}));

app.post("/api/operator/faq-suggestions/:id", operatorOnly, wrap(async (req) => {
  const db = S.getDb();
  const s = db.faqSuggestions.find((x) => x.id === req.params.id);
  if (!s) throw new Error("Not found");
  if (req.body?.action === "approve") {
    const q = String(req.body.question || s.question).trim();
    const a = String(req.body.answer || "").trim();
    if (!a) throw new Error("Write an answer before approving");
    db.faq.push({ id: S.nextId("faq", "F"), q, a, addedAt: Date.now(), source: "approved by owner" });
    s.status = "approved";
    s.answer = a;
    // Close the loop: everyone who asked gets the approved answer, and their open tickets are resolved.
    let told = 0;
    for (const phone of s.phones || []) {
      const open = db.tickets.filter((t) => t.phone === phone && t.reason === "unanswered_question" && t.status !== "resolved");
      sendToCustomer(phone, `Update on your question 🙏\n*${q}*\n${a}`, "team");
      for (const t of open) {
        t.status = "resolved";
        t.notes.push({ at: Date.now(), by: "FAQ", text: "Answered by approved FAQ" });
        t.updatedAt = Date.now();
      }
      told++;
    }
    s.notified = told;
    S.logEvent("faq_approved", `New FAQ: ${q}${told ? ` · answer sent to ${told} waiting customer${told > 1 ? "s" : ""}` : ""}`);
  } else if (req.body?.action === "reject") {
    s.status = "rejected";
  } else throw new Error("Unknown action");
  S.save();
  return s;
}));

app.delete("/api/operator/faq/:id", operatorOnly, wrap(async (req) => {
  const db = S.getDb();
  db.faq = db.faq.filter((f) => f.id !== req.params.id);
  S.save();
  return { ok: true };
}));

app.post("/api/operator/reset", operatorOnly, wrap(async () => {
  S.resetDemo();
  return { ok: true };
}));

// Privacy policy (needed for Meta).
app.get("/privacy", (_req, res) =>
  res.type("html").send(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Privacy Policy</title>
<meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="font-family:system-ui,sans-serif;max-width:640px;margin:40px auto;padding:0 16px;line-height:1.6">
<h1>Privacy Policy</h1>
<p>This is a hackathon concept demo for a made-up operator. When you chat with the assistant we store your phone number, your messages and booking details so the assistant can remember your conversation and our team can follow up.</p>
<p>Message text is sent to Google Gemini to write replies. We don't sell or share your data. Use made-up numbers only in this demo.</p>
</body></html>`),
);

const port = Number(process.env.PORT || 3000);
app.listen(port, () => console.log(`Listening on http://localhost:${port} · operator screen: /operator.html`));
