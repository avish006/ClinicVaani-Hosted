import assert from "node:assert/strict";
import demoLogin from "../src/lib/demo-login.json" with { type: "json" };
import { test } from "node:test";
process.env.SKIP_DOTENV = "1";
process.env.ADMIN_PASSWORD = "local-test-owner";
process.env.STORE = "memory";
const { createApiServer } = await import("./index.mjs");
test("manual login, demo sessions, onboarding and clinic isolation", async () => {
  const server = createApiServer();
  await server.ready;
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + server.address().port;
  async function api(path, token, body, method) {
    const r = await fetch(base + "/api/" + path, {
      method: method || (body ? "POST" : "GET"),
      headers: {
        "Content-Type": "application/json",
        ...(token && { Authorization: "Bearer " + token }),
      },
      body: body && JSON.stringify(body),
    });
    return { status: r.status, data: await r.json() };
  }
  try {
    const account = {
      username: "test.account",
      password: "some-test-password",
    };
    const a = (await api("workspace/register", null, account)).data.token;
    assert.ok(a);
    assert.equal((await api("workspace/register", null, account)).status, 409);
    assert.equal(
      (
        await api("workspace/login", null, {
          ...account,
          password: "wrong-password",
        })
      ).status,
      401,
    );
    for (const path of ["workspace/google", "workspace/firebase", "workspace-provider"]) {
      assert.equal((await api(path, null, {}, path === "workspace-provider" ? "PUT" : "POST")).status, 404);
    }
    assert.equal((await api("workspace/config", null)).status, 404);
    const otherAccount = { username: "second.clinic", password: "another-test-password" };
    const b = (await api("workspace/register", null, otherAccount)).data.token;
    assert.ok(b);
    assert.equal((await api("clinic", b)).status, 409);
    const form = {
      clinicName: "North Clinic",
      address: "10 Street",
      phone: "+91 1234567890",
      doctor: "Test Doctor",
      speciality: "General practice",
      start: "09:00",
      end: "17:00",
      days: [1, 2],
      minutes: 20,
    };
    assert.equal((await api("workspace/setup", a, form)).status, 201);
    assert.equal(
      (await api("workspace/setup", b, { ...form, clinicName: "South Clinic" }))
        .status,
      201,
    );
    assert.equal((await api("clinic", a)).data.name, "North Clinic");
    assert.equal((await api("clinic", b)).data.name, "South Clinic");
    const summary = await api("workspace/overview", b, {paths:["/api/clinic", "/api/dashboard/stats", "/api/appointments"]});
    assert.equal(summary.status, 200);
    assert.equal(summary.data["/api/clinic"].data.name, "South Clinic");
    assert.equal(summary.data["/api/dashboard/stats"].data.callsToday, 0);
    assert.deepEqual(summary.data["/api/appointments"].data, []);
    assert.equal((await api("workspace/overview", b, {paths:["/api/auth/status"]})).status, 422);
    const returning = await api("workspace/login", null, otherAccount);
    assert.equal((await api("clinic", returning.data.token)).data.name, "South Clinic");
    const doctor = (await api("doctors", a)).data[0];
    assert.equal(doctor.name, "Test Doctor");
    const list = await api("appointments", a);
    assert.deepEqual(list.data, []);
    const booking = await api("appointments", a, {
      patientName: "Synthetic Test",
      phone: "+910000000000",
      doctorId: doctor.id,
      startsAt: "2030-01-01T04:30:00Z",
      bookedBy: "staff",
    });
    assert.equal(booking.status, 201, JSON.stringify(booking.data));
    assert.equal((await api("appointments", a)).data.length, 1);
    assert.deepEqual((await api("appointments", b)).data, []);
    assert.equal(
      (await api("workspace/login", null, account)).data.configured,
      true,
    );
    assert.equal((await api("workspace/register", null, demoLogin)).status, 409);
    assert.equal((await api("workspace/login", null, {...demoLogin, password: "wrong-password"})).status, 401);
    const first = (await api("workspace/login", null, demoLogin)).data;
    const second = (await api("workspace/login", null, demoLogin)).data;
    assert.equal(first.configured, true);
    assert.ok(first.token && second.token && first.token !== second.token);
    assert.equal((await api("auth/status", first.token)).data.authenticated, true);
    assert.equal((await api("clinic", first.token)).data.name, "Sharma Family Clinic (Demo)");
    const before = (await api("appointments", first.token)).data;
    assert.ok(before.length > 0);
    const demoDoctor = (await api("doctors", first.token)).data[0];
    const created = await api("appointments", first.token, {
      patientName: "Synthetic Demo Visitor", phone: "+910000000000", doctorId: demoDoctor.id,
      startsAt: "2030-01-01T04:30:00Z", bookedBy: "staff",
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    assert.equal((await api("appointments", first.token)).data.length, before.length + 1);
    assert.equal((await api("appointments", second.token)).data.length, before.length);
    assert.equal((await api("appointments", a)).data.length, 1);
    assert.equal((await api("integrations", first.token)).data.bolna.configured, false);
    assert.equal((await api("agent/call", first.token, { phone: "+910000000000" })).status, 403);
    assert.equal((await api("workspace/exports", first.token, {sheetId:"example"}, "PUT")).status, 403);
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});
