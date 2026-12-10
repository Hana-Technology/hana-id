### D325. The NEAR/USD rate: CoinGecko's daily history, ten days back, never replaced; the audited override
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09, after reading the review's note · Built: `apps/admin/src/rates.ts`,
  `report-routes.ts` (`PUT /api/rates/:day`), `0006_reports.sql` (`usage.override_rate`, `usage.rate_overrides`) ·
  Source: spec "Crons", D93 Q17
- Decision:
  - Source `coingecko`: `/api/v3/coins/near/history?date=DD-MM-YYYY`, whose price is the 00:00 UTC snapshot of the
    date, so **a day's rate is its opening price**. The daily run fetches each of the last 10 UTC days (today included)
    without a rate, oldest first, one call each; a fetched rate never replaces an existing one; a price outside
    (0, 1 000 000] USD is refused. An optional `COINGECKO_API_KEY` secret is sent as `x-cg-demo-api-key`.
  - The override (`PUT /api/rates/:day {usd, reason}`, staff): `usage.override_rate` sets the rate with `source =
    'manual'` and the staff email as `entered_by`, and appends a `usage.rate_overrides` row (previous rate and source,
    who, why) in the same transaction; the table refuses UPDATE, DELETE and TRUNCATE. A reason of 10–500 characters is
    required; a future day is refused; a month with a statement is refused (the 0001 trigger). The console's
    `audit_log` also gets a `rate.overridden` row (D327).
- Why: the spec's audited override has to survive a rate being replaced twice; a row per change in Neon, written by the
  only path that can change a rate, is that audit.
- To confirm: the source is named in the service contract (D93); the history endpoint's rate limits on the free key.

