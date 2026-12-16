### D1090. While a backup chosen after a passkey sign-in starts, the offer says Adding your backup…
- Date 2026-12-16 · Status: **decided by the Tech Lead 2026-12-16 (relayed through the decisions session); built on
  `feat/backup-wait-line`, not merged, not deployed** · Branch: `feat/backup-wait-line` · Relates to D1027, D1038
- **Decision.** On the backup offer after a passkey sign-in, when it shows at `leave` (`email-page.ts`
  `showBackupOffer`), a tap on **"Add Google as backup"** or **"Add email as backup"** keeps the offer on screen with
  its buttons off and shows the line **"Adding your backup…"** (exact words, with the ellipsis character) until the
  vault's last word arrives (several seconds). The line is a polite status region (`role="status"`,
  `aria-live="polite"`, `#backup-wait`): in the page from the start, empty and not shown, filled on the tap so a
  screen reader reads it. The next screen replaces it on `done` (the email step, or the way to Google), the error on
  `stop`. It is never shown where nothing is added: "Not now", "Don't ask again", and the offer at `done` in a window
  that stayed (there a choice goes on at once, with nothing to wait for). Amends D1084 item 5 ("everything after a
  choice" unchanged): the wait after the choice now has this line.
- **Why.** PR 432's security re-review (low 2) found the wait after the choice looked frozen. As built before this
  change, the wait swapped the offer for the plain "Signing in" / "Finishing sign-in…" screen (its box "Signing in to
  {App}"), which reads as a new sign-in rather than the backup just chosen, and says "Signing in to" where D1084 chose
  "Your wallet in". The line says what is happening, on the screen where it was chosen.
- **Rejected.** A separate wait screen (one more screen change for a few seconds). The old "Finishing sign-in…" wait
  (it doesn't say a backup is being added).
- Address impact: **none**. No path, key or derivation input changes; wording and one screen's wait only.

Amends: D1084
