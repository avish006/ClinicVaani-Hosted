# ClinicVaani

ClinicVaani is a multilingual voice receptionist and front desk for small clinics in India. It handles appointment requests in Hindi, English and Hinglish and shows bookings on a staff dashboard.

## Run the demo

From the repository root, with Docker running:

```sh
docker compose up
```

Open the main screen on [http://localhost:3000](http://localhost:3000). The first build downloads the app dependencies. It starts without an `.env` file or API keys. [.env.example](.env.example) lists the optional local port and hosted clinic link.

Select **Log in**, then **Fill demo credentials → Sign in**. The sample username is `demo` and the password is `VaaniDemo2026`. Try booking in **Appointments** or use **Try the agent** for a text walkthrough. Each demo session starts with a fresh sample clinic and lasts up to two hours. Use synthetic patient details. Clinics registered locally persist in the Docker volume.

## Phone calls

- **Outbound test.** From the local demo, open **Settings → Integrations → Open live staff sign-in**. The link opens the hosted clinic, which uses its server-side Bolna key. Sign in with the hosted staff password, then use **Call me** with a number verified in the same Bolna account. Confirm a sample booking aloud and check **Appointments** in the hosted dashboard. [Hosted phone settings](https://clinicvaani-hosted.onrender.com/app/settings?staff=1&tab=integrations) · [Bolna trial rules](https://www.bolna.ai/ai-outbound-calling)
- **Inbound patient calls.** Assign a number from Bolna or a supported carrier to the ClinicVaani agent. Patients can dial that number directly, or dial the clinic's usual number if the clinic forwards calls to it. The hosted demo has no inbound number assigned. [Bolna and Plivo inbound setup](https://docs.plivo.com/docs/audio-streaming/integration-guides/bolna)

## Google Sheets and Calendar

The local and hosted clinics can sync bookings to Google. Keep a separate spreadsheet and calendar for the local test so sample bookings stay out of the live clinic. The sample demo login uses fictional data. To connect Google, use a registered clinic or the live staff account.

[Connect Google Sheets and Calendar](frontend/docs/GO-LIVE.md#2-connect-google-sheets-and-calendar)

## The problem

When a receptionist is checking someone in, the next incoming call can go unanswered. A doctor taking leave creates a second problem: the person answering the phone, the appointment book and the patients already on the schedule all need the same information. A missed update can send a patient to a closed clinic or leave a newly freed slot empty.

## The solution

ClinicVaani gives the voice agent, dashboard and WhatsApp replies a shared set of booking rules. If reception blocks a doctor's afternoon, the phone agent skips those hours. If a patient cancels, the existing waitlist workflow can offer the opening to another patient. On the day of the visit, reception can check in booked patients and walk-ins, while doctors see their own queues.

## What makes it different

The three ways into the schedule — a phone call, the front desk and a patient's WhatsApp reply — are not three integrations kept in sync. They are one function, with the slot check and the write in the same synchronous step, so two of them cannot take the same slot. A test fires two simultaneous bookings and asserts that one gets `201` and the other `409`.

What a clinic feels: reception closes the doctor's afternoon, and the agent stops offering those hours on the very next call. Nothing syncs, and there is no window where the phone is selling a slot the desk has already closed.

| Instead of | What it does not do | What we add |
| --- | --- | --- |
| A receptionist (₹8–12k/month) | One call at a time, office hours only, cannot answer while checking a patient in | Nights, weekends and the second simultaneous caller |
| Practice software (Practo Ray, Eka Care) | Assumes somebody is at the desk to type | Answers the phone. We are not replacing the EMR |
| An IVR menu | Patients hang up; no natural speech | Hindi, English and Hinglish, no menu to learn |
| A voice agent platform (we build on Bolna) | Gives you an agent, not a clinic's schedule | The shared booking guard above |

Two more: speech is processed **in India** (Sarvam), and triage is a rule list the clinic owner can read and edit rather than a model's judgement — a wrong "urgent" costs a phone call, a missed one costs much more. [Full comparison, and where we are behind](frontend/docs/COMPETITORS.md)

## Register a clinic

Open **Register your clinic** on the home page. Create a clinic username and password. Returning clinic users can use **Sign in**. For a demo, open **Sign in**, enter username `demo` and password `VaaniDemo2026`, and select **Sign in**. Each demo login opens an isolated clinic with fictional data for up to two hours. Its phone and external integrations are disabled.

1. Enter the clinic name, reception phone number and the address patients should visit.
2. Enter the first doctor's name, speciality, working days, opening and closing times, and appointment length. Times use India Standard Time.
3. Select **Create clinic and open dashboard**. The calendar starts empty. Book a visit from Appointments or change the hours in Settings.

Existing staff use the original dashboard sign-in. Newly registered clinics have separate records. Phone, messaging and calendar credentials from the original clinic are not provisioned for new clinics.

**Workspace storage.** Registered clinics use the API's configured persistent store. Account lookup keys, sessions and encrypted clinic snapshots use the deployment's stable `AUTH_SECRET` (falling back to `ADMIN_PASSWORD` when unset). Preserve this key with backups; changing it requires a key migration. Run one API replica for this storage model.

## Architecture

![ClinicVaani architecture: patients reach Bolna by phone or the messaging provider by WhatsApp. The dashboard, voice tools and messaging webhooks reach the clinic API, which handles bookings, front desk work and storage.](frontend/docs/architecture.svg)

The connected app runs one API process per clinic. It checks a slot and updates the in-memory schedule synchronously, then persists the change through the configured storage adapter. The standalone HTML preview runs in the browser with sample data. [Architecture notes](frontend/docs/ARCHITECTURE.md) · [API contract](frontend/docs/API-CONTRACT.md)

## Features

| Workflow | What the clinic can do |
| --- | --- |
| Voice reception | Answer routine questions, check availability and book visits. Staff can review calls and transcripts on the dashboard. |
| Doctor leave and holidays | Block a full day or part of a day for one doctor or the entire clinic. Reception must move overlapping bookings before applying a closure. |
| Two-way WhatsApp | Send reminders and accept confirmation, rescheduling and cancellation replies. The API checks the patient's number and rechecks availability before moving a booking. |
| Arrivals and walk-ins | Check patients in, add walk-ins, start and finish consultations, and notify waiting patients of revised estimates. |
| Staff access and change history | Give receptionists, doctors and owners separate accounts. Doctors see their assigned queues. Owners can review who changed bookings or confirmed payments. |
| Follow-up care | Run missed-call recovery, waitlist offers, pre-visit intake, feedback requests and UPI advance tracking. |

## Patient journeys and pilot results

Open **Clinic front desk** in the connected dashboard. Reception and owners see handoffs with the caller’s request, previous attempts, preferred language, callback reference and assignee. Accept a waiting handoff to authorize transfer to the configured staff line. Requests without an available line or a timely acceptance remain in the callback queue.

When a cancellation frees an eligible slot, the next waitlisted patient receives a WhatsApp offer. **Accept** books the opening through the same availability guard used by the voice agent. **Decline** offers it to the next eligible patient. Meta supports buttons and approved templates. Twilio supports quick-reply templates or a typed reply with the offer reference. The registered patient number must match the offer.

Patients can choose Hindi, English or Hinglish during a call. Reception can update the choice, and subsequent reminders, waitlist offers and handoff notes use it. Hindi WhatsApp replies include **पुष्टि**, **बदलें**, **रद्द** and **स्वीकार**.

The owner's **Pilot results** shows a rolling 28-day window with counts and denominators for contacted missed callers who booked within seven days, offered slots refilled and initial queue estimates accurate to within ten minutes. Sample-seeded installations are labelled. The proposed adoption and staff-time targets below still require pilot follow-up and time sampling.

**Recording consent** shows the caller’s decision. With consent-managed Twilio recording configured, an explicit yes starts audio capture. Withdrawal or owner removal hides playback immediately and requests provider deletion. Staff can retry a failed deletion. Automatic carrier recording must be disabled separately before this mode is used. [Provider setup and verification](frontend/docs/PATIENT-JOURNEYS.md)

## Develop with Node.js

**Offline preview.** In `frontend`, run `npm ci` and `npm run build:preview`, then open `dist-preview/clinicvaani-preview.html`.

**Connected dashboard.** Install Node.js 20 or later. From the repository root, start the API in one terminal:

```sh
cd frontend
npm ci
npm run dev:api
```

In a second terminal, change into `frontend`, copy `.env.example` to `.env.local`, and run `npm run dev`. Open [the local dashboard](http://localhost:5173/app) and expand **Clinic front desk**. The example frontend configuration points to the API on port 8787.

For a first walkthrough, add a walk-in, start the consultation and finish it. Then block a future clinic date and check that those hours disappear from the booking dialog. To try role-specific access, set `ADMIN_PASSWORD` on the API, restart it, sign in as the owner and create a doctor account. Live calls and patient messages require provider credentials. [Front desk and WhatsApp setup](frontend/docs/FRONT-DESK.md) · [Voice agent setup](frontend/docs/VOICE-AGENT.md)

Run `npm test` and `npm run build` from `frontend` to check the API, storage behavior, front-desk workflows and production frontend build.

## Potential impact and pilot targets

**Clinic adoption goal: 9 of 10 pilot clinics (90%) continue using ClinicVaani.** For a proposed four-week pilot, count a clinic as retained if it uses ClinicVaani to manage real appointments in the following week. This measures adoption by clinics. Patient booking conversion is tracked separately below.

These figures are proposed targets. Pilot results have yet to be measured.

| Pilot target | How to measure it |
| --- | --- |
| **30% missed-call booking conversion** | For every 100 distinct missed callers who receive a follow-up, aim for 30 to book within seven days. Count each caller once. |
| **50% of eligible cancelled slots refilled** | If 40 slots open while a matching patient is on the waitlist, aim to rebook at least 20 before their scheduled start. |
| **80% of queue estimates within 10 minutes** | For every 100 checked-in patients who start a consultation, aim for at least 80 whose actual wait is within 10 minutes of the estimate given at check-in. |
| **25% less reception time on routine booking tasks** | Compare staff minutes per 100 appointments before and during the pilot on similar clinic days. A baseline of 200 minutes would give a target of 150 minutes. |

## Scalability factors

| As usage grows | Current behavior and next engineering step |
| --- | --- |
| More dashboard traffic | The React build is static and can be served through a CDN. Monitor API latency and request volume separately from asset traffic. |
| Concurrent bookings | The availability guard operates inside one Node.js process. Before adding API replicas, move the overlap check and booking write into a shared database transaction with concurrency control. |
| Larger schedules and longer histories | The API keeps clinic records in memory. For larger datasets, move operational records to indexed database tables, paginate history and define retention periods for transcripts and audit records. |
| Higher messaging volume | Provider quotas and delivery failures affect reminders and queue updates. A durable job queue with retry limits, deduplication and delivery monitoring would support larger campaigns. |
| Multiple clinics | The current deployment represents one clinic. A shared multi-clinic service would need tenant-scoped records, credentials and access checks throughout the API and storage layer. |

## Deployment

[Data protection and the DPDP Act](frontend/docs/DATA-PROTECTION.md) · [Scaling past one clinic](frontend/docs/SCALE.md) · [Competitors, and where we are behind](frontend/docs/COMPETITORS.md) · [Demo runbook](frontend/docs/DEMO.md) · [Validation harness](validation/README.md)

The [Render blueprint](render.yaml) serves the dashboard and Node.js API at the same HTTPS origin. The host's environment holds the provider credentials. Configure persistent storage before using it for clinic records. [Deployment guide](frontend/docs/GO-LIVE.md)
