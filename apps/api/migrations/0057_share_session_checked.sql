-- D1162 part B: a share follows its session on the chain (docs/security.md "A signed-in browser is not signed out when
-- its contract session is cut off"). Two nullable columns on `vault_shares`:
--   - `session_checked_at`: the API's clock (ms) when an unlock or wake last claimed the background read of the share's
--     session (`get_session`, apps/api/src/vault/session-check.ts);
--   - `session_check_counter`: the share counter of the move that made that claim, so the claiming move is told apart
--     exactly from another that saw the same clock.
-- Both are written only by the counter move the unlock or wake already makes (shares.ts `advanceShare`: no added
-- statement), at most once per share per 15 minutes. NULL means never claimed, and the share's `created_at` then
-- stands for the last check (share creation read the session live), so no backfill is needed and a share made in the
-- last 15 minutes is never read back from a provider that may not have seen its session yet.
--
-- An API from before this build neither reads nor writes the columns (it names its columns), so it runs unchanged on top
-- of this file; rolling the API back stops the background check, nothing else. No other table, index, trigger or row
-- changes; no ledger row is touched.
--
-- Order: before the API of this build (its `deploy` requires this file's name in `d1_migrations`). Applied by a person
-- on a deployed env (`deploy:migrate`). Running it twice fails on the ADD COLUMN ("duplicate column name"), which
-- `d1_migrations` prevents.
ALTER TABLE vault_shares ADD COLUMN session_checked_at INTEGER;
ALTER TABLE vault_shares ADD COLUMN session_check_counter INTEGER;
