### D1102. EVM preview: over-limit gas is amber; Arbitrum Sepolia plan answers
- Date 2026-12-16 · Status: **decided by the Tech Lead 2026-12-16** (the four questions of the Arbitrum Sepolia design study, relayed via the hana-id-decisions session); Q1 built on `feat/evm-preview-gas-cap`, merged into `next` 2026-12-16 (PR 461), not deployed; Q2 to Q4 went into the Arbitrum Sepolia build (D1107, PR 465, merged, not deployed) · Branch: `feat/evm-preview-gas-cap` · Continues D976, D1096, D1101
- **Decision.**
  1. **Q1, now, as its own change: a transaction asking for more gas than its network allows in one transaction is not
     tried, and shows the existing amber line** ("Journear couldn't try this out first. Approve only if you expected
     this from {App}." on a double-check window; the quiet line on an estimate's; no new wording). The design study
     found that some providers silently give a simulated call less gas than it asked for (PublicNode and dRPC at
     50,000,000 on Base Sepolia, no error), so a contract reading `gasleft()` could behave well only in the test run.
     sandbox-dev's Base Sepolia pair is one capping and one not, so today that shows "didn't agree"; two capping
     providers would be silent. Each chain's profile carries `maxTxGas` (core `limits.ts` `MAX_TX_GAS`), on all four
     test networks:
     - Sepolia 16,777,216: EIP-7825's 2^24 per-transaction cap (PublicNode and dRPC cap a simulated call there exactly).
     - Base Sepolia 16,777,216: the same value; the largest gas limit in 123 recent Base Sepolia transactions was
       16,700,000, and Base's own endpoint enforces no limit in a simulation, so this is the engine's own limit, at or
       under what the chain accepts.
     - OP Sepolia (candidate) 16,777,216: the same OP Stack rule as Base Sepolia.
     - Arbitrum Sepolia 32,000,000: Nitro's per-transaction limit (`ArbGasInfo.getGasAccountingParams()`), applied in a
       simulation as on the chain; ready for its profile, not used yet.
     The engine refuses (`unavailable`, `cause: 'transaction'`, before any call) a gas limit above the chain's
     `maxTxGas`; every call of a round then asks for at most that, and a whole round (both reads at their largest,
     6.7 million gas each, 13.4 million together, beside it) for at most 50,000,000, the lowest provider cap seen
     (checked when a source is built), so a capping and a non-capping provider give the call the same gas. The
     block-room check (phase 4) stays. The provider probe gets gas checks on every chain: a call asking for `maxTxGas`
     must get all of it; the engine's whole round must fit in one request (a full read, a call at `maxTxGas`, then a
     read that must get all its gas: a cap between about 23.5 and 30.2 million fails here); and it prints what each
     endpoint gives one call at most, for information only (its own failure fails nothing).
     **Gas at the first opcode is exact (the security review of PR 461).** The review asked whether a contract could
     tell the run from a real send by `gasleft()`, since the plan measured Sepolia's first opcode at 15,002 under the
     gas asked, not 21,002. The cause is Sepolia's own gas rules, not the simulation: its current fork charges
     intrinsic gas by the transfer (real receipts read 2026-12-16: 12,000 to oneself, 15,000 for a value-0 call,
     21,000 for a value transfer, 204,600 when it creates an account), and providers apply the same rules in a
     simulation (16 real transfers replayed on PublicNode and dRPC each charged exactly the receipt's gas). The
     engine sends the transaction's own gas limit, so the node charges what the chain charges: no adjustment is made
     (one would break it). The anvil lane checks it to the unit, calldata and an access list included. The probe
     makes it a check per endpoint: the call at `maxTxGas` must start with exactly the gas asked less the intrinsic
     gas the provider charged it (the overhead printed: 15,002 on Sepolia, 21,002 on Base and OP Sepolia), both
     endpoints the same, and a few real plain transfers from the latest blocks replayed on their parent block must be
     charged exactly their receipt's gas (the provider runs the chain's current rules). What it rests on: a provider
     on the chain's current fork, which the probe shows only when it is run, so it is re-run after each network
     upgrade.
  2. **Q2 (for the Arbitrum Sepolia build): Arbitrum goes ahead with the L1 data fee untested**, since its price is
     zero on Arbitrum Sepolia today and no simulation can show how providers count it. It is written down as untested,
     and the probe says so on every run (`L1 data fee: not exercised (the price is 0 today)`), so a pass never reads as
     "the L1 fee was checked".
  3. **Q3 (for the Arbitrum Sepolia build): its two providers are Offchain Labs' own endpoint
     (`sepolia-rollup.arbitrum.io/rpc`) and PublicNode** (`arbitrum-sepolia-rpc.publicnode.com`). PublicNode is then in
     three of the pairs (security.md "Limits of the providers" says so when it is built).
  4. **Q4 (for the Arbitrum Sepolia build): an independent security review before it merges**, even while only the
     probe uses it: the Arbitrum reader is new hand-written EVM code in the approval window's path.
  - For the record, with Q2 to Q4: Arbitrum Sepolia's Permit2 code hash pin needs a second person's re-derive once
    it is built (as every Permit2 pin). Arbitrum's WETH gets **no** harmless-note pin: it is an upgradeable proxy,
    which D1101 rules out.
- **Why.** Q1: a test run must never give a call less gas than the real send would without anyone knowing; refusing
  the rare transaction that asks for more than its chain allows costs only an amber line, while relying on two
  providers disagreeing depends on which two are picked. Q2 to Q4: the design study's recommended answers.
- **Rejected.** Q1: leaving it and relying on the providers disagreeing (silent with two capping providers); limiting
  by the block's gas limit alone (Arbitrum's header limit is 2^50, and a Base Sepolia provider caps far below the
  block). Q2: also reading Arbitrum One once, or waiting for a non-zero price. Q3: thirdweb as the second provider
  (its terms without a client id unchecked).
- Address impact: **none**.
