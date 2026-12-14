### D1005. Four passkey decisions of 2026-12-10, and the design of the piece that removes a passkey
- Date 2026-12-10 · Status: **(a) to (d) decided by the Tech Lead; the removal piece designed, not built; its ten
  questions decided the same day, all as recommended; the design's security review done and its six points taken
  into the text; three more points decided the same day, and the last four after that; nothing left open** · Built: nothing (docs only, branch `feat/passkey-removal-design`) · Docs: `passkey-spec.md`
  ("Removing a passkey: the design of its own piece", and the lines that called these points open), `api.md`,
  `operations.md` ("Passkey brakes") · Relates to D964, D966, D972, D999, D1001, D1003, D1004.
- **Decided by the Tech Lead, 2026-12-10:**
  - **(a) The text "This session lasts longer than Journear accepts" is approved** (`403 session_too_long`, D1004).
    It was the one new partner-facing text PR 292 waited for. PR 292 and PR 295 go into `next`.
  - **(b) `retired` and `retire_delay_ms` stay out of contract layout v6.** Removing a passkey is built soon, as a
    piece of its own with its own review. This closes D1001's question 4 on the reviewer's side: a later `migrate`
    appends the state, and v6 freezes nothing nobody has designed. The reviewer's condition stands: no real user's
    passkey wallet before the removal's layout is deployed.
  - **(c) Auto-approve consents stay at 24 hours** although a session may last 7 days (D999's open point, D1001's
    question 6, D1004 item 5). `maxConsentMs` does not move with the session cap.
  - **(d) A staff passkey stop or clear takes a required `--reason` and writes an `app_changes` row.** The exact
    wording the partner reads goes to the Tech Lead before it merges. Not built; three wording options are in the
    design ("Staff's part"), option A recommended.
- **The removal piece, designed** (`passkey-spec.md`, the section named above; this entry is its summary and the
  spec is the text to build from):
  1. **Bytes.** No new challenge, proof or preimage form. Two new actions of the existing `link_change` preimage,
     `retire-root` and `cancel-retire-root`, with the preimage's `member` field carrying the **actor's** identity
     key (the root's own when the passkey signs, the backup's when a backup signs). A passkey takes part with an
     ordinary proof only; a registering proof is refused. Worked vectors are in the spec (four nonces and two
     passkey challenges from fixed inputs) and become `packages/core/test/vectors/passkey-removal-v1.json`. This
     answers the removal half of the spec's "To confirm" 22.
  2. **Layout.** Not v6. The removal needs a passkey wallet to be able to have a backup, which no deployed or built
     contract allows (links with a passkey party are not built), so it follows or joins the links piece: v7
     together with links (recommended), or v8 after. It adds two maps and one setting and rewrites nothing.
  3. **Who.** The root passkey or an active backup may ask and may cancel. Never staff, a partner or the owner. It
     needs an active backup when asked and when it takes force, and voids itself if the last one goes: no sequence
     of calls leaves a wallet with no sign-in.
  4. **The wait.** `retire_delay_ms`, 7 days in production (D966), between the link's wait and 30 days, owner-set
     under the governance delay, never applied to a removal already waiting. A cancel is immediate.
  5. **Open sessions (new, against the earlier text).** When a removal takes force, every session on that wallet's
     path opened before that moment is refused, the backup's included; the backup signs in again. This closes the
     hole the review of PR 292 named: under v6 a direct caller's session can last 7 days, so a copied passkey would
     otherwise outlive its removal by a week.
  6. **A thief with one device** who holds the passkey can already move the money, can cancel the user's removal
     and remove the backup; cannot shorten a wait or survive a removal that lands. One who holds only the backup
     can ask for a removal and cannot hurry or hide it; the holder has 7 days to keep the passkey and remove the
     backup.
  7. **Replay.** Each proof works once (every step bumps the epoch the nonce commits to), for one action, scope,
     deployment and actor, and only while fresh. Someone who resends a seen proof does what its maker meant, once.
  8. **Storage.** The caller of `retire_root` pays for the entry and for the bytes the settling will add; sponsors
     pay nothing; nothing is refunded on a cancel, as for every freed byte today.
  9. **API and SDK.** `POST /v1/link/retire` and `/v1/link/retire/cancel` behind `PASSKEYS`; the account read
     gains `retirement`; the request and the cancel happen in Journear's window, and a partner's SDK only gains a
     field to show.
  10. **Staff.** Read-only; a playbook for a disputed removal; and (d) above.
  11. **Not in it:** links and the sign-up backup, removing a Google or email root, a second passkey, a one-step
      replacement, any staff power over a removal, `PASSKEYS` going on.
- **2026-12-10, later: the Tech Lead decided all ten questions, each as recommended.** So: removal goes in with
  links as layout v7; a removal ends every open session on the wallet, the backup's too; the passkey may ask for
  its own removal when an active backup exists; the same session hole is closed for an unlinked member in this
  piece, as its own commit; no refund on a cancel; Passport Home may cancel a removal and may not ask for one; the
  staff `--reason` and `app_changes` change is built now as its own small PR; the partner reads wording A
  ("Journear paused passkey sign-in for this app. Other ways to sign in still work. Reason: …" and "Journear turned
  passkey sign-in back on for this app. Reason: …"); `retire_delay_ms` is 10 minutes on sandbox-dev; no contract
  limit on requests, the API's link limits apply and a wallet with more than three requests in a day raises a
  security event.
- **2026-12-10: the staff `--reason` change is built** (question 7), branch `feat/passkey-staff-reason`, PR 299, head
  `98601abf`, not merged: `passkey:stop:set` and `passkey:stop:clear` take a required `--reason` and write an `app_changes`
  row (`passkey.stop_set` / `passkey.stop_cleared`, detail `{ reason }`) in the same write as the stop's row, with
  wording A. Settled in the build: clearing a stop that was not in force (an ended automatic stop, a deleted app's)
  writes no row, since nothing was turned back on; the reason is refused when empty, all spaces, over 200
  characters or not one line of plain text (a line break, a control, bidi or zero-width character; added after the
  PR's review, head `ca7c536f`), is stored NFC-normalised and is said once; no other row's wording changed.
- **2026-12-10: the security review of the design** (PR 297 at `8154f525`) recomputed the bytes and vectors (all
  match), agreed with all ten recommendations, and asked for six changes to the text. All six are made in the spec
  section, each marked "review, point N". No vector changed. In short:
  1. **A removal does not take the wallet's key back.** The key of a path never changes, and whoever opened the
     wallet with the passkey was sent the private key. A removal stops new sign-ins and new derivations, nothing
     more. The spec's sections 2 and 4 now say so, and no longer say "cannot survive a removal" or "the copy stops
     working" without that limit. The same holds for an unlinked member.
  2. **Taking force bumps no epoch and is a function of time.** The first text settled a removal at the start of
     the next call and bumped the epoch; a refused call undid the settling, so a page could loop on `Wrong epoch`.
     Now: in force when recorded, or when `now >= max(effective_at_ms, changes_unlock_floor_ms)` with an active
     backup; the record (`in_force_at_ms`) is written only by a call that succeeds and no refusal depends on it.
  3. **A session's cutoff is the removal's own time, read from its `Retirement`**, not the noticing call's `now`;
     the refusal writes nothing. The root's key comes from the stored path's first three parts (scope ids,
     providers and subs can't hold `#`; confirmed in the code). `wallet_sessions_from` is now only for question 4.
  4. **The pause.** Both methods are refused while paused and the 7 days keep running; the links' floor applies.
  5. **Who is told.** The notice reached only the asker, only on the relayed path, and "D961's path" is not a mail
     (it is the window's notice). The spec now says exactly who learns what and when; the code mail's wording is
     bound to the action the issuer itself computes the nonce from; the partner field is read from two providers.
  6. **Home, re-adding, the two waits.** A Home cancel carries `aud` `passkey:<scope_id>` and resolves the scope
     with `session_scope`, never `exit_scope`: it is vector 3; a `hana-home` proof fails for both actions. "Home
     may cancel, not ask" is kept by Journear's pages and API, not by the contract, and the spec says so. A removed
     root can never rejoin. `retire_delay_ms` can't fall below `change_delay_ms` from either setter.
- **2026-12-10: three more decisions by the Tech Lead.** (1) When a user removes a passkey because it may have been
  copied or stolen, the flow tells them plainly to move their money to a new wallet: removal does not make the
  wallet safe. The exact wording goes to the Tech Lead before merge (three options in the spec, plainest first;
  recommended "Removing this passkey does not make this wallet safe. If someone else may have it, move your money
  to a new wallet now."). (2) The pause: the floor rule only; paused time still counts toward the 7 days. (3) A
  removal request notifies every other active sign-in of the wallet, not only the asker.
- **2026-12-10: the review of the revised design** (PR 297 at `2c2ab5c5`) found it ready to build from and accepted
  the Home framing, with two additions, both now in the spec. (a) A view can say "in force" and later "waiting"
  again (due but not recorded, then a pause and an unpause): the window, Home and the partner field
  `passkeyRemoval` treat a removal as final only once `in_force_at_ms` is recorded, and the views and the field
  say which. (b) The path with no mail is the attacker's path: the email issuer sends the notices when it issues a
  token whose declared action is `retire-root`, which covers an email asker who then calls the contract directly;
  a Google asker on the direct path still needs a chain watcher, and `mainnet-readiness.md` row 4.30 says so. The
  random-sequence test reaches "no active backup when due" both ways.
- **2026-12-10: the last four points, decided by the Tech Lead, each as recommended.** (1) The "move your money"
  line is wording A: "Removing this passkey does not make this wallet safe. If someone else may have it, move your
  money to a new wallet now." (2) It shows on every removal screen. (3) The Google asker's direct path, which
  notifies nobody because nothing watches the chain, is accepted for testnet; `mainnet-readiness.md` row 4.30
  blocks mainnet until a chain watcher exists or the Tech Lead accepts the limit in writing. (4) PR 299's two build
  choices are confirmed: no history row for clearing a stop that was not in force, and the short titles "Passkey
  sign-in paused by Journear" / "Passkey sign-in turned back on by Journear". Nothing in the removal design is
  open now. What remains is ordinary: the Tech Lead sees every user-facing sentence in screenshots before it is
  switched on, and row 4.30 before mainnet.
- **2026-12-10: a standing rule from the Tech Lead: user-facing text is as short as possible; users skip long
  text.** For the removal design the spec now lists shorter options for every line a user sees, shortest first,
  none dropping a safety fact (section 6, "Shorter options"). **None is chosen.** For the "move your money" line the
  shorter candidates are "Someone else may have this passkey? Move your money to a new wallet. Removing it won't
  make this one safe." and "Removing this passkey won't make this wallet safe. If someone else may have it, move
  your money to a new wallet."; wording A stays the decided text until the Tech Lead picks.
- **2026-12-10: the Tech Lead chose the shorter line (S2). The decided "move your money" text is now:
  "Removing this passkey won't make this wallet safe. If someone else may have it, move your money to a new wallet."** It replaces wording A (point 1 of the last four, above). It still shows on every removal screen. The other
  eleven shorter options stay unchosen until the removal piece is built.
- **The questions as they were asked** (each with its recommendation in the spec's table): 1 one upgrade or two
  (together, v7); 2 a removal ends every open session on the wallet (yes); 3 the passkey may ask for its own
  removal (yes); 4 close the same session hole for an unlinked member in this piece (yes, as its own commit); 5 no
  refund on a cancel (agree); 6 Passport Home may cancel but not ask (yes; superseded for Home's route on 2026-12-11 by D1028: "may not ask"
  means Home's route may not ask, and Home's passkey row opens the sign-in window for one scope, which asks through
  the app's route); 7 build the staff `--reason` change now
  as its own small PR (yes); 8 the partner-facing wording A, B or C (A); 9 `retire_delay_ms` on sandbox-dev (10
  minutes); 10 no contract limit on requests, the API's link limits plus a security event past three a day (yes).
- Address impact: none. A removal changes who may open a wallet, never its path: the path keeps the removed
  passkey's `sub` for good.

Superseded by: D1042: question 6 (Passport Home may cancel a removal and may not ask for one): Home has its own route, `POST /v1/home/link/retire`, for a backup sign-in to ask (the Tech Lead, 2026-12-11)
