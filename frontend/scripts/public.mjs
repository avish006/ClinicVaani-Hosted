// Build and expose this local copy, then configure its own Bolna agent.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "../server/config.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const localDir = join(root, ".local");
const envFile = join(root, "server", ".env");
const webPort = Number(process.env.PUBLIC_WEB_PORT || 8790);
const apiUrl = `http://127.0.0.1:${config.port}`;
const webUrl = `http://127.0.0.1:${webPort}`;
const children = new Set();
let stopping = false;
mkdirSync(localDir, { recursive: true });

function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill();
  process.exit(code);
}
process.on("SIGINT", () => stop());
process.on("SIGTERM", () => stop());

function service(command, args, env = process.env, piped = false) {
  const child = spawn(command, args, {
    cwd: root, env, windowsHide: true,
    stdio: piped ? ["ignore", "pipe", "pipe"] : "inherit",
  });
  children.add(child);
  child.once("error", (error) => { console.error(error.message); stop(1); });
  child.once("exit", (code) => {
    children.delete(child);
    if (!stopping) { console.error("A local service stopped."); stop(code || 1); }
  });
  return child;
}

function build(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: root, env, stdio: "inherit", windowsHide: true });
    child.once("error", reject);
    child.once("exit", (code) => code === 0 ? resolve() : reject(new Error("Dashboard build failed.")));
  });
}

async function waitReady(url, milliseconds = 120000) {
  const deadline = Date.now() + milliseconds;
  while (Date.now() < deadline) {
    try { if ((await fetch(url, { signal: AbortSignal.timeout(3000) })).ok) return; }
    catch { /* Wait for the local service or public tunnel DNS. */ }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function saveSetting(key, value) {
  const text = readFileSync(envFile, "utf8");
  const pattern = new RegExp(`^${key}=.*$`, "m");
  writeFileSync(envFile, pattern.test(text) ? text.replace(pattern, `${key}=${value}`) : text.trimEnd() + `\n${key}=${value}\n`);
}

try {
  if (!config.auth.adminPassword || !config.bolna.apiKey || !config.bolna.secret) {
    throw new Error("Configure ADMIN_PASSWORD, BOLNA_API_KEY and BOLNA_SECRET in server/.env first.");
  }
  const buildEnv = { ...process.env, VITE_API_BASE_URL: "same-origin", VITE_API_KEY: "" };
  await build(["node_modules/typescript/bin/tsc", "-b"], buildEnv);
  await build(["node_modules/vite/bin/vite.js", "build"], buildEnv);

  const tool = join(localDir, "tools", process.platform === "win32" ? "cloudflared.exe" : "cloudflared");
  const tunnel = service(existsSync(tool) ? tool : "cloudflared", [
    "tunnel", "--no-autoupdate", "--protocol", "http2", "--url", webUrl,
  ], process.env, true);
  const publicUrl = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Cloudflare did not return a tunnel URL.")), 90000);
    for (const stream of [tunnel.stdout, tunnel.stderr]) {
      let tail = "";
      stream.on("data", (chunk) => {
        tail = (tail + chunk).slice(-8192);
        const match = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(tail);
        if (match) { clearTimeout(timer); resolve(match[0]); }
      });
    }
  });
  saveSetting("PUBLIC_URL", publicUrl);
  saveSetting("CORS_ORIGINS", publicUrl + "," + webUrl);
  const env = { ...process.env, PUBLIC_URL: publicUrl, CORS_ORIGINS: publicUrl + "," + webUrl };
  service(process.execPath, ["server/index.mjs"], env);
  service(process.execPath, ["scripts/serve-public.mjs"], env);
  await waitReady(apiUrl + "/health");
  await waitReady(publicUrl + "/health");

  const session = await fetch(apiUrl + "/api/auth/login", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: config.auth.adminPassword }),
  });
  if (!session.ok) throw new Error("Could not sign in to the local API.");
  const { token } = await session.json();
  const sync = await fetch(apiUrl + "/api/integrations/bolna/sync", {
    method: "POST", headers: { Authorization: `Bearer ${token}` },
  });
  const result = await sync.json();
  if (sync.ok && result.agentId) saveSetting("BOLNA_AGENT_ID", result.agentId);
  else console.error("Bolna sync needs attention:", result.error || sync.status);

  writeFileSync(join(localDir, "runtime.json"), JSON.stringify({
    publicUrl, localUrl: webUrl, agentId: result.agentId || null, bolnaSynced: sync.ok,
    pid: process.pid, childPids: [...children].map((child) => child.pid),
    startedAt: new Date().toISOString(),
  }, null, 2));
  console.log(`PUBLIC_URL=${publicUrl}`);
  console.log(`STAFF_URL=${publicUrl}/app/settings?staff=1`);
  console.log(`BOLNA_SYNCED=${sync.ok}`);
} catch (error) {
  console.error(error.message);
  stop(1);
}
