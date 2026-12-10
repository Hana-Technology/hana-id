### D863. The NEAR meta-transaction relay leaves a permanent billing record per transaction, as EVM sponsorship does
- Date 2026-11-18 · Status: the requirement decided by the user 2026-11-18; the details decided while building,
  **confirmed by the user 2026-11-18** · Built: `apps/api/migrations/0023_near_relay_billing.sql`, `apps/api/migrations-usage/0010_near_relayed.sql`,
  `apps/api/src/near/relay-billing.ts`, `src/near/relay.ts` (the write after the answer), `src/index.ts` (the handlers'
  execution context, the cron), `packages/console-core` (`near_billing_late`); tests `apps/api/test/near-relay.test.ts`
  ("billing records"), `apps/api/test-usage/near-relayed.test.ts`, `scripts/test/uid-erase.test.ts`,
  `test/migration-0003.test.ts`, `test/migration-0006.test.ts`. Local only: no migration applied anywhere.
- Why a new path rather than the login pool's settlement: `usage.gas_settlements` settles at FINAL the transactions of
  `usage.events`, which the relay never writes (D852 found it leaves no per-transaction record), and the admin Worker's
  settlement job reads those events. So the relay gets EVM sponsorship's pattern (D852): D1 first, then a copy to the
  ledger, with the same FINAL re-read the gas settlements do.
- Decision: one record per NEAR transaction the relay sent for a user that may have reached the chain (a relayed
  delegate action or an activation, success or failure: everything but "certainly not sent"), keyed on (network,
  transaction hash), INSERT OR IGNORE. Written in D1 (`near_relay_billing`) right after the relay's answer, inside the
  request's `waitUntil`: the request path waits for nothing, and the relay's behaviour, answers and limits are unchanged.
  The relay's own figures (EXECUTED_OPTIMISTIC) are provisional; the cron (every run, 20 records a run) re-reads each
  transaction at FINAL with the relay account as signer for the settled gas and tokens burnt (the transaction and every
  receipt, refunds included), the status (`executed`, or `failed` when the transaction or any receipt failed) and the
  block (height, time); a transaction still unknown six hours on is `unknown` with the relay's figures. Final records are
  copied to the usage ledger (`usage.near_relayed_txs` through `usage.record_near_relayed`; `usage.near_relayed_monthly`
  per org, app and month) and retried until they land.
- Fields: org, app, environment, network, transaction hash, block height and time, kind (`delegate`/`activation`), the
  relay's answer code, outcome, gas burnt, tokens burnt (yoctoNEAR), the NEAR the relay attached or sent for the user
  (real spend: an activation's transfer, `near.relay.activationYocto`; a delegate's deposits, refused by policy today so
  0), the contract a delegate called and its method names, created and final times.
- Fail open for the relay: a write that fails (migration 0023 not applied yet, D1 unreachable) never fails or delays a
  relay; it is counted on a RateLimiter object (`near-relay:billing`, which needs no migration) and the cron writes
  `near_billing_late` ("Free NEAR transactions: a billing record is late") once an hour while writes fail, a record isn't final an
  hour on, or (with the ledger bound) isn't copied an hour on. Safe to deploy onto the running relay in either order with
  the migration; additive migrations only (a new table; `security_events` rebuilt to widen its CHECK, as 0020 and 0022
  did). `gen sandbox-dev` is unchanged: no new binding, var or secret.
- Pseudonymous: holds no name, email, account id or user id (an activation's receiver is the user's implicit account, so
  it is not stored), and no IP; the transaction hash is public chain data that can be traced to an account. The transaction hash is public chain data: on NEAR it names a transaction whose signer is the
  relay account and whose receiver, for a delegate, is the user's implicit account, so the hash leads anyone to that
  public account on the chain, exactly as an EVM transaction hash leads to the account it was sent to. That reveals
  nothing that isn't already public; Journear's own link from the account to a person (the wallet directory) goes with
  the user's erasure. The records are never pruned and stay through an erasure on purpose (the business's record of what
  it paid): no foreign key, `uid-erase` doesn't touch them, and in the ledger no retention function or
  `usage.erase_uid` reads the table (tested).
- No USD: yoctoNEAR only; `usage.near_usd_rates` (the daily NEAR/USD rate the admin Worker already fetches, D325) can
  price them when billing is decided.
- Records exist only from the deploy on: what the relay paid before (the stamps demo) can't be rebuilt from Journear's
  data, only estimated by hand from the relay account's transactions on a NEAR explorer (docs/operations.md "NEAR relay
  billing records").
- **Amended 2026-11-18 after the independent review of PR 77** (amended while building, **confirmed by the user
  2026-11-18**; its nonce check replaced by the next amendment): (1) the cron reads
  with `tx` `wait_until: 'NONE'` (an answer at once) and takes an outcome as final only when the node says `FINAL`,
  through a client of its own (one endpoint a call, its own RPC health: it can never mark an endpoint down for the live
  relay), with per-record backoff (`next_try_at`, doubling from a minute to six hours, oldest first); (2) a hard budget
  of 10 outside fetches a run, no per-record `block` read (the block hash is kept; height and time only with budget
  left); records final at once without a read: an `ok` relay (its own complete figures: every receipt at
  EXECUTED_OPTIMISTIC, summed) and a relay that certainly never ran (`near_rejected`, `relayer_busy` with a hash:
  `not_executed`); `unknown` only after 8 actual reads and six hours, never from starvation; the job isolated (nothing it
  throws reaches the other cron jobs); throughput 960 reads a day, a backlog above it only late; (3) D1 writes: a
  WITHOUT ROWID table, the org and app indexes dropped (the ledger has them), about 5 rows written per usual relay; (4)
  a result sent without a hash counts as a miss; a failed write is parked (a bounded queue on the RateLimiter object)
  and written later; each record keeps the relay key and its nonce, and a daily check of each key's nonce on chain
  against the records counts transactions without one (`nonceGaps`; replaced below); (5) `near_billing_late` once a UTC day with the
  counts, "not final" only past the give-up time; (6) `executed` with `had_failed_receipt` when only a later callback
  receipt failed (the user's own action, read from the receipt ids, decides `failed`); (7) pseudonymous, not "no
  personal data": no name, email, account id or user id, but the hash is public chain data that can be traced to an
  account; (8) the deploy order (docs/operations.md): D1 migrations only with `wrangler d1 migrations apply --remote`
  (0022 then 0023), the ledger's 0009 then 0010, the Worker after them at a quiet moment.
- **Amended 2026-11-18 after the re-check of PR 77 at 2e5b8dc0** (amended while building, to confirm). (1) The daily
  nonce check counted false gaps every day: the relay key object reserves nonces in blocks of 100 and resumes past its
  reservation on each cold start (`NONCE_RESERVATION`, `relayer-key.ts`), and a refused transaction's nonce is skipped,
  so `(hi − lo) − recorded` counted every skipped nonce. Replaced: once a UTC day per relay key, the key's nonce on chain
  (the last included transaction's) must equal a recorded nonce of that key (any outcome but `not_executed`), or be
  unchanged since the last check (nothing included); else ONE `unrecordedLast` for that key that day (the late alert's
  `nonceGaps` renamed). What it proves: the most recent included transaction per key per day has a record. What it
  can't: an unrecorded transaction followed by a recorded one the same day; nor how many are missing. An exact count
  would need a counter inside the relay key object, deliberately not built now so the live relay is untouched. A
  transaction included in the seconds before the check whose record is still being written could be counted once
  (rare; the next day's check is clean). The test models the reservation jump and a refused nonce. (2) A parked row
  that D1 refuses for good no longer blocks the queue: counted as a miss, acknowledged, the drain goes on; any other
  error still stops the drain until the next run. "Refused for good" is a constraint or bind-type error, something
  that isn't a record, or (found while testing: INSERT OR IGNORE skips a row breaking a CHECK or NOT NULL constraint
  without an error) a write that changed nothing and whose row isn't there; a duplicate is fine. The relay's own write
  uses the same test: a row skipped that way is a miss at once, not parked. (3) What a later billing job can rely on: the
  amounts and the time of recording, not block data. Records final from the relay's own figures (`figures_from:
  'relay'`) and `not_executed` ones have no block hash, height or time, and `had_failed_receipt` is always 0 for them;
  only `figures_from: 'final'` records carry a block hash. Unverified: whether newer NEAR versions charge a gas refund
  penalty outside `tokens_burnt`; checked once at deploy time against one testnet transaction's balance change
  (docs/operations.md, the deploy's step 4).
- Address impact: none.

