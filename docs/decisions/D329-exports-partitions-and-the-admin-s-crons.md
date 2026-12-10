### D329. Exports, partitions and the admin's crons
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/admin/src/statements.ts`
  (`exportLedger`), `ledger-cron.ts`, `crons.ts`, `scripts/gen-wrangler.ts`, `security.ts` · Source: spec "Crons",
  "Ledger CSV", D280, D308
- Decision:
  - **Exports** (`POST /api/exports/:org/:month {asOf?}`) write the ledger CSV to `EXPORTS` at
    `exports/<org>/<YYYY-MM>/<as_of ISO>-<request id>.csv` (under `exports/`, so D308's 30-day rule deletes them), with
    the sha256 and the final gas and NEAR sums in the answer, audited (`ledger.exported`). More than 200 000 rows is
    refused, never truncated. Staff download them with `GET /api/exports/:org/:month/:file`.
  - **Two cron triggers**: the spec's daily 00:30 UTC work (nonce check, rejection check, partitions, rate) runs in the
    15-minute trigger's 00:30 UTC tick, first, before that run's alerts, notices and settlement, all sharing its 40
    calls. A third trigger would put each env at six (API, watchdog, console, admin × 2 + 1) over the free plan's five
    per account.
  - `usage.ensure_partitions(12)` daily (the API's own horizon, so the two keepers agree; the spec's 3 would be a no-op);
    the security screen warns below 2 future partitions.
  - The admin config binds `STATEMENTS` and `EXPORTS` (`files.statementsBucket`, `files.exportsBucket`) and sets
    `RELAYER_ACCOUNT` (a statement names its network from C14's `NEAR_NETWORK`, and issuing refuses without it); settlement and the nonce check skip, logged every run, without `RELAYER_ACCOUNT`.

