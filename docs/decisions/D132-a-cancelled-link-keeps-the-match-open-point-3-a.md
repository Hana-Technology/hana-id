### D132. A cancelled link keeps the match (open point 3 → A)
- Date 2026-10-30 · Status: confirmed by the user, built (`feat/email-login-1`) · Source: conversation
  (`docs/email-login-build-plan.md` open point 3)
- Decision: `cancel_link` does **not** mark the pair `unlinked`. After a user cancels a pending link, the next login
  with the other method still sees the match and offers only "Link and continue" or "Sign in with {the other
  method}": no second wallet. Only `unlink_identity` marks a pair.
- Rejected: marking cancelled pairs (an email login would then make its own wallet after a cancel).

