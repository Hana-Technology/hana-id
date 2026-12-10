### D862. The link notice mail no longer links to a cancel page that doesn't exist; it says where cancelling is
- Date 2026-11-18 · Status: **confirmed by the user 2026-11-18**; the active notice's review amendment (below) amended
  while building, to confirm · Built: `apps/email-issuer/src/mail.ts`
  (`linkNoticeMail`: no `authOrigin`, no link), `src/handlers.ts` (`notify`); tests `test/mail-html.test.ts`,
  `test/adapters.test.ts`, `test/google-match.test.ts`, `scripts/test/mail-links.test.ts` (new); docs
  `docs/operations.md` "Staff calls"
- Cause: the mail "A sign-in method was added" had a button "Open the cancel page" to `{authOrigin}/link/cancel`. That
  page was planned with a code to the address (`docs/email-login-spec.md` "Notices") and left for later (D259: an
  email-side cancel needs the address's identity key, which only the issuer can compute), so the button answered 404.
  Cancelling exists in one place only: the sign-in window's link banners (D259, `vault/login.ts` `Afterword`), shown
  when an active sign-in method of the wallet signs in to that app: Cancel for a pending method (any active identity),
  Remove for a recent active one (the root, for 7 days, `RECENT_LINK_MS`). Passport Home has no link list or cancel.
- Decision: the mail carries no link (as the code mails). Its words: pending (case B, not Google-hosted, so the
  wallet's root is the Google sign-in): "This email is being linked with a Google account, so both will open the same
  Journear wallet in “{app}”. The link starts working after a waiting period (24 hours; shorter in a test version), and
  it can be cancelled until then." and "Not you? Change your email password. Then, before the waiting period ends,
  sign in to “{app}” with that Google account: the Journear Passport sign-in window shows this email with a button to
  cancel it. If that Google account isn’t yours, don’t sign in to “{app}” with this email, and tell the app’s support."
  Active (case A, or case B Google-hosted): "This email and a Google account now both open the same Journear wallet in
  “{app}”." and "Not you? Then someone else may have been able to open this wallet. Change your email password, and
  your Google password if this is a Gmail or Google Workspace address. Within 7 days, sign in to “{app}” the way you
  first signed in to this wallet: the Journear Passport sign-in window shows the new sign-in with a button to remove
  it. Then move what’s in this wallet to a new one." (After PR 78's review: an active link may already have let that
  sign-in open the wallet and show its key, and removing it only stops it from now on; the Google password is named
  only where the Google account can be the reader's own.) The delay is said as "24 hours; shorter in a test version" because `changeDelayMs` is 60 s on sandbox-dev:
  a flat "24 hours" would promise a cancel window that isn't there.
- A test now holds every link of every user mail to a page the auth host serves (`AUTH_PAGE_PATHS`). It found two
  more: the staff unlock and unsuppress mails link to `/email/unlock#…` and `/email/confirm#…`, also left for later
  by D259 and never built. The test names them as not built (and fails once one is served, so the list shrinks), and
  "Staff calls" says not to use `admin/unlock` or `admin/unsuppress` for a real user until they are. **Closed
  2026-11-18 by D866** (decided by the user: build them): both pages are served, the test has no exception left.
- Open, for the Tech Lead: the pending link's email holder has no way to cancel it unless they also hold the Google
  account; the planned email-side cancel page (a code to the address) would close that gap, and is the larger fix.
  **Closed 2026-11-18 by D864** (decided by the user: build it): the email's own sign-in shows the waiting link with a
  button to cancel it, and the pending notice's "Not you?" now sends the reader there (D864 has the new words; the
  active notice's words are unchanged).
- Why: a dead button in a security notice is worse than none; the words now send the user to the place that works.
- Rejected: pointing the button at Passport Home (it can't cancel a link); building `/link/cancel` now (a new page, an
  issuer path for the identity key and a `link_change` proof by email: more than a wording pass).
- Address impact: none.


Amends: D259, D670
Superseded by: `packages/web/src/vault/login.ts` `LinkWaiting`, `auth/email-page.ts`, `apps/email-issuer/src/mail.ts` `linkNoticeMail`: The email that waits to join cancels it from its own sign-in: the refused sign-in shows the link with "Cancel this link" (one more code); the notice says to sign in with this email (D864) (was: D259 / D862: a pending link is cancelled only by a sign-in of the wallet's active method (the Google account); the pending notice says to sign in with that Google account)
