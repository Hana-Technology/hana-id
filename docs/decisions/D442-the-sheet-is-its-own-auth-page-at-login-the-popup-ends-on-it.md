### D442. The sheet is its own auth page; at login the popup ends on it; the approval popup's account line and the sheet revoke
- Date 2026-11-06 · Status: decided while building, **confirmed by the user 2026-11-09** · Built: `packages/web/src/auth/share-page.ts`,
  `share-handoff.ts`, `vault/email-share.ts`, `approve-page.ts`
- Decision: `/share-email` (CSP `connect-src` the API only). `at_login`: auth-params carry `emailShare`, and the login
  popup, instead of closing at the end (the callback after its relay, the email step on the vault's `done`), goes to
  `/share-email?from=login`; the vault, after the key passed its check and before it answers the login, reads the state
  and shows the sheet there when it is `not_asked`, else tells the window to close; for a Google record-only login it
  awaits google-record (30 s at most) for the blob. A closed popup, no hello within 20 s, or any failure: the login
  finishes, asked again next time. `requestEmailSharing()`: the SDK opens `/share-email?from=partner&v=…` in the click
  (the launcher when blocked); an address already shared shows "Stop sharing" / "Done". The approval popup's account
  line shows "Email shared with {App} · Stop sharing" while the vault's last known state is `granted`. "Share email" is
  the approval popup's guarded button (D36); the D42 caveat is shown for an app on its own Google client.
- Why: the login state machine stays as it was (one flag and two close points); the sheet works the same in both
  places; D411 point 6 names the popup's account view, and the approval popup's account line is its only one (D395).
- Trade-off: an app whose signing is all auto-approved shows users no approval popup, so its only revoke path until
  Hana Home is the sheet the partner opens.
- Amended 2026-11-09 (the user): an app that has an auto-approve policy and email sharing on must offer its users a
  visible control that calls `requestEmailSharing()`, so every user can stop sharing. It is a requirement in
  `docs/integration.md`, not technically enforced; Hana Home's revoke replaces it.

