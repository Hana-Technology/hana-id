# Verified on 2026-12-22: `feat/email-only-pages`

- `docs/api.md`: `GET /v1/app`'s `google: null`, `409 no_google_client` and `409 no_login_method` against `handleAppConfig`, `isAppConfig` and their tests (not merged, not deployed)
- `docs/architecture.md`: "Email login in the popup" steps 1 to 3 for an app without Google (`email_other_wallet` too) against `vault/login.ts`, `auth/login-page.ts`, `auth/email-page.ts` and `packages/core/src/protocol.ts`; Passport Home's two equal sign-in buttons against `auth/home-page.ts` (not merged, not deployed)
- `docs/security.md`: "Email login in the popup and the vault" on refusing Google tokens and a missing client against the code and the four test files it names (not merged, not deployed)
- `docs/operations.md`: the deploy order for pages that open an app without Google against `deploy:pages` (the vault first) and the 15 s limit in `auth/login-page.ts`, the `409 no_google_client` row, and the live smoke's note on `google,email` (not merged, not deployed)
