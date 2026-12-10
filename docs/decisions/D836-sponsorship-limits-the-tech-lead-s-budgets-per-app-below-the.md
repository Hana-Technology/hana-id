### D836. Sponsorship limits: the Tech Lead's budgets, per-app below the env's, hard bounds on every number
- Date 2026-11-17 · Status: 0.02 test ETH a day overall and 0.01 per app decided by the user 2026-11-17; the other
  numbers and the bounds decided while building, confirmed by the user 2026-11-17 · Built: as D834.
- Decision: per chain, all required but `rpcFallback` and `requireKnownAccount` (default true; false testnet only), no
  hidden defaults: the spec's values `maxGasPerTx` 300 000, `maxFeePerGasGwei` 1, `maxPriorityFeePerGasGwei` 0.01,
  `maxCallsPerBatch` 4, `deadlineMaxS` 600, `minGas` 100 000, `dailyBudgetEth` 0.02, `appDailyBudgetEth` 0.01,
  `lowBalanceEth` 0.05, `perUserPerDay` 30, `perAppPerDay` 2000, `sendsPerDay` 5000, `sendsPerMinute` 60. Hard bounds
  (schema and Worker): ≤ 4 chains; `maxGasPerTx` 50 000–2 000 000; `minGas` 10 000–1 000 000 and below
  `maxGasPerTx`; fee caps ≤ 100 gwei to 1 wei, priority ≤ max; `maxCallsPerBatch` 1–8 (the approval subject's
  limit); `deadlineMaxS` 60–3600; budgets > 0, ≤ 1 ETH, to 1 gwei; `lowBalanceEth` ≤ 10; `perUserPerDay` ≤ 10 000,
  `perAppPerDay` ≤ 1 000 000, `sendsPerDay` ≤ 10 000 000, `sendsPerMinute` ≤ 100 000 (the NEAR relay's bounds where
  they match). Rules: `appDailyBudgetEth` below `dailyBudgetEth` and `perAppPerDay` below `sendsPerDay` (one leaked
  publishable key never uses up the env's day, as D736); one transaction's worst case, `maxGasPerTx` × `maxFeePerGas`,
  fits in `appDailyBudgetEth` (the OP Stack L1 data fee comes on top and is the relayer's to count).
- Open item (for the relayer package, WP5b): the OP Stack L1 data fee is **not** bounded by these manifest rules. Before
  sending, the relayer must estimate it (the chain's GasPriceOracle predeploy) and count it in the transaction's
  worst-case budget reservation, and refuse the send when gas × fee cap plus that fee doesn't fit.
- Addendum 2026-11-17 (branch `feat/evm-sponsor-api`, the API handlers; decided while building, to confirm): the L1
  fee is in the reservation. The handler (not the relayer object) reads the upper bound from the OP Stack
  GasPriceOracle predeploy `0x4200…000F`, `getL1FeeUpperBound(uint256)` (`0xf1c7a58b`), for an upper bound of the
  unsigned transaction's size (calldata + 200 + 128 per authorization bytes), and reserves `gasLimit × maxFeePerGas +
  that bound` from the app's and the env's day budgets before sending; an oracle that doesn't answer a uint256 fails
  closed (`502 evm_rpc_unavailable`, nothing sent), and a bound that doesn't fit is refused like any other reservation
  (`429 app_budget_exhausted` / `budget_exhausted`). Settled from the receipt's `l1Fee`; an OP Stack receipt without
  it is charged the bound. Off the OP Stack (`opStack: false`) the bound is 0 and no read is made. Built:
  `apps/api/src/evm/op-fee.ts` (`l1FeeUpperBound`, `unsignedTxSizeBound`, `worstCaseWei`, `receiptCostWei`), tests
  `apps/api/test/evm-sponsor.test.ts` ("the OP Stack L1 data fee"), `test/evm-sponsor-units.test.ts`.

