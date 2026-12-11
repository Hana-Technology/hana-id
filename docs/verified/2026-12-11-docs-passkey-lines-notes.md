# Verified on 2026-12-11: `docs/passkey-lines-notes`

- `docs/architecture.md`: "Ways to sign in against a layout v7 contract": the two accepted edges of Home's removal lines (an unrecorded removal can go back to waiting after a pause and unpause raises the unlock floor; Home and the mail decide "under a day" from different waits), checked against `signInModel` in `packages/web/src/auth/home-sign-ins.ts`, `apps/email-issuer/src/mail.ts` and `retire.rs` `removal_at` (D1023; docs only, not merged)
