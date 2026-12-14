# Verified on 2026-12-11: `feat/passkey-home-remove-email`

- `docs/api.md`: `POST /v1/email/home/start` `kind: 'retire'` (the body, the gate, `retire_refused`, the limits, the mail, the token and its `jti`) and `POST /v1/home/link/retire`'s email proof (`not_home_proof`, and `home_proof_only_in_home` on the app's routes) against `apps/email-issuer/src/handlers.ts`, `commitment.ts`, `apps/api/src/retire.ts`, `login-token.ts` and `apps/email-issuer/test/home-retire.test.ts`, `apps/api/test/retire.test.ts` (not merged, not deployed)
- `docs/architecture.md`: the email sign-in's path in "Remove this passkey, for a backup" against `packages/web/src/auth/home-passkey-remove.ts`, `home-email.ts`, `home-sign-ins.ts`, `home-page.ts` and `packages/web/test/auth/home-passkey-remove-email.test.ts` (not merged, not deployed)
- `docs/security.md`: "Home may cancel, and a backup may ask from Home" and the two new rows of "Hana Home's email sign-in" (the removal code's gate, the `jti` mark) against the same code and tests (not merged, not deployed)
- `docs/passkey-spec.md`: the two as-built notes on Home's request, now with the email sign-in (D1046), against the code above (not merged, not deployed)
- `apps/email-issuer/README.md`: "Home's removal code" against `apps/email-issuer/src/handlers.ts` and `commitment.ts` (not merged, not deployed)
- `apps/e2e/README.md`: the paragraph on the two email "Remove this passkey" tests against `apps/e2e/tests/home-sign-ins.spec.ts` (not merged, not deployed)
