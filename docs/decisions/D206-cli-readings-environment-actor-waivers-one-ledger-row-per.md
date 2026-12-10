### D206. CLI readings: environment, actor, waivers, one ledger row per write, no cancel command
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); built (`scripts/lib/admin-apps.ts`, `admin-sql.ts`, `admin-settings.ts`) ·
  Source: spec §CLI, §Guarded changes
- Decision: `app:create` needs `--environment test|live` for a scope with no app yet (no default: the choice is
  permanent for the scope) and takes the scope's own otherwise. The actor is `cli:<operator login>` (`hana` kind). The
  `no_session` waiver is recorded as a candidate on the initial origins of an `app:create` that created the scope row
  and is granted or dropped inside the announcement's own SQL (review M1: no check-then-write gap), fail closed: only
  while `first_session_at` is NULL (the API writes it at every session-pool relay attempt, not only on a 200), no
  origin of the scope's apps is or was in force other than the same `app:create`'s initial ones (an announced, due
  `origin_add`, or an `app_origins` row in force), and no app of the scope has a vault share, a usage row or an
  identity count. The same `app:create`'s initial origins don't count against each other, so each of them gets it.
  CLI proposals never get the `loopback` waiver (the spec gives staff proposals none but `no_session`). The
  `assigned_at` + `appChangeDelayMs` refusal applies to `app:create` on an existing scope too. Each write records one
  `app_changes` row (a settings write that changes several things lists them under `parts`). A change whose clock has
  passed but which the cron hasn't recorded yet counts as in force: it doesn't block a new proposal ("at most one
  pending") and ends, not cancels, when removed. There is no `app:changes:cancel`: removing the origin or turning the
  setting off cancels a pending change. `app:changes:announce` keeps a matured pending policy as the stored one before
  writing the new pending one (as batch B's CLI did), and likewise a matured pending raw-signing value. Re-setting the
  policy in force over a pending proposal also keeps a matured pending policy as the stored one before clearing the
  columns (review H1: clearing them alone brought the older stored policy back with no delay). `--raw-sign approval`
  is refused for a test app: the spec's "test apps never sign raw", which is D39 as amended on 2026-10-28 (the vault
  refuses raw signing for every `pk_test_` app); refusing it at the CLI too is a C3 reading, to confirm.
- The deployed API's build gates proposals (review M2): with `--remote`, every proposal and announcement first needs
  `GET /v1/health` to report `hotDb` ≥ 6 (the batch C3 reads; `apps/api/src/apps.ts` `HOT_DB_SCHEMA`), because an older
  API would treat a proposed origin as in force. The rollback floor is batch C3: running an older API on the 0006
  database first needs `app:origins:park --yes` (deletes every origin row not in force, listing them in
  `origin.parked`; `app:origins:unpark` restores exactly those, only while their change is still open, and
  `app:origins:remove` closes a parked origin's change even with no row; `docs/operations.md` "Rolling the API back below batch C3").
- Obligation for `apps/email-issuer` (branch `feat/email-login-4`), recorded here (review L4): it finds apps by
  `apps.publishable_key` and checks only `status`. That is right on today's data (the trigger keeps `status` equal to
  the bitmask; the column holds each app's first key), but it must move to `app_keys` (an unrevoked key),
  `deleted_at IS NULL` and `suspended_by = 0` before batch C5 ships key rotation, revocation and app deletion. The
  "no code reads `apps.publishable_key`" check (`apps/api/scripts/test/hot-db-reads.test.ts`) scans every
  `apps/*/src` and allowlists `apps/email-issuer` until then. Done in email login batch 6 (D233): the issuer reads
  `app_keys`, `deleted_at` and `suspended_by`, and the allowlist entry is gone.
- Why: the spec's table lists the commands but not these edges; each choice keeps the CLI's writes the ones
  `AdminRpc` will make, and never makes a change live sooner than the spec allows.

