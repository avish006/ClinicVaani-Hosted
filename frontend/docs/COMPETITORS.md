# What else a clinic could do, and why this is different

> **Verify before you pitch.** The claims below are at the level of product
> category, which is where they are safe. Any competitor can ship a feature
> next week. Before the panel, re-check the three named products and correct
> anything that has moved. Being caught overstating a competitor's gap is
> worse than not drawing the comparison at all.

## The four real alternatives

A clinic owner with an unanswered phone has four options, and we are only
better than each of them in a specific way.

### 1. Hire a receptionist

What most clinics do, and often the right answer.

Costs roughly ₹8,000–12,000 a month in a tier-2 city. Answers one call at a
time, goes home in the evening, takes leave, and cannot hold the phone while
checking a patient in — which is the exact moment the phone rings.

**Where we win:** nights, weekends, and the second simultaneous caller.
**Where they win:** everything that needs judgement, reassurance or a human
voice at a bad moment. We escalate to them rather than replacing them.

### 2. Practice management software — Practo Ray, Eka Care, Docon

Scheduling, records and billing. Mature, widely used, and genuinely good at
what they do.

They assume someone is already at the desk typing. The patient either books
online or a human takes the call and enters it. The phone is still unanswered.

**Where we win:** we answer the phone. We are not trying to replace the EMR.
**Where they win:** records, billing, compliance, and a decade of clinic
workflow we do not have.

A sharp question to be ready for: *why would a clinic not just use Practo's
online booking?* Because the patients who call are the patients who do not
book online. That is the point.

### 3. An IVR menu

Press 1 for appointments, press 2 for timings.

Cheap and already available from any telecom provider. Patients hang up on
them, and a patient who cannot read English menus or does not have a
smartphone gets nothing.

**Where we win:** natural speech, in Hindi, English or Hinglish, with no menu
to learn.
**Where they win:** cost and reliability. An IVR never mishears a name.

### 4. Build on a voice agent platform — Bolna, Sarvam, Vapi, Retell

This is the honest one, because **we build on Bolna ourselves.**

These platforms give you a voice agent that can hold a conversation and call a
webhook. What they do not give you is a clinic. A template agent can read out
opening hours; it cannot be the thing that knows whether 3pm on Thursday is
free, because the schedule lives somewhere it does not control.

**Where we win:** the thing below.
**Where they win:** everything underneath — speech, telephony, turn-taking. We
did not build those and we do not claim to.

## The actual differentiator

Voice, dashboard and WhatsApp write to one schedule, through one availability
check.

Not three integrations kept in sync. One function — `createAppointment` in
`server/domain.mjs` — that the phone agent, the front desk and a patient's
WhatsApp reply all go through, with the slot check and the write in the same
synchronous step so two of them cannot take the same slot.

The consequence a clinic actually feels: reception blocks the doctor's
afternoon, and the agent stops offering those hours on the next call. Nobody
syncs anything. There is no window where the phone is selling a slot the desk
has already closed.

That is the demo, and it is one claim rather than a feature list.

## Two more, worth a line each

**Speech is processed in India.** Sarvam does the STT and TTS. For a clinic
handling health information under the DPDP Act, that is a different answer
from "it goes to a US provider."

**Triage is rule-based, not a model.** Red flags are an explicit list the
clinic owner can read and edit. A wrong "urgent" costs a phone call; a missed
one costs much more. Competitors leaning on an LLM for the same job cannot
show the owner the rule that fired.

## Where we are behind

Say these before the panel finds them.

- One clinic per deployment. No tenancy. See [SCALE.md](SCALE.md).
- No EMR, no billing, no insurance. We are the front desk, not the practice.
- Hindi, English and Hinglish only. India has many more languages and the
  speech provider supports them; we have not validated them.
- No measured pilot. Our numbers come from a hand-graded test campaign, not
  from clinics. See `validation/RESULTS.md`.
