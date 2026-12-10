### D456. Each relayer pool holds only what an endpoint relays
- Date 2026-11-09 · Status: decided while building, confirmed by the user 2026-11-09 · Built on `fix/before-mainnet-sweep`
  (`apps/api/src/relayer-config.ts`, `gas.ts`, `scripts/lib/contract.ts`, the sandbox tests) · Closes security.md (h)
- Decision: `prune_sessions` leaves the session pool; `register_scope` and `apply_pending_config` leave the owner pool,
  with their gas entries and `register_scope`'s per-proof gas. `prune_sessions` and `apply_pending_config` can be called
  by anyone from their own account. If public registration ever opens, `register_scope` returns with its own review
  (`docs/contract-interface.md` already says the API must not relay it while a sponsor pays its storage).
- Why now: it had been folded into batch B's allowlist step, which never ran and can't while `/v1/sessions` remains the
  vault's fallback; a mainnet env gets the narrow keys from its first deploy at no cost.
- Cost: on sandbox-dev, once: the relayer keys are deleted and re-added, a short outage of logins there
  (`docs/operations.md` "Narrowing the relayer keys"). Batch B's state 2 and 3 are still open and are not decided here.
- Note (2026-11-09, independent review of `fix/before-mainnet-sweep`; `fix/before-mainnet-sweep-2`): the outage is gone.
  `deploy-contract`'s `relayer-keys` step now swaps each wrong-permission key in place: one transaction per pool on the
  relayer account, `DeleteKey` then `AddKey` of the same public key, so no key is ever missing and a failed transaction
  changes nothing (near-sandbox test `access_keys_a_relayer_key_is_swapped_in_one_transaction`). A full-access key in a
  pool file stays a blocker: the plan never deletes one. The narrowing runbook is now a single `deploy-contract --yes`.
  A swapped or re-added key restarts at a nonce on a whole multiple of 10^6 (NEAR's AddKey), so the admin's nonce check
  now takes such a nonce with no ledger row as a new baseline (`rebaselined`), explained and not `nonce_unexplained`: the
  review's false alert. Residual: a holder of a leaked key could deliberately aim one last transaction at such a nonce to
  pass this check, at the cost of allowance the watchdog watches (`docs/security.md`, the nonce check).

