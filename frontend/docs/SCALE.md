# Scaling past one clinic

What the current design can carry, what breaks first, and what we would change.
Design only: none of the migration below is built, and the sections say plainly
which is which.

## What exists today

One Node process per clinic. Every route reads and writes an in-memory copy of
the clinic's data; the store persists it to Google Sheets or a JSON file
afterwards. The double-booking guard works because the check and the write
happen with no `await` between them, so Node cannot interleave two bookings.

That design is why the voice agent, the dashboard and the WhatsApp replies can
never disagree, and it is also the ceiling. Three things cap it:

| Cap | Why |
| --- | --- |
| One process | The booking guard is an in-process invariant. Two replicas would each hold it and still double-book against each other. |
| Google Sheets | No transactions, a per-cell limit of about 50,000 characters, and API quotas measured in requests per minute per project. |
| One clinic per deployment | There is no tenant column anywhere. Isolation is the process boundary. |

## What breaks first, in order

1. **Concurrent bookings across replicas.** The moment anyone scales the API to
   two instances for availability, the guard silently stops guarding. This is
   the one that has to be fixed before any other scaling work.
2. **Sheets write quota.** A busy clinic writing appointments, calls, care
   tasks and audit rows will meet the per-minute quota well before it meets any
   CPU limit. The store already queues and retries, which converts a quota
   breach into lag rather than data loss, but lag during a call is a patient
   hearing silence.
3. **Transcripts against the cell limit.** A long call does not fit in one
   cell. Retention helps, size does not.
4. **Memory.** Every clinic record is resident. Years of call history in one
   process eventually is the problem rather than any of the above.

## The migration, when it is needed

### Step 1 — Postgres behind the booking guard

The smallest change that removes the hardest cap. Appointments move to a table
and the guard becomes a transaction rather than a property of the event loop:

```sql
BEGIN;
-- Serialise everyone trying to book this doctor at this time.
SELECT 1 FROM doctors WHERE id = $doctor FOR UPDATE;

SELECT 1 FROM appointments
 WHERE doctor_id = $doctor
   AND status <> 'cancelled'
   AND tstzrange(starts_at, starts_at + duration) && tstzrange($start, $start + $duration);
-- a row here is the 409

INSERT INTO appointments (...) VALUES (...);
COMMIT;
```

Better still, let the database hold the invariant rather than the query:

```sql
ALTER TABLE appointments ADD CONSTRAINT no_overlap
  EXCLUDE USING gist (
    doctor_id WITH =,
    tstzrange(starts_at, starts_at + duration) WITH &&
  ) WHERE (status <> 'cancelled');
```

An exclusion constraint cannot be bypassed by a code path that forgets to
check, which is the failure mode a growing codebase actually has. The 409 then
comes from a constraint violation rather than from a query anyone could skip.

`server/domain.mjs` is the only module that creates or moves an appointment, so
this is one file's worth of change plus the store.

### Step 2 — Sheets becomes a mirror

Clinic staff genuinely like the spreadsheet, and taking it away would cost
adoption. So it stops being the system of record and becomes a read-only
export written on a timer. Edits made in the sheet stop flowing back, which is
the only behaviour patients could notice, and it is worth saying out loud
before a pilot clinic relies on it.

### Step 3 — Tenancy

A `clinic_id` on every table, carried in the auth token, applied by row-level
security rather than by remembering a `WHERE` clause:

```sql
ALTER TABLE appointments ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant ON appointments
  USING (clinic_id = current_setting('app.clinic_id')::uuid);
```

Same reasoning as the exclusion constraint: the isolation should survive a
developer forgetting about it. Bolna's per-clinic agent already carries its own
secret, so the voice path identifies its clinic the same way the dashboard
does.

### Step 4 — Messaging through a queue

Reminders, waitlist offers and queue updates currently go out inline. At
volume they need a durable queue with retry limits, deduplication by
`(patient, template, day)`, and delivery monitoring — a provider outage should
produce one backlog, not thousands of duplicate messages when it recovers.

## What does not need to change

- The React build is already static and can sit behind a CDN.
- The API is dependency-free and starts in well under a second, so instances
  are cheap once the booking guard no longer depends on there being one.
- Rate limits and the lockout are per process. They should move to the shared
  store at the same time as the booking guard, and for the same reason.

## Cost shape

Per clinic, the dominant cost is the call itself — telephony, speech and
tokens — not infrastructure. The dashboard reports the measured figure from
real call lengths; see the cost panel on Overview. Infrastructure per clinic is
a share of one small Postgres and one container, so unit economics improve with
density rather than degrading. That is the argument for tenancy coming after
Postgres rather than before it: until the data is shared, each clinic carries a
whole process.

## Honest summary for the panel

The current design is correct for one clinic and provably so — there is a test
that fires two simultaneous bookings and asserts one wins. It does not scale
horizontally, and we know exactly which line stops it. Steps 1 and 3 are the
real work; the rest follows them.
