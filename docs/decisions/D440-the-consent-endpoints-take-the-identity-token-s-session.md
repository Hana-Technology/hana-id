### D440. The consent endpoints take the identity token's session proof over their own payload, and check the share and session as a mint does
- Date 2026-11-06 · Status: decided while building, **confirmed by the user 2026-11-09** · Built: `apps/api/src/identity/email.ts`,
  `packages/core/src/identity.ts` `emailConsentPayload` (vectors in `identity-v1.json`)
- Decision: `POST /v1/identity/email-consent/state`, `/v1/identity/email-consent`, `/revoke` (vault origin) and
  `/preview` (auth origin); each a single-use session proof (±60 s, the mint's marker) over `"email-consent" ‖
  borsh(action) ‖ borsh(parent_origin) ‖ sha256(sealed_email or "")`; the share ('session' mode) and the on-chain
  session as the mint checks them; the account from the session's path. A decision or a preview is refused while the
  setting is `off` (`409 identity_email_off`); a revoke always works, also while the contract is paused. Without the
  keys every endpoint answers `503 email_sharing_unavailable`.
- Why: the decision binds to the account through the session, never through a page's word (the identity token spec's
  rule), and reuses checks already reviewed.

