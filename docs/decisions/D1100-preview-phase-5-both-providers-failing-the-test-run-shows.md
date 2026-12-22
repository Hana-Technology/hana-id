### D1100. Preview phase 5: both providers failing the test run shows the amber line; Approve waits up to 2 s
- Date 2026-12-16 · Status: **decided by the Tech Lead 2026-12-16** (option A for finding 3 of PR 455's security review, relayed via the hana-id-decisions session); built on `feat/evm-preview-phase-5`, merged into `next` 2026-12-16 (PR 455), deployed to sandbox-dev on 2026-12-17 (its after-deploy browser check is not yet recorded) · Branch: `feat/evm-preview-phase-5` · Continues D1096
- **Decision.** On the double-check's windows (an exact card that says what moves, D1096):
  1. When both providers answered the block reads normally and then **both** failed the test run itself (each timed
     out, refused it with an error answer, or failed at the HTTP level), it counts as the transaction's doing
     (`cause: 'transaction'`): the amber "Journear couldn’t try this out first. Approve only if you expected this from
     {App}." line. One provider failing stays as before (quiet). A provider's other faults (an unsupported method, a
     broken answer) stay quiet. At the window's 8 s limit the engine is given one turn to say what was out.
  2. A press of Approve while the first run is still out waits for it, at most **2 s**, with "Checking what this would
     do…" on show. A result with something to read by then (a red or amber line) holds the press, shown, the guard
     restarted; otherwise the press goes through with the window as it was. The estimate windows are not held.
  3. **The slow re-check** (decided by the Tech Lead 2026-12-16, option A, relayed via the hana-id-decisions session,
     after PR 455's round-3 review): at Approve's re-check, both providers still out at its 3 s limit (point 1's
     cause, slowness only) still holds the first press with the amber line, on every window, but without "This
     changed since you opened it" (nothing is known to have changed); the second press goes through. A real change
     (any other result that is worse) keeps "This changed…".
- **Why.** Finding 3 of the security review: a transaction could still reach silence on these windows by being heavy
  enough to time out, by getting itself refused, or by an app pressing before the first run lands. Rare false ambers
  when both providers are overloaded at once are accepted.
- **Rejected.** Recording the routes as accepted gaps (B). For point 3: keeping "This changed…" on a slow re-check
  (it says something changed when nothing is known to have), and letting the press through (a contract could then
  turn the re-check off by being slow). Holding Approve for the whole 8 s (too slow for the normal
  case). Counting one provider's failure (one provider could then force the amber line on every window).
- Address impact: **none**.
