# Verified on 2026-12-11: `feat/passkey-6-6-home`

- `docs/architecture.md`: "Hana Home identity" and "Ways to sign in against a layout v7 contract" updated, and "Passport Home with a passkey" added, against `home-passkey.ts`, `home-passkey-keep.ts`, `home-page.ts`, `home-export.ts`, `export-path.ts`, `home-sign-ins.ts` and `apps/api/src/home/config.ts` (D1039; not merged, not deployed)
- `docs/security.md`: "Passport Home with a passkey" added and the ways-to-sign-in follow-up (2) closed, against the same code and `home-passkey.test.ts`, `home-page-passkey.test.ts`, `home-sign-ins.test.ts`, `apps/e2e/tests/passkey-home.spec.ts` (not merged, not deployed)
- `docs/api.md`: `GET /v1/home/config`'s `passkeySignIn` (only with `PASSKEYS=on`) against `apps/api/src/home/config.ts` and `apps/api/test/home-identity.test.ts` (not merged, not deployed)
- `docs/passkey-spec.md`: the 6-6 as-built note against the code above (not merged, not deployed)
