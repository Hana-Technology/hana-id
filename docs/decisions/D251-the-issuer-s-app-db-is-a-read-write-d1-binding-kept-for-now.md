### D251. The issuer's APP_DB is a read-write D1 binding: kept for now, held to reads by a source test
- Date 2026-11-02 · Status: retired by the user 2026-11-09 (replaced: Replaced by the API's read-only issuer RPC; the database binding and its source test are gone (D434)); **superseded by D434** (2026-11-06, branch `feat/issuer-readonly-rpc`: the read-only RPC built, `APP_DB` and its source test removed) · Source: the deploy review of batch 6 (M4)
- Decision: Cloudflare has no read-only D1 binding, so the issuer's `APP_DB` (the API's D1) could write the API's tables
  if its code did. For now its code is held to reads by a source test (`apps/email-issuer/scripts/test/app-db-read-only.test.ts`:
  every use goes through `src/apps.ts`, whose statements are SELECTs), the risk is in `docs/security.md`, and
  `docs/mainnet-readiness.md` has a row. Before mainnet the binding is replaced by a read-only RPC on the API (a
  service-binding entrypoint: an app lookup in, the row out), so a compromised issuer Worker can't change an app's
  origins, keys or settings.
- Why: the RPC is a new API entrypoint beside C5's `ConsoleRpc` / `AdminRpc`, too large to add safely in this batch's
  fix round; the source check closes the accidental-write path now.
- Rejected: leaving it undocumented; copying the app rows into the issuer's own D1 (two sources of truth).


Superseded by: `apps/api/src/rpc/issuer.ts`, `apps/email-issuer/scripts/gen-wrangler.ts`; docs/operations.md "Deploy order: the API before the issuer": No API D1 binding: the API's `IssuerRpc` entrypoint (service binding `API`) with the three reads; `gen --app-d1-id` gone; the API deploys before the issuer (D434) (was: The issuer's `APP_DB`, a read-write D1 binding of the API's D1, held to reads by a source test until a read-only RPC replaces it (D251))
