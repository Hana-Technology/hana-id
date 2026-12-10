### D21. Relayer latency design
- Date 2026-10-27 · Status: in force · Source: `docs/context.md` "Testnet measurements" (`perf/api-latency`,
  `perf/relay-dispatch`, `perf/relayer-cold-start`)
- Decision: answer at `EXECUTED_OPTIMISTIC`, not finality; run independent chain reads in parallel; reserve nonces 100
  at a time (one confirmed write per 100 relays, a restart skips ≤ 99); cold starts trust the stored reservation and
  block hash (< 5 min) with no chain read; pin shared Durable Objects with a location hint (sandbox-dev `apac`).
- Why: measured on testnet: the per-tx nonce write held every broadcast behind its storage confirmation, and idle
  objects (evicted after ~10 s) read the chain on every cold start.
- Amended 2026-12-08 by D984 (the Tech Lead's yes): the block hash is kept 60 min, not 5, counted from the block's
  own timestamp (`BLOCK_HASH_MAX_AGE_MS`; a transaction is valid for 86,400 blocks, about 14 h), and a block refused
  as `InvalidChain` is re-read and retried once like an `Expired` one.


Superseded by: `apps/api/src/relayer-key.ts`, `apps/api/src/near/rpc.ts` `isExpired`: 60 min, counted from the block's own timestamp (`BLOCK_HASH_MAX_AGE_MS`; a transaction is valid for 86,400 blocks, about 14 h), and a block refused as `InvalidChain` is re-read and retried once like an `Expired` one (D984, the Tech Lead 2026-12-08) (was: D21: a cold start reuses the stored block hash while under 5 min old; a warm object refreshes it at 5 min)
