# Demo runbook

Seven minutes. One story, told once, with nothing in it that has not been
rehearsed. Everything the product does that is not in this script is a bullet
on a slide, not screen time.

## Before you start

- [ ] API is on a plan that does not sleep. Check the cold-start figure from
      `node validation/latency.mjs` — if the first request takes seconds, the
      panel's first call times out and the demo is over before it starts.
      Run it after the service has been idle twenty minutes, or the number is
      meaningless: a warm service answers in milliseconds either way.
- [ ] API is in the Singapore region. Measured from Delhi, an Oregon instance
      adds about 300 ms to every slot lookup, and the agent does two to four
      of those per booking while the caller waits. Render cannot move a
      service between regions, so this has to be right before demo day.
- [ ] `GET /health` returns `ok` from the venue's network, not just yours.
- [ ] The phone you will hold up is charged, on silent, and already has the
      WhatsApp thread open.
- [ ] Dashboard is signed in, on Overview, zoomed enough to read from the back.
- [ ] Backup video is on the laptop, not in the cloud.
- [ ] A second phone has the number dialled and ready, in case the first fails.

## The story

**1. The problem, in one sentence.** The receptionist is checking someone in,
the phone rings, nobody answers, that patient calls the next clinic.

**2. Dial the number.** Book an appointment in Hinglish. Keep it short — one
booking, first slot offered, do not improvise.

**3. Turn to the dashboard.** The call and the appointment are already there.
Say the line that matters: the agent and the front desk are reading and writing
the same schedule, through the same availability check.

**4. Hold up the phone.** The WhatsApp confirmation has arrived.

**5. Block the doctor's afternoon** from the dashboard, in front of them.

**6. Dial again and ask for an afternoon slot.** The agent no longer offers
those hours. This is the whole product in one beat, and it is the moment to
stop talking and let it land.

## The resilience beat, if you have time

Only if the first six beats ran clean and you are inside five minutes.

Take the LLM away — unset `GEMINI_API_KEY` (or `OPENAI_API_KEY`) and restart,
or pull the API key in the provider console — then ask the agent the
consultation fee.

It still answers, from the clinic's own data, because the fallback is
rule-based rather than another model. `server/agent/brain.mjs` drops to
`rulesReply` the moment a model call throws.

Two tests cover exactly this, one per provider, under "the agent survives the
model going down" in `server/test.mjs`. If the live version misbehaves, show
the tests instead — the claim is the same and the evidence is stronger.

## What to say when something breaks

Do not narrate the failure and do not apologise twice. Say what happened, say
what the system does about it, move on:

- **Call does not connect** — switch to the second phone. If that fails, go to
  the backup video and keep talking over it.
- **Agent mishears a name** — this is in the data; quote the measured name
  accuracy from `validation/RESULTS.md` and say the agent reads names back for
  exactly this reason.
- **WhatsApp does not arrive** — a messaging failure never fails a booking.
  The appointment is real, `whatsappSent` records the truth, and SMS is the
  fallback. Show the appointment on the dashboard.
- **Dashboard is slow** — show the p95 from the latency run and say which
  number you are looking at.

## Questions, and who answers

| Question | Answer in one line |
| --- | --- |
| Two callers, one slot, same second? | The check and the write happen with no await between them; there is a test that fires both and asserts one 201 and one 409. |
| Chest pain? | Red flags are an explicit rule list the clinic owner can read and edit, not a model's judgement, and they escalate to 108 and a human. |
| Google Sheets for medical records? | Deliberate for one clinic because staff already live in spreadsheets. Postgres migration path is designed; see SCALE.md. |
| Cost per clinic? | From measured call lengths and real provider rates — see the cost panel. |
| Who built what? | Each person answers for their own area, without notes. |

## Afterwards

Write down every question you could not answer cleanly. Those are the mentor
sessions between 1 and 4 December.
