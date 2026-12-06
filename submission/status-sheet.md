# RushDesk status sheet

Tested on the live site (https://rushdesk.onrender.com) on 6 Dec 2026, 7 am, with made-up customer numbers.
✓ working · ◐ partly · ✕ not yet

| Check | Status | What a reviewer will see on their phone |
|---|---|---|
| Answers enquiries for one operator, from its activities, slots and rules | ✓ | Ganga Rapids Adventures (made up): 4 activities, 72 FAQ answers, live slots, age and weight rules. Ask "16 km rafting price?" and get ₹1,100 per person. |
| Never promises a slot or a price that isn't there | ◐ | Seats, totals and discounts are worked out by code, never by the AI. A full slot is refused and only times with room are offered. Fixed today: the bot no longer holds a time or activity the customer didn't pick. Still partly: the AI's own sentence can say "holding your seats" just before the code's ❌ "Can't hold this" line. |
| Remembers each customer, and updates when they change their mind | ✓ | Tested: a group of 6 became 9, and the bot re-checked seats and updated the hold. Each chat is kept per phone number. Memory is wiped when we redeploy (free hosting). |
| Hands safety, health and refund questions to a human | ✓ | "Friend had back surgery, is that ok?" gets the rule and an urgent ticket (T-101), never "it's fine". "I want a refund" gets a ticket (T-102). |
| An operator screen: every enquiry, what was promised, what's open | ✓ | /operator.html behind a passcode: open tickets, held seats with Confirm / Reject, missed calls, conversations, movie-quiz results and cost per booking. |
| Made-up operator and data only, no real numbers or payments | ◐ | Operator, slots and customers are made up, and there are no payments. But the WhatsApp bot runs on our own real number and replies to real people who message or call it. |
| Bonus: groups, cancellations, voice or Hinglish | ◐ | Groups ✓ (group discount from 10 people) · Cancellations ✓ (operator cancels a slot, customers get told and offered other times) · Hinglish ✓ · Voice notes ✕ |

Also built: a missed WhatsApp call gets a WhatsApp message in seconds, with a 3-try movie quiz for 10 / 7 / 5% off. Normal phone calls need MacroDroid on the operator's Android phone; the link works, but in our tests the phone app didn't send.
