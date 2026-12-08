-- D967 (2026-12-04): a wallet stays unlocked in the same browser for about a day, used or not. Every app that isn't
-- deleted gets the new limits: `session_ttl_ms` and `idle_ttl_ms` both 85,800,000 ms (23 h 50 min, the longest an app
-- may choose: 10 min under the contract's 24 h cap, which does not change). It overwrites whatever pair an app holds:
-- limits an owner or staff chose on purpose (a 2 h / 1 h as much as a 12 h / 2 h), and those of 'none'-mode apps too.
-- The Tech Lead agreed to that for every current app: all are test apps. What is overwritten is listed before the
-- migration is applied and kept with the Time Travel bookmark's note (docs/operations.md, "Longer stay-unlocked
-- limits", step 2), since nothing in the database says afterwards what an app's limits were.
--
-- Data only, two columns of `apps`: no table, column, CHECK, index, trigger or view changes (0003's CHECKs already
-- allow the values, and its column DEFAULTs, 12 h and 2 h, stay as they are: SQLite can't change a DEFAULT without
-- rebuilding `apps`, and no writer reaches them any more, since every INSERT INTO apps names both columns with
-- console-core's DEFAULT_SESSION_TTL_MS and DEFAULT_IDLE_TTL_MS).
--
-- No ledger row and no `settings_version` bump: no migration after 0021 writes `app_changes` (ledger-check's rule,
-- scripts/test/ledger-check.test.ts), so this file, D967 and docs/operations.md are the record of the change, and the
-- admin feed mails nobody. A console page loaded before this shows the old limits until it is reloaded; a save from
-- it sends only the fields its owner changed, checked against the limits in force. An app already at both values and
-- a deleted app are not written. Running the statement again changes nothing.
--
-- Live shares: nothing here touches `vault_shares`. A share's absolute end is never raised (unlock and touch cap it at
-- created_at + the app's session_ttl_ms and never lengthen the stored value), so a browser already signed in keeps
-- the end it had; from its next unlock or approved signature its idle limit slides by the new value, up to that end.
--
-- Order: in name order after 0035 and before 0037 and 0038, by the Tech Lead with one `wrangler d1 migrations apply`
-- for the three, before the API of this build deploys: its `deploy` requires the latest migration
-- (`--require-migrations DB:0038_share_last_use.sql`), and that check refuses while any migration before it, this one
-- included, is pending. Nothing breaks either way round (the API works with either set of values).

UPDATE apps SET session_ttl_ms = 85800000, idle_ttl_ms = 85800000
 WHERE deleted_at IS NULL AND (session_ttl_ms <> 85800000 OR idle_ttl_ms <> 85800000);
