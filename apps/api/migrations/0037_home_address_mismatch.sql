-- D967: `security_events` gains `home_address_mismatch`. Passport Home opened a wallet (its addresses alone, or to move
-- it) and found that an address on Journear's record for it differs from the one the wallet itself gives: the page
-- warns the person and reports it here once (`POST /v1/home/address-mismatch`), and the admin's feed emails it to staff.
-- At most one row per person, wallet and UTC day (its id is derived from the three). Its detail holds the Support ID,
-- which chains differ, whether the page went on or stopped, on which path and from whose answer: never an address, a
-- `sub` or anything of a key.
--
-- Rebuilt as 0027 did, every row and the index kept; the copy checks itself before the DROP (a difference inserts 0,
-- the CHECK refuses it, and the whole file rolls back with the old table untouched: D1 runs the file as one
-- transaction). No other table, index, trigger or view is touched, and no trigger or view names `security_events`.
-- Applied by the Tech Lead on a deployed env, with `ledger-check`'s snapshot before and comparison after, before the
-- API that writes the kind (docs/operations.md "Address mismatch reports (hot-DB migration 0037, D967)"). Until then
-- the API's write fails and the report is answered 503; nothing on the page depends on it.
CREATE TABLE security_events_new (
  id          TEXT PRIMARY KEY,
  detected_at INTEGER NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('drift', 'breaker', 'owner_cap', 'owner_allowance_low', 'home_budget_high', 'near_relay_budget_high', 'near_relay_balance_low', 'evm_relay_budget_high', 'evm_relay_balance_low', 'evm_relay_stuck', 'evm_relay_receipt_odd', 'evm_relay_nonce_taken', 'evm_billing_late', 'evm_relay_closed_slot_mined', 'near_billing_late', 'neon_compute_high', 'evm_relay_auto_resumed', 'label_proposed', 'label_blocked', 'label_live', 'platform_quota', 'platform_auth_failures', 'link_lookup_volume', 'shared_wallet_policy', 'shared_scope_unmarked', 'home_address_mismatch')),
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
