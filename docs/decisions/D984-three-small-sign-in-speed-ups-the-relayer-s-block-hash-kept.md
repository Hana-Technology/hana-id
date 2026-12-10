### D984. Three small sign-in speed-ups: the relayer's block hash kept 60 min, preflights kept 2 h, one fixed address for the login relay; nothing checked or decided changes
- Date 2026-12-08 · Status: **approved by the Tech Lead, 2026-12-08** (yes to all three, through the main session) ·
  Built: branch `perf/signin-small-savings`, from `next` @ `41f3749a`, not merged, not deployed · Docs: `api.md`
  ("CORS", "`/v1/login-relay`", the generated config, "Logs", the nonce reservation, the email issuer's conventions),
  `architecture.md` (the login's steps 4 and 5, the follow-up channel, the relayer's cold start), `security.md`
  ("CORS", "Bodies and logs"), `operations.md` ("Sign-in speed-ups of D984: deploy", "Logs and latency"),
  `context.md`, `apps/api/README.md` · Amends D21 (the block hash's 5 minutes) · Relates to D979 item D (a background
  refresh, not built), D100 and APIV-3 (relay ids kept out of logs), D977 (the measurements' setting) · Number note:
  D982 (branch `docs/instant-signin-b-design`) and D983 are reserved by other branches; D984 appeared on no remote
  branch or open PR on 2026-12-08.
- **Why.** A read-only look at a fresh sign-in found three waits that buy nothing. Estimated savings, measured from
  Node on a Mac in Malaysia (not a browser, so the browser's own preflight cache is reasoned, not measured): about
  **0.25 s** (sometimes 0.5 s and more) for the block read, **0.1 to 0.2 s** for the preflights a browser asks again,
  and **0.09 s** for the access-token slot read's preflight. Each is paid on most sign-ins of a quiet env.
- **1. The relayer's reference block is kept 60 min** (`apps/api/src/relayer-key.ts` `BLOCK_HASH_MAX_AGE_MS`, 5 min
  before). On a quiet env every relayer key object is evicted between sign-ins and the stored hash was nearly always
  over 5 min old, so a fresh sign-in read a block first. What was confirmed before building:
  - **How long a transaction stays valid.** nearcore refuses a transaction once the chain is more than
    `transaction_validity_period` blocks past its reference block (`chain/chain/src/store/utils.rs`
    `check_transaction_validity_period`, near/nearcore @ `e7f7a9a1`). `EXPERIMENTAL_protocol_config` read on
    2026-12-08: **86,400 blocks on testnet (protocol 89) and on mainnet (protocol 88)**. Block times measured the
    same day over the last 100,000 blocks: 0.574 s on testnet, 0.585 s on mainnet, so 86,400 blocks is **about 14 h**
    (not the "~24 h" the code's comment said, written for 1 s blocks). 60 min is about 6,200 blocks, 7% of it; the
    margin holds unless blocks got about 14 times faster.
  - **The hash is always a final block** (`latestBlock`, `finality: 'final'`), so it is never on a fork that can
    be abandoned, however old. nearcore answers an unknown or too-old block `Expired`, and `InvalidChain`
    (`validity_period_validate_is_ancestor`) from a node whose head is behind the block, or that is on another fork
    (also when its height lookup fails). A node behind is the likely case: the one we fail over to may lag the one
    the block was read from. Both are validation errors: the transaction ran nothing.
  - **The retry path.** `sendWithRetry` takes `Expired` on the first attempt, re-reads the block (`recover`,
    block only), and sends once more with the next nonce (the refused one never landed; NEAR allows the gap); a
    second refusal is the answer (`502 near_rejected`). `InvalidChain` used to be a definite rejection with no retry,
    and the bad hash would then have been reused until its age ran out: up to 60 min of failed relays instead of 5.
    So `isExpired` (`near/rpc.ts`) now also matches `InvalidChain` (a node whose head is behind the block, or that
    is on another fork), and the worst case is one re-read and one retry, as for `Expired`. Tests: `relayer.test.ts` (both refusals:
    one block read, one retry on the new block, the new block stored; a second refusal answers 502),
    `near-rpc.test.ts`.
  - **Everything that reads the constant**: only `dispatch` (a warm object, and a cold start with a stored block).
    The NEAR meta-transaction relay (D734) shares the object and the rule. No other code keeps a block hash.
- **2. Preflights kept 2 h** (`access-control-max-age` 7200, was 600, on every allowed preflight of the API and the
  email issuer: `apps/api/src/http.ts`, `apps/email-issuer/src/http.ts` `CORS_MAX_AGE_S`). Browsers' caps, read in
  their sources on 2026-12-08: Chromium 2 h (`services/network/cors/preflight_result.cc` `kMaxTimeout`), Firefox 24 h
  (`nsCORSListenerProxy.cpp`), WebKit 600 s (`CrossOriginPreflightResultCache.cpp` `maxPreflightCacheTimeout`): Safari
  gains nothing. **A preflight is a filter, never the check**: the API's preflight allows any origin in force for any
  active app, wider than any one app's rule, and every real request is judged in full (the gate's origin, key,
  suspension and endpoint; the issuer's one origin per route and the app read through the API every time). An origin
  taken off its app, a suspended or a deleted app, or another app's key is refused at the next real request, and a
  refused partner origin gets no `allow-origin`: `apps/api/test/cors-cache.test.ts` and
  `apps/email-issuer/test/cors-cache.test.ts` pass a preflight, change the app, then send the real request.
- **3. One fixed address for the login relay** (`POST`/`GET /v1/login-relay`, the slot's id in `x-hana-relay-id`).
  Each slot had its own URL (`/v1/login-relay/<id>`), and a browser keeps a preflight per URL, so every slot read and
  write paid one (the access-token slot read on every sign-in; the callback's write too). Now: one URL for writes and
  one for reads (`?wait=25`), cached for 2 h, and the relay id (also the OAuth `state`) is in no URL the pages
  request. The API keeps the path route; both run one handler (`handleLoginRelay`), which takes the id from the header
  on the fixed route and from the path on the other (never both), then does everything the same: the Hana-origin
  check per method, the id's format, the per-IP limits, the read key, write-once and read-once in the same slots (a
  value written on one route is read on the other). `x-hana-relay-id` is in the allowed headers; every answer is
  `no-store` (one URL serves every slot); the log line says which route (`relayIdIn`), never the id, and the logger
  drops `x-hana-relay-id`, `x-hana-relay-key` and `relayId` fields as a backstop. The vault (`vault/api.ts`) and the
  auth pages (`auth/api.ts`) use the fixed route only; core names it (`LOGIN_RELAY_PATH`, `RELAY_ID_HEADER`), and a
  test checks the API agrees. Tests: `login-relay.test.ts` runs every relay test on both routes, plus the switch
  (cross-route slots, each route's id source, `no-store`); the vault's test backend serves only the fixed route.
  **Deploy order: the API, then the pages** (`deploy:env` runs them so); an old page works against the new API; a
  new page against the old API gets a 404 (a failed preflight) and can't sign in. Roll back the pages first. The path
  route goes in a later change, once no `relayIdIn: path` line is seen. **Invocation logs stay off for good**, or
  until someone has checked how `x-hana-relay-id` and `x-hana-relay-key` appear in Cloudflare's request records and
  tail events: removing the path route takes the id out of the URL, not out of the request's headers.
- **Not chosen:** asking dRPC first in the browser (skip for now); caching the issuer's app lookup (no: a suspended app
  could keep getting answers); serving the API from the vault's origin (no: it widens what can attack the origin that
  holds keys).
- Address impact: **none.** No path, key, derivation input or contract changes; the relayer signs the same
  transactions against a newer or older final block.
- **After the security review of PR 243 (2026-12-08; no security bug, "ready with named changes"):**
  - **Deploy guard.** `deploy:env` reads the live API just before the pages (also with `--only pages` and `--from
    pages`): `OPTIONS {apiUrl}/v1/login-relay` from the vault's origin must answer 204 with `x-hana-relay-id` among
    the allowed headers, or the pages aren't deployed (`scripts/lib/deploy-env.ts` `checkRelayRoute`, step
    `relay-route`, shown in the dry run; `scripts/test/deploy-env.test.ts`). A direct `deploy:pages` and an API
    rollback aren't covered: `operations.md` "Sign-in speed-ups of D984: deploy" gives the same check by hand.
    After the re-review: a network error or a 404 is asked again, three tries over about 30 s (it runs straight after
    the API's deploy, which can take a few seconds to answer everywhere); any other answer is final at once. With the
    API deployed in the same run, a 404 or a network error says to wait a minute and resume with `--from pages`, not
    to deploy the API.
  - **`InvalidChain` reworded** (above, `near/rpc.ts`, `relayer-key.ts`, the docs): a node whose head is behind the
    block, or that is on another fork, not "only a chain that broke finality". The watchdog's own retry is unchanged.
  - **Invocation logs stay off for good** (above, `gen-wrangler.ts`, `operations.md`), not only until the path route
    goes.
  - **The block's age is its own** (`relayer-key.ts` `setBlock`, `near/rpc.ts` `latestBlock`): the 60 min counts
    from the block header's `timestamp_nanosec` (never later than now), not from when it was read, so an old "final"
    block handed over by a stuck or lagging node is kept only for what is left of its 60 min; one already past it
    serves the send that read it, and the next send reads again. After the re-review: when `recover` read it (after an
    `Expired`, `InvalidChain` or dropped transaction), the retry straight after uses it without checking its age
    again, so a lagging node's old block costs one read, not two. A node that gives no readable time: the read's
    time, as before. Small and contained (one read's answer, one assignment), so built rather than trying the next
    provider on an old block. Tests: `relayer.test.ts` (a block 50 min old kept 10 more min, warm and after a cold
    start; a 2 h old one re-read at every send until the node catches up; a block time ahead of this clock; the retry
    after a refusal reading the block once),
    `near-rpc.test.ts`.
  - The web tests check both clients' relay requests are `no-store`, `credentials: 'omit'` and
    `referrerPolicy: 'no-referrer'` (`packages/web/test/relay-route.test.ts`): the one fixed URL relies on `no-store`
    so one long-poll never waits behind another in the browser's cache.


Amends: D21
