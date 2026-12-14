-- D1060: the passkey removal burst alarm (apps/api/src/removal-alarm.ts; docs/security.md "Removing a passkey: the
-- burst alarm"). `security_events` gains `passkey_removal_burst`: the API's env-wide count of the passkey removal
-- requests (`retire_root`) or of the disputed cancels (`cancel_retire_root` by another sign-in than the one that asked)
-- it relayed reached a level of the manifest's `removalAlarm` in a window (counts only; one row per counter, level,
-- window and window start). Rebuilt as 0027, 0037, 0039, 0040 and 0041 did, every row and the index kept; the copy
-- checks itself before the DROP (a difference inserts 0, the CHECK refuses it, and the whole file rolls back with the
-- old table untouched: D1 runs the file as one transaction). No trigger or view names `security_events`. Nothing else
-- changes; the `security_events_kind_scope` index (0041) is re-created as it was.
--
-- Nothing writes the kind while passkeys are off (the removal routes don't exist). Applied by the Tech Lead on a
-- deployed env, with `ledger-check`'s snapshot before and comparison after, before the API of this build (its
-- `deploy` requires this file's name in `d1_migrations`).
CREATE TABLE security_events_new (
  id          TEXT PRIMARY KEY,
  detected_at INTEGER NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('drift', 'breaker', 'owner_cap', 'owner_allowance_low', 'home_budget_high', 'near_relay_budget_high', 'near_relay_balance_low', 'evm_relay_budget_high', 'evm_relay_balance_low', 'evm_relay_stuck', 'evm_relay_receipt_odd', 'evm_relay_nonce_taken', 'evm_billing_late', 'evm_relay_closed_slot_mined', 'near_billing_late', 'neon_compute_high', 'evm_relay_auto_resumed', 'label_proposed', 'label_blocked', 'label_live', 'platform_quota', 'platform_auth_failures', 'link_lookup_volume', 'shared_wallet_policy', 'shared_scope_unmarked', 'home_address_mismatch', 'passkey_first_time_high', 'passkey_verifier_mismatch', 'fingerprint_mismatch', 'fingerprint_conflict', 'fingerprint_withdrawals_held', 'lookup_budget_exhausted', 'early_addresses_discarded', 'fingerprint_record_unverified', 'fingerprint_write_volume', 'passkey_removal_burst')),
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
