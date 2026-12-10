### D231. Email tokens at the API: the manifest's keys, the issuer's exact form, the chain's policy, the app's methods
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); built (`apps/api/src/email-token.ts`, `login-token.ts`, `login-methods.ts`,
  `link-views.ts`, `handlers.ts` `handleAppConfig`, migration 0010) · Source: spec "API changes" ("the JWKS from the
  issuer's endpoint, cached like Google's"; "checked against `get_self_issued("email")` like the contract")
- Decision:
  - **Keys from the manifest, not fetched**: the API checks email signatures against `emailIssuer.publicKeys`
    (`EMAIL_PUBLIC_KEYS`, generated), which is exactly what the issuer's JWKS serves (D196), so it needs no fetch, has
    no SSRF or availability edge, and can't be steered by a compromised issuer Worker. A key rotation is a manifest
    change (already part of the 72 h procedure) and an API `gen` + deploy.
  - **The issuer's exact form**: a token must be byte for byte `JSON.stringify({payload, signatures: [{protected,
    signature}]})` as the issuer writes it (refuses whitespace, unknown and duplicate members, the flattened form,
    unprotected headers), protected headers `{alg: RS256, kid}` without `crit`, ≤ 3 signatures with distinct kids,
    each RS256-valid, claims exactly `iss aud sub iat exp nonce jti` (no address claim can reach the chain through the
    API). Stricter than the contract, which tolerates whitespace and extra claims: a precheck may only refuse.
  - **The chain's policy**: `get_self_issued("email")` (cached 60 s, re-read for an unlisted kid at most every 10 s):
    every kid must be listed under one of its signers and the distinct signers reach `required`. A kid the policy
    doesn't list yet is `503 issuer_key_pending` (retry 30 s), as for Google; no policy (`null`) is
    `400 unsupported_issuer`; the view missing (a v2 contract) is `502 near_unavailable`. During a policy upgrade's
    10-minute overlap a token that only the previous policy accepts is refused here (the view gives only the overlap's
    end, D191): the popup gets a fresh token, which the new policy accepts.
  - **The app's methods**: an email token (session or link) is refused `403 login_method_disabled` unless the app's
    `apps.login_methods` (migration 0010: `'google'`, `'email'`, `'google,email'`, default `'google'`) lists `email`,
    on every endpoint that takes one; Google tokens are never gated by it. The column is read beside the gate, never
    in it, and a database before 0010 reads as Google-only (deploying the API before the migration changes nothing).
  - **`GET /v1/app`**: `loginMethods` is D1 ∩ the scope's on-chain clients (Google as today; email only with the
    scope's `("email", "email:<scope>")` client), with `email: {aud}`. A Google-only app answers as before plus
    `loginMethods: ["google"]`, keeping its `409 no_google_client`; only an app with email on gets
    `409 no_login_method` (nothing available) or `google: null` (email only).
- Rejected: fetching the issuer's JWKS from the API (above); accepting any JSON serialization the contract accepts;
  gating Google tokens on `login_methods` (it would refuse every existing login on a database before 0010).

