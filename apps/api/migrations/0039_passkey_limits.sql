-- D972 (docs/passkey-spec.md piece 5, first part; "Abuse: identities that cost nothing"): the hot-DB side of the
-- passkey brakes at POST /v1/login. Nothing reads or writes any of it until an env's API has `PASSKEYS` on, which no
-- generated config sets yet. Numbered 0039: 0038 is the last-use follow-up's (`0038_share_last_use.sql`, D971).
--
-- 1. `passkey_seen`: the passkeys that have signed in to an app. A proof from a passkey that is not here (and every
--    registering proof) is "first-time" and counts against the first-time limits. `key_hash` is
--    sha256("hana-id/api/passkey-seen/v1" ‖ 0x00 ‖ app id ‖ 0x00 ‖ hex of the key's fingerprint), hex: the table holds
--    no fingerprint, no `sub`, no credential id and no key. `returned_at` is set by the first success on a later UTC
--    day than the first (what the usage ledger's `first_time` mark will read, in a later part).
-- 2. `passkey_relay_stops`: an app whose passkey relays are stopped. A row stops them while `expires_at` is NULL or
--    in the future. A person writes a row with no `expires_at` (it holds until deleted: docs/operations.md "Passkey
--    brakes"). The automatic stop (the contract's passkey check refusing proofs this API had accepted,
--    PASSKEY_MISMATCH.perAppHour in a clock hour) writes one that ends by itself an hour later; it writes none until
--    the contract's passkey refusals are listed in the API (the Tech Lead, 2026-12-07, D972).
-- 3. `security_events` gains `passkey_first_time_high` (an app is past 80% of its hourly first-time limit) and
--    `passkey_verifier_mismatch` (one per refused transaction). Rebuilt as 0027 and 0037 did, every row and the index
--    kept; the copy checks itself before the DROP (a difference inserts 0, the CHECK refuses it, and the whole file
--    rolls back with the old table untouched: D1 runs the file as one transaction). No trigger or view names
--    `security_events`.
--
-- Applied by the Tech Lead on a deployed env, with `ledger-check`'s snapshot before and comparison after, before the
-- API of this build (its `deploy` requires this file's name in `d1_migrations`).
CREATE TABLE passkey_seen (
  app_id       TEXT NOT NULL REFERENCES apps (id) ON DELETE CASCADE,
  key_hash     TEXT NOT NULL CHECK (length(key_hash) = 64 AND key_hash NOT GLOB '*[^0-9a-f]*'),
  first_ok_at  INTEGER NOT NULL,
  first_ok_day TEXT NOT NULL CHECK (first_ok_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),  -- UTC
  returned_at  INTEGER,
  PRIMARY KEY (app_id, key_hash)
) WITHOUT ROWID;

CREATE TABLE passkey_relay_stops (
  app_id     TEXT PRIMARY KEY REFERENCES apps (id) ON DELETE CASCADE,
  stopped_at INTEGER NOT NULL,
  mismatches INTEGER NOT NULL DEFAULT 0 CHECK (mismatches >= 0),  -- 0: written by a person
  expires_at INTEGER CHECK (expires_at IS NULL OR expires_at > stopped_at)  -- NULL: until deleted
);

CREATE TABLE security_events_new (
  id          TEXT PRIMARY KEY,
  detected_at INTEGER NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('drift', 'breaker', 'owner_cap', 'owner_allowance_low', 'home_budget_high', 'near_relay_budget_high', 'near_relay_balance_low', 'evm_relay_budget_high', 'evm_relay_balance_low', 'evm_relay_stuck', 'evm_relay_receipt_odd', 'evm_relay_nonce_taken', 'evm_billing_late', 'evm_relay_closed_slot_mined', 'near_billing_late', 'neon_compute_high', 'evm_relay_auto_resumed', 'label_proposed', 'label_blocked', 'label_live', 'platform_quota', 'platform_auth_failures', 'link_lookup_volume', 'shared_wallet_policy', 'shared_scope_unmarked', 'home_address_mismatch', 'passkey_first_time_high', 'passkey_verifier_mismatch')),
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
