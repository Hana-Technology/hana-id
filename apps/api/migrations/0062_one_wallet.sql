-- One wallet per person: before the API sends a new Google or email wallet's first sign-in it asks the email issuer
-- whether the same person's other sign-in already opens one (apps/api/src/one-wallet.ts). This file adds what the API
-- itself keeps for that, and nothing here is read before staff turn the check on:
--
-- 1. `one_wallet`: the switch, one row, inserted here as `off`. `ready_at` is when it first went on since the last reset.
-- 2. `one_wallet_changes`: one line per staff action on it, append-only.
-- 3. `one_wallet_scopes`: a row means every wallet opened in the scope is known to the check. No row means older.
-- 4. `one_wallet_unchecked`: sign-ins sent without a check, listed before they are sent, so the switch can hand them to
--    the issuer later. `sub` is the pseudonym that is public on chain in the wallet's path (never an address).
-- 5. `one_wallet_hours`: counts per hour, app (or scope, for `unknown`) and metric.
-- 6. `one_wallet_import`: how far the hourly job has sent the wallet directory. The row it names was the last one sent;
--    `row_at` is that row's time (first seen, or for a link that had to wait, when it took effect), not the end of a
--    pass: whether older rows are left is a count of the directory after it (src/one-wallet-page.ts).
-- 7. `security_events` gains the kind `one_wallet`. Rebuilt as 0054 did, every row and both indexes kept; the copy checks
--    itself before the DROP (a difference inserts 0, the CHECK refuses it, and the whole file rolls back with the old
--    table untouched). No trigger or view names `security_events`.
-- 8. Two indexes on `end_user_identities`, for the hourly job's reads by time.
--
-- An API from before this build neither reads nor writes the new tables, so it runs unchanged on top of this file.
-- Order: before the API of this build (its `deploy` requires this file's name in `d1_migrations`): without the tables
-- that API opens no new Google or email wallet. Applied by a person on a deployed env, with `ledger-check`'s snapshot
-- before and comparison after.
CREATE TABLE one_wallet (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  state      TEXT NOT NULL CHECK (state IN ('off', 'report', 'closing', 'on')),
  changed_at INTEGER NOT NULL,
  changed_by TEXT NOT NULL,
  ready_at   INTEGER
);
INSERT INTO one_wallet (id, state, changed_at, changed_by, ready_at) VALUES (1, 'off', unixepoch('now') * 1000, 'migration', NULL);
CREATE TRIGGER one_wallet_no_delete BEFORE DELETE ON one_wallet BEGIN SELECT RAISE(ABORT, 'one_wallet: the row stays'); END;

CREATE TABLE one_wallet_changes (
  seq        INTEGER PRIMARY KEY AUTOINCREMENT,
  at         INTEGER NOT NULL,
  action     TEXT NOT NULL CHECK (action IN ('report', 'on', 'off', 'complete', 'reset')),
  from_state TEXT NOT NULL CHECK (from_state IN ('off', 'report', 'closing', 'on')),
  to_state   TEXT NOT NULL CHECK (to_state IN ('off', 'report', 'closing', 'on')),
  scope_id   TEXT,
  actor      TEXT NOT NULL,
  reason     TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  request_id TEXT NOT NULL UNIQUE
);
CREATE TRIGGER one_wallet_changes_no_update BEFORE UPDATE ON one_wallet_changes BEGIN SELECT RAISE(ABORT, 'one_wallet_changes is append-only'); END;
CREATE TRIGGER one_wallet_changes_no_delete BEFORE DELETE ON one_wallet_changes BEGIN SELECT RAISE(ABORT, 'one_wallet_changes is append-only'); END;

CREATE TABLE one_wallet_scopes (
  scope_id TEXT PRIMARY KEY,
  at       INTEGER NOT NULL,
  how      TEXT NOT NULL CHECK (how IN ('created', 'staff'))
);

CREATE TABLE one_wallet_unchecked (
  mark_id      TEXT PRIMARY KEY CHECK (length(mark_id) = 22),
  scope_id     TEXT NOT NULL,
  provider     TEXT NOT NULL CHECK (provider IN ('google', 'email')),
  sub          TEXT NOT NULL CHECK (length(sub) BETWEEN 1 AND 255),
  at           INTEGER NOT NULL,
  token_end_ms INTEGER NOT NULL,
  copied_at    INTEGER
);
CREATE INDEX one_wallet_unchecked_waiting ON one_wallet_unchecked (at) WHERE copied_at IS NULL;

CREATE TABLE one_wallet_hours (
  hour_ms INTEGER NOT NULL CHECK (hour_ms % 3600000 = 0),
  who     TEXT NOT NULL,
  metric  TEXT NOT NULL,
  count   INTEGER NOT NULL CHECK (count >= 0),
  PRIMARY KEY (hour_ms, who, metric)
) WITHOUT ROWID;

CREATE TABLE one_wallet_import (
  id           INTEGER PRIMARY KEY CHECK (id = 1),
  scope_id     TEXT NOT NULL,
  identity_key TEXT NOT NULL,
  row_at       INTEGER NOT NULL
);

CREATE INDEX end_user_identities_first_seen ON end_user_identities (first_seen_at);
CREATE INDEX end_user_identities_effective ON end_user_identities (effective_at) WHERE effective_at IS NOT NULL;

CREATE TABLE security_events_new (
  id          TEXT PRIMARY KEY,
  detected_at INTEGER NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('drift', 'breaker', 'owner_cap', 'owner_allowance_low', 'home_budget_high', 'near_relay_budget_high', 'near_relay_balance_low', 'evm_relay_budget_high', 'evm_relay_balance_low', 'evm_relay_stuck', 'evm_relay_receipt_odd', 'evm_relay_nonce_taken', 'evm_billing_late', 'evm_relay_closed_slot_mined', 'near_billing_late', 'neon_compute_high', 'evm_relay_auto_resumed', 'label_proposed', 'label_blocked', 'label_live', 'platform_quota', 'platform_auth_failures', 'link_lookup_volume', 'shared_wallet_policy', 'shared_scope_unmarked', 'home_address_mismatch', 'passkey_first_time_high', 'passkey_verifier_mismatch', 'fingerprint_mismatch', 'fingerprint_conflict', 'fingerprint_withdrawals_held', 'lookup_budget_exhausted', 'early_addresses_discarded', 'fingerprint_record_unverified', 'fingerprint_write_volume', 'passkey_removal_burst', 'sessions_floor_raised', 'usage_rollup_stale', 'one_wallet')),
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
