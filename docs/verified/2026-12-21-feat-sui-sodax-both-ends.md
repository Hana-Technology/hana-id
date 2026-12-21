# Verified on 2026-12-21: `feat/sui-sodax-both-ends`

- `docs/security.md`: the Sui demo and signer paragraph, the whole-coin paragraph, the Solana signer paragraph and the "pays out on Solana or Sui" row checked against `packages/core/src/sodax-route.ts`, `sui/sodax.ts`, `sui/sign.ts` and `mainnet-demo.ts` `assessSodaxSui`: a Sui deposit is valued and signed only with both ends of its route live, a payout on Solana only while Solana takes payouts (not merged, not deployed)
- `docs/architecture.md`: the M5e and M5f Sui deposit text and the Solana signer's M6g text checked against the same files and `packages/core/test/sui-sodax-demo.test.ts`, `sui-sodax-route-switch-off.test.ts` (not merged, not deployed)
