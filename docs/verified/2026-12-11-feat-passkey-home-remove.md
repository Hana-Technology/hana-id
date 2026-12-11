# Verified on 2026-12-11: `feat/passkey-home-remove`

- `docs/api.md`: "Removing a passkey" with `POST /v1/home/link/retire` (who may call, the stricter checks, the shared limits, the ledger kind) against `apps/api/src/retire.ts`, `apps/api/src/index.ts`, `apps/api/src/usage/event.ts` and `apps/api/test/retire.test.ts`, `home-passkey.test.ts` (not merged, not deployed)
- `docs/architecture.md`: "Remove this passkey, for a backup" in "Passport Home with a passkey" against `packages/web/src/auth/home-passkey-remove.ts`, `home-sign-ins.ts`, `home-page.ts`, `login-page.ts`, `packages/core/src/protocol.ts` and their tests (not merged, not deployed)
- `docs/security.md`: "Home may cancel, and a backup may ask from Home" and "Home's page never shows a removal on the API's word" against the same code, `home-passkey-remove.test.ts` and `apps/e2e/tests/home-sign-ins.spec.ts` (not merged, not deployed)
- `docs/passkey-spec.md`: the places that pinned "Home may cancel, not ask" (section 6 and its table, question 6, 6.7 item 10 and its table, piece 6 question 9, the Home paragraph) marked superseded by D1042, and the as-built note, against the code above (not merged, not deployed)
- `apps/e2e/README.md`: the paragraph on the two "Remove this passkey" tests against `apps/e2e/tests/home-sign-ins.spec.ts` (not merged, not deployed)
