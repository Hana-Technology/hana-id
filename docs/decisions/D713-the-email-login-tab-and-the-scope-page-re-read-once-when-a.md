### D713. The Email login tab and the scope page re-read once when a waiting on-chain change unlocks (proposed)
- Date 2026-11-11 · Status: **confirmed by the user 2026-11-11** (asked for by the user, reusing D701's approach; details decided while
  building, to confirm) · Built: `apps/console/src/email.ts` and `scopes.ts` (`now` in the answers),
  `packages/console-core/src/email-views.ts` (`AppEmailAnswer.now`), `web/src/pages/Apps.tsx` (`useReloadAt`),
  `web/src/pages/app/EmailLogin.tsx`, `web/src/pages/Scope.tsx`, `web/src/lib.tsx` (`clockTime`)
- Cause: both pages read the scope's pending changes once. After the timelock (1 minute on sandbox-dev, 24 h in
  production) they still said waiting and offered no Execute until the partner reloaded.
- Decision: the Email login and scope reads answer `now`, the Worker's clock that judged each change's `executable`.
  The page measures its own clock against it (D701's `clockOffset`) and sets one timer to the waiting change's unlock
  time (on the scope page, the earliest one) plus 1 s, then re-reads once; the answer, now `executable`, shows **Ready to
  execute** and **Execute the change** (scope page: **Execute**), and sets no further timer. Coming back to a hidden tab
  after that time (a sleeping laptop's timers fire late) re-reads at once. The shared hook (`useReloadAt`) also serves
  D701's app re-read, which gains the same visibility check. While waiting, the Email login tab says "You can execute
  this from HH:MM." (the reader's local time, the day added when it isn't today on the server's clock) and "This page
  checks again at that time: you don't need to reload it." Execute is offered only when the server says the timelock
  has passed, never by the reader's clock alone; an answer saying "not yet" for a time already past on its own clock
  sets no timer, so no loop of re-reads. Who can execute reads the same everywhere: "any owner" (in the console only an
  owner of an unfrozen organisation can; the contract itself lets anyone). After Execute the Email login tab says
  "Executed: users of this app can now sign in with email." only when this app's email login is on; otherwise
  "Executed: the scope now accepts email sign-in. This app still needs step 1 before its users are offered email."
  (another app of the scope proposed it, or this app turned email off while it waited).
- Rejected: polling while waiting; showing Execute from the client's clock (a fast clock would offer a call the chain
  refuses).
- Address impact: none.

