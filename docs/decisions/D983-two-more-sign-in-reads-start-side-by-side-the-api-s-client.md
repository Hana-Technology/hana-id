### D983. Two more sign-in reads start side by side: the API's client-scope check, and google-match's scope read beside the app lookup (timing only; every check, its order and its codes unchanged)
- Date 2026-12-08 · Status: **asked for by the Tech Lead through the main session, 2026-12-08** (two places a
  read-only investigation found still sequential after D979, built "in the style of D979"; the app lookup itself
  not to be cached) · Built: branch `perf/signin-scope-overlap`, from `next` @ `41f3749a`, not merged, not deployed ·
  Docs: `architecture.md` (the login's steps 3 and 5), `api.md` (`/v1/sessions` step 4, the issuer's app gate),
  `security.md` ("Verify before relay", the issuer's app-gate row), `context.md` (the fresh sign-ins section) ·
  Relates to D979 (its rule and its security review), D233 and D434 (the issuer's app gate and lookup), D468 (exit
  clients, untouched) · Number note: D982 is open PR 240 (`docs/instant-signin-b-design`); D983 was on no remote
  branch.
- **The rule (D979's, with one amendment, B below).** No check is removed, weakened or judged in another order; where
  reads now overlap, their answers are judged in the order the sequential code met them, so the same error, code and
  HTTP status come back. Every early read is settled (never an unhandled rejection). No cache lifetime changes.
  Nothing early starts before the checks that ran before these reads (the API: the gate, the token and its nonce, the
  session proof; the issuer: origin, body shape, the per-IP limit, the key's shape).
- **A failing early read is never slower to fail than before** (after the security review of PR 241, which found the
  first version, "an early read that failed is always read again", could double the time to fail: a hanging
  `get_scope` on the issuer, two providers of 8 s each, took ~16 s early and ~16 s again, past the vault's 30 s
  `MATCH_TIMEOUT_MS`, so the user got a timeout instead of `502 near_unavailable`). Now an early read is read again
  only if it **had already failed by the moment the sequential code would have started it** (the moment its deciding
  read answered: the lookup in B; in A, `scope_for_client` for `get_config`, and both `scope_for_client` and
  `get_config` for `get_scope`); then the new read runs exactly where the old one did. One that fails later is the
  answer: it started earlier and ran no longer, so its failure comes no later than the old read's would have. The
  slowest failure is therefore never slower than before D983, and the slowest failure never takes more reads. (An
  early read that fails quickly, before that moment, is read again, so that sign-in makes two reads where the old
  code made one, in no more time than the old code took.) The one difference left: an early read that fails after
  that moment ends the request where a read started at that moment might, by chance, have succeeded (a transient
  failure); conversely one that failed before it gets a second try (as D980's do).
- **A. The API's `checkClientScope`** (`apps/api/src/handlers.ts`; used by `POST /v1/sessions`, `POST /v1/login`,
  the link routes, `POST /v1/home/login` and Home's link cancel, all at the same point as before). Before:
  `scope_for_client`, then `get_config` (only on a miss), then `get_scope(appScope)` (only for a shared client in
  force). Now `scope_for_client` and `get_config` start together, and `get_scope(appScope)` starts as soon as
  `get_config` names the client a shared one in force, without waiting for `scope_for_client`. `appScope` is never
  the token's: it is the app's D1 `scope_id` (`/v1/sessions`, `/v1/login`, the link routes); on `/v1/home/login` the
  body's `scopeId`, which the verified token's nonce commits to; on Home's link cancel the body's `scopeId`, only
  shape-checked (`toHomeLinkCancel`). The last is no new exposure: that route reaches the check only after Home's
  sign-in, a verified token of the same identity and a shared client in force (`not_shared_client` before it), and
  for a shared client the sequential code read `get_scope(scopeId)` too, so the early read is the same read,
  sooner. Judged: `scope_for_client`'s
  failure, or a scope it names (own client: allowed, or `scope_mismatch`), first; then `get_config`'s answer or
  failure (`unregistered_client`); then `get_scope`'s (`unknown_scope`, `shared_login_disabled`).
  - **`get_config` early: no extra chain read.** Every caller already reads it at the same moment or earlier
    (`chainGate` in the same `Promise.all` on `/v1/sessions`, `/v1/login` and the link routes; `checkHomeClientScope`
    and Home's link cancel read it first), and concurrent reads share one call (`getConfig`'s in-flight read), so
    this check joins that read or finds the 60 s cached answer. Its answer may be one round trip older than the
    sequential read's (as any cached read is). When `scope_for_client` alone gives the answer, this check does not
    await the early `get_config`; as it is the isolate's shared in-flight read (D979's hazard: a request ending
    first must not leave it unsettled for later ones), the early reads are handed to the request's
    `ExecutionContext.waitUntil` (a parameter every caller now passes; after the review of PR 241).
  - **`get_scope` early: only for a shared client.** The contract never lets a client be both shared and registered
    to a scope (`set_shared_clients` refuses a registered client, "Client is already registered"; a scope can't add
    a shared or pending one, `registry.rs`; a dropped shared client can never join a scope), so a shared client's
    `scope_for_client` is "no scope" and
    the sequential code read `get_scope` too. **Requests that now start a `get_scope` the sequential code didn't
    make:** (1) a shared client whose `scope_for_client` read **fails** (`502 near_unavailable`, as before); (2) a
    client this isolate's cached `get_config` calls shared while its cached `scope_for_client` names a scope (only
    across a change, the two caches being up to 60 s old): `scope_mismatch` or allowed, as before. The answer is
    dropped; it is a read-only view of the app's own scope, and its 10 s cache entry is a true chain answer. An own
    client, another scope's client and an unregistered client never read `get_scope` (tests).
  - Saves about one RPC round trip (~0.2 s) for an app on the shared Google client when the 10 s caches
    (`scope_for_client`'s "no scope", `get_scope`) are cold, which is most fresh sign-ins.
- **B. The issuer's google-match gate** (`apps/email-issuer/src/handlers.ts` `emailApp`, `src/early-scope.ts`; google-match
  only, not `start` or google-record). Before: the app lookup (`IssuerRpc.appByKey`: a service-binding call, one D1
  SELECT in the API), then the app's checks, then `get_scope(app.scopeId)` for the email client. Now, when this
  isolate remembers a scope id for the key, `get_scope` of that id starts beside the lookup. **The lookup is not
  cached** and decides every answer as before (`invalid_key`, `app_suspended`, `email_not_enabled`,
  `api_unavailable`); the early answer is used only when the lookup's app is active, has email on and names the
  **same** scope id; otherwise it is dropped and the lookup's scope is read as before.
  - **What is remembered.** Publishable key → the scope id its app had the last time google-match's gate passed for
    it in this isolate (a map of at most 1000 entries, the oldest dropped first). Any refusal or failure of the gate
    for that key forgets it, so a key whose app was suspended, deleted, turned off or revoked starts at most one
    early read here before it is forgotten (`409 no_email_client` included). Nothing is remembered from `start`,
    google-record or a refused request, and the map never decides anything. A refusal answers without waiting for
    the early read; it is left to finish on its own (the issuer's `chain.scope` shares no read in flight, so nothing
    else waits on it, unlike A's `get_config`).
  - **Amends D979's rule** ("no read that takes input from an unverified request starts before that input is
    verified"): here the request's publishable key, not yet looked up, chooses **which remembered scope id** is read
    early. Why it is acceptable: the key only selects an entry; the scope id read is never taken from the request,
    and only ids that passed this gate earlier in the isolate (a scope of an app that was active, had email on and
    had its email client on chain) can be chosen, at most 1000 of them; a key whose gate then refuses is forgotten
    after one read; the read is read-only and its answer is used only if the lookup names the same id. A caller can
    therefore make the issuer read only scopes it read anyway for real sign-ins, at most once per refused key.
  - **The claim "an app's scope doesn't change", checked.** No code writes `apps.scope_id` after the insert (every
    `UPDATE apps` in `apps/api/src` sets other columns), a key belongs to one app (`app_keys.app_id`, no update), and
    a scope row keeps its id (migration 0034 `scopes_id_fixed`). D1 does **not** forbid it (0006's
    `apps_scope_update` trigger allows a move within the org and environment), and `partner-platform-spec.md` and
    D362 treat a moved app as possible. **If it is wrong** (a hand-edited row): the remembered id differs from the
    lookup's, the early answer is dropped, the lookup's scope is read as before, and the map follows the lookup: one
    wasted read, no other effect.
  - **Requests that now start a `get_scope` before being refused** (only for a remembered key, only after the per-IP
    limit and the key's shape, and an RPC only when the 60 s scope cache is cold): `401 invalid_key` (key revoked or
    app deleted since), `403 app_suspended`, `403 email_not_enabled`, `503 api_unavailable` (the lookup failed); each
    once per key per isolate, then the key is forgotten. Requests refused before the lookup (origin, method, content
    type, missing IP, body shape, the per-IP limit, a malformed key) start nothing (tests).
  - Saves about one lookup's time (the service-binding call and its D1 SELECT) on a google-match of an app this
    isolate saw before, once its 60 s scope cache has expired. Nothing on a cold isolate (the map is per isolate).
- **Not built.** (1) Starting google-match's `get_scope` from the commitment's `scopeId`: it is the request's
  unverified input, checked only after the lookup; an early read from it would let any caller pick the scope id
  read (D979: no read takes input from an unverified request before it is verified), with no cache to bound
  arbitrary ids. It would have helped cold isolates. (2) The same early read in google-record or `start`: their
  scope reads come after other checks (google-record's after the commitment's), so it would add reads for requests
  refused by those; not asked for. (3) Caching the app lookup (the Tech Lead's decision in D979, restated here).
- Tests: `apps/api/test/client-scope-overlap.test.ts` (every outcome as before; `get_scope` asked while
  `scope_for_client` is held; no `get_scope` for own, another scope's or unregistered clients, or for a request
  refused before the check; the dropped early read; an early `get_config` or `get_scope` that failed before
  `scope_for_client` answered read again; one hanging 300 ms then failing after it: its failure, one read, in under
  two hanging reads' time; an answer from `scope_for_client` not waiting on a held `get_config`, which is handed to
  `waitUntil`); `apps/email-issuer/test/google-match.test.ts` ("D983": `get_scope` asked while the lookup is held; a
  remembered scope id that isn't the lookup's dropped; an early read that failed before the lookup answered read
  again, failing again `502`; one hanging then failing after the lookup answered: one read, in under two reads'
  time; a refusal answering at once beside a hanging early read; each lookup refusal and `409 no_email_client`
  keeping its answer and forgetting the key; nothing early before the per-IP limit, the key's shape, or for a key not
  seen; `start` unchanged). `verification.test.ts` and `app-endpoints.test.ts` pin the new read order. Both timing
  tests fail if the early read is always read again (checked by changing the rule).
- Timing stages keep their meaning: A falls in the API's `loginServerChecks`, B in the vault's `verify`.
- Address impact: **none.** No path, key, derivation input or contract changes; only when reads start.

