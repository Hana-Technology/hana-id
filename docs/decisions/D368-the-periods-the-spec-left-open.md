### D368. The periods the spec left open
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `0007_retention.sql` (`ops.purge_expired`,
  `drop_expired_partitions`, `retention_due`, `ops.erasures`) · Source: spec "Retention" (`ops.*`: "current;
  nonce_checks 400 days")
- Decision: `ops.rejection_alerts` 400 days (as `nonce_checks`); `ops.scope_watch` rows notified 400 days ago (a
  pending one never); `ops.retention_runs` and `ops.erasures` 60 months (audit), `ops.erasures` append-only by a trigger
  that holds for the owner too; `usage.identity_tokens`, `usage.email_counts`, `ops.settlement_alerts` and
  `ops.settlement_tries` with the 7-year months (usage records of the settled months); `ops.statement_notices` stay
  with the statements. Statements, rates and rate overrides past 7 years are **counted** (`usage.retention_due`, the
  screen's "Waiting for a person") and deleted by hand after review (`docs/operations.md` "Retention").
  `drop_expired_partitions` runs with `lock_timeout = 5s`: a detach waiting behind a long report fails and is retried
  rather than queue the writer's inserts behind it.
- Why: every table gets a period; none longer than its purpose.

