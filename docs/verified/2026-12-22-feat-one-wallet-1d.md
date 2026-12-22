# Verified on 2026-12-22: `feat/one-wallet-1d`

- `docs/architecture.md`: the sign-in's side of one wallet per person (the order while the switch is on, each refusal's screen, the leg for the other sign-in, apps without email or without Google), the callback's google-seen call and the split path's limit, against `vault/login.ts`, `vault/one-wallet.ts`, `auth/email-page.ts`, `auth/google-seen.ts` and their tests (not merged, not deployed)
- `docs/api.md`: `google-seen` is called by `/login/callback` now, against `auth/entries/callback.ts` (not merged, not deployed)
- `docs/operations.md`: the partner guide's line is added when the switch goes on, against the approved texts (not merged, not deployed)
- `docs/security.md`: what `google-seen` keeps with the check off and that nothing deletes it, when google-match and google-record write the directory, and what the partner's page hears, against `apps/email-issuer/src/handlers.ts`, `src/one-wallet.ts`, `packages/web/src/vault/login.ts` and their tests (not merged, not deployed)
