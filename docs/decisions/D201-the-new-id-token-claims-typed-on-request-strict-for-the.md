### D201. The new ID-token claims: typed on request (strict for the console), ignored by the API
- Date 2026-11-02 · Status: **confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code)** · Source: build of `docs/batch-c-spec.md` "Code flow" (`verifyIdToken`
  gains `email`, `email_verified`, `iat`, `hd`, `azp`, `amr`, `auth_time`); C2 review M1, L1
- Decision (`packages/oidc/src/id-token.ts`, `VerifyOptions.optionalClaims`): each claim is optional and is returned
  only when the token carries it with the right type: a JSON string (`email`, `hd`, `azp`), a finite number (`iat`,
  `auth_time`), an array of strings (`amr`), or for `email_verified` a boolean or the string `"true"` / `"false"`,
  returned as a boolean. Absent claims have no key in `VerifiedToken`. A wrongly typed claim:
  - `'ignore'` (the default, every API call): dropped, the token kept. The API's answers are develop's: a token with
    `email_verified: "x"` on `/v1/sessions` still gets to the claim allow-list (`token_has_pii` with the flag on).
  - `'strict'` (the console, C9, which reads them): the token is `invalid_token` ("Malformed token claims").
  The claims are checked after the expiry check, so the order of refusals (format, issuer, expiry, then these, then
  the JWKS) is develop's. `nonce` keeps its rule (a non-string is `null`, which every caller refuses). The checks stop
  at types: `email_verified === true`, the `iat` age (120 s), the step-up's "no `email`" and the `hd` membership rule
  are C9's.
- Why strict for the console: its step-up rule ("must carry no `email`") must not pass a token whose `email` is only of
  the wrong type, as dropping it would. Why ignore for the API: it reads none of these claims, and the C2 brief is "no
  change in behaviour for the API". Why accept the strings: Google's OpenID Connect documentation shows
  `"email_verified": "true"` in its example ID token payload; current tokens carry a JSON boolean, but a check that
  refused the documented form could lock out a real sign-in.
- Also (review L2): an `exp` that isn't finite (`1e400` parses as Infinity, a token that never expires) is
  `invalid_token` in both modes. On develop it passed the API's check; the contract would still refuse it.
- Rejected: strict by default (the first C2 draft), which changed the API's answers; a boolean-only `email_verified`.

