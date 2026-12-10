### D270. Google's email permission on Google's own sign-in screen: an email access token first, then a silent openid sign-in (spike passed; on)
- Date 2026-11-04 · Status: confirmed by the user (2026-11-04: 'can we also do the "one request" thing so there is no
  additional prompt during google sign ins?'; 'yes ask for email, assuming reverse flow works') · **Spike passed
  2026-11-04; switched on**: the user ran `apps/smoke/spike-email.html` with sandbox-dev's shared login client for a
  personal Gmail, a Workspace account on its own domain and a Google account on an iCloud address, and every leg passed
  for all three (C: `tokenHasPiiLockout: false`; E: tokeninfo reachable from the browser, status 200, its `sub` and
  `aud` right, the silent ID token issued with no email or other personal claim, the nonce matching, the same account,
  `tokenFirstUsable: true`; E2: `returningTokenClean: true`; every ID token exactly the openid claim set, Workspace's
  `hd` in userinfo only; first-time consent one Google screen listing "Email address", none for a returning grant;
  `docs/context.md` "Google email scope spike"), so `GOOGLE_EMAIL_FLOW = 'token_first'` on `feat/token-first-on`
  (not deployed; the deploy steps are `docs/operations.md` "Turning linking on (batch 8b)") · Built on
  `feat/google-token-first`: `packages/web/src/auth/google.ts` (`loginGoogleRequest`,
  `googleTokenFirstUrl`, `accessTokenSub`), `auth/callback-page.ts` (`tokenFirstAccess`, `tokenFirstId`, the claim
  allow-list before relaying), `auth/login-page.ts`, `auth/email-page.ts` (case B), `auth/pages.ts` and
  `apps/api/src/pages/host.ts` (the callback's tokeninfo `connect-src`), core `hana:auth-params` `emailRecord`,
  `vault/login.ts` (`recordGoogle`), `vault/issuer.ts` (`googleRecord`), the issuer's `google-record` and
  google-match's directory write (`apps/email-issuer/src/handlers.ts` `checkGoogleSignIn`, `handleGoogleRecord`);
  the silent failure and `'one_request'`'s removal are D273. Tested for both flows (unit and the vault harness), and
  token_first in Playwright since the switch (`apps/e2e/tests/token-first.spec.ts`, D273's note) · Depended on the
  spike: tokeninfo must answer the browser's CORS POST (else
  every token_first login of an app with email login ends `tokeninfo_unavailable`; a record-only login falls back to
  batch B's openid login and records nothing, D269's review fixes); a command-line check on 2026-11-04 (`feat/spike-leg-e`) saw
  it echo any `Origin` and allow the preflight, and leg E confirmed it in a real browser (2026-11-04) · Amends D254 (the flow), D264 (no explainer screen under
  it), D25 unchanged
- Decision: a third flow, `'token_first'`. The login's first request is `response_type=token`, `scope=openid email`
  with the account chooser: Google's single sign-in screen lists the email. The callback then makes a silent
  `response_type=id_token`, `scope=openid`, `prompt=none`, `login_hint=<the access token's sub>` request with the
  login's nonce; only that ID token goes on chain. Under it every Google login asks for the email, also in apps
  without email login (the address goes to the directory only there, no matching). A literal one request (`id_token
  token`, `openid email`) stays rejected: Google puts `email` in that ID token, which would put the address on chain.
- Guarantees that no address reaches the chain: the spike's legs C and E on real Google before the switch (passed
  2026-11-04); the
  claim allow-list (`TOKEN_CLAIM_ALLOW_LIST`) refuses any token with another claim, `token_has_pii`, in the popup, the
  vault and the API before anything is submitted (on every route since D271): a Google change would lock logins out,
  never leak; tests that the on-chain request is `openid` only and that an email-carrying token is refused with
  nothing relayed.
- Rejected: the literal one request (above); keeping the explainer and Google's second screen (the user's ask).
- Amended 2026-11-04 by D341: a cancel on the first request's screen (Google's `access_denied`) is no longer relayed
  as the login's end (`google_error`); the popup goes back to Hana's method chooser (or case B's choices) and the
  login goes on, and closing the window there is `login_cancelled`.


Amends: D254
Superseded by: `packages/web/src/auth/callback-page.ts`, `auth/email-page.ts`: The popup goes back to Hana's method chooser (or case B's choices) and the login goes on; closing it there is `login_cancelled`; `google_error` only for Google's real failures (D341) (was: D264, D270, D273: cancelling token_first's Google screen ends the login, `google_error` (`data.error: 'access_denied'`))
