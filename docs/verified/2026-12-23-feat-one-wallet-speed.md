# Verified on 2026-12-23: `feat/one-wallet-speed`

- `docs/api.md`: the email issuer's step times (`config`, `keys`, `complete`, `google`), the mark tried first and `/v1/login`'s `link` phase against `apps/email-issuer/src/handlers.ts`, `src/one-wallet.ts`, `src/log.ts`, `apps/api/src/login.ts` and their tests (not merged, not deployed)
- `docs/architecture.md`: google-match's reads, "One wallet per person: the API's side" (trips) and the table of marks against `apps/email-issuer/src/handlers.ts`, `packages/web/src/auth/callback-page.ts` and `packages/web/src/vault/one-wallet.ts` (not merged, not deployed)
- `docs/operations.md`: "The email issuer's step times" (the example line, what overlaps, the check's lines) against `apps/email-issuer/test/step-times.test.ts`, and the `hana-wallet:*` marks against `packages/web/test/vault/one-wallet.test.ts` (not merged, not deployed)
- `docs/security.md`: the mark tried first in a scope where a wallet may have none, against `apps/email-issuer/src/one-wallet.ts` and `test/one-wallet-check.test.ts` (not merged, not deployed)
