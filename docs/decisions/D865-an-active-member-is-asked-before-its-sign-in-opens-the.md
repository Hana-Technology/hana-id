### D865. An active member is asked before its sign-in opens the shared wallet, and can remove itself
- Date 2026-11-18 · Status: **confirmed by the user 2026-11-18** (decided 2026-11-18, "go ahead": the member's own
  notice with Remove, the reviewer's M1 on PR 83; the review's three recommendations below, "Amended after PR 85's
  review", decided by the user 2026-11-18, "yes to all three"; confirmed with the PR, "confirm D865"); the review
  amendments' items 4 and 5 and the re-check's fixes amended while building, to confirm; the member's screens as they
  stood **confirmed by the Tech Lead 2026-11-23** (the linking flows hand-tested on the local stack 2026-11-19 and
  2026-11-23, steps 2 to 5: "ok step 4 looks good", "step 5 looks good"; "confirm the batch"); item 4 (the partner
  page's message after "Remove", not reported on), item 5 and the re-check's fixes (behind the scenes) still open · Built: `packages/core/src/relay.ts` (notices
  `member_link`, `member_remove`, `member_removed`; the answer `{choice}`), `packages/web/src/vault/login.ts`
  (`PendingLogin.memberNotice`, `MemberRemove`), `packages/web/src/auth/email-page.ts` (`showMemberLink`,
  `showMemberConfirm`, `proveMemberRemove`, `showMemberRemoved`); tests `packages/core/test/linking-protocol.test.ts`,
  `packages/web/test/vault/linking.test.ts`, `packages/web/test/auth/email-follow.test.ts`,
  `apps/api/test/email-login.test.ts`, `apps/e2e/tests/linking.spec.ts` (and the stack's chain: `unlink_identity`
  refuses a pending member) · Amends D259 (a login's own method) and D864's "not done" (a), with a row of
  "Superseded or amended"
- Context: an active member of an account (an email that joined a Google wallet in case B, or a Google account that
  joined an email wallet in case A) opens the root's wallet at every sign-in, with nothing said after the login that
  made the link (D259 skips the signing-in method's own banner). Someone who reads a mailbox once could link it to
  their own Google wallet; once active, the mailbox's owner signs in and lands in a wallet that the Google account's
  holder also opens, and anything they put in is that person's. The contract already lets the member unlink itself
  (`unlink_identity`, `j == member`; links.rs) and the API relays it (`POST /v1/link/unlink`, tested for the member).
- Decision:
  1. **When**: every sign-in whose identity is an active member of an account, without a link made by this login and
     with the follow-up channel (an app with email), after the path is resolved and confirmed (D263) and **before**
     the chain step: nothing opens the shared wallet until the user answers. **No time window**: the contract and the
     API set none on a member's own removal (nor on the root's: its 7-day Remove is the banners' display rule,
     `RECENT_LINK_MS`), so the notice shows for as long as the link exists, until "Keep it" in that browser. So there
     is no "window expired" state.
  2. **The notice** (`member_link`, the root's method by kind only, since when, an opaque `linkId`): heading "This email
     now also opens another wallet"; amber box "Since {date}, this email opens a wallet that a Google account also
     opens. Whoever holds that Google account can open it too."; "If you didn’t set this up, remove this email from
     it."; muted "If you set this up yourself, keep it. We won’t ask again on this device."; buttons **Remove this
     email** (red) and **Keep it**. A Google member reads the same with the words swapped ("This Google account now
     also opens another wallet", "… a wallet that an email also opens. Whoever holds that email can open it too.",
     **Remove this Google account**).
  3. **Keep it**: the login goes on exactly as before; the popup stores `hana.ml.<linkId>` in `localStorage` on
     `authOrigin` (where device tickets live) and answers at once at the next sign-in in that browser. Another browser
     or device asks once too. `linkId` is sha256 of the root's and the member's identity keys and `sinceMs`: a new link
     of the same pair asks again.
  4. **Remove**: first a confirmation: "Remove this email from that wallet?"; red box "After you remove it, this email
     can’t open that wallet any more. Anything in it stays there, and whoever holds that Google account can still open
     it."; "If you added money to that wallet, move it out first. Choose Go back, then Keep it, and sign in to move
     it."; "If you sign in with this email again afterwards, it opens a new, empty wallet of its own."; muted "We’ll
     send one more code to this email to check it’s you." (Google: "Google will ask you to sign in again to check it’s
     you."); **Remove it** (red), **Go back**. Then the login ends `login_cancelled`, `data.reason: 'link_remove'` (a
     new reason, same code; the partner's `login()` doesn't wait on the code step), and `MemberRemove` gets its own
     `AFTERWORD_MS` (5 min) for the proof, so the login's 5-minute limit never cuts the code step short.
  5. **The proof and the checks**: from a fresh `get_identity`, the `link_change` "unlink" nonce for this member only
     (fresh 32-byte salt, the account's epoch); one more code to the same address (or Google with `login_hint`); the
     vault takes it only if it verifies against the chain's keys with that nonce and its `sub` is the signed-in one; it
     re-reads, relays `POST /v1/link/unlink` only while still an active member of the same root at the same epoch; the
     API's precheck and the contract check it all again. No contract, API or issuer change.
  6. **Outcomes** (`member_removed`, after a read): `removed` ("This email was removed"; green "This email no longer
     opens that wallet. Anything in it stays there, with whoever holds that Google account. Anyone signed in to that
     wallet in this app will be asked to sign in again."; "If you sign in with this email again, it opens a new, empty
     wallet of its own."; "If you didn’t set up the link, change your email password."); `already_removed` ("This email
     was already removed", "This email no longer opens that wallet. There’s nothing more to do."); `not_removed` ("This
     email wasn’t removed", "Nothing changed: this email still opens that wallet.", "Close this window, then sign in
     to {app} with this email again to try again.", the code for support); `unknown` ("We couldn’t check the
     removal", "Journear couldn’t be reached, so we can’t tell whether this email was removed.", "Sign in to {app} with
     this email again. If it still opens that wallet, you’ll be asked again."). A failed relay that landed reads as
     `removed`. A removal doesn't mark the link kept, so a failed one asks again.
  7. **What the next sign-in opens**: `unlink_identity` puts the member in the root's `unlinked` list. The issuer's
     case-B lookup and google-match judge the pair `unlinked` (`decide.ts`), so there is no "Link and continue" again;
     the email gets a session token for its own path, which no session ever opened (a member never had a wallet of its
     own: links.rs refuses a joiner with one), so it is a new, empty wallet (tested end to end). The same for a Google
     member.
  8. **Partner signals**: none new beyond the `login_cancelled` reason; `linkChanged` belongs to a session's own
     wallet, and this login opens none.
- Not done: the D864 notice mail's active advice and its "now_active" screen still tell the email's holder not to
  sign in with that email; with this notice, signing in is now the way to remove it (a wording change for the Tech Lead).
  After "Keep it" this browser never asks again, so a user who kept it to move money out first removes it from another
  browser (no settings page lists links).
- Rejected: a 7-day window (the contract sets none; the risk lasts as long as the link); asking after the login (the
  partner would already hold a session on the shared wallet); continuing the login after a removal (it would open a
  new wallet the user hasn't seen explained, and the code step would run inside the login's 5 minutes).
- Address impact: none (no path or key derivation changes; a removed member opens its own path, as before its link).
- Amended after PR 85's review (2026-11-18; items 1 to 3 decided by the user, "yes to all three"; item 4 and the
  details to confirm). Points 2 to 4 above are as first built; these replace them where they differ:
  1. **"Keep it" no longer means "never ask again"**: the main safe button is **Not now** (the sign-in goes on, nothing
     stored, asked again at the next sign-in); a smaller, separate **Don't ask again on this device** (below the
     buttons) stores `hana.ml.<linkId>` as "Keep it" did. Muted line: "If you set this up yourself, you can choose
     Don’t ask again on this device." The confirmation's advice: "If you added money to that wallet, move it out
     first. Choose Go back, then Not now, and sign in to move it. You’ll be asked again next time."
  2. **No notice for an automatic, harmless link**, decided only from recorded data, never from the partner: the
     member's provider and the root's (`get_identity`), the contract's `Member.auto` (`get_account` on the vault's
     RPC: made by automatic linking), and google-match's answer for this very login (the email issuer, from Google's
     userinfo with this login's access token): `decision: 'linked'` (this Google account's verified address is in this
     account) and `googleHosted` (Gmail, or a Workspace address whose `hd` is its domain). A Google member, `auto`,
     `linked`, Google-hosted: case A's silent link of the same person's address: **no notice**. `linked` and not
     hosted (case A after "Link and continue"), `auto` false (`linkAccount`), and every email member (case B is always
     "Link and continue"): `chosen`, the notice as above. Can't be told (no google-match in an app without email
     login, the issuer down, another decision, the account unreadable): **shown**, `how: 'automatic'`: a blue box,
     "This usually happens when that email is your own Gmail or Google Workspace address. If you don’t recognise it,
     remove this Google account from it.", **Not now** first and **Remove this Google account** not in red. The
     chain doesn't record whether a link had a code step or whether the address is hosted; `auto` and google-match
     are what is recorded. The rule inherits D158's accepted residual: a Workspace or Cloud Identity domain whose mail
     isn't on Google still reports `hd` equal to its domain, so its admin-made accounts count as Google-hosted and get
     no notice; the domain's admin controls that mailbox anyway.
  3. **D864's texts corrected** (amends D864): the pending notice mail's "Not you?" is "Change your email password,
     then sign in to “{app}” with this email. During the waiting period you can cancel the link there. After it, the
     Journear Passport sign-in window lets you remove this email from that wallet. Don’t add money to that wallet."
     (the issuer doesn't know the link's date, so no date). The "can't be cancelled any more" screen: red box "The
     waiting period has ended: this email and that Google account now open the same wallet."; "If you didn’t set this
     up, don’t add money to it. Choose Remove this email below, and change your email password."; buttons **Remove
     this email** (red) and **Close**. Remove goes through the same confirmation, then the member's own removal
     (`MemberRemove`, started by `LinkWaiting` on `{choice: 'remove'}`), so there is no "sign in again" step.
  4. **The partner's message** for `login_cancelled` with `link_remove`: "You chose to remove this sign-in from that
     wallet. Finish it in the Journear Passport window. Then sign in again when you’re ready." (the reason picks it;
     other `login_cancelled` keep "The sign-in was cancelled. Nothing was changed."). It is true either way: at that
     moment the removal still waits for its code in the window (first built as "You removed …", corrected after the
     re-check of PR 85).
  5. **Every interactive sign-in has the channel**: an app without email login (record, D269) now gets the follow-up
     channel too (its callback goes to the follow-up mode, the vault always sends its last word), so a member signing
     in through any app of the scope is asked. Its login reads NEAR once more (the last word's `get_account`). An env
     without an email issuer has no email identities, so no links. Tested in the vault.


Amends: D259, D864
Superseded by: `packages/web/src/vault/login.ts` `ownPath`, `memberNotice`: The notice reads the view the path came from and was confirmed with (no second read); a view that disagrees refuses the sign-in (`api_unavailable`) (D962) (was: D865: when the vault's own read of the member's identity before the notice failed or disagreed, the notice was skipped and the sign-in went on)
Superseded by: `packages/web/src/auth/email-page.ts` `showMemberLink`, `showMemberConfirm`: "This email address and a Google account open the same wallet" (the other "may not be yours"), **That was me** (remembered for that link in that browser) or **I didn't do this** (the confirmation, with **Sign in to move money out**); no time limit (D961) (was: D865 (and its amendment 1): the member's notice "This email now also opens another wallet", with **Remove this email**, **Not now** (stores nothing) and a small **Don't ask again on this device**)
