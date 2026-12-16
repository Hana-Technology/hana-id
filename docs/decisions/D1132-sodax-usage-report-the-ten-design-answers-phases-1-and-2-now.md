### D1132. Sodax usage report: the ten design answers; phases 1 and 2 now
- Date 2026-12-17 · Status: **decided by the Tech Lead 2026-12-17** (all ten design questions A) · Branch: `feat/sodax-usage-rollup`
- **Decision.** The per-partner-app usage report designed for D1129 item 7 (D1126) is built on the design's
  recommendation for every question:
  1. Readers: Sodax only, with its platform key. Sodax's partners get their figures from Sodax.
  2. Billing stays on the monthly statement (D31). The report is for Sodax's own dashboards and is never billed on.
  3. Approvals and signatures (browser-reported, never billed): phase 3, decided after phase 2.
  4. No count of distinct users across apps: it would show how much two partners' users overlap.
  5. Exact counts, small numbers included.
  6. Daily and monthly figures are kept 25 months.
  7. Export: JSON from the platform API; people use the console's Usage screen and its CSV.
  8. A deleted app leaves the report at once; its history stays on the statements.
  9. Each app is marked `test` or `live`; no separate count of test sign-ins.
  10. Real-money pilot signatures: counts by chain, no amounts (phase 4, decided after phase 2).
  Phases 1 (the ledger function, the D1 roll-up table `app_usage_days`, the hourly roll-up, the stale notice,
  retention and the backfill command) and 2 (the two platform routes) are built now. Phases 3 and 4 are decided after
  phase 2.
- **Why.** Each answer is the narrower one: one reader, one billing source, no figure that compares partners, and no
  Neon wake-up on a read. Phases 1 and 2 need no vault or SDK change.
- **Rejected.** Partners reading from us directly; billing from the report; a distinct-users count across apps;
  hiding small counts; 13 months' retention; a CSV route; keeping a deleted app readable for 30 days; counting test
  sign-ins apart; building phases 3 and 4 now.
- Address impact: **none**.

Amends: D1129
