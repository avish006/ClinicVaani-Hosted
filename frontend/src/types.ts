// ---------------------------------------------------------------------------
// ClinicVaani domain types.
// These mirror the shapes the real backend will return, so replacing the mock
// layer in src/lib/api.ts with real REST calls changes nothing in the UI.
// ---------------------------------------------------------------------------

export type Language = "Hindi" | "English" | "Hinglish";

export type CallOutcome =
  | "booked"
  | "faq"
  | "human"
  | "dropped"
  | "missed"
  | "rescheduled"
  | "cancelled";

export type Sentiment = "positive" | "neutral" | "negative";

export type Speaker = "ai" | "patient";

export interface TranscriptLine {
  speaker: Speaker;
  text: string;
  ts: string;
  /** seconds from the start of the call, used to sync the transcript to audio */
  startSec: number;
}

export interface ExtractedDetails {
  name?: string;
  reason?: string;
  slot?: string;
}

export interface Call {
  id: string;
  callerName: string;
  phone: string;
  startedAt: string;
  durationSec: number;
  language: Language;
  outcome: CallOutcome;
  sentiment: Sentiment;
  summary: string;
  transcript: TranscriptLine[];
  extracted: ExtractedDetails;
  needsFollowUp: boolean;
  recordingUrl: string;
  /** the caller's underlying reason for calling, normalised */
  intent: string;
  /** did the agent complete the task without a human? */
  resolved: boolean;
  /** the agent's own confidence in what it heard */
  confidence: number;
  tags: string[];
  /** what the agent actually did on the call */
  aiActions: string[];
}

export type AppointmentStatus =
  | "confirmed"
  | "rescheduled"
  | "cancelled"
  | "completed";

export interface Appointment {
  id: string;
  patientName: string;
  phone: string;
  doctorId: string;
  startsAt: string;
  durationMin: number;
  reason: string;
  status: AppointmentStatus;
  bookedBy: "ai" | "staff";
  whatsappSent: boolean;
  /** How the AI sorted this patient. Sorting only, never a diagnosis. */
  triage?: TriageInfo;
  /** The advance-payment state, when the clinic asks for one. */
  paymentStatus?: PaymentStatus;
  paymentAmount?: number;
  /** Pre-visit intake, collected by voice. */
  intakeId?: string | null;
  intakeSummary?: string;
  /** What the patient said on the reminder call. */
  reminderRsvp?: "confirmed" | "rescheduled" | "cancelled" | null;
  /** Set by a delay broadcast: the doctor is running this late. */
  delayedMinutes?: number;
  feedbackScore?: number;
}

/** `day` follows Date.getDay(): 0 = Sunday. */
export interface AvailabilityBlock {
  day: number;
  start: string;
  end: string;
}

export interface Doctor {
  id: string;
  name: string;
  speciality: string;
  fee: number;
  slotDurationMin: number;
  availability: AvailabilityBlock[];
  /** Where the pre-visit brief goes. Falls back to the clinic's handoff number. */
  phone?: string;
}

export interface FAQ {
  id: string;
  question: string;
  answer: string;
  /** how many times callers asked this */
  hits: number;
}

export interface KnowledgeItem {
  id: string;
  title: string;
  body: string;
  source: "faq" | "document" | "staff";
  updatedAt: string;
}

export interface AgentConfig {
  name: string;
  voice: string;
  speed: number;
  greeting: string;
  fallback: string;
  guardrails: string[];
  recordingConsent: boolean;
}

export interface Escalation {
  phone: string;
  triggers: string[];
}

export interface Clinic {
  name: string;
  address: string;
  phone: string;
  languages: Language[];
  greeting: string;
  faqs: FAQ[];
  escalation: Escalation;
  agent: AgentConfig;
  payments?: PaymentSettings;
  care?: CareSettings;
}

// --- Live operations -------------------------------------------------------

export type LivePhase = "greeting" | "booking" | "question" | "handoff";

export interface LiveCall {
  id: string;
  callerName: string;
  phone: string;
  language: Language;
  intent: string;
  sentiment: Sentiment;
  startedAt: string;
  durationSec: number;
  phase: LivePhase;
  confidence: number;
  /** what the agent is saying right now */
  currentLine: string;
  waveform: number[];
}

// --- Agent quality ---------------------------------------------------------

export interface IntentStat {
  intent: string;
  total: number;
  resolved: number;
  accuracy: number;
}

export interface AgentMetrics {
  resolutionRate: number;
  containmentRate: number;
  avgHandleSec: number;
  humanHandoffs: number;
  needsReview: number;
  reviewQueue: string[];
  accuracyTrend: { label: string; value: number }[];
  intents: IntentStat[];
}

// --- Outbound --------------------------------------------------------------

export type CampaignType = "reminder" | "waitlist" | "recall" | "feedback";
export type CampaignStatus = "active" | "scheduled" | "paused" | "completed";

export interface Campaign {
  id: string;
  name: string;
  type: CampaignType;
  status: CampaignStatus;
  channel: "voice" | "whatsapp";
  audience: number;
  contacted: number;
  connected: number;
  converted: number;
  scheduledAt?: string;
  script: string;
}

// --- Billing ---------------------------------------------------------------

export interface Usage {
  plan: string;
  minutesUsed: number;
  minutesIncluded: number;
  ratePerMinute: number;
  renewsAt: string;
}

export interface OnboardingStep {
  id: string;
  label: string;
  description: string;
  done: boolean;
  to?: string;
}

// --- Dashboard -------------------------------------------------------------

export interface DashboardStats {
  callsToday: number;
  appointmentsBooked: number;
  missedRecovered: number;
  avgDurationSec: number;
  revenueRecovered: number;
  bookedWhileClosed: number;
  trends: {
    callsToday: number;
    appointmentsBooked: number;
    missedRecovered: number;
    avgDurationSec: number;
    revenueRecovered: number;
  };
}

export interface DailyCallsPoint {
  date: string;
  label: string;
  answered: number;
  neededHuman: number;
}

export interface OutcomeSlice {
  key: CallOutcome;
  label: string;
  value: number;
}

/**
 * What the agent costs to run. Money figures are null until the rates are
 * configured, so the dashboard can say "not configured" rather than "₹0".
 */
export interface CostSummary {
  configured: boolean;
  days: number;
  calls: number;
  meanCallSec: number;
  perCallInr: number | null;
  periodInr: number | null;
  monthlyProjectionInr: number | null;
  receptionistMonthlyInr: number | null;
  savingVsReceptionistInr?: number | null;
  note: string;
}

// --- Filters and inputs ----------------------------------------------------

export interface CallFilters {
  search?: string;
  outcome?: CallOutcome | "all";
  language?: Language | "all";
  from?: string;
  to?: string;
  /** only calls the agent could not complete */
  needsReview?: boolean;
}

export interface SavedView {
  id: string;
  label: string;
  filters: CallFilters;
}

export interface AppointmentFilters {
  from?: string;
  to?: string;
  status?: AppointmentStatus | "all";
}

export interface NewAppointmentInput {
  patientName: string;
  phone: string;
  doctorId: string;
  startsAt: string;
  durationMin: number;
  reason: string;
  bookedBy: "ai" | "staff";
}

export interface AgentMessage {
  role: "ai" | "user";
  text: string;
}

export interface AgentTestRun {
  transcript: AgentMessage[];
  verdict: "pass" | "warn" | "fail";
  note: string;
}

// --- Live backend: auth, integrations, the real agent ----------------------

export interface AuthStatus {
  configured?: boolean;
  role?: string;
  utcOffset?: string;
  required: boolean;
  authenticated: boolean;
}

export interface PublicConfig {
  clinicName: string;
  agentName: string;
  /** The real number patients dial, once the phone agent is live. */
  demoPhone: string | null;
  voiceEnabled: boolean;
}

export interface AgentChatReply {
  reply: string;
  /** tools the agent used, e.g. "check_slots" */
  actions: string[];
  escalated: boolean;
  engine: "openai" | "gemini" | "rules";
}

export interface Integrations {
  storage: {
    kind: "sheets" | "file" | "memory" | "workspace";
    ok: boolean;
    detail: string;
    lastSyncAt?: string | null;
    pending?: number;
    sheetUrl?: string;
    serviceAccount?: string;
  };
  bolna: {
    configured: boolean;
    agentId: string | null;
    phoneNumber: string | null;
    publicUrl: string | null;
    secretSet: boolean;
    llm: string;
    voice: string;
    transcriber: string;
    lastSync: { at: string | null; ok: boolean | null; error: string | null };
    wallet: number | null;
  };
  messaging: { configured: boolean; channels: string[]; lastError: string | null };
  llm: { configured: boolean; provider: "openai" | "gemini" | null; model: string | null };
  auth: { required: boolean };
}

// --- Care: triage, outbound work, waitlist, money, answers ----------------

/** routine = book normally, soon = earliest slot, urgent = 108 and a human. */
export type Urgency = "routine" | "soon" | "urgent";

export interface TriageInfo {
  urgency: Urgency;
  speciality: string;
  doctorId: string | null;
  doctorName: string | null;
  redFlags: { id: string; label: string }[];
  /** What still has to be asked before the sort is trustworthy. */
  questions: string[];
  summary: string;
  assessedAt?: string;
}

/** The full sort, with its reasons and the sentence the agent may say. */
export interface TriageResult extends TriageInfo {
  urgencyReasons: string[];
  complete: boolean;
  disclaimer: string;
  script: string;
}

export type PaymentStatus = "unpaid" | "claimed" | "paid" | "waived";

export interface PaymentSettings {
  enabled: boolean;
  upiId: string;
  payeeName: string;
  advanceAmount: number;
  linkBase: string;
}

export interface CareSettings {
  enabled: boolean;
  reminderCalls: boolean;
  intakeCalls: boolean;
  feedbackCalls: boolean;
  recoveryCalls: boolean;
  doctorBriefs: boolean;
  waitlistOffers: boolean;
  advancePayment: boolean;
  reminderCallTime: string;
  briefLeadMin: number;
  feedbackDelayMin: number;
  intakeLeadHours: number;
  recoveryDelayMin: number;
}

export type CareTaskType =
  | "reminder_call"
  | "missed_recovery"
  | "doctor_brief"
  | "feedback_call"
  | "waitlist_offer"
  | "delay_broadcast"
  | "payment_link"
  | "intake_call";

export type CareTaskStatus = "queued" | "running" | "done" | "failed" | "cancelled";

export interface Automation {
  id: string;
  type: CareTaskType;
  status: CareTaskStatus;
  source: "auto" | "staff";
  dueAt: string;
  appointmentId: string | null;
  patientName: string;
  phone: string;
  doctorId: string | null;
  channel: "voice" | "whatsapp" | "sms";
  payload: Record<string, unknown>;
  attempts: number;
  maxAttempts: number;
  outcome: string | null;
  result: string;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export type WaitlistStatus = "waiting" | "offered" | "filled" | "declined" | "expired";

export interface WaitlistEntry {
  id: string;
  patientName: string;
  phone: string;
  /** null means "any doctor" */
  doctorId: string | null;
  reason: string;
  urgency: Urgency;
  notes: string;
  status: WaitlistStatus;
  offeredCount: number;
  lastOfferedAt: string | null;
  createdAt: string;
}

export interface Payment {
  id: string;
  appointmentId: string;
  patientName: string;
  phone: string;
  amount: number;
  status: "pending" | "claimed" | "paid" | "waived" | "expired";
  upiId: string;
  link: string;
  reference: string;
  sentAt: string | null;
  sentChannel: string | null;
  paidAt: string | null;
  createdAt: string;
}

export interface PaymentStats {
  collected: number;
  paidCount: number;
  claimedCount: number;
  claimedAmount: number;
  pendingCount: number;
  pendingAmount: number;
  links: number;
}

export interface FeedbackRecord {
  id: string;
  appointmentId: string | null;
  patientName: string;
  phone: string;
  doctorId: string | null;
  score: number;
  label: string;
  comment: string;
  channel: "voice" | "whatsapp" | "sms" | "staff";
  createdAt: string;
}

export interface IntakeRecord {
  id: string;
  appointmentId: string | null;
  patientName: string;
  phone: string;
  symptoms: string;
  durationDays: number | null;
  allergies: string;
  medicines: string;
  notes: string;
  source: "voice" | "whatsapp" | "staff";
  createdAt: string;
}

export interface CareOverview {
  settings: CareSettings;
  channels: { voice: boolean; messaging: boolean; channels: string[] };
  queue: Record<CareTaskStatus, number>;
  byType: Record<
    CareTaskType,
    { label: string; blurb: string; total: number; queued: number; done: number; failed: number }
  >;
  triage: { urgentToday: number; soonToday: number; triagedTotal: number; urgent: number };
  waitlist: { waiting: number; offered: number; filled: number; declined: number; total: number };
  payments: PaymentStats;
  feedback: { count: number; average: number; low: number };
  intakes: { done: number; today: number; missingToday: number };
  briefs: { sent: number };
  reminders: { sent: number; confirmed: number };
  recovery: { sent: number };
}

export interface CareActionResult {
  ok: boolean;
  task?: Automation;
  affected?: number;
  doctor?: string;
  minutes?: number;
  plan?: { planned: number };
  delivered?: number;
  run?: { ran: number };
  error?: string;
}
