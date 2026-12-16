-- D1141 phase 2 (PR 507's review): the EVM reconciler's receipt sweep, resumable across cron runs. With the API cron's
-- call budget a sponsored chain reads at most 8 a run, and a send row can carry up to 80 hashes (MAX_ROW_HASHES), so
-- one run can't read them all. A row's sweep is kept here: when it started and the hashes read so far that had no
-- receipt. The next run reads only the rest; once every hash was read without a receipt (and the relayer agrees), the
-- row can be given up as `lost` as before. A sweep older than 6 hours is started again. Written and read only by the
-- API cron's reconciler (apps/api/src/evm/sponsor-settle.ts); a row's sweep is deleted when it ends (a receipt found,
-- or every hash read). Transaction hashes are public chain data: no address, user, amount or key.
--
-- An API from before this build never reads it. One from this build would run without it too (a missing table: each
-- run reads what it can and starts again, as before this file), but its `deploy` requires this file's name in
-- `d1_migrations`, so it comes after 0055 and before the API of this build. Running it twice fails on the CREATE TABLE
-- ("already exists"), which `d1_migrations` prevents.
CREATE TABLE ("already exists"), which `d1_migrations`
-- prevents.
CREATE TABLE evm_sponsor_polls (
  send_id     TEXT PRIMARY KEY REFERENCES evm_sponsor_sends (id) ON DELETE CASCADE,
  started_at  INTEGER NOT NULL CHECK (started_at > 0),
  polled_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(polled_json) AND json_type(polled_json) = 'array' AND length(polled_json) <= 6000)
);
