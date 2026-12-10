### D1013. Removing a passkey, the contract part: layout v7; and the smallest change that lets a passkey wallet have a backup (option A)
- Date 2026-12-10 · Status: **built, not merged, not deployed; option A and the two points the build raised decided by
  the Tech Lead on 2026-12-10; security review of PR 322 done (nothing blocking); the fix of what was found after it
  decided the same day and built** · Built: branch `feat/passkey-removal-contract` (`contracts/hana-signer`
  `src/retire.rs`, `links.rs`, `sessions.rs`, `passkeys.rs`, `migrate.rs`; `packages/core` the two action names and
  the shared vectors) · Docs: `contract-interface.md` ("Removing a passkey (v7)", "Changed in the removal upgrade"),
  `operations.md` ("Upgrading the signer to v7"), `architecture.md`, `security.md`, `api.md`, `passkey-spec.md`,
  `mainnet-readiness.md` 4.30 · Relates to D964, D966, D998, D1001, D1005.
- **What was built.** The contract part of D1005's design ("Removing a passkey: the design of its own piece"), as the
  layout after v6: `retire_root`, `cancel_retire_root`, the owner's `set_retire_delay_ms`, the maps `retired` and
  `wallet_sessions_from`, the setting `retire_delay_ms` (7 days after a migration and in a new deployment), the
  events `root_retiring`, `root_retired`, `root_retire_cancelled` (version `1.6.0`), `retirement` in `get_account`
  and `get_identity`, every refusal of the design with its text, and `migrate` from v6 (and from v5, v4 and v3
  through v6, each step by its own struct). Nothing user-facing: no API route, no page, no wording chosen. The one
  API file touched is generated: `apps/api/src/passkey/signer-panics.ts` (the list of the contract's refusal
  texts, which a test keeps equal to the contract's source), so the new refusals are never counted as a passkey
  verifier mismatch. The three refusals that calls existing before v7 can now give (`This sign-in was removed from
  its wallet`, `A wallet must keep one sign-in`, `This session was opened before a sign-in was removed, sign in
  again`) are the whole panic message, as the passkey verifier's are.
- **Address impact: none.** No path and no key derivation changes. A wallet's path is its root's
  `{scope_id}#{provider}#{sub}#{key_index}` before and after a removal; the MPC is asked for exactly the path it was
  asked for before. Tested: the backup of a removed passkey gets the same path and the same answer from the MPC, and
  every session opened before the upgrade derives the key it did before.
- **Option A (the Tech Lead, 2026-12-10).** The design said a removal "depends on the links piece": under v6 no
  passkey wallet can have a backup, so no removal could ever be asked for. Asked how to go on, the Tech Lead chose
  **A: the smallest links change in the same v7, as its own commit, with no new byte form.**
  - `link_identity` takes an ORDINARY passkey proof as `account_jwt`: the existing `link_account` preimage, the
    nonce being the proof's 32 bytes, `aud` `passkey:<scope_id>`. A registering proof is refused.
  - `cancel_link` and `unlink_identity` take an ordinary passkey proof as `jwt`, with the existing `link_change`
    preimage.
  - The NEW identity of a link stays a token (an email or Google backup).
  - **Not included, left to the links piece:** a passkey as the NEW identity, the sign-up backup (`signup_link`),
    and a passkey as `link_jwt`. So a passkey wallet gets its backup only after sign-up, by a second step.
  - Why no new byte form is needed: an ordinary proof's challenge already binds the signer account, the `aud` and
    the nonce, and the three preimages start with their own domain strings (`hana-id:link_account:v1`,
    `hana-id:link_change:v1`) which no session nonce shares, so a proof made for a session can't act on a link and
    the other way round. A proof made for Passport Home (`aud` `hana-home`) is refused by every one of these
    methods: its `aud` opens no session in the scope.
- **Decided while building (each follows the design; none changes it).**
  1. *The two cutoffs.* A session is refused when it was opened before the moment the removal took force (one
     opened in that very millisecond is kept), or at or before the last unlink on its wallet. The design said
     "below" for both; the unlink's boundary was decided afterwards (below).
  2. *`set_retire_delay_ms`:* between the link wait in force and 30 days; an increase applies at once, a decrease
     after the governance delay (as `set_issuer_key_delay_ms`). `set_change_delay_ms` now refuses a link wait longer
     than the removal wait (`The link wait can't be longer than the removal wait`), so "the removal wait is never
     shorter than the link wait" holds whichever setter runs. Event: the existing `delay_changed` with `which:
     "retire"`.
  3. *Views read a cut-off session as absent* (`get_session`, `get_session_opened`), as they read an expired one.
     `revoke_session` still works on it.
  4. *`unlink_identity` ends every session on the wallet's path opened before it*, the root's own included (the
     design's question 4: the contract can't tell whose sign-in opened a session, so it cuts by time). Through
     the API nothing looks different today: it already revokes the wallet's shares after an unlink it relays
     (D233), so those devices sign in again. The refusal gets an error code of its own with the API piece.
  5. *A removed root's kind frees its slot in the account* (`assert_room`). Under option A no passkey can be a NEW
     identity, so this can't be reached from outside yet; it is tested inside the crate and is there for the links
     piece.
- **What the build found.**
  1. `Sign-in method is not in this account` can't be reached in `retire_root` or `cancel_retire_root`: the root is
     looked up from the actor, so the actor is always in that account. The check stays as a guard.
  2. *Voiding counts active backups at the time of the call.* After an unpause every member that has not signed in
     since its wait waits again (the unlock floor). A `cancel_link` in that window on an account whose only other
     member is in that state voids a waiting removal. This errs on the safe side (the removal has to be asked
     again); the holder of a backup can't use it to do more than a cancel already lets them do.
  3. *A recorded removal always has a backup that stays active.* As first built this rested on the member whose
     call recorded it, and was wrong once that member left. **Found after the security review of PR 322 and fixed
     by the Tech Lead's decision of 2026-12-10 ("Found after the review" below).**
  4. *The relayer's function-call keys* need `retire_root` and `cancel_retire_root` on their method list when the
     API piece is built; until then only a full-access key or a user's own account can call them.
  5. *The removal wait after the upgrade is 7 days.* sandbox-dev's 10 minutes (design section 3) is a decrease, so it
     takes `set_retire_delay_ms` and the governance delay: a step of the upgrade (`operations.md`).
- **Decided by the Tech Lead, 2026-12-10, on the two points the build raised (both as recommended):**
  1. **The unlink cutoff also refuses a session opened in the same millisecond as the unlink** (`opened <=
     unlinked_at`). A block has one time, so "the same millisecond" is "the same block": the unlinked member could
     open a session in the block of its own unlink, before the unlink ran, and keep it for up to 7 days. The cost:
     any other sign-in to that wallet in the same block is refused once (`This session was opened before a sign-in
     was removed, sign in again`) and works from the next block. **The removal cutoff stays strictly "before":** at
     the moment a removal takes force the passkey can open nothing, so a session of that moment is a backup's and
     stays. Built, with tests at the boundary (one millisecond before: refused; the same: refused; one after:
     allowed); putting the old rule back makes two unit tests fail.
  2. **A waiting removal that a `cancel_link` voids just after an unpause (finding 2) is left as built.** It fails
     safe, and closing it would mean counting waiting members as backups, which the design refuses on purpose.
- **Open questions:** none.
- **Found after the review of PR 322 (2026-12-10), while adding the reviewer's check to the random-sequence test;
  the fix decided by the Tech Lead the same day and built.**
  - *The reviewer's point holds.* A stored removal that is due with no active backup would read as absent and, if
    a waiting member then became active before any call deleted it, take force dated in the past. The test now
    asserts after every call that no unrecorded removal is due, or will come due, with no active backup. It holds
    over the test's sequences and over one run of eighty (3,600 calls). No route to that state was found.
  - *A different state was found: nobody could open the wallet for one link wait.* The route: a removal is in
    force and recorded; the wallet has two backups, one that signed in (marked active for good) and one that
    became active by time but never signed in; the first leaves (`unlink_identity`, allowed because the other is
    active); the owner pauses and unpauses. The unlock floor then sent the remaining backup back to waiting until
    the floor (one link wait, `change_delay_ms`), and the passkey was removed, so no sign-in opened the wallet
    until then. It ended by itself and lost nothing, and it took the owner's pause and unpause.
  - **Decided by the Tech Lead, 2026-12-10: fix it in this layout.** Every member that is active at that moment
    (past its own wait and the unlock floor) is marked active for good, as its own sign-in would mark it, at two
    moments: when a removal's taking force is recorded (`note_removal`), and when a member leaves an account whose
    removal is in force (`after_member_left`). No new state (the member's existing `active` flag; event
    `identity_link_activated`). So a recorded removal always has a backup that no unlock floor sends back to
    waiting. **Accepted cost:** such a backup no longer waits again after an unpause. That wait is the floor's
    protection against a link added shortly before an incident; under a removal in force it could not apply to
    the wallet's last sign-in anyway.
  - *What else the mark changes (checked):*
    - *A waiting link is never marked.* Only a member past its own wait and the floor at that moment is. An
      attacker's link that is still waiting waits as before, and still waits again after an unpause.
    - *The mark gives its holder nothing new.* A member that is active by time can mark itself by signing in once;
      the mark only does that for a holder who has not signed in.
    - *`cancel_link`* already refuses an active member (`No such member`: unlink it instead); unchanged.
      *`unlink_identity`* is unchanged. *The unlock floor* no longer moves a marked member, which is the point.
    - *A second removal* cannot happen: a recorded removal is final and `retire_root` refuses for that wallet. A
      removal that was cancelled or voided marks nobody (nothing is marked while a removal only waits).
    - *Nothing is marked without a removal in force* (tested): a token wallet, a passkey wallet with no removal
      and one whose removal only waits behave as before.
    - *Storage and migration:* the flag is a byte that already exists in the account record; `migrate` and the
      layout are untouched (the v6 → v7 and v5 → v7 byte tests pass unchanged).
  - *Tests:* the route itself, through both moments; a member not active at that moment still waits after an
    unpause; no mark without a removal in force; the random-sequence test asserts after every call that a recorded
    removal has a backup active for good and now runs the sequence that found the route (eleven sequences).
    Removing either half of the fix fails the unit test; removing both also fails the random-sequence test.
- **Passport Home's table of sign-ins follows the v7 rules (2026-12-10).** `packages/web`'s
  `home-sign-ins.test.ts` pins the lines of `links.rs` its table is copied from; v7 changed one
  (`if j != root && j != member {` became `let holder = self.acting_root(&root, now); if j != holder && j != member {`),
  and the rule with it: once a passkey's removal is in force the root's power is the oldest active member's, and the
  last active member can't be unlinked. So the table changed, not just the pinned line: `get_account`'s `retirement`
  is parsed (`packages/core` `parseAccountView`), a removed passkey has no row, `mayRemove` follows `acting_root` and
  the keep-one rule, and the test now also pins the lines of `retire.rs`. Against a v5 or v6 contract the table is
  unchanged (no `retirement`, and no passkey wallet has a second sign-in there). No new wording was added: where an
  existing sentence would be untrue in a wallet made with a passkey, the row has no line. The words for a passkey's
  row, a waiting removal and a removed passkey are owed to the Tech Lead with the removal's pages.
  After the security review of the same day: a waiting Google account in a wallet made with a passkey keeps the
  warning "If you didn't set this up, don't add money to that wallet." alone, as a warning line (the existing
  sentence's second half; its first half names an email the wallet wasn't made with); no other dropped line was a
  warning. Follow-ups for the removal's pages: (1) once the passkey is removed the oldest sign-in can remove
  another, but no window offers it; (2) a waiting removal shows nothing in Home; (3) a removed passkey as the
  viewer reads as a disputed read, which can't happen while Home has no passkey sign-in: it gets its own state
  when Home gains one. The words for the six places were chosen the same day: D1017.
- **Tests.** Unit (`contracts/hana-signer/src/tests/email/passkeys/retire.rs` and `retire/more.rs`, 25 tests): every
  refusal with its exact text, by the passkey and by a backup; the wait, the unlock floor, a pause; recording and
  the views before and after; voiding; the cutoffs; the acting root; the delays; storage and payment; the v7 layout
  byte by byte; v6 → v7; v5 → v7 equal to v5 → v6 → v7; the design's vectors; and the invariants under eleven random
  sequences of 45 calls each. Ten deliberate faults put into the new rules were each caught by a test. Sandbox
  (`contracts/integration-tests/tests/passkeys.rs`): a removal by the passkey and one asked by a backup, end to end,
  with the backup opening the same path; the unlink cutoff; v5 → v7 directly and v5 → v6 → v7 on a deployment in
  use. Shared vectors: `packages/core/test/vectors/passkey-removal-v1.json`, written by an independent generator
  and read by both the contract's tests and `packages/core`'s.

