# Data protection

What ClinicVaani collects, why, how long it keeps it, and who else sees it.

India's Digital Personal Data Protection Act 2023 applies to this system. The
clinic is the Data Fiduciary — it decides what is collected and why — and
ClinicVaani is a Data Processor acting on the clinic's instructions. A clinic
deploying this is responsible for the notice it gives patients and for the
lawful basis it relies on. This document is what we can state about the
software.

Health information is the sensitive end of personal data, and much of what a
receptionist hears is health information. The design tries to collect as
little of it as the job allows.

## What is collected

| Data | Why | Where it lives |
| --- | --- | --- |
| Mobile number | It identifies the patient across calls, confirms a WhatsApp reply really came from them, and is how the clinic calls back | Appointment and call records |
| Name | So the clinic knows who is arriving | Appointment and call records |
| Reason for visit, in the patient's words | Routing to the right doctor and the urgency sort | Appointment record, triage fields |
| Call transcript | Staff review of what the agent said and agreed | Call record, **deleted after 90 days** |
| Call audio | Only with explicit spoken consent | The telephony provider, not our database |
| Intake answers, feedback, payment status | The care workflows the clinic turned on | Their own tables |

Not collected: no diagnosis, no prescription, no medical history beyond what
the caller volunteers as a reason for the visit, no payment card details. The
UPI flow hands off to the patient's own UPI app and we store only whether an
advance settled.

## Retention

| Data | Kept |
| --- | --- |
| Call transcripts and recording links | 90 days, then deleted automatically (`RETENTION_TRANSCRIPT_DAYS`) |
| Call records with the transcript removed | Kept — the clinic needs its own operational history |
| Appointments | Kept as the clinic's medical-administrative record |
| Intake answers, feedback, payments | Until erased |

The purge runs daily and on startup. It is idempotent, so a second run finds
nothing to do, and it is covered by tests.

## Audio consent

Recording is **off by default**. The agent asks before it starts, accepts a
refusal and carries on with the call. Consent is recorded against the call, so
the clinic can show what was agreed.

Withdrawal hides playback at once and asks the provider to delete the file; a
failed deletion can be retried from the dashboard. Automatic carrier-side
recording must be disabled separately before consent-managed recording is used
— otherwise the carrier is recording regardless of what the patient said, and
the consent flow is theatre.

## Erasure

`POST /api/patients/:phone/erase`, owner only.

Calls and past appointments are kept as counted rows with the person removed:
once a row is about nobody, the clinic's own record of how many calls it
handled last month is no longer personal data. Waitlist entries, intake
answers, feedback and payment records are deleted outright.

Erasure refuses while the patient has an upcoming appointment, and says so.
Cancelling someone's visit silently in order to satisfy a deletion request is
the more harmful of the two outcomes. Cancel first, then erase.

`GET /api/patients/:phone/data` answers "what do you hold about me" as counts,
without putting the data back on the wire.

The audit log records that an erasure happened and how much it covered, but
not the number. A deletion log that keeps the identifier has not deleted
anything.

## Who else processes the data

| Processor | What it sees | Where |
| --- | --- | --- |
| Bolna | Call audio and transcript, orchestration | India |
| Sarvam AI | Speech to text and text to speech | **India** |
| Google (Gemini) | Transcript text for the call summary | Region depends on the API tier |
| Google (Sheets) | The clinic's records, if Sheets storage is used | Google Workspace |
| Meta or Twilio | Patient number and message content for WhatsApp and SMS | Meta: global. Twilio: region depends on account |

Speech is processed in India. That is a deliberate choice and a real
difference from building on US speech providers.

Google Sheets as the system of record is a pilot-scale decision made because
clinic staff already work in spreadsheets. It puts patient data in the
clinic's Google Workspace, under whatever terms that account carries. A clinic
with stricter requirements should run the file store or move to Postgres;
see [SCALE.md](SCALE.md).

## Security

- Dashboard sign-in with scrypt-hashed staff passwords and signed, expiring
  tokens. Ten failed attempts on one address and username locks that pair out
  for fifteen minutes.
- Every WhatsApp webhook is signature-verified — Meta by
  `x-hub-signature-256`, Twilio by `x-twilio-signature` with sender and
  recipient checked — and all comparisons are timing-safe.
- The webhook URL carries a token derived from the shared secret that opens
  nothing but the webhook, so a URL in a log cannot be used to book or cancel.
- Patient phone numbers are never written to logs. They are replaced by a
  stable salted reference so a support thread can still follow one patient
  through a log without identifying them.
- Recordings are proxied, never linked directly, with a media-type allowlist
  and a redirect cap.
- Credentials live in environment variables. There are none in the repository.

## What is not done

Stated plainly rather than left for someone to find:

- No encryption at rest beyond what Google Sheets or the host filesystem
  provides.
- No formal data-processing agreement with the clinic. A real deployment needs
  one.
- No consent receipt sent to the patient. Consent is recorded on our side
  only.
- No breach-notification procedure.
- Access control is three roles — owner, doctor, receptionist. It is not
  per-record.
