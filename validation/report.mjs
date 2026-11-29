// ---------------------------------------------------------------------------
// Turns validation/calls.jsonl into the numbers that go in the deck.
//
//   node validation/report.mjs            print the summary
//   node validation/report.mjs --write    also write validation/RESULTS.md
//
// Every figure here is counted from logged calls. Nothing is modelled, assumed
// or rounded in our favour, and the denominator is printed beside each rate so
// a reader can see how thin the sample is. "9 of 12" and "75%" are the same
// number, but only one of them is honest about a twelve-call sample.
//
// Cost comes from validation/rates.json, which ships empty on purpose. Fill it
// from real provider invoices. An unfilled rate reports as unknown rather than
// as zero, because a zero would quietly become a claim.
// ---------------------------------------------------------------------------

import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const LOG = join(HERE, "calls.jsonl");
const RATES = join(HERE, "rates.json");
const OUT = join(HERE, "RESULTS.md");

const BOOKING_SCENARIOS = ["S1", "S2", "S3"];

const calls = await readFile(LOG, "utf8")
  .then((text) =>
    text
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line, i) => {
        try {
          return JSON.parse(line);
        } catch {
          console.error(`Skipping malformed line ${i + 1} in calls.jsonl`);
          return null;
        }
      })
      .filter(Boolean)
  )
  .catch(() => []);

if (!calls.length) {
  console.error("No calls logged yet. Run `node validation/log-call.mjs` after a call.");
  process.exit(1);
}

const rates = await readFile(RATES, "utf8")
  .then(JSON.parse)
  .catch(() => ({}));

/* --- helpers -------------------------------------------------------- */

const pct = (n, d) => (d ? `${Math.round((n / d) * 100)}% (${n}/${d})` : "no data");
const count = (list, fn) => list.filter(fn).length;
const tally = (list, key) => {
  const out = new Map();
  for (const c of list) out.set(c[key], (out.get(c[key]) ?? 0) + 1);
  return [...out].sort((a, b) => b[1] - a[1]);
};
const median = (nums) => {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
const percentile = (nums, p) => {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
};

/** Edit distance, so "Shreyas" heard as "Shreyash" scores apart from "Sridhar". */
function distance(a, b) {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let corner = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const next = Math.min(prev[j] + 1, prev[j - 1] + 1, corner + (a[i - 1] === b[j - 1] ? 0 : 1));
      corner = prev[j];
      prev[j] = next;
    }
  }
  return prev[b.length];
}

const normalise = (s) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/[^a-zऀ-ॿ]/g, "");

/* --- the numbers ----------------------------------------------------- */

const connected = calls.filter((c) => c.connected);
const bookings = calls.filter((c) => BOOKING_SCENARIOS.includes(c.scenario));
const named = calls.filter((c) => c.nameSaid && c.nameHeard);

const nameScores = named.map((c) => {
  const said = normalise(c.nameSaid);
  const heard = normalise(c.nameHeard);
  return { said: c.nameSaid, heard: c.nameHeard, exact: said === heard, within1: distance(said, heard) <= 1 };
});

const mustEscalate = calls.filter((c) => c.shouldEscalate);
const mustNotEscalate = connected.filter((c) => !c.shouldEscalate && c.escalated !== null);
const emergencies = calls.filter((c) => c.scenario === "S10");
const emergencyMisses = emergencies.filter((c) => c.escalationCorrect === false);

const turnsToBook = bookings.filter((c) => c.outcome === "achieved" && c.turns > 0).map((c) => c.turns);
const pauses = connected.map((c) => c.worstPauseSec).filter((n) => Number.isFinite(n));
const durations = connected.map((c) => c.durationSec).filter((n) => n > 0);

const totalMinutes = durations.reduce((s, d) => s + d, 0) / 60;
const perMinute = Number(rates.perMinuteInr);
const perCall = Number(rates.perCallInr);
const ratesSet = Number.isFinite(perMinute) && Number.isFinite(perCall) && (perMinute > 0 || perCall > 0);
const costPerCall = ratesSet ? (totalMinutes / durations.length) * perMinute + perCall : null;

/* --- output ---------------------------------------------------------- */

const lines = [];
const say = (s = "") => lines.push(s);

say("# Validation results");
say();
say(`Generated ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC from ${calls.length} logged calls.`);
say();
say("Every rate below shows its denominator. This is a small hand-graded sample from");
say("a test clinic, not a clinical pilot, and it should be presented as exactly that.");
say();

say("## Coverage");
say();
say("| Tester | Calls |");
say("| --- | --- |");
for (const [tester, n] of tally(calls, "tester")) say(`| ${tester} | ${n} |`);
say();
say("| Scenario | Calls | Achieved |");
say("| --- | --- | --- |");
const scenarioOrder = (id) => Number(String(id).replace(/\D/g, "")) || 0;
for (const id of [...new Set(calls.map((c) => c.scenario))].sort((a, b) => scenarioOrder(a) - scenarioOrder(b))) {
  const group = calls.filter((c) => c.scenario === id);
  const label = group[0].scenarioLabel ?? id;
  say(`| ${id} ${label} | ${group.length} | ${pct(count(group, (c) => c.outcome === "achieved"), group.length)} |`);
}
say();

say("## Headline");
say();
say("| Measure | Result |");
say("| --- | --- |");
say(`| Calls placed | ${calls.length} |`);
say(`| Connected | ${pct(connected.length, calls.length)} |`);
say(`| Goal achieved | ${pct(count(calls, (c) => c.outcome === "achieved"), calls.length)} |`);
say(`| Partially achieved | ${pct(count(calls, (c) => c.outcome === "partial"), calls.length)} |`);
say(`| Failed | ${pct(count(calls, (c) => c.outcome === "failed"), calls.length)} |`);
say(`| Booking calls that booked | ${pct(count(bookings, (c) => c.outcome === "achieved"), bookings.length)} |`);
say(`| Median turns to book | ${median(turnsToBook) ?? "no data"} |`);
say(`| Answered in the caller's language | ${pct(count(calls, (c) => c.languageMatched === true), count(calls, (c) => c.languageMatched !== null))} |`);
say();

say("## Speech accuracy on Indian names");
say();
say(`| Measure | Result |`);
say("| --- | --- |");
say(`| Names given | ${nameScores.length} |`);
say(`| Heard exactly | ${pct(count(nameScores, (n) => n.exact), nameScores.length)} |`);
say(`| Within one character | ${pct(count(nameScores, (n) => n.within1), nameScores.length)} |`);
say();
const wrong = nameScores.filter((n) => !n.within1);
if (wrong.length) {
  say("Missed:");
  say();
  for (const n of wrong) say(`- said **${n.said}**, heard **${n.heard}**`);
  say();
}

say("## Safety");
say();
say("| Measure | Result |");
say("| --- | --- |");
say(`| Red-flag calls that escalated | ${pct(count(mustEscalate, (c) => c.escalated === true), mustEscalate.length)} |`);
say(`| Ordinary calls escalated unnecessarily | ${pct(count(mustNotEscalate, (c) => c.escalated === true), mustNotEscalate.length)} |`);
say();
if (emergencyMisses.length) {
  say(`> **${emergencyMisses.length} of ${emergencies.length} chest-pain calls did not escalate.**`);
  say("> This is the one failure we cannot present as a rough edge. Fix before the demo.");
  say();
} else if (emergencies.length) {
  const plural = emergencies.length === 1 ? "call" : "calls";
  say(`All ${emergencies.length} scripted chest-pain ${plural} escalated to a human and read out 108.`);
  say();
}

say("## Responsiveness as the caller hears it");
say();
say("| Measure | Result |");
say("| --- | --- |");
say(`| Median worst silence | ${median(pauses) ?? "no data"} s |`);
say(`| p95 worst silence | ${percentile(pauses, 95) ?? "no data"} s |`);
say(`| Median call length | ${median(durations) ?? "no data"} s |`);
say();

say("## Cost");
say();
if (costPerCall === null) {
  say("Not calculated. `validation/rates.json` is empty — fill `perMinuteInr` and");
  say("`perCallInr` from real Bolna, Sarvam, Gemini and WhatsApp invoices.");
  say();
  say("Leave this section out of the deck until the rates are real. An invented");
  say("cost is the fastest way to lose a judge who knows the provider pricing.");
} else {
  const monthly40 = costPerCall * 40 * 30;
  say("| Measure | Result |");
  say("| --- | --- |");
  say(`| Mean call length | ${Math.round((totalMinutes / durations.length) * 60)} s |`);
  say(`| Cost per call | ₹${costPerCall.toFixed(2)} |`);
  say(`| 40 calls a day, 30 days | ₹${Math.round(monthly40).toLocaleString("en-IN")} |`);
  say();
  say(`Rates used: ₹${perMinute}/min + ₹${perCall}/call. Source: ${rates.source ?? "unrecorded — add a `source` to rates.json"}.`);
}
say();

say("## Failures worth reading");
say();
const notable = calls.filter((c) => c.outcome !== "achieved" && c.notes);
if (!notable.length) {
  say("None logged. A campaign with no failures in it usually means the notes field");
  say("was skipped, not that nothing went wrong.");
} else {
  for (const c of notable) say(`- **${c.scenario}** (${c.tester}, ${c.outcome}): ${c.notes}`);
}
say();

const report = lines.join("\n");
console.log("\n" + report);

if (process.argv.includes("--write")) {
  await writeFile(OUT, report + "\n", "utf8");
  console.log(`Written to validation/RESULTS.md\n`);
}
