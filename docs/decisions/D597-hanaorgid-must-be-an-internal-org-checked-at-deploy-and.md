### D597. `hanaOrgId` must be an internal org, checked at deploy and again when a statement is built (review M4)
- Date 2026-11-10 · Status: confirmed by the user 2026-11-10 · Built on `feat/hana-home-h11` (`scripts/lib/deploy-check.ts`, `apps/admin/src/statement.ts` `StatementRefused`, `statements.ts`) · Extends D589
- Found by the review: the id was checked by shape only, so a partner's org id there would have put every Home derive Hana pays for on that partner.
- Decision: `deploy-check <env> --d1` reads the org's `kind` from the console's D1 and fails unless the org exists and is `internal`; on a production network a manifest without `hanaOrgId` fails too. Independently, a statement refuses a Home line whose scope isn't one of the statement's org's own apps' scopes, unless the org is internal: nothing is written and staff are told which scope.
- Why both: the deploy check catches the mistake before an event is written; the statement check is the one that can't be skipped.

