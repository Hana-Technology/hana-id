### D246. No key export for an email wallet in batch 8a
- Date 2026-11-02 · Status: retired by the user 2026-11-09 (replaced: Lifted: email wallets now export like Google ones, after a fresh email code in the export window (D258)); built (`vault.ts` `startExport`) · Source: spec "Export resolves the path the
  same way"
- Decision: `hana.exportKey()` on a session whose path isn't `#google#` is refused before any window opens (`4200`,
  `data.reason: 'email_export'`). The export window re-authenticates with Google only (export mode); an email
  re-authentication there (the code step in export mode, an email-token check in `export-page.ts`) comes with a later
  batch. Refusing is safe: the export window would otherwise sign in with Google and stop at its address check.
- Rejected: building export's email step now (not needed for a plain email login).
- **Lifted by batch 8b (2026-11-03, `feat/email-login-8b`; the user's request):** an email wallet exports like a
  Google one, after a fresh email code in the export window over its own session (D258); `data.reason:
  'email_export'` no longer exists.


Superseded by: `docs/architecture.md` "Automatic linking", "Key export": The path from `get_identity` (batch 7); email export over the export window's own session (D258); D248's limit lifted where Google logins write hints (was: Batch 8a: the vault fixes the path from the token (D249); no key export for email wallets (D246); email for demo scopes only (D248))
