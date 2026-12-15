-- D1077: the unlock checks the owner's "end every session" time (`set_sessions_valid_from_ms`; docs/security.md "Ending
-- every session"). Three parts, applied as one transaction (D1 runs the file as one):
--
-- 1. `vault_shares.session_opened_at` (nullable): the chain's own time (ms, `get_session_opened`) at which the share's
--    session was opened, written once by share creation. NULL for every row from before this file, and for a share
--    whose open time could not be read: the API then judges the row by the safe rule (cut off while `created_at` is
--    under the floor + 7 days + 2 minutes, apps/api/src/vault/floor.ts), so a NULL can only end more shares, never
--    fewer. No backfill, on purpose: the column is the chain's time, never the API's.
-- 2. `sessions_floor`: one row per signer account, the highest `sessions_valid_from_ms` a good read of the chain has
--    returned (`floor_ms`, only ever raised: every write is a MAX), the API's clock at the last good read
--    (`checked_at`), and the floor the sweep has finished for (`swept_ms`). Written only by the API's refresher
--    (vault/floor.ts: the 1-minute cron, a request that finds the row stale, the staff "refresh now"); no request
--    value, header or staff input ever reaches it. Keyed by signer, so an env whose contract account changes starts
--    clean. Empty after this file: the first cron run (or the first unlock) reads the chain and writes the row.
-- 3. `security_events` gains `sessions_floor_raised` (one event per raise the sweep finished, counts and times only).
--    Rebuilt as 0049 did, every row and both indexes kept; the copy checks itself before the DROP (a difference
--    inserts 0, the CHECK refuses it, and the whole file rolls back with the old table untouched). No trigger or view
--    names `security_events`.
--
-- An API from before this build neither reads nor writes the column or the table (it names its columns), so it runs
-- unchanged on top of this file; rolling the API back reopens the gap (docs/operations.md "Rollback"). Nothing else
-- changes; no ledger row is touched.
--
-- Order: before the API of this build (its `deploy` requires this file's name in `d1_migrations`). Applied by a person
-- on a deployed env, with `ledger-check`'s snapshot before and comparison after; `deploy:prepare` lists it. Running
-- it twice fails on the ADD COLUMN ("duplicate column name"), which `d1_migrations` prevents.
ALTER TABLE vault_shares ADD COLUMN session_opened_at INTEGER;
CREATE TABLE sessions_floor (
  signer     TEXT PRIMARY KEY,
  floor_ms   INTEGER NOT NULL CHECK (floor_ms >= 0),
  checked_at INTEGER NOT NULL,
  swept_ms   INTEGER NOT NULL DEFAULT 0 CHECK (swept_ms >= 0)
);
CREATE TABLE security_events_new (
  id          TEXT PRIMARY KEY,
  detected_at INTEGER NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('drift', 'breaker', 'owner_cap', 'owner_allowance_low', 'home_budget_high', 'near_relay_budget_high', 'near_relay_balance_low', 'evm_relay_budget_high', 'evm_relay_balance_low', 'evm_relay_stuck', 'evm_relay_receipt_odd', 'evm_relay_nonce_taken', 'evm_billing_late', 'evm_relay_closed_slot_mined', 'near_billing_late', 'neon_compute_high', 'evm_relay_auto_resumed', 'label_proposed', 'label_blocked', 'label_live', 'platform_quota', 'platform_auth_failures', 'link_lookup_volume', 'shared_wallet_policy', 'shared_scope_unmarked', 'home_address_mismatch', 'passkey_first_time_high', 'passkey_verifier_mismatch', 'fingerprint_mismatch', 'fingerprint_conflict', 'fingerprint_withdrawals_held', 'lookup_budget_exhausted', 'early_addresses_discarded', 'fingerprint_record_unverified', 'fingerprint_write_volume', 'passkey_removal_burst', 'sessions_floor_raised')),
  org_id      TEXT,
  app_id      TEXT,
  scope_id    TEXT,
  detail_json TEXT NOT NULL CHECK (json_valid(detail_json)),
  notified_at INTEGER
);
INSERT INTO security_events_new (id, detected_at, kind, org_id, app_id, scope_id, detail_json, notified_at)
  SELECT id, detected_at, kind, org_id, app_id, scope_id, detail_json, notified_at FROM security_events;
CREATE TABLE ledger_copy_check (ok INTEGER NOT NULL CHECK (ok = 1));
INSERT INTO ledger_copy_check (ok)
  SELECT NOT EXISTS (SELECT * FROM security_events EXCEPT SELECT * FROM security_events_new)
     AND NOT EXISTS (SELECT * FROM security_events_new EXCEPT SELECT * FROM security_events)
     AND (SELECT COUNT(*) FROM security_events) = (SELECT COUNT(*) FROM security_events_new);
DROP TABLE ledger_copy_check;
DROP TABLE security_events;
ALTER TABLE security_events_new RENAME TO security_events;
CREATE INDEX security_events_unnotified ON security_events (notified_at);
CREATE INDEX security_events_kind_scope ON security_events (kind, scope_id, detected_at);
