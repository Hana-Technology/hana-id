### D282. The watcher: round-robin scopes, a silent baseline, retries until sent
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/admin/src/watcher.ts`, `near.ts`;
  `apps/api/src/rpc/admin.ts` (`listApps`, `getApp` take `system`) · Source: spec §On-chain owner actions (watcher)
- Decision:
  - Each run reads up to 15 scopes of `AdminRpc.listScopes` after `watch.scope_cursor` (wrapping to the start), one
    uncached `get_scope` each, and emails the alias and the org's contacts.
  - A pending change is written to `ops.scope_watch` when first seen and gets `notified_at` only once every send was
    accepted; until then each run tries again. SetOwners lists the new owners with the added ones marked and calls out
    an added `Owner::Oidc`; AddClient names the client; SetAllowShared lists the scope's active origins (read with
    `AdminRpc.listApps` and `getApp`, which now also take the cron's `system` actor: reads only).
  - The owners, clients and `allow_shared` diff against `ops.scope_snapshot` is emailed once; the snapshot is replaced
    only after that email was accepted. Order of owners or clients is not a change. **A scope seen for the first time
    is stored as the baseline without an email.**
  - A scope `get_scope` can't read (NEAR down) is skipped this round and logged; one the contract doesn't have is
    logged `not_on_chain`.
- Why: the first state is what Hana registered (`scope:register`), so a "now watching" email for each would be noise;
  round-robin keeps each run within the budget.
- Trade-off: a change made between a scope's registration and the watcher's first read of it is in the baseline
  unannounced. Registration and the first read are minutes apart and the registration itself is a staff action.

