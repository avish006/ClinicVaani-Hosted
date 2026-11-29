# Validation harness

Evidence for "testing, validation and results". Nothing in here is product code
— it does not import from `server/`, and the API has no idea it exists. It can
keep running while the product changes underneath it.

Owner: Bhavit.

## Why it exists

The README promises four pilot targets and says plainly that none of them have
been measured. We cannot run a four-week clinic pilot before the deadline, but
we can place real calls to the real agent and count what happens. Thirty
measured calls with an honest success rate are worth more to the panel than
four aspirational percentages.

## Before you start: verified numbers

Bolna's trial only dials numbers verified on the account. Verify all four
testers' phones before the campaign, or half the calls will fail at dial time.
There is no inbound number yet, so every scenario runs as an outbound call —
the agent rings you. That changes nothing about the results.

## Call day

Everyone reads [scenarios.md](scenarios.md) first and runs all twelve, in order.

After each call, immediately:

```sh
node validation/log-call.mjs
```

It asks twelve-odd questions and appends one line to `calls.jsonl`. Log while
the call is fresh — the turn count and the longest silence are the two things
you will get wrong an hour later.

Check where the campaign stands at any point:

```sh
node validation/report.mjs
```

At the end of call day, generate the artifact Kartikey puts in the deck:

```sh
node validation/report.mjs --write      # writes validation/RESULTS.md
```

`calls.jsonl` is committed. It is the raw evidence, and a panel that asks to see
it should be able to.

## Latency

```sh
node validation/latency.mjs --url https://your-api --password "$ADMIN_PASSWORD"
```

Measures `GET /api/slots` — the call the agent makes while the patient is on the
line — sequentially and under concurrency, and checks p95 against the 300 ms
budget in `docs/BACKEND.md`. Read-only; safe against a live clinic.

Exits non-zero when the budget is missed, so it can gate CI later.

It also reports the cold first request separately. If that figure is in the
seconds, the host sleeps when idle, and the panel's first call to our number
will time out. That is a demo-killer, not a performance note — tell Piyush.

## Cost

`rates.json` ships empty. Fill `perMinuteInr` and `perCallInr` from real
provider invoices and record where they came from in `source`. Until then the
report prints "not calculated" rather than zero, so a placeholder cannot quietly
become a claim in the deck.

## Reading the output

Every rate prints its denominator: `75% (9/12)`. Keep it that way in the deck.
A reviewer who sees a bare "75%" on a twelve-call sample will assume we are
hiding the sample size, and they will be right to.

The report deliberately surfaces failures in their own section. Do not trim
them. A campaign with no failures in it reads as fabricated, and the failures
are what the mentors between 1–4 Dec can actually help us fix.

## The one hard stop

Scenario S10 is the scripted chest-pain call. If the agent ever fails to
escalate it, stop the campaign and tell Piyush before placing another call. The
report calls this out separately from everything else, because it is the only
result on the page that is not a rough edge.
