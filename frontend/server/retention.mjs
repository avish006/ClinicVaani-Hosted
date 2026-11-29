// ---------------------------------------------------------------------------
// Keeping patient data no longer than we need it, and deleting it on request.
//
// India's DPDP Act 2023 treats what a clinic holds about a patient as personal
// data, and health information as the sensitive kind. Two obligations we can
// actually meet in code:
//
//   purgeTranscripts()  a call recording and its transcript are the most
//                       revealing thing we store and the least useful once the
//                       visit is over. They are deleted after
//                       RETENTION_TRANSCRIPT_DAYS. The call record itself
//                       stays: the clinic still needs to know a call happened,
//                       how long it ran and what came of it.
//
//   erasePatient()      everything we hold about one mobile number, removed or
//                       reduced to a counted row.
//
// Erasure refuses while the patient has an upcoming appointment. You cannot
// both ask a clinic to forget you and expect it to remember your Tuesday
// slot, and silently cancelling the visit to satisfy a deletion would be the
// worse of the two surprises. Cancel the appointment, then erase — the same
// shape as refusing to delete a doctor who still has patients booked.
//
// Everything here runs synchronously against the in-memory copy and then asks
// the store to persist, which is the pattern the rest of the server uses.
// ---------------------------------------------------------------------------

import { config } from "./config.mjs";
import { LIVE, persistRow, persistTable, samePhone } from "./domain.mjs";
import { audit } from "./desk-state.mjs";
import { db } from "./state.mjs";

const DAY_MS = 86_400_000;

/** What a record becomes when it is kept for counting but emptied of a person. */
const ERASED = "[erased]";

/**
 * Deletes transcripts and recording links older than the retention period.
 * Idempotent: a second run finds nothing left to do.
 */
export function purgeTranscripts({ now = Date.now(), days = config.retentionTranscriptDays } = {}) {
  if (!Number.isFinite(days) || days <= 0) return { purged: 0, days: 0, skipped: "retention disabled" };

  const cutoff = now - days * DAY_MS;
  let purged = 0;

  for (const call of db.calls) {
    const started = Date.parse(call.startedAt);
    if (!Number.isFinite(started) || started >= cutoff) continue;
    if (!call.transcript?.length && !call.recordingUrl && !call.providerRecordingUrl) continue;

    call.transcript = [];
    call.recordingUrl = "";
    call.providerRecordingUrl = "";
    call.transcriptPurgedAt = new Date(now).toISOString();
    persistRow("calls", call);
    purged += 1;
  }

  if (purged) {
    const what = `${purged} transcript${purged === 1 ? "" : "s"} older than ${days} days`;
    audit(`Purged ${what}`, "retention");
    console.log(`[retention] purged ${what}`);
  }
  return { purged, days };
}

/** Everything held about one mobile number, without returning the data itself. */
export function patientFootprint(phone) {
  const match = (value) => samePhone(value, phone);
  const appointments = db.appointments.filter((a) => match(a.phone));
  return {
    phone,
    calls: db.calls.filter((c) => match(c.phone)).length,
    appointments: appointments.length,
    upcomingAppointments: appointments.filter((a) => LIVE(a) && Date.parse(a.startsAt) >= Date.now()).length,
    waitlist: db.waitlist.filter((w) => match(w.phone)).length,
    intakes: db.intakes.filter((i) => match(i.phone)).length,
    feedback: db.feedback.filter((f) => match(f.phone)).length,
    payments: db.payments.filter((p) => match(p.phone)).length,
  };
}

/**
 * Removes or anonymises everything held about one mobile number.
 *
 * Calls and past appointments are kept as counted rows with the person taken
 * out, because a clinic's own record of how many calls it handled last month
 * is not personal data once it is no longer about anybody. Waitlist entries,
 * intake answers, feedback and payment records are removed outright.
 *
 * @returns {{ ok: true, erased: object } | { ok: false, status: number, error: string }}
 */
export function erasePatient(phone, { force = false } = {}) {
  const digits = String(phone ?? "").replace(/\D/g, "");
  if (digits.length < 10) return { ok: false, status: 422, error: "Enter a valid 10 digit mobile number." };

  const before = patientFootprint(phone);
  if (!before.calls && !before.appointments && !before.waitlist && !before.intakes && !before.feedback && !before.payments) {
    return { ok: false, status: 404, error: "Nothing is held against that number." };
  }
  if (before.upcomingAppointments && !force) {
    return {
      ok: false,
      status: 409,
      error: `This number has ${before.upcomingAppointments} upcoming appointment${before.upcomingAppointments === 1 ? "" : "s"}. Cancel ${before.upcomingAppointments === 1 ? "it" : "them"} first, then erase.`,
    };
  }

  const match = (value) => samePhone(value, phone);

  for (const call of db.calls.filter((c) => match(c.phone))) {
    call.phone = ERASED;
    call.callerName = ERASED;
    call.transcript = [];
    call.summary = "";
    call.recordingUrl = "";
    call.providerRecordingUrl = "";
    call.tags = [];
    call.erasedAt = new Date().toISOString();
    persistRow("calls", call);
  }

  for (const apt of db.appointments.filter((a) => match(a.phone))) {
    apt.phone = ERASED;
    apt.patientName = ERASED;
    apt.reason = "";
    apt.triage = undefined;
    apt.erasedAt = new Date().toISOString();
    persistRow("appointments", apt);
  }

  const drop = (table, key) => {
    const kept = db[key].filter((row) => !match(row.phone));
    const removed = db[key].length - kept.length;
    if (removed) {
      db[key] = kept;
      persistTable(table);
    }
    return removed;
  };

  const erased = {
    calls: before.calls,
    appointments: before.appointments,
    waitlist: drop("waitlist", "waitlist"),
    intakes: drop("intakes", "intakes"),
    feedback: drop("feedback", "feedback"),
    payments: drop("payments", "payments"),
  };

  // Consent and handoff records are keyed by call, not by patient, so they are
  // swept by matching the number held on them rather than by id.
  let meta = 0;
  for (const [key, value] of Object.entries(db.meta)) {
    if (value && typeof value === "object" && match(value.phone)) {
      delete db.meta[key];
      meta += 1;
    }
  }
  if (meta) persistTable("meta");
  erased.meta = meta;

  // The audit line records that an erasure happened and against how much. It
  // deliberately does not record the number: a deletion log that keeps the
  // identifier has not deleted anything.
  audit(`Erased patient data: ${Object.entries(erased).filter(([, n]) => n).map(([k, n]) => `${n} ${k}`).join(", ") || "no records"}`, "erasure");
  console.log("[retention] erased a patient record set");

  return { ok: true, erased };
}

/** Runs the purge shortly after boot and once a day after that. */
export function startRetentionSchedule() {
  if (!Number.isFinite(config.retentionTranscriptDays) || config.retentionTranscriptDays <= 0) return;
  const run = () => {
    try {
      purgeTranscripts();
    } catch (err) {
      console.error("[retention] purge failed:", err.message);
    }
  };
  setTimeout(run, 30_000).unref?.();
  setInterval(run, DAY_MS).unref?.();
}
