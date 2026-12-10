### D360. The monthly retention job rides the 15-minute trigger until a run of the month completes; at most 12 calls
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/admin/src/retention.ts`,
  `retention-store.ts`, `ledger-cron.ts`; `apps/admin/test-ops/retention.test.ts` · Source: spec "Crons" (admin,
  monthly, the 1st 01:00 UTC), "Retention" ("Monthly purge job"), D90, D280, D329
- Decision:
  - **No trigger of its own**: as C12's daily work (D329), the job runs inside the `*/15` trigger, so the admin Worker
    keeps two triggers and the account stays at five (the free plan's limit). It is **due** from the 1st, 01:00 UTC,
    **until a run of that month ends `ok`**: a run that runs out of its calls ends `partial` and the next 15-minute run
    continues it; a `failed` run is retried an hour after it finished; a run still `running` after 30 minutes was killed
    (a deploy, a limit) and is closed as `failed` (`abandoned`). So a missed tick, a Neon outage or a backlog never skips
    a month: the job is state-driven (`ops.retention_runs`), not tick-driven.
  - **One run at a time**: a unique partial index on `ops.retention_runs (true) WHERE status = 'running'`; a second
    start is refused by the database, not by a check in the Worker (Hyperdrive pools in transaction mode, so a session
    advisory lock can't be used).
  - **Order and budget**: after the daily work and before the alerts (its `retention_failed` goes out in the same run).
    The Neon steps (`strip_uids` up to 20 calls of 10 000 rows, `drop_expired_partitions`, `ops.purge_expired`,
    `retention_due`) use the run's connection and no outbound call. **Every RPC** (`deletedApps`, `purgeDirectory`, both
    `purgeAudit`) **takes one call of the run's 40** (D280), at most 12 a run, so the job never starves settlement and the
    run stays under the free plan's 50 subrequests whatever the RPCs answer. (C12's own RPC reads, `relayerKeys` and the
    statement notices' two per statement, are not charged to the budget; see the note in the final report.) *Fixed by
    D380: they are, as is the ledger connection; the job's RPCs go through the metered bindings.*
  - Each step runs on its own; a failing one is recorded as the step and a code (an RpcCode, `pg_<SQLSTATE>` or a class
    name: never a message, which could echo data) and the others still run. The run's `rows` hold counts per table and
    the calls used.
  - The retention RPCs (`AdminRpc.purgeAudit` / `deletedApps` / `purgeDirectory`, `StaffRpc.purgeAudit`) take a
    **`system` actor only**: staff never purge by hand, and the BFF can't call them (it sends a `hana` actor). Each
    clamps the caller's `before` to its own period in SQL, so even a compromised admin Worker can't purge younger rows
    than D90 allows.
- Why: the spec's job, under the trigger limit and the call budget, without a way to lose a month.
- Rejected: a third cron trigger (six per account, over the limit); running the job in the 5-minute trigger (it has no
  ledger connection of its own and its budget belongs to the blocking notices); exactly one attempt at 01:00 (a failure
  or an outage would skip a month).


Superseded by: `apps/admin/src/mail.ts`, `cron.ts`, `ledger-cron.ts`: Every outbound call counts: the connection, every RPC (at most 30), every email, NEAR read and rate fetch; a unit of work starts only when it fits (D380) (was: The admin crons' budget counts emails and NEAR reads only, with room for the RPCs (D280); C12's `relayerKeys` and statement-notice reads uncharged (D360's note))
