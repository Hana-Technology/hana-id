### D320. C12's Neon migration is `0006_reports.sql`; C13 takes `0007`; one billing rule in `usage.classified`
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/api/migrations-usage/0006_reports.sql`,
  `apps/api/test-usage/reports.test.ts` · Source: build plan "Conventions" (C12 = 0004, C13 = 0005), taken by the email
  work's `0004_email_counts.sql` and `0005_link_events.sql`
- Decision:
  - The report, ledger, statement and settlement-check functions are **0006**; C13's retention functions take **0007**,
    and C15's Support ID indexes the number after the last merged one. The build plan's conventions line and C13's
    scope line now say so.
  - One rule for what is billed, `usage.classified(org, from, to, as_of)` (internal, granted to no role): every report
    row, every ledger CSV row and every statement goes through it, so a statement and the ledger CSV for the same
    `as_of` can't disagree. `gas_status` is `final` only for an event settled final **for its own `(request_id, at)`**
    whose `near_tx` no other relayed event received by `as_of` carries; `pending` when no settlement row has its request
    id; otherwise `unsettled`. A second event with an existing settlement's request id (a different `at`) is
    `unsettled`, never `pending`, so it can neither be billed nor hold a statement back.
  - The admin role loses the direct `UPDATE` on `near_usd_rates` that 0001 gave it: a fetched rate is an `INSERT … ON
    CONFLICT DO NOTHING`, a replacement goes through `usage.override_rate` (D325), which writes the audit row in the same
    transaction.
- Why: the email work merged first; renumbering merged files is not allowed. A single classification is the only way the
  spec's reconciliation property ("the ledger CSV's `final` gas for the same `as_of` equals the statement's") holds by
  construction.
- Rejected: taking 0004/0005 and renumbering the email files (immutable once merged); computing the billing rule
  separately in the report and the ledger SQL (two rules drift).

