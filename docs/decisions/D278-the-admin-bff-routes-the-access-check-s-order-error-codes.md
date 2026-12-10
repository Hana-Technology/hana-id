### D278. The admin BFF: routes, the Access check's order, error codes, what the SPA is
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/admin/src/{index,access,csrf,routes,
  export}.ts`, `public/` · Source: spec §Admin BFF routes, §Hana admin console, §Static assets
- Decision:
  - **Order on `/api/*`**: host (only `admin.origin`, else 404), then the Access JWT check (`Cf-Access-Jwt-Assertion`
    only; no cookie, no `ctx.access`), then the console's four CSRF checks with the header `x-hana-admin: 1` (the
    console's is `x-hana-console`), then the route. Assets need no JWT in the Worker (Access guards the whole origin at
    the edge, and they hold no data); non-GET requests to them are CSRF-checked and 405.
  - **Codes**: 401 `unauthenticated` (no token or any failed claim), 403 `not_staff` (valid identity, not on
    `admin.staffEmails`), 503 `access_unavailable` (certs unreachable, or `ACCESS_AUD` still `UNSET`, or an unusable
    staff list: fail closed), 503 `upstream_unavailable` (the API or console binding threw), 403 `csrf`; RpcCodes keep
    console-core's statuses.
  - **The app routes carry the org.** AdminRpc's org methods take `orgId` as a backstop filter, so `GET
    /api/apps/:app?org=` and every app write's body name it; the spec's paths are otherwise kept. A handler builds its
    RPC input from named fields only, so a body can't set the actor or the request id.
  - **Additions to the spec's table**: `GET /api/me`, `GET /api/orgs/:org/changes` (the org's `app_changes`, for the
    changes screen), `GET /api/apps/:app` (detail). `GET /api/audit` answers the console's `queryAudit` rows and, when
    the filter names an org, its `listChanges` rows as a second list; `GET /api/audit.csv` merges both newest first with
    a `source` column (at most 5 000 rows per source, `x-hana-truncated: 1` past that). Without an org filter the CSV
    has the console rows only: `changesSince` walks forward from a seq and can't seek by time, so a global app-changes
    export waits for a time-indexed RPC.
  - **The SPA** is plain HTML, CSS and JavaScript in `public/` (no build, no framework; the console's React SPA is C9),
    writing text only (a source check forbids HTML sinks). The nav shows Reports (C12), Retention (C13) and Security &
    monitoring (C14) disabled; the Users screen (D275) has no entry until it is confirmed.
- Why: the staff list is a second check behind the policy (D88), so both must fail closed; the org filter costs one
  parameter and keeps the API's backstop for the admin too; a no-build SPA keeps C8 small and CSP-clean.
- Rejected: `/api/orgs/:org/apps/:app/...` paths (a rename of the spec's table for the same effect); serving the
  assets only with a JWT (no gain behind Access, and it breaks the error page before sign-in).

