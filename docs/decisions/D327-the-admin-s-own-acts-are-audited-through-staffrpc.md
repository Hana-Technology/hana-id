### D327. The admin's own acts are audited through `StaffRpc.recordStaffAction`
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/console/src/staff-rpc.ts`, `audit.ts`,
  `packages/console-core/src/staff.ts` · Source: spec "Monthly statements" ("audited (`statement.issued`)"), "Audit"
- Decision: a Hana-only `StaffRpc.recordStaffAction({orgId?, action, target?, details})` appends the `audit_log` row of
  an act with no RPC write of its own: `statement.issued` (month, both hashes, `as_of`, lines), `ledger.exported`
  (month, `as_of`, rows, hash) and `rate.overridden` (day, micro-dollars, override id). Details are each action's
  allowlist (another key is `bad_request`); a repeat of (request id, action) is `already_applied`. The statement's row
  uses the request id `statement_<org>_<month>`, so a retry can't add a second one. The row follows the act's own commit
  (the statement insert, the override); a failure is logged (`audit_failed`) and answered (`auditRecorded: false`),
  never undoing the act; the act's own record (the statement row, the override row) stays.
- Why: one audit trail for staff acts, merged with `app_changes` in the audit view, without a second audit store in
  the admin Worker.

