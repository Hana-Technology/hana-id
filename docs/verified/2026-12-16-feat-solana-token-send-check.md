# Verified on 2026-12-16: `feat/solana-token-send-check`

- `docs/security.md`: the new "Solana token-send check, phase 3b" entry checked against packages/core/src/solana-preview (token-parse.ts, token-check.ts, token-view.ts, source.ts tokenCheck), packages/web/src/auth/preview/solana-token-check.ts, approve-page.ts (held, approvePressed) and vault.ts solanaTokenRules; phase 3a's and the test run's known-gap paragraphs updated to match (not merged, not deployed)
- `docs/architecture.md`: new "Solana token-send check" section checked against the same files; phase 3a's paragraph now says phase 3b sets SubjectRules.solanaTokenSends where solana.preview is on (not merged, not deployed)
- `docs/mainnet-readiness.md`: row 7.27 reworded (closed for token sends by the hold) and new row 7.29 (another page can block token sends; "would fail" can hide a setup fee; group 7 and the total counted again), checked against D1113, D1116 and the window's hold (not merged, not deployed)
- `docs/operations.md`: "The probe's token run" checked against scripts/lib/solana-token-probe.ts and solana-provider-probe.ts's --token-from, --token-to, --token-handed; step 6 now also names the token-account recipient (B's USDC account, red) (the run itself is owed, by a person) (not merged, not deployed)
- `envs/README.md`: `solana.preview` now also gates token sends, checked against vault.ts solanaTokenRules (not merged, not deployed)
- `docs/integration.md`: the Solana section's token-send line checked against the vault's gate and the window's hold (not merged, not deployed)
