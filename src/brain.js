// The bot's brain. The AI talks; the code decides.
// - The AI reads the customer's message and returns a reply plus structured "actions".
// - Code checks every booking against real seats and safety rules before anything is promised.
// - Anything the bot can't handle becomes a ticket for a human, so no customer is left unanswered.
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { GoogleGenAI, Type } from "@google/genai";
import * as S from "./store.js";

const op = S.operator;
const A = op.activities;
const MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
// If the main model is busy (503) or returns broken output, try these next so the customer always gets an answer.
const MODELS = [MODEL, ...(process.env.GEMINI_FALLBACKS || "gemini-3.1-flash-lite,gemini-3.5-flash,gemini-flash-latest").split(",").map((m) => m.trim())]
  .filter((m, i, a) => m && a.indexOf(m) === i);
const KNOWLEDGE_FILE = fileURLToPath(new URL("../data/knowledge.md", import.meta.url));

let gemini;
const ai = () => (gemini ??= new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY }));

export const fmtSlot = (s) => {
  const [h, m] = s.split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};
const rupees = (n) => "₹" + n.toLocaleString("en-IN");
const ACTIVE = ["confirmed", "hold", "needs_reschedule"];

// ---------- delivery to the customer (web / WhatsApp / Meta) ----------
// extra.image: a photo from public/img sent as a card (text becomes its caption).
export function sendToCustomer(phone, text, from = "bot", extra = {}) {
  const c = S.getCustomer(phone);
  // Made-up demo numbers (919000000xxx) may belong to real people: never message them on a real channel.
  const demoNumber = /^9190000000\d\d$/.test(phone);
  const channel = demoNumber ? "web" : c.channel || "web";
  const msg = S.addMessage(phone, channel, from, text);
  if (extra.image) msg.image = extra.image;
  if (extra.sticker) msg.sticker = extra.sticker; // public/img/sticker/*.webp, sent after the text
  if (extra.voice) msg.voice = extra.voice; // public/audio/*.ogg, sent as a voice note after the text
  if (channel === "whatsapp") {
    S.getDb().outbox.push({ id: S.nextId("out", "O"), phone, text, image: extra.image || null, sticker: extra.sticker || null, voice: extra.voice || null, channel, at: Date.now() });
  } else if (channel === "meta") {
    import("./whatsapp.js").then((w) => w.sendText(phone, text)).catch((e) => console.error("Meta send failed:", e.message));
  }
  return msg;
}

// ---------- tickets ----------
export function createTicket(phone, reason, summary, urgent = false) {
  const db = S.getDb();
  const open = db.tickets.find((t) => t.phone === phone && t.reason === reason && t.status !== "resolved");
  if (open) {
    open.summary += `\n• ${summary}`;
    open.updatedAt = Date.now();
    if (urgent) open.urgent = true;
    return { ticket: open, isNew: false };
  }
  const c = S.getCustomer(phone);
  const ticket = {
    id: S.nextId("ticket", "T"),
    phone,
    name: c.name,
    reason,
    summary,
    urgent: urgent || reason === "safety_question",
    status: "open",
    assignee: null,
    notes: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  db.tickets.push(ticket);
  S.logEvent("ticket", `${ticket.id} ${reason.replace(/_/g, " ")}: ${summary}`, phone);
  return { ticket, isNew: true };
}

// ---------- FAQ gaps ----------
const words = (s) => new Set(s.toLowerCase().replace(/[^a-z0-9ऀ-ॿ ]/g, " ").split(/\s+/).filter((w) => w.length > 2));
function similar(a, b) {
  const x = words(a), y = words(b);
  if (!x.size || !y.size) return 0;
  let common = 0;
  for (const w of x) if (y.has(w)) common++;
  return common / Math.min(x.size, y.size);
}
function recordUnanswered(phone, question) {
  const db = S.getDb();
  const hit = db.faqSuggestions.find((s) => s.status === "pending" && similar(s.question, question) >= 0.6);
  if (hit) {
    hit.count += 1;
    if (hit.examples.length < 5) hit.examples.push(question);
    hit.lastAskedAt = Date.now();
    hit.phones ??= [];
    if (!hit.phones.includes(phone)) hit.phones.push(phone);
  } else {
    db.faqSuggestions.push({
      id: S.nextId("sugg", "Q"),
      question,
      examples: [question],
      count: 1,
      status: "pending",
      phones: [phone],
      createdAt: Date.now(),
      lastAskedAt: Date.now(),
    });
  }
  S.logEvent("faq_gap", `Unanswered: "${question}"`, phone);
}

// ---------- booking rules (code, not AI) ----------
function freeSlots(activity, people, excludeId, afterSlot = null) {
  return A[activity].slots.filter(
    (s) =>
      (!afterSlot || s > afterSlot) &&
      !S.isCancelled(activity, s) &&
      A[activity].capacity - S.seatsTaken(activity, s, excludeId) >= people,
  );
}

function checkBooking(req, existingId) {
  const a = A[req.activity];
  const problems = [];
  if (!a) return { ok: false, problems: [`we don't offer "${req.activity}"`] };
  if (!a.slots.includes(req.slot)) problems.push(`${a.name} has no ${req.slot} slot (slots: ${a.slots.map(fmtSlot).join(", ")})`);
  else if (S.isCancelled(req.activity, req.slot)) problems.push(`the ${fmtSlot(req.slot)} ${a.name} slot is cancelled today`);
  const people = Math.max(0, Math.floor(req.people || 0));
  if (people < 1) problems.push("number of people is missing");

  const ages = (req.ages || []).filter((n) => Number.isFinite(n));
  const missing = [];
  if (people && ages.length < people) missing.push(`age of all ${people} people (have ${ages.length})`);
  const tooYoung = ages.filter((x) => x < a.minAge);
  if (tooYoung.length) problems.push(`minimum age for ${a.name} is ${a.minAge}: ${tooYoung.join(", ")} years can't join`);

  let guardian = false;
  if (a.maxWeightKg) {
    const kg = (req.weights_kg || []).filter((n) => Number.isFinite(n));
    if (people && kg.length < people) missing.push(`weight of all ${people} people (have ${kg.length})`);
    const bad = kg.filter((w) => w < a.minWeightKg || w > a.maxWeightKg);
    if (bad.length) problems.push(`bungee weight limit is ${a.minWeightKg}–${a.maxWeightKg} kg: ${bad.join(", ")} kg can't jump`);
    guardian = ages.some((x) => x < (a.guardianUnder || 0));
  }

  let left = null;
  if (!problems.length && a.slots.includes(req.slot)) {
    left = a.capacity - S.seatsTaken(req.activity, req.slot, existingId);
    if (people > left) problems.push(`only ${Math.max(0, left)} seats left at ${fmtSlot(req.slot)}, your group is ${people}`);
  }
  const alternatives =
    problems.length && people && !tooYoung.length
      ? freeSlots(req.activity, people, existingId).filter((s) => s !== req.slot).slice(0, 3)
      : [];
  return { ok: !problems.length && !missing.length, problems, missing, people, ages, guardian, alternatives, activity: a };
}

function placeHold(phone, req) {
  const db = S.getDb();
  const mine = db.bookings.filter((b) => b.phone === phone && ACTIVE.includes(b.status));
  const existing = req.replaces_existing
    ? mine.find((b) => b.status === "needs_reschedule") ||
      mine.find((b) => b.activity === req.activity) ||
      mine.at(-1)
    : mine.find((b) => b.status === "hold" && b.activity === req.activity);

  // Moving an existing booking: reuse the ages/weights we already have for the same group.
  if (existing && (req.people || existing.people) === existing.people) {
    if (!req.people) req.people = existing.people;
    if (!(req.ages || []).length && (existing.ages || []).length === existing.people) req.ages = existing.ages;
    if (!(req.weights_kg || []).length && (existing.weights || []).length === existing.people) req.weights_kg = existing.weights;
  }
  const chk = checkBooking(req, existing?.id);
  if (!chk.ok) {
    S.logEvent("refused", `${A[req.activity]?.name || req.activity} ${req.slot} × ${req.people}: ${[...chk.problems, ...chk.missing].join("; ")}`, phone);
    return { ...chk, booking: null };
  }
  // Price is worked out here, never by the AI: base price × people, minus the group discount if the group qualifies.
  // A movie-quiz reward and the group discount don't add up: the bigger one is used.
  const gd = chk.activity.groupDiscount;
  const gross = chk.activity.price * chk.people;
  const groupOff = gd && chk.people >= gd.minPeople ? Math.round((gross * gd.percent) / 100) : 0;
  const reward = activeReward(S.getCustomer(phone), existing?.id);
  const quizOff = reward ? Math.round((gross * reward.percent) / 100) : 0;
  const discount = Math.max(groupOff, quizOff);
  const discountLabel = !discount ? null : quizOff > groupOff ? `quiz reward ${reward.percent}%, ${reward.code}` : `group discount ${gd.percent}%`;
  const total = gross - discount;
  let booking;
  if (existing) {
    existing.history.push({ at: Date.now(), from: `${existing.activity} ${existing.slot} × ${existing.people} (${existing.status})` });
    Object.assign(existing, {
      activity: req.activity,
      slot: req.slot,
      people: chk.people,
      ages: chk.ages,
      weights: req.weights_kg || [],
      status: "hold",
      total,
      discount,
      discountLabel,
      guardianNeeded: chk.guardian,
      updatedAt: Date.now(),
    });
    booking = existing;
    S.logEvent("hold_updated", `${booking.id} changed → ${chk.activity.name} ${fmtSlot(req.slot)} × ${chk.people}`, phone);
  } else {
    booking = {
      id: S.nextId("booking", "H"),
      phone,
      activity: req.activity,
      slot: req.slot,
      people: chk.people,
      ages: chk.ages,
      weights: req.weights_kg || [],
      status: "hold",
      total,
      discount,
      discountLabel,
      guardianNeeded: chk.guardian,
      source: "AI assistant",
      createdAt: Date.now(),
      history: [],
    };
    db.bookings.push(booking);
    S.logEvent("hold", `${booking.id} ${chk.activity.name} ${fmtSlot(req.slot)} × ${chk.people} (${rupees(total)})`, phone);
  }
  // The reward belongs to the booking that used it; if the group discount won instead, it stays free.
  if (reward) {
    const used = quizOff > groupOff;
    if (used && reward.usedOn !== booking.id) S.logEvent("quiz_reward", `${booking.id}: ${rupees(quizOff)} off with ${reward.code} (movie quiz, acquisition cost)`, phone);
    reward.usedOn = used ? booking.id : null;
  }
  return { ...chk, booking };
}

// Drop whole sentences that mention a discount (English, Hinglish, Hindi).
const DISCOUNT_WORDS = /discount|% ?off|\boff\b.{0,10}group|chh?oot|छूट/i;
function dropDiscountTalk(text) {
  return text
    .split("\n")
    .map((line) => {
      if (!DISCOUNT_WORDS.test(line)) return line;
      return line.split(/(?<=[.!?।])\s+/).filter((sentence) => !DISCOUNT_WORDS.test(sentence)).join(" ").trim();
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// ---------- prompt ----------
function availabilityText() {
  const av = S.availability();
  return Object.entries(A)
    .map(([id, a]) => {
      const rows = av[id].map((s) => `${fmtSlot(s.slot)} [slot "${s.slot}"]: ${s.cancelled ? "CANCELLED" : `${s.left} of ${s.capacity} seats left`}`);
      return `- ${a.name} (id "${id}", ${rupees(a.price)}/person${a.groupDiscount ? `, ${a.groupDiscount.percent}% off for groups of ${a.groupDiscount.minPeople}+` : ""}, min age ${a.minAge}${a.maxWeightKg ? `, weight ${a.minWeightKg}-${a.maxWeightKg} kg` : ""}):\n    ${rows.join("\n    ")}`;
    })
    .join("\n");
}

function customerText(c) {
  const db = S.getDb();
  const bookings = db.bookings.filter((b) => b.phone === c.phone && b.status !== "rejected");
  const lines = [
    `Phone: ${c.phone}`,
    `Name: ${c.name || "unknown"}`,
    c.registered ? "Registered Bucketlistt customer (demo)." : "New customer: not registered on Bucketlistt (demo). Welcome them warmly.",
    `Remembered from earlier chats: ${JSON.stringify(c.memory || {})}`,
  ];
  const rw = activeReward(c);
  if (rw)
    lines.push(
      `MOVIE QUIZ REWARD: this customer won ${rw.percent}% off (code ${rw.code}), valid until ${new Date(rw.expiresAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}. ` +
        `The booking system applies it by itself to their next hold (not added to the group discount: the bigger one is used). You may remind them they have it, but never work out a discounted total yourself.`,
    );
  const p = c.profile || {};
  if (c.registered && Object.keys(p).length) {
    lines.push("BUCKETLISTT PROFILE (fetched from the customer directory, demo data):");
    if (p.city) lines.push(`  City: ${p.city} · Member since ${p.memberSince || "?"} · Tier ${p.tier || "-"} · Wallet points ${p.walletPoints ?? 0}`);
    if (p.preferredLanguage) lines.push(`  Preferred language: ${p.preferredLanguage}`);
    if (p.pastTrips?.length) {
      lines.push("  Past trips:");
      for (const t of p.pastTrips)
        lines.push(`   - ${t.date}: ${t.activity} with ${t.operator}, ${t.people} people, rated ${t.rating}/5${t.review ? ` ("${t.review}")` : ""}`);
    } else lines.push("  Past trips: none yet (first booking).");
    if (p.preferences) lines.push(`  Preferences: ${p.preferences}`);
    if (p.notes) lines.push(`  Notes: ${p.notes}`);
    lines.push("  Use this naturally (greet by name, mention a past trip or preference when relevant). Never read out their email or points unless asked. Points are demo only and can't be redeemed in chat.");
  }
  if (bookings.length) {
    lines.push("Their bookings today:");
    for (const b of bookings)
      lines.push(`  - ${b.id}: ${A[b.activity]?.name} at ${fmtSlot(b.slot)}, ${b.people} people, status ${b.status}${b.status === "needs_reschedule" ? ` (slot cancelled by us; option 1 offered = move to "${b.offeredSlot || "another day"}", option 2 = full refund)` : ""}`);
  } else lines.push("No bookings yet.");
  return lines.join("\n");
}

const HINGLISH_WORDS = /\b(hai|hain|kya|kaise|kitna|kitne|nahi|nahin|aap|mera|meri|mujhe|karna|chahiye|milta|milega|hum|log|baat|kar|ho|tha|bhai|yaar|ji|kab|kaha|kahan|wala|wali)\b/i;
function detectLanguage(text) {
  if (/[ऀ-ॿ]/.test(text)) return "Hindi";
  if (HINGLISH_WORDS.test(text)) return "Hinglish";
  return /[a-z]{3,}/i.test(text) ? "English" : null;
}

function systemPrompt(c, latestText = "") {
  const knowledge = existsSync(KNOWLEDGE_FILE) ? readFileSync(KNOWLEDGE_FILE, "utf8") : "";
  const faq = S.getDb().faq.map((f) => `Q: ${f.q}\nA: ${f.a}`).join("\n\n");
  return `You are the WhatsApp enquiry assistant for ${op.name}, ${op.city} (a made-up demo operator). Today is ${op.day}.
Reply like a WhatsApp message: short, warm, clear. Reply in the language of the customer's LATEST message (English → English, Hinglish → Hinglish, Hindi → Hindi).
Always give the customer a real answer. Never leave a question unanswered or dodge it.
WhatsApp formatting only (*bold*, _italic_, "-" lists). No headings or tables.

PERSONALITY
Sound like a fun river guide friend, not a call centre. Light, desi, playful humour: EVERY normal reply ends with one short witty line (meme-style, easy to understand), plus 1-3 fitting emojis (🌊 🛶 😎 🤙 😄 🔥). Vary the joke; don't repeat one you already used in this chat. Examples of the vibe: "Ganga ji ki lehrein ready hain, aap ready ho? 🌊", "6 friends, 1 raft, zero boring photos 😎", "Bungee: 5 seconds of screaming, lifetime of bragging rights 😄".
The joke must never replace the answer: give the real info first, clearly, then the fun line. Keep replies short and easy to read.
NO jokes at all for health or safety worries, injuries, complaints, refunds, payment problems or an upset customer: be calm, kind and serious there.
Never joke about drowning, accidents or anyone's body, age or weight.
More examples: "Office ki meeting cancel, Ganga pe meeting fix 🛶", "Paddle aap chalao, photos hum khinchwa denge 📸", "Thanda paani, garam memories 🌊🔥", "Couch se rapids tak, bas ek booking ka fasla 😎".

HARD RULES
1. Facts about the business come ONLY from BUSINESS INFO, FAQ and LIVE AVAILABILITY below. Never invent prices, slots, seats, offers or policies.
2. You can never confirm a booking. When the customer wants to book or change a booking, fill "booking_request".
   The booking system checks seats, age and weight and will add the result to your reply. So in "reply" do NOT say it is booked, held, available or refused, and do NOT predict the result (no seat counts, rafts, totals or discounts for this request): just say you're checking it. The system adds the exact result and total, including any group discount.
   Ask for anything missing first: activity, slot, number of people, age of EVERY person, and weight of every person for bungee.
   Never change the activity the customer asked for (e.g. 16 km to 12 km): you may suggest another, but book it only after they say so.
   Never choose a time for the customer. If their time was full and other times were offered, wait until they pick one: don't send booking_request with a time they didn't name.
   For a changed group size (e.g. 6 becomes 9), send booking_request again with the new total and all ages.
   To move or change an existing booking (including a cancelled-slot reschedule), set replaces_existing = true.
3. Safety: apply the age/weight/medical rules exactly. If someone mentions pregnancy, heart, blood pressure, epilepsy, injury, surgery, alcohol, or any health issue you're not sure about: don't guess, don't say "it should be fine". Raise a ticket with reason "safety_question", urgent = true, and tell them our safety lead will call.
4. Tickets are for the team, so use them ONLY when a person really has to act:
   - they ask to talk to a human / want a call back / manager (human_requested). Just asking for our phone number is NOT this: share the desk number from BUSINESS INFO, no ticket.
   - a complaint (complaint)
   - refund, payment problem or cancelling a paid booking (refund_or_payment)
   - a health/medical question (safety_question)
   NEVER raise a ticket for normal questions (prices, timings, what to carry, safety in general, location, food, season, how to book, Bucketlistt app, etc.) or for booking requests: answer them yourself. If unsure, answer and don't raise a ticket.
   When you do raise one, tell them the team will contact them. The system adds the ticket number.
5. Answer EVERY question. Two kinds:
   a) General questions (how rafting works, is it safe / accident risk, what to carry, fitness, weather and best season in Rishikesh, river grades, what bungee feels like, travel tips, how Bucketlistt works, small talk): answer helpfully from general knowledge, plus our safety measures from BUSINESS INFO. Don't invent exact statistics or numbers; say "rare", "very low with trained guides and safety gear" etc. Do NOT fill "unanswered_question" for these.
   Check BUSINESS INFO and its MORE FAQ section carefully first: most questions are answered there.
   b) Facts specific to Ganga Rapids that BUSINESS INFO, FAQ and LIVE AVAILABILITY truly don't contain (e.g. a specific guide's name, today's exact river level, a package or price not listed): don't guess that fact. Give whatever related help you can, then put the question in "unanswered_question" (short, in English). The system tells the customer the team will confirm.
   Don't raise a ticket for a clear rule-based "no" you have already explained (e.g. under age): just suggest what they can do instead.
6. Missed-call follow-ups: if your last message offered options 1/2/3, interpret a bare "1", "2" or "3" from that menu. "3" or "talk to someone" = ticket human_requested.
7. Save useful facts in "memory" (name, group size, activity interest, preferred slot, ages, language, notes) so the next chat continues where this one ended. Use null for unknown fields.
8. If asked, say you are an AI assistant.

CUSTOMER
${customerText(c)}

LIVE AVAILABILITY (${op.day})
${availabilityText()}

FAQ (approved by the owner)
${faq}

BUSINESS INFO
${knowledge}`;
}

const nullableObj = (properties, required) => ({ type: Type.OBJECT, nullable: true, properties, required });
const SCHEMA = {
  type: Type.OBJECT,
  properties: {
    reply: { type: Type.STRING },
    memory: nullableObj({
      name: { type: Type.STRING, nullable: true },
      group_size: { type: Type.INTEGER, nullable: true },
      activity_interest: { type: Type.STRING, nullable: true },
      preferred_slot: { type: Type.STRING, nullable: true },
      ages: { type: Type.ARRAY, nullable: true, items: { type: Type.INTEGER } },
      language: { type: Type.STRING, nullable: true },
      notes: { type: Type.STRING, nullable: true },
    }),
    booking_request: nullableObj(
      {
        activity: { type: Type.STRING, enum: Object.keys(A) },
        slot: { type: Type.STRING, description: '24h slot id like "10:30"' },
        people: { type: Type.INTEGER },
        ages: { type: Type.ARRAY, items: { type: Type.INTEGER } },
        weights_kg: { type: Type.ARRAY, items: { type: Type.INTEGER } },
        replaces_existing: { type: Type.BOOLEAN },
      },
      ["activity", "slot", "people", "ages"],
    ),
    cancel_request: nullableObj({ booking_id: { type: Type.STRING }, reason: { type: Type.STRING } }, ["booking_id"]),
    ticket: nullableObj(
      {
        reason: { type: Type.STRING, enum: ["human_requested", "safety_question", "complaint", "refund_or_payment", "unanswered_question", "other"] },
        summary: { type: Type.STRING },
        urgent: { type: Type.BOOLEAN },
      },
      ["reason", "summary"],
    ),
    unanswered_question: { type: Type.STRING, nullable: true, description: "Only the customer's question, rephrased in at most 15 English words. No reasoning." },
  },
  required: ["reply"],
};

function toContents(history) {
  const contents = [];
  for (const m of history) {
    const role = m.from === "customer" ? "user" : "model";
    const text = m.from === "team" ? `[Message from our team] ${m.text}` : m.text;
    if (contents.at(-1)?.role === role) contents.at(-1).parts[0].text += "\n" + text;
    else contents.push({ role, parts: [{ text }] });
  }
  if (contents[0]?.role === "model") contents.unshift({ role: "user", parts: [{ text: "(Conversation started by the business.)" }] });
  return contents;
}

// Only a clear wish to reach a person forces a ticket ("number of the person?" is just a question).
const HUMAN_WORDS = /\b((talk|speak|connect|chat)\b.{0,25}\b(human|person|someone|agent|manager|owner|team|staff|executive)|real person|call me|call back|callback|customer care|insaan se|kisi (insaan )?se baat|baat karni|baat karwa|baat karao|call karo|call kar do)\b/i;

// ---------- main entry ----------
const queues = new Map();
// ---------- photo cards and numbered replies ----------
// WhatsApp blocks real buttons on QR-linked numbers, so cards end with numbered options.
// The customer replies "2"; code turns that back into the option's words before the AI reads it.
const CONFIRM = "Confirm this hold";
const PHOTOS = { raft: ["hero.jpg", "trail/raft-1.jpg", "trail/raft-4.jpg"], bungee: ["trail/bungee-2.jpg"] };
export function photoFor(activity, seed = "") {
  const list = PHOTOS[String(activity).startsWith("bungee") ? "bungee" : "raft"];
  const n = [...String(seed)].reduce((a, ch) => a + ch.charCodeAt(0), 0);
  return list[n % list.length];
}
function optionsText(options, hinglish) {
  const head = hinglish ? "Number bhej ke reply karo:" : "Reply with a number:";
  return [head, ...options.map((o, i) => `*${i + 1}* · ${o}`)].join("\n");
}

// ---------- "Which adventure are you?" quiz (fixed questions, code only, no AI) ----------
const QUIZ = [
  { q: "🎯 *Q1/3* Weekend pe aapka mood?", a: ["Chill + chai ☕", "Thoda thrill, thodi selfie 🤳", "Full adrenaline, no brakes 🔥"] },
  { q: "🎯 *Q2/3* Thanda Ganga ka paani face pe aaye toh?", a: ["\"Mummyyy!\" 😱", "Haste haste paddle 😄", "\"Aur daalo!\" 🌊"] },
  { q: "🎯 *Q3/3* Group trip mein aap kaun ho?", a: ["Sabke bags sambhalne wala 🎒", "Official photographer 📸", "Sabse pehle jump karne wala 🦘"] },
];
const QUIZ_RESULT = [
  { title: "🛶 *The Chill Paddler*", act: "raft12", why: "Rapids mazedaar, darr zero. Perfect first ride." },
  { title: "🌊 *The Rapid Rider*", act: "raft16", why: "Sahi thrill, sahi selfies. Group ka favourite." },
  { title: "🪂 *The Sky Jumper*", act: "bungee83", why: "83 metre ki chhalaang. 5 second ki cheekh, lifetime ki story 😄" },
];
function quizStep(c, answer) {
  if (answer == null) c.quiz = { step: 0, score: 0 };
  else {
    c.quiz.score += answer - 1; // 0 = calm, 1 = middle, 2 = wild
    c.quiz.step += 1;
  }
  if (c.quiz.step < QUIZ.length) {
    const { q, a } = QUIZ[c.quiz.step];
    return { text: (answer == null ? "Chalo dekhte hain aap kaunse adventure wale ho! 😎\n\n" : "") + q, options: a };
  }
  const r = QUIZ_RESULT[Math.min(2, Math.round(c.quiz.score / QUIZ.length))];
  c.quiz = null;
  const a = A[r.act];
  return {
    text: `Result aa gaya! Aap ho... ${r.title} 🎉\n\n${r.why}\nAapke liye: *${a.name}*, ${rupees(a.price)} per person.`,
    options: [`Book ${a.name}`, "Prices and today's slots", "Talk to a person"],
    sticker: "sticker/quiz.webp",
  };
}

// ---------- Missed-call movie quiz: a new caller's first message is a movie question ----------
// 3 tries, a new question each time: right on try 1 = 10% off, try 2 = 7%, try 3 = 5%. The code gives and applies the reward, never the AI.
// Text only (no stills, posters or lyrics).
// Every answer is an adventure sport (or a race), from a film the 18-24 crowd knows. Each answer was checked against the film.
const MOVIE_QUIZ = [
  { id: "znmd-sky", q: "🎬 *ZNMD* mein Kabir, Arjun aur Imraan ne Spain mein plane se kya kiya tha? 🪂", a: ["Skydiving", "Paragliding", "Hot-air balloon", "Zipline"], ok: 0 },
  { id: "znmd-laila", q: "🎬 *ZNMD* mein Laila (Katrina) kis adventure sport ki instructor thi? 🌊", a: ["Surfing", "Scuba diving", "Rock climbing", "Kayaking"], ok: 1 },
  { id: "znmd-bulls", q: "🎬 *ZNMD* ka last adventure Pamplona mein kya tha? 🐂", a: ["Bull run", "Cliff jump", "Car race", "Hang gliding"], ok: 0 },
  { id: "znmd-not", q: "🎬 *ZNMD* mein teeno dost ne inme se kaunsa adventure *nahi* kiya? 🤔", a: ["Scuba diving", "Skydiving", "Bull run", "Bungee jumping"], ok: 3 },
  { id: "yjhd-trek", q: "🎬 *YJHD* mein Naina (Deepika) ki life kis adventure se badal gayi? 🏔️", a: ["River rafting", "Manali ka trek", "Paragliding", "Bike ride to Ladakh"], ok: 1 },
  { id: "dlkh-race", q: "🎬 *Dum Laga Ke Haisha* (Haridwar wali film) ke climax mein Prem kaunsi race daudta hai? 🏃", a: ["Cycle race", "Biwi ko peeth pe utha ke race", "Boat race", "Marathon"], ok: 1 },
  { id: "jjws-cycle", q: "🎬 *Jo Jeeta Wohi Sikandar* ki final race kis cheez ki thi? 🏆", a: ["Car race", "Horse race", "Cycle race", "Boat race"], ok: 2 },
  { id: "dhoom-bikes", q: "🎬 *Dhoom* mein Kabir (John) ki gang chori karke kis pe bhaagti thi? 💨", a: ["Superbikes", "Jet skis", "Speedboats", "Horses"], ok: 0 },
  { id: "trtp-racer", q: "🎬 *Ta Ra Rum Pum* mein RV (Saif) kya tha? 🏁", a: ["Bike stuntman", "Car racing driver", "Pilot", "Surfer"], ok: 1 },
  { id: "mitty-board", q: "🎬 *The Secret Life of Walter Mitty* mein Walter Iceland ki pahadi road pe kis pe utarta hai? 🛹", a: ["Mountain bike", "Skateboard", "Snowboard", "Skis"], ok: 1 },
  { id: "pointbreak-surf", q: "🎬 *Point Break* (1991) mein bank lootne wali gang ka asli shauk kya tha? 🏄", a: ["Surfing", "Car racing", "Boxing", "Rock climbing"], ok: 0 },
  { id: "freesolo-rope", q: "🎬 *Free Solo* mein Alex Honnold El Capitan pe kaise chadha? 🧗", a: ["Helicopter se", "Bina rope ke", "Seedhi lagake", "Rope aur team ke saath"], ok: 1 },
  { id: "127h-canyon", q: "🎬 *127 Hours* mein Aron ka haath chattan ke neeche kab phasa? 🪨", a: ["Scuba karte hue", "Canyon mein climbing karte hue", "Skiing karte hue", "Rafting karte hue"], ok: 1 },
  { id: "mi-halo", q: "🎬 *Mission: Impossible – Fallout* mein Ethan Hunt plane se kaunsa jump maarta hai? ✈️", a: ["Bungee jump", "HALO skydive", "Paraglide", "Zipline"], ok: 1 },
];
const QUIZ_REWARD = [10, 7, 5];
const REWARD_HOURS = 48;
const LETTERS = "ABCD";
const NEW_CALLER_MENU = ["Prices and today's slots", "Book seats", "Talk to a person"];
const ANSWER_HINT = "*A, B, C* ya *D* bhejo 👆\nSeedha baat karni hai? Bas apna sawal likh do 🙂";

function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
// Unused reward that hasn't expired, or the one already used on this booking (so changing the hold keeps it).
function activeReward(c, bookingId) {
  const r = c?.reward;
  if (!r) return null;
  if (r.usedOn) return r.usedOn === bookingId ? r : null;
  return Date.now() < r.expiresAt ? r : null;
}
function askMovieQuestion(c) {
  const q = MOVIE_QUIZ.find((x) => x.id === c.mquiz.ids[c.mquiz.step]);
  c.mquiz.order = shuffle([0, 1, 2, 3]); // options in a new order for every customer
  return `${q.q}\n\n${c.mquiz.order.map((k, i) => `*${LETTERS[i]})* ${q.a[k]}`).join("\n")}`;
}
// "B", "b)", "2" or the option's own text -> 0..3; anything else is not an answer.
function movieAnswer(c, text) {
  if (!c.mquiz.ids.every((id) => MOVIE_QUIZ.some((x) => x.id === id))) return null;
  const m = /^\s*\(?\s*([a-d1-4])\s*[.)]?\s*$/i.exec(text);
  if (m) return /\d/.test(m[1]) ? Number(m[1]) - 1 : LETTERS.indexOf(m[1].toUpperCase());
  const q = MOVIE_QUIZ.find((x) => x.id === c.mquiz.ids[c.mquiz.step]);
  if (!q) return null; // question no longer in the pool: the quiz just ends
  const i = c.mquiz.order.findIndex((k) => q.a[k].toLowerCase() === text.trim().toLowerCase());
  return i >= 0 ? i : null;
}
function startMovieQuiz(c) {
  c.mquiz = { ids: shuffle(MOVIE_QUIZ.map((x) => x.id)).slice(0, 3), step: 0, startedAt: Date.now() };
  c.movieQuiz = "playing";
  return askMovieQuestion(c);
}
function movieQuizStep(c, pick) {
  const q = MOVIE_QUIZ.find((x) => x.id === c.mquiz.ids[c.mquiz.step]);
  const right = c.mquiz.order[pick] === q.ok;
  const answer = q.a[q.ok];
  if (right) {
    const percent = QUIZ_REWARD[c.mquiz.step];
    const code = `RUSH${percent}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    c.reward = { percent, code, wonAt: Date.now(), expiresAt: Date.now() + REWARD_HOURS * 3600e3, try: c.mquiz.step + 1, usedOn: null };
    c.movieQuiz = "won";
    c.mquiz = null;
    S.logEvent("quiz_won", `${c.name || c.phone} won ${percent}% off in the movie quiz (try ${c.reward.try}, ${code})`, c.phone);
    return {
      text:
        `🎉 *Sahi jawab!* ${answer} ✅\n\n` +
        `🏆 *Achievement unlocked: ${percent}% OFF*\nCode: *${code}* · ${REWARD_HOURS} ghante valid\n` +
        `Seats hold karte hi discount apne aap lag jayega. (Group discount ke saath nahi judta: jo bada hai, woh milega.)`,
      options: [`Book seats with my ${percent}% off`, "Prices and today's slots", "Talk to a person"],
      sticker: "sticker/quiz.webp",
    };
  }
  c.mquiz.step += 1;
  if (c.mquiz.step < QUIZ_REWARD.length) {
    const left = QUIZ_REWARD.length - c.mquiz.step;
    return {
      text:
        `❌ Arre! Sahi jawab tha *${answer}* 😅\n\n` +
        `Koi na, ${left === 1 ? "last mauka" : "ek aur mauka"} 💪 Ab *${QUIZ_REWARD[c.mquiz.step]}% OFF* ke liye:\n\n` +
        `${askMovieQuestion(c)}\n\n${ANSWER_HINT}`,
    };
  }
  c.mquiz = null;
  c.movieQuiz = "lost";
  S.logEvent("quiz_lost", `${c.name || c.phone} missed all 3 movie questions`, c.phone);
  return {
    text: `❌ Sahi tha *${answer}*. Teeno miss 😅 Koi baat nahi, movies mein nahi toh river pe hero banoge 🌊\n\nAb batao, kaise help karun?`,
    options: NEW_CALLER_MENU,
  };
}

// Which activity the customer named in this message, if any ("16 km", "Brahmpuri", "bungee").
const ACT_WORDS = { raft12: /\b12\s*k(m|ms)?\b|shivpuri/i, raft16: /\b16\s*k(m|ms)?\b|brahmpuri/i, raft24: /\b24\s*k(m|ms)?\b|marine drive/i, bungee83: /bungee|bunjee|bungy/i };
const namedActivities = (text) => Object.keys(ACT_WORDS).filter((k) => A[k] && ACT_WORDS[k].test(text));

// Did the customer name this slot ("1 PM", "1:00", "8 baje", "13:00")? A bare "9" could be a group size, so it doesn't count.
function saysTime(text, slot) {
  const [h, m] = slot.split(":").map(Number);
  const h12 = ((h + 11) % 12) + 1, mm = String(m).padStart(2, "0");
  const hr = `(?:0?${h12}|${h})`;
  const re = new RegExp(`(^|[^\\d])${hr}(?:[:.]${mm}|${m ? "" : "(?:[:.]00)?"}\\s*(?:am|pm|a\\.m|p\\.m|baje|bje|o'?clock|wala|vala|waala)\\b)`, "i");
  return re.test(text);
}

export function handleIncoming(args) {
  const prev = queues.get(args.phone) || Promise.resolve();
  const next = prev.then(() => processMessage(args), () => processMessage(args));
  queues.set(args.phone, next.catch(() => {}));
  return next;
}

async function processMessage({ phone, channel, text, name }) {
  const c = S.getCustomer(phone);
  c.lastSeen = Date.now();
  c.channel = channel;
  if (name && !c.name) c.name = name;
  // Welcome card: a brand-new customer, someone back after 3+ hours, or a plain "hi"/"hello".
  const lastReply = S.historyFor(phone, 200).filter((m) => m.from !== "customer").at(-1);
  const greeting = /^\s*(hi+|hello+|hey+|hii+|namaste|namaskar|hola|yo|good (morning|afternoon|evening))\b[\s!.?🙏👋]*$/i.test(text);
  const firstChat = !lastReply || Date.now() - (lastReply.at || 0) > 3 * 3600e3 || greeting;
  // "2" after a card with options -> "2 (Hold 9 seats at 1:00 PM)", so the AI knows what was picked.
  const pick = /^\s*([1-9])\s*[.)]?\s*$/.exec(text);
  const offered = c.lastOptions || [];
  c.lastOptions = null;
  const picked = pick ? offered[pick[1] - 1] : null;
  if (picked) text = `${pick[1]} (${picked})`;
  // Language for the options line: a bare number says nothing, so keep the last one.
  if (!pick) c.lang = detectLanguage(text) || c.lang || null;
  S.addMessage(phone, channel, "customer", text);
  const named = namedActivities(text);
  if (named.length === 1) c.wantActivity = named[0];
  S.logEvent("message", `${c.name || phone}: ${text.slice(0, 120)}`, phone);

  // Missed-call movie quiz: A-D answers it. Any other message ends it and goes to the normal chat.
  if (c.mquiz) {
    const ans = movieAnswer(c, text);
    if (ans != null) {
      const r = movieQuizStep(c, ans);
      c.lastOptions = r.options || null;
      const reply = [r.text, r.options ? optionsText(r.options, true) : ""].filter(Boolean).join("\n\n");
      sendToCustomer(phone, reply, "bot", { sticker: r.sticker });
      S.save();
      return { reply, image: null, sticker: r.sticker || null };
    }
    c.mquiz = null;
    c.movieQuiz = "skipped";
    S.logEvent("quiz_skipped", `${c.name || phone} skipped the movie quiz and asked something`, phone);
  }

  // Quiz: "quiz" starts it; while it runs, a number answers the current question. Anything else leaves it.
  const quizStart = /^\s*(quiz|game|khel|play)\b/i.test(text);
  if (!quizStart && c.quiz && !picked) c.quiz = null;
  if (quizStart || (c.quiz && picked)) {
    const r = quizStep(c, quizStart ? null : Number(pick[1]));
    c.lastOptions = r.options;
    const reply = [r.text, optionsText(r.options, true)].join("\n\n");
    sendToCustomer(phone, reply, "bot", { sticker: r.sticker });
    S.save();
    return { reply, image: null, sticker: r.sticker || null };
  }

  let out;
  try {
    const contents = toContents(S.historyFor(phone, 24));
    const lang = picked ? c.lang : detectLanguage(text);
    const systemInstruction = systemPrompt(c) + (lang ? `\n\nLANGUAGE: the customer's latest message is in ${lang}. Write "reply" in ${lang}.` : "");
    for (let attempt = 1; ; attempt++) {
      const model = MODELS[(attempt - 1) % MODELS.length];
      try {
        const res = await ai().models.generateContent({
          model,
          contents,
          config: {
            systemInstruction,
            responseMimeType: "application/json",
            responseSchema: SCHEMA,
            temperature: attempt === 1 ? 0.4 : 0.1,
            maxOutputTokens: 1500, // stops runaway answers
          },
        });
        out = JSON.parse(res.text);
        if (typeof out?.reply !== "string") throw new Error("No reply in AI output");
        break;
      } catch (err) {
        if (attempt >= MODELS.length + 1) throw err;
        console.warn(`AI attempt ${attempt} on ${model} failed (${err.message.slice(0, 80)}), trying again`);
        await new Promise((r) => setTimeout(r, 400 * attempt));
      }
    }
  } catch (err) {
    console.error("AI error:", err.message);
    const { ticket } = createTicket(phone, "other", `Bot failed to answer: "${text.slice(0, 200)}"`, true);
    const reply = `Sorry, I'm having trouble answering right now 🙏 I've asked our team to contact you. Ticket *${ticket.id}*.`;
    sendToCustomer(phone, reply);
    S.save();
    return { reply, error: true };
  }

  const notes = [];
  let card = null; // { image, options }

  // memory
  if (out.memory) {
    for (const [k, v] of Object.entries(out.memory)) if (v !== null && v !== undefined && v !== "") c.memory[k] = v;
    if (out.memory.name && !c.name) c.name = out.memory.name;
  }

  // "Confirm this hold": the hold already exists, so don't re-check it or send the same card again.
  if (picked === CONFIRM) {
    out.booking_request = null;
    if (!out.ticket?.urgent) out.ticket = null; // the hold itself is on the operator screen
    const hold = S.getDb().bookings.filter((b) => b.phone === phone && b.status === "hold").at(-1);
    if (hold) notes.push(`👍 *${hold.id}* is with our team. They confirm within 30 min and send the payment link (20% advance).`);
    if (hold) card = { image: "gif/confirm.mp4", sticker: "sticker/confirm.webp" };
    // The AI tends to say "confirmed" here; only the team confirms, so use a fixed line.
    if (hold) out.reply = (c.lang || "English") !== "English"
      ? "Done! 🙌 Aapki request team ke paas pahunch gayi. Tab tak apna best rafting pose practice karo 😎"
      : "Done! 🙌 Your request is with the team. Meanwhile, start practising your best rafting pose 😎";
  }

  // A full slot gave the customer other times: hold one only when the customer picked it (number or time),
  // never because the AI chose it for them (e.g. they only sent ages).
  const alts = c.pendingAlts;
  if (out.booking_request && alts && !picked && alts.slots.includes(out.booking_request.slot) && !saysTime(text, out.booking_request.slot)) {
    out.reply = (c.lang || "English") !== "English" ? "Thanks! 🙌 Bas ek cheez: kaunsa time chahiye aapko?" : "Thanks! 🙌 Just one thing: which time works for you?";
    const n = out.booking_request.people, an = A[alts.activity]?.name || "";
    card = { options: [...alts.slots.map((sl) => `Hold ${n ? n + " seats" : "seats"} at ${fmtSlot(sl)}, ${an}`), "Talk to a person"] };
    out.booking_request = null;
  }

  // The AI may not switch the customer to another activity (e.g. 16 km -> 12 km) on its own: ask first.
  const want = c.wantActivity, asked = out.booking_request?.activity;
  if (asked && want && A[want] && A[asked] && asked !== want && !named.includes(asked)) {
    out.booking_request = null;
    const short = (k) => A[k].name.replace(/\s*\(.*\)/, "");
    out.reply = (c.lang || "English") !== "English"
      ? `Ek baar confirm kar do 🙂 Aapne *${short(want)}* bola tha. Wahi rakhein ya *${short(asked)}* karein?`
      : `Quick check 🙂 You asked for *${short(want)}*. Keep that, or switch to *${short(asked)}*?`;
    card = { options: [A[want].name, A[asked].name, "Talk to a person"] };
  }

  // booking (code decides)
  if (out.booking_request) {
    const r = placeHold(phone, out.booking_request);
    c.pendingAlts = null;
    const a = A[out.booking_request.activity];
    if (r.booking) {
      notes.push(
        `✅ *Seats held* (${r.booking.id}): ${a.name}, ${fmtSlot(r.booking.slot)}, ${r.booking.people} ${r.booking.people === 1 ? "person" : "people"}, total ${rupees(r.booking.total)}${r.booking.discount ? ` (after ${rupees(r.booking.discount)} ${/^quiz/.test(r.booking.discountLabel || "") ? "quiz reward 🏆" : "group discount"})` : ""}.\n` +
          `Our team will confirm within 30 min and send a payment link (20% advance).` +
          (r.guardian ? `\n⚠️ Under-18 jumpers need a parent/guardian present to sign the consent form.` : ""),
      );
      card = {
        image: /bungee/i.test(r.booking.activity) ? "gif/hold-bungee.mp4" : "gif/hold.mp4",
        options: [CONFIRM, "Change the time or group size", "Talk to a person"],
      };
    } else if (r.problems.length) {
      notes.push(
        `❌ *Can't hold this:* ${r.problems.join("; ")}.` +
          (r.alternatives.length ? `\nSeats available at: ${r.alternatives.map(fmtSlot).join(", ")}.` : ""),
      );
      if (r.alternatives.length && a) {
        const n = r.people || out.booking_request.people;
        card = {
          image: "gif/full.mp4",
          options: [...r.alternatives.slice(0, 3).map((s) => `Hold ${n ? n + " seats" : "seats"} at ${fmtSlot(s)}, ${a.name}`), "Talk to a person"],
        };
        c.pendingAlts = { slots: r.alternatives.slice(0, 3), activity: out.booking_request.activity };
      }
    } else if (r.missing.length) {
      notes.push(`📝 To hold seats I still need: ${r.missing.join(", ")}.`);
    }
  }

  // cancellation / refund -> always a human
  if (out.cancel_request) {
    const b = S.getDb().bookings.find((x) => x.id === out.cancel_request.booking_id && x.phone === phone);
    if (b) b.status = b.status === "needs_reschedule" ? "refund_requested" : "cancel_requested";
    out.ticket ??= { reason: "refund_or_payment", summary: `Cancel/refund ${out.cancel_request.booking_id}: ${out.cancel_request.reason || ""}`, urgent: false };
  }

  // safety net: customer asked for a human but the AI forgot the ticket
  // Asking for our number/contact is answered from BUSINESS INFO; no ticket unless they also ask to be connected.
  if (out.ticket?.reason === "human_requested" && !HUMAN_WORDS.test(text) && /\b(number|contact|phone|no\.?)\b/i.test(text)) out.ticket = null;
  if (!out.ticket && HUMAN_WORDS.test(text)) out.ticket = { reason: "human_requested", summary: `Customer asked for a person: "${text.slice(0, 200)}"`, urgent: false };

  // Unknown facts go to the owner's "Teach the bot" list, not to the ticket queue.
  if (out.ticket?.reason === "unanswered_question") out.ticket = null;
  if (out.unanswered_question) {
    // Keep only the question itself (models sometimes leak reasoning into this field).
    let q = String(out.unanswered_question).split(/(?<=\?)\s|\n|\(/)[0].trim();
    if (q.length > 140) q = q.slice(0, 137).trimEnd() + "…";
    recordUnanswered(phone, q || text.slice(0, 140));
    // Keep the AI's general help, but be honest that this specific fact still needs the team.
    const hinglish = detectLanguage(text) !== "English";
    const honest = hinglish
      ? "Ye detail main team se confirm karke isi chat me bata dunga 🙏"
      : "I'll confirm this exact detail with the team and reply right here 🙏";
    out.reply = [String(out.reply || "").trim(), honest].filter(Boolean).join("\n\n");
  }

  if (out.ticket) {
    const { ticket, isNew } = createTicket(phone, out.ticket.reason, out.ticket.summary, out.ticket.urgent);
    notes.push(
      isNew
        ? `🎫 Ticket *${ticket.id}* raised. ${ticket.urgent ? "Our team will call you shortly." : "Our team will get back to you soon."}`
        : `🎫 Added to your ticket *${ticket.id}*.`,
    );
  }

  // Clean the AI text: fix broken newlines and drop any system-style lines it copied (✅ ❌ 📝 🎫 are added by code only).
  const aiText = String(out.reply || "")
    .replace(/\\n/g, "\n")
    .replace(/(?:_n){2,}/g, "\n\n")
    .split("\n")
    .filter((line) => !/^\s*(✅|❌|📝|🎫)/.test(line))
    .join("\n")
    .trim();
  // While a booking is being checked, the AI may not talk about discounts: the code adds the real total.
  const cleanText = out.booking_request ? dropDiscountTalk(aiText) : aiText;
  // A ticket means a person takes over: no options then.
  // No playful GIFs on serious topics either: keep only a plain photo.
  if (out.ticket) card = card && !/\.mp4$/.test(card.image) ? { image: card.image } : null;
  // First hello gets the operator's photo card, like a business welcome message.
  if (!card && firstChat && !out.ticket) card = { image: "gif/welcome.mp4", hint: true }; // no voice note (removed on request)
  const hinglish = (c.lang || "English") !== "English";
  const tail = card?.options ? [optionsText(card.options, hinglish)] : [];
  if (card?.options) c.lastOptions = card.options;
  const hint = card?.hint ? ["🎯 Bored? Send *quiz*: 3 sawaal, aur pata chalega aapka adventure kaunsa hai 😄"] : [];
  const reply = [cleanText, ...notes, ...tail, ...hint].filter(Boolean).join("\n\n");
  sendToCustomer(phone, reply, "bot", { image: card?.image, sticker: card?.sticker, voice: card?.voice });
  S.save();
  return { reply, image: card?.image || null, sticker: card?.sticker || null, voice: card?.voice || null };
}

// ---------- operator-triggered flows ----------
export function missedCall(rawPhone, channel = null) {
  const phone = S.normPhone(rawPhone);
  const db = S.getDb();
  const c = S.getCustomer(phone);
  const call = { id: S.nextId("call", "C"), phone, name: c.name, registered: c.registered, at: Date.now() };
  db.missedCalls.push(call);
  const bookings = db.bookings.filter((b) => b.phone === phone && ACTIVE.includes(b.status));
  // Same numbered menu as the rest of the chat: a bare "1", "2" or "3" reply is understood.
  const first = c.name?.split(" ")[0];
  let intro, options, image = null, quiz = null;
  if (!bookings.length && !c.registered && !c.movieQuiz) {
    quiz = startMovieQuiz(c);
    intro =
      `Hi 👋 ${op.name}, Rishikesh here. Sorry we missed your call, our guides were busy saving paddles from the Ganga 🛶😄\n\n` +
      `Tab tak ek *movie challenge*! 🎬 Sahi jawab = *10% OFF* 🎁 (3 mauke)`;
    image = "gif/welcome.mp4";
  } else if (bookings.length) {
    const b = bookings[0];
    intro =
      `Hi ${first || "there"} 👋 ${op.name} here. Sorry we missed your call, we were out on the rapids 🌊😄\n\n` +
      `Calling about your *${A[b.activity].name}* booking today at *${fmtSlot(b.slot)}* (${b.people} people, ${b.id})?`;
    options = ["About my booking", "I want a new booking", "Talk to a person"];
  } else if (c.registered) {
    intro = `Hi ${first || "there"} 👋 ${op.name} here. Sorry we missed your call, the river was too loud 🌊😄 Good to hear from you again!`;
    options = ["About an earlier booking", "I want a new booking", "Talk to a person"];
  } else {
    intro =
      `Hi 👋 ${op.name}, Rishikesh here. Sorry we missed your call, our guides were busy saving paddles from the Ganga 🛶😄\n` +
      `I'm the AI assistant and can help you right now.\n\n` +
      `🌊 Rafting from ₹700 · 🪂 Bungee ₹4,200`;
    options = NEW_CALLER_MENU;
    image = "gif/welcome.mp4";
  }
  c.lastOptions = quiz ? null : options;
  const text = quiz ? `${intro}\n\n${quiz}\n\n${ANSWER_HINT}` : `${intro}\n\n${optionsText(options, false)}\n\nOr just type your question 🙂`;
  if (channel) c.channel = channel;
  c.channel ??= "web";
  sendToCustomer(phone, text, "bot", { image });
  S.logEvent("missed_call", `Missed ${c.channel === "whatsapp" ? "WhatsApp " : ""}call from ${c.name || phone} (${bookings.length ? "has booking" : c.registered ? "registered" : "new"}): ${quiz ? "sent the movie quiz" : "auto-replied"}`, phone);
  S.save();
  return { call, text };
}

export function cancelSlot(activity, slot, reason = "high river level") {
  const db = S.getDb();
  const key = `${activity}@${slot}`;
  if (!A[activity] || !A[activity].slots.includes(slot)) throw new Error("Unknown slot");
  if (!db.cancelledSlots.includes(key)) db.cancelledSlots.push(key);
  const affected = db.bookings.filter((b) => b.activity === activity && b.slot === slot && ["confirmed", "hold"].includes(b.status));
  for (const b of affected) {
    b.history.push({ at: Date.now(), from: `${b.slot} cancelled (${reason})` });
    b.status = "needs_reschedule";
    const c = S.getCustomer(b.phone);
    // Prefer slots later the same day; fall back to any free slot.
    const later = freeSlots(activity, b.people, b.id, slot);
    const options = (later.length ? later : freeSlots(activity, b.people, b.id).reverse()).slice(0, 2); // nearest first
    b.offeredSlot = options[0] || null;
    const text =
      `Hi ${c.name?.split(" ")[0] || "there"}, this is ${op.name} 🙏\n\n` +
      `For your safety we've cancelled the *${fmtSlot(slot)} ${A[activity].name}* slot today (${reason}).\n\n` +
      `Your options for ${b.id} (${b.people} people):\n` +
      (options.length ? `1️⃣ Move to *${fmtSlot(options[0])}* today, same price\n` : `1️⃣ Move to another day\n`) +
      `2️⃣ Full refund\n3️⃣ Talk to a person\n\nJust reply 1, 2 or 3.`;
    sendToCustomer(b.phone, text);
  }
  S.logEvent("slot_cancelled", `${A[activity].name} ${fmtSlot(slot)} cancelled (${reason}): ${affected.length} bookings messaged`);
  S.save();
  return { affected: affected.length };
}
