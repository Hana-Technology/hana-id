### D434. The email issuer reads apps through the API's read-only IssuerRpc, not a D1 binding
- Date 2026-11-06 · Status: decided while building, confirmed by the user 2026-11-09 · Built: branch `feat/issuer-readonly-rpc` (not merged,
  not deployed): `apps/api/src/rpc/issuer.ts`, `apps/api/src/issuer-apps.ts`, `packages/console-core/src/issuer-apps.ts`,
  `apps/email-issuer/src/apps.ts`, `apps/email-issuer/scripts/gen-wrangler.ts` · Source: the task brief for
  `docs/mainnet-readiness.md` 7.1d; replaces D251's interim source check
- Decision: the API Worker exports a third `WorkerEntrypoint`, `IssuerRpc`, with exactly the issuer's three reads:
  `appByKey({pk})`, `appById({appId})` and `scopeHasEmailApp({scopeId})`. Each validates a strict console-core schema
  (`bad_request`), runs the SELECTs the issuer used to run over `APP_DB` (moved unchanged in meaning: the gate's model,
  the pre-0010 fallback) and answers `{ok: true, app}` / `{ok: true, hasEmailApp}` or `{ok: false, code}`; nothing
  throws out. The issuer's generated config binds its own D1 only and `API` → `{cloudflare.workerName}` at entrypoint
  `IssuerRpc`; `APP_DB` and `gen --app-d1-id` are gone (the flag is refused with a pointer). The issuer checks every
  answer's shape and fails a request closed on anything but a well-formed `ok` answer: `503 api_unavailable`, nothing
  minted or mailed. Details:
  - No caller clock: a key's rotation grace is judged on the API's `Date.now()` (the issuer used to pass its own).
  - No actor, budget or breaker (unlike ConsoleRpc / AdminRpc): the issuer's own per-IP, mailbox and per-app limits
    run before its lookups, as they did over `APP_DB`; each call is one or two SELECTs. Only refusals and errors are
    logged (method, code), so the API doesn't gain a line per email request.
  - `appId` accepts any stored id (`[A-Za-z0-9_-]{1,96}`), not only `app_<base58>`: it is the API's own id that the
    challenge recorded, older and test rows carry `_`, and it is only ever bound.
  - The answer is the app's issuer view only (id, name, scope, active, email on, plan limits, its Google web client),
    so a compromised issuer also loses read access to the rest of the API's D1 (keys, origins, sessions, the wallet
    directory), not just write access.
  - Tests: the API's unit tests of the entrypoint (the gate's model, strict inputs, `internal`, before 0010, exactly
    three public methods); source checks on both sides (the API's readers SELECT only and touch only `DB`; the issuer
    names no `APP_DB`, has one D1 binding and calls only the three methods; every generated issuer config, committed
    manifests included, binds the API at `IssuerRpc` only and none of its D1); the issuer's whole suite now runs
    against the real API Worker bundled as an auxiliary Worker (as the admin suite does), seeding the API's D1 through
    a test-only `API_TEST_DB`; the e2e stack runs the real `IssuerRpc` class on its node:sqlite D1.
  - Deploy order: the API (with `IssuerRpc`) before the issuer, on every env (`docs/operations.md` "Deploy order: the
    API before the issuer"). An issuer deployed first answers `503 api_unavailable` until the API ships it; rolling the
    API back past this commit needs the issuer rolled back with it.
- Why: Cloudflare has no read-only D1 binding (D251); a service binding to a named entrypoint gives the issuer exactly
  the reads it needs and nothing else, and keeps the lookups' SQL beside the gate it mirrors. The manifest stays the
  source of names (`cloudflare.workerName`), as for the admin's `AdminRpc`.
- Alternatives: (a) keep D251's source check: it stops accidental writes, not a compromised Worker. Not recommended.
  (b) A copy of the app rows in the issuer's D1, synced by the API: two sources of truth and a sync lag on suspension
  (D251 rejected it). Not recommended. (c) Calling the API's public `GET /v1/app` over HTTPS: it answers by origin rule
  and carries more than the issuer needs, with no by-id or by-scope read. Not recommended. (d) Reusing ConsoleRpc /
  AdminRpc methods with a `system` actor: write methods on the same binding. Rejected.
- Note: the name `IssuerRpc` was once proposed for an issuer-side entrypoint (D276's `IssuerRpc.uid`), which D346 and
  D394 dropped before it was built; this one is the API's.

Amends: D251
