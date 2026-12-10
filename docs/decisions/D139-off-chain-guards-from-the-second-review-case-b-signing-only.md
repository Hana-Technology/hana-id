### D139. Off-chain guards from the second review: case-B signing only after the popup's own email step; a watchdog alert
- Date 2026-10-30 · Status: obligations for later batches (`docs/email-login-build-plan.md` batches 5 and 8), from
  the second review (N2, N4)
- Decision:
  - The vault signs a linked payload with `join = 2` (an email identity joining the Google identity's account) only
    when this same popup ran the user's email-code step for this login (`verify` → `linkTicket`) and the link token's
    `sub` equals the `sub` of the address verified there. A case-B token offered during a plain Google login is
    refused.
  - The watchdog raises a critical alert whenever `get_config().unrecorded_wallets` is `true` on an env that isn't a
    dev env.
- Why: since D133 a case-B join happens only when the vault signs the linked payload, so the vault is the last check
  that the user really proved the email address in this flow; without it a compromised issuer service could serve a
  case-B token during a plain Google login. The flag must never be true on mainnet (D135); a runbook check alone can be
  skipped.

