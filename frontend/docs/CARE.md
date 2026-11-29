# Care: the nine things the AI does beyond answering the phone

A clinic's phone agent that only books appointments leaves most of the work undone. This is the
rest of it: the sorting before the visit, the calls around it, and the money that stops a no-show.

Every one of these is a **task** in one queue (`db.automations`). A task has a type, a due time, a
status (`queued`, `running`, `done`, `failed`, `cancelled`), and a sentence saying what actually
happened. Nothing is marked "sent" unless a channel accepted it. When neither the phone line nor
WhatsApp is connected, the task fails with the reason, and the Care page says so instead of showing
a green tick.

| # | Feature | Type | Runs on | Calls |
| --- | --- | --- | --- | --- |
| 1 | Triage: 2–3 questions, route or flag urgent | `triage_patient` tool | during the call | `server/triage.mjs` |
| 2 | Reminder call the day before | `reminder_call` | day before, 18:00 | `care.mjs` |
| 3 | Missed-call recovery | `missed_recovery` | 2 min after a missed call | `care.mjs` |
| 4 | Two-line brief to the doctor | `doctor_brief` | 60 min before the visit | `care.mjs` |
| 5 | Voice feedback → 1–5 score | `feedback_call` | 2 h after a completed visit | `care.mjs`, `feedback.mjs` |
| 6 | Waitlist auto-fill on a cancellation | `waitlist_offer` | the moment a slot frees | `waitlist.mjs` |
| 7 | Delay broadcast ("30 min late") | `delay_broadcast` | one tap, now | `care.mjs` |
| 8 | UPI advance payment link | `payment_link` | right after booking | `payments.mjs` |
| 9 | Pre-visit intake by voice | `intake_call` | 20 h before the visit | `intake.mjs` |

Voice first, WhatsApp second. `placeCall()` uses Bolna when `BOLNA_API_KEY` and an agent exist;
`notifyPatient()` falls back to WhatsApp/SMS. Both paths record the channel that worked.

---

## 1. Triage — sort, never diagnose

The agent asks at most three questions, one at a time:

1. What is wrong?
2. How many days has it been going on?
3. Any chest pain, breathlessness, heavy bleeding, fainting or a fit?

It then calls `triage_patient` with exactly what the caller said. The rules in `server/triage.mjs`
return:

- **urgency** — `urgent` (a warning sign matched), `soon` (7+ days, high fever, an infant), or
  `routine`;
- **doctor** — the doctor whose speciality matches the symptom words, falling back to the general
  physician;
- **questions** — what is still missing before the sort can be trusted.

Urgent means: tell them to call **108**, then transfer to clinic staff. It never means "book a
routine slot". The result is saved on the appointment as `triage`, so the doctor's brief, the
dashboard and the waitlist all see the same sort.

Why rules and not an LLM: a missed emergency is expensive and a wrong "urgent" is cheap (a phone
call from the clinic). The red-flag list is a plain array the clinic owner can read and change. The
tool description, the prompt and the UI all say the same thing: **sorted, not diagnosed**.

```
POST /api/triage  { "symptoms": "fever and cough", "durationDays": 3, "redFlags": "no" }
-> { "urgency": "routine", "doctorName": "Dr. Anil Sharma", "questions": [...],
     "summary": "Fever and cough for 3 days, no warning signs mentioned. Routed to ...",
     "disclaimer": "Sorted, not diagnosed. A doctor decides what it is." }
```

## 2. Reminder call the day before

At `reminderCallTime` (18:00 by default, clinic time) every patient with an appointment tomorrow
gets a call. The agent calls `get_call_context` first to learn why it is calling, then asks whether
they are coming:

- **yes** → `confirm_reminder` with `decision: "confirmed"` → the appointment shows `reminderRsvp`;
- **another time** → `check_slots`, then `reschedule_appointment`;
- **cannot come** → `confirm_reminder` with `decision: "cancel"`, which cancels and releases the
  slot, which in turn triggers the waitlist (feature 6).

If the phone line is not connected the same task falls back to the WhatsApp reminder that already
existed. The dashboard has a "Reminder call" button on each patient.

## 3. Missed-call recovery

`calls.mjs` emits a `call` event when a call log is written. `care.mjs` listens: if the outcome is
`missed` or `dropped` and there is a phone number, it queues a `missed_recovery` task 2 minutes
later (configurable) with the next three free times. The AI calls back, apologises once and offers
those slots; without a phone line it sends a WhatsApp message with the same times.

## 4. Two-line brief to the doctor

60 minutes before the visit (`BRIEF_LEAD_MIN`) the doctor gets a WhatsApp with exactly two lines:

```
Dr Anil Sharma · 10:30 AM — Rahul Mehta: fever for 3 days, triage soon.
Fever and body ache, 3 days. Allergies: Penicillin. Meds: Paracetamol 500. Payment: paid.
```

It goes to `doctor.phone`, falling back to the clinic's handoff number. If neither exists the task
fails with "Add a WhatsApp number for Dr X in Settings" — it does not silently skip.

## 5. Voice feedback → a score

Two hours after an appointment is marked **completed**, the AI calls and asks how the visit went,
then for a score from 1 to 5, then `record_feedback` with the patient's own words. `feedback.mjs`
normalises whatever was said — "4", "chaar", "theek tha", "bahut accha" — into 1–5, keeps the raw
words, and the Care page shows the average, the distribution and every comment. A score of 2 or
below is flagged as a call worth returning.

Feedback only goes out for appointments the clinic actually marked completed. Nothing is inferred
from the clock.

## 6. Waitlist auto-fill

`db.waitlist` holds patients who wanted a slot the clinic did not have. Cancelling an appointment
emits an event; `offerFreedSlot()` picks the next person — same doctor first, then "any doctor",
urgent before routine — and queues a `waitlist_offer` with the exact freed instant.

The AI calls and offers that slot. `claim_waitlist_slot` accepts or declines:

- **accept** → booked in one synchronous step, so two offers can never fill the same slot twice;
  the entry becomes `filled`;
- **decline** → the slot moves to the next person waiting, and the declined patient stays queued.

The Care page can accept or pass on the clinic's behalf, which is what happens when the call was
only a WhatsApp message.

## 7. Delay broadcast

One tap: choose the doctor, 15/30/45/60 minutes, today or every upcoming visit. Every affected
patient gets a message with the new time. The appointment **keeps its own time** — a delay is not a
reschedule, and rewriting `startsAt` would risk collisions with the next patient. The dashboard
shows a "+30m" chip instead, and the task records what each patient was told.

```
POST /api/care/actions  { "action": "delay-broadcast", "doctorId": "doc-sharma", "minutes": 30 }
-> { "ok": true, "affected": 6, "tasks": ["task-…", …] }
```

## 8. UPI advance payment link

After booking, a small advance (₹100 by default) holds the slot. `payments.mjs` mints a payment
record and hands out:

- a **UPI intent link** — `upi://pay?pa=…&am=100.00&cu=INR&tr=pay-…` — which opens GPay, PhonePe or
  Paytm on the patient's phone;
- a **hosted page** at `/pay/:id` (public, no clinical data on it) with the amount, the UPI id, the
  same button and an "I have paid" button that works without JavaScript.

No card data and no gateway are involved, so there is no PCI scope. Status is honest at every step:

| Status | Means |
| --- | --- |
| `pending` | the link went out, nothing heard back |
| `claimed` | the patient tapped "I have paid" — the clinic still verifies |
| `paid` | the clinic, or a provider webhook, confirmed the money |
| `waived` | the clinic chose not to charge |

`POST /api/payments/webhook?token=…` is there for a real PSP later. Set `CLINIC_UPI_ID` (or the UPI
id in Care settings) or the feature stays off and the agent is told not to promise a link.

## 9. Pre-visit intake by voice

20 hours before the visit the AI calls and asks four things: the problem, how many days, allergies,
current medicines. `save_intake` writes one record per appointment and puts a one-line summary on
the appointment itself:

```
Fever and body ache, 3 days. Allergies: Penicillin. Meds: Paracetamol 500.
```

That line is what the doctor's brief shows and what the Care page shows next to the patient. No
advice, no diagnosis — if a warning sign comes up mid-intake, the emergencies section takes over.

---

## The tools the agent uses

| Tool | What it does |
| --- | --- |
| `triage_patient` | sort to a doctor and an urgency; returns the next question |
| `get_call_context` | why did we call this number, and what may we do |
| `confirm_reminder` | confirmed / reschedule / cancel on a reminder call |
| `claim_waitlist_slot` | accept or decline a freed slot |
| `record_feedback` | 1–5 score plus the patient's words |
| `save_intake` | symptoms, duration, allergies, medicines |
| `send_payment_link` | send the advance link and say whether it went |

## Settings

Everything is in `db.clinic.care` and `db.clinic.payments`, editable from **Care → Settings**:

| Setting | Default | Env |
| --- | --- | --- |
| master switch | on | `CARE_AUTOMATIONS` |
| reminder call time | 18:00 | `REMINDER_CALL_TIME` |
| intake lead | 20 h | `INTAKE_LEAD_HOURS` |
| brief lead | 60 min | `BRIEF_LEAD_MIN` |
| feedback delay | 120 min | `FEEDBACK_DELAY_MIN` |
| recovery delay | 2 min | `RECOVERY_DELAY_MIN` |
| advance amount | ₹100 | `ADVANCE_AMOUNT` |
| UPI id | — | `CLINIC_UPI_ID` |
| UPI payee | clinic name | `CLINIC_UPI_NAME` |
| hosted page base | our own `/pay/:id` | `PAYMENT_LINK_BASE` |
| payment webhook secret | `BOLNA_SECRET` | `PAYMENT_WEBHOOK_SECRET` |

Each automation also has its own on/off switch. Switching one off stops new tasks of that type; it
never pretends an old one was sent.

## Running it

```bash
npm run dev:api          # the scheduler ticks every 60 s: plan, then run what is due
npm test                 # API and Sheets tests, including the care workflows
```

The scheduler (`startCareScheduler`) does two things each minute: `planCare()` walks the
appointments and queues what is due (deduplicated, so running it constantly changes nothing), then
`runDueTasks()` executes what is due. `POST /api/automations/run` does the same on demand, which is
what the **Run queue** button calls.

## What this deliberately does not do

- **Diagnose.** No condition, medicine, dose or test is ever named. Triage sorts; a doctor decides.
- **Invent a slot.** Waitlist offers and reschedules use the booking rules in `domain.mjs`, so the
  overlap guard applies to the AI exactly as it does to the front desk.
- **Rewrite history.** A failed task stays failed with its error until someone retries it. A delay
  does not move an appointment. A claimed payment is not a paid one.
