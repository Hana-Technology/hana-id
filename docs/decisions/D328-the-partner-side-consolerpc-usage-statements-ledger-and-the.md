### D328. The partner side: `ConsoleRpc.usage` / `statements` / `ledger`, and the console's backend for C10
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/api/src/usage/reports.ts`,
  `src/rpc/console.ts`, `apps/console/src/reports.ts` · Source: spec "RPC interfaces", "Console BFF routes", "Reports"
- Decision:
  - The three methods call the owner's functions over the writer's `USAGE_DB` and issue no hot-DB statement, so they
    carry no hot-DB cost. Per member: 60 a minute and 1 200 an hour (`RateLimiter`, `console-report:<user id>`); never
    `org_legacy`; the 400-day and 100-app limits are refused by the input schema before Neon (the function refuses them
    again). No `USAGE_DB` or a Neon failure is `internal`.
  - `statements` returns `StatementMeta` plus the stored totals and the file keys (server-side reads only; the console
    lists statements without them). `ledger` pages 1 000 rows, keyset `<request_id>,<at ms>`, and answers its `asOf` (now
    when not given) so every page of one CSV has the same bound.
  - The console's handlers (usage, statement list, on-screen statement, statement files, ledger CSV) are built and
    tested but not routed: C9/C10's session routes call them for a member of the org, as C11's logo routes. A statement
    file is read with `STATEMENTS.get` only, under the org's prefix, and served only when it matches its hash. The ledger
    CSV streams pages; a page failing after the first ends the file with an `# incomplete` line (at most 200 pages).

