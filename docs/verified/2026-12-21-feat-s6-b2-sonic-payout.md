# Verified on 2026-12-21: `feat/s6-b2-sonic-payout`

- `docs/architecture.md`: a new "Sodax on Sonic itself: paying out there" section, and the A1 section's two sentences on what reads the `hub` member, checked against `sodax-deposit.ts` (`checkSwapDestination`, `sonicDestination`, `checkSwapTerms`, `SodaxSonicSwap`), `sodax-networks.ts` `SODAX_HUB_DESTINATION`, `mainnet-demo.ts` `sonicSwapFloor`, `reviewed-programs.ts` `swapCard` and their tests (not merged, not deployed)
- `docs/security.md`: a threats-table row for a payout on Sonic itself (recipient, token, the `hub` member, the floor, the differential) checked against the same code and `test/sodax-sonic-payout.test.ts`, `test/sodax-s6b2-differential.test.ts` (not merged, not deployed)
- `docs/sodax-sdk-integration.md`: section 6, a paragraph on a payout on Sonic checked against `fixtures/capture-sodax-sonic-payouts.mjs` (the SDK's intent fields) and `checkSwapDestination` (not merged, not deployed)
