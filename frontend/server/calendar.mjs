import { randomUUID } from "node:crypto";
import { createGoogleAuth } from "./store/google-auth.mjs";
import { config } from "./config.mjs";
import { db } from "./state.mjs";
import { persistTable } from "./domain.mjs";

export function createCalendarSync({ credentials = config.sheets.credentials, request = fetch, state = db, token } = {}) {
  const accessToken = token ?? (credentials && createGoogleAuth(credentials, ["https://www.googleapis.com/auth/calendar.events"]));
  let running = false;
  let error = "";
  let lastSync = null;
  async function google(id, path = "", method = "GET", body) {
    const response = await request("https://www.googleapis.com/calendar/v3/calendars/" + encodeURIComponent(id) + path, {
      method, signal: AbortSignal.timeout(15000),
      headers: { Authorization: "Bearer " + await accessToken(), "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    });
    if (!response.ok) throw new Error("Google Calendar returned " + response.status + ". Check Calendar API access and calendar sharing.");
    return response.status === 204 ? {} : response.json();
  }
  function status() {
    return { email: credentials?.email, calendarId: state.meta.calendarLink?.id ?? "", lastSync, error };
  }
  async function connect(id) {
    if (!accessToken) throw new Error("Configure the Google service account on the API first.");
    if (running) throw new Error("Sync in progress. Try again shortly.");
    running = true;
    try {
      const result = await google(id, "/events?maxResults=1");
      if (!["owner", "writer"].includes(result.accessRole)) throw new Error("Share this calendar with the service account with permission to make changes to events.");
      if (state.meta.calendarLink && state.meta.calendarLink.id !== id) throw new Error("Disconnect the current calendar first.");
      state.meta.calendarNamespace ??= randomUUID();
      state.meta.calendarLink ??= { id, key: state.meta.calendarNamespace, since: new Date().toISOString() };
      persistTable("meta");
      error = "";
    } finally { running = false; }
  }
  function disconnect() {
    if (running) throw new Error("Sync in progress. Try again shortly.");
    delete state.meta.calendarLink;
    persistTable("meta");
    error = "";
    lastSync = null;
  }
  async function sync() {
    const link = state.meta.calendarLink;
    if (!link || running) return;
    running = true;
    try {
      const remote = new Map();
      let page = "";
      do {
        const query = new URLSearchParams({ privateExtendedProperty: "clinicvaani=" + link.key, maxResults: "2500" });
        if (page) query.set("pageToken", page);
        const result = await google(link.id, "/events?" + query);
        for (const event of result.items ?? []) remote.set(event.extendedProperties?.private?.appointment, event);
        page = result.nextPageToken;
      } while (page);
      for (const a of state.appointments) {
        const current = remote.get(a.id);
        if (a.status === "cancelled" || (!current && Date.parse(a.startsAt) < Date.parse(link.since))) continue;
        remote.delete(a.id);
        const start = new Date(a.startsAt);
        const end = new Date(+start + (Number(a.durationMin) || 15) * 60000);
        const doctor = state.doctors.find(d => d.id === a.doctorId);
        const summary = a.patientName + (doctor ? " - " + doctor.name : "");
        if (current && summary === current.summary && +start === Date.parse(current.start?.dateTime) && +end === Date.parse(current.end?.dateTime)) continue;
        const body = { summary, start: { dateTime: start.toISOString() }, end: { dateTime: end.toISOString() }, visibility: "private",
          extendedProperties: { private: { clinicvaani: link.key, appointment: a.id } } };
        if (current) await google(link.id, "/events/" + encodeURIComponent(current.id), "PATCH", body);
        else await google(link.id, "/events", "POST", body);
      }
      for (const event of remote.values()) await google(link.id, "/events/" + encodeURIComponent(event.id), "DELETE");
      lastSync = new Date().toISOString();
      error = "";
    } catch (e) { error = e.message; }
    finally { running = false; }
  }
  return { status, connect, disconnect, sync };
}


