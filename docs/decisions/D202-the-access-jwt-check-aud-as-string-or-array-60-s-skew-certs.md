### D202. The Access JWT check: aud as string or array, 60 s skew, certs ≤ 10 min old, staff list outside
- Date 2026-11-02 · Status: **confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code)** · Source: build of `docs/batch-c-spec.md` "Hana admin console" (JWT check on
  every `/api/*` request) and "Admin and email" tests; C2 review M2, L3
- Decision (`packages/oidc/src/access.ts` `AccessJwtVerifier`, for C8): RS256 only, a non-empty `kid` in the team's
  certs (`https://<accessTeamDomain>/cdn-cgi/access/certs`, through an injected fetcher), `type === 'app'`, `iss ===
  https://<accessTeamDomain>`, `aud` the AUD tag or an array containing it (Access sends a one-element array; RFC 7519
  allows either), `exp` with 60 s skew, `nbf` (when present) with the same skew, `iat` optional but numeric, a
  non-empty string `sub` and `email`; a token over 8 KiB or with invalid UTF-8 is malformed. Every claim is checked
  before the certs are read. The result carries `sub`, `email` as sent, `kid`, `exp`, `iat`; the lowercased-email
  check against `admin.staffEmails` stays in C8 (with "an email not on the list" as its test).
- The certs: each fetch has an 8 s timeout (body included) and a 64 KiB body cap; a set is fresh for its `max-age`
  with no floor (`max-age=0`, `no-cache` or `no-store` mean every request refetches) and at most 10 min
  (`ACCESS_CERTS_MAX_TTL_MS`; 10 min without a header); an unknown kid refetches at most once a minute; after a
  failure, no new attempt for 10 s. A set is never served past its freshness: a failed fetch throws
  `JwksUnavailableError` (fail closed; C8 chooses 503 or 401). **Staleness bound:** a cert Cloudflare withdraws is
  trusted by an isolate for at most min(its max-age, 10 min) after that isolate's last successful fetch.
- **Construct once per isolate** (module scope, or built on the first request and kept): the cache lives in the
  instance, so one verifier per request fetches the certs on every request.
- Why: the spec lists the checks without the encoding details; the skew covers Access minting `nbf = iat = now` on
  another machine; the admin path should never trust a set Cloudflare may have withdrawn for long, and Google's
  5-minute floor and 6-hour grace exist for login availability, which the admin console doesn't need.
- Rejected: a strict one-element `aud` array; no skew; Google's cache rules for Access; putting the staff list in the
  package (the manifest is C8's).

