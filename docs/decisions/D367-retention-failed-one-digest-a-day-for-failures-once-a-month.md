### D367. `retention_failed`: one digest a day for failures, once a month overdue, the due tick for a skipped run
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/admin/src/retention.ts`
  `runRetentionAlerts`, `sendRetentionSkipped`, `email/ledger-messages.ts` `retentionFailed` · Source: spec "Email"
  (direct `retention_failed`), "Retention" ("a failed or skipped run emails `retention_failed` to the security alias and
  shows as a warning until a run succeeds")
- Decision:
  - **Failed**: the failed runs not yet emailed, as one digest to the alias, **at most one a day** (a failing step
    retried hourly would otherwise send 24); a failure whose month has since completed is marked without an email. Each
    run's `alerted_at` is set once the provider accepted the send (retried every 15 minutes otherwise).
  - **Overdue** (a skipped month): no `ok` run a day after the 1st 01:00 UTC, once a month (`ops.state`
    `retention.overdue_alerted`): runs that keep ending `partial`, or none at all.
  - **Skipped** (no ledger at the due tick): nothing can be recorded, so the email goes from the due tick only (the 1st,
    [01:00, 01:15) UTC), with the provider's idempotency key per month.
  - The screen warns while the last run failed or the month has no complete run an hour after it was due.
- Why: the spec's "failed or skipped" without an hourly email storm.

