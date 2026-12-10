### D176. Identity mint limits: narrow to wide, sliding, none shared with the vault; the replay marker last
- Date 2026-10-30 · Status: in force on `feat/identity-token-2` (`apps/api/src/identity/limits.ts`, `token.ts`
  `identityQuota`, `rate-limiter.ts` `hitSliding`) · Source: the identity token's security review (M1, L2, L3, L5)
- Decision: `/v1/identity/token` asks, in turn: the vault gate's per-IP binding (only: the app's `vault:minute` quota
  is no longer used, so mints can't starve unlocks) → … → the session proof's signature → per session key 10/min
  (binding) → not paused → share → chain session → wallet proofs → the single-use marker → per account root 30/min
  (binding `IDENTITY_ROOT_LIMIT`, keyed by the HMAC `sub` bytes) → per app `identity:minute` (10 × plan `per_minute`)
  and `identity:hour` (plan `per_day`, at most 100 000) → per scope `identity:hour` (2 × the app's) → global: a hard
  breaker of 1 000 000/h (≥ 10 × any app's ceiling, so no one tenant can trip it) and a soft line at 100 000/h that
  logs `identity_volume_alert` (critical) without refusing. The app, scope and global windows are sliding (the
  previous bucket weighted by its overlap) and counted only for a request that passed every other check; a refusal by
  a later window takes the hit back from the earlier ones. The marker is reserved only once the proof is known to be a
  live session's (random keys create none), keyed `sha256(sessionPk ‖ u64le(issuedAtMs) ‖ nonce)` (independent of the
  signature's encoding), and an alarm on the marker object deletes expired markers.
- Why: the global hourly breaker was reachable by one tenant (three free apps at 600/min) and then refused every app
  for up to an hour. Amends D173's global ceiling (100 000/h, refusing).
- Rejected: one exact per-root object (a Durable Object per user per hour; the binding is a flood limit anyway).

