// ---------------------------------------------------------------------------
// Measures GET /api/slots against the 300 ms budget in docs/BACKEND.md.
//
//   node validation/latency.mjs --url http://localhost:8787 --password secret
//   node validation/latency.mjs --url https://api.example.com --bolna-secret s
//
// This endpoint runs while a patient is on the line, so its tail latency is
// the number that matters, not its average. A p50 of 40 ms with a p95 of two
// seconds is a receptionist who occasionally goes quiet mid-sentence.
//
// Read-only. It calls GET /api/doctors and GET /api/slots and nothing else, so
// it is safe to point at a live clinic. It never books, moves or cancels.
//
// Exits non-zero when p95 misses the budget, so it can gate CI later.
// ---------------------------------------------------------------------------

const BUDGET_MS = 300;

const args = new Map();
for (let i = 2; i < process.argv.length; i += 2) {
  args.set(process.argv[i].replace(/^--/, ""), process.argv[i + 1]);
}

const base = (args.get("url") ?? process.env.API_URL ?? "http://localhost:8787").replace(/\/+$/, "");
const password = args.get("password") ?? process.env.ADMIN_PASSWORD ?? "";
const bolnaSecret = args.get("bolna-secret") ?? process.env.BOLNA_SECRET ?? "";
const samples = Number(args.get("samples") ?? 200);
const concurrency = Number(args.get("concurrency") ?? 10);

/** Bolna's secret is a bearer token on the same routes, so either will do. */
async function authHeaders() {
  if (bolnaSecret) return { Authorization: `Bearer ${bolnaSecret}` };
  if (!password) return {};
  const res = await fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password }),
  });
  if (!res.ok) throw new Error(`Login failed (${res.status}). Check --password.`);
  const { token } = await res.json();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

const percentile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];

function summarise(label, times) {
  const sorted = [...times].sort((a, b) => a - b);
  const round = (n) => Math.round(n * 10) / 10;
  return {
    label,
    n: sorted.length,
    p50: round(percentile(sorted, 50)),
    p90: round(percentile(sorted, 90)),
    p95: round(percentile(sorted, 95)),
    p99: round(percentile(sorted, 99)),
    max: round(sorted.at(-1)),
    mean: round(sorted.reduce((s, t) => s + t, 0) / sorted.length),
  };
}

async function timed(url, headers) {
  const started = performance.now();
  const res = await fetch(url, { headers });
  await res.arrayBuffer();
  const ms = performance.now() - started;
  if (!res.ok) throw new Error(`${url} returned ${res.status}`);
  return ms;
}

const headers = await authHeaders();

const doctorsRes = await fetch(`${base}/api/doctors`, { headers });
if (!doctorsRes.ok) {
  console.error(
    doctorsRes.status === 401
      ? "Unauthorized. Pass --password (ADMIN_PASSWORD) or --bolna-secret (BOLNA_SECRET)."
      : `GET /api/doctors returned ${doctorsRes.status}.`
  );
  process.exit(1);
}
const doctors = await doctorsRes.json();
if (!doctors.length) {
  console.error("No doctors configured — nothing to measure.");
  process.exit(1);
}

const doctor = args.get("doctor") ? doctors.find((d) => d.id === args.get("doctor")) ?? doctors[0] : doctors[0];
const target = `${base}/api/slots?doctorId=${encodeURIComponent(doctor.id)}&date=today`;

console.log(`\nGET /api/slots  ·  ${base}`);
console.log(`doctor: ${doctor.name} (${doctor.id})  ·  budget: ${BUDGET_MS} ms p95\n`);

// A cold Node process and a sleeping free-tier host both inflate the first few
// requests. Warm up, then report; the cold start is measured separately below.
const coldStart = await timed(target, headers);
for (let i = 0; i < 10; i++) await timed(target, headers);

const sequential = [];
for (let i = 0; i < samples; i++) sequential.push(await timed(target, headers));

const concurrent = [];
const batches = Math.ceil(samples / concurrency);
for (let b = 0; b < batches; b++) {
  const batch = await Promise.all(Array.from({ length: concurrency }, () => timed(target, headers)));
  concurrent.push(...batch);
}

const rows = [
  summarise("sequential", sequential),
  summarise(`concurrent x${concurrency}`, concurrent),
];

const pad = (s, n) => String(s).padEnd(n);
console.log(`${pad("", 18)}${pad("n", 6)}${pad("p50", 9)}${pad("p90", 9)}${pad("p95", 9)}${pad("p99", 9)}${pad("max", 9)}mean`);
for (const r of rows) {
  console.log(
    `${pad(r.label, 18)}${pad(r.n, 6)}${pad(r.p50, 9)}${pad(r.p90, 9)}${pad(r.p95, 9)}${pad(r.p99, 9)}${pad(r.max, 9)}${r.mean}`
  );
}

console.log(`\nfirst request (cold): ${Math.round(coldStart)} ms`);
if (coldStart > 2000) {
  console.log("  ⚠  A cold first request this slow means the host sleeps when idle.");
  console.log("     The panel's first call would time out. Move off the free tier before the demo.");
}

const worst = Math.max(...rows.map((r) => r.p95));
const met = worst <= BUDGET_MS;
console.log(`\n${met ? "PASS" : "FAIL"}  p95 ${worst} ms vs ${BUDGET_MS} ms budget\n`);

if (!met) {
  console.log("Report the real number. A missed budget we measured is worth more to the");
  console.log("panel than a met budget we assumed.\n");
}

process.exit(met ? 0 : 1);
