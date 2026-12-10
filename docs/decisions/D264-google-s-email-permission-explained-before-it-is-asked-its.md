### D264. Google's email permission: explained before it is asked, its refusal and a wrong account have their own screen and reasons
- Date 2026-11-03 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); built (`auth/callback-page.ts` `explainEmailPrompt`, `auth/email-page.ts`
  `showEmailConsent`, `vault/login.ts` `matchGoogle`, core `FollowNotice` `email_consent`, issuer
  `google_account_mismatch`) · Source: the batch 8b review (G-M1, G-M2); amends D255; D42 · Amended by D270: under
  `'token_first'` there is no explainer (Google's sign-in screen lists the email) and declining that screen is no
  Google login at all; the consent screen stays for a google-match `google_account_mismatch` · Amended by D341:
  declining that screen no longer ends the login (`google_error`, `access_denied`); the popup goes back to Hana's
  method chooser, and closing it there is `login_cancelled`
- Decision:
  - Before the interactive retry of the silent email request (D254), the popup shows Hana's own screen: "Google will
    now ask to share your email address with Hana. Only Hana's email service sees it, to find a wallet you may
    already have with that address, and it isn't kept." **Continue** (a click: Google's page is the user's own
    navigation) or **Not now** (relayed as Google's `access_denied`).
  - Declined (`access_denied` in slot 1) or another account picked on Google's screen (the issuer's new `400
    google_account_mismatch`, tokeninfo's or userinfo's `sub` not the ID token's), for a Google identity that D255
    would refuse (no wallet, no account): the vault sends notice `email_consent {reason: 'declined' |
    'account_mismatch', loginHint}` instead of ending the login. The popup: "Your Google email address is needed" /
    "This app checks whether your Google address already has a wallet. Hana uses it once and doesn't keep it. Without
    it you can't open a new wallet with Google here." (or "Another Google account was chosen" / "You signed in with
    one Google account, then picked a different one when Google asked to share your email address. Try Google again
    and pick the account you signed in with, or sign in with email instead."), with **Sign in with email instead** (an
    email login, `as: 'session'`), **Try Google again** (Google's permission screen for `loginHint`, its answer in
    the next slot) and Cancel. At most 3 such screens per login (`vault/login.ts` `EMAIL_CONSENT_ROUNDS`: a refusal
    on the third ends the login; until the 2026-11-03 re-review the code ended it after 2); then, or on Cancel, `login_cancelled` with
    `data.reason: 'email_consent_declined'` or `'google_account_mismatch'` (never `email_match_unavailable`, which
    stays for an issuer that can't answer). An identity with a wallet or an account logs in as before, no screen.
  - D42's partner-held client warning gains: with email login on, users grant that client the `email` scope, so
    whoever controls the Google project can also see which users granted it and read their addresses with a token
    of its own.
- Why: Google's prompt with no context reads as an app asking for the user's email for its own use, and a refusal
  ended the login with "try again", which can't help.
- Rejected: asking for the email scope up front in the login's own request (D254: the spike hasn't run); hiding the
  reason behind `email_match_unavailable`.
- Amended 2026-11-04 by D269 (the screen text only): "it isn't kept" and "Hana uses it once and doesn't keep it" were
  no longer true. The explainer now says "Google will now ask to share your email address with Hana. Hana uses it to
  find a wallet you may already have with that address and keeps it with your account. It doesn't share it with the
  app you're signing in to."; the declined screen "Hana checks whether your Google address already has a wallet. It
  keeps the address with your account and doesn't share it with the app you're signing in to. Without it you can't
  open a new wallet with Google here." ("Hana doesn't share it", not "the app can't see it": an app on its own Google
  client can read the address through Google, D42.)


Amends: D255
Superseded by: conversation 2026-11-04: The issuer keeps each identity's verified address in its own D1 (`user_emails`, `user_email_apps`), for Hana staff only (`admin user:list` / `user:find`); partners never see it; the screens say Hana keeps it with the account and doesn't share it with the app (D269) (was: Hana stores no end-user email address; the Google email is handled transiently, only its HMAC kept (D25 and D96 amended, D119, D230); the screens say "it isn't kept" (D264))
Superseded by: `packages/web/src/auth/callback-page.ts`, `auth/email-page.ts`: The popup goes back to Hana's method chooser (or case B's choices) and the login goes on; closing it there is `login_cancelled`; `google_error` only for Google's real failures (D341) (was: D264, D270, D273: cancelling token_first's Google screen ends the login, `google_error` (`data.error: 'access_denied'`))
