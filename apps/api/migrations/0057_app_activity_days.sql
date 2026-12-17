-- D1144, phase 3 of the per-app usage report (D1132): the browser-counted approvals, in the hot DB.
--
-- `app_activity_days`: one row per (app, period), a UTC day `YYYY-MM-DD` or month `YYYY-MM` as on `app_usage_days`,
-- holding that period's approvals as one JSON array, one element per chain and approval kind:
-- `{chain, kind, shown, approved, rejected, auto}`. The vault frame tallies its approval windows in memory and reports
-- them (POST /v1/vault/activity, signed by the session key); the API adds each report to its UTC day's row and its
-- month's row in one batch (apps/api/src/vault/activity.ts) and stores nothing else: no session, share, user, address,
-- message, amount, hash or web address. One row per app and period, so the platform's read
-- (apps/api/src/platform/usage.ts) reads one row for each row it sends, whatever the number of keys, and a report
-- writes two rows whatever its number of entries. `org_id` is the app's, so the read holds the reach with two
-- independent filters, as on `app_usage_days`. These are the browser's word, never billing-grade: a person with a
-- session on an app (or on any app of its scope) can raise that app's counts up to the API's caps, so nothing is ever
-- billed on them and the report says so (`reportedByBrowser`). They can't be rebuilt from anything else (unlike
-- `app_usage_days`), so a move of the database carries them in its export.
--
-- The array is checked by triggers on every insert and update (a CHECK can't read its elements): at most 32
-- elements, each exactly those six keys, the chain from its list, the kind by form only (lower case, at most 32
-- characters: the API takes only the approval window's own kinds, core `APPROVAL_KINDS`, so a kind added there later
-- needs no migration here), each count an integer from 0 to 10^12, at least one above 0, and no (chain, kind) twice.
-- A row's keys never change and no count ever shrinks or disappears. Kept 25 months, and 30 days after its app's
-- deletion; a delete before either is refused by the database's own clock, whoever asks (the monthly retention job
-- purges it beside `app_usage_days`: AdminRpc.purgeUsageDays).
--
-- An API from before this build neither reads nor writes the table, so it runs unchanged on top of this file. Nothing
-- else changes.
--
-- Order: before the API of this build (its `deploy` requires this file's name in `d1_migrations`), after 0056. Applied
-- by a person on a deployed env, with `ledger-check`'s snapshot before and comparison after; `deploy:prepare` lists it.
-- Running it twice fails on the CREATE TABLE ("already exists"), which `d1_migrations` prevents.
CREATE TABLE app_activity_days (
  app_id         TEXT NOT NULL CHECK (app_id GLOB 'app_*' AND length(app_id) <= 80),
  -- The API's UTC day when the report arrived (`YYYY-MM-DD`, a real date), or its month (`YYYY-MM`).
  period         TEXT NOT NULL CHECK ((length(period) = 10 AND date(period) IS period) OR (length(period) = 7 AND date(period || '-01') IS period || '-01')),
  org_id         TEXT NOT NULL CHECK (org_id GLOB 'org_*' AND length(org_id) <= 64),
  approvals_json TEXT NOT NULL CHECK (length(approvals_json) <= 4096 AND json_valid(approvals_json) AND json_type(approvals_json) = 'array'
                                      AND json_array_length(approvals_json) BETWEEN 1 AND 32),
  PRIMARY KEY (app_id, period)
);
-- The retention job's read by period (25 months); by app (30 days after a deletion) is the primary key.
CREATE INDEX app_activity_days_period ON app_activity_days (period);

-- Each element: exactly its six keys, a known chain, a kind of the form, four integer counts 0 to 10^12 (one above 0),
-- no (chain, kind) twice.
CREATE TRIGGER app_activity_days_shape BEFORE INSERT ON app_activity_days
  WHEN EXISTS (SELECT 1 FROM json_each(NEW.approvals_json) j
                WHERE json_type(j.value) IS NOT 'object'
                   OR (SELECT count(*) FROM json_each(j.value)) <> 6
                   OR json_type(j.value, '$.chain') IS NOT 'text' OR json_extract(j.value, '$.chain') NOT IN ('stellar', 'evm', 'near', 'solana', 'sui')
                   OR json_type(j.value, '$.kind') IS NOT 'text'
                   OR NOT (length(json_extract(j.value, '$.kind')) BETWEEN 1 AND 32 AND json_extract(j.value, '$.kind') GLOB '[a-z]*' AND json_extract(j.value, '$.kind') NOT GLOB '*[^a-z0-9_]*')
                   OR json_type(j.value, '$.shown') IS NOT 'integer' OR json_type(j.value, '$.approved') IS NOT 'integer'
                   OR json_type(j.value, '$.rejected') IS NOT 'integer' OR json_type(j.value, '$.auto') IS NOT 'integer'
                   OR min(json_extract(j.value, '$.shown'), json_extract(j.value, '$.approved'), json_extract(j.value, '$.rejected'), json_extract(j.value, '$.auto')) < 0
                   OR max(json_extract(j.value, '$.shown'), json_extract(j.value, '$.approved'), json_extract(j.value, '$.rejected'), json_extract(j.value, '$.auto')) NOT BETWEEN 1 AND 1000000000000)
    OR (SELECT count(*) FROM json_each(NEW.approvals_json)) <> (SELECT count(DISTINCT json_extract(value, '$.chain') || ' ' || json_extract(value, '$.kind')) FROM json_each(NEW.approvals_json))
BEGIN
  SELECT RAISE(ABORT, 'app_activity_days: approvals out of shape');
END;

CREATE TRIGGER app_activity_days_shape_update BEFORE UPDATE OF approvals_json ON app_activity_days
  WHEN EXISTS (SELECT 1 FROM json_each(NEW.approvals_json) j
                WHERE json_type(j.value) IS NOT 'object'
                   OR (SELECT count(*) FROM json_each(j.value)) <> 6
                   OR json_type(j.value, '$.chain') IS NOT 'text' OR json_extract(j.value, '$.chain') NOT IN ('stellar', 'evm', 'near', 'solana', 'sui')
                   OR json_type(j.value, '$.kind') IS NOT 'text'
                   OR NOT (length(json_extract(j.value, '$.kind')) BETWEEN 1 AND 32 AND json_extract(j.value, '$.kind') GLOB '[a-z]*' AND json_extract(j.value, '$.kind') NOT GLOB '*[^a-z0-9_]*')
                   OR json_type(j.value, '$.shown') IS NOT 'integer' OR json_type(j.value, '$.approved') IS NOT 'integer'
                   OR json_type(j.value, '$.rejected') IS NOT 'integer' OR json_type(j.value, '$.auto') IS NOT 'integer'
                   OR min(json_extract(j.value, '$.shown'), json_extract(j.value, '$.approved'), json_extract(j.value, '$.rejected'), json_extract(j.value, '$.auto')) < 0
                   OR max(json_extract(j.value, '$.shown'), json_extract(j.value, '$.approved'), json_extract(j.value, '$.rejected'), json_extract(j.value, '$.auto')) NOT BETWEEN 1 AND 1000000000000)
    OR (SELECT count(*) FROM json_each(NEW.approvals_json)) <> (SELECT count(DISTINCT json_extract(value, '$.chain') || ' ' || json_extract(value, '$.kind')) FROM json_each(NEW.approvals_json))
BEGIN
  SELECT RAISE(ABORT, 'app_activity_days: approvals out of shape');
END;

-- Every (chain, kind) of the old array is still there, none of its four counts lower.
CREATE TRIGGER app_activity_days_only_grows BEFORE UPDATE OF approvals_json ON app_activity_days
  WHEN EXISTS (SELECT 1 FROM json_each(OLD.approvals_json) o
                WHERE NOT EXISTS (SELECT 1 FROM json_each(NEW.approvals_json) n
                                   WHERE json_extract(n.value, '$.chain') IS json_extract(o.value, '$.chain')
                                     AND json_extract(n.value, '$.kind') IS json_extract(o.value, '$.kind')
                                     AND json_extract(n.value, '$.shown') >= json_extract(o.value, '$.shown')
                                     AND json_extract(n.value, '$.approved') >= json_extract(o.value, '$.approved')
                                     AND json_extract(n.value, '$.rejected') >= json_extract(o.value, '$.rejected')
                                     AND json_extract(n.value, '$.auto') >= json_extract(o.value, '$.auto')))
BEGIN
  SELECT RAISE(ABORT, 'app_activity_days: a count only grows');
END;

CREATE TRIGGER app_activity_days_keys_fixed BEFORE UPDATE OF app_id, period, org_id ON app_activity_days
  WHEN NEW.app_id IS NOT OLD.app_id OR NEW.period IS NOT OLD.period OR NEW.org_id IS NOT OLD.org_id
BEGIN
  SELECT RAISE(ABORT, 'app_activity_days: a row''s keys are fixed');
END;

-- Kept 25 months (a day row before that day, a month row before that month), or until 30 days after its app's deletion.
CREATE TRIGGER app_activity_days_no_early_delete BEFORE DELETE ON app_activity_days
  WHEN NOT ((length(OLD.period) = 10 AND OLD.period < date('now', '-25 months'))
            OR (length(OLD.period) = 7 AND OLD.period < strftime('%Y-%m', 'now', '-25 months'))
            OR EXISTS (SELECT 1 FROM apps a WHERE a.id = OLD.app_id AND a.deleted_at IS NOT NULL AND a.deleted_at <= unixepoch('now', '-30 days') * 1000))
BEGIN
  SELECT RAISE(ABORT, 'app_activity_days rows are kept 25 months, or 30 days after the app is deleted');
END;
