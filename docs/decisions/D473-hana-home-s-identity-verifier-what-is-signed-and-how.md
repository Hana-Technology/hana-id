### D473. Hana Home's identity verifier: what is signed, and how refusals answer
- Date 2026-11-09 · Status: decided while building, confirmed by the user 2026-11-09 · Built: `packages/core/src/home.ts`,
  `apps/api/src/home/identity.ts`, `apps/api/src/log.ts`, `apps/api/src/http.ts` `readBody`,
  `apps/api/src/login-token.ts` (`appId` absent only with `anyLoginMethod: true`) · Implements `docs/hana-home-spec.md`
  "Identity without a user database" (D98, D463) · Reviewed 2026-11-09 by batch H1's independent security review: no
  critical, high or medium issue; one low cost issue (D475), one test gap (the signed vector now goes through
  `homeGate` and is asserted in core), and conditions on later batches (`docs/hana-home-build-plan.md`, `docs/security.md`)
- Decision:
  - The signed `path` is the URL's path **and query** (`homeRequestPath`). The spec said only "path"; a query like
    `/v1/home/devices?scopeId=` must not be changeable under the signature, and both ends take it from `URL`.
  - `x-hana-home` is strict (exactly six fields, canonical base64url, `salt` exactly 32 bytes, at most 12 288 characters).
    A session's salt is 16–64 bytes; Home has no reason to vary.
  - `homeGate` runs the spec's order, plus a per-IP limit right after the origin and a per-Home-key limit after the
    signature and before the single-use mark, so a refused request doesn't spend its counter.
  - Every credential refusal is 401, the page's "sign in again" (the spec's Expiry section), whatever `verifyLoginToken`
    would answer on a login (`token_expired` is 400 there). Except: `409 counter_reused`, 429 limits, and outages stay 5xx
    with the codes logins use. A refusal never carries `verifyLoginToken`'s `data`.
  - The key-lead-time observer (`keyObserver`) is not passed: a Home identity is verified on every call, and D422's
    last-token sighting concerns on-chain use, which H3's derive records for itself.
  - `log()` drops the field names `x-hana-home`, `sub`, `pathHash`, `path_hash`, `jwt`, `token`, `idToken`, `id_token` at
    runtime, wherever nested, as a backstop to `LogFields`' compile-time allow-list.
- Why: the plan's H1 and the spec's check order; 10 ms CPU and 50 subrequests (D417): at most three limiter calls, two
  chain reads and three JWKS/key reads (cached), all native crypto.
- Limits: a retired shared client's token keeps passing for up to 60 s, the per-isolate `get_config` cache; a fresh read
  on every call would cost a subrequest for that window. No route calls the gate until H2.
- Address impact: none. No path, tuple or key rule changes.

