# Verified on 2026-12-16: `fix/admin-search-solana-address`

- `docs/operations.md`: the `user:find` synopsis now names a NEAR account and a Solana address for `--address`, checked against `walletQuery` in scripts/lib/admin-users.ts (base58 of exactly 32 bytes via isSolanaAddress, as typed) and its tests; the "Checking it" line for the Solana switch now works as written (not merged, not deployed)
