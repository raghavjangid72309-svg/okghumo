# RushDesk: AI WhatsApp desk for adventure operators

Hackathon concept for **The Next Bet × Bucketlistt: The Saturday Rush**.

> *Concept demo.* "Ganga Rapids Adventures" is a made-up operator. Its slots, prices, customers.
> and the desk phone number are invented. No real payments. Customer numbers in the seed data.
> (`919000000xxx`) are fake and the bot never messages them on WhatsApp.

On a busy Saturday, an adventure operator gets dozens of WhatsApp enquiries and missed calls at once.
RushDesk answers them on WhatsApp and never promises what isn't available.

## What it does  

- **Answers on WhatsApp** in English, Hinglish or Hindi, from the operator's own FAQ (`data/knowledge.md`).
- **The AI talks, code decides.** Seats,  age, weight and cancelled slots are checked by code before
  anything is held. A group of 6 that becomes 9 gets real alternatives, not a guess.
- **Knows the customer.** Looks up a (demo) Bucketlistt profile: past trips, tier, preferences, today's booking.
  Remembers each chat, so the second chat doesn't start from zero.
- **Missed calls get a WhatsApp message.** Missed WhatsApp calls are caught by the bot. Missed normal
  calls come in through a webhook (e.g. MacroDroid on the operator's Android phone). Customers with a
  booking get a message about that booking.
- **Hands over to a person.** Safety, refunds, complaints and "talk to a human" become tickets.
- **Learns with approval.** Questions it can't answer go to the owner. Once approved, the answer joins
  the FAQ and is sent to everyone who asked.
- **Slot cancelled?** One tap messages every affected customer with: move, refund or talk to a person.

## Pages

| Path | What |
|---|---|
| `/` | One-page site: "Chat on WhatsApp" button, QR code, one-tap test messages |
| `/operator.html` | Operator screen: tickets, holds, missed calls, slots, "Teach the bot", conversations |
| `/chat.html` | Web chat (backup when WhatsApp isn't available) |

## Run it

```bash
npm install
cp .env.example .env    # add GEMINI_API_KEY and make up the three keys
./demo.sh
```

`demo.sh` starts the server, the WhatsApp bot and a public Cloudflare tunnel, keeps the Mac awake,
restarts anything that crashes, and prints the public links. The first time, open
http://localhost:3001 and scan the QR code with WhatsApp → Linked devices.

> The WhatsApp QR bot uses an unofficial library (Baileys). Use a spare number: it's against WhatsApp's
> terms and the number can get banned. Production would use the official WhatsApp Cloud API
> (`/webhook` is already wired for it).

### Run it in the cloud (Render, free)

`render.yaml` sets up one Render web service that runs the server and the WhatsApp bot together (`npm run cloud`).
On Render: **New → Blueprint**, pick this repo, fill in `GEMINI_API_KEY`, `OPERATOR_KEY` and `MISSED_CALL_KEY`.
Then open `https://<your-app>.onrender.com/whatsapp-qr` and scan the QR (it disappears once WhatsApp is linked).

- The service pings itself every 10 minutes so the free plan doesn't sleep.
- The free plan has no lasting disk: after a redeploy or restart, scan the QR again; the demo data starts fresh from `data/seed.json`.
- Stop the laptop bot first, or both will answer every message.

Run pieces on their own: `npm start` (server), `npm run qr` (WhatsApp bot), `npm run chat` (terminal chat).

## Missed normal calls (Android + MacroDroid)

Trigger **Call Missed** → action **HTTP Request** (GET):

```
https://<public-link>/api/hooks/missed-call?key=<MISSED_CALL_KEY>&phone=[call_number]
```

Insert `[call_number]` with MacroDroid's Magic Text button. Optional extra macros: **Call Incoming** with
`&event=ring` and **Call Active** with `&event=answered`, so rejected calls also get a message after 20 s.

## Code

| File | What |
|---|---|
| `src/brain.js` | AI prompt, booking rules, tickets, missed calls, slot cancellation |
| `src/server.js` | Express server: chat, operator API, webhooks |
| `src/store.js` | JSON database (`data/db.json`), demo reset from `data/seed.json` |
| `src/wa-qr.js` | WhatsApp bot (QR login) and missed WhatsApp calls |
| `data/knowledge.md` | Operator info, rules and FAQ the bot answers from |
| `data/operator.json` | Activities, slots, capacity, age and weight limits |
| `data/seed.json` | Demo customers, profiles and bookings |
