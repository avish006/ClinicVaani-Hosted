import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const credentialsFile = "/app/data/local-credentials.json";

try {
  const credentials = {
    adminPassword: randomBytes(32).toString("hex"),
    authSecret: randomBytes(32).toString("hex"),
  };
  writeFileSync(credentialsFile, JSON.stringify(credentials), { mode: 0o600, flag: "wx" });
} catch (error) {
  if (error.code !== "EEXIST") throw error;
}

const { adminPassword, authSecret } = JSON.parse(readFileSync(credentialsFile, "utf8"));
process.env.ADMIN_PASSWORD = adminPassword;
process.env.AUTH_SECRET = authSecret;
await import("./production.mjs");
