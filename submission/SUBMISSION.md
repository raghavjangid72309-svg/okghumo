# Final submission: RushDesk

1. **Product link** (same as Round 2): https://rushdesk.onrender.com
2. **GitHub repo:** https://github.com/raghavjangid72309-svg/okghumo (branch `main`; final commit before 9 am)
3. **Final deck:** [`RushDesk-deck-V1.pptx`](RushDesk-deck-V1.pptx) and [`RushDesk-deck-V1.pdf`](RushDesk-deck-V1.pdf), 6 slides. The reel link is a "Watch our reel" button on slide 3.
   - Reel: https://www.instagram.com/reel/DglPD94zoz4/?cnvx=bTc2bnFnZ3V6cmR5

To edit the deck text: change [`deck-text.md`](deck-text.md), then rebuild with
`NODE_PATH=<pptxgenjs node_modules> node deck-src/build.cjs RushDesk-deck-V1.pptx deck-text.md`.

---

# Round 2 submission: RushDesk (AI WhatsApp desk, concept)

## 1. Build

- **Live link:** https://rushdesk.onrender.com
  - Note for reviewers: "Hosted on Render (free plan; the first visit after a quiet spell can take up to a minute). The WhatsApp bot is live on our linked number: tap 'Chat on WhatsApp' on the page and send any enquiry."
- **Backup web chat (same brain):** https://rushdesk.onrender.com/chat.html
- **GitHub:** https://github.com/raghavjangid72309-svg/okghumo
  - The brief wants commits from the whole team. Each teammate pushes their own real work (for example the deck, the README, FAQ answers) from their own account before 11 pm.

## 2. Screen recording (2 min, phone, no edits, no music)

Record on the phone with the built-in screen recorder, in one take:

1. (0:00) Open the live link on the phone and tap **Chat on WhatsApp**.
2. (0:10) Send: `Hi, we are 6 friends. 16 km rafting tomorrow 10:30, price?` → price and a question about ages.
3. (0:30) Send: `3 more joined, we are 9 now, all above 18` → 10:30 is full; it lists other slots.
4. (0:50) Send: `Ok 1 PM` → seats held.
5. (1:05) Send: `One friend had back surgery, is that ok?` → safety ticket.
6. (1:20) From a second phone, call the WhatsApp number and don't pick up → a WhatsApp message arrives on its own.
7. (1:40) Open `/operator.html` on the phone: the ticket, the hold and the missed call are all there.

## 3. Deck V1

`RushDesk-deck-V1.pdf`: 6 slides in the brief's order (operator, moment, demo, where AI stops, what broke, by 10 am).
Every box is filled. Slide 1 says honestly that we have not interviewed an operator yet.

## 4. Status sheet

| Check | Status | Note |
|---|---|---|
| Answers enquiries for one operator, from its activities, slots and rules | ✓ | Made-up operator; 72 FAQ answers, slots and limits |
| Never promises a slot or a price that isn't there | ✓ | Slots and totals are worked out by code before any hold. Earlier tonight the AI offered a group of 9 a 10+ discount; fixed in commit 2a59fe2 (tested: 9 people, no discount; 10 people, ₹1,100 off). Still being tested on more enquiries. |
| Remembers each customer, and updates when they change their mind | ✓ | Tested: a group of 6 became 9 and seats were re-checked |
| Hands safety, health and refund questions to a human | ✓ | Urgent ticket on the operator screen |
| An operator screen: every enquiry, what was promised, what's open | ✓ | /operator.html: tickets, holds, missed calls, conversations |
| Made-up operator and data only, no real numbers or payments | ◐ | Operator, slots, customers: made up. No payments. But the WhatsApp bot runs on our own real number (WhatsApp Business app) and replies to real people who message or call it. |
| Bonus: groups, cancellations, voice or Hinglish | ◐ | Groups ✓, slot cancellation ✓, Hinglish/Hindi ✓, voice notes ✕ |

## 5. Reel (bonus)

Post it from a teammate's own account. Tag @bucketlistt_experiences, @upgrad_schooloftech and upStart Labs, with #TheNextBet.
