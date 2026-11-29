// ---------------------------------------------------------------------------
// The waitlist: patients who wanted a slot the clinic did not have.
//
// When an appointment is cancelled, the freed slot is offered to the first
// person waiting for that doctor (or for any doctor, if they said that), by
// voice call with a WhatsApp fallback. Accepting books the slot in one
// synchronous step, so two offers can never fill it twice.
// ---------------------------------------------------------------------------

import { makeId } from "./data.mjs";
import { persistTable, samePhone } from "./domain.mjs";
import { db } from "./state.mjs";

const clean = (v, max = 120) => String(v ?? "").trim().slice(0, max);

export const WAITLIST_STATUSES = ["waiting", "offered", "filled", "declined", "expired"];

export function addWaitlist(input = {}) {
  const patientName = clean(input.patientName, 80);
  const phone = clean(input.phone, 20);
  if (!patientName || !phone) return { ok: false, status: 422, error: "patientName and phone are required" };
  if (phone.replace(/\D/g, "").length < 10) return { ok: false, status: 422, error: "Enter a valid 10 digit mobile number." };

  const existing = db.waitlist.find((w) => samePhone(w.phone, phone) && ["waiting", "offered"].includes(w.status));
  if (existing) return { ok: true, entry: existing, duplicate: true };

  const entry = {
    id: makeId("wait"),
    patientName,
    phone,
    /** null means "any doctor" */
    doctorId: clean(input.doctorId, 60) || null,
    reason: clean(input.reason, 200),
    urgency: ["routine", "soon", "urgent"].includes(input.urgency) ? input.urgency : "routine",
    triage: input.triage ?? null,
    notes: clean(input.notes, 200),
    status: "waiting",
    offeredCount: 0,
    lastOfferedAt: null,
    createdAt: new Date().toISOString(),
  };
  db.waitlist.push(entry);
  persistTable("waitlist");
  return { ok: true, entry };
}

export const listWaitlist = ({ status } = {}) =>
  db.waitlist
    .filter((w) => !status || status === "all" || w.status === status)
    .sort((a, b) => {
      const rank = { urgent: 0, soon: 1, routine: 2 };
      return (rank[a.urgency] ?? 3) - (rank[b.urgency] ?? 3) || new Date(a.createdAt) - new Date(b.createdAt);
    });

export const waitlistById = (id) => db.waitlist.find((w) => w.id === id) ?? null;

export function removeWaitlist(id) {
  const before = db.waitlist.length;
  db.waitlist = db.waitlist.filter((w) => w.id !== id);
  if (db.waitlist.length === before) return { ok: false, status: 404, error: `Waitlist entry ${id} not found` };
  persistTable("waitlist");
  return { ok: true };
}

export function setWaitlistStatus(entry, status, extra = {}) {
  if (!entry) return null;
  entry.status = status;
  Object.assign(entry, extra);
  persistTable("waitlist");
  return entry;
}

/**
 * The next person to offer a freed slot to: same doctor first, then anyone who
 * said "any doctor". Never offers to someone already offered the same slot.
 */
export function nextWaiting(doctorId, { excludeIds = [] } = {}) {
  const waiting = db.waitlist
    .filter((w) => w.status === "waiting" && !excludeIds.includes(w.id))
    .sort((a, b) => {
      const rank = { urgent: 0, soon: 1, routine: 2 };
      return (rank[a.urgency] ?? 3) - (rank[b.urgency] ?? 3) || new Date(a.createdAt) - new Date(b.createdAt);
    });
  const sameDoctor = waiting.find((w) => w.doctorId === doctorId);
  return sameDoctor ?? waiting.find((w) => !w.doctorId) ?? null;
}

/** How many people are waiting, and how many slots the queue has filled. */
export function waitlistStats() {
  const waiting = db.waitlist.filter((w) => w.status === "waiting").length;
  const offered = db.waitlist.filter((w) => w.status === "offered").length;
  const filled = db.waitlist.filter((w) => w.status === "filled").length;
  const declined = db.waitlist.filter((w) => w.status === "declined").length;
  return { waiting, offered, filled, declined, total: db.waitlist.length };
}
