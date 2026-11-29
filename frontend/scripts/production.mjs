// Run the built dashboard and the API as one hosted web service.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { config } from "../server/config.mjs";
import { createWebServer } from "./serve-public.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const apiPort = Number(process.env.INTERNAL_API_PORT || 8787);
const publicPort = Number(process.env.PORT || 10000);
if (publicPort === apiPort) throw new Error("PORT and INTERNAL_API_PORT must differ.");
if (!config.auth.adminPassword || !config.auth.secret) {
  throw new Error("Set ADMIN_PASSWORD and AUTH_SECRET in the host's private environment settings.");
}
const apiUrl = `http://127.0.0.1:${apiPort}`;
const api = spawn(process.execPath, ["server/index.mjs"], {
  cwd: root, stdio: "inherit", windowsHide: true,
  env: { ...process.env, PORT: String(apiPort) },
});
const web = createWebServer(apiPort);
let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  web.close();
  api.kill("SIGTERM");
  const timeout = setTimeout(() => { api.kill("SIGKILL"); process.exit(code); }, 8000);
  timeout.unref();
  api.once("exit", () => process.exit(code));
}
api.on("error", (error) => { console.error(error.message); stop(1); });
api.on("exit", (code) => {
  if (!stopping) { console.error("The booking API stopped."); web.close(() => process.exit(code || 1)); }
});
web.on("error", (error) => { console.error(error.message); stop(1); });
process.on("SIGINT", () => stop());
process.on("SIGTERM", () => stop());
web.listen(publicPort, "0.0.0.0", () => console.log(`ClinicVaani web service listening on port ${publicPort}`));

async function syncBolna() {
  if (!config.bolna.apiKey || !config.bolna.secret || !config.publicUrl) return;
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    try {
      const ready = await fetch(apiUrl + "/health", { signal: AbortSignal.timeout(2000) });
      if (ready.ok && (await ready.json()).status === "ready") break;
    } catch { /* The API and its store are starting. */ }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  const login = await fetch(apiUrl + "/api/auth/login", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: config.auth.adminPassword }),
  });
  if (!login.ok) throw new Error("Could not authenticate for agent synchronization.");
  const { token } = await login.json();
  const response = await fetch(apiUrl + "/api/integrations/bolna/sync", {
    method: "POST", headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(45000),
  });
  if (!response.ok) throw new Error(`Bolna synchronization returned HTTP ${response.status}. Check Settings > Integrations.`);
  console.log("Bolna agent synchronized to the hosted booking tools.");
}
syncBolna().catch((error) => console.error(error.message));
