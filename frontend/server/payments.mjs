// ---------------------------------------------------------------------------
// The advance payment link: a small amount on WhatsApp that holds the slot.
//
// No card data, no PCI scope, no gateway dependency. We mint a payment record,
// hand out a UPI intent link (upi://pay?...) that opens GPay, PhonePe or Paytm
// on the patient's phone, and serve a tiny hosted page for desktop and for
// patients who would rather tap a link than copy an id.
//
// Status is honest at every step:
//   pending  the link went out, nothing heard back
//   claimed  the patient tapped "I have paid" — the clinic still verifies
//   paid     the clinic (or a provider webhook) confirmed the money
//   waived / expired
// ---------------------------------------------------------------------------

import { config } from "./config.mjs";
import { makeId } from "./data.mjs";
import { persistRow, persistTable } from "./domain.mjs";
import { audit } from "./desk-state.mjs";
import { db } from "./state.mjs";

const clean = (v) => String(v ?? "").trim();

/** Clinic-level payment settings, with env defaults behind them. */
export function paymentSettings() {
  const p = db.clinic?.payments ?? {};
  return {
    enabled: p.enabled ?? Boolean(config.payments.upiId || config.payments.linkBase),
    upiId: clean(p.upiId || config.payments.upiId),
    payeeName: clean(p.payeeName || config.payments.payeeName || db.clinic?.name || ""),
    advanceAmount: Number(p.advanceAmount ?? config.payments.advanceAmount ?? 100) || 0,
    /** Optional hosted page override (Razorpay Payment Page, Cashfree, ...). */
    linkBase: clean(p.linkBase || config.payments.linkBase),
  };
}

export const PAYMENT_STATUSES = ["pending", "claimed", "paid", "waived", "expired"];

/** The UPI intent link a payment app understands. */
export function upiUri({ amount, note, ref, upiId, payeeName }) {
  const params = new URLSearchParams({
    pa: upiId,
    pn: payeeName || "Clinic",
    am: Number(amount).toFixed(2),
    cu: "INR",
    tn: String(note ?? "Consultation advance").slice(0, 50),
    tr: ref,
  });
  return `upi://pay?${params.toString()}`;
}

/** The link we put in the WhatsApp message. */
export function paymentLink(payment) {
  const { linkBase } = paymentSettings();
  if (linkBase) return `${linkBase}${linkBase.includes("?") ? "&" : "?"}ref=${encodeURIComponent(payment.id)}&amount=${payment.amount}`;
  if (config.publicUrl) return `${config.publicUrl}/pay/${payment.id}`;
  return payment.upiUri;
}

export const latestPayment = (appointmentId) =>
  db.payments.filter((p) => p.appointmentId === appointmentId).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))[0] ?? null;

export const paymentById = (id) => db.payments.find((p) => p.id === id) ?? null;

/**
 * Creates (or reuses) the advance-payment record for an appointment.
 * Returns { ok, payment, link, reused }.
 */
export function createPayment(appointment, { amount, note } = {}) {
  const settings = paymentSettings();
  if (!settings.enabled) return { ok: false, error: "Advance payments are switched off, or no UPI id is set in Settings." };
  if (!appointment) return { ok: false, error: "Appointment not found" };
  if (appointment.status === "cancelled") return { ok: false, error: "That appointment was cancelled." };

  if (appointment.paymentStatus === "waived") return { ok: false, error: "The clinic waived this advance." };
  const existing = latestPayment(appointment.id);
  if (existing && ["pending", "claimed", "paid"].includes(existing.status)) {
    return { ok: true, payment: existing, link: existing.link, reused: true };
  }

  const fee = Number(db.doctors.find((d) => d.id === appointment.doctorId)?.fee ?? 0);
  const advance = Number(amount ?? settings.advanceAmount ?? 0) || 0;
  if (!settings.upiId && !settings.linkBase) return { ok: false, error: "Configure a payment destination first." };
  if (!Number.isFinite(advance) || advance <= 0) return { ok: false, error: "Set an advance amount first." };

  const id = makeId("pay");
  const payment = {
    id,
    appointmentId: appointment.id,
    patientName: appointment.patientName,
    phone: appointment.phone,
    doctorId: appointment.doctorId,
    amount: advance,
    fee,
    currency: "INR",
    status: "pending",
    provider: "upi",
    upiId: settings.upiId,
    upiUri: upiUri({
      amount: advance,
      note: note ?? `Advance for ${appointment.patientName} · ${db.clinic?.name ?? "clinic"}`,
      ref: id,
      upiId: settings.upiId,
      payeeName: settings.payeeName,
    }),
    link: "",
    sentAt: null,
    sentChannel: null,
    claimedAt: null,
    paidAt: null,
    reference: "",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  payment.link = paymentLink(payment);
  db.payments.unshift(payment);

  appointment.paymentId = payment.id;
  appointment.paymentStatus = "unpaid";
  appointment.paymentAmount = advance;
  appointment.updatedAt = payment.createdAt;
  persistRow("appointments", appointment);
  persistTable("payments");

  return { ok: true, payment, link: payment.link, reused: false };
}

export function markSent(payment, channel) {
  if (!payment) return null;
  payment.sentAt = new Date().toISOString();
  payment.sentChannel = channel;
  payment.updatedAt = payment.sentAt;
  persistTable("payments");
  const apt = db.appointments.find((a) => a.id === payment.appointmentId);
  if (apt) {
    apt.paymentStatus = apt.paymentStatus === "paid" ? "paid" : apt.paymentStatus ?? "unpaid";
    persistRow("appointments", apt);
  }
  return payment;
}

/** The patient says they paid: record it, but leave the final word to the clinic. */
export function claimPayment(id, { reference } = {}) {
  const payment = paymentById(id);
  if (!payment) return { ok: false, error: `Payment ${id} not found` };
  if (payment.status === "paid") return { ok: true, payment, alreadyPaid: true };
  if (payment.status === "claimed") return { ok: true, payment };
  if (payment.status !== "pending") return { ok: false, error: `That link is ${payment.status}.` };
  payment.status = "claimed";
  payment.claimedAt = new Date().toISOString();
  payment.reference = clean(reference) || payment.reference;
  payment.updatedAt = payment.claimedAt;
  persistTable("payments");
  syncAppointment(payment, "claimed");
  return { ok: true, payment };
}

/** Money confirmed: by the clinic, or by a provider webhook. */
export function markPaid(id, { reference, via = "staff", amount } = {}) {
  const payment = paymentById(id);
  if (!payment) return { ok: false, error: `Payment ${id} not found` };
  if (payment.status === "paid") return { ok: true, payment, alreadyPaid: true };
  if (amount !== undefined && (!Number.isFinite(Number(amount)) || Number(amount) !== payment.amount)) return { ok: false, status: 422, error: "The received amount does not match the requested advance." };
  if (["waived", "expired"].includes(payment.status)) return { ok: false, status: 409, error: "This payment link is closed." };
  payment.status = "paid";
  audit("Payment confirmed (" + via + ")", payment.id);
  persistTable("meta");
  payment.paidAt = new Date().toISOString();
  payment.reference = clean(reference) || payment.reference;
  payment.via = via;
  payment.updatedAt = payment.paidAt;
  persistTable("payments");
  syncAppointment(payment, "paid");
  return { ok: true, payment };
}

export function closePayment(id, status = "waived") {
  const payment = paymentById(id);
  if (!payment) return { ok: false, error: `Payment ${id} not found` };
  if (payment.status === "paid") return { ok: false, status: 409, error: "This payment was already confirmed." };
  payment.status = status;
  payment.updatedAt = new Date().toISOString();
  persistTable("payments");
  syncAppointment(payment, status === "expired" ? "unpaid" : status);
  return { ok: true, payment };
}

function syncAppointment(payment, status) {
  const apt = db.appointments.find((a) => a.id === payment.appointmentId);
  if (!apt || (apt.paymentId && apt.paymentId !== payment.id)) return;
  apt.paymentStatus = status;
  apt.paymentAmount = payment.amount;
  apt.updatedAt = new Date().toISOString();
  persistRow("appointments", apt);
}

/** Numbers for the dashboard. Collected means confirmed, not claimed. */
export function paymentStats() {
  const paid = db.payments.filter((p) => p.status === "paid");
  const claimed = db.payments.filter((p) => p.status === "claimed");
  const pending = db.payments.filter((p) => p.status === "pending");
  return {
    collected: paid.reduce((s, p) => s + (Number(p.amount) || 0), 0),
    paidCount: paid.length,
    claimedCount: claimed.length,
    claimedAmount: claimed.reduce((s, p) => s + (Number(p.amount) || 0), 0),
    pendingCount: pending.length,
    pendingAmount: pending.reduce((s, p) => s + (Number(p.amount) || 0), 0),
    links: db.payments.length,
  };
}

/* --- the hosted page ------------------------------------------------- */

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** Self-contained, no assets, works on a 3G phone. */
export function paymentPageHtml(payment) {
  const clinic = db.clinic ?? {};
  // Payments read back from a sheet may not carry the intent link: rebuild it.
  if (!payment.upiUri) {
    payment.upiUri = upiUri({
      amount: payment.amount,
      note: `Advance for ${payment.patientName ?? "patient"}`,
      ref: payment.id,
      upiId: payment.upiId || paymentSettings().upiId,
      payeeName: paymentSettings().payeeName,
    });
  }
  const done = payment.status === "paid";
  const claimed = payment.status === "claimed";
  const closed = ["waived", "expired"].includes(payment.status);
  const when = new Date(payment.createdAt).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex" />
<title>${esc(clinic.name ?? "Clinic")} · Advance payment</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
         background: #f4f1e8; color: #14181d; display: grid; place-items: center; min-height: 100vh; padding: 20px; }
  .card { width: 100%; max-width: 420px; background: #fffdf7; border: 1px solid #e2ddcd; border-radius: 18px;
          padding: 26px; box-shadow: 0 18px 40px -24px rgba(0,0,0,.35); }
  .eyebrow { font-family: ui-monospace, monospace; font-size: 11px; letter-spacing: .14em; text-transform: uppercase; color: #6b7280; }
  h1 { font-size: 22px; margin: 8px 0 2px; letter-spacing: -.01em; }
  .amount { font-size: 44px; font-weight: 600; letter-spacing: -.02em; margin: 14px 0 2px; }
  .sub { color: #6b7280; font-size: 13px; margin: 0; }
  .row { display: flex; justify-content: space-between; gap: 12px; font-size: 13.5px; padding: 9px 0; border-top: 1px solid #eee9da; }
  .row span:first-child { color: #6b7280; }
  .row b { font-weight: 600; text-align: right; word-break: break-word; }
  a.pay { display: block; text-align: center; text-decoration: none; margin: 20px 0 10px; padding: 15px;
          border-radius: 12px; background: #8fd117; color: #14181d; font-weight: 650; font-size: 15px; }
  button { width: 100%; padding: 13px; border-radius: 12px; border: 1px solid #d9d3c2; background: #fff;
           font: inherit; font-size: 14px; cursor: pointer; }
  .note { font-size: 11.5px; color: #8a8f98; margin-top: 16px; line-height: 1.5; }
  .badge { display: inline-block; font-family: ui-monospace, monospace; font-size: 10.5px; letter-spacing: .12em;
           text-transform: uppercase; padding: 4px 9px; border-radius: 999px; background: #eee9da; color: #4b5563; }
  .ok { background: #dff2c0; color: #2f5b06; }
</style></head>
<body><div class="card">
  <p class="eyebrow">${esc(clinic.name ?? "Clinic")} · ${esc(when)}</p>
  <h1>Advance to hold your slot</h1>
  <p class="sub">${esc(payment.patientName || "Patient")} · ${esc(payment.id)}</p>
  <p class="amount">₹${esc(payment.amount)}</p>
  <p class="sub">${closed ? "This payment link is closed." : done ? "Received. Your slot is confirmed." : claimed ? "Thanks — the clinic will verify this shortly." : "Pay now and your appointment is locked."}</p>
  <div style="margin-top:18px">
    <div class="row"><span>Pay to (UPI)</span><b>${esc(payment.upiId || "—")}</b></div>
    <div class="row"><span>Reference</span><b>${esc(payment.id)}</b></div>
    <div class="row"><span>Status</span><b><span class="badge ${done ? "ok" : ""}">${esc(payment.status)}</span></b></div>
  </div>
  ${done || closed || claimed ? "" : `<a class="pay" href="${esc(payment.upiUri)}">Open UPI app · pay ₹${esc(payment.amount)}</a>
  <form method="POST" action="/api/payments/${esc(payment.id)}/claim">
    <button type="submit">${claimed ? "I have paid (already marked)" : "I have paid"}</button>
  </form>`}
  <p class="note">This is an advance towards the consultation fee, collected by ${esc(clinic.name ?? "the clinic")}. It is not a medical record. If you did not book this appointment, call ${esc(clinic.phone ?? "the clinic")}.</p>
</div></body></html>`;
}
