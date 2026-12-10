### D326. Issuing a statement: refusals, keys, the commit point, the notice, the files served only by hash
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/admin/src/statements.ts`,
  `statement.ts`, `statement-pdf.ts`, `alerts.ts` (`runStatementNotices`), `report-routes.ts`,
  `apps/console/src/reports.ts` · Source: spec "Monthly statements", D92
- Decision:
  - Refused (`409 conflict`, with the reason) before the 3rd of the next month 00:00 UTC, while a relayed event of the
    month has no settlement row, while a day of the month has no rate, and when the month was issued.
  - `as_of` = now. The rows are `usage.org_report` per day (the CSV's day rows) and per month (the totals: MAU and
    percentiles exact over the month), both at that `as_of`. Keys `statements/<org>/<YYYY-MM>/<as_of ISO>.{csv,pdf}`,
    uploaded with R2's `sha256` check before the `usage.statements` insert, the commit point; a failure before it
    leaves locked orphan files that nothing points at.
  - `totals` (console-core `statementTotals`) holds the per-app and per-scope totals as formatted decimals, the org's
    sums, and the billed and not-billed lines; console-core `statementView` renders the on-screen statement from it and
    the PDF prints the same view (A4 landscape, Helvetica; text outside WinAnsi shown as `?`; no producer, dates = the
    `as_of`), so the three views carry one set of numbers and the CSV's sha256.
  - The notice ("the feed emails the security contacts and `billing_email`"): the 15-minute run emails each statement
    without an `ops.statement_notices` row to the org's security contacts, its billing email and the alias, and
    writes the row once every send was accepted (at least once).
  - Downloads (admin, and the console's backend for C10) read the file and serve it only when its sha256 equals the
    one frozen in Neon, with `x-hana-sha256`; a mismatch is a 500 and an error line (tamper evidence at read time).
- Why: Neon's row is the only commit point the spec gives; the hash check costs one digest per download.

