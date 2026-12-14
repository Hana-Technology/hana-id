### D1049. Simpler approvals, piece 3: Reject is the main button on red windows
- Date 2026-12-14 · Status: **built, for review on its PR** (not merged, not deployed; switched off in every env, sandbox-dev included, until piece 6; the Tech Lead turns it on) · Branch: `feat/approvals-reject-first`
- **Decision.** Decision 4 of D1007 (`simpler-approvals-spec.md` piece 3), behind a manifest switch,
  `approvalWindow.rejectMainOnRed` (default off, no manifest has it). With it on, a window with a red line (the
  approval window's red box, danger line or label, a red line a test run adds, or the automatic-approvals window's
  "can send to anyone" or look-alike line) shows "Reject" ("Don’t allow") as the filled button and the approving one
  outlined, reading "Approve anyway" ("Allow anyway"). The buttons keep their places: Reject first, as on every
  window. Fail closed: only a view that marks itself as having no red line (`data-red="false"`) gets the plain form; a
  missing or unreadable mark, a failed view, a request the window can't read and a refusal get the red form. One way:
  a test run's red line that lands later turns the row in place and never back. The approving button's description
  names the red box's bold first sentence, then the guard's line. The Tech Lead's answers of 2026-12-14: (1) the
  automatic-approvals window is in this piece, its secondary button "Allow anyway"; (2) the amber "can't read this
  message" window stays as it is; (3) the switch is off in every env, sandbox-dev included, until piece 6. This amends
  D765's "one primary" on a red window: there the one primary is Reject.
- **Why.** On a red window the safe answer should look like the way on, and "anyway" says at the moment of tapping
  that Journear advised against it. Fixed places: moving the buttons would put the approving button under a thumb or
  cursor that learnt the other spot, so a hurried tap would land on the opposite answer; swapping looks and one word
  changes what the window recommends without changing where anything is. Fail closed, because a red window shown with
  the plain form is the one failure that matters. Off until piece 6, because while almost every real action is red
  (Journear knows few programs and tokens) a red form on every window would teach people to tap "Approve anyway" by
  habit (D1007 decision 4).
- **Not changed.** The Approve guard (`approve-guard.ts`), its hint (it names the button by its words), what is
  decoded, signed or bound by the approval digest, the answers and the partner's `4001` on Reject, the queue, focus
  (the page never focuses either button; Enter and Escape never approve), any other wording. With the switch off the
  window's HTML is byte for byte as before (tested over every kind of request).
- **Rejected.** Moving "Reject" to the approving button's place, or swapping the order (see Why). A second
  confirmation or a longer wait on red windows (more friction on the windows that are red today for want of a list
  entry, and the guard already stops the timing tricks). Marking amber windows too (the Tech Lead's answer 2). Turning
  it on for sandbox-dev now (answer 3).
- Address impact: **none**.
