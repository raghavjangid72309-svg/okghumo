# How to edit this deck
# Change any text below, save, and ask Claude to "rebuild the deck". Keep the lines that start with
# "# Slide", "Title:", "## " and "Big:" (those are the boxes). "- " is a bullet. "a | b" is a table row.
# Lines starting with "#" and no "Slide" are notes like this one and are ignored.
# Paste the Instagram reel link after "Reel:". It shows as a plain link at the top right of slide 3.

Reel: https://www.instagram.com/reel/DglPD94zoz4/?cnvx=bTc2bnFnZ3V6cmR5

# Slide 1 · THE OPERATOR
Title: We built for the desk staff
## Who: the person at the desk
- On a Saturday, the person who answers the phone is the same person fitting life jackets by the river
- Hands are busy from 7 am, so WhatsApp replies come late and calls go unanswered
- Demo operator: Ganga Rapids Adventures, Rishikesh (made up): rafting 12, 16 and 24 km, and bungee
- Their customers: 18 to 24, planning trips with friends on WhatsApp
## What we heard
Quote: "Every missed call is a missed trip."
Source: The Next Bet round 2 brief (the organisers, not an operator)
- Honest gap: we have not interviewed a desk person yet
- Before Round 3: talk to one Rishikesh rafting desk and one gym or salon front desk, and put their words here

# Slide 2 · THE MOMENT
Title: 7 am to 8 pm: the calls nobody picks up
## Captions
Missed call: WhatsApp in seconds, with a movie question
Right on try 1: 10% off code (7% on try 2, 5% on try 3)
Booking: code takes the ₹440 off, not the AI
## Why this moment
- 7 am: the first call comes before the office opens and nobody picks up
- 8 pm: the owner scrolls through 20 missed calls and a notebook of half-written callbacks
- A caller already wanted to book: we answer on WhatsApp in seconds, before they call someone else
## Why a movie quiz
- The first message isn't "press 1": it's ZNMD, Dhoom, Free Solo
- Every answer is an adventure sport, and a right answer wins 10, 7 or 5% off
- 3 new questions per caller from a pool of 14

# Slide 3 · THE DEMO
Title: One enquiry, start to finish
## Captions
1. Asks the price. Bot gives ₹1,100 from the FAQ and asks every age.
2. Group grows to 9. Code finds 10:30 full and lists slots with room.
3. Picks 1 PM. Code holds 9 seats (H-2001); a person still confirms.
4. Health question. No answer from the AI: urgent ticket T-102.

# Slide 4 · WHERE AI STOPS
Title: What goes to a human, and how
## A person handles
- Health, injury or safety questions: urgent ticket
- Refunds, payments, complaints
- "Talk to a person" or "call me"
- Confirming every hold and sending the payment link
- Approving new FAQ answers before the bot uses them
- Prices, seats and discounts: worked out by code, never by the AI
## Caption
Operator screen: the ticket and the 9-seat hold from slide 3, with Assign, Reply and Confirm buttons.

# Slide 5 · WHAT BROKE
Title: What doesn't work yet
## Table
Problem | What we saw
Normal missed calls | Depend on MacroDroid on the operator's Android phone. In today's tests no signal reached our server. A call that is cut, not left to ring, doesn't count as missed on Android.
Data and login reset | Free hosting has no lasting disk: every redeploy wipes chats and bookings, and WhatsApp has to be scanned again.
WhatsApp via QR login | Unofficial library on our own number: it can be blocked, and it answers real people who message that number.
Declined WhatsApp calls (fixed) | Declining a call looked like "answered" to the bot, so no message went out. Fixed today: a call counts as answered only after 5 seconds.
Quiz uplift unproven | We believe the quiz gets more bookings, but haven't measured it. The discount (₹220 to ₹440 a booking) costs more than the AI.
Voice notes | Voice notes from customers are not understood yet.

# Slide 6 · BY 10 AM
Title: Overnight, and what an operator would pay
## We finish overnight
- Online database, so chats, bookings and the WhatsApp login survive a redeploy
- Normal calls: trigger on ring, so cut calls get a message too
- Split test: half of missed callers get the quiz, half the plain menu
- Test 50 more enquiries for wrong promises
## Our cost (measured)
Big: ₹0.74 per chat
~₹1,600 a month for 1,000 enquiries (AI ₹740 + WhatsApp ₹258 + hosting ₹602), before GST
## What an operator would pay (our proposal, not yet tested)
- ₹2,999 a month, flat, for up to 1,000 enquiries (our cost is about ₹1,600)
- Against ~₹25,000 a month for an AI calling service, or ₹15,000 to ₹20,000 for one more desk person
- Quiz discounts cost the operator only when a booking actually happens
- Round 3: ask the operators we interview whether they would pay this
