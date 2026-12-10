### D996. A record of explicitly revoked shares, kept 91 days, and the vault's "ask again" entry: a sign-out still reaches a browser that comes back after the share's row is gone
- Date 2026-12-09 · Status: **retired: the vault's side removed by D1009 (quiet sign-in piece 3, 2026-12-10), the API's record by D1014 (2026-12-10; migration 0047 drops its trigger and deletes its rows)**; before that: **decided by the Tech Lead, 2026-12-09** (answered "B" to the question raised by PR 277's
  security review: keep a record of revoked shares, rather than accept the one-day limit or lengthen the row's
  life); built on branch `feat/revoked-share-record` (from `feat/instant-signin-saved-copy` @ `659b8bcc`; merges
  after PR 277; not merged, not deployed) · Relates to D992 (decision 4: what forgets the saved copy; its residual
  (2), which this closes), D178 (the share row as a tombstone, and its pruning), D695 (what counts as signed out),
  D982 (`FINGERPRINT_SALT_KEY`) · Docs: `api.md` "After the row is pruned", `architecture.md` "The sign-out still
  reaches a browser that comes back late", `security.md` "The record of revoked shares and the ask-again entry",
  `operations.md` "The record of signed-out devices" · Migration: **0044** (`0044_revoked_shares.sql`; first numbered
  0045, renumbered on 2026-12-09 because `feat/signin-no-email-wait`, which was to use 0044, had not merged: that
  branch takes 0045) · No new words on screen · Changed after PR 281's security review, 2026-12-09 (the last
  paragraph).
- **The problem.** D992's vault asks the API, when a session ran out, whether its device had been signed out, and
  forgets the saved copy on "revoked". Two things stopped that question from being answered. (1) The API deletes a
  share's row once it is revoked or past its end and a day old, and then knew nothing: a browser coming back later
  was told "unknown". (2) The question is signed by the session's key, which lived only in the record the vault was
  discarding, so a question that got no answer could never be asked again.
- **Decided, on the API.** Every explicit revoke leaves one row in a new table `revoked_shares`: a keyed hash of the
  share id, the app, the share's session public key under a mask (choice 2), the time. It is written by a trigger on
  `vault_shares`, in the statement that sets the revoke time, so the six revoke paths (this device's sign-out, "sign
  out my other devices", Passport Home's "Sign out this device", a change of the account's sign-in methods, an app
  that stops keeping logins or loses the share's site, and staff's incident command that revokes every live share
  with one `UPDATE`, `packages/playbooks` `revokeAllShares`) cannot differ and a future one cannot forget. Plain expiry and
  the cron's pruning record nothing. The cron deletes a record 91 days after the revoke: the saved copy's 90 days
  and a day, one constant (`REVOKED_SHARE_KEEP_MS`).
- **Decided, the question.** No new endpoint. A share action whose share has no row is answered `410 share_revoked`
  when the record exists **and** the request's signature verifies under the record's session key; `404
  unknown_share` otherwise, with one signature check done either way. So the answer stays signed after the row is
  gone (the record keeps the public key for exactly this), nobody without the share's own key pair learns that a
  record exists, and the vault's question and its reading of the answers are unchanged. The dedicated signed read
  that was first built for this (`POST /v1/vault/share-revoked`) was dropped after the review's note: it added an
  endpoint, a body format and limit keys to do what the existing answer already says.
- **Decided, in the vault.** Before a session's record is discarded, an "ask again" entry is written beside it: the
  non-extractable session key pair, the share id, the partner page, the time; nothing of the wallet. The question
  is put again at each later page load until its answer is final. **Final** is `share_revoked` (forget the copies)
  and `unknown_share` (keep them): a share without a row can never be revoked later. `share_expired` and
  `bad_counter` are **not** final, a point where this goes further than the review's note ("until some state is
  named"): while the row is there the share can still be revoked (a change of the account's sign-in methods ends
  expired shares too), so the entry stays until the row is pruned, about an hour after the share's end once it is a
  day old. The entry also ends when the browser holds no copy of the app, at a sign-out, and at 90 days.
- **Choices to confirm.**
  1. *The API secret is reused.* The keyed hash uses `FINGERPRINT_SALT_KEY` under its own label
     (`hana-id/revoked-share/v1`), not a new secret. Why: no new secret to make, store and never lose in every env;
     the label keeps it unrelated to the fingerprint salts. Cost: an env without that secret records nothing (it
     behaves as before this change), and replacing the secret (done only after a leak) now also orphans these
     records: every record made so far, and that of every share live at the replacement, can no longer be found,
     so those browsers are told the final "unknown" and keep their saved copy until its 90 days. The replace
     procedure, the playbook `fingerprint-salt-key-leaked`, `env-secrets`' refusal and `security.md` all say so.
  2. *The session public key is kept for 91 days, masked, as personal data.* **Confirmed by the Tech Lead on
     2026-12-09.** It is what lets the answer stay signed. What was first written here and in `security.md` was
     wrong: the key is not "just a public key that links nothing". The contract call that opened the session
     (`create_session(jwt, scope_id, session_public_key, …)`, or `login`) is a public, permanent transaction that
     carries the key next to the sign-in token, so anyone holding the key finds the account in chain history, and a
     table of keys would say, per signed-out device, who, which app and when (PR 281's security review). So: (a) the
     key is stored **masked**: XORed with a second HMAC under the same secret (label
     `hana-id/revoked-share-mask/v1`) over the app id and the share id, computed when the share is made into a
     column the trigger copies. The database alone gives no key, and neither does the database with the secret,
     because the mask needs the share id, which is in no table once the row is pruned. It does not protect against
     someone with the secret and a share id (a database copy from while the row existed has both, as `vault_shares`
     always had; D1's 30 days of time travel are such a copy), and it hides neither the app nor the time. (b) The
     docs call the table personal data and say plainly that **an erasure request does not reach it today** (the
     rows are not keyed by person); it ends by itself at 91 days; `mainnet-readiness.md` 7.18 states the problem
     for whoever picks it up. The Tech Lead, told this and asked "Are you OK with keeping the list for 91 days,
     scrambled, and documented as personal data?", answered: **"yes OK on this"**. The alternative (keep only a hash
     and have the vault send the key) needs a new request body, so a vault change; rejected with the dedicated
     endpoint.
  3. *A hash of the share id, not the id.* The id is the handle of the unsigned status read and of Passport Home's
     device list; a three-month table of ids would be a list of handles.
  4. *A trigger, not five statements.* One place, atomic with the revoke, and nothing for a new revoke path to
     remember. Cost found while building: D1 counts the trigger's insert in the revoking statement's
     `meta.changes`, so the three statements that count the shares they ended now count their own rows with
     `RETURNING` (`revokeAllFrom`, Home's `revokeShareRow`, `revokeAccountShares`); the tests of each would have
     caught the old way (Home's "Sign out this device" would have answered `revoked: false`).
- **With 7-day sessions** (decided by the Tech Lead on 2026-12-09: "yes to 7 days, going into  same contract upgrade
  as passkeys."; the passkey branch records its decision number): nothing here assumes a session
  shorter than a day. A revoked share's row is then pruned at the next hourly run once the share is a day old, so a
  browser **still signed in** can meet a pruned row; it is told `410 share_revoked` from the record (it was told
  `404 unknown_share`), which is the right answer and forgets the copies. One thing outside this change to check
  at that upgrade: `SHARE_TOMBSTONE_MS` (24 hours) is documented as "no session outlives its share row by more",
  which the identity token's mint relies on; with 7-day sessions that constant has to follow the session length.
  Since the review: a test fails if `SHARE_TOMBSTONE_MS` is shorter than the API's `MAX_SESSION_MS`
  (`session-expiry-margins.test.ts`), both constants point at each other, and `roadmap.md` ("Stay unlocked for 7
  days") lists everything that must change with the cap, the API deployed before the contract accepts longer
  sessions.
- **What it still does not do.** The browser hears of the sign-out the next time the partner's page is opened in it,
  not before. Devices **signed in** before this build and migration 0044 (whenever they are signed out: their
  shares carry neither `revoked_key` nor `revoked_pk`; about a day's window after the deploy), and shares made
  without the secret, have no record.
- **Rejected.** Keeping the share's row for 90 days (it holds the wrapped key, the path hash, the site and the
  device label, and the identity token's mint and Passport Home read it: a larger change with more kept); an
  unsigned "was it revoked" read (an oracle for anyone holding a share id); answering from the status read (it
  cannot tell a sign-out from an expiry); dropping the entry at the first named state (misses a revoke that comes
  after the expiry and before the pruning).
- Address impact: **none.** Nothing here derives a key or a path, or changes what a sign-in sends to the contract.
  No contract or SDK change; every released SDK works with it (the vault is ours and changes with the deploy).
- **Changed after PR 281's security review (2026-12-09), before the merge.**
  1. *A record that cannot be read is not "unknown".* The first build answered `404 unknown_share` when the read
     of `revoked_shares` or the HMAC failed; the vault takes that as final and deletes its entry, so one D1 hiccup
     lost the sign-out for good. Now `503 config_unavailable` (the vault asks again at its next load); `404` only
     when there is no record or no secret. The same class: a share action re-reads the row to name why a counter
     did not move, and the cron could prune the row between the two reads; that case now goes through the record
     too, never a bare `404`.
  2. *The mask, and the corrected privacy statement* (choice 2 above).
  3. *Replacing the secret* (choice 1 above): both effects are stated wherever the replacement is described.
  4. *A page load's unlock that the API refuses* drops the record and its key with **no** entry, as before D996,
     whatever the refusal. The review first asked for an entry on this route for `share_expired` and for a counter
     that stays wrong, and the first fix wrote both. The re-check took the counter case out (that share is still
     live: a kept key could sign a touch, a revoke, an unlock or an identity token's mint), and the builder then
     found that `share_expired` is not clean either: on this route the session on chain is always still live (a
     record past its own end takes the "ran out" route), and until its own end, at most 24 hours after the sign-in,
     a kept key is still accepted by what asks only for the key and a live chain session (`revoke_session`, the
     write-once fingerprint write, the API's instant sign-in record routes for that wallet: the worst is a
     withdrawal of the wallet's early-address record). Nothing of that opens, moves or signs with the wallet, but
     it is more than nothing. **Chosen by the coordinator, 2026-12-09: the safer side.** The entry is written only
     on the "ran out" routes, where the chain session and the share are both over. The price: a revoke that comes
     between such an idle expiry and the row's pruning is not heard by that browser, so its copy stays until its 90
     days or the next sign-out. The Tech Lead is told. `security.md` "What the key can still do" has both cases.
  5. *The key used when there is no record* is the public half of a key pair generated in the Worker, its private
     half dropped; no longer random bytes tested for being a point (which workerd may not test), and no fixed
     fallback.
  6. *The sixth revoke path* (staff's incident command) is listed and tested.
  7. *A late "revoked" forgets only the copies saved up to the moment the session was given up* (the entry's time).
     A later sign-in's copy stays: that sign-in is not the device that was signed out, and it can itself be what
     revoked the older share. Before, the answer forgot every copy of the app.
  8. *The check.* `instant-signin:check --d1` requires migration 0044.
- 2026-12-10, **the vault's side removed by quiet sign-in piece 3 (D1009)**, branch `feat/quiet-signin-card` (not
  merged, not deployed): the signed question and the "ask again" entry existed only to make a browser forget its
  saved copies (D992), which are gone. The vault writes no `ask|…` entry, asks nothing when a session runs out, and
  deletes every `ask|…` entry at a vault start. **The API's side is untouched**: `revoked_shares`, its trigger, its
  91 days, its answers and `mainnet-readiness.md` 7.18. A current vault has no reader for it. **Open, for the Tech
  Lead:** keep the record (a later feature may want "this device was signed out" again; it is personal data kept 91
  days) or remove it in a later change (a migration, the cron's prune, 7.18 closed). After PR 318's security review
  the plan is to retire it in a follow-up, pending the Tech Lead's answer (D1009). **Answered 2026-12-10: retired
  (D1014).** Address impact: none.


Superseded by: D1014: Retired: migration 0047 drops its trigger and deletes every record (the empty table is kept for an older API and dropped later); a pruned share is `404 unknown_share` to everyone (the Tech Lead, 2026-12-10, after D1009 removed its only reader) (was: D996: a record of each explicitly revoked share (`revoked_shares`, 91 days) answers `410 share_revoked` to a share action about a pruned share signed by its own key)
