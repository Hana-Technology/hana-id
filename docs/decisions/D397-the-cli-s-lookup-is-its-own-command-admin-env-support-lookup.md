### D397. The CLI's lookup is its own command, `admin <env> support:lookup`, not more sections of `user:find --user`
- Date 2026-11-05 · Status: decided while building C15 (confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code)) · Built: `scripts/lib/admin-support.ts`,
  `scripts/admin.ts`; `scripts/test/admin-support.test.ts` · Source: D316, D361
- Decision: `corepack pnpm --filter @hana-id/scripts admin <env> support:lookup <HANA-XXXX-XXXX | u1_… | hu_… | ->
  [--request-id <id>]… [--days 30] [--json] [--remote]`: the same answer as the admin route, read like `user:find`
  (the API's D1 privately, the issuer's D1 for the addresses, the ledger as `usage_admin` from
  `.secrets/<env>/neon-usage-admin.url`, as `uid-erase` connects; "ledger unavailable" without it). Printed to the
  terminal only. Not audited: like `user:find`, it is the operator's path with wrangler and Neon credentials of their
  own, which already read everything; the admin console's path is the audited one (D396).
- Why: `user:find` answers "who is this"; the lookup answers "what happened to them", needs the ledger and request
  IDs, and its output is a different report. Adding them to `user:find --user` would give every user search a Neon
  connection.
- Rejected: extending `user:find --user`.

