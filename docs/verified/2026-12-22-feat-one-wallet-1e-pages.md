# Verified on 2026-12-22: `feat/one-wallet-1e-pages`

- `docs/architecture.md`: new "One wallet per person: adding a sign-in" (Google's address first, what each answer of `/v1/link` shows, the two waits, the Close button, what the partner's page hears), the 14 follow-up slots and the google-seen row, against `packages/web/src/vault/one-wallet.ts`, `vault/login.ts`, `auth/callback-page.ts`, `auth/email-page.ts`, `packages/core/src/links.ts` and their tests, and `apps/e2e/tests/one-wallet-link.spec.ts` in three browsers (not merged, not deployed)
- `docs/security.md`: `hana.linkAccount`: where Google's access token goes, when a request is repeated, what the partner's page can notice, against the same files (not merged, not deployed)
- `docs/api.md`: the follow-up channel's size against `packages/core/src/links.ts`; the 8 s wait after `other_sign_in_in_use` against `IN_USE_WAIT_MS` and the email service's `CLOCK_MARGIN_MS` (not merged, not deployed)
- `docs/operations.md`: the partner guide's second line for when the switch goes on (not merged, not deployed)
