# Verified on 2026-12-21: `chore/m6-followups`

- `docs/architecture.md`: gate 1's and the test-send check's re-ask checked against `vault/solana.ts` (`SolanaView.call`, `atOrAfter`, `upgradeOn`): any well-formed JSON-RPC error answer (-32016 or any other code) counts as behind and is asked once more after 800 ms; a failure with no JSON-RPC answer (no answer, an HTTP error, too large, out of time, malformed) or an answer without its slot is unavailable at once; pinned by `solana-sodax-vault.test.ts`'s new re-ask and out-of-shape tests (not merged, not deployed)
- `docs/security.md`: gate 1's re-ask in the Solana Sodax deposit paragraph checked against the same code and tests (not merged, not deployed)
- `docs/operations.md`: gate 1's calls ("asked once more after 800 ms when the node that answers is behind it or answers any JSON-RPC error") checked against the same code (not merged, not deployed)
