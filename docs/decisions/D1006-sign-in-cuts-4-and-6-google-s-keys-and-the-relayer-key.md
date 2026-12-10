### D1006. Sign-in cuts 4 and 6: Google's keys and the relayer key object warmed beside the checks; google-record's address readied, the record itself not sent earlier
- Date 2026-12-10 · Status: **cut 4 built; cut 6 built in part, the rest declined and put to the Tech Lead** ·
  Built (branch `feat/signin-cuts-4-6`, not merged, not deployed). Asked for by the Tech Lead on 2026-12-10 as two
  cuts from the sign-in audit: "warm the relayer object and Google's keys beside the checks, not after them" and
  "`google-record` earlier in apps without email login" (D995 item 15). The audit's own detail for the two was not
  at hand when this was built: both were derived again from the code and D995, and the assumptions are listed.
- **Limits given:** nothing a user sees changes; no path or key derivation changes; no secret lives longer or
  travels further than today (a cut that needs that is reported, not built); a warm-up is harmless when the
  sign-in is abandoned (no state, no counted limit, no cost an outsider can drive up); tests with marks or phases
  for what each saves.
- **Cut 4a, Google's keys (`apps/api/src/login-token.ts` `warmGoogleKeys`, `packages/oidc` `warmKeys`,
  `JwksCache.warm`).** `POST /v1/login` fetched Google's keys inside the token check, which starts after the gate
  (the app's D1 read and the per-IP limiter). Now the fetch starts beside the gate when the isolate holds no fresh
  set, and the same request's check waits for it (the promise is handed to that check as `keysAhead`). It starts only for a request whose `x-hana-key` is shaped like a publishable key, and only
  with an execution context. *Saves:* on a request that has to fetch (a cold isolate, or a set past its 5 min to
  6 h lifetime), about the smaller of the fetch and the gate (`app` + `limits`); nothing otherwise. The vault's
  prefetch (D979) already keeps most isolates warm, so this is for the ones it misses. *Harmless because:* no
  request input; at most one fetch per cache lifetime per isolate and none for 10 s after a failure, which is what
  a JWT-shaped token to a known app could already cause; the only write is the key-set observation any fetch made.
- **Cut 4b, the relayer key object (`relayer-pool.ts` `warmRelay`, `RelayerKey.warm`).** The object that will send
  the session's transaction is known from the session key (`claimKeyIndex`), but was first contacted after every
  check. Now `/v1/login` tells it beside the step-5 chain reads, once the token, its claims and its nonce passed.
  The call does a relay's first steps and no more: load the key, take the nonce as a cold start does (the stored
  reservation; the chain for a new key), read a final block when the kept one is missing or over 60 min old.
  *Saves:* the object's start-up, and the block read (one RPC round trip) on the first sign-in after 60 quiet
  minutes on that key, and both reads for a new key; they now run during the chain reads instead of after them. A
  busy key saves nothing. *Harmless because:* nothing is signed, sent, counted or stored and no nonce is used; it
  runs in the object's critical section; only a genuine token for this session reaches it, behind the per-IP
  limit; never for a passkey proof (D972's slots and deadline are untouched); never for the split flow. One more
  object request per verified sign-in is its whole cost.
  **Assumption:** "beside the checks" was read as "beside the chain reads, after the token check", not beside the
  gate: before the token check anyone with an app's public key could make the objects run, which the limits forbid.
- **Measuring cut 4.** Server work is invisible to the browser's `hana-signin:*` marks, so it has request-log
  phases instead: `keysWarm`, `relayWarm`, and `relayInstance.warmed` (`api.md` "Logs", `operations.md`). They also
  reach a `pk_test_` app's `timings.phases`; the vault's timings record is full (D995 item 14), so no new timing
  name was added there (the existing `loginServer*` details show the effect).
- **Cut 6, what was built (`packages/web` `vault/issuer.ts` `warm`, `vault/login.ts` `warmForToken`).** In an app
  without email login the vault now sends the issuer the same empty `OPTIONS` that email apps send for
  google-match (D994 cut 9), to google-record's address, while the user is at Google. The record's POST then needs
  no new connection and no preflight. Marks `hana-signin:record` and `hana-signin:recorded` measure the record's
  round trip. *Saves:* a DNS + TLS + preflight (typically 100 to 300 ms) off the roughly 2 s gap of D995 item 15.
  This replaces D994's line that a record-only app's issuer gets nothing early.
- **Cut 6, what was declined, and why.** The larger saving is to send `google-record` (or at least read slot 1)
  beside `POST /v1/login`, about 4 to 5 s earlier. Not built: (1) the record carries the Google access token and
  the ID token to the issuer; sent before `/v1/login` succeeded they would travel for sign-ins that are then
  refused, where today they never leave the browser ("a refused or cancelled login is never recorded", D269); (2)
  the access token would be held in the frame during the NEAR wait for those sign-ins. Both break "no secret
  travels further or lives longer than today". **For the Tech Lead:** an app with email login already sends both
  tokens to the issuer before `/v1/login` (google-match), so accepting the same for record-only apps is a
  defensible change of D269's rule; it needs that decision, the issuer's record written only for a sign-in that
  went on to succeed (or the acceptance that a refused sign-in's address is recorded), and `security.md` rewritten.
  Until then the remaining gap is best closed on the reading side, as D995 item 15 says (`Session.emailArriving`).
- **2026-12-10, PR 298's review (same branch).** (1) The first build kept the warm fetch's promise in the isolate's
  cache, so a check in any request would wait for it. A request the runtime cancels mid-fetch leaves a promise
  that never settles in Workers; once the key set expired, every Google sign-in on that isolate would have waited
  on it until eviction. Changed to the simpler rule: the promise goes **only to the check of the request that
  began it** and is kept nowhere; other requests fetch for themselves as on `next` (two requests on a cold isolate
  may each fetch, as before). The request's own check is bounded by the fetch's 8 s timeout. So that requests
  refused at the gate cannot each start a fetch while Google is slow, a warm-up starts none within 8 s of the last
  warm-up's (a kept time, not a promise). Tested with a fetch
  that never settles (`jwks-cache.test.ts`, `login-warm.test.ts`). (2) **The Tech Lead decided on 2026-12-10 to
  leave the declined half of cut 6 unbuilt until the sandbox-dev deploy is measured.**
- **Tests.** `packages/oidc/test/jwks-cache.test.ts`, `id-token.test.ts`; `apps/api/test/login-warm.test.ts`
  (order pinned by held reads, never by time); `packages/web/test/vault/warm.test.ts`, `signin-marks.test.ts`;
  `apps/e2e/tests/signin-marks.spec.ts`.
- Address impact: **none** (no path, key, derivation input, token check or contract call changes).

