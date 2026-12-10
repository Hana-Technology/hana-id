### D276. Support ID: the uid's first 40 bits; staff resolve it through the directory's stored uid; errors by request ID
- Date 2026-11-04 · Status: **confirmed by the user** (2026-11-05: "yes go ahead with C15"), **as amended by D346 and
  below** (the 2026-11-05 amendment; built in C15, D394–D397) · Source: build plan C15's open question (D144:
  confirmed, built from data Hana already keeps), made consistent with D269 · Written: `docs/batch-c-spec.md`
  "Support ID lookup", Q27; build plan C15
- Recommendation:
  - **The code** is `HANA-XXXX-XXXX`: the Crockford base32 of the uid's first 5 bytes. The secret is
    `USER_ID_KEY` through the uid (`hana-id/uid/v1`), so there is no new secret, domain string or table. It is per
    scope and per account (a linked member shows its root's code).
  - **Where it is shown.** The API returns `supportId` with the session (`/v1/login`, `/v1/sessions`). The vault
    exposes it in `hana_status` (so partners' diagnostics carry it) and in the popup's account view.
  - **Code → user.** The issuer fills a `uid` column in `user_email_apps` after each directory write, from a new
    API entrypoint `IssuerRpc.uid` (bound only by the issuer; the entrypoint D251 plans), off the answer's path.
    Staff reach that column only through `DirectoryRpc.byUid`, with a staff JWT. Without a directory row, the
    fallback is the ledger only (`app_users` by uid prefix). Every match is listed (40 bits: rare collisions,
    resolved by the app the partner names).
  - **Address → user** is the Users search; the detail shows the code.
  - **What a lookup shows**:
    - Logins and sessions: the ledger's ok `login`, `session` and `derive` events by uid, with live vault shares
      from `AdminRpc.userShares`.
    - Errors: by the request IDs the partner sends, since the ledger keeps uids only on ok events, by design.
    - The app's `app_changes`.
    - Not consents: they live only in the vault's browser storage.
  - **Partner side**: the code only, no address or sub, and no partner lookup in batch C.
  - **Retention**: nothing new but the `uid` column (kept with its directory row) and audit rows (5 years). A code
    resolves while the ledger holds the uid (24 months after the month, D90). Directory rows have no expiry under
    D269. An erasure request deletes them with a new CLI `user:erase`, so `DirectoryRpc` stays read-only.
  - **Migrations**: the Neon one adds `app_users (uid)` and `events (uid, at)` indexes, at the next free number
    (0004 and 0005 are taken).
- Why: D144 (no dedicated support table) holds, and the uid is already the ledger's key. Storing it beside the
  address makes code → user a single indexed read instead of recomputing every directory row's uid at the API. The
  key stays in the API only. A compromised issuer gains uids it can't join to anything (it can't read the ledger).
  A compromised admin Worker can't compute uids without a staff JWT.
- Main trade-off: the partner page sees a stable per-scope pseudonym (40 bits of the uid; no more than the identity
  token's `sub` gives). The issuer also gains a call into the API, best effort and off the hot path, so a lost call
  leaves the code unresolvable to a user until the next login.
- Alternatives:
  - (a) **A separate `SUPPORT_ID_KEY`** (HMAC of the uid). It adds a secret and still needs a stored code or a
    scan. Not recommended.
  - (b) **The code from the identity token's `sub`** (`IDENTITY_SUB_KEY`). Partners could map it themselves, but
    it is a second pseudonym that the ledger doesn't use, and it needs its own index. Not recommended.
  - (c) **No stored uid.** Recompute the uid at lookup for each directory row of the app through an
    `AdminRpc.uid`. That costs O(users of the app) per lookup and lets the admin Worker compute uids on its own.
    Not recommended.
  - (d) **uids on post-verification error events**, so errors list per user. It means a migration of the ledger's
    CHECK and more per-user data. Not recommended; request IDs cover support.
  - (e) **An org-scoped lookup in the partner console** (the org's ledger rows for a code, no address). Deferred.
- Amends in text only: D96's "it reveals no email or Google account" now holds for partners; staff reach the
  directory (D269). `docs/email-login-spec.md` ("Support ID lookups show … never a `sub` or address") and
  `docs/hana-home-spec.md` "Support ID" still say otherwise. They are to be aligned once this is confirmed.
- **Amended 2026-11-04 by D346 (confirmed by the user): the code's derivation.** The code is now the Crockford base32
  of the first 5 bytes of the identity token's `sub` HMAC (`IDENTITY_SUB_KEY`, the 16 bytes `u1_…` encodes), no
  longer of the uid: alternative (b) above, taken so the partner's one id (the `sub`) and its Support ID are the same
  user's, and a partner can compute the code from the `sub` it stores. The format `HANA-XXXX-XXXX` is unchanged.
  Code → user is `end_users.support_code` in the hot DB (D312, built), then `end_users.user_id` (the uid, `hu_…`) for
  the ledger; the issuer's `uid` column and `IssuerRpc.uid` above are no longer needed for it, and the ledger-only
  fallback (a uid prefix) is gone: a user with no directory row since the deploy has no resolvable code.
  "Where it is shown" still stands as planned and is not built: neither `/v1/login`, `/v1/sessions`, `hana_status`
  nor the popup carries a Support ID yet.
- **Amended 2026-11-05 (confirmed by the user, "yes go ahead with C15"; built on `feat/batch-c-15`, D394–D397):** the
  design C15 builds, replacing the recommendation above where they differ:
  1. **Code → user** is the wallet directory: `end_users.support_code` (indexed), or `token_sub` / `user_id` when staff
     hold the User ID or the internal id. No `uid` column in the issuer (`user_email_apps.uid`), no `IssuerRpc.uid`,
     no `DirectoryRpc.byUid`. Where an email is shown, the join is by provider and sub (`end_user_identities` → the
     issuer's `user_emails`), as `user:find --user` and the C8b screen do. Every match is listed (40-bit collisions;
     the partner's app tells them apart). The code is taken in any case, with or without `HANA-` and dashes
     (console-core `parseSupportId`, the CLI's parser).
  2. **What a lookup shows**: the user's ids, identities and wallets (the directory); the scope's apps; the ledger's
     ok `login`, `session` and `derive` events by uid (Neon; the indexes are 0007's, D362, so no migration); the vault
     shares that haven't expired (`AdminRpc.userShares`, built, and the lookup's own read); errors by the request IDs
     the partner gives (the ledger keeps uids only on ok events, by design); the apps' `app_changes`. Not consents.
  3. **Where users see it**: `supportId` beside the session in the `/v1/login` and `/v1/sessions` answers (additive),
     the same derivation as the stored code (D395); the vault's `hana_status` (`hana.supportId`, for SDK 0.2.0 or
     later, D393) and the approval popup's account line (the popup's only account view).
  4. **Partners**: the code only (their Users page shows it, D310); no partner lookup in batch C; no address or sub.
  5. **Erasure**: `uid-erase` (D361) removes everything the lookup reads for the account (its directory rows, so the
     code resolves to nothing, and its uids in the ledger; `scripts/test/uid-erase.test.ts`); no `user:erase`. Vault
     shares and app changes aren't per-user records the erasure keeps: shares expire within a day and the lookup
     reaches them only through the directory row.


Superseded by: `packages/console-core/src/users.ts`; `apps/api/src/directory/`: The User ID is the identity token's `sub` (`u1_…`); the Support ID is Crockford base32 of its first 5 bytes; `hu_…` is the internal id, staff only (D346) (was: The wallet directory's user id shown to partners is `hu_…` (the ledger's uid) and the Support ID its first 8 characters (D312, D276))
Superseded by: `scripts/lib/uid-erase.ts`: One script, `uid-erase`, per scope across the ledger, the wallet directory and the issuer directory (D361) (was: `uid:erase` (ledger only) and the proposed `user:erase` (issuer only), separately (spec "CLI", D276))
Superseded by: `apps/api/src/directory/support.ts`, `apps/admin/src/support.ts`, `scripts/lib/admin-support.ts`: Through the wallet directory's `end_users.support_code` / `token_sub` / `user_id` (no issuer uid, no `IssuerRpc.uid`, no `byUid`, no fallback); the code from the identity token's `sub` (D346); the lookup's hot-DB part in `AdminRpc`, its ledger part read as `usage_admin` (D394); erasure by `uid-erase` (D361) (was: D276's code → user through the issuer's `user_email_apps.uid` (`IssuerRpc.uid`, `DirectoryRpc.byUid`) with a ledger-only fallback; the code from the uid; `user:erase`)
