### D392. Issuer migration 0003: the audit rebuilt with every row, the ticket optional on a search only, `support_lookup` now
- Date 2026-11-05 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/email-issuer/migrations/
  0003_directory_audit.sql`; `scripts/test/directory-rpc-source.test.ts` · Source: spec "Data path" (0003), the user's
  ticket rule (2026-11-05)
- Decision: `email_admin_audit` is rebuilt (create, copy with ids, drop, rename; the AUTOINCREMENT sequence moves with
  it) with the actions `client_proof`, `unlock`, `unsuppress`, `revoke_tickets`, `user_search`, `user_view` and
  `support_lookup` (the spec's; C15 as built audits its lookup in the console's `audit_log` instead, D396, so it is
  unused for now and costs nothing), `ticket` 1–64 characters and required except on `user_search`,
  `detail` JSON (`json_valid`) or null, and indexes on `(staff, id)` and `at_ms`. `user_email_apps` gets **no `uid`
  column**: the build plan's C8b line predates D346, which dropped it. The remote apply is the user's (docs/
  operations.md "Users screen (C8b)").
- Why: one rebuild for every action batch C plans; the `at_ms` index serves C13's `retention:issuer` purge.
- Amended 2026-11-05 by D399: `support_lookup` is used now, for the Support ID lookup's email join (`DirectoryRpc.get`
  with `purpose: 'support_lookup'`); the lookup's own audit stays in the console's `audit_log`.
- Amended 2026-11-05 by D410: the ticket is optional only on a browsing search; one naming an identity (a `sub`, a full
  address) needs it (console-core `directorySearchInput`). The column's CHECK is unchanged.


Superseded by: security review 2026-11-05: A search by `sub` or a full address needs the ticket; `find` ticketed and audited first (`users.find`); the detail at `/users/open` from memory (D410) (was: D392: the directory search's ticket optional on every search; D391: `POST /api/users/find` unticketed, unaudited; the SPA's detail at `/users/<provider>/<sub>`)
Superseded by: `apps/email-issuer/src/directory-rpc.ts` `get`: `get` takes `purpose`; the Support ID lookup's email join is audited `support_lookup` with the lookup's request id (D399) (was: The issuer's `support_lookup` audit action unused; every `DirectoryRpc.get` audited `user_view` (D392))
