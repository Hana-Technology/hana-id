-- D1132, phase 1: the per-app usage roll-up in the hot DB, so a network's platform read (phase 2) never wakes Neon.
-- Three parts, applied as one transaction (D1 runs the file as one):
--
-- 1. `app_usage_days`: one row per (app, period), `period` a UTC day `YYYY-MM-DD` or a UTC month `YYYY-MM`, with the
--    counts of the usage ledger's `usage.platform_report` (migrations-usage 0014) for the platform-made apps of orgs
--    whose platform switch is on. Counts only: no uid, User ID, Support ID, address, sub, IP, session, hash, amount or
--    web address, so no personal data (an erased person stays inside the final rows' totals, as in a frozen statement;
--    an open row recomputed after the erasure counts them as no user any more).
--    Written only by the API's hourly roll-up (apps/api/src/usage/rollup.ts) and staff's `admin <env> usage:rollup`
--    backfill; nothing reads it until phase 2's routes. A row is `final` once its period is over by 3 days (a day from
--    its 3rd day after, a month from the 4th of the next); a final row never changes (a trigger refuses any update and
--    any insert that would replace it), and `app_id`, `org_id` and `period` never change. Kept 25 months, and 30 days
--    after its app's deletion; a delete before either is refused by the database's own clock, whoever asks. The
--    monthly retention job purges it (AdminRpc.purgeUsageDays).
-- 2. `usage_rollup_state`: one row, inserted here, the roll-up's last good run (`ok_at`) and, while it fails, since
--    when (`failing_since`) and its last code (lower case: a SQLSTATE's capitals are lowered by the API); `created_at`
--    starts the stretch before the first good run. Times and a code only.
-- 3. `security_events` gains `usage_rollup_stale` (no good run for 6 hours, once per stretch; times and a code only).
--    Rebuilt as 0050 did, every row and both indexes kept; the copy checks itself before the DROP (a difference inserts
--    0, the CHECK refuses it, and the whole file rolls back with the old table untouched). No trigger or view names
--    `security_events`.
--
-- An API from before this build neither reads nor writes the two tables, so it runs unchanged on top of this file.
-- Nothing else changes; no ledger row is touched.
--
-- Order: before the API of this build (its `deploy` requires this file's name in `d1_migrations`), and after the usage
-- ledger's 0014 (else the roll-up's call is refused each hour and the stale notice follows, no harm done). Applied by a
-- person on a deployed env, with `ledger-check`'s snapshot before and comparison after; `deploy:prepare` lists it.
-- Running it twice fails on the CREATE TABLE ("already exists"), which `d1_migrations` prevents.
CREATE TABLE app_usage_days (
  app_id          TEXT NOT NULL CHECK (app_id GLOB 'app_*' AND length(app_id) <= 80),
  -- A UTC day (`YYYY-MM-DD`, a real date) or a UTC month (`YYYY-MM`).
  period          TEXT NOT NULL CHECK ((length(period) = 10 AND date(period) IS period) OR (length(period) = 7 AND date(period || '-01') IS period || '-01')),
  org_id          TEXT NOT NULL CHECK (org_id GLOB 'org_*' AND length(org_id) <= 64),
  scope_id        TEXT NOT NULL CHECK (length(scope_id) BETWEEN 1 AND 64),
  sign_ins        INTEGER NOT NULL CHECK (typeof(sign_ins) = 'integer' AND sign_ins BETWEEN 0 AND 1000000000000),
  wallet_opens    INTEGER NOT NULL CHECK (typeof(wallet_opens) = 'integer' AND wallet_opens BETWEEN 0 AND 1000000000000),
  unlocks         INTEGER NOT NULL CHECK (typeof(unlocks) = 'integer' AND unlocks BETWEEN 0 AND 1000000000000),
  sign_outs       INTEGER NOT NULL CHECK (typeof(sign_outs) = 'integer' AND sign_outs BETWEEN 0 AND 1000000000000),
  new_users       INTEGER NOT NULL CHECK (typeof(new_users) = 'integer' AND new_users BETWEEN 0 AND 1000000000000),
  active_users    INTEGER NOT NULL CHECK (typeof(active_users) = 'integer' AND active_users BETWEEN 0 AND 1000000000000),
  identity_tokens INTEGER NOT NULL CHECK (typeof(identity_tokens) = 'integer' AND identity_tokens BETWEEN 0 AND 1000000000000),
  rejected        INTEGER NOT NULL CHECK (typeof(rejected) = 'integer' AND rejected BETWEEN 0 AND 1000000000000),
  errors          INTEGER NOT NULL CHECK (typeof(errors) = 'integer' AND errors BETWEEN 0 AND 1000000000000),
  -- Failures by the API's stable code: a JSON object (the roll-up keeps 30 codes and sums the rest under `other`), at
  -- most 2 KiB.
  failures_json   TEXT NOT NULL CHECK (json_valid(failures_json) AND json_type(failures_json) = 'object' AND length(failures_json) <= 2048),
  computed_at     INTEGER NOT NULL CHECK (computed_at > 0),
  final           INTEGER NOT NULL DEFAULT 0 CHECK (final IN (0, 1)),
  PRIMARY KEY (app_id, period)
);
-- The retention job's two reads: by period (25 months) and by app (30 days after a deletion, the primary key).
CREATE INDEX app_usage_days_period ON app_usage_days (period);

CREATE TRIGGER app_usage_days_final_kept BEFORE UPDATE ON app_usage_days
  WHEN OLD.final = 1
BEGIN
  SELECT RAISE(ABORT, 'app_usage_days: a final row never changes');
END;

CREATE TRIGGER app_usage_days_keys_fixed BEFORE UPDATE OF app_id, org_id, period ON app_usage_days
  WHEN NEW.app_id IS NOT OLD.app_id OR NEW.org_id IS NOT OLD.org_id OR NEW.period IS NOT OLD.period
BEGIN
  SELECT RAISE(ABORT, 'app_usage_days: app_id, org_id and period are fixed');
END;

-- An INSERT OR REPLACE over a final row would delete it without the update trigger firing: refused. (The roll-up's
-- upsert leaves final rows out of its SELECT, so it never reaches this.)
CREATE TRIGGER app_usage_days_no_replace BEFORE INSERT ON app_usage_days
  WHEN EXISTS (SELECT 1 FROM app_usage_days d WHERE d.app_id = NEW.app_id AND d.period = NEW.period AND d.final = 1)
BEGIN
  SELECT RAISE(ABORT, 'app_usage_days: a final row never changes');
END;

-- Kept 25 months (a month row while its month is within them), or until 30 days after its app's deletion.
CREATE TRIGGER app_usage_days_no_early_delete BEFORE DELETE ON app_usage_days
  WHEN NOT ((length(OLD.period) = 10 AND OLD.period < date('now', '-25 months'))
            OR (length(OLD.period) = 7 AND OLD.period < strftime('%Y-%m', 'now', '-25 months'))
            OR EXISTS (SELECT 1 FROM apps a WHERE a.id = OLD.app_id AND a.deleted_at IS NOT NULL AND a.deleted_at <= unixepoch('now', '-30 days') * 1000))
BEGIN
  SELECT RAISE(ABORT, 'app_usage_days rows are kept 25 months, or 30 days after the app is deleted');
END;

CREATE TABLE usage_rollup_state (
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  ok_at         INTEGER CHECK (ok_at IS NULL OR ok_at > 0),
  failing_since INTEGER CHECK (failing_since IS NULL OR failing_since > 0),
  last_code     TEXT CHECK (last_code IS NULL OR (length(last_code) BETWEEN 1 AND 64 AND last_code NOT GLOB '*[^a-z0-9_]*')),
  created_at    INTEGER NOT NULL CHECK (created_at > 0),
  updated_at    INTEGER NOT NULL CHECK (updated_at > 0)
);
-- The row exists from the migration on: with no good run 6 hours after it (the job never running included), the
-- API's check at :15 raises the stale notice (`created_at` is where a stretch with no good run yet starts).
INSERT INTO usage_rollup_state (id, ok_at, failing_since, last_code, created_at, updated_at)
  VALUES (1, NULL, NULL, NULL, unixepoch('now') * 1000, unixepoch('now') * 1000);

CREATE TABLE security_events_new (
  id          TEXT PRIMARY KEY,
  detected_at INTEGER NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('drift', 'breaker', 'owner_cap', 'owner_allowance_low', 'home_budget_high', 'near_relay_budget_high', 'near_relay_balance_low', 'evm_relay_budget_high', 'evm_relay_balance_low', 'evm_relay_stuck', 'evm_relay_receipt_odd', 'evm_relay_nonce_taken', 'evm_billing_late', 'evm_relay_closed_slot_mined', 'near_billing_late', 'neon_compute_high', 'evm_relay_auto_resumed', 'label_proposed', 'label_blocked', 'label_live', 'platform_quota', 'platform_auth_failures', 'link_lookup_volume', 'shared_wallet_policy', 'shared_scope_unmarked', 'home_address_mismatch', 'passkey_first_time_high', 'passkey_verifier_mismatch', 'fingerprint_mismatch', 'fingerprint_conflict', 'fingerprint_withdrawals_held', 'lookup_budget_exhausted', 'early_addresses_discarded', 'fingerprint_record_unverified', 'fingerprint_write_volume', 'passkey_removal_burst', 'sessions_floor_raised', 'usage_rollup_stale')),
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
