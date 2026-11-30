// ---------------------------------------------------------------------------
// Runtime configuration, read once from the environment.
// Every integration switches on when its variables are present and stays off
// (with an honest status in GET /api/integrations) when they are not.
// See server/.env.example for the full list with explanations.
// ---------------------------------------------------------------------------

import { readFileSync } from "node:fs";
import { loadEnv } from "./env.mjs";

loadEnv();

const env = (k, fallback = "") => (process.env[k] ?? "").trim() || fallback;
const bool = (k, fallback = false) => {
  const v = env(k).toLowerCase();
  if (!v) return fallback;
  return v === "1" || v === "true" || v === "yes";
};

function googleCredentials() {
  const raw = env("GOOGLE_SERVICE_ACCOUNT_JSON");
  const file = env("GOOGLE_SERVICE_ACCOUNT_JSON_FILE");
  if (raw || file) {
    try {
      const text = raw
        ? (raw.startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8"))
        : readFileSync(file, "utf8");
      const { client_email, private_key } = JSON.parse(text);
      if (typeof client_email !== "string" || !client_email || typeof private_key !== "string" || !private_key) {
        throw new Error("The Google credential is missing its service-account email or private key.");
      }
      return { email: client_email, privateKey: private_key };
    } catch {
      console.warn("[config] Could not load the Google service-account JSON or secret file.");
    }
  }
  const email = env("GOOGLE_SERVICE_ACCOUNT_EMAIL");
  const privateKey = env("GOOGLE_PRIVATE_KEY").replace(/\\n/g, "\n");
  return email && privateKey ? { email, privateKey } : null;
}

export const config = {
  port: Number(env("PORT", "8787")),
  corsOrigins: env("CORS_ORIGINS", "*")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),

  /** Public HTTPS base URL of this API. Bolna needs it for tools and the webhook. */
  publicUrl: env("PUBLIC_URL", env("RENDER_EXTERNAL_URL")).replace(/\/+$/, ""),

  /**
   * Believe X-Forwarded-For when working out the caller's address. Turn this
   * on behind Render, Railway or any other proxy, and leave it off otherwise:
   * an unproxied server that trusts the header lets anyone forge an address
   * and walk straight past the rate limits.
   */
  trustProxy: bool("TRUST_PROXY", false),

  /** Call transcripts are deleted once they are older than this. 0 keeps them. */
  retentionTranscriptDays: Number(env("RETENTION_TRANSCRIPT_DAYS", "90")),

  /**
   * What a call actually costs, for the running total on the dashboard.
   * Unset by default: the figure reads "not configured" rather than zero,
   * because a zero on a cost panel is a claim nobody made on purpose.
   */
  cost: {
    perMinuteInr: Number(env("COST_PER_MINUTE_INR", "0")),
    perCallInr: Number(env("COST_PER_CALL_INR", "0")),
    /** What the clinic pays a receptionist, for the comparison. */
    receptionistMonthlyInr: Number(env("RECEPTIONIST_MONTHLY_INR", "0")),
  },

  /** Clinic time zone. India has no DST, so a fixed offset is exact. */
  timezone: env("CLINIC_TIMEZONE", "Asia/Kolkata"),
  utcOffset: env("CLINIC_UTC_OFFSET", "+05:30"),

  auth: {
    /** When set, the dashboard must log in with this password. */
    adminPassword: env("ADMIN_PASSWORD"),
    secret: env("AUTH_SECRET") || env("ADMIN_PASSWORD"),
    tokenTtlHours: Number(env("AUTH_TOKEN_TTL_HOURS", "720")),
  },

  store: {
    /** sheets | file | memory. Defaults to sheets when credentials exist, else file. */
    kind: env("STORE"),
    dataFile: env("DATA_FILE"),
    seedDemo: bool("SEED_DEMO_DATA", false),
  },

  sheets: {
    id: env("SHEET_ID"),
    credentials: googleCredentials(),
    refreshSec: Number(env("SHEETS_REFRESH_SEC", "60")),
  },

  bolna: {
    apiKey: env("BOLNA_API_KEY"),
    apiBase: env("BOLNA_API_BASE", "https://api.bolna.ai").replace(/\/+$/, ""),
    agentId: env("BOLNA_AGENT_ID"),
    /** Shared secret Bolna sends on tool calls (Bearer) and the webhook (?token=). */
    secret: env("BOLNA_SECRET"),
    phoneNumber: env("BOLNA_PHONE_NUMBER"),
    telephonyProvider: env("BOLNA_TELEPHONY_PROVIDER", "plivo"),
    llmProvider: env("BOLNA_LLM_PROVIDER", "google"),
    llmModel: env("BOLNA_LLM_MODEL", "gemini-2.5-flash"),
    ttsModel: env("BOLNA_TTS_MODEL", "bulbul:v3"),
    ttsVoice: env("BOLNA_TTS_VOICE", "priya"),
    sttModel: env("BOLNA_STT_MODEL", "saaras:v4"),
    language: env("BOLNA_LANGUAGE", "hi"),
    /** Push prompt changes to Bolna whenever the clinic, doctors or FAQs change. */
    autoSync: bool("BOLNA_AUTO_SYNC", true),
  },

  /** Dashboard chat agent and call summaries. OpenAI wins when both are set. */
  openai: {
    apiKey: env("OPENAI_API_KEY"),
    model: env("OPENAI_MODEL", "gpt-5-mini"),
  },

  gemini: {
    apiKey: env("GEMINI_API_KEY"),
    model: env("GEMINI_MODEL", "gemini-3.5-flash-lite"),
  },

  messaging: {
    meta: {
      token: env("META_WA_TOKEN"),
      phoneNumberId: env("META_WA_PHONE_NUMBER_ID"),
      template: env("META_WA_TEMPLATE"),
      templateLang: env("META_WA_TEMPLATE_LANG", "en"),
    },
    twilio: {
      accountSid: env("TWILIO_ACCOUNT_SID"),
      authToken: env("TWILIO_AUTH_TOKEN"),
      whatsappFrom: env("TWILIO_WHATSAPP_FROM"),
      smsFrom: env("TWILIO_SMS_FROM"),
    },
    /** Daily WhatsApp/SMS reminder for tomorrow's appointments, clinic time "HH:mm". */
    reminderTime: env("REMINDER_TIME", "18:00"),
  },

  /**
   * The advance payment link. A UPI id is all it needs: the link opens GPay,
   * PhonePe or Paytm on the patient's phone. Set a hosted page (Razorpay,
   * Cashfree, ...) in PAYMENT_LINK_BASE if the clinic would rather use one.
   */
  payments: {
    upiId: env("CLINIC_UPI_ID"),
    payeeName: env("CLINIC_UPI_NAME"),
    advanceAmount: Number(env("ADVANCE_AMOUNT", "100")) || 0,
    linkBase: env("PAYMENT_LINK_BASE"),
    /** Shared secret for a provider's payment webhook (falls back to BOLNA_SECRET). */
    webhookSecret: env("PAYMENT_WEBHOOK_SECRET") || env("BOLNA_SECRET"),
  },

  /** Care automations: when each one fires. All can be overridden per clinic. */
  care: {
    enabled: bool("CARE_AUTOMATIONS", true),
    reminderCallTime: env("REMINDER_CALL_TIME", "18:00"),
    briefLeadMin: Number(env("BRIEF_LEAD_MIN", "60")) || 60,
    feedbackDelayMin: Number(env("FEEDBACK_DELAY_MIN", "120")) || 120,
    intakeLeadHours: Number(env("INTAKE_LEAD_HOURS", "20")) || 20,
    recoveryDelayMin: Number(env("RECOVERY_DELAY_MIN", "2")) || 2,
  },
};

export const integrations = {
  sheets: () => Boolean(config.sheets.id && config.sheets.credentials),
  bolna: () => Boolean(config.bolna.apiKey),
  gemini: () => Boolean(config.gemini.apiKey),
  openai: () => Boolean(config.openai.apiKey),
  /** Any LLM for the dashboard chat and call analysis. */
  llm: () => Boolean(config.openai.apiKey || config.gemini.apiKey),
  meta: () => Boolean(config.messaging.meta.token && config.messaging.meta.phoneNumberId),
  twilio: () => Boolean(config.messaging.twilio.accountSid && config.messaging.twilio.authToken),
};
