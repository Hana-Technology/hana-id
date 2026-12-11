### D1025. Demo: Sign out stays clickable while an action waits
- Date 2026-12-11 · Status: **decided by the Tech Lead 2026-12-11; in force (not merged, not deployed)** · Branch: `feat/demo-signout-while-waiting`
- **Decision.** In the demo app (`apps/demo`), *Sign out* stays clickable while an action waits for the wallet (a
  Sign button or the guestbook write clicked while the wallet loads, its button saying "Almost ready…"). The other
  action buttons stay disabled while one waits (one request at a time); only *Sign out* changes. Pressing it calls
  `hana.logout()` and then, while a sign-in runs, `hana.cancelLogin()`. In SDK 0.7.0 `logout()` signs the device out
  and ends the wait (the waiting approval window closes), but the loading sign-in stays `logging_in` with
  `walletLoading` true until Journear's server answers its last request (`POST /v1/login`, which ignores the abort),
  so the page would look signed in, with "Almost ready…" on the button, for that long; `cancelLogin()` ends it in the
  page at once (`login_cancelled`, which `hana.walletReady()` follows). The waiting action ends with no message and no
  "not signed" entry, the page shows the signed-out look and the usual "Signed out" toast, and the sign-in the
  sign-out ended says nothing either (before, the error box said "Sign-in cancelled." after a sign-out while the
  wallet loaded; the reason is still kept for *Copy diagnostics*). Once the wallet has arrived and the action has
  gone on to its approval window, *Sign out* is disabled until that request ends, as before. The SDK itself is
  unchanged; whether `logout()` should end a loading sign-in at once is left for the SDK.
- **Why.** A user must always be able to sign out: a wallet that is slow to load must not hold the page signed in.
- **Rejected.** Keeping *Sign out* disabled until the waiting action ends (the rule before): the person can't leave
  until the wallet arrives or the sign-in fails.
- Address impact: **none**.
