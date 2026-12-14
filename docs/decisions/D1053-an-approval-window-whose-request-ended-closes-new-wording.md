### D1053. An approval window whose request ended closes; new wording waits
- Date 2026-12-14 · Status: **built on the branch, not merged, not deployed; amended the same day by D1054 (the full fix, approved by the Tech Lead), on the same branch** · Branch: `fix/expired-request-closes-window`
- **Decision.** The fix with no new words, built first. A request that reaches its 5 minutes while its approval
  window shows it was rejected (the partner gets 4001, a consent `{granted: false}`) but the window was never told,
  so Approve stayed live and a press said "Approved. Go back to {App}." (a consent "Allowed") although nothing was
  signed or allowed. The same happened when the partner page had closed or navigated away. Now:
  1. **Expiry closes the window.** `approvals.ts` `expire`: when the expired request was on show and nothing else came
     on show in its place, the vault sends the existing `hana:approve-close` (as at a logout) and closes the window.
     With another request waiting and the window active in the last 15 s, the next request replaces it as before;
     with the window idle past 15 s it was already closed and the launcher shown.
  2. **A late timer counts as expiry.** An answer that reaches the vault after the 5 minutes (a throttled timer had
     not fired yet) ends the request as the timer would, rejected, and closes the window; it was ignored before,
     leaving the request and the window standing.
  3. **No vault, no answered screen.** `approve-page.ts` `answer`: if the vault window is gone (the opener closed, the
     partner page's vault frame missing, or the post throwing), the window closes instead of saying what the answer
     did. Reject and Allow likewise.
  Unchanged: the approve path's checks, the digest binding and nonce, the result codes, the Approve guard, the
  reject-first switch (D1049) in both states, and what partners get. No user-facing text added or changed.
- **Why.** These windows guard money: a window that says "Approved" when nothing was signed tells the person the
  wrong thing. Closing the window is a fix that needs no new wording.
- **Rejected.** Shipping the full fix now (a new vault-to-window `hana:approve-answered {id, outcome}`, the window
  saying "Approved" only on the vault's word, otherwise a "Not approved" screen): it needs a new message and new
  lines, which wait for the Tech Lead. Known until then: with a late vault timer the window can show its "Approved"
  screen for an instant before the vault's close arrives (nothing is signed).
- Address impact: **none**.
