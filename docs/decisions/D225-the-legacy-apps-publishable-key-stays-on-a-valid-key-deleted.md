### D225. The legacy `apps.publishable_key` stays on a valid key; deleted apps stay suspended (C3's email-issuer obligation)
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); built (`apps/api/src/changes/keys.ts` `syncLegacyKey`, `changes/suspension.ts`
  `deleteApp`, `scripts/lib/admin-apps.ts` `appSuspension`) · Source: D206's obligation for `apps/email-issuer`
  (branch `feat/email-login-4`: finds apps by `apps.publishable_key` and checks only `status`)
- Decision: rather than block key rotation and deletion for email-enabled apps (the API's DB has no `login_methods`
  column yet, so "email-enabled" can't be told apart), every key write keeps the legacy column pointing at the app's
  oldest key with `revoked_at` NULL (by creation, then insertion), or at a tombstone when it has none:
  `pk_<env>_0revoked` + random base58. The `0` is not in base58, so it is never a generated key and never matches the
  issuer's `PK_RE`. The scope's prefix keeps the 0006 org-move trigger satisfied. The column is written, never read
  (the source check in `apps/api/scripts/test/hot-db-reads.test.ts` allows exactly these two assignments). A deleted
  app keeps Hana's bit 1 for good: every RPC write on it is `not_found`, and the CLI's `app:suspend` / `app:resume`
  refuse it, so `status` stays `suspended` for the issuer's `appById`. The issuer therefore never accepts a revoked,
  rotating or deleted app's key. One cost: during a rotation's 24 h grace the old key keeps working for Google
  logins (the API reads `app_keys`), but the issuer refuses it at once.
- Still owed (D206): the issuer moves to `app_keys` (`revoked_at` NULL or in the future), `deleted_at IS NULL` and
  `suspended_by = 0`, which also gives email logins the grace. Its `apps/email-issuer` allowlist entry in the source
  check stays until then. Done in email login batch 6 (D233): the issuer reads only `app_keys`, so the tombstone in the
  legacy column matches nothing there either, and the allowlist entry is gone.
- Rejected: blocking rotation and deletion per app (not detectable on develop); pointing the column at the newest key
  (a second key created for a migration would break the first one's email logins).

