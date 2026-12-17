### D1146. EVM sponsor settle: lost only on fresh receipt reads
- Date 2026-12-17 · Status: **accepted** (the Tech Lead, 2026-12-17, through the hana-id-decisions session; their earlier "1 hour" answer is void) · Branch: `fix/cron-budget-followups`
- **Decision.** In the API cron, the EVM reconciler gives a sponsored send up as `lost` (billed at its reservation)
  only on receipt reads made in that same run. It reads every hash of a row in that run, in JSON-RPC batches of 20 (one
  call each from the chain's share of 8), or reads none of them and leaves the row for the next run. A batch whose
  answer is partial or malformed counts as unknown, never as "no receipt"; batches to one read endpoint go at least 1 s
  apart. A row with more hashes than it keeps is never given up on the first 80 alone. The receipt reads no longer carry over
  between runs (hot-DB 0056's `evm_sponsor_polls` is no longer written; leftover rows are pruned). Off until EVM gas
  sponsorship is switched on.
- **Why.** PR 507 carried a row's reads over up to 6 hours, so a `lost` could rest on a "no receipt" that old. An
  hour cap fixed that, but left a row with more than about 24 hashes never given up and holding back every row behind it on its
  chain. Batches let a row of up to 80 hashes be read whole in one run, using at most 4 of the 8 reads.
- **Rejected.** Re-reading one hash a call in the deciding run (up to 80 calls: past the 40-call budget). Capping the
  carried-over reads at an hour (the cap above). A batch of the 3 that dRPC's free plan allows (27 calls for a full
  row; dRPC is only ever a broadcast fallback here).
- Address impact: **none**.

Amends: D1141
