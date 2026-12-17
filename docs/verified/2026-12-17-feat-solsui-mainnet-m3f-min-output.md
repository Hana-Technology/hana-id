# Verified on 2026-12-17: `feat/solsui-mainnet-m3f-min-output`

- `docs/architecture.md`: the mainnet demo's step 2, a swap's minimum (the floor at 80%, both prices live, after the cap, the refusal's data), checked against `packages/core/src/mainnet-demo.ts` `demoSwapFloor`, `liveSwapFloor` and `packages/web/src/vault/signing.ts` `demoRefusal` (not merged, not deployed)
- `docs/security.md`: the swap-destination row, the Solana/Sui payout row and finding (r)'s still-open note: the minimum enforced at 80% only with both prices live, the clamped-price residual, checked against the same code and `packages/core/test/mainnet-demo-min-output.test.ts` (not merged, not deployed)
- `docs/integration.md`: section 8's demo refusals, `mainnet_demo_low_minimum` with its `data` fields and `userMessage`, checked against `signing.ts` and `packages/web/src/client/user-messages.ts` (not merged, not deployed)
- `docs/operations.md`: the mainnet demo's refusal list with `mainnet_demo_low_minimum` (not merged, not deployed)
- `docs/mainnet-demo-and-key-export-spec.md`: the rule's step 6 and R5's row, checked against `mainnet-demo.ts` (not merged, not deployed)
