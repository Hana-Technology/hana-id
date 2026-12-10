### D932. The network's guide: one task-shaped, partner-facing page; its TypeScript client quoted from a file the API's real verifier and routes run; the generator's published test key as its vector; a Java signer compiled and checked against the vector when a JDK is present
- Date 2026-11-26 · Status: **written** (docs and tests; after PR 160's review also two small API fixes, below); the
  choices below are **to confirm (the Tech Lead)** ·
  Relates to D909, D913, D914, D917, D918, D919, D923, D925, D926, D927, D928, D929, D930, D931 · Built:
  `docs/platform-guide.md`; `examples/platform-signer/platform-client.ts` (the client the guide quotes);
  `apps/api/test/platform-guide.test.ts`; `packages/core/test/integration-doc.test.ts` (the partner-facing checks);
  the rows and status lines of `README.md`, `partner-platform-spec.md` and `sodax-sdk-integration.md`
- **What it is.** `platform-guide.md`, for a network's backend developers (first reader: Sodax's backend team), in
  the voice and rules of the other partner guides: what the platform can and can't do and what stays with owners
  and staff; Journear's setup and the three values per env; making a key on the server (OpenSSL, a KMS), its
  fingerprint, registering and confirming it (four eyes on real money), the standby, stopping it; the request, the
  headers, the ten-line message, raw `r ‖ s` and the DER conversion, the clock and the nonce, the one `401`; a test
  vector; the reference client; every endpoint task by task with its refusals; idempotency, retries and
  `expectedVersion`; a partner's timeline, the emails and a state table for the network's portal; the limits with
  their `limit` names, the `429`, the switch-off and the freeze; per-app User IDs and Support IDs; the front end and
  the widget iframe; production notes (a dedicated egress IP first); the toggle recipe; troubleshooting by code;
  questions for the network. It states plainly that nothing is deployed or switched on, that the env values come from
  Journear and aren't final, and that marking a wallet as shared is for test apps only.
- **Choices.**
  1. **The name** `platform-guide.md` (the spec names none). Partner-facing like `integration.md`: the docs test that
     keeps partner guides free of repo paths, decision numbers and batch names now reads it too, with no dashes and
     one short Last verified line. It names `api.md`, the integration guide and `sodax-sdk-integration.md` by file name.
  2. **A client of its own, not console-core's `signPlatformRequest`**: console-core isn't published and a network
     can't install it. The client (no dependencies; Node 20+ or any WebCrypto runtime; a portable key type) lives in
     `examples/platform-signer/` with no `package.json` (not a workspace package), and the guide quotes it byte for
     byte (checked). `apps/api/test/platform-guide.test.ts` runs it through `handlePlatform` (the real checks 1 to 8,
     routes and D1): a key from a PKCS #8 PEM, the credential with its request id, a partner's whole life (create
     with two web addresses, the replay, `idempotency_conflict`, list, read, propose, `version_conflict`, cancel,
     suspend, resume, key create and revoke, remove), a lost answer retried with a new nonce and the same
     Idempotency-Key (one app created), the self-revoke while switched off then the `401`, and the numbers the guide
     states against the code's constants.
  3. **The vector** is the independent generator's key and its `post_idempotency` case (no new key): its private half
     is SHA-256 of a fixed text, which the guide states, so no private key is written anywhere (gitleaks passes with
     no allowlist), and registration already refuses it outside `local*` envs (`KNOWN_PRIVATE_PLATFORM_KEYS`). The test
     checks the client's message for every vector case, its DER conversion of every case, the guide's printed values,
     and that the client's own signature over the GET case's inputs verifies.
  4. **The client's retries**: a network error, `500` and `503` with backoff (0.5, 1, 2 s), a `429` only when its
     `retry-after` is at most 60 s, 4 attempts; every attempt re-signed with the same body bytes and Idempotency-Key.
     It refuses a write without an Idempotency-Key, the self-revoke excepted.
  5. **A Java 17 signer** (standard library, `SHA256withECDSAinP1363Format`) in the guide, checked once by hand on
     2026-11-26: its message for the vector is the vector's, and a GET and a signed self-revoke it made were accepted
     by `handlePlatform` (a temporary test, removed). Not in the suite, and the guide says so. No Python sample: the
     `cryptography` package wasn't available offline here, so none was tested.
  6. **sandbox-dev's three values** (API URL, env name, signer account) given as what they "would be", pinned to the
     manifest by the docs test, with "not deployed there yet" and "the address changes before any partner goes live".
  7. **KMS notes** (AWS, Google Cloud, Azure key types; digest or message; DER) are untested, and the guide says so.
  8. **Polling advice**: the list (50 apps a call), only while an address waits, not more often than every few
     minutes, since 10 apps read one by one every 5 minutes would pass the key's 2,000 a day.
  9. **The front end** points to the integration guide and `sodax-sdk-integration.md` rather than repeating them,
     with the widget rule (the widget's and every framing page's address), the approval window naming the widget's
     address, and the top-level gap stated as proposed work.
- **Found while writing (not fixed: no code change; docs only where said).**
  1. `api.md` "Platform app operations", the web addresses rule, still says an owner's confirmation is "piece P10,
     not built: until then nothing brings one in sooner": stale since PR 159 (its own "Owner confirmations" section
     says built). Corrected after PR 160's review (M2).
  2. The spec's A10 point 4 says a partner's site gets `origin_not_allowed` until its address is in force; the SDK's
     failure is `vault_unavailable` with `data.reason: 'no_answer'` (`integration.md`). A10 point 2's
     `createHana({ environment: 'test' })` isn't an SDK env name (`'sandbox-dev'`). The guide follows the SDK.
  3. The spec's A8 credential answer has no `thumbprint` (the API and `api.md` do); A5's 10 proposals an hour is 20
     as built (recorded in D929). The guide follows the code.
  4. The spec's P8 row says the samples run "against the local stack"; they run against the API's handler in the
     Workers test pool (the same verifier, routes, D1 and limiter objects), not `apps/e2e`.
  5. Reads are refused (`403 forbidden`) while an organisation is frozen, `GET /credential` included: as A4.3 and
     `api.md` say, but a frozen network can't read its own key's state. The guide says so.
  6. `sodax-sdk-integration.md` said no service-to-service API exists (summary, section 3): a pointer to the guide
     added, the rest of section 3 kept as the first design note. It also holds internal details (local paths,
     private repositories, the Tech Lead's words), so it isn't partner-safe as it stands, though the guide names it.
- To confirm (the Tech Lead): (a) the name, and sending `platform-guide.md` to Sodax as it is; (b) whether Sodax gets
  `sodax-sdk-integration.md` (a partner-safe version first) or the guide stops naming it; (c) printing sandbox-dev's
  API URL, env name and signer account now, marked not final; (d) the generator's published key as the guide's
  vector, its private key given as "SHA-256 of a fixed text"; (e) the hand-checked Java signer in the guide (keep, drop,
  or add a JVM test job); (f) the client's retry defaults; (g) the polling advice; (h) the guide's questions for
  Sodax (section 14); (i) saying that every Cloudflare Worker reaches us from one shared address (the address itself is
  in `api.md`, not the guide).
- **After PR 160's review (2026-11-26; no High, three Medium, Lows).** Each item and what changed:
  - **M1 (code):** a platform proposal past the 30-waiting cap answered `409 version_conflict` (the cap was only a
    commit-predicate term), so the guide's "read again and resend" looped. The proposal's plan read now counts the
    org's waiting web addresses (`planApp`'s `with.platformWaiting`) and `proposeOrigins` refuses past the cap with
    `429 rate_limited`, `limit: platform:waiting_origins`, `retry-after: 3600`, as the create does, before any quota
    unit is taken; the commit predicate stays (a race still answers `version_conflict`). Tests: app A with 20 waiting,
    11 on app B `429` with nothing written, then 10 `202` on the same clock (no unit taken); the day-window test
    cancels one so the day's window is what refuses; the proposal's pinned rows 250 → 330 (measured 277: the count is
    read twice). `api.md`'s quota line and rows, `security.md`, `architecture.md`.
  - **M2:** the guide stands alone: no `api.md` pointer or "never contradicts" claim, no `sodax-sdk-integration.md`;
    the front-end section now carries what a network's SDK needs (EIP-6963, the Stellar module and
    `JOURNEAR_PASSPORT_MODULE_ID`, a kit that builds its list once, keeping our error codes, size, `hana.destroy()`).
    The partner-docs test now also catches internal docs named by bare file name. `api.md`'s stale P10 line fixed.
  - **M3:** the client gives each attempt `timeoutMs` (default 15 s, `AbortSignal.timeout`) covering the body's read;
    a timeout is retried as a network error (tested with an answer whose body stalls). Java: `connectTimeout` 10 s and
    `HttpRequest.timeout` 15 s (until the answer starts, as the guide says).
  - **L1:** after 7 days the same Idempotency-Key on the same kind of write, app and platform key with another body
    is `already_applied` (`refuseReplay` compares kind, app and actor): the table and troubleshooting say so; read the
    app, never reuse a key for another request.
  - **L2:** `403 platform_off`, `403 forbidden` (frozen) and the nonce limiter's `503` come before the nonce is
    reserved: the guide states it, and `security.md` names the residual (no code change).
  - **L3 to L11:** the reach is any app the org's platform keys created on a scope this key names (rotation leaves no
    app behind); the off switches are exempt only from the database budget (the per-key windows, nonces and breaker
    still apply; the standby key or the portal); the breaker is a rolling hour, and "no quota unit" excepts the
    per-key windows and simultaneous duplicates; the nonce's exact form, the query's exact forms, no DER length; a
    key approved by a second staffer waits 24 h unless an owner confirms; who gets notices (question 8); the vector's
    env names are its own.
  - **L12:** the client refuses an `attempts` that isn't a whole number of at least 1, a bad `timeoutMs` or
    `maxWaitS`, and a base URL that isn't one; it drops a trailing slash; the guide states the runtime (TypeScript,
    an ES module; Node 22.18 or later runs it as it is, Node 20 through a build step; run on Node 24). Tested.
  - **L13:** `scripts/test/platform-guide-java.test.ts` compiles the guide's Java block as printed and checks its
    message and raw signature for the vector when a JDK 17+ is on PATH, and says so when it isn't; the guide's label
    says exactly that (the run through the API's verifier was by hand, once).
  - **Note:** the security-alert threshold is no longer quoted ("repeated failures").
  - **Item 15 (code):** a lone surrogate (a JSON `\ud800` escape) passed the shared display-safety rule, so an app
    named "Bad \ud800 Swap" was created. `\p{Cs}` joins core's `display-safe.ts` rule (in a `u` RegExp only a half
    pair matches), so app names on every path (platform, staff, console settings and the console's own checks),
    platform key labels, policy labels and every display-safe line refuse it, and messages holding one are shown as
    hex. Tests: core (both rules, the replace, the every-code-point equivalence now expecting surrogates refused),
    console-core `normaliseAppName`, `ConsoleRpc.updateSettings`, `AdminRpc.createApp`, the platform create (400,
    nothing written). Strings from bytes (TextDecoder) can't hold one; JSON bodies were the way in.
  - Also to confirm (the Tech Lead): (j) whether to reserve the nonce before the switch and freeze checks (a request
    captured while the org was off could be sent again within about 60 s after staff switch it back on); not changed;
    (k) naming Sodax in the guide (its first paragraph and the front-end section); (l) the global breaker, 30
    destructive calls an hour across every organisation, lets one network's runaway script block every network's
    remove, suspend and key revoke through the API (owners and staff still act in the portals; already open under
    D929); (m) lone surrogates refused in every display-safe line, not only names (messages with one shown as hex,
    the manifest's operator names refused too: this reverses D904's "a lone surrogate allowed, to confirm").
- **Settled by the Tech Lead (2026-11-26)** (he answered "ok all" to the recommendations). The guide is accepted as
  built (a), including naming Sodax as its first reader (k), printing sandbox-dev's values marked not final (c), the
  published vector key (d), the Java signer, kept now that a test compiles it and checks it against the vector (e),
  the client's retry defaults (f), the polling advice (g), the questions of section 14 (h), the shared-egress note
  (i), and lone surrogates refused in every display-safe line, which reverses D904's open point (m). (b) is moot: the
  guide no longer names `sodax-sdk-integration.md`. (j): a request refused while the organisation is switched off or
  frozen holds no nonce and can be sent again unchanged within the clock window; **left as it is, no code change**.
  (l), the global breaker, stays open under D929 (revisit before real money). (Fixed by D935, 2026-11-26.) After PRs 158 and 159 merged, the
  console's tab is "Web addresses (origins)" (D930): the guide doesn't name the tab, so nothing here changed for it.


