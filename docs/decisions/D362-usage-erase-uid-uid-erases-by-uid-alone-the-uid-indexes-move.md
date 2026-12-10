### D362. `usage.erase_uid(uid)` erases by uid alone; the uid indexes move from C15 into 0007
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/api/migrations-usage/0007_retention.sql`;
  `apps/api/test-usage/retention.test.ts` · Source: spec "Usage ledger" functions (`usage.erase_uid(app_ids text[],
  uid bytea)`), build plan C15 (`events (uid, at) WHERE uid IS NOT NULL`, `app_users (uid)`)
- Decision: `erase_uid` takes the uid only and deletes its `app_users` rows and NULLs it on every event, **in any app**.
  A uid is an HMAC over the scope and one identity (D96), so every row carrying it is that user's: the spec's `app_ids`
  filter could only miss rows (an app deleted, or moved to another scope, that the script didn't list). The rows stay
  (billing and counts unchanged). 0007 also adds `events (uid, at) WHERE uid IS NOT NULL` (strip_uids' and erase_uid's
  reads, and C15's lookup), `app_users (uid)` and `app_users (last_seen)`; C15 needs neither index any more.
- Why: exact by construction and cheaper; the indexes are needed now.
- Rejected: the spec's signature (a correctness dependency on the caller's app list for no benefit).

