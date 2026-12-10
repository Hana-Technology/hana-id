### D398. A close inside D347's COOP window ends the login after 90 s without an answer, not after 5 minutes
- Date 2026-11-05 · Status: **asked for by the user** (2026-11-05, "yes make it give up after about 90 seconds";
  implementation choices: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code)) · Built on `fix/popup-early-close-deadline` (`packages/web/src/vault/login.ts`
  `POPUP_WATCH.earlyCloseDeadlineMs`, `PopupTask.watchPopup`, `popupWait`, `stopWatch`) · Amends D347 ("the watch
  stops for the rest of that login, which falls back to its 5-minute limit") and the partner guide's "An unfinished
  login" (a close within seconds of reaching Google's page was `login_timeout` after 5 minutes). Built as D385 and renumbered
  D398 at merge (D384–D397 were taken on `develop` by then).
- Context: people close the popup 2–5 s after Google's account chooser appears, inside D347's 8 s window, so the
  partner showed "signing in…" for 5 minutes. Checked again on 2026-11-05: Google's sign-in pages still send COOP
  report-only; Google's OAuth error page enforces `same-origin` (the handle reads closed about 0.5 s after it
  commits); Gmail moved from report-only to enforced in January 2026. The window stays: a sign-in page that starts
  enforcing would otherwise cancel every login on arrival.
- Decision:
  - A `closed` reading within `severWindowMs` (8 s) of a `google` signal, before `back`, still stops the watch (the
    handle can't be read again either way), and now arms a deadline: `POPUP_WATCH.earlyCloseDeadlineMs`, 90 s from
    that reading, on the vault's injectable timers.
  - The popup's answer before the deadline (whatever ends the wait in progress: the first slot, a follow-up screen's
    answer, a link task's slot; only an open window can write one) shows the window was open behind a switch: the
    deadline is cleared and the login goes on. The handle stays unread for the rest of that login, whose later waits
    have the 5-minute limit only, as D347 had.
  - No answer by the deadline: the popup is taken as closed, exactly as a detected close. After the 1 s grace, a
    wait in progress ends with `login_cancelled`, `data.reason: 'popup_closed'`; the relay reads abort, the keys are
    dropped and a later slot write is never read. A vault working alone at that moment (google-match, the chain)
    finishes, and a later wait on the popup ends at once.
  - Every end of the login clears the deadline: success, `hana_cancelLogin`, a newer login, `login_timeout`, any
    error. The 5-minute limit wins when it comes first (a close in the window more than 3.5 minutes into the login).
  - It applies wherever the 8 s rule does: the first trip to Google, D273's interactive retry and token_first's
    silent second trip (the callback's own `google` signal), a follow-up screen's "Google again", and link tasks.
  - The public surface is unchanged: the same code and `popup_closed` reason as any close; only the timing differs
    (about 90 s rather than about 2 s).
- Why: the quick close is common, and 5 minutes of "signing in…" after the user has left is the bug D347 fixed for
  every other close. 90 s is longer than a normal Google sign-in (choose an account, or type a password and a second
  factor) and well inside the 5-minute limit.
- Main trade-off: if Google ever enforces COOP on its sign-in pages, every login's handle reads closed on arrival, and
  a user still on Google's pages 90 s later (a slow password reset, a second factor on another device) is cancelled
  with `popup_closed` while the window is open; finishing then writes a slot no one reads, and the user signs in
  again. Today that applies only to Google's OAuth error page, a dead end anyway. D347's recheck before each release
  (`curl -sI` on the authorization URL and the sign-in pages) is what would show it; a switch to enforcing calls for
  revisiting this number, or for a signal that survives the switch.
- Alternatives: (a) D347 as built (5 minutes): what users saw. Not chosen. (b) A distinct reason,
  `popup_closed_unconfirmed`: a partner does the same for both (the user is gone, or has to start again), and a new
  reason widens the documented surface for no partner action; the vault's timing tells the two apart if ever needed.
  Not chosen. (c) A shorter deadline (30 s): a COOP-enforcing Google would cancel more real sign-ins. Not
  recommended.
- Found while testing (2026-11-05), not fixed here: Chromium drops the popup's `hana:auth-progress` `google` when the
  page navigates in the same task as its `postMessage` (from the chooser's click it never arrived; from the
  Google-only path, now and then under load; navigating one task later delivered it). Where it is lost the vault never
  opens the COOP window, so in Chromium a quick close is a plain close (`login_cancelled` within seconds) and, on a
  Google that enforced COOP, the switch would be taken for a close. Every page that posts `google` (or `relayed`) and
  then navigates or closes is affected (`auth/login-page.ts` `toGoogle`, `auth/callback-page.ts`, `auth/email-page.ts`);
  the fix and its decision are for a separate branch. The e2e case below is `fixme` on Chromium until then.
  Resolved by D400 (2026-11-05): the message wasn't dropped but delivered with a null `event.source`; the pages now
  wait for the vault's ack before they leave, and the e2e case runs on Chromium too.
- Tests: `packages/web/test/vault/popup-close.test.ts` ("a close inside the COOP window": cancelled at 90 s, an answer
  at 60 s signs in, an answer in the grace wins, `hana_cancelLogin`, a newer login, the 5-minute limit first, a later
  trip to Google, a follow-up screen, a link task, no timer left behind); `apps/e2e/tests/popup-close.spec.ts` ("closed
  within 8 s on Google's page", the page's clock fast-forwarded; "an IdP that enforces COOP", Chromium and Firefox).


Amends: D347
