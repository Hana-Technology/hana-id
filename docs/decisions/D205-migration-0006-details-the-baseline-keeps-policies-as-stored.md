### D205. Migration 0006 details: the baseline keeps policies as stored; four extra checks
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); built (`apps/api/migrations/0006_dashboard_expand.sql`) · Source: spec §Hot DB
  "Migration 0006"
- Decision: (1) the `migration.baseline` row lists each app's stored `auto_approve_policy` / `auto_approve_pending`
  JSON (and their effective time, the raw-signing values and `suspended_by`) instead of their `policyId`: SQL can't
  compute a `policyId` (SHA-256 of the canonical form), and the JSON is what drift detection (C5) derives it from.
  (2) The insert and org/scope update triggers on `apps` also refuse a `publishable_key` whose prefix isn't the
  scope's environment (the spec names this check only for `app_keys`; it is the "trigger" through which the legacy
  column is still read). (3) A trigger keeps `scopes.environment` fixed. (4) `detail_json` columns must be valid JSON
  and `org_security_contacts.email` lowercase (CHECKs). Also: the migration times are `unixepoch('now') * 1000`, the
  backfilled keys' `created_at` is their app's, the baseline's request id is `migration-0006:<app id>`, and the
  triggers are created after the backfill (which satisfies each).
- Why: each only refuses rows the spec says must never exist (a test/live mix, a changed environment, malformed
  ledger rows); none changes an existing row or answer.
- Rejected: computing ids in the migration through a Worker step (a migration must be plain SQL that runs in order).
- Forward obligation (C3 re-check): the `no_session` waiver (D206) reads the legacy D1 `usage` table, which C4 stops
  writing and C4b's 0007 drops. Before 0007, C4 replaces that check with one that still sees new sessions (a hot-DB
  marker the API writes beside the relay, not a Neon read); written in `docs/batch-c-build-plan.md` C4. Discharged in
  batch C4 by the `session_markers` table (migration 0009, D220), in both waivers: the CLI's
  (`scripts/lib/admin-sql.ts`) and `AdminRpc.ackNotice`'s (`apps/api/src/changes/lifecycle.ts`, batch C5, switched
  when C4 merged after it). No code reads the legacy `usage` table any more.

