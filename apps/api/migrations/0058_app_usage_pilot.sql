-- D1158, phase 4 of the per-app usage report (D1132 item 10): the real-money pilot's signatures, counted by chain, no
-- amounts.
--
-- `app_usage_days` gains `pilot_json`: the period's `mainnet_signature` rows of `user_events` (migration 0013, D428's
-- staff mainnet demo: one row per signature the vault reported) as one JSON object of counts by chain,
-- `{"evm": n, "stellar": n}`, a chain only when its count is above 0, `{}` when none. Counts only: never the row's
-- address, user id, network, value (`usd_micros`) or request id. The hourly roll-up (apps/api/src/usage/rollup.ts)
-- and staff's `admin <env> usage:rollup` backfill write it from the hot DB's own `user_events` in the same batch as the
-- ledger's rows (no Neon read: the events are in D1), for the same apps and periods; a period with pilot signatures
-- and no ledger row gets a row of zeros for the ledger's counts (the ledger was read for it and had nothing). It is
-- the vault's word (the API never sees the signature), so the report marks it `reportedByBrowser`, and nothing is
-- billed on it. Copied, not read live, so it is kept as the other counts are (25 months, the row's own rules: a final
-- row never changes) when `user_events` is purged at 24 months (D433) or by `uid-erase`.
--
-- The CHECK takes text only, of the object's own characters (lower case, digits, `{ } : , "`: no space, minus, dot,
-- backslash or control character, so no escape, NUL, negative or fraction), at most 64 bytes; a JSON object with no
-- member but `evm` and `stellar` (the only chains a `mainnet_signature` row may carry: migration 0053), each an integer
-- from 1 to 10^12. The table's triggers are unchanged and cover the column: a final row never changes, and an insert
-- that would replace one is refused.
--
-- Every existing row gets `{}` (no pilot signature counted yet); the next hourly run fills the open rows, and the
-- backfill the older open ones. An API from before this build never names the column, and its upsert leaves it as it
-- is, so it runs unchanged on top of this file. Nothing else changes; no other row is touched.
--
-- Order: after 0057. Added later and out of order (0059 and 0060 came first), and needs nothing from the others; the
-- API's `deploy` does not require this file's name. Applied
-- by a person on a deployed env, with `ledger-check`'s snapshot before and comparison after; `deploy:prepare` lists it.
-- Running it twice fails on the ADD COLUMN ("duplicate column name"), which `d1_migrations` prevents.
ALTER TABLE app_usage_days ADD COLUMN pilot_json TEXT NOT NULL DEFAULT '{}' CHECK (
  typeof(pilot_json) = 'text'
  AND length(pilot_json) <= 64
  AND pilot_json NOT GLOB '*[^a-z0-9{}:,"]*'
  AND json_valid(pilot_json)
  AND json_type(pilot_json) = 'object'
  AND json_remove(pilot_json, '$.evm', '$.stellar') = '{}'
  AND (json_type(pilot_json, '$.evm') IS NULL OR (json_type(pilot_json, '$.evm') = 'integer' AND json_extract(pilot_json, '$.evm') BETWEEN 1 AND 1000000000000))
  AND (json_type(pilot_json, '$.stellar') IS NULL OR (json_type(pilot_json, '$.stellar') = 'integer' AND json_extract(pilot_json, '$.stellar') BETWEEN 1 AND 1000000000000))
);
