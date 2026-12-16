### D1118. The sign-in window reloads itself once when its files fail to load (Tech Lead answers)
- Date 2026-12-16 · Status: **decided by the Tech Lead 2026-12-16** (the three questions of the "sign-in window
  stuck after a network change" design all answered A, relayed by the decisions session) · Branch: `fix/popup-reload-once`
- **Decision.** A Journear window (every page of the auth pages' template: the sign-in pages, `/approve` and the
  rest) whose script or stylesheet fails to load reloads itself once, about 1 s later (waiting up to 10 s for the
  browser to say it is online again), then, if its files fail again, shows one line and one button instead of an
  empty card.
  1. The wording: "Couldn’t load." with the button "Try again" (the existing "Try again" string, the same in every
     window; typographic apostrophe as in the windows' other strings).
  2. Yes to one inline script per page, the load watcher, allowed by its exact SHA-256 in `script-src` (in the
     page's meta policy and the Worker's header policy, never `'unsafe-inline'`). The pages' stated rule "no inline
     script" becomes "one hash-pinned inline script, the load watcher". The vault frame's policy is unchanged.
  3. Part B (the callback's relay write re-sent once when `fetch` rejects, and the same line and button if it fails
     again) is built after Part A, in its own PR; it is not in this branch.
- **Why.** When a network change fails a page's script files, not one line of Journear code runs: the window stays
  empty and the app waits up to 5 minutes. Only code inside the HTML is sure to be there when the HTML is, so the
  watcher has to be inline. It reloads only a page whose own code never ran, so nothing was read, posted or relayed
  twice; the reload is remembered per path in `sessionStorage`, so it happens at most once without a click.
- **Rejected.** A separate watcher file (fails with the rest on the same connection); `<meta http-equiv="refresh">`
  (reloads healthy pages, can't count); the vault or SDK reloading the window from outside (can't tell a stuck
  callback from a person at Google); a timer for a load that hangs (would reload slow but healthy pages); wording B
  "This window didn’t load." and C "Journear isn’t reachable right now." (longer; C blames Journear for the person's
  own connection); leaving Part B out.
- **Known gap** (found building Part A, 2026-12-16): in WebKit (Safari) a reload doesn't bring back a page whose
  preloaded chunks failed, since WebKit reuses a failed `modulepreload` from its memory cache while the failed page is
  alive. There the line shows after the one reload, nothing loops, and the app's call waits as before; closing the
  window and starting again is the way on (`docs/architecture.md` "When a window's files fail to load").
- Address impact: **none**.
