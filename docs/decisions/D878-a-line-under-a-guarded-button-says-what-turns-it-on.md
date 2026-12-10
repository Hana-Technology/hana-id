### D878. A line under a guarded button says what turns it on
- Date 2026-11-19 · Status: **decided by the Tech Lead 2026-11-19** ("go with 1": the button "disables itself, then
  re-enables after a while, it's very random" with nothing explaining it); the details decided while building and
  amended after PR 101's review, to confirm; the line under Approve as seen **confirmed by the Tech Lead 2026-11-23**
  (hand-tested: "both unbroken address and the hint under Approve looks good."; "confirm the batch"), the split at
  the end of "To confirm" · Extends D36, D113, D430 (changes neither) · Built on
  `feat/unbroken-address-copy`: `packages/web/src/auth/guard-hint.ts` (new: `GuardHint`, `GUARD_HINT_TEXT`, `AWAY_MS`,
  `DWELL_NOTE_MS`, `coarsePointer`, `inputKind`, `quietly`), `auth/approve-page.ts`, `auth/share-page.ts`,
  `auth/key-reveal.ts` (`ScreenGuard.hint`, `KeyReveal.hint`), `auth/export-page.ts`, `auth/home-export.ts`,
  `auth/ui.ts` (`reservedLine`), `auth/css/base.css` (`.reserved`, `.guard-hint-box`); tests
  `packages/web/test/auth/guard-hint.test.ts` (new), `approve-page.test.ts` ("D878", with a hint that throws),
  `share-page.test.ts`, `export-page.test.ts` (typing with real key events), `home-export.test.ts`,
  `apps/e2e/tests/approval-window-ui.spec.ts` (the line appears, changes and goes; the buttons don't move).
- Decision: every button the Approve guard holds (Approve, Allow, Share email, the export window's and Passport Home's
  Continue, Show key and Copy key) has one short line right under its row while the guard holds it. It describes the
  button and what turns it on; it never tells the user to go on or to approve. {B} is the held button's name as it
  reads at that moment ("Approve", "Show key", "Hide key"; two names, "Show key and Copy key", with the verb to match):
  - for the guard's first second after a new screen or after the window gains focus: "One moment…" (nothing turns the
    button on yet, so no action line shows then, whatever input comes in);
  - then, by the input last seen (before any, the device's main pointer by `(pointer: coarse)`): mouse "{B} turns on
    when you move your mouse.", touch "{B} turns on after one tap on the screen.", keyboard "{B} turns on when you press
    Tab. Wait a moment on it before pressing Enter." Only real keyboard use switches to the keyboard line: Tab, an arrow
    key, Enter or Space, not while composing (IME), not "Unidentified" or "Process", not inside a text field (a phone's
    on-screen keyboard typing the confirmation word);
  - once on, an Enter or Space on the button before it has held focus for 500 ms (D113's dwell, which refuses it):
    "Enter works on {B} after a moment." for 3 s or until focus leaves the button;
  - while the window has no focus for longer than 400 ms: "{B} is off while this window isn’t in front." (a shorter
    blur keeps the line as it was, so a focus bounce doesn't flicker it; the focus that ends it shows "One moment…");
  - nothing when the button is on, when nothing is to be answered, when the screen has no guarded button (a request
    the window can't read), or when the button waits for something else (the typed word, the ticked box).
  Each is true for its input when it shows: a mouse press never arms, a move does; after the wait one tap anywhere
  arms and that tap never approves; Tab arms, and a keyboard press acts only after the dwell.
- The guard is unchanged: `approve-guard.ts` is byte for byte as before (a test pins its hash; its own tests
  untouched and passing). The line is display only. On every event the page calls the guard first, then the hint
  inside `quietly` (a try/catch), so a fault in the hint can never skip, reorder or undo a guard call (a test makes
  every hint method throw and runs the guard's delays, arming, resets and approval unchanged). The hint keeps its own
  copy of the 1 s marks and of the dwell only to pick its words and never feeds anything back. A plain paragraph: not
  a button, not focusable, no pointer target beyond the window's. Its space is always that of its longest sentence for
  the buttons on screen (ui.ts `reservedLine`: hidden copies of every sentence in the same grid cell), so neither
  button nor anything below moves when it appears, changes or goes, at 320 px and zoomed too. Screen readers: the
  guarded buttons name it in `aria-describedby`; it is not a live region (the guard resets on every focus change).
- What it tells a page that coaches the user: nothing new. That a move, a tap or Tab turns the button on, and that
  there is a short wait, is what D36 and D113 already do in public code; an attacker could say as much on their own
  page. The accepted residuals stay as they were (D36: repeated taps; D113: a coached Tab, pause, Enter).
- Rejected: a live region (repeats on every reset); a countdown or a progress bar (the wait isn't only time); hiding
  the button until it is on (a button that appears under a finger is the mis-click the guard prevents); changing the
  guard to report its own phase (the guard stays as decided); words that tell the user to go on ("… to continue"),
  which read as Journear coaching an approval.
- Note 2026-11-23 (D888): on Passport Home any change of layout around the move flow (the top bar's height, its
  notice, a refusal, a tool above it changing height), and any input after a guarded button's place in the page
  changed, calls the guard's `rendered()`, so the guarded buttons need a fresh wait and arming gesture after anything
  moved; the guard itself is unchanged. The line a failed copy leaves
  keeps its space, and this line no longer gains the page's 8 px paragraph margin when its words appear.
- Address impact: none.
- To confirm: (1) the words above; (2) "One moment…" during the first second; (3) the first guess from
  `(pointer: coarse)` before any input; (4) 400 ms before the "away" line, and a shorter blur keeping the line;
  (5) the dwell line for 3 s; (6) the line under the buttons, centred in the popups and at the start of the line on
  Passport Home, with the space of its longest sentence kept; (7) `aria-describedby` rather than a live region;
  (8) the same line on Share email and the export screens.
  **2026-11-23** ("confirm the batch"): (2), (6) in the approval popup, and of (1) the mouse line ("{B} turns on when
  you move your mouse.") **confirmed by the Tech Lead** (hand-tested); still open: the rest of (1) (the touch, keyboard,
  Enter and "isn’t in front" lines), (3), (4), (5), (7), (8) and (6) on Passport Home.

