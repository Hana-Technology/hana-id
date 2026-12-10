### D439. One consent table keyed by app, User ID and an address MAC under a new EMAIL_CONSENT_KEY; email search is an exact MAC lookup
- Date 2026-11-06 · Status: decided while building, **confirmed by the user 2026-11-09** · Built: `apps/api/migrations/0014_email_sharing.sql`,
  `apps/api/src/identity/email.ts`, `apps/api/src/directory/read.ts`
- Decision: hot-D1 `email_consents (app_id, user_sub, email_mac, state, email, scope_id, decided_at)`, PK app × User ID
  (`u1_…`) × `HMAC-SHA256(EMAIL_CONSENT_KEY, "hana-id/email-consent/v1" ‖ 0x00 ‖ lowercase address)`; `email` (the
  dashboard's copy) is set exactly while the row is `granted`. `EMAIL_CONSENT_KEY` is a new API-only secret (no doc gives
  `IDENTITY_SUB_KEY` or `USER_ID_KEY` that purpose), generated with `IDENTITY_SEAL_KEY` by `identity-key <env>
  email-keys`. A partner's email search is a full address only, matched by its MAC among the org's `granted` rows. A
  revoke covers every address of the app × account. Rows go with `uid-erase` and 30 days after the app's deletion.
- Why: a declined address must be remembered without being kept; an exact MAC match can't be used to probe prefixes
  or unshared addresses (D315).
- Trade-offs: rotating `EMAIL_CONSENT_KEY` would ask every user again (it is never rotated in normal operation).

