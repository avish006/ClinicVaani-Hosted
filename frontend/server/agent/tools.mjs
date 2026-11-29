// ---------------------------------------------------------------------------
// The receptionist's tools.
//
// One implementation, two callers:
//   * Bolna calls them over HTTP mid-call (routes in bolna/routes.mjs).
//   * The Gemini chat agent calls them in-process (agent/brain.mjs).
//
// Each tool takes loose, spoken-style arguments ("Dr. Sharma", "kal",
// "5:30 pm"), resolves them on the server in clinic time, and returns a small
// JSON object with a `message` the LLM can read straight back to the caller.
// The LLM never has to do date arithmetic or know an appointment's ISO time.
// ---------------------------------------------------------------------------

import {
  createAppointment,
  findDoctor,
  freeSlots,
  nextAvailable,
  persistRow,
  persistTable,
  recordConfirmation,
  samePhone,
  updateAppointment,
  upcomingForPhone,
} from "../domain.mjs";
import { acceptWaitlistOffer, declineWaitlistOffer, findTask, listTasks, completeTask } from "../care.mjs";
import { saveFeedback } from "../feedback.mjs";
import { saveIntake } from "../intake.mjs";
import { messagingStatus, notifyPatient } from "../messaging.mjs";
import { createPayment, markSent } from "../payments.mjs";
import { db } from "../state.mjs";
import { assess, triageScript } from "../triage.mjs";
import { formatAvailability } from "../store/schema.mjs";
import {
  addDays,
  clinicDate,
  clinicInstant,
  clinicTime,
  resolveDate,
  resolveTime,
  spokenDate,
  spokenWhen,
  time12,
} from "../time.mjs";

const MAX_DAYS_AHEAD = 90;

const doctorList = () =>
  db.doctors.map((d) => `${d.name} (${d.speciality}, fee Rs ${d.fee})`).join("; ");

const pickSlots = (all, n = 6) => {
  // Suggest daytime first; night slots stay bookable if the caller asks.
  const day = all.filter((t) => t >= "09:00" && t < "21:00");
  const slots = day.length >= Math.min(n, 3) ? day : all;
  if (slots.length <= n) return slots;
  // Spread the offer across the day instead of six consecutive morning slots.
  const step = slots.length / n;
  return Array.from({ length: n }, (_, i) => slots[Math.floor(i * step)]);
};

function resolveDoctor(query) {
  const doctor = findDoctor(query);
  if (doctor) return { doctor };
  return {
    error: {
      ok: false,
      message: `I could not tell which doctor "${query ?? ""}" means. Ask the caller to choose one of: ${doctorList()}.`,
    },
  };
}

function resolveDay(input) {
  const today = clinicDate();
  const date = resolveDate(input, today);
  if (!date) return { error: { ok: false, message: `I could not understand the date "${input ?? ""}". Ask the caller for the day again.` } };
  if (date < today) return { error: { ok: false, message: `${spokenDate(date)} has already passed. Ask for a future date.` } };
  if (date > addDays(today, MAX_DAYS_AHEAD)) {
    return { error: { ok: false, message: "That is too far ahead. Appointments can be booked up to three months in advance." } };
  }
  return { date };
}

/** Only promise a WhatsApp message when one can actually be sent. */
const confirmationLine = (what = "confirmation") =>
  messagingStatus().configured
    ? `Tell the caller a WhatsApp ${what} is on its way.`
    : "Do not promise a WhatsApp or SMS message.";

const isPlaceholder = (v) => !v || /[{}%]|from_number|unknown|caller/i.test(String(v));

/** Booked "10:30 AM" times for a doctor on a day. */
function takenTimes(doctor, date) {
  return db.appointments
    .filter((a) => a.doctorId === doctor.id && a.status !== "cancelled" && clinicDate(a.startsAt) === date)
    .map((a) => time12(clinicTime(a.startsAt)));
}

/* --- tools ------------------------------------------------------------ */

export function checkSlots({ doctor: doctorQuery, date: dateInput }) {
  const { doctor, error } = resolveDoctor(doctorQuery);
  if (error) return error;
  const day = resolveDay(dateInput || "today");
  if (day.error) return day.error;

  const slots = freeSlots(doctor, day.date);
  if (slots.length) {
    const offer = pickSlots(slots);
    // A long list of times is hard for the model to read back; describe it instead.
    const busy = slots.length > 24;
    const message = busy
      ? `${doctor.name} is available on ${spokenDate(day.date)} from ${time12(slots[0])} to ${time12(slots[slots.length - 1])}, every ${doctor.slotDurationMin} minutes${takenTimes(doctor, day.date).length ? ` (already booked: ${takenTimes(doctor, day.date).join(", ")})` : ""}. Suggest at most three times, for example ${pickSlots(slots, 3).map(time12).join(", ")}, or book the time the caller asks for if it is free.`
      : `${doctor.name} has ${slots.length} free slots on ${spokenDate(day.date)}. Suggest at most three, for example ${pickSlots(slots, 3).map(time12).join(", ")}. If the caller asks for a specific time, it is free only if it is in all_free_times: ${slots.map(time12).join(", ")}.`;
    return {
      message,
      ok: true,
      doctor: doctor.name,
      date: day.date,
      day: spokenDate(day.date),
      available_times: offer.map(time12),
      all_free_times: busy ? undefined : slots.map(time12),
      total_free: slots.length,
    };
  }

  const next = nextAvailable(doctor, addDays(day.date, 1));
  const worksThatDay = doctor.availability.some((b) => b.day === new Date(`${day.date}T00:00:00Z`).getUTCDay());
  return {
    message: next
      ? `No free time with ${doctor.name} on ${spokenDate(day.date)} (${worksThatDay ? "fully booked" : "not working that day"}). Say so plainly and offer ${spokenDate(next.date)} at ${pickSlots(next.slots, 3).map(time12).join(", ")}, or another doctor.`
      : `${doctor.name} has no free slots in the next three weeks. Offer another doctor or a call back from the clinic.`,
    ok: true,
    doctor: doctor.name,
    date: day.date,
    available_times: [],
    next_available_date: next?.date ?? null,
    next_available_times: next ? pickSlots(next.slots, 3).map(time12) : [],
  };
}

export function bookAppointment(args, { dryRun = false } = {}) {
  const patientName = String(args.patient_name ?? args.patientName ?? "").trim();
  const phone = String(args.phone ?? "").trim();
  if (!patientName || isPlaceholder(patientName)) return { ok: false, message: "Ask for the patient's full name before booking." };
  if (isPlaceholder(phone) || phone.replace(/\D/g, "").length < 10) {
    return { ok: false, message: "I need a valid 10 digit mobile number to book. Ask the caller for it." };
  }
  const { doctor, error } = resolveDoctor(args.doctor ?? args.doctorId);
  if (error) return error;
  const day = resolveDay(args.date);
  if (day.error) return day.error;
  const hhmm = resolveTime(args.time);
  if (!hhmm) return { ok: false, message: `I could not understand the time "${args.time ?? ""}". Ask again.` };

  const startsAt = clinicInstant(day.date, hhmm);
  const result = createAppointment(
    {
      patientName,
      phone,
      doctorId: doctor.id,
      startsAt,
      reason: args.reason ?? "",
      bookedBy: "ai",
      triage: args.triage ?? null,
      urgency: args.urgency,
    },
    { strictHours: true, dryRun }
  );

  if (!result.ok) {
    const alternatives = pickSlots(freeSlots(doctor, day.date), 3).map(time12);
    const next = alternatives.length ? null : nextAvailable(doctor, addDays(day.date, 1));
    const alt = alternatives.length
      ? `Free times that day: ${alternatives.join(", ")}.`
      : next
        ? `The next free day is ${spokenDate(next.date)}: ${pickSlots(next.slots, 3).map(time12).join(", ")}.`
        : "";
    const why =
      result.status === 409
        ? `Sorry, ${time12(hhmm)} on ${spokenDate(day.date)} was just taken.`
        : `${result.error}`;
    return { ok: false, message: `${why} ${alt} Apologise once and offer these. Never retry the same time.`.trim(), alternatives };
  }

  const apt = result.appointment;
  if (!dryRun) {
    void notifyPatient("confirmed", apt).then(({ channel }) => recordConfirmation(apt, channel));
  }
  return {
    ok: true,
    appointment_id: apt.id,
    patient: apt.patientName,
    doctor: doctor.name,
    when: spokenWhen(apt.startsAt),
    fee: `Rs ${doctor.fee}`,
    message: `Booked ${apt.patientName} with ${doctor.name} on ${spokenWhen(apt.startsAt)}. Fee is Rs ${doctor.fee}, paid at the clinic. ${confirmationLine()}${dryRun ? " (Test mode: nothing was saved.)" : ""}`,
  };
}

export function findAppointments({ phone }) {
  if (isPlaceholder(phone) || String(phone).replace(/\D/g, "").length < 10) {
    return { ok: false, message: "Ask for the mobile number the appointment was booked with." };
  }
  const list = upcomingForPhone(phone);
  if (!list.length) {
    return { ok: true, appointments: [], message: "No upcoming appointments for this number. Offer to book a new one." };
  }
  const appointments = list.map((a) => ({
    appointment_id: a.id,
    patient: a.patientName,
    doctor: db.doctors.find((d) => d.id === a.doctorId)?.name ?? a.doctorId,
    when: spokenWhen(a.startsAt),
  }));
  return {
    ok: true,
    appointments,
    message:
      appointments.length === 1
        ? `Found one appointment: ${appointments[0].patient} with ${appointments[0].doctor} on ${appointments[0].when} (id ${appointments[0].appointment_id}). Confirm with the caller before changing it.`
        : `Found ${appointments.length} appointments: ${appointments.map((a) => `${a.patient} with ${a.doctor} on ${a.when} (id ${a.appointment_id})`).join("; ")}. Ask which one they mean.`,
  };
}

export function rescheduleAppointment(args, { dryRun = false } = {}) {
  const id = String(args.appointment_id ?? args.appointmentId ?? "").trim();
  const apt = db.appointments.find((a) => a.id === id);
  if (!apt) return { ok: false, message: `No appointment with id ${id}. Use find_appointments first.` };
  const doctor = db.doctors.find((d) => d.id === apt.doctorId);
  const day = resolveDay(args.date);
  if (day.error) return day.error;
  const hhmm = resolveTime(args.time);
  if (!hhmm) return { ok: false, message: `I could not understand the time "${args.time ?? ""}".` };

  const result = updateAppointment(id, { startsAt: clinicInstant(day.date, hhmm) }, { strictHours: true, dryRun });
  if (!result.ok) {
    const alternatives = doctor ? pickSlots(freeSlots(doctor, day.date, { ignoreId: id }), 3).map(time12) : [];
    return {
      ok: false,
      message: `${result.status === 409 ? "That time is taken." : result.error} ${alternatives.length ? `Free times that day: ${alternatives.join(", ")}.` : "Offer another day."}`,
      alternatives,
    };
  }
  if (!dryRun) {
    void notifyPatient("rescheduled", result.appointment).then(({ channel }) => recordConfirmation(result.appointment, channel));
  }
  return {
    ok: true,
    appointment_id: id,
    when: spokenWhen(result.appointment.startsAt),
    message: `Moved the appointment to ${spokenWhen(result.appointment.startsAt)} with ${doctor?.name}. ${confirmationLine("update")}`,
  };
}

export function cancelAppointment(args, { dryRun = false } = {}) {
  const id = String(args.appointment_id ?? args.appointmentId ?? "").trim();
  const result = updateAppointment(id, { status: "cancelled" }, { dryRun });
  if (!result.ok) return { ok: false, message: `No appointment with id ${id}. Use find_appointments first.` };
  if (!dryRun) void notifyPatient("cancelled", result.appointment);
  return {
    ok: true,
    appointment_id: id,
    message: `Cancelled the appointment on ${spokenWhen(result.appointment.startsAt)}. Offer to book a new time if they want.`,
  };
}

const words = (s) =>
  new Set(
    String(s ?? "")
      .toLowerCase()
      .split(/[^a-z0-9ऀ-ॿ]+/)
      .filter((w) => w.length > 2)
  );

/** Answers from the clinic's FAQs and knowledge base, best matches first. */
export function getClinicInfo({ question }) {
  const q = words(question);
  const clinic = db.clinic ?? {};
  const faqs = clinic.faqs ?? [];
  const rank = (text) => [...words(text)].filter((w) => q.has(w)).length;

  const rankedFaqs = faqs.map((f) => ({ f, s: rank(`${f.question} ${f.answer}`) })).sort((a, b) => b.s - a.s);
  const rankedKb = db.knowledge.map((k) => ({ k, s: rank(`${k.title} ${k.body}`) })).sort((a, b) => b.s - a.s);

  const best = rankedFaqs[0];
  if (best && best.s > 0) {
    best.f.hits = (best.f.hits ?? 0) + 1;
    persistTable("clinic");
  }

  return {
    ok: true,
    clinic: clinic.name,
    address: clinic.address,
    phone: clinic.phone,
    doctors: db.doctors.map((d) => ({
      name: d.name,
      speciality: d.speciality,
      fee: `Rs ${d.fee}`,
      hours: formatAvailability(d.availability),
    })),
    faqs: rankedFaqs.slice(0, 4).map(({ f }) => ({ q: f.question, a: f.answer })),
    knowledge: rankedKb.filter((x) => x.s > 0).slice(0, 3).map(({ k }) => ({ title: k.title, text: k.body })),
    message:
      "Answer only from this information. If the answer is not here, say the clinic staff will call back, and offer to transfer.",
  };
}

/* --- triage: sort, never diagnose ------------------------------------- */

/** "no", "nahi", "none", "" all mean no warning signs. */
const splitFlags = (v) => {
  if (Array.isArray(v)) return v.filter((x) => x && !/^(no|none|nahi|nahin|koi nahi|nil)$/i.test(String(x).trim()));
  const s = String(v ?? "").trim();
  if (!s || /^(no|none|nahi|nahin|koi nahi|nil|kuch nahi)$/i.test(s)) return [];
  return s.split(/[,;]|\band\b/).map((x) => x.trim()).filter(Boolean);
};

export function triagePatient(args = {}) {
  const result = assess({
    symptoms: args.symptoms ?? args.problem ?? args.reason,
    durationDays: args.duration_days ?? args.durationDays ?? args.days,
    redFlags: splitFlags(args.red_flags ?? args.redFlags ?? args.warning_signs),
    ageYears: args.age ?? args.age_years,
    temperatureF: args.temperature,
  });
  return {
    ok: true,
    urgency: result.urgency,
    doctor: result.doctorName,
    speciality: result.speciality,
    red_flags: result.redFlags.map((f) => f.label),
    next_questions: result.questions,
    summary: result.summary,
    message: `${result.summary} ${triageScript(result)} Never say what the illness might be, and never name a medicine.`,
  };
}

/* --- pre-visit intake -------------------------------------------------- */

export function saveIntakeTool(args = {}) {
  const phone = String(args.phone ?? "").trim();
  const appointmentId =
    String(args.appointment_id ?? args.appointmentId ?? "").trim() ||
    (phone.replace(/\D/g, "").length >= 10 ? upcomingForPhone(phone)[0]?.id : null) ||
    null;

  const out = saveIntake({
    appointmentId,
    patientName: args.patient_name ?? args.patientName,
    phone,
    symptoms: args.symptoms,
    durationDays: args.duration_days ?? args.durationDays,
    allergies: args.allergies,
    medicines: args.medicines,
    notes: args.notes,
    source: "voice",
  });
  if (!out.ok) return { ok: false, message: out.error };

  return {
    ok: true,
    intake_id: out.intake.id,
    appointment_id: appointmentId,
    summary: out.summary,
    message: `Intake saved: ${out.summary} Tell the patient the doctor will see this before the visit. Thank them and end the call.`,
  };
}

/* --- outbound context -------------------------------------------------- */

const TASK_GUIDE = {
  reminder_call:
    "You are calling the day before their appointment to confirm. Ask if they are coming. If yes, use confirm_reminder with decision 'confirmed'. If they need another time, find_appointments, then check_slots, then reschedule_appointment. If they cannot come, use confirm_reminder with decision 'cancel'. Do not book anything else.",
  missed_recovery:
    "You are calling back someone whose call we missed. Apologise once, ask what they needed, and offer the listed free times. Book with book_appointment if they want one.",
  feedback_call:
    "The visit is over. Ask how it went, in their own words, then ask for a score from 1 to 5. Save it with record_feedback, including their words. Do not argue with a low score; say the clinic will look into it.",
  waitlist_offer:
    "A slot has opened up and they were waiting for one. Offer the exact slot. If they want it, use claim_waitlist_slot with decision 'accept'. If not, use 'decline'. Never offer a different time in this call.",
  intake_call:
    "Their appointment is coming up. Collect four things: what the problem is, how many days, any allergies, and which medicines they take now. Then use save_intake. Do not advise or diagnose. If they mention a warning sign (chest pain, breathlessness, bleeding, fainting), use triage_patient and tell them to call 108 if it is urgent.",
};

export function getCallContext(args = {}) {
  const phone = String(args.phone ?? args.from_number ?? "").trim();
  const taskId = String(args.task_id ?? "").trim();
  const task = taskId
    ? findTask(taskId)
    : db.automations.find((t) => phone && samePhone(t.phone, phone) && Object.hasOwn(TASK_GUIDE, t.type) &&
        (t.status === "running" || (t.outcome === "called" && Date.parse(t.updatedAt) > Date.now() - 36e5)));

  if (!task) {
    return {
      ok: true,
      preferred_language:language(phone),
      purpose: "inbound",
      message: "There is no outbound task for this number. Treat it as a normal inbound call: help them book, reschedule, cancel or answer a question.",
    };
  }

  const apt = task.appointmentId ? db.appointments.find((a) => a.id === task.appointmentId) : null;
  const doctor = task.doctorId ? db.doctors.find((d) => d.id === task.doctorId)?.name : null;
  const p = task.payload ?? {};
  return {
    ok: true,
    preferred_language:language(task.phone),
    purpose: task.type,
    task_id: task.id,
    patient: task.patientName || apt?.patientName || null,
    doctor: doctor ?? null,
    appointment_id: apt?.id ?? null,
    appointment_when: apt ? spokenWhen(apt.startsAt) : null,
    offered_slot: p.startsAt ? spokenWhen(p.startsAt) : null,
    offered_slots: Array.isArray(p.slots) ? p.slots.map(time12) : [],
    amount: p.amount ?? null,
    message: TASK_GUIDE[task.type] ?? "Continue the call politely and help with what they need.",
  };
}

/* --- the answers that come back from an outbound call ------------------ */

function noteTask(appointmentId, types, outcome, result) {
  const task = listTasks({ appointmentId, limit: 20 }).find((t) => types.includes(t.type));
  if (task) completeTask(task, { outcome, result });
}

export function confirmReminder(args = {}) {
  const id = String(args.appointment_id ?? args.appointmentId ?? "").trim();
  const phone = String(args.phone ?? "").trim();
  const decision = String(args.decision ?? "").toLowerCase();
  const apt =
    db.appointments.find((a) => a.id === id) ??
    (phone.replace(/\D/g, "").length >= 10 ? upcomingForPhone(phone)[0] : null);

  if (!apt) return { ok: false, message: "No upcoming appointment found for this caller. Ask which day they mean." };

  if (!/cancel|nahi aa|not coming|cannot come/.test(decision) && /confirm|yes|haan|aa rah|coming/.test(decision)) {
    apt.reminderRsvp = "confirmed";
    apt.updatedAt = new Date().toISOString();
    persistRow("appointments", apt);
    noteTask(apt.id, ["reminder_call"], "confirmed", `${apt.patientName} confirmed ${spokenWhen(apt.startsAt)} on a reminder call.`);
    return { ok: true, status: "confirmed", message: `Marked as confirmed for ${spokenWhen(apt.startsAt)}. Thank them and end the call.` };
  }

  if (/cancel|nahi aa|not coming|cannot come/.test(decision)) {
    const out = updateAppointment(apt.id, { status: "cancelled" });
    if (!out.ok) return { ok: false, message: out.error };
    noteTask(apt.id, ["reminder_call"], "cancelled", `${apt.patientName} cancelled ${spokenWhen(apt.startsAt)} on a reminder call. The slot was released.`);
    return {
      ok: true,
      status: "cancelled",
      message: "Cancelled. The slot has been released and the next patient on the waitlist is being offered it. Ask if they want a new appointment before ending the call.",
    };
  }

  if (/resched|move|change|badal|dusra/.test(decision)) {
    noteTask(apt.id, ["reminder_call"], "reschedule", `${apt.patientName} wants a different time.`);
    return {
      ok: true,
      status: "reschedule",
      needs_time: true,
      appointment_id: apt.id,
      message: `They want to move ${spokenWhen(apt.startsAt)}. Ask for a new day and time, call check_slots, then reschedule_appointment with id ${apt.id}.`,
    };
  }

  return { ok: false, message: "Ask again: are they coming, do they need another time, or should it be cancelled?" };
}

export function claimWaitlistSlot(args = {}) {
  const taskId = String(args.task_id ?? args.taskId ?? "").trim();
  const decision = String(args.decision ?? "").toLowerCase();
  if (!taskId) return { ok: false, message: "Ask them once more, then use the offer id from get_call_context." };

  if (/accept|yes|haan|le lung|chahiye|book/.test(decision)) {
    const out = acceptWaitlistOffer(taskId);
    if (!out.ok) return { ok: false, message: `${out.error} Apologise and say the clinic will call with the next opening.` };
    return {
      ok: true,
      status: "accepted",
      appointment_id: out.appointment.id,
      message: `Booked ${out.appointment.patientName} into the freed slot on ${spokenWhen(out.appointment.startsAt)}. Confirm the day and time back to them and end the call.`,
    };
  }
  if (/decline|no|nahi|not/.test(decision)) {
    const out = declineWaitlistOffer(taskId);
    if (!out.ok) return { ok: false, message: out.error };
    return { ok: true, status: "declined", message: "Noted. The slot goes to the next person waiting. Thank them and end the call." };
  }
  return { ok: false, message: "Ask clearly: do they want the slot or not?" };
}

export function recordFeedback(args = {}) {
  const out = saveFeedback({
    appointmentId: args.appointment_id ?? args.appointmentId,
    patientName: args.patient_name,
    phone: args.phone,
    score: args.score ?? args.rating,
    comment: args.comment ?? args.words,
    raw: args.comment ?? args.words,
    channel: "voice",
  });
  if (!out.ok) return { ok: false, message: `${out.error} Ask them to say it as a number from 1 to 5.` };
  const f = out.feedback;
  noteTask(f.appointmentId, ["feedback_call"], String(f.score), `${f.patientName || "The patient"} rated the visit ${f.score}/5.`);
  return {
    ok: true,
    score: f.score,
    message:
      f.score <= 2
        ? `Recorded ${f.score} out of 5. Thank them for being honest and say the clinic owner will look into it personally. Do not promise anything specific.`
        : `Recorded ${f.score} out of 5. Thank them and end the call.`,
  };
}

/* --- the advance that holds the slot ---------------------------------- */

export async function sendPaymentLink(args = {}) {
  const id = String(args.appointment_id ?? args.appointmentId ?? "").trim();
  const phone = String(args.phone ?? "").trim();
  const apt =
    db.appointments.find((a) => a.id === id) ??
    (phone.replace(/\D/g, "").length >= 10 ? upcomingForPhone(phone)[0] : null);
  if (!apt) return { ok: false, message: "I need the appointment before I can send a payment link. Book it first." };

  const created = createPayment(apt);
  if (!created.ok) return { ok: false, message: `${created.error} Do not promise a payment link.` };
  if (["claimed", "paid", "waived"].includes(created.payment.status)) return { ok: false, message: `A payment request could not be sent because the advance is already ${created.payment.status}.` };

  const sent = await notifyPatient("payment", apt, { link: created.link, amount: created.payment.amount });
  if (!sent.channel) {
    return {
      ok: false,
      message: `The link could not be sent (${sent.error}). Do not promise it; say the clinic will share the payment details.`,
    };
  }
  markSent(created.payment, sent.channel);
  return {
    ok: true,
    payment_id: created.payment.id,
    amount: created.payment.amount,
    link: created.link,
    message: `Sent a ₹${created.payment.amount} advance payment link via ${sent.channel}. Tell them the slot is held once it is paid, and the rest is paid at the clinic.`,
  };
}

/* --- registry --------------------------------------------------------- */

import { language, preference, handoff, consent } from "../patient-services.mjs";

function patientTool(name, description, fields, run) {
  return {name,description,method:"POST",run,parameters:{type:"object",properties:Object.fromEntries(Object.entries(fields).map(([key,description])=>[key,{type:"string",description}])),required:Object.keys(fields)}};
}
export const TOOL_DEFS = [
  patientTool("patient_language","Save the caller's explicitly chosen language.",{phone:"Confirmed callback number",language:"Hindi, English or Hinglish"},preference),
  patientTool("request_handoff","Create or poll this caller's reception ticket. Return its reference and status.",{phone:"Confirmed callback number",request:"What the caller needs",attempted:"What the agent has tried"},handoff),
  patientTool("recording_choice","Record an explicit decision for this call only.",{decision:"allow or decline"},args=>["allow","decline"].includes(args.decision)?consent(args):{ok:false,message:"Ask for an explicit yes or no."}),
  {
    name: "check_slots",
    description:
      "Find free appointment times for a doctor on a day. Call this before offering any time. Never invent a time.",
    parameters: {
      type: "object",
      properties: {
        doctor: { type: "string", description: "Doctor's name or speciality, e.g. 'Dr. Sharma' or 'child specialist'" },
        date: { type: "string", description: "The day: YYYY-MM-DD, or words like 'today', 'tomorrow', 'kal', 'Monday'" },
      },
      required: ["doctor", "date"],
    },
    run: checkSlots,
    method: "GET",
  },
  {
    name: "book_appointment",
    description:
      "Book an appointment. Only call after the caller confirmed the doctor, day and time, and you repeated their name back and they said yes. If you sorted them with triage_patient, pass its urgency.",
    parameters: {
      type: "object",
      properties: {
        patient_name: { type: "string", description: "Patient's full name, as confirmed by the caller" },
        phone: { type: "string", description: "Patient's 10 digit mobile number" },
        doctor: { type: "string", description: "Doctor's name" },
        date: { type: "string", description: "The day: YYYY-MM-DD or 'tomorrow' etc." },
        time: { type: "string", description: "Time as offered, e.g. '10:30 AM' or '17:00'" },
        reason: { type: "string", description: "Short reason for the visit, e.g. 'fever and cold'" },
        urgency: {
          type: "string",
          description: "What triage_patient returned: routine, soon or urgent. Omit if you did not triage.",
        },
      },
      required: ["patient_name", "phone", "doctor", "date", "time", "reason"],
    },
    run: bookAppointment,
    method: "POST",
  },
  {
    name: "find_appointments",
    description: "Look up a caller's upcoming appointments by phone number, before rescheduling or cancelling.",
    parameters: {
      type: "object",
      properties: { phone: { type: "string", description: "The 10 digit mobile number the appointment was booked with" } },
      required: ["phone"],
    },
    run: findAppointments,
    method: "GET",
  },
  {
    name: "reschedule_appointment",
    description: "Move an existing appointment to a new day and time. Check slots first and confirm with the caller.",
    parameters: {
      type: "object",
      properties: {
        appointment_id: { type: "string", description: "Id from find_appointments" },
        date: { type: "string", description: "New day: YYYY-MM-DD or 'tomorrow' etc." },
        time: { type: "string", description: "New time, e.g. '11:00 AM'" },
      },
      required: ["appointment_id", "date", "time"],
    },
    run: rescheduleAppointment,
    method: "POST",
  },
  {
    name: "cancel_appointment",
    description: "Cancel an existing appointment after the caller confirms which one.",
    parameters: {
      type: "object",
      properties: { appointment_id: { type: "string", description: "Id from find_appointments" } },
      required: ["appointment_id"],
    },
    run: cancelAppointment,
    method: "POST",
  },
  {
    name: "triage_patient",
    description:
      "Sort the patient to the right doctor, or flag them as urgent. Use after asking two or three short questions: what is wrong, how many days, and whether there is chest pain, breathlessness, bleeding or fainting. It never diagnoses; it only sorts. Always pass what the caller actually said.",
    parameters: {
      type: "object",
      properties: {
        symptoms: { type: "string", description: "What the caller said is wrong, in their words" },
        duration_days: { type: "string", description: "How many days it has been going on, as a number" },
        red_flags: {
          type: "string",
          description: "Warning signs the caller mentioned, comma separated (chest pain, breathlessness, bleeding, fainting, fit). Say 'no' if they mentioned none.",
        },
        age: { type: "string", description: "The patient's age if they said it, otherwise 'child' or 'adult'" },
      },
      required: ["symptoms"],
    },
    run: triagePatient,
    method: "POST",
  },
  {
    name: "save_intake",
    description:
      "Save the pre-visit intake: symptoms, how many days, allergies and current medicines, exactly as the patient said them. Use on an intake call, after asking all four.",
    parameters: {
      type: "object",
      properties: {
        appointment_id: { type: "string", description: "Appointment id from get_call_context, if you have it" },
        phone: { type: "string", description: "The patient's 10 digit mobile number" },
        patient_name: { type: "string", description: "The patient's name" },
        symptoms: { type: "string", description: "What is wrong, in their words" },
        duration_days: { type: "string", description: "How many days it has been going on" },
        allergies: { type: "string", description: "Allergies they mentioned, or 'none'" },
        medicines: { type: "string", description: "Medicines they take now, or 'none'" },
        notes: { type: "string", description: "Anything else the doctor should know" },
      },
      required: ["symptoms"],
    },
    run: saveIntakeTool,
    method: "POST",
  },
  {
    name: "get_call_context",
    description:
      "If you placed this call (a reminder, a callback, feedback, a waitlist offer or intake), call this first with the patient's number to learn why you are calling and what you are allowed to do.",
    parameters: {
      type: "object",
      properties: {
        phone: { type: "string", description: "The number you dialled" },
        task_id: { type: "string", description: "The task id, if you were given one" },
      },
      required: [],
    },
    run: getCallContext,
    method: "GET",
  },
  {
    name: "confirm_reminder",
    description:
      "Record what the patient said on a reminder call: they are coming, they need another time, or they are cancelling.",
    parameters: {
      type: "object",
      properties: {
        appointment_id: { type: "string", description: "Appointment id from get_call_context" },
        phone: { type: "string", description: "The patient's mobile number, if you do not have the id" },
        decision: { type: "string", description: "confirmed, reschedule or cancel" },
      },
      required: ["decision"],
    },
    run: confirmReminder,
    method: "POST",
  },
  {
    name: "claim_waitlist_slot",
    description:
      "On a waitlist call: record whether the patient takes the freed slot or not. Only use the offer id from get_call_context.",
    parameters: {
      type: "object",
      properties: {
        task_id: { type: "string", description: "The offer id from get_call_context" },
        decision: { type: "string", description: "accept or decline" },
      },
      required: ["task_id", "decision"],
    },
    run: claimWaitlistSlot,
    method: "POST",
  },
  {
    name: "record_feedback",
    description:
      "Save the patient's answer on a feedback call: a score from 1 to 5 and their words. Ask for the score out loud if they only described it.",
    parameters: {
      type: "object",
      properties: {
        score: { type: "string", description: "1 to 5, as the patient said it" },
        comment: { type: "string", description: "What they said, in their words" },
        appointment_id: { type: "string", description: "Appointment id from get_call_context" },
        phone: { type: "string", description: "The patient's mobile number" },
      },
      required: ["score"],
    },
    run: recordFeedback,
    method: "POST",
  },
  {
    name: "send_payment_link",
    description:
      "Send the small UPI advance link on WhatsApp to hold the slot. Use right after booking, or when the patient asks about paying in advance.",
    parameters: {
      type: "object",
      properties: {
        appointment_id: { type: "string", description: "The appointment id from book_appointment" },
        phone: { type: "string", description: "The patient's mobile number, if you do not have the id" },
      },
      required: [],
    },
    run: sendPaymentLink,
    method: "POST",
  },
  {
    name: "get_clinic_info",
    description:
      "Get clinic facts: address, timings, fees, doctors' hours, FAQs and knowledge base. Use for any clinic question you cannot answer from the prompt.",
    parameters: {
      type: "object",
      properties: { question: { type: "string", description: "The caller's question" } },
      required: ["question"],
    },
    run: getClinicInfo,
    method: "GET",
  },
];

export const TOOLS = Object.fromEntries(TOOL_DEFS.map((t) => [t.name, t]));
