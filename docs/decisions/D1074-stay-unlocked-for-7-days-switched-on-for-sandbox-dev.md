### D1074. Stay unlocked for 7 days switched on for sandbox-dev
- Date 2026-12-15 · Status: **decided by the Tech Lead 2026-12-15** (answer "1", relayed from the decisions
  session) · Branch: `feat/long-sessions-sandbox-dev`
- **Decision.** The manifest's `longSessions` switch (D1008) goes on for sandbox-dev now: `envs/sandbox-dev.json`
  has `"longSessions": { "enabled": true }`, live from sandbox-dev's next deploy of the API and the email issuer
  (`deploy:env` does both). sandbox-dev's contract takes 7-day sessions since the v5 → v7 upgrade of 2026-12-14
  (D1004), and migration 0046 and the API of D1008 are deployed there, so `operations.md` "Longer sessions (up to
  7 days)" steps 1 to 3 are done with that deploy. Revisit before real funds (`mainnet-readiness.md` 1.24, 1.26).
- **What it changes, and what it doesn't.** The switch itself needs no migration, secret or contract step. No app's length moves and a new
  app still gets 23 h 50 min (D1008's per-app rule stands): users see nothing different until an app is raised,
  by its owner on **Login & sessions** (up to 6 days 23 h 50 min) or by staff with `app:settings --session-ttl`
  (step 4, held: below). Sessions already open keep their end. Auto-approve consents stay at 23 h 50 min at most. Passport
  Home's own sign-in stays 24 hours (`/v1/home/login` never takes the longer figure) and its wording ("a short
  time") is unchanged. The API reads no cap from the chain: its 7-day figure is a constant equal to the v6+
  contract's `MAX_SESSION_MS`, and it asks for at most that less 60 seconds. The watchdog and `deploy-check` read
  nothing of the switch.
- **Held after the security review of PR 416: no app is raised yet.** The unlock, `wake` and the touch read only
  the share's row, never the chain's sessions-valid-from time, so the owner's `set_sessions_valid_from_ms` ("end
  every session") does not stop a still-unlocked browser (an older gap, up to seven times longer on an app raised).
  The 2026-12-09 decision (D999) included that check; it was built separately (D1077, migration 0050, merged into
  `next` the same day). Until it is deployed to sandbox-dev (the Tech Lead's deploy) no sandbox-dev app is raised
  above 23 h 50 min, by staff, and partners are asked not to (their console members can, audited). The runtime also reads `LONG_SESSIONS` only in a `local*`/`sandbox*` env on testnet
  (`longSessionsOn`, API and email issuer), not from the var alone.
- **Also, while doing it.** The switch is refused in a testnet env not named `local*` or `sandbox*`, by both
  generators that write the var (`longSessionsDevEnvProblem`, `packages/env`), as `allowSignerFullAccessKey`'s and
  the watchdog's dev-env rules are: not in the schema, where it would break every fixture that renames sandbox-dev.
  The schema still refuses it off testnet. The test that held no checked-in manifest turned it on now holds that
  exactly sandbox-dev does.
- **Why.** Testnet partners get the 7-day unlock the Tech Lead accepted on 2026-12-09 (D999); the trade (a stolen
  unlocked browser profile opens the wallet for up to 7 days instead of 1) is accepted for testnet only.
- **Rejected.** Raising every existing or new app at once (D1008 keeps it per app); turning it on in any other env
  before the mainnet decision.
- Address impact: **none** (a session's length is in no path and no derivation).

Amends: D1008
