-- D1144, phase 3 of the per-app usage report (D1132): the browser-counted approvals, in the hot DB.
--
-- `app_activity_days`: one row per (app, UTC day, chain, approval kind, outcome), with one count `n`. The vault frame
-- tallies its approval windows in memory and reports them (POST /v1/vault/activity, signed by the session key); the API
-- adds each report to the rows of its own UTC day in one statement (apps/api/src/vault/activity.ts) and stores nothing
-- else: no session, share, user, address, message, amount, hash or web address. `org_id` is the app's, so the
-- platform's read (apps/api/src/platform/usage.ts) holds the reach with two independent filters, as on
-- `app_usage_days`. These are the browser's word, never billing-grade: a person with a session on an app can raise
-- that app's counts up to the API's caps, so nothing is ever billed on them and the report says so
-- (`reportedByBrowser`). They can't be rebuilt from anything else (unlike `app_usage_days`), so a move of the database
-- carries them in its export.
--
-- The chain and the outcome are CHECKed against their lists. The kind is CHECKed by form only (lower case, at most 32
-- characters): the API takes only the approval window's own kinds (core `APPROVAL_KINDS`), so a kind added there later
-- needs no migration here. A row's keys never change and its count only grows (triggers). Kept 25 months, and 30 days
-- after its app's deletion; a delete before either is refused by the database's own clock, whoever asks (the monthly
-- retention job purges it beside `app_usage_days`: AdminRpc.purgeUsageDays).
--
-- An API from before this build neither reads nor writes the table, so it runs unchanged on top of this file. Nothing
-- else changes.
--
-- Order: before the API of this build (its `deploy` requires this file's name in `d1_migrations`), after 0056. Applied
-- by a person on a deployed env, with `ledger-check`'s snapshot before and comparison after; `deploy:prepare` lists it.
-- Running it twice fails on the CREATE TABLE ("already exists"), which `d1_migrations` prevents.
CREATE TABLE app_activity_days (
  app_id  TEXT NOT NULL CHECK (app_id GLOB 'app_*' AND length(app_id) <= 80),
  org_id  TEXT NOT NULL CHECK (org_id GLOB 'org_*' AND length(org_id) <= 64),
  -- The API's UTC day when the report arrived (`YYYY-MM-DD`, a real date).
  day     TEXT NOT NULL CHECK (length(day) = 10 AND date(day) IS day),
  chain   TEXT NOT NULL CHECK (chain IN ('stellar', 'evm', 'near', 'solana', 'sui')),
  kind    TEXT NOT NULL CHECK (length(kind) BETWEEN 1 AND 32 AND kind GLOB '[a-z]*' AND kind NOT GLOB '*[^a-z0-9_]*'),
  outcome TEXT NOT NULL CHECK (outcome IN ('shown', 'approved', 'rejected', 'auto')),
  n       INTEGER NOT NULL CHECK (typeof(n) = 'integer' AND n BETWEEN 1 AND 1000000000000),
  PRIMARY KEY (app_id, day, chain, kind, outcome)
);
-- The retention job's read by day (25 months); by app (30 days after a deletion) is the primary key.
CREATE INDEX app_activity_days_day ON app_activity_days (day);

CREATE TRIGGER app_activity_days_keys_fixed BEFORE UPDATE OF app_id, org_id, day, chain, kind, outcome ON app_activity_days
  WHEN NEW.app_id IS NOT OLD.app_id OR NEW.org_id IS NOT OLD.org_id OR NEW.day IS NOT OLD.day OR NEW.chain IS NOT OLD.chain OR NEW.kind IS NOT OLD.kind OR NEW.outcome IS NOT OLD.outcome
BEGIN
  SELECT RAISE(ABORT, 'app_activity_days: a row''s keys are fixed');
END;

CREATE TRIGGER app_activity_days_only_grows BEFORE UPDATE OF n ON app_activity_days
  WHEN NEW.n < OLD.n
BEGIN
  SELECT RAISE(ABORT, 'app_activity_days: a count only grows');
END;

-- No guard on INSERT: a BEFORE INSERT trigger also fires for the API's own upsert (`ON CONFLICT ... DO UPDATE`, which
-- adds to the row), so it can't tell an upsert from an INSERT OR REPLACE. The API is the only writer and never replaces.

-- Kept 25 months, or until 30 days after its app's deletion.
CREATE TRIGGER app_activity_days_no_early_delete BEFORE DELETE ON app_activity_days
  WHEN NOT (OLD.day < date('now', '-25 months')
            OR EXISTS (SELECT 1 FROM apps a WHERE a.id = OLD.app_id AND a.deleted_at IS NOT NULL AND a.deleted_at <= unixepoch('now', '-30 days') * 1000))
BEGIN
  SELECT RAISE(ABORT, 'app_activity_days rows are kept 25 months, or 30 days after the app is deleted');
END;
