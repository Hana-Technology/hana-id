### D312. The user id is the usage ledger's uid, `hu_` + Crockford base32; the Support ID is its first 8 characters
- Date 2026-11-04 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) (decided while building D310) · Built on `feat/wallet-directory`
  (`packages/console-core/src/users.ts`, `apps/api/src/directory/store.ts` `directoryUser`) · Source: D310 point 2,
  D96, D144, D276
- Decision: a user's id is deterministic: the uid (`HMAC-SHA256(USER_ID_KEY, "hana-id/uid/v1" ‖ borsh(scope) ‖
  borsh(root provider) ‖ borsh(root sub))[0..16]`, console-core `uid`, the ledger's pseudonym, D96) of the account
  root of the session's path, written `hu_` + the 26 lowercase Crockford base32 characters of its 16 bytes. The
  Support ID `HANA-XXXX-XXXX` is the first 8 of those characters, uppercase: exactly the uid's first 40 bits (5 bytes),
  so it is the user id's short form and D276's code at once. The hot DB stores it as `end_users.support_code`
  (indexed), so code → user is one read. No new secret; without `USER_ID_KEY` nothing is recorded
  (`directory_unavailable`).
- Why: the same login always lands on the same row (no lookup-then-insert race between the record and the login's
  sync), staff can join a user to its ledger events by uid, and D276's Support ID needs no table of its own.
- Rejected: a random id stored per root (a read before every write, a race on the first two writes, and a Support ID
  unrelated to the ledger); the identity token's `sub` (D276 (b): a second pseudonym the ledger doesn't use. Partners
  can still join console rows to their backends' tokens by wallet address, which both carry); a new HMAC key (another
  secret to keep for the same job).
- Note: a partner sees the user id and the Support ID (D310 point 5), a per-scope pseudonym like the token's `sub`.
  `USER_ID_KEY` must never be rotated within a contract term (D224): a new key is a new id for every user.
- **Amended 2026-11-04 by D346:** `hu_…` is now the **internal id**, staff only (the row's key and the join to the
  ledger). The id partners see ("User ID") is the identity token's `sub` (`u1_…`, `end_users.token_sub`), and the
  Support ID is cut from that, no longer from `hu_…`. The rejection of the token's `sub` above is reversed: partners
  wanted one id, the one their backends already store (Privy's DID).


Superseded by: `packages/console-core/src/users.ts`; `apps/api/src/directory/`: The User ID is the identity token's `sub` (`u1_…`); the Support ID is Crockford base32 of its first 5 bytes; `hu_…` is the internal id, staff only (D346) (was: The wallet directory's user id shown to partners is `hu_…` (the ledger's uid) and the Support ID its first 8 characters (D312, D276))
