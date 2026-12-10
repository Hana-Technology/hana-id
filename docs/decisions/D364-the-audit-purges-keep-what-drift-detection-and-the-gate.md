### D364. The audit purges keep what drift detection and the gate still read
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/api/src/changes/retention.ts`
  `purgeAudit` (with `changes/drift.ts` `DRIFT_LEDGER_KINDS`), `apps/console/src/retention.ts`;
  `apps/api/test/rpc-retention.test.ts`, `apps/console/test/retention.test.ts` · Source: spec "Retention" (`audit_log`,
  `app_changes`, `guarded_changes`, `owner_grants`: 5 years, the triggers' constant), "Drift detection"
- Decision:
  - **`app_changes`** rows older than 60 months go, in batches, **except** for a live app that has a 0006
    `migration.baseline`: its baseline and every row that ends a baseline value (`origin.removed`, `origin.proposed`,
    `policy.removed`, `policy.activated`, `policy.pending_dropped`, `raw_sign.off`, or a CLI write whose `parts` name
    one). Drift detection reads exactly those (D228's rule); deleting the baseline of an origin still in force would
    raise a false `drift` event, and deleting a row that ended a value would let the baseline explain it again. Rows of
    a deleted app all go (drift skips deleted apps).
  - **`guarded_changes`**: only closed ones (`cancelled`, `ended`) closed more than 60 months ago that no origin row
    names, and every change of an app deleted more than 60 months ago. Open changes of a live app stay (the gate and
    drift explain what is in force with them).
  - **`audit_log`**: rows older than 60 months. **`owner_grants`**: grants applied or cancelled more than 60 months ago;
    an open grant stays.
  - The cutoff is `min(before, unixepoch('now', '-60 months') * 1000)`, the triggers' own clock, so a purge never trips
    `app_changes_no_early_delete` / `audit_log_no_early_delete`.
- Why: retention must not turn into a false security alert or weaken the drift check.
- Accepted: a legacy app's baseline-related rows (which may carry a partner member's `actor_sub`) outlive 5 years while
  the app lives.

