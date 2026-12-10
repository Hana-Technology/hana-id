### D193. D139's unrecorded_wallets alert, and the email issuer in the governance diff
- Date 2026-11-02 · Status: confirmed by the user (2026-11-02); built (`feat/email-login-5`), deployed on sandbox-dev
  2026-11-02 · Source: D139; build of
  `docs/email-login-spec.md` "Watchdog"
- Decision: every run with `get_config().unrecorded_wallets == true` on an env that isn't a dev env (`local*`,
  `sandbox*`, the same rule as `@hana-id/env` `isDevEnv`) raises the critical condition `unrecorded_wallets` (alert
  only), resolved once the owner accepts. The governance diff also treats as critical: `unrecorded_wallets` changing
  (an upgrade setting it, `accept_unrecorded_wallets` clearing it), `email_issuer` (`set_issuer("email")` creating it or
  changing its iss values), `email_issuer_keys` (an active email kid gone without a queued removal), and
  `email_signer_policy` (`mark_self_issued`, or signers or `required` changed by an upgrade). With D200 the diff also
  carries the link alarm thresholds from `get_link_stats()`: `link_thresholds` rising (or appearing with the view) and
  a `pending_thresholds` raise appearing or changing are critical; lowering, or a pending raise cancelled, is a warning; a
  pending raise coming into force as scheduled is info.
- Why: D139 asks for the alert on every non-dev env; the owner's immediate email issuer actions leave no pending
  state, like Google's (`issuer`, `issuer_keys`), so the diff is the only place they show.

