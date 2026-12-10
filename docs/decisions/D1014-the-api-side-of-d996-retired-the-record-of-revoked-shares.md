### D1014. The API side of D996 retired: the record of revoked shares emptied and no longer written; a pruned share is `404 unknown_share` again
- Date 2026-12-10 · Status: **decided by the Tech Lead, 2026-12-10** (the open point of D996's last line and
  D1009's piece 3: "retire the API side of D996"); built on branch `chore/retire-revoked-shares` (stacked on
  `feat/quiet-signin-card`, PR 318; not merged, not deployed; migration 0047 not applied anywhere) · Relates to D996
  (what is retired), D1009 (quiet sign-in piece 3 removed its only reader), D992 (the saved copy it served), D695
  (what counts as signed out), D178 and D1008 (the share row as a tombstone, kept 7 days) · Number note: D1013 is
  used by an uncommitted branch (`passkey-removal-contract`), so this is D1014 · Docs: `api.md` "After the row is
  pruned", `security.md` "The record of revoked shares", `architecture.md` "The record of signed-out devices (D996):
  retired", `operations.md` "The record of signed-out devices", `mainnet-readiness.md` 7.18 and 7.20.
- **Why.** The record (`revoked_shares`, migration 0044: per explicitly revoked share a keyed hash of its id, the
  app, the session public key under a mask, the time; 91 days) existed only so a browser asking about a share whose
  row had been pruned was told `410 share_revoked` rather than `404 unknown_share`, and so forgot its saved copy of
  addresses (D992). Quiet sign-in piece 3 removed the saved copy and the vault's "ask again" entry, so nothing reads
  the record. It is personal data (a session public key links to a person through the chain's history) that an
  erasure request could not reach (`mainnet-readiness.md` 7.18), so it goes rather than staying unread.
- **Checked first: no difference for a live session.** On `feat/quiet-signin-card` the vault ends a session on both
  answers from every endpoint that can give them (the page load's unlock, a `wake`, a touch, "sign out my other
  devices", a consent register; a logout's revoke treats both as "already ended"). The only difference is that `410
  share_revoked` adds `disconnectReason {signed_out}` and `data.reason: 'signed_out'` on refused requests (D695). A
  live session never meets a pruned row, so it never got the record's answer: the row is kept 7 days from the
  share's creation (`SHARE_TOMBSTONE_MS`, D1008), at least as long as the longest session the API accepts (a session
  ending later gets no share, `sessionTooLong`), and the vault stops using a session at its `expiresAtMs`, on a clock
  set from the server's time (`Clock`), so an unlock, wake or touch is never sent after that end. The unsigned status
  read (`share-status`, GET /v1/app's `share`) never read the record and already says `revoked` for a share without
  a row. Only an ended session's question (the removed "ask again") and a tab still running a vault from before
  piece 3 could hear the record's answer.
- **What changes.**
  1. **Migration `0047_empty_revoked_shares.sql`:** drops the trigger `vault_shares_revoked_record` and deletes
     every row of `revoked_shares`. **It deletes every record for good**; nothing is copied first. On sandbox-dev the
     restore point taken before migrations are applied covers it. No other schema object changes.
  2. **Kept, on purpose: the empty table, its two indexes and the two `vault_shares` columns** (`revoked_key`,
     `revoked_pk`; D1009 had listed the columns for dropping). An API from before D1014 (the one still serving
     between `deploy:migrate` and `deploy:env`, or one rolled back to) reads the table and names both columns in
     every share it makes. With the table there and empty it runs as this build does: its lookup of a share with no
     row finds nothing and answers `404 unknown_share`, its cron's delete succeeds, and its revokes write nothing (the
     trigger is gone). Dropping the table outright (the first version of this branch) would instead have made it
     answer `503` for every share with no row and log an error each hour, and a rolled-back Worker would have kept
     those browsers out of their restore for as long as it ran (PR 321's review). This API leaves both columns NULL;
     the values already there go with their rows within 7 days. **Later:** a migration drops the table, its indexes
     and the two columns once no rollback below this build is expected (`mainnet-readiness.md` 7.20).
  3. **The API:** `src/vault/revoked-shares.ts` deleted; `goneShare` and the key nobody can sign under removed; a
     share action whose share has no row (at the first read, or at the re-read after an advance that changed
     nothing) is `404 unknown_share`, as before D996. A row that still exists answers by its own state exactly as
     before, the 7-day revoked rows included (`410 share_revoked`, or the refusal named first). The cron's 91-day
     delete, `prunedRevoked` and the log events `revoked_shares_prune_failed` and `revoked_record_unavailable` are
     gone. The three revoking statements keep counting their own rows with `RETURNING`.
  4. **The deploy pin:** the API's `deploy` requires `0047_empty_revoked_shares.sql` (`--require-migrations`, the
     latest, as for 0045 and 0046). `instant-signin:check --d1` keeps 0044 in its list (it checks 0040 to 0045, one
     after another) and does not require 0047.
  5. **Removed with it:** `FINGERPRINT_SALT_KEY`'s second use (replacing it no longer affects anything here; the
     `env-secrets` refusal, the playbooks and `operations.md` say so no more), the e2e stack's `/__e2e/apps/<pk>/prune`
     control and the web test harness's record, both used only by D996's tests.
- **Between the migration and the deploy, and after a rollback.** Clean: the older API answers and prunes as this
  one does (item 2). Nothing to watch for (`operations.md`).
- **Tests.** `apps/api/test/pruned-shares.test.ts` (replaces `revoked-shares.test.ts`): no trigger writes the record
  and the table stays empty under every revoke path; a new share leaves both columns NULL; every revoke path still ends and counts its shares; a fresh revoked row
  and a revoked row an hour short of 7 days answer by their own state, one past it is pruned and every action is
  `404`; a pruned share is `404` to its own key for every action and counter, with reads only and none of the
  record's table; a row pruned between an action's two reads is `404`; the cron has no part for it.
  `migration-0047.test.ts`: the DROP TRIGGER and the DELETE only; the trigger is the only schema object that goes
  (table, indexes, columns kept); every record deleted, every other row unchanged; a revoke afterwards writes no
  record under the old API's insert or this one's; the old API's lookup of a share with no row finds nothing and its
  cron's delete runs; applying again changes nothing. `migration-0044.test.ts` still holds
  0044 to what it did, at 0044. `vault.test.ts` and `home-devices.test.ts`: a revoked, pruned share is `404`.
- Address impact: **none** (no path, key or derivation changes).

Amends: D996
