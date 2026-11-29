// ---------------------------------------------------------------------------
// Request limits. Two buckets, both in memory, both zero dependency.
//
//   loginAttempt()  failed sign-ins per IP and username. Ten failures inside
//                   fifteen minutes and that pair is locked out. A success
//                   clears the count, so a receptionist who mistypes twice and
//                   then gets it right is never slowed down.
//
//   requestAllowed() a ceiling on requests per IP, applied only once the API
//                   has a password set. Before that the API is open by design
//                   for local development, and rate limiting an open API
//                   protects nothing while making the tests flaky.
//
// Deliberately not a sliding window or a token bucket. A clinic API sees tens
// of requests a minute from a handful of devices; a fixed window is enough to
// stop guessing and exhaustion, and it is small enough to read in one sitting
// and reason about during a review.
//
// This is per process, like everything else here. Behind more than one replica
// each would keep its own count, which is the same caveat as the booking guard
// and has the same fix: move the counter to the shared store.
// ---------------------------------------------------------------------------

import { config } from "./config.mjs";

const LOGIN_MAX_FAILURES = 10;
const LOGIN_WINDOW_MS = 15 * 60_000;
const REQUEST_MAX = 600;
const REQUEST_WINDOW_MS = 60_000;

/** key -> { count, resetAt } */
const logins = new Map();
const requests = new Map();

/** Drops expired entries so a long-running process does not grow a map forever. */
function sweep(map, now) {
  if (map.size < 1000) return;
  for (const [key, entry] of map) if (entry.resetAt <= now) map.delete(key);
}

function hit(map, key, windowMs, now) {
  const entry = map.get(key);
  if (!entry || entry.resetAt <= now) {
    const fresh = { count: 1, resetAt: now + windowMs };
    map.set(key, fresh);
    return fresh;
  }
  entry.count += 1;
  return entry;
}

/**
 * The caller's address. X-Forwarded-For is only believed when TRUST_PROXY is
 * set, because anyone can send that header: trusting it unconditionally would
 * let an attacker rotate it and walk straight past both buckets.
 */
export function clientIp(req) {
  if (config.trustProxy) {
    const forwarded = String(req.headers["x-forwarded-for"] ?? "").split(",")[0].trim();
    if (forwarded) return forwarded;
  }
  return req.socket?.remoteAddress ?? "unknown";
}

const retryAfter = (entry, now) => Math.max(1, Math.ceil((entry.resetAt - now) / 1000));

/**
 * Called before checking a password.
 * @returns {{ ok: true } | { ok: false, retryAfterSec: number }}
 */
export function loginAllowed(req, username = "") {
  const now = Date.now();
  sweep(logins, now);
  const entry = logins.get(`${clientIp(req)}|${String(username).toLowerCase()}`);
  if (!entry || entry.resetAt <= now || entry.count < LOGIN_MAX_FAILURES) return { ok: true };
  return { ok: false, retryAfterSec: retryAfter(entry, now) };
}

/** Called after a password is rejected. */
export function loginFailed(req, username = "") {
  const now = Date.now();
  hit(logins, `${clientIp(req)}|${String(username).toLowerCase()}`, LOGIN_WINDOW_MS, now);
}

/** Called after a password is accepted, so an honest mistype costs nothing. */
export function loginSucceeded(req, username = "") {
  logins.delete(`${clientIp(req)}|${String(username).toLowerCase()}`);
}

/**
 * The general ceiling. Off while the API has no password, because an open API
 * has nothing to protect and the contract tests would trip over it.
 * @returns {{ ok: true } | { ok: false, retryAfterSec: number }}
 */
export function requestAllowed(req, { enabled }) {
  if (!enabled) return { ok: true };
  const now = Date.now();
  sweep(requests, now);
  const entry = hit(requests, clientIp(req), REQUEST_WINDOW_MS, now);
  if (entry.count <= REQUEST_MAX) return { ok: true };
  return { ok: false, retryAfterSec: retryAfter(entry, now) };
}

/** Tests only: forget every count. */
export function resetRateLimits() {
  logins.clear();
  requests.clear();
}

export const limits = {
  loginMaxFailures: LOGIN_MAX_FAILURES,
  loginWindowMs: LOGIN_WINDOW_MS,
  requestMax: REQUEST_MAX,
  requestWindowMs: REQUEST_WINDOW_MS,
};
