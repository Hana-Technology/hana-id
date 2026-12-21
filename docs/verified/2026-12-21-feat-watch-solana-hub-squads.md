# Verified on 2026-12-21: `feat/watch-solana-hub-squads`

- `docs/operations.md`: "Sodax upgrade watch" Solana row, "When the Squads v4 program fails", "When a validator key isn't a hub validator" and "Not watched on Solana yet" checked against `scripts/lib/reviewed-programs-record.ts` (`sodax-solana-squads-program`), `solanaRowProblems`/`solanaRecordProblems` in `scripts/lib/reviewed-programs-check.ts` and read-only mainnet reads of Solana (PublicNode, Solana Foundation) and Sonic (PublicNode, dRPC) on 2026-12-21 (not merged, not deployed)
- `docs/security.md`: the Solana upgrade-watch paragraph (Squads v4 program watched, validator keys linked to the hub, hub addresses compared but not tied to any Sonic record) checked against the same code and reads (not merged, not deployed)
- `docs/architecture.md`: the Solana entries' `code` list checked against `SOLANA_SPOKE_CODE` in `packages/core/src/reviewed-programs.ts` (not merged, not deployed)
- `docs/program-review.md`: the Solana watch summary checked against the record and `scripts/lib/reviewed-programs-check.ts` (not merged, not deployed)
