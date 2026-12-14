### D1056. Simpler approvals, piece 7: a line for queued requests
- Date 2026-12-14 · Status: **decided by the Tech Lead 2026-12-14; built, for review on its PR** (not merged, not deployed; switched off in every env) · Branch: `feat/approvals-queue-line`
- **Decision.** The "more coming" line of `simpler-approvals-spec.md` piece 7, behind its own manifest switch,
  `approvalWindow.queueLine` (default off, no manifest has it; independent of piece 6 and of `rejectMainOnRed`). The
  Tech Lead approved the design's eleven recommendations as listed: (1) the line is the last row of the "who is
  asking" box, never under the buttons; (2) it reads exactly "{n} more after this." when requests are waiting after
  this one (`queued − position` ≥ 1); (3) every request after the first in the same window starts with exactly
  "New request." (bold); (4) the "2 of 3" pill stays as it is; (5) the count is the one the vault sent with the
  request, fixed when the window is drawn, never updated live (no vault or protocol change); (6) on the screen
  between two requests (an answered request with more waiting), "Go back to {App}." and "If it needs another
  approval, it'll appear here." become the existing "Loading the request…"; after Reject, "Nothing was sent or
  approved." stays and "Loading the request…" follows it; (7) no "Reject all" in this piece (a follow-up with its own
  design and security review); (8) the automatic-approvals window is not touched (piece 5's); (9) the switch is
  `approvalWindow.queueLine`, off everywhere at merge, turned on by the Tech Lead after seeing the built screenshots;
  (10) no amber caution for many waiting requests; (11) the two findings of the design (an expired request still
  says "Approved"; no screen-reader announcement of a new request) are fixed on their own branches
  (`fix/expired-request-closes-window`, `fix/approval-window-announce`), not here.
- **Why.** Today the next request replaces the last one within milliseconds and the only sign is a small grey pill:
  a person who thinks their tap did not work can tap again on a different request. "New request." says why the
  approving button is off again; "{n} more after this." says this is not the only one. The line is drawn with the
  window, from two numbers already in the message, in Journear's own box far from the warnings and the buttons, so
  nothing moves before the guard releases and nothing about it can make approving faster or hide a warning.
- **Not changed.** The vault and its queue, the messages, the approve path, the approval digest and nonce binding,
  result codes, the Approve guard and its hint, the buttons and their positions, piece 3's red form (decided from the
  view's `data-red` mark, which the line is outside), any other wording. With the switch off the window's HTML and
  both answered screens are byte for byte as before (golden-HTML test).
- **Rejected.** The line under the buttons (it reads as "keep going" and is the one place that could make approving
  faster). A live count (a new vault message, and the window would change or restart the guard while the person
  decides). Replacing the pill with a longer sentence. "Last one", "step" or progress words (more can always arrive; a
  step sounds needed). "Check each one." (wallpaper on every queued window). A "Reject all" control and an amber
  caution for floods (behaviour and a new risk rule; their own pieces if wanted).
- Address impact: **none**.
