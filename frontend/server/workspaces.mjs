import overviewPaths from "../src/lib/overview-paths.json" with { type: "json" };
import { exportStatus, linkExport, startExportSync, syncExport } from "./workspace-exports.mjs";
import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  createPublicKey,
  randomBytes,
  randomUUID,
  scrypt,
  timingSafeEqual,
  verify,
} from "node:crypto";
import { promisify } from "node:util";
import { Worker } from "node:worker_threads";
import { config } from "./config.mjs";
import { db } from "./state.mjs";
import { seed } from "./data.mjs";

const derive = promisify(scrypt);
const hmac = (purpose, value) =>
  createHmac("sha256", config.auth.secret)
    .update(purpose + ":" + value)
    .digest();
const same = (a, b) => a.length === b.length && timingSafeEqual(a, b);
const bad = (message, status = 422) =>
  Object.assign(new Error(message), { status });
const prefix = "workspace:";
const sessionPrefix = "ws1.";
const locks = new Map();
let publicKeys;
let activeWorkers = 0;
export const workspaceToken = (req) =>
  (req.headers.authorization || "").startsWith("Bearer " + sessionPrefix);
export const googleClientId = () =>
  process.env.GOOGLE_CLIENT_ID || db.meta.workspaceGoogleClientId || "";

const firebaseProject = "clinicvaani-auth-2026";
let firebaseKeys;
async function firebaseGoogleSubject(token) {
  const invalid = () => bad("Please sign in with Google again.", 401);
  if (typeof token !== "string" || token.length > 16384) throw invalid();
  const parts = token.split(".");
  if (parts.length !== 3) throw invalid();
  let header, claims;
  try {
    [header, claims] = parts.slice(0, 2).map(p => JSON.parse(Buffer.from(p, "base64url")));
  } catch { throw invalid(); }
  if (header?.alg !== "RS256" || typeof header.kid !== "string") throw invalid();
  if (!firebaseKeys || firebaseKeys.until <= Date.now()) {
    const response = await fetch("https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com", {signal: AbortSignal.timeout(8000)});
    if (!response.ok) throw bad("Google sign-in is temporarily unavailable.", 503);
    const ttl = Number(response.headers.get("cache-control")?.match(/max-age=(\d+)/)?.[1] || 60);
    firebaseKeys = { certs: await response.json(), until: Date.now() + ttl * 1000 };
  }
  const cert = Object.hasOwn(firebaseKeys.certs, header.kid) && firebaseKeys.certs[header.kid];
  if (!cert || !verify("RSA-SHA256", Buffer.from(parts.slice(0,2).join(".")), cert, Buffer.from(parts[2], "base64url"))) throw invalid();
  const now = Date.now() / 1000;
  const subject = claims?.firebase?.identities?.["google.com"]?.[0];
  if (claims?.aud !== firebaseProject || claims.iss !== "https://securetoken.google.com/" + firebaseProject ||
      !Number.isFinite(claims.exp) || claims.exp <= now || !Number.isFinite(claims.iat) || claims.iat > now ||
      !Number.isFinite(claims.auth_time) || claims.auth_time > now || typeof claims.sub !== "string" || !claims.sub ||
      claims.firebase?.sign_in_provider !== "google.com" || typeof subject !== "string" || !subject) throw invalid();
  return subject;
}

async function googleSubject(credential) {
  const parts = String(credential).split(".");
  if (parts.length !== 3 || !googleClientId())
    throw bad("Google sign-in is unavailable.", 401);
  let header, claims;
  try {
    [header, claims] = parts
      .slice(0, 2)
      .map((x) => JSON.parse(Buffer.from(x, "base64url")));
  } catch {
    throw bad("Invalid Google sign-in.", 401);
  }
  if (!publicKeys || publicKeys.until < Date.now()) {
    const r = await fetch("https://www.googleapis.com/oauth2/v3/certs", {
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) throw bad("Google sign-in is temporarily unavailable.", 503);
    const ttl = Number(
      /max-age=(\d+)/.exec(r.headers.get("cache-control") || "")?.[1] || 300,
    );
    publicKeys = {
      keys: (await r.json()).keys,
      until: Date.now() + ttl * 1000,
    };
  }
  const jwk = publicKeys.keys.find(
    (k) => k.kid === header.kid && k.kty === "RSA",
  );
  if (
    header.alg !== "RS256" ||
    !jwk ||
    !verify(
      "RSA-SHA256",
      Buffer.from(parts.slice(0, 2).join(".")),
      createPublicKey({ key: jwk, format: "jwk" }),
      Buffer.from(parts[2], "base64url"),
    ) ||
    !["accounts.google.com", "https://accounts.google.com"].includes(
      claims.iss,
    ) ||
    claims.aud !== googleClientId() ||
    !Number.isFinite(claims.exp) ||
    claims.exp <= Date.now() / 1000 ||
    typeof claims.sub !== "string" ||
    !claims.sub
  )
    throw bad("Google could not verify this sign-in.", 401);
  return claims.sub;
}

function issue(id) {
  const payload = Buffer.from(
    JSON.stringify({ id, exp: Date.now() + 7 * 86400000 }),
  ).toString("base64url");
  return (
    sessionPrefix +
    payload +
    "." +
    hmac("session", payload).toString("base64url")
  );
}
function owner(req) {
  const [, payload = "", sig = ""] = (req.headers.authorization || "")
    .slice(7)
    .split(".");
  if (!same(hmac("session", payload), Buffer.from(sig, "base64url")))
    throw bad("Please sign in again.", 401);
  const { id, exp } = JSON.parse(Buffer.from(payload, "base64url"));
  if (exp <= Date.now() || !db.meta[prefix + id])
    throw bad("Please sign in again.", 401);
  return id;
}
export async function authenticate(action, body, store) {
  if (!config.auth.secret)
    throw bad(
      "Set a stable AUTH_SECRET on the clinic server to enable registration.",
      503,
    );
  let identity, hash, salt;
  if (action === "firebase") identity = "google:" + await firebaseGoogleSubject(body.credential);
  else if (action === "google")
    identity = "google:" + (await googleSubject(body.credential));
  else {
    const username = String(body.username || "")
      .trim()
      .toLowerCase();
    if (!/^[a-z0-9._-]{3,64}$/.test(username))
      throw bad(
        "Use 3–64 letters, numbers, dots, dashes or underscores for your username.",
      );
    if (
      typeof body.password !== "string" ||
      body.password.length > 128 ||
      body.password.length < 10
    )
      throw bad("Use a password between 10 and 128 characters.");
    identity = "password:" + username;
  }
  const key = prefix + "login:" + hmac("login", identity).toString("hex");
  if (action === "login" || action === "register") {
    salt =
      action === "login"
        ? db.meta[key]?.salt || "missing-account"
        : randomBytes(16).toString("hex");
    hash = (await derive(body.password, salt, 32)).toString("hex");
  }
  let account = db.meta[key];
  if (
    action === "login" &&
    (!account || !same(Buffer.from(account.hash), Buffer.from(hash)))
  )
    throw bad("Username or password is incorrect.", 401);
  if (action === "register" && account)
    throw bad("That username is already in use.", 409);
  if (!account) {
    account = { id: randomUUID(), ...(hash && { salt, hash }) };
    db.meta[key] = account;
    db.meta[prefix + account.id] = { chunks: 0 };
    store.saveTable("meta");
  }
  await store.flush?.();
  return {
    token: issue(account.id),
    configured: !!db.meta[prefix + account.id]?.chunks,
  };
}

function load(id) {
  const head = db.meta[prefix + id];
  let data = "";
  for (let i = 0; i < head.chunks; i++) data += db.meta[prefix + id + ":" + i];
  const decipher = createDecipheriv(
    "aes-256-gcm",
    hmac("data", id),
    Buffer.from(head.iv, "hex"),
  );
  decipher.setAuthTag(Buffer.from(head.tag, "hex"));
  return JSON.parse(
    Buffer.concat([
      decipher.update(Buffer.from(data, "base64")),
      decipher.final(),
    ]),
  );
}
async function save(id, state, store) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", hmac("data", id), iv);
  const encoded = Buffer.concat([
    cipher.update(JSON.stringify(state)),
    cipher.final(),
  ]).toString("base64");
  const parts = encoded.match(/.{1,24000}/g);
  const key = prefix + id;
  for (let i = parts.length; i < db.meta[key].chunks; i++)
    delete db.meta[key + ":" + i];
  parts.forEach((part, i) => {
    db.meta[key + ":" + i] = part;
  });
  db.meta[key] = {
    chunks: parts.length,
    iv: iv.toString("hex"),
    tag: cipher.getAuthTag().toString("hex"),
  };
  store.saveTable("meta");
  await store.flush?.();
}
export function newClinic(form) {
  const field = (key, max = 160) => {
    const value = typeof form[key] === "string" ? form[key].trim() : "";
    if (!value || value.length > max) throw bad("Check the " + key + " field.");
    return value;
  };
  const name = field("clinicName"),
    address = field("address", 500),
    phone = field("phone", 24);
  const doctor = field("doctor"),
    speciality = field("speciality"),
    start = field("start", 5),
    end = field("end", 5);
  const minutes = Number(form.minutes),
    days = form.days;
  const validTime = (t) => /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(t);
  if (
    !/^\+?[\d ()-]{7,24}$/.test(phone) ||
    !validTime(start) ||
    !validTime(end) ||
    end <= start ||
    ![10, 15, 20, 30, 45, 60].includes(minutes) ||
    !Array.isArray(days) ||
    !days.length ||
    !days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)
  )
    throw bad("Check the clinic phone, working days and opening hours.");
  const state = seed({ demo: false });
  const greeting = "Welcome to " + name + ". How can I help you?";
  Object.assign(state.clinic, {
    name,
    address,
    phone,
    greeting,
    faqs: [],
    escalation: { ...state.clinic.escalation, phone },
  });
  state.clinic.agent.greeting = greeting;
  state.doctors = [
    {
      id: randomUUID(),
      name: doctor,
      speciality,
      phone,
      fee: 0,
      slotDurationMin: minutes,
      availability: [...new Set(days)].map((day) => ({ day, start, end })),
    },
  ];
  state.knowledge = [];
  state.campaigns = [];
  state.meta = {};
  state.usage = { ...state.usage, minutesUsed: 0 };
  state.onboarding.forEach((s) => {
    s.done = ["ob-1", "ob-2"].includes(s.id);
  });
  return state;
}

// A spare worker imports the API before a dashboard visit. Each worker still
// serves exactly one request, so two clinics never share mutable module state.
let spareWorker;
function createClinicWorker() {
  return new Worker(new URL("./workspace-request.mjs", import.meta.url), {
    env: { SKIP_DOTENV: "1", CLINIC_WORKER: "1", ADMIN_PASSWORD: randomUUID(), STORE: "memory" },
  });
}
export function warmClinicWorker() {
  if (spareWorker || activeWorkers >= 8 || process.env.CLINIC_WORKER) return;
  const worker = createClinicWorker();
  spareWorker = worker;
  const discard = () => { if (spareWorker === worker) spareWorker = undefined; };
  worker.once("error", discard);
  worker.once("exit", discard);
  worker.unref();
}

async function runClinic(data) {
  if (activeWorkers >= 8)
    throw bad("The dashboard is busy. Please try again.", 503);
  const worker = spareWorker ?? createClinicWorker();
  spareWorker = undefined;
  activeWorkers++;
  worker.ref();
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(bad("Clinic request timed out.", 504)),
        20000,
      );
      worker.once("message", (v) => {
        clearTimeout(timer);
        resolve(v);
      });
      worker.once("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      worker.once("exit", () => {
        clearTimeout(timer);
        reject(new Error("Workspace stopped"));
      });
      worker.postMessage(data);
    });
  } finally {
    await worker.terminate();
    activeWorkers--;
    warmClinicWorker();
  }
}

export const scheduleWorkspaceExports = store => startExportSync(load, store);

export async function workspaceRequest(req, url, readBody, store) {
  const id = owner(req);
  const body = ["POST", "PUT", "PATCH"].includes(req.method)
    ? await readBody(req)
    : undefined;
  if (body === null) throw bad("Invalid request body.");
  const previous = locks.get(id) || Promise.resolve();
  const task = previous
    .catch(() => {})
    .then(async () => {
      const configured = !!db.meta[prefix + id].chunks;
      if (url.pathname === "/api/auth/status")
        return {
          status: 200,
          data: {
            required: true,
            authenticated: true,
            role: "owner",
            configured,
            utcOffset: "+05:30",
          },
        };
      if (url.pathname === "/api/workspace/setup" && req.method === "POST") {
        if (configured) throw bad("This clinic is already registered.", 409);
        await save(id, newClinic(body), store);
        return { status: 201, data: { configured: true } };
      }
      if (!configured) throw bad("Finish setting up your clinic first.", 409);
      if (url.pathname === "/api/workspace/exports") {
        if (req.method === "PUT") {
          try { await linkExport(id,body,store); }
          catch(e){throw bad(e.message);}
          await syncExport(id,load,store);
        } else if (req.method !== "GET") throw bad("Method not allowed.",405);
        return {status:200,data:exportStatus(id)};
      }
      if (url.pathname === "/api/workspace/overview" && req.method === "POST") {
        const paths = body?.paths;
        if (!Array.isArray(paths) || !paths.length || paths.length > overviewPaths.length ||
            !paths.every(path => overviewPaths.includes(path)) || new Set(paths).size !== paths.length)
          throw bad("Invalid overview request.");
        const result = await runClinic({state: load(id), paths, method: "GET"});
        if (result.state) await save(id, result.state, store);
        return result;
      }
      if (
        !url.pathname.startsWith("/api/") ||
        url.pathname.startsWith("/api/auth/") ||
        url.pathname.startsWith("/api/workspace/")
      )
        throw bad("Unknown workspace operation.", 404);
      const result = await runClinic({
        state: load(id),
        path: url.pathname + url.search,
        method: req.method,
        body,
      });
      if (result.state) {
        await save(id, result.state, store);
        void syncExport(id,load,store).catch(()=>{});
      }
      return result;
    });
  locks.set(id, task);
  try {
    return await task;
  } finally {
    if (locks.get(id) === task) locks.delete(id);
  }
}
