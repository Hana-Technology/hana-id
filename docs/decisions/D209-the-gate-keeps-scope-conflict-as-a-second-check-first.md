### D209. The gate keeps `scope_conflict` as a second check; `first_session_at` at the relay attempt
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); built (`apps/api/src/apps.ts`, `handlers.ts`, `login.ts`, `vault/*`) · Source:
  spec §Hot DB "Login-path reads"
- Decision: the batch B `scope_conflict` subquery is gone (replaced by `scopes.environment`, as the spec says), but
  the gate still answers `403 scope_conflict` when the key's prefix names the other environment than its scope (only
  a direct `app_keys` edit can produce it: the triggers refuse it otherwise). The dev-env partner calls and the
  timings in success bodies follow `environment = 'test'` like the loopback rule. `first_session_at` is written when
  a session-pool relay (`/v1/sessions`, `/v1/login`, `/v1/derive`, `/v1/sessions/revoke`) is about to be sent, beside
  it (review M1; first built as "after a 200", which a lost answer or a timeout followed by `/v1/derive` would miss).
  The hourly job also skips a `policy.ended` row already written (two `policy_set` changes due in one run, review
  L1). The hourly job
  cancels (`system`, reason `not_in_force`) a due change whose value is no longer pending or stored in `apps`, rather
  than recording it active.
- Why: a test key's dev-env privileges must never reach a live scope even after a manual write; the `no_session`
  waiver must fail closed, so any attempt to open a session ends it.
