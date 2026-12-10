### D357. The partner Users screen ships behind `USERS_SCREEN` (off until an env's API runs D346)
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built on `feat/batch-c-10` (`apps/console/src/users.ts`,
  `web/src/pages/Users.tsx`, `/api/me` `features.users`) · Source: D310, D346; the build brief ("if the wallet directory
  hasn't landed, build it against a typed client stub, behind a feature flag that's off")
- Decision: `GET /api/orgs/:org/users` and `/users/:userId` (viewer) call `ConsoleRpc.listUsers` / `getUser` as
  `feat/wallet-directory` defines them, with D346's fields from `feat/user-id-identity-sub` (`userId` = the identity
  token's `sub`, `u1_…`; `supportId` its short form; the internal `hu_…` id never shown). Both merged into `develop`
  while C10 was built: the screen was first built against a typed stub, then switched to console-core's types
  (`PartnerUser`, `ConsoleListUsersInput`, `USER_ID_RE`). The routes are `404` and the tab hidden unless the console var
  `USERS_SCREEN = "1"`: a console with the flag on in front of an API without D346 would get `hu_…` ids, which the
  allowlist drops, so turn it on per env only after that env's API is deployed with D346. Every row is rebuilt field by field (User ID, Support ID, scope, times, account
  kinds, wallet addresses of each chain's form), and a malformed row is dropped and logged, so no email, `sub`, identity
  or directory key can reach a partner whatever the API sends (tested by data shape).
- Setup: per env, after the API with D346 is deployed, set `USERS_SCREEN = "1"` on the console and redeploy it.
- Rejected: shipping the screen on with a mock answer; waiting for the wallet directory before building it.

