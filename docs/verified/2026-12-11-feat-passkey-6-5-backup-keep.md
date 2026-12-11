# Verified on 2026-12-11: `feat/passkey-6-5-backup-keep`

- `docs/architecture.md`: "Removing a passkey in the sign-in window" (the card after a session is cut off; what is not built and why) and the corner card's table (the removed row) against `packages/web/src/vault/login.ts` `cutOffError`, `signin-card.ts` and their tests (not merged, not deployed)
- `docs/security.md`: the cut-off card's invariant row and the known limits (a backup can't open a passkey's wallet in the vault yet: `pathIdentity` refuses a passkey root) against `packages/web/src/vault/login.ts`, `packages/core/src/links.ts` and `packages/web/test/vault/window-leaves.test.ts`, `login.test.ts`, `signin-card.test.ts` (not merged, not deployed)
- `docs/passkey-spec.md`: 6.11's note after 6-5 (the card built; F for a backup not built, D1044) and the removal set's row P (not used on the card) against the code on this branch (not merged, not deployed)
- `docs/integration.md`: the sentence on the "A sign-in was removed." card and `data.reason: 'session_cut_off'` in "The window closes before login() resolves" against `signin-card.ts` `CARD_TEXT` and `login.ts` `cutOffError` (not merged, not deployed)
