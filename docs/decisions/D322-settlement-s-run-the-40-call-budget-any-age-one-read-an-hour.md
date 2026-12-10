### D322. Settlement's run: the 40-call budget, any age, one read an hour, alerts and notices first
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/admin/src/settlement.ts`,
  `ledger-cron.ts`, `ledger.ts` (`settlementQueue`, `ops.settlement_tries`) · Source: spec "Settlement" (≤ 500 a run,
  the last 3 days), D280
- Decision:
  - The queue is every relayed event without a settlement row for its request id, **of any age**, oldest first: an
    event the 3-day window missed (settlement down for days) would otherwise never be settled and would hold its
    month's statement back forever; past 24 h it is written `unsettled` (`not_final`) on its first read.
  - At most `min(500, budget left)` events a run; each `tx` read takes one call of the run's 40 (D280), so a run reads
    about 35 transactions (≈ 3 400 a day). (*D380: with the connection and `relayerKeys` counted, at most 38 a run,
    ≈ 3 600 a day.*) Enough for the pilot; past it, the paid plan's subrequest limit is the lever
    (`docs/mainnet-readiness.md`). Duplicate and pool-key refusals need no call.
  - An event whose transaction isn't final yet (or the RPC doesn't know it) is read again **an hour later**
    (`ops.settlement_tries`), so a backlog of unknown hashes (a forged event, an RPC that lost the tx) can't take every
    run's budget for a day.
  - The 15-minute run sends the alerts first, then the statement notices, then settles with what is left.
- Why: the spec's per-run cap assumed the paid plan; the budget is the binding constraint until the plan is settled.

