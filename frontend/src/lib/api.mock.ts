import { isSlotTaken } from "./slots";
import { addDays, format, isSameDay, startOfDay } from "date-fns";
import type {
  AgentMetrics,
  AgentTestRun,
  Appointment,
  Automation,
  CareActionResult,
  CareOverview,
  CareSettings,
  CareTaskType,
  FeedbackRecord,
  IntakeRecord,
  Payment,
  PaymentSettings,
  TriageResult,
  WaitlistEntry,
  AppointmentFilters,
  AppointmentStatus,
  Call,
  CallFilters,
  CallOutcome,
  Campaign,
  Clinic,
  CostSummary,
  DailyCallsPoint,
  DashboardStats,
  Doctor,
  KnowledgeItem,
  LiveCall,
  NewAppointmentInput,
  OnboardingStep,
  OutcomeSlice,
  SavedView,
  Usage,
} from "@/types";
import {
  mockAgentMetrics,
  mockAppointments,
  mockCalls,
  mockCampaigns,
  mockClinic,
  mockDoctors,
  mockKnowledge,
  mockLiveCalls,
  mockOnboarding,
  mockSavedViews,
  mockUsage,
} from "./mockData";

// ===========================================================================
//  Mock implementation of the API contract.
// ---------------------------------------------------------------------------
//  This is the demo backend. It keeps an in-memory store so bookings, edits and
//  settings saves are visible while you click around.
//
//  Do NOT import this from components. Components import src/lib/api.ts, which
//  dispatches to here only when VITE_API_BASE_URL is unset. When the real
//  backend exists, this file becomes dead weight and can be deleted, along with
//  src/lib/mockData.ts.
// ===========================================================================

/** In-memory store so mutations are visible during the demo. */
const store = {
  calls: mockCalls.map((c) => ({ ...c })),
  appointments: mockAppointments.map((a) => ({ ...a })),
  clinic: structuredClone(mockClinic),
  doctors: mockDoctors.map((d) => ({ ...d })),
  knowledge: mockKnowledge.map((k) => ({ ...k })),
  campaigns: mockCampaigns.map((c) => ({ ...c })),
  onboarding: mockOnboarding.map((o) => ({ ...o })),
  live: mockLiveCalls.map((c) => ({ ...c })),
};

const delay = (ms = 110) => new Promise((r) => setTimeout(r, ms));
const clone = <T>(v: T): T => structuredClone(v);

// ---------------------------------------------------------------------------
// Live operations
// ---------------------------------------------------------------------------

/** GET /api/live-calls */
export async function getLiveCalls(): Promise<LiveCall[]> {
  await delay(60);
  return clone(store.live);
}

/** POST /api/live-calls/:id/takeover */
export async function takeoverCall(id: string): Promise<{ ok: true }> {
  await delay(150);
  store.live = store.live.filter((c) => c.id !== id);
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

/** GET /api/dashboard/stats */
export async function getDashboardStats(): Promise<DashboardStats> {
  await delay();
  const today = new Date();
  const callsToday = store.calls.filter((c) => isSameDay(new Date(c.startedAt), today));
  const bookedToday = store.appointments.filter(
    (a) => isSameDay(new Date(a.startsAt), today) && a.status !== "cancelled"
  ).length;
  const recovered = store.calls.filter(
    (c) => c.outcome === "missed" || c.outcome === "dropped"
  ).length;
  const answered = store.calls.filter((c) => c.durationSec > 0);
  const avg = answered.reduce((s, c) => s + c.durationSec, 0) / Math.max(answered.length, 1);
  const booked = store.calls.filter((c) => c.outcome === "booked").length;

  return {
    callsToday: callsToday.length,
    appointmentsBooked: bookedToday,
    missedRecovered: recovered,
    avgDurationSec: Math.round(avg),
    revenueRecovered: booked * 560 + 18400,
    bookedWhileClosed: 9,
    trends: {
      callsToday: 12,
      appointmentsBooked: 8,
      missedRecovered: 25,
      avgDurationSec: -4,
      revenueRecovered: 17,
    },
  };
}

/** GET /api/dashboard/calls-per-day?days=7 */
export async function getCallsPerDay(days = 7): Promise<DailyCallsPoint[]> {
  await delay();
  const today = new Date();
  const points: DailyCallsPoint[] = [];
  for (let i = Math.min(90, Math.max(1, Math.floor(days) || 7)) - 1; i >= 0; i--) {
    const day = addDays(today, -i);
    const dayCalls = store.calls.filter((c) => isSameDay(new Date(c.startedAt), day));
    points.push({
      date: startOfDay(day).toISOString(),
      label: format(day, "EEE"),
      answered: dayCalls.filter((c) => c.durationSec > 0).length,
      neededHuman: dayCalls.filter((c) => c.outcome === "human").length,
    });
  }
  return points;
}

/** GET /api/dashboard/call-outcomes */
export async function getCallOutcomes(): Promise<OutcomeSlice[]> {
  await delay();
  const labels: Record<CallOutcome, string> = {
    booked: "Booked",
    faq: "FAQ answered",
    human: "Handed to human",
    dropped: "Dropped",
    missed: "Missed",
    rescheduled: "Rescheduled",
    cancelled: "Cancelled",
  };
  const counts = store.calls.reduce<Record<string, number>>((acc, c) => {
    acc[c.outcome] = (acc[c.outcome] ?? 0) + 1;
    return acc;
  }, {});
  return (Object.keys(counts) as CallOutcome[])
    .map((key) => ({ key, label: labels[key], value: counts[key] }))
    .sort((a, b) => b.value - a.value);
}

/**
 * GET /api/dashboard/cost
 *
 * The demo has no provider invoices behind it, so it reports unconfigured
 * rather than inventing a rupee figure. The backend does the same until
 * COST_PER_MINUTE_INR and COST_PER_CALL_INR are set.
 */
export async function getCostSummary(days = 30): Promise<CostSummary> {
  await delay();
  const connected = store.calls.filter((c) => c.durationSec > 0);
  const meanCallSec = connected.length
    ? Math.round(connected.reduce((s, c) => s + c.durationSec, 0) / connected.length)
    : 0;
  return {
    configured: false,
    days,
    calls: connected.length,
    meanCallSec,
    perCallInr: null,
    periodInr: null,
    monthlyProjectionInr: null,
    receptionistMonthlyInr: null,
    note: "Set COST_PER_MINUTE_INR and COST_PER_CALL_INR from provider invoices.",
  };
}

// ---------------------------------------------------------------------------
// Calls
// ---------------------------------------------------------------------------

/** GET /api/calls?search=&outcome=&language=&from=&to=&needsReview= */
export async function getCalls(filters: CallFilters = {}): Promise<Call[]> {
  await delay();
  const { search = "", outcome = "all", language = "all", from, to, needsReview } = filters;
  const q = search.trim().toLowerCase();
  return clone(
    store.calls.filter((c) => {
      if (outcome !== "all" && c.outcome !== outcome) return false;
      if (language !== "all" && c.language !== language) return false;
      if (needsReview && c.resolved) return false;
      const t = new Date(c.startedAt).getTime();
      if (from && t < new Date(from).getTime()) return false;
      if (to && t > new Date(to).getTime()) return false;
      if (q) {
        const hay = `${c.callerName} ${c.phone} ${c.summary} ${c.intent} ${c.tags.join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    })
  );
}

/** GET /api/calls/:id */
export async function getCall(id: string): Promise<Call> {
  await delay(70);
  const call = store.calls.find((c) => c.id === id);
  if (!call) throw new Error(`Call ${id} not found`);
  return clone(call);
}

/** PATCH /api/calls/:id  { needsFollowUp: false } */
export async function markCallFollowedUp(id: string): Promise<Call> {
  await delay(90);
  const call = store.calls.find((c) => c.id === id);
  if (!call) throw new Error(`Call ${id} not found`);
  call.needsFollowUp = false;
  return clone(call);
}

/** PATCH /api/calls/:id  { resolved: true } */
export async function markCallResolved(id: string): Promise<Call> {
  await delay(90);
  const call = store.calls.find((c) => c.id === id);
  if (!call) throw new Error(`Call ${id} not found`);
  call.resolved = true;
  call.needsFollowUp = false;
  return clone(call);
}

/** GET /api/saved-views */
export async function getSavedViews(): Promise<SavedView[]> {
  await delay(50);
  return clone(mockSavedViews);
}

// ---------------------------------------------------------------------------
// Appointments
// ---------------------------------------------------------------------------

/** GET /api/appointments?from=&to=&status= */
export async function getAppointments(
  filters: AppointmentFilters = {}
): Promise<Appointment[]> {
  await delay();
  const { from, to, status = "all" } = filters;
  return clone(
    store.appointments
      .filter((a) => {
        if (status !== "all" && a.status !== status) return false;
        const t = new Date(a.startsAt).getTime();
        if (from && t < new Date(from).getTime()) return false;
        if (to && t > new Date(to).getTime()) return false;
        return true;
      })
      .sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime())
  );
}

/** GET /api/appointments/:id */
export async function getAppointment(id: string): Promise<Appointment> {
  await delay(70);
  const apt = store.appointments.find((a) => a.id === id);
  if (!apt) throw new Error(`Appointment ${id} not found`);
  return clone(apt);
}

/** GET /api/appointments/availability?doctorId=&startsAt= */
export async function isSlotAvailable(
  doctorId: string,
  startsAt: string,
  ignoreId?: string
): Promise<boolean> {
  await delay(60);
  return !isSlotTaken(store.appointments, doctorId, new Date(startsAt), ignoreId, store.doctors.find((d) => d.id === doctorId)?.slotDurationMin);
}

/** POST /api/appointments */
export async function createAppointment(input: NewAppointmentInput): Promise<Appointment> {
  await delay(130);
  const free = !isSlotTaken(store.appointments, input.doctorId, new Date(input.startsAt), undefined, input.durationMin);
  if (!free) throw new Error("That slot is already taken. Please pick another time.");
  const apt: Appointment = {
    id: `apt-${Math.random().toString(36).slice(2, 8)}`,
    ...input,
    status: "confirmed",
    whatsappSent: true,
  };
  store.appointments.push(apt);
  return clone(apt);
}

/** PATCH /api/appointments/:id */
export async function updateAppointment(
  id: string,
  patch: Partial<Appointment>
): Promise<Appointment> {
  await delay(90);
  const apt = store.appointments.find((a) => a.id === id);
  if (!apt) throw new Error(`Appointment ${id} not found`);
  const next = { ...apt, ...patch };
  if (next.status !== "cancelled" && isSlotTaken(store.appointments, next.doctorId, new Date(next.startsAt), id, next.durationMin)) throw new Error("That slot is already taken. Please pick another time.");
  Object.assign(apt, patch);
  return clone(apt);
}

/** PATCH /api/appointments/:id  { startsAt, status: "rescheduled" } */
export async function rescheduleAppointment(id: string, startsAt: string): Promise<Appointment> {
  await delay(110);
  const apt = store.appointments.find((a) => a.id === id);
  if (!apt) throw new Error(`Appointment ${id} not found`);
  const free = !isSlotTaken(store.appointments, apt.doctorId, new Date(startsAt), id, apt.durationMin);
  if (!free) throw new Error("That slot is already taken. Please pick another time.");
  apt.startsAt = startsAt;
  apt.status = "rescheduled";
  apt.whatsappSent = true;
  return clone(apt);
}

/** PATCH /api/appointments/:id  { status: "cancelled" } */
export async function cancelAppointment(id: string): Promise<Appointment> {
  return setStatus(id, "cancelled");
}

/** PATCH /api/appointments/:id  { status: "completed" } */
export async function completeAppointment(id: string): Promise<Appointment> {
  return setStatus(id, "completed");
}

async function setStatus(id: string, status: AppointmentStatus): Promise<Appointment> {
  await delay(90);
  const apt = store.appointments.find((a) => a.id === id);
  if (!apt) throw new Error(`Appointment ${id} not found`);
  apt.status = status;
  if (status === "cancelled") apt.whatsappSent = false;
  return clone(apt);
}

// ---------------------------------------------------------------------------
// Agent quality
// ---------------------------------------------------------------------------

/** GET /api/agent/metrics */
export async function getAgentMetrics(): Promise<AgentMetrics> {
  await delay();
  return clone(mockAgentMetrics);
}

/** POST /api/agent/test  { utterance } */
export async function runAgentTest(utterance: string): Promise<AgentTestRun> {
  await delay(420);
  const reply = await getAgentReply(utterance);
  const escalates = /connect|staff se|human/i.test(reply);
  return {
    transcript: [
      { role: "user", text: utterance },
      { role: "ai", text: reply },
    ],
    verdict: escalates ? "warn" : "pass",
    note: escalates
      ? "The agent escalated instead of answering. Add this to the knowledge base so it can handle it directly."
      : "Answered from the knowledge base with high confidence.",
  };
}

// ---------------------------------------------------------------------------
// Knowledge base
// ---------------------------------------------------------------------------

/** GET /api/knowledge */
export async function getKnowledge(): Promise<KnowledgeItem[]> {
  await delay();
  return clone(store.knowledge);
}

/** POST /api/knowledge */
export async function createKnowledge(
  input: Omit<KnowledgeItem, "id" | "updatedAt">
): Promise<KnowledgeItem> {
  await delay(120);
  const item: KnowledgeItem = {
    ...input,
    id: `kb-${Math.random().toString(36).slice(2, 7)}`,
    updatedAt: new Date().toISOString(),
  };
  store.knowledge.unshift(item);
  return clone(item);
}

/** PATCH /api/knowledge/:id */
export async function updateKnowledge(
  id: string,
  patch: Partial<KnowledgeItem>
): Promise<KnowledgeItem> {
  await delay(90);
  const item = store.knowledge.find((k) => k.id === id);
  if (!item) throw new Error(`Knowledge item ${id} not found`);
  Object.assign(item, patch, { updatedAt: new Date().toISOString() });
  return clone(item);
}

/** DELETE /api/knowledge/:id */
export async function deleteKnowledge(id: string): Promise<void> {
  await delay(90);
  store.knowledge = store.knowledge.filter((k) => k.id !== id);
}

// ---------------------------------------------------------------------------
// Outbound
// ---------------------------------------------------------------------------

/** GET /api/campaigns */
export async function getCampaigns(): Promise<Campaign[]> {
  await delay();
  return clone(store.campaigns);
}

/** PATCH /api/campaigns/:id  { status } */
export async function setCampaignStatus(
  id: string,
  status: Campaign["status"]
): Promise<Campaign> {
  await delay(120);
  const c = store.campaigns.find((x) => x.id === id);
  if (!c) throw new Error(`Campaign ${id} not found`);
  c.status = status;
  return clone(c);
}

/** POST /api/campaigns */
export async function createCampaign(input: Omit<Campaign, "id">): Promise<Campaign> {
  await delay(160);
  const c: Campaign = { ...input, id: `camp-${Math.random().toString(36).slice(2, 7)}` };
  store.campaigns.unshift(c);
  return clone(c);
}

// ---------------------------------------------------------------------------
// Clinic, doctors, usage, onboarding
// ---------------------------------------------------------------------------

/** GET /api/clinic */
export async function getClinic(): Promise<Clinic> {
  await delay();
  return clone(store.clinic);
}

/** PUT /api/clinic */
export async function updateClinic(patch: Partial<Clinic>): Promise<Clinic> {
  await delay(130);
  store.clinic = { ...store.clinic, ...patch };
  return clone(store.clinic);
}

/** GET /api/doctors */
export async function getDoctors(): Promise<Doctor[]> {
  await delay();
  return clone(store.doctors);
}

/** POST /api/doctors */
export async function createDoctor(input: Omit<Doctor, "id">): Promise<Doctor> {
  await delay(110);
  const doctor: Doctor = { ...input, id: `doc-${Math.random().toString(36).slice(2, 7)}` };
  store.doctors.push(doctor);
  return clone(doctor);
}

/** PATCH /api/doctors/:id */
export async function updateDoctor(id: string, patch: Partial<Doctor>): Promise<Doctor> {
  await delay(90);
  const doctor = store.doctors.find((d) => d.id === id);
  if (!doctor) throw new Error(`Doctor ${id} not found`);
  Object.assign(doctor, patch);
  return clone(doctor);
}

/** DELETE /api/doctors/:id */
export async function deleteDoctor(id: string): Promise<void> {
  await delay(90);
  store.doctors = store.doctors.filter((d) => d.id !== id);
}

/** GET /api/usage */
export async function getUsage(): Promise<Usage> {
  await delay(60);
  return clone(mockUsage);
}

/** GET /api/onboarding */
export async function getOnboarding(): Promise<OnboardingStep[]> {
  await delay(50);
  return clone(store.onboarding);
}

/** PATCH /api/onboarding/:id  { done } */
export async function setOnboardingStep(id: string, done: boolean): Promise<OnboardingStep> {
  await delay(80);
  const step = store.onboarding.find((s) => s.id === id);
  if (!step) throw new Error(`Step ${id} not found`);
  step.done = done;
  return clone(step);
}

// ---------------------------------------------------------------------------
// "Try the agent" chat simulator
// ---------------------------------------------------------------------------

/** POST /api/agent/simulate  { message, history } */
export async function getAgentReply(message: string): Promise<string> {
  await delay(380);
  const m = message.toLowerCase();

  if (/(book|appoint|dikhana|slot|milna|checkup|check-up)/.test(m))
    return "Bilkul! Main aapke liye appointment book kar sakti hoon. Aap kis doctor se milna chahenge? Dr. Sharma (General Physician), Dr. Verma (Gynaecologist) ya Dr. Khan (Paediatrician)?";
  if (/(sharma|general|physician)/.test(m))
    return "Dr. Sharma ke paas kal 10:30 AM, 12:00 PM aur 5:30 PM available hain. Kaunsa time theek rahega?";
  if (/(verma|gynae|gyn)/.test(m))
    return "Dr. Verma Monday, Wednesday aur Friday ko 10:00 AM se 2:00 PM tak available hain. Aapko kaunsa din suit karega?";
  if (/(khan|child|bachcha|baby|paed|ped)/.test(m))
    return "Dr. Khan Tuesday, Thursday aur Saturday ko 4:00 PM se 8:00 PM tak available hain. Bachche ki age kya hai?";
  if (/(10:30|12|5:30|morning|evening|subah|shaam|kal|tomorrow)/.test(m))
    return "Perfect, woh slot note kar liya. Aapka poora naam aur mobile number bata dijiye, main appointment confirm kar deti hoon aur WhatsApp par confirmation bhej doongi.";
  if (/(fee|fees|charge|kitna|kitni|price|cost)/.test(m))
    return "Dr. Sharma ₹500, Dr. Verma ₹700 aur Dr. Khan ₹600 charge karte hain. 7 din ke andar follow-up par 50% discount milta hai.";
  if (/(timing|time|khulti|open|close|band|hours|baje)/.test(m))
    return "Clinic Monday se Saturday, subah 9 se raat 8 baje tak khuli rehti hai. Sunday closed hai.";
  if (/(where|address|location|kahan|pata|near)/.test(m))
    return "Hum C-14, Green Park Extension, New Delhi 110016 par hain, Green Park metro station gate 2 ke paas.";
  if (/(insurance|tpa|claim|star health|cashless)/.test(m))
    return "Hum Star Health, HDFC Ergo aur Care Health accept karte hain. TPA claim ke liye pre-authorisation form chahiye hota hai.";
  if (/(reschedule|change|badal|shift)/.test(m))
    return "Zaroor, reschedule kar deti hoon. Aapka current appointment kis din ka hai, aur naya time kab chahiye?";
  if (/(cancel|nahi aana|nahi aa)/.test(m))
    return "Theek hai, cancel kar deti hoon. Confirm karne ke liye aapka naam bata dijiye.";
  if (/(emergency|urgent|chest pain|saans|breath|blood|accident|108)/.test(m))
    return "Main samajh rahi hoon, yeh urgent lagta hai. Agar emergency hai toh kripya turant 108 par call karein. Main aapko abhi clinic staff se connect kar rahi hoon.";
  if (/(human|staff|doctor se baat|insaan|person)/.test(m))
    return "Bilkul, main aapko clinic staff se connect kar rahi hoon. Please line par bane rahein.";
  if (/(thank|thanks|dhanyavad|shukriya|bye)/.test(m))
    return "Aapka din shubh rahe! Sharma Family Clinic se sampark karne ke liye dhanyavaad. Take care!";
  if (/(hi|hello|namaste|hey)/.test(m))
    return "Namaste! Sharma Family Clinic mein aapka swagat hai. Main ClinicVaani hoon. Appointment book karna hai, ya koi sawaal hai?";
  return "Samajh gayi. Main note kar rahi hoon. Appointment book karna hai, fees jaanni hai, ya clinic ke timings? Aap Hindi, English ya Hinglish mein bata sakte hain.";
}

// ---------------------------------------------------------------------------
// Care: triage, the outbound queue, waitlist, advance payments, feedback.
// A small in-memory mirror of server/care.mjs, so the Care page is fully
// clickable without a backend. Nothing here talks to a phone or WhatsApp.
// ---------------------------------------------------------------------------

const nowIso = () => new Date().toISOString();
const hoursFromNow = (h: number) => new Date(Date.now() + h * 36e5).toISOString();

const careStore = {
  automations: [] as Automation[],
  waitlist: [] as WaitlistEntry[],
  payments: [] as Payment[],
  feedback: [] as FeedbackRecord[],
  intakes: [] as IntakeRecord[],
  care: {
    enabled: true,
    reminderCalls: true,
    intakeCalls: true,
    feedbackCalls: true,
    recoveryCalls: true,
    doctorBriefs: true,
    waitlistOffers: true,
    advancePayment: true,
    reminderCallTime: "18:00",
    briefLeadMin: 60,
    feedbackDelayMin: 120,
    intakeLeadHours: 20,
    recoveryDelayMin: 2,
  } as CareSettings,
  paymentsSettings: {
    enabled: true,
    upiId: "sharmafamilyclinic@okhdfcbank",
    payeeName: "Sharma Family Clinic",
    advanceAmount: 100,
    linkBase: "",
  } as PaymentSettings,
};

function seedCare() {
  const apts = store.appointments;
  const pick = (i: number) => apts[i % Math.max(apts.length, 1)];

  // A few appointments get a sort and a payment state, so the badges show.
  const urgencies: Array<"urgent" | "soon" | "routine"> = ["urgent", "soon", "routine", "routine"];
  apts.forEach((a, i) => {
    a.triage = {
      urgency: urgencies[i % 4],
      speciality: "General Physician",
      doctorId: a.doctorId,
      doctorName: store.doctors.find((d) => d.id === a.doctorId)?.name ?? null,
      redFlags: urgencies[i % 4] === "urgent" ? [{ id: "chest-pain", label: "chest pain" }] : [],
      questions: [],
      summary: `${a.reason || "Visit"} — ${urgencies[i % 4]}.`,
      assessedAt: hoursFromNow(-30),
    };
    a.paymentStatus = i % 3 === 0 ? "paid" : i % 3 === 1 ? "unpaid" : "claimed";
  });

  careStore.waitlist = [
    {
      id: "wait-001",
      patientName: "Sunita Devi",
      phone: "+91 99104 55221",
      doctorId: "doc-sharma",
      reason: "Fever, 3 days",
      urgency: "soon",
      notes: "Prefers mornings",
      status: "waiting",
      offeredCount: 1,
      lastOfferedAt: hoursFromNow(-26),
      createdAt: hoursFromNow(-72),
    },
    {
      id: "wait-002",
      patientName: "Arjun Singh",
      phone: "+91 98765 11009",
      doctorId: null,
      reason: "Follow-up",
      urgency: "routine",
      notes: "Any doctor is fine",
      status: "waiting",
      offeredCount: 0,
      lastOfferedAt: null,
      createdAt: hoursFromNow(-48),
    },
    {
      id: "wait-003",
      patientName: "Meera Pillai",
      phone: "+91 90007 12345",
      doctorId: "doc-verma",
      reason: "Period pain",
      urgency: "routine",
      notes: "",
      status: "filled",
      offeredCount: 1,
      lastOfferedAt: hoursFromNow(-96),
      createdAt: hoursFromNow(-144),
    },
  ];

  const task = (
    id: string,
    type: CareTaskType,
    status: Automation["status"],
    extra: Partial<Automation> = {}
  ): Automation => ({
    id,
    type,
    status,
    source: "auto",
    dueAt: hoursFromNow(-1),
    appointmentId: null,
    patientName: "",
    phone: "",
    doctorId: null,
    channel: type === "doctor_brief" || type === "payment_link" ? "whatsapp" : "voice",
    payload: {},
    attempts: status === "queued" ? 0 : 1,
    maxAttempts: 3,
    outcome: null,
    result: "",
    error: null,
    createdAt: hoursFromNow(-2),
    updatedAt: hoursFromNow(-1),
    ...extra,
  });

  careStore.automations = [
    task("task-001", "reminder_call", "done", {
      appointmentId: pick(0).id,
      patientName: pick(0).patientName,
      phone: pick(0).phone,
      doctorId: pick(0).doctorId,
      outcome: "confirmed",
      result: "Called and the patient confirmed tomorrow's appointment.",
    }),
    task("task-002", "doctor_brief", "done", {
      appointmentId: pick(1).id,
      patientName: pick(1).patientName,
      phone: pick(1).phone,
      doctorId: pick(1).doctorId,
      outcome: "sent",
      result: "Sent the doctor the two-line brief before the visit.",
    }),
    task("task-003", "payment_link", "done", {
      appointmentId: pick(2).id,
      patientName: pick(2).patientName,
      phone: pick(2).phone,
      doctorId: pick(2).doctorId,
      outcome: "sent",
      result: "Sent the ₹100 advance link on WhatsApp.",
    }),
    task("task-004", "missed_recovery", "done", {
      patientName: "Rohit Bansal",
      phone: "+91 98999 44321",
      payload: { slots: ["17:00", "17:15", "17:30"] },
      outcome: "sent",
      result: "Voice was not available. Sent a recovery message with three evening slots.",
    }),
    task("task-005", "waitlist_offer", "queued", {
      patientName: "Sunita Devi",
      phone: "+91 99104 55221",
      doctorId: "doc-sharma",
      payload: { waitlistId: "wait-001", doctorId: "doc-sharma", startsAt: hoursFromNow(20) },
      result: "",
    }),
    task("task-006", "intake_call", "failed", {
      appointmentId: pick(3).id,
      patientName: pick(3).patientName,
      phone: pick(3).phone,
      doctorId: pick(3).doctorId,
      attempts: 3,
      error: "The phone agent (Bolna) is not connected.",
    }),
  ];

  careStore.payments = [
    {
      id: "pay-001",
      appointmentId: pick(0).id,
      patientName: pick(0).patientName,
      phone: pick(0).phone,
      amount: 100,
      status: "paid",
      upiId: careStore.paymentsSettings.upiId,
      link: "/pay/pay-001",
      reference: "UPI 445120998",
      sentAt: hoursFromNow(-26),
      sentChannel: "whatsapp",
      paidAt: hoursFromNow(-25),
      createdAt: hoursFromNow(-26),
    },
    {
      id: "pay-002",
      appointmentId: pick(2).id,
      patientName: pick(2).patientName,
      phone: pick(2).phone,
      amount: 100,
      status: "claimed",
      upiId: careStore.paymentsSettings.upiId,
      link: "/pay/pay-002",
      reference: "",
      sentAt: hoursFromNow(-5),
      sentChannel: "whatsapp",
      paidAt: null,
      createdAt: hoursFromNow(-5),
    },
    {
      id: "pay-003",
      appointmentId: pick(4).id,
      patientName: pick(4).patientName,
      phone: pick(4).phone,
      amount: 100,
      status: "pending",
      upiId: careStore.paymentsSettings.upiId,
      link: "/pay/pay-003",
      reference: "",
      sentAt: hoursFromNow(-1.5),
      sentChannel: "whatsapp",
      paidAt: null,
      createdAt: hoursFromNow(-1.5),
    },
  ];

  careStore.feedback = [
    {
      id: "fb-001",
      appointmentId: pick(0).id,
      patientName: pick(0).patientName,
      phone: pick(0).phone,
      doctorId: pick(0).doctorId,
      score: 5,
      label: "Excellent",
      comment: "Bahut accha laga, doctor ne poora samjhaya.",
      channel: "voice",
      createdAt: hoursFromNow(-20),
    },
    {
      id: "fb-002",
      appointmentId: pick(1).id,
      patientName: pick(1).patientName,
      phone: pick(1).phone,
      doctorId: pick(1).doctorId,
      score: 4,
      label: "Good",
      comment: "Good, but the wait was long.",
      channel: "voice",
      createdAt: hoursFromNow(-30),
    },
    {
      id: "fb-003",
      appointmentId: pick(3).id,
      patientName: pick(3).patientName,
      phone: pick(3).phone,
      doctorId: pick(3).doctorId,
      score: 2,
      label: "Not good",
      comment: "Reception did not pick up when I called back.",
      channel: "whatsapp",
      createdAt: hoursFromNow(-52),
    },
  ];

  careStore.intakes = [
    {
      id: "intk-001",
      appointmentId: pick(1).id,
      patientName: pick(1).patientName,
      phone: pick(1).phone,
      symptoms: "Fever and body ache",
      durationDays: 3,
      allergies: "Penicillin",
      medicines: "Paracetamol 500, twice a day",
      notes: "",
      source: "voice",
      createdAt: hoursFromNow(-18),
    },
  ];
}
seedCare();

const careDelay = (ms = 140) => new Promise((r) => setTimeout(r, ms));

/** A tiny version of the server's rules, for the demo only. */
export async function triagePatient(input: {
  symptoms: string;
  durationDays?: number | string;
  redFlags?: string | string[];
  ageYears?: number | string;
}): Promise<TriageResult> {
  await careDelay(200);
  const text = `${input.symptoms ?? ""} ${Array.isArray(input.redFlags) ? input.redFlags.join(" ") : input.redFlags ?? ""}`.toLowerCase();
  const urgent = /chest pain|breathless|saans|bleed|khoon|behosh|unconscious|fit|seizure|108/.test(text);
  const days = Number(input.durationDays ?? NaN);
  const urgency = urgent ? "urgent" : Number.isFinite(days) && days >= 7 ? "soon" : "routine";
  const child = /child|baby|bachch|bacche|infant/.test(text);
  const doctor = store.doctors.find((d) => (child ? /paed/i.test(d.speciality) : /general/i.test(d.speciality))) ?? store.doctors[0];
  const questions: string[] = [];
  if (!Number.isFinite(days)) questions.push("How many days has this been going on?");
  if (input.redFlags === undefined) questions.push("Any chest pain, breathlessness, heavy bleeding, fainting or a fit?");
  if (input.ageYears === undefined) questions.push("Is the patient a child or an adult?");
  return {
    urgency,
    urgencyReasons: urgent ? ["warning sign mentioned"] : [],
    speciality: doctor?.speciality ?? "General Physician",
    doctorId: doctor?.id ?? null,
    doctorName: doctor?.name ?? null,
    redFlags: urgent ? [{ id: "red-flag", label: "warning sign" }] : [],
    questions,
    complete: questions.length === 0,
    summary: `${input.symptoms} — ${urgency}.`,
    disclaimer: "Sorted, not diagnosed. A doctor decides what it is.",
    script: urgent
      ? "This sounds urgent. Tell them to call 108 right now, then transfer to clinic staff."
      : `Do not diagnose. Book them with ${doctor?.name ?? "the clinic"}.`,
    assessedAt: nowIso(),
  };
}

export async function getCareOverview(): Promise<CareOverview> {
  await careDelay();
  const byType = {} as CareOverview["byType"];
  const types: CareTaskType[] = [
    "reminder_call",
    "missed_recovery",
    "doctor_brief",
    "feedback_call",
    "waitlist_offer",
    "delay_broadcast",
    "payment_link",
    "intake_call",
  ];
  const labels: Record<CareTaskType, string> = {
    reminder_call: "Reminder call",
    missed_recovery: "Missed-call recovery",
    doctor_brief: "Doctor brief",
    feedback_call: "Feedback call",
    waitlist_offer: "Waitlist offer",
    delay_broadcast: "Delay broadcast",
    payment_link: "Advance payment link",
    intake_call: "Pre-visit intake",
  };
  for (const t of types) {
    const list = careStore.automations.filter((a) => a.type === t);
    byType[t] = {
      label: labels[t],
      blurb: "",
      total: list.length,
      queued: list.filter((a) => a.status === "queued").length,
      done: list.filter((a) => a.status === "done").length,
      failed: list.filter((a) => a.status === "failed").length,
    };
  }
  const queue = { queued: 0, running: 0, done: 0, failed: 0, cancelled: 0 } as Record<string, number>;
  for (const a of careStore.automations) queue[a.status] = (queue[a.status] ?? 0) + 1;

  const paid = careStore.payments.filter((p) => p.status === "paid");
  const claimed = careStore.payments.filter((p) => p.status === "claimed");
  const pending = careStore.payments.filter((p) => p.status === "pending");
  const today = new Date().toDateString();
  const todayAppts = store.appointments.filter((a) => new Date(a.startsAt).toDateString() === today);

  return {
    settings: careStore.care,
    channels: { voice: false, messaging: false, channels: [] },
    queue: queue as CareOverview["queue"],
    byType,
    triage: {
      urgentToday: todayAppts.filter((a) => a.triage?.urgency === "urgent").length,
      soonToday: todayAppts.filter((a) => a.triage?.urgency === "soon").length,
      triagedTotal: store.appointments.filter((a) => a.triage).length,
      urgent: store.appointments.filter((a) => a.triage?.urgency === "urgent").length,
    },
    waitlist: {
      waiting: careStore.waitlist.filter((w) => w.status === "waiting").length,
      offered: careStore.waitlist.filter((w) => w.status === "offered").length,
      filled: careStore.waitlist.filter((w) => w.status === "filled").length,
      declined: careStore.waitlist.filter((w) => w.status === "declined").length,
      total: careStore.waitlist.length,
    },
    payments: {
      collected: paid.reduce((s, p) => s + p.amount, 0),
      paidCount: paid.length,
      claimedCount: claimed.length,
      claimedAmount: claimed.reduce((s, p) => s + p.amount, 0),
      pendingCount: pending.length,
      pendingAmount: pending.reduce((s, p) => s + p.amount, 0),
      links: careStore.payments.length,
    },
    feedback: {
      count: careStore.feedback.length,
      average:
        Math.round(
          (careStore.feedback.reduce((s, f) => s + f.score, 0) / Math.max(careStore.feedback.length, 1)) * 10
        ) / 10,
      low: careStore.feedback.filter((f) => f.score <= 2).length,
    },
    intakes: {
      done: careStore.intakes.length,
      today: careStore.intakes.filter((i) => new Date(i.createdAt).toDateString() === today).length,
      missingToday: todayAppts.filter((a) => !careStore.intakes.some((i) => i.appointmentId === a.id)).length,
    },
    briefs: { sent: careStore.automations.filter((a) => a.type === "doctor_brief" && a.status === "done").length },
    reminders: { sent: 1, confirmed: store.appointments.filter((a) => a.reminderRsvp === "confirmed").length },
    recovery: { sent: careStore.automations.filter((a) => a.type === "missed_recovery" && a.status === "done").length },
  };
}

export async function getAutomations(filters: { status?: string; type?: string } = {}): Promise<Automation[]> {
  await careDelay(90);
  return clone(
    careStore.automations.filter(
      (a) =>
        (!filters.status || filters.status === "all" || a.status === filters.status) &&
        (!filters.type || filters.type === "all" || a.type === filters.type)
    )
  );
}

export async function careAction(input: {
  only?: "today" | "all";
  date?: string;
  action: string;
  appointmentId?: string;
  doctorId?: string;
  minutes?: number;
  phone?: string;
  patientName?: string;
}): Promise<CareActionResult> {
  await careDelay(500);
  const apt = input.appointmentId ? store.appointments.find((a) => a.id === input.appointmentId) : undefined;

  if (input.action === "run-queue") return runCareQueue();

  if (input.action === "delay-broadcast") {
    const minutes = input.minutes ?? 30;
    const affected = store.appointments.filter(
      (a) => a.status !== "cancelled" && a.status !== "completed" && a.doctorId === input.doctorId && Date.parse(a.startsAt) > Date.now() &&
        (input.only === "all" || format(new Date(a.startsAt), "yyyy-MM-dd") === (input.date ?? format(new Date(), "yyyy-MM-dd")))
    );
    for (const a of affected) {
      careStore.automations.unshift({
        id: `task-${Math.random().toString(36).slice(2, 7)}`,
        type: "delay_broadcast",
        status: "failed",
        source: "staff",
        dueAt: nowIso(),
        appointmentId: a.id,
        patientName: a.patientName,
        phone: a.phone,
        doctorId: a.doctorId,
        channel: "whatsapp",
        payload: { minutes, newStartsAt: new Date(new Date(a.startsAt).getTime() + minutes * 6e4).toISOString() },
        attempts: 1,
        maxAttempts: 3,
        outcome: null,
        result: "",
        error: "No messaging provider is configured in this demo.",
        createdAt: nowIso(),
        updatedAt: nowIso(),
      });
    }
    return { ok: true, affected: affected.length, delivered: 0, minutes, doctor: input.doctorId };
  }

  if (input.action === "recovery") {
    return { ok: false, error: "Connect the backend to place real calls.", task: undefined };
  }

  const typeFor: Record<string, CareTaskType> = {
    "reminder-call": "reminder_call",
    "intake-call": "intake_call",
    "feedback-call": "feedback_call",
    "payment-link": "payment_link",
    "doctor-brief": "doctor_brief",
  };
  const type = typeFor[input.action];
  if (!type) return { ok: false, error: `Unknown action ${input.action}` };

  const task: Automation = {
    id: `task-${Math.random().toString(36).slice(2, 7)}`,
    type,
    status: "failed",
    source: "staff",
    dueAt: nowIso(),
    appointmentId: apt?.id ?? null,
    patientName: apt?.patientName ?? "",
    phone: apt?.phone ?? "",
    doctorId: apt?.doctorId ?? null,
    channel: type === "payment_link" || type === "doctor_brief" ? "whatsapp" : "voice",
    payload: {},
    attempts: 1,
    maxAttempts: 3,
    outcome: null,
    result: "",
    error: "The demo has no phone or WhatsApp connection. Run the API to place the real call.",
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  careStore.automations.unshift(task);
  return { ok: false, task };
}

export async function runCareQueue(): Promise<CareActionResult> {
  await careDelay(600);
  let ran = 0;
  for (const a of careStore.automations) {
    if (a.status === "queued") {
      a.status = "failed";
      a.attempts += 1;
      a.error = "The demo has no phone or WhatsApp connection. Run the API to place the real call.";
      a.updatedAt = nowIso();
      ran += 1;
    }
  }
  return { ok: true, plan: { planned: 0 }, run: { ran } };
}

export async function retryAutomation(id: string): Promise<Automation> {
  await careDelay(400);
  const task = careStore.automations.find((a) => a.id === id);
  if (!task) throw new Error("That task no longer exists.");
  task.status = "failed";
  task.attempts += 1;
  task.error = "The demo has no phone or WhatsApp connection. Run the API to place the real call.";
  task.updatedAt = nowIso();
  return clone(task);
}

export async function getWaitlist(status?: string): Promise<WaitlistEntry[]> {
  await careDelay(90);
  return clone(
    careStore.waitlist.filter((w) => !status || status === "all" || w.status === status)
  );
}

export async function addToWaitlist(input: {
  patientName: string;
  phone: string;
  doctorId?: string | null;
  reason?: string;
  urgency?: "routine" | "soon" | "urgent";
  notes?: string;
}): Promise<WaitlistEntry> {
  await careDelay(200);
  const entry: WaitlistEntry = {
    id: `wait-${Math.random().toString(36).slice(2, 6)}`,
    patientName: input.patientName,
    phone: input.phone,
    doctorId: input.doctorId || null,
    reason: input.reason ?? "",
    urgency: input.urgency ?? "routine",
    notes: input.notes ?? "",
    status: "waiting",
    offeredCount: 0,
    lastOfferedAt: null,
    createdAt: nowIso(),
  };
  careStore.waitlist.unshift(entry);
  return clone(entry);
}

export async function removeFromWaitlist(id: string): Promise<void> {
  await careDelay(120);
  careStore.waitlist = careStore.waitlist.filter((w) => w.id !== id);
}

export async function respondToWaitlistOffer(
  taskId: string,
  decision: "accept" | "decline"
): Promise<{ ok: boolean; appointment?: Appointment }> {
  await careDelay(250);
  const task = careStore.automations.find((a) => a.id === taskId);
  if (!task || task.type !== "waitlist_offer") throw new Error("That offer no longer exists.");
  const entry = careStore.waitlist.find((w) => w.id === task.payload.waitlistId);
  if (!entry || !["waiting", "offered"].includes(entry.status) || ["accepted", "declined", "lost"].includes(task.outcome ?? "") || task.status === "cancelled") throw new Error("That offer is closed.");
  if (decision === "accept") {
    const startsAt = String(task.payload.startsAt ?? "");
    const doctor = store.doctors.find((d) => d.id === task.doctorId);
    if (!doctor || !(Date.parse(startsAt) > Date.now()) || isSlotTaken(store.appointments, doctor.id, new Date(startsAt), undefined, doctor.slotDurationMin)) throw new Error("That slot is no longer available.");
    const appointment: Appointment = {
      id: `apt-${Math.random().toString(36).slice(2, 7)}`,
      patientName: task.patientName,
      phone: task.phone,
      doctorId: doctor.id,
      startsAt,
      durationMin: doctor.slotDurationMin,
      reason: "Waitlist",
      status: "confirmed",
      bookedBy: "ai",
      whatsappSent: true,
      paymentStatus: "unpaid",
    };
    store.appointments.push(appointment);
    task.status = "done";
    task.outcome = "accepted";
    task.result = "Booked into the freed slot.";
    entry.status = "filled";
    return { ok: true, appointment };
  }
  task.status = "done";
  task.outcome = "declined";
  task.result = "Could not take the slot; it went to the next patient.";
  entry.status = "waiting";
  return { ok: true };
}

export async function getPayments() {
  await careDelay(90);
  const paid = careStore.payments.filter((p) => p.status === "paid");
  const claimed = careStore.payments.filter((p) => p.status === "claimed");
  const pending = careStore.payments.filter((p) => p.status === "pending");
  return clone({
    payments: careStore.payments,
    stats: {
      collected: paid.reduce((s, p) => s + p.amount, 0),
      paidCount: paid.length,
      claimedCount: claimed.length,
      claimedAmount: claimed.reduce((s, p) => s + p.amount, 0),
      pendingCount: pending.length,
      pendingAmount: pending.reduce((s, p) => s + p.amount, 0),
      links: careStore.payments.length,
    },
    settings: careStore.paymentsSettings,
  });
}

export async function createPaymentLink(appointmentId: string): Promise<Payment> {
  await careDelay(250);
  const apt = store.appointments.find((a) => a.id === appointmentId);
  if (!apt) throw new Error("That appointment was not found.");
  if (apt.status === "cancelled" || !careStore.paymentsSettings.enabled || apt.paymentStatus === "waived") throw new Error("No advance is available for this appointment.");
  const existing = careStore.payments.find((p) => p.appointmentId === appointmentId && ["pending", "claimed", "paid"].includes(p.status));
  if (existing) return clone(existing);
  const payment: Payment = {
    id: `pay-${Math.random().toString(36).slice(2, 6)}`,
    appointmentId,
    patientName: apt.patientName,
    phone: apt.phone,
    amount: careStore.paymentsSettings.advanceAmount,
    status: "pending",
    upiId: careStore.paymentsSettings.upiId,
    link: "/pay/demo",
    reference: "",
    sentAt: nowIso(),
    sentChannel: "whatsapp",
    paidAt: null,
    createdAt: nowIso(),
  };
  careStore.payments.unshift(payment);
  apt.paymentStatus = "unpaid";
  return clone(payment);
}

export async function markPaymentPaid(id: string, reference?: string): Promise<Payment> {
  await careDelay(200);
  const payment = careStore.payments.find((p) => p.id === id);
  if (!payment) throw new Error("That payment was not found.");
  if (payment.status === "paid") return clone(payment);
  if (!["pending", "claimed"].includes(payment.status)) throw new Error("That payment link is closed.");
  payment.status = "paid";
  payment.reference = reference ?? payment.reference;
  payment.paidAt = nowIso();
  const apt = store.appointments.find((a) => a.id === payment.appointmentId);
  if (apt) apt.paymentStatus = "paid";
  return clone(payment);
}

export async function getFeedback() {
  await careDelay(90);
  const list = careStore.feedback;
  const byScore: Record<string, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  for (const f of list) byScore[f.score] = (byScore[f.score] ?? 0) + 1;
  return clone({
    feedback: list,
    stats: {
      count: list.length,
      average: Math.round((list.reduce((s, f) => s + f.score, 0) / Math.max(list.length, 1)) * 10) / 10,
      positive: list.filter((f) => f.score >= 4).length,
      negative: list.filter((f) => f.score <= 2).length,
      byScore,
    },
  });
}

export async function getIntakes(appointmentId?: string): Promise<IntakeRecord[]> {
  await careDelay(80);
  return clone(
    appointmentId ? careStore.intakes.filter((i) => i.appointmentId === appointmentId) : careStore.intakes
  );
}

export async function updateCareSettings(patch: {
  care?: Partial<CareSettings>;
  payments?: Partial<PaymentSettings>;
}) {
  await careDelay(200);
  if (patch.care) careStore.care = { ...careStore.care, ...patch.care };
  if (patch.payments) careStore.paymentsSettings = { ...careStore.paymentsSettings, ...patch.payments };
  return clone({ care: careStore.care, payments: careStore.paymentsSettings });
}
