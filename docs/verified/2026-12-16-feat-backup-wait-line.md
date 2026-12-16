# Verified on 2026-12-16: `feat/backup-wait-line`

- `docs/passkey-spec.md`: 6.3 E and 6.4's sign-in window line checked against `email-page.ts` `showBackupOffer`, `showLeave` and `readNotice`: after a tap on Add Google or Add email at `leave` the offer stays, buttons off, with "Adding your backup…" in a polite status line until the vault's next word (D1090; not merged, not deployed)
- `docs/architecture.md`: the offer's screen checked against `email-page.ts` and `BACKUP_TEXT.adding`: the `#backup-wait` status line, empty from the start, filled on the tap, replaced on `done` or `stop`, never after Not now, Don't ask again or at `done` (D1090; not merged, not deployed)
