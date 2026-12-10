### D324. Reports and the statement CSV: link relays and identity tokens added; exact decimals; what is billed
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `0006_reports.sql` (`usage.org_report`),
  `packages/console-core/src/reports.ts`, `apps/admin/src/statement.ts` · Source: spec "Reports", "CSV"
- Decision:
  - Two count columns the spec's list predates: `link_actions` (ok `link`, `link_cancel`, `link_unlink` events, email
    login batch 6; their gas was already in `tgas`) and `identity_tokens` (`usage.identity_tokens`, D223), after
    `owner_actions` in the CSV and as optional `linkActions` / `identityTokens` in `UsageRow`. `UsageRow` also gains
    the optional `relayedRejectedBurntYocto`, `relayedRejectedUsdMicros` and `afterStatement` (late events, the admin's
    "after statement").
  - Decimals are exact: Tgas = gas / 10^12, NEAR = yocto / 10^24, USD = micro-dollars / 10^6, trailing zeros dropped
    (`0` for zero). USD per day is `(yocto × usd_micros × 2 + 10^24) div (2 × 10^24)` (round half up, integers only: a
    numeric division could round the quotient before `round` sees it).
  - **Billed** = all settled gas minus the relayed-then-rejected part (D91); error gas (settled timeouts and
    `near_error`) is billed. The statement shows billed, not billed and unsettled lines.
  - An app filter (`appIds`) leaves owner-action rows out (they have no app).
- Why: link relays and identity tokens are usage partners are charged for or asked about; a report that hid them would
  disagree with the ledger CSV's row count.


Superseded by: `packages/console-core/src/reports.ts`: Two more columns appended last, `row_kind` and `home_logins` (D587) (was: D324, batch C spec "CSV": the statement CSV's column list)
