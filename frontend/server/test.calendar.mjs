import assert from "node:assert/strict";
import { test } from "node:test";
import { createCalendarSync } from "./calendar.mjs";
import { db } from "./state.mjs";

test("calendar mirrors bookings, retries failed writes, reconnects and removes cancellations", async () => {
  let events = [];
  let role = "reader";
  let failNext = false;
  const request = async (url, { method, body }) => {
    if (url.includes("maxResults=1")) return Response.json({ accessRole: role });
    if (method === "GET") return Response.json({ items: events });
    if (failNext) { failNext = false; return new Response(null, { status: 503 }); }
    if (method === "POST") events.push({ ...JSON.parse(body), id: "event1" });
    if (method === "PATCH") Object.assign(events[0], JSON.parse(body));
    if (method === "DELETE") { events = []; return new Response(null, { status: 204 }); }
    return Response.json({});
  };
  const calendar = createCalendarSync({ token: async () => "test", request });
  await assert.rejects(calendar.connect("clinic"), /permission/);
  role = "writer";
  await calendar.connect("clinic");
  db.appointments = [{ id: "a", patientName: "Test", startsAt: "2099-01-01T10:00:00Z", durationMin: 20 }];
  failNext = true;
  await calendar.sync();
  assert.match(calendar.status().error, /503/);
  await calendar.sync();
  assert.equal(events.length, 1);
  assert.equal(events[0].end.dateTime, "2099-01-01T10:20:00.000Z");
  calendar.disconnect();
  await calendar.connect("clinic");
  db.appointments[0].startsAt = "2099-01-01T12:00:00Z";
  await calendar.sync();
  assert.equal(events.length, 1);
  assert.equal(events[0].start.dateTime, "2099-01-01T12:00:00.000Z");
  db.appointments[0].status = "cancelled";
  await calendar.sync();
  assert.equal(events.length, 0);
});
