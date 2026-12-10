### D290. The console holds every Google token it verifies to the claim allow-list by scope; sign-in may add exactly email, email_verified, hd and at_hash
- Date 2026-11-04 · Status: confirmed by the user (2026-11-04: "accept both, go ahead with C10"; the sign-in token
  stays `openid email`, every relayed or step-up token is held to the allow-list). `at_hash` moved into the allow-list
  itself (D342), so sign-in's extras are now `email`, `email_verified` and `hd` · Built on `feat/batch-c-9`
  (`apps/console/src/auth-token.ts` `verifyConsoleToken`, `allowedClaims`; `apps/api/scripts/test/relayed-tokens.test.ts`
  "Google tokens the console verifies") · Source: D271, D274, D277, spec "Code flow" ("Email claims by scope")
- Decision:
  - `scope=openid` (every step-up and owner action, batch C10, which the API verifies again and relays on chain):
    exactly the API's `TOKEN_CLAIM_ALLOW_LIST`, nothing else (`claim_not_allowed`, the claim named in the log).
  - `scope=openid email` (sign-in only): the same list plus exactly `email`, `email_verified`, `hd` and `at_hash`; a
    `name`, `picture`, `locale` or any other claim is refused; `email` and `email_verified === true` are required;
    `at_hash` must equal the hash of the access token returned with the ID token (checked, then the access token is
    dropped). The sign-in token is never relayed, stored, logged or returned: only the verified `sub`, address and `hd`
    go on, into the 60-second handoff row (D291).
  - The API's source scan now also lists the console: only `console/src/auth-token.ts` calls `verifyIdToken`, the
    allow-list follows it with no option to skip, its openid list equals the API's and core's, and every caller passes
    the flow's own scope; console-auth verifies nothing.
- Why the sign-in token isn't openid-only: the spec's membership rules need the address (an invite is bound to the
  address it was sent to, so a forwarded link is useless to anyone else; members see each other's address; owners get
  notices there) and `hd` (an org's `required_hd`), and Google puts them only in an `openid email` ID token. An
  openid-only sign-in would make the invite link a bearer token and `required_hd` unenforceable. `CONSOLE_DB`'s own
  CHECK (0001) already fixes a login flow's scope to `openid email`. The address is a partner member's (staff of the
  org), never an end user's (D269 untouched).
- **To confirm with the user:** the build brief said "the console token must be openid-only". Read here as every
  console token that is relayed or used for a step-up (C10); the sign-in token keeps the spec's `openid email`. If the
  user wants sign-in openid-only too, the price is the two properties above (or a second Google request for the address,
  D270-style), and migration 0001's CHECK needs a new migration.
- Rejected: one list for both scopes (sign-in would fail, or step-ups would accept an address); ignoring `at_hash`
  (checking it costs nothing and binds the two tokens of one answer).

