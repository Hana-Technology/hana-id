### D763. Migration 0019 before the API (a rule); the vault waits 30 minutes after `near: false` before an unlock resends
- Date 2026-11-11 · Status: from the branch's security review (L3), decided while fixing, confirmed by the user 2026-11-12 · Amends D756 · Built: `packages/web/src/vault/record.ts` (`near-deferred`, `NEAR_RECORD_DEFER_MS`, `NEAR_RECORD_CONFLICT_DEFER_MS`), `wallet-record.ts` (`nearRefusedIn`), `vault.ts`, `docs/operations.md`; tests in `packages/web/test/vault/near.test.ts`
- Cause: without 0019 every NEAR record is refused, and the unlock backfill (D756) resent it at every page load of every SDK 0.4.0 session.
- Decision: operations makes "0019 before the API" a rule (an API ahead of it still works). The vault keeps, beside the record, `near-deferred` with `untilMs` when the API answers `near: false`: no unlock resends before then, 30 minutes for `no_migration_0019` or `internal`, 24 hours for `near_account_taken` or `near_account_mismatch` (only a new login changes those). A login always sends the record, as before. The entry holds the session public key and a time, nothing else, and is deleted with the record.
- Address impact: none.

