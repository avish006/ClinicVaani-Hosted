// ---------------------------------------------------------------------------
// Pre-visit intake: symptoms, duration, allergies and current medicines, said
// out loud on a short call, turned into two lines the doctor can read in the
// ten seconds before the patient sits down.
//
// No diagnosis, no advice, no triage decision here — that is triage.mjs. This
// file only records what the patient said and formats it.
// ---------------------------------------------------------------------------

import { makeId } from "./data.mjs";
import { persistRow, persistTable } from "./domain.mjs";
import { db } from "./state.mjs";

const clean = (v, max = 400) => String(v ?? "").trim().slice(0, max);

/** One intake per appointment: calling again updates the same record. */
export function saveIntake(input = {}) {
  const appointmentId = clean(input.appointmentId, 60) || null;
  const apt = appointmentId ? db.appointments.find((a) => a.id === appointmentId) : null;
  if (appointmentId && !apt) return { ok: false, error: "That appointment was not found." };
  const phone = clean(input.phone, 20) || apt?.phone || "";
  const patientName = clean(input.patientName, 80) || apt?.patientName || "";
  if (!phone && !patientName) return { ok: false, error: "A phone number or a patient name is required" };

  const existing = appointmentId ? db.intakes.find((i) => i.appointmentId === appointmentId) : null;
  const durationDays =
    input.durationDays === undefined || input.durationDays === null || input.durationDays === ""
      ? null
      : Number(input.durationDays);

  const record = {
    id: existing?.id ?? makeId("intk"),
    appointmentId,
    patientName,
    phone,
    symptoms: clean(input.symptoms, 500),
    durationDays: Number.isFinite(durationDays) && durationDays >= 0 ? durationDays : null,
    allergies: clean(input.allergies, 300),
    medicines: clean(input.medicines, 300),
    notes: clean(input.notes, 300),
    source: ["voice", "whatsapp", "staff"].includes(input.source) ? input.source : "voice",
    createdAt: existing?.createdAt ?? new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  if (existing) Object.assign(existing, record);
  else db.intakes.unshift(record);
  persistTable("intakes");

  if (apt) {
    apt.intakeId = record.id;
    apt.intakeSummary = intakeSummary(record);
    apt.updatedAt = new Date().toISOString();
    persistRow("appointments", apt);
  }
  return { ok: true, intake: record, summary: intakeSummary(record) };
}

export const intakeFor = (appointmentId) => db.intakes.find((i) => i.appointmentId === appointmentId) ?? null;
export const intakeById = (id) => db.intakes.find((i) => i.id === id) ?? null;

/** "Fever, 3 days. Allergies: none. Meds: paracetamol." — one line, no filler. */
export function intakeSummary(intake) {
  if (!intake) return "";
  const parts = [];
  if (intake.symptoms) parts.push(intake.symptoms.replace(/\.$/, ""));
  if (Number.isFinite(intake.durationDays)) parts.push(`${intake.durationDays} day${intake.durationDays === 1 ? "" : "s"}`);
  const line = parts.join(", ") || "Nothing recorded";
  const allergies = intake.allergies || "none said";
  const medicines = intake.medicines || "none said";
  return `${line}. Allergies: ${allergies}. Meds: ${medicines}.`;
}
