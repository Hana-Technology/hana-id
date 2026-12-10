### D864. The email that waits to join a wallet can cancel the link from its own sign-in
- Date 2026-11-18 · Status: **confirmed by the user 2026-11-18** (decided 2026-11-18, "ok go ahead with this": build
  the cancel-by-email path owed since D259; the details confirmed with the PR, "confirm D864"); the review amendments
  below amended while building, to confirm; their `cancelled` and `now_active` words **confirmed by the Tech Lead
  2026-11-23** (the linking flows hand-tested on the local stack 2026-11-19 and 2026-11-23: "the whole flow for step 2
  testing seems ok", "ok I just tested this step 3, it looks good", "ok step 4 looks good", "step 5 looks good";
  "confirm the batch"); their SDK sentence for `link_pending` was replaced by D881 item 8, still open there · Built: `packages/core/src/relay.ts` (notices
  `link_waiting`, `link_cancel`), `packages/web/src/vault/login.ts` (`PendingLogin.linkWaiting`, `LinkWaiting`),
  `packages/web/src/auth/email-page.ts` (`showLinkWaiting`, `showLinkCancel`), `apps/email-issuer/src/mail.ts`
  (`linkNoticeMail`, pending "Not you?"); tests `packages/web/test/vault/linking.test.ts`,
  `packages/web/test/auth/email-follow.test.ts`, `packages/core/test/linking-protocol.test.ts`,
  `apps/api/test/email-login.test.ts`, `apps/email-issuer/test/mail-html.test.ts`, `apps/email-issuer/scripts/test/mail-links.test.ts`, `apps/e2e/tests/linking.spec.ts`
  (and the stack's chain: views count a pending member past its time as active, as the contract does; `cancel_link`
  refuses an active member; `POST /__e2e/links/expire`) · Amends D259 and D862, with a row of "Superseded or amended"
- Context: a pending link is case B when Google doesn't host the mailbox (D119): someone signed in with a Google
  account, proved this address with one code, and the email waits `change_delay_ms` (24 h in production) to join that
  Google wallet. The notice mail goes to the address so its holder can stop a link they didn't make, but until now
  only the wallet's active sign-in (the Google account) could cancel it (D259's banners), and an email sign-in of the
  pending member was just refused (`link_pending`). The contract already lets the pending identity cancel itself
  (`cancel_link`: `j == member`, nonce `link_change` "cancel" over the root, the member, the epoch and a salt;
  `links.rs`), and the API relays it (`POST /v1/link/cancel`, whose precheck checks the same).
- Decision:
  1. **Where**: no `/link/cancel` page. When an email sign-in is refused `link_pending` and the email is itself the
     pending member, the vault reads `get_identity` again and, instead of the plain `stop`, sends the popup
     `link_waiting {provider: the account root's, effectiveAtMs, prove}`. The partner's `login()` still ends
     `link_pending` exactly as before (codes and data unchanged). A Google sign-in, or an email no longer pending at
     that read, gets the old `stop`.
  2. **The proof**: the sign-in's own token can't cancel: its nonce commits to the login's session, and `cancel_link`
     needs a `link_change` nonce (tested in the vault and the API). So "Cancel this link" sends one more code to the
     same address (the window still has it; no retyping), purpose `link_change`, over the commitment the vault
     computed for **this email only** (`memberIk` = the signed-in identity's own key, `rootIk` and `epoch` from the
     fresh read, a fresh 32-byte salt). The vault accepts the answer only if it verifies against the chain's email
     keys with exactly that nonce and its `sub` is the signed-in email's; then it reads `get_identity` again and
     relays `POST /v1/link/cancel` only while the link is still pending at the same root and epoch. The API's
     precheck and the contract check everything again. No contract, API or issuer change; no derivation or session
     rule touched.
  3. **What the popup says** (D853's plain words): heading "A Google account is being linked to this email"; an amber
     box "This email is being linked with a Google account, so both will open the same Journear wallet. The link
     starts working on {date}. Until then, you can’t sign in here with this email."; "Didn’t do this? Cancel the
     link. We’ll send one more code to this email to check it’s you. If you’re not sure, cancel it."; muted "If you
     linked this email yourself, keep the link. This email opens that wallet from {date}."; buttons **Cancel this
     link** (primary) and **Keep the link** (closes; "The link stays. Nothing changed. This email can sign in here
     from {date}."). The other sign-in is named only by its kind, as the banners do (no address, no `sub`).
  4. **Outcomes** (`link_cancel`), each after a fresh read: `cancelled` ("Link cancelled", green: "This email is no
     longer being linked with that Google account. Anyone signed in to that wallet in this app will be asked to sign in
     again." (the cancel revokes that wallet's shares, D233) and "If you didn’t start this link, change
     your email password. Someone may have used a code from your mailbox."); `already_cancelled` (gone before the
     relay: "This link was already cancelled", the same advice); `now_active` (the waiting period ended meanwhile;
     red: "The waiting period has ended. This email and that Google account now open the same Journear wallet.", "This
     email now opens a wallet that belongs to whoever holds that Google account. Anything you add to it is theirs. If
     you didn’t do this, change your email password. Don’t sign in to {app} with this email, don’t add money to that
     wallet, and tell the app’s support." (the risk for a reader who didn't link it is money put into someone else's
     wallet), muted "Within 7 days,
     whoever signs in to {app} with that Google account can remove this email: the sign-in window shows them a button
     to remove it."); `not_cancelled` (still waiting: "The link wasn’t cancelled", "Nothing changed: the link is still
     waiting.", "Close this window, then sign in to {app} with this email again to try again.", and the code for
     support); `unknown` (the chain couldn't be read after a failure: "We couldn’t check the link", "Journear couldn’t
     be reached, so we can’t tell whether the link was cancelled.", "Sign in to {app} with this email again. If the
     link is still waiting, you’ll see the button to cancel it again."). A failed relay whose cancel did land reads as
     `cancelled`. After a cancel the user signs in again (the login already ended): with this email the sign-in then
     shows case B's choice again (the directory still lists the address for that Google account, D122), never the
     Google wallet.
  5. **The notice mail**, pending case only: "Not you? Change your email password. Then sign in to “{app}” with this
     email before the waiting period ends: Journear Passport will show the new sign-in with a button to cancel it.
     Once the waiting period has ended, don’t sign in to “{app}” with this email, and tell the app’s support." (was:
     sign in with that Google account). The active notice keeps D862's words.
  6. **Limits**: one choice per screen (both buttons disabled at the first tap); the vault reads one answer and waits
     for it at most `AFTERWORD_MS` (5 min); a duplicate relay is refused by the API's token claim (`link_in_flight`);
     a second window's cancel finds the link gone (`already_cancelled`). The cancel revokes the Google wallet's vault
     shares in the scope, as every cancel does (D233), so that wallet's devices sign in again and see the change.
- Who is at the keyboard: someone who just typed a code mailed to this address, twice. One who only knows the address
  never sees the screen (it follows a verified code). The person who made the link with their own Google account and
  this mailbox sees it too, and may keep the link. One who can read this mailbox can now cancel a link its owner made
  (denial of service only: the owner can link again with a code and their Google account, and that reader could
  already sign in with the email once the link was active). No identity can cancel another's link: the offer, the
  vault's check and the contract all bind the member to the signed-in email.
- Not done, for the Tech Lead: (a) after the waiting period the email holder can't remove the link themselves, though
  the contract allows `unlink_identity` by the member itself (the API too, tested); offering "Remove this email from
  that wallet" on the `now_active` screen would be one more branch of the same mechanism. (b) An email sign-in of an
  active member opens the root's wallet with no banner about its own recent link (D259 names the signing-in method
  only when this login made it).
- Amended after the PR's independent review (2026-11-18, amended while building, to confirm): the `cancelled` and `now_active` words above
  (the first said "Nothing else changed", untrue since the cancel signs that wallet's devices out in the app; the
  second said "someone else may be able to open that wallet", naming the wrong party); and the SDK's `userMessage` for
  `link_pending` (D861), which said "Use the wallet’s other sign-in method for now" (right only for the one who made
  the link), is now "This email is waiting to be linked to a wallet. Sign in again and follow the steps in the
  Journear Passport window." It is per code, so a Google sign-in waiting to join an email wallet (an explicit
  `linkAccount`, rare) reads "This email" too.
- Amended 2026-11-18 by D865 (decided by the user, PR 85's review): the pending notice mail's "Not you?" and the
  `now_active` screen's words, which told the email's holder not to sign in after the wait, now send them to sign in,
  where they can cancel or, after the wait, remove the email; the `now_active` screen offers **Remove this email**
  itself (D865, item 3 of its amendment has the words).
- Rejected: a `/link/cancel` page reached from the mail (a link in a security mail is what phishing copies, D862; it
  would need an issuer path for the identity key and a code anyway); accepting the sign-in's own token (needs a
  contract change: a session nonce isn't a `link_change` proof, and a Tech Lead decision and redeploy); continuing the
  sign-in after a cancel (the login already ended for the partner; the email would then face case B's choice anyway).
- Address impact: none.
- Note 2026-11-19 (D881): the banner's own "Cancel this link" (by an active sign-in of the wallet) now ends on a result
  screen in this entry's words ("Link cancelled"; "We couldn't check the link" when the outcome is unknown), and the
  hosted demo says this email's `link_pending` plainly.


Amends: D259, D862
Superseded by: `packages/web/src/vault/login.ts` `memberNotice`, `MemberRemove`; `auth/email-page.ts`: Before an active member's sign-in opens the shared wallet, its own notice: **Remove this email** (a confirmation, one more sign-in, `unlink_identity` by the member) or **Keep it** (not asked again in that browser) (D865) (was: D259: a login names its own method in the banners only when it made the link (`self && !fresh` skipped), so an active member's sign-in opens the shared wallet with nothing said; D864 (a): a member can't remove itself)
