# Verified on 2026-12-16: `fix/admin-search-solana-address`

- `docs/operations.md`: the `user:find` synopsis now names a NEAR account and a Solana address for `--address`, checked against `walletQuery` in scripts/lib/admin-users.ts (base58 of exactly 32 bytes via isSolanaAddress, as typed) and its tests; the "Checking it" line for the Solana switch now works as written (not merged, not deployed)
- `docs/mainnet-readiness.md`: merging `next`, PR 454's Solana provider row moved from 7.21 to 7.24 (next's EVM preview rows hold 7.21 to 7.23) and counted in group 7 and the total (not merged)
- `docs/security.md`: "Solana, phase 1" now points at mainnet-readiness row 7.24, the row's new number (not merged)
