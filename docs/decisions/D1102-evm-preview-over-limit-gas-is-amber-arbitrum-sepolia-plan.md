### D1102. EVM preview: over-limit gas is amber; Arbitrum Sepolia plan answers
- Date 2026-12-16 · Status: **decided by the Tech Lead 2026-12-16** (the four questions of the Arbitrum Sepolia design study, relayed via the hana-id-decisions session); Q1 built on `feat/evm-preview-gas-cap`, not merged; Q2 to Q4 are for the later Arbitrum Sepolia build · Branch: `feat/evm-preview-gas-cap` · Continues D976, D1096, D1101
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
     `maxTxGas`; every call of a round then asks for at most that, and a whole round (both reads at their largest
     beside it) for at most 50,000,000, the lowest provider cap seen (checked when a source is built), so a capping
     and a non-capping provider give the call the same gas. The block-room check (phase 4) stays. The provider probe
     gets a gas-cap case on every chain: a call asking for `maxTxGas` must get all of it (fails, named, otherwise), and
     it prints what each endpoint gives one call at most, for information.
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
