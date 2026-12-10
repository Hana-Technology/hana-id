### D342. `at_hash` joins the claim allow-list everywhere (amends D271)
- Date 2026-11-04 · Status: confirmed by the user (2026-11-04: "accept both, go ahead with C10", on D295's recommended
  option) · Built on `feat/batch-c-10` (`packages/core/src/id-token.ts` `TOKEN_CLAIM_ALLOW_LIST`,
  `apps/api/src/claims.ts` `ALLOWED_CLAIMS`, `apps/console/src/auth-token.ts` `TOKEN_CLAIM_ALLOW_LIST`,
  `scripts/lib/console-code-flow.ts`; `apps/api/scripts/test/relayed-tokens.test.ts` keeps the three equal) · Amends
  D271 (and D290's sign-in extras)
- Decision: the allow-list is `iss azp aud sub iat exp nonce nbf jti auth_time at_hash` in core (the vault, the login
  popup's callback, the smoke pages), the API (every route that relays a Google token, the step-up check) and the
  console (both scopes). Sign-in's extras shrink to `email`, `email_verified`, `hd`. The console still checks an
  `at_hash` against the access token of its own code exchange, now in both scopes (`at_hash_mismatch`); the API, which
  never sees that access token, accepts the claim as listed.
- Why: Google adds `at_hash` to every ID token issued alongside an access token (the server-side code flow the console
  uses, D295's expected finding), so the console's step-up and owner-action tokens, which the API verifies again and
  relays, would otherwise all be `token_has_pii`. It is the left half of SHA-256 over a short-lived access token: it
  says nothing about the person and can't be reversed into the access token. One list everywhere is easier to keep
  right than a second list for the console audiences (the rejected option).
- Login paths: none depends on the old ten names being exact. The vault's and the API's checks only refuse claims
  outside the list; Hana's own login requests (implicit `response_type=id_token`, `scope=openid`) carry no `at_hash`,
  so their tokens are unchanged; the e2e Google stub's `OPENID_CLAIMS` is what the stub emits, not the list. A token
  that does carry `at_hash` (an `id_token token` answer) now passes and puts that hash on chain, which is not personal
  data. The contract ignores unknown claims either way.
- Rejected: `at_hash` only on the console audiences' paths (two lists to keep in step, and the API's step-up check
  would need the audience before the list); asking Google for an ID token without an access token (the code flow
  always returns one).


Amends: D271
