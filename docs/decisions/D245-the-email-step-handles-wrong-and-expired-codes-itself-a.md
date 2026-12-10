### D245. The email step handles wrong and expired codes itself; a cancel tells the partner why; `email_code` comes from the popup
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); built (`packages/web/src/auth/email-page.ts`, `vault/login.ts`
  `EMAIL_RELAY_ERRORS`, `acceptProgress`; core `hana:auth-progress`) · Source: spec "Vault, popup and SDK changes"
  (errors `code_invalid`, `challenge_expired`; `loginProgress` gains `email_code`)
- Decision: the popup keeps the user on wrong codes (tries left shown), expired or used challenges (back to the
  address, "Send a new code"), resend limits and every rate limit (one generic "Too many attempts. Try again later.").
  Those never end the login by themselves. "Cancel" in the email step writes `{error}` to the relay slot:
  `email_cancelled`, or `email_code_invalid` / `email_challenge_expired` / `email_rate_limited` when that was the
  last thing shown (reset to `email_cancelled` after a successful `resend` or `verify`); a step the user can't
  finish there (email unavailable for the app, no issuer in the env, case B without Google) writes `email_unavailable`
  at once (`login_method_unavailable`), and the page stops at the vault's deadline (5 min from `hana_login`, less the
  popup's 15 s connect window, from the context's creation). The vault turns them into `login_cancelled`,
  `code_invalid`, `challenge_expired`, `rate_limited`, `login_method_unavailable`,
  only in a login that offered email (Google's OAuth error codes never start with `email_`; elsewhere they stay
  `google_error`; looked up as own properties only). `loginProgress: email_code` is emitted when the popup posts
  `hana:auth-progress` after a `start` answered, and in a login that offered email `google` only when the popup says
  the user went to Google (the chooser, case B) or `method: 'google'` was asked; the vault takes them only from the
  window whose hello it answered, on `authOrigin`, each once. A Google-only app reports `google` at connect as before. A closed popup during
  the code step still ends as today (`login_timeout` after 5 min).
- Rejected: ending the login on the first wrong code (the spec's codes allow 5 tries); a popup → vault channel for
  each step (only the one progress signal is needed).

