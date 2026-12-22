# Verified on 2026-12-19: `feat/solsui-mainnet-m6f-demo-core`

- `docs/architecture.md`: the Solana Sodax demo refusal line now reads "This is missing its details." (both swaps and bridges), checked against `SOLANA_SODAX_NEEDS_DATA` in `packages/core/src/solana/sodax-transaction.ts` and its test (not merged, not deployed)
- `docs/security.md`: the Solana payout switch paragraph records the accepted known risk (Sodax's single deployer key controls the Solana rate limits, the daily watch fails on any use of it, payouts not held), checked against `REVIEWED_SODAX_SOLANA_PAYOUTS` in `sodax-hub-assets.ts` (not merged, not deployed)
