### D369. The shapes the spec didn't fix: `deletedApps` pages, `strip_uids` batches, a read-only screen
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: console-core `retention.ts`,
  `apps/admin/src/retention-routes.ts`, `public/app.js` · Source: spec "RPC interfaces" (`deletedApps(c: Ctx & {before})
  : {appIds}`), "Usage ledger" (`strip_uids()`, "batches of 10 000"), "Admin BFF routes" (`GET /api/retention`)
- Decision:
  - `deletedApps({before, after?, limit?})` → `{appIds, next?, more}`: oldest deletion first, a `<deleted_at>:<app id>`
    cursor, ≤ 1000 a page (additive to the spec's `{appIds}`); the job keeps the cursor in `ops.state`. Each RPC's
    `limit` is 1–1000 (the job uses 500).
  - `usage.strip_uids(max_rows)` → `(events, app_users, more)`: the job calls it until `more` is false (≤ 20 calls a
    run of 10 000).
  - `GET /api/retention` is read only: the month's state and next run, the warning, the last 24 runs with rows per
    table and errors, what waits for a person, and the last 20 erasures. No "run now" button: the job is due by state,
    and a person who needs it sooner fixes the cause of a failure.
- Why: unbounded lists and single statements over a month of uids don't fit a Worker's limits.

