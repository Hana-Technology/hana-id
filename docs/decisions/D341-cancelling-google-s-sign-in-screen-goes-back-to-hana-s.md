### D341. Cancelling Google's sign-in screen goes back to Hana's method chooser; closing the popup there is `login_cancelled`
- Date 2026-11-04 · Status: confirmed by the user (2026-11-04: "yes" to "the popup goes back to Hana's method chooser
  … the partner app gets `login_cancelled`, … `google_error` stays for real Google failures") · Built on
  `fix/google-cancel-back-to-chooser` (`packages/web/src/auth/callback-page.ts` `goBack`, `toSlot`;
  `auth/email-page.ts` `showChooser`, `restartGoogle`, `chooseEmail`, `onPageHide`; `auth/login-storage.ts`
  `slot`, `back`, `offer`, `cancelled`; `auth/login-page.ts` (the record-only login's email context);
  `vault/login.ts` `readRelay`; `auth/google.ts` `GOOGLE_CANCEL`, `GOOGLE_CANCELLED_RELAY_ERROR`) · Source: the user's
  report (Cancel on Google's screen showed "Sign-in stopped … Code: google_error" at `/login/email#…`) · Amends D264,
  D270 and D273 (a cancel ended the Google login with `google_error`, `access_denied`)
- Decision:
  - Under token_first, when Google answers `error=access_denied` to the login's first request (from the chooser, from
    `/login` directly, or from case B's Google step on `/login/email`) or to D273's interactive retry, the callback
    relays nothing. The vault's wait goes on under the login's own 5-minute limit (`LOGIN_PENDING_MS`). The popup goes
    back to the screen the Google step came from, on `/login/email#<relayId>`: Hana's method chooser with the line
    "Google sign-in was cancelled." and the app's methods (Continue with Google; Continue with email when the app
    offers it: a Google-only app's chooser has Google only), or case B's own choices (Link and continue when the
    issuer offered it, Sign in with Google, Cancel) with the same line.
  - Google again is a fresh attempt: a new random OAuth `state` whose login entry names the login's relay slot
    (`slot`), with the login's nonce and the same binding checks; the ID leg reuses that attempt's state. The cancelled
    attempt's state never finds an entry again. Between the two, the login's keys are parked under the slot
    (`cancelled`, never usable by a Google answer: refused as an expired sign-in) and the email page takes them into
    memory on load. Case B's Google step always uses such a fresh state under token_first. After a cancelled D273
    retry, Google again is that retry once more (the same account, `login_hint`, no chooser): slot 1 already holds
    that account's access token and a relay slot takes one write.
  - Email from the chooser is the email step in place (the login's entry back under its slot).
  - Closing the popup on that screen (`pagehide` when the page didn't navigate on itself) writes `{error:
    'google_cancelled'}`, encrypted when the screen was shown and sent with `keepalive`, to the login's slot; the vault
    ends the login with `login_cancelled` (only in a login with the follow-up key, the token_first ones). The keys are
    zeroed and the email context dropped, so a reload shows an expired sign-in. Case B's Cancel there relays
    `email_cancelled` as before (`login_cancelled`).
  - `google_error` stays for Google's real failures: any other error code, `invalid_response`, the tokeninfo stops,
    `google_account_mismatch`, a second failure of the D273 retry, the silent ID request's errors (no screen was
    shown). A cancel is still relayed as `access_denied` (`google_error`) where there is no screen to go back to: no
    email context stored, a login without the follow-up key (an env without an email issuer, batch B's request), and
    the record-only fallback's openid request when tokeninfo couldn't answer.
- Why: the user cancelling Google's screen is a choice, not a failure. Ending the login with a stop screen and a
  code made them start again from the app; Hana's own chooser lets them pick again in the same window. A partner's
  "cancelled" handling is `login_cancelled`, the code a close or `cancelLogin()` already gives.
- Main trade-off: the close relies on `pagehide` (every desktop browser fires it on close, and the e2e checks it in
  Chromium, Firefox and WebKit); where it doesn't fire (a crashed or killed browser, some mobile cases) the partner
  gets the login's `login_timeout` after 5 minutes, as before for any abandoned popup.
- Alternatives: (a) relay the cancel and let the vault end the login with `login_cancelled` at once: the user loses
  the chance to pick again in the window. Not recommended. (b) Reuse the login's slot as the OAuth `state` for every
  attempt: simpler, but a cancelled attempt's state would find an entry again. Not recommended. (c) A Cancel button
  on the chooser: not asked; the original chooser has none and closing the window is the way out. Not done.
- The login's limit still applies: the screen stops at the email step's deadline (`EMAIL_STEP_LIMIT_MS`, 15 s before
  the vault's), and Google or email picked after it starts nothing. Once the vault has ended the login (its limit, a
  newer login, `cancelLogin()`), its reads of the slot have stopped (`fix/abandoned-login-freeze`'s abort-aware
  `readSlot`), so a late `google_cancelled` lands in a slot nobody reads.
- Not changed then: closing the popup at other points (the email step, Google's own page, the follow-up screens) left
  the vault waiting until its limit (`login_timeout`, `data.stage: 'pending'`). Amended the same day by D347 (any close
  while the login waits on the popup is `login_cancelled`) and D348 (a `method: 'google'` login comes back to Google
  only).


Amends: D264, D270, D273
