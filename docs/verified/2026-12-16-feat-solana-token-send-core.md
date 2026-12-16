# Verified on 2026-12-16: `feat/solana-token-send-core`

- `docs/security.md`: the new "Solana token sends, phase 3a" entry and phase 1's reworded lead checked against packages/core/src/solana/token.ts (solanaTokenSend, solanaTransaction, SOLANA_TOKEN_REFUSALS), known-tokens.ts's solana table, decode/summary.ts and packages/web/src/vault/signing.ts (SubjectRules.solanaTokenSends, unset in every build) (not merged, not deployed)
- `docs/architecture.md`: "Solana requests" gains the token-send paragraph, checked against the same files, decode/request.ts (send 'sol' | 'token'), render-approval.ts's fold rows and solana/sign.ts (not merged, not deployed)
- `docs/integration.md`: the Solana section's one new line (token sends refused for now, solana_token_check_off) checked against vault/signing.ts (not merged, not deployed)
