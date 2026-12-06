const pptxgen = require("pptxgenjs");
const { applyTheme } = require("/Users/raghavjangid/Library/Application Support/Claude/local-agent-mode-sessions/skills-plugin/a2987158-d0f3-4c51-ab7a-282de66330a6/66806005-64a0-456f-bd05-69f64cef807e/skills/pptx/scripts/apply_theme.js");

const OUT = process.argv[2];
const THEME = {
  name: "RushDesk",
  headFontFace: "Cambria",
  bodyFontFace: "Calibri",
  colors: {
    dk1: "13231B", lt1: "FFFFFF", dk2: "0F5C3C", lt2: "EEF5F0",
    accent1: "0F5C3C", accent2: "1FA463", accent3: "E8692E", accent4: "4A5A51",
    accent5: "D8E8DD", accent6: "FCE6DA", hlink: "0F5C3C", folHlink: "4A5A51",
  },
};

const pres = new pptxgen();
pres.layout = "LAYOUT_16x9"; // 10 x 5.625
pres.title = "RushDesk deck V1";
pres.author = "Team RushDesk";
pres.theme = { headFontFace: THEME.headFontFace, bodyFontFace: THEME.bodyFontFace };
const C = pres.SchemeColor;

pres.defineSlideMaster({
  title: "CONTENT",
  background: { color: "FFFFFF" },
  objects: [
    { placeholder: { options: { name: "kicker", type: "body", x: 0.5, y: 0.28, w: 9, h: 0.3, fontSize: 11, bold: true, color: C.accent2, charSpacing: 2, margin: 0 }, text: "" } },
    { placeholder: { options: { name: "title", type: "title", x: 0.5, y: 0.55, w: 9, h: 0.75, fontSize: 30, bold: true, color: C.text1, fontFace: "Cambria", margin: 0, valign: "top", align: "left" }, text: "" } },
    { text: { text: "RushDesk · concept demo for The Next Bet × Bucketlistt · made-up operator and data", options: { x: 0.5, y: 5.22, w: 7.6, h: 0.25, fontSize: 9, color: C.accent4, margin: 0 } } },
  ],
  slideNumber: { x: 9.1, y: 5.22, w: 0.4, h: 0.25, fontSize: 9, color: "4A5A51", align: "right" },
});

let n = 0;
const nm = (p) => `${p}-${++n}`;
function card(slide, x, y, w, h, fill) {
  slide.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y, w, h, rectRadius: 0.12, fill: { color: fill }, line: { color: fill }, objectName: nm("card") });
}
function fill(slide, x, y, w, h, prompt) {
  slide.addShape(pres.shapes.ROUNDED_RECTANGLE, {
    x, y, w, h, rectRadius: 0.12, fill: { color: "FCE6DA" }, line: { color: "E8692E", width: 1.5, dashType: "dash" }, objectName: nm("fill-box"),
  });
  slide.addText([
    { text: "FILL BEFORE SUBMITTING · your own research", options: { bold: true, color: "B4471A", fontSize: 11, breakLine: true } },
    { text: prompt, options: { color: "13231B", fontSize: 13 } },
  ], { x: x + 0.2, y: y + 0.12, w: w - 0.4, h: h - 0.24, valign: "top", margin: 0, isTextBox: true, objectName: nm("fill-text") });
}
function bullets(items, size = 13, color = "13231B") {
  return items.map((t, i) => ({ text: t, options: { bullet: true, fontSize: size, color, paraSpaceAfter: 5, breakLine: i < items.length - 1 } }));
}
function head(slide, kicker, title) {
  slide.addText(kicker, { placeholder: "kicker" });
  slide.addText(title, { placeholder: "title" });
}

const IMG = (f) => require("path").join(__dirname, f);
function txt(slide, runs, x, y, w, h, extra = {}) {
  slide.addText(runs, { x, y, w, h, valign: "top", margin: 0, isTextBox: true, objectName: nm("t"), ...extra });
}
const H = (t, color = "0F5C3C", size = 16) => ({ text: t, options: { bold: true, fontSize: size, color, breakLine: true } });
const phone = (s, f, x, y, h, cap, capW) => {
  const w = h * (390 / 850);
  s.addImage({ path: IMG(f), x, y, w, h, altText: cap, objectName: nm("shot") });
  if (cap) txt(s, [{ text: cap, options: { fontSize: 9.5, color: "13231B" } }], x - (capW - w) / 2, y + h + 0.05, capW, 0.45, { align: "center" });
  return w;
};

// ---- read the editable text file ----
const MD = require("fs").readFileSync(process.argv[3], "utf8");
const SL = [];
let REEL = "";
for (const raw of MD.split("\n")) {
  const l = raw.trim();
  if (!l) continue;
  let m;
  if ((m = l.match(/^Reel:\s*(\S*)/))) { REEL = m[1]; continue; }
  if ((m = l.match(/^# Slide\s+\d+\s*·\s*(.+)$/))) { SL.push({ kicker: m[1].trim(), title: "", secs: [] }); continue; }
  if (l.startsWith("#") && !l.startsWith("## ")) continue;
  const s = SL[SL.length - 1];
  if (!s) continue;
  if ((m = l.match(/^Title:\s*(.*)$/))) { s.title = m[1]; continue; }
  if (l.startsWith("## ")) { s.secs.push({ name: l.slice(3).trim(), bullets: [], lines: [], rows: [] }); continue; }
  if (!s.secs.length) s.secs.push({ name: "", bullets: [], lines: [], rows: [] });
  const sec = s.secs[s.secs.length - 1];
  if (l.startsWith("- ")) sec.bullets.push(l.slice(2));
  else if ((m = l.match(/^Quote:\s*(.*)$/))) sec.quote = m[1];
  else if ((m = l.match(/^Source:\s*(.*)$/))) sec.source = m[1];
  else if ((m = l.match(/^Big:\s*(.*)$/))) sec.big = m[1];
  else if (l.includes(" | ")) sec.rows.push(l.split(" | ").map((x) => x.trim()));
  else sec.lines.push(l);
}
if (SL.length !== 6) throw new Error("deck-text.md must have exactly 6 '# Slide' blocks, found " + SL.length);
const start = (i) => { const d = SL[i]; const s = pres.addSlide({ masterName: "CONTENT" }); head(s, `${i + 1} · ${d.kicker}`, d.title); return [s, d.secs]; };

// 1 · THE OPERATOR
{
  const [s, S] = start(0);
  card(s, 0.5, 1.45, 4.35, 3.6, "EEF5F0");
  txt(s, [H(S[0].name), ...bullets(S[0].bullets, 12.5)], 0.7, 1.57, 3.95, 3.4);
  card(s, 5.15, 1.45, 4.35, 3.6, "0F5C3C");
  const q = S[1];
  txt(s, [H(q.name, "D8E8DD", 13),
    { text: q.quote || "", options: { bold: true, fontSize: 22, color: "FFFFFF", fontFace: "Cambria", breakLine: true, paraSpaceAfter: 4 } },
    { text: q.source || "", options: { fontSize: 10.5, italic: true, color: "D8E8DD", breakLine: true, paraSpaceAfter: 10 } },
    ...bullets(q.bullets, 11.5, "FFFFFF")], 5.35, 1.57, 3.95, 3.4);
  s.addNotes("Everything on this slide is editable in submission/deck-text.md. The quote is from the hackathon brief, not an interview: say so if asked.");
}

// 2 · THE MOMENT
{
  const [s, S] = start(1);
  const caps = S[0].lines;
  const top = 1.38, h = 3.2, xs = [0.5, 2.2, 3.9];
  ["q1.jpg", "q2.jpg", "q3.jpg"].forEach((f, i) => phone(s, f, xs[i], top, h, caps[i] || "", 1.6));
  card(s, 5.75, 1.38, 3.75, 1.8, "0F5C3C");
  txt(s, [H(S[1].name, "FFFFFF", 13), ...bullets(S[1].bullets, 10.5, "FFFFFF")], 5.92, 1.46, 3.45, 1.68);
  card(s, 5.75, 3.3, 3.75, 1.75, "EEF5F0");
  txt(s, [H(S[2].name, "0F5C3C", 13), ...bullets(S[2].bullets, 10.5)], 5.92, 3.38, 3.45, 1.62);
  s.addNotes("Real run on the build, 6 Dec, web chat (same brain as WhatsApp), made-up number 9000000088. Whether the quiz lifts bookings is not proven yet: see slide 5.");
}

// 3 · THE DEMO
{
  const [s, S] = start(2);
  if (REEL) {
    s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: 7.05, y: 0.62, w: 2.45, h: 0.5, rectRadius: 0.25, fill: { color: "E8692E" }, line: { color: "E8692E" }, hyperlink: { url: REEL, tooltip: "Our reel on Instagram" }, objectName: nm("reel-btn") });
    txt(s, [{ text: "▶  Watch our reel", options: { bold: true, fontSize: 14, color: "FFFFFF", hyperlink: { url: REEL, tooltip: "Our reel on Instagram" } } }], 7.05, 0.62, 2.45, 0.5, { align: "center", valign: "middle" });
  }
  const caps = S[0].lines;
  const shots = [["shot-a.jpg", 0.5625], ["shot-b.jpg", 0.5625], ["shot-c.jpg", 0.5625], ["shot-d.jpg", 0.568]];
  const h = 3.05, top = 1.4, gap = 0.3;
  const slot = (9 - gap * 3) / 4;
  shots.forEach(([f, r], i) => {
    const x0 = 0.5 + i * (slot + gap);
    const w = h * r;
    s.addImage({ path: IMG(f), x: x0 + (slot - w) / 2, y: top, w, h, altText: caps[i] || "", objectName: nm("shot") });
    txt(s, [{ text: caps[i] || "", options: { fontSize: 10.5, color: "13231B" } }], x0, top + h + 0.1, slot, 0.65);
  });
  s.addNotes("Real run of the build on 5 Dec, 21:38, web chat (same brain as WhatsApp), made-up customer number 9000000077.");
}

// 4 · WHERE AI STOPS
{
  const [s, S] = start(3);
  card(s, 0.5, 1.45, 3.6, 3.6, "13231B");
  txt(s, [H(S[0].name, "FFFFFF", 15), ...bullets(S[0].bullets, 11.5, "FFFFFF")], 0.7, 1.57, 3.2, 3.4);
  s.addImage({ path: IMG("operator.jpg"), x: 4.35, y: 1.45, w: 5.15, h: 3.22, altText: "Operator screen with ticket T-102 and hold H-2001", objectName: nm("shot") });
  txt(s, [{ text: (S[1] && S[1].lines.join(" ")) || "", options: { fontSize: 10.5, color: "4A5A51" } }], 4.35, 4.72, 5.15, 0.4);
  s.addNotes("Screenshot shows only made-up demo customers.");
}

// 5 · WHAT BROKE
{
  const [s, S] = start(4);
  const [hd, ...body] = S[0].rows;
  const hdr = (t) => ({ text: t, options: { bold: true, color: "FFFFFF", fill: { color: "0F5C3C" }, fontSize: 11.5 } });
  const rows = [hd.map(hdr), ...body.map((r, i) => {
    const sh = i % 2 ? "FFFFFF" : "EEF5F0";
    return [
      { text: r[0], options: { bold: true, fontSize: 10.5, color: "13231B", fill: { color: sh } } },
      { text: r[1] || "", options: { fontSize: 10.5, color: "13231B", fill: { color: sh } } },
    ];
  })];
  s.addTable(rows, { x: 0.5, y: 1.38, w: 9, colW: [2.2, 6.8], border: { type: "solid", pt: 0.5, color: "D8E8DD" }, margin: [0.04, 0.1, 0.04, 0.1], valign: "middle", objectName: nm("broke-table") });
  s.addNotes("Status: answers from operator data ✓, never invents slot or price ✓, remembers customer ✓, hands safety/refunds to a human ✓, operator screen ✓ (resets on redeploy), made-up data ◐ (bot runs on our own WhatsApp number), bonus: groups ✓ cancellations ✓ Hinglish ✓ voice ✕. Live: https://rushdesk.onrender.com");
}

// 6 · BY 10 AM
{
  const [s, S] = start(5);
  const col = 2.88, gap = 0.18, top = 1.42, h = 3.63;
  const x = (i) => 0.5 + i * (col + gap);
  card(s, x(0), top, col, h, "EEF5F0");
  txt(s, [H(S[0].name, "0F5C3C", 14), ...bullets(S[0].bullets, 11)], x(0) + 0.17, top + 0.12, col - 0.34, h - 0.2);
  card(s, x(1), top, col, h, "0F5C3C");
  txt(s, [H(S[1].name, "D8E8DD", 14),
    { text: S[1].big || "", options: { bold: true, fontSize: 26, color: "FFFFFF", fontFace: "Cambria", breakLine: true, paraSpaceAfter: 6 } },
    { text: S[1].lines.join(" "), options: { fontSize: 11, color: "FFFFFF" } }], x(1) + 0.17, top + 0.12, col - 0.34, h - 0.2);
  card(s, x(2), top, col, h, "FCE6DA");
  txt(s, [H(S[2].name, "B4471A", 14), ...bullets(S[2].bullets, 11)], x(2) + 0.17, top + 0.12, col - 0.34, h - 0.2);
  s.addNotes("₹0.74 measured on 5 sample chats (20 messages) through the real bot: ~8,000 input and ~170 output tokens per reply, Gemini 3.5 Flash-Lite at $0.30 / $2.50 per million tokens, ₹86 per dollar. WhatsApp marketing message ₹0.86 × 300 missed-call chats. Render Starter $7. ₹25,000 is the figure we were given for an AI calling assistant. ₹2,999 is our proposal, not tested with an operator.");
}

(async () => {
  await pres.writeFile({ fileName: OUT });
  await applyTheme(OUT, THEME);
  console.log("wrote", OUT);
})();
