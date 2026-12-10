### D979. A fresh Google sign-in runs its independent reads side by side or earlier, with every check, its order of judgement and its error codes unchanged
- Date 2026-12-08 · Status: **asked for by the Tech Lead through the main session, 2026-12-08** (speed up a fresh
  Google sign-in without changing any security property; only run existing, independent work side by side or
  earlier) · Built: branch `perf/signin-speed-safe`, from `next` @ `934eb5a4`, not merged, not deployed · Docs:
  `architecture.md` (the login's steps 3, 5 and 6), `context.md` (the fresh sign-ins section), `packages/core/src/timings.ts`
  (`verify`, `appServerChain`) · Relates to D21 (the relayer's block hash), D100 (the quota after every check), D263 and
  D962 (the vault's path reads, untouched here), D264 (google_account_mismatch), D977 (the measurement) · Number note:
  D978 is taken by PR 234 (`fix/unknown-contract-warning`); PR 232 claims none; D979 appeared on no remote branch.
- **Why.** The 2026-12-08 sign-ins (D977, `context.md`): token to addresses 11.7 s, about 6 s of it NEAR and the MPC,
  about 5.6 s our own work (the vault's `verify` 1.4 to 3.2 s, its path reads 1.28 s, the API's checks 0.5 to 1.4 s),
  much of it reads made one after another that need nothing from each other.
- **The rule.** No check is removed, weakened or judged in another order: where two reads now run side by side, their
  answers are judged in the order the sequential code met them, so when several fail the same error, code and HTTP
  status come back. Every side-by-side promise is settled (never an unhandled rejection). No read that takes input from
  an unverified request starts before that input is verified; no cache lifetime changes. Each case below where a call
  now runs that the old code skipped is read-only and its answer is never used.
- **A. The email issuer's google-match and google-record** (`apps/email-issuer/src/handlers.ts` `checkGoogleSignIn`,
  `handleGoogleMatch`): (1) after the ID token and its nonce pass, Google's tokeninfo and userinfo run side by side;
  tokeninfo's outcome (unreachable 502 `google_unavailable`, another account 400 `google_account_mismatch`, any other
  refusal 400 `google_token_invalid`) is the answer before anything userinfo said. **New call:** userinfo after a
  tokeninfo refusal: Google's own read-only endpoint, given the same access token tokeninfo was just given; its answer
  is dropped, nothing is recorded (the directory write and the hint come only after both passed). (2) `get_config`'s
  shared clients are read beside `get_scope`; `get_scope`'s failure is the answer first, and `get_config`'s answer or
  failure counts only when the scope allows shared login. **New call:** `get_config` for a scope without shared login
  (a cached, read-only view, no request input). (3) the `email_hints` write runs beside `judgeChain`, both awaited
  before any answer; the write's failure (500 `internal`) is the answer before the judgement's (502). **New calls:**
  the four judgement views when the hint write fails (read-only; a failing hint write already ended the request).
  Tests pin every precedence first (`apps/email-issuer/test/google-match.test.ts`, "D979"). Saves about one Google
  round trip and one chain read on a cold isolate (~0.2 to 0.5 s), and one D1 write's time.
- **B. The API's `POST /v1/login`** (`apps/api/src/login.ts`, `views.ts` `warmLoginViews`, `session-standing.ts`):
  once the body's shape passed, `get_config` and `get_issuer("google")` start (only when this isolate holds no
  unexpired answer, under `waitUntil` so a request that ends first can't leave the shared in-flight read unsettled),
  beside the token check; the checks that need them join the read or find its answer. They take nothing from the
  request. Every read that does (`scope_for_client`, `session_key_in_use`, the identity's standing) still starts only
  after the token and its nonce passed (`handlers.ts` "only a verified token gets this far"); the quota is still
  counted after every check (D100). **New calls:** those two cached views for a request whose token is then refused
  (bounded by the gate's per-IP limit and the 60 s caches; a malformed body still reads nothing). The standing's
  `get_identity` (the verified token's `sub`) runs beside `get_config`; it counts only once links are open, as before.
  **New call:** `get_identity` on a chain whose links aren't open (no real env today; the answer is dropped); the
  standing is shared, so `POST /v1/sessions` and `POST /v1/home/login` (`home/login.ts`) read it beside `get_config`
  too, with the same rule. After the security review of PR 236: the early views start only when `jwt` parses as a JWT
  whose header names a `kid` (a cheap parse, nothing verified; it only decides whether fixed views are warmed), and
  `get_issuer("google")` only when the unverified `iss` is Google's; never for a passkey proof (D972 rule 16: the app's
  stop and the address's block come before any chain read). **Residual:** an unauthenticated caller can still make a
  cold isolate read `get_config` and `get_issuer` with a forged JWT; bounded by the gate's per-IP limit in front, the
  in-flight sharing (one read per isolate at a time) and the 60 s cache; while the RPC is failing nothing is cached, so
  each such request can start the two reads again (within the per-IP limit). Saves
  about one RPC round trip (~0.2 to 0.4 s) on a cold isolate. **Not built: Google's JWKS fetched early in the API.**
  The shared JWKS cache (`packages/oidc` `JwksCache`) shares no fetch in flight and blocks a refetch for 10 s after a
  failure, so an early fetch that failed would refuse the token check the old code would have attempted itself;
  doing it safely means changing that shared cache's failure semantics. Left for a decision (saving: at most one
  JWKS fetch, ~0.1 s, on a cold isolate only).
- **C. The vault** (`packages/web/src/vault/vault.ts` `prefetchJwks`, `login.ts` `earlyAccessRead`): Google's keys are
  fetched while the user is at Google: at once for a login that can only go to Google (no email offered, or
  `method: 'google'`), else when the popup signals it is going to Google, so an email sign-in never contacts Google.
  The check waits for a fetch still running instead of starting another; a set fetched early never counts as "fresh",
  so a token whose `kid` isn't in it refetches at once (the unknown-key refetch is kept); a failed early fetch is
  dropped and the check fetches as before, and one still running after `EARLY_JWKS_WAIT_MS` (2.5 s, real time) is
  no longer waited for: the check fetches itself (a late early answer never replaces that set). Slot 1's access token (google-match's input) is read beside the ID token's
  check, only where `matchGoogle` would read it (email offered, a Google token with `access: 'follow'`); its value is
  used only in `matchGoogle`, after the check passed. **New call:** when the ID token is refused, the slot read already
  under way (one relay read on our API; it is stopped with the check, and anything it read is dropped). Saves the
  JWKS fetch (~0.1 to 0.4 s) and the slot read's round trip (~0.1 to 0.3 s).
- **D. The relayer's block hash: not built.** A background refresh after a use that found the hash over 2 minutes old
  helps only logins 2 to 5 minutes apart: a quiet pool's objects are evicted after about 10 s, so a fresh sign-in after
  a pause starts cold from the stored hash and still re-reads it, and keeping a refreshed hash across evictions means
  a storage write outside the dispatch's critical section, whose output gate would hold a concurrent broadcast. Not
  simple enough for what it saves (one block read, ~0.25 s, on some logins). D21's 5 minutes are unchanged.
- **E. The auth pages** (`packages/web/scripts/build-auth-pages.ts`): each page names its module's static chunks as
  `<link rel="modulepreload">` (same origin, under the existing `script-src 'self'`; content-hashed names from the same
  build), so the browser asks for them at once instead of after reading the module. The CSP is unchanged. Saves one
  request round trip on a cold load of `/login` and `/login/callback` (~0.05 to 0.2 s).
- **F. The API's `GET /v1/app`** (`handlers.ts` `handleAppConfig`): `get_config` is read beside `get_scope` only for
  an app without a web client of its own (one with it never uses a shared client, and reads no `get_config`);
  `get_scope`'s failure is the answer first, `get_config` counts only for a shared client, and the answer waits on it
  only then (otherwise the read is handed to `waitUntil`, so a slow `get_config` never delays an app with its own
  client in the scope). **New call:** `get_config` for an app whose scope holds its Google client but which names no
  web client (cached, read-only, not waited on). Saves one RPC round trip on a cold isolate for a shared-client app.
- **Left alone (the Tech Lead's decisions):** starting the vault's path reads beside google-match or merging them
  (D263, D962; the Tech Lead approved it later the same day as D980, a separate commit); the vault's provider order; waking the relayer object before the checks; caching the issuer's app
  lookup; moving the API onto the vault's origin.
- Timing stages keep their meaning (`timings.ts`): the vault's `verify` is still the token check and google-match (the
  part of the early JWKS fetch not done by then falls in it); the API's phases are unchanged.
- Address impact: **none.** No path, key, derivation input or contract changes.
- **2026-12-09: the API side of the "tighten every second" design's cuts that need no decision** (the Tech Lead that
  day: "my goal is to make the sign in as fast as possible regardless on new/existing devices/browsers, and if it's
  possible to make it faster even just on either one of these, make it happen as well, tighten everything"; branch
  `perf/signin-api-cuts`, from `next` @ `654edb1e`, not merged, not deployed; the design is a working document, not
  in the repository, written against `401944c3`, so each cut was checked against the code as it is now). Same rule as
  D979: independent work side by side or earlier; every check, limit, order of judgement and code unchanged; calls
  the old code skipped are said. Four cuts, one commit each, and one not built:
  - **Cut 16, the API half: the request log says which wait was slow.** `handlers.ts` `timed` records one wait's own
    time as a part of a lap, without moving the laps (so `checks`, `relay`, `limits`, `share`, `path` and `rows` keep
    their spans and the vault's `loginServer*` and `unlockServer*` groups add up as before). `/v1/login`:
    `tokenCheck`, `standing`, `counter`, `scope`, `sessionKey`, `chainGate`, `link` inside `checks`; `quota` inside
    `relay`; a new last lap `tail`, from the relay's answer to the response. Vault endpoints: `ipLimit`, `appLimit`,
    `shareLimit` inside `limits`; `shareRow`, `settingsRow` inside `share`. The lookup: `switch`, `tokenCheck`,
    `standing`, `pathBudget`, `rowsRead`, `record`. Durations under names only. The token check's part is
    `tokenCheck`, not `token`: `log()` drops any field of that name (D473), found by the test. A `pk_test_` app's
    `timings.phases` carries the same names (the same map of name to ms; the vault and the smoke page read the names
    they know and at most 48 entries, checked by `test/timings.test.ts`).
  - **Cut 13, the login's bookkeeping "while NEAR works": there was almost nothing to move.** Read from the code: with
    an execution context (every deployed request has one) nothing after the relay's answer waits on I/O. The
    first-login mark is a write, not a read, made only after a success and after the response (`waitUntil`, D462);
    the email and link counts likewise (D233, D445: "counted after the response"); the directory sync and the passkey
    mark too. The design's "keep the counts awaited before the response" describes code that does not exist: they
    have run under `waitUntil` since they were built, which keeps the Worker alive until the write lands and logs a
    failure. That is left as it is (awaiting them would slow every sign-in by a D1 round trip; whether a lost count
    matters more than that is the Tech Lead's call, not made here). **Built:** the Support ID (HMACs in memory, no
    read, no write) is started beside the relay, after the quota, and used only after a successful relay, where it
    was computed before; without an execution context (tests) the three count writes are awaited side by side.
    **Expected saving: under 1 ms** (CPU moved into the wait), certain. The new `tail` lap is the proof either way:
    it should read 0 on the Workers clock. A call the old code skipped: the Support ID's HMACs for a relay that then
    fails (no upstream call).
  - **Cut 5** (the lookup): D982's dated line of this day. **Cut 12** (the unlock and the vault page): D78's.
  - **Cut 14, the API's RPC provider order: not built, for want of evidence.** The design says to swap the order in
    `envs/<env>.json` "only on evidence", and its only numbers (D977) were taken from a laptop in Malaysia, not from
    where the Worker runs. The order is one line of the manifest (`rpc`, then `apiRpcFallbacks`, D435), so nothing
    needs building; what is missing is the measurement. After the deploy, from the request log of real sign-ins:
    `relayOutcome` (the provider's wait for execution) and the lookup's and the login's chain reads (`audience`,
    `standing`, `chainGate`, `path`). A request line doesn't name the endpoint that answered (the first, unless a
    `near_rpc_failover` line says otherwise), so comparing providers needs a day or two with each one first, which
    is a manifest change and a deploy by a person; not done from here (nothing is run against a deployed service
    from a build branch).
  Address impact: **none.**

