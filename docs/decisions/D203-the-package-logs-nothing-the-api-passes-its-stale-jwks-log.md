### D203. The package logs nothing: the API passes its stale-JWKS log in; fetch limits on Google's JWKS too
- Date 2026-11-02 · Status: **confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code)** · Source: build of `docs/batch-c-build-plan.md` C2 ("unchanged in behaviour
  for the API"); C2 review M2
- Decision: `@hana-id/oidc` keeps the module-level, per-isolate Google JWKS cache and the same exports as
  `apps/api/src/{jwt,jwks}.ts` (`verifyIdToken`, `publishedKeys`, `clearJwksCache`, `JwksUnavailableError`,
  `providerForIssuer`, `IDENTITY_TOKEN_TYP`, …); the `jwks_stale` warning becomes a `VerifyOptions.onStaleKeys` hook,
  which every API call site sets to `logStaleJwks` (`apps/api/src/log.ts`), so the log line is unchanged.
  `KeyObserver` and `cacheMaxAgeS` moved into the package (`key-observations.ts` re-exports the latter). JWKS
  parsing stays in `@hana-id/jwks`, which the package depends on; the watchdog is untouched. Google's JWKS fetch
  keeps its TTL rules (max-age clamped to 5 min..6 h, `no-cache` ignored, 6 h stale grace) and gains the same 8 s
  timeout and 64 KiB body cap as Access (a hung or oversized answer is a failed fetch: stale grace, then 503).
- Why: a shared package can't import an app's logger, and an injected hook keeps it testable without log scraping;
  an unbounded fetch could hold a login for the Worker's whole time limit.
- Rejected: the package writing the API's log format itself; an API wrapper module around the package.

