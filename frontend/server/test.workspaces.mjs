import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { test } from "node:test";
process.env.SKIP_DOTENV = "1";
process.env.ADMIN_PASSWORD = "local-test-owner";
process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
process.env.STORE = "memory";
const { createApiServer } = await import("./index.mjs");
test("registration, Google verification, onboarding and clinic isolation", async () => {
  const server = createApiServer();
  await server.ready;
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + server.address().port;
  const realFetch = fetch;
  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  globalThis.fetch = (url, options) =>
    String(url).includes("/metadata/x509/securetoken") ? Promise.resolve(Response.json({
      local: publicKey.export({ type: "spki", format: "pem" })
    })) : String(url).includes("googleapis.com/oauth2/v3/certs")
      ? Promise.resolve(
          Response.json({
            keys: [{ ...publicKey.export({ format: "jwk" }), kid: "local" }],
          }),
        )
      : realFetch(url, options);
  const jwt = (aud, extra = {}) => {
    const enc = (x) => Buffer.from(JSON.stringify(x)).toString("base64url");
    const part =
      enc({ alg: "RS256", kid: "local" }) +
      "." +
      enc({
        aud,
        iss: "https://accounts.google.com",
        sub: "12345",
        exp: Date.now() / 1000 + 300,
        ...extra,
      });
    return (
      part +
      "." +
      sign("sha256", Buffer.from(part), privateKey).toString("base64url")
    );
  };
  async function api(path, token, body, method) {
    const r = await realFetch(base + "/api/" + path, {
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
    assert.equal(
      (await api("workspace/google", null, { credential: jwt("wrong-client") }))
        .status,
      401,
    );
    const b = (
      await api("workspace/google", null, {
        credential: jwt(process.env.GOOGLE_CLIENT_ID),
      })
    ).data.token;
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
    const project = "clinicvaani-auth-2026";
    const firebaseClaims = {
      iss: "https://securetoken.google.com/" + project,
      sub: "firebase-user", iat: 100, auth_time: 100,
      firebase: { sign_in_provider: "google.com", identities: { "google.com": ["12345"] } },
    };
    const exchange = aud => api("workspace/firebase", null, {credential: jwt(aud, firebaseClaims)});
    assert.equal((await exchange("another-project")).status, 401);
    const returning = await exchange(project);
    assert.equal(returning.data.configured, true);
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
    assert.equal(
      (
        await api("workspace/google", null, {
          credential: jwt(process.env.GOOGLE_CLIENT_ID),
        })
      ).data.configured,
      true,
    );
  } finally {
    globalThis.fetch = realFetch;
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});
