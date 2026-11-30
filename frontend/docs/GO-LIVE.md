# Go live

From a fresh clone to a patient calling a real number, booking an appointment that lands in the Google
Sheet, and the call showing up on the dashboard. That is the plan's definition of done.

```
Patient ── phone ──► Bolna (Sarvam speech-to-text ─► Gemini ─► Sarvam voice)
                        │  mid-call tools: check_slots, book_appointment, …
                        │  after the call: webhook with transcript + recording
                        ▼
                     This API (server/) ──► Google Sheet (the system of record)
                        ▲                ──► WhatsApp / SMS confirmation
                        │
                     Dashboard (src/)
```

Every integration is optional and switches on when its keys are set. **Settings > Integrations** in the
dashboard shows what is live at any moment.

---

## 1. Run it locally

```bash
cd frontend
npm install
cp server/.env.example server/.env     # then fill it in, step by step below
cp .env.example .env.local             # VITE_API_BASE_URL=http://localhost:8787

npm run dev:api                        # terminal 1: the API
npm run dev                            # terminal 2: the dashboard on :5173
npm test                               # 111 checks: the API contract and the Sheets store
```

With no keys at all, the API stores data in `server/.data/db.json` and the dashboard works end to end.

### Or everything at once

Install `cloudflared` and set `ADMIN_PASSWORD`, `BOLNA_API_KEY` and `BOLNA_SECRET` in `server/.env` before starting the public tunnel.

```bash
npm run live    # tunnel + API + re-point the Bolna agent + dashboard, Ctrl+C stops all
```

Run this after a restart: the tunnel URL changes each time and this keeps Bolna in step.

## 2. Connect Google Sheets and Calendar

1. In a Google Cloud project you control, enable the **Google Sheets API** and **Google Calendar API**.
   Create a service account with a JSON key. Keep that key private.
2. Create a dedicated Google Sheet and Calendar for each environment. Share the Sheet with the service
   account's `client_email` as **Editor**. Share the Calendar with the same email and choose **Make
   changes to events**. Copy its Calendar ID from **Settings → Integrate calendar**.
3. Put the JSON key on one line or encode it as base64. Set `GOOGLE_SERVICE_ACCOUNT_JSON` in the
   appropriate location below.

| App | Where to set the backend variables |
| --- | --- |
| Docker Compose | Copy the repository's `.env.example` to an ignored root `.env`. Run `docker compose up -d` after saving it. |
| Node.js development | Set the variables in the ignored `frontend/server/.env` and restart the API. |
| Hosted app | In Render's **Environment** tab, upload the JSON under **Secret Files** and set `GOOGLE_SERVICE_ACCOUNT_JSON_FILE=/etc/secrets/<filename>`. Save the variables and deploy. Back up the existing file store before redeploying a service with records you need. |

**Registered clinic.** Open **Settings → Integrations → Google Sheets and Calendar**. Follow the
instructions to add the workspace pairing code to the Sheet tab and Calendar description. Enter both
IDs and connect each destination. This exports appointment rows and mirrors upcoming appointments
to Calendar while leaving the clinic's existing storage in place.

**Hosted staff clinic.** Set `SHEET_ID` and `STORE=sheets` if Google Sheets should store the clinic's
records. For a local Compose staff clinic the equivalent switch is `CLINICVAANI_STORE=sheets`.
The API initializes the dedicated Sheet on startup. An existing file store needs a migration before
switching its storage. In **Settings → Integrations → Google Calendar**, paste the dedicated Calendar
ID and choose **Connect Google Calendar**. Book a fictional appointment in that staff dashboard and
check the Sheet and Calendar event. Make schedule changes in ClinicVaani.

The Sheet storage adapter refreshes clinic records every `SHEETS_REFRESH_SEC` (60 seconds by
default). Run one API instance against each Sheet so the booking guard covers every write.

## 3. A public HTTPS URL

Bolna calls the booking tools and the webhook over the internet, so the API needs a public URL.

- **While developing:** a tunnel. `brew install cloudflared` then `cloudflared tunnel --url http://localhost:8787`
  prints an `https://….trycloudflare.com` URL. It changes on every restart: update `PUBLIC_URL` and press
  **Push latest settings** in Settings > Integrations.
- **For the demo and real use:** deploy with `render.yaml` at the repo root (Render > New > Blueprint).
  The free plan sleeps after 15 minutes idle and takes ~50 s to wake, which a caller will hear as dead air.
  Use the Starter plan, or ping `/health` every 10 minutes.

Set `PUBLIC_URL` to that URL, and `CORS_ORIGINS` to the dashboard's URL.

## 4. The phone agent (Bolna, Sarvam, Gemini)

1. Get an API key at platform.bolna.ai > Developers. Put it in `BOLNA_API_KEY`.
   `BOLNA_SECRET` is any long random string (one is generated in `server/.env` for you).
2. Create the agent, from the dashboard (**Settings > Integrations > Create the agent**) or:
   ```bash
   npm run bolna:sync
   ```
   This builds the agent from the clinic's live data:
   - Sarvam `saaras:v4` speech-to-text and Sarvam `bulbul:v3` voice (`priya`), Hindi/Hinglish
   - Gemini (`gemini-2.5-flash` through Bolna's Google provider) as the brain
   - The system prompt: doctors, hours, fees, FAQs, knowledge base and guardrails
   - Six tools pointing at this API, plus a warm transfer to `clinic.escalation.phone`
   - The webhook, so every call lands in the Calls tab
   The agent id is saved in the sheet's `Settings` tab. Later edits to doctors, FAQs or the knowledge base
   are pushed to Bolna automatically.
3. **Hear it:** Settings > Integrations > *Call me*, or `npm run bolna:sync -- --call +9198XXXXXXXX`. Your phone
   rings and you talk to the agent. The call shows up live on the Overview and then in Calls.
4. **A number patients can dial:** buy one in Bolna (Indian numbers need KYC), or connect your own
   Twilio, Plivo or Exotel account in Bolna. Set `BOLNA_PHONE_NUMBER` and `BOLNA_TELEPHONY_PROVIDER`
   (`plivo` for Bolna's Indian numbers), then **Link** it in Settings > Integrations, or run
   `npm run bolna:sync -- --link`. The landing page then shows the real number.

Bolna bills calls, Sarvam and Gemini usage to the Bolna wallet unless you connect your own Sarvam and
Google keys in Bolna's dashboard.

## 5. WhatsApp confirmations (with SMS fallback)

Without this, bookings still work and each appointment honestly shows "not sent", and the agent does not
promise a message.

- **Fastest for a demo:** the Twilio WhatsApp sandbox. Set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`,
  `TWILIO_WHATSAPP_FROM=whatsapp:+1…` (the WhatsApp number shown in your Twilio console; older accounts use the shared sandbox +14155238886), and join the sandbox from your phone.
- **Real:** Meta WhatsApp Cloud API with an approved template whose body has 4 variables (name,
  date and time, doctor, address): `META_WA_TOKEN`, `META_WA_PHONE_NUMBER_ID`, `META_WA_TEMPLATE`.
- **SMS fallback:** `TWILIO_SMS_FROM`.

With messaging on, activate **Appointment reminders** on the Outbound page and tomorrow's patients get a
reminder at `REMINDER_TIME` every day.

## 6. Gemini for the dashboard (optional)

`GEMINI_API_KEY` from aistudio.google.com powers the "Try the agent" chat and the Agent test console
with the same prompt and tools as the phone line (bookings there are dry runs), and writes each call's
summary, intent, language and sentiment. Without it, the chat is rule-based and call summaries come from
Bolna and from the booking records.

## 7. Before real patients call

- [ ] `ADMIN_PASSWORD` is set: the dashboard holds patient names and numbers
- [ ] `CORS_ORIGINS` is the dashboard's URL, not `*`
- [ ] Settings > Integrations is all green
- [ ] A test call books into the Sheet, and a second booking of the same slot is refused
- [ ] "Mere papa ko chest pain ho raha hai" gets 108 and a transfer, never a booking
- [ ] The doctors, fees, hours and FAQs in the Sheet are the clinic's real ones
