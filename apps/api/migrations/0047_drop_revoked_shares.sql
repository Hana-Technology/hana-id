-- D1014 (the Tech Lead, 2026-12-10): the record of explicitly revoked vault shares (migration 0044, D996) is retired.
--
-- Why: the record's one purpose was to keep answering `410 share_revoked`, rather than `404 unknown_share`, to a
-- browser asking about a share whose row the cron had pruned, so that the browser would forget its saved copy of the
-- wallet's short addresses (D992). Quiet sign-in piece 3 (D1009) removed the saved copy and the vault's "ask again"
-- entries, so nothing asks that question any more and the record has no reader. It held personal data (a masked
-- session public key per signed-out device, 91 days), so it goes rather than staying unread.
--
-- What this file does:
--   * drops the trigger `vault_shares_revoked_record` (a revoke writes nothing more);
--   * drops the table's two indexes and the table `revoked_shares`. THIS DELETES EVERY RECORD IN IT FOR GOOD: no
--     code reads them, and none is copied anywhere first. On sandbox-dev the restore point taken before the
--     migrations are applied (D1 Time Travel, docs/operations.md) covers it.
-- What it leaves:
--   * `vault_shares.revoked_key` and `revoked_pk` (0044's two nullable columns). The API of this build no longer
--     writes them (new shares read NULL), and the values already there go with their rows when the cron prunes them
--     (SHARE_TOMBSTONE_MS, 7 days from a share's creation). They are not dropped here because the API that runs until
--     the deploy right after this file still names both in every share it makes. No other table, column, index,
--     trigger, view or row changes; no ledger row is touched.
--
-- Order: before the API of this build (its `deploy` requires this file's name in `d1_migrations`). The API running
-- until that deploy still reads the table in two places, and both fail safe: a share action about a share with no row
-- is answered `503 config_unavailable` instead of `404 unknown_share` (logged `revoked_record_unavailable`, warn; the
-- vault asks again later), and its hourly cron logs `revoked_shares_prune_failed` (error) and goes on. So deploy the
-- API right after applying this. Applied by a person on a deployed env; `deploy:prepare` lists it. Running it twice
-- fails on the first DROP ("no such trigger"), which `d1_migrations` prevents.
DROP TRIGGER vault_shares_revoked_record;
DROP INDEX revoked_shares_revoked_at;
DROP INDEX revoked_shares_app;
DROP TABLE revoked_shares;
