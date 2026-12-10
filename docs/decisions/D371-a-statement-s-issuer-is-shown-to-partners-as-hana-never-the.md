### D371. A statement's issuer is shown to partners as `hana`, never the staff address
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/console/src/reports.ts` (`listItem`),
  `test/reports.test.ts` · Source: D296 ("an actor … that isn't a `usr_…` id is `hana`")
- Decision: C12's console backend passed `issuedBy` (the staff member's address the admin Worker records) through to
  the statement list and the on-screen statement. Statements are only issued by staff, so the console's answers now say
  `issuedBy: "hana"`, and the SPA shows "by Hana" without reading the field. Neon's `usage.statements.issued_by` and the
  admin console keep the address.
- Why: D296's rule for every partner view; a partner had no need for it.
- Rejected: dropping the field (StatementMeta's shape is the spec's).

