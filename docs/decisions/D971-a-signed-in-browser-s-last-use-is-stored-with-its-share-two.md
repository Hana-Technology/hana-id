### D971. A signed-in browser's last use is stored with its share: two times, one a page can't move; a quiet tab's wake is nobody's use; auto-approve needs a person's press every 2 hours, and asks in the approval window when there is none; SDK 0.5.3
- Date 2026-12-04 · Status: **built; the design choices below are the build's own, not the Tech Lead's, and are put
  to the Tech Lead with the change** (what the Tech Lead decided is D967 item 3: store a last-use time, so that Home's
  "Last opened or approved here" and the auto-approve sessions' 2-hour person check come back). **Choices 3 and 8
  were decided by the Tech Lead on 2026-12-07 and are replaced by the dated block near the end; choices 9 and 11
  fell away with them.** · Built:
  `apps/api/migrations/0038_share_last_use.sql`; `apps/api/src/vault/shares.ts` (`insertShare`, `advanceShare`),
  `endpoints.ts` (`wake`), `message.ts`, `consent-store.ts` (`consentStatus`, `personRecent`, the register's counter
  move), `apps/api/src/home/devices.ts` (`lastUsedAt`); `packages/core` (`AUTO_APPROVE_PERSON_MS`, `vaultPayload.wake`);
  `packages/web/src/vault/vault.ts` (`unlockCall`, `maybeTouch`, `confirmConsent`, `tryAutoSign`, `personHere`;
  `endIfNobodyThere` until 2026-12-07);
  `packages/web/src/client/user-messages.ts` · Docs: `security.md` ("How long a browser stays unlocked"),
  `architecture.md`, `api.md`, `integration.md`, `operations.md` (the combined deploy steps), `mainnet-readiness.md`
  (row 1.24), `roadmap.md`, `system-overview.md`, `instant-signin-spec.md` · Relates to D55, D112, D539, D610, D663,
  D690, D967 · Number note: D969 is reserved by PR 209; D971 appeared on no remote branch or open pull request on
  2026-12-04.
- What is stored: two times on `vault_shares`, each the API's own clock, each written only inside the statement a
  signed vault call already runs (no new statement, no index, nothing per request):
  - `last_opened_at`: the sign-in, then each page load's unlock.
  - `last_approved_at`: the sign-in, an approval a person pressed (the touch after it, at most one per 10 minutes and
    tab), and an Allow of auto-approve (the consent's register).
  Nothing else writes either: not a quiet tab's wake, an auto-approved request, a status read, a share check, an
  identity token, a consent's stop, or a sign-out.
- **Choice 1: two times, not the one column D967 names.** A page can open the app by itself (it can reload, or put
  the vault's frame on the page again), and neither the API nor the vault can tell that from a person opening it. So
  a time that an opening moves can't be the proof that a person is there, and a time that only presses move can't
  say when the app was last opened. Passport Home shows the later of the two; the person check reads
  `last_approved_at` only.
- **Choice 2: a page load is not a person, for the auto-approve check** (the conservative reading; D539 as it ran
  before D967 did count one, because the unlock slid the idle limit). What it costs: a user who comes back to an app
  with auto-approve on, more than 2 hours after they last pressed anything, is not auto-approved on the strength of
  having opened the page. The alternative, counting a page load, would let any script on the partner's page keep
  auto-approve going all day with one hidden frame.
- **Choice 3 (replaced on 2026-12-07 by the milder alternative named at its end; see the dated block): with no
  recent person, a covered request ends the session** (the conservative reading of D539:
  "auto-signing stops, and the session ends"): the key is zeroed, the record deleted, the share revoked, and the user
  signs in again. The API says the consent is `'idle'` (not `'revoked'`: it stands); the vault ends the session only
  for a request the consent would have signed with nobody asked. Any other request goes to the approval window, and a
  press there is a person's use: auto-approve works again after it, under the same consent. **The milder alternative,
  for the Tech Lead to choose if preferred:** never end; ask the covered request in the approval window too, so one
  press brings auto-approve back with no new sign-in. It is as safe against a page acting alone (nothing is signed
  without a press either way) and is one branch in `endIfNobodyThere`; it leaves the key in the tab's memory and the
  share alive where this choice removes both.
- **Choice 4: the limit is 2 hours, or the app's idle limit when that is shorter** (`AUTO_APPROVE_PERSON_MS`, in
  `@hana-id/core/home`, one number for the API and the vault). D967 says "2-hour"; before D967 it was the app's idle
  limit, whose default was 2 hours. Not a setting.
- **Choice 5: a quiet tab's wake is told apart from a page load, and counts as nobody's use.** The vault sends
  `wake: true` on `POST /v1/vault/unlock` and signs it under its own action name, so the flag can't be added to or
  taken off a signed request. The API then moves the counter and hands back the key as for any unlock, but slides no
  idle limit and writes no time. Why: any request from the partner's page wakes a quiet tab, so before this change a
  page could keep an idle-limited share alive for its whole day by asking every two hours. A wake is refused, as any
  unlock is, once `idle_until` has passed, and that now moves only when the app is opened or an approval is pressed;
  the session then ends with a new sign-in, as before PR 200.
- **Choice 6: the app's own idle limit still counts a page load as use** (D55, unchanged). A page that reloads
  itself can therefore still keep an idle-limited share alive; only the auto-approve check is proof against that.
  Changing it would sign out people who read without approving, on every app with a short idle limit: a product
  change, not made here.
- **Choice 7: an Allow counts as a person's press.** It is pressed in Journear's own window, and without it a consent
  granted on a sign-in older than 2 hours would be idle from its first second.
- **Choice 8 (replaced on 2026-12-07: `'none'` mode now has the rule; see the dated block): `'none'` mode is not
  checked. A known limit, not a safe default.** There is no share to hold a time; a
  consent there lives in one tab's memory and ends with the tab, and a tab kept busy by covered requests was never
  ended early (D539's own note). What did change: migration 0036 raised every app's session length to 23 h 50 min,
  `'none'`-mode apps included, so a page that keeps sending covered requests is now auto-signed with nobody there
  for up to 23 h 50 min, where it was 12 h. Whether `'none'` mode gets a 2-hour rule of its own (in the tab's memory,
  since there is no row to hold it) is with the Tech Lead; nothing is built.
- **Choice 9 (fell away on 2026-12-07: nothing ends, so nothing is held back; its last sentence stands): the vault
  holds an end back, never brings one forward.** While the tab itself saw a press within the
  limit, a covered request is asked in the approval window and nothing ends; the request right after an approval
  waits for the touch on its way and asks again. Nothing the tab remembers ever lets a request be auto-signed: only
  the API's `'active'` does.
- **Choice 10: the first approval after any unlock is told to the API at once**, not up to 10 minutes later (an
  unlock used to stand in for a touch; it proves no person now).
- **Choice 11 (fell away on 2026-12-07: no request is refused for want of a person): the request that ends the
  session is refused with 4100** (as a request to a signed-out session is,
  and as a refused wake's request is), with `sessionExpired` and no new disconnect reason. A reason of its own, with
  its own sentence for the user, would be an addition to the SDK's types; not made here.
- **After PR 210's security review (2026-12-04), the touch that tells the API of a press was changed**, because a
  press inside a tab's 10-minute window was never reported: with a touch at 0 and a press at 9 minutes in one tab, a
  covered request in another tab at 2 h 05 ended the session 1 h 56 after the last press. Now:
  - a press inside the window is reported by **one delayed touch at the window's end**. Chosen over sharing the
    press between tabs, which would only have held the end back in tabs open at the time, and asked in a window
    where auto-approve was due;
  - a touch is given up after 15 seconds (it had no limit, and held the app's lock); one the API gave no answer to
    (the network, the time limit, a 5xx, a 429) is sent once more after 30 seconds, a refusal it did answer with (a
    400, 401 or 403) is not; after either the next press sends at once (a failed touch used to start the 10-minute
    window all the same);
  - while the API's last word on the consent is `'idle'`, a press is reported at once;
  - **the property kept: a touch is only ever sent for a press.** The delayed touch is armed by the press (or by
    that press's own unanswered touch, once), never re-arms itself, and reports nothing once the press is more than
    10 minutes old. That age is checked when the touch is started and again under the app's lock just before each
    attempt is signed (added at the review's re-check: the wait for the lock has no limit of its own). The API's
    time is therefore never later than a real press plus 10 minutes plus the call's 15 seconds, plus whatever the
    network does to a request already sent: the 2 hours are "give or take 10 minutes" (long when a delayed touch
    reports a press; short when the tab closes or its touches fail first).
  The same review's two open questions are with the Tech Lead and not built: choice 3 (sign out, or ask once) and a
  2-hour rule for `'none'` mode (choice 8). A cost of choice 3 as built, stated here because the first text left it
  out: after the new sign-in the user must also allow auto-approve again (the consent belonged to the sign-in that
  ended).
- **2026-12-07: the Tech Lead decided both open questions ("milder, and yes"). Both are built** (same branch, PR
  210; not merged, not deployed).
  1. **Choice 3 is replaced by its milder alternative: the person is asked, and nobody is signed out.** While the
     consent is `'idle'` nothing is auto-signed, and a request it would have covered goes to the normal approval
     window, like one it doesn't cover: no consent screen, no note (since the next dated line, one line saying that
     auto-approve is paused). One Approve there signs that request, is told to
     the API at once, and auto-approve works again under the same consent, with no sign-out, no new sign-in and no
     new Allow. A Decline, or a window nobody answers, is no press: the next covered request is asked again. **This
     replaces D539's "and the session ends" for this case**; D539's rule itself stands (an auto-signature refreshes
     nothing). Fail-closed behaviour is unchanged: no answer about the consent, or one the vault can't renew, sends
     the request to the approval window too. `hana_autoApproveStatus` and `hana_requestAutoApprove` still answer
     that the consent is granted, which now means "will ask once". Why the milder one: it is as safe against a page
     acting alone (nothing is signed without a press either way); ending the session cost the user two steps (a
     sign-in, then Allow again) and let a partner's page end a user's session by sending one covered request. What
     it gives up: the key stays in the tab's memory and the share stays alive where the first build removed both.
     (As first built the window also didn't say that an Approve brings auto-approve back; the next dated line adds
     that.)
  2. **Choice 8 is replaced: a sign-in that isn't saved (`'none'` mode) gets the same rule, inside the vault.**
     There is no share and no stored time, so the vault uses its own memory of the last real press in that tab
     (`personSeen`: the sign-in, a pressed approval, an Allow). **The bound**: an auto-signature is made only while
     `max(wall-clock time, monotonic time)` since that press is under `min(the app's idle limit, 2 h)`, read in the
     same synchronous step as the signature (`tryAutoSign`, `personHere`); there is no 10-minute slack and no
     network in it. Past it a covered request goes to the approval window, and an Approve there is the new press.
     Nothing a page can do by itself moves that time: it is written at those three presses only; a covered request
     restarts only the in-memory idle limit, which is another field; no timer is armed for it. Both clocks are the
     vault frame's own (the wall clock counts a device's sleep; the monotonic one ignores a clock set back), and
     the partner's page can set neither. A sign-in the browser couldn't save (storage refused) is covered the same
     way. The API is unchanged: it still answers `'active'` for a consent with no share.
  3. **Removed from the code**: `endIfNobodyThere` (the session's end for want of a person, with its record
     deletion, revoke, broadcast and `sessionExpired`), the message `NOBODY_THERE_MESSAGE` ("This session ended:
     nobody has approved anything here for a while. Sign in again.") and its 4100 refusal (choice 11), and choice
     9's hold-back. `personSeen` stays, with one purpose: it is the memory the rule in item 2 reads. A session with
     a share never reads it: there the API's answer alone decides, as before.
  4. **At the deploy nobody is signed out.** A user with auto-approve on whose last press is over 2 hours old sees
     the approval window once at their next covered request.
  5. A line in that window saying why it appeared: built the same day, after the Tech Lead decided its wording (the
     next dated line). Still to re-examine before real funds: `mainnet-readiness.md` row 1.24.
- **2026-12-07: the Tech Lead decided the window's wording ("ok"): "Auto-approve is paused. Approving this turns it
  back on."** Built (branch `feat/auto-approve-paused-line`, from `next` @ `2065da18`; not merged, not deployed).
  1. **When it shows: only when it is true.** The request is one the user's live consent covers (the app's rules and
     today's limits included), and the pause is the only reason it is asked: the API answered `'idle'` for a saved
     sign-in, or, for a sign-in that isn't saved, the tab saw no press within the limit (`personHere`) with everything
     else in order. It does not show for a request the consent doesn't cover, one past a limit, a consent that was
     stopped or has run out, an app the user never allowed or one with no rules, or when the vault has no answer from
     the API to go by (those windows are as they were).
  2. **The vault decides; the window never infers it.** The vault passes `autoApprovePaused: true` in
     `hana:approve-request`. The window shows the line for that flag and for nothing else, and refuses the whole
     message when the flag has any other value or comes beside an auto-approve note (`autoApprove`). In the vault:
     `coveredWhileIdle` (the `'idle'` case, read under the consent's lock) and `tryAutoSign`'s new outcome `'paused'`
     (the unsaved case, in the same synchronous step as the person check, which now runs after the rules are
     matched; what is signed, and when, is unchanged).
  3. **A request that waits says what is true when it is shown.** The vault's answer is asked again each time the
     request's message is built (`pausedLine`), because a request can wait in the queue and for the user to open
     the window. So with several covered requests waiting, each window shows the line until an Approve has been
     reported (the API answered that press's touch; in an unsaved sign-in, the tab has seen the press). The window
     put on screen at the moment of that Approve still shows it. Requests already waiting after that are still
     asked, as before, with no line. The line also goes when the user stops auto-approve, the app's rules change,
     the consent runs out, or a later read says auto-approve is on again (an Approve in another tab). A Decline
     changes nothing: the next one is asked, with the line.
  4. **Where it sits (D809).** Among the window's own notes, after the test-app note and in the place of the
     out-of-policy note (the two never come together): below every red and amber warning, above "Show details" and
     the buttons, never folded. It pushes no warning down. It is an information note (blue), not a warning. It is
     not shown on the screen for a request the window can't read (there is no Approve there).
  5. **What it does not change.** The bytes signed, the approval's digest (the flag is no part of its input), the
     Approve guard, what counts as a press, and when auto-approve signs. That window still has no "Stop
     auto-approving" button, as before: a user who doesn't want auto-approve back can decline (nothing changes) or
     stop it in Passport Home. Approving that request is what turns it back on, as D971 decided; there is no way
     to approve the one request and leave auto-approve paused.
  6. **No SDK change.** The flag is in the message between the vault and Journear's own window, both hosted
     pages; no package version, no release note (as D912's fields). At a deploy the vault's page goes out before
     the windows' (`deploy:pages`): for that moment a paused request from a new vault reaches an older window,
     which refuses a message with a key it doesn't know and shows nothing for it; the request is declined when
     the user closes the window (or after 5 minutes) and the app may send it again. The same holds for every field added to this message before.
  7. Tests: `packages/web/test/vault/auto-approve.test.ts` (every case above, both kinds of sign-in, the queue),
     `packages/web/test/vault/approvals-paused.test.ts` (the queue asks when it builds the message; a failed check
     costs only the line), `packages/web/test/auth/approve-page.test.ts` (the line, its place below the warnings,
     the same digest and guard), `packages/core/test/protocol.test.ts`, and the real stack in
     `apps/e2e/tests/home-devices.spec.ts` (the line on the paused request; none on an ordinary one or after a
     stop).
- Shares from before the migration hold neither time: the check falls back to the sign-in and Home to D610's
  estimate, until the share's next use (a share lives a day at most). At the deploy, a user with auto-approve on who
  signed in more than 2 hours before sees the approval window once at their next covered request (2026-12-07; the
  first build signed them out there).
- Privacy: the two times say when a browser last opened an app and when its user last pressed an approval there, to
  the millisecond. Journear's staff with database access can read them, as they could read the sign-in time and,
  before D967, work out the last use from the idle limit. The account's owner sees the later one in Passport Home. No
  partner endpoint returns either; a partner's page learns only what it could already see (whether its request was
  auto-approved). They are deleted with the share's row.
- **SDK 0.5.3** (a patch: one sentence, no type or behaviour change): `userMessage` for `api_unavailable` with
  `data.reason: 'share_unconfirmed'` reads "Journear Passport couldn't be reached, so nothing was signed. Try again
  in a few seconds." (it read the general "check whether it went through before you try again"). That refusal is
  always raised before anything is signed. The four packages go to 0.5.3 together, with release notes in
  `integration.md`.
- Rejected: one column for both uses (choice 1); counting a page load as a person (choice 2); a wake that slides the
  idle limit (choice 5); refusing every wake of a share with no recent press (it would undo D967: a tab left alone
  for 2 hours would always need a new sign-in); a write per auto-signature to enforce the check on the API (the
  status read the vault already makes before each one enforces it with no write).
- 2026-12-08: **deployed to sandbox-dev** (PRs 210 and 215, in `develop` @ `11f0c820`). Migration 0038 was applied
  with 0036, 0037 and 0039 in one apply; `vault_shares` held 0 shares then, so no share carried over without a stored
  time (`operations.md` "What sandbox-dev runs"). SDK 0.5.3 is still unpublished and not in the sample partner
  repository.
- Address impact: **none.** Two timestamps, a flag on one request and a status value; no path, key or derivation
  changes.

