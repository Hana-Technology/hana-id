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
- **Decision, part 2 (the Tech Lead, 2026-12-16, relayed through the decisions session; PR 440's security review,
  low 2).** When, after "Adding your backup…", the flow ends with **no backup added** and the wallet may still have
  none, the finish screen says **"Backup not added. Try again next time you sign in."** (exact words) and the offer is
  **not counted as shown** (`hana.bk` is put back as it was before this showing), so it comes back at the next sign-in
  instead of after 7 days. The cases: the vault's plain `done` sent instead of the proofs because a signing call of
  the page waits or the account couldn't be read again (it now carries `noBackup: true`, which the window takes only
  as `true`, never beside the proofs or a banner); a `done` with no proof for the method chosen (the window answers
  `keep`); and the window's follow-up time limit. That screen stays until Close, so the line can be read (the plain
  finish closes itself). **The exception:** when the wallet got a backup some other way meanwhile (the vault's second
  read finds a member, active or waiting, or a removal), the vault sends the plain `done` without `noBackup`: the
  window shows the plain finish, nothing more, and the offer stays counted as shown. A `noBackup` to a window that
  chose nothing changes nothing. A `stop` after the choice keeps its own error screen.
- **Why.** Part 2: a finish that says nothing after "Adding your backup…" leaves the person thinking the backup was
  added; and counting the offer as shown would hide it for a week from someone who said yes. PR 432's security re-review (low 2) found the wait after the choice looked frozen. As built before this
  change, the wait swapped the offer for the plain "Signing in" / "Finishing sign-in…" screen (its box "Signing in to
  {App}"), which reads as a new sign-in rather than the backup just chosen, and says "Signing in to" where D1084 chose
  "Your wallet in". The line says what is happening, on the screen where it was chosen.
- **Rejected.** For part 2: telling the cases apart in the window alone (it can't: the vault's plain `done` reads the
  same whether a backup came meanwhile or a signing call waits). A separate wait screen (one more screen change for a few seconds). The old "Finishing sign-in…" wait
  (it doesn't say a backup is being added).
- Address impact: **none**. No path, key or derivation input changes; wording, one screen's wait, one optional field
  on the vault's `done` notice, and when this browser's offer record is written.

Amends: D1084
