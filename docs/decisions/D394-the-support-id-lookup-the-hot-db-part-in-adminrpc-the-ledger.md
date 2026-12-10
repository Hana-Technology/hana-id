### D394. The Support ID lookup: the hot-DB part in `AdminRpc`, the ledger part read as `usage_admin` by the admin Worker and the CLI
- Date 2026-11-05 · Status: decided while building C15 (the design confirmed by the user as D276's 2026-11-05
  amendment; these details: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code)) · Built: console-core `support.ts`; `apps/api/src/directory/support.ts`,
  `AdminRpc.supportLookup` / `userShares`; `apps/admin/src/support.ts` (`POST /api/support/lookup`); tests
  `apps/api/test/support-lookup.test.ts`, `apps/admin/test/support.test.ts`, `apps/admin/test-ops/support.test.ts`,
  `packages/console-core/test/support.test.ts` · Source: D96, D144, D276, D346
- Decision:
  1. **Input**: a Support ID (any case, `HANA-` and dashes optional), a User ID (`u1_…`) or an internal id (`hu_…`).
     A wallet address or a sub goes through the user search first (`AdminRpc.findUsers`, `user:find`), whose answer
     carries the User ID: the lookup itself never starts from a Google account or an address.
  2. **`AdminRpc.supportLookup({query, days?})`** (staff only, read only): the directory's matches (`StaffUser`, at
     most 10 in full, newest first, `truncated` beyond), and for each the scope's apps, the vault shares that haven't
     expired (the account root's path at key index 0 and at each key index its wallets show; no share id, key or
     counter; a `live` flag) and the apps' `app_changes` over the window (30 days by default, 1–731; at most 50).
     **`AdminRpc.userShares({appId, path})`**: the planned per-path read, built as the spec gave it.
  3. **The ledger part** (`SUPPORT_ACTIVITY_SQL`, `SUPPORT_REQUESTS_SQL`, shared): each match's ok `login`,
     `session` and `derive` events by uid (the internal id's 16 bytes) over the window, newest first, at most 400; and
     for up to 20 request IDs every event whatever its outcome, each marked `byMatch` when it carries a match's uid
     (the uid itself is never selected). Read by the admin Worker over its `USAGE_DB` binding (`usage_admin`) and by
     the CLI over `.secrets/<env>/neon-usage-admin.url`. Without the binding or the file, or when Neon fails, the
     answer keeps the directory part and says `ledger: {available: false, reason: "ledger unavailable…"}`
     (sandbox-dev's usage capture is off today). No Neon migration: 0007 has `events (uid, at)` (D362) and the
     request ID leads the primary key.
- Why: the API's ledger role may only write (D73). Giving it a read of one user's activity by uid (a SECURITY DEFINER
  function for `usage_writer`) would put a per-user activity read in the Worker that faces the internet; the admin
  Worker already holds `usage_admin` behind Access, and the CLI the operator's own credentials.
- Rejected: the whole lookup in `AdminRpc` with a new writer-role function (above); a lookup by wallet or sub directly
  (one more way to probe the directory with a Google account); listing errors per user (D276 (d): uids on failures).


Amends: D276
