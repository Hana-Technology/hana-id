### D433. `user_events`: 24 months, no longer than the scope's directory, and erased with the user by internal id and address
- Date 2026-11-06 · Status: decided while building, confirmed by the user 2026-11-09 (the 24 months goes to the accountant with D90's
  periods, `docs/mainnet-readiness.md` 9.3) · Built on `feat/user-events-retention`: console-core
  `USER_EVENTS_KEEP_MONTHS`, `purgeUserEventsInput`; `apps/api/src/changes/retention.ts` `purgeUserEvents`,
  `AdminRpc.purgeUserEvents`; `apps/admin/src/retention.ts` (the `user_events` step), `public/app.js`;
  `scripts/lib/uid-erase.ts`; tests `apps/api/test/rpc-retention.test.ts`, `apps/api/test/mainnet-demo.test.ts`,
  `apps/admin/test-ops/retention.test.ts`, `budget.test.ts`, `apps/admin/test/retention.test.ts`,
  `apps/admin/test-spa/{support,ux}.test.ts`, `scripts/test/uid-erase.test.ts`, `packages/console-core/test/retention.test.ts`
  · Source: readiness 7.17, D90, D360, D361, D363, D366, D430
- Decision:
  - **24 months from the event** (`at`), then deleted. A `key_exported` row names the account's internal id and a
    `mainnet_signature` row the wallet address too: per-user records for support ("was my key exported?", "what did my
    demo wallet sign?"), the same kind of personal data as a raw usage event with its uid, which D90 keeps 24 months.
    Not 5 years: D90's audit period is for what staff, partners and Hana's systems did (`audit_log`, `app_changes`),
    kept for the ATO, while these rows are what happened to one user's key and bill nothing (export is free, the
    mainnet demo is staff only and unbilled), so APP 11 asks for them to go once no longer needed; a dispute over an
    export or a demo signature comes well inside 24 months. Deleted, not de-identified: a row without its user or
    address has no use, and the schema requires both.
  - **No longer than the scope's wallet directory** (D363): whatever their age, the rows of a scope with an app deleted
    30 days ago or more and none live or deleted since go with its directory. The staff views reach them only through a
    directory user, so they'd be orphans. An app deleted from a scope that still has a live app keeps its rows (the
    users are still the directory's).
  - **In the monthly job**: `AdminRpc.purgeUserEvents({before, deletedBefore, limit})`, a `system` actor only, each
    cutoff clamped in SQL (`unixepoch('now', '-24 months')`; `now − 30 days`), up to `limit` of each rule per call, in
    batches of 500 while a page is full, after the directory step; one call of the run's 12. An env whose D1 lacks 0013
    answers zeros (nothing to purge), so the job doesn't fail every month until the migration is applied.
  - **In an erasure** (`uid-erase`, D361): the user's rows by the account's internal ids in the scope, and every row
    carrying one of their wallet addresses in any scope (the directory's wallets and the addresses of their own events):
    an address is derived per scope and user, so another row carrying it came from the same key (exported or reused)
    and is this person's data too. Counted in the plan (addresses never printed), deleted first in the wallet
    directory's request (the addresses come from the wallets), re-counted to zero, recorded as `userEvents` in
    `ops.erasures`. A D1 without 0013 is skipped and said so. An erasure made before this left the rows: run it again
    (the user's own rows go by internal id; another user's row carrying only an address from the deleted wallets ages
    out in 24 months).
  - **The staff views** read `user_events` at query time, so a purged row just disappears; the Users detail and the
    Support ID lookup say the 24 months, and an empty list reads "in the last 24 months", not "never".
  - Nothing here touches derivation (D366): no address-freeze call-out.
- Why: the table holds personal data Hana must be able to delete on request and must not keep longer than needed.
- Rejected: 5 years as the audit logs (these aren't records of Hana's or a partner's actions); keeping them while the
  user exists (a user active for years would accumulate every export forever); erasing by internal id only (a
  signature row of a reused key elsewhere would keep the address); a migration for an `at` index (the table is small:
  key exports are rare and the demo staff only; the oldest rows come first in `id` order, so a batch stops early).

Amends: D430
