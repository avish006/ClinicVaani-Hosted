// ---------------------------------------------------------------------------
// Voice-based feedback: "how was your experience?" turned into a number.
//
// The call is placed by care.mjs. This file only records the answer, because
// a score is a small thing that should be written once and read everywhere
// (the dashboard, the doctor brief, the clinic's own monthly review).
//
// Scores are 1 to 5. Whatever the patient actually said is kept in `raw`, so
// nobody has to guess later why a 2 was a 2.
// ---------------------------------------------------------------------------

import { makeId } from "./data.mjs";
import { persistRow, persistTable } from "./domain.mjs";
import { db } from "./state.mjs";

const clean = (v, max = 300) => String(v ?? "").trim().slice(0, max);

const WORD_SCORES = [
  [/\b(excellent|outstanding|best|zabardast|शानदार|very (good|happy|satisfied))\b/i, 5],
  [/\b(good|great|nice|happy|satisfied|accha|acha|अच्छा|badhiya|बढ़िया)\b/i, 4],
  [/\b(ok|okay|fine|average|theek|thik|ठीक|chalega)\b/i, 3],
  [/\b(not (good|great|happy)|slow|late|rude|bura|बुरा|kharab|खराब|disappoint)\b/i, 2],
  [/\b(terrible|awful|worst|very bad|bahut bura|बहुत बुरा)\b/i, 1],
];

/** "4", 4, "chaar", "very good", "theek tha" -> 1..5, or null. */
export function normaliseScore(input) {
  if (input === undefined || input === null || input === "") return null;
  if (typeof input === "number" && input >= 1 && input <= 5) return Math.round(input);
  const s = String(input).trim().toLowerCase();
  const digit = /(^|[^\d])([1-5])([^\d]|$)/.exec(s);
  if (digit) return Number(digit[2]);
  const hindi = { ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5 };
  for (const [word, score] of Object.entries(hindi)) if (new RegExp(`\\b${word}\\b`).test(s)) return score;
  if (/\b(not (good|great|happy|satisfied)|unhappy|unsatisfied)\b/.test(s)) return 2;
  if (/bahut bura|बहुत बुरा/.test(s)) return 1;
  for (const [re, score] of WORD_SCORES) if (re.test(s)) return score;
  return null;
}

export const scoreLabel = (score) =>
  ({ 5: "Excellent", 4: "Good", 3: "Okay", 2: "Not good", 1: "Bad" })[score] ?? "Unscored";

/** One feedback record per appointment (or per phone when there is no appointment). */
export function saveFeedback(input = {}) {
  const appointmentId = clean(input.appointmentId, 60) || null;
  const apt = appointmentId ? db.appointments.find((a) => a.id === appointmentId) : null;
  if (appointmentId && !apt) return { ok: false, error: "That appointment was not found." };
  const score = normaliseScore(input.score ?? input.comment);
  const phone = clean(input.phone, 20) || apt?.phone || "";
  if (score === null) return { ok: false, error: "A score from 1 to 5 (or words like 'good' or 'theek') is needed." };

  const record = {
    id: makeId("fb"),
    appointmentId,
    patientName: clean(input.patientName, 80) || apt?.patientName || "",
    phone,
    doctorId: clean(input.doctorId, 60) || apt?.doctorId || null,
    score,
    label: scoreLabel(score),
    comment: clean(input.comment),
    raw: clean(input.raw ?? input.comment),
    channel: ["voice", "whatsapp", "sms", "staff"].includes(input.channel) ? input.channel : "voice",
    createdAt: new Date().toISOString(),
  };

  const existing = appointmentId ? db.feedback.find((f) => f.appointmentId === appointmentId) : null;
  if (existing) Object.assign(existing, record, { id: existing.id, createdAt: existing.createdAt });
  else db.feedback.unshift(record);
  persistTable("feedback");

  if (apt) {
    apt.feedbackScore = score;
    apt.updatedAt = new Date().toISOString();
    persistRow("appointments", apt);
  }
  return { ok: true, feedback: existing ?? record };
}

export const feedbackFor = (appointmentId) => db.feedback.find((f) => f.appointmentId === appointmentId) ?? null;

export function feedbackStats() {
  const list = db.feedback.filter((f) => Number(f.score) >= 1);
  const count = list.length;
  const average = count ? list.reduce((s, f) => s + Number(f.score), 0) / count : 0;
  const byScore = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  for (const f of list) byScore[Number(f.score)] += 1;
  return {
    count,
    average: Math.round(average * 10) / 10,
    positive: list.filter((f) => f.score >= 4).length,
    negative: list.filter((f) => f.score <= 2).length,
    byScore,
  };
}
