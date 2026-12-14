# Verified on 2026-12-14: `feat/passkey-link-piece4`

- `docs/integration.md`: the 0.8.0 release notes (`linkAccount()` works on a passkey wallet and asks for the passkey) and the `linkAccount()` entry (the backup flow, `wrong_account`, `unsupported`, `busy`, `login_cancelled`, `api_unavailable` `link_unknown`, the call settling when the person closes the window after a refusal, at most 5 minutes, at once on a sign-out) checked against `packages/web/src/vault/login.ts` `PendingLink` and `packages/web/src/client/client.ts` (not merged, not deployed)
- `docs/api.md`: `/v1/link`'s `409 removal_waiting` and `422 link_refused` `passkey_required`, and the removal-waits sentence, checked against `apps/api/src/links.ts` `precheckLink` and `apps/api/test/passkey-links.test.ts` (not merged, not deployed)
- `docs/architecture.md`: "Linking" step 9's passkey wallet paragraph and the passkey sign-in's "Afterwards" line checked against `PendingLink.runLink`, `passkeyProves`, `passkeyLinkStep`, `windowLeft`, `auth/login-page.ts` and `auth/email-page.ts` (not merged, not deployed)
- `docs/security.md`: the new section "`hana.linkAccount()` on a passkey wallet" checked against the vault, window and API code and their tests named in it (not merged, not deployed)
- `docs/passkey-spec.md`: the dated note for linking piece 4 as built (D1065) checked against the same code (not merged, not deployed)
