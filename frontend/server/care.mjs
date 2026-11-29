// ---------------------------------------------------------------------------
// Care: the AI's outbound work, in one queue.
//
// Every follow-up the clinic asked for is a task with a type, a due time, an
// honest status and the sentence that says what actually happened:
//
//   reminder_call     the day before: confirm, reschedule or cancel
//   missed_recovery   a call we missed: call back or WhatsApp a slot
//   doctor_brief      two lines to the doctor before the visit
//   feedback_call     after the visit: how was it, on a 1-5 scale
//   waitlist_offer    a cancelled slot, offered to the next waiting patient
//   delay_broadcast   the doctor is late: tell every affected patient
//   payment_link      the UPI advance that locks the slot
//   intake_call       symptoms, allergies and medicines before the visit
//
// Voice first (Bolna), WhatsApp as the fallback, and when neither is connected
// the task fails loudly with the reason instead of pretending it went out.
// Nothing here diagnoses, and nothing here invents a slot.
// ---------------------------------------------------------------------------

import { config, integrations } from "./config.mjs";
import { makeId } from "./data.mjs";
import {
  LIVE,
  createAppointment,
  events,
  findDoctor,
  freeSlots,
  nextAvailable,
  persistRow,
  persistTable,
  samePhone,
  slotTaken,
} from "./domain.mjs";
import { feedbackFor, saveFeedback } from "./feedback.mjs";
import { intakeFor, intakeSummary } from "./intake.mjs";
import { messagingStatus, notifyPatient, sendMessage } from "./messaging.mjs";
import { createPayment, latestPayment, markSent, paymentSettings, paymentStats } from "./payments.mjs";
import { language } from "./patient-services.mjs";
import { db } from "./state.mjs";
import { addDays, clinicDate, clinicInstant, clinicTime, spokenWhen, time12 } from "./time.mjs";
import { assess } from "./triage.mjs";
import { nextWaiting, setWaitlistStatus, waitlistById, waitlistStats } from "./waitlist.mjs";

/* ------------------------------------------------------------------ */
/* Types and settings                                                  */
/* ------------------------------------------------------------------ */

export const TASK_TYPES = {
  reminder_call: {
    label: "Reminder call",
    blurb: "Calls the patient the day before to confirm, reschedule or cancel.",
    voice: true,
  },
  missed_recovery: {
    label: "Missed-call recovery",
    blurb: "Calls back or WhatsApps a caller we could not pick up.",
    voice: true,
  },
  doctor_brief: {
    label: "Doctor brief",
    blurb: "Two lines to the doctor: who is coming and why.",
    voice: false,
  },
  feedback_call: {
    label: "Feedback call",
    blurb: "Asks how the visit went and turns the answer into a score.",
    voice: true,
  },
  waitlist_offer: {
    label: "Waitlist offer",
    blurb: "Offers a freed slot to the next patient waiting.",
    voice: true,
  },
  delay_broadcast: {
    label: "Delay broadcast",
    blurb: "Tells every affected patient the doctor is running late.",
    voice: false,
  },
  payment_link: {
    label: "Advance payment link",
    blurb: "Sends the UPI link that holds the slot.",
    voice: false,
  },
  intake_call: {
    label: "Pre-visit intake",
    blurb: "Collects symptoms, duration, allergies and medicines by voice.",
    voice: true,
  },
};

export const TASK_STATUSES = ["queued", "running", "done", "failed", "cancelled"];
const ACTIVE = new Set(["queued", "running"]);

/** Clinic-editable switches, with the env defaults behind them. */
export function careSettings() {
  const c = db.clinic?.care ?? {};
  const payments = paymentSettings();
  return {
    enabled: c.enabled ?? config.care.enabled,
    reminderCalls: c.reminderCalls ?? true,
    intakeCalls: c.intakeCalls ?? true,
    feedbackCalls: c.feedbackCalls ?? true,
    recoveryCalls: c.recoveryCalls ?? true,
    doctorBriefs: c.doctorBriefs ?? true,
    waitlistOffers: c.waitlistOffers ?? true,
    advancePayment: c.advancePayment ?? payments.enabled,
    reminderCallTime: c.reminderCallTime || config.care.reminderCallTime,
    briefLeadMin: Number(c.briefLeadMin ?? config.care.briefLeadMin),
    feedbackDelayMin: Number(c.feedbackDelayMin ?? config.care.feedbackDelayMin),
    intakeLeadHours: Number(c.intakeLeadHours ?? config.care.intakeLeadHours),
    recoveryDelayMin: Number(c.recoveryDelayMin ?? config.care.recoveryDelayMin),
  };
}

/** Which channels can actually deliver right now. */
export function channels() {
  return {
    voice: Boolean(integrations.bolna()),
    messaging: messagingStatus().configured,
    channels: messagingStatus().channels,
  };
}

const doctorName = (id) => db.doctors.find((d) => d.id === id)?.name ?? "the doctor";

/* ------------------------------------------------------------------ */
/* The queue                                                           */
/* ------------------------------------------------------------------ */

export const findTask = (id) => db.automations.find((t) => t.id === id) ?? null;

export const listTasks = ({ status, type, appointmentId, limit = 100 } = {}) =>
  db.automations
    .filter((t) => {
      if (status && status !== "all" && t.status !== status) return false;
      if (type && type !== "all" && t.type !== type) return false;
      if (appointmentId && t.appointmentId !== appointmentId) return false;
      return true;
    })
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .slice(0, limit);

/**
 * Adds a task unless the same work is already queued or already done.
 * `dedupeKey` is what stops a patient getting the same reminder twice.
 */
export function enqueueTask(type, data = {}, { dueAt, source = "auto", dedupeKey } = {}) {
  const meta = TASK_TYPES[type];
  if (!meta) throw new Error(`Unknown care task "${type}"`);
  const key = dedupeKey ?? `${type}:${data.appointmentId ?? data.phone ?? ""}`;
  const existing = db.automations.find((t) => t.dedupeKey === key && t.status !== "cancelled");
  if (existing) return existing;

  const now = new Date().toISOString();
  const task = {
    id: makeId("task"),
    type,
    status: "queued",
    source,
    dueAt: new Date(dueAt ?? Date.now()).toISOString(),
    appointmentId: data.appointmentId ?? null,
    patientName: data.patientName ?? "",
    phone: data.phone ?? "",
    doctorId: data.doctorId ?? null,
    channel: data.channel ?? (meta.voice ? "voice" : "whatsapp"),
    payload: data.payload ?? {},
    dedupeKey: key,
    attempts: 0,
    maxAttempts: data.maxAttempts ?? 3,
    outcome: null,
    result: "",
    error: null,
    createdAt: now,
    updatedAt: now,
  };
  db.automations.unshift(task);
  persistTable("automations");
  return task;
}

function finish(task, patch) {
  Object.assign(task, patch, { updatedAt: new Date().toISOString() });
  persistTable("automations");
  return task;
}

export const completeTask = (task, { outcome = "done", result = "", channel } = {}) =>
  finish(task, { status: "done", outcome, result, channel: channel ?? task.channel, error: null });

export function failTask(task, error, { permanent = false } = {}) {
  const retry = !permanent && (task.attempts ?? 0) < (task.maxAttempts ?? 3);
  return finish(task, {
    status: retry ? "queued" : "failed",
    dueAt: retry ? new Date(Date.now() + 5 * 60_000).toISOString() : task.dueAt,
    error: String(error ?? "Unknown error").slice(0, 300),
    result: "",
  });
}

export function cancelTask(task) {
  return finish(task, { status: "cancelled", result: task.result || "Cancelled by the clinic." });
}

/** Re-queues a failed task by hand, keeping its history. */
export function retryTask(id) {
  const task = findTask(id);
  if (!task) return { ok: false, status: 404, error: `Task ${id} not found` };
  if (task.status !== "failed") return { ok: false, status: 409, error: "Only failed tasks can be retried." };
  task.status = "queued";
  task.attempts = 0;
  task.error = null;
  task.dueAt = new Date().toISOString();
  task.updatedAt = task.dueAt;
  persistTable("automations");
  return { ok: true, task };
}

/* ------------------------------------------------------------------ */
/* Placing the work                                                    */
/* ------------------------------------------------------------------ */

/**
 * Bolna is imported lazily: care is imported by the agent's tools, and the
 * Bolna client builds the agent payload, which builds the tools. One lazy
 * import breaks that loop without a second copy of anything.
 */
async function placeCall(task, purpose, extra = {}) {
  if (!integrations.bolna()) return { ok: false, error: "The phone agent (Bolna) is not connected." };
  const { agentId, startCall } = await import("./bolna/client.mjs");
  if (!agentId()) return { ok: false, error: "The Bolna agent has not been created yet. Sync it from Settings." };
  if (!task.phone) return { ok: false, error: "No phone number for this patient." };
  try {
    const out = await startCall(task.phone, {
      purpose,
      preferred_language: language(task.phone),
      task_id: task.id,
      appointment_id: task.appointmentId ?? null,
      patient_name: task.patientName,
      doctor: task.doctorId ? doctorName(task.doctorId) : null,
      ...extra,
    });
    task.executionId = out.execution_id ?? out.id ?? null;
    return { ok: true, executionId: task.executionId };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

const aptFor = (task) => (task.appointmentId ? db.appointments.find((a) => a.id === task.appointmentId) : null);

/** The next few free times, for a recovery or a waitlist message. */
function nextSlots(doctorId, count = 3) {
  const doctor = db.doctors.find((d) => d.id === doctorId) ?? db.doctors[0];
  if (!doctor) return { doctor: null, slots: [] };
  const next = nextAvailable(doctor, clinicDate());
  return { doctor, slots: next ? next.slots.slice(0, count) : [] };
}

/* ------------------------------------------------------------------ */
/* Runners                                                             */
/* ------------------------------------------------------------------ */

async function runReminderCall(task, apt) {
  if (!apt) return failTask(task, "That appointment no longer exists.", { permanent: true });
  if (!LIVE(apt)) return completeTask(task, { outcome: "skipped", result: "The appointment was cancelled, so no reminder was needed." });

  const call = await placeCall(task, "reminder", { appointment_when: spokenWhen(apt.startsAt) });
  if (call.ok) {
    return completeTask(task, {
      channel: "voice",
      outcome: "called",
      result: `Called ${apt.patientName} to confirm ${spokenWhen(apt.startsAt)}.`,
    });
  }
  const sent = await notifyPatient("reminder", apt);
  if (sent.channel) {
    return completeTask(task, {
      channel: sent.channel,
      outcome: "sent",
      result: `Voice was not available (${call.error}). Sent the reminder on ${sent.channel}.`,
    });
  }
  return failTask(task, call.error ?? sent.error ?? "No way to reach the patient.", { permanent: true });
}

async function runIntakeCall(task, apt) {
  if (!apt) return failTask(task, "That appointment no longer exists.", { permanent: true });
  if (!LIVE(apt) || apt.status === "completed") {
    return completeTask(task, { outcome: "skipped", result: "No intake needed: the appointment is not upcoming." });
  }
  if (intakeFor(apt.id)) {
    return completeTask(task, { outcome: "skipped", result: "Intake already collected." });
  }
  const call = await placeCall(task, "intake", { appointment_when: spokenWhen(apt.startsAt) });
  if (call.ok) {
    return completeTask(task, {
      channel: "voice",
      outcome: "called",
      result: `Called ${apt.patientName} to collect symptoms, allergies and medicines.`,
    });
  }
  const sent = await notifyPatient("intake", apt);
  if (sent.channel) {
    return completeTask(task, {
      channel: sent.channel,
      outcome: "sent",
      result: `Voice was not available (${call.error}). Asked for intake on ${sent.channel}.`,
    });
  }
  return failTask(task, call.error ?? sent.error ?? "No way to reach the patient.", { permanent: true });
}

async function runFeedbackCall(task, apt) {
  if (!apt) return failTask(task, "That appointment no longer exists.", { permanent: true });
  if (apt.status !== "completed") {
    return completeTask(task, { outcome: "skipped", result: "Feedback only goes out after the visit is marked completed." });
  }
  if (feedbackFor(apt.id)) return completeTask(task, { outcome: "skipped", result: "Feedback already collected." });

  const call = await placeCall(task, "feedback", { appointment_when: spokenWhen(apt.startsAt) });
  if (call.ok) {
    return completeTask(task, {
      channel: "voice",
      outcome: "called",
      result: `Called ${apt.patientName} to ask how the visit went.`,
    });
  }
  const sent = await notifyPatient("feedback", apt);
  if (sent.channel) {
    return completeTask(task, {
      channel: sent.channel,
      outcome: "sent",
      result: `Voice was not available (${call.error}). Asked for feedback on ${sent.channel}.`,
    });
  }
  return failTask(task, call.error ?? sent.error ?? "No way to reach the patient.", { permanent: true });
}

async function runMissedRecovery(task) {
  const slots = task.payload?.slots?.length ? task.payload.slots : nextSlots(task.doctorId).slots;
  const call = await placeCall(task, "recovery", { offered_slots: slots.join(", ") });
  if (call.ok) {
    return completeTask(task, {
      channel: "voice",
      outcome: "called",
      result: `Called back ${task.patientName || "the missed caller"} and offered ${slots.map(time12).join(", ") || "the next free slot"}.`,
    });
  }
  const sent = await notifyPatient("recovery", { patientName: task.patientName, phone: task.phone }, { slots });
  if (sent.channel) {
    return completeTask(task, {
      channel: sent.channel,
      outcome: "sent",
      result: `Voice was not available (${call.error}). Sent a recovery message on ${sent.channel}.`,
    });
  }
  return failTask(task, call.error ?? sent.error ?? "No way to reach the caller.", { permanent: true });
}

async function runWaitlistOffer(task) {
  const { startsAt, doctorId, waitlistId } = task.payload ?? {};
  const entry = waitlistId ? waitlistById(waitlistId) : null;
  if (!startsAt || !doctorId) return failTask(task, "The offer is missing its slot.", { permanent: true });
  if (entry && entry.status === "filled") return completeTask(task, { outcome: "skipped", result: "The slot was already filled." });

  if (!entry || Date.parse(startsAt) <= Date.now() || slotTaken(doctorId, startsAt)) return completeTask(task, { outcome: "skipped", result: "This offer is no longer available." });
  const slotText = spokenWhen(startsAt);
  const doctor = doctorName(doctorId);
  const sendOffer=()=>notifyPatient("waitlist",{patientName:task.patientName, phone:task.phone, startsAt,doctorId},{slot:slotText,doctor,offerId:task.id});
  const offered = () => setWaitlistStatus(entry, "offered", { lastOfferedAt: new Date().toISOString(), offeredCount: (entry.offeredCount ?? 0) + 1 });

  const sent=await sendOffer();
  if (["accepted","declined","lost"].includes(task.outcome)) return task;
  if (sent.channel) {
    offered();
    return completeTask(task,{channel:sent.channel,outcome:"sent",result:"Offered "+slotText+" via "+sent.channel});
  }
  const call=await placeCall(task,"waitlist",{offered_slot:slotText,doctor});
  if (["accepted","declined","lost"].includes(task.outcome)) return task;
  if (call.ok) {
    offered();
    return completeTask(task, {
      channel: "voice",
      outcome: "called",
      result: `Offered ${slotText} with ${doctor} to ${task.patientName}.`,
    });
  }
  // Both messaging and voice have been attempted.
  return failTask(task, call.error ?? sent.error ?? "No way to reach the patient.", { permanent: true });
}

async function runDelayBroadcast(task, apt) {
  const { minutes, newStartsAt } = task.payload ?? {};
  const target = apt ?? { patientName: task.patientName, phone: task.phone, startsAt: newStartsAt };
  const sent = await notifyPatient("delay", target, { minutes, newStartsAt, doctor: doctorName(task.doctorId) });
  if (!sent.channel) return failTask(task, sent.error ?? "No way to reach the patient.", { permanent: true });
  if (apt) {
    apt.delayedMinutes = Number(minutes) || 0;
    apt.delayNotifiedAt = new Date().toISOString();
    apt.updatedAt = apt.delayNotifiedAt;
    persistRow("appointments", apt);
  }
  return completeTask(task, {
    channel: sent.channel,
    outcome: "sent",
    result: `Told ${task.patientName} the doctor is ${minutes} minutes late${newStartsAt ? `; new time ${spokenWhen(newStartsAt)}` : ""}.`,
  });
}

async function runPaymentLink(task, apt) {
  if (!apt) return failTask(task, "That appointment no longer exists.", { permanent: true });
  if (!LIVE(apt)) return completeTask(task, { outcome: "skipped", result: "The appointment was cancelled." });
  if (["paid", "waived", "claimed"].includes(apt.paymentStatus)) {
    return completeTask(task, { outcome: "skipped", result: `Payment already ${apt.paymentStatus}.` });
  }
  const created = createPayment(apt);
  if (!created.ok) return failTask(task, created.error, { permanent: true });

  const sent = await notifyPatient("payment", apt, { link: created.link, amount: created.payment.amount });
  if (!sent.channel) return failTask(task, sent.error ?? "No messaging provider is configured.", { permanent: true });
  markSent(created.payment, sent.channel);
  return completeTask(task, {
    channel: sent.channel,
    outcome: "sent",
    result: `Sent the ₹${created.payment.amount} advance link for ${spokenWhen(apt.startsAt)} on ${sent.channel}.`,
  });
}

async function runDoctorBrief(task, apt) {
  if (!apt) return failTask(task, "That appointment no longer exists.", { permanent: true });
  if (!LIVE(apt)) return completeTask(task, { outcome: "skipped", result: "The appointment was cancelled." });
  const doctor = db.doctors.find((d) => d.id === apt.doctorId);
  const to = doctor?.phone || db.clinic?.escalation?.phone || "";
  if (!to) return failTask(task, `Add a WhatsApp number for ${doctor?.name ?? "the doctor"} in Settings.`, { permanent: true });

  const sent = await sendMessage(to, doctorBriefText(apt), { kind: "doctor_brief" });
  if (!sent.channel) return failTask(task, sent.error ?? "No messaging provider is configured.", { permanent: true });
  return completeTask(task, {
    channel: sent.channel,
    outcome: "sent",
    result: `Sent ${doctor?.name ?? "the doctor"} the brief for ${apt.patientName} at ${time12(clinicTime(apt.startsAt))}.`,
  });
}

/** Exactly two lines: who is coming and why, then the things that change care. */
export function doctorBriefText(apt) {
  const doctor = db.doctors.find((d) => d.id === apt.doctorId);
  const triage = apt.triage;
  const intake = intakeFor(apt.id);
  const why = [apt.reason || triage?.summary || "reason not recorded"];
  if (triage?.urgency && triage.urgency !== "routine") {
    why.push(`triage ${triage.urgency}${triage.redFlags?.length ? ` (${triage.redFlags.map((f) => f.label).join(", ")})` : ""}`);
  }
  if (triage?.doctorId && triage.doctorId !== apt.doctorId) why.push(`sorted for ${triage.speciality}`);

  const line1 = `${time12(clinicTime(apt.startsAt))} — ${apt.patientName}: ${why.join("; ")}.`;
  const line2 = intake
    ? `${intakeSummary(intake)} Payment: ${apt.paymentStatus ?? "not asked"}.`
    : `No intake yet. Payment: ${apt.paymentStatus ?? "not asked"}.`;
  const head = doctor?.name ? `${doctor.name.replace(/^Dr\.?\s*/i, "Dr ")} · ` : "";
  return `${head}${line1}\n${line2}`;
}

/** One dispatcher, so every task type is handled the same way. */
export async function runTask(task) {
  if (!task || task.status !== "queued") return task;
  task.status = "running";
  task.attempts = (task.attempts ?? 0) + 1;
  task.updatedAt = new Date().toISOString();
  persistTable("automations");

  const apt = aptFor(task);
  try {
    switch (task.type) {
      case "reminder_call":
        return await runReminderCall(task, apt);
      case "intake_call":
        return await runIntakeCall(task, apt);
      case "feedback_call":
        return await runFeedbackCall(task, apt);
      case "missed_recovery":
        return await runMissedRecovery(task);
      case "waitlist_offer":
        return await runWaitlistOffer(task);
      case "delay_broadcast":
        return await runDelayBroadcast(task, apt);
      case "payment_link":
        return await runPaymentLink(task, apt);
      case "doctor_brief":
        return await runDoctorBrief(task, apt);
      default:
        return failTask(task, `Unknown task type "${task.type}"`, { permanent: true });
    }
  } catch (err) {
    console.error(`[care] ${task.type} ${task.id} failed:`, err);
    return failTask(task, err.message);
  }
}

/** Runs everything that is due. Called by the scheduler and by the dashboard. */
export async function runDueTasks({ force = false, limit = 20, taskIds } = {}) {
  const now = Date.now();
  const due = db.automations
    .filter((t) => t.status === "queued" && (!taskIds || taskIds.includes(t.id)) && (force || new Date(t.dueAt).getTime() <= now))
    .sort((a, b) => new Date(a.dueAt) - new Date(b.dueAt))
    .slice(0, limit);

  const done = [];
  for (const task of due) {
    // eslint-disable-next-line no-await-in-loop -- calls are rate limited by the provider
    if (task.status !== "queued" || (!force && Date.parse(task.dueAt) > now)) continue;
    const out = await runTask(task);
    done.push({ id: out.id, type: out.type, status: out.status, outcome: out.outcome, result: out.result, error: out.error });
  }
  return { ran: done.length, tasks: done };
}

/* ------------------------------------------------------------------ */
/* Planning: what the AI should do next                                */
/* ------------------------------------------------------------------ */

/**
 * Walks the clinic's appointments and queues whatever is due. Idempotent:
 * the dedupe keys mean running it every minute changes nothing.
 */
export async function planCare({ now = Date.now() } = {}) {
  const s = careSettings();
  if (!s.enabled) return { skipped: "Care automations are switched off." };

  const today = clinicDate(now);
  const tomorrow = addDays(today, 1);
  const reminderAt = new Date(clinicInstant(today, s.reminderCallTime)).getTime();
  const planned = [];
  const add = (task) => {
    if (task && !planned.includes(task.id)) planned.push(task.id);
  };

  for (const apt of db.appointments) {
    const starts = new Date(apt.startsAt).getTime();
    const upcoming = LIVE(apt) && apt.status !== "completed" && starts > now;

    if (upcoming && s.reminderCalls && clinicDate(apt.startsAt) === tomorrow) {
      add(
        enqueueTask("reminder_call", aptData(apt), {
          dueAt: Math.max(reminderAt, now),
          dedupeKey: `reminder_call:${apt.id}`,
        })
      );
    }

    if (upcoming && s.intakeCalls && starts - now <= s.intakeLeadHours * 3_600_000) {
      add(enqueueTask("intake_call", aptData(apt), { dueAt: now, dedupeKey: `intake_call:${apt.id}` }));
    }

    if (upcoming && s.doctorBriefs && starts - now <= s.briefLeadMin * 60_000) {
      add(enqueueTask("doctor_brief", aptData(apt), { dueAt: now, dedupeKey: `doctor_brief:${apt.id}` }));
    }

    // A booking whose link never went out (the server restarted, say) is caught
    // here; normal bookings queue their link the moment they are created.
    if (
      upcoming &&
      s.advancePayment &&
      apt.status === "confirmed" &&
      !["paid", "waived", "claimed"].includes(apt.paymentStatus) &&
      !latestPayment(apt.id) &&
      now - new Date(apt.createdAt ?? apt.startsAt).getTime() < 2 * 3_600_000
    ) {
      add(enqueueTask("payment_link", aptData(apt), { dueAt: now, dedupeKey: `payment_link:${apt.id}` }));
    }

    if (s.feedbackCalls && apt.status === "completed") {
      const ends = starts + (Number(apt.durationMin) || 15) * 60_000;
      if (now >= ends + s.feedbackDelayMin * 60_000 && !feedbackFor(apt.id)) {
        add(enqueueTask("feedback_call", aptData(apt), { dueAt: now, dedupeKey: `feedback_call:${apt.id}` }));
      }
    }
  }

  return { planned: planned.length, taskIds: planned };
}

const aptData = (apt) => ({
  appointmentId: apt.id,
  patientName: apt.patientName,
  phone: apt.phone,
  doctorId: apt.doctorId,
});

/* ------------------------------------------------------------------ */
/* Events: bookings, cancellations, calls                              */
/* ------------------------------------------------------------------ */

/** A cancelled slot goes straight to the front of the waitlist. */
export function offerFreedSlot({ doctorId, startsAt, excludeIds = [], appointmentId = null } = {}) {
  const s = careSettings();
  if (!s.enabled || !s.waitlistOffers) return { offered: false, reason: "Waitlist offers are switched off." };
  if (!doctorId || !startsAt) return { offered: false, reason: "A slot needs a doctor and a time." };

  if (!(Date.parse(startsAt) > Date.now()) || slotTaken(doctorId, startsAt)) return { offered: false, reason: "That slot is no longer available." };
  const pending = db.automations.filter((t) => t.type === "waitlist_offer" && (ACTIVE.has(t.status) || ["called", "sent"].includes(t.outcome)) && Date.parse(t.payload?.startsAt) > Date.now());
  const existing = pending.find((t) => t.doctorId === doctorId && t.payload.startsAt === startsAt);
  if (existing) return { offered: true, task: existing, entry: waitlistById(existing.payload.waitlistId) };
  const entry = nextWaiting(doctorId, { excludeIds: [...excludeIds, ...pending.map((t) => t.payload.waitlistId)] });
  if (!entry) return { offered: false, reason: "Nobody is waiting for that doctor." };

  const task = enqueueTask(
    "waitlist_offer",
    {
      patientName: entry.patientName,
      phone: entry.phone,
      doctorId,
      payload: { waitlistId: entry.id, doctorId, startsAt, excludeIds, freedFrom: appointmentId },
    },
    { dueAt: Date.now(), dedupeKey: `waitlist_offer:${entry.id}:${startsAt}` }
  );
  return { offered: true, task, entry };
}

/** The patient said yes to a freed slot: book it in one step, or pass it on. */
export function acceptWaitlistOffer(taskId) {
  const task = findTask(taskId);
  if (!task || task.type !== "waitlist_offer") return { ok: false, status: 404, error: `Offer ${taskId} not found` };
  const { startsAt, doctorId, waitlistId } = task.payload ?? {};
  const entry = waitlistId ? waitlistById(waitlistId) : null;
  if (task.outcome === "accepted" && entry?.filledAppointmentId) {
    const booked = db.appointments.find((a) => a.id === entry.filledAppointmentId);
    if (booked) return { ok: true, appointment: booked };
  }
  if (!entry || !["waiting", "offered"].includes(entry.status) || ["declined", "lost", "skipped", "accepted"].includes(task.outcome) || task.status === "cancelled") return { ok: false, status: 409, error: "That offer is closed." };
  const patientName = entry.patientName;
  const phone = entry?.phone ?? task.phone;
  if (!(Date.parse(startsAt) > Date.now()) || !doctorId) return { ok: false, status: 409, error: "The offered slot is no longer available." };

  const result = createAppointment(
    {
      patientName,
      phone,
      doctorId,
      startsAt,
      reason: entry?.reason ?? "Waitlist",
      bookedBy: "ai",
      triage: entry?.triage ?? null,
    },
    { strictHours: false }
  );

  if (!result.ok) {
    // The slot went while we were calling. Put them back in the queue and
    // move on to the next person waiting.
    if (entry) setWaitlistStatus(entry, "waiting", { lastOfferedAt: new Date().toISOString() });
    completeTask(task, { outcome: "lost", result: `The slot was taken before ${patientName} said yes.` });
    return { ok: false, status: result.status, error: result.error };
  }

  if (entry) setWaitlistStatus(entry, "filled", { filledAppointmentId: result.appointment.id });
  completeTask(task, { outcome: "accepted", result: `Booked ${patientName} into the freed slot at ${spokenWhen(startsAt)}.` });
  return { ok: true, appointment: result.appointment };
}

export function declineWaitlistOffer(taskId, { reason } = {}) {
  const task = findTask(taskId);
  if (!task || task.type !== "waitlist_offer") return { ok: false, status: 404, error: `Offer ${taskId} not found` };
  const { doctorId, startsAt, excludeIds = [], waitlistId } = task.payload ?? {};
  const entry = waitlistId ? waitlistById(waitlistId) : null;
  if (task.outcome === "declined") return { ok: true, next: null };
  if (!entry || !["waiting", "offered"].includes(entry.status) || ["accepted", "lost", "skipped"].includes(task.outcome) || task.status === "cancelled") return { ok: false, status: 409, error: "That offer is closed." };
  setWaitlistStatus(entry, "waiting", { lastOfferedAt: new Date().toISOString() });
  completeTask(task, { outcome: "declined", result: `${task.patientName} could not take the slot${reason ? ` (${reason})` : ""}.` });

  const next = offerFreedSlot({ doctorId, startsAt, excludeIds: [...excludeIds, waitlistId].filter(Boolean),appointmentId:task.payload.freedFrom });
  return { ok: true, next: next.offered ? next.task : null };
}

/* ------------------------------------------------------------------ */
/* Delay broadcast                                                     */
/* ------------------------------------------------------------------ */

/**
 * "The doctor is running 30 minutes late": one call, every affected patient
 * told. The appointment itself keeps its time — a delay is not a reschedule,
 * and moving rows around would risk collisions.
 */
export function delayBroadcast({ doctorId, minutes = 30, date = clinicDate(), channel = "whatsapp", only = "today" } = {}) {
  const doctor = findDoctor(doctorId);
  if (!doctor) return { ok: false, status: 404, error: `Doctor ${doctorId} not found` };
  const delay = Number(minutes);
  if (!Number.isFinite(delay) || delay <= 0) return { ok: false, status: 422, error: "minutes must be a positive number" };

  const now = Date.now();
  const affected = db.appointments.filter(
    (a) =>
      a.doctorId === doctor.id &&
      LIVE(a) &&
      a.status !== "completed" &&
      new Date(a.startsAt).getTime() > now &&
      (only === "all" ? true : clinicDate(a.startsAt) === date)
  );

  const tasks = affected.map((apt) => {
    const newStartsAt = new Date(new Date(apt.startsAt).getTime() + delay * 60_000).toISOString();
    return enqueueTask(
      "delay_broadcast",
      { appointmentId: apt.id, patientName: apt.patientName, phone: apt.phone, doctorId: doctor.id, channel, payload: { minutes: delay, originalStartsAt: apt.startsAt, newStartsAt } },
      { dueAt: now, dedupeKey: `delay_broadcast:${apt.id}:${newStartsAt}` }
    );
  });

  return { ok: true, doctor: doctor.name, date, minutes: delay, affected: affected.length, tasks: tasks.map((t) => t.id) };
}

/* ------------------------------------------------------------------ */
/* Triage queue, feedback, intake: what the dashboard reads            */
/* ------------------------------------------------------------------ */

export function careOverview() {
  const today = clinicDate();
  const todayAppts = db.appointments.filter((a) => LIVE(a) && clinicDate(a.startsAt) === today);
  const triaged = db.appointments.filter((a) => a.triage);
  const counts = { queued: 0, running: 0, done: 0, failed: 0, cancelled: 0 };
  for (const t of db.automations) counts[t.status] = (counts[t.status] ?? 0) + 1;
  const byType = {};
  for (const [type, meta] of Object.entries(TASK_TYPES)) {
    const list = db.automations.filter((t) => t.type === type);
    byType[type] = {
      label: meta.label,
      blurb: meta.blurb,
      total: list.length,
      queued: list.filter((t) => t.status === "queued").length,
      done: list.filter((t) => t.status === "done").length,
      failed: list.filter((t) => t.status === "failed").length,
    };
  }
  const fb = db.feedback;
  const avg = fb.length ? fb.reduce((s, f) => s + Number(f.score || 0), 0) / fb.length : 0;

  return {
    settings: careSettings(),
    channels: channels(),
    queue: counts,
    byType,
    triage: {
      urgentToday: todayAppts.filter((a) => a.triage?.urgency === "urgent").length,
      soonToday: todayAppts.filter((a) => a.triage?.urgency === "soon").length,
      triagedTotal: triaged.length,
      urgent: db.appointments.filter((a) => LIVE(a) && a.triage?.urgency === "urgent").length,
    },
    waitlist: waitlistStats(),
    payments: paymentStats(),
    feedback: { count: fb.length, average: Math.round(avg * 10) / 10, low: fb.filter((f) => f.score <= 2).length },
    intakes: {
      done: db.intakes.length,
      today: db.intakes.filter((i) => clinicDate(i.createdAt) === today).length,
      missingToday: todayAppts.filter((a) => !intakeFor(a.id)).length,
    },
    briefs: { sent: db.automations.filter((t) => t.type === "doctor_brief" && t.status === "done").length },
    reminders: {
      sent: db.automations.filter((t) => t.type === "reminder_call" && t.status === "done").length,
      confirmed: db.appointments.filter((a) => a.reminderRsvp === "confirmed").length,
    },
    recovery: { sent: db.automations.filter((t) => t.type === "missed_recovery" && t.status === "done").length },
  };
}

/* ------------------------------------------------------------------ */
/* Wiring and the clock                                                */
/* ------------------------------------------------------------------ */

/** Queue the natural follow-ups of an appointment change. */
function onAppointmentEvent({ type, appointment, previous }) {
  const s = careSettings();
  if (!s.enabled || !appointment) return;
  if (type === "created") {
    if (s.advancePayment && appointment.status === "confirmed") {
      enqueueTask("payment_link", aptData(appointment), { dueAt: Date.now(), dedupeKey: `payment_link:${appointment.id}` });
    }
  }
  if (type === "moved") {
    for (const task of db.automations) {
      if (task.appointmentId === appointment.id && task.status === "queued" && ["reminder_call", "doctor_brief", "intake_call", "delay_broadcast"].includes(task.type)) cancelTask(task);
    }
    if (previous) offerFreedSlot({ doctorId: previous.doctorId, startsAt: previous.startsAt, appointmentId: appointment.id });
  }
  if (type === "cancelled") {
    const startsAt = appointment.startsAt;
    const doctorId = appointment.doctorId;
    // Offer the freed slot, but not when the clinic cancelled a slot that is
    // already in the past.
    if (new Date(startsAt).getTime() > Date.now()) {
      offerFreedSlot({ doctorId, startsAt, appointmentId: appointment.id });
    }
    for (const task of db.automations) {
      if (task.appointmentId === appointment.id && ACTIVE.has(task.status)) cancelTask(task);
    }
    if (previous && previous.startsAt) appointment.freedFrom = previous.startsAt;
  }
}

/**
 * A call we could not answer is a patient we can still win back.
 *
 * Only a call the patient made. An outbound call that went unanswered is our
 * own attempt failing, and queueing a recovery for it feeds itself: the
 * recovery call is logged as another missed call, under a new id, which the
 * dedupe key does not catch, which queues another. Seen in the wild as a call
 * every three minutes to the same number, two hundred of them, none of which
 * reached the provider.
 */
function onCallSaved(call) {
  const s = careSettings();
  if (!s.enabled || !s.recoveryCalls || !call?.phone) return;
  if (!["missed", "dropped"].includes(call.outcome)) return;
  if (call.tags?.includes("outbound")) return;
  const { slots } = nextSlots(null);
  enqueueTask(
    "missed_recovery",
    {
      patientName: call.callerName && !/^Caller/.test(call.callerName) ? call.callerName : "",
      phone: call.phone,
      payload: { callId: call.id, slots },
    },
    { dueAt: Date.now() + s.recoveryDelayMin * 60_000, dedupeKey: `missed_recovery:${call.id}` }
  );
}

let wired = false;

/** Subscribes to the domain's events once. Safe to call more than once. */
export function wireCare() {
  if (wired) return;
  wired = true;
  events.on("appointment", onAppointmentEvent);
  events.on("call", onCallSaved);
}

export function startCareScheduler() {
  wireCare();
  const tick = () => {
    if (!careSettings().enabled) return;
    planCare()
      .then(() => runDueTasks())
      .catch((err) => console.error("[care] scheduler tick failed:", err));
  };
  const timer = setInterval(tick, 60_000);
  timer.unref?.();
  const first = setTimeout(tick, 4_000);
  first.unref?.();
  return timer;
}

/** Shared with the tools: the patient's triage answer, saved onto a booking. */
export const triageOf = (appointment) => appointment?.triage ?? null;

/** Used by the intake tool and the dashboard: a readable one-liner. */
export const summariseIntake = (appointmentId) => intakeSummary(intakeFor(appointmentId));

/** The clinic's own score of how the day went, for the Overview page. */
export const careScore = () => {
  const fb = db.feedback;
  const avg = fb.length ? fb.reduce((s, f) => s + Number(f.score || 0), 0) / fb.length : 0;
  const offered = db.waitlist.filter((w) => w.status === "filled").length;
  return { satisfaction: Math.round(avg * 10) / 10, waitlistFilled: offered, feedbackCount: fb.length };
};

export { samePhone, saveFeedback, assess };
