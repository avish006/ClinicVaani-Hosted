// Starts the local API, exposes it to the phone provider and runs the dashboard.
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "../server/config.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const local = `http://127.0.0.1:${config.port}`;
const children = new Set();
function stop(code = 0) {
  for (const child of children) child.kill();
  process.exit(code);
}
process.on("SIGINT", () => stop());
process.on("SIGTERM", () => stop());

function service(command, args, options = {}) {
  const child = spawn(command, args, { cwd: root, stdio: "inherit", windowsHide: true, ...options });
  children.add(child);
  child.once("error", (err) => { console.error(err.message); stop(1); });
  child.once("exit", (code) => { children.delete(child); stop(code || 1); });
  return child;
}

async function waitReady(url, milliseconds = 40000) {
  const deadline = Date.now() + milliseconds;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(url, { signal: AbortSignal.timeout(2000) })).ok) return;
    } catch { /* The service or its DNS entry is starting. */ }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

try {
  if (!config.auth.adminPassword || !config.bolna.apiKey || !config.bolna.secret) {
    throw new Error("Set ADMIN_PASSWORD, BOLNA_API_KEY and BOLNA_SECRET in server/.env before starting the public tunnel.");
  }
  const tunnel = service("cloudflared", ["tunnel", "--no-autoupdate", "--url", local], { stdio: ["ignore", "pipe", "pipe"] });
  const publicUrl = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Cloudflare did not return a tunnel URL.")), 40000);
    for (const stream of [tunnel.stdout, tunnel.stderr]) {
      let tail = "";
      stream.on("data", (chunk) => {
        tail = (tail + chunk).slice(-8192);
        const match = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(tail);
        if (match) { clearTimeout(timer); resolve(match[0]); }
      });
    }
  });
  const env = { ...process.env, PUBLIC_URL: publicUrl, VITE_API_BASE_URL: local };
  service(process.execPath, ["server/index.mjs"], { env });
  await waitReady(local + "/health");
  await waitReady(publicUrl + "/health");

  // Sync through the running API so it sees the new agent id immediately.
  const session = await fetch(local + "/api/auth/login", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: config.auth.adminPassword }),
  });
  if (!session.ok) throw new Error("Could not sign in to the local API.");
  const { token } = await session.json();
  const sync = await fetch(local + "/api/integrations/bolna/sync", { method: "POST", headers: { Authorization: `Bearer ${token}` } });
  if (!sync.ok) throw new Error((await sync.json()).error || "Agent sync failed.");
  service(process.execPath, [join(root, "node_modules/vite/bin/vite.js"), "--host", "127.0.0.1", "--port", "5173", "--strictPort"], { env });
  await waitReady("http://127.0.0.1:5173");
  console.log("Ready. Dashboard at http://127.0.0.1:5173/app. Ctrl+C stops the services.");
} catch (err) {
  console.error(err.message);
  stop(1);
}
