### D438. The verified address reaches the API only sealed by the email issuer; the vault keeps the blob, the popup reads it through the API
- Date 2026-11-06 · Status: decided while building, **confirmed by the user 2026-11-09** · Built: `packages/email/src/sealed.ts`, the issuer's
  `handlers.ts` (google-match, google-record, verify), `packages/web/src/vault/vault.ts`, `apps/api/src/identity/email.ts`
- Decision: the identity token spec's sealed email (D127, its AAD already pinned by core's vectors): the issuer seals
  the address it verified (Google's userinfo address, lowercased; or the normalized login address) under a new
  `IDENTITY_SEAL_KEY` shared with the API, bound to the app, the session key and the session's expiry, in every
  successful google-match and google-record and in a `verify` that mints a `session` token, whatever the app's
  setting. The vault keeps the blob with the session (memory and its IndexedDB record) and sends it with each mint and
  consent call; it can't open it. The sheet in the auth popup gets the address from `POST
  /v1/identity/email-consent/preview` (`Origin: AUTH_ORIGIN` only) with a single-use `preview` session proof the vault
  made, so the address never reaches the vault frame or the partner page.
- Why: the API can't verify an address any other way (it has no issuer binding, and the issuer's directory is staff
  only, D275); sealing always (rather than only for apps with sharing on) needs no issuer read of the API's new column,
  so no deploy order can break email logins.
- Rejected: the API reading the issuer's directory (breaks D275's "no other Worker binds the issuer"); the popup
  asserting the address (anyone could share a false address as `email_verified: true`); the API calling Google's
  tokeninfo itself (no answer for email logins, and the access token is gone after login).


Amends: D127
