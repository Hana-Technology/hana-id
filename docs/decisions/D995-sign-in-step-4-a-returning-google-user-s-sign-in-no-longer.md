### D995. Sign-in step 4: a returning Google user's sign-in no longer waits for the email match when both NEAR providers say the account already has its own opened wallet; the match still runs, in the background; a staff switch turns it off. Also recorded: a 7-day stay-unlocked ceiling with the passkey contract upgrade, and three parked items
- Date 2026-12-09 · Status: **decided by the Tech Lead, 2026-12-09** (questions 1 to 3 below); built on branch
  `feat/signin-no-email-wait` (from `next` @ `df70f57b`; not merged, not deployed). The 7-day stay-unlocked ceiling is
  **decided, not built** (no code on this branch). Three items are **parked or deferred** (below) · Relates to D122
  (two wallets are never joined), D255 (a known identity signs in when the issuer can't answer), D263 (the two
  providers, the device's pin), D269 and D438 (the user directory row, the sealed address), D980 (the path reads
  beside google-match), D982 and D986 (instant sign-in's early check, whose two reads this shares), D990 (the window
  leaves at the chain step; its staff switch, which this one mirrors), D967 (a share never outlives its session),
  D964 and D966 (the passkey contract upgrade) · Docs: `architecture.md` "Sign-in step 4: the email match is not
  waited for", `security.md` "Sign-in step 4: the email match is not waited for", `instant-signin-spec.md` (the D995
  section, the 2026-12-09 line of "The stay-unlocked limits", Appendix B), `api.md` (GET /v1/app `lateMatch`; the
  issuer's google-match step 5, `link: false`), `operations.md` "Sign-in step 4: the email match in the background",
  `integration.md` and `apps/smoke/README.md` (timings), `apps/email-issuer/README.md`, `apps/e2e/README.md`,
  `roadmap.md`, `mainnet-readiness.md` 1.24 (e). `email-login-spec.md` is not changed: it is a batch spec (history);
  the issuer's current behaviour is `api.md`'s ·
  Number note: D991 was the highest on `origin/next` on 2026-12-09; D992 is taken on `feat/instant-signin-saved-copy`
  (not pushed), D993 is left for `perf/signin-api-cuts` and D994 is taken on `perf/signin-web-cuts`; PR 270
  (`feat/evm-preview-p3`) adds none.
- **The Tech Lead's goal, in their words (2026-12-09):** "make the sign in as fast as possible regardless on
  new/existing devices/browsers … tighten everything."
- **The three questions put to the Tech Lead, and the answer (2026-12-09), verbatim:**
  1. "Stop waiting on the email check for returning Google users whose own wallet two NEAR providers confirm? … The
     check still runs in the background"
  2. "If the background email check then disagrees, carry on to the user's own wallet and alert staff?"
  3. "Its off-switch: staff switch, or code constant?"
  - Answer: "for sign in speed decisions: OK on 1,2. Staff switch for 3."
- **From the same message, recorded here; no code for any of them on this branch:**
  - **The Cloudflare routing test is parked** until the move to company Cloudflare accounts (D404, D414, D417: the
    personal account stays on the free tier).
  - **"Sign-in first, email permission second"** (on a browser that has signed in here before, ask Google for the
    sign-in first and the email permission second) **is decided after measurements**: the Google legs are measured
    first; no decision yet.
  - **The questions for NEAR's MPC team wait**: no access to the team now. In the Tech Lead's words: "we don't have
    access to NEAR team at the moment but can try later" and "note this down for now, I will recall these questions
    when the opportune time comes". The seven speed questions are written down in `instant-signin-spec.md`
    "Appendix B: seven speed questions for NEAR's MPC team" (beside Appendix A's three). Status: **noted, not sent.**
- **Stay unlocked for 7 days: decided by the Tech Lead on 2026-12-09, not built.** Asked whether a 7-day
  stay-unlocked time is acceptable (today about 1 day, 23 h 50 min; a custody trade: a stolen, unlocked browser
  profile opens the wallet for up to 7 days instead of 1; done by raising the contract's session cap, not by a share
  outliving its session, which D967 refused; the unlock also checks the owner's "end every session" time; no address
  change), after being shown that Privy's default session is 30 days per app with an opt-in second factor re-asked on
  key use. The answer, verbatim: "ok for 4, go with your recommendation and yes to 7 days, going into same contract
  upgrade as passkeys." The recommendation accepted: 7 days as the contract's ceiling, shipped with the passkey
  contract upgrade (layout version 6); later, a per-partner setting under that ceiling, and a passkey confirmation for
  exports and large approvals. Address impact of it: none (a session cap, not a path or a key). `roadmap.md` has its
  row.
- **What step 4 does.** On an app with email login, a Google sign-in used to wait for the email issuer's
  `google-match` before anything else (2.4 s median on sandbox-dev, 2026-12-08). Now the vault, as soon as it has
  checked the Google token itself, asks each of the env's two NEAR providers alone for `get_identity` of that Google
  identity (the same two reads instant sign-in's early check makes: shared when it is on, so no request more; made by
  the sign-in itself when it is off: two view calls more). The sign-in **goes ahead without waiting for the match only
  when all of these hold**: (1) it is a plain Google sign-in (a Google ID token the vault checked, no `caseB` proof,
  no `as`, not an email token; a link task or a proof never runs this code); (2) both providers answered, each answer
  is this identity's (its key recomputed here), and each says `status: "own"` and `opened: true`; (3) both answered in
  time: before the access token's slot was read plus at most 300 ms (`STANDING_GRACE_MS`); (4) this device's pin was
  read and names no other root (no pin, or the identity itself; a pin that can't be read does not qualify); (5) the
  env has two independent providers; (6) the staff switch is on. **Everyone else waits exactly as before**:
  first-ever users, members, pending members, `caseB` sign-ins, wallets opened before the contract recorded `opened`
  and not yet accepted (they read `opened: false`), a disagreement, one provider failed or late, an env with one
  provider. A sign-in never changes its mind: once the awaited match has started it is waited for, whatever the
  providers say later.
- **The match is not skipped.** For a sign-in that went ahead, the same `google-match` request runs in the background
  with `link: false` (so the issuer can mint no link token and send no "linked" mail for it), with its own abort
  controller and its own copy of the relay keys, bounded at 30 s from its start, retried after a 429 or 503 inside
  that bound. So the user directory row, the `email_hints` refresh and the sealed address still happen. The sealed
  address reaches the session by the late-attach path record-only sign-ins already use; `at_login`'s sheet already
  waited for a late address, and the two readers that did not (the on-request sharing sheet and the identity token's
  mint) now wait for a match still in flight (only for this late match: a record-only app's `google-record` is
  unchanged). The background task has no access to the follow-up channel's writer: it can write no notice, open no
  window and show no screen, and nothing it answers changes the path or fails a sign-in that has its key.
- **When the background match disagrees** (question 2): the issuer says "join this account to an email wallet"
  (`case_a`), which two providers have just contradicted. The sign-in carries on to the user's own wallet; a token or
  a code challenge in the answer, if there were one, is dropped unused; nothing is shown. Staff are alerted by the
  issuer's own log: a warn-level line `late_match_disagrees` (request id, app, the decision; never the `sub`, the
  address or a token), which is the alert path the design names (`operations.md` says how to read it). No API change
  and no migration were needed for the alert.
- **One small issuer change.** `google-match` with `link: false` now prepares no code challenge for a non-hosted
  case A (it used to prepare one whatever `link` said): it answers the decision and the sealed address only. Checked
  first: no caller sends `link: false` except this background match and the issuer's own tests (the vault's awaited
  match always sends `true`; the sign-in pages, the SDK, the smoke pages and the e2e stack never call google-match).
- **`at_login` apps** get the wallet-ready speed-up; their window stays for the sharing sheet as before.
- **The staff switch** (question 3), built as D990's: `env_settings` name `late_match`, ON by default (no row is on;
  only a row with 0 is off); migration 0045 rebuilds `env_settings` and `env_setting_changes` to allow the name (rows
  kept, each copy checked before its DROP, the append-only triggers recreated); GET /v1/app sends `lateMatch: false`
  on the vault's read only when it is off; the vault takes only an exact `false` as off (a missing field, from this
  API or an older one, is on) and reads it from its newest answer when the Google token arrives and again when the
  providers have answered (the sign-in's background re-read of GET /v1/app, D990's, never awaited and never joined;
  so staff's off landing while the providers answer still counts); `admin <env> late-match:off --reason
  "<why>" [--yes]` and `late-match:on`, one audit line each; `instant-signin:status` and `check-instant-signin` show
  it; the API's deploy requires migration 0045 (written as 0044 at first; renumbered 2026-12-09 because D996's
  record of revoked shares, PR 281, landed first and takes 0044; the two touch different tables; with both in, the
  deploy pin names 0045 and so refuses while 0044 is pending, and `instant-signin:check --d1` requires 0040 to 0045). Off: the sign-in
  is exactly as before this decision (no standing
  read, the match awaited with `link: true`, the banners read after it).
- **Also sooner, for a sign-in that went ahead:** the wallet's banners read for the `leave` notice starts when the
  Google token arrives, on the identity's own path (it used to start after the match), when the device's pin names no
  other root and the early close is on; it is used only by a sign-in that went ahead, only if the path it then
  resolves is that same path, and only under 5 s old (`EARLY_PATH_MAX_AGE_MS`); otherwise, and after a failed early
  read, it is read at the chain step as before. `leave` is still written only with an answered read.
- **Measuring it.** A test app's `login()` timings gain `standing` (how long the two providers' answer took, on a
  sign-in that asked) and, on a sign-in that went ahead, `matchLate` (how long the background match took) when it
  has answered by the time the wallet is ready; `verify` no longer contains the match on such a sign-in. The vault
  frame sets performance marks `hana-match:asked`, then `hana-match:ahead` or `hana-match:waited`, then
  `hana-match:late` when the background match answers, and `hana-match:disagreed` beside it for a `case_a` answer
  (`LATE_MATCH_MARKS`; names only). **Expected saving** (to be measured on sandbox-dev after the deploy): about 2 s
  off both the window's close and "wallet ready" for a returning Google user on an app with email login (`verify`
  from about 2.4 s to about 0.3 s); nothing for first-time users, who lose nothing either (their wait ends on the
  providers' first answer, at worst 300 ms after slot 1's read).
- **What the partner's page can newly infer** (accepted with question 1; `security.md` lists it as a residual risk):
  on an app with email login, how soon Journear's card appears now tells the page, a few seconds before `login()`
  resolves, that this Google account already had its own opened wallet. The page learns the same from the address
  once signed in. The same bit reaches the page more directly as the gap between the `loginProgress` stages `token`
  and `chain` (about 0.3 s or about 2 s), with the early close off and for every released SDK too (PR 279's review).
- **Unchanged:** every token, signature and nonce check; the two-provider rule; the linking rules (an identity with a
  wallet never becomes a joiner; `both_wallets` never links); every limit. No contract change, no SDK change (released
  SDKs keep working: no new event, field or word), no new words on any screen.
- **As built: what differs from the design, and why** (the design is Part A of the internal "tighten" design of
  2026-12-09; each point is tested):
  1. **A sign-in that went ahead no longer fails when the access token's slot can't be read** (before: the awaited
     match threw `token_invalid`). The token is only for the background match now; failing a sign-in whose wallet two
     providers confirmed, for the directory's sake, would be a regression. `storage_unavailable` in that slot still
     ends a sign-in that has no key yet, as the design's V4 says.
  2. **A pin that can't be read does not qualify** (the design says "does not name another root"): unreadable is not
     "none"; D263 treats it the same way.
  3. **A hostile or wrong issuer token is dropped, not refused.** Before, a `case_a` token for a wallet holder ended
     the sign-in with `token_invalid`; a sign-in that went ahead never reads it (question 2: carry on to the user's own
     wallet). The issuer's warn line is the signal.
  4. **The issuer returns early for every `link: false`**, case B included (it could mint nothing there anyway), and
     warns on `case_a` whatever `linkable` says. No `late: true` field was needed: nothing else sends `link: false`.
  5. **`matchLate` is a duration only.** A disagreement is the mark `hana-match:disagreed` and the issuer's line,
     never a timing value.
  6. **The readers wait only for this late match** (`Session.emailArriving`): the identity token's mint and the
     on-request sharing sheet. The design asked to verify that every reader of the sealed address awaits a late one:
     `at_login`'s sheet did; those two did not, and now do (bounded by the match's 30 s; never a rejection). A
     record-only app's `google-record` is unchanged.
  7. **The switch is read twice** (the token's arrival and the decision), so an off that lands in between counts.
  8. **The banners read begins at the token's arrival, not at the qualifying answer** (it runs beside the providers'
     reads, so it has answered sooner); a failed early read is read once more at the chain step.
  9. **The background task settles at its stop even if its request ignores the abort signal**, so no reader can wait
     past the 30 s bound.
  10. **Two names join `LOGIN_TIMING_DETAILS`** in `packages/core` (`standing`, `matchLate`): additive; the SDK passes
      timings through by name and released SDKs are unaffected.
  11. **With instant sign-in off, the sign-in makes the two reads itself:** one `get_identity` more on each provider
      per Google sign-in of an app with email login; with it on, not one `get_identity` more. **Corrected after PR
      279's review** (this item said "nothing else" and "not one request more"): a sign-in that asks the providers
      and then waits also makes one `get_account` more, with either setting, because the banners read begun at the
      token is used only by a sign-in that goes ahead. Kept as it is (beginning the read later would cost every
      sign-in that goes ahead a round trip before the window is let go); counted by test and tabled in `security.md`.
      **No longer so since item 16 (2026-12-09):** the sign-in that waits now uses that read, so it makes no
      `get_account` more.
  12. **The test harness keeps the 300 ms grace on the test clock** (`TEST_STANDING_GRACE_MS`): its timers fire short
      waits on the next tick, which raced the grace; production's value is `STANDING_GRACE_MS`.
  13. **The address in other tabs and after a reload (PR 279's review, 2026-12-09; restated after the re-check the
      same day, which found this item's first wording wrong on how often and on what is lost).** The background match
      starts at the token and takes about 2 s; `login()` resolves at the key, about 7 s after the token: the match
      has normally answered seconds before the sign-in is reported, and its address rides in the result and the
      first saved record. The address is missing then only when the match outlasts the whole chain step (429 or 503
      retries, a slow Google userinfo, slot 1 late in the fallback flow). For that tail, only the tab that signed in
      knows an address is on its way. Two small changes in the vault, no new cross-tab message: (a) that tab does not
      cache a token another tab minted while its own address is arriving (`adoptBroadcastIdentity`); (b) a session
      with no address takes the one in its own saved record before a mint and before the sharing sheet
      (`takeRecordedEmail`), so a second tab that took the session up too early catches up without a reload. The
      first review's suggestion, broadcasting the late address, was not taken: it adds a message to the cross-tab
      protocol in `@hana-id/core` that older vault builds must ignore safely, and it cannot help a reload. **What a
      session without a sealed address loses** (checked in `apps/api/src/identity/email.ts`): not the email of a
      user who already shares it (the API falls back to the account's latest shared address, D441); it loses the
      sharing sheet (`requestEmailSharing()` answers `no_address` until the next sign-in, so a user never asked
      cannot be asked) and `emailStatus` reads `missing` instead of `not_asked` or `declined`.
  14. **The bounded hold (2026-12-09, built at the re-check's recommendation to close the tail).** In an app whose
      `identityEmail` is `on_request`, a sign-in whose background match has not answered when the wallet is ready
      holds its result for it, `ADDRESS_HOLD_MS` = 2.5 s at most, then resolves either way. 2.5 s is one more match
      round trip (2.4 s median, 2026-12-08): enough for the first retry after a busy answer, or a match that started
      late, to finish; the tail stays shorter than before D995, when the whole match came before the chain step. No
      cost in the usual sign-in. Placed after the window's last word, so the early close (D990) and the window are
      unaffected; a cancel, a sign-out, a newer sign-in and the sign-in's deadline end it at once, as any wait past
      the key; it never stops the match, whose late answer is still attached. Not held: the setting off or absent
      (no reader needs the address), `at_login` (the vault already waits up to the match's 30 s before its sheet),
      a sign-in that waited for the match, `late_match` off. **Differs from the request in two points:** `at_login`
      is left out for the reason given (holding there would only delay saving the session); and the hold is
      measured by two marks, `hana-match:held` and `hana-match:released`, not by a timing detail, because the
      port's timings record has no room for another name (`TIMINGS_MAX_KEYS` = 48, which released SDKs enforce;
      after D994's two names the list is exactly full). **Hard condition, recorded:** before any change that
      resolves `login()` before the key, or cuts the chain step to under about 3 s, this hold (or the issuer keeping
      its answer for the session) is what protects the address and must be re-examined first; today the chain
      step's length is what makes the gap rare. **Left open:** a match that outlasts the chain step and the hold,
      on a page that then leaves (item 13's loss, for that session).
  15. **An existing open point, recorded here because the re-check found it unrecorded: apps without email login.**
      There the address comes from `google-record` (D269, D438), which starts only after `/v1/login` succeeded, and
      only the `at_login` sheet waits for it: a token or `requestEmailSharing()` asked in the roughly 2 s after
      `login()` finds no sealed address, and a page that leaves in that time has none for the session. Older and
      wider than step 4, not changed by it. The same hold, or the readers' wait (`Session.emailArriving`), would
      close most of it: for the Tech Lead to decide; not built here.
      **2026-12-10 (D1006, branch `feat/signin-cuts-4-6`, not merged):** the Tech Lead asked for `google-record`
      earlier. Built: its address is readied while the user is at Google (one empty `OPTIONS`), so the record's
      request is shorter by a connection and a preflight. Not built: sending the record before `/v1/login`
      succeeded, which D269 rules out; D1006 puts that choice to the Tech Lead. The gap is shorter, not closed.
  16. **2026-12-09, branch `perf/signin-cuts-2` (asked for by the Tech Lead as "read the wallet's banners when the
      token arrives, for every sign-in"; not merged, not deployed).** The banners read for `leave` was begun early
      only for a sign-in that went ahead; every other sign-in read the path, waited, then read the banners. Now:
      (a) a sign-in that waited for the match keeps the read the token's arrival began (the code dropped it) and
      uses it under the rule of this decision, unchanged: the very path and identity it resolved, at most 5 s after
      the read began (`EARLY_PATH_MAX_AGE_MS`); (b) a sign-in with no such read (an app without email login, an
      email-code sign-in, step 4 off, one provider, or a kept read that is another identity's or too old) begins one
      beside its path read (`bannersBeside`), under `startAhead`'s conditions exactly: the window can be let go (the
      follow-up channel, the early close on, no `at_login` sheet) and the device's pin, read there, names no other
      root; used under the same rule. **No condition was widened and no check moved:** the path, the identity, the
      pin check and a member's confirmation are decided by the same reads as before; a link made now still reads
      nothing early; a banner is at most as old as this decision already accepted. **A failed read** was at first kept as it
      was (retried only by a sign-in that went ahead); the Tech Lead then decided the retry for everyone: item 17.
      **The cost:** one `get_account` that is not used when the path turns
      out to be another root's (a member on a device with no pin) or the sign-in fails at its path read; one
      `get_account` fewer for a sign-in that asked the providers and then waited (item 11). **Expected saving:** the
      window is let go one provider read sooner for the sign-ins of (b), and for (a) the banners are already there
      when the path is: about 0.2 to 0.25 s each, the speed audit's estimate from sandbox-dev's read times, **not
      measured** on a deployed env. Nothing changes for a sign-in that went ahead. **Tests:**
      `vault/signin-cuts.test.ts` (the read is on the wire while the path read is still unanswered; 5,000 ms used and
      5,001 ms read again, on the test's clock; an awaited match at, under and over the bound; a link; another
      identity; a pin naming another root; an unreadable pin; the early close off; `at_login`; no follow-up channel;
      the user switching to an email that is an active member of the Google identity's wallet), every race-looking one with `{ retry: 0 }`; `match-not-awaited.test.ts` "every
      read counted" (a sign-in that asked and then waited now makes no `get_account` more than with step 4 off); `window-leaves.test.ts`
      unchanged and passing. **Mutation checks, by hand:** 15 single changes to the conditions (each age check, the bound by one
      millisecond, the path and identity comparisons, the pin rule, the three conditions for beginning a read,
      dropping the kept read again): 14 failed a test; 1 changed nothing observable: the identity comparison at the
      point of use, which stands behind the same comparison made when the kept read is chosen. **Corrected after PR
      293's review:** the first text gave the wrong reason ("the path contains the identity"). It does not always:
      a read kept for the Google identity G, then an awaited match after which the user signs in with an email E
      that is an active member of G's wallet, is G's path with another identity, and the banners depend on who asks.
      One of the two comparisons must stay; both are kept. A test was added for exactly that sign-in, and removing
      both comparisons fails it (removing the first alone fails it too).
      **Address impact: none** (a view read begun sooner; no path, key or derivation input).
  17. **2026-12-09, branch `perf/signin-cuts-2`, after PR 293's review (the Tech Lead's decision): a failed banners
      read is made once more, for every sign-in.** Until now only a sign-in that went ahead read once more (the
      first text of this decision); every other sign-in kept its window after one failed read. Now any sign-in's
      failed read, whether begun at the token, beside the path read or at the chain step, is followed by one more
      `get_account` for the same path and identity, under the same conditions, and no third. It is inside the
      existing wait for `leave` (`LEAVE_BANNERS_WAIT_MS`, 1.5 s from the chain step): a second read that fails, or
      has not answered by then, keeps the window as before, and `leave` is still written only with an answered
      read. No word on any screen changes; what changes is that one provider hiccup no longer keeps a window open
      until the key. **Tests:** `vault/signin-cuts.test.ts` "a failed banners read is made once more" (once failed,
      twice failed with no third read, a read first made at the chain step once and twice failed, a second read
      still unanswered when the wait ends, on the test's clock), `window-leaves.test.ts` (one failure now leaves; two
      keep the window) and `match-not-awaited.test.ts` (unchanged). **Mutation checks, by hand:** 4 single changes
      (no retry and two retries, for a begun read and for a chain-step read): all 4 failed a test, one only after a
      test was added for it. **Address impact: none.**
      **After the re-check of PR 293 (2026-12-09, branch `perf/signin-cuts-3`, one low finding).** "Inside the
      existing wait" was true of the second read's use, not of its sending: the retry fired from the first read's
      failure with no look at the sign-in, so a first read that failed late (after a cancel or a failure, after the
      key arrived, or after the 1.5 s ran out) still sent a second `get_account` whose answer nothing could use. Now
      the second read is not made once the sign-in has ended (`aborted`), the wallet is ready (`leaveClosed`) or the
      `leave` slot is settled (`leaveSettled`, set by `settleLeave`). Tests in `vault/signin-cuts.test.ts` "the first
      read fails late" (held then failed while still waiting: retried; after a cancel at the chain step; after a
      cancel before it; after the wait ended; after the key arrived: no second read). By hand: removing the whole
      guard fails three tests, removing the settled-slot check fails one, refusing always fails six; removing the
      ended-sign-in check or the wallet-ready check alone changes nothing observable, because a cancel and the key's
      arrival both settle a reserved slot (they are kept for a sign-in that never reserved one). Address impact:
      none.
- **Tests.** Vault: `standing.test.ts` (the rule) and `match-not-awaited.test.ts` (who goes ahead, every excluded
  case, the late answer, R1 to R10 and N1 to N6, the fallback flow, `at_login`, the switch, instant sign-in on), each
  race-looking test with `{ retry: 0 }`. Issuer: `google-match.test.ts` "link: false" (7 tests). API:
  `migration-0045.test.ts`, `instant-signin.test.ts` (`lateMatch`). Scripts: `admin-instant-signin.test.ts`,
  `instant-signin-check.test.ts`. End to end: `apps/e2e/tests/signin-no-email-wait.spec.ts` (three browsers; a fixed
  delay on google-match, never a hold). **Mutation checks, by hand** (2026-12-09): 39 single changes to the rule
  (`standing.ts`), its call sites in `login.ts`, the readers in `vault.ts` and the switch in `early-wire.ts`: 36
  failed a test; 3 changed nothing observable, each a second check behind the agreement check (with the two answers
  equal in every field, "own on the first provider only" and "opened on either" decide the same), and the two
  combined changes that remove the agreement check as well failed a test. Two of the 36 failed only after a test was
  added for them (a late `storage_unavailable` must not mark a finished sign-in ended; no banners read begins when
  the pin names another root). **After PR 279's review:** four tests in `linking.test.ts` whose subject is the
  awaited match (D255's known identity with the issuer unreachable and with the email permission declined, G-L2's
  `storage_unavailable`, case B without a token) had moved to the went-ahead path because that file's tabs have two
  providers; they run with step 4 off again, and the two changes they exist for (dropping `g.opened` from D255's
  "known"; dropping the awaited `storage_unavailable` throw) each fail a test again. The other sign-ins that go
  ahead in `linking.test.ts` and `early-display.test.ts` are setups whose subject is not the match. Eight tests
  added to `match-not-awaited.test.ts`: the late answer after a sign-out, after another identity signed in and with
  another session's record in place; the two second-tab cases and `takeRecordedEmail`'s guards; every read counted
  for both kinds of sign-in, with instant sign-in off and on. A ninth after merging D994: its `accessRead` and
  `matchRtt` are reported only by a sign-in that waited. Ten more single changes by hand: nine failed a test;
  one changed nothing observable (`takeRecordedEmail`'s first check only saves a read; the check after the read
  decides). **The bounded hold** (item 14): thirteen tests in `match-not-awaited.test.ts` (held until the answer,
  with the address in the session, its record and after a reload; the bound to the millisecond; nothing held in the
  usual sign-in, with the setting off or absent, for `at_login`, or with `late_match` off; the window's notices
  written before it; a cancel, a sign-out, a newer sign-in, the sign-in's deadline and the match's own end during
  it), each race-looking one with `{ retry: 0 }`. Ten single changes by hand: nine failed a test; one changed
  nothing observable (the hold's own abort listener: an abort also stops the match, whose end ends the hold a
  moment later).
- Address impact: **none.** Nothing here changes a path, a key, the derivation or a contract's code.


Amends: D967
