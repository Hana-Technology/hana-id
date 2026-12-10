### D852. Every sponsored transaction leaves a permanent billing record, in D1 and copied to the usage ledger
- Date 2026-11-18 · Status: the requirement decided by the user 2026-11-18 ("we should have necessary records in place so
  in the future when we turn on billing for partners, we can bill for the sponsored transactions as well … for now we
  should make sure we have all historical records for each sponsored tx recorded"); the design decided while building,
  **confirmed by the user 2026-11-18** · Built: `apps/api/migrations/0022_evm_sponsor.sql` (`evm_sponsor_billing`, the batch shape on
  `evm_sponsor_sends`), `apps/api/migrations-usage/0009_evm_sponsored.sql` (`usage.evm_sponsored_txs`,
  `usage.record_evm_sponsored`, `usage.evm_sponsored_monthly`), `apps/api/src/evm/sponsor-billing.ts`,
  `sponsor-settle.ts` (`moveRow`'s billing statement, `settleFromReceipt`, `settleFromRelayerCost`, `settleAsCharge`),
  `sponsor.ts` (the cron: `mirrorEvmBilling`, `lateBilling`); tests `apps/api/test/evm-sponsor.test.ts` ("billing
  records"), `apps/api/test-usage/evm-sponsored.test.ts`, `scripts/test/uid-erase.test.ts`. Local only: neither
  migration is applied anywhere; the Tech Lead applies D1 and Neon migrations.
- What exists today: the usage ledger (Neon, `usage.events`, `usage.gas_settlements`, the monthly statements of D92 and
  D325) records the login pool's relayed calls (`login`, `session`, `derive`, `revoke`, `unlock`, `owner_action`, and
  the link and Home ones), each with its NEAR transaction and the settled gas. **The NEAR meta-transaction relay (D736)
  leaves no per-transaction record there**: `/v1/near/relay` and `/v1/near/activate` open no usage event, so what it
  paid exists only as the RateLimiter's day budget counts (no history) and the request log (`nearTx`, kept as long as
  Workers logs are). Adding them would take a new ledger endpoint kind (or a table like this one) and the
  D1-then-copy path used here.
- Decision: a billing record per sponsored transaction that reached the chain: the batch (`executed`, `reverted`,
  `not_executed`: it ran without effect, e.g. an authorization the network skipped), the relayer's deadline
  self-transfer (`cancelled`), or `mined` when only the relayer's cost is known; and one per charge with no mined
  transaction of its own (`lost`, `consumed_elsewhere`), with the kept reservation as the amount, so the books add up.
  No record for a send that never reached the chain (refused, never sent) or for a relayer replay (the original send
  carries the transaction). Fields: org, app, chain, environment (the env's name), transaction hash, block number and
  time, outcome, gas used, effective gas price, the execution cost, the L1 data fee, the operator fee, the total cost,
  the settled amount (what the budgets kept), the number of calls, each call's allowlisted target and selector, whether
  it carried the one-time setup, created and settled times. Amounts in wei; no USD.
- Where: the record of truth is a D1 table (`evm_sponsor_billing`), written in the same D1 batch as the audit row's final
  move (a settled send can't exist without its record; a second settlement attempt writes nothing: keyed on (chain,
  transaction hash), or the send for a charge without one, and unique per send). The cron copies the records to the usage
  ledger (`usage.evm_sponsored_txs` through `usage.record_evm_sponsored`, idempotent on the same key, validating every
  row), so future billing and the monthly statements read one place; queryable per org, app and month
  (`usage.evm_sponsored_monthly`). While the ledger is unbound or unreachable the records wait in D1 and the next run
  copies them. `evm_billing_late` ("Free network fees: a billing record is late") is raised when a settled send has no
  record an hour on, or (with the ledger bound) a record isn't copied within an hour.
- Why D1 first, rather than writing the ledger directly: the usage capture path is best effort by design (it fails
  open, never delaying a request), and a ledger outage must not lose a charge; one D1 batch makes the record exactly as
  durable as the settlement itself.
- No personal data: no account address, user id or IP. The transaction hash is public chain data: anyone can read the
  transaction (and the account it was sent to) on the chain, so storing it reveals nothing that isn't already public, and
  it is the proof that the charge happened. What linked the hash to a Journear user (the audit row, the directory) goes
  with the user's erasure; these records stay on purpose (the business's record of what it paid): `uid-erase` doesn't
  touch them, they have no foreign key to the audit row or the directory, the audit rows' 24-month retention doesn't
  prune them, and in the ledger none of the retention functions or `usage.erase_uid` reads the table (tested).
- What a billing job will need later: a daily ETH/USD rate per chain (as `usage.near_usd_rates` for NEAR), a rule for
  what to charge (the cost, a markup, a flat fee per action), and how to treat `lost` and `consumed_elsewhere` amounts
  (they are Journear's spend, possibly not the partner's).
- Address impact: none.

