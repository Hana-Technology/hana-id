# Verified on 2026-12-14: `feat/passkey-link-piece2`

- `docs/architecture.md`: the login steps' D864 `LinkWaiting` paragraph (a passkey root under `passkeyWalletsOpen`, `provider: 'passkey'`, the window's words) and "A backup opens the passkey wallet"'s "Not built" list checked against `vault/login.ts` (`LinkWaiting.offer`), core `relay.ts` (`isFollowNotice` `link_waiting`) and `auth/email-page.ts` (`showLinkWaiting`, `showLinkCancel`) and, after the security review of PR 394, the both-providers result for a passkey root (`LinkWaiting.goneOnBoth`, `memberGone`) (not merged, not deployed)
- `docs/security.md`: D864's bullet (the passkey root, its gate, what it adds, the tests) and D1045's known limits checked against the same code, `packages/web/test/vault/passkey-link-waiting.test.ts`, `apps/email-issuer/test/passkey-link-cancel.test.ts` and `apps/e2e/tests/passkey-link-waiting.spec.ts` (not merged, not deployed)
- `docs/passkey-spec.md`: dated note for D1059 piece 2 as built (not merged, not deployed)
- `docs/roadmap.md`: passkey row names piece 2's branch (not merged, not deployed)
