-- D995, the Tech Lead's call of 2026-12-09 ("Staff switch for 3"): sign-in step 4 (a returning Google user's sign-in
-- goes ahead without waiting for the email match when both NEAR providers say the account has its own opened wallet;
-- the match still runs in the background) gets its own switch per environment, ON by default, that staff turn off
-- without a deploy (`admin <env> late-match:off`, with an audit line). Numbered 0045: 0043 is the early close's and 0044 the
-- record of revoked shares (D996), which touches neither table here.
--
-- `env_settings` and `env_setting_changes` (0040, rebuilt by 0043) allow only named settings through a CHECK
-- constraint: both are rebuilt with `late_match` allowed, every row kept. Like `early_close`, `late_match` is ON when
-- its row is absent (no row, a row with 1); only a row with 0 turns it off. GET /v1/app sends `lateMatch: false` on the
-- vault's read only then (apps/api/src/fingerprints/settings.ts `lateMatchOff`); the API never writes it.
--
-- Each copy checks itself before its DROP (a difference inserts 0, the CHECK refuses it, and the whole file rolls back
-- with the old tables untouched: D1 runs the file as one transaction), as 0027, 0037 and 0039 to 0043 did. The audit
-- table's append-only triggers are dropped with it and created again. No view or other trigger names either table.
--
-- Applied by a person on a deployed env, with `ledger-check`'s snapshot before and comparison after, before the API of
-- this build (its `deploy` requires this file's name in `d1_migrations`); `deploy:prepare` lists it.
CREATE TABLE env_settings_new (
  name       TEXT    PRIMARY KEY CHECK (name IN ('instant_signin', 'member_pin_rule', 'early_close', 'late_match')),
  value      INTEGER NOT NULL CHECK (value IN (0, 1)),
  changed_at INTEGER NOT NULL,
  changed_by TEXT    NOT NULL CHECK (length(changed_by) BETWEEN 1 AND 128)
) WITHOUT ROWID;
INSERT INTO env_settings_new (name, value, changed_at, changed_by) SELECT name, value, changed_at, changed_by FROM env_settings;

CREATE TABLE env_setting_changes_new (
  seq        INTEGER PRIMARY KEY,
  at         INTEGER NOT NULL,
  name       TEXT    NOT NULL CHECK (name IN ('instant_signin', 'member_pin_rule', 'withdrawal_hold', 'resolve_disputed', 'stop_sending', 'replay_withdrawal', 'early_close', 'late_match')),
  value      INTEGER NOT NULL CHECK (value IN (0, 1)),
  actor      TEXT    NOT NULL CHECK (length(actor) BETWEEN 1 AND 128),
  reason     TEXT    NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  request_id TEXT    NOT NULL UNIQUE
);
INSERT INTO env_setting_changes_new (seq, at, name, value, actor, reason, request_id) SELECT seq, at, name, value, actor, reason, request_id FROM env_setting_changes;

CREATE TABLE ledger_copy_check (ok INTEGER NOT NULL CHECK (ok = 1));
INSERT INTO ledger_copy_check (ok)
  SELECT NOT EXISTS (SELECT * FROM env_settings EXCEPT SELECT * FROM env_settings_new)
     AND NOT EXISTS (SELECT * FROM env_settings_new EXCEPT SELECT * FROM env_settings)
     AND (SELECT COUNT(*) FROM env_settings) = (SELECT COUNT(*) FROM env_settings_new)
     AND NOT EXISTS (SELECT * FROM env_setting_changes EXCEPT SELECT * FROM env_setting_changes_new)
     AND NOT EXISTS (SELECT * FROM env_setting_changes_new EXCEPT SELECT * FROM env_setting_changes)
     AND (SELECT COUNT(*) FROM env_setting_changes) = (SELECT COUNT(*) FROM env_setting_changes_new);
DROP TABLE ledger_copy_check;

DROP TABLE env_settings;
ALTER TABLE env_settings_new RENAME TO env_settings;
DROP TABLE env_setting_changes;
ALTER TABLE env_setting_changes_new RENAME TO env_setting_changes;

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
