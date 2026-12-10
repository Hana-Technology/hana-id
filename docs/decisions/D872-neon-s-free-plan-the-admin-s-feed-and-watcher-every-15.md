### D872. Neon's free plan: the admin's feed and watcher every 15 minutes on testnet, and an estimate of the month's compute
- Date 2026-11-19 · Status: the direction **confirmed by the user 2026-11-19** (notices stay every 5 minutes; the feed
  and the watcher less often, in the same minute as the 15-minute ledger run; the looser interval only on
  testnet/staging, as a manifest setting whose default keeps 5 minutes; a "Neon compute this month" line with an alert
  at 70%); the details decided while building, to confirm · Built (branch `fix/neon-compute-wakeups`, from `next`, not
  merged, not deployed): `packages/env/src/dashboard.ts` (`admin.opsEveryMinutes`, `usage.neonPlan`,
  `opsEveryMinutesProblem`, `neonPlanVar`), `envs/sandbox-dev.json` (15; 100 and 0.25), both Workers' `gen`
  (`OPS_EVERY_MINUTES`, `NEON_PLAN`), `apps/admin/src/neon.ts`, `cron.ts`, `ledger-cron.ts`, `index.ts`, `status.ts`,
  the staff routes' connections, `apps/api/src/usage/neon-compute.ts`, `AdminRpc.neonWake`, `systemStatus`'s `neon`,
  `packages/console-core/src/neon-compute.ts`, migration 0023 (edited in place, see 6), the playbook
  `neon-compute-high` · Extends D417 (free tiers) · Amends D280/D380 (a call set aside per run with `usage.neonPlan`)
  and D425 (the status page reads the ledger's state from the crons' report).
- Context: Neon emailed that sandbox-dev's project had used 80% of the free plan's 100 compute-hours on about day 18
  (about 4.4 a day). The free plan's 0.25 CU compute suspends after 5 idle minutes; the admin's 5-minute cron opened the
  ledger every run (the feed's and the watcher's state is in `ops`), so it almost never suspended. At 100% Neon
  suspends the compute until its next period and connections fail.
- Decision:
  1. **The blocking notices stay every 5 minutes**; they make no Neon call (`runNotices` reads and acks over
     `AdminRpc`/`StaffRpc`, which read D1 only). **The feed and the watcher** run in the 5-minute trigger's run at
     `:00`, `:15`, `:30` and `:45` only, when `admin.opsEveryMinutes` is 15: the same minute as the 15-minute ledger
     run and, at `:00`, the API's hourly ledger work (Cloudflare fires triggers on UTC minutes; the run reads its
     trigger's `scheduledTime`). The other runs never touch `USAGE_DB` and set aside no call for it. Both triggers are
     kept, each its own invocation and budget of 40: one invocation can't hold both (the 15-minute worst case already
     takes all 40, and settlement takes what is left by design).
  2. **A manifest setting, testnet only.** `admin.opsEveryMinutes`: 5 (default; absent) or 15. 15 is refused outright
     on any network but testnet, with no acknowledgement field: the stricter option, because a production network gets
     5-minute monitoring whatever its Neon plan and changing that is its own decision (a testnet staging env may use
     it, as the Tech Lead said). Today the schema admits testnet only, so the rule is the guard for when it doesn't.
     sandbox-dev sets 15. The generated admin config gains `OPS_EVERY_MINUTES: "15"` only off the default.
  3. **An estimate, not Neon's figure.** `usage.neonPlan` (`{computeHoursPerMonth, computeUnits}`; sandbox-dev 100 and
     0.25) gives both Workers `NEON_PLAN`. Every ledger connection is noted in the API's D1 as awake from its opening to
     5 minutes after it closed, overlapping windows counted once, one row per UTC month (`neon_compute`); the admin's
     through `AdminRpc.neonWake` (one RPC, set aside with the run's connection call), the API's own directly
     (`withNeonWake` around every ledger call, held by a source test). compute-hours = awake hours × CU. Neon's period
     is taken to be the calendar month in UTC. Neon's exact figure needs its API and a key: not configured, a decision
     (a standing secret), so not built.
  4. **The tile and the alert.** System status's "Neon compute this month": "About N of 100 compute-hours used this
     month (estimate)", amber from 70%, red from 90%; one `neon_compute_high` security event at 70% and one at 90% each
     month (fixed ids per month and threshold), emailed by the feed, with the playbook in plain words.
  5. **Nothing wakes Neon to render a tile.** With `usage.neonPlan` the status page opens no ledger connection: each
     admin cron run hands the API its record (`cron.last_run`, `ledger_cron.last_run`) and the 15-minute run the
     ledger's health (reachable, partitions ahead, settlement backlog: two queries on its open connection), kept in D1
     (`neon_admin_runs`) and answered by `systemStatus`. The partner console has no Neon-backed tile (its Usage and
     Statements pages read on open, which is a wake-up the estimate counts).
  6. **Migration 0023 edited in place**: `neon_compute`, `neon_admin_runs` and the `neon_compute_high` kind in
     `security_events`' CHECK. 0022 and 0023 are applied nowhere yet and were edited in place before; no new migration
     that would need applying before the freeze ends.
  7. **Interim, by hand (done 2026-11-19 at the Tech Lead's request).** The deployed sandbox-dev admin Worker's triggers
     changed to `*/30` + `*/15` (`wrangler triggers deploy`, triggers only; code 9d09e6b2 of 2026-11-13). The Worker's
     dispatch runs every trigger other than `*/15 * * * *` as the five-minute job (by exclusion), so notices, the feed
     and the watcher run every 30 minutes there, and **the `*/15` trigger must never be edited by hand**: changed, it
     would run as the five-minute job and the ledger work would stop. The next normal admin deploy restores both.
- Estimates (assumed, to be checked in Neon's console): the crons alone, four wake-ups an hour of about 5 minutes and
  10 to 30 seconds each, are about 2.1 to 2.2 compute-hours a day (about 62 to 68 in a 30-day month); each login outside
  a cron's window adds up to 5 minutes, about 3 on average (about 0.013 compute-hours). Measured before: about 4.4 a
  day; an always-awake compute would be 6, so it did suspend at times.
- Not built (described in `docs/operations.md`): batching usage events through D1 into the 15-minute run (a
  billing-pipeline change); Neon's API for the exact figure.
- Rejected: one invocation for the ledger work, the feed and the watcher (the budget, 1); an acknowledgement field for a
  production 15 (2); a new D1 migration (6); polling Neon's API without a decision (3).
- **Amended after review (2026-11-19), to confirm:**
  8. **Catch-up.** At 15, each off-quarter 5-minute run reads the last `cron.last_run` the API was handed
     (`AdminRpc.neonAdminRun`: one call, D1, no Neon). If the quarter hour's run didn't report, or reported a failed
     feed or watcher and nothing has caught up since, this run does them: at most one extra wake-up a quarter, a healthy
     run never repeated, none when the API can't be read. So 15 now needs `usage.neonPlan` (the manifest refuses it
     without), and the trigger time is rounded to the nearest 5 minutes before the quarter-hour test.
  9. **The real delay.** A security event is emailed within one interval plus a backlog's runs; the watcher reads 15
     scopes a run, so a scope's change is seen within ceil(scopes / 15) intervals. Whether a cancel is still possible
     after the email depends on the env's delays: yes with production-length ones; on sandbox-dev (60-second
     `changeDelayMs`, `appChangeDelayMs`, `ownerGrantDelayMs`) the email can come after the change took effect, as it
     already could at 5 minutes (`docs/security.md`).
  10. **The month counting began.** `neon_compute.first_at` (0023, still editable). A start within 48 hours of the 1st
      counts the month as whole, the hours before added as fully awake (at most 12 compute-hours at 0.25 CU, so the
      figure errs high; in the alerts too), the tile's detail adding "(counting began on <date>; the hours before are
      assumed awake)": so a deploy on the reset day isn't amber all month. A later start: the tile says "Counted since
      <date>: about N compute-hours since then. Neon's own figure for the month is higher: check Neon's console." in
      amber, with no projection and no share of the allowance; that month's alerts know only what was counted (the
      playbook says so).
  11. **Smaller points.** A wake-up report must start within an hour of the API's clock; a late report reaching into
      the open window moves its start back, one entirely before it adds its own length (both err high). A console
      report's note goes after its answer (`waitUntil`). A staff page's clock is read before its connection opens.
      With Neon down, the 15-minute tile says the run happened but couldn't reach the database. The runbook's D1
      arithmetic counts the one write per usage event this adds; the compute's autoscaling should be 0.25 to 0.25 (else
      the estimate is a floor).
  12. **The first deploy waits for Neon's reset: confirmed by the user 2026-11-19** (their answer "A"): the first deploy
      of `next` happens on or after the day Neon's monthly allowance resets (expected 2026-12-01, to confirm in Neon's
      console), not in the last days of November, and ledger migrations 0009 and 0010 are not applied ahead of time
      (that option stays documented as the fallback not chosen: once applied the files are frozen). The NEAR relay
      limits' put-back of 2026-11-26 (D793) needs no Neon: an API-only deploy with the four `near.relay` values, from
      the commit the API runs then, not from `next`; to plan with the user (`docs/go-live-after-freeze.md` 5.3).
      Replaced 2026-11-23 (D793's note): the put-back rides with the December deploy of `next` (go-live 1.1a).


Amends: D280, D380, D425
