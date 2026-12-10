### D244. The console's C7 surface: two link routes, CSRF everywhere, the cron's details
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); built (`apps/console/src/{index,links,csrf,headers,cron}.ts`,
  `apps/console/scripts/gen-wrangler.ts`) · Source: spec §Static assets, §Response headers, §Sessions (CSRF, rate
  limits), §Console BFF routes, §Audit, §Retention; build plan C7 ("no public route")
- Decision:
  - **Routes.** The Worker serves its own origin only (404 for any other host), sends `/api/*` to its backend and the
    rest to the SPA's assets (a placeholder page until C9). The only backend routes in C7 are the two session-less link
    confirms, `POST /api/cancel` (through `ConsoleRpc.cancelChangeByLink`) and `POST /api/owner-grants/cancel`; any other
    `/api/*` path is 404. The config has `workers_dev: false`, no `routes`, `preview_urls: false`.
  - **CSRF on every non-GET request**, assets included (four checks, `403 csrf`); a write to a non-API path is 405.
    `/api/*` answers carry `cache-control: no-store` besides the spec's headers; no response sets a cookie in C7.
  - **The link routes' per-IP limit**: the rate-limiting binding (`CONSOLE_IP_LIMIT`, namespace `95101`, 10 a minute,
    IPv6 by /64; C9's `/api/auth/*` will share the binding with its own key), before the body is read; the API keeps
    its own exact link limits (D228, D229).
  - **The link cancel's audit row** (the outcome of a console-initiated RPC) is written for a cancel and for a refusal
    of a real link (`not_pending`, `already_applied`, `conflict`, `internal`, `near_unavailable`); a wrong token,
    malformed input or a rate limit is only logged, since anyone can send them and audit rows are kept 5 years. The
    owner-grant link cancel writes its own row only when it cancels.
  - **The cron** (hourly, `0 * * * *`): expired invites get one `invite.expired` row each and their grant cancelled
    (`system:invite_expired`); matured grants are recorded once (a grant whose member row is gone is cancelled,
    `system:not_member`); invites are purged 90 days after acceptance, revocation or logged expiry, sessions 30 days
    after they ended (revoked, idle or absolute, whichever first), sessions' network data at 90 days, auth flows,
    handoff codes and pending actions 24 h after expiry, replaced logos (R2 object, then row; **amended by D301**:
    row first, then object, the rows put back if the delete fails) 30 days after replacement; at most 200 rows per
    step and run; each step on its own (one failing doesn't stop the others).
  - **Config.** The `LOGOS` and `STATEMENTS` R2 bindings are in the config from C7, so the two buckets must exist
    before the console's first deploy (setup in `docs/operations.md`); invocation logs off (C9's handoff code is in a
    URL); placement next to the API.
  - **Flagged for C11:** the logo upload (`POST …/logo`, an image body) can't meet the CSRF rule's
    `content-type: application/json`; C11 needs either a JSON body (base64) or an explicit exception for that one route
    with the other three checks. **Resolved by D300**: the exception, `application/octet-stream` on that route only.
- Why: nothing a partner can reach is half-wired until C9 (the build plan's rule), but the link confirms need no
  sign-in and exercise the console → API binding end to end.


Superseded by: `apps/console/src/cron.ts` `purgeLogos`: Its row first (only while still marked), then the object; the rows come back if the delete fails (D301) (was: The console's hourly purge deletes a replaced logo's R2 object, then its row (D244))
