### D248. Turning email on for the demo app is by hand on sandbox-dev
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) (who owns the demo's scope, and the owner's `propose_change` command) ·
  Source: D234 (batch 8's order), `docs/operations.md` "Email login demo on sandbox-dev (batch 8a)"
- **Only demo and test scopes get email in 8a.** Every email identity opened in 8a is a wallet of its own, and it can never join a Google account later (the contract refuses a link to an identity that already has a wallet: "Sign-in method already has a wallet"). Nothing writes `email_hints` before google-match (batch 8b), so case B never happens in 8a: a Google user who picks email with their Gmail address gets that second wallet. So email is turned on only for scopes whose
  users are Hana's own testers (the demo's), never for a scope with real Google users, until google-match's hint
  writes or a merge path ship (`docs/mainnet-readiness.md` row 7.1g).
- Decision: `login_methods = 'google,email'` for the demo app by a D1 statement, then the scope's email client
  through the staff client proof and the scope owner's `propose_change(AddClient)` (timelocked), then the 8a pages
  and API. There is no CLI command for either yet (the console toggle is batch 9). Real mail needs SendGrid; the
  `outbox` stub stays `local*`-only. Before SendGrid, the internal demo runs on the local e2e stack (the outbox,
  mocked chain and MPC), said as such.
- Rejected: allowing the outbox on sandbox-dev (codes in a store operators can read on a shared env); a temporary
  sender (more code that would ship to a real env).
- **"Demo scopes only" lifted by batch 8b (2026-11-03, to confirm):** every Google login of an app with email now runs
  google-match, which writes the hint, so an email login of a Google-wallet address reaches case B instead of a second
  wallet. The residual (a Google wallet opened before its app turned email on has no hint until its owner's next
  Google login there) is accepted per scope or waited out (`docs/operations.md` "Turning linking on (batch 8b)",
  `docs/mainnet-readiness.md` row 7.1g). Turning email on stays by hand until batch 9.
- 2026-11-03: the scope's email client now has a command, `admin sandbox-dev scope:add-email-client --scope s2`
  (D253); the demo's scope is `s2`, owned by `hana-id-admin-dev1.testnet`.


Superseded by: `docs/architecture.md` "Automatic linking", "Key export": The path from `get_identity` (batch 7); email export over the export window's own session (D258); D248's limit lifted where Google logins write hints (was: Batch 8a: the vault fixes the path from the token (D249); no key export for email wallets (D246); email for demo scopes only (D248))
