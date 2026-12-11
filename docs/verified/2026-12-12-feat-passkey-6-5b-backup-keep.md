# Verified on 2026-12-12: `feat/passkey-6-5b-backup-keep`

- `docs/architecture.md`: "A backup opens the passkey wallet" (the member's notice line) and "A backup meets a waiting removal" (the member's notice once the passkey is removed: `rootRemoved`, the heading and the line), checked against `packages/web/src/vault/login.ts` `memberNotice`, `auth/email-page.ts` `showMemberLink` and core `relay.ts` (not merged, not deployed)
- `docs/security.md`: "Removing a passkey in the sign-in window": the member's notice once the passkey is removed, and the known limits without it, checked against the same code and `packages/web/test/vault/passkey-backup-keep.test.ts`, `test/auth/email-follow.test.ts`, `packages/core/test/linking-protocol.test.ts` (not merged, not deployed)
- `docs/passkey-spec.md`: 6-5's note: the removed-passkey member notice as built with the Tech Lead's words (D1048), checked against `auth/email-page.ts` (not merged, not deployed)
- `apps/e2e/README.md`: the removal spec's new case (the member's notice with the removal in force), checked against `apps/e2e/tests/passkey-backup-keep.spec.ts` (not merged, not deployed)
