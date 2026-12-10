### D135. Links wait for the owner after a migration from pre-v3 state
- Date 2026-10-30 · Status: built (`feat/email-login-1`), from the review (LOW-4)
- Decision: `migrate` (v2 → v3) and `migrate_v1` set `unrecorded_wallets = true`; while it is set every link, automatic
  or explicit, panics `Links wait until the owner accepts the wallets opened before v3`. The owner's
  `accept_unrecorded_wallets()` (one way, event) clears it. `new` starts with `false`. sandbox-dev accepts after its
  v3 upgrade (its pre-v3 wallets are test data, D122); the mainnet runbook creates the signer with `new` on v3 and
  checks `get_config().unrecorded_wallets == false`.
- Why: wallets derived before v3 aren't in `opened`, so "has a wallet" would be wrong for them and a funded pre-v3
  Google wallet could be silently joined to an email account in case A. A migration argument isn't possible: v2's
  `execute_upgrade` calls `migrate` with empty input.
- Rejected: documenting it only (the review's point); a migrate argument (above).

