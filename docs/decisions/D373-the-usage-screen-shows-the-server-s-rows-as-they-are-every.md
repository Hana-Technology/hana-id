### D373. The usage screen shows the server's rows as they are: every statement count, exact NEAR and USD, no totals added
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `web/src/pages/Usage.tsx`, `web/src/units.ts`
  · Source: spec "Reports", D324, D297
- Decision:
  - The form: from, to (UTC days, this UTC month by day by default), by day or month, and an app filter (the org's apps
    as checkboxes; none ticked = every app and the owner-action rows; ticking any leaves the owner actions out, D324,
    and the page says so). A start after the end isn't sent; the 400-day and 100-app limits are the server's and its
    refusal is shown.
  - The table has a column for each count the statement CSV has (logins, derives, revokes, unlocks, owner actions,
    link actions, identity tokens, active users, new users, failures by code), then Tgas with its relayed-then-rejected
    and error parts, NEAR and USD with their relayed-then-rejected parts, p50 / p95 latencies and unsettled events.
    "After the statement" (late events) is a column only when a row has one.
  - NEAR and USD are formatted from `burntYocto` and `usdMicros` with the SPA's own copy of console-core's
    `formatUnits` (the SPA imports only types from console-core, D297); a test checks the two agree. A period without
    a NEAR/USD rate shows "—", not 0.
  - The page adds nothing up: active users can't be summed, and the monthly statement is the billing total.
  - Aggregates only: no row has a user field, so no end user is named.
- Rejected: a totals row computed in the browser (it could disagree with the statement).

