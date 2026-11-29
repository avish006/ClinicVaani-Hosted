// ---------------------------------------------------------------------------
// Contract test for the reference backend.
//
//   node server/test.mjs        or        npm run test:api
//
// Every assertion here maps to a line in docs/API-CONTRACT.md. Run it before
// and after changing the server, and keep it passing when you swap the store
// for Google Sheets.
// ---------------------------------------------------------------------------

// Never touch real services from the tests: no .env, in-memory demo data.
process.env.SKIP_DOTENV = "1";
process.env.STORE = "memory";
for (const key of Object.keys(process.env)) {
  if (/^(ADMIN_PASSWORD|AUTH_SECRET|BOLNA_|GOOGLE_|SHEET_ID|META_WA_|TWILIO_|OPENAI_|GEMINI_|PUBLIC_URL|PAYMENT_|CLINIC_|CARE_)/.test(key)) delete process.env[key];
}
const { createApiServer } = await import("./index.mjs");

const PORT = Number(process.env.TEST_PORT ?? 0);
const server = createApiServer();
await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
await server.ready;

let pass = 0;
let fail = 0;
const check = (name, ok, extra = "") => {
  if (ok) {
    pass += 1;
    console.log("  PASS", name);
  } else {
    fail += 1;
    console.log("  FAIL", name, extra);
  }
};

const get = async (p) => {
  const r = await fetch(base + p);
  return { status: r.status, body: await r.json().catch(() => null) };
};

const send = async (method, p, body) => {
  const r = await fetch(base + p, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: r.status === 204 ? null : await r.json().catch(() => null) };
};

/** Next Monday in clinic time (IST), so the doctor has hours and the slot is deterministic. */
const nextMonday = () => {
  const d = new Date(Date.now() + 330 * 60_000);
  const delta = ((1 - d.getUTCDay() + 7) % 7) || 7;
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
};
const monday = nextMonday();
/** A clinic-time instant, independent of the machine's time zone. */
const ist = (date, hhmm) => new Date(`${date}T${hhmm}:00+05:30`).toISOString();

console.log("\n== read endpoints ==");
const health = await get("/health");
check("GET /health", health.status === 200 && health.body.ok === true);

const calls = await get("/api/calls");
check("GET /api/calls returns an array", Array.isArray(calls.body) && calls.body.length > 0);
check(
  "calls are newest first",
  new Date(calls.body[0].startedAt) >= new Date(calls.body[calls.body.length - 1].startedAt)
);

const filtered = await get("/api/calls?outcome=booked");
check(
  "GET /api/calls?outcome=booked filters",
  filtered.body.every((c) => c.outcome === "booked") && filtered.body.length > 0
);

const review = await get("/api/calls?needsReview=true");
check("GET /api/calls?needsReview=true returns only unresolved calls", review.body.every((c) => !c.resolved));

const doctors = await get("/api/doctors");
check("GET /api/doctors", doctors.body.length === 3);

const clinic = await get("/api/clinic");
check("GET /api/clinic has faqs and an agent block", clinic.body.faqs.length > 0 && !!clinic.body.agent);

const { buildAgentPayload } = await import("./bolna/agent-config.mjs");
const payload = buildAgentPayload();
check("the dashboard and phone welcome use ClinicVaani", clinic.body.agent.name === "ClinicVaani" && payload.agent_config.agent_welcome_message.includes("Main ClinicVaani hoon"));
check("the phone provider uses the configured agent identity", payload.agent_config.agent_name.startsWith("ClinicVaani") && payload.agent_prompts.task_1.system_prompt.startsWith("You are ClinicVaani,"));

const faqs = await get("/api/faqs");
check("GET /api/faqs is the agent's tool", Array.isArray(faqs.body) && faqs.body.length === 5);

const metrics = await get("/api/agent/metrics");
check(
  "GET /api/agent/metrics",
  typeof metrics.body.resolutionRate === "number" && Array.isArray(metrics.body.intents)
);

const stats = await get("/api/dashboard/stats");
check("GET /api/dashboard/stats", typeof stats.body.revenueRecovered === "number");

const perDay = await get("/api/dashboard/calls-per-day?days=7");
check("GET /api/dashboard/calls-per-day?days=7 returns 7 points", perDay.body.length === 7);

console.log("\n== slots, the tool that runs mid-call ==");
const day = await get(`/api/slots?doctorId=doc-sharma&date=${monday}`);
check(
  `GET /api/slots?doctorId&date=${monday} returns HH:mm`,
  Array.isArray(day.body.slots) && day.body.slots.every((s) => /^\d{2}:\d{2}$/.test(s))
);
const point = await get(
  `/api/slots?doctorId=doc-sharma&startsAt=${ist(monday, "09:00")}`
);
check("GET /api/slots?doctorId&startsAt returns { available }", typeof point.body.available === "boolean");
const badDoctorSlots = await get("/api/slots?date=2026-01-01");
check("GET /api/slots without doctorId is 400", badDoctorSlots.status === 400);

console.log("\n== booking, and the double-booking guard ==");
const when = ist(monday, "09:00");
const first = await send("POST", "/api/appointments", {
  patientName: "Test Patient",
  phone: "+91 90000 00001",
  doctorId: "doc-sharma",
  startsAt: when,
  reason: "Check-up",
  bookedBy: "ai",
});
check("POST /api/appointments books", first.status === 201 && first.body.status === "confirmed");

const second = await send("POST", "/api/appointments", {
  patientName: "Second Patient",
  phone: "+91 90000 00002",
  doctorId: "doc-sharma",
  startsAt: when,
  reason: "Check-up",
});
check("the same slot is rejected with 409", second.status === 409, `got ${second.status}`);

const unknownDoctor = await send("POST", "/api/appointments", {
  patientName: "X",
  phone: "+91 9",
  doctorId: "nope",
  startsAt: when,
});
check("an unknown doctor is 404", unknownDoctor.status === 404);

const missing = await send("POST", "/api/appointments", { patientName: "X" });
check("missing fields are 422", missing.status === 422);

const moved = await send("PATCH", `/api/appointments/${first.body.id}`, {
  startsAt: ist(monday, "10:00"),
});
check("PATCH with a new time implies rescheduled", moved.status === 200 && moved.body.status === "rescheduled");

const back = await send("PATCH", `/api/appointments/${first.body.id}`, { startsAt: when });
check("PATCH back onto its own old slot is allowed", back.status === 200);

const cancelled = await send("PATCH", `/api/appointments/${first.body.id}`, { status: "cancelled" });
check("PATCH cancel clears whatsappSent", cancelled.body.status === "cancelled" && cancelled.body.whatsappSent === false);

console.log("\n== the Bolna post-call webhook ==");
const hook = await send("POST", "/api/calls/webhook", {
  callerName: "Webhook Tester",
  phone: "+91 90000 00003",
  durationSec: 74,
  language: "Hindi",
  outcome: "booked",
  intent: "New appointment",
  summary: "Booked a slot via the agent.",
  transcript: [
    { role: "agent", text: "Namaste!" },
    { role: "user", text: "Appointment chahiye" },
  ],
  extracted: { name: "Webhook Tester", slot: "Tomorrow, 10:30 AM" },
});
check("POST /api/calls/webhook saves the call", hook.status === 201 && hook.body.transcript.length === 2);
check(
  "speaker names are normalised to ai / patient",
  hook.body.transcript[0].speaker === "ai" && hook.body.transcript[1].speaker === "patient"
);
check("startSec is filled in when absent", hook.body.transcript.every((l) => typeof l.startSec === "number"));

const after = await get("/api/calls");
check("the new call appears in the log", after.body.some((c) => c.callerName === "Webhook Tester"));
check("and it sorts to the top", after.body[0].callerName === "Webhook Tester");

const emptyHook = await send("POST", "/api/calls/webhook");
check("a webhook with no body still saves the call", emptyHook.status === 201);

console.log("\n== writes from the dashboard ==");
const put = await send("PUT", "/api/clinic", { name: "API Wired Clinic" });
check("PUT /api/clinic", put.status === 200 && put.body.name === "API Wired Clinic");

const doctor = await send("POST", "/api/doctors", {
  name: "Dr. New",
  speciality: "Dentist",
  fee: 400,
  slotDurationMin: 20,
  availability: [],
});
check("POST /api/doctors", doctor.status === 201);
check("DELETE /api/doctors/:id returns 204", (await send("DELETE", `/api/doctors/${doctor.body.id}`)).status === 204);

const kb = await send("POST", "/api/knowledge", { title: "T", body: "B", source: "staff" });
check("POST /api/knowledge", kb.status === 201);
check("PATCH /api/knowledge/:id", (await send("PATCH", `/api/knowledge/${kb.body.id}`, { title: "T2" })).body.title === "T2");
check("DELETE /api/knowledge/:id returns 204", (await send("DELETE", `/api/knowledge/${kb.body.id}`)).status === 204);

check(
  "PATCH /api/campaigns/:id",
  (await send("PATCH", "/api/campaigns/camp-1", { status: "paused" })).body.status === "paused"
);
check(
  "PATCH /api/onboarding/:id",
  (await send("PATCH", "/api/onboarding/ob-4", { done: true })).body.done === true
);
check(
  "POST /api/agent/test escalates an emergency",
  (await send("POST", "/api/agent/test", { utterance: "Mere papa ko chest pain ho raha hai" })).body.verdict === "warn"
);

console.log("\n== error handling ==");
const missingCall = await get("/api/calls/nope");
check("an unknown call is 404 with { error }", missingCall.status === 404 && typeof missingCall.body.error === "string");
check("an unknown route is 404", (await get("/api/nothing-here")).status === 404);
const badJson = await fetch(`${base}/api/appointments`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: "{not json",
});
check("a malformed body is 400", badJson.status === 400);


/* ===================================================================== */
/* Beyond the original contract: what makes it work on a real phone line */
/* ===================================================================== */

const { config } = await import("./config.mjs");
const { resolveDate, resolveTime } = await import("./time.mjs");
const { formatAvailability, parseAvailability } = await import("./store/schema.mjs");
const sendAuth = async (method, p, body, headers = {}) => {
  const r = await fetch(base + p, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: r.status === 204 ? null : await r.json().catch(() => null) };
};

console.log("\n== understanding spoken dates and times (clinic time) ==");
check("'kal' is tomorrow", resolveDate("kal", "2026-10-21") === "2026-10-22");
check("'parso' is the day after tomorrow", resolveDate("parso", "2026-10-21") === "2026-10-23");
check("'Monday' is the next Monday", resolveDate("Monday", "2026-10-21") === "2026-10-26");
check("'somvar' is Monday too", resolveDate("somvar ko", "2026-10-21") === "2026-10-26");
check("'22 Oct' resolves", resolveDate("22 Oct", "2026-10-21") === "2026-10-22");
check("'5/1' rolls into next year", resolveDate("5/1", "2026-10-21") === "2027-01-05");
check("'5:30 pm' is 17:30", resolveTime("5:30 pm") === "17:30");
check("'shaam 5 baje' is 17:00", resolveTime("shaam 5 baje") === "17:00");
check("'saade 10' is 10:30", resolveTime("saade 10") === "10:30");
check("a bare '3' is 3 PM", resolveTime("3") === "15:00");
check("'10:30 AM' stays morning", resolveTime("10:30 AM") === "10:30");

const sampleDoctors = (await get("/api/doctors")).body;
check(
  "weekly availability round-trips through the Sheet's human format",
  sampleDoctors.every((d) => JSON.stringify(parseAvailability(formatAvailability(d.availability))) ===
    JSON.stringify([...d.availability].sort((a, b) => a.day - b.day || a.start.localeCompare(b.start))))
);
check("a full week (Sun-Sat) parses to all seven days", parseAvailability("Sun-Sat 00:00-24:00").length === 7);
check("a wrapping range (Sat-Mon) parses to three days", parseAvailability("Sat-Mon 10:00-12:00").map((b) => b.day).join() === "0,1,6");
check("the human format reads well", formatAvailability(sampleDoctors[0].availability) === "Mon-Sat 09:00-13:00, 17:00-20:00");

console.log("\n== Bolna tools (called mid-call) ==");
const slotsTool = await get(`/api/bolna/tools/check_slots?doctor=${encodeURIComponent("Dr. Sharma")}&date=${monday}`);
check("check_slots understands 'Dr. Sharma'", slotsTool.status === 200 && slotsTool.body.ok && slotsTool.body.available_times.length > 0);
const childDoc = await get(`/api/bolna/tools/check_slots?doctor=${encodeURIComponent("bachchon ke doctor")}&date=${monday}`);
check("check_slots maps 'bachchon ke doctor' to the paediatrician", childDoc.body.doctor === "Dr. Imran Khan");
check("Dr. Khan does not work Mondays, so the next day is offered", childDoc.body.available_times.length === 0 && !!childDoc.body.next_available_date);

const toolBook = await send("POST", "/api/bolna/tools/book_appointment", {
  patient_name: "Asha Verma", phone: "98765 43210", doctor: "sharma", date: monday, time: "11:00 AM", reason: "Fever",
});
check("book_appointment books from spoken values", toolBook.body.ok === true && /^apt-/.test(toolBook.body.appointment_id));
const toolAgain = await send("POST", "/api/bolna/tools/book_appointment", {
  patient_name: "Ravi", phone: "9876500000", doctor: "Dr. Anil Sharma", date: monday, time: "11:00", reason: "Cough",
});
check("a taken slot comes back with alternatives, not a booking", toolAgain.body.ok === false && toolAgain.body.alternatives.length > 0);
const offHours = await send("POST", "/api/bolna/tools/book_appointment", {
  patient_name: "Ravi", phone: "9876500000", doctor: "sharma", date: monday, time: "3 pm", reason: "Cough",
});
check("the AI cannot book outside the doctor's hours", offHours.body.ok === false);
const placeholder = await send("POST", "/api/bolna/tools/book_appointment", {
  patient_name: "Ravi", phone: "{from_number}", doctor: "sharma", date: monday, time: "12:00", reason: "Cough",
});
check("an unfilled {from_number} is refused, so the agent asks for the number", placeholder.body.ok === false);
const found = await get("/api/bolna/tools/find_appointments?phone=%2B919876543210");
check("find_appointments matches +91 and spaced numbers", found.body.appointments?.some((a) => a.appointment_id === toolBook.body.appointment_id));
const moveTool = await send("POST", "/api/bolna/tools/reschedule_appointment", {
  appointment_id: toolBook.body.appointment_id, date: monday, time: "11:30",
});
check("reschedule_appointment moves it", moveTool.body.ok === true);
const info = await get("/api/bolna/tools/get_clinic_info?question=consultation%20fee");
check("get_clinic_info returns the fee FAQ first", /fee/i.test(info.body.faqs[0].q));
const cancelTool = await send("POST", "/api/bolna/tools/cancel_appointment", { appointment_id: toolBook.body.appointment_id });
check("cancel_appointment cancels it", cancelTool.body.ok === true);
check("an unknown tool is 404", (await get("/api/bolna/tools/nope")).status === 404);

console.log("\n== Bolna's native webhook ==");
const caller = "+919123456780";
const booked = await send("POST", "/api/bolna/tools/book_appointment", {
  patient_name: "Meena Kapoor", phone: caller, doctor: "sharma", date: monday, time: "12:00", reason: "Back pain",
});
const execution = {
  id: "exec-test-1",
  agent_id: "agent-1",
  status: "completed",
  conversation_duration: 95,
  initiated_at: new Date(Date.now() - 120_000).toISOString().replace("Z", ""),
  transcript:
    "assistant: Namaste! Sharma Family Clinic mein aapka swagat hai.\nuser: Mujhe Dr. Sharma ko dikhana hai.\nassistant: Kaunsa din?\nuser: Monday 12 baje.\nassistant: Book ho gaya.\n",
  telephony_data: { call_type: "inbound", from_number: caller, to_number: "+918000000000", recording_url: "https://example.com/rec.mp3", duration: 95 },
  summary: "Caller booked with Dr. Sharma.",
};
const hookRes = await send("POST", "/api/calls/webhook", execution);
check("a Bolna payload on /api/calls/webhook is recognised", hookRes.status === 200 && hookRes.body.outcome === "booked");
const logged = (await get("/api/calls")).body.find((c) => c.executionId === "exec-test-1");
check("the call is logged as booked from the booking evidence", logged?.outcome === "booked" && logged.resolved === true);
check("the caller's name comes from the booking", logged?.callerName === "Meena Kapoor");
check("the transcript is split into lines with timings", logged?.transcript.length === 5 && logged.transcript[4].startSec > 0);
check("unsolicited provider audio stays unavailable without consent", logged?.recordingUrl === "");
await send("POST", "/api/calls/webhook", execution);
check("a repeated webhook does not duplicate the call", (await get("/api/calls")).body.filter((c) => c.executionId === "exec-test-1").length === 1);
check("booking evidence was the real appointment", booked.body.ok === true);

await send("POST", "/api/calls/webhook", { id: "exec-live", agent_id: "a", status: "in-progress", telephony_data: { call_type: "inbound", from_number: "+919000011111" } });
check("an in-progress call shows on the live board", (await get("/api/live-calls")).body.some((c) => c.id === "exec-live"));
await send("POST", "/api/calls/webhook", { id: "exec-live", agent_id: "a", status: "no-answer", transcript: "", telephony_data: { call_type: "inbound", from_number: "+919000011111" } });
check("and leaves it when the call ends", !(await get("/api/live-calls")).body.some((c) => c.id === "exec-live"));
check("an unanswered call is logged as missed and needs follow-up",
  (await get("/api/calls")).body.some((c) => c.executionId === "exec-live" && c.outcome === "missed" && c.needsFollowUp));

console.log("\n== shared secret for Bolna ==");
config.bolna.secret = "s3cret";
check("a tool call without the secret is refused", (await get(`/api/bolna/tools/check_slots?doctor=sharma&date=${monday}`)).status === 401);
check("with the secret as Bearer it works",
  (await sendAuth("GET", `/api/bolna/tools/check_slots?doctor=sharma&date=${monday}`, undefined, { Authorization: "Bearer s3cret" })).status === 200);
const { webhookToken } = await import("./auth.mjs");
check("the webhook accepts its own derived token",
  (await send("POST", `/api/bolna/webhook?token=${encodeURIComponent(webhookToken())}`, { id: "exec-x", status: "queued" })).status === 200);
check("the derived token is not the secret", webhookToken() !== "s3cret" && webhookToken().length >= 32);
// The raw secret still works on the webhook so a clinic configured before the
// derived token existed does not go silent on deploy.
check("the webhook still accepts the raw secret", (await send("POST", "/api/bolna/webhook?token=s3cret", { id: "exec-y", status: "queued" })).status === 200);
// But a token read out of a log must not be able to book or cancel. The
// appointment routes are admin-or-bolna, so a password has to be set for the
// check to mean anything — without one the API is open and would answer 201
// regardless of the token.
check("a query token does not open the booking tools",
  (await get(`/api/bolna/tools/check_slots?doctor=sharma&date=${monday}&token=s3cret`)).status === 401);
config.auth.adminPassword = "pw";
config.auth.secret = "pw";
check("a query token does not open the appointment routes",
  (await send("POST", "/api/appointments?token=s3cret", { patientName: "Token Probe", phone: "9812345670", doctorId: "doc-sharma", startsAt: ist(monday, "09:00") })).status === 401);
config.auth.adminPassword = "";
config.auth.secret = "";
check("a wrong webhook token is refused", (await send("POST", "/api/bolna/webhook?token=nope", { id: "exec-z", status: "queued" })).status === 401);
config.bolna.secret = "";

console.log("\n== dashboard login ==");
config.auth.adminPassword = "pw";
config.auth.secret = "pw";
check("without a token the API refuses", (await get("/api/calls")).status === 401);
check("auth status says login is required", (await get("/api/auth/status")).body.required === true);
check("a wrong password is 401", (await send("POST", "/api/auth/login", { password: "nope" })).status === 401);

const { resetRateLimits, limits } = await import("./ratelimit.mjs");
resetRateLimits();
for (let i = 0; i < limits.loginMaxFailures; i++) await send("POST", "/api/auth/login", { password: "nope" });
const lockedOut = await send("POST", "/api/auth/login", { password: "nope" });
check("guessing is locked out after repeated failures", lockedOut.status === 429, `got ${lockedOut.status}`);
// The right password must not open a locked-out account either, or the
// lockout is only an inconvenience to someone who already knows the password.
check("the lockout holds even for the correct password", (await send("POST", "/api/auth/login", { password: "pw" })).status === 429);
resetRateLimits();
check("a successful sign-in clears the failure count",
  (await send("POST", "/api/auth/login", { password: "pw" })).status === 200);
for (let i = 0; i < limits.loginMaxFailures - 1; i++) await send("POST", "/api/auth/login", { password: "nope" });
check("one good sign-in resets the counter", (await send("POST", "/api/auth/login", { password: "pw" })).status === 200);
check("so the next failure starts from zero", (await send("POST", "/api/auth/login", { password: "nope" })).status === 401);
resetRateLimits();

const session = await send("POST", "/api/auth/login", { password: "pw" });
check("the right password returns a token", typeof session.body?.token === "string" && session.body.token.length > 20);
check("the token opens the API", (await sendAuth("GET", "/api/calls", undefined, { Authorization: `Bearer ${session.body.token}` })).status === 200);
check("a tampered token is refused", (await sendAuth("GET", "/api/calls", undefined, { Authorization: `Bearer ${session.body.token}x` })).status === 401);
check("health stays public", (await get("/health")).status === 200);
config.auth.adminPassword = "";
config.auth.secret = "";

console.log("\n== agent, analytics ==");
const chatRes = await send("POST", "/api/agent/simulate", { message: "Consultation fee kitni hai?" });
check("the chat agent answers from real clinic data", chatRes.status === 200 && /500/.test(chatRes.body.reply));
check("'Call me' explains when the phone agent is not connected", (await send("POST", "/api/agent/call", { phone: "9876543210" })).status === 503);
const st = (await get("/api/dashboard/stats")).body;
check("stats trends are real numbers", Object.values(st.trends).every((v) => Number.isFinite(v)));
check("today's AI booking counts", st.appointmentsBooked >= 1);
const ob = (await get("/api/onboarding")).body;
check("the go-live checklist ticks configured steps", ob.find((x) => x.id === "ob-2").done === true && ob.find((x) => x.id === "ob-5").done === true);

console.log("\n== care: triage sorts, never diagnoses ==");
const triage1 = await send("POST", "/api/triage", { symptoms: "fever and cold", durationDays: 3, redFlags: "no" });
check("triage routes fever to the general physician", triage1.status === 200 && triage1.body.doctorName === "Dr. Anil Sharma", JSON.stringify(triage1.body).slice(0, 120));
check("three days of fever with no warning signs is routine", triage1.body.urgency === "routine");
check("triage carries a disclaimer and no diagnosis", /not diagnos/i.test(triage1.body.disclaimer));
const triage2 = await send("POST", "/api/triage", { symptoms: "chest pain and breathlessness" });
check("chest pain is flagged urgent", triage2.body.urgency === "urgent" && triage2.body.redFlags.length >= 2);
check("an urgent sort tells the agent to read out 108", /108/.test(triage2.body.script));
const triage3 = await send("POST", "/api/triage", { symptoms: "my child has fever and rash" });
check("a child is routed to the paediatrician", triage3.body.doctorId === "doc-khan", triage3.body.doctorId);
const triage4 = await send("POST", "/api/triage", { symptoms: "cough" });
check("a sort with too little to go on asks the next question", triage4.body.questions.length >= 2 && triage4.body.complete === false, JSON.stringify(triage4.body.questions));

console.log("\n== care: booking carries the sort, and the advance link ==");
const careApt = await send("POST", "/api/appointments", {
  patientName: "Care Test",
  phone: "9811100099",
  doctorId: "doc-sharma",
  startsAt: ist(monday, "11:00"),
  reason: "Fever, 3 days",
  bookedBy: "ai",
  triage: { urgency: "soon", speciality: "General Physician", doctorName: "Dr. Anil Sharma", redFlags: [], summary: "Fever for 3 days." },
});
check("a booking keeps its triage", careApt.status === 201 && careApt.body.triage?.urgency === "soon");
const payRes = await send("POST", "/api/payments", { appointmentId: careApt.body.id });
check("an advance payment link is created", payRes.status === 201 && /^upi:\/\/pay\?/.test(payRes.body.link), payRes.body?.link);
check("the link carries the clinic's UPI id", payRes.body.upiId === "sharmafamilyclinic@okhdfcbank");
const page = await fetch(`${base}/pay/${payRes.body.id}`);
const pageHtml = await page.text();
check("the hosted payment page renders", page.status === 200 && pageHtml.includes("Advance to hold your slot"));
const claim = await fetch(`${base}/api/payments/${payRes.body.id}/claim`, { method: "POST", redirect: "manual" });
check("the patient's 'I have paid' redirects back to the page", claim.status === 303, String(claim.status));
const afterClaim = (await get("/api/payments")).body.payments.find((x) => x.id === payRes.body.id);
check("claiming is recorded as claimed, not paid", afterClaim.status === "claimed");
const paid = await send("POST", `/api/payments/${payRes.body.id}/paid`, { reference: "UPI 998877" });
check("the clinic can confirm the money", paid.status === 200 && paid.body.status === "paid");
const aptAfterPay = (await get(`/api/appointments/${careApt.body.id}`)).body;
check("the appointment shows the payment as paid", aptAfterPay.paymentStatus === "paid");
check("payments add up", (await get("/api/payments")).body.stats.paidCount >= 1);

console.log("\n== care: the queue and the one-tap actions ==");
const overview = (await get("/api/care/overview")).body;
check("care overview counts the queue", typeof overview.queue.queued === "number" && !!overview.byType.reminder_call);
check("care overview lists every task type", Object.keys(overview.byType).length === 8);
check("care overview has triage, waitlist, payments and feedback", !!overview.triage && !!overview.waitlist && !!overview.payments && !!overview.feedback);

const runNow = await send("POST", "/api/automations/run", { force: false });
check("running the queue reports what it did", runNow.status === 200 && typeof runNow.body.run.ran === "number");
const briefAction = await send("POST", "/api/care/actions", { action: "doctor-brief", appointmentId: careApt.body.id });
check(
  "with no WhatsApp connected the brief fails honestly instead of pretending",
  briefAction.status === 200 && briefAction.body.ok === false && /messaging|WhatsApp/i.test(briefAction.body.task.error ?? ""),
  JSON.stringify(briefAction.body).slice(0, 160)
);
const reminderAction = await send("POST", "/api/care/actions", { action: "reminder-call", appointmentId: careApt.body.id });
check("a reminder call with no phone agent fails with a reason", reminderAction.body.ok === false && !!reminderAction.body.task.error);
const retried = await send("POST", `/api/automations/${briefAction.body.task.id}/retry`);
check("a failed task can be retried by hand", retried.status === 200 && retried.body.type === "doctor_brief");

const { doctorBriefText } = await import("./care.mjs");
const brief = doctorBriefText(aptAfterPay);
check("the doctor's brief is two lines", brief.split("\n").length === 2, brief);
check("the brief says who is coming and why", /Care Test/.test(brief) && /Fever/.test(brief));

console.log("\n== care: waitlist auto-fill ==");
const waitAdd = await send("POST", "/api/waitlist", { patientName: "Waiting Patient", phone: "9800011122", doctorId: "doc-khan", reason: "Vaccination", urgency: "soon" });
check("a patient can join the waitlist", waitAdd.status === 201 && waitAdd.body.status === "waiting");
const khanApt = await send("POST", "/api/appointments", { patientName: "Cancels Later", phone: "9800033344", doctorId: "doc-khan", startsAt: ist(monday, "16:30"), reason: "Check-up", bookedBy: "staff" });
check("a slot is booked before it is cancelled", khanApt.status === 201);
await send("PATCH", `/api/appointments/${khanApt.body.id}`, { status: "cancelled" });
const offers = (await get("/api/automations?type=waitlist_offer")).body;
const offer = offers.find((t) => t.phone === "9800011122");
check("cancelling offers the slot to the waiting patient", !!offer, JSON.stringify(offers.map((o) => o.phone)));
check("the offer carries the exact freed slot", offer && offer.payload.startsAt === khanApt.body.startsAt);
const accepted = await send("POST", `/api/waitlist/offers/${offer.id}`, { decision: "accept" });
check("accepting books the freed slot", accepted.status === 200 && accepted.body.appointment?.phone === "9800011122");
check("the slot is now taken", (await get(`/api/slots?doctorId=doc-khan&startsAt=${encodeURIComponent(khanApt.body.startsAt)}`)).body.available === false);
check("the waitlist entry is marked filled", (await get("/api/waitlist")).body.find((w) => w.phone === "9800011122").status === "filled");

console.log("\n== care: missed-call recovery ==");
await send("POST", "/api/calls/webhook", {
  id: "exec-missed-care",
  agent_id: "a",
  status: "no-answer",
  transcript: "",
  telephony_data: { call_type: "inbound", from_number: "+919876500011" },
});
const recoveries = (await get("/api/automations?type=missed_recovery")).body;
check("a missed call queues a recovery", recoveries.some((t) => t.phone === "+919876500011" || t.phone === "9876500011"));

console.log("\n== care: delay broadcast ==");
const delay = await send("POST", "/api/care/actions", { action: "delay-broadcast", doctorId: "doc-sharma", minutes: 30, only: "all" });
check("a delay reaches the affected patients", delay.status === 200 && delay.body.affected >= 1, JSON.stringify(delay.body).slice(0, 160));
const delayTasks = (await get("/api/automations?type=delay_broadcast")).body;
check("each affected patient gets the new time", delayTasks.some((t) => t.payload.minutes === 30 && !!t.payload.newStartsAt));

console.log("\n== care: feedback and intake ==");
const fb = await send("POST", "/api/feedback", { appointmentId: careApt.body.id, score: "theek tha", comment: "Theek tha, thoda wait" });
check("a spoken answer becomes a score", fb.status === 201 && fb.body.score === 3, JSON.stringify(fb.body).slice(0, 120));
check("feedback stats add up", (await get("/api/feedback")).body.stats.count >= 1);
const intake = await send("POST", "/api/intakes", {
  appointmentId: careApt.body.id,
  patientName: "Care Test",
  symptoms: "Fever and body ache",
  durationDays: 3,
  allergies: "Penicillin",
  medicines: "Paracetamol 500",
});
check("intake is saved", intake.status === 201 && intake.body.allergies === "Penicillin");
const aptAfterIntake = (await get(`/api/appointments/${careApt.body.id}`)).body;
check("the appointment carries the intake summary", /Fever and body ache/.test(aptAfterIntake.intakeSummary ?? ""));

console.log("\n== care: the voice agent's new tools ==");
config.bolna.secret = "s3cret";
const auth = { Authorization: "Bearer s3cret" };
const toolTriage = await sendAuth("POST", "/api/bolna/tools/triage_patient", { symptoms: "bukhar 3 din se", duration_days: "3", red_flags: "no" }, auth);
check("triage_patient answers with a doctor and an urgency", toolTriage.status === 200 && toolTriage.body.urgency === "routine" && !!toolTriage.body.doctor);
const toolContext = await sendAuth("GET", "/api/bolna/tools/get_call_context?phone=9800011122", undefined, auth);
check("get_call_context explains an outbound call", toolContext.body.purpose === "waitlist_offer" || toolContext.body.purpose === "inbound");
const toolIntake = await sendAuth("POST", "/api/bolna/tools/save_intake", { appointment_id: careApt.body.id, symptoms: "khansi", duration_days: "5", allergies: "none", medicines: "none" }, auth);
check("save_intake writes the record", toolIntake.body.ok === true && /Allergies/.test(toolIntake.body.summary));
const toolFeedback = await sendAuth("POST", "/api/bolna/tools/record_feedback", { appointment_id: careApt.body.id, score: "5", comment: "Bahut accha" }, auth);
check("record_feedback turns words into a score", toolFeedback.body.ok === true && toolFeedback.body.score === 5);
const toolConfirm = await sendAuth("POST", "/api/bolna/tools/confirm_reminder", { appointment_id: careApt.body.id, decision: "confirmed" }, auth);
check("confirm_reminder marks the RSVP", toolConfirm.body.status === "confirmed");
check("the appointment shows the RSVP", (await get(`/api/appointments/${careApt.body.id}`)).body.reminderRsvp === "confirmed");
const toolPay = await sendAuth("POST", "/api/bolna/tools/send_payment_link", { appointment_id: careApt.body.id }, auth);
check("send_payment_link refuses to promise a link it cannot send", toolPay.body.ok === false && /could not be sent/i.test(toolPay.body.message));
config.bolna.secret = "";

console.log("\n== care: settings ==");
const careSettingsRes = await send("PUT", "/api/care/settings", { care: { feedbackCalls: false }, payments: { advanceAmount: 150 } });
check("care switches can be turned off", careSettingsRes.body.care.feedbackCalls === false);
check("the advance amount is editable", careSettingsRes.body.payments.advanceAmount === 150);

console.log("\n== regression checks ==");
{
  const doctor = await send("POST", "/api/doctors", { name: "Test Doctor", availability: [{ day: 1, start: "09:00", end: "13:00" }] });
  const doctorId = doctor.body.id;
  const input = { doctorId, patientName: "Schedule Fixture", phone: "9000000000", bookedBy: "staff", startsAt: ist(monday, "09:00") };
  const bookings = await Promise.all([send("POST", "/api/appointments", input), send("POST", "/api/appointments", input)]);
  check("simultaneous bookings reserve one slot", bookings.map((b) => b.status).sort().join(",") === "201,409");
  const a = bookings.find((b) => b.status === 201).body;
  const b = (await send("POST", "/api/appointments", { ...input, startsAt: ist(monday, "09:15") })).body;
  check("extending a booking cannot overlap its neighbour", (await send("PATCH", "/api/appointments/" + a.id, { durationMin: 30 })).status === 409);
  await send("PATCH", "/api/appointments/" + a.id, { status: "cancelled" });
  await send("PATCH", "/api/appointments/" + b.id, { startsAt: input.startsAt });
  check("restoring a cancelled booking checks the slot", (await send("PATCH", "/api/appointments/" + a.id, { status: "confirmed" })).status === 409);
  check("bad doctor slot lengths are rejected", (await send("PATCH", "/api/doctors/" + doctorId, { slotDurationMin: -5 })).status === 422);
  check("invalid days and clock times are rejected", (await send("PATCH", "/api/doctors/" + doctorId, { availability: [{ day: 7, start: "22:99", end: "28:00" }] })).status === 422);
  check("impossible calendar dates are rejected", (await get("/api/slots?doctorId=" + doctorId + "&date=2027-02-30")).status === 400);
  check("doctor removal protects future bookings", (await send("DELETE", "/api/doctors/" + doctorId)).status === 409);
  check("repeated waitlist acceptance returns the original booking", (await send("POST", "/api/waitlist/offers/" + offer.id, { decision: "accept" })).body.appointment?.id === accepted.body.appointment.id);
  check("declining an accepted offer preserves the booking", (await send("POST", "/api/waitlist/offers/" + offer.id, { decision: "decline" })).status === 409);
  check("settled money cannot be waived", (await send("POST", "/api/payments/" + payRes.body.id + "/waive", {})).status === 409);
  const { db } = await import("./state.mjs");
  const { runSimulationTool } = await import("./agent/brain.mjs");
  const snapshot = JSON.stringify(db);
  for (const name of ["save_intake", "send_payment_link", "confirm_reminder", "claim_waitlist_slot", "record_feedback"]) {
    const result = await runSimulationTool(name, { appointment_id: b.id, task_id: offer.id, decision: "cancel", score: 1 }, { actions: [] });
    check(name + " in the simulator leaves clinic data untouched", result.simulated && JSON.stringify(db) === snapshot);
  }
  const realFetch = globalThis.fetch;
  const { chat } = await import("./agent/brain.mjs");
  for (const provider of ["openai", "gemini"]) {
    config[provider].apiKey = "fixture";
    let steps = 0;
    let sawSimulation = false;
    globalThis.fetch = async (_url, init) => {
      const request = JSON.parse(init.body);
      const args = { appointment_id: b.id };
      const firstTurn = steps++ === 0;
      if (provider === "openai") {
        const message = firstTurn ? { role: "assistant", content: null, tool_calls: [{ id: "call1", type: "function", function: { name: "send_payment_link", arguments: JSON.stringify(args) } }] } : { role: "assistant", content: "Preview completed" };
        if (!firstTurn) sawSimulation = JSON.parse(request.messages.at(-1).content).simulated === true;
        return Response.json({ choices: [{ message }] });
      }
      const parts = firstTurn ? [{ functionCall: { name: "send_payment_link", args } }] : [{ text: "Preview completed" }];
      if (!firstTurn) sawSimulation = request.contents.at(-1).parts[0].functionResponse.response.simulated === true;
      return Response.json({ candidates: [{ content: { role: "model", parts } }] });
    };
    try {
      const result = await chat({ sessionId: "test-" + provider, message: "Preview the payment reminder" });
      check(provider + " tool loop returns the simulated action without a payment or message", result.engine === provider && sawSimulation && JSON.stringify(db) === snapshot);
    } finally {
      config[provider].apiKey = "";
      globalThis.fetch = realFetch;
    }
  }
  const { normaliseScore } = await import("./feedback.mjs");
  check("negative feedback is not classified as praise", normaliseScore("not good") === 2);
  const { runDueTasks, enqueueTask } = await import("./care.mjs");
  const queued = enqueueTask("doctor_brief", { appointmentId: b.id }, { source: "staff", dedupeKey: "unrelated-test" });
  await send("POST", "/api/care/actions", { action: "delay-broadcast", doctorId, minutes: 20, only: "all" });
  check("delay broadcasts leave other queued work alone", queued.status === "queued");
  await Promise.all([runDueTasks({ taskIds: [queued.id] }), runDueTasks({ taskIds: [queued.id] })]);
  check("overlapping queue runs execute a task once", queued.attempts === 1);
  config.payments.webhookSecret = "fixture-secret";
  const pay = await send("POST", "/api/payments", { appointmentId: b.id });
  check("amount mismatch leaves advance pending", (await send("POST", "/api/payments/" + pay.body.id + "/paid", { amount: 1 })).status === 422);
  const expired = await send("POST", "/api/payments/webhook?token=fixture-secret", { id: pay.body.id, status: "expired" });
  check("provider expiry closes the payment link", expired.status === 200 && expired.body.payment.status === "expired");
  check("closed payment pages have no payment button", !(await (await fetch(base + "/pay/" + pay.body.id)).text()).includes('<a class="pay"'));
  config.payments.webhookSecret = "";
}

console.log("\n== retention and erasure ==");
{
  const { db } = await import("./state.mjs");
  const { purgeTranscripts, erasePatient, patientFootprint } = await import("./retention.mjs");

  const phone = "9812345670";
  const old = {
    id: "call-old",
    phone,
    callerName: "Retention Test",
    startedAt: new Date(Date.now() - 200 * 86_400_000).toISOString(),
    durationSec: 60,
    outcome: "faq",
    summary: "asked about timings",
    transcript: [{ speaker: "patient", text: "clinic kab khulta hai" }],
    recordingUrl: "https://example.com/old.mp3",
  };
  const recent = { ...old, id: "call-recent", startedAt: new Date().toISOString() };
  db.calls.push(old, recent);

  const purge = purgeTranscripts({ days: 90 });
  check("an old transcript is purged", purge.purged >= 1 && old.transcript.length === 0 && old.recordingUrl === "");
  check("a recent transcript is left alone", recent.transcript.length === 1);
  check("the call itself survives the purge", db.calls.some((c) => c.id === "call-old" && c.durationSec === 60));
  check("purging twice finds nothing more to do", purgeTranscripts({ days: 90 }).purged === 0);
  check("retention off keeps everything", purgeTranscripts({ days: 0 }).purged === 0);

  // Self-contained: find any doctor with a free slot rather than borrowing a
  // fixture from another block.
  const roster = (await get("/api/doctors")).body;
  let booking = null;
  for (const d of roster) {
    for (let offset = 1; offset <= 14 && !booking; offset++) {
      const date = new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
      const free = (await get(`/api/slots?doctorId=${d.id}&date=${date}`)).body;
      if (free?.slots?.length) booking = { doctorId: d.id, startsAt: ist(date, free.slots[0]) };
    }
    if (booking) break;
  }
  check("found a free slot for the erasure fixture", Boolean(booking));

  const future = await send("POST", "/api/appointments", { patientName: "Retention Test", phone, ...booking });
  check("the erasure fixture booked", future.status === 201, `got ${future.status}`);
  const blocked = await send("POST", `/api/patients/${phone}/erase`);
  check("erasure refuses while a visit is still booked", blocked.status === 409, `got ${blocked.status}`);

  await send("PATCH", "/api/appointments/" + future.body.id, { status: "cancelled" });
  const footprint = (await get(`/api/patients/${phone}/data`)).body;
  check("the footprint counts what is held", footprint.calls >= 2 && footprint.appointments >= 1);

  const erased = await send("POST", `/api/patients/${phone}/erase`);
  check("erasure succeeds once nothing is booked", erased.status === 200, `got ${erased.status}`);
  check("no call still carries the number", !db.calls.some((c) => c.phone === phone));
  check("no appointment still carries the name", !db.appointments.some((a) => a.patientName === "Retention Test"));
  check("the calls survive as counted rows", db.calls.some((c) => c.id === "call-recent" && c.phone === "[erased]"));
  check("erasing an unknown number is 404", (await send("POST", "/api/patients/9999999999/erase")).status === 404);
  check("erasure rejects a short number", (await send("POST", "/api/patients/12345/erase")).status === 422);
}

console.log("\n== missed-call recovery does not feed itself ==");
{
  // Found live: 210 call records, one every three minutes to the same number,
  // all outbound, all 0s, all missed. A missed call queued a win-back; the
  // win-back went unanswered and was logged as a new missed call under a new
  // id, which the dedupe key did not catch, which queued another.
  const { db } = await import("./state.mjs");
  const { buildCall, saveCall } = await import("./calls.mjs");
  const { wireCare } = await import("./care.mjs");
  wireCare();

  const phone = "9805550111";
  const before = db.automations.length;

  const inbound = saveCall(await buildCall({
    executionId: "care-in", phone, startedAt: new Date().toISOString(),
    durationSec: 0, connected: false, direction: "inbound", lines: [],
  }));
  check("an unanswered inbound call is missed", inbound.outcome === "missed", inbound.outcome);
  const afterInbound = db.automations.length;
  check("and queues one win-back", afterInbound === before + 1, `${before} -> ${afterInbound}`);

  // The win-back itself goes unanswered. This must not queue anything.
  const outbound = saveCall(await buildCall({
    executionId: "care-out", phone, startedAt: new Date().toISOString(),
    durationSec: 0, connected: false, direction: "outbound", lines: [],
  }));
  check("our own unanswered call is missed too", outbound.outcome === "missed", outbound.outcome);
  check("but queues nothing", db.automations.length === afterInbound, `${afterInbound} -> ${db.automations.length}`);

  // Ten more failures in a row must not compound.
  for (let i = 0; i < 10; i++) {
    saveCall(await buildCall({
      executionId: `care-out-${i}`, phone, startedAt: new Date().toISOString(),
      durationSec: 0, connected: false, direction: "outbound", lines: [],
    }));
  }
  check("ten more failures queue nothing", db.automations.length === afterInbound, `${afterInbound} -> ${db.automations.length}`);
}

console.log("\n== one booking is credited to one call ==");
{
  // Found live: a caller booked, then rang straight back with a question. The
  // second call's window reaches two minutes before it started, so it swallowed
  // the first call's appointment and both logged as "booked" against one
  // appointment. Every conversion number on the dashboard then reads high.
  const { db } = await import("./state.mjs");
  const { buildCall, saveCall } = await import("./calls.mjs");

  const phone = "9801234567";
  const roster = (await get("/api/doctors")).body;
  let booking = null;
  for (const d of roster) {
    for (let offset = 1; offset <= 14 && !booking; offset++) {
      const date = new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
      const free = (await get(`/api/slots?doctorId=${d.id}&date=${date}`)).body;
      if (free?.slots?.length) booking = { doctorId: d.id, startsAt: ist(date, free.slots[0]) };
    }
    if (booking) break;
  }
  const made = await send("POST", "/api/appointments", { patientName: "Double Credit", phone, bookedBy: "ai", ...booking });
  check("the attribution fixture booked", made.status === 201, `got ${made.status}`);

  const base = Date.now();
  const first = saveCall(await buildCall({
    executionId: "attr-1", phone, startedAt: new Date(base - 60_000).toISOString(),
    durationSec: 120, connected: true, lines: [{ speaker: "patient", text: "appointment chahiye", startSec: 1 }],
  }));
  check("the booking call is credited", first.outcome === "booked" && first.appointmentId === made.body.id, first.outcome);

  // Starts after the booking, but its window opens two minutes earlier.
  const second = saveCall(await buildCall({
    executionId: "attr-2", phone, startedAt: new Date(base + 30_000).toISOString(),
    durationSec: 15, connected: true, lines: [{ speaker: "patient", text: "clinic ka address kya hai", startSec: 1 }],
  }));
  check("a call back does not inherit the booking", second.outcome !== "booked", `got ${second.outcome}`);
  check("and claims no appointment", !second.appointmentId);

  const credited = db.calls.filter((c) => c.appointmentId === made.body.id);
  check("exactly one call is credited with the appointment", credited.length === 1, `got ${credited.length}`);

  // A webhook retry rebuilds the same call; it must keep its own booking.
  const retry = saveCall(await buildCall({
    executionId: "attr-1", phone, startedAt: new Date(base - 60_000).toISOString(),
    durationSec: 120, connected: true, lines: [{ speaker: "patient", text: "appointment chahiye", startSec: 1 }],
  }));
  check("a webhook retry keeps its own booking", retry.outcome === "booked" && retry.appointmentId === made.body.id, retry.outcome);
}

console.log("\n== cost reporting ==");
{
  const unset = (await get("/api/dashboard/cost")).body;
  check("cost is not reported as zero when no rates are set", unset.configured === false && unset.perCallInr === null);
  check("and it says what to do about it", /COST_PER_MINUTE_INR/.test(unset.note));

  config.cost.perMinuteInr = 6;
  config.cost.perCallInr = 0.9;
  config.cost.receptionistMonthlyInr = 10000;
  const priced = (await get("/api/dashboard/cost")).body;
  check("cost per call is computed from real call lengths", priced.configured === true && priced.perCallInr > 0, JSON.stringify(priced));
  check("the mean reflects connected calls only", priced.calls > 0 && priced.meanCallSec > 0);
  check("a monthly projection comes out of the window", priced.monthlyProjectionInr > 0);
  check("the receptionist comparison is a difference, not a ratio",
    priced.savingVsReceptionistInr === Math.round(10000 - priced.monthlyProjectionInr));
  config.cost.perMinuteInr = 0;
  config.cost.perCallInr = 0;
  config.cost.receptionistMonthlyInr = 0;
}

console.log("\n== the agent survives the model going down ==");
{
  // The resilience demo: pull the LLM out mid-conversation and the clinic
  // keeps answering from its own data. Worth a test rather than a promise,
  // because it is the claim we make on stage.
  const { chat } = await import("./agent/brain.mjs");
  const realFetch = globalThis.fetch;
  for (const provider of ["openai", "gemini"]) {
    config[provider].apiKey = "fixture";
    globalThis.fetch = async () => {
      throw new Error("connect ECONNREFUSED");
    };
    try {
      const result = await chat({ sessionId: `down-${provider}`, message: "Consultation fee kitni hai?" });
      check(`${provider} unreachable still answers the caller`, Boolean(result.reply?.trim()));
      check(`${provider} unreachable falls back to the rules`, result.engine === "rules", `engine was ${result.engine}`);
      check(`${provider} unreachable still quotes the real fee`, /500/.test(result.reply), result.reply);
    } finally {
      config[provider].apiKey = "";
      globalThis.fetch = realFetch;
    }
  }
}

console.log("\n== logs do not carry patient numbers ==");
{
  const { phoneRef, redact, safePath } = await import("./redact.mjs");
  check("a number becomes a reference", /^ph_[0-9a-f]{8}$/.test(phoneRef("+91 98123 45670")));
  check("the same number gives the same reference", phoneRef("9812345670") === phoneRef("+919812345670"));
  check("different numbers give different references", phoneRef("9812345670") !== phoneRef("9812345671"));
  check("a provider error stops quoting the number",
    !redact("The 'To' number +919812345670 is not valid").includes("9812345670"));
  check("an erasure path stops carrying the number",
    !safePath("/api/patients/9812345670/erase").includes("9812345670"));
  check("short numbers are left readable", redact("slot 15 at 09:30") === "slot 15 at 09:30");
}

console.log("\n== file storage survives a restart ==");
{
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "clinicvaani-"));
  config.store.dataFile = join(dir, "db.json");
  const { createFileStore } = await import("./store/file.mjs");
  const { db } = await import("./state.mjs");
  const snapshot = structuredClone(db);
  const a = createFileStore();
  await a.init();
  db.clinic.name = "Persisted Clinic";
  db.clinic.agent.name = "Dhwani";
  db.clinic.agent.greeting = "Namaste, main Dhwani hoon.";
  db.clinic.greeting = "Welcome to Persisted Clinic. This is Dhwani.";
  a.saveTable("clinic");
  await a.flush();
  db.clinic.name = "changed in memory";
  const b = createFileStore();
  await b.init();
  check("data written to disk is loaded back", db.clinic.name === "Persisted Clinic");
  check("existing file-backed greetings and names upgrade together", db.clinic.agent.name === "ClinicVaani" && db.clinic.agent.greeting === "Namaste, main ClinicVaani hoon." && db.clinic.greeting === "Welcome to Persisted Clinic. This is ClinicVaani.");
  const { upgradeAgentBrand } = await import("./state.mjs");
  const custom = { name: "Dhwani Clinic", agent: { name: "Mira", greeting: "Welcome to Dhwani Clinic. This is Mira." } };
  check("custom clinic identities survive the brand upgrade", !upgradeAgentBrand(custom) && custom.agent.name === "Mira" && custom.agent.greeting.includes("Dhwani Clinic"));
  Object.assign(db, snapshot);
  rmSync(dir, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed\n`);
server.close();
process.exit(fail ? 1 : 0);
