### D171. A mint in an app that keeps logins needs the session's live share
- Date 2026-10-30 · Status: in force; amended by D178 (other apps' shares, tombstones) · Source: build step 2; the
  spec's "Minting" step 2 (`apps/api/src/identity/token.ts` `checkShare`, `packages/web/src/vault/vault.ts`
  `mintIdentity`)
- Decision: when the app's persistence is `session`, `/v1/identity/token` requires a share for the session key, made
  for the requesting parent, judged as unlock judges it without writing anything (`410 session_ended` with `reason`
  `unknown_share`, `share_revoked`, `persistence_off`, `share_expired`); a session key with no share passes on the
  chain check alone only while the app's persistence is `none`. The vault answers `identity_unavailable` with
  `reason: no_share` (no API call) for a session in a `session` app that has no share (storage blocked, or the
  background persist gave up, D79), and waits for a login's persist before minting. A `410 session_ended` from the
  mint ends the vault session as a revoked share does (`sessionExpired`). A missing on-chain session is re-read every
  300 ms for up to 2 s before the refusal (a node a block behind the login would otherwise log the user out).
- Why: the share is what a logout, `revokeOtherDevices()` or a removed origin kills; the hourly cron deletes revoked
  shares, so "no share" can't be told from "revoked" and must refuse in a `session` app. Accepted: a browser that
  can't store the session gets no identity token in such an app (`docs/security.md` open issue (l)).

