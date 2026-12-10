### D233. Share revocation by the root path's key indexes; email usage in its own table; the issuer finds apps by the gate's model
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); built (`apps/api/src/links.ts` `revokeAccountShares`, `email-usage.ts`,
  migration 0010; `apps/email-issuer/src/apps.ts`) · Source: spec "Unlink and cancel" ("revokes every vault share of
  the account's path in that scope (`vault_shares.path_hash`)"), "API changes" ("Usage counts email logins and links
  per app"); D206, D225
- Decision:
  - **Shares**: `vault_shares.path_hash` is the hash of a full path, which names its `key_index`, so the API revokes
    every live share whose hash is that of the account root's path at `key_index` 0..63, in every app of the scope (one
    statement). The SDK uses `key_index` 0; a share at a higher index ends at its own absolute limit (≤ 12 h by
    default), as a share does after a direct contract call that skips the API. A failed revocation is logged
    (`link_shares_revoke_failed`), never fails the answer (the change is already on chain).
  - **Usage**, on batch C4's model for counts (D223, amended at the merge of C4 into this branch): every
    `/v1/login` and `/v1/sessions` request is already one usage event of its endpoint in the Neon ledger (an email
    login included); what the spec adds, how many were email logins and how many made a link, is counted in the hot DB
    (`email_usage (app_id, day, email_sessions, links)`, migration 0010, as `identity_usage`, D172) and copied by the
    hourly cron to the ledger's `usage.email_counts` through `usage.record_email_counts` (migrations-usage 0004, the
    writer's fourth function; the larger count per column kept, the last 7 days each run; `src/usage/email-sync.ts`).
    An email session is counted at a successful `/v1/login` or `/v1/sessions` with an email token; a link at a
    successful linked login or `/v1/link` (as the contract's counter counts links, D200; cancels and unlinks aren't
    links). Chosen over new ledger event fields or endpoint values: those change the CHECK of the partitioned events
    table and every event's shape, the reason D223 gave for the identity counts. Not covered yet: the link relays
    (`/v1/link*`) are not usage events (their relayed gas isn't in the ledger); adding them needs ledger endpoint values,
    left for the reporting batch (C12).
  - **The issuer's app lookup** (D206's obligation, D225's "still owed"): the key is an `app_keys` row not revoked or
    still in its rotation grace (`revoked_at` NULL or in the future), the app not deleted (`deleted_at IS NULL`), and
    active only with `suspended_by = 0` and `status = 'active'`, exactly the API gate's rule. `apps.publishable_key`
    is no longer read anywhere; the source check (`apps/api/scripts/test/hot-db-reads.test.ts`) has no allowlist left.
    A key in its grace now works for email logins too (D225's noted cost is gone).
- Rejected: a new `vault_shares` column naming the account root (a hot-DB schema change, batch C's); counting email
  logins in the legacy `usage` table (C4b drops it).

