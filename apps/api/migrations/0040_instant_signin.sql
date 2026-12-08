-- D982 piece 3 (docs/instant-signin-spec.md "The API and the database"): the hot-DB side of instant sign-in. Nothing
-- reads or writes the new tables while the env's `instant_signin` setting is off, and it is off until a person turns
-- it on (no row is off). Numbered 0040: 0039 is the passkey brakes' (`0039_passkey_limits.sql`, D972).
--
-- 1. `wallet_fingerprints`: one row per wallet, key index, generation, derivation version and chain (the first one
--    written on chain wins, as on chain). `user_id` is the directory's internal id (`hu_…`, worked out from the session
--    path's account root with USER_ID_KEY, never read from a directory row). `salt` is the API's (HMAC of the path with
--    FINGERPRINT_SALT_KEY), never logged. The states and who moves them: the spec's "Record states". Two triggers hold
--    them: a state moves only along the spec's table (into `disputed` only keeping the state it left in `prior_state`;
--    a `disputed` row back to its own `prior_state` or to
--    `withdrawn`, or its `prior_state` from `confirmed` to `on_chain` by the "stop sending addresses" playbook step;
--    `refused` and `withdrawn` never move), and the salt, the key columns and the creation time never
--    change; the address changes only while the row is `pending` (a later record proved another address).
-- 2. `wallet_lookups`: each lookup that passed its checks, for the confirm route (the same session key made a lookup
--    that returned this row), the per-session-key cap (3) and the hold rules' share of lookups (per scope and env);
--    `chains` lists the chains the answer carried. Kept two days (the API's hourly run deletes older rows). Holds no
--    address, no sub and no token.
-- 3. `fingerprint_withdrawals`: one row per withdrawal report that changed a row or was made on a `disputed` one, for
--    the hold rules over a sliding hour (decision 19 as refined: withdraw.ts). `counted` is 1 only when an
--    established record (`on_chain` or `confirmed`) was withdrawn or held; the rules count distinct wallets
--    (`user_id`, the directory's internal id) per scope. Kept two days. No address, no sub.
--    `fingerprint_holds`: the scopes whose withdrawals are held (and `*`, the whole env), set by the API when the
--    rules trip and removed only by staff (`instant-signin:release`, `instant-signin:on`).
-- 4. `env_settings` (the env's switches: `instant_signin`, decision 17's off switch, and `member_pin_rule`, decision
--    16, both off when absent) and `env_setting_changes`, their append-only audit lines (staff's command, and the API's
--    own when withdrawals cross the threshold); `withdrawal_hold` lines record each hold set (1) or released (0), the
--    scope (or `*`) in the reason.
-- 5. `apps.early_addresses`: staff's per-app switch (decision 12's first layer), 0 by default.
-- 6. `security_events` gains `fingerprint_mismatch`, `fingerprint_conflict`, `fingerprint_withdrawals_held`,
--    `lookup_budget_exhausted` and `early_addresses_discarded`. Rebuilt as 0027, 0037 and 0039 did, every row and the
--    index kept; the copy checks itself before the DROP (a difference inserts 0, the CHECK refuses it, and the whole
--    file rolls back with the old table untouched: D1 runs the file as one transaction). No trigger or view names
--    `security_events`.
--
-- Applied by the Tech Lead on a deployed env, with `ledger-check`'s snapshot before and comparison after, before the
-- API of this build (its `deploy` requires this file's name in `d1_migrations`).
CREATE TABLE wallet_fingerprints (
  user_id            TEXT    NOT NULL CHECK (length(user_id) BETWEEN 1 AND 64),
  key_index          INTEGER NOT NULL CHECK (key_index = 0),
  generation         INTEGER NOT NULL CHECK (generation >= 1),
  derivation_version INTEGER NOT NULL CHECK (derivation_version >= 1),
  chain              TEXT    NOT NULL CHECK (chain IN ('stellar', 'evm', 'near')),
  address            TEXT    NOT NULL CHECK (length(address) BETWEEN 1 AND 64),
  salt               BLOB    NOT NULL CHECK (typeof(salt) = 'blob' AND length(salt) = 32),
  state              TEXT    NOT NULL CHECK (state IN ('pending', 'on_chain', 'confirmed', 'disputed', 'refused', 'withdrawn')),
  writer_session_pk  BLOB    CHECK (writer_session_pk IS NULL OR (typeof(writer_session_pk) = 'blob' AND length(writer_session_pk) = 32)),
  confirmed_by_pk    BLOB    CHECK (confirmed_by_pk IS NULL OR (typeof(confirmed_by_pk) = 'blob' AND length(confirmed_by_pk) = 32)),
  prior_state        TEXT    CHECK (prior_state IS NULL OR prior_state IN ('pending', 'on_chain', 'confirmed')),
  created_at         INTEGER NOT NULL,
  on_chain_at        INTEGER,
  confirmed_at       INTEGER,
  withdrawn_at       INTEGER,
  disputed_at        INTEGER,
  CHECK ((state = 'disputed') = (prior_state IS NOT NULL)),
  CHECK (state <> 'disputed' OR disputed_at IS NOT NULL),
  CHECK (state NOT IN ('on_chain', 'confirmed') OR (on_chain_at IS NOT NULL AND writer_session_pk IS NOT NULL)),
  CHECK (state <> 'confirmed' OR (confirmed_at IS NOT NULL AND confirmed_by_pk IS NOT NULL)),
  CHECK (state <> 'withdrawn' OR withdrawn_at IS NOT NULL),
  PRIMARY KEY (user_id, key_index, generation, derivation_version, chain)
) WITHOUT ROWID;

CREATE TRIGGER wallet_fingerprints_states
BEFORE UPDATE OF state, prior_state ON wallet_fingerprints
WHEN NOT (
     (OLD.state = 'pending' AND NEW.state IN ('pending', 'on_chain', 'refused', 'withdrawn'))
  OR (OLD.state = 'on_chain' AND NEW.state IN ('on_chain', 'confirmed', 'withdrawn'))
  OR (OLD.state = 'confirmed' AND NEW.state IN ('confirmed', 'on_chain', 'withdrawn'))
  OR (OLD.state IN ('pending', 'on_chain', 'confirmed') AND NEW.state = 'disputed' AND NEW.prior_state = OLD.state)
  OR (OLD.state = 'disputed' AND (NEW.state = 'withdrawn' OR NEW.state = OLD.prior_state OR (NEW.state = 'disputed' AND NEW.prior_state IS OLD.prior_state)
      OR (NEW.state = 'disputed' AND OLD.prior_state = 'confirmed' AND NEW.prior_state = 'on_chain')))
  OR (OLD.state IN ('refused', 'withdrawn') AND NEW.state = OLD.state AND NEW.prior_state IS NULL)
)
BEGIN
  SELECT RAISE(ABORT, 'wallet_fingerprints: state change not allowed');
END;

CREATE TRIGGER wallet_fingerprints_fixed
BEFORE UPDATE ON wallet_fingerprints
WHEN NEW.user_id IS NOT OLD.user_id OR NEW.key_index IS NOT OLD.key_index OR NEW.generation IS NOT OLD.generation
  OR NEW.derivation_version IS NOT OLD.derivation_version OR NEW.chain IS NOT OLD.chain OR NEW.salt IS NOT OLD.salt
  OR NEW.created_at IS NOT OLD.created_at
  OR (OLD.state <> 'pending' AND NEW.address IS NOT OLD.address)
  OR (OLD.writer_session_pk IS NOT NULL AND NEW.writer_session_pk IS NOT OLD.writer_session_pk AND OLD.state <> 'pending')
BEGIN
  SELECT RAISE(ABORT, 'wallet_fingerprints: fixed column changed');
END;

CREATE INDEX wallet_fingerprints_withdrawn ON wallet_fingerprints (state, withdrawn_at);

CREATE TABLE wallet_lookups (
  id         INTEGER PRIMARY KEY,
  at         INTEGER NOT NULL,
  app_id     TEXT    NOT NULL CHECK (length(app_id) BETWEEN 1 AND 64),
  scope_id   TEXT    NOT NULL CHECK (length(scope_id) BETWEEN 1 AND 64),
  session_pk BLOB    NOT NULL CHECK (typeof(session_pk) = 'blob' AND length(session_pk) = 32),
  user_id    TEXT    CHECK (user_id IS NULL OR length(user_id) BETWEEN 1 AND 64),
  chains     TEXT    NOT NULL DEFAULT '' CHECK (chains IN ('', 'stellar', 'evm', 'near', 'stellar,evm', 'stellar,near', 'evm,near', 'stellar,evm,near')),
  CHECK (chains = '' OR user_id IS NOT NULL)
);
CREATE INDEX wallet_lookups_session ON wallet_lookups (session_pk);
CREATE INDEX wallet_lookups_at ON wallet_lookups (at);
CREATE INDEX wallet_lookups_scope ON wallet_lookups (scope_id, at);

CREATE TABLE fingerprint_withdrawals (
  id       INTEGER PRIMARY KEY,
  at       INTEGER NOT NULL,
  held     INTEGER NOT NULL CHECK (held IN (0, 1)),
  source   TEXT    NOT NULL CHECK (source IN ('vault', 'home')),
  scope_id TEXT    NOT NULL CHECK (length(scope_id) BETWEEN 1 AND 64),
  user_id  TEXT    NOT NULL CHECK (length(user_id) BETWEEN 1 AND 64),
  counted  INTEGER NOT NULL CHECK (counted IN (0, 1))
);
CREATE INDEX fingerprint_withdrawals_at ON fingerprint_withdrawals (at);
CREATE INDEX fingerprint_withdrawals_scope ON fingerprint_withdrawals (scope_id, at);

CREATE TABLE fingerprint_holds (
  scope_id   TEXT    PRIMARY KEY CHECK (scope_id = '*' OR length(scope_id) BETWEEN 1 AND 64),
  held_at    INTEGER NOT NULL,
  request_id TEXT    NOT NULL CHECK (length(request_id) BETWEEN 1 AND 128)
) WITHOUT ROWID;

CREATE TABLE env_settings (
  name       TEXT    PRIMARY KEY CHECK (name IN ('instant_signin', 'member_pin_rule')),
  value      INTEGER NOT NULL CHECK (value IN (0, 1)),
  changed_at INTEGER NOT NULL,
  changed_by TEXT    NOT NULL CHECK (length(changed_by) BETWEEN 1 AND 128)
) WITHOUT ROWID;

CREATE TABLE env_setting_changes (
  seq        INTEGER PRIMARY KEY,
  at         INTEGER NOT NULL,
  name       TEXT    NOT NULL CHECK (name IN ('instant_signin', 'member_pin_rule', 'withdrawal_hold')),
  value      INTEGER NOT NULL CHECK (value IN (0, 1)),
  actor      TEXT    NOT NULL CHECK (length(actor) BETWEEN 1 AND 128),
  reason     TEXT    NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  request_id TEXT    NOT NULL UNIQUE
);

CREATE TRIGGER env_setting_changes_no_update
BEFORE UPDATE ON env_setting_changes
BEGIN
  SELECT RAISE(ABORT, 'env_setting_changes is append-only');
END;

CREATE TRIGGER env_setting_changes_no_delete
BEFORE DELETE ON env_setting_changes
BEGIN
  SELECT RAISE(ABORT, 'env_setting_changes is append-only');
END;

ALTER TABLE apps ADD COLUMN early_addresses INTEGER NOT NULL DEFAULT 0 CHECK (early_addresses IN (0, 1));

CREATE TABLE security_events_new (
  id          TEXT PRIMARY KEY,
  detected_at INTEGER NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('drift', 'breaker', 'owner_cap', 'owner_allowance_low', 'home_budget_high', 'near_relay_budget_high', 'near_relay_balance_low', 'evm_relay_budget_high', 'evm_relay_balance_low', 'evm_relay_stuck', 'evm_relay_receipt_odd', 'evm_relay_nonce_taken', 'evm_billing_late', 'evm_relay_closed_slot_mined', 'near_billing_late', 'neon_compute_high', 'evm_relay_auto_resumed', 'label_proposed', 'label_blocked', 'label_live', 'platform_quota', 'platform_auth_failures', 'link_lookup_volume', 'shared_wallet_policy', 'shared_scope_unmarked', 'home_address_mismatch', 'passkey_first_time_high', 'passkey_verifier_mismatch', 'fingerprint_mismatch', 'fingerprint_conflict', 'fingerprint_withdrawals_held', 'lookup_budget_exhausted', 'early_addresses_discarded')),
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
