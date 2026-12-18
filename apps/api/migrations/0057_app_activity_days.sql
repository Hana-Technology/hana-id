-- D1144, phase 3 of the per-app usage report (D1132): the browser-counted approvals, in the hot DB.
--
-- `app_activity_days`: one row per (app, period), a UTC day `YYYY-MM-DD` or month `YYYY-MM` as on `app_usage_days`,
-- holding that period's approvals as one JSON object, one member per chain and approval kind:
-- `{"<chain>:<kind>": [shown, approved, rejected, auto]}` (the reader sorts them; the stored order means nothing). The vault frame tallies its approval windows in memory and reports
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
-- The object is checked on every insert and update. The CHECK takes text only, of the object's own characters (lower
-- case, digits, `_ : { } [ ] , "`: no space, minus, dot, backslash or control character, so no escape, NUL, negative or
-- fraction can be written), at most 4 096 bytes. A trigger reads its members once: 1 to 32 of them, no key twice, each
-- key a chain from its list, a colon and a kind by form only (lower case, at most 32 characters: the API takes only the
-- approval window's own kinds, core `APPROVAL_KINDS`, so a kind added there later needs no migration here), each value
-- four integers from 0 to 10^12, at least one above 0. A row's keys never change and no count ever shrinks or
-- disappears, by UPDATE and by INSERT OR REPLACE / REPLACE INTO alike (a replacing insert must hold the same org and
-- every old count, so it can only do what an update may; SQLite runs no delete trigger for a replace). Each check reads
-- the members once (a key's new value is found by its path, never by a second scan), so a write reads about four times
-- its members. Kept 25 months, and 30 days after its app's deletion; a delete before either is refused by the
-- database's own clock, whoever asks (the monthly retention job purges it beside `app_usage_days`:
-- AdminRpc.purgeUsageDays).
--
-- An API from before this build neither reads nor writes the table, so it runs unchanged on top of this file. Nothing
-- else changes.
--
-- Order: after 0056. Added later and out of order (0059 and 0060 came first), and needs nothing from the others; the API's
-- `deploy` does not require this file's name. Applied
-- by a person on a deployed env, with `ledger-check`'s snapshot before and comparison after; `deploy:prepare` lists it.
-- Running it twice fails on the CREATE TABLE ("already exists"), which `d1_migrations` prevents.
CREATE TABLE app_activity_days (
  app_id         TEXT NOT NULL CHECK (app_id GLOB 'app_*' AND length(app_id) <= 80),
  -- The API's UTC day when the report arrived (`YYYY-MM-DD`, a real date), or its month (`YYYY-MM`).
  period         TEXT NOT NULL CHECK ((length(period) = 10 AND date(period) IS period) OR (length(period) = 7 AND date(period || '-01') IS period || '-01')),
  org_id         TEXT NOT NULL CHECK (org_id GLOB 'org_*' AND length(org_id) <= 64),
  approvals_json TEXT NOT NULL CHECK (typeof(approvals_json) = 'text' AND length(approvals_json) <= 4096
                                      AND approvals_json NOT GLOB '*[^]a-z0-9_:{},"[]*'
                                      AND json_valid(approvals_json) AND json_type(approvals_json) = 'object'),
  PRIMARY KEY (app_id, period)
);
-- The retention job's read by period (25 months); by app (30 days after a deletion) is the primary key.
CREATE INDEX app_activity_days_period ON app_activity_days (period);

-- The members, read once: 1 to 32, no key twice, each `<chain>:<kind>` of the form and four integer counts 0 to 10^12
-- (one above 0).
CREATE TRIGGER app_activity_days_shape BEFORE INSERT ON app_activity_days
  WHEN (SELECT count(*) NOT BETWEEN 1 AND 32 OR count(DISTINCT m.k) <> count(*) OR max(m.bad) FROM (
          SELECT j.key AS k,
                 (j.type IS NOT 'array' OR json_array_length(j.value) IS NOT 4
                  OR substr(j.key, 1, instr(j.key, ':') - 1) NOT IN ('stellar', 'evm', 'near', 'solana', 'sui')
                  OR NOT (length(substr(j.key, instr(j.key, ':') + 1)) BETWEEN 1 AND 32 AND substr(j.key, instr(j.key, ':') + 1) GLOB '[a-z]*'
                          AND substr(j.key, instr(j.key, ':') + 1) NOT GLOB '*[^a-z0-9_]*')
                  OR json_type(j.value, '$[0]') IS NOT 'integer' OR json_type(j.value, '$[1]') IS NOT 'integer'
                  OR json_type(j.value, '$[2]') IS NOT 'integer' OR json_type(j.value, '$[3]') IS NOT 'integer'
                  OR max(json_extract(j.value, '$[0]'), json_extract(j.value, '$[1]'), json_extract(j.value, '$[2]'), json_extract(j.value, '$[3]')) NOT BETWEEN 1 AND 1000000000000) AS bad
            FROM json_each(NEW.approvals_json) j) m)
BEGIN
  SELECT RAISE(ABORT, 'app_activity_days: approvals out of shape');
END;

CREATE TRIGGER app_activity_days_shape_update BEFORE UPDATE OF approvals_json ON app_activity_days
  WHEN (SELECT count(*) NOT BETWEEN 1 AND 32 OR count(DISTINCT m.k) <> count(*) OR max(m.bad) FROM (
          SELECT j.key AS k,
                 (j.type IS NOT 'array' OR json_array_length(j.value) IS NOT 4
                  OR substr(j.key, 1, instr(j.key, ':') - 1) NOT IN ('stellar', 'evm', 'near', 'solana', 'sui')
                  OR NOT (length(substr(j.key, instr(j.key, ':') + 1)) BETWEEN 1 AND 32 AND substr(j.key, instr(j.key, ':') + 1) GLOB '[a-z]*'
                          AND substr(j.key, instr(j.key, ':') + 1) NOT GLOB '*[^a-z0-9_]*')
                  OR json_type(j.value, '$[0]') IS NOT 'integer' OR json_type(j.value, '$[1]') IS NOT 'integer'
                  OR json_type(j.value, '$[2]') IS NOT 'integer' OR json_type(j.value, '$[3]') IS NOT 'integer'
                  OR max(json_extract(j.value, '$[0]'), json_extract(j.value, '$[1]'), json_extract(j.value, '$[2]'), json_extract(j.value, '$[3]')) NOT BETWEEN 1 AND 1000000000000) AS bad
            FROM json_each(NEW.approvals_json) j) m)
BEGIN
  SELECT RAISE(ABORT, 'app_activity_days: approvals out of shape');
END;

-- Every member of the old object is in the new one, none of its four counts lower (the new value found by its path).
CREATE TRIGGER app_activity_days_only_grows BEFORE UPDATE OF approvals_json ON app_activity_days
  WHEN EXISTS (SELECT 1 FROM json_each(OLD.approvals_json) o
                WHERE json_type(NEW.approvals_json, '$."' || o.key || '"') IS NOT 'array'
                   OR json_extract(NEW.approvals_json, '$."' || o.key || '"[0]') < json_extract(o.value, '$[0]')
                   OR json_extract(NEW.approvals_json, '$."' || o.key || '"[1]') < json_extract(o.value, '$[1]')
                   OR json_extract(NEW.approvals_json, '$."' || o.key || '"[2]') < json_extract(o.value, '$[2]')
                   OR json_extract(NEW.approvals_json, '$."' || o.key || '"[3]') < json_extract(o.value, '$[3]'))
BEGIN
  SELECT RAISE(ABORT, 'app_activity_days: a count only grows');
END;

-- INSERT OR REPLACE / REPLACE INTO (as migrations 0026, 0027 and 0030 guard theirs): an insert onto a row that exists
-- must hold its org and every one of its counts, so a replace can only do what an update may. The API's upsert
-- passes (its insert is the merged row); a plain insert onto an existing row then fails on the primary key.
CREATE TRIGGER app_activity_days_no_replace BEFORE INSERT ON app_activity_days
  WHEN EXISTS (SELECT 1 FROM app_activity_days x
                WHERE x.app_id = NEW.app_id AND x.period = NEW.period
                  AND (x.org_id IS NOT NEW.org_id
                       OR EXISTS (SELECT 1 FROM json_each(x.approvals_json) o
                                   WHERE json_type(NEW.approvals_json, '$."' || o.key || '"') IS NOT 'array'
                                      OR json_extract(NEW.approvals_json, '$."' || o.key || '"[0]') < json_extract(o.value, '$[0]')
                                      OR json_extract(NEW.approvals_json, '$."' || o.key || '"[1]') < json_extract(o.value, '$[1]')
                                      OR json_extract(NEW.approvals_json, '$."' || o.key || '"[2]') < json_extract(o.value, '$[2]')
                                      OR json_extract(NEW.approvals_json, '$."' || o.key || '"[3]') < json_extract(o.value, '$[3]'))))
BEGIN
  SELECT RAISE(ABORT, 'app_activity_days: a row is only added to, never replaced');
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
