### D178. A dead or other app's share stops mints in every app of the scope; shares kept as tombstones for 24 h
- Date 2026-10-30 · Status: in force on `feat/identity-token-2` (`apps/api/src/identity/token.ts` `checkShare`,
  `vault/cron.ts` `pruneShares`) · Source: the identity token's security review (L1)
- Decision: the mint looks a session key's share up in any app: a share that belongs to another app refuses the mint
  (`410 session_ended`, `reason: unknown_share`) whatever this app's persistence, so a session revoked (or simply
  persisted) in a `session` app of a scope never mints in a `none` app of the same scope. The hourly cron deletes a
  revoked or absolutely expired share only once it is older than 24 h (the contract's `MAX_SESSION_MS`), so the row
  outlives any on-chain session it could stand for.
- Why: `getShareBySessionPk` was per app and the cron deleted revoked rows within the hour, so a revoked session kept
  minting in a `none` app until its on-chain expiry, against D171 and `docs/security.md`. Amends D171.

