-- D1008 (the API's followers of D999's "stay unlocked for 7 days", D1004 item 5): an app's session length
-- (`apps.session_ttl_ms`) may be up to 7 days less 10 minutes (604,200,000 ms). Until now 0003's CHECK held it at
-- 23 h 50 min (85,800,000 ms), 10 minutes under the contract's old 24-hour session.
--
-- The schema allows the longer value in EVERY env; what an env accepts is the API's rule
-- (src/vault/settings.ts `sessionTtlMaxMs`): 23 h 50 min unless the env turned longer sessions on (manifest
-- `longSessions.enabled`), which it does only after its contract is layout v6. So this file changes what the database
-- CAN hold, and no value: every app keeps the two limits it has (the test holds every row equal).
--
-- How, without rebuilding `apps`. SQLite cannot change a CHECK in place, and `apps` is the parent of most tables
-- (`ON DELETE CASCADE` from app_keys, app_origins, vault_shares, revoked_shares and more): a DROP TABLE of it, as the
-- rebuilds of leaf tables in 0027 or 0045 do, would run those cascades. So the two columns are replaced instead:
--   1. two new columns are added, with the new CHECKs and 0003's DEFAULTs (12 h and 2 h, which no writer reaches:
--      every INSERT INTO apps names both columns);
--   2. every row's two values are copied (one UPDATE, which names neither `org_id`, `scope_id`, `suspended_by`,
--      `partner_bit_by`, `user_ids` nor `created_by_kind`, so none of the UPDATE OF triggers on `apps` fires);
--   3. the copy checks itself (a difference inserts 0, the CHECK refuses it, and the whole file rolls back with
--      `apps` untouched: D1 runs the file as one transaction), as 0027, 0037 and 0039 to 0045 did;
--   4. the old columns are dropped: `idle_ttl_ms` first (its own CHECK is the only thing that names
--      `session_ttl_ms`), then `session_ttl_ms`. No index, view, trigger, foreign key or other CHECK names either;
--   5. the new columns take the old names.
-- The idle limit's own CHECK is unchanged in meaning (15 minutes up to the app's session length); it is rebuilt
-- because it names the session length's column.
--
-- What changes besides the CHECK: the two columns are now the LAST two of `apps` (a `SELECT *` lists them at the
-- end; no code reads `apps` by position). Nothing else: no other column, index, trigger, view or table, no row of any
-- other table, no ledger row (no migration after 0021 writes `app_changes`).
--
-- Order: before the API of this build (its `deploy` requires this file's name in `d1_migrations`). An older API on
-- this schema is fine: same column names, and it never writes a length over 23 h 50 min. Applied by a person on a
-- deployed env, with a Time Travel bookmark first; `deploy:prepare` lists it.
ALTER TABLE apps ADD COLUMN session_ttl_ms_new INTEGER NOT NULL DEFAULT 43200000 CHECK (session_ttl_ms_new BETWEEN 3600000 AND 604200000);
ALTER TABLE apps ADD COLUMN idle_ttl_ms_new INTEGER NOT NULL DEFAULT 7200000 CHECK (idle_ttl_ms_new >= 900000 AND idle_ttl_ms_new <= session_ttl_ms_new);

UPDATE apps SET session_ttl_ms_new = session_ttl_ms, idle_ttl_ms_new = idle_ttl_ms;

CREATE TABLE ledger_copy_check (ok INTEGER NOT NULL CHECK (ok = 1));
INSERT INTO ledger_copy_check (ok)
  SELECT NOT EXISTS (SELECT 1 FROM apps WHERE session_ttl_ms_new IS NOT session_ttl_ms OR idle_ttl_ms_new IS NOT idle_ttl_ms);
DROP TABLE ledger_copy_check;

ALTER TABLE apps DROP COLUMN idle_ttl_ms;
ALTER TABLE apps DROP COLUMN session_ttl_ms;
ALTER TABLE apps RENAME COLUMN session_ttl_ms_new TO session_ttl_ms;
ALTER TABLE apps RENAME COLUMN idle_ttl_ms_new TO idle_ttl_ms;
