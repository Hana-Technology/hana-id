### D1201. Sonic-start Sodax swaps and the mainnet preview in the staff demo: scope
- Date 2026-12-21 · Status: **decided by the Tech Lead (2026-12-21, the questions of the S6 plan); five answers are against the recommended option, marked "against the recommendation" below** · Branch: `docs/d1200-d1202-decisions`
- **Decision.** The Tech Lead's answers of 2026-12-21 to the 13 questions of the S6 plan (Sodax swaps that start on
  Sonic mainnet, chain 146, in the staff mainnet demo, with the transaction preview). The plan is outside the
  repository (`_design/sonic-chain/s6-plan.md`). This builds on the Sonic support decision in PR 626 (its decision 5 said a
  design study comes first) and amends D976 decision 1 (the preview on test networks only) for the staff mainnet demo.
  1. **Tokens** (question 1). S, wS and USDC, plus USDT and WETH, each with a price and a review. **Against the
     recommendation** (S, wS and USDC only). Sodax's vault tokens are not included.
  2. **Delivery** (question 2). A Sonic swap may deliver to Base, Arbitrum, Stellar, Solana and Sui, and also to Sonic
     itself: S to USDC on Sonic, and swaps from other networks that pay out on Sonic. **Against the recommendation**
     (the existing networks only).
  3. **S's price range** (question 3). $0.008 to $0.15 (the market is about $0.025).
  4. **Approvals** (question 4). Only to Sodax's Intents contract, counted in full toward the $9.99 cap. Unlimited
     approvals are refused.
  5. **The creator** (question 5). An intent may name only the user's own Sodax wallet on Sonic as its creator.
  6. **Cancelling an unfilled swap** (question 6). Signing that cancel is a later piece, not part of this scope.
  7. **SDK version** (question 7). Hold SDK 0.10.0 so that it ships with Sonic (see D1202). **Against the
     recommendation** (0.10.0 with SOL and SUI if it isn't released before this merges, otherwise 0.11.0).
  8. **The preview on mainnet** (question 8). In the staff demo's windows on Sonic and Base. Arbitrum stays out.
     **Against the recommendation** (Sonic only; the other option offered was Base and Arbitrum). This widens D976
     decision 1 for the staff mainnet demo alone.
  9. **Providers on Sonic mainnet** (question 9). Sonic Labs and PublicNode; dRPC is the spare.
  10. **The preview never blocks Approve** (question 10). It shows, as on the test networks; the $9.99 check decides.
  11. **Balances on Sonic** (question 11). Two providers must agree, else the line says "Balance unknown".
  12. **Build order** (question 12). The swap and the preview are built together, not the swap first. **Against the
      recommendation** (P1 to P6, then P7 to P9).
  13. **Wording** (question 13). The wording in section 5 of the plan is approved: the demo's rule and the window's
      note name "Base, Arbitrum, Sonic and Stellar"; the coin "S", the network "Sonic" and the link name "SonicScan";
      the existing swap lines, refusals and the "Balance unknown" line unchanged; the preview adds no new words.
- **Why.** A swap that starts on Sonic is two plain transactions from the user's own address (an exact `approve` to
  Sodax's Intents contract, then `createIntent` straight on it), so most checks of the existing swap reading carry
  over; what is new is the source (Sonic itself), the creator, the exact amount of S and Sonic's tokens. Approvals
  only to the Intents contract and a band on S's price keep the one price the demo has to trust small. Two providers
  that must agree means a single wrong answer can't show a balance. The preview shows and never blocks, so
  its result can't wrongly hold a user's money-moving click, and the $9.99 check stays the one gate.
- **Rejected.**
  - The recommended narrower tokens (S, wS, USDC), delivery (existing networks only) and preview (Sonic only)
    choices, and the swap-first build order and the SDK version rule: the Tech Lead chose the wider scope.
  - Sodax's vault tokens (sodaUSDC and others): no market price.
  - Approvals to any spender, as on Base and Arbitrum today; the user's own address as a creator; one provider for
    balances; the preview holding Approve.
- **Costs of the wider choices, for the reviews.** Each added token (USDT, WETH) needs a price source and its own
  review; delivery on Sonic needs more reading and review; the preview on Base mainnet is "close" while Arbitrum's
  engine isn't out of probe yet (the reason Arbitrum stays out); building the swap and the preview together means the
  preview's pieces (which wait on Sonic S2, PR 627) gate the whole scope. Each piece that decides what is signed still
  gets an independent security review.
- Address impact: **none**. An EVM address is the same on every EVM chain, and no path or key derivation changes.

Amends: D976
