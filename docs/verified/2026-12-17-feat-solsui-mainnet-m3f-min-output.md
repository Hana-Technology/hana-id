# Verified on 2026-12-17: `feat/solsui-mainnet-m3f-min-output`

- `docs/architecture.md`: the payout listing's prices (the field unread, the floor valuing the payout at the book's price) and the mainnet demo's step 2, a swap's minimum (the floor at 80%, both prices live, after the cap, the refusal's data), checked against `packages/core/src/mainnet-demo.ts` `demoSwapFloor`, `liveSwapFloor` and `packages/web/src/vault/signing.ts` `demoRefusal` (not merged, not deployed)
- `docs/security.md`: the swap-destination row, the Solana/Sui payout row and finding (r)'s still-open note: the minimum enforced at 80% only with both prices live, the clamped-price residual (which way each side's clamp skews the ratio), the payout row's prices now read by the floor, checked against the same code and `packages/core/test/mainnet-demo-min-output.test.ts` (not merged, not deployed)
- `docs/integration.md`: section 8's demo refusals, `mainnet_demo_low_minimum` with its `data` fields and `userMessage`, checked against `signing.ts` and `packages/web/src/client/user-messages.ts` (not merged, not deployed)
- `docs/operations.md`: the mainnet demo's refusal list with `mainnet_demo_low_minimum`, and the step before the Solana and Sui mainnet switch-on: one real Sodax quote per destination-decimals class (7, 9, 18) proving `minOutputAmount` is in the destination token's smallest unit, checked against `checkSwapIntent`'s `decimalAmount(minOutputAmount, output.decimals)` and `demoSwapFloor` (not merged, not deployed)
- `docs/mainnet-readiness.md`: row 7.31, the same quote check, not built (not merged, not deployed)
- `docs/mainnet-demo-and-key-export-spec.md`: the rule's step 6 and R5's row, checked against `mainnet-demo.ts` (not merged, not deployed)
- `docs/system-overview.md`: the readiness totals (53 of 167, 76 not built) recounted with row 7.31 by the docs-records test (not merged, not deployed)
- `docs/roadmap.md`: the checklist's 167 rows, recounted the same way (not merged, not deployed)
