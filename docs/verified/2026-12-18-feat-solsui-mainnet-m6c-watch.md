# Verified on 2026-12-18: `feat/solsui-mainnet-m6c-watch`

- `docs/operations.md`: "Sodax upgrade watch" network table and read methods against `scripts/lib/reviewed-programs-check.ts` and the record's Solana entries (live check passed at Solana slot 482,980,488, both providers agreeing); "Three providers" (Solana keeps two); new "When Sodax upgrades a Solana program" against `scripts/lib/solana-program-keep.ts` (run live on the asset manager: sha256 b0fda7ae…500a, the record's) (not merged, not deployed)
- `docs/program-review.md`: "Adding a Sodax network" (Solana's upgrade records in M6c, the pins held to the record) and "The upgrade check" (the three Solana record kinds, the vault derived offline, the keep tool) against the check and `scripts/test/reviewed-programs-solana.test.ts` (not merged, not deployed)
- `docs/security.md`: (u) the watch's Solana reads and what is not watched on Solana, against the record and the check (not merged, not deployed)
