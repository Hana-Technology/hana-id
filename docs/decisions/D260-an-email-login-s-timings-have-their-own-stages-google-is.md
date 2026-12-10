### D260. An email login's timings have their own stages; `google` is Google's only
- Date 2026-11-03 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Source: the sandbox-dev demo's diagnostics (an email login reported
  `google: 32476`), `packages/core/src/timings.ts`
- Decision: the residual of the vault's hello → token was always named `google`. For an email login it is now
  `emailRelay` (the relay's network legs), and the email step reports what it can measure on its own clock, as sums:
  `emailLoad` (its navigation), `emailEntry` (the address screen), `emailStart` (`start` and any `resend` round trips),
  `emailCode` (the code screen: the mail's delivery and the typing), `emailVerify` (`verify` and encrypting, up to the
  relay POST). The chooser's time is `choose` for either method (stored by /login into its own sessionStorage entry on
  the click, so the callback or the email step relays it). Stage names stay letters only (the record's key rule), so
  the brief's `email_entry` is `emailEntry`. A Google-only app's timings are unchanged; a Google login through the
  chooser has `google` less `choose`. The demo's table shows a method column and one "sign-in" column (`google`, or
  the email step's four user and issuer stages).
- Rejected: renaming `google` to a neutral name for both methods (breaks every saved run and the smoke page's history).

