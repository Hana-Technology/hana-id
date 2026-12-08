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
-- 3. From the whole-feature review (D982, 2026-12-09; neither 0040 nor this file is applied anywhere deployed, and 0040
--    is on `next`, so its fix is made here, not by editing 0040: a D1 that applied 0040 would never see an edit):
--    a. `wallet_fingerprints_states` re-created without `pending → withdrawn` and without `disputed → withdrawn` for a
--       row that was `pending` (L1): no code makes either, and such a row could never be deleted or replaced, so it
--       would block its chain for good. A withdrawn pending record is deleted (withdraw.ts), as before.
--    b. `fingerprint_hold_releases` (M1): when staff last released a scope's held reports (or `*`, every scope's).
--       The hold rules count only reports made after the latest release that covers the scope, so switching on or
--       releasing within the hour isn't undone by the reports that caused the hold. Written by the staff commands
--       (`instant-signin:release`, `instant-signin:on`, `resolve-disputed --release`) in their own transaction.
--    c. `fingerprint_pending_withdrawn` (L3): the address of each withdrawn `pending` record, so a write already in
--       flight when the record was withdrawn can't bring it back (write.ts sends such a row on to `withdrawn`).
--    d. `security_events_kind_scope`: the per-scope, per-hour alert caps count `security_events` by kind, scope and
--       time (the mismatch and conflict alerts).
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
CREATE INDEX security_events_kind_scope ON security_events (kind, scope_id, detected_at);

DROP TRIGGER wallet_fingerprints_states;
CREATE TRIGGER wallet_fingerprints_states
BEFORE UPDATE OF state, prior_state ON wallet_fingerprints
WHEN NOT (
     (OLD.state = 'pending' AND NEW.state IN ('pending', 'on_chain', 'refused'))
  OR (OLD.state = 'on_chain' AND NEW.state IN ('on_chain', 'confirmed', 'withdrawn'))
  OR (OLD.state = 'confirmed' AND NEW.state IN ('confirmed', 'on_chain', 'withdrawn'))
  OR (OLD.state IN ('pending', 'on_chain', 'confirmed') AND NEW.state = 'disputed' AND NEW.prior_state = OLD.state)
  OR (OLD.state = 'disputed' AND ((NEW.state = 'withdrawn' AND OLD.prior_state <> 'pending') OR NEW.state = OLD.prior_state
      OR (NEW.state = 'disputed' AND NEW.prior_state IS OLD.prior_state)
      OR (NEW.state = 'disputed' AND OLD.prior_state = 'confirmed' AND NEW.prior_state = 'on_chain')))
  OR (OLD.state IN ('refused', 'withdrawn') AND NEW.state = OLD.state AND NEW.prior_state IS NULL)
)
BEGIN
  SELECT RAISE(ABORT, 'wallet_fingerprints: state change not allowed');
END;

CREATE TABLE fingerprint_hold_releases (
  scope_id    TEXT    PRIMARY KEY,
  released_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE fingerprint_pending_withdrawn (
  user_id            TEXT    NOT NULL,
  key_index          INTEGER NOT NULL,
  generation         INTEGER NOT NULL,
  derivation_version INTEGER NOT NULL,
  chain              TEXT    NOT NULL,
  address            TEXT    NOT NULL,
  withdrawn_at       INTEGER NOT NULL,
  PRIMARY KEY (user_id, key_index, generation, derivation_version, chain)
) WITHOUT ROWID;
