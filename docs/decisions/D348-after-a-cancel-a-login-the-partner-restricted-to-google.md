### D348. After a cancel, a login the partner restricted to Google comes back to Google only
- Date 2026-11-04 · Status: confirmed by the user (2026-11-04, "yes") · Built on `fix/google-cancel-back-to-chooser`
  (`packages/web/src/auth/email-storage.ts` `EmailContext.method`, `auth/login-page.ts`, `auth/email-page.ts`
  `showChooser`) · Amends D341 (its chooser offered the app's methods whatever the partner asked)
- Decision: `/login` keeps the method the partner named (`hana.login({method})`) in the email context. When a login
  started with `method: 'google'` is cancelled on Google's screen, the screen it goes back to offers **Continue with
  Google** only, even in an app with email login; **Continue with email** appears only when the partner didn't
  restrict the method. Closing the popup there is `login_cancelled` as before.
- Why: a partner that names Google has its own sign-in choices (often a separate email button); offering email in
  Hana's popup would override that choice.
- Alternatives: (a) the app's full chooser (D341 as built): it ignores the partner's `method`. Not recommended.


