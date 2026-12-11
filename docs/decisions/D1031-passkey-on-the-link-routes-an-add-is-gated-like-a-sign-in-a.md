### D1031. Passkey on the link routes: an add is gated like a sign-in, a cancel or unlink is not
- Date 2026-12-11 · Status: **built (P5-b), following D250/review L6 and P5-a's precedent; for the Tech Lead's review on the PR** · Branch: `feat/passkey-p5b-links` · Relates to D1028, D1013, D1021, D972, D250
- **Decision.** With `PASSKEYS` on and a v7 contract, a passkey's ordinary proof as `/v1/link`'s `accountJwt` (an add)
  needs `passkey` in the app's `login_methods` (`403 login_method_disabled`) and is held by the app's passkey stop; its
  open-relay slot is the app's. As `/v1/link/cancel`'s or `/unlink`'s `jwt` (a removal) it needs neither: not gated on
  `login_methods`, not held by the stop, its slot from the wallet's own pool. Every route keeps the address's block,
  the verification, and the mismatch settling of a sign-in.
- **Why.** It is exactly how an email token is treated on the same routes (an add needs `email` in `login_methods`; a
  cancel or unlink takes one whatever they say, review L6), how `POST /v1/login` gates a passkey (P5-a), and how the
  removal routes treat a passkey (`retire.ts`: a request held by the stop, a cancel not). An add is a sign-in-like
  spend for the app; a cancel or unlink is how a holder undoes a hostile link or removes a hostile backup ("Remove that
  sign-in", D1028), which must stay possible after a partner turns passkeys off or staff stop them.
- **Rejected.** Gating the removals too (would lock a holder out of undoing a takeover once the app turns passkeys
  off); gating nothing (a scope's passkey client in force for one app of a shared scope would let another app's page
  add backups with passkeys it never chose); the app's pool for removals (other wallets' sign-ins could hold a
  removal shut).
- Address impact: **none**.
