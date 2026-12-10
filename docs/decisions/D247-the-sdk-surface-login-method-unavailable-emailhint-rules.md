### D247. The SDK surface: `login_method_unavailable`, `emailHint` rules, Google plus email only
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); built (core `protocol.ts`, `api-types.ts`; `client/login.ts`) · Source: spec
  "SDK"
- Decision: `hana.login({method?, emailHint?})`. `method` is `'google'` or `'email'`; one the app doesn't offer here
  (its `login_methods`, its scope's email client, or an env whose bundle pins no email issuer) rejects with the new
  code `login_method_unavailable`. `emailHint` (3–254 characters, an `@`, no space, control, bidi or invisible
  character) only prefills the field; it is refused with `method: 'google'`. Bad options reject with `-32602` before
  any popup opens. `GET /v1/app`'s `loginMethods` is accepted only as `["google"]` or `["google","email"]`, with
  `email.aud = "email:<scopeId>"` exactly when email is listed: an email-only app (`google: null`) is refused by
  `isAppConfig` (the vault answers `api_unavailable`) until the vault and the popup support it. `createHana({
  loginMethods })` (the spec's narrowing option) is not built yet. The API's email-login refusals (batch 6 after its
  reviews) map as: `409 link_pending` → the spec's `link_pending`; `409 identity_linked` → `login_method_unavailable`
  (`data.reason: 'identity_linked'`: sign in with the account's method); `401 token_stale` → `token_invalid`; `403
  login_method_disabled` → `login_method_unavailable`. A plain email login meets the first two only once links exist.
- Rejected: falling back to the chooser on an unavailable method (the partner asked for one method; it should know).

