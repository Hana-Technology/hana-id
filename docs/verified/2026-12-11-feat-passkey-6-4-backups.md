# Verified on 2026-12-11: `feat/passkey-6-4-backups`

- `docs/architecture.md`: new "A passkey wallet's backup added later" (piece 6-4, D1038) checked against `vault/login.ts` `BackupAfterword`, `auth/email-page.ts`, `backup-offer.ts`, `passkey-page.ts`, `core/relay.ts`; the Headers line gains `/login/email`'s get-only policy (not merged, not deployed)
- `docs/security.md`: new 6-4 backup section and the `/login/email` Permissions-Policy in the vault-frame and window rows, checked against `AUTH_PAGE_HEADERS`, `PASSKEY_GET_POLICY` and the tests named there (not merged, not deployed)
- `docs/passkey-spec.md`: 6-4 as-built note (the later backup built; the sign-up step and Home's add not built, open in D1038) (not merged, not deployed)
- `apps/api/README.md`: the pages host's Permissions-Policy row names `/login/email` (get only), checked against `apps/api/src/pages/host.ts` (not merged, not deployed)
