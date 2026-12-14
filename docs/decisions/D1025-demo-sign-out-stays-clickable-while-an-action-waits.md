### D1025. Demo: Sign out stays clickable while an action waits
- Date 2026-12-11 · Status: **decided by the Tech Lead 2026-12-11; in force (not merged, not deployed)** · Branch: `feat/demo-signout-while-waiting`
- **Decision.** In the demo app (`apps/demo`), *Sign out* stays clickable while an action waits for the wallet (a
  Sign button or the guestbook write clicked while the wallet loads, its button saying "Almost ready…"). The other
  action buttons stay disabled while one waits (one request at a time); only *Sign out* changes. Pressing it calls
  `hana.logout()`, which ends the wait (the waiting approval window closes) and, since D1026, the loading sign-in at
  once (`login_cancelled` with `data.reason: 'logout'`, which `hana.walletReady()` follows; the demo shows nothing for
  that reason, D1026). The waiting action ends with no message and no "not signed" entry, and the page shows the
  signed-out look and the usual "Signed out" toast at once. The sign-in buttons stay disabled until `logout()` has
  ended, and focus then moves to *Sign in*. An action that waited across a sign-out never goes on, even if the
  sign-out failed and the wallet arrived later. Once the wallet has arrived and the action has gone on to
  its approval window, *Sign out* is disabled until that request ends, as before. (A first version also called
  `hana.cancelLogin()`, because before D1026 `logout()` left the sign-in loading until `POST /v1/login` returned;
  D1026 made that unnecessary and it was removed.)
- **Why.** A user must always be able to sign out: a wallet that is slow to load must not hold the page signed in.
- **Rejected.** Keeping *Sign out* disabled until the waiting action ends (the rule before): the person can't leave
  until the wallet arrives or the sign-in fails.
- Address impact: **none**.
