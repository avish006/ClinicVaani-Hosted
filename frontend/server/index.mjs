// ---------------------------------------------------------------------------
// ClinicVaani API
//
// The one service that both the phone agent (Bolna) and the dashboard call.
// It owns the data and is the only writer, so the two always agree.
//
//   node server/index.mjs              # http://localhost:8787
//
// Configuration is in server/.env (see server/.env.example). Each integration
// switches on when its variables are present:
//   storage    Google Sheets (SHEET_ID + service account), else a JSON file
//   phone      Bolna, with Sarvam speech and Gemini (BOLNA_API_KEY)
//   messages   WhatsApp / SMS (META_WA_* or TWILIO_*)
//   chat agent Gemini (GEMINI_API_KEY), else rule-based answers
//   login      ADMIN_PASSWORD
//
// Zero dependencies. The contract is docs/API-CONTRACT.md; the tests are
// server/test.mjs.
// ---------------------------------------------------------------------------

import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import { createServer } from "node:http";
import { chat } from "./agent/brain.mjs";
import { TOOLS } from "./agent/tools.mjs";
import {
  agentMetrics,
  callOutcomes,
  callsPerDay,
  costSummary,
  dashboardStats,
  onboarding,
  usage,
} from "./analytics.mjs";
import { authRequired, isAdmin, isBolna, login } from "./auth.mjs";
import { loginAllowed, loginFailed, loginSucceeded, requestAllowed } from "./ratelimit.mjs";
import { erasePatient, patientFootprint, purgeTranscripts, startRetentionSchedule } from "./retention.mjs";
import { safeError, safePath } from "./redact.mjs";
import { buildAgentPayload } from "./bolna/agent-config.mjs";
import {
  agentId,
  fetchRecording,
  getMe,
  lastSyncStatus,
  linkInboundNumber,
  scheduleAgentSync,
  startCall,
  syncAgent,
} from "./bolna/client.mjs";
import {
  callFromGenericWebhook,
  currentLiveCalls,
  handleBolnaWebhook,
  isBolnaPayload,
  removeLiveCall,
  saveCall,
} from "./calls.mjs";
import {
  TASK_TYPES,
  acceptWaitlistOffer,
  careOverview,
  careSettings,
  declineWaitlistOffer,
  delayBroadcast,
  enqueueTask,
  listTasks,
  planCare,
  retryTask,
  runDueTasks,
  runTask,
  startCareScheduler,
  wireCare,
} from "./care.mjs";
import { authenticate, googleClientId, warmClinicWorker, scheduleWorkspaceExports, workspaceRequest, workspaceToken } from "./workspaces.mjs";
import { createCalendarSync } from "./calendar.mjs";
import { config, integrations } from "./config.mjs";
import { feedbackStats, saveFeedback } from "./feedback.mjs";
import { saveIntake } from "./intake.mjs";
import {
  claimPayment,
  createPayment,
  markPaid,
  paymentById,
  paymentPageHtml,
  paymentSettings,
  paymentStats,
  closePayment,
} from "./payments.mjs";
import { RED_FLAGS, assess, triageScript } from "./triage.mjs";
import { addWaitlist, listWaitlist, removeWaitlist } from "./waitlist.mjs";
import { makeId } from "./data.mjs";
import {
  createAppointment,
  events,
  findDoctor,
  freeSlots,
  knowledgeChanged,
  persistRow,
  persistTable,
  recordConfirmation,
  samePhone,
  slotTaken,
  updateAppointment,
  useStore,
} from "./domain.mjs";
import { messagingStatus, notifyPatient } from "./messaging.mjs";
import { runReminders, startReminderSchedule } from "./reminders.mjs";
import { reconcileCalls, startReconcile } from "./bolna/reconcile.mjs";
import { recordingFor } from "./patient-services.mjs";
import { db } from "./state.mjs";
import { identity } from "./auth.mjs";
import { actor, rows } from "./desk-state.mjs";
import { deskView, deskAction, twilioReply, metaReply } from "./desk.mjs";
import { createStore } from "./store/index.mjs";
import { clinicDate, resolveDate } from "./time.mjs";
import { llmModel, llmProvider } from "./agent/llm.mjs";

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

const json = (res, status, body) => {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
  });
  res.end(payload);
};

const noContent = (res) => {
  res.writeHead(204);
  res.end();
};

const fail = (res, status, error, extra = {}) => json(res, status, { error, ...extra });

const MAX_BODY = 2 * 1024 * 1024;

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) return null;
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** What the dashboard sees of a call: internal fields out, recordings proxied. */
function publicCall(c) {
  const { sourceRecordingUrl, ...rest } = c;
  const src = recordingFor(c);
  return { ...rest, recordingUrl: /^https?:\/\//.test(src) ? `/api/calls/${c.id}/recording` : "" };
}

/* ------------------------------------------------------------------ */
/* Routes                                                             */
/* ------------------------------------------------------------------ */

const routes = [];
/** access: "public" | "admin" | "bolna" | "admin-or-bolna" */
const route = (method, pattern, access, handler) => routes.push({ method, pattern, access, handler });

route("GET", /^\/api\/desk$/, "public", (req,res) => {
  const user = identity(req);
  return user ? json(res,200,deskView(user)) : fail(res,401,"Sign in first.");
});
route("POST", /^\/api\/desk$/, "public", async (req,res) => {
  const body = await readBody(req);
  const user = identity(req);
  if (!user) return fail(res,401,"Sign in first.");
  if (!body) return fail(res,400,"Invalid request.");
  const result = await deskAction(user,body);
  return json(res,result.status || 200,result);
});
route("POST", /^\/api\/whatsapp\/twilio$/, "public", twilioReply);

route("GET", /^\/api\/closures$/, "admin", (_req,res)=>json(res,200,rows("closure")));

route("GET", /^\/api\/whatsapp\/meta$/, "public", metaReply);
route("POST", /^\/api\/whatsapp\/meta$/, "public", metaReply);

/* --- health, auth, public config ------------------------------------ */

route("GET", /^\/health$/, "public", (_req, res, _match, { readyState }) =>
  json(res, readyState === "ready" ? 200 : 503, { ok: readyState === "ready", status: readyState, service: "clinicvaani-api", time: new Date().toISOString() })
);

route("GET", /^\/api\/auth\/status$/, "public", (req, res) =>
  json(res, 200, { required: authRequired(), authenticated: !!identity(req), role: identity(req)?.role, utcOffset: config.utcOffset })
);

route("POST", /^\/api\/auth\/login$/, "public", async (req, res) => {
  const body = await readBody(req);
  if (body === null) return fail(res, 400, "Body must be valid JSON");

  // The 400 ms delay below slows guessing. It does not stop it; the lockout
  // does. Checked before the password is looked at, so a locked-out caller
  // cannot keep testing passwords and reading the timing.
  const username = body.username ?? "";
  const allowed = loginAllowed(req, username);
  if (!allowed.ok) {
    res.setHeader("Retry-After", String(allowed.retryAfterSec));
    return fail(res, 429, `Too many failed sign-ins. Try again in ${Math.ceil(allowed.retryAfterSec / 60)} minutes.`);
  }

  await new Promise((r) => setTimeout(r, 400));
  const session = login(body.password, username);
  if (!session) {
    loginFailed(req, username);
    return fail(res, 401, "That password is not right.");
  }
  loginSucceeded(req, username);
  json(res, 200, session);
});

/** What the public landing page may show: the real number to call. */
route("GET", /^\/api\/public\/config$/, "public", (_req, res) =>
  json(res, 200, {
    clinicName: db.clinic?.name ?? "",
    agentName: db.clinic?.agent?.name ?? "",
    demoPhone: config.bolna.phoneNumber || null,
    voiceEnabled: Boolean(integrations.bolna() && agentId()),
  })
);

route("PUT", /^\/api\/workspace-provider$/, "admin", async (req,res,_m,{store}) => {
  if (!config.auth.adminPassword || !isAdmin(req) || process.env.CLINIC_WORKER === "1") return fail(res,403,"Deployment owner access required.");
  if (process.env.GOOGLE_CLIENT_ID) return fail(res,409,"Google sign-in is configured by the host.");
  const id=(await readBody(req))?.clientId;
  if (typeof id !== "string" || !/^[a-zA-Z0-9-]{3,190}\.apps\.googleusercontent\.com$/.test(id)) return fail(res,422,"Enter a Google Web OAuth client ID.");
  db.meta.workspaceGoogleClientId=id;
  store.saveTable("meta");
  await store.flush?.();
  json(res,200,{googleClientId:id});
});
const calendar = createCalendarSync();
route("GET", /^\/api\/integrations\/calendar$/, "admin", (_req, res) => json(res, 200, calendar.status()));
route("PUT", /^\/api\/integrations\/calendar$/, "admin", async (req, res) => {
  if (!authRequired()) return fail(res, 403, "Set ADMIN_PASSWORD before connecting a calendar.");
  const id = (await readBody(req))?.calendarId;
  if (typeof id !== "string" || !id.trim() || id.length > 512) return fail(res, 422, "Enter a Google Calendar ID.");
  try { await calendar.connect(id.trim()); } catch (e) { return fail(res, 422, e.message); }
  void calendar.sync();
  json(res, 200, calendar.status());
});
route("DELETE", /^\/api\/integrations\/calendar$/, "admin", (_req, res) => {
  try { calendar.disconnect(); } catch (e) { return fail(res, 409, e.message); }
  json(res, 200, calendar.status());
});

/* --- integrations ------------------------------------------------------ */

route("GET", /^\/api\/integrations$/, "admin", async (_req, res, _m, ctx) => {
  let wallet = null;
  if (integrations.bolna()) {
    try {
      const me = await getMe();
      wallet = me.wallet ?? me.balance ?? null;
    } catch {
      wallet = null;
    }
  }
  json(res, 200, {
    storage: ctx.store.status(),
    bolna: {
      configured: integrations.bolna(),
      agentId: agentId() || null,
      phoneNumber: config.bolna.phoneNumber || null,
      publicUrl: config.publicUrl || null,
      secretSet: Boolean(config.bolna.secret),
      llm: `${config.bolna.llmProvider}/${config.bolna.llmModel}`,
      voice: `sarvam ${config.bolna.ttsModel} ${config.bolna.ttsVoice}`,
      transcriber: `sarvam ${config.bolna.sttModel}`,
      lastSync: lastSyncStatus(),
      wallet,
    },
    messaging: messagingStatus(),
    llm: { configured: integrations.llm(), provider: llmProvider(), model: llmModel() },
    auth: { required: authRequired() },
  });
});

route("POST", /^\/api\/integrations\/bolna\/sync$/, "admin", async (_req, res) => {
  try {
    json(res, 200, await syncAgent());
  } catch (err) {
    fail(res, 502, err.message);
  }
});

route("POST", /^\/api\/integrations\/bolna\/link-number$/, "admin", async (req, res) => {
  const body = await readBody(req);
  try {
    json(res, 200, await linkInboundNumber(body?.phone || config.bolna.phoneNumber));
  } catch (err) {
    fail(res, 502, err.message);
  }
});

route("GET", /^\/api\/integrations\/bolna\/agent-config$/, "admin", (_req, res) => {
  const payload = JSON.parse(JSON.stringify(buildAgentPayload()).replaceAll(config.bolna.secret || "\u0000", "<BOLNA_SECRET>"));
  json(res, 200, payload);
});

route("POST", /^\/api\/integrations\/sheets\/refresh$/, "admin", async (_req, res, _m, ctx) => {
  if (!ctx.store.refresh) return fail(res, 400, "Google Sheets is not the storage backend");
  await ctx.store.refresh();
  json(res, 200, ctx.store.status());
});

route("POST", /^\/api\/integrations\/bolna\/reconcile$/, "admin", async (_req, res) => {
  try {
    json(res, 200, await reconcileCalls());
  } catch (err) {
    fail(res, 502, err.message);
  }
});

route("POST", /^\/api\/reminders\/run$/, "admin", async (_req, res) => json(res, 200, await runReminders({ force: true })));

/* --- data protection -------------------------------------------------- */

/**
 * What the clinic holds about one number, as counts rather than contents.
 * Answers "what do you have on me" without putting the data back on the wire.
 */
route("GET", /^\/api\/patients\/([^/]+)\/data$/, "admin", (_req, res, [phone]) =>
  json(res, 200, patientFootprint(decodeURIComponent(phone)))
);

/**
 * Erases one patient. Refuses while they have an upcoming appointment, unless
 * ?force=true, because cancelling a visit to satisfy a deletion request is the
 * more surprising of the two outcomes.
 */
route("POST", /^\/api\/patients\/([^/]+)\/erase$/, "admin", (_req, res, [phone], { url }) => {
  const result = erasePatient(decodeURIComponent(phone), { force: url.searchParams.get("force") === "true" });
  if (!result.ok) return fail(res, result.status, result.error);
  json(res, 200, result);
});

/** Forces the transcript purge rather than waiting for the daily run. */
route("POST", /^\/api\/retention\/run$/, "admin", (_req, res) => json(res, 200, purgeTranscripts()));

/* --- live calls ---------------------------------------------------- */

route("GET", /^\/api\/live-calls$/, "admin", (_req, res) => json(res, 200, currentLiveCalls()));

/**
 * Bolna cannot hand a live call to a browser, so "take over" flags the caller
 * for an immediate staff call-back and removes the card.
 */
route("POST", /^\/api\/live-calls\/([^/]+)\/takeover$/, "admin", (_req, res, [id]) => {
  const live = db.liveCalls.find((c) => c.id === id);
  removeLiveCall(id);
  if (live) {
    const call = db.calls.find((c) => c.executionId === id);
    if (call) {
      call.needsFollowUp = true;
      call.resolved = false;
      persistRow("calls", call);
    } else {
      db.meta.takeovers = { ...(db.meta.takeovers ?? {}), [id]: new Date().toISOString() };
      persistTable("meta");
    }
  }
  json(res, 200, { ok: true });
});

/* --- dashboard ----------------------------------------------------- */

route("GET", /^\/api\/dashboard\/stats$/, "admin", (_req, res) => json(res, 200, dashboardStats()));

route("GET", /^\/api\/dashboard\/calls-per-day$/, "admin", (_req, res, _m, { url }) => {
  const days = Math.min(Math.max(Number(url.searchParams.get("days") ?? 7) || 7, 1), 90);
  json(res, 200, callsPerDay(days));
});

route("GET", /^\/api\/dashboard\/call-outcomes$/, "admin", (_req, res) => json(res, 200, callOutcomes()));

/** What the agent costs to run, from real call lengths and configured rates. */
route("GET", /^\/api\/dashboard\/cost$/, "admin", (_req, res, _m, { url }) =>
  json(res, 200, costSummary(Math.min(365, Math.max(1, Number(url.searchParams.get("days")) || 30))))
);

/* --- calls --------------------------------------------------------- */

route("GET", /^\/api\/calls$/, "admin", (_req, res, _m, { url }) => {
  const p = url.searchParams;
  const search = (p.get("search") ?? "").toLowerCase();
  const outcome = p.get("outcome");
  const language = p.get("language");
  const from = p.get("from");
  const to = p.get("to");
  const needsReview = p.get("needsReview") === "true";

  const out = db.calls
    .filter((c) => {
      if (outcome && outcome !== "all" && c.outcome !== outcome) return false;
      if (language && language !== "all" && c.language !== language) return false;
      if (needsReview && c.resolved) return false;
      const t = new Date(c.startedAt).getTime();
      if (from && t < new Date(from).getTime()) return false;
      if (to && t > new Date(to).getTime()) return false;
      if (search) {
        const hay = `${c.callerName} ${c.phone} ${c.summary} ${c.intent}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    })
    .sort((a, b) => new Date(b.startedAt) - new Date(a.startedAt))
    .map(publicCall);

  json(res, 200, out);
});

route("GET", /^\/api\/calls\/([^/]+)\/recording$/, "admin", async (_req, res, [id]) => {
  const call = db.calls.find((c) => c.id === id);
  const src = call && recordingFor(call);
  if (!call || !/^https?:\/\//.test(src ?? "")) return fail(res, 404, "No recording for this call");
  try {
    const upstream = await fetchRecording(src);
    if (upstream.statusCode !== 200) {
      upstream.destroy();
      return fail(res, 502, `The recording could not be fetched (${upstream.statusCode})`);
    }
    const mediaType = String(upstream.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
    if (mediaType && !/^(audio\/|video\/mp4$|application\/(?:ogg|octet-stream)$)/.test(mediaType)) {
      upstream.destroy();
      return fail(res, 502, "The provider returned an unsupported recording format.");
    }
    res.writeHead(200, {
      "Content-Type": mediaType || "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, max-age=3600",
    });
    await pipeline(upstream, res);
  } catch (err) {
    if (!res.headersSent) fail(res, 502, `The recording could not be fetched: ${err.message}`);
    else res.end();
  }
});

route("GET", /^\/api\/calls\/([^/]+)$/, "admin", (_req, res, [id]) => {
  const call = db.calls.find((c) => c.id === id);
  if (!call) return fail(res, 404, `Call ${id} not found`);
  json(res, 200, publicCall(call));
});

route("PATCH", /^\/api\/calls\/([^/]+)$/, "admin", async (req, res, [id]) => {
  const call = db.calls.find((c) => c.id === id);
  if (!call) return fail(res, 404, `Call ${id} not found`);
  const body = await readBody(req);
  if (body === null) return fail(res, 400, "Body must be valid JSON");
  for (const k of ["needsFollowUp", "resolved", "outcome", "intent", "summary", "callerName", "tags"]) {
    if (body[k] !== undefined) call[k] = body[k];
  }
  if (body.resolved === true) call.needsFollowUp = false;
  persistRow("calls", call);
  json(res, 200, publicCall(call));
});

/* --- post-call webhooks -------------------------------------------- */

/**
 * POST /api/calls/webhook: our documented payload (docs/VOICE-AGENT.md), or
 * Bolna's native execution payload, which is detected and handled below.
 */
route("POST", /^\/api\/calls\/webhook$/, "admin-or-bolna", async (req, res) => {
  const body = await readBody(req);
  if (body === null) return fail(res, 400, "Body must be valid JSON");
  if (isBolnaPayload(body)) return json(res, 200, await handleBolnaWebhook(body));
  const call = callFromGenericWebhook(body);
  json(res, 201, publicCall(saveCall(call)));
});

/**
 * POST /api/bolna/webhook?token=BOLNA_SECRET: set as the agent's webhook_url.
 * Bolna posts here on every status change. We answer at once and process
 * afterwards, so Bolna never times out waiting for the call analysis.
 */
route("POST", /^\/api\/bolna\/webhook$/, "bolna", async (req, res) => {
  const body = await readBody(req);
  if (body === null) return fail(res, 400, "Body must be valid JSON");
  json(res, 200, { ok: true });
  handleBolnaWebhook(body).catch((err) => console.error("[bolna] webhook processing failed:", safeError(err)));
});

/* --- Bolna tools, called mid-call ---------------------------------- */

route(/^(GET|POST)$/, /^\/api\/bolna\/tools\/([a-z_]+)$/, "bolna", async (req, res, [name], { url }) => {
  const tool = Object.hasOwn(TOOLS, name) ? TOOLS[name] : null;
  if (!tool) return fail(res, 404, `Unknown tool ${name}`);
  const body = req.method === "POST" ? await readBody(req) : {};
  if (body === null) return fail(res, 400, "Body must be valid JSON");
  const args = { ...Object.fromEntries(url.searchParams), ...(body ?? {}) };
  delete args.token;
  const started = Date.now();
  let result;
  try {
    result = await tool.run(args);
  } catch (err) {
    console.error(`[bolna] tool ${name} failed:`, safeError(err));
    result = { ok: false, message: "Something went wrong on our side. Apologise and offer a call back from the clinic." };
  }
  console.log(`[bolna] ${name} -> ${result.ok ? "ok" : "no"} in ${Date.now() - started} ms`);
  // Always 200: Bolna hands the body to the LLM and ignores the status code.
  json(res, 200, result);
});

route("GET", /^\/api\/saved-views$/, "admin", (_req, res) => json(res, 200, db.savedViews));

/* --- appointments and slots ---------------------------------------- */

route("GET", /^\/api\/appointments$/, "admin", (_req, res, _m, { url }) => {
  const p = url.searchParams;
  const from = p.get("from");
  const to = p.get("to");
  const status = p.get("status");
  const phone = p.get("phone");
  const out = db.appointments
    .filter((a) => {
      if (status && status !== "all" && a.status !== status) return false;
      if (phone && !samePhone(a.phone, phone)) return false;
      const t = new Date(a.startsAt).getTime();
      if (from && t < new Date(from).getTime()) return false;
      if (to && t > new Date(to).getTime()) return false;
      return true;
    })
    .sort((a, b) => new Date(a.startsAt) - new Date(b.startsAt));
  json(res, 200, out);
});

route("GET", /^\/api\/appointments\/([^/]+)$/, "admin", (_req, res, [id]) => {
  const apt = db.appointments.find((a) => a.id === id);
  if (!apt) return fail(res, 404, `Appointment ${id} not found`);
  json(res, 200, apt);
});

/**
 * GET /api/slots?doctorId=&date=YYYY-MM-DD   -> { slots: ["09:00", ...] }   (clinic time)
 * GET /api/slots?doctorId=&startsAt=ISO      -> { available: true|false }
 */
route("GET", /^\/api\/slots$/, "admin-or-bolna", (_req, res, _m, { url }) => {
  const p = url.searchParams;
  const query = p.get("doctorId") ?? p.get("doctor");
  if (!query) return fail(res, 400, "doctorId is required");
  const doctor = findDoctor(query);
  if (!doctor) return fail(res, 404, `Doctor ${query} not found`);

  const startsAt = p.get("startsAt");
  if (startsAt) {
    if (Number.isNaN(new Date(startsAt).getTime())) return fail(res, 400, "startsAt must be an ISO 8601 date");
    return json(res, 200, { available: !slotTaken(doctor.id, startsAt, p.get("ignoreId") ?? undefined) });
  }

  const date = resolveDate(p.get("date") ?? "today");
  if (!date) return fail(res, 400, "Choose a valid calendar date.");
  json(res, 200, { doctorId: doctor.id, date, slots: freeSlots(doctor, date) });
});

route("POST", /^\/api\/appointments$/, "admin-or-bolna", async (req, res) => {
  const body = await readBody(req);
  if (body === null) return fail(res, 400, "Body must be valid JSON");
  const result = createAppointment(body ?? {}, { strictHours: body?.bookedBy === "ai" });
  if (!result.ok) return fail(res, result.status, result.error);
  const apt = result.appointment;
  // Wait briefly for the confirmation so whatsappSent is true when we answer;
  // a slow provider finishes in the background and updates the row then.
  const sent = notifyPatient("confirmed", apt).then(({ channel }) => recordConfirmation(apt, channel));
  await Promise.race([sent, new Promise((r) => setTimeout(r, 4000))]);
  json(res, 201, apt);
});

route("PATCH", /^\/api\/appointments\/([^/]+)$/, "admin-or-bolna", async (req, res, [id]) => {
  const body = await readBody(req);
  if (body === null) return fail(res, 400, "Body must be valid JSON");
  const result = updateAppointment(id, body ?? {});
  if (!result.ok) return fail(res, result.status, result.error);
  const apt = result.appointment;
  if (body.status === "cancelled" && result.previousStatus !== "cancelled") {
    void notifyPatient("cancelled", apt);
  } else if (result.moved) {
    const sent = notifyPatient("rescheduled", apt).then(({ channel }) => recordConfirmation(apt, channel));
    await Promise.race([sent, new Promise((r) => setTimeout(r, 4000))]);
  }
  json(res, 200, apt);
});

/* --- doctors ------------------------------------------------------- */

const DOCTOR_FIELDS = ["name", "speciality", "fee", "slotDurationMin", "availability"];
const clockTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
function doctorError(body) {
  if (body.name !== undefined && (typeof body.name !== "string" || !body.name.trim())) return "A doctor name is required.";
  if (body.slotDurationMin !== undefined && (!Number.isInteger(Number(body.slotDurationMin)) || Number(body.slotDurationMin) < 1 || Number(body.slotDurationMin) > 1440)) return "Slot length must be 1 to 1440 whole minutes.";
  if (body.fee !== undefined && (!Number.isFinite(Number(body.fee)) || Number(body.fee) < 0)) return "Enter a nonnegative consultation fee.";
  const validBlock = (b) => b && Number.isInteger(Number(b.day)) && Number(b.day) >= 0 && Number(b.day) <= 6 && clockTime.test(b.start) && (clockTime.test(b.end) || b.end === "24:00") && b.start < b.end;
  if (body.availability !== undefined && (!Array.isArray(body.availability) || !body.availability.every(validBlock))) return "Check the days and times in the doctor's availability.";
}

route("GET", /^\/api\/doctors$/, "admin-or-bolna", (_req, res) => json(res, 200, db.doctors));

route("POST", /^\/api\/doctors$/, "admin", async (req, res) => {
  const body = await readBody(req);
  if (body === null) return fail(res, 400, "Body must be valid JSON");
  if (!body.name) return fail(res, 422, "name is required");
  const error = doctorError(body);
  if (error) return fail(res, 422, error);
  const slug = String(body.name).toLowerCase().replace(/^dr\.?\s*/, "").split(/\s+/).pop()?.replace(/[^a-z]/g, "");
  const id = slug && !db.doctors.some((d) => d.id === `doc-${slug}`) ? `doc-${slug}` : makeId("doc");
  const doctor = {
    id,
    name: body.name,
    speciality: body.speciality ?? "General Physician",
    fee: Number(body.fee ?? 500),
    slotDurationMin: Number(body.slotDurationMin ?? 15) || 15,
    availability: (body.availability ?? []).map((b) => ({ day: Number(b.day), start: b.start, end: b.end })),
  };
  db.doctors.push(doctor);
  persistTable("doctors");
  knowledgeChanged();
  json(res, 201, doctor);
});

route("PATCH", /^\/api\/doctors\/([^/]+)$/, "admin", async (req, res, [id]) => {
  const doctor = db.doctors.find((d) => d.id === id);
  if (!doctor) return fail(res, 404, `Doctor ${id} not found`);
  const body = await readBody(req);
  if (body === null) return fail(res, 400, "Body must be valid JSON");
  const error = doctorError(body);
  if (error) return fail(res, 422, error);
  for (const k of DOCTOR_FIELDS) if (body[k] !== undefined) doctor[k] = body[k];
  if (body.availability) doctor.availability = body.availability.map(({ day, start, end }) => ({ day: Number(day), start, end }));
  doctor.fee = Number(doctor.fee) || 0;
  doctor.slotDurationMin = Number(doctor.slotDurationMin) || 15;
  persistTable("doctors");
  knowledgeChanged();
  json(res, 200, doctor);
});

route("DELETE", /^\/api\/doctors\/([^/]+)$/, "admin", (_req, res, [id]) => {
  if (db.appointments.some((a) => a.doctorId === id && ["confirmed", "rescheduled"].includes(a.status) && Date.parse(a.startsAt) >= Date.now())) return fail(res, 409, "Move or cancel this doctor's upcoming appointments first.");
  const before = db.doctors.length;
  db.doctors = db.doctors.filter((d) => d.id !== id);
  if (db.doctors.length === before) return fail(res, 404, `Doctor ${id} not found`);
  persistTable("doctors");
  knowledgeChanged();
  noContent(res);
});

/* --- clinic, faqs, knowledge --------------------------------------- */

route("GET", /^\/api\/clinic$/, "admin-or-bolna", (_req, res) => json(res, 200, db.clinic));

route("PUT", /^\/api\/clinic$/, "admin", async (req, res) => {
  const body = await readBody(req);
  if (body === null) return fail(res, 400, "Body must be valid JSON");
  const next = { ...db.clinic, ...body };
  if (body.agent) next.agent = { ...db.clinic.agent, ...body.agent };
  if (body.escalation) next.escalation = { ...db.clinic.escalation, ...body.escalation };
  if (Array.isArray(body.faqs)) {
    next.faqs = body.faqs
      .filter((f) => f && f.question)
      .map((f) => ({ id: f.id || makeId("faq"), question: f.question, answer: f.answer ?? "", hits: Number(f.hits ?? 0) }));
  }
  db.clinic = next;
  persistTable("clinic");
  knowledgeChanged();
  json(res, 200, db.clinic);
});

/** The FAQ tool: FAQs plus the knowledge base, as VOICE-AGENT.md recommends. */
route("GET", /^\/api\/faqs$/, "admin-or-bolna", (_req, res) => json(res, 200, db.clinic.faqs));

route("GET", /^\/api\/knowledge$/, "admin", (_req, res) => json(res, 200, db.knowledge));

route("POST", /^\/api\/knowledge$/, "admin", async (req, res) => {
  const body = await readBody(req);
  if (body === null) return fail(res, 400, "Body must be valid JSON");
  if (!body.title || !body.body) return fail(res, 422, "title and body are required");
  const item = {
    id: makeId("kb"),
    title: body.title,
    body: body.body,
    source: ["faq", "document", "staff"].includes(body.source) ? body.source : "staff",
    updatedAt: new Date().toISOString(),
  };
  db.knowledge.unshift(item);
  persistTable("knowledge");
  knowledgeChanged();
  json(res, 201, item);
});

route("PATCH", /^\/api\/knowledge\/([^/]+)$/, "admin", async (req, res, [id]) => {
  const item = db.knowledge.find((k) => k.id === id);
  if (!item) return fail(res, 404, `Knowledge item ${id} not found`);
  const body = await readBody(req);
  if (body === null) return fail(res, 400, "Body must be valid JSON");
  for (const k of ["title", "body", "source"]) if (body[k] !== undefined) item[k] = body[k];
  item.updatedAt = new Date().toISOString();
  persistTable("knowledge");
  knowledgeChanged();
  json(res, 200, item);
});

route("DELETE", /^\/api\/knowledge\/([^/]+)$/, "admin", (_req, res, [id]) => {
  const before = db.knowledge.length;
  db.knowledge = db.knowledge.filter((k) => k.id !== id);
  if (db.knowledge.length === before) return fail(res, 404, `Knowledge item ${id} not found`);
  persistTable("knowledge");
  knowledgeChanged();
  noContent(res);
});

/* --- agent --------------------------------------------------------- */

route("GET", /^\/api\/agent\/metrics$/, "admin", (_req, res) => json(res, 200, agentMetrics()));

/** The test console: one utterance, a real agent reply, and a verdict. */
route("POST", /^\/api\/agent\/test$/, "admin", async (req, res) => {
  const body = await readBody(req);
  if (body === null) return fail(res, 400, "Body must be valid JSON");
  const utterance = String(body.utterance ?? "").trim();
  if (!utterance) return fail(res, 422, "utterance is required");
  const out = await chat({ sessionId: `test-${makeId("t")}`, message: utterance });
  const unsure = /samajh nahi|not sure|call back|staff .*call|don't know|pata nahi/i.test(out.reply);
  const verdict = out.escalated ? "warn" : unsure ? "warn" : "pass";
  json(res, 200, {
    transcript: [
      { role: "user", text: utterance },
      { role: "ai", text: out.reply },
    ],
    verdict,
    note: out.escalated
      ? "The agent handed this to staff. Right for emergencies and requests for a human; otherwise add the answer to the knowledge base."
      : unsure
        ? "The agent was not sure. Add this to the FAQs or knowledge base so it can answer directly."
        : `Answered${out.actions.length ? ` using ${[...new Set(out.actions)].join(", ")}` : ""}${out.engine === "rules" ? " (rule-based: set OPENAI_API_KEY for the full agent)" : ""}.`,
  });
});

/** The "Try the agent" dock. Bookings here are dry runs. */
route("POST", /^\/api\/agent\/simulate$/, "admin", async (req, res) => {
  const body = await readBody(req);
  if (body === null) return fail(res, 400, "Body must be valid JSON");
  const message = String(body.message ?? "").trim();
  if (!message) return fail(res, 422, "message is required");
  const out = await chat({ sessionId: body.sessionId, message, history: body.history });
  json(res, 200, out);
});

/** "Call me": the phone agent rings this number, so you can hear the real thing. */
route("POST", /^\/api\/agent\/call$/, "admin", async (req, res) => {
  const body = await readBody(req);
  if (body === null) return fail(res, 400, "Body must be valid JSON");
  const phone = String(body.phone ?? "").trim();
  if (phone.replace(/\D/g, "").length < 10) return fail(res, 422, "Enter a valid 10 digit mobile number.");
  if (!integrations.bolna()) return fail(res, 503, "The phone agent is not connected yet. Add BOLNA_API_KEY on the server.");
  try {
    const out = await startCall(phone, { test: true });
    json(res, 200, { ok: true, executionId: out.execution_id ?? null, status: out.status ?? "queued" });
  } catch (err) {
    fail(res, 502, err.message);
  }
});

/* --- outbound, usage, onboarding ----------------------------------- */

route("GET", /^\/api\/campaigns$/, "admin", (_req, res) => json(res, 200, db.campaigns));

route("POST", /^\/api\/campaigns$/, "admin", async (req, res) => {
  const body = await readBody(req);
  if (body === null) return fail(res, 400, "Body must be valid JSON");
  if (!body.name) return fail(res, 422, "name is required");
  const campaign = {
    status: "scheduled",
    type: "reminder",
    channel: "whatsapp",
    script: "",
    ...body,
    id: makeId("camp"),
    contacted: 0,
    connected: 0,
    converted: 0,
    audience: Number(body.audience ?? 0),
  };
  db.campaigns.unshift(campaign);
  persistTable("campaigns");
  json(res, 201, campaign);
});

route("PATCH", /^\/api\/campaigns\/([^/]+)$/, "admin", async (req, res, [id]) => {
  const campaign = db.campaigns.find((c) => c.id === id);
  if (!campaign) return fail(res, 404, `Campaign ${id} not found`);
  const body = await readBody(req);
  if (body === null) return fail(res, 400, "Body must be valid JSON");
  for (const k of ["status", "name", "script", "channel", "scheduledAt"]) if (body[k] !== undefined) campaign[k] = body[k];
  persistTable("campaigns");
  json(res, 200, campaign);
});

route("GET", /^\/api\/usage$/, "admin", (_req, res) => json(res, 200, usage()));

route("GET", /^\/api\/onboarding$/, "admin", (_req, res) => json(res, 200, onboarding()));

route("PATCH", /^\/api\/onboarding\/([^/]+)$/, "admin", async (req, res, [id]) => {
  if (!db.onboarding.some((s) => s.id === id)) return fail(res, 404, `Step ${id} not found`);
  const body = await readBody(req);
  if (body === null) return fail(res, 400, "Body must be valid JSON");
  if (typeof body.done === "boolean") {
    db.meta.onboardingDone = { ...(db.meta.onboardingDone ?? {}), [id]: body.done };
    persistTable("meta");
  }
  json(res, 200, onboarding().find((s) => s.id === id));
});

/* --- care: triage, automations, waitlist, payments, feedback, intake --- */

/**
 * POST /api/triage  body { symptoms, durationDays, redFlags, ageYears }
 * Sorts a patient to the right doctor and an urgency. Never a diagnosis.
 */
route("POST", /^\/api\/triage$/, "admin-or-bolna", async (req, res) => {
  const body = await readBody(req);
  if (body === null) return fail(res, 400, "Body must be valid JSON");
  const result = assess(body);
  json(res, 200, { ...result, script: triageScript(result), redFlagList: RED_FLAGS.map((f) => f.id) });
});

/** GET /api/care/overview -> every care number the dashboard shows, in one call. */
route("GET", /^\/api\/care\/overview$/, "admin", (_req, res) => json(res, 200, careOverview()));

/** PUT /api/care/settings  body { care: {...}, payments: {...} } */
route("PUT", /^\/api\/care\/settings$/, "admin", async (req, res) => {
  const body = await readBody(req);
  if (body === null) return fail(res, 400, "Body must be valid JSON");
  if (body.care?.reminderCallTime !== undefined && !clockTime.test(body.care.reminderCallTime)) return fail(res, 422, "Enter a reminder time in HH:mm format.");
  if (body.payments?.advanceAmount !== undefined && (!Number.isFinite(Number(body.payments.advanceAmount)) || Number(body.payments.advanceAmount) < 0)) return fail(res, 422, "Enter a valid advance amount.");
  if (body.care && typeof body.care === "object") {
    db.clinic.care = { ...(db.clinic.care ?? {}), ...body.care };
  }
  if (body.payments && typeof body.payments === "object") {
    db.clinic.payments = { ...(db.clinic.payments ?? {}), ...body.payments };
  }
  persistTable("clinic");
  knowledgeChanged();
  json(res, 200, { care: careSettings(), payments: paymentSettings() });
});

/** GET /api/automations?status=&type= -> the queue, newest first. */
route("GET", /^\/api\/automations$/, "admin", (_req, res, _m, { url }) =>
  json(res, 200, listTasks({ status: url.searchParams.get("status") ?? "all", type: url.searchParams.get("type") ?? "all" }))
);

/** POST /api/automations  body { type, appointmentId, phone, patientName } */
route("POST", /^\/api\/automations$/, "admin", async (req, res) => {
  const body = await readBody(req);
  if (body === null) return fail(res, 400, "Body must be valid JSON");
  if (!Object.hasOwn(TASK_TYPES, body.type)) return fail(res, 422, `Unknown task type. Use one of: ${Object.keys(TASK_TYPES).join(", ")}`);
  const apt = body.appointmentId ? db.appointments.find((a) => a.id === body.appointmentId) : null;
  if (body.appointmentId && !apt) return fail(res, 404, "That appointment was not found.");
  if (body.dueAt !== undefined && !Number.isFinite(new Date(body.dueAt).getTime())) return fail(res, 422, "Invalid queue date.");
  const task = enqueueTask(
    body.type,
    {
      appointmentId: apt?.id ?? body.appointmentId ?? null,
      patientName: apt?.patientName ?? body.patientName ?? "",
      phone: apt?.phone ?? body.phone ?? "",
      doctorId: apt?.doctorId ?? body.doctorId ?? null,
      payload: body.payload ?? {},
    },
    { dueAt: body.dueAt ?? Date.now(), source: "staff", dedupeKey: `${body.type}:manual:${makeId("m")}` }
  );
  json(res, 201, task);
});

/** POST /api/automations/run  body { force } -> plan, then run what is due. */
route("POST", /^\/api\/automations\/run$/, "admin", async (req, res) => {
  const body = await readBody(req);
  if (body === null) return fail(res, 400, "Body must be valid JSON");
  const plan = await planCare();
  const run = await runDueTasks({ force: Boolean(body?.force) });
  json(res, 200, { plan, run });
});

/** POST /api/automations/:id/retry */
route("POST", /^\/api\/automations\/([^/]+)\/retry$/, "admin", async (_req, res, [id]) => {
  const out = retryTask(id);
  if (!out.ok) return fail(res, out.status, out.error);
  const task = await runTask(out.task);
  json(res, 200, task);
});

/**
 * POST /api/care/actions  body { action, appointmentId?, doctorId?, minutes?, date? }
 * The one-tap buttons: each queues the work and runs it now, so the answer the
 * dashboard shows is what actually happened.
 */
route("POST", /^\/api\/care\/actions$/, "admin", async (req, res) => {
  const body = await readBody(req);
  if (body === null) return fail(res, 400, "Body must be valid JSON");
  const action = String(body.action ?? "").trim();
  const apt = body.appointmentId ? db.appointments.find((a) => a.id === body.appointmentId) : null;

  if (action === "run-queue") {
    const plan = await planCare();
    const run = await runDueTasks({ force: true });
    return json(res, 200, { ok: true, plan, run });
  }

  if (action === "delay-broadcast") {
    const out = delayBroadcast({
      doctorId: body.doctorId,
      minutes: body.minutes ?? 30,
      date: body.date,
      channel: body.channel ?? "whatsapp",
      only: body.only ?? "today",
    });
    if (!out.ok) return fail(res, out.status, out.error);
    const run = await runDueTasks({ taskIds: out.tasks, limit: out.tasks.length });
    const delivered = out.tasks.filter((id) => db.automations.some((t) => t.id === id && t.status === "done" && t.outcome === "sent")).length;
    return json(res, 200, { ok: true, ...out, delivered, run });
  }

  if (action === "waitlist-offer") {
    const out = requireSlotOffer(body);
    if (!out.ok) return fail(res, out.status, out.error);
    const task = await runTask(out.task);
    return json(res, 200, { ok: true, task });
  }

  if (action === "recovery") {
    const phone = String(body.phone ?? "").trim();
    if (phone.replace(/\D/g, "").length < 10) return fail(res, 422, "A phone number is required.");
    const task = enqueueTask(
      "missed_recovery",
      { patientName: body.patientName ?? "", phone, payload: { slots: body.slots ?? [] } },
      { dueAt: Date.now(), source: "staff", dedupeKey: `missed_recovery:manual:${makeId("m")}` }
    );
    const out = await runTask(task);
    return json(res, 200, { ok: out.status === "done", task: out });
  }

  const TYPE_FOR = {
    "reminder-call": "reminder_call",
    "intake-call": "intake_call",
    "feedback-call": "feedback_call",
    "payment-link": "payment_link",
    "doctor-brief": "doctor_brief",
  };
  const type = TYPE_FOR[action];
  if (!type) return fail(res, 422, `Unknown action "${action}"`);
  if (!apt) return fail(res, 404, "That appointment was not found.");

  const task = enqueueTask(
    type,
    { appointmentId: apt.id, patientName: apt.patientName, phone: apt.phone, doctorId: apt.doctorId },
    { dueAt: Date.now(), source: "staff", dedupeKey: `${type}:manual:${makeId("m")}` }
  );
  const out = await runTask(task);
  json(res, 200, { ok: out.status === "done", task: out });
});

function requireSlotOffer(body) {
  const apt = body.appointmentId ? db.appointments.find((a) => a.id === body.appointmentId) : null;
  if (!apt) return { ok: false, status: 404, error: "That appointment was not found." };
  const out = offerFreedSlot({ doctorId: apt.doctorId, startsAt: apt.startsAt, appointmentId: apt.id });
  if (!out.offered) return { ok: false, status: 409, error: out.reason };
  return { ok: true, task: out.task };
}

/* --- waitlist ------------------------------------------------------- */

route("GET", /^\/api\/waitlist$/, "admin-or-bolna", (_req, res, _m, { url }) =>
  json(res, 200, listWaitlist({ status: url.searchParams.get("status") ?? "all" }))
);

route("POST", /^\/api\/waitlist$/, "admin", async (req, res) => {
  const body = await readBody(req);
  if (body === null) return fail(res, 400, "Body must be valid JSON");
  const out = addWaitlist(body ?? {});
  if (!out.ok) return fail(res, out.status, out.error);
  json(res, out.duplicate ? 200 : 201, out.entry);
});

route("DELETE", /^\/api\/waitlist\/([^/]+)$/, "admin", (_req, res, [id]) => {
  const out = removeWaitlist(id);
  if (!out.ok) return fail(res, out.status, out.error);
  noContent(res);
});

/** POST /api/waitlist/offers/:id  body { decision: "accept" | "decline" } */
route("POST", /^\/api\/waitlist\/offers\/([^/]+)$/, "admin-or-bolna", async (req, res, [id]) => {
  const body = await readBody(req);
  if (body === null) return fail(res, 400, "Body must be valid JSON");
  const decision = String(body.decision ?? "").toLowerCase();
  if (decision === "accept") {
    const out = acceptWaitlistOffer(id);
    if (!out.ok) return fail(res, out.status, out.error);
    return json(res, 200, out);
  }
  if (decision === "decline") {
    const out = declineWaitlistOffer(id, { reason: body.reason });
    if (!out.ok) return fail(res, out.status, out.error);
    return json(res, 200, out);
  }
  fail(res, 422, 'decision must be "accept" or "decline"');
});

/* --- payments ------------------------------------------------------- */

route("GET", /^\/api\/payments$/, "admin", (_req, res) =>
  json(res, 200, { payments: db.payments, stats: paymentStats(), settings: paymentSettings() })
);

/** POST /api/payments  body { appointmentId, amount? } -> creates (or reuses) a link. */
route("POST", /^\/api\/payments$/, "admin", async (req, res) => {
  const body = await readBody(req);
  if (body === null) return fail(res, 400, "Body must be valid JSON");
  const apt = db.appointments.find((a) => a.id === body.appointmentId);
  if (!apt) return fail(res, 404, "That appointment was not found.");
  const out = createPayment(apt, { amount: body.amount });
  if (!out.ok) return fail(res, 422, out.error);
  json(res, out.reused ? 200 : 201, out.payment);
});

/** POST /api/payments/:id/paid  body { reference? } — the clinic confirms the money. */
route("POST", /^\/api\/payments\/([^/]+)\/paid$/, "admin", async (req, res, [id]) => {
  const body = await readBody(req);
  if (body === null) return fail(res, 400, "Body must be valid JSON");
  const out = markPaid(id, { reference: body.reference, via: body.via ?? "staff", amount: body.amount });
  if (!out.ok) return fail(res, out.status ?? 404, out.error);
  json(res, 200, out.payment);
});

route("POST", /^\/api\/payments\/([^/]+)\/waive$/, "admin", (_req, res, [id]) => {
  const out = closePayment(id);
  if (!out.ok) return fail(res, out.status ?? 404, out.error);
  json(res, 200, out.payment);
});

/**
 * POST /api/payments/:id/claim — the "I have paid" button on the hosted page.
 * Accepts a form post and redirects back, so it works without JavaScript.
 */
route("POST", /^\/api\/payments\/([^/]+)\/claim$/, "public", async (req, res, [id]) => {
  const payment = paymentById(id);
  if (!payment) return fail(res, 404, "That payment link is not valid.");
  // The page posts a plain form; read it so the browser is not left mid-upload.
  for await (const _chunk of req) void _chunk;
  claimPayment(id, {});
  res.writeHead(303, { Location: `/pay/${encodeURIComponent(id)}` });
  res.end();
});

/** POST /api/payments/webhook?token= — a provider (or the clinic's own script) confirms money. */
route("POST", /^\/api\/payments\/webhook$/, "public", async (req, res, _m, { url }) => {
  const token = url.searchParams.get("token") ?? "";
  const secret = config.payments.webhookSecret;
  if (!secret || token !== secret) return fail(res, 401, "Bad webhook token");
  const body = await readBody(req);
  if (body === null) return fail(res, 400, "Body must be valid JSON");
  const id = body.paymentId ?? body.id ?? body.reference;
  if (!id) return fail(res, 422, "paymentId is required");
  const status = String(body.status ?? "paid").toLowerCase();
  if (!["paid", "failed", "expired"].includes(status)) return fail(res, 422, `Unknown status ${status}`);
  const out = status === "paid" ? markPaid(id, { reference: body.reference ?? body.utr, via: body.provider ?? "webhook", amount: body.amount }) : closePayment(id, "expired");
  if (!out.ok) return fail(res, out.status ?? 404, out.error);
  json(res, 200, { ok: true, payment: out.payment });
});

/** GET /pay/:id — the page the WhatsApp link opens. Public by design: no clinical data on it. */
route("GET", /^\/pay\/([^/]+)$/, "public", (_req, res, [id]) => {
  const payment = paymentById(id);
  if (!payment) {
    res.writeHead(404, { "Content-Type": "text/html; charset=utf-8" });
    return res.end("<!doctype html><title>Link expired</title><p style=\"font-family:system-ui;padding:40px\">This payment link is not valid. Please call the clinic.</p>");
  }
  const html = paymentPageHtml(payment);
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": Buffer.byteLength(html),
    "Cache-Control": "no-store",
  });
  res.end(html);
});

/* --- feedback and intake -------------------------------------------- */

route("GET", /^\/api\/feedback$/, "admin", (_req, res) =>
  json(res, 200, { feedback: db.feedback, stats: feedbackStats() })
);

route("POST", /^\/api\/feedback$/, "admin-or-bolna", async (req, res) => {
  const body = await readBody(req);
  if (body === null) return fail(res, 400, "Body must be valid JSON");
  const out = saveFeedback({ ...body, channel: body.channel ?? "staff" });
  if (!out.ok) return fail(res, 422, out.error);
  json(res, 201, out.feedback);
});

route("GET", /^\/api\/intakes$/, "admin", (_req, res, _m, { url }) => {
  const appointmentId = url.searchParams.get("appointmentId");
  const list = appointmentId ? db.intakes.filter((i) => i.appointmentId === appointmentId) : db.intakes;
  json(res, 200, list);
});

route("POST", /^\/api\/intakes$/, "admin", async (req, res) => {
  const body = await readBody(req);
  if (body === null) return fail(res, 400, "Body must be valid JSON");
  const out = saveIntake({ ...body, source: body.source ?? "staff" });
  if (!out.ok) return fail(res, 422, out.error);
  json(res, 201, out.intake);
});

/* ------------------------------------------------------------------ */
/* Server                                                             */
/* ------------------------------------------------------------------ */

function allowOrigin(origin) {
  if (config.corsOrigins.includes("*")) return "*";
  return config.corsOrigins.includes(origin) ? origin : "";
}

const methodMatches = (m, method) => (typeof m === "string" ? m === method : m.test(method));

export function createApiServer({ store = createStore() } = {}) {
  useStore(store);
  // Care listens to the domain: a booking, a cancellation and a missed call
  // each queue their own follow-up. Idempotent, so the scheduler can call it too.
  wireCare();
  let readyState = "starting";
  const ready = store.init().then(() => {
    readyState = "ready";
    events.on("knowledge", () => scheduleAgentSync());
  });
  ready.catch((err) => {
    readyState = "unavailable";
    console.error("[server] storage failed to start:", err.message);
  });

  const server = createServer(async (req, res) => {
    const origin = req.headers.origin ?? "";
    const allowed = allowOrigin(origin);
    if (allowed) res.setHeader("Access-Control-Allow-Origin", allowed);
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,PATCH,PUT,DELETE,OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization");
    res.setHeader("Vary", "Origin");

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      return res.end();
    }

    let url;
    try { url = new URL(req.url ?? "/", "http://localhost"); }
    catch { return fail(res, 400, "Invalid request URL"); }
    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (path !== "/health") {
      try {
        await ready;
      } catch (err) {
        return fail(res, 503, `Storage is not available: ${err.message}`);
      }
    }

    // Only once a password is set. Before that the API is open by design for
    // local development, so there is nothing for a ceiling to protect, and
    // the contract tests would trip over it. /health stays free so the
    // platform's uptime check is never the thing that gets throttled.
    if (path !== "/health") {
      const within = requestAllowed(req, { enabled: authRequired() });
      if (!within.ok) {
        res.setHeader("Retry-After", String(within.retryAfterSec));
        return fail(res, 429, "Too many requests. Please slow down.");
      }
    }

    if (path === "/api/workspace/config" && req.method === "GET") {
      warmClinicWorker();
      return json(res,200,{googleClientId:googleClientId()});
    }
    try {
      const authAction = /^\/api\/workspace\/(register|login|google|firebase)$/.exec(path);
      if (authAction && req.method === "POST") {
        const body = await readBody(req);
        if (!body) return fail(res,422,"Invalid sign-in request.");
        const accountKey = "workspace:" + String(body.username || authAction[1]).toLowerCase().slice(0,64);
        if (!loginAllowed(req, accountKey).ok) return fail(res,429,"Too many sign-in attempts. Try again later.");
        try {
          const result = await authenticate(authAction[1],body,store);
          loginSucceeded(req,accountKey);
          return json(res,200,result);
        } catch (error) {
          if (error.status === 401) loginFailed(req,accountKey);
          throw error;
        }
      }
      if (workspaceToken(req)) {
        const result = await workspaceRequest(req,url,readBody,store);
        return result.status === 204 ? noContent(res) : json(res,result.status,result.data);
      }
    } catch (error) {
      return fail(res,error.status || 503,error.status ? error.message : "The clinic workspace is temporarily unavailable.");
    }
    for (const { method, pattern, access, handler } of routes) {
      if (!methodMatches(method, req.method)) continue;
      const match = pattern.exec(path);
      if (!match) continue;

      const ok =
        access === "public" ||
        (access === "admin" && isAdmin(req)) ||
        (access === "bolna" && isBolna(req, url)) ||
        (access === "admin-or-bolna" && (isAdmin(req) || isBolna(req, url)));
      if (!ok) return fail(res, 401, "Please sign in again.");

      try {
        return await actor.run(identity(req)?.id || (access === "bolna" || access === "admin-or-bolna" ? "Voice agent" : "Provider"), () => handler(req, res, match.slice(1), { url, store, readyState }));
      } catch (err) {
        // The path can carry a patient's number (/api/patients/:phone/erase),
        // and a stack can quote a request body, so both are redacted.
        console.error(`${req.method} ${safePath(path)} failed:`, safeError(err));
        if (!res.headersSent) return fail(res, 500, "Internal server error");
        return res.end();
      }
    }

    fail(res, 404, `No route for ${req.method} ${path}`);
  });

  const refreshCalendar = () => { if (readyState === "ready") void calendar.sync(); };
  const calendarTimer = setInterval(refreshCalendar, 30000);
  calendarTimer.unref();
  events.on("appointment", refreshCalendar);
  server.once("close", () => {
    clearInterval(calendarTimer);
    events.off("appointment", refreshCalendar);
  });
  if (process.env.CLINIC_WORKER !== "1") {
    const exportsTimer = scheduleWorkspaceExports(store);
    server.once("close",()=>clearInterval(exportsTimer));
  }
  server.ready = ready;
  server.store = store;
  return server;
}

// Only listen when run directly, so tests can import createApiServer().
const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const server = createApiServer();
  server.listen(config.port, async () => {
    console.log(`ClinicVaani API listening on http://localhost:${config.port}`);
    try {
      await server.ready;
    } catch {
      return;
    }
    const s = server.store.status();
    console.log(`  storage    ${s.kind}: ${s.detail}`);
    console.log(`  phone      ${integrations.bolna() ? `Bolna, agent ${agentId() || "(not created yet: POST /api/integrations/bolna/sync)"}` : "off (set BOLNA_API_KEY)"}`);
    console.log(`  public url ${config.publicUrl || "not set (Bolna cannot reach this server until PUBLIC_URL is set)"}`);
    console.log(`  messages   ${messagingStatus().channels.join(", ") || "off (set META_WA_* or TWILIO_*)"}`);
    console.log(`  chat agent ${integrations.llm() ? `${llmProvider()} ${llmModel()}` : "rule-based (set OPENAI_API_KEY or GEMINI_API_KEY)"}`);
    console.log(`  login      ${authRequired() ? "required" : "open (set ADMIN_PASSWORD before going public)"}`);
    console.log(`  retention  ${config.retentionTranscriptDays > 0 ? `transcripts deleted after ${config.retentionTranscriptDays} days` : "off (RETENTION_TRANSCRIPT_DAYS=0: transcripts kept forever)"}`);
    startReminderSchedule();
    startReconcile();
    wireCare();
    startCareScheduler();
    startRetentionSchedule();
    console.log(`  care       ${careSettings().enabled ? "on: reminders, intake, briefs, feedback, waitlist, recovery, payments" : "off (CARE_AUTOMATIONS=false)"}`);
  });

  const shutdown = async () => {
    console.log("Shutting down, flushing pending writes…");
    await server.store.flush?.();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
