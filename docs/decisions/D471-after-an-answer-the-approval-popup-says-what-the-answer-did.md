### D471. After an answer the approval popup says what the answer did, and counts down its real time left
- Date 2026-11-09 · Status: asked for by the user (the screen and its request wording), the consent wording and the
  Close now guard confirmed by the user 2026-11-09 · Built on `fix/approval-waiting-screen` (`packages/web/src/auth/approve-page.ts`
  `answeredView`, `idleClose`; `auth.css`) · Number note: the next free number above D470 on `origin/develop`; renumber
  at the merge if another branch took it
- Decision: the screen that said "Done / Waiting for the next request from {app}…" for the popup's 15 s reuse
  (unchanged, as is the queue) now says, by kind of answer: an approved request **Approved** with a check mark, "You can go
  back to {App}." and "If it needs another approval, it’ll appear here."; a rejected request **Declined** and "Nothing
  was signed."; an allowed consent **Allowed** with the same two lines; a refused consent **Not allowed** and "Automatic
  signing wasn’t turned on.". Under each: "Closing in N s" and **Close now**.
- Why: "Done" was inaccurate (the request is approved; the transaction may not be sent), and the waiting line didn't
  say the window would close. A consent signs nothing, so "Approved" and "Nothing was signed" don't fit it, and "Not
  allowed" says what actually happened: the vault records the refusal and automatic signing stays off.
- The countdown: one deadline, set where `idleClose` schedules the close, and only `answer()` shows it. The text is
  read from that deadline at each whole second (a throttled background window can't make it wrong) and cleared with
  the idle timer by a new request, a close and `hana:approve-close`. The loading screens' `idleClose` (15 s on a
  vault-opened popup, 8 s on a partner-opened one) show none: nothing is promised there. It isn't a live region (the
  result above it is), and nothing animates.
- Close now takes the timer's path (`byeAndClose`: `hana:approve-bye`, then close), so the vault stops reusing the
  window. It ignores clicks in the screen's first 1 s (`GUARD_DELAY_MS`, as D36) so the rest of a double-click on
  Approve or Reject can't close the window and cost the follow-up, and the page never focuses it. In the 420 × 680
  popup it sits well above where Approve and Reject were (checked in `tests/approval.spec.ts`); the 1 s covers a short
  or scrolled window.
- Alternatives: (a) the full Approve guard on Close now (an arming gesture, then a press after it): one more tap for
  a touch user on a button that can sign nothing; the guard exists for signing. Not done. (b) A button that stays
  disabled for the 1 s: a flash of a disabled style on every answer, for a click nobody means to make. Not done. (c) An
  `aria-live` countdown: read out every second. Not done.

