### D1198. Partner terms clause for unconfirmed addresses approved
- Date 2026-12-21 · Status: **decided by the Tech Lead (2026-12-21)** · Branch: `feat/sonic-s1-network`
- **Decision.** The Tech Lead approved this partner terms clause as written on 2026-12-21: "Addresses delivered through the unconfirmed-addresses event are provisional. You may use them only to display the user's balances and account information while sign-in completes. Until they are confirmed you must show them only in shortened form, marked as not yet verified. You must not present them as a deposit or receive address, let the user copy them, use them for any payment or signing, store them, or treat the user as signed in, and you must discard them when told to or when sign-in does not complete."
  1. The text is the substance of the clause. The legal phrasing in the agreement may differ.
  2. Early addresses get switched on for Sodax's own app once its org and app exist and Sodax accepts the clause.
  3. This settles decision 14 of the instant sign-in spec (the partner terms clause for unconfirmed addresses).
- **Why.** Journear can't control what a partner's app does with an address it receives early, so the rule has to be in the partner's agreement. D1196 point 3 approved the clause in principle and asked for the exact text first. This is that text, so the clause no longer holds back switching early addresses on for Sodax.
- **Rejected.** Switching early addresses on for Sodax's app before its org and app exist, or before Sodax accepts the clause.
- Address impact: **none**.

Amends: D1196
