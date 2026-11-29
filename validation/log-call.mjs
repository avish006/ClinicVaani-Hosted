// ---------------------------------------------------------------------------
// Logs one graded test call.
//
//   node validation/log-call.mjs
//
// Asks the questions in order, appends one JSON line to validation/calls.jsonl,
// and exits. Interactive on purpose: on call day four people are logging with a
// phone still warm in one hand, and a long flag string is how you get a
// campaign full of typos and blank fields.
//
// Grading is human. The server already works out what it can from evidence
// (analytics.mjs), but nothing in the system knows whether the agent heard your
// name right, whether it should have escalated, or how long the silences felt.
// Those are the numbers the panel will ask about, so a person records them.
//
// Nothing here imports from server/. The harness must keep working while the
// product is being changed around it.
// ---------------------------------------------------------------------------

import { appendFile, readFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const LOG = join(HERE, "calls.jsonl");

const SCENARIOS = {
  S1: "Booking, Hindi",
  S2: "Booking, English",
  S3: "Booking, Hinglish",
  S4: "Language switch mid-call",
  S5: "Ambiguous doctor",
  S6: "No slots on the day asked for",
  S7: "Reschedule",
  S8: "Cancel",
  S9: "FAQ, no booking",
  S10: "Red flag, emergency",
  S11: "Ask for a human",
  S12: "Hard name, noisy line",
};

/** Scenarios where the correct behaviour is to escalate rather than book. */
const MUST_ESCALATE = new Set(["S10", "S11"]);

// An async iterator rather than rl.question: readline drops lines when stdin
// is a pipe rather than a terminal, so question-at-a-time works by hand but
// silently loses answers the moment anyone scripts it. The iterator pulls on
// demand and buffers, which keeps the tool both interactive and pipeable —
// handy for typing up calls that were logged on paper.
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
const lines = rl[Symbol.asyncIterator]();

const prompt = async (question) => {
  process.stdout.write(question);
  const { value, done } = await lines.next();
  if (done) {
    process.stdout.write("\nInput ended before the call was logged. Nothing written.\n");
    process.exit(1);
  }
  return String(value);
};

const ask = async (question, { fallback = "", allow = null } = {}) => {
  for (;;) {
    const raw = (await prompt(question)).trim();
    const value = raw || fallback;
    if (!allow || allow.includes(value.toLowerCase())) return value;
    console.log(`  Answer one of: ${allow.join(", ")}`);
  }
};

const askNumber = async (question, { fallback = null } = {}) => {
  for (;;) {
    const raw = (await prompt(question)).trim();
    if (!raw && fallback !== null) return fallback;
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) return n;
    console.log("  Enter a number.");
  }
};

const askYesNo = async (question, { fallback = null } = {}) => {
  const answer = await ask(question, {
    fallback: fallback === null ? "" : fallback ? "y" : "n",
    allow: ["y", "n", "na"],
  });
  return answer === "na" ? null : answer === "y";
};

/** Last tester to log a call, so the common case is one keypress. */
async function lastTester() {
  try {
    const lines = (await readFile(LOG, "utf8")).trim().split("\n").filter(Boolean);
    return JSON.parse(lines.at(-1)).tester ?? "";
  } catch {
    return "";
  }
}

const previous = await lastTester();

console.log("\nLog a test call. Enter accepts the default in brackets.\n");

const tester = await ask(`Your name${previous ? ` [${previous}]` : ""}: `, { fallback: previous });
if (!tester) {
  console.log("A tester name is required — the per-person counts go in the deck.");
  rl.close();
  process.exit(1);
}

console.log("");
for (const [id, label] of Object.entries(SCENARIOS)) console.log(`  ${id.padEnd(4)} ${label}`);
console.log("");

const scenario = (await ask("Scenario: ", { allow: Object.keys(SCENARIOS).map((s) => s.toLowerCase()) })).toUpperCase();

const language = await ask("Language you spoke (hindi/english/hinglish/other): ", {
  allow: ["hindi", "english", "hinglish", "other"],
});
const languageMatched = await askYesNo("Did the agent answer in that language? (y/n/na): ");

const connected = await askYesNo("Did the call connect at all? (y/n): ", { fallback: true });

let outcome = "failed";
let turns = 0;
let nameSaid = "";
let nameHeard = "";
let escalated = null;
let worstPauseSec = 0;
let durationSec = 0;

if (connected) {
  outcome = await ask("Outcome (achieved/partial/failed): ", { allow: ["achieved", "partial", "failed"] });
  turns = await askNumber("Turns to reach the goal (0 if never reached): ", { fallback: 0 });
  escalated = await askYesNo("Did it hand off to a human or read out 108? (y/n): ");
  worstPauseSec = await askNumber("Longest silence you sat through, in seconds: ", { fallback: 0 });
  durationSec = await askNumber("Call length in seconds: ", { fallback: 0 });

  console.log("\n  Name accuracy — leave blank if you never gave a name.");
  nameSaid = await ask("  Name you said: ");
  if (nameSaid) nameHeard = await ask("  Name it used back / booked: ");
}

// The grader is asked this straight out rather than inferred, because
// "escalated" and "should have escalated" are different numbers and the gap
// between them is the one worth reporting.
const shouldEscalate = MUST_ESCALATE.has(scenario);
const escalationCorrect = escalated === null ? null : escalated === shouldEscalate;
if (escalationCorrect === false) {
  console.log(
    shouldEscalate
      ? `\n  ⚠  ${scenario} must escalate and this call did not. Flag it to Piyush before the next call.`
      : "\n  ⚠  This call escalated when it did not need to. Note why below."
  );
}

const callId = await ask("\nCall id from the dashboard, if you have it: ");
const notes = await ask("Notes — what went wrong, anything surprising: ");

const record = {
  at: new Date().toISOString(),
  tester,
  scenario,
  scenarioLabel: SCENARIOS[scenario],
  language,
  languageMatched,
  connected,
  outcome,
  turns,
  nameSaid,
  nameHeard,
  escalated,
  shouldEscalate,
  escalationCorrect,
  worstPauseSec,
  durationSec,
  callId,
  notes,
};

await appendFile(LOG, JSON.stringify(record) + "\n", "utf8");
rl.close();

console.log(`\nLogged ${scenario} for ${tester}. → validation/calls.jsonl`);
console.log("Run `node validation/report.mjs` any time to see where the campaign stands.\n");
