# Verified on 2026-12-18: `feat/solsui-mainnet-m6a-codec`

- `docs/architecture.md`: the Sodax reader paragraph's new "Solana as a Sodax source" sentences (piece M6a's decoders, fee bound, program-data address and hub message builder, no caller) checked against `packages/core/src/solana/sodax.ts` and `packages/core/test/solana-sodax-codec.test.ts` (not merged, not deployed)
- `docs/security.md`: the new "Solana deposit codec" bullet (what is strict, the fee bound's arithmetic, what this code does not prove) checked against the same code and its hostile tests and fuzz
