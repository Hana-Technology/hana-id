-- Usage ledger, the per-app usage report for a network's platform key (D1132, phase 1): `usage.platform_report`, the
-- figures the API's hourly roll-up copies into the hot DB's `app_usage_days` (apps/api/src/usage/rollup.ts), so that a
-- platform read never wakes Neon. It is narrow by construction: per (period, app) it returns only counts (sign-ins,
-- wallet opens, unlocks, sign-outs, new and active users, identity tokens, refused and failed requests, failures by
-- code). No uid, gas, NEAR, USD, rate, latency, transaction or request id can come out of it: they are not among its
-- columns. Its figures are `usage.org_report`'s for the same columns (apps/api/test-usage/platform-report.test.ts holds
-- them equal); billing stays on the monthly statement (D31, D1132 item 2).
--
--   usage.platform_report(org, from_day, to_day, by, app_ids)    writer (the roll-up), admin (`admin <env> usage:rollup`)
--
-- `app_ids` is required (1 to 100 apps): the roll-up names the platform-made apps of the org it asks for, and an app of
-- another org in the list gives no row (every source is filtered by `org_id` first; `app_users` has no org, so a new
-- user counts only for an app with events of the org in the range, as in `org_report`). `from_day` and `to_day` are
-- inclusive UTC days, at most 400 days apart; `by` is `day` or `month`. A period with no activity has no row.
--
-- No table, no row and no grant on a table changes. No user data leaves the ledger: the uid stays in Neon.
--
-- There is no down file. To go back: `DROP FUNCTION usage.platform_report(text, date, date, text, text[])` after
-- deploying an API without the roll-up. Apply it BEFORE the API that has the roll-up: until then the roll-up's call is
-- refused (`usage_rollup_failed`, `pg_42883`) and changes nothing.
--
-- Applied by the Tech Lead with scripts/usage-migrate.ts (never from a Worker).

CREATE FUNCTION usage.platform_report(p_org text, from_day date, to_day date, p_by text, app_ids text[])
RETURNS TABLE (period text, app_id text,
               sign_ins bigint, wallet_opens bigint, unlocks bigint, sign_outs bigint,
               new_users bigint, active_users bigint, identity_tokens bigint,
               rejected bigint, errors bigint, failures jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = usage, pg_temp SET timezone = 'UTC' AS $$
DECLARE
  from_ts timestamptz;
  to_ts   timestamptz;
  fmt     text;
BEGIN
  IF p_org IS NULL OR length(p_org) NOT BETWEEN 1 AND 64 THEN RAISE EXCEPTION 'platform_report: org' USING ERRCODE = '22023'; END IF;
  IF from_day IS NULL OR to_day IS NULL OR to_day < from_day OR to_day - from_day >= 400 THEN
    RAISE EXCEPTION 'platform_report: a range of 1 to 400 days' USING ERRCODE = '22023';
  END IF;
  IF p_by IS NULL OR p_by NOT IN ('day', 'month') THEN RAISE EXCEPTION 'platform_report: by is day or month' USING ERRCODE = '22023'; END IF;
  IF app_ids IS NULL OR cardinality(app_ids) NOT BETWEEN 1 AND 100 OR array_position(app_ids, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'platform_report: 1 to 100 apps' USING ERRCODE = '22023';
  END IF;
  from_ts := from_day::timestamp AT TIME ZONE 'UTC';
  to_ts := (to_day + 1)::timestamp AT TIME ZONE 'UTC';
  fmt := CASE p_by WHEN 'day' THEN 'YYYY-MM-DD' ELSE 'YYYY-MM' END;

  RETURN QUERY
  WITH ev AS (
    SELECT e.app_id, e.endpoint, e.outcome, e.code, e.uid, to_char(date_trunc(p_by, e.at AT TIME ZONE 'UTC'), fmt) AS p
      FROM usage.events e
     WHERE e.org_id = p_org AND e.at >= from_ts AND e.at < to_ts AND e.app_id = ANY (app_ids)
  ),
  agg AS (
    SELECT ev.p, ev.app_id,
           count(*) FILTER (WHERE ev.endpoint IN ('login', 'session') AND ev.outcome = 'ok') AS sign_ins,
           count(*) FILTER (WHERE ev.endpoint = 'derive' AND ev.outcome = 'ok') AS wallet_opens,
           count(*) FILTER (WHERE ev.endpoint = 'unlock' AND ev.outcome = 'ok') AS unlocks,
           count(*) FILTER (WHERE ev.endpoint = 'revoke' AND ev.outcome = 'ok') AS sign_outs,
           count(DISTINCT ev.uid) AS active_users,
           count(*) FILTER (WHERE ev.outcome = 'rejected') AS rejected,
           count(*) FILTER (WHERE ev.outcome = 'error') AS errors
      FROM ev GROUP BY 1, 2
  ),
  fail AS (
    SELECT f.p, f.app_id, jsonb_object_agg(f.code, f.n ORDER BY f.code) AS failures
      FROM (SELECT ev.p, ev.app_id, ev.code, count(*) AS n FROM ev WHERE ev.outcome <> 'ok' GROUP BY 1, 2, 3) f
     GROUP BY 1, 2
  ),
  idt AS (
    SELECT to_char(date_trunc(p_by, t.day::timestamp), fmt) AS p, t.app_id, sum(t.tokens)::bigint AS tokens
      FROM usage.identity_tokens t
     WHERE t.org_id = p_org AND t.day >= from_day AND t.day <= to_day AND t.app_id = ANY (app_ids)
     GROUP BY 1, 2
  ),
  nu AS (
    SELECT to_char(date_trunc(p_by, u.first_seen::timestamp), fmt) AS p, u.app_id, count(*) AS n
      FROM usage.app_users u
     WHERE u.first_seen >= from_day AND u.first_seen <= to_day AND u.app_id IN (SELECT DISTINCT ev.app_id FROM ev)
     GROUP BY 1, 2
  ),
  keys AS (
    SELECT agg.p, agg.app_id FROM agg
    UNION
    SELECT idt.p, idt.app_id FROM idt
  )
  SELECT k.p, k.app_id,
         COALESCE(a.sign_ins, 0), COALESCE(a.wallet_opens, 0), COALESCE(a.unlocks, 0), COALESCE(a.sign_outs, 0),
         COALESCE(nu.n, 0), COALESCE(a.active_users, 0), COALESCE(idt.tokens, 0),
         COALESCE(a.rejected, 0), COALESCE(a.errors, 0), COALESCE(fail.failures, '{}'::jsonb)
    FROM keys k
    LEFT JOIN agg a ON a.p = k.p AND a.app_id = k.app_id
    LEFT JOIN fail ON fail.p = k.p AND fail.app_id = k.app_id
    LEFT JOIN idt ON idt.p = k.p AND idt.app_id = k.app_id
    LEFT JOIN nu ON nu.p = k.p AND nu.app_id = k.app_id
   ORDER BY k.app_id, k.p;
END
$$;

REVOKE EXECUTE ON FUNCTION usage.platform_report(text, date, date, text, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION usage.platform_report(text, date, date, text, text[]) TO usage_writer, usage_admin;
