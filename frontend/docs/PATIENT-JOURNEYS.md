# Patient journeys

## Connect the voice agent

Configure Bolna and synchronize the updated agent from Settings. Set a staffed escalation number. The request_handoff and recording_choice tool requests bind the call identifier to the provider's call_sid. Confirm that the chosen integration resolves that variable. For outbound calls, get_call_context includes the saved language preference. The in-dashboard agent simulator is a dry run.

When reception accepts within the 60-second live window, the voice agent checks the ticket and invokes the configured transfer tool. If the patient hangs up or the transfer is unavailable, reception can claim the callback, contact the patient and mark the ticket resolved. The handoff panel refreshes every five seconds while open.

## Connect WhatsApp

Follow the signed webhook setup in [FRONT-DESK.md](FRONT-DESK.md). Enable care automations and waitlist offers. Register both language variants used by your clinic. For business-initiated Meta waitlist offers set META_WA_WAITLIST_TEMPLATE to an approved template with one text body parameter and two quick replies, Accept and Decline, in that order. Inside an open service window the API can send interactive reply buttons directly. META_WA_EN_LANG selects the approved English locale, default en_US. Hindi uses hi. Hinglish uses the configured template locale.

For Twilio, configure TWILIO_WAITLIST_HINDI_SID, TWILIO_WAITLIST_ENGLISH_SID and TWILIO_WAITLIST_HINGLISH_SID with approved Content SIDs. Template variable 1 is the offer text. Variables 2 and 3 are the Accept and Decline button payloads. Plain-text fallback uses ACCEPT or DECLINE followed by the offer reference where provider messaging rules permit. Incoming requests must be signed and sent to the clinic number.

## Consent-managed audio

Use a Twilio voice line controlled by the clinic. Disable automatic call recording at the carrier and voice-agent platform, and verify that an opted-out test call creates no provider audio. Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_CONSENT_RECORDING=true on the API. Enable the consent question in the agent settings. Other carriers can serve calls with managed audio disabled. Confirm the Bolna execution webhook includes telephony_data.call_sid or provider_call_id for matching playback to a call.

The app starts a Twilio recording after explicit consent, proxies managed audio only and requests deletion after withdrawal. Consent applies per call. Removing audio does not remove the call log or transcript. Legacy and unsolicited recording links are excluded from playback. Historical recordings created outside this mode must be managed at their original provider. Owners can retry a provider deletion from Clinic front desk while the recording reference remains.

## Validate a deployment

1. Call the clinic, select Hindi, ask for reception and verify the request and prior attempts appear. Accept the handoff and verify both sides can hear each other. Repeat with reception unavailable and claim the callback.
2. Join the waitlist with a test number, cancel another future appointment, and tap Accept. Retry the same button. Verify one booking and the pilot metric. Repeat with Decline and a second waiting patient.
3. Check in a test visitor and start a consultation. Inspect the initial wait metric and its denominator.
4. Test refusal, consent, playback, withdrawal and deletion with the carrier console open. Verify provider-side removal and replay a late call webhook to check that audio stays hidden.

Run npm test from frontend for the local API, simulated Sheets, signed message, voice-tool, recording-provider and file persistence tests. Carrier acceptance, audio quality, approved WhatsApp templates and actual handset delivery require a configured provider account.
