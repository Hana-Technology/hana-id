### D280. The 5-minute cron's order and its budget of outbound calls
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/admin/src/cron.ts`, `mail.ts`
  `RUN_BUDGET` · Source: spec §Crons
- Decision: one cron (`*/5 * * * *`) runs the blocking notices (changes, then members), then the feed (security
  events, app changes, console audit), then the watcher, each step on its own. They share a budget of **40 outbound
  calls** per run (each email and each `get_scope`; *amended by D380: every RPC and the ops connection count too, at
  most 30 RPCs*); a notice whose recipients don't fit in what's left waits whole
  for the next run, and the feed and the watcher stop and resume from their cursors. The notices need no Neon; without
  `USAGE_DB` (or with Neon down) the feed and the watcher are skipped and logged at error level every run.
- Why: the Workers free plan allows 50 subrequests an invocation and the plan isn't settled (build plan open question
  3); a bounded run never half-sends a notice, and the blocking work comes first.


Superseded by: `apps/admin/src/mail.ts`, `cron.ts`, `ledger-cron.ts`: Every outbound call counts: the connection, every RPC (at most 30), every email, NEAR read and rate fetch; a unit of work starts only when it fits (D380) (was: The admin crons' budget counts emails and NEAR reads only, with room for the RPCs (D280); C12's `relayerKeys` and statement-notice reads uncharged (D360's note))
Superseded by: `apps/admin/src/cron.ts`, `ledger-cron.ts`, `neon.ts`: With `admin.opsEveryMinutes` 15 (testnet only) only the `:00`/`:15`/`:30`/`:45` run opens it; with `usage.neonPlan` each run that opens it sets aside one call for its wake-up report (`neon_mark`) (D872) (was: D280/D380: the admin's 5-minute cron opens the ledger every run for the feed and the watcher; each run's budget shares as listed)
