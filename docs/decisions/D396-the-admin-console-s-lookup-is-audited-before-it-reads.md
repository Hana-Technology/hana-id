### D396. The admin console's lookup is audited before it reads anything, in the console's `audit_log`, never in a partner's view
- Date 2026-11-05 · Status: decided while building C15 (confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code)) · Built: `apps/admin/src/support.ts`;
  `StaffRpc.recordStaffAction` action `support.lookup` (console-core `staff.ts`, `apps/console/src/audit.ts`,
  `staff-rpc.ts`); `apps/admin/src/feed.ts` · Source: D327, D275 ("audit before data"), spec "Retention" (audit 5 years)
- Decision: `POST /api/support/lookup` requires a `ticket` (1–64 printable characters, no `@`: it is stored) and first
  appends the `audit_log` row through `StaffRpc.recordStaffAction`: the staff Access identity, `target` = the query as
  given (a Support ID, User ID or internal id; never an address or a sub), `details {by, ticket, requestIds, days}`
  (`requestIds` a count). The row has no org (a lookup is about an end user, not an org's act): the console refuses
  one with an `orgId`, so no partner's audit view or feed group can show it, and the feed never emails it. A failed
  or refused audit write answers 503 / 500 and nothing is read. The email join the screen adds after C8b goes through
  `DirectoryRpc`, which writes its own audit row in the issuer (`support_lookup`, D275).
- Why: a lookup reads a person's activity; it gets a durable row naming who looked and why, as directory reads do.
  `AdminRpc`'s other staff reads are logged only (`rpc` lines), which isn't enough for this one.
- Rejected: a hot-DB audit table (a new store for one action); logging only.
- Amended 2026-11-05 by D399: the ticket is console-core `SUPPORT_TICKET_RE` (1–64 letters, digits or `._#:-`), the
  issuer's rule, since the email join hands the same ticket to `DirectoryRpc.get` (recorded there as `support_lookup`).
- Amended 2026-11-05 by D410: `details` add `requestIdList`, the request IDs themselves (≤ 20, request-ID form; the one
  list a staff detail may hold), beside the count; the Users screen's `POST /api/users/find` is audited the same way
  first, as org-less `users.find` (`{by, ticket}`).


Superseded by: `packages/console-core/src/support.ts` `supportTicket`: console-core `SUPPORT_TICKET_RE`, 1–64 letters, digits or `._#:-`: the issuer's rule, the same ticket in both audits (D399) (was: The lookup's ticket: 1–64 printable ASCII characters, no `@`, no leading or trailing space (D396))
