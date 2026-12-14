-- passkey-spec.md piece 6, P5-a (approved by the Tech Lead 2026-12-11): `passkey` becomes a value `apps.login_methods`
-- can hold. Until now 0010's CHECK held the column to 'google', 'email' and 'google,email'. It now also takes
-- 'google,passkey' and 'google,email,passkey': a passkey only beside Google (an app with a passkey and no Google is not
-- offered yet, the design's question 7), and always last, in the fixed order google, email, passkey.
--
-- This changes what the database CAN hold, and no value: every app keeps exactly the methods it has (the test holds
-- every row equal), so every app answers `GET /v1/app` as before. Nothing writes `passkey` yet: the partner's settings
-- write only 'google' and 'google,email' (and keep a passkey the column has), and the console's and admin CLI's
-- switch is piece 7. Even with `passkey` in the column, `GET /v1/app` lists it only where the env's `PASSKEYS` switch
-- (the manifest's `passkey` block) is on and the scope's passkey client is in force on chain.
--
-- How, without rebuilding `apps` (as 0046 did). SQLite cannot change a CHECK in place, and `apps` is the parent of most
-- tables (`ON DELETE CASCADE` from app_keys, app_origins, vault_shares, passkey_seen, passkey_relay_stops and more): a
-- DROP TABLE of it would run those cascades. So the column is replaced instead:
--   1. a new column is added, with the new CHECK and 0010's DEFAULT ('google');
--   2. every row's value is copied (one UPDATE, which names neither `org_id`, `scope_id`, `suspended_by`,
--      `partner_bit_by`, `user_ids` nor `created_by_kind`, so none of the UPDATE OF triggers on `apps` fires);
--   3. the copy checks itself (a difference inserts 0, the CHECK refuses it, and the whole file rolls back with `apps`
--      untouched: D1 runs the file as one transaction), as 0027, 0037 and 0039 to 0046 did;
--   4. the old column is dropped (its own CHECK is the only thing that names it: no index, view, trigger, foreign key
--      or other CHECK does);
--   5. the new column takes the old name.
--
-- What changes besides the CHECK: `login_methods` is now the LAST column of `apps` (a `SELECT *` lists it at the end; no
-- code reads `apps` by position). Nothing else: no other column, index, trigger, view or table, no row of any other
-- table (`passkey_seen` and `passkey_relay_stops`, D972, are untouched), no ledger row.
--
-- Order: before the API of this build (its `deploy` requires this file's name in `d1_migrations`). An older API on this
-- schema is fine: same column name and values, and it never writes `passkey` (its parser ignores the name). Applied by
-- a person on a deployed env, with a Time Travel bookmark first; `deploy:prepare` lists it.
ALTER TABLE apps ADD COLUMN login_methods_new TEXT NOT NULL DEFAULT 'google'
  CHECK (login_methods_new IN ('google', 'email', 'google,email', 'google,passkey', 'google,email,passkey'));

UPDATE apps SET login_methods_new = login_methods;

CREATE TABLE ledger_copy_check (ok INTEGER NOT NULL CHECK (ok = 1));
INSERT INTO ledger_copy_check (ok)
  SELECT NOT EXISTS (SELECT 1 FROM apps WHERE login_methods_new IS NOT login_methods);
DROP TABLE ledger_copy_check;

ALTER TABLE apps DROP COLUMN login_methods;
ALTER TABLE apps RENAME COLUMN login_methods_new TO login_methods;
