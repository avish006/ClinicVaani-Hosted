# Clinic front desk

Start the API and configure the frontend's VITE_API_BASE_URL as described in the frontend README. Open **Clinic front desk** above the dashboard. The standalone preview uses sample data. Staff access, patient messaging and shared queue state require the running API.

## Clinic hours and arrivals

Choose a date and a doctor or the entire clinic. Leave both time fields empty for a full day. All booking times are in the clinic's configured time zone. Move overlapping bookings before applying a closure. The booking dialogs and phone agent use the updated availability. Reopen a block to restore the doctor's usual hours.

Reception can check in a scheduled patient or enter a walk-in's name, phone and doctor. Each doctor can start one consultation at a time. Finishing a scheduled consultation completes the appointment. Updating a doctor's delay sends each waiting patient their current estimated wait and reports the number accepted by the messaging provider.

## Sign-in and history

Set ADMIN_PASSWORD on the API and restart. Sign in with the username blank for the bootstrap owner. Under **Staff accounts**, create named reception, doctor or owner accounts with an initial password of at least 12 characters. Each doctor account needs a doctor assignment. Disabling an account revokes its current sessions. Create a fresh account to replace its credentials. Owners can review recent booking, payment and desk actions under **Recent change history**. Limit access to the underlying JSON file or spreadsheet to trusted administrators.

## WhatsApp replies

Use a dedicated WhatsApp number for the clinic. Use the same provider and sender for reminders and their inbound webhook.

- **Twilio** — Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_WHATSAPP_FROM and TWILIO_REPLY_URL. Set TWILIO_REPLY_URL to the exact external HTTPS address ending in /api/whatsapp/twilio. Configure the sender's incoming messaging webhook to POST to that address.
- **Meta** — Set META_WA_TOKEN, META_WA_PHONE_NUMBER_ID, META_WA_APP_SECRET and META_WA_VERIFY_TOKEN. Register the public HTTPS endpoint ending in /api/whatsapp/meta, provide the matching verification token and subscribe to messages. Configure an approved appointment reminder template with the existing four body parameters. Include the instructions “Reply CONFIRM, MOVE or CANCEL” in the approved template. If a number has multiple bookings, ClinicVaani replies with booking references.

Patients use the same WhatsApp number recorded on their booking. CONFIRM confirms the appointment, MOVE returns available times and CANCEL asks for explicit confirmation. The patient can copy a suggested MOVE command to choose a time. Each change rechecks availability and uses the existing cancellation and waitlist workflows. Incoming requests require a valid provider signature. Delivery depends on the clinic's provider credentials, sender registration and approved templates.

Run npm test from the frontend folder for the booking, store and desk workflow tests.
