### D174. Identity token cache rule and SDK surface details
- Date 2026-10-30 · Status: in force on `feat/identity-token-1` (`packages/web/src/vault/identity.ts`,
  `packages/web/src/client/client.ts`, `packages/react/src/identity.ts`) · Source: build step 3
- Decision: the vault hands out its cached token while more than `min(5 min, half the token's life)` remains (a token
  the session's end made short doesn't cause a mint per call) and, with `maxAgeMs`, it is at most that old. The SDK
  clamps `maxAgeMs` to 30 s–1 h (the port refuses anything else) and rejects a non-positive one with `-32602`. The
  port result and `identityTokenChanged` carry `{identityToken, expiresAtMs}`; the client exposes
  `hana.identityToken` and `hana.identityTokenExpiresAtMs`. `410 session_ending` (< 30 s left) is `session_ended` with
  `data.reason: 'session_ending'`, without ending the session (its own timers do). `useIdentityToken` retries a failed
  refresh after 60 s. The record format 2 stores the proofs; the session key stays with a dormant session so it can
  mint without PRK.
- Why: the spec's 5-minute margin alone would mint on every call near a session's end; the rest fills in shapes the
  spec named but didn't fix.

