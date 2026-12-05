// Tiny JSON database (data/db.json). One process (the main server) owns it.
// Survives restarts, so the bot remembers every customer.
import { readFileSync, writeFileSync, existsSync, renameSync } from "node:fs";
import { fileURLToPath } from "node:url";

const file = (name) => fileURLToPath(new URL(`../data/${name}`, import.meta.url));
const DB_FILE = file("db.json");

export const operator = JSON.parse(readFileSync(file("operator.json"), "utf8"));

let db;

function fresh() {
  const seed = JSON.parse(readFileSync(file("seed.json"), "utf8"));
  const now = Date.now();
  return {
    customers: Object.fromEntries(
      seed.customers.map((c) => [c.phone, { ...c, memory: {}, createdAt: now, lastSeen: null }]),
    ),
    messages: [], // {id, phone, channel, from: customer|bot|team, text, at}
    bookings: seed.bookings.map((b) => ({ ...b, createdAt: now, history: [] })),
    tickets: [],
    faq: seed.faq.map((f, i) => ({ id: `F-${i + 1}`, ...f, addedAt: now, source: "seed" })),
    faqSuggestions: [],
    missedCalls: [],
    cancelledSlots: [], // "activity@slot"
    outbox: [], // messages waiting to be delivered on a real channel (whatsapp)
    events: [], // timeline for the operator screen
    counters: { booking: 2000, ticket: 100, msg: 0, faq: 100, sugg: 0, call: 0, out: 0 },
  };
}

export function load() {
  db = existsSync(DB_FILE) ? JSON.parse(readFileSync(DB_FILE, "utf8")) : fresh();
  save();
  return db;
}

export function save() {
  const tmp = DB_FILE + ".tmp";
  writeFileSync(tmp, JSON.stringify(db, null, 1));
  renameSync(tmp, DB_FILE);
}

export function resetDemo() {
  db = fresh();
  save();
}

export const getDb = () => db;

export function nextId(kind, prefix) {
  db.counters[kind] += 1;
  return `${prefix}-${db.counters[kind]}`;
}

export function logEvent(type, text, phone = null) {
  db.events.push({ type, text, phone, at: Date.now() });
  if (db.events.length > 500) db.events.splice(0, db.events.length - 500);
}

// Normalise anything phone-like to digits with country code (default India).
export function normPhone(raw) {
  const s = String(raw || "").trim();
  if (/^wa:/.test(s)) return s; // WhatsApp ids without a phone number
  let d = s.replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("0")) d = d.slice(1); // 07230… style
  if (d.length === 10) d = "91" + d;
  return d;
}

export function getCustomer(phone, create = true) {
  let c = db.customers[phone];
  if (!c && create) {
    c = db.customers[phone] = {
      phone,
      name: null,
      registered: false,
      profile: {},
      memory: {},
      createdAt: Date.now(),
      lastSeen: null,
    };
  }
  return c;
}

export function addMessage(phone, channel, from, text) {
  const m = { id: nextId("msg", "M"), phone, channel, from, text, at: Date.now() };
  db.messages.push(m);
  return m;
}

export const historyFor = (phone, limit = 30) =>
  db.messages.filter((m) => m.phone === phone).slice(-limit);

// Seats taken in a slot (confirmed bookings + holds waiting for the team).
export function seatsTaken(activity, slot, excludeId = null) {
  return db.bookings
    .filter(
      (b) =>
        b.activity === activity &&
        b.slot === slot &&
        b.id !== excludeId &&
        ["confirmed", "hold"].includes(b.status),
    )
    .reduce((n, b) => n + b.people, 0);
}

export const isCancelled = (activity, slot) => db.cancelledSlots.includes(`${activity}@${slot}`);

export function availability() {
  const out = {};
  for (const [id, a] of Object.entries(operator.activities)) {
    out[id] = a.slots.map((slot) => {
      const cancelled = isCancelled(id, slot);
      const taken = seatsTaken(id, slot);
      return { slot, cancelled, taken, left: cancelled ? 0 : Math.max(0, a.capacity - taken), capacity: a.capacity };
    });
  }
  return out;
}
