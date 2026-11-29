// ---------------------------------------------------------------------------
// Triage: sort the patient, never diagnose them.
//
// The agent asks two or three plain questions, passes the answers here, and
// gets back three things it is allowed to act on:
//
//   urgency   routine | soon | urgent   ("urgent" also means: read out 108)
//   doctor    which doctor to route to, by speciality
//   questions what still has to be asked before the sort is trustworthy
//
// Deliberately rule-based, not an LLM: a wrong "urgent" is cheap (a phone call
// from the clinic), a missed one is not, so the red-flag list is explicit,
// reviewable by the clinic owner, and every decision carries its reason.
// Nothing here names a condition, a medicine or a treatment.
// ---------------------------------------------------------------------------

import { db } from "./state.mjs";

export const URGENCIES = ["routine", "soon", "urgent"];

/** Anything here means: tell them to call 108 now, then hand to staff. */
export const RED_FLAGS = [
  { id: "chest-pain", label: "chest pain", re: /chest pain|seene? (mein|me) dard|dil mein dard|सीने में दर्द|heart attack|chest tight/i },
  { id: "breathless", label: "breathlessness", re: /breathless|short(ness)? of breath|saans (nahi|phool)|सांस|dyspn|wheez/i },
  { id: "bleeding", label: "heavy bleeding", re: /heavy bleeding|bleeding a lot|khoon (bahut|band nahi)|खून बह/i },
  { id: "unconscious", label: "fainting or unconscious", re: /unconscious|behosh|बेहोश|fainted|collapsed|not responding/i },
  { id: "seizure", label: "fit or seizure", re: /seizure|fits\b|daura|दौरा|मिर्गी|convuls/i },
  { id: "stroke", label: "stroke signs", re: /stroke|paralysis|lakwa|लकवा|face droop|slurred speech|half body/i },
  { id: "poisoning", label: "poisoning or overdose", re: /poison|zeher|ज़हर|overdose|swallowed (tablets|medicine|acid)/i },
  { id: "self-harm", label: "thoughts of self-harm", re: /suicid|self.?harm|khudkhushi|आत्महत्या|end my life/i },
  { id: "infant-fever", label: "infant under 3 months with fever", re: /(newborn|infant|3 month|teen mahine|naya bachcha).{0,24}(fever|bukhar)|(fever|bukhar).{0,24}(newborn|infant)/i },
  { id: "pregnancy-bleeding", label: "bleeding in pregnancy", re: /pregnan.{0,30}(bleed|khoon)|(bleed|khoon).{0,30}pregnan/i },
  { id: "no-urine", label: "no urine for a day", re: /no urine|urine nahi|peshab nahi|not passing urine/i },
];

/** Symptom words to the speciality the clinic actually has on its roster. */
const ROUTES = [
  { id: "child", re: /child|bachch|bacche|baccha|baby|infant|paed|pediat|बच्च|toddler|vaccin|teeka/i, speciality: /paed|pediat|child/i },
  { id: "women", re: /pregnan|period|gyn|mahila|महिला|obstetric|white discharge|pcos|pcod|menstrual/i, speciality: /gyn|obst|women/i },
  { id: "skin", re: /skin|rash|derma|itch|khujli|twacha|acne|चर्म|daane/i, speciality: /derma|skin/i },
  { id: "dental", re: /tooth|teeth|dant|दांत|dental|gum|molar/i, speciality: /dent/i },
  { id: "eye", re: /eye|aankh|आंख|vision|ophth|blurred sight/i, speciality: /ophth|eye/i },
  { id: "ortho", re: /bone|joint|knee|haddi|ortho|back pain|kamar dard|fracture|हड्डी|sprain/i, speciality: /ortho/i },
  { id: "cardio", re: /heart|cardio|blood pressure|\bbp\b|dil ki|palpitation/i, speciality: /cardio/i },
  {
    id: "general",
    re: /fever|bukhar|बुखार|cold|cough|khansi|sore throat|gala|stomach|pet dard|vomit|ulti|loose motion|dast|headache|sir dard|weakness|kamzori|check.?up|general|body ache|infection/i,
    speciality: /general|physician|family|medicine/i,
  },
];

const clean = (s) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

/** Doctors whose speciality matches, best first. */
function doctorsFor(speciality) {
  if (!speciality) return [];
  return db.doctors.filter((d) => speciality.test(d.speciality ?? ""));
}

const GENERAL = /general|physician|family|medicine/i;

function pickDoctor(speciality) {
  const matches = doctorsFor(speciality);
  if (matches.length) return matches[0];
  const general = doctorsFor(GENERAL);
  return general[0] ?? db.doctors[0] ?? null;
}

/**
 * Sorts one patient.
 *
 * @param {object} input
 *   symptoms       free text, as the caller said it ("fever and body ache")
 *   durationDays   how many days it has been going on, if they said
 *   redFlags       answers the agent already collected: array of ids/labels/true
 *   ageYears       optional
 *   temperatureF   optional, only if the caller mentioned a reading
 * @returns {object} a sort, with its reasons, and never a diagnosis
 */
export function assess({ symptoms, durationDays, redFlags, ageYears, temperatureF } = {}) {
  const text = clean([symptoms, Array.isArray(redFlags) ? redFlags.join(" ") : redFlags].filter(Boolean).join(" "));

  const given = new Set(
    (Array.isArray(redFlags) ? redFlags : redFlags ? [redFlags] : [])
      .map((r) => clean(typeof r === "object" ? (r.id ?? r.label ?? "") : r))
      .filter(Boolean)
  );
  const flags = RED_FLAGS.filter((f) => f.re.test(text) || given.has(f.id) || given.has(f.label));

  const days = durationDays === undefined || durationDays === null || durationDays === "" ? null : Number(durationDays);
  const age = ageYears === undefined || ageYears === null || ageYears === "" ? null : Number(ageYears);
  const temp = temperatureF === undefined || temperatureF === null || temperatureF === "" ? null : Number(temperatureF);

  let urgency = "routine";
  const reasons = [];
  if (flags.length) {
    urgency = "urgent";
    reasons.push(`warning sign: ${flags.map((f) => f.label).join(", ")}`);
  } else if (Number.isFinite(days) && days >= 7) {
    urgency = "soon";
    reasons.push(`going on for ${days} days`);
  } else if (Number.isFinite(temp) && temp >= 103) {
    urgency = "soon";
    reasons.push(`high fever (${temp}F)`);
  } else if (Number.isFinite(age) && age < 1) {
    urgency = "soon";
    reasons.push("infant");
  }

  const route = ROUTES.find((r) => r.re.test(text)) ?? ROUTES[ROUTES.length - 1];
  const doctor = pickDoctor(route.speciality);

  // What still needs asking: at most three, shortest first.
  const questions = [];
  if (!Number.isFinite(days)) questions.push("How many days has this been going on?");
  if (redFlags === undefined || redFlags === null) {
    questions.push("Any chest pain, breathlessness, heavy bleeding, fainting or a fit?");
  }
  if (!Number.isFinite(age)) questions.push("Is the patient a child or an adult?");

  const sorted = symptoms ? `${String(symptoms).trim()}` : "the caller's problem";
  const summary =
    `${sorted.charAt(0).toUpperCase()}${sorted.slice(1)}` +
    `${Number.isFinite(days) ? ` for ${days} day${days === 1 ? "" : "s"}` : ""}` +
    `${flags.length ? `, with ${flags.map((f) => f.label).join(", ")}` : ", no warning signs mentioned"}` +
    `. Routed to ${doctor?.name ?? "the clinic"} (${doctor?.speciality ?? route.id}) — ${urgency}.`;

  return {
    urgency,
    urgencyReasons: reasons,
    speciality: doctor?.speciality ?? route.id,
    doctorId: doctor?.id ?? null,
    doctorName: doctor?.name ?? null,
    redFlags: flags.map((f) => ({ id: f.id, label: f.label })),
    questions,
    complete: questions.length === 0,
    summary,
    /** Sorting only. Said out loud on the call, and shown in the dashboard. */
    disclaimer: "Sorted, not diagnosed. A doctor decides what it is.",
  };
}

/** What the agent should say, in its own words, for a given sort. */
export function triageScript(result) {
  if (!result) return "";
  if (result.urgency === "urgent") {
    return `This sounds urgent. Tell them to call 108 for an ambulance right now, then transfer to clinic staff. Do not book a routine slot and do not give advice.`;
  }
  const doctor = result.doctorName ?? "the clinic";
  const when = result.urgency === "soon" ? "Offer the earliest slot today or tomorrow" : "Offer the next available slot";
  return `Do not diagnose. Say you will book them with ${doctor}. ${when}.`;
}

/** Triage attached to an appointment, as the dashboard reads it. */
export function triageFor(appointment) {
  return appointment?.triage ?? null;
}

export const urgencyRank = (u) => ({ urgent: 0, soon: 1, routine: 2 })[u] ?? 3;
