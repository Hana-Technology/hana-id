-- D982, the alerts piece (docs/instant-signin-spec.md "What changes where", the watchdog row, done on the API side;
-- security.md "Known residual: an entry written with a salt the API later doesn't serve", the detection idea of PR 253's
-- review). Numbered 0041: 0040 is instant sign-in's own (`0040_instant_signin.sql`).
--
-- 1. `security_events` gains `fingerprint_record_unverified` (a vault reports that a record the lookup served doesn't
--    recompute to the entry both NEAR providers agree on: POST /v1/wallets/fingerprints/unverified) and
--    `fingerprint_write_volume` (the hourly count of records that went on chain is a spike: the API's hourly run).
--    Rebuilt as 0027, 0037, 0039 and 0040 did, every row and the index kept; the copy checks itself before the DROP (a
--    difference inserts 0, the CHECK refuses it, and the whole file rolls back with the old table untouched: D1 runs
--    the file as one transaction). No trigger or view names `security_events`.
-- 2. `wallet_fingerprints_on_chain_at`: an index for the hourly count (rows by the time they went on chain).
--
-- Nothing writes either kind while the env's `instant_signin` setting is off. Applied by the Tech Lead on a deployed
-- env, with `ledger-check`'s snapshot before and comparison after, after 0040 and before the API of this build (its
-- `deploy` requires this file's name in `d1_migrations`).
CREATE TABLE security_events_new (
  id          TEXT PRIMARY KEY,
  detected_at INTEGER NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('drift', 'breaker', 'owner_cap', 'owner_allowance_low', 'home_budget_high', 'near_relay_budget_high', 'near_relay_balance_low', 'evm_relay_budget_high', 'evm_relay_balance_low', 'evm_relay_stuck', 'evm_relay_receipt_odd', 'evm_relay_nonce_taken', 'evm_billing_late', 'evm_relay_closed_slot_mined', 'near_billing_late', 'neon_compute_high', 'evm_relay_auto_resumed', 'label_proposed', 'label_blocked', 'label_live', 'platform_quota', 'platform_auth_failures', 'link_lookup_volume', 'shared_wallet_policy', 'shared_scope_unmarked', 'home_address_mismatch', 'passkey_first_time_high', 'passkey_verifier_mismatch', 'fingerprint_mismatch', 'fingerprint_conflict', 'fingerprint_withdrawals_held', 'lookup_budget_exhausted', 'early_addresses_discarded', 'fingerprint_record_unverified', 'fingerprint_write_volume')),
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

CREATE INDEX wallet_fingerprints_on_chain_at ON wallet_fingerprints (on_chain_at);
