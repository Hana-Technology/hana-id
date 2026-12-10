### D239. What the API keeps of an owner or step-up token (PII, D25, D96)
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); built (`apps/api/src/changes/step-up.ts`, `owner-actions.ts`, `changes/cas.ts`)
  · Source: spec "Fresh sign-in" (a step-up token carries no `email`), D25, D96
- Decision: of a step-up or owner token the API keeps only its sha256 (the single-use marker until `exp`) and, for a
  verified member proposal, its `sub` (`guarded_changes.proposer_sub`, `app_changes.actor_sub`; the on-chain
  `Owner::Oidc` holds the same `sub`). The token, its `email` and its `hd` are never logged, returned or stored; on
  the console paths (`changeOrigins`, `proposeChange`, `ownerAction`) a token carrying them is refused, so a console
  bug can't put a member's address on chain or in the hot DB. `/v1/owner-actions` keeps ignoring them, as before.
  Tests: the PII sweeps of `apps/api/test/owner-actions.test.ts` and `rpc-owner.test.ts` (logs, answers, every D1
  table).
- **Amended 2026-11-04 (D277):** "a token carrying them is refused" is now the claim allow-list (D271, D274), on every
  path that verifies a Google token: `/v1/owner-actions` no longer ignores them, a client proof is held to it too, and
  the step-up token is refused for any claim outside the list, not only `email`, `email_verified` and `hd`.


Superseded by: `docs/api.md` "`POST /v1/owner-actions`": The claim allow-list on every Google token the API verifies: both owner-action tokens on both paths, and the step-up token (D274, D277) (was: Console owner tokens refused for `email`, `email_verified` or `hd` on `ConsoleRpc.ownerAction` only, client proofs unchecked there, `/v1/owner-actions` ignoring them (D237, D239))
