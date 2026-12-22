# Verified on 2026-12-21: `fix/sonic-destination-own-tokens`

- `docs/architecture.md`: the Sonic payout (`sonicDestination`) takes a token only from the `hub` member's own `tokens`, an inherited `tokens` listing none (S still pays out), and so do the Sonic swap reader's input (`readSodaxSonicIntent`) and the demo's floor (`sonicSwapFloor`), checked against `sodax-deposit.ts` and `sodax-sonic-intent.ts`, `mainnet-demo.ts`, `sodax-sonic-payout.test.ts` and `sodax-sonic-intent.test.ts` (not merged, not deployed)
