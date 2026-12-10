### D223. Identity token counts reach the ledger by an hourly copy, not per mint
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); built (`apps/api/migrations-usage/0002_identity_tokens.sql`,
  `apps/api/src/usage/identity-sync.ts`, the API's hourly cron) · Source: build plan "Conventions" (the ledger counts
  `identity_tokens` per app and day); D172
- Decision: the mint keeps counting in the hot DB (`identity_usage`, unchanged, and the identity signing code is not
  touched); the hourly cron copies the last 7 UTC days, with each app's org and scope, to `usage.identity_tokens
  (app_id, day, org_id, scope_id, tokens)` through `usage.record_identity_tokens(rows jsonb)` (writer only, all or
  nothing, ≤ 1000 rows a call, the larger count kept, org and scope of the first copy kept). A failed copy is logged
  (`identity_usage_sync_failed`) and repaired by the next hour; it never fails the cron run. The Neon file is
  `0002`, so the report and retention functions planned as 0002/0003 (C12, C13) take the next numbers (0004, 0005:
  0003 is the partitions fix below).
- Review fix (2026-11-02, M1): partitions no longer wait for the admin Worker. Neon `0003_writer_partitions.sql` lets
  `usage_writer` execute `usage.ensure_partitions` (the owner's bounded SECURITY DEFINER function: 0..24 months, only
  creates missing months) and creates 12 months ahead; the API's hourly cron calls `ensure_partitions(12)` before the
  identity copy, logging `usage_partitions_failed` and never failing the run.
- Why: per app and day is what reports need; a copy of a monotone count is idempotent and survives a Neon outage of
  up to 6 days with nothing lost, with no change to the mint path (which identity token steps 7/8 are changing).
- Rejected: an `identity_token` event per mint in `usage.events` (a new endpoint value in a CHECK of a partitioned
  table, a Neon write per mint, and a change in the identity signing files).

