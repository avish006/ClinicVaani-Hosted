import { createHash, createHmac } from "node:crypto";
import { createGoogleAuth } from "./store/google-auth.mjs";
import { createCalendarSync } from "./calendar.mjs";
import { config } from "./config.mjs";
import { db } from "./state.mjs";

const key = (id) => "clinicExports:" + id;
const tab = (id) => "ClinicVaani Bookings " + id.slice(0, 8);
const marker = (id) =>
  "ClinicVaani " +
  createHmac("sha256", config.auth.secret)
    .update("export:" + id)
    .digest("hex")
    .slice(0, 32);
const credentials = config.sheets.credentials;
const sheetsToken =
  credentials &&
  createGoogleAuth(credentials, [
    "https://www.googleapis.com/auth/spreadsheets",
  ]);
const calendarToken =
  credentials &&
  createGoogleAuth(credentials, [
    "https://www.googleapis.com/auth/calendar.events",
  ]);
const status = new Map();
const running = new Map();
export function exportStatus(id) {
  const links = db.meta[key(id)] || {};
  return {
    email: credentials?.email,
    tab: tab(id),
    pairing: marker(id),
    sheetId: links.sheetId || "",
    calendarId: links.calendarLink?.id || "",
    ...status.get(id),
  };
}
async function google(url, token, init = {}) {
  const r = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: "Bearer " + (await token()),
      "Content-Type": "application/json",
    },
  });
  if (!r.ok) {
    const body = await r.json().catch(() => ({}));
    const e = body.error || {};
    const disabled = e.details?.some(d => d.reason === "SERVICE_DISABLED") || e.errors?.some(d => d.reason === "accessNotConfigured");
    if (disabled) throw new Error("Enable the Google " + (url.includes("/calendar/") ? "Calendar" : "Sheets") + " API in the service account's Google Cloud project.");
    throw new Error("Google returned " + r.status + ". Check the resource ID and the service account's access.");
  }
  return r.json();
}
const rangeUrl = (id, sheetId, range) =>
  "https://sheets.googleapis.com/v4/spreadsheets/" +
  encodeURIComponent(sheetId) +
  "/values/" +
  encodeURIComponent("'" + tab(id) + "'!" + range);
async function verifySheet(id, sheetId) {
  const r = await google(rangeUrl(id, sheetId, "A1"), sheetsToken);
  if (r.values?.[0]?.[0] !== marker(id))
    throw new Error(
      "The workspace pairing code is missing from A1 of the bookings tab.",
    );
}
export async function linkExport(id, body, store) {
  if (!credentials)
    throw new Error("Configure the clinic API Google service account first.");
  const links = db.meta[key(id)] || {};
  if (body.sheetId) {
    const sheetId = String(body.sheetId);
    if (!/^[a-zA-Z0-9_-]{15,160}$/.test(sheetId))
      throw new Error("Enter the Google spreadsheet ID.");
    await verifySheet(id, sheetId);
    links.sheetId = sheetId;
    delete links.fingerprint;
  } else if (body.calendarId) {
    const calendarId = String(body.calendarId).trim();
    const info = await google(
      "https://www.googleapis.com/calendar/v3/calendars/" +
        encodeURIComponent(calendarId) +
        "/events?maxResults=1&fields=description,accessRole",
      calendarToken,
    );
    if (
      !["writer", "owner"].includes(info.accessRole) ||
      !String(info.description || "").split(/\r?\n/).some(line => line.trim() === marker(id))
    )
      throw new Error(
        "Add the pairing code on its own line in the calendar description and share it with permission to make changes to events.",
      );
    links.calendarLink = {
      id: calendarId,
      key: id,
      since: new Date().toISOString(),
    };
  } else throw new Error("Choose a spreadsheet or dedicated calendar.");
  db.meta[key(id)] = links;
  store.saveTable("meta");
  await store.flush?.();
}
async function sync(id, state, store) {
  const links = db.meta[key(id)];
  if (!links) return;
  const result = {};
  if (links.sheetId) {
    try {
      const fmt = new Intl.DateTimeFormat("en-GB", {
        timeZone: "Asia/Kolkata",
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      });
      const rows = [
        [
          "Booking ID",
          "Patient",
          "Start (India Standard Time)",
          "Doctor",
          "Status",
        ],
        ...state.appointments.map((a) => [
          a.id,
          a.patientName,
          fmt.format(new Date(a.startsAt)),
          state.doctors.find((d) => d.id === a.doctorId)?.name || "",
          a.status,
        ]),
      ];
      const fingerprint = createHash("sha256")
        .update(JSON.stringify(rows))
        .digest("hex");
      if (fingerprint !== links.fingerprint) {
        await verifySheet(id, links.sheetId);
        const values = [...rows];
        while (values.length < (links.rows || 0))
          values.push(["", "", "", "", ""]);
        await google(
          rangeUrl(id, links.sheetId, "A2:E" + (values.length + 1)) +
            "?valueInputOption=RAW",
          sheetsToken,
          { method: "PUT", body: JSON.stringify({ values }) },
        );
        links.fingerprint = fingerprint;
        links.rows = rows.length;
        store.saveTable("meta");
      }
    } catch (e) {
      result.sheetError = e.message;
    }
  }
  if (links.calendarLink) {
    const calendar = createCalendarSync({
      state: { ...state, meta: links },
      credentials,
      token: calendarToken,
    });
    await calendar.sync();
    result.calendarError = calendar.status().error;
  }
  status.set(id, result);
}
export async function syncExport(id, load, store) {
  if (!db.meta[key(id)]) return;
  if (running.has(id)) return running.get(id);
  const work = Promise.resolve()
    .then(() => sync(id, load(id), store))
    .finally(() => running.delete(id));
  running.set(id, work);
  return work;
}
export function startExportSync(load, store) {
  const timer = setInterval(() => {
    for (const k of Object.keys(db.meta).filter((k) =>
      k.startsWith("clinicExports:"),
    )) {
      const id = k.slice("clinicExports:".length);
      void syncExport(id, load, store).catch(() => {
        status.set(id, { sheetError: "Could not load clinic data for sync." });
      });
    }
  }, 60000);
  timer.unref();
  return timer;
}
