// ---------------------------------------------------------------------------
// One place that decides what is safe to write to a log.
//
// Logs leave the building. They go to the platform's log viewer, they get
// copied into a support thread, they sit in a retention bucket nobody has
// thought about since it was configured. A patient's mobile number has no
// business in any of those, and "we only log it on errors" is not a defence,
// because errors are exactly when somebody goes and reads the logs.
//
// A number becomes a short stable reference instead: the same number produces
// the same `ph_1a2b3c4d` for the life of the deployment, so two log lines
// about one patient can still be tied together while debugging, and nothing
// in the line identifies them. The salt is the auth secret where one is set,
// so the references cannot be reversed with a rainbow table of ten digit
// numbers, and they do not survive a secret rotation.
// ---------------------------------------------------------------------------

import { createHash, randomBytes } from "node:crypto";
import { config } from "./config.mjs";

// A per-process fallback so references are still stable in local development,
// where there is no secret set.
const fallbackSalt = randomBytes(16).toString("hex");

const salt = () => config.auth.secret || fallbackSalt;

/** Any run of 10 or more digits, with the usual separators allowed inside. */
const PHONE_LIKE = /(?:\+?\d[\d\s().-]{8,}\d)/g;

const digitsOnly = (value) => String(value ?? "").replace(/\D/g, "");

/** A stable, non-reversible handle for one phone number. */
export function phoneRef(value) {
  const digits = digitsOnly(value).slice(-10);
  if (digits.length < 10) return "ph_none";
  return "ph_" + createHash("sha256").update(salt() + digits).digest("hex").slice(0, 8);
}

/**
 * Replaces anything that looks like a phone number in free text with its
 * reference. Use on provider error messages, which routinely quote the
 * destination back ("The 'To' number +9198… is not valid").
 */
export function redact(text) {
  return String(text ?? "").replace(PHONE_LIKE, (match) => (digitsOnly(match).length >= 10 ? phoneRef(match) : match));
}

/**
 * A request path safe to log. Route parameters can be phone numbers —
 * /api/patients/:phone/erase is one — so the path is redacted like any other
 * free text before it reaches stdout.
 */
export const safePath = (path) => redact(path);

/** An error reduced to something loggable: its message, with numbers removed. */
export const safeError = (err) => redact(err?.message ?? String(err));
