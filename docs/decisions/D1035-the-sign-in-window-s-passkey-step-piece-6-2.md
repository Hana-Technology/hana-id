### D1035. The sign-in window's passkey step (piece 6-2)
- Date 2026-12-11 · Status: **built in piece 6-2, for the Tech Lead's review on its PR** (not merged, not deployed); "Use another way" after the vault's check is **open, for the Tech Lead** · Branch: `feat/passkey-6-2-window` · Relates to D1033, D1028, D1027, D990
- **Decision.** (1) The passkey step runs inside `/login` (`passkey-page.ts`), reached from the chooser's third button
  without a navigation, so the device's sheet opens in the chooser's own click; it is the only part of `/login` that
  calls the API (the login relay), and the page's CSP lists the API only in a build with a passkey domain
  (`PASSKEYS=on`). (2) The step reads the vault's notices itself: `passkey_check` gets its screen and answer there,
  `leave` with no banner closes the window; any other notice is handed to `/login/email`'s follow-up mode with the
  notice already read (`ahead` in the login entry, since a slot is read once), which now starts before its email
  issuer check. (3) Passkey timings are their own stages, `passkeyPrompt` (the device's sheets) and `passkey` (the
  hello → answer residual); a record holds either the passkey stages or the Google and email ones, never both, so the
  48-key limit holds. (4) `passkey_check` `removed` carries `waitMs` and `recorded` (so the window can say "Passkey
  removed on …" in D1023's date form), `removal_waiting` carries `waitMs`. (5) On "removed" the window answers
  `{error: 'passkey_removed'}` at once and keeps the screen; on a waiting removal its one button is Continue (`keep`),
  since Keep and Remove are piece 6-5's. (6) Every sheet has a WebAuthn `timeout`: the time left before
  `passkeyExpiresAtMs` less 30 s, held to 30 s … 300 s; with none left the window stops (`passkey_expired`) rather
  than prompt. The notices are read for at most 10 minutes from the login entry's time. (7) Because the email step's
  follow-up mode now starts before its issuer check, a Google sign-in's follow-up in an env without email login (a
  record or task login there) reads its notices instead of stopping with `email_unavailable`; without a follow-up
  entry, the email step still stops so.
- **Why.** (1) Spec 6.4 asks for the step beside the chooser without a navigation, and the click must start the
  WebAuthn call. (2) Every banner and last-word screen already lives in the follow-up mode; duplicating it would
  fork that code. (3) 6-1 left the passkey under `google` because the record was full. (5) A removed passkey has no
  way on in this sign-in; ending it at once lets the page sign in again.
- **Rejected.** A navigation to a separate passkey page (loses the click's activation, and the Permissions-Policy
  allows WebAuthn on `/login` only). Building "Use another way" after a `passkey_check` now: the login's slot is spent
  by then, and the spec doesn't say how the same sign-in continues; the options (end the sign-in with `{error}` and let
  the page sign in again; a new `{choice: 'other'}` answer after which the vault reads a Google or email token from the
  next follow-up slot; restarting the sign-in inside the window) are in PR 6-2's report, with the second recommended.
  Until decided, those screens offer no "Use another way" and closing the window ends the sign-in (D347).
- Address impact: **none**. No path, key or derivation input changes; no contract change.
