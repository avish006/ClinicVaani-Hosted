// ---------------------------------------------------------------------------
// Dashboard login and request authentication.
//
//   * ADMIN_PASSWORD unset: the API is open (local development).
//   * ADMIN_PASSWORD set: the dashboard logs in with it and gets a signed,
//     expiring token; every /api route then needs `Authorization: Bearer`.
//   * Bolna's tools and webhook authenticate with BOLNA_SECRET instead.
// ---------------------------------------------------------------------------

import { createHmac, timingSafeEqual } from "node:crypto";
import { config } from "./config.mjs";
import { scryptSync } from "node:crypto";
import { db } from "./state.mjs";

const sign = (payload) => createHmac("sha256", config.auth.secret).update(payload).digest("base64url");

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

export const authRequired = () => Boolean(config.auth.adminPassword) || Object.keys(db.meta).some(k=>k.startsWith("staff:"));

export function login(password, username = "") {
  if (!authRequired()) return { token: "", expiresAt: null };
  if (!config.auth.adminPassword) return null;
  let sub = "admin";
  if (username) {
    const account = db.meta["staff:" + String(username).trim().toLowerCase()];
    if (!account || !safeEqual(scryptSync(String(password).slice(0,256), account.salt, 32).toString("hex"), account.hash)) return null;
    sub = "staff:" + account.id + ":" + account.salt;
  } else if (!safeEqual(password ?? "", config.auth.adminPassword)) return null;
  const expiresAt = Date.now() + config.auth.tokenTtlHours * 3600_000;
  const payload = Buffer.from(JSON.stringify({ sub, exp: expiresAt })).toString("base64url");
  return { token: `${payload}.${sign(payload)}`, expiresAt: new Date(expiresAt).toISOString() };
}

export function verifyToken(token) {
  const [payload, sig] = String(token ?? "").split(".");
  if (!payload || !sig || !safeEqual(sig, sign(payload))) return false;
  try {
    const { exp } = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return typeof exp === "number" && exp > Date.now();
  } catch {
    return false;
  }
}

const bearer = (req) => /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? "")?.[1]?.trim() ?? "";

/** Dashboard routes. */
export function identity(req) {
  const owner = {id:"owner",role:"owner"};
  if (!authRequired()) return owner;
  const token = bearer(req);
  if (!config.auth.adminPassword || !verifyToken(token)) return null;
  const {sub} = JSON.parse(Buffer.from(token.split(".")[0],"base64url"));
  if (sub === "admin") return owner;
  const [,id,salt] = String(sub).split(":");
  const account = db.meta["staff:" + id];
  return account && account.salt === salt ? {id, role:account.role, doctorId:account.doctorId} : null;
}
export const isAdmin = req => identity(req)?.role === "owner";

/**
 * A webhook URL cannot carry an Authorization header — Bolna's agent config
 * takes a plain string — so the credential has to travel in the query string,
 * where it lands in proxy logs, platform log viewers and browser history.
 *
 * It must therefore not be the secret that opens the booking tools. This one
 * is derived from that secret and opens nothing but a webhook, so a leaked
 * URL costs us forged call records rather than forged appointments.
 */
export const webhookToken = () =>
  config.bolna.secret
    ? createHmac("sha256", config.bolna.secret).update("bolna-webhook").digest("base64url").slice(0, 32)
    : "";

let warnedAboutLegacyToken = false;

/** The only paths where a token in the query string is accepted at all. */
const WEBHOOK_PATH = /\/webhook$/;

/** Bolna tool calls (Bearer) and webhooks (?token=). Open when no secret is set. */
export function isBolna(req, url) {
  const secret = config.bolna.secret;
  if (!secret) return !authRequired();
  if (safeEqual(bearer(req), secret)) return true;

  // Everything else — the booking and cancellation tools included — needs
  // the header. Before this, a token read out of a log opened all of them.
  if (!WEBHOOK_PATH.test(url.pathname)) return false;

  const supplied = url.searchParams.get("token") ?? "";
  if (safeEqual(supplied, webhookToken())) return true;

  // Agents configured before the derived token existed still send the raw
  // secret. Accepted so a running clinic does not go silent on deploy, and
  // flagged once so somebody re-syncs and stops leaking it.
  if (safeEqual(supplied, secret)) {
    if (!warnedAboutLegacyToken) {
      warnedAboutLegacyToken = true;
      console.warn("[auth] a webhook authenticated with the raw BOLNA_SECRET in its URL. Run `npm run bolna:sync` to move it to a webhook-only token.");
    }
    return true;
  }
  return false;
}
