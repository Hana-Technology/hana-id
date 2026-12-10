### D868. The anvil lane: EVM sponsorship's real code on a real local node
- Date 2026-11-18 · Status: the requirement decided by the user 2026-11-18 ("build a real-chain local test"); the
  details decided while building, to confirm · Built: `apps/api/test-anvil/` (`setup/global.ts`, `lane.ts`,
  `provided.ts` and five test files), `apps/api/vitest.anvil.config.ts`, the `test:anvil` script, `scripts/verify.mjs`'s
  `anvil` step (`EVM_SPONSOR_INPUTS`), `scripts/test/anvil.ts` (extra flags, the process id), CI's TypeScript job,
  `apps/api/src/evm/sponsor-chain.ts` (two refusal texts); tests `scripts/test/verify.test.ts`,
  `apps/api/test/evm-sponsor-chain.test.ts`.
- Why: everything else runs on a fake chain (the relayer's and the handlers' unit tests, the e2e stack's `MockEvm`).
  Only a real node shows what its pool, receipts and refusals really are, and whether the real delegate's bytecode
  costs what the gas formula budgets.
- Decision:
  1. **Where and how it runs.** Its own vitest project in `apps/api` on the unit tests' Workers pool (the same bindings,
     D1 migrations and helpers; the real handlers through the Worker's `fetch`, the real `EvmRelayer` object with its
     env set per test as the unit tests do, the handlers' chain port the real `SponsorChain` over anvil). A Node global
     setup starts `anvil --hardfork prague` (chain 31337, base fee 0.01 gwei, `safe` = head − 4) on a free loopback port
     and stops it after the run, also on failure or interrupt; the tests get its URL through vitest's `inject`. One
     file at a time (one node). Not part of `pnpm -r test`.
  2. **The real contracts at the pinned address.** The global setup deploys `HanaDelegateExecutor` and `CheckIn` from
     their checked-in artifacts with `evmDeployMain` (the deploy script's own library) through anvil's deterministic
     deployment proxy, signing as anvil's unlocked development account, and checks both code hashes and core's 31337
     pin. A small ERC-20-shaped token is hand-assembled in the test (no compiler at test time) and placed at the test
     manifest's token address with `anvil_setCode`.
  3. **Signed as the vault signs.** Prepare, then core's guarded `signAuthorization` (only for an account with no code,
     at its pending count) and `signExecute`, with the vault's deadline (its clock + min(5 min, deadlineMaxS − 60 s))
     and `minGas` = `maxMinGas`; every key derived in the test from a label, funded with `anvil_setBalance`. The
     object's time rules (60 s bumps, deadlines, 30 minutes stuck) are reached by moving `Date.now` in the isolate, the
     node's clock untouched; waits poll the node, never sleep on a guess.
  4. **Wired into verify and CI.** `pnpm verify` runs it, required, when the change touches a file it reads
     (`EVM_SPONSOR_INPUTS`) and `anvil`/`cast` are on the PATH, and under `--full`; otherwise it skips and says why. CI's
     TypeScript job, which already installs the pinned Foundry, runs it after the unit tests (required); that job is
     not gated by paths, as before.
  5. **Discrepancies are findings, not adapted tests.** Two anvil wordings the classifier did not recognise were the
     same conditions as geth's and are now read as such (`intrinsic gas too high -- tx.gas_limit > env.block.gas_limit`
     → `gas_limit`; `Failed to decode transaction` → `invalid_transaction`). anvil's receipt quirk (effectiveGasPrice
     base fee + tip when the max fee binds, while it charges the max fee) was first kept as an `it.fails` test, then
     closed in the product (item 6), not by adapting the test.
     The pool rules anvil lacks (+10% replacement, 128 KiB, `authority already reserved`) stay owed to Base Sepolia.
  6. **Settlement never bills more than could have been paid** (asked by the coordinator 2026-11-18, after the lane
     showed anvil's receipt quirk). A receipt's gas price is bounded by the max fee per gas the relayer signed for the
     version that was mined, besides the existing fee-cap bound: `receiptCost(…, maxFeePerGas)` and `paidGasPrice`
     (`apps/api/src/evm/op-fee.ts`). The relayer's `lookup` returns every version's max fee (`versionFees`; a resolved
     batch keeps them beside its hashes, `fees`; a batch resolved before this has none: the cap alone bounds it); the
     handler and the reconciler pass the mined version's, and for a first version that isn't a replay the handler uses
     the fee it set itself. Above it: billed at the max fee (the billing record's gas price and execution cost too),
     logged `evm_sponsor_receipt_price_capped`, and the hour's `evm_relay_receipt_odd` with `priceAboveMaxFee`; never
     thrown. The relayer's own `costWei` (and the daily backstop's give-back) is bounded the same way. Tests: unit
     (`test/evm-sponsor-units.test.ts`, `test/evm-sponsor.test.ts`, the fake chain's 1 gwei receipts in
     `test/evm-relayer.test.ts`), and the lane's fee-bump scenario now asserts the bill equals the relayer's balance
     change (the `it.fails` is gone).
  7. **Two tests that verify kept failing on, fixed in the same branch** (the coordinator, 2026-11-18). `apps/api/test/
     evm-sponsor.test.ts` "a timeout reconciled to executed" signed its batch twice; `signedSend`'s default deadline is
     the wall clock's second + 300, so on a slow machine the second signing was another batch (a new digest: sent, never
     mined by the fake chain, 504) instead of a copy. It now keeps the one signed batch and asserts the copy's answer
     from its row (`executed`, `replay: true`, nothing sent): no wall-clock dependence. `apps/api/test-sandbox/
     stamps-site.test.ts` still expected the stamps site's relaying stage in its words before D853's rewording; it now
     reads the site's own `STAGES.relaying`. And the lane follows `next`'s D843 change: Resume after a leak-type pause
     (foreign transactions, a gap, a staff Fill or Set during it) is asked with `keyConfirmed`.
- Measured: the formula bounds the gas spent before the delegate's `minGas` check on its own, before its × 1.1, for
  1, 3 and 8 calls, first and later batches; the tightest is a first batch (2,689 gas). Table and texts:
  `docs/operations.md` "The anvil lane".

