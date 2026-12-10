### D992. Instant sign-in step 2: this browser's saved copy. After a full sign-in finishes, the vault keeps the short forms of the wallet's addresses in its own storage, and the next full sign-in of the same identity from this browser shows them with Journear's card, "Still loading", until the key replaces them
- Date 2026-12-09 · Status: **removed by D1009 (quiet sign-in piece 3, 2026-12-10; see the last line)**; before that: **direction decided by the Tech Lead, 2026-12-09** ("make it happen as well, tighten
  everything"); the detailed choices below were built as the design recommended and then **confirmed by the Tech
  Lead, 2026-12-09** (see "Confirmed" below); built on branch `feat/instant-signin-saved-copy` (from
  `next` @ `401944c3`; not merged, not deployed) · Relates to D982 (the one rule, decisions 2, 11, 15 and 17), D990
  (step 1: the card, and its line "Early copy will be looked at again for the browser's own saved copy (step 2)"),
  D263 (the root pins the entries sit beside), D695 (what counts as signed out), D949 (the logout epoch) · Docs:
  `architecture.md` "Instant sign-in step 2", `security.md` "This browser's saved copy", `instant-signin-spec.md` (the
  D992 section), `operations.md` "Instant sign-in step 2", `integration.md` section 4 · No new words on screen: the
  card's existing "Loading your wallet…", "Still loading" and "Your wallet is ready" are all it uses.
- **Why.** The on-chain source (D982) may show a returning wallet's addresses only once another sign-in's key has
  confirmed its records, and only after Journear's lookup and both NEAR providers answered. This browser already knew
  the addresses the last time the same person signed in here. Keeping a copy lets the card show them at the sign-in's
  `chain` step, with no network round trip, for the 5 to 7 seconds the key takes.
- **What is kept** (`packages/web/src/vault/saved-lines.ts`, `record.ts` `SavedLinesRecord`): one entry per signed-in
  identity, in the vault's existing IndexedDB store `hana-vault` / `records`, beside the root pins, under
  `own|<signer>|<app id>|<scope id>|<identity key>`. In the clear: the format version, the kind, the date written, a
  salt and a nonce. Sealed (AES-256-GCM): for each chain the **short form** the card draws (core's
  `shortWalletAddress`) and a salted SHA-256 of the full address; and a salted SHA-256 of the wallet path. **No full
  address, no path, no `sub`, no token, no key material** is stored, and nothing is derived from the wallet key. The
  seal's key is HKDF-SHA-256 of the identity's `sub` (the entry's own salt); its additional data binds the signer, the
  app, the scope, the identity key, the partner page's origin, the derivation version, the pinned network key's hash
  and the date.
- **Confirmed (the Tech Lead, 2026-12-09).** Asked "Let the saved copy merge as built: short, not copyable" and
  "Build 'full and copyable when both agree' as the next small step, with its own review. Shall I add step 2 to the
  queue?", the Tech Lead answered "yes". So the choices stand: short forms plus a salted hash only; forgotten on
  sign-out; 90 days; 5 identities per app per browser; not copyable from the saved copy alone; a quiet replace when
  the key disagrees (**to be looked at again before mainnet**). The question that led there, verbatim: "for the
  saved copy, thoughts on showing full address? what's the risk here?". The answer given: someone who used the same
  browser profile earlier can plant an entry (developer tools plus the victim's Google `sub`, which is not secret),
  so a full, copyable address from the copy alone risks an irreversible loss (funds sent to an address that is not
  the user's) for a gain of 7 to 10 seconds. **Next, queued, its own branch and review:** the card shows full,
  copyable addresses before the key only where two independent sources agree exactly: this browser's saved copy and
  the on-chain check (branch `feat/instant-signin-full-when-agree`; not part of this decision's build).
- **The choices, each built as recommended (confirmed as above):**

  | # | Question | Built | Where to change it |
  |---|---|---|---|
  | 1 | What is kept | The short forms plus a salted hash of each full address; never a full address | `sealSavedCopy` (the format; `SAVED_COPY_VERSION` drops older entries when it changes) |
  | 2 | Where, and for whom | The vault's own store, per partner site (the browser's partition) and per app, only for apps that keep the wallet on the device (`persistence: 'session'`) | `vault.ts` `savedCopies` (`enabled`) |
  | 3 | What opens it | Found by the signing identity's key; sealed under a key made from the verified Google or email `sub`; read only after the vault's own token check (`login.ts` `startEarly`, after `verify.first`) | `saved-lines.ts` `sealKey`, `login.ts` |
  | 4 | When it is forgotten | At a sign-out: here; in another tab of the app (also when this tab missed the broadcast and finds its record gone, `checkRecordKept`); when a signed request is refused `share_revoked`, or a running session's status read says `revoked` (Passport Home's "Sign out this device"); and, for a session that had already **run out** in this browser, when the vault's one background question before it discards the record is answered `share_revoked` (`forgetIfSignedOut`), which the API can do only while it still has the share's row: 24 hours from the sign-in. **Kept** when the session merely ran out, and when the API no longer knows the share (see "Review, 2026-12-09" below) | `SAVED_COPY_FORGET_ON_SIGN_OUT`, `vault.ts` `forgetIfSignedOut`, `SIGNED_OUT_ASK_COUNTER` |
  | 5 | How long, how many | 90 days since the last full sign-in that wrote it: not shown after that, and deleted the next time the vault runs on that site in that browser (a sweep at every page load, switch on or off, as well as at each write); at most 5 identities per app per browser per site (the oldest goes) | `SAVED_COPY_MAX_AGE_MS`, `SAVED_COPY_MAX_IDENTITIES`, `SavedCopies.sweep` |
  | 6 | Copy and the page | Shown shortened, "Still loading", not selectable or copyable; never sent to the partner's page, never fed to `unconfirmedAddresses`, no `loginProgress` stage of its own | structural (`EarlySignin`: the copy has no address to give; `EarlyDisplay`: no page send from it) |
  | 7 | The key disagrees with the copy | The entry is deleted and rewritten from the key; the sign-in carries on; no staff alert, no withdrawal, no mismatch mark, this page's early checks go on | `early-signin.ts` `settleSaved` |
  | — | Switch | The existing env switch for instant sign-in (GET /v1/app `instantSignin`): off, nothing is read or written. No new switch | `login.ts` `saveCopy`, `startEarly` |
  | — | Chains | All the wallet has: Stellar, Ethereum-style, NEAR | `SAVED_COPY_CHAINS` |

  Choices 2, 3 and 6 are how the code is shaped rather than a constant: changing one is a small code change, not a
  one-line edit.
- **The rules it is shown under** (the one rule of D982, unchanged, plus what a second source needs):
  - Read at the token (after the vault's own check of it). Nothing waits for the read before the `chain` step;
    from that step it may take 1 s more (`EARLY_SAVED_READ_MS`) before it counts as "no copy", because the on-chain
    check's result waits for it. Shown from the
    sign-in's `chain` step only, with no link attached, for the token's own identity, on exactly the path the entry
    was written for, and never for a wallet the sign-in itself read as never opened (that entry is deleted: the vault
    writes one only after a sign-in that opened the wallet).
  - When the on-chain check answers before the key it must agree: the same path, a wallet that exists, and for each
    chain both providers verified exactly the copy's address. Otherwise the copy's lines come down, the entry is
    deleted, and the chains that differ are neither shown nor sent to the page from the check either. The key then
    says which was wrong; a wrong on-chain record is handled as before (D982 decision 15).
  - At the key, on the same path, every line is compared exactly (the salted hash and the short form both). Equal or
    not, the card's lines become the key's own. A moved path hides them uncompared. A refused sign-in takes them down.
  - Written only after `loginProgress: done` (so after the pairing check and everything that can fail a sign-in), from
    the session's own addresses, in the background; not at all once the session ended or a sign-out began meanwhile.
- **What a wrong entry costs.** The entry cannot be authenticated before the key exists: anything that can write the
  vault origin's storage in this browser profile, and knows the victim's account id, can plant one. It then shows a
  wrong short address, marked "Still loading" and not copyable, in Journear's card for the seconds until the key, or
  until the on-chain check contradicts it. It never reaches the partner's page, and the key replaces it. No funds move
  because of it. The remaining harm is the one already named for any short form: it could seem to confirm an address
  the user was sent by a scammer.
- **Residual, kept.** (1) A storage delete that fails at a sign-out leaves the sealed entry until its 90 days or the
  next sign-out; it is tried twice, and it shows nothing unless the same identity signs in again here. (2) The seal's
  key is not a secret (a Google `sub` is not): it keeps the entry out of plain sight and makes "only after that
  identity's token was checked" structural; it is not protection against someone who knows the `sub` and reads the
  profile. That person learns the short forms and salted hashes, and **for a wallet that has appeared on a chain
  recovers its full address with certainty**: the short forms carry 32 bits (EVM, NEAR) or about 40 (Stellar), and
  the salted hash confirms a candidate, so scanning the chain's public addresses finds it. The link from the Google
  or email account to the wallet is therefore recoverable from that browser for up to 90 days after the last
  sign-in. This is the accepted privacy cost of the saved copy (`security.md` "Privacy"); a wallet never seen on a
  chain cannot be found this way. They can also seal an entry with any date (the date binding only stops someone
  without the `sub`). (3) The stay-unlocked
  record beside it already holds the full addresses in the clear while the user is signed in; this entry outlives the
  session and so holds less. (4) A stale tab told `share_revoked` after a newer sign-in in another tab also forgets:
  the cost is one sign-in without saved lines.
- **Review, 2026-12-09 (PR 277's security review; changes made on the same branch).**
  (a) *A sign-out from Passport Home that a browser never heard.* A session that ran out before the browser next
  talked to the API was discarded locally with no API call, so the revoke was never heard and the copy stayed. Now
  the vault asks once before discarding such a record, in the background: a signed POST /v1/vault/revoke with a
  counter no share can be at (`SIGNED_OUT_ASK_COUNTER`, the largest safe integer), which changes nothing in any
  state and whose refusal names the share's state; no API change (an API test pins the answers:
  `apps/api/test/vault.test.ts`). It forgets only on `410 share_revoked`, which the API gives only for a row with a
  revoke time; `share_expired`, `bad_counter`, `unknown_share`, anything else or no answer keep. The unsigned status
  read was not usable: it says `revoked` for an unknown share too, which would turn nearly every plain expiry into a
  forget. **Limit, stated plainly:** the API deletes a share's row 24 hours after the share was made and a session
  lasts at most 23 h 50 min, so this closes the case only for a browser that comes back within about a day of the
  sign-in; later, the answer is `unknown_share` and the copy stays until its 90 days. **Asked (the Tech Lead,
  2026-12-09):** A, accept that; B, keep a small record of explicitly revoked share ids for 90 days so the signed
  question still answers `share_revoked` after the row is pruned (one migration, nothing new about the person),
  built as its own small change right after this one (recommended); C, forget on unknown too (rejected: it forgets
  on nearly every plain expiry). **Answered, verbatim: "B".** It is not in this change; its own decision records it
  when built. The running-session status read (`endHolder`) keeps forgetting on any `revoked`, unknown included: it
  ends that session as signed out anyway, and a running session's row has not been pruned.
  (b) *90 days is now a deletion limit:* a background sweep whenever the vault opens its store, switch on or off.
  (c) The clear part of an entry must have exactly its six fields. (d) A tab that finds its record gone before the
  session's end (a missed sign-out) forgets too. After the re-check: "before" means more than a minute before
  (`RECORD_GONE_EXPIRY_MARGIN_MS`: a tab slightly behind the one whose expiry timer deleted the record must not
  forget on a plain expiry), and the rule is known to be broader than a sign-out (another tab's refused unlock also
  drops the record: idle expiry, unknown share, wrong counter); the cost there is one sign-in without saved lines. (e) Docs corrected: the date binding only stops someone without
  the `sub`; the privacy cost above; what "revoked" means on each path; Safari and other browsers' storage survival
  is not measured (worst case: no copy); the measuring recipe keeps `early|` marks. (f) The reviewer's advice, kept:
  forget at a sign-out stays for now; after the deploy, count how many full sign-ins follow a sign-out
  (`operations.md` "Measuring the gain") and revisit choice 4 if that is most of them.
  (g) *D990, the banners wait on a busy page* (the reviewer's answer to the Firefox-under-load finding in (7)
  below): when the 1.5 s timer fires more than 100 ms late (`LEAVE_TIMER_LATE_MS`) the sign-in yields one more task
  before settling, so an answer already queued wins; a wait that really ran out sets the mark
  `hana-early:leave-timed-out`, to count on sandbox-dev how often the window stays. The window still never leaves
  without the banners' answer; the saved copy is never evidence for leaving. After the re-check the extra task is
  a `MessageChannel` message, not a 0 ms timer (a background page holds a timer for a second or more).
  (h) *Re-check, same day (five lows):* an end-to-end case joins the real vault's signed question to the real API
  handler (revoked forgets, not revoked keeps, no counter moves); the expiry margin in (d); `docs/api.md` says where
  "changes nothing" and "signed" hold only with a condition (a share whose site was removed from the app is marked
  revoked by any share action before the signature check; the vault's own question cannot reach that, the gate
  refuses the site first); an entry's byte fields must each be their whole buffer; the message instead of the
  timer in (g).
- **Where the build differs from the design, and why:** (1) the path is kept as a salted hash, not sealed text: the
  vault only ever asks "is it the same path", and a path names a `sub`; (2) no separate index entry: the store's own
  key listing under the app's prefix is the index (`RecordStore.list`); (3) one added rule, "a wallet read as never
  opened shows no saved line"; (4) a disagreement with the on-chain check takes **all** of the copy's lines down (the
  entry is sealed as a whole: one wrong line means it is not this wallet's), while only the chains that differ are
  withheld from the check's own result; (5) the date is bound into the seal, and an entry dated ahead of the clock
  (10 minutes' leeway) is dropped; (6) two performance marks, not one: `hana-early:saved-read` and
  `hana-early:saved-lines`; (7) the end-to-end tests run in Chromium, as the other instant sign-in specs do. Tried
  on WebKit and Firefox on 2026-12-09: WebKit passed every run; Firefox passed alone and failed 3 of 10 runs of one
  test when the spec was repeated on all three browsers at once, each time because a real-time limit ran out on the
  busy machine and the sign-in fell back to its usual look (twice D990's 1.5 s read of the banners, so the window
  stayed and no card showed; once this step's read limit, which then counted from the read's start and now counts
  from the `chain` step).
- Rejected: keeping full addresses (a profile read would then give addresses for every identity that ever signed in,
  after the session ended); copy before the key (a planted entry would then be a direct loss); sending the copy to an
  opted-in page (the page must only ever get what two providers and the API agree on); a staff alert when the key
  disagrees (the copy is this browser's own, cheap to plant and cheap to be wrong after a derivation change before the
  address freeze: it would be noise); a new switch (one more thing to deploy and to forget).
- Address impact: **none.** Nothing here derives a key or a path, reads the wallet key, or changes what a sign-in
  sends to the contract, the API or the page. No contract, API or SDK change; every released SDK works with it.
- 2026-12-10, **removed by quiet sign-in piece 3 (D1009, decision 3)**, branch `feat/quiet-signin-card` (not merged,
  not deployed): the card shows no address any more, so the saved copy has no purpose. `saved-lines.ts` and
  everything that read, cross-checked or wrote a copy are deleted; nothing writes an `own|…` entry; every entry a
  browser still holds is deleted when a vault opens its store, whichever app wrote it. The copy's lines had also gone
  to the sign-in window while it stayed: the window now shows only the on-chain check's lines. The "look at again
  before mainnet" items of this entry go with it. Address impact: none.

