import demoLogin from "../src/lib/demo-login.json" with { type: "json" };
import overviewPaths from "../src/lib/overview-paths.json" with { type: "json" };
import { exportStatus, linkExport, startExportSync, syncExport } from "./workspace-exports.mjs";
import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  randomUUID,
  scrypt,
  timingSafeEqual,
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
const demos = new Map();
const demoLifetime = 2 * 60 * 60_000;
let activeWorkers = 0;
export const workspaceToken = (req) =>
  (req.headers.authorization || "").startsWith("Bearer " + sessionPrefix);
function issue(id, exp = Date.now() + 7 * 86400000) {
  const payload = Buffer.from(
    JSON.stringify({ id, exp }),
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
  if (exp <= Date.now() || (!demos.has(id) && !db.meta[prefix + id]))
    throw bad("Please sign in again.", 401);
  return id;
}
export async function authenticate(action, body, store) {
  if (!config.auth.secret)
    throw bad(
      "Set a stable AUTH_SECRET on the clinic server to enable registration.",
      503,
    );
  const username = String(body.username || "").trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,64}$/.test(username))
    throw bad("Use 3–64 letters, numbers, dots, dashes or underscores for your username.");
  if (typeof body.password !== "string" || body.password.length > 128 || body.password.length < 10)
    throw bad("Use a password between 10 and 128 characters.");

  if (username === demoLogin.username) {
    if (action === "register") throw bad("Choose a username other than the reserved demo username.", 409);
    if (body.password === demoLogin.password) {
      const now = Date.now();
      for (const [id, session] of demos) {
        if (session.expires <= now) demos.delete(id);
      }
      if (demos.size >= 128) throw bad("All demo sessions are in use. Please try again later.", 503);
      const id = "demo-" + randomUUID();
      const expires = now + demoLifetime;
      const state = seed({ demo: true });
      state.clinic.name = "Sharma Family Clinic (Demo)";
      demos.set(id, { expires, state });
      return { token: issue(id, expires), configured: true };
    }
  }

  const key = prefix + "login:" + hmac("login", "password:" + username).toString("hex");
  const salt = action === "login" ? db.meta[key]?.salt || "missing-account" : randomBytes(16).toString("hex");
  const hash = (await derive(body.password, salt, 32)).toString("hex");
  let account = db.meta[key];
  if (
    action === "login" &&
    (!account || !same(Buffer.from(account.hash), Buffer.from(hash)))
  )
    throw bad("Username or password is incorrect.", 401);
  if (action === "register" && account)
    throw bad("That username is already in use.", 409);
  if (!account) {
    account = { id: randomUUID(), salt, hash };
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
  const demo = demos.get(id);
  if (demo) return demo.state;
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
  if (id.startsWith("demo-")) {
    const demo = demos.get(id);
    if (!demo) throw bad("Your demo session has ended. Please sign in again.", 401);
    demo.state = state;
    return;
  }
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
      const demo = demos.has(id);
      const configured = demo || !!db.meta[prefix + id]?.chunks;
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
      if (url.pathname === "/api/agent/call" && req.method === "POST")
        throw bad("Sign in to the live clinic’s staff dashboard to place a phone call.", 403);
      if (url.pathname === "/api/workspace/exports") {
        if (demo) {
          if (req.method !== "GET") throw bad("External connections are disabled in the demo clinic.", 403);
          return { status: 200, data: { demo: true } };
        }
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
        if (!demo) void syncExport(id,load,store).catch(()=>{});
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
