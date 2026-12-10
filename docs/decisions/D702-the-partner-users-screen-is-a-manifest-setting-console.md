### D702. The partner Users screen is a manifest setting, `console.usersScreen`; on for sandbox-dev (testnet)
- Date 2026-11-11 · Status: **confirmed by the user 2026-11-11** ("yes confirm switching the users page on for testnet
  please"), for testnet only · Built: `packages/env/src/dashboard.ts` (`consoleSchema.usersScreen`),
  `apps/console/scripts/gen-wrangler.ts` (`USERS_SCREEN`), `envs/sandbox-dev.json` · Amends D357's setup step
- Decision: the optional boolean `console.usersScreen` (absent = off) is written by the console's `gen` as
  `USERS_SCREEN = "1"` or `"0"` on every run, so a `gen` and deploy never drop it (it was set by hand in
  `wrangler.jsonc` after `gen`, and every `gen` lost it). `envs/sandbox-dev.json` sets it `true`. Any other env, a
  mainnet one included, stays off unless its manifest says so, and turning it on for mainnet is its own decision
  (`docs/mainnet-readiness.md`).
- Checked before turning it on: D357 waited only for the env's API to serve the wallet directory with D346's ids.
  sandbox-dev's API has run it since 2026-11-05 (migration 0011, `USER_ID_KEY`, `IDENTITY_SUB_KEY`; `docs/operations.md`
  "Wallet directory") and email sharing's migration 0014 (D411) since `develop` 9b0ae580. Turning it on shows
  partners, for their own org's scopes only, what D310, D346 and D411 decided: User ID, Support ID, times, account kinds,
  wallet addresses, and a user's email address once that user shared it with one of the org's live apps (with the app
  and when; gone on revoke). Never a sub, an identity key, the internal id or an unshared address; the console rebuilds
  every row field by field (`docs/security.md` "What partners see of on-chain owners and end users"; corrected on this
  branch, it still said partners never see an email). A manifest refine refuses `usersScreen: true` on any network but
  testnet (`usersScreenProblem`), so a mainnet env can't turn it on without that decision. An app name that isn't one
  display-safe line no longer hides the user: it shows as "Unnamed app". D462 and D527 concern Hana Home's listing and which derives write directory rows;
  neither blocks the screen.

