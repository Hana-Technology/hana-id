# API reference — every endpoint the `apps/api` Worker serves today (and the email issuer's, the console's and the admin's)

Last verified: one note per branch in `docs/verified/`; `pnpm docs:verified <file>` prints the newest.

Current state, not a spec. Where the specs (`docs/batch-*.md`) and this file differ, this file follows the code.
Contract methods and byte layouts: `docs/contract-interface.md`. How to run it: `docs/operations.md`.

**B** marks what batch B added or changed (the vault, the auth pages, `POST /v1/login`, the login relay, the vault
endpoints and the page Workers). **G** marks the governance batch (`docs/governance-spec.md`): the JWKS cron now
proposes and executes delayed key changes, logins refuse a kid not yet active on chain and a paused contract, and
`GET /v1/governance` reports the governance state. **L** marks email login's API part (build plan batch 6,
`docs/email-login-spec.md` "API changes", D230–D234): email tokens, the `create_session` proof of possession (D137), the
link precheck and the link relays.

The API Worker renders `GET /vault` for requests whose URL origin is `VAULT_ORIGIN`: the vault origin's own thin
Worker forwards them unchanged through a service binding. The vault's script, `/vault.js` and the auth pages (`/login`,
`/login/callback`, `/approve`, `/export`) are served by the page Workers ("Page Workers" below), never by
this Worker.

## Routing

`src/index.ts`, in this order. Any other path: `404 not_found`. A method not listed: `405 method_not_allowed` with
`allow`. An uncaught error: `500 internal` (logged with the path, a login relay path without its relayId). The Hana
page origins never reach the API routes: a request whose URL origin is `VAULT_ORIGIN` or `AUTH_ORIGIN` gets
`/vault` (vault origin only) or a 404.

| Path | Methods | Handler | Auth | B |
|---|---|---|---|---|
| `{VAULT_ORIGIN}/vault` | GET, HEAD | `vault/page.ts` | publishable key in `?pk=` | B |
| any other path on `VAULT_ORIGIN` or `AUTH_ORIGIN` | any | `index.ts` | — (`404`, text, `frame-ancestors 'none'`, `nosniff`, no CORS) | B |
| `/v1/health` | GET, HEAD, OPTIONS | `handlers.ts` | none | |
| `/v1/governance` | GET, HEAD, OPTIONS | `governance-status.ts` | none (public data, read-only) | G |
| `/v1/app` | GET, OPTIONS | `handlers.ts` | publishable key + caller rule | changed in B |
| `/v1/sessions`, `/v1/derive`, `/v1/sessions/revoke` | POST, OPTIONS | `handlers.ts` | publishable key + caller rule (+ session signature for derive/revoke) | caller rule changed in B |
| `/v1/login` | POST, OPTIONS | `login.ts` | publishable key + caller rule + session signature | B; link L |
| `/v1/link`, `/v1/link/cancel`, `/v1/link/unlink` | POST, OPTIONS | `links.ts` | publishable key + Hana page caller + the identities' tokens | L |
| `/v1/login-relay` (the slot in `x-hana-relay-id`, D984); `/v1/login-relay/<relayId>` (before D984, kept) | GET, POST, OPTIONS | `login-relay.ts` | Hana origin only; read key for GET | B; fixed route D984 |
| `/v1/vault/shares`, `/unlock`, `/touch`, `/revoke`, `/revoke-all` | POST, OPTIONS | `vault/endpoints.ts` | publishable key + vault origin + session signature (vault message) | B |
| `/v1/vault/share-status` | POST, OPTIONS | `vault/share-status.ts` | publishable key + vault origin + allowed parent; the share id names the share (no signature, D690) | B |
| `/v1/identity/token` | POST, OPTIONS | `identity/token.ts` | publishable key + vault origin + session signature (identity message) | I |
| `/v1/near/activate`, `/v1/near/relay` | POST, OPTIONS | `near/relay.ts` | publishable key + caller rule (a partner origin of the app, or the vault); no session; the account listed in the wallet directory (`requireKnownAccount`); relay: the delegate's own signature | N |
| `/v1/wallets/record` | POST, OPTIONS | `directory/record.ts` | publishable key + vault origin + each address's own signature (wallet record) + the session key's signature over the request + a live session on that path | W |
| `/v1/home/config` | GET, OPTIONS | `home/config.ts` | `AUTH_ORIGIN` only (no identity yet) | H1 |
| `/v1/home/apps` | GET, OPTIONS | `home/apps.ts` | `AUTH_ORIGIN` + Home identity (`homeGate`) | H2 |
| `/v1/home/devices` | GET, OPTIONS | `home/devices.ts` | `AUTH_ORIGIN` + Home identity (`homeGate`); the identity's own rows only | H9 |
| `/v1/home/consents/revoke`, `/v1/home/shares/revoke`, `/v1/home/email-sharing/revoke` | POST, OPTIONS | `home/revoke.ts` | `AUTH_ORIGIN` + Home identity (`homeGate`); the identity's own rows only, 404 otherwise | H9 |
| `/v1/home/profile` | GET, POST, OPTIONS | `home/profile.ts` | `AUTH_ORIGIN` + Home identity (`homeGate`); the identity's own name and shares only | D714 |
| `/v1/home/name-sharing` | POST, OPTIONS | `home/profile.ts` | `AUTH_ORIGIN` + Home identity (`homeGate`); the account's own share only | D714 |
| `/v1/home/link/cancel` | POST, OPTIONS | `home/link-cancel.ts` | `AUTH_ORIGIN` + Home identity (`homeGate`, Google only) + a fresh Google `link_change` proof of the same identity on a shared client | D902 |
| `/v1/identity/jwks.json`, `/v1/identity/.well-known/openid-configuration` | GET, HEAD, OPTIONS | `identity/public.ts` | none (public keys only) | I |
| `/v1/owner-actions` | POST, OPTIONS | `handlers.ts` | OIDC owner token inside the args | |
| cron `* * * * *` (`*/15` before D1077) | — | `vault/floor.ts` (every minute, D1077), `passkey/late.ts` (every minute, D1097), `issuer-keys.ts`, `vault/cron.ts`, `key-observations.ts`, `identity/maintenance.ts`, `guarded/cron.ts`, `changes/drift.ts` | — | vault part B; JWKS sync every 15 min since G; identity counts' retention I; guarded changes and drift C |
| `ConsoleRpc`, `AdminRpc` (named exports) | RPC only | `rpc/console.ts`, `rpc/admin.ts` | no route: reachable only through a service binding (console, admin Worker); `fetch` answers 404 for every other path | C |

There is no secret-key (`sk_…`) auth anywhere: publishable keys are public and origins gate them. "I" marks the
partner identity token (`docs/identity-token-spec.md`, build steps 1–4); "W" the wallet directory (D310, branch
`feat/wallet-directory`); "N" the NEAR relay (D730–D739, branch `feat/near-relayer`). Nothing under `/v1/email/` is the API's: the
email issuer is its own Worker, reached at its own URL (`emailIssuer.url`) or by a zone route that never runs this
Worker (D230); here such a path is `404 not_found`.

## Conventions

- JSON bodies, camelCase on app endpoints, contract-shaped snake_case on owner actions. Byte arrays are JSON arrays of
  integers 0..255.
- Success: `{…fields, "requestId"}` — relayed calls `{"result": …, "nearTx": "<base58 tx hash>", "requestId"}`.
  Error: `{"error": "<message>", "code": "<code>", "requestId", "nearTx"?, …extra}`.
- `x-request-id` on every non-preflight response; `requestId` is the `cf-ray` header when it matches
  `[A-Za-z0-9-]{1,64}`, else a random UUID. The vault passes an error answer's `requestId` on to the partner's SDK
  (0.2.0 or later) as `data.requestId`, only when it is 8–64 of `[A-Za-z0-9-]` (D405): nothing else of an error body
  reaches the partner beyond what `docs/integration.md` section 13 lists. An error body's `error` text is the
  developer's: no Journear page shows it to a user, and the SDK's plain sentence for the user (`userMessage`, D861) is
  worked out from the code alone, never from this text.
- `content-type: application/json; charset=utf-8`, `cache-control: no-store`.
- Body caps (streamed, `413` with code `bad_request` past them): app endpoints and owner actions 16 KiB, vault
  endpoints and `/v1/identity/token` 4 KiB, login relay 12 KiB. Non-JSON: `400 bad_request`. JWT ≤ 7168 characters.
- Usage: one ledger event per request past the gate (below, "Usage capture"), sent after the response (`waitUntil`);
  no endpoint's answer or latency depends on it. The D1 `usage` counters are no longer written (batch C4).

## Callers, origins and CORS (`src/origins.ts`)

"Dev env" = `ENV_NAME` starting with `local` or `sandbox`. "Loopback" = `localhost`, `*.localhost`, `127.0.0.0/8`,
`[::1]`; the app origin entry `http://localhost:*` matches any `http://localhost:<port>`.

`originAllowed(app, origin)`: exact match against the app's origins **in force** (`app_origins.active_from <= now`; a
row whose `active_from` is NULL, a guarded change not yet announced, never matches, and an announced one matches from
its `active_from` on, with nothing run at that moment); loopback origins (and the wildcard) count only for apps on a
`test` scope (`scopes.environment`, the scope of every `pk_test_` key) in dev envs.

| Caller (`Origin`) | `/v1/app` | `/v1/login` | `/v1/sessions`, `/v1/derive`, `/v1/sessions/revoke` | `/v1/link*` (L) | Vault endpoints | Login relay |
|---|---|---|---|---|---|---|
| `VAULT_ORIGIN` | yes | yes | yes | yes | yes | read, write (follow-up notices, batch 8b) |
| `AUTH_ORIGIN` | yes | yes | no | yes | no | write, read |
| a partner origin of the app | yes, any key, any env | no | only test-scope apps in dev envs (`apps/smoke`) | no, never | no | no |

- From a Hana origin the request acts for `x-hana-parent-origin`, which must pass `originAllowed` for the app. CORS
  echoes the Hana origin even when the parent is refused, so the page can read the error.
- From a partner origin, CORS echoes the origin only when the call is allowed; a refused partner gets no CORS headers.
- D934: a partner origin the app may use only inside a frame (`app_origins.frame_only`) never calls the session
  endpoints itself (`/v1/sessions*`, `/v1/derive`: the API can't tell a framed page from one opened on its own, and
  only the vault checks where its parent sits): `403 origin_not_allowed`, the same answer as an unlisted origin. Its
  `GET /v1/app`, `/v1/near/*` and `/v1/evm/sponsor/status` are as before.

| Preflight | Allowed when | `allow-headers` | `allow-methods` |
|---|---|---|---|
| `/v1/app`, `/v1/sessions*`, `/v1/derive`, `/v1/login`, `/v1/link*` | `Origin` is a Hana origin, or it is in force (`active_from <= now`) for an app that is active (`status = 'active'`, `suspended_by = 0`) and not deleted (loopback: only a test-scope app in a dev env) | `content-type, x-hana-key, x-hana-parent-origin, x-hana-relay-key` | `GET, POST, OPTIONS` |
| `/v1/vault/*` | `Origin === VAULT_ORIGIN` | `content-type, x-hana-key, x-hana-parent-origin` | `POST, OPTIONS` |
| `/v1/login-relay`, `/v1/login-relay/*` | a Hana origin | `content-type, x-hana-relay-id, x-hana-relay-key` | `GET, POST, OPTIONS` |
| `/v1/health`, `/v1/owner-actions` | always (`*`) | `content-type` | `POST, OPTIONS` |

Allowed preflight: `204`, `access-control-max-age: 7200` (D984; 600 before it), `access-control-expose-headers:
x-request-id, retry-after`, `vary: Origin` (except `*`). Refused: `403` with no CORS headers. 7200 s is Chromium's cap
(Firefox keeps up to 24 h, Safari 600 s): a browser may send a real request without asking again for 2 h. The real
request is judged in full every time (origin, key, suspension, endpoint; the vault endpoints' app view as in "The app
gate"), so an origin taken off its app, a suspended app or a deleted app is refused at its next real request, with no
`allow-origin` for a refused partner origin (`test/cors-cache.test.ts`). The email issuer's preflights say the same
(its section).

## The app gate (`appGate`, `handlers.ts`)

Every app endpoint (`/v1/app`, `/v1/sessions`, `/v1/derive`, `/v1/sessions/revoke`, `/v1/login`, `/v1/link*`) runs, in order:

1. `x-hana-key` present (`401 missing_key`) and shaped `pk_(test|live)_<base58 16..64>`, an unrevoked key of an
   undeleted app (`401 unknown_app`; D1 failure `503 config_unavailable`). Two D1 queries, as before 0006: the app
   through `app_keys` (`revoked_at` NULL or still in the future, the rotation grace) joined to `apps`
   (`deleted_at IS NULL`), `scopes` and `plans`; then its origins in force. Since 2026-12-09 the two go to D1 as one
   batch, one round trip (`apps.ts` `getAppByKey`; the second finds the app by the key through `app_keys` and `apps`
   with the first one's conditions, 2 D1 rows more than before the batch; origins are used only when the first has
   a row, and are answered without one only for an app whose scope or plan row is missing, which the schema
   refuses). A batch that fails is `503 config_unavailable`, with no
   second try. One accepted difference (D982's dated line, 2026-12-09): a key without a row while the origins query
   cannot run (a database behind the code's schema, which the deploy refuses) answered `401 unknown_app` and now
   answers `503`, as every known key already did in that state. A revoked key answers exactly as an unknown one. `apps.publishable_key` is never read (it stays as the legacy column every app fills with its first key).
2. App active: no suspension bit (`suspended_by`: Hana 1, org 2, partner 4) and the legacy `status` `active`, which a
   trigger keeps equal to `suspended_by != 0` (`403 app_suspended`). The key's prefix names its scope's environment
   (`403 scope_conflict` otherwise; the 0006 triggers refuse such a row, so only a direct edit of `app_keys` reaches
   this check). Test and live apps never share a scope: `scopes` holds one environment per scope (D51).
3. Caller rule above (`403 origin_not_allowed`).
4. The per-IP limit (`429 rate_limited` + `retry-after` seconds; limiter failure `503 rate_limiter_unavailable`).

The app's relay quota (plan `per_minute` / `per_day`) is not part of the gate: each relay endpoint asks it last, after
the body, token, nonce, session-signature, scope and session checks and right before the relay (`appQuota`, D100). The
publishable key and the `Origin` / `x-hana-parent-origin` headers are public, so a request that fails a check never
spends the quota every user of the app shares (security sweep APIW-1); the per-IP window, asked first, bounds what a
flood can make the checks cost.

A test app's other limits are the vault's, never the API's: no raw signing and no mainnet chains for `pk_test_` (D39).

When a session-pool relay (`/v1/sessions`, `/v1/login`, `/v1/derive`, `/v1/sessions/revoke`) is about to be sent on a
scope whose `scopes.first_session_at` is NULL, the API sets it, beside the relay (no added latency; with an execution
context it finishes after the response). At the attempt, not the success, so a relay whose answer fails or is lost still
marks the scope. Once that relay settled (whatever its outcome) it also writes the app's `session_markers` row
(migration 0009): a second, independent sign, so one lost write never leaves the waiver open. A failure of either is
logged as `first_session_write_failed` (`what` `scope` / `marker`); the scope's is retried by the next attempt. They
are the signs that end the `no_session` waiver of guarded changes, which is decided inside the announcement's own SQL:
no `first_session_at`, no other origin of the scope ever in force, no vault share, session marker or identity row for
the scope's apps (`scripts/lib/admin-sql.ts` `noSessionWaiver`; the legacy `usage` rows until batch C4, D220).

## Rate limits

Two kinds of counter (D95):

- **Global, exact**: fixed windows in `RateLimiter` Durable Objects; a hit counts only if every window checked has
  room. The day window is the UTC day. Every limit below is this kind unless marked *per location*.
- **Per location, approximate** (*per location* below): Cloudflare's Rate Limiting bindings (`ratelimits` in the
  generated wrangler config, `src/vault/limits.ts`). Each Cloudflare location counts on its own from a locally
  cached count, with no network hop; counts sync in the background, so a burst can briefly pass the limit, and a
  client served from two locations gets the limit in each. Used only for the vault endpoints' and the identity
  token's flood limits. A
  refusal's `retry-after` is the binding's period (60 s): the binding doesn't say when its window ends.

The per-IP subject is the IPv4 address or the IPv6 /64 (`src/ip.ts`).

| Endpoint | Per IP | Per app | Other |
|---|---|---|---|
| relay kind: `/v1/sessions`, `/v1/derive`, `/v1/sessions/revoke`, `/v1/login` (one shared window) | plan `per_ip_minute` (window `<appId>:minute`), before any check | plan `per_minute` and `per_day`, counted only for a request that passed every off-chain check, right before the relay (D100) | a refused or failed request never spends the app's quota; one the check before a new wallet refuses gives its place back (D1242) |
| link relays (L): `/v1/link` (adds) and `/v1/link/cancel`, `/v1/link/unlink` (removals), each kind its own windows (D232; provisional) | adds 5/min (window `<appId>:link:minute`), removals 10/min (`<appId>:link-change:minute`), before any check | adds 30/min, 1000/day (`app:<appId>:link-adds`), removals 60/min, 2000/day (`app:<appId>:link-changes`), counted only for a request that passed every check | a flood of adds never uses up a cancel's windows; never the relay quota |
| a passkey proof at `/v1/login` (D972; only with `PASSKEYS = "on"`, which only the manifest's `passkey` block sets: sandbox-dev's since D1068). The link routes and the removal routes take the address's block and the open-relay slots too, never the first-time limit (their sections) | **first-time** proofs (every registering proof, and a proof from a passkey with no `passkey_seen` row for the app): 30 an hour across apps (the Tech Lead, 2026-12-07; window `passkey-first:hour` on `ip:<ipSubject>`). After 3 verifier mismatches in a clock hour (`passkey-mismatch:hour`): every passkey proof from the address refused for an hour (marker `passkey-mismatch-block`) | first-time proofs: 100 an hour and 500 a UTC day (subject `passkey-first:<appId>`, windows `hour`, `day`; to be confirmed with each partner at onboarding); verifier mismatches in a clock hour (subject `passkey-mismatch:<appId>`): from the 5th the event says `overThreshold`, **nothing is stopped** (the automatic stop waits for the contract piece: "A verifier mismatch" under `POST /v1/login`); open relays: 20 for the app (subject `passkey-open:<appId>`, lease `open`), and open relays plus the last hour's mismatches 3 per IP address (lease `passkey-open`), for every passkey relay, `reason: "passkey_busy"`; each is a lease of 180 s from the reserve, given back when the relay ends (a passkey relay's own deadline is 150 s) | counted just before the relay, after every check, and before the app's relay quota (taken back when the quota refuses); a proof the contract then refuses stays counted. `429 rate_limited` + `reason: "passkey_first_time"` + `retry-after`; `503 rate_limiter_unavailable` if a limiter can't be reached. Figures in `src/passkey/limits.ts`, provisional (D972) |
| key exports: `/v1/login` from `AUTH_ORIGIN` | — | — | 3 per hour per user path per app (subject `export:<appId>:<hex sha256(path)>`, window `export:hour`), counted once the token and nonce are verified, before anything is relayed (D59) |
| `GET /v1/app` | plan `per_ip_minute` (own window `<appId>:config:minute`; a Journear page's own read, the vault's or the auth pages', counts in `<appId>:config:hana:minute` instead, D912) | — | never touches the relay quota |
| `POST /v1/vault/share-status` | 600/min across apps, *per location*, before the app lookup (binding `VAULT_STATUS_IP_LIMIT`, key `<env>:vault-status-ip:<ipSubject>`) | — | 30/min per share, *per location* (binding `VAULT_STATUS_SHARE_LIMIT`, key `<env>:vault-status-share:<appId>:<hex>`), after the body check; not counted in the vault windows below (D690) |
| vault endpoints | 60/min, *per location* (binding `VAULT_IP_LIMIT`, key `<env>:vault-ip:<appId>:<ipSubject>`) | 10 × plan `per_minute` (`vault:minute`), global | share actions: 10/min per share, *per location* (binding `VAULT_SHARE_LIMIT`, key `<env>:vault-share:<appId>:<hex>`); asked in turn: IP, then app only once the IP accepted, then (after the body check) the share (D95). `/v1/vault/consents*` count in the same window (their share's, or in `'none'` mode the session key's) |
| `/v1/identity/token` (I, D176) | the vault endpoints' 60/min binding, before the body | its own windows on `app:<id>`, never `vault:minute`: `identity:minute` 10 × plan `per_minute`, `identity:hour` plan `per_day` (at most 100 000), sliding, counted after every other check | per session key 10/min, *per location* (`IDENTITY_SESSION_LIMIT`, key `<env>:identity-session:<appId>:<hex sessionPk>`), after the signature; per account root 30/min, *per location* (`IDENTITY_ROOT_LIMIT`, key `<env>:identity-root:<scopeId>:<hex sub bytes>`); per scope `identity:hour` 2 × the app's (`identity:scope:<scopeId>`, sliding); then global on `identity:global`, sliding: a hard breaker of 1 000 000/h (`503 identity_busy`; `IDENTITY_GLOBAL_HOURLY_MAX` overrides; ≥ 10 × any app's ceiling) and a soft line at 100 000/h that only logs `identity_volume_alert`. A refusal by a later window takes the hit back from the earlier ones |
| `/v1/near/relay`, `/v1/near/activate` (N) | 30 relays / 10 activations a minute across every app (the app gate's windows `near-relay:minute`, `near-activate:minute`), before the body | relays 120/min and `near.relay.perAppPerDay` (5000; sandbox-dev 2000) a day; activations 60/min and `activationsPerAppPerDay` (200; sandbox-dev 300) a day | per sender 10/min and `near.relay.perSenderPerDay` (100) a day; per directory user 200 relays, 2 activations a day; per account id 5 activation requests a minute; across the env `relaysPerMinute`, `relaysPerDay`, 300 activation requests a minute and 1000 activations a day; the app's and env's daily NEAR budgets: "NEAR relay" |
| `/v1/wallets/record` (W) | the vault endpoints' 60/min binding, before the body | the vault endpoints' `vault:minute` (10 × plan `per_minute`) | one per login by design (the vault never retries); a replay changes no row |
| login relay | writes 40/min, reads 120/min (about 5 writes per linking login, D267) | — | not per app |
| `/v1/owner-actions`, `ConsoleRpc.ownerAction` (one limiter: the RPC's `clientIp`) | 10/min | per scope 10/min, 20 a UTC day (`owner-actions:scope:<scopeId>`), `propose_change` only | `propose_change`: per owner identity 2/min, 4/day (`owner-actions:owner:<hex sha256(provider#sub)>`: the scope's windows divided by the contract's `MAX_OWNERS`, so no owner can use up its co-owners' proposals, D236), then per scope, then global 20/min, 200/day (`owner-actions:global`). `execute_change` (no auth): its own 10/min, 50/day per scope (`owner-actions:execute:<scopeId>`), then global. The safety budget, `cancel_change`, `remove_client` and `disable_shared_login`: none of those; 5/min, 20/day per owner identity (windows `safety:minute`, `safety:day`), then 25/min, 100/day per target scope (`owner-actions:safety:<scopeId>`: the contract's `MAX_OWNERS` = 5 owners at their own cap), then a spend-bound ceiling of 100/min, 1000/day (`owner-actions:safety-global`). Counted only after every off-chain check passes, the owner proof against the target scope's on-chain owners included; a request a later window refuses is taken back from the earlier ones (D100, D236). A refusal writes an `owner_cap` security event, once per window |
| `/v1/health`, `GET /vault` | — | — | — |
| `GET /v1/home/config` (H1) | 60/min (`home:config:ip`), after the origin check | — | — |
| `GET /v1/home/apps` (H2) | 30/min (`home:apps:ip`); the full answer (`&all=1`) also 12/min (`home:apps:all:ip`, D922) | — | 60/min per Home key (`home:apps:key`); a search (`?q=`) also 10/min per Home key (`home:apps:search:key`, D500); the full answer also 6/min per Home key (`home:apps:all:key`, D922) |
| `GET /v1/home/devices` (H9) | 30/min (`home:devices:ip`) | — | 60/min per Home key (`home:devices:key`) |
| The three `POST /v1/home/*/revoke` (H9) | 30/min (`home:revoke:ip`, shared by the three) | — | 30/min per Home key (`home:revoke:key`, shared) |
| `POST /v1/home/link/cancel` (D902) | 10/min (`home:link-cancel:ip`) | the account's link changes, shared with `/v1/link/cancel` and `/unlink` (`link-root:<scope>:<root ik>`, 10/min, 100 a day) | 5/min per Home key (`home:link-cancel:key`) |
| Later `/v1/home/*` (via `homeGate`; each passes its own window names) | the endpoint's per-IP limit, before the header is read | — | the endpoint's per-Home-key limit, after the signature |

Seeded plan `free`: `per_minute` 60, `per_day` 5000, `per_ip_minute` 20.

## Endpoints

### `GET /v1/health`

No auth, no limits, `access-control-allow-origin: *`. → `200 {"ok": true, "env": ENV_NAME, "signer": SIGNER_ACCOUNT, "hotDb": 9, "capabilities": {"createProof": true}, "usageCapture": true | false, "build": "0485faa1c2d3" | null, "requestId"}`.
`hotDb` is the hot-DB migration the build needs (`apps.ts` `HOT_DB_SCHEMA`; 6 from batch C3, 9 from batch C4 (the
session markers it writes), absent before): the admin CLI refuses guarded proposals on `--remote` until the deployed
API reports ≥ 6, and announcements until it reports ≥ 9.

`usageCapture` (H11, D596): whether this API has its `USAGE_DB` binding and writes usage events; `deploy-check` fails a
production env when it is false. `capabilities` (L, D250): what this build does that deploy tooling checks; `createProof: true` (`/v1/sessions` requires
and relays create_session's proof of possession, D137). `deploy-contract --upgrade` refuses without it.

`build` (D384, added 2026-11-05; older readers ignore it): the build id the Worker was deployed with, the commit's
first 12 hex characters plus `-dirty` when the tree had uncommitted changes (`@hana-id/env/build-id`); `null` when
the Worker was deployed without `pnpm --filter @hana-id/api run deploy` (the var `HANA_BUILD` is set only by that
script, the shared wrapper `packages/env/src/stamped-deploy.ts`, D406, never by `gen`) or the var isn't an id. `deploy-check <env>` compares it with
the page Workers', their bundles' and the issuer's (`docs/operations.md` "Checking a deploy").
### `GET /v1/governance` · G

No auth, no limits, `access-control-allow-origin: *`, `cache-control: public, max-age=10`. Read-only: it reads
hana-signer's views (`get_config`, `get_governance`, `get_key_changes`, `get_issuer("google")`), the signer's
`view_access_key_list`, Google's JWKS (the token-check cache, `@hana-id/oidc` `publishedKeys`) and the JWKS
cron's D1 tables, and sends no transaction. One snapshot per isolate serves every request for 10 s (concurrent misses share one read); `readAtMs`
says when it was taken, so countdowns are the reader's (`executableAtMs − now`).

This is the machine-readable source batch C's admin portal ("Security & monitoring", the pending-upgrades page;
D83, D86) and operators read for the contract side of governance (the portal reads the same snapshot over the service
binding: `AdminRpc.governance`, `AdminRpc.pendingUpgrades`, `ConsoleRpc.pendingUpgrades`, C14); the watchdog's heartbeat, verdicts, actions log and
alerts come from the watchdog service's `GET /status` / `GET /alerts`, never from here. The API runs on Hana's main
Cloudflare account, so a reader that must not trust it reads the same views through its own RPC
(`docs/contract-interface.md` "Monitoring hand-off" lists them).

→ `200`:

```jsonc
{
  "signer": "hana-signer-dev1.testnet", "env": "sandbox-dev", "readAtMs": 1800000000000,
  "stateVersion": 2,
  "paused": false,
  "unpausedAtMs": 0,                                // the last unpause (0: never)
  "changesUnlockFloorMs": 0,                        // no execute_change before this (each unpause re-arms the scope timelock)
  "sessionsValidFromMs": 0,                         // sessions opened before this can't derive (owner's session floor)
  "delays": {
    "issuerKeyDelayMs": 120000, "governanceDelayMs": 60000, "changeDelayMs": 60000,
    "pendingIssuerKeyDelay": null,                  // a decrease: {"valueMs", "effectiveAtMs"}
    "pendingGovernanceDelay": null, "pendingChangeDelay": null
  },
  "issuers": [{ "provider": "google", "activeKids": ["a1b2"], "jwksKids": ["a1b2", "c3d4"] }],  // jwksKids null: JWKS unavailable
  "keyChanges": [{
    "id": 7, "provider": "google", "kid": "c3d4", "op": "Add",  // or "Remove"
    "by": "hana-signer-dev1.testnet", "proposedAtMs": 0, "executableAtMs": 0,
    "due": false,                                   // executableAtMs has passed: anyone may execute (unless paused)
    "jwks": "match"                                 // Add: match | mismatch | absent; Remove: absent | present; unknown without a JWKS
  }],
  "watchdogs": [{ "accountId": "hana-id-watchdog-dev1.testnet", "confirmFromMs": 0, "canConfirm": true }],
  "keysSlowUntilMs": 0,
  "updaterKeys": ["ed25519:…"],
  "updaterMethods": ["set_issuer_key", "propose_issuer_key_removal", "execute_issuer_key_change"],
  "signerAccessKeys": [{                            // null when the RPC didn't answer
    "publicKey": "ed25519:…", "kind": "function_call",   // or "full_access"
    "receiverId": "hana-signer-dev1.testnet", "methodNames": ["…"], "allowanceYocto": "1000000000000000000000000",
    "updaterKey": true,                             // listed in get_governance().updater_keys
    "updaterPermission": true                       // exactly the updater methods, receiver the signer, allowance ≤ 1 NEAR
  }],
  "pendingUpgrade": { "codeHash": "8Tf3…", "proposedAtMs": 0, "executableAtMs": 0, "due": false },  // or null
  "pendingOwner": { "owner": "…", "acceptableAtMs": 0, "due": false },                              // or null
  "pendingWithdrawal": { "receiver": "…", "amountYocto": "…", "executableAtMs": 0, "due": false },   // or null
  "pendingConsoleAudiences": [{ "provider": "google", "aud": "…", "effectiveAtMs": 0 }],
  "pendingSharedClients": [],
  "updater": {                                      // the JWKS cron (null when D1 failed)
    "lastRuns": [{ "provider": "google", "atMs": 0, "outcome": "ok", "code": null, "summary": { "proposed": [], "…": [] } }],
    "proposals": [{ "provider": "google", "kid": "c3d4", "op": "Add", "changeId": 7, "proposedAtMs": 0, "cancelledSeenAtMs": null }]
  },
  "requestId": "…"
}
```

What the portal derives from it (the API raises no alert): a `keyChanges` entry with `jwks` `mismatch` or `absent`
(Add) or `present` (Remove); `due` changes not executed; `paused`; any `pendingUpgrade`, `pendingOwner`,
`pendingWithdrawal`, delay decrease or console-audience addition; a `full_access` key, or a function-call key without
`updaterKey` and `updaterPermission`, on the signer outside sandbox-dev; `updater.lastRuns[].outcome` other than
`ok`, and `updater.proposals[].cancelledSeenAtMs` (a proposal of ours was cancelled). `summary` is the run's
`SyncResult` (`issuer-keys.ts`).

| Status | Code | When |
|---|---|---|
| 502 | `near_unavailable` | a contract view failed (also a contract still on v1, which has no `get_governance`) |
| 502 | `bad_contract_result` | a view answered in a shape this code doesn't know (nothing partial is reported) |

### `GET /v1/app`

Headers: `x-hana-key`; from a Hana page also `x-hana-parent-origin`. Gate kind `config`. No transaction.

→ `200`:

```json
{ "name": "string", "scopeId": "string", "signer": "string",
  "google": { "clientId": "string", "mode": "own" | "shared" } | null,
  "loginMethods": ["google", "email", "passkey"], "email": { "aud": "email:<scopeId>" },
  "serverTimeMs": 0, "autoApprovePolicy": {} | null, "rawSign": "off" | "approval", "mainnetDemo": false,
  "logoUrl": "https://<files.origin>/logos/<app id>/<sha256 hex>.png" | null,
  "identityEmail": "off" | "on_request" | "at_login",
  "walletChains": ["stellar", "evm", "near", "solana", "sui"],
  "consent": "active" | "revoked" | "unknown",
  "partnerLabels": [{ "id": "pl_…", "changeId": "lc_…", "version": "journear-labels/1", "sha256": "<64 hex>",
                      "text": "<the document>", "effectiveSince": 0, "previousEffectiveSince": 0 | null }],
  "otherApps": { "count": 0, "names": ["string"] },
  "timings": { "totalMs": 0, "phases": {} }, "requestId": "string" }
```

`earlyAddresses` (instant sign-in, D982; docs/instant-signin-spec.md "Off switches"), only for `Origin: VAULT_ORIGIN`
and only `true`, present only when the app's own switch (`apps.early_addresses`, `app:settings <app> --early-addresses
on`) and the env's switch (`env_settings.instant_signin`, `instant-signin:on`) are both on: the vault may then send this
app's partner page a returning person's confirmed addresses before the key arrives. Absent everywhere else (a partner
page's read, the export window's, either switch off, a failed read), which the vault takes as "no". Read in the same D1
statement as the app's settings (no extra statement). On a D1 without migration 0040 (a "no such column/table"
error) the API runs the old statement instead and leaves `earlyAddresses` (and `instantSignin`) out; any other
failure still answers 503.

`instantSignin` (D988 point 1), only for `Origin: VAULT_ORIGIN` and only `true`: the env's switch is on, whatever the
app's own setting. The vault then runs instant sign-in's check and shows the early addresses in Journear's own sign-in
window for every app; it sends them to the partner's page only when `earlyAddresses` is `true` too. Absent when the
switch is off, on a partner page's read, on a failed read or without migration 0040; read in the same statement.

`earlyClose` (D990, the early close of the sign-in window), only for `Origin: VAULT_ORIGIN` and only `false`: staff
turned the env's early close off (`env_settings.early_close` = 0, `admin <env> early-close:off`). The vault then
keeps the sign-in window to its last word, as before D990. Absent when the switch is on or was never set (on by
default), on a partner page's read, and on a read that fell back to the statement before 0040; the vault takes a
missing field as on. Read in the same statement; reading it needs no migration (no row can exist before 0043). So
that a change reaches a page already open, the vault reads GET /v1/app once more as a sign-in starts when its last
answer is 10 s old or more (architecture.md "Instant sign-in step 1").

`lateMatch` (D995, sign-in step 4: a returning Google user's sign-in doesn't wait for the email match), only for
`Origin: VAULT_ORIGIN` and only `false`: staff turned it off for the env (`env_settings.late_match` = 0, `admin <env>
late-match:off`). The vault then waits for the issuer's google-match on every Google sign-in of an app with email
login, as before D995. Absent when the setting is on or was never set (on by default), on a partner page's read, and
on a read that fell back to the statement before 0040; the vault takes a missing field as on, and only an exact
`false` as off. Read in the same statement; reading it needs no migration (no row can exist before 0045). A page
already open follows a change through the same re-read as `earlyClose` (architecture.md "Sign-in step 4").

`otherApps` (D912), only for `Origin: VAULT_ORIGIN`: the other apps that use this app's wallet (its scope), for the
sign-in and approval windows' "This wallet is also used on N other apps." `count`: the scope's other apps that are not
deleted, not suspended, have had a sign-in (`first_login_at`, as Passport Home lists apps to people outside the scope,
D462) and have a web address in force (`active_from <= now`); 0 when the app is alone. `names`: the
first 5 of them (`OTHER_APPS_NAMES_MAX`, core's bound too), oldest first, as stored (the vault and the windows cut them
as Passport Home does). One D1 statement on every read (no cache; phase `otherApps` in `timings`); a failed read leaves
the field out (log `other_apps_unavailable`), which the vault takes as no answer. Never on a partner page's read or the
export window's: the partner page must not learn which apps share its users' wallets.

`oneWallet` (D1231), only for `Origin: VAULT_ORIGIN` and only `true`: the check before a new wallet decides in this env
(the switch is `on`; `POST /v1/login` "The check before a new wallet"), so the vault may send a Google sign-in with
`ahead` instead of waiting for `google-match`. Absent in every other state and when the switch can't be read.

`partnerLabels` (D894), only for `Origin: VAULT_ORIGIN` and only when the API's `PARTNER_LABELS` var is `"on"` (manifest
`partnerLabels.enabled`; off in every deployed env, so the field is absent there): the partner label documents in force
for this app now: each entry of the app's org and scope that lists this app, its newest version in force (announced
and `appChangeDelayMs` passed, no review hold, not blocked), not removed, and no staff switch off (the entry's, the
org's, everyone's). Nothing proposed, announced, held, blocked or of another org. `text` is the partner's document
exactly as proposed; `sha256` its UTF-8 bytes' hash; `effectiveSince` when this version took effect; `previousEffectiveSince`
when the version it replaced did (null for a first one). At most 16; one D1 statement on every read (no cache; phase
`labels` in `timings`); a failed read leaves the field out (log `partner_labels_unavailable`). Readers re-hash and
re-parse it (packages/web `verifyDeliveredLabels`); the vault passes the checked texts to the approval window only while
its read is under 10 s old (D896), and the window parses them again before showing a label for a request that matches one
exactly (D896).

`consent` (H4, D465, D511), only for `Origin: VAULT_ORIGIN` with `x-hana-consent: b64url(consentId)` (allowed in the
preflight): the consent's status for this app, one uncached D1 statement, no extra limit. `active`: not revoked, before
its `expires_at`, its share (if any) live as unlock judges it (not revoked, before `idle_until` and `min(abs_expires_at,
created_at + session_ttl_ms)`, the app still keeping logins, the origin still allowed), and, when it has a share, a
person's press on that share within the last `min(idle_ttl_ms, 2 h)` (`now < (last_approved_at, or created_at for a share
from before migration 0038) + that`; D971). `idle`: everything `active` needs except that press: the consent stands, but
the vault auto-signs nothing on it and shows each request in the approval window, ending nothing (`docs/security.md`
"Auto-approve needs a person every 2 hours"); the next approval's touch makes it `active` again. A consent with no share
(a sign-in that isn't saved) is never `idle` here: the API stores no time for it, and the vault applies the same rule
from its tab's own memory. `revoked`: otherwise,
including a share row already pruned. `unknown`: no such consent in this app, or a malformed id (no D1 read). Left out without the
header, from any other origin, and when D1 can't be read (not `unknown`: log `consent_status_unavailable`, so a blip
can't make a vault drop a consent). Older vaults never send the header and see no difference.

`share` (H9, D662), only for `Origin: VAULT_ORIGIN` with `x-hana-share: b64url(shareId)` (allowed in the preflight): `revoked`
when the share is gone, revoked (the device, Hana Home's "Sign out this device"), the app no longer keeps logins, or its
origin is no longer allowed; else `live`. Time-based ends (idle, absolute) are not reported: they stay the vault's own and the
next unlock's or touch's (D55). One uncached D1 statement. Left out without the header, for a malformed id, from any other
origin, and when D1 can't be read (`share_status_unavailable`). The vault sends it on every `GET /v1/app` it makes and ends
the session on `revoked`, as a touch's 410 does; nothing else changes anything (D539: the read slides nothing). Since D680
an app with a policy relies on this read for its share check, about once a minute in an active tab (every 5 minutes once
idle, D684); every other share check uses `POST /v1/vault/share-status` (D690), with this read as its fallback. One read
costs at most 8 D1 statements and about 15 rows read for an app with one origin (D684; one more since D915, the
settings read joining the app's scope). The vault (H5, D530–D535)
sends it whenever it holds a consent, on its existing 10-second read, and treats `unknown`, `revoked` or a value of another
shape as stated in `docs/security.md`: `revoked`/`unknown` clear the consent, `idle` keeps it, a missing field is no
answer (a vault from before D971 reads `idle` as no answer: it auto-signs nothing and asks in the approval window).

`identityEmail` (D411): the app's `identity_email` setting (migration 0014; `off` before it): the vault asks the user to
share their address at the first login (`at_login`), only from `requestEmailSharing()` (`on_request`), or never.
`walletChains` (D755, D759): the chains this API takes in the export window's `exportChain` and in `POST
/v1/wallets/record`'s `wallets`; `["stellar", "evm", "near"]` since `feat/near-directory`, plus `"solana"` since D1099 only where
the env's Solana switch is on (`SOLANA_WALLETS` `"on"`, which gen-wrangler writes from the manifest's `solana` block;
an API of that build requires migration 0052 either way), plus `"sui"` (last) only where the env's Sui switch is on
(`SUI_WALLETS` `"on"`, from the manifest's `sui` block; migration 0053 either way). Older APIs omit it, and a page treats anything
but an array naming `near` as Stellar and EVM only (core `apiTakesNear`), and anything but an array naming `solana` as
no Solana (`apiTakesSolana`), `sui` likewise (`apiTakesSui`): the export window then sends no `exportChain` for that export, and the vault no record of
that chain, so a page deployed ahead of the API never sends a value the API refuses.
`mainnetDemo` (D428): `true` only when the Worker's env is a dev env on testnet (`isDevEnv(ENV_NAME)`, `NETWORK =
`mainnetDemo` (D428; a pk_test_ app's response also carries a phase `prices` when the demo is on, D436): `true` only when the Worker's env is a dev env on testnet (`isDevEnv(ENV_NAME)`, `NETWORK =
testnet`), the app's scope is `test` and Hana staff set `apps.mainnet_demo = 1` (migration 0013); otherwise `false`,
also when the column is missing (0013 not applied) or its read fails (`src/mainnet-demo-setting.ts`). It is read beside
the settings row. The vault re-reads it, on the same 10 s bound as `rawSign`, before every mainnet request of a test
app, and honours it only in a dev testnet build of its own; the cap and what can be valued are the vault's
(`docs/mainnet-demo-and-key-export-spec.md`).

`mainnetDemoPrices` (D436, only when `mainnetDemo` is `true`; absent otherwise): the book the vault values requests
with:

```json
{ "atMs": 1794268800000, "assets": {
    "ETH": { "usdMicros": "2251798500", "source": "live" },
    "XLM": { "usdMicros": "155400", "source": "live" },
    "USDC": { "usdMicros": "1048950", "source": "live" },
    "EURC": { "usdMicros": "1165500", "source": "live" },
    "SOL": { "usdMicros": "56112000", "source": "live" },
    "SUI": { "usdMicros": "1617000", "source": "live" },
    "S": { "usdMicros": "25935", "source": "live" },
    "USDT": { "usdMicros": "1049790", "source": "live" } } }
```

Exactly these eight assets (SOL and SUI since M3a, D1167; S, Sonic's coin, and USDT for Sonic mainnet, CoinGecko ids
`sonic-3` and `tether`; the vault refuses a book with any other set, so a four- or six-asset answer from an older API
is the fixed table, as an eight-asset answer is to an older vault). CoinGecko is asked for all eight in one call; each
asset falls back to the fixed table on its own. A token is valued at its price asset's entry (wS at `S`, WETH on Sonic
at `ETH`); there is no entry per token. The vault tells an SDK from 0.10.0 the whole book, and an older one only the four-asset view (ETH, XLM, USDC, EURC): a
0.9.0 SDK drops any other book.

`usdMicros` is USD × 10⁶ in decimal. `source` is `live` (`src/mainnet-demo-prices.ts`: CoinGecko's price × 1.05, rounded
up, clamped per asset to its floor and ceiling) or `fixed` (`@hana-id/core`'s table, per asset, when no live price is
usable); `atMs` is the oldest live price's own time, or `null` when every asset is fixed. Prices are fetched at most
once per isolate per 5 minutes (Cache API too, so per colo where it is available; its key is `…/v3` since the eight-asset
book, so an entry cached by an older build is never read) and a price older than 15 minutes
isn't used; a request with nothing cached waits at most 1.2 s for a refresh, then answers the table with the refresh
continuing in the background. CoinGecko isn't called for any other request, or outside a dev env on testnet. The
vault re-checks a book with `parseMainnetDemoPrices` (band and age) and treats anything it refuses as the fixed table.

`logoUrl` (C11, D305): `<FILES_ORIGIN>/<apps.logo_key>`, or `null` when the app has no logo or the env has no files
origin (no dashboard blocks). Read from the gate's row (no extra query). The vault passes it to the auth pages
(`packages/web`), which show it beside the app's name only from the files origin their build pins; older clients
ignore it.

After the gate, the settings and `login_methods` rows (D1) and the registry read run side by side (D261), and both are
awaited before any answer, on every path. The registry read is `get_scope`, then `get_config` only when the scope
needs a shared client (the app has no `google_web_client_id`, the scope has no Google client and allows shared
login; cached 60 s, one read in flight per isolate). A failed `get_config` counts only where the shared client is
used. Like every contract view the API makes, each gives up after 8 s ([Timings](#timings) below), so a stalled node
answers `502 near_unavailable` instead of holding the request; the vault asks once more (`packages/web`
vault/login.ts).
`timings`: `pk_test_` apps only ([Timings](#timings)).

`loginMethods` (L, D231) is what the app's D1 `login_methods` enables (migration 0010; `'google'` by default, read
here, never in the gate; a database before 0010 reads as Google-only) and the scope can serve on chain, in the order
google, email: Google as below; email only with the scope's client `("email", "email:<scopeId>")`, then `email:
{aud}` is present. **`google: null` means one thing: the app's `login_methods` don't list Google** (`["email"]`). An app
that lists Google and has no usable Google client is `409 no_google_client`, with email on too: the wallet page and the
sign-in window open an app without Google by email alone, so a missing client must never look like one. An app without
Google whose scope has no email client is `409 no_login_method`. The vault checks the pair (`isAppConfig`,
`packages/core/src/api-types.ts`): `google: null` only with `["email"]`, a client exactly when the list has `google`,
and refuses every other mix. It offers email in the popup only with `email.aud = "email:<scopeId>"` in an env whose
bundle pins an email issuer.

An **email-only app** (`login_methods` `'email'`, D1228) always gets `google: null`, `loginMethods: ["email"]` and
`email: {aud}`, whatever Google sign-in its scope would still take on chain, and nothing else in the answer names Google.

`passkey` (passkey-spec.md piece 6, P5-a) comes last, and only with all of: this env's `PASSKEYS` var exactly `"on"`
(the manifest's `passkey` block, "Configuration"; sandbox-dev's since D1068), `passkey` in the app's `login_methods` (migration
0048: `'google,passkey'` or `'google,email,passkey'`; written only by staff, `admin <env> app:settings <app> --passkey
on|off`, D1069, for a test app in a dev env on testnet with the manifest's block; the console's switch is piece 7), the scope's own client `("passkey", "passkey:<scopeId>")` in force on chain (a waiting `AddClient` does not
count), and Google available. It adds no other field, and it never makes an app available on its own: with any of them
missing the answer is the one the same app gets without passkeys, field for field, its `409 no_google_client` and
`409 no_login_method` included. Only Journear's vault and pages read this answer (no SDK does); the vault takes such an
answer and passes nothing about it on (the sign-in window is offered Google and email only until piece 6, and no page
is sent a message naming a passkey).

`name`, `serverTimeMs`, `autoApprovePolicy` and `rawSign` are new in B. `autoApprovePolicy` is the policy in force now
(read from D1 on every request, validated and normalized as the vault page inlines it), or null; always null for an
app that shares a wallet (its scope marked as shared, or not created by Journear staff: D915), whatever D1 holds, with an
error log line `auto_approve_policy_shared_wallet` (the app and why, never the policy); an open vault
re-reads it before auto-signing, so a removal takes effect within 10 s without a reload (D62, `docs/security.md`
"Auto-approve policies"). `rawSign` is the app's raw-signing setting in force now (`'approval'` only once a pending
enable has reached `raw_sign_effective_at`; `'off'` when the settings row is missing); an open vault re-reads it, on
the same 10 s bound, before every raw request and refuses once it says `'off'` (D68). The test-app refusals (raw
signing and mainnet chains for `pk_test_`, D39) are the vault's, not the API's. `google`: `own` with the app's `google_web_client_id` if set (it must still be
a client of the scope), else the scope's first Google client; else `shared` with the first shared client in force
when the scope has `allow_shared`.

| Status | Code | When |
|---|---|---|
| 409 | `scope_not_registered` | `get_scope` is null |
| 409 | `no_google_client` | an app that lists Google (with email on or not): `google_web_client_id` no longer in the scope, or no own client and no usable shared client |
| 409 | `no_login_method` (L) | an app without Google: the scope's email client isn't there |
| 502 | `near_unavailable` | registry read failed |
| 503 | `config_unavailable` | the app's settings row or `login_methods` could not be read |

### `POST /v1/sessions` — relays `create_session` (session pool)

Body: exactly the fields below (anything else, `scopeId` and `linkJwt` included, is `400 bad_request`, D250):

| Field | Type | Rule |
|---|---|---|
| `jwt` | string | a Google ID token (three base64url segments) or an email token (JWS JSON, `{…}`, printable ASCII; L), ≤ 7168 chars |
| `sessionPublicKey` | number[32] | Ed25519 public key |
| `expiresAtMs` | integer | in `[now + 60 s, now + 24 h − 60 s]`, for every sign-in method, here and at `POST /v1/login` and `POST /v1/home/login` (D973; `400 bad_request` "expiresAtMs must be at least 1 minute and at most 23 hours 59 minutes from now"; **in an env with longer sessions on** (the var `LONG_SESSIONS = "on"`, from the manifest's `longSessions.enabled`, D1008; not at `/v1/home/login`): `[now + 60 s, now + 7 d − 60 s]` and "expiresAtMs must be at least 1 minute and at most 6 days 23 hours 59 minutes from now"). The contract takes `(block time, block time + 24 h]` and judges by the block's clock a few seconds later, so the edges are refused here, before the relayer pays. Was `(now, now + 24 h + 5 min]` |
| `salt` | number[16..64] | |
| `keyIndex` | integer | `0 ..= 2^31 − 1` |
| `maxUses` | integer | `1 ..= 500` |
| `signature` | number[64] | **required** (L, D137): the session key's proof of possession, Ed25519 over `"hana-id-session-v1:" ‖ u64le(0) ‖ sha256("hana-id-create-v1:" ‖ sha256(session nonce preimage))`; relayed as `create_session`'s `signature` (contract v3 requires it, v2 ignores it) |

The scope is always the app's (D1). Checks after the gate and shape (`400 bad_request`):

1. An email token (L): "Email tokens" below (`401 invalid_token`, `400 unsupported_issuer`, `400 token_expired`,
   `503 issuer_key_pending` + `retry-after: 30`, `401 token_stale`, `502 near_unavailable`, `403 login_method_disabled` for an app whose
   `login_methods` doesn't list `email`, `503 config_unavailable`). A Google token: RS256 against Google's JWKS, `iss` → provider, `exp` + 60 s skew: `401 invalid_token`, `400 unsupported_issuer`,
   `400 token_expired`, `503 issuer_keys_unavailable` (`verifyIdToken`, `packages/oidc`); an `exp` that isn't a
   finite number is `401 invalid_token`. Once verified, `403 login_method_disabled` for an app whose `login_methods`
   doesn't list `google`, whatever its scope takes on chain (D1228; the gate's own row, no extra read). `email`, `email_verified`, `iat`, `hd`, `azp`, `amr` and `auth_time` are
   not read, and one of the wrong JSON type is ignored, not refused (D201). A valid signature's `kid` is recorded once per isolate after the
   response (`issuer_key_observations.first_token_ms`, here and on `/v1/login`; the kid only, never the token).
2. Claim allow-list, always (D271; a Google token only, an email token is held to its own claims):
   `iss azp aud sub iat exp nonce nbf jti auth_time at_hash` (`at_hash` since D342: the hash of an access token issued
   with the ID token, nothing personal), else `400 token_has_pii` with `data: {claim}`, before any chain read that
   takes the request's input (on `POST /v1/login` only `get_config` and `get_issuer("google")`, which take none, may
   already be under way, D979, and since D1040 `get_scope` of the app's own scope for an app with no web client of
   its own, as on the wallet lookup; D1006: and the fetch of Google's published keys, begun beside the gate for any
   request whose `x-hana-key` is shaped like a publishable key, which takes nothing from the request either);
   nothing is relayed.
3. `nonce` equals the session nonce recomputed with `SIGNER_ACCOUNT` and the app's scope (`400 nonce_mismatch`).
3b. (L) `signature` verifies as the proof of possession for exactly these parameters (`401 invalid_signature`): only
   the session key's holder can open a session, and a proof seen once can't open the key with other parameters.
3c. (L, D250) The same request already refused by the chain for `link_pending` or `identity_linked` in this isolate in
   the last 60 s is answered the same way, without a relay. Beside step 4's reads: the session identity's
   `get_identity`, always read since D979 (beside `get_config`), used only once links can exist
   (`get_config().links_open`); a pending member is `409 link_pending` (fails open when it can't be read). The same
   standing is read on `POST /v1/login` and `POST /v1/home/login`.
4. Side by side: client → scope (`403 scope_mismatch` / `unregistered_client` / `unknown_scope` /
   `shared_login_disabled`), `session_key_in_use` (`409 session_exists`), and the governance gate (G, below); read
   failure `502 near_unavailable`. Reported in that order. Inside the client check (D983, `checkClientScope`, also
   used by `/v1/login`, the link routes, `/v1/home/login` and Home's link cancel), `scope_for_client` and `get_config`
   start together and `get_scope` of the app's scope starts once `get_config` names the client a shared one; they are
   judged in that order, as when one waited for the other. An early read that had already failed when the old code
   would have started it is read again then; one failing later is the answer (never slower to fail than before).
4b. The sign-in already has a wallet in the scope (D1231): its own (`get_identity().opened`) or, as an active member,
   its account's. Else `409 wallet_not_open`: a new wallet opens on `POST /v1/login` only, where it is checked against the
   person's other sign-in. Not readable, or links not open on chain: `502 near_unavailable`. In every state of the switch.
5. The app's relay quota (`429 rate_limited` + `retry-after`), counted only here.

→ `200 {"result": {"path", "scope_id", "expires_at_ms", "max_uses", "used"}, "nearTx", "requestId", "supportId"?}`.
`supportId` (C15, D395): the user's Support ID `HANA-XXXX-XXXX`, from the account root of the new session's `path`:
the short form of the `sub` this app's identity tokens carry (`directory/store.ts` `sessionSupportId`; D919): for a
'scope' app (`apps.user_ids`) exactly what the wallet directory stores in `end_users.support_code`, for an 'app' app
its own, what its `end_user_apps` row stores; absent when `USER_ID_KEY` or `IDENTITY_SUB_KEY` is missing or malformed
(or the app's mode is unknown). Never the User ID, a sub or the internal id. Usage event:
`session` (uid from the new session's `path`).
With an email token also `email_usage.email_sessions` (L, copied hourly to the ledger, D233). A failed relay's
email-login panics are answered as in "Relay errors" (`409 link_pending` for a pending member).

**Governance gate (G, `handlers.ts` `chainGate`; also on `/v1/login`, and the pause part on `/v1/derive`).** The
contract would refuse these, so nothing is relayed:

| Status | Code | Body extra | `retry-after` | When |
|---|---|---|---|---|
| 503 | `paused` | `retryAfterS: 60` | 60 | `get_config().paused` (only the owner multisig unpauses) |
| 503 | `issuer_key_pending` | `retryAfterS: 30` | 30 | the token's `kid` is in Google's JWKS (it verified) but not an active key on chain: still in its issuer-key delay, waiting for a watchdog's confirmation or for the cron to execute it (`docs/governance-spec.md` "Rotation and logins" step 3). Also when the contract has no such issuer |

Reads: `get_config` (cached 60 s, 10 s while paused, shared with the scope check) and `get_issuer(provider)`
(cached 60 s; a kid not in the cached set re-reads it at most once per 10 s per isolate, concurrent misses share one
read). Fail open: when either read fails the request goes on and the contract decides (these checks only save the
relayer a doomed transaction). The vault retries an `issuer_key_pending` login once after `retryAfterS` (at most
30 s, with `loginProgress: key_pending` meanwhile), else ends it with `api_unavailable` ("try signing in again"). `revoke_session` works while
paused and is never gated.

### `POST /v1/derive` — relays `derive_key` (session pool)

Body `{sessionPublicKey: number[32], counter: integer ≥ 1, signature: number[64], pk1: "bls12381g1:…", pk2:
"bls12381g2:…"}` (each point < 300 chars), else `400 bad_request`.

1. Ed25519 by `sessionPublicKey` over `"hana-id-session-v1:" ‖ u64le(counter) ‖ sha256("hana-id-ckd-v1:{pk1}:{pk2}")`
   (`401 invalid_signature`). Then pk1/pk2 each one compressed, non-identity point of 48 / 96 bytes, always, as on
   `/v1/login` (`400 invalid_app_key`; D100, security sweep APIW-4).
2. A second request for the same session counter in the same isolate waits for the first.
3. Session pre-check (`src/session-use.ts`, mirrors the contract), on `get_session` (cached 10 s; a cached refusal is
   re-judged on a fresh read):

| Status | Code | When |
|---|---|---|
| 404 | `unknown_session` | no session, or expired. On a v7 contract, with `sessionKeyInUse: true` when the key is still taken (a session the contract cut off, or a revoked one): sign in again with a new session key ("Removing a passkey", below) |
| 403 | `scope_mismatch` | session in another scope |
| 409 | `session_exhausted` | `used = max_uses` |
| 409 | `counter_used` | `counter ≤ used` (replay); body has `nextCounter = used + 1` |
| 409 | `counter_out_of_range` | `counter > max_uses`; body has `nextCounter` |
| 502 | `near_unavailable` | session read failed |

   A counter ahead of `used + 1` is relayed (earlier ones may be in flight).
4. `503 paused` (G) while the contract is paused (`derive_key` panics `Paused`); see the governance gate above.
4b. A session that has never derived (`used = 0`) on a Google or email path (D1231): the path's root must have a wallet in
   the scope (`get_identity().opened`), else `409 wallet_not_open`; not readable, or a path that doesn't parse for the
   scope: `502 near_unavailable`. Such a session was made straight on the contract, past the check of `/v1/login`. A
   session that has derived is not asked about, so a failed key step can be repeated; nor is a passkey's.
5. Only with `BLS_PRECHECK = "1"`: pairing check `e(pk1, −g2) · e(g1, pk2) = 1` (`400 invalid_app_key`).
6. The app's relay quota (`429 rate_limited` + `retry-after`), counted only here.

→ `200 {"result": {"big_y": "string", "big_c": "string"}, "nearTx", "requestId"}`. Usage event: `derive` (uid from the
session's `path`); a revoke's is `revoke` (no uid).

### `POST /v1/sessions/revoke` — relays `revoke_session` (session pool)

Body `{sessionPublicKey: number[32], counter: integer ≥ 1, signature: number[64]}`; payload `"revoke"`. Same checks as
derive, except no `session_exhausted`, and the last usable counter is `max_uses + 1`. → `200 {"result": null, "nearTx",
"requestId"}`.

### `POST /v1/login` — relays `create_session_and_derive` (session pool) · B

One transaction per login. Called by the vault and the export window (`AUTH_ORIGIN`), never by partner pages.

Body: exactly the `/v1/sessions` fields (without the proof of possession) plus `signature: number[64]` (session
signature over counter 1 of the CKD payload), `pk1`, `pk2`, and for email login's automatic link (L, D133)
`linkJwt` (an email token) and `linkImmediate` (a boolean, only with `linkJwt`), and from the export window only
`exportChain` (`"stellar"`, `"evm"`, `"near"`, `"solana"` or `"sui"`, D430, D759, D1099, D1103: a label for the `key_exported` event,
never relayed, not in the nonce or the CKD payload; from any other page `400 bad_request`; an API before D759 refuses
`"near"`, one before D1099 or with the env's Solana switch off `"solana"`, one before D1103 or with the env's Sui
switch off `"sui"`, which is why the export window sends each only when `GET /v1/app` lists it in
`walletChains`). Two more for the check before a new wallet (D1231, below), each `true` or absent and never relayed:
`noGoogleHere` (only with an email token, as `jwt` or as `linkJwt`: its person answered that they never used Google here) and `ahead` (a Google
sign-in only: the page didn't wait for `google-match`). `POST /v1/home/login` takes neither. Any other field:
`400 bad_request`.
Without `linkJwt` the relayed arguments are batch B's exactly; with it, `link_jwt` and `link_immediate` are added, the
signature must be over the **linked CKD payload** `"hana-id-ckd-link-v1:" ‖ sha256(linkJwt) ‖ u8(linkImmediate) ‖
pk1 ‖ ":" ‖ pk2`, and the gas is 250 Tgas. `jwt` is a Google or an email token ("Email tokens" below).

Checks, in order: gate (relay kind) → shape → token (as `/v1/sessions`) → claim allow-list, **always on**
(`400 token_has_pii` + `data: {claim}`) → nonce → in-isolate hold on (key, counter 1) → scope and
`session_key_in_use` side by side → signature over counter 1 (`401 invalid_signature`) → pk1/pk2 each one compressed,
non-identity point of 48 / 96 bytes (`400 invalid_app_key`) → pairing only with `BLS_PRECHECK = "1"` → the app's relay
quota (`429 rate_limited`, counted only for a request that got this far). The governance
gate (G: `503 paused`, `503 issuer_key_pending`, with `retry-after`; see `/v1/sessions`) runs beside the scope and
`session_key_in_use` reads and answers after them. With `linkJwt` (L, D232), after the signature: the link token
verified (an email token of the app's scope, `403 login_method_disabled` / scope codes as for `jwt`), then the link
precheck from fresh chain reads (`get_config`, `get_identity` and `get_account` of both identities), in the contract's
order (`links.rs` `auto_link`): `409 links_unavailable` (the contract is before v3, or the owner hasn't accepted the
pre-v3 wallets, D135), `409 link_pending` (either identity is a pending member), `422 link_refused` with `reason`
`same_identity`, `already_linked`, `both_wallets`, `link_mismatch` (the token's `auto_link` nonce doesn't commit to
this login, its join, the target account's epoch or the mode), `unlinked`, `account_full` or `provider_taken`; then
`409 link_refused` `reason: passkey_root` "A wallet made with a passkey takes no automatic link" when the target
account's root is a passkey (D1061: the contract would make that link; the email issuer mints no such token, and this
refuses one anyway, nothing relayed);
`502 near_unavailable` "We couldn’t read this passkey just now, try again" when a read fails. An export (`AUTH_ORIGIN`) never carries a link (`400 bad_request`). From
`AUTH_ORIGIN` (a key export) the export limit comes right after the nonce check: `429 rate_limited` with
`retry-after` once 3 exports of that user path in that app were counted this hour, `503 rate_limiter_unavailable` if
the limiter can't be reached; nothing is relayed in either case.

**The check before a new wallet (D1231; `src/one-wallet.ts`; off until staff switch it on, `operations.md` "One wallet per
person").** A person who opened a wallet with Google and comes back by email, or the other way round, must not get a second
one. It concerns a Google or email sign-in that NEAR doesn't confirm a wallet for, and every login that carries a link (a
passkey sign-up's backup too), and a sign-in added with `POST /v1/link` ("Adding a sign-in and the check" below, D1234). A login without a link whose wallet NEAR shows is never asked about and never waits, in
any state. When NEAR can't be read, a person who has a wallet is asked about too: the issuer lets in whom it knows. It runs last, beside the
app's quota: both are waited for, and the relay starts only if both said yes. If only the check said no, the request gives its place in the
app's quota back before it is answered (`unhitAppQuota`, D1242): nothing was relayed, and one token sent again and again must not use up what every
user of the app shares. The per-IP window keeps its count. The switch (`one_wallet`, below) says how:

| State | A new wallet |
|---|---|
| `off` | written to `one_wallet_unchecked`, then relayed; not written: refused |
| `report` | the email issuer marks it and says what it would have refused (counted `would:<reason>`); no answer: as `off`, and counted `would:unavailable`. Once the sign-in is on its way to NEAR, which never waits for it, the issuer is asked once more (mode `trial`; not for one that isn't sent, as the quota refuses it) whether it would have had an answer in time, NEAR read included; if not, `would:unavailable` is counted instead |
| `closing` | refused, `503 wallet_check_unavailable`; lasts about a minute while `on` copies the list |
| `on` | relayed only on the issuer's yes |

The issuer is asked over the binding `EMAIL_ISSUER` (`POST /v1/email/wallet-check`, contract in
`packages/console-core/src/one-wallet.ts`): the sign-ins, the account they join, each token's end, a random mark id. It
has 2 s. No binding, no answer in time or an answer outside the contract is a no. After the relay the API reports
`has_wallet` (success, or `ckd_failed`: the session is committed) or `not_sent` (`/v1/email/wallet-result`, tried twice);
for any other end it says nothing, and the mark keeps the person's other sign-in waiting until this one's token has ended.
`not_sent` needs certainty: this request never reached the relay, or no try on any relayer key let a transaction out
(`neverSent`, `relayer-pool.ts`). It is sent only after the check itself has answered, and the whole of it runs on in
`waitUntil` when the caller has gone. Refusals, with nothing relayed, so the same body may be sent again:

| Status | Code | Extra | When |
|---|---|---|---|
| 409 | `other_sign_in_has_wallet` | `method`, `root: "passkey"` for an account made with a passkey | the other sign-in with this address has a wallet here |
| 409 | `other_sign_in_in_use` | `method` | the other sign-in was used here a moment ago and its end isn't known |
| 409 | `google_address_needed` | — | the issuer doesn't know this Google account's address yet |
| 409 | `google_wallet_unknown` | — | a login with an email token where some Google wallet's address isn't known: ask the person, and send the same body with `noGoogleHere: true` after a "No". Not asked when the login joins the wallet that email sign-in already has |
| 409 | `link_pending` | — | the other sign-in waits to be linked |
| 409 | `match_first` | — | `ahead` while the state isn't `on`, for an app with email on: wait for `google-match`, then send without it |
| 503 | `wallet_check_unavailable` | `retry-after: 2` | no certain answer |

While the state is `on`, an app with email **off** also takes an email token as `linkJwt`, only beside a Google session
token, and only when that sign-in joins the wallet the address already has: the person was just told about it and chose to
link. A link that would add the email sign-in to the Google one's account, an email token as `jwt`, or one beside a
passkey is still `403 login_method_disabled`.

**A passkey proof as `jwt` (D972; `src/passkey/`; piece 5 of `passkey-spec.md`, first part; built, behind a
switch, used by no page yet).** Here, and at no other endpoint, `jwt` may be a passkey proof's text: `passkey:`
followed by base64url characters, at most 4096 characters in all (`400 bad_request` otherwise; `POST /v1/sessions`
still answers `400 bad_request` "jwt must be an ID token"). With the switch on it may carry the backup chosen at
sign-up as `linkJwt` ("The backup chosen at sign-up" below); with the switch off a `linkJwt` is refused exactly as
before (`400 bad_request` "A passkey sign-in does not carry linkJwt", or "linkJwt must be an email token" for a
value that is not an email token's form). Its session must end at least 60 s from now and at most 24 h less 60 s
(`400 bad_request`; since D973 the rule of every sign-in method, "`POST /v1/sessions`"): the contract judges the session's end by the block's time. The
relayed arguments are the same, with the proof's text as `jwt`, unchanged.

- **The switch.** Unless the Worker's `PASSKEYS` var is exactly `"on"`: `403 login_method_disabled`, before the
  proof is read. Only the manifest's `passkey` block sets it, and no env's has one ("Configuration").
- **The app's own choice** (switch on; P5-a): the app's `login_methods` must name `passkey` (migration 0048:
  `'google,passkey'` or `'google,email,passkey'`), else `403 login_method_disabled` "Passkey sign-in is not turned on
  for this app"; D1 unreadable: `503 config_unavailable`. Read first, before the stop, the address block and anything
  on chain. The scope's passkey client in force is not the app opting in: in a shared scope it may be there for another
  app, or put there by staff. Google is not required here. As with email, removing a passkey (`/v1/link/retire*`) is
  not gated on it. With the switch off it is not read, and the answer is the switch's.
- **Before anything is read from the chain** (switch on): `503 passkey_relays_stopped` ("Passkey sign-in is paused
  for this app, try again later or use another way to sign in") while the app has a `passkey_relay_stops` row in
  force (no `expires_at`, or one still ahead); `429 rate_limited` while the caller's address is blocked after mismatches. D1 or the
  limiter unreachable: `503 config_unavailable` / `503 rate_limiter_unavailable`.
- **The token step** is replaced by the proof's check (`verifyPasskeyLogin`), run with `@hana-id/core/passkey`'s
  verifier, the one the shared vectors hold equal to the contract's:
  1. `get_passkey_config` (cached 60 s; an addition still waiting counts 60 s after its time has come): the passkey domains
     and web addresses in force. Unreadable, or not in the expected shape (a contract before the passkey change):
     `502 near_unavailable`. An empty list: `403 login_method_disabled`.
  2. The proof, against that list and this Worker's clock. An ordinary proof's record is read with `get_passkey`
     (`cred` and `key_id` as hex), never cached, and only after the proof's claims and both statements passed (the
     signature is checked after the read, under the record's key); with two or more RPC endpoints configured the first two are asked
     side by side and must give the same answer (`502 passkey_record_unconfirmed` "We couldn’t confirm this passkey just now, try again" when they differ,
     `502 near_unavailable` when a read fails, `409 passkey_not_set_up` when there is no record).
  3. The proof's `aud` must be `passkey:<the app's scope>` (`403 scope_mismatch`) and its nonce the SHA-256 of this
     session's nonce preimage (`400 nonce_mismatch` "This passkey sign-in was made for a different sign-in attempt,
     start again").
  4. A margin: the proof must have 60 s left and end 60 s before the contract's one-hour edge
     (`401 invalid_passkey_proof` reason `expired`, `400` reason `expires_too_far` "The passkey sign-in has the wrong time, check the device clock and start
     again").
  Every other refusal: `invalid_passkey_proof` (`401` for `signature_invalid` and `expired`, else `400`) with
  `data: {reason}`, one of the core verifier's fixed codes (`packages/core/src/passkey/errors.ts`); no answer carries
  any part of the proof. The view shapes are this build's assumption until the contract piece exists
  (`src/passkey/chain.ts`).
- **The identity** is `("passkey", "passkey:<scope>", sub)` with `sub` computed from the key the proof verified
  under. The scope check that follows is the usual one: `scope_for_client("passkey", "passkey:<scope>")` must name
  the app's scope (`403 unregistered_client`, `403 scope_mismatch`).
- **The session signature** must be over the **passkey CKD payload** (counter 1), which covers the proof's exact
  text, not the plain CKD payload (`401 invalid_signature`).
- **The backup chosen at sign-up** (D1030, `passkey-spec.md` piece 6 row L; the contract's `signup_link`; switch on
  only). `linkJwt` is the backup's token, **a Google or an email token** (`400 bad_request` "linkJwt must be a Google
  or email token" for anything else, a passkey proof included), and **never with `linkImmediate`**, true or false
  (`400 bad_request` "A sign-up backup takes no linkImmediate": the contract refuses any `link_immediate` with a
  passkey proof). It is relayed as `link_jwt` alone (no `link_immediate`), with the linked login's 250 Tgas. Checked
  before the relay, in this order with the steps above: never from the export window (`400 bad_request`); the token
  verified as a sign-in token of this app (an email token only for an app with email on: `403
  login_method_disabled`), its client in the app's scope (`The link token: …`, the scope codes); a Google token's kid
  active on chain (`503 issuer_key_pending`, the gate checks the backup's kid since the proof names none); the session
  signature over the passkey CKD payload **with the link**, `"hana-id-ckd-passkey-v1:" ‖ sha256(proof) ‖ 0x01 ‖
  sha256(linkJwt) ‖ pk1 ‖ ":" ‖ pk2` (`401 invalid_signature`: a backup added, swapped or stripped); then from fresh
  reads (`get_config`, `get_identity` and `get_account` of the passkey and of the backup), in `signup_link`'s order:
  `409 links_unavailable`; `422 link_refused` with `reason` `not_new_wallet` "A sign-up backup needs a new wallet"
  (the passkey has a wallet, is in an account, or roots one, even an emptied one), `link_mismatch` (the token's nonce
  is not the `signup_backup` nonce of this session and this passkey, `src/session-crypto.ts` `signupBackupNonce`),
  `has_wallet` (the backup has a wallet), `already_linked` (the backup is a member, waiting or active, or roots an
  account); `502 near_unavailable` when a read fails. A registering proof is not required (an ordinary proof of a
  passkey with no wallet in this scope yet takes one too, as the contract does). If the contract refuses after all
  (a race): `422 contract_rejected` with the same reasons (`not_new_wallet` for "A sign-up backup needs a new
  wallet"), never counted as a verifier mismatch. The panic cache's key adds the token's hash. An email backup counts
  as one link in the app's `email_usage`; a Google backup does not. No wallet-directory row and no Support ID, as for
  every passkey sign-in.
- **The brakes** (`src/passkey/limits.ts`, "Rate limits"), just before the relay and after every check: the
  first-time limits (a first-time proof only), then an **open-relay slot** for the address (3) and the app (20),
  taken by every passkey relay and given back when it ends (a verifier mismatch keeps the address's for an hour,
  never the app's). A slot is a **lease**: it ends by itself 180 s after it was taken (counted from the reserve, not the request's start). A passkey login's relay has an overall deadline of 150 s from the reserve (`notAfterMs`: the relayer starts no send, retry or failover after it and cuts every wait to fit; the caller has its answer 5 s after it at the latest, `504 timeout`), so the lease always outlasts the relay it covers. A request that never settles (cancelled by its caller, its Worker evicted) holds its slots for 180 s at most, never the hour. The chain "relay, settle, record a
  mismatch" is handed to `waitUntil` before it is awaited, so a caller who hangs up mid-relay does not stop it for as
  long as `waitUntil` runs (about 30 s after the hang-up; a relay that answers later is not settled and a mismatch
  it ends in is not recorded: `security.md` "Slots nobody settles");
  anything thrown on the way settles the slot as no verdict
  (`429 rate_limited` + `reason: "passkey_busy"` + `retry-after: 5` when none is free). Both are taken back when
  the app's relay quota then refuses. A limiter unreachable: `503 rate_limiter_unavailable`, nothing relayed.
- **A verifier mismatch.** A relay whose failed receipt is the signer's own, `contract_rejected`, and whose text is
  **one of the contract's own passkey refusals** (`PASSKEY_VERIFIER_PANICS` in `src/passkey/limits.ts`: the texts of
  `Refusal::message` in the contract's `webauthn.rs`, written to `src/passkey/verifier-panics.ts` by
  `scripts/passkey-verifier-panics.ts`, less the two about a proof's time, "The passkey proof has expired" and "The
  passkey proof expires too far ahead", and the two that depend on the contract's address list, "The client data
  names a web address that is not allowed" and "The authenticator data names another passkey domain": 33 texts; a
  test fails when the list is stale; D1003, since the contract's passkey check exists). The two about the address
  list are not counted on their text alone, because this API's read of that list is cached for up to 60 s, so an
  address the owner has just dropped can pass here and be refused there. Such a refusal drops the cached read and
  is settled by **a second look at the list** (`passkeyAddressVerdict` in `src/passkey/chain.ts`), made before the
  address's open-relay slot is given back: it is a mismatch, counted like the 33, only when the API had accepted
  the pair from the list in force (not as an addition just come due; said by the verifier of the one read it judged
  the proof against, `pairInForce`, never of the shared cache later), the first two RPC providers each answer
  `get_passkey_config` from a block at or after the one the refusal ran in (the outcome's receipt `block_hash`;
  blocks compared by their own times), the two answers are the same, and the pair is in force in both. Anything
  else writes a `passkey_verifier_mismatch` event whose detail says `counted: false` and a `reason`
  (`address_not_in_force`, `address_newly_in_force`, `address_list_unreadable`, `address_list_one_provider`,
  `address_list_disagrees`, `address_read_before_refusal`, `address_refusal_block_unknown`) and an error log line
  `passkey_address_refusal`: it blocks no address and stops no app. A provider that answers from an older block is
  asked once more after about a second (`addressVerdictTiming`), and only then is the answer
  `address_read_before_refusal`; the whole look ends within 20 s as `address_list_unreadable`. Of an app's uncounted
  events with one reason in a clock hour only the first is left for the admin feed to email (to the security alias
  only); the others are written with `notified_at` set. An env with one RPC provider therefore never
  counts an address refusal. The contract refuses a proof with exactly one of those texts and uses none of them for anything
  else (a test holds the list apart from `src/passkey/signer-panics.ts`, the generated list of every other refusal).
  The session's times, a session key in use, the registry and login-method refusals, the link states, a pause, the
  proof's own time and a text this API does not know therefore never count. The answer is the usual relay error. In
  the background: a `passkey_verifier_mismatch` security event (`{nearTx, overThreshold, threshold, stopped}`), a
  count against the address (the block at the third in a clock hour) and the app, and the cached passkey settings
  dropped. **The fifth for one app in a clock hour writes a stop** (`overThreshold` and `stopped` in its event) that
  ends by itself an hour later (`expires_at`) and never replaces a stop a person wrote. Until 2026-12-09 the list
  was empty and the app's count only alerted.
- **A refusal nobody heard** (D972 T8, D1097): every passkey relay carries a ticket to the relayer, which queues a
  failure naming a transaction that may have run in `passkey_late_outcomes` before it answers. This route takes the
  row when it hears a refusal (state `on_time`) and records it as above; a refusal it never heard (the caller hung
  up and `waitUntil`'s allowance ran out, or the 150 s deadline answered `timeout` after the send) is read from the
  chain and recorded by the cron (below), with `late: true` in the event's detail. The same holds for Home's derive
  and the link and removal routes.
- **After a success** the passkey's `passkey_seen` row is written (or `returned_at` set on the first success of a
  later UTC day). **This route writes no wallet directory row for a passkey's own login** (`end_users`,
  `end_user_identities`), so its answer carries no `supportId`. The directory still holds a passkey's wallet (D1047):
  the vault's `POST /v1/wallets/record` writes the user, the wallets and the passkey as the root row, its `sub` in
  clear, after any sign-in on the path, the passkey's own included; and a backup's login (a Google or email member)
  is a token's, writes the backup's row beside them and carries that user's `supportId`.
  The usage event is written as for every login, and a key export's `key_exported` row (an internal id, no `sub`). The refused-request memory's key for a passkey request is made from the verified content (method,
  scope, `cred`, the key's fingerprint, the nonce), not from the request's text.

→ `200`:

```json
{ "result": { "big_y": "string", "big_c": "string" },
  "session": { "scope_id": "string", "expires_at_ms": 0, "max_uses": 0, "used": 1 },
  "nearTx": "string", "timings": { "totalMs": 0, "phases": { "app": 0, "…": 0 } }, "requestId": "string",
  "supportId": "HANA-XXXX-XXXX" }
```

`session` is informational; `timings` is there for `pk_test_` apps only (see "Timings" below). `supportId` (C15,
D395; optional, additive) is the user's Support ID from the account root whose path the session opens: a member's
root, or with an automatic link the root the link precheck judged (case A: the link identity's account root; B and C:
the session identity's), as the short form of the `sub` this app's identity tokens carry (D919): the code
`end_users.support_code` holds for a 'scope' app, the app's own (its `end_user_apps` row's) for an 'app' app. Absent
when either key is missing or malformed,
or when the login's `get_identity` standing read failed (the fail-open guess). It is worked out in memory (no read,
no write) while the relay is out (since 2026-12-09) and answered only on success, as before. The vault keeps it with the session
(`hana_status.supportId`, `docs/integration.md`). Failures, by the
failing receipt's executor:

| Status | Code | Meaning |
|---|---|---|
| 422 | `contract_rejected` (+ `reason: "session_key_in_use"` for that panic) | signer receipt failed; nothing was created |
| 409 / 422 | the email-login panics (L): `links_unavailable`, `identity_linked`, `link_pending`, or `contract_rejected` + a link `reason` ("Relay errors") | signer receipt failed; nothing was created |
| 422 | `ckd_failed` + `session: {used: 1}` | MPC receipt failed; the session **is** committed with its one use spent |
| 502 | `near_error` | another receipt, or none identified |

Usage event: `login` (uid from the login's path on success; `ckd_failed` is a rejected, relayed event: its gas was
burnt). An export's success (`AUTH_ORIGIN`, D430) also writes a `key_exported` row in `user_events` after the answer:
the account's internal id (`hu_…`, from the root whose path the session opened), the app, `exportChain` (or null) and
the time; no key, token or path. A failure is only logged (`key_export_unrecorded`, with the app and a code). Before
migration 0019 the table's CHECK refuses `chain = 'near'`, before 0052 `'solana'`, before 0053 `'sui'`: the row is
then written with no chain, as an older export window's, and `key_export_chain_dropped` (`near_chain_unsupported`,
`solana_chain_unsupported` or `sui_chain_unsupported`) is logged (D759, D1099, D1103).
With an email token also `email_usage.email_sessions`, with a link `email_usage.links` (L, on success; copied
hourly to the ledger's `usage.email_counts`, D233).

### Email tokens · L

The email issuer's tokens (`apps/email-issuer`, JWS General JSON Serialization), on `/v1/sessions`, `/v1/login` (`jwt`
and `linkJwt`) and the link relays, checked as the contract will check them (`src/email-token.ts`, D231), before
anything is relayed:

1. `EMAIL_ISS` set (`400 unsupported_issuer` otherwise: no email issuer in this env) and the token exactly in the
   issuer's form, `{"payload":…,"signatures":[{"protected":…,"signature":…}]}` as `JSON.stringify` writes it (no
   whitespace, no unknown or duplicate member, no flattened form, no unprotected header), ≤ 7168 bytes, 1–3 signatures
   with distinct kids, each protected header `{alg: RS256, kid}` without `crit` (`401 invalid_token`).
2. Claims: `iss` equal to `EMAIL_ISS` (`400 unsupported_issuer`), exactly the issuer's set `iss aud sub iat exp nonce
   jti` (no address claim), `sub` 1–255 bytes without `#`, `aud` 1–256 bytes, `exp` + 60 s skew (`400 token_expired`).
3. Each signature RS256-valid with its kid's key in `EMAIL_PUBLIC_KEYS` (the manifest's `emailIssuer.publicKeys`, the
   keys the issuer's JWKS serves; never fetched) (`401 invalid_token`).
4. The signer policy on chain, `get_self_issued("email")` (cached 60 s; an unlisted kid re-reads it at most every
   10 s per isolate): every kid listed under one of its signers, else `503 issuer_key_pending` (`retryAfterS: 30`)
   when a pending change adds it (`get_key_changes`, cached 10 s: the key is still in its delay) and `401 token_stale`
   otherwise (removed, a dropped signer's, or a token only an overlap's previous policy accepts, D250); at least
   `required` distinct signers (`401 invalid_token`, "Not enough signatures"); no policy (`null`) is `400
   unsupported_issuer`, a contract without the view (v2) `502 near_unavailable`.
5. The app's `login_methods` lists `email` (`403 login_method_disabled`; D1 failure `503 config_unavailable`), except on
   `/v1/link/cancel` and `/unlink`, which take an email token whatever it says (D250).

Then the caller checks `aud` against the scope (`scope_for_client("email", aud)`: the scope's client
`email:<scope_id>`; an email client is never shared) and the nonce, as for a Google token. The governance gate's kid
check is the policy check above; its pause check runs as for Google.

### Link relays (`/v1/link`, `/v1/link/cancel`, `/v1/link/unlink`) · L

Explicit linking and its undo (`docs/email-login-spec.md` "Explicit linking", "Unlink and cancel"; `src/links.ts`,
D232). From the vault or the auth origin's pages only (`x-hana-parent-origin` an origin of the app), never a partner
page; gate kinds `link` and `link-change` (their own per-IP windows, "Rate limits"); session pool. Bodies, exactly
these fields (`400 bad_request` otherwise):

| Endpoint | Body | Relays | Gas |
|---|---|---|---|
| `POST /v1/link` | `{accountJwt, newJwt, epoch: u64, salt: number[16..64], noGoogleHere?: true}` (`noGoogleHere` only with an email token as `newJwt`, never relayed; D1234) | `link_identity(scope_id, account_jwt, new_jwt, epoch, salt)` | 250 |
| `POST /v1/link/cancel` | `{jwt, memberKey: 64 lowercase hex, epoch, salt}` | `cancel_link(scope_id, jwt, member_key, epoch, salt)` | 150 |
| `POST /v1/link/unlink` | `{jwt, memberKey, epoch, salt}` | `unlink_identity(scope_id, jwt, member_key, epoch, salt)` | 150 |

**A passkey as the acting side** (`passkey-spec.md` piece 6, P5-b; the contract takes one since layout v7, D1013):
`accountJwt` of `/v1/link` and `jwt` of `/v1/link/cancel` and `/unlink` may be the passkey's **ordinary** proof's
text for `passkey:<scope_id>`, carrying the 32 bytes of the nonce a token would carry (`link_account`, or
`link_change`), passed to the contract as it came. `newJwt` is always an ID token: no contract method takes a passkey
as the new side. **Only with `PASSKEYS` on and a contract of layout v7** (`get_config` lists `retire_delay_ms`, the
removal routes' rule): otherwise such a text is not an ID token and the body is refused with the words from before
passkeys (`400 bad_request`, "accountJwt and newJwt must be ID tokens" / "jwt must be an ID token"); with the switch
off nothing more is read, with it on only the cached `get_config`, and only for a body that carries such a text. With
both on, a body that does carries "accountJwt must be an ID token or a passkey proof, and newJwt an ID token" / "jwt
must be an ID token or a passkey proof" when it is malformed. Before anything is read for the proof:

- `/v1/link` (an add, gated like a sign-in): the app's `login_methods` must name `passkey` (`403
  login_method_disabled`; D1 down `503 config_unavailable`), as an email token needs `email` there; then the app's
  passkey stop (`503 passkey_relays_stopped`).
- every route: the address's block after refused passkey proofs (`429 rate_limited`).

`/v1/link/cancel` and `/unlink` are not gated on `login_methods` and not held by the app's stop, as an email token
there is not and as the removal routes are not: a hostile link can be cancelled, and a hostile backup removed, after a
partner turns passkeys off or staff stop them. Then `passkey/verify.ts`, every check of a sign-in except the nonce,
which the precheck compares (it commits to the proof's own identity key): a registering proof is `422 link_refused`
`reason: registering_proof`, a proof for another audience (`hana-home` included) `403 scope_mismatch`, a broken
signature `401 invalid_passkey_proof`, a passkey the chain has no record of `409 passkey_not_set_up`. The rest is a
token's path, with: a passkey whose removal is in force is `409 sign_in_removed` on every route (retire.rs
`assert_not_removed`; while a removal only waits the passkey may still cancel and unlink, which is the window's
"Remove that sign-in", but not add: below); the panic cache keys the proof by its verified content; and, after the limits, an open-relay
slot (`429` `reason: passkey_busy`, `retry-after: 5`): an add's from the app's pool, a cancel's or unlink's from the
wallet's own (`link-change:<scope>:<root ik>`), which other wallets' relays can't fill. The relay runs within the
slot's deadline and is settled as a sign-in's (a refusal of the contract's passkey check is a
`passkey_verifier_mismatch`, counted against the address and the app). A passkey's proof lends the wallet directory no `sub`; the account's root row is
written from the chain's answer, a passkey root's with its `sub` (D1047).

Checks, in order: every token verified (Google or email, as for `/v1/login`; a nonce required) and a client of the
app's scope (a passkey proof as above, then its `passkey:<scope_id>` client); the governance gate (paused, a Google kid
active); then the contract's rules from fresh chain reads (`get_identity` and `get_account` of the acting
identities), each refusal answered and nothing relayed:

- `/v1/link`: `409 links_unavailable` (pre-v3, or `unrecorded_wallets`); the `link_new` nonce of `newJwt` and the
  `link_account` nonce of `accountJwt` over the account's root, the new identity, `epoch` and `salt`
  (`422 link_refused` `link_mismatch`); then `same_identity`, `409 sign_in_removed` (the account's side is a root
  whose removal is in force: only a passkey can be), `409 removal_waiting` (the account's root is a passkey whose
  removal waits: no add until it is stopped or in force, whoever acts; D1065), `passkey_required` (the account's
  root is a passkey and the acting side is a backup: only the passkey adds, D1059 answer 4; the contract itself
  would take it), `409 link_pending` (the account token's identity is a pending member), `has_wallet` (the new
  identity derived its own path once), `already_linked`, `account_full`, `provider_taken`, `stale_epoch`.
- `/v1/link/cancel`: the member must be a pending member of the acting identity's account (`no_such_member`), the
  `link_change` "cancel" nonce (`link_mismatch`); by the member itself or an active identity of the account (`409
  link_pending` for a pending one); not a removed root (`409 sign_in_removed`); `stale_epoch`. Not gated on
  `unrecorded_wallets` (nor is the contract).
- `/v1/link/unlink`: an active member of the acting identity's account (`no_such_member`, `cannot_unlink_root` for the
  root), the `link_change` "unlink" nonce, not a removed root (`409 sign_in_removed`), by the root or the member
  itself (`not_allowed`), `stale_epoch`. Once a passkey root's removal is in force, the root's power is the oldest
  active member's (retire.rs `acting_root`: the lowest `effectiveAtMs` in `get_account`, the lower identity key on a
  tie), and an unlink that would leave no other active member is `422 link_refused` `last_sign_in` (the contract's
  "A wallet must keep one sign-in"). While a removal only waits nothing changes: the passkey holds the power, and the
  last active backup may leave (that voids the removal).

**Adding a sign-in and the check before a new wallet (D1234; built, off with the switch).** `/v1/link` only; a cancel and an
unlink never read the switch. After the refusals above, and before the claim: while the state is `on`, the account's side
must open a wallet, its own or as an active member, as `get_identity` says at the final block on both NEAR providers. Then,
after the claim and beside the account's and the app's limits, the check of `/v1/login`: the added sign-in is what is marked,
the account's root the wallet it joins. The states mean what they mean there (`off` listed, `report` marked and never
refused, `closing` 503); while the state isn't `on`, an account's side without a wallet is marked or listed too. A refusal
of the limits is answered first. Every refusal below relays nothing and leaves the tokens unclaimed, so **the same body may
be sent again**; one of the check still counts in the account's own adds, and gives the app's and the global place back. A passkey's open-relay slot is taken after the check. A link that
waits reports no result: the hourly job does once it has started. `not_sent` is reported as at `/v1/login`.

| Status | Code | Extra | When, and what the page does |
|---|---|---|---|
| 409 | `wallet_not_open` | — | the account's side has no wallet yet. A wallet opened 1 to 2 seconds ago gets it too (the final block is a little behind): send the same body once more after about 2 s before showing anything; then it has to be opened with `/v1/login` first |
| 502 | `near_unavailable` | — | a provider didn't answer, or the two differ: try again |
| 409 | `other_sign_in_has_wallet` | `method`, `root: "passkey"` | this address already opens another wallet here by the other method |
| 409 | `other_sign_in_in_use` | `method` | the other method was used here a moment ago and its end isn't known, or a sign-in is added within about 7 s of using the first: send the same body once more after 8 s, then "try again later" |
| 409 | `google_address_needed` | — | adding Google, whose address the issuer doesn't know: send its access token to `google-seen`, then the same body once more. Again: try later (`google-seen`'s limit for all IPs together may be used up) |
| 409 | `google_wallet_unknown` | — | adding an email: ask "Used Google here with the email you're adding?" (of a wallet that has a Google sign-in: about another Google account; the unknown one may be the wallet's own), and after a "No" send the same body with `noGoogleHere: true` |
| 409 | `link_pending` | — | the address's other sign-in waits to be linked **to another account**. Waiting for this same one it doesn't stand in the way ("The API's private calls") |
| 503 | `wallet_check_unavailable` | `retry-after: 2` | no certain answer, or the switch is `closing`: try again |

An added sign-in that has a wallet **itself** stays `422 link_refused` (`has_wallet`, `already_linked`), and an app
without Google refuses a Google `newJwt` with `403 login_method_disabled`, both before the check. The access token goes to
`google-seen`, not to `google-record`: that one wants an ID token whose nonce is a session's. What the pages do with each
answer: `architecture.md` "One wallet per person: adding a sign-in".

Then the claim and the limits (D250, D252): one relay per set of tokens (sha256 of them reserved in the `link-tokens`
object for 10 minutes, released when the relay certainly didn't execute; a duplicate is `409 link_in_flight`); per
account root (`link-root:<scope>:<root ik>`) 3 adds a minute and 20 a day, 10 removals a minute and 100 a day; per app
30 adds a minute and 1000 a day; across apps 5000 adds a day (`link-global`); all `429 rate_limited` above. The app's
removal windows (60 a minute, 2000 a day) only log `link_changes_high`, never refuse. Then the relay (gas per "Relayer
pools and gas"), and on success the account's vault shares are revoked in every app of the scope (a convenience that
signs other devices out, not a security boundary: security.md) (those of the account root's path at `key_index` 0..63, D233; logged `link_shares_revoked` with a
count, a failure `link_shares_revoke_failed`, never failing the answer). → `200 {"result": {"effectiveAtMs"}, "nearTx",
"requestId"}` for `/v1/link` (when the link becomes active), `{"result": null, …}` for the other two. Usage: a link
(`email_usage.links`) for `/v1/link` only; every request past the gate is one usage event (endpoints `link`,
`link_cancel`, `link_unlink`, with its relay facts; migrations-usage 0005). Failed relays as in "Relay errors".

**With a contract of layout v7 (D1013; sandbox-dev's since 2026-12-14):** `unlink_identity` also ends, on chain, every session
on the wallet's path that was opened before it. The share revocation above already signs those devices out, so a user
sees the same thing as today. A session that is used without its share afterwards (a share at `key_index` ≥ 64, a
revocation that failed, a direct caller) is refused by `derive_key` and `record_wallet_fingerprints` with `This
session was opened before a sign-in was removed, sign in again` (`409 session_cut_off`). The contract's three link
methods accept a passkey's ordinary proof as the acting sign-in's from v7; these routes take one with `PASSKEYS` on
(above, P5-b). Removing a passkey has its own routes (next section); its refusal texts are in the generated
`src/passkey/signer-panics.ts`, so a passkey refused because it was removed (`409 sign_in_removed`) is never counted
as a verifier mismatch.

### Removing a passkey (`/v1/link/retire`, `/v1/link/retire/cancel`, `/v1/home/link/retire`, `/v1/home/link/retire/cancel`) · built, unreachable (D1021, D1042)

`src/retire.ts`; the design is `passkey-spec.md` "Removing a passkey: the design of its own piece", section 6; the
contract's part is `contract-interface.md` "Removing a passkey (v7)". **Not reachable in any env:** the four paths
exist only when `PASSKEYS` is `on` (only the manifest's `passkey` block sets it: sandbox-dev's since D1068) **and** the env's contract is layout v7 (`get_config`
lists `retire_delay_ms`). Otherwise the router does not match them and answers its own `404 not_found` for every
method, `OPTIONS` included, exactly as for an unknown path: with the switch off nothing is read; with it on, only the
cached `get_config`. Nothing is relayed and the issuer is not asked. If the switch is on and `get_config` can't be
read: `502 near_unavailable`.

| Route | Who may call | Body | Relays (session pool, 150 Tgas) | 200 |
|---|---|---|---|---|
| `POST /v1/link/retire` | Journear's vault and sign-in pages (`origins.ts`), with the app's key (`x-hana-key`), as `/v1/link/cancel`; never a partner page | `{jwt, epoch, salt}` | `retire_root(scope_id, jwt, epoch, salt)` | `{result: {effectiveAtMs}, nearTx}` |
| `POST /v1/link/retire/cancel` | the same | `{jwt, epoch, salt}` | `cancel_retire_root(scope_id, jwt, epoch, salt)` | `{result: null, nearTx}` |
| `POST /v1/home/link/retire` (D1042) | Passport Home's page (`Origin` = the auth origin) with a live Home sign-in that is **Google or email** (`x-hana-home`, its key's signature over this exact body, a counter used once); a passkey Home sign-in is `403 backup_only`; an email proof must be one the issuer's Home route minted (`403 not_home_proof`, D1046). No app key: Home borrows none (D902) | `{jwt, epoch, salt, scopeId}`, one wallet a request | `retire_root` | `{result: {effectiveAtMs}, nearTx, sharesRevoked}` |
| `POST /v1/home/link/retire/cancel` | Passport Home's page (`Origin` = the auth origin) with a live Home sign-in (`x-hana-home`, as every Home route: the Home token or, with `PASSKEYS` on, the passkey's `hana-home` proof (P5-c, D1032; a blocked address refused before it is read), its key's signature over this exact body, a counter used once) | `{jwt, epoch, salt, scopeId}` | `cancel_retire_root` | `{result: null, nearTx, sharesRevoked}` |

`jwt` is the actor's proof, passed to the contract as it came: a backup's ID token (Google or email, whatever the
app's `login_methods` say) whose `nonce` is the `link_change` nonce for the action (`retire-root` or
`cancel-retire-root`) over the root's identity key, the actor's own identity key, the epoch and the salt; or the
passkey's own **ordinary** proof for `passkey:<scope_id>` carrying that nonce's 32 bytes. Home's cancel route takes
the passkey's proof only. A registering proof is `422 link_refused` `reason: registering_proof`; a proof for another
audience, `hana-home` included, is `403 scope_mismatch`.

**Home's request (`POST /v1/home/link/retire`; the Tech Lead's decision of 2026-12-11, D1042, which supersedes "Home
may cancel, not ask").** For a backup sign-in only, and stricter than the app's route before the same checks: Home's
sign-in must be Google or email (a passkey is `403 backup_only`); an email proof must be one the email issuer's own
Home route minted (`POST /v1/email/home/start` with `kind: 'retire'`, D1046: its signed `jti` is `home-retire.` and 22
base64url characters, which no other issuer route mints), else `403 not_home_proof`, so no email proof made in an
app's window passes here without that app's gate (the app's route still takes its own, and refuses a Home-marked
one: `403 home_proof_only_in_home` on `/v1/link/retire` and `/v1/link/retire/cancel`); `jwt` must
be an ID token, never a passkey proof's text (`400
bad_request`: a passkey never asks for its own removal here); the token's identity must be Home's own sign-in's,
provider and `sub` (`403 home_account_mismatch`); a Google token must be for one of the contract's shared Google
clients (`403 not_shared_client`, as `POST /v1/home/link/cancel`; `502 near_unavailable` when that can't be read). A
token that fails its checks is `403`, never `401` (Home's gate keeps `401` for Home's own sign-in). From there it is
the app route's own code: steps 4 to 6 below with the same limits (the wallet's 3 an hour and 6 a day are shared
between the two routes), the same notice mails, the wallet's devices signed out, and D1022's counting. Passport
Home's page offers it to a Google sign-in on a shared-client wallet only (`architecture.md`).

Checks, in order; each refusal relays nothing:

1. The gate: the app gate with the removals' per-address window (10 a minute), or the Home gate (10 a minute per
   address, 5 a minute per Home key; Home's request and Home's cancel each have their own windows).
2. The body, exactly its fields: `jwt` an ID token or a passkey proof's text, `epoch` a u64, `salt` 16 to 64 bytes
   (`400 bad_request`).
3. The proof. A token: `login-token.ts`, as a link removal, then its client admitted for the scope. A passkey proof:
   the app's passkey stop (`503 passkey_relays_stopped`; a request only, never a cancel) and the address's block
   (`429`), then `passkey/verify.ts`
   with every check of a sign-in except the nonce, which is compared in step 5 (it commits to the proof's own
   identity key, known only once the proof is verified). On Home's route a refused proof is `403`, never `401`.
4. The contract not paused, the token's key active (`chainGate`).
5. The contract's rules in its order, from `get_identity` and `get_account` now: the nonce (`422 link_refused`
   `link_mismatch`), the root a passkey (`not_a_passkey`), the actor the root or an active member (`not_in_account`;
   a waiting member `409 link_pending`), the epoch (`stale_epoch`), no removal in force (`409 sign_in_removed`); for
   a request: none waiting (`removal_waiting`) and an active backup (`last_sign_in`); for a cancel: one waiting
   (`no_removal`).
6. One relay per proof across routes (`409 link_in_flight`), then the limits (`429 rate_limited`). A **request**:
   the account's link-change window (10 a minute, 100 a day, shared with link cancels and unlinks) and 3 an hour and
   6 a day for one wallet; requests across one app are only counted (a log line `passkey_removals_high` past 20 an
   hour or 100 a day; Home's requests are counted together, with no app in the line). A **cancel**: only its own count, 5 a day for one waiting removal at one epoch by one sign-in (D1022); a
   cancel that was certainly not executed is taken back. Past 20 cancels an hour for one wallet a log line
   (`passkey_removal_cancels_high`) says so and refuses nothing. A passkey proof
   also takes an open-relay slot (`429` `reason: passkey_busy`), settled as a sign-in's: a request's from the app's
   pool, a cancel's from the wallet's own.
7. After a relay that succeeded, or one whose outcome is unknown (it may have executed), the env-wide burst alarm counts it (D1060; `security.md` "Removing a passkey: the
   burst alarm"): every request, every cancel, and a cancel by another sign-in than the one that asked as disputed.
   Counting only, in the background: no answer, status or header changes, and nothing is refused. A level reached
   writes a `passkey_removal_burst` security event (counts only); log lines `passkey_removal_burst` and, on a
   failure, `passkey_removal_alarm`.

**What can refuse a cancel, all of it** (security review of PR 332, finding 6; whoever keeps asking for removals
must not be able to hold a cancel shut):

| What | Answer | Whose doing it can be | Why it stays |
|---|---|---|---|
| The gate: the app's key, origin and the address's link-change window (10 a minute); on Home's route the Home sign-in, 10 a minute per address, 5 a minute per Home key | `401`/`403`/`429` | the caller's own address or Home key | every route has it |
| The body and the proof (step 2, 3) | `400`/`401`/`403`/`422` | the caller | a cancel is only ever the wallet's own sign-in's |
| A passkey proof only: the address's block after refused passkey proofs, and the address's open-relay slots | `429` (`passkey_busy` for the slots, retry in 5 s) | the caller's own address | they keep one address from making the relayer pay for proofs the contract refuses; another address, or a backup's token, is not held |
| The contract paused; NEAR, the limiter or the app registry unreachable | `503`/`502` | nobody's (an outage, or governance) | nothing could be relayed |
| The contract's rules (step 5): `no_removal`, `stale_epoch`, `link_mismatch`, `not_in_account`, `sign_in_removed` | `422`/`409` | the chain's state | the contract would refuse it |
| The same proof sent twice | `409 link_in_flight` | the caller | one relay per proof |
| The sign-in's own cancel count: 5 a day for one waiting removal (its `requested_at_ms`) at one epoch by one sign-in (the actor's identity key; D1022) | `429` | only that same sign-in's good cancels of that very removal at that epoch. A new removal, the same one after the epoch moved, or another sign-in of the wallet starts at zero. So neither bursts of cancels of earlier removals, nor five cancels by one sign-in that the contract then refuses (a token just past its `exp`: the API tolerates 60 s of clock skew, the contract none), can leave the passkey's or another backup's cancel refused. A refused hit is never counted; a relay certainly not executed is taken back | the relayer's bound: 5 relays per sign-in, removal and epoch |

**Not applied to a cancel:** the account's shared link-change window (requests, unlinks and link cancels fill it),
the wallet's and the app's request windows, the app's staff stop of passkey relays, and the app's (or Home's) pool
of open passkey relays: a cancel by passkey takes its slot from a pool of the wallet's own.

After a relay that succeeded: the account's vault shares end in every app of the scope (its devices sign in again),
the wallet directory is synced, and, for a request, the email issuer is told in the background through the
`EMAIL_ISSUER` binding (`POST /v1/email/removal-notice`, below). A notice that can't be asked for (no binding, the
issuer down) is one error log line `removal_notice_asked` and never changes the answer. The ledger records a request
as `link_unlink`, a cancel as `link_cancel`, Home's cancel as `home_link_cancel` and Home's request as
`home_link_retire` (usage migration 0013; both Journear's own org, no app). On Home's two routes an event is written
only for a request that reached the relay (as Home's link cancel; D585): a refusal before it writes none.

The contract's own refusals come back as every link refusal does (`422 contract_rejected` with `reason`:
`removal_waiting`, `no_removal`, `last_sign_in`, `not_a_passkey`, `registering_proof`), and two as states: `409
sign_in_removed` ("This sign-in was removed from its wallet") and `409 session_cut_off` ("This session was opened
before a sign-in was removed, sign in again", on `/v1/derive` and wherever a session is used).

**A session the contract cut off.** On a v7 contract a session refused by a cutoff (a removal in force, or an unlink)
reads as absent while its key stays taken until the session's own end. `/v1/derive` and `/v1/sessions/revoke` then
answer `404 unknown_session` with `sessionKeyInUse: true` (one fresh `session_key_in_use` read, only when
`get_session` is null on a v7 contract; a failed read leaves the plain answer): the device must sign in again with a
**new** session key. Before v7 the answer and the reads are unchanged.

### `/v1/login-relay` — Durable Object `LoginRelay` · B; fixed route D984

Hands the end-to-end encrypted Google token from `/login/callback` to the vault. No `x-hana-key`. The slot's `relayId`
goes in the `x-hana-relay-id` header: one URL for every slot (`/v1/login-relay`, and `?wait=` on a read), so a browser
keeps one preflight for every sign-in, and the id (also the OAuth `state`) is in no URL. The route before D984,
`/v1/login-relay/<relayId>`, takes the id from the path (any `x-hana-relay-id` ignored) and still answers, for pages
built before it; the two routes run one handler, with the same checks, limits and slots (a value written on one is read
on the other). `relayId` is 43 base64url characters (`400 bad_relay_id`, also for a missing header), `=
b64url(sha256(readKey))`. Wrong origin: `403 origin_not_allowed`; other methods: `405`. Per-IP limits as above (`429
rate_limited`, `503 rate_limiter_unavailable`). Every answer is `cache-control: no-store`.

| Request | Origin | Body / headers | Responses |
|---|---|---|---|
| `POST` | `AUTH_ORIGIN`, `VAULT_ORIGIN` (batch 8b) | `{iv, ct}` only, base64url; iv 12 bytes, ct ≥ 16 bytes, body ≤ 12 KiB (the clients encrypt at most 9000 bytes) | `204`; `409 relay_used` if ever written; `503 relay_unavailable` |
| `GET ?wait=<1..25>` (absent = answer at once) | `VAULT_ORIGIN`, `AUTH_ORIGIN` | `x-hana-relay-id` (fixed route), `x-hana-relay-key: <b64url of 32 bytes>` | `200 {iv, ct, serverTimeMs, heldMs}` (consumed; `heldMs`: how long the value sat in the slot before this read, on the object's clock: a duration, never the write's time); `204` still empty after `wait` s; `410 relay_gone` read or expired; `403 relay_forbidden` missing/wrong key (slot untouched); `400 bad_request` bad `wait`; `503 relay_unavailable` |

The value lives 120 s after the write, then a tombstone answers 410 for 120 s more, then the object is empty. Only
ciphertext is stored; bodies, keys and relay ids are never logged. For a `pk_test_` app the encrypted payload also
carries the login popup's stage durations (`timings` beside `idToken` or `error`, at most 8 numbers, `@hana-id/core`
`relay.ts`); the API can't read them any more than the token.

A login of an app with email (batch 8b, D256) also uses **follow-up slots**: ordinary slots whose ids derive from a
`followKey` only the vault and its popup hold (`@hana-id/core` `links.ts` `followSlot`), the vault writing its notices
(google-match's screens, link banners, its last word) and the popup its answers (Google's access token, a link token, a
proof), each slot written once and read once by the other side, each value AES-GCM under the login's `relayKey`. The
API sees only ciphertext and slot ids; a writer can't forge a value without `relayKey`. A channel has 14 slots, the last
two kept for the one question about a sign-in being added and the word after it.

### `GET {VAULT_ORIGIN}/vault?pk=<publishable key>` · B

Served only when the request URL's origin is `VAULT_ORIGIN` (elsewhere the path falls through to `404`). D1 only, no
RPC. HEAD gives the same status and headers without a body.

`200` HTML with `<script type="application/json" id="hana-config">` holding

```json
{ "v": 1, "appId": "string", "appName": "string", "scopeId": "string", "origins": ["string"],
  "settings": { "persistence": "session" | "none", "sessionTtlMs": 0, "idleTtlMs": 0,
                "rawSign": "off" | "approval", "autoApprovePolicy": {} | null, "mainnetDemo": true },
  "publishableKey": "string", "serverTimeMs": 0 }
```

(`<`, `>`, `&`, U+2028, U+2029 escaped; no `signer`), then `<script type="module" src="/vault.js">` as this
Worker renders it; the vault origin's Worker replaces that tag with the build's content-hashed module and its
integrity value before the page reaches a browser ("Page Workers" below).
`settings.mainnetDemo` (D428) is present, `true`, only when `GET /v1/app` would serve `mainnetDemo: true` (a dev
testnet env, a test scope, the switch on); otherwise the key is absent, so a vault bundle older than the field never
sees it. The vault tells the SDK early (its `mainnetDemo` port event) and re-reads `GET /v1/app` before signing. Pending
`raw_sign` / auto-approve values apply from their `*_effective_at`. `origins`: the app's origins that are bare
lowercase http(s) origins, loopback ones only for `pk_test_` in dev envs, sorted. `frameOnly` (D934, migration 0035):
those of `origins` the app may use only inside a frame, sorted; present only when there is one in force (the key is
otherwise absent, so a vault bundle older than the field never sees it). They stay in `frame-ancestors` (they frame
the vault by definition); the vault refuses one as a parent that is the top-level page, and any frame whose top-level
page is one (packages/web `vault/frame.ts`).

Headers: `content-security-policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:;
font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors <origins | 'none'>; connect-src <API_URL origin>
<NEAR_RPC origin> [<NEAR_RPC_FALLBACK origin> [<each NEAR_RPC_FALLBACK_SPARES origin>]] https://www.googleapis.com [<EMAIL_ISSUER_URL origin>]` (the issuer only when it isn't the API's own origin: the vault calls google-match, batch 8b; a malformed `EMAIL_ISSUER_URL` is a `503 misconfigured` page), `cross-origin-resource-policy: cross-origin`, `cache-control: no-store`,
`referrer-policy: no-referrer`, `x-content-type-options: nosniff`, `permissions-policy: publickey-credentials-get=(),
publickey-credentials-create=()` (the vault's frame never asks for a passkey; passkey piece 6-1).

Errors are an empty HTML page with `frame-ancestors 'none'` and no config: `403` (`unknown_app`, `app_suspended`,
`scope_conflict`, `too_many_origins` > 20), `503` (`config_unavailable`, `misconfigured` when `API_URL` or `NEAR_RPC`
is missing or not a URL, `NEAR_RPC_FALLBACK` is set but not a URL, or `NEAR_RPC_FALLBACK_SPARES` is set but not a JSON array of 1 or 2 URLs). The code is in the log line, not the body.

### Page Workers (`src/pages/`) · B

One thin Worker per Hana origin in every env (D66; `workers.dev` in dev envs, a Custom Domain elsewhere;
`apps/api/scripts/pages-wrangler.ts`), each with only its origin's built pages as static assets
(`packages/web/dist/pages/<env>/vault`, `…/auth`). Only `GET`/`HEAD` (`405` otherwise), only on their own origin
(`404` on any other host).

| Origin | Path | Response |
|---|---|---|
| vault | `/vault` | forwarded to the API Worker (service binding `API`); its answer comes back with every header as it was but a `Set-Cookie`, which is dropped; `503` page with no config if it is unreachable. In a `200` page the API's one script tag (`<script type="module" src="/vault.js"></script>`) is replaced with `<script type="module" src="/assets/vault-<hash>.js" integrity="sha384-…"></script>`, the path and value read from the build's pointer at `/vault.js` in this Worker's own assets (D994, 2026-12-09). No pointer, a file there that is not exactly one, or a page without that tag exactly once: the same `503` page (logged `vault_host`, `script_missing` or `page_unexpected`). Any other status is passed on untouched |
| vault | `/assets/vault-<hash>.js` | a static asset: the vault's one module, with `cache-control: public, max-age=3600, must-revalidate` from the build's `_headers` (one hour, `KEPT_SECONDS`) |
| vault | `/vault.js` | a static asset, `max-age=0, must-revalidate`: the build's pointer, two comment lines (`/* hana-build <id> */`, `/* hana-vault-script /assets/vault-<hash>.js sha384-… */`), no code |
| auth | `/login/callback` | `login/callback.html` with `frame-ancestors 'none'; connect-src <API_URL> [https://oauth2.googleapis.com]` (Google's tokeninfo only when `EMAIL_ISSUER_URL` is set and valid: under `'token_first'` the callback reads the access token's `sub` there, D270; the built page's `<meta>` policy lists the same, `packages/web/src/auth/pages.ts`) |
| auth | `/login`, `/approve` | `<path>.html` with `frame-ancestors 'none'` (neither fetches anything; the login popup makes no API call, D77) |
| auth | `/share-email` | `share-email.html` with `frame-ancestors 'none'; connect-src <API_URL>` (D411, D442: the email sharing sheet reads the sealed address from `/v1/identity/email-consent/preview`, nothing else) |
| auth | `/home` | `home.html` with `Cross-Origin-Opener-Policy: same-origin-allow-popups` (D558; no other auth page sends COOP) and `frame-ancestors 'none'; connect-src <API_URL> <NEAR_RPC> [<NEAR_RPC_FALLBACK> [<NEAR_RPC_FALLBACK_SPARES origins>]] https://www.googleapis.com [<EMAIL_ISSUER_URL>]` (Hana Home, H7, H8 and H10, D551, D583, D622: `/v1/home/*`, the login relay's read, Google's JWKS for its own token check, the NEAR RPC origins, read only when the user opens a wallet, and in an env with an email issuer the issuer's Home route, `resend` and `verify` for its email sign-in: `/export`'s list plus the issuer; a malformed `EMAIL_ISSUER_URL` is left out, so only the email sign-in fails, D669) |
| auth | `/home/callback` | `home/callback.html` with `frame-ancestors 'none'; connect-src <API_URL>` (H10, D491, D619: Hana Home's exit Google client's only redirect URI; it relays an ID token of that client with the nonce its sign-in child stored, to the login relay, and closes; no COOP, no logo) |
| auth | logo pages: `/login`, `/login/email`, `/approve`, `/export`, `/share-email`, `/home` | with `FILES_ORIGIN` set (the manifest's `files.origin`, C11, D306), the base policy's `img-src 'self' data:` becomes `img-src 'self' data: <FILES_ORIGIN origin>` (in place, one `img-src`); the build's `<meta>` policy does the same from `HanaEnv.filesOrigin`. `/login/callback` never. A `FILES_ORIGIN` that isn't an origin is left out and logged (`files_origin_misconfigured`), the page still served |
| auth | `/login/email` | `login/email.html` with `frame-ancestors 'none'; connect-src [<EMAIL_ISSUER_URL origin>] <API_URL>` (the email step, batch 8a: the issuer's `start`, `resend`, `verify` and the relay write; the auth Worker's `EMAIL_ISSUER_URL` is set by `gen` from `emailIssuer`, and a malformed one is a `503` page) |
| auth | `/export` | `export.html` with `frame-ancestors 'none'; connect-src <API_URL> <NEAR_RPC> [<NEAR_RPC_FALLBACK> [<NEAR_RPC_FALLBACK_SPARES origins>]] https://www.googleapis.com` |
| auth | `/email/unlock`, `/email/confirm` | `email/unlock.html`, `email/confirm.html` with `frame-ancestors 'none'; connect-src <EMAIL_ISSUER_URL origin>` (D866: the staff unlock and unsuppress mails' pages; each makes one `POST` to the issuer when its button is pressed, nothing else; no issuer configured or a malformed URL: no `connect-src`, and the page says something went wrong). No logo |
| both | `/.well-known/hana-build` | `{"build": "<id>" \| null}` (D384): the build id this Worker was deployed with (`HANA_BUILD`, set only by `deploy:pages`; `null` when unset or not an id), `application/json`, `no-store`, the 404's headers (`frame-ancestors 'none'`, `nosniff`); never reaches the assets or the API |
| both | any other path | a static asset, never HTML (`*.html` and `text/html` → `404`) |

Pages carry the base policy plus their directives, `no-store`, `no-referrer`, `nosniff`, no COOP, and
`permissions-policy: publickey-credentials-get=(self), publickey-credentials-create=(self)` on `/login`, `/home` and
`/export` (the windows that may ask for a passkey; passkey piece 6-1), `=()` for both on every other page; a missing page file
is a `503` page. The bundles carry the build id of the web build that made them (D384): the vault's module and the
pointer at `/vault.js` both start with `/* hana-build <id> */`, each auth page has `<meta name="hana-build" content="<id>">` (the auth scripts' content
hashes don't depend on it). Every asset carries `content-security-policy: default-src 'none'; frame-ancestors 'none'; sandbox`
(an SVG or XML file opened as a document runs, loads and frames nothing; not applied by browsers to the scripts and
styles the pages load), `nosniff`, `no-referrer` and `cross-origin-resource-policy: same-origin`.

**No cookies (D70).** No response of the API Worker or of either page Worker sets a cookie; the page Workers drop a
`Set-Cookie` header from what their bindings answer (`withoutCookies`, `src/pages/host.ts`). Tests:
`apps/api/test/no-cookies.test.ts` (every endpoint and page), `packages/web/test/no-cookies.test.ts` (no source sets
one) and the Playwright suite (every Hana response of every flow).

### Vault endpoints · B

All `POST`, `Origin: VAULT_ORIGIN`, `x-hana-key`, `x-hana-parent-origin`. No transaction. Signatures are Ed25519 by
the session key over `"hana-id-vault-v1:" ‖ borsh(SIGNER_ACCOUNT) ‖ borsh(appId) ‖ shareId(16) ‖ u64le(counter) ‖
sha256(payload)`, `appId` = the D1 `apps.id` (`docs/contract-interface.md`, "Vault message").

Gate, in order: `401 missing_key` / `unknown_app` / `503 config_unavailable` → `403 app_suspended` → Origin is
`VAULT_ORIGIN` (`403 origin_not_allowed`) → parent allowed (`403 origin_not_allowed`) → `403 scope_conflict` → vault
limits (per IP, then per app) → body (`400 bad_request`) → share actions: the per-share limit. Storage errors:
`503 config_unavailable`. Missing `VAULT_KEK`: `503 vault_key_unavailable`.

The app row comes from a per-isolate cache (`src/app-cache.ts`, D78): an entry serves for 30 s after its D1 read, so
a suspension, a revoked key, a removed origin or a scope conflict reaches these endpoints within 30 s per isolate. It
caches the origins in force at the read, so a pending origin is never served early; one that comes into force is
served from the next read, within 30 s (D208) (unknown keys and failed reads are never cached; at most 256 apps).
Before refusing a site the cached row doesn't allow, the vault endpoints read D1 once more, so a web address that has
just come into force works at once: at most 3 such reads per app and isolate in 3 s, then the cached answer stands. A
removal is as fast as before. Nothing else uses it: the app gate above
(relay endpoints, `GET /v1/app`) and the vault page read D1 every time. The per-IP and per-share limits are Rate
Limiting bindings, checked in the Worker's location with no network hop; the per-app quota is the one limiter object
call (`app:<id>`), made only once the IP limit accepted (D95). The three are asked one after another, and the share's
rows are read only once all three accepted the request. Since 2026-12-09 (D78's dated line) unlock, a wake and touch
read the share row and the app's settings row side by side (one D1 round trip, not two) and judge them in the old
order (unknown share, removed origin, settings), so every answer is as before; a request answered 404 `unknown_share`
or 410 for a removed origin now costs that one extra settings read.

| Endpoint | Body | Payload | 2xx |
|---|---|---|---|
| `/v1/vault/shares` | `{sessionPublicKey: number[32], signature: number[64], deviceLabel?: string}` (exactly) | `"share" ‖ borsh(parentOrigin)`, shareId 0×16, counter 0 (`deviceLabel` is unsigned) | `201 {shareId: number[16], ks: number[32], absExpiresAtMs, idleUntilMs}` (+ `timings`, `pk_test_` only) |
| `/v1/vault/unlock` | `{shareId: number[16], counter: integer ≥ 1, signature: number[64], wake?: true}` (exactly; `wake` only here, and only `true`: anything else is `400 bad_request`) | `"unlock"`, or `"wake"` when `wake` is sent (D971) | `200 {ks: number[32], counter, idleUntilMs, absExpiresAtMs}` (+ `timings`, `pk_test_` only) |
| `/v1/vault/touch` | same | `"touch"` | `200 {counter, idleUntilMs}` |
| `/v1/vault/revoke` | same | `"revoke"` | `200 {revoked: true}` |
| `/v1/vault/revoke-all` | same | `"revoke-all"` | `200 {revoked: <number of the same user's other live shares in this app>}` |
| `/v1/vault/consents` (H4) | `{shareId?: number[16], sessionPublicKey: number[32], counter, signature: number[64], consentId: number[16], policyId: number[32], expiresAtMs}` (exactly) | `"consent" ‖ consentId ‖ policyId ‖ u64le(expiresAtMs) ‖ borsh(parentOrigin)` | `201 {counter, grantedAtMs, expiresAtMs}` |
| `/v1/vault/consents/revoke` (H4) | `{shareId?, sessionPublicKey, counter, signature, consentId}` (exactly) | `"consent-revoke" ‖ consentId` | `200 {revoked: bool, counter}` |

**The owner's "end every session" time (D1077, migration 0050).** Unlock (also a wake) and touch refuse a share the
contract's `sessions_valid_from_ms` has cut off: one whose session was opened before it (`session_opened_at`, on the
chain's clock), or, for a share with no open time (made before 0050, or the read failed), one made before that time +
7 days + 2 minutes (`NULL_OPENED_MARGIN_MS`). The value is the API's copy in `sessions_floor` (refreshed each minute,
"Cron" below), read in the same statement as the share row, and the same condition is in the statement that moves the
counter. A cut-off share is revoked with its key blanked and answered `410 share_revoked` ("This share was revoked"),
with nothing else to tell it from any other sign-out. By the age of the copy's last good read: under 3 minutes, no
chain call; 3 to 15 minutes, the stored value at once and a refresh behind the answer (`waitUntil`, one at a time per
isolate: no added wait); over 15 minutes (or no row) the request reads `get_config` itself from every endpoint (1.5 s
in all; its own `floorRead` timing phase) and records a good read, and with no good read answers
**`503 sessions_floor_unavailable`** ("Could not check the session, try again"), after the signature and before
anything changes (the vault keeps the session and tries again; log `sessions_floor_unavailable`). `revoke`,
`revoke-all`, a consent's revoke and `share-status` never wait for it (`share-status` and GET /v1/app's `share` say
`revoked` for a cut-off share). A consent's register (Allow) carries the stored floor's condition in each of its
statements (a cut-off share registers nothing: `410 share_revoked`), and GET /v1/app's `consent` reads `revoked` for a
consent under a cut-off share, in its one statement.

**A share follows its session on the chain (D1162 part B, migration 0060).** After an unlock or wake has answered
(never before: the answer, its fields and its phases are unchanged), at most once per share per 15 minutes the API
reads `get_session` for the share's session key behind the answer. A well-formed `null` (the session revoked, below the
owner's floor, or cut off per wallet) revokes the share, so the **next** unlock or wake is `410 share_revoked` and
`share-status`, GET /v1/app's `share` and its `consent` read `revoked`; a failed or malformed read changes nothing.

**A share action that changes nothing names the share's state** (`refusal`, `src/vault/endpoints.ts`), in this order:
`404 unknown_share` (no row: never made, another app's, or pruned, whatever happened to it; "After the row is pruned"
below), `410 share_revoked` (the row has a revoke time), `410
share_expired` (past its idle or absolute limit), else `409 bad_counter` with `expected`. A vault from before quiet
sign-in piece 3 relied on this for one question (D992, D996): before it discarded the record of a session that ran
out, it sent `/v1/vault/revoke` signed by the session key with `counter` = 9007199254740991 (the largest safe
integer; a share's counter starts at 0 and moves by one, and an action takes effect only at the share's counter + 1,
so this one never does), and forgot this browser's saved copies only on `410 share_revoked`. **A current vault no
longer asks** (the saved copy is gone, D1009); a tab still running an older vault can, and since D1014 hears `404
unknown_share` about a pruned share (its copies are deleted when a current vault next opens the browser's store). The
answers are pinned by a test (`test/vault.test.ts`, "a signed revoke with a counter the share can never be at").

Two things are exact only with a condition. **"It changes nothing"** holds for the counter and for every share whose
recorded site (`partner_origin`) is still allowed for the app. For a share whose site has since been removed from the
app, **any** share action (this one included) marks the share revoked and answers `410 share_revoked` (`shareAction`,
the "removing an origin kills its shares" rule), and it does so **before** the signature is checked, so that answer
needs no session key. The vault's own question cannot reach that case: it is sent with the record's own site as
`x-hana-parent-origin`, and the vault gate refuses a site the app no longer allows (`403 origin_not_allowed`, no
answer to the vault, the copies stay). **"Signed"**: otherwise the order is "no row" (`404 unknown_share`), then that
site rule, then the signature (`401 invalid_signature` for a share that exists and a key that is not its own), and
only then the share's state. So without the share's session key a caller learns at most that a share id exists in
this app, or that its site was removed; never whether it was signed out.

**After the row is pruned (D1014).** The cron deletes a share's row once the share is revoked or past its absolute
end **and** at least 7 days old (`SHARE_TOMBSTONE_MS`, 24 hours before D1008; `pruneShares`, hourly). Until then the
row answers as above: a revoked share is `410 share_revoked` (or, for unlock, wake and touch on a row older than the
app's session length, `410 share_expired`, which is named first, as it always was). From then on every share action
about it (any of the five, any counter, its own key or not) is `404 unknown_share`, as for an id never issued, and so
is an action whose row the cron pruned between its first read and the re-read that names why a counter did not move.
No running session can meet this: the row is kept at least as long as the longest session the API accepts, and the
vault stops using a session at its end. From D996 (migration 0044) to D1014 a record of each explicit revoke
(`revoked_shares`: a keyed hash of the share id, the app, the masked session public key, the time; 91 days) outlived
the row, so that a browser asking later with the share's own key was still told `410 share_revoked` and forgot its
saved copy of addresses (D992). Quiet sign-in removed that copy and the question (D1009), so the record had no reader:
migration 0047 drops the trigger that wrote it and empties the table, **deleting every record in it for good**. This
API neither reads nor writes it. The empty table, its two indexes and the two columns 0044 added to `vault_shares`
(`revoked_key`, `revoked_pk`; NULL for every share this API makes, the values already there go with their rows) are
kept so that an API from before D1014 (between the migration and the deploy, or after a rollback) answers the same:
it finds no record and says `404 unknown_share`, and its cron's delete succeeds. Dropping them is a later migration,
once no rollback below this build is expected. A statement that revokes shares and needs to know how many it ended still
counts its own rows with `RETURNING`, never D1's `meta.changes` (`revokeAllFrom`, `revokeShareRow`,
`revokeAccountShares`). The unsigned status read (`POST /v1/vault/share-status`, GET /v1/app's `share`) is unchanged:
it says `revoked` for a share without a row.

`deviceLabel` (D512): at most 40 characters of letters, digits and ` .()/_-`, starting with a letter or digit; anything else
is stored as null and never refuses the login. Hana Home shows it as text, on the row deleted with the share. The vault sends
"{browser} on {system}" from the User-Agent's families only (`packages/web/src/vault/device-label.ts`, H9, D611), or none.

Consents (`src/vault/consents.ts`, `consent-store.ts`; `docs/hana-home-spec.md`; narrow-only: a row can stop auto-signing, never
start it). `shareId` present is `'session'` mode (`counter` ≥ 1, signed under that share id); absent is `'none'` mode
(`counter` exactly 0, signed under shareId 0×16). Register, after the gate and the per-IP and app limits: `401 invalid_signature`
→ the per-share window (10/min, `429 rate_limited`, in `'none'` mode under the session key; only a signed request spends it, D510)
→ the identity token's share check (`checkShare`: `410 session_ended` with `reason` `unknown_share`, `share_revoked`,
`persistence_off` or `share_expired`; a session key with a share in another app is refused whatever this app's
persistence, D178) → `shareId` must be this session's share, or absent exactly when there is none (`404 unknown_share`) →
`'none'` mode: `checkChainSession` with one read at most (`503 session_not_visible` with `retry-after: 1` when the chain
doesn't show the session yet: the vault tries again and nothing ends, D513; `410 session_ended`, `403 scope_mismatch`,
`403 session_too_long`, `502 near_unavailable`) → `409
policy_not_in_force` → `400 bad_expiry` (after now, at most the share's capped end, or the chain session's expiry in
`'none'` mode; an end past that cap also gets `maxExpiresAtMs`, the cap, D535; then, since D1008, at most `now + maxConsentMs` of the policy in force plus 2 minutes for the vault's clock, `CONSENT_CLOCK_SLACK_MS`: "The consent must end no later than its policy allows" (the text approved by the Tech Lead on 2026-12-10, D1008), without `maxExpiresAtMs`. A policy's `maxConsentMs` is at most min(the app's session length, 23 h 50 min), `MAX_CONSENT_MS` in `@hana-id/core`, so a consent lasts a day at most whatever the session's length) → `409 consent_exists` on a repeated id → `429 too_many_consents` when the session key already holds 20 rows (D513)
→ one D1 batch: revoke the session key's previous consent (`revoked_by
= 'device'`), insert, and in `'session'` mode move the counter, every statement conditional on the share being live at
`counter - 1` (`409 bad_counter` with `expected`, `410 share_expired`, `410 share_revoked`, `404 unknown_share`). The
label is the policy in force's own, from the server. Revoke, after the gate and the IP and app limits: `401 invalid_signature`
→ the same window → `404 unknown_consent` (not in this app, or not this session key's and share's: the same answer) → `'session'` mode: one batch
that moves the counter and revokes on the same condition (a dead share's own refusal: D513), `'none'` mode: an update, a
repeat changing nothing. Works without a `get_session`, so an expired session can still revoke. No chain read in `'session'`
mode; one `get_session` view in `'none'` mode. In `'none'` mode the primary key is the replay check, so a revoked row stays
until it expires (D510).

`shares`, after the gate: `409 persistence_off` → `401 invalid_signature` → `get_session` straight from the node,
re-read every 300 ms for up to 2 s while missing or not used up (`404 unknown_session`, `403 scope_mismatch`,
`403 session_too_long`, `409 session_not_spent`, `502 near_unavailable`) → insert (`409 share_exists`: one share
per session key, for as long as the row is kept: 7 days from the share's creation at least, D1008). Beside the first
`get_session` it reads `get_session_opened` (D1077; read again once if that first read failed) and stores it as
`session_opened_at`, held to the API's now, or NULL when the view fails, a v4 contract has none, or the value is past
now + 2 minutes (log `session_opened_future`; never a refusal by itself). The insert is
conditional on the share not being cut off by the stored floor (above): one that is gets `404 unknown_session`, as a
session the chain no longer shows.

**`403 session_too_long`** ("This session lasts longer than Journear accepts", D1004; the text approved by the Tech Lead on 2026-12-10, D1005): the session on chain ends
more than 24 hours ahead (`MAX_SESSION_MS` in `src/validate.ts`; 7 days, `LONG_MAX_SESSION_MS`, in an env with
longer sessions on: `maxSessionMs(env)`, D1008). No session this API opened can (unless the env's switch was turned
off after it was opened); one opened by a
direct call to a v6 contract (whose cap is 7 days) can, and every route that takes an on-chain session through
`checkChainSession` (the identity token, the email claim, consents, the fingerprint routes, the wallet directory,
EVM sponsorship, the mainnet demo) and share creation refuse it until it has 24 hours or less to run. It is what
keeps a share's row alive for as long as its session.
`absExpiresAt = min(session expiry, now + session_ttl_ms)`, `idleUntil = min(now + idle_ttl_ms, absExpiresAt)`.

Share actions, after the gate (per-share limit included) → `404 unknown_share` (missing or another app's) → share's origin no
longer allowed: revoked, `410 share_revoked` → unlock and touch only, the app's settings as they are now: persistence
`none` revokes the share (`410 share_revoked`), and the share ends at `min(abs_expires_at, created_at +
session_ttl_ms)` (a lowered TTL also lowers the stored `abs_expires_at`; `410 share_expired` once past it) →
`401 invalid_signature` (counter not consumed) → `revoke-all` only: `403 share_not_fresh` (share ≥ 5 min old) → one
atomic update that needs `counter = stored + 1` and a live share (for unlock and touch it re-checks persistence and
the TTL cap in the same statement): `409 bad_counter` with `expected`, `410 share_expired`, `410 share_revoked`.
Unlock unwraps K_s before the counter moves, re-wraps it under the current KEK if the row is under
`VAULT_KEK_PREVIOUS`, slides `idle_until` to `min(now + idle_ttl_ms, the capped expiry)`, returns the capped
`absExpiresAtMs` (usage event `unlock`, never relayed, no uid); an unreadable row is `500 internal`. Touch slides `idle_until` the same way.
The last-use times (D971, migration 0038; the API's clock, in the same statement): a page load's unlock writes
`last_opened_at`, a touch `last_approved_at`, share creation both, the consent register's counter move
`last_approved_at`. **An unlock with `wake: true`** (a quiet tab getting its key back at a request, with nobody
necessarily there) is checked and answered as any unlock, but slides no `idle_until` (the answer's `idleUntilMs` is the
stored one) and writes neither time; the flag is under the signature (its own payload), so a signed unlock can't be
replayed as a wake or a wake as an unlock (`401 invalid_signature`).
Revoke and revoke-all ignore the settings. Revoke-all keeps its own share live and runs as one D1 batch (one
transaction): the other shares are revoked only on the condition the counter move then meets, so a failed write
changes nothing and a replay revokes nothing.

`POST /v1/vault/share-status` (D680, D690) `{shareId: 16 bytes}` → `200 {share: 'live' | 'revoked', serverTimeMs}`,
`cache-control: no-store`: whether Hana Home (or anything else) took the share away, so a tab already open ends; the same
rule as `GET /v1/app`'s `share` (`shareStatus`: `revoked` for no such share of this app, revoked, the app no longer keeping
logins, or the share's own recorded origin no longer allowed; time-based ends not reported). In order, apart from the share
actions' windows and the vault's per-IP window: 600 a minute per IP subject across all apps (binding
`VAULT_STATUS_IP_LIMIT`, key without the app, asked before any D1 read; a ceiling for a NAT: a neighbour behind the same IP,
counted in the same Cloudflare location, can use it up, as with the unlock's per-IP window); the vault gate above (app from
the isolate cache, `Origin: VAULT_ORIGIN`) but **not** the caller's `x-hana-parent-origin`, since the answer depends only on
the share's own origin: a tab on an origin the partner removed reads `revoked` and ends, and the header can't make it answer
about another origin; the body (`400 bad_request` unless exactly `{shareId}`); 30 a minute per share (binding
`VAULT_STATUS_SHARE_LIMIT`). Refusals: `429 rate_limited` with `retry-after: 60`, `503 rate_limiter_unavailable`, the gate's
401/403/503, `503 share_status_unavailable` (D1). The share id is the secret (128 random bits), no session proof; the Origin
check only binds browsers (D690). No chain call, no app quota, no usage event; one D1 statement and 2 rows read once the app is
cached, so one IP can cause at most about 600 statements a minute per location (up to 1 800 with made-up keys, whose app
lookup is never cached); it writes and slides nothing (D539). The vault reads it about once a minute in an active shown tab with a share and no policy (every 5 minutes
when idle), before an approval signature or a cached identity token when its last `live` is over 60 s old (D682, D692), and
as the fallback of a policy app's `GET /v1/app`; any refusal or a read over 15 s is no answer to it, never `revoked`. An API
without the route answers `404 not_found` without CORS headers, so a browser sees a failed preflight: the vault then uses
`GET /v1/app` for 30 minutes before trying the route again (D693).

### `POST /v1/mainnet-demo/events` — a mainnet demo signature (D428)

From the vault page only (`Origin: VAULT_ORIGIN`, `x-hana-key`, `x-hana-parent-origin`, as `/v1/vault/*`; the vault
limits apply), and proven by the session that signed (as `/v1/identity/token`, after the security review of 2026-11-06). Body, exactly:
`{chain: "evm" | "stellar" | "solana" | "sui", network: "8453" | "42161" | "pubnet" | "mainnet", kind: "evm_tx" | "stellar_tx" |
"solana_tx" | "sui_tx", usdMicros, sessionPublicKey: number[32], issuedAtMs, nonce: number[16], signature: number[64],
walletProof: {address, signature}}` (`usdMicros` a decimal string, at most the cap 9990000; `network` for EVM a chain id
in its plain decimal form, one of `MAINNET_DEMO_EVM_CHAINS`, for Stellar `pubnet`, for Solana and Sui `mainnet`, each
with its own chain's kind, else `400 bad_request`; `walletProof.address` at most 66 characters, its `signature` 65 bytes
for EVM, 64 for Stellar and Solana, 97 for Sui (flag, signature, public key); the body at most 2,048 bytes). Solana and
Sui since M3b (migration 0061): the API takes them; the vault sends a Solana one since M3d (its proof made with the
signature) and a Sui one since M3e (the same way), both off until the Tech Lead's switch-on. Checks, in order: the shape; `issuedAtMs` within ±60 s (`400 stale_proof`);
the session key's Ed25519 signature over `identityMessage` with `mainnetDemoEventPayload` (the event and the wallet
proof; `401 invalid_signature`); the demo on (`409 mainnet_demo_off`); for Solana or Sui, the env's wallet switch for
that chain on (`SOLANA_WALLETS` / `SUI_WALLETS` `"on"`, each opening only its own chain; else `409 mainnet_demo_off`);
the wallet proof by the address's own key for
this session key and app (`400 bad_wallet_proof`: another user's address can't be named); the session live on chain in
the app's scope (`410 session_ended`, `403 scope_mismatch`); the proof unused (`409 proof_replayed`, a single-use
marker per session key); the app's hourly cap. Stores a `mainnet_signature` row with the session's user (its account
root's internal id), the address, chain, network and value; no key or signed bytes. That the signature was made is
still the vault's word (the API never sees it); staff see the rows as "reported by the vault".

| Status | Code | When |
|---|---|---|
| 200 | — | `{recorded: true}` |
| 400 | `bad_request` | any other body |
| 400 | `stale_proof` | `issuedAtMs` more than 60 s from the API's clock (with `serverTimeMs`) |
| 400 | `bad_wallet_proof` | the wallet proof isn't the address's own for this session key and app |
| 401 | `invalid_signature` | the session key didn't sign this event |
| 403 | `origin_not_allowed`, `scope_mismatch` | not the vault page, a parent origin the app doesn't allow, or a session of another scope |
| 409 | `mainnet_demo_off` | the app doesn't have the demo on (or the env can't have it), or a Solana or Sui report where the env has that chain's wallets off |
| 409 | `proof_replayed` | this session proof was already used |
| 410 | `session_ended` | no live session for the key on chain |
| 429 | `rate_limited` | more than 120 reports for the app this hour (`mainnet_demo:hour`) |
| 502 | `near_unavailable` | the session couldn't be read |
| 503 | `event_unavailable`, `rate_limiter_unavailable` | the write, the directory keys or the limiter failed |

### `POST /v1/vault/activity` — the vault's approval counts (D1144, the usage report's phase 3)

**Built, deployed nowhere yet** (`src/vault/activity.ts`; core `packages/core/src/activity.ts`, also served on the
workspace subpath `@hana-id/core/activity` for the API; hot-DB migration 0057). The vault frame counts its own approval
windows by chain, kind and outcome and reports the counts here (`packages/web/src/vault/activity.ts`): every 5 minutes
while there are any (D1151), and when the tab is hidden or goes away (keepalive, best effort); at most 20 reports an
hour a tab; a report is
sent once, never retried, whatever the answer. The counts are **the browser's word**: the platform usage report shows them
under `approvals`, marked `reportedByBrowser: true` ("Platform usage report" below), and nothing is ever billed on them.

From the vault page only (`Origin: VAULT_ORIGIN`, `x-hana-key`, `x-hana-parent-origin` allowed for the app, as
`/v1/vault/*`; `OPTIONS` is the vault preflight, any other method `405`). Body, exactly:
`{sessionPublicKey: number[32], issuedAtMs, nonce: number[16], entries: [{chain, kind, outcome, n}], signature:
number[64]}`, at most 6 144 bytes. `entries`: 1 to 40, no (chain, kind, outcome) twice; `chain` one of `stellar`,
`evm`, `near`, `solana`, `sui`; `kind` an approval kind of that chain (`raw` on Stellar or EVM only); `outcome`
`shown`, `approved`, `rejected` or `auto` (`auto` never for `raw`, `evm_sponsored` or another kind no auto-approve
policy may sign); `n` an integer 1 to 50 (so a report counts at most 2 000 events). Nothing about a person: no address, User ID, message, amount or origin; the
app is the gate's, never the body's.

Checks, in order: the vault gate and its per-IP flood limit (never the app's vault quota: a report never uses up what
unlocks and touches need); the shape; `issuedAtMs` within ±60 s (`400 stale_proof` with `serverTimeMs`); the session
key's Ed25519 signature over `activityMessage` (`hana-id/activity/v1` ‖ 0 ‖ borsh(signer) ‖ borsh(appId) ‖ the key ‖
u64le(issuedAtMs) ‖ the nonce ‖ u32le(count) ‖ per entry borsh(chain) ‖ borsh(kind) ‖ borsh(outcome) ‖ u32le(n); test
vectors `packages/core/test/vectors/activity-v1.json` from an independent generator; `401 invalid_signature`); the
session live on chain in the app's scope, read once (`503 session_not_visible` with `retry-after: 1` while it isn't
visible, `410 session_ended`, `403 scope_mismatch`); the proof unused (`409 proof_replayed`, a single-use marker per
session key; the chain read comes first, as on the other single-read routes, so a replayed proof costs one chain read
within its 60 s); then its windows, each only once the one before it accepted: **40 reports an hour** and **2 000
counted events (the sum of `n`) a UTC day per session**, **50 000 counted events a UTC day per app**, and the hot DB's
own cost in **rows read and rows written a UTC day**: per session 20 000 and 400, per app 100 000 and 2 000 (a fifth of
the env's, D1151), for the
whole env 500 000 and 10 000 (a tenth of D1's free 5 000 000 read and 100 000 written a day, D417; the env's the last
breaker). Each report reserves its worst case, 400 read and 6 written, at each level before the write, and is settled
to D1's own count after it (`meta.rows_read`, `meta.rows_written`): the unused reserve is given back, and anything past
it is always added, even past a window's max (the cost was spent). A refusal is `429 rate_limited` with `retry-after`,
nothing written, and the day windows the report had taken given back; the session's hour is never given back, so every
try counts and a session over its budget is still stopped at 40 tries an hour. Then one batch adds the entries to the
app's row of the API's UTC day and its row of the month (`app_activity_days`, one row per app and period); a failed
write logs `activity_unrecorded` (app and code only), is `503 activity_unavailable` and keeps its whole reserve (what
it cost isn't known). No usage event is written and the usage ledger is never touched. Durable Object calls: one
reserve and one settle per limiter object, so 7 for an accepted report (the single-use marker, then the session's,
the app's and the env's), 2 to 6 for a refused one.

**What a report costs** (`apps/api/test/vault-activity.test.ts`, measured on miniflare). It depends mostly on the rows
it adds to, which hold one member per chain and kind used that day (or month): the first report of the day 10 rows
read and 6 written (two new rows, 3 each with their index entries); after that, a one-entry report reads 30 onto rows
of 1 chain and kind, 142 onto rows of 8 and 270 onto rows of 16, and writes 2; the costliest, 40 entries onto rows of
16, reads 330. **So the budgets are a ceiling on reports** (D1151): an app's day allows about 370 to 1 000 reports
(370 when its rows hold all 16 chains and kinds, 1 000 by writes when they hold few), a session's about 74 to 200, and
the env's about 1 500 to 5 000. At one report every 5 minutes while approvals happen, a person approving over half an
hour sends about 8, so an app's day holds about 45 to 125 such people (about 10 times what one report a minute and a
tenth of the env's budget gave). Past it that day, reports are refused and their counts lost. Miniflare counts the rows of `json_each` in `rows_read`; production's count may differ, and the settling
uses whatever D1 reports. To be checked once on a deployed env by a person (not by an agent): `wrangler d1 execute
<db> --remote --command "<the merge statement with a report's values>" --json` and compare its `rows_read` with these.

**What a person can do with it.** A person with a session on an app can raise that app's counts, up to the caps
above, but only that app's (the app is the gate's and the session must be of its scope). On a scope shared by several
apps (D912), a session of the scope can count for any app of it through that app's own gate, as signing in on that app
would let them. That is why the counts are an estimate, labelled so wherever they are read. A flood can also suppress
counts: a session's rows budget is a fifth of its app's, so 5 sessions sending the costliest reports (about 60 each a
day) fill an app's day; an app's is a fifth of the env's, so filling the env takes 25 such sessions on 5 apps.
Then honest reports are refused (`429`) until UTC midnight and those counts are lost. Nothing else stops working: the
approvals and signatures never wait for a report.

| Status | Code | When |
|---|---|---|
| 200 | — | `{recorded: true}` |
| 400 | `bad_request` | any other body (or not JSON) |
| 400 | `stale_proof` | `issuedAtMs` more than 60 s from the API's clock, or the marker's window passed (with `serverTimeMs`) |
| 401 | `missing_key`, `unknown_app` | no or an unknown publishable key |
| 401 | `invalid_signature` | the session key didn't sign this report (for this env's signer and this app) |
| 403 | `origin_not_allowed`, `app_suspended`, `scope_mismatch` | not the vault page or a parent origin the app doesn't allow; a suspended app; a session of another scope |
| 409 | `proof_replayed` | this session proof was already used |
| 410 | `session_ended` | the session expired or was revoked on chain |
| 413 | `bad_request` | a body over 6 144 bytes |
| 429 | `rate_limited` | the IP's flood limit, or one of the windows above (the session's, the app's or the env's) |
| 503 | `session_not_visible`, `rate_limiter_unavailable`, `activity_unavailable` | the session not visible yet, the limiter or the write failed |

Tests: `apps/api/test/vault-activity.test.ts` (every refusal, forgeries, cross-app and shared-scope cases, each cap, a
session inflating its counts, no personal data in the row or the log), `migration-0057.test.ts`, core `activity.test.ts`,
the vault's `packages/web/test/vault/activity.test.ts`.

### EVM gas sponsorship: the session proof of prepare and send (D856)

**Checked by the API** (`src/evm/sponsor.ts` `proofRefusal`, `sessionBound`; tests `apps/api/test/evm-sponsor.test.ts`
"the session proof of prepare and send"); not live (the routes below). The vault sends it (`packages/web/src/vault/
evm-sponsor.ts` `withSessionProof`); core has the layout and the stateless check (`packages/core/src/sponsor-session.ts`,
also served on the subpath `@hana-id/core/sponsor-session` for the API; tests `packages/core/test/sponsor-session.test.ts`).
`GET /v1/evm/sponsor/status` carries none (no signature, no chain read). As built, step 3 reads the session once
(`singleRead`, D513): one not visible yet is `503 session_not_visible` (`retry-after: 1`), and the route's own
stateless checks (the allowlist, send's signatures) run between steps 1 and 2.

**The body field** (both routes; strict bodies must allow it): `sessionProof: {sessionPublicKey: number[32], issuedAtMs,
nonce: number[16], signature: number[64], walletProof: {address, signature: number[65]}}`, exactly those keys.

**The signed message:** `identityMessage({signer: SIGNER_ACCOUNT, appId: the gate's app id, sessionPublicKey,
issuedAtMs, nonce, payload})` with `payload = "evm-sponsor-request" ‖ borsh(method: "prepare" | "send") ‖
borsh(x-hana-parent-origin in force) ‖ u64le(chainId) ‖ borsh(body.account as sent) ‖ requestHash(32) ‖
borsh(walletProof.address) ‖ borsh(Vec<u8> walletProof.signature)`, where `requestHash = sha256("hana-id/evm-sponsor-
request/v1" ‖ 0x00 ‖ utf8(JSON.stringify(canonical)))` over the body's own values without `sessionProof`:
`["prepare", chainId, account, [[to, value, data], …]]`, or for send the same followed by `executeNonce, deadline,
relayer, minGas, signature` and `[chainId, address, nonce, yParity, r, s]` of the authorization or `null`. Strings as
received (no case change), numbers as numbers: `evmSponsorRequestHash(method, body)`.

**The order** (before the gate's per-route windows, the replay checks, the directory and any chain read; each refusal
is final and counts nothing shared):
1. `checkEvmSponsorSessionProof({method, body, ctx: {signer, appId, parentOrigin}, nowMs})` (core): `401
   missing_session_proof` / `400 bad_session_proof` (shape), `400 stale_session_proof` (`issuedAtMs` more than
   `IDENTITY_PROOF_WINDOW_MS`, 60 s, from the API's clock; with `serverTimeMs`), `401 invalid_session_signature` (the
   session key's Ed25519 over the message, strict RFC 8032), `400 bad_wallet_proof` (the wallet proof is not the body
   account's own, EIP-55 compared, for this session key and app).
2. The single-use marker, the identity token's: `identity-proof:<session key hex>` with the nonce, kept until
   `issuedAtMs + IDENTITY_PROOF_MARKER_MS` (`409 proof_replayed`). A retry is a new proof (the vault signs each call).
3. `checkChainSession`: the session live on chain in the app's scope (`410 session_ended`, `403 scope_mismatch`, `502
   near_unavailable`), and in `session` mode its share not revoked (`410 session_ended`, `reason: share_revoked`).
4. With `requireKnownAccount`: the directory user of the account (D847) must be the session's path's account root
   (`identityRoot`, its internal id); another user is `403 account_mismatch`. Without it, the wallet proof (step 1)
   already ties the account to this session.

**Also required (the independent review of PR 76):**
- (a) `method` comes from the route's path (`/prepare` or `/send`), never from the body.
- (b) Act only on the object that was hashed: parse the body once, refuse duplicate JSON keys (a parser that keeps the
  last of two `minGas` would hash one value and act on another), hash `evmSponsorRequestHash` over that parsed object
  and use the same object for every later check; never re-read or re-parse the raw body.
- (c) `chainId` must be a safe positive integer before hashing (`u64le` of anything else is refused, and a float or a
  huge number must not reach it).
- (d) Keep the single-use marker for at least the whole ±60 s window on either side of `issuedAtMs` (`issuedAtMs +
  IDENTITY_PROOF_MARKER_MS`, 120 s, does), so a proof can't be replayed while it is still in its window.
- (e) For send, besides the proof: recover the Execute signer (over the pinned implementation) and the authorization's
  signer against the body's `account`, and refuse an authorization to any address other than the chain's pinned
  delegate (already steps 3 of send's order; restated because the session proof does not replace them: the proof
  binds the session to the body, the signatures bind the account's key to the batch).

What it closes (D847's open item M2): prepare's chain reads and its `account_unrecorded` answer need a live session
whose wallet proof is the account, so a holder of the publishable key can no longer probe addresses or fill the
prepare windows; send's signature already bound the account, and now also the session and the partner origin.

### `POST /v1/wallets/record` — the wallet directory · W

`directory/record.ts` (D310, D313, D755–D757). The vault sends it once after each login, in the background (D317; whichever
sign-in opened the session: for a path of a passkey the root row is the passkey's, its `sub` in clear, D1047), and,
for an SDK of 0.4.0 or later, once at an unlock until this session's NEAR account is recorded (D756). Body (≤ 4 KiB,
exactly these fields): `{sessionPublicKey: number[32], issuedAtMs, path, wallets: {stellar: {address, signature:
number[64]}, evm: {address, signature: number[65]}, near?: {address, signature: number[64]}, solana?: {address,
signature: number[64]}, sui?: {address, signature: number[97]}}, sessionSignature: number[64]}`; `wallets` is exactly
`{stellar, evm}`, `{stellar, evm, near}`, `{stellar, evm, near, solana}`, `{stellar, evm, near, sui}` or `{stellar,
evm, near, solana, sui}` (D1099: Solana only beside NEAR, and only where the env's Solana switch is on: off, a body
with a Solana record is `400 bad_request`, nothing written; D1103: Sui the same way with the Sui switch). Each wallet signature is by that
address's own key over the record statement (`@hana-id/core/wallet-record`, D311):

```
"hana-id/wallet-record/v1" ‖ 0x00 ‖ borsh(ENV_NAME) ‖ borsh(SIGNER_ACCOUNT) ‖ borsh(apps.id) ‖ borsh(scope_id)
‖ borsh(path) ‖ borsh(chain) ‖ borsh(address) ‖ session_pk(32) ‖ u64le(issuedAtMs)
```

Stellar: Ed25519 over the statement (strict RFC 8032). EVM: secp256k1 over `sha256(statement)`, `r ‖ s ‖ v`, v ∈ {27,
28}; the address in any case, stored in EIP-55. NEAR (D755): Ed25519 over the statement (strict RFC 8032) by the
implicit account's key, `chain` `"near"`, `address` the implicit account id exactly as 64 lowercase hex characters
(the public key; any other form is `bad_wallet_record`). Solana (D1099): Ed25519 over the statement (strict RFC 8032) by
the Solana key, `chain` `"solana"`, `address` the base58 of the 32-byte public key exactly (no other spelling). Sui
(D1103): Ed25519 over the statement (strict RFC 8032) by the Sui key, sent as Sui's serialized signature `0x00 ‖
signature(64) ‖ public key(32)`, whose key must hash to the address; `chain` `"sui"`, `address` `"0x"` and the 64
lowercase hex characters of BLAKE2b-256(`0x00` ‖ public key) exactly (66 characters; no other spelling).

`sessionSignature` is the session key's Ed25519 signature (strict RFC 8032) over the whole request (D311 as amended
after a security review: the wallet signatures alone let anyone name a victim's public session key with their own
address):

```
"hana-id/wallet-record-session/v1" ‖ 0x00 ‖ borsh(ENV_NAME) ‖ borsh(SIGNER_ACCOUNT) ‖ borsh(apps.id) ‖ borsh(scope_id)
‖ borsh(path) ‖ session_pk(32) ‖ u64le(issuedAtMs) ‖ sha256("hana-id/wallet-record-proofs/v1" ‖ 0x00
‖ for stellar then evm: borsh(chain) ‖ borsh(canonical address) ‖ borsh(Vec<u8> signature))
```

With a NEAR record the hash is `sha256("hana-id/wallet-record-proofs/v2" ‖ 0x00 ‖ for stellar, evm then near: the same
triple)` (D755), with a Solana record too `sha256("hana-id/wallet-record-proofs/v3" ‖ 0x00 ‖ for stellar, evm, near
then solana: the same triple)` (D1099), with a Sui record `sha256("hana-id/wallet-record-proofs/v4" ‖ 0x00 ‖ for
stellar, evm, near, solana when present, then sui: the same triple)` (D1103): a session signature over one set of
chains never verifies for another.

Checks in order: the vault gate (as "Vault endpoints") → vault limits → body (`400 bad_request`; `413` over 4 KiB) →
`|now − issuedAtMs| ≤ 5 min` (`400 stale_record` with `serverTimeMs`) → `path` is `{app's scope}#provider#sub#key_index`
(`400 bad_request`) → every record verifies (`400 bad_wallet_record` with `chain`) → the session signature verifies
against `sessionPublicKey` (`401 invalid_signature`) → `USER_ID_KEY` and `IDENTITY_SUB_KEY` usable (`503
directory_unavailable`, D346) → `get_session` (cached, re-read fresh before refusing, re-read every 300 ms for up to 2 s while
missing): live and unexpired (`410 session_ended`, `reason: no_session`), the app's scope (`403 scope_mismatch`;
`502 near_unavailable`), its `path` exactly the body's (`403 session_mismatch`) → with a NEAR record, NEAR's rules
(D762): this user already lists another NEAR account at this key index: `409 near_account_mismatch`, nothing written,
logged `directory_near_conflict` at error level; another user of the scope lists this account: the NEAR row is skipped
(below), also logged `directory_near_conflict` → with a Solana record, the same rules for it (D1099): `409
solana_address_mismatch` (nothing written) or the Solana row skipped (`solana_address_taken`), logged
`directory_solana_conflict` → with a Sui record, the same (`409 sui_address_mismatch`, or the Sui row skipped,
`sui_address_taken`; logged `directory_sui_conflict`) → one D1 batch, with, on a scope marked as shared, the person's
`end_user_apps` row for this app (D919) (`503 directory_write_failed` when it fails, e.g. before migration 0011) → with a NEAR record, the NEAR wallet's upsert on its own (D756: before migration 0021 its CHECK refuses
`near`; that never undoes the batch; logged `directory_near_unrecorded` with `no_migration_0019` or `internal`; a
concurrent second account meets 0019's unique index) → with a Solana record, the Solana wallet's upsert on its own,
after NEAR's whatever its outcome (before migration 0052 its CHECK refuses `solana`; logged
`directory_solana_unrecorded` with `no_migration_0052` or `internal`; a concurrent second address meets 0052's unique
index) → with a Sui record, the Sui wallet's upsert on its own, after Solana's (before migration 0053 its CHECK
refuses `sui`; `directory_sui_unrecorded` with `no_migration_0053` or `internal`; 0053's unique index). `200 {recorded: true}`, plus, when the body had a NEAR record, `near: true` or `near: false` with `nearCode` ∈
`no_migration_0019`, `near_account_taken`, `near_account_mismatch` (a race lost to the unique index), `internal`; when
it had a Solana record, `solana: true` or `solana: false` with `solanaCode` ∈ `no_migration_0052`,
`solana_address_taken`, `solana_address_mismatch`, `internal`; when it had a Sui record, `sui: true` or `sui: false`
with `suiCode` ∈ `no_migration_0053`, `sui_address_taken`, `sui_address_mismatch`, `internal`. With instant sign-in on (below, "Instant sign-in"), the answer also has
`fingerprints`.

What it writes (migration 0011): the user of the path's account root with its three ids (D346: `user_id` the internal
id `hu_…`, D312; `token_sub` the User ID, the identity token's `sub`; `support_code`) with `created_at` the MIN and
`last_seen_at` the MAX of `issuedAtMs`; both wallets (and NEAR's, migration 0019, Solana's, migration 0052, and Sui's, migration 0053) with `first_seen_at` MIN and
`last_used_at` MAX and the path's `key_index`; the root's identity row (role `root`, `active`). Nothing about the
request is logged but the app, outcome and code; no signature is stored.

**The relayer's lookup (D757).** `directory/near.ts` `nearAccountUser(db, scopeId, accountId): Promise<string | null>`:
the internal id (`end_users.user_id`) of the one user of `scopeId` whose `end_user_wallets` lists `accountId` with
`chain = 'near'`; null when none does, when `accountId` isn't a 64-lowercase-hex implicit id, and when two or more users
of the scope list it (ambiguous, logged `near_account_ambiguous`; never chosen by a time, which a client sets); a
failed read throws. One indexed SELECT of at most two rows (`end_user_wallets_address`, then `end_users`' key).
"Listed" means a live session of that user's account root sent a record whose NEAR entry that account's key signed: the
session's holder held the key, not that Hana derived it (D757, D762). The row exists only once the background
record landed (normally within a second of the login's answer; up to the vault's 15 s abort; missing in an outage or
before migration 0021), so a caller treats null as retryable for a while after a login.

**The identities around it (`directory/sync.ts`, D314)**, written after the answer (`waitUntil`) and never failing or
slowing the request: after a successful `/v1/login` (with a `linkJwt`: `get_identity` of the session identity and
`get_account` of its root, fresh; without one: the login's own standing read, nothing more) and after a successful
link relay (`get_account` of the account root, fresh). Failures log `directory_sync_failed` (`near_unavailable`),
`directory_write_failed` (`no_table` / `internal`) or, at most every 10 min per isolate, `directory_unavailable`
(`no_user_id_key`, `no_sub_key` or `bad_sub_key`).

### Instant sign-in (D982 piece 3; migration 0040; off by default; live on sandbox-dev since 2026-12-09, behind its switch)

`src/fingerprints/`, `src/home/fingerprint-withdraw.ts`; docs/instant-signin-spec.md; docs/operations.md "Instant
sign-in". A returning person's addresses shown at once, checked against short records ("fingerprints") on NEAR, before
the key arrives. **Everything here is behind the env's switch (`env_settings.instant_signin`), off unless a person sets
it**: with it off the wallet record answers exactly as before, every lookup answers `{known: false}`, a confirm confirms
nothing, and GET /v1/app has no `earlyAddresses`; withdrawals and discard reports are still taken (they only take
records out of service). On a contract before v5 (no `get_session_opened`) the API writes no row and confirms nothing,
whatever the switch says, and sends no transaction for instant sign-in (`fingerprints/chain.ts` probes once and keeps
the answer: "yes" 10 min, "no" 60 s); with the switch off the write relays nothing either.

The signed messages are core's `@hana-id/core/wallet-fingerprint` (`messages.ts`): each is a text of its own, 0x00,
then `borsh(ENV_NAME) ‖ borsh(SIGNER_ACCOUNT) ‖ borsh(apps.id) ‖ borsh(scope_id) ‖ session_pk(32) ‖
u64le(issuedAtMs)`, then its own part (`hana-id/wallet-lookup/v1`: SHA-256 of the token;
`hana-id/wallet-fingerprint-withdraw/v1`: chain, address, `sentToPage`, `shownInWindow`;
`hana-id/wallet-fingerprint-confirm/v1`: the chains with their addresses; `hana-id/early-addresses-discarded/v1`: the
chains and the reason), signed by the session key (Ed25519, strict). `issuedAtMs` must be within 5 minutes of the
server's clock. Chains are `stellar`, `evm`, `near`, in that order, each at most once; addresses only in their chain's
canonical form (`G…`, EIP-55, 64 lowercase hex), never normalised. Bodies are at most 8 KiB, exactly the fields named.
The five vault routes use the vault gate ("Vault endpoints": the app's key, `Origin` the vault's, the parent page
allowed) and a per-IP limit of their own (the same numbers as the vault's, a separate bucket, so they never slow a
sign-in behind the same IP), **never the app's vault quota** (anyone can spend a quota before proving
anything); each has its own limit per session key, counted only after the signature verifies. None logs a body, a
token, a `sub`, a path, an address or a salt.

**Records (`wallet_fingerprints`).** One row per wallet (its account root's path), key index 0, generation 1,
derivation version 1 and chain: the address, its salt, and a state: `pending` (made by the record, not yet on chain),
`on_chain`, `confirmed` (a later, different full sign-in found the same address), `refused` (the chain holds other
bytes), `withdrawn` (a vault or Home found another address; never back but by a new generation, decision 3), or
`disputed` (a withdrawal held over the threshold, with the state it had in `prior_state`). Migration 0040's triggers
allow only these moves; the salt, path and writer never change once set.

**Salts (decision 5).** `HMAC-SHA256(FINGERPRINT_SALT_KEY, "hana-id/wallet-fingerprint-salt/v1" ‖ 0x00 ‖
borsh(SIGNER_ACCOUNT) ‖ borsh(path) ‖ u32le(generation) ‖ u32le(derivation_version) ‖ borsh(chain))`: the same for a
path and chain every time, so a lost row is rebuilt by the next record. `FINGERPRINT_SALT_KEY` (base64 of 32 bytes)
is optional: without it no row is written (log `fingerprint_salt_unavailable` `missing_key` or `bad_key`, never the
value). Salts reach only the vault, in the record's answer and the lookup's (decision 6: a partner with its own Google
client can get its own users' salts, as it can already derive their keys).

**The record (`POST /v1/wallets/record`, step 9).** After the directory batch, with the switch on, a key-index-0 path,
the salt key and a v5 contract: a `pending` row per chain the record proved (Stellar and EVM; NEAR only when its
directory row landed). A `pending` row with another address gets this one (its writer cleared); a row in any other state
is never changed here. The answer gains `fingerprints: [{chain, address, state, salt?}]`, every row of the wallet in
chain order, `salt` (64 hex) on `pending` rows only. Any failure here is logged and leaves the answer as before.

**`POST /v1/wallets/fingerprints`** (the write; D982 piece 3, second part). `{sessionPublicKey, entries: [{chain,
entry}], signature}`: 1 to 3 entries (32 bytes each, never all zeros) in the order `stellar`, `evm`, `near`, no chain
twice, and the session key's signature over the contract's own write message (core `walletFingerprintWriteMessage`:
the session message at counter 0 over the write payload, with the signer, the session's path as the chain stores it,
generation 1 and derivation version 1). After a full sign-in, the vault sends the entries of the `pending` rows the
record answered whose address its own key gave. Order: gate and the instant sign-in per-IP limit → body (`400
bad_request`; every shape the contract would refuse is refused here, so it is never sent) → the switch on and a v5
contract (else `200 {fingerprints: []}`, nothing read beyond the cached probe) → the session live on chain in the app's
scope (its refusals as the vault's routes), at key index 0, used at least once (one read, no retry: a session not
seen is `503 session_not_visible` with `retry-after: 1`; still unused: `200 {fingerprints: []}`; it comes before the
signature, unlike the other routes, because the signed message names the session's path, which only the chain has)
→ the signature (`401 invalid_signature`) → 6 a day per session key (`429`) → **each entry worked
out again by the API** from its own row (`walletFingerprint` of the row's address and salt and the session's path): the
row `pending`, `on_chain` or `confirmed` and the bytes equal, or the whole request is `422 fingerprint_unverified` and
nothing is read or sent → `get_wallet_fingerprints` at final finality (`502 near_unavailable` if unreadable): a chain
already there with the same bytes is settled `on_chain` with no relay; with other bytes the row is `refused` with one
`fingerprint_conflict` alert per wallet and chain (the app, the scope, the chain, the request id; no entry, no
address), at most 10 per scope and clock hour, then one alert of level `summary` for the scope and hour
→ only if a `pending` chain is still missing: the contract not paused (paused: `200` with the rows still `pending`,
log code `write_paused`, nothing sent and no relay spent) → **the access-key pre-flight** (every `RELAYER_KEYS` key is a function-call
key for the signer naming `record_wallet_fingerprints`, read from `view_access_key_list`, and the relayer is one of
the contract's `sponsors` in `get_config` (a function-call key can't attach the storage deposit a non-sponsor pays);
kept 10 min once ready and 60 s while not; else `200` with the rows still `pending`, log code `relay_not_ready`, nothing sent) → at most 3 relays
per session key, ever (`429 relay_budget_exhausted`) → one `record_wallet_fingerprints` from the session pool (30
Tgas), one usage event (`wallet_fingerprints`, the app's org). Its answer per entry must be `recorded`, `same` or
`different` (else `502 bad_contract_result`), but marks nothing: the relay is answered at optimistic finality, so the
rows are marked from the final view, read again up to 3 times 1 s apart (same bytes → `on_chain`, other bytes →
`refused` with the alert); a chain not final by then stays `pending` (log code `relayed_not_final_yet`) and the next
request settles it, so a reverted block never leaves a row `on_chain`. A failed relay (a refusal, or an unknown
outcome: `504 timeout`) answers as other relays do, leaves the rows `pending` and is still one usage event; the next
request settles them by the view if the write did land. `on_chain_at` is the chain's own time of the final block
whose view showed the entry (a `block` read; unreadable: the row stays `pending`, log code `block_time_unreadable`),
so confirm's rule 3 compares two chain times. A row whose `pending` record was reported wrong (withdrawn, with the
same address) and whose entry turns up on chain without this request's own relay recording it was written by a write
already in flight: it goes on to `withdrawn` in the same batch, so the report isn't undone. Before this API relays a
chain, it clears that chain's remembered withdrawal (a relay sent after the withdrawal is the re-record of a later
full sign-in), so its entry is never mistaken for the old write when it settles only at a later request. The signature is checked as the contract checks it (canonical encodings and the cofactorless equation), so a
signature the contract would refuse is never relayed (`401`). A `pending` row moves only from `pending`, only
while its address is the one worked out, with `writer_session_pk` set to this session in the same statement (set
once: the migration's triggers forbid changing it). Answer: `200 {fingerprints: [{chain, state}], nearTx?}`, the
state of each entry's row after the request. Held reports (D986) don't stop a write. Logs carry the app, the outcome
and a code only: never an entry, an address, a salt or the path.

**`POST /v1/wallets/lookup`.** `{jwt, sessionPublicKey, expiresAtMs, salt, keyIndex: 0, maxUses, issuedAtMs,
signature}` (the sign-in's own session parameters: `salt` 16 to 64 bytes, `maxUses` up to the login's maximum). Order:
the gate and per-IP limit → the body (`400 bad_request`; `stale_lookup` with `serverTimeMs`) → the switch (off:
`{known: false}`) → the token as `/v1/login` checks it (its refusals as there) → the token's nonce is these session
parameters' session nonce (`400 nonce_mismatch`) → the signature over the lookup message (`401 invalid_signature`).
**A passkey proof in `jwt`** (D1088: `passkey:…`, the exact text the same sign-in's `/v1/login` carries; since D1152
the vault sends it while its own check of the answer runs, once per key the ES256 signature verifies under, usually
two, so one candidate per sign-in has no record: it gets `200 {known: false}` at the proof check below, not
`/v1/login`'s 409; the budgets and the `wallet_lookups` row of the real candidate are then counted before the vault's
own check ends, D1152 point 5) takes these
three steps in its own order, each refusal the one `/v1/login` gives: passkeys on in the env and the app's
`login_methods` naming `passkey` (`403 login_method_disabled`; `503 config_unavailable` when the app's methods can't
be read) → the app's passkey stop and the address's block after a verifier mismatch, as `/v1/login` has them (each,
or its read failing, `200 {known: false}`) → the proof read with no chain read: its form (`400 invalid_passkey_proof`), this app's passkey audience
`passkey:<scope_id>` (`403 scope_mismatch`), not expired (`401 invalid_passkey_proof`), its nonce this session's
(`400 nonce_mismatch`) → the signature over the lookup message, the proof's text in the token's place (`401
invalid_signature`) → a registering proof (a sign-up: no record) is `200 {known: false}` here, before any chain read
or budget → only then the proof verified as `/v1/login` verifies it (the passkey settings, an ordinary
proof's record on both RPC providers agreeing; its refusals as there, with no relay margin, except that an ordinary
proof whose key has no record is `200 {known: false}`, code `lookup_passkey_no_record`, D1152). From the next step on a
passkey is a token whose identity is `("passkey", sub)` and whose path is `{scope}#passkey#{sub}#0`; one more "no"
of its own: its removal in the scope (`get_identity` on the first two providers, agreeing, never cached) in force or
due, or unread, is `{known: false}`
(since 2026-12-09, as `/v1/login` does (D979), the two views the next step reads that take nothing from the request,
`get_config` and, for a token whose unverified `iss` is Google's, `get_issuer("google")`, are started once the switch
is on and the token looks like a JWT naming a key, so they run beside the token and signature checks; each only when
this instance holds no answer from the last 60 s; their answers count only in the next step; since D1040, for a
Google-shaped token on an app with no web client of its own (the kind that signs in through a shared client),
`get_scope` of the app's own scope is started there too, only when this instance holds no answer from the last 10 s,
none is in flight and its `get_config`, if held, lists a shared client: the next step joins that read instead of
starting it after `get_config` answered, and judges it as before) →
then every "no" is `200 {known: false}` with no reason: the token's audience a client of the app's scope and the chain
gate (paused, unknown key) → the budgets (30 an hour per identity, twice the app's sign-ins a minute per app (its
plan's `per_minute`), 3 per
session key; past one, `{known: false}`; alerts `lookup_budget_exhausted`: the app's budget once per app and clock
hour, the identity budget once per env and clock hour with no app, org or scope, the session-key budget none, a log
line only; since 2026-12-09 the app's budget is asked beside the session-key count, and the identity budget beside
the audience and chain-gate reads only when the audience is known good without a chain read (the app's own Google web
client, a `scope_for_client` answer this instance cached naming the app's scope, or, since D1040 and only for an app
with no web client of its own, one of Journear's shared Google clients as the env's config lists them,
`SHARED_GOOGLE_CLIENTS`), otherwise after them; judged and
charged in this order: a token for another client never touches the identity budget, an identity count taken beside
a chain gate that then refuses is given back in the background, and the app's budget is never asked for a request
refused before it) → the
path from the chain (`get_identity`: its own, or its account root's for an active member; a pending member, an unread
view or links not open are "no"; when the path is a member's root, the lookup also counts against the root's identity
budget, so one person's member wallets share one budget) → the wallet's rows in `on_chain` or
`confirmed` (since 2026-12-09 the rows of the wallet the token's own identity roots are read beside `get_identity`,
both only once 5b and step 6's three budgets (identity, app, session key) admitted the request. The root's budget of
a member's lookup (`pathBudget`) is judged after that rows read has started, since it needs the path: a member whose
root's budget is used up costs one D1 read, behind the token identity's own 30 an hour, the app's budget and the
session-key count. The rows are answered only when the chain names that same wallet
and they were read no more than 1 s (`EARLY_ROWS_MAX_AGE_MS`) before the chain answered, else the path's wallet's rows
are read then, as before; the path answered is always the chain's). `200 {known: true, path, generation,
entries: [{chain, address, salt, state}], memberPinRule}`; `state` is `on_chain` or `confirmed`, `memberPinRule` the
env's decision-16 switch. The API records the lookup (`wallet_lookups`, kept two days: the chains answered and, in
`confirmed`, those answered `confirmed`) for the confirm, discard and hold rules. Held reports (below) don't change
the lookup.

**`POST /v1/wallets/fingerprints/confirm`.** `{sessionPublicKey, issuedAtMs, addresses: {stellar?, evm?, near?},
signature}`, 1 to 3 chains. After a full sign-in (never an unlock). Order: gate → body (`400 bad_request`,
`stale_confirm`) → canonical addresses → signature (`401`) → 3 a day per session key (`429`) → switch on, a v5
contract (held reports don't stop it) → the six rules, any failure refusing the whole request: the session live in
the app's scope on a key-index-0 path and used (one read, no retry: `503 session_not_visible` when not seen); not the
row's writer; opened (`get_session_opened`, the chain's time) after the row went `on_chain` (the chain's time of the
block that showed the entry) plus 5 s (no stored time: refused; rows made before this change carry the API's own
clock, within about a second, inside the 5 s); this session key's lookup, made in the last 10 minutes, returned this
row (so an unlock of an older session fails it); each address equals the row's. Two confirms at once move each row
once. `200 {confirmed: [chains]}`: only `on_chain` rows of the chains named move to `confirmed`; every refusal after the
signature is `{confirmed: []}`. `502 near_unavailable` when the opened time can't be read; `503
fingerprints_unavailable` on a D1 failure. The vault (since step 0, D982 2026-12-09) sends it once the key has
arrived and its lookup has answered, in either order, and tries up to 3 times, 2 s apart, on a network failure, a
15 s time-out or a 5xx (each try signed afresh); a 4xx or a 200 is final. Three tries fit the 3 a day; the route is
unchanged.

**`POST /v1/wallets/fingerprints/withdraw`.** `{sessionPublicKey, issuedAtMs, chain, address, sentToPage,
shownInWindow, signature}`. Order: gate → body (`stale_report`) → canonical address → signature (`401`) → 5 a day per
session key (`429`) → the session live on chain in the app's scope (one read, no retry: `503 session_not_visible`
when not seen) → that chain's row of the session's own path (never
one named in the body), changed only if the reported address differs. A `pending` row (never on chain, never shown)
is deleted (and remembered with its address in `fingerprint_pending_withdrawn`, so a write already in flight doesn't
bring it back), so the wallet's next proven record makes it again; quietly, counted towards no hold, with one
`fingerprint_mismatch` alert (level `pending`) per scope and hour once more than 20 are reported. An established
record (`on_chain`, `confirmed`) → `withdrawn`, with one `fingerprint_mismatch` alert per wallet and chain (the
Support ID, the app, the chain, the two flags, the request id; no address, no `sub`), at most 10 per scope and hour,
then one alert of level `summary`. **D986's rule (numbers in `withdraw.ts`):** per scope over a sliding hour,
counting distinct wallets (reported: established records only; looked up: `wallet_lookups` rows whose lookup
returned an established record, `chains` not empty; a lookup that found nothing never counts): past max(5, 1% of the
wallets looked up) reporting wallets the scope's reports are **held**: each later report there turns only its own
record `disputed` (the state it had in `prior_state`, a pending one included), lookups and confirms go on; one
`fingerprint_withdrawals_held` alert, level `scope`. A **spike scope** has ≥ 50 wallets looked up, ≥ 2 reporting and
reporting ≥ 10% of those looked up, where "reporting" counts only reports on records that had been on chain for at least
24 hours when reported (`spike_counted`, set as the report is logged; migration 0042; the per-scope and `all_scopes`
holds count every established record's report); when 3 scopes are spike scopes in the hour, every scope's reports are held (`*`)
and the API sets the env's switch off (an `env_setting_changes` line, actor `api`; alert level `environment`). When
reports are held in 2 or more scopes within the hour (and no spike), every scope's reports are held (`*`) without
switching anything off (alert level `all_scopes`). The
count and the decision are one D1 transaction; a report that loses a race with a confirm is read again and applied,
up to 3 attempts in all, and one lost after that logs `withdrawal_lost` at error level. The alerts of levels
`all_scopes` and `environment` carry no app or org (they are about the whole env); each hold's alert is named by the
time the hold was set, so a new hold after a release alerts again. The held alert's detail carries the hour's counts:
`scopeWallets`, `scopeSpikeWallets` (those counting towards a spike), `scopeLooked`, `scopeThreshold`,
`spikeScopes`, `heldScopes`. Holds (`fingerprint_holds`) stay until staff release them (`instant-signin:release <scope>`;
`instant-signin:release '*'` or `instant-signin:on` for every hold at once, or `resolve-disputed … --release`). A
release is remembered (`fingerprint_hold_releases`): the rule counts only reports made after the latest release that
covers the scope, so the hour's earlier reports can't set the hold again. A report with `sentToPage: true` from an app whose own
setting is off (D988: its page never gets early addresses, or the setting was switched off since) is still applied,
with `sentToPage` read as false (the alert and the log say so), and the claim is logged (`sent_to_page_not_opted_in`):
a real "this isn't my address" is never dropped; the same when the app's setting can't be read (log
`sent_to_page_unreadable`); its window's reports (`shownInWindow`) are taken as from any app. A report on a `disputed` row is logged and changes nothing. Each withdrawal or dispute
logs one `fingerprint_withdrawal_trail` line (scope, Support ID, chain, outcome, source; at most 200 per scope and
hour, then one `fingerprint_withdrawal_trail_capped` line) for replay after a D1 restore. Taken with the switch off
too. Always `200 {reported: true}` (`503 fingerprints_unavailable` on a D1 failure).

**`POST /v1/wallets/early-addresses/discarded`.** `{sessionPublicKey, issuedAtMs, chains, reason, signature}`
(`reason` one of `mismatch`, `path_moved`, `pairing_failed`, `identity_unchecked`, `timeout`, `page_closed`, `other`; anything else
`400 bad_request`). A partner page had early addresses and the sign-in ended another way. Order: gate → body
(`stale_report`) → signature (`401`) → 3 a day per session key → the app has opted in (`apps.early_addresses`; else
nothing written, the same answer, D988: only an opted-in app's page is ever sent addresses) → this session key made a lookup for this app in the
last day that answered every reported chain as `confirmed` (the only chains ever sent to a page; else nothing
written, the same answer). One `early_addresses_discarded` alert per wallet, reason and UTC day (with the wallet's
Support ID, so staff can replay a withdrawal whose own report was lost); past 20 an hour for
one app, one `burst` alert for that app and hour instead (another app's still alert). `page_closed` (the tab closed
mid sign-in) never raises a per-wallet alert: it is counted in its own bucket per app and hour, and past 20 one
`burst` alert with reason `page_closed`; it never uses up the budget the other reasons alert from. Always
`200 {reported: true}`.

D997 (the card's copy, removed from the vault by quiet sign-in piece 3, D1009; the API still accepts these so that a
tab opened before that deploy can report): `reason` may also be one of the same seven with `copy_` before it (`copy_mismatch`, `copy_path_moved`,
`copy_pairing_failed`, `copy_identity_unchecked`, `copy_timeout`, `copy_page_closed`, `copy_other`; core
`EARLY_COPY_DISCARD_PREFIX`). It reports a sign-in whose page was sent nothing, but whose card (Journear's own, in
the vault frame) had offered a whole address for copying before the key, and the key did not confirm it; `chains`
are the ones offered. The app's opt-in is **not** asked for (the card is shown for every app); every other check,
the limits and the rating are the same (`copy_page_closed` is counted with `page_closed`; a copy report uses the
same hourly budget as a page's, and has its own row per wallet, reason and day). The alert's detail is then
`{chains, sentToPage: false, offeredForCopy: true, reason, supportId, requestId}` with the plain reason (no
`copy_`); a `burst` row says `offeredForCopy: true` when the report that met the limit was a copy's. A page's alert
is `{chains, sentToPage: true, reason, supportId, requestId}` as before. An API from before D997 answers `400
bad_request` to a `copy_` reason.

`mismatch` and `path_moved` (with or without `copy_`) are rated apart from the other reasons: 20 individual alerts
an hour per app of their own (`DISCARD_STOP_ALERTS_PER_HOUR`), and past that one `burst` alert of their own for the
app and hour (its `reason` is the report's). They neither spend nor depend on the other reasons' 20 an hour, so a
burst of timeouts or errors cannot leave one of them unwritten.

**`POST /v1/wallets/fingerprints/unverified`** (D982, the alerts piece; `src/fingerprints/unverified.ts`).
`{sessionPublicKey, issuedAtMs, chains, signature}` (`chains`: 1 to 3 of `stellar`, `evm`, `near`, each once, in that
order; no address or salt). The vault's early check found that a record the lookup served doesn't recompute to the
entry both NEAR providers agree on: the API's copy is not the one on chain. Order: the vault gate and the per-IP limit
→ body (`400 bad_request`) → `issuedAtMs` within 5 minutes (`400 stale_report`) → the session key's signature over core
`walletUnverifiedMessage` (`401 invalid_signature`) → the env's switch on (else nothing written, the same answer,
before any limiter or table) → 2 a day per session key (`429 rate_limited`) → ONE lookup by this session key for this
app in the last 10 minutes served every reported chain (else nothing written, the same answer); that lookup names the
wallet (a linked member's names the account root's). One `fingerprint_record_unverified` alert per wallet, chain and
served record (the generation and a short hash of the row's address, salt and time on chain: a changed record alerts
again); detail: the chain, the wallet's Support ID and the request id. A repeat (every alert already written) writes
nothing and uses no budget; a report with a new alert counts once toward 20 an hour for one app, past which one
`burst` alert for that app and hour is written instead, plus one `fingerprint_unverified_trail` log line per folded
chain (Support ID, chain). No record changes. Always `200 {reported: true}` (`503 fingerprints_unavailable` on a D1
failure).

**`POST /v1/home/fingerprint-withdraw`.** `{scopeId, chain, address}` (at most 512 bytes), through `homeGate`
(the auth origin, a fresh token, the Home key's signature, single use; 10 a minute per IP, 5 per Home key). Passport
Home derived another address than the record for that chain: the same effect as the vault's withdrawal (source `home`,
no app), on the identity's own path in that scope as the chain stores it. Always `200 {reported: true}`. Home's app
list (`GET /v1/home/apps`) is unchanged: no salt or record goes to Home.

**Housekeeping.** The hourly cron deletes `wallet_lookups` and `fingerprint_withdrawals` rows older than two days (log
`fingerprint_logs_pruned`), in batches of 2000, at most 10 a run; before migration 0040 it does nothing and logs
nothing. The same hourly run counts the records that went on chain in the last full clock hour
(`src/fingerprints/volume.ts`, the alerts piece): past max(200, 5 × the hourly average of the 24 hours before), one
`fingerprint_write_volume` alert for that hour (counts only; log `fingerprint_record_volume` with `records`); while the
env's switch is off it reads only the switch and logs nothing. Records written straight to the contract (not through
the API) aren't counted. The env's switches are set by `admin <env> instant-signin:on|off|member-pin` (with an audit line each); `on`
refuses while a row is `disputed` or the contract has no views (the disputed check is part of the write), and releases
every hold, the env's (`*`) and every scope's, naming them in its dry run and its result; `instant-signin:release
<scope>` releases a scope's hold and `instant-signin:release '*'` every hold (each refused while a row it covers is
`disputed`); a release's audit line names the holds removed. `instant-signin:resolve-disputed <scope | *> --release`
resolves the disputed records and releases the scope's hold (every hold for `*`) in one transaction; for a scope it is
refused when the scope has no hold of its own (records disputed only under `*`: use `'*'`). Staff
change records only by commands with an audit line: `instant-signin:resolve-disputed`, `instant-signin:stop-sending`,
`instant-signin:replay` (docs/operations.md "Instant sign-in"). `instant-signin:check-record <support id> [--chain …]`
is read only: whether each of a wallet's records matches the entry both providers hold, and whether a difference is
real (only on an `on_chain` or `confirmed` record) or expected; `generation differs` when the contract and the API are
at different generations (never a salt, an entry or an address printed). Each new alert kind has a
playbook (docs/playbooks.md).

### NEAR relay: `POST /v1/near/activate`, `POST /v1/near/relay` (D730–D739) · N

`src/near/` (`relay.ts` the routes, `delegate.ts` the decoder, policy and encoder, `relay-chain.ts` the chain reads,
`relay-config.ts` the config, `relay-funds.ts` the hourly check). A Hana user's NEAR wallet is an implicit account (64
lowercase hex of its Ed25519 public key) holding no NEAR. These two routes let it act through NEP-366 meta transactions:
the user signs a `DelegateAction`, Hana's relay account wraps it in its own transaction and pays the gas. Testnet only
(D733). What NEAR requires and who pays what was measured on near-sandbox 2.13.4, protocol 86
(`apps/api/test-sandbox/meta-tx.test.ts`; `docs/security.md` "NEAR relay"):

- A delegate action from an account that doesn't exist fails (`AccountDoesNotExist`): the account must exist first. A
  0-yocto `Transfer` to the 64-hex id creates it (balance 0, 182 bytes of storage, its key the full-access key; a
  zero-balance account, NEP-448). The two can't share a transaction: the delegate is applied before the Transfer creates
  the account. Hence `activate`, then `relay`.
- The new key's nonce is the creation block's height × 10^6; a delegate's nonce must be above the key's and below the
  current height × 10^6 (`DelegateActionInvalidNonce`, `DelegateActionNonceTooLarge`); `max_block_height` below the
  current height is `DelegateActionExpired`; NEAR accepts any height above (the relay caps it).
- The relayer pays the gas of everything AND every deposit the inner actions attach: a delegated `Transfer` of 1 NEAR
  from a zero-balance account is paid from the relayer's balance (the receiver gains 1 NEAR), and so is a FunctionCall's
  deposit. The user's balance stays exactly 0. Only zero-deposit FunctionCalls are relayed.
- A relayed transaction's own `status` is `SuccessValue` even when the inner call fails: the failure is in a receipt
  (`near/tx.ts` reads every receipt, so the relay answers `contract_rejected`).
- Costs at the minimum gas price (10^8 yocto/gas): a relay of one small call ≈ 0.0002 NEAR (about 2 Tgas burnt); an
  activation ≈ 0.0071 NEAR (the Transfer's receipt on a new implicit account burns 70.3 Tgas); while a relay is in
  flight the relayer also holds about 10× its prepaid gas at the pessimistic gas price (0.03 NEAR for 30 Tgas), refunded
  a few blocks later.

**Who may call (D735).** Both routes take the app gate (`appGate` kinds `near` and `near-activate`): `x-hana-key` and
an `Origin` in force for the app (the SDK's `hana.near.relay` and `hana.near.activate` call from the partner's page,
`credentials: 'omit'`), or the vault with an allowed `x-hana-parent-origin`; CORS and preflight as `/v1/app`. No session
credential is taken (the optional session proof of earlier rounds is removed: it cost chain reads before any counted
window). With `near.relay.requireKnownAccount` (the default; sandbox-dev `true`) both routes act only for a NEAR account
the wallet directory holds for exactly one user of the app's scope (`nearAccountKnown` → the directory's
`nearAccountUser`, `src/directory/near.ts`: `end_user_wallets` chain `near`, migration 0019); that user is counted too.
Otherwise `409 near_account_unrecorded` with `retryable: true` and `retry-after: 2` (the vault's wallet record usually
lands within a second of the login and can lag up to 15 s: the client retries for about 20 s); a failed read is `503
directory_unavailable`. Order for the client: login (the vault records the wallets) → `activate` → sign → `relay`.
`false` (testnet only) leaves the limits alone: anyone holding a publishable key can spend the relay within them.

**Bodies** (≤ 8 KiB, no other fields; `network` optional, `testnet` when absent):

| Route | Body | 200 |
|---|---|---|
| `/v1/near/activate` | `{accountId: <64 lowercase hex>, network?: "testnet"}`; idempotent | `{created: true, accountId, accessKeyNonce: "<u64>", blockHeight, transactionHash, nearTx}` (the chain's nonce of the new key), or `{created: false, accountId, accessKeyNonce: "<u64>" or null (the key was removed), blockHeight}` when the account exists (nothing sent; a concurrent copy of a creation answers this too) |
| `/v1/near/relay` | `{signedDelegateAction: <canonical base64 of borsh(SignedDelegateAction), ≤ 4096 bytes>, network?: "testnet"}` | `{transactionHash, status: "executed", nearTx}`: every receipt succeeded |

A delegate's nonce may be any value above `accessKeyNonce` and below (head height + 1) × 10^6. In activate's 200
`accessKeyNonce` is the chain's nonce of the account's key; in a `409 delegate_nonce_used` it is the lowest nonce Hana
will not accept for the sender, the larger of Hana's floor and (when the chain was read) the key's nonce on chain: a
client builds above it and asks the user to approve again (the core picks one near
(height − 10 000) × 10^6 for test apps); its `max_block_height` between the head + 3 and the head + 1000 (`blockHeight`
in the activation answer). Activate's `created: true` comes once the creating transfer executed (`EXECUTED_OPTIMISTIC`)
and its `accessKeyNonce` and `blockHeight` are an optimistic read: the new key reaches final finality on every
provider a block or two later. A test app's vault reads final on both providers before it signs, and waits up to
10 s for such a key (D941); the API's answer is unchanged.

**Relay checks, in order** (each counter, where it is charged and given back, and who can cause it: `docs/security.md`
"The NEAR meta-transaction relay"):
1. The app gate (`401 missing_key` / `unknown_app`, `403 app_suspended` / `scope_conflict` / `origin_not_allowed`), then
   the per-IP window across every app (30 a minute, `429 rate_limited`).
2. The relay configured (`503 relayer_unconfigured` unless `NETWORK` is `testnet`, `NEAR_RELAY` parses with at least one
   receiver, the relay account is neither `RELAYER_ACCOUNT` nor `SIGNER_ACCOUNT`, and `NEAR_RELAY_KEYS` holds distinct
   keys none of which a pool holds, compared by public key).
3. The body (`400 bad_request`; `413`), `network` (`403 mainnet_not_allowed` for `mainnet`, `400 bad_request` otherwise).
4. The strict decode (`400 bad_delegate` with `reason` `truncated`, `trailing_bytes`, `too_large`, `bad_account`,
   `bad_method`, `key_type`, `signature_type`, `too_many_actions`) and the policy: `400 sender_not_implicit`, `403
   action_not_allowed` (`index`, `action`: anything but `FunctionCall`), `400 bad_delegate` (no actions), `403
   deposit_not_allowed` (`index`), `403 receiver_not_allowed` (`receiverId`), `403 gas_too_high` (`maxGas`); then `400
   bad_delegate_signature` (the delegate's Ed25519 signature over `sha256(u32le(2^30 + 366) ‖ borsh(DelegateAction))`).
5. The directory (above).
6. **The sender's nonce floor** (the highest nonce this relay sent or saw used on chain for the sender; durable, only
   grows): at or below it, `409 delegate_nonce_used {accessKeyNonce: the floor}` with no chain read and nothing counted.
7. A copy of a request in flight (its hash, 20 minutes): `409 already_relayed`, nothing counted.
8. The sender's minute (10), then the app's minute (120) and the env's minute (`relaysPerMinute`, 300; sandbox-dev 200):
   `429 rate_limited` (`error` names the window).
9. Two chain reads side by side (the final head block, cached a second per isolate; the sender's key): `502
   near_unavailable`, `409 account_not_activated`, `409 access_key_missing`, `409 delegate_nonce_used {accessKeyNonce}`
   (the chain's nonce: the floor rises to it and the three minute hits of step 8 are given back), `400
   delegate_nonce_too_large`, `400 delegate_expired` (`blockHeight`), `400 block_height_too_far` (`blockHeight`,
   `maxBlockHeight`).
10. The daily windows: the sender (`perSenderPerDay`, 100; sandbox-dev 50), the directory user (200), the app
    (`perAppPerDay`, 5000; sandbox-dev 2000), the env (`relaysPerDay`, 20000; sandbox-dev 10000).
11. The budgets: the app's day (`appDailyBudgetNear`, 1 NEAR, sandbox-dev too since D924, 3 in the judging week's deploy: `429 app_budget_exhausted`), the env's day
    (`dailyBudgetNear`, 5 NEAR, sandbox-dev too since D924, 6 in the judging week's deploy: `503 relay_budget_exhausted`), each with `retry-after` to the next UTC day. A relay
    reserves `(inner gas + 5 Tgas) × gas price`, in the UTC day of the request's time, where its settlement lands too
    (D956): a request timed before 00:00 UTC that reaches the budget up to 5 s after it still counts in that day; later
    (or with the API's time ahead of the budget object's by more than 5 s), `503 rate_limiter_unavailable` with
    `retry-after: 1`, nothing counted or sent (the retry counts in the new day; never "used up").
12. The relay (below). A refusal at steps 10–11, or a relay the key object refused before any broadcast (it says so:
    the in-flight cap, its own config, testnet and role checks, a key it can't load, a chain read before the first
    send), gives back the daily windows and forgets the hash: nothing can land. Anything else, sent or unknown (executed,
    failed on chain, a timeout, an RPC error during the send, a node refusal, a key object that failed or couldn't be
    reached), is treated as sent: the sender's floor rises to the delegate's nonce and the copy mark stays; the client
    re-signs with a higher nonce. The budget gives back what never executed. The settlement gives back the reservation less what
    burnt, and charges a spend above it.

**Activate checks, in order:** the gate (per IP 10 a minute across apps), the config, the body, the directory; then the
account's minute (5: one public id can't spend the shared minutes), the app's (60) and the env's (300) activation
minutes, every request counted, "already exists" answers included; the chain reads; an existing account answers
`created: false`; for a missing one the directory user's day (2), the app's (`activationsPerAppPerDay`, 200, sandbox-dev too since D924, 300 in the judging week's deploy) and the
env's (`activationsPerDay`, 1000) days, then the budgets (an activation reserves `100 Tgas × gas price +
activationYocto`), all given back when nothing is created; the settlement never gives back the transferred amount.

**The relay** goes through the key object `near-relay-key-<i>` (`i` = sha256(sender) mod the key count). It signs
`Transaction {signer: near.relay.account, receiver: the sender, actions: [Delegate(the signed bytes exactly as
received)]}` (activation: `[Transfer(near.relay.activationYocto, default 0)]`), one action, with the pools' nonce
machinery, checks `NETWORK` and its role again, and takes at most `inFlightNear ÷ (keys × (maxGas + 5 Tgas) × gas price ×
12)` relays in flight (sandbox-dev 83 per key; beyond it `503 relayer_busy`, nothing sent). It waits for every receipt
(`EXECUTED_OPTIMISTIC`) up to 30 s. Answers past the relay:

| Status | Code | When |
|---|---|---|
| 200 | — | `{transactionHash, status: "executed"}` |
| 422 | `contract_rejected` | an inner call failed (`status: "failed"`, `error` the contract's panic text, `executor`, `transactionHash`) |
| 422 | `delegate_rejected` | NEAR refused the delegate itself (`reason` `expired`, `invalid_nonce`, `nonce_too_large`, `access_key`, `invalid_signature`, `sender_mismatch`, `account_missing`; `status: "failed"`, `transactionHash`) |
| 504 | `timeout` | no outcome in 30 s (`status: "pending"`, `transactionHash`: poll it; never resend blind) |
| 409 | `already_relayed` | a copy of a request this key relayed in the last 30 s |
| 502 | `near_unavailable`, `near_rejected`, `near_error` | as "Relay errors"; `near_rejected` includes a relay account short of balance (`NotEnoughBalance`: the reservation is kept, log `near_relay_balance_short`) |
| 503 | `relayer_busy`, `relayer_unavailable` (`retry-after: 1`), `relayer_unconfigured` | as "Relay errors"; `relayer_busy` also for the in-flight cap |

Every failure after the relay's transaction was broadcast carries its hash as `transactionHash` and `nearTx` (the same
base58 value): the 422s, the 504, `near_rejected`, `near_error` and a `relayer_busy` whose transaction was dropped or
couldn't get a valid nonce. The SDK passes it on as `data.transactionHash`, with `delegate_rejected`'s `reason` as
`data.nearReason` and `retry-after` as `data.retryAfterS` (D788). `/v1/near/activate`'s failures past the relay are the
same answers.

**Budget alerts.** Once a day's reservations reach 80% of the env's budget, one `near_relay_budget_high` security event
a day (`{day, spentYocto, budgetYocto, thresholdPct}`, amounts only; migration 0020). Not counted in the app's relay
quota or the usage ledger (not billed).

**Billing records** (D863; live on sandbox-dev since 2026-12-01): every NEAR transaction the relay sent for a user that may have reached the
chain (anything but "certainly not sent") leaves one row in D1 `near_relay_billing` (migration 0023, WITHOUT ROWID),
keyed on (network, transaction hash): org, app, environment, kind (`delegate`/`activation`), the relay's answer code,
the outcome, gas and tokens burnt (yoctoNEAR), the NEAR the relay attached or sent for the user, the contract a
delegate called and its method names, the relay key and its nonce, and once read at FINAL the block hash (height and
time when the budget allows). Pseudonymous: no name, email, account id, user id or IP (an activation's receiver is not
kept); the hash is public chain data that can be traced to an account. Written AFTER the answer (`waitUntil`): the
relay waits for nothing. **Final at once** (no chain read): an `ok` relay (`figures_from: 'relay'`: the relay waited
for every receipt at EXECUTED_OPTIMISTIC and summed the transaction's and every receipt's gas and tokens burnt) and a
relay that certainly never ran (`near_rejected`, `relayer_busy` with a hash: `not_executed`, nothing burnt). Every
other record (a contract or delegate failure, a timeout, an RPC error) is read by the cron. A failed write is parked
in a bounded queue on the RateLimiter object `near-relay:billing` (500) and written by the cron; a result with no hash,
or a park that fails, is counted as a miss. **The cron** (at :01, :16, :31 and :46, D1141; isolated: nothing it throws reaches
the other jobs): at most 10 outside fetches through a client of its own (one endpoint a call, its own health: it never marks an
endpoint down for the relay); writes the parked records (a row D1 refuses for good, a constraint or bind-type error or a write
INSERT OR IGNORE skipped with its row absent, is counted as a miss and dropped so it can't block the queue; the relay's
own write counts such a row as a miss at once); once a UTC day reads each relay key's nonce (`view_access_key`:
the nonce of the key's last transaction the chain included; a key is done for the day only once its nonce was read,
compared and marked, so a read that failed, had no room in the budget or was refused by the platform, or whose result
the store couldn't keep (`store_unavailable`), is logged, `near_billing_nonce_unread`, and read again by the next run;
a key the relay account doesn't hold is logged `near_billing_key_missing` `relay_key_missing`; a key due and unread
all of yesterday and still unread today counts in `uncheckedKeys`, while a key with no record for yesterday (a new key,
the first billing record, a cron gap) is first seen today and counts only if still unread tomorrow; the nonce reads are
reserved with the cron's safety checks, the record reads come after them, D1141 phase 2) and, when it moved since the day before, requires a record
with that nonce (any outcome but `not_executed`), else counts one `unrecordedLast` for the key (it proves the most
recent transaction per key per day has a record, not every one: nonces jump with the relay key object's reservations
and refused transactions, so gaps can't be counted); reads due records oldest `next_try_at` first with `tx` `wait_until: 'NONE'`, final only when the node says
`FINAL` (status: `failed` when the transaction or the user's own action failed, `executed` with `had_failed_receipt`
when only a later callback receipt did), else again later, doubling from a minute to six hours; a record is `unknown`
only after 8 actual reads and six hours (one starved of budget, or whose read the platform refused, keeps its tries
and is only late); fills block height and time with what
budget is left; copies final records to the usage ledger (`usage.record_near_relayed`, migrations-usage 0010).
`near_billing_late` once a UTC day with `{misses, parked, notFinal, unmirrored, unrecordedLast, uncheckedKeys}` (not
final six hours on; not copied an hour on; relay keys whose nonce went unread all of yesterday and so far today). D1 rows written per relay: about 5 for the usual final-at-once record (the insert: the row and
its two index entries; the ledger copy's mark: the row and its to-do entry), one or two more for a record read at
FINAL. Throughput: 96 runs a day × 10 fetches, up to 960 FINAL reads a day; a backlog above it waits and is alerted
late, never marked `unknown` for want of reads. Never pruned; kept through a user's erasure. Records exist only from
the deploy on.

**Funds check** (hourly cron, `relay-funds.ts`): the relay account's balance (`view_account`, final) below
`near.relay.lowBalanceNear` (default 2 NEAR), or the account missing, writes one `near_relay_balance_low` security event a
UTC day (`{account, balanceYocto, missing, thresholdYocto, day}`); off without `NEAR_RELAY`, `NEAR_RELAY_KEYS` or on
another network. The admin's Security & monitoring view shows both kinds; its feed emails them; playbooks
`near-relay-budget-high`, `near-relay-balance-low`.

Logs: the request line (`code`, `nearTx`), `relay_dispatched` / `relay_retry` / `relay_rejected` with `pool: "near"` and
`method` `delegate` or `activate`; `near_relay_alert_failed`, `near_relay_funds_check`, `near_relay_balance_short`,
`near_relay_floor_failed`. No account id, key, signature or path is logged.

### EVM gas sponsorship: `POST /v1/evm/sponsor/prepare`, `POST /v1/evm/sponsor/send`, `GET /v1/evm/sponsor/status` (D830–D851, D856) · X

**Built, not live.** No env has `evm.sponsor` (sandbox-dev neither) and no deployed Worker has the `EVM_RELAYER`
binding, so on every deployed env all three routes answer `503 sponsorship_unconfigured` before anything is read. Base
Sepolia (84532) only once the delegate is deployed and pinned; 31337 in `local*` envs (the e2e stack runs these routes
and the real relayer object over its mocked chain). Code: `src/evm/sponsor.ts` (prepare, send, the session proof, the
cron check), `sponsor-settle.ts` (settlement, the reconciler, retention), `sponsor-checks.ts` (the strict bodies, the
allowlist, both signatures, the delegation, revert data, the success rule, the fixed limits), `op-fee.ts` (gas with the
relayer's own `intrinsicGas`, fees from the relayer's `maxStartingFees`, the OP Stack L1 and operator fees, the worst
case, a receipt's checked cost), `sponsor-status.ts`, `sponsor-ports.ts` (the seam to the relayer object,
`evm-relayer.ts`, and the chain client, `evm/sponsor-chain.ts` `sponsorChainFor`: one trusted read endpoint).

A Journear user's EVM account runs a batch of allowlisted calls through the EIP-7702 delegate
(`contracts/evm-delegate`, `HanaDelegateExecutor`) while Journear's relayer pays the network fee. **Who calls:** prepare
and send only the vault (`VAULT_ORIGIN` acting for an allowed `x-hana-parent-origin`, D832: the signatures never reach
the partner page), each with the user's **session proof** (D856, the section above); status the partner page too. All
three take the app gate (kind `evm-sponsor` for prepare and send: one per-IP window across every app, 30 a minute; kind
`evm-sponsor-status` for status: its own, 60 a minute). **Off** (`503 sponsorship_unconfigured`, checked first, before
the gate) unless `EVM_SPONSOR` parses (`evm/sponsor-config.ts`, with core's pinned delegate table, testnet only), the
`EVM_RELAYER` binding exists, `EVM_RELAY_KEYS` is set and, outside `local*` envs, every sponsored chain has its keyed
read endpoint `EVM_SPONSOR_RPC_<chainId>` (an https URL; D851 as amended 2026-11-18: never the public `rpc` instead).
A missing one logs `evm_sponsor_config` `evm_sponsor_rpc_missing` with `chainIds` (never a URL), once per isolate, and
the 15-minute cron's relayer checks skip as when sponsorship is off.

Conventions: strict JSON bodies (an unknown field is `400 bad_request`; `sessionProof` is the one extra key; an object
that repeats a key is `400 bad_request`: the text a reader sees is the object acted on, D856); `chainId`
a safe positive integer; addresses `0x` + 40 hex, all lowercase, all uppercase or exactly EIP-55 (answers are EIP-55);
data `0x` + whole bytes; every other integer a canonical decimal string (`value`, `executeNonce`, `deadline` in unix
seconds, `minGas`, the authorization's `nonce`). The body is parsed once: the strict shape, the proof's hash and every
later check read that one object. Errors are the API's usual `{error, code, requestId, …}`; a `retry-after` header
comes with `retryAfterS` in the body. Types and response guards: `packages/core/src/api-types.ts` (`EvmSponsor*`).

**The session proof, as built** (both routes, after the body's shape and before any window, replay check, directory
read or chain read; each refusal counts nothing shared): core's `checkEvmSponsorSessionProof` with `method` from the
path (`401 missing_session_proof`, `400 bad_session_proof`, `400 stale_session_proof {serverTimeMs}`, `401
invalid_session_signature`, `400 bad_wallet_proof`); then the route's own stateless checks (send's steps 1–3 below;
prepare's chain, app and calls); then the single-use marker `identity-proof:<session key hex>` until `issuedAtMs + 120
s` (`409 proof_replayed`); the share in `session` mode (`checkShare`: `410 session_ended` with its `reason`, `503
config_unavailable`); the session on chain in the app's scope with **one** read (`checkChainSession` `singleRead`, as
any throwaway key reaches it, D513: not visible yet `503 session_not_visible`, `retry-after: 1`; expired or revoked
`410 session_ended`; another scope `403 scope_mismatch`; `502 near_unavailable`); with `requireKnownAccount`, the
account's directory user (below) must be the session path's account root's (`directoryUser`): none yet `409
account_unrecorded` (`retryable`, `retry-after: 2`), another user `403 account_mismatch`, a failed read or a missing
directory key `503 directory_unavailable`.

**`POST /v1/evm/sponsor/prepare`** `{chainId, account, calls: [{to, value, data}], sessionProof}` (1 to 8 calls) → 200
`{delegation: "none" | "journear" | "other", accountNonce, executeNonce (null for "other"), serverNow, relayer,
implementation, minGasFloor, maxMinGas, deadlineMaxS, allowed, reason?}`. Checks the chain, the app and every call as
send does (steps 1 below, same codes), the session proof; then the account's prepare minute (10; only its own session
reaches it), the app's (600) and the env's (2000) prepare minutes (`429 rate_limited`); then the account's code and
pending transaction count, the relayer's balance (cached 3 s per isolate) and `nonce()` (run as the delegate through a
state override when the account has no code; `502 evm_rpc_unavailable`). `allowed: false` with `reason`
`delegated_elsewhere`, `paused` (the relayer is halted, D851, or its balance is under 3 × the cheapest batch's worst
case), `not_available` (the user's failures for the day: never named), `budget_exhausted` (the app's or the env's day
can't take another batch at the fee cap) or `gas_too_high` (no minGas above the floor fits `maxGasPerTx`). `maxMinGas`
is the largest `minGas` whose gas limit fits `maxGasPerTx` for these calls (with the authorization when `none`),
computed on a calldata shape that costs at least any real batch (its deadline, minGas and signature words without a
zero byte), so a send at exactly `maxMinGas` always fits. Signs
nothing, sends nothing.

**`POST /v1/evm/sponsor/send`** `{chainId, account, calls, executeNonce, deadline, relayer, minGas, signature (65 bytes r
‖ s ‖ v), authorization?: {chainId, address, nonce, yParity, r, s}, sessionProof}` → 200 `{transactionHash, status:
"executed"}` (and `replay: true` when it answers a copy from the audit row). Checks, in order, stopping at the first
failure; nothing before step 7 reads the chain, and nothing shared (the app's or the env's windows) is counted before
step 12:
1. The chain (`400 chain_not_enabled`), the app has targets on it (`403 app_not_sponsored`), every call: at most
   `maxCallsPerBatch` (`400 too_many_calls`, `maxCalls`), value 0 (`403 value_not_allowed`, `callIndex`), never the
   zero address, the account, the delegate or the relayer (`403 target_not_allowed`, `callIndex`), an allowlisted target,
   selector and exact calldata within `maxDataBytes` (`403 call_not_sponsored`, `callIndex`).
2. `relayer` is the config's (`400 wrong_relayer`); `minGasFloor ≤ minGas ≤ maxGasPerTx` (`400 min_gas_out_of_range`,
   `minGasFloor`, `maxGas`); `now + 30 ≤ deadline ≤ now + deadlineMaxS` (`400 deadline_out_of_range`, `serverNow`,
   `deadlineMaxS`).
3. The Execute's EIP-712 signature (the implementation is always the chain's pinned delegate, never the request's)
   recovers to `account`, low s, v 27/28 (`401 invalid_signature`); the authorization, when present: its `chainId` is the
   chain's, never 0 (`400 bad_authorization`), its address the pinned delegate (`403 authorization_not_pinned`), signed
   by the account (`401 invalid_authorization_signature`).
4. The session proof's stateful part (above): its single use, the share and the session on chain, the directory.
5. **Replays, no count, no chain read:** `executeNonce` below the account's durable floor (the lowest nonce not known to
   be used; it rises past a batch's own nonce only on the relayer's verdict at confirmed depth that it executed, never
   from a head read or a figure an RPC reported) is answered from the audit row of the same digest for this app (below) or `409 nonce_stale {executeNonce:
   the floor}`; a digest marked as sent (until its deadline + 2 min) is answered from its row, or `409 in_progress`
   (`retry-after: 2`) while the first copy runs.
6. What only the session's holder pays for: the account's minute (6) and the user's day of attempts (`perUserPerDay` ×
   3; the account's without a directory user): `429 rate_limited` (`retryAfterS`; `error` names the window). A refusal
   after the chain reads keeps these, and only these, unless it is not the user's doing (the relayer's balance, halt,
   busy, fees: they come back too).
7. The chain: the account's code, its latest and pending transaction counts, the latest base fee and the relayer's
   balance (cached 3 s) (`502 evm_rpc_unavailable`). Code other than nothing or `0xef0100 ‖ the pinned delegate`: `409
   delegated_elsewhere` (D840). No code and no authorization: `409 delegation_required`. Delegated already: the
   authorization is left off (a type-2 send). The authorization is attached only when the account has no code and its
   pending and latest counts are both the authorization's nonce (nothing of the account's own in flight): else `409
   authorization_nonce_stale {accountNonce}`.
8. Gas: `ceil((intrinsicGas + 2 600 + 29 800 + 1 400 per further call + 2 per byte of the calls' data + minGas + 3 000)
   × 1.1)`, where `intrinsicGas` is the relayer's own (`evm-relayer.ts`: 21 000, calldata at 4 a token and at least
   EIP-7623's 10 a token, 25 000 per authorization), so the relayer's own check (gas ≥ intrinsic + minGas) always holds;
   never `eth_estimateGas`; above `maxGasPerTx`: `403 gas_too_high {maxGas}`, before anything is reserved. Fees:
   `maxFeePerGas = min(2 × base fee + tip, the relayer's maxStartingFees)` (room for its two +12.5% replacements within
   the cap), the tip its starting edge at most; a base fee above it: `503 gas_price_too_high` (`retry-after: 30`). Then
   side by side: `nonce()`, the L1 data fee's bound (OP Stack: the GasPriceOracle's `getL1FeeUpperBound(size)`, the size
   an upper bound of the unsigned transaction: calldata + 200 + 128 per authorization) and the operator fee's bound (OP
   Stack Isthmus: `getOperatorFee(gasLimit)`; a chain whose oracle reverts it has none, 0), any other failure `502
   evm_rpc_unavailable`. `executeNonce` is not `nonce()`: `409 nonce_stale {executeNonce: the chain's}` (below it, the
   account's minute hit is given back; the floor is not raised from this head read, which a reorg could undo).
9. **The relayer's balance, a first look** (read at step 7, cached 3 s per isolate and forgotten after each send): at
   least `lowBalanceEth` (so the alert fires while in-flight work can still finish) and 3 × this send's worst case (step
   13): else `503 sponsorship_paused` (`retry-after: 300`), the day's `evm_relay_balance_low` (with `neededWei`), the
   user's attempts back, nothing reserved or sent. The binding check is step 15's.
10. The digest is marked (atomic; a concurrent copy is `409 in_progress`).
11. **The app's share of the relayer:** at most 4 of an app's sends open on a chain (rows `sending`, `sent`,
    `timeout`, `unknown`, `rejected`; the relayer takes 8 unmined across every app), counted from the audit rows, never
    a counter that could leak: a first look here; when full, the app's own `timeout`/`unknown`/`rejected` rows (at most
    4, never a live request's) are settled inline by the reconciler first; the binding count is the audit row's insert
    (step 15, the same statement as the funds check). Full: `429 relayer_busy` (`retry-after: 5`).
12. **The shared windows, only now:** the app's minute (120), the env's (`sendsPerMinute`), the directory user's day
    (`perUserPerDay`), the app's (`perAppPerDay`), the env's (`sendsPerDay`); then a failure slot of the user (the
    account without a directory user): 3 failed sends a UTC day, then `429 too_many_failures`.
13. **The worst case, reserved before sending:** `gasLimit × maxFeePerGasGwei` (the cap: the relayer may replace the
    transaction with fees up to it) `+ the L1 bound + the operator bound`, from the app's day budget
    (`appDailyBudgetEth`: `429 app_budget_exhausted`) then the env's (`dailyBudgetEth`: `429 budget_exhausted`), each
    atomic in its object, `retryAfterS` to the next UTC day. The failure slot and both budgets count in the UTC day of
    the request's time, where their settlement lands too (D956): a request timed before 00:00 UTC that reaches them up
    to 5 s after it still counts in that day; later (or with the API's time ahead of the object's by more than 5 s),
    `503 rate_limiter_unavailable` with `retryAfterS: 1` and `retry-after: 1`, nothing counted or sent (the retry
    counts in the new day; never `too_many_failures` or a used-up budget). **Everything from here runs inside the request's
    `waitUntil`**: a client that goes away doesn't stop it.
14. **The simulation:** `eth_call` from the relayer to the account with the exact calldata at the gas limit less 25 000
    per authorization (eth_call carries no authorization list), the account's code overridden to the delegation
    designator when the authorization is attached. A revert: `422 simulation_reverted` with `revertData` (well-formed
    hex, at most 2 KiB, else left out, never truncated) and `callIndex` (from a `CallFailed(index, reason)` naming a call
    of the batch); nothing is spent, the failure counts.
15. The audit row (`evm_sponsor_sends`, status `sending`; `503 audit_unavailable` without it, nothing sent), written by
    one `INSERT … SELECT … WHERE` only while the app has fewer than 4 sends open (else `429 relayer_busy`) and the balance
    covers 3 × (the reserved worst cases of every send of the chain
    already committed: rows `sending`, `sent`, `timeout`, `unknown`, `rejected`, not replays, plus this one's): D1
    serializes concurrent requests from any isolate, so no more sends reach the relayer than its funds can pay for, and
    it never meets an `insufficient_funds` refusal through a burst. Short: `503 sponsorship_paused`, everything given
    back, `evm_relay_balance_low`. Then the relayer object `evm-relayer-<chainId>-0` (`send`; it recomputes the digest and calldata and checks them itself; its
    answer's digest must be the handler's, its `broadcast` one it knows, and its hash its raw transaction's keccak when
    the raw comes back). A coded refusal (`Error('evm_relayer:<code>[:<reason>]')`: it sent nothing) gives everything
    back, the row `refused`, the user's attempts too unless their input caused it (`invalid_request`,
    `deadline_passed`): `relayer_busy` → `429 relayer_busy` (`retry-after: 2`; `:account`, that account's previous batch
    not yet seen mined by the relayer's run: `429 account_busy`, `retry-after: 5`), `invalid_request` (the relayer refusing
    the handlers' own checked request: our mismatch) → `503 internal_error` with `evm_relay_stuck {internal}`; the
    relayer returns these as values (`{ok: false, refused, reason}`) and a thrown coded error is read the same way, `relayer_halted` → `503 sponsorship_paused`
    (`retry-after: 300`), `fees_too_high` → `503 gas_price_too_high` (30 s), `fees_too_low` (the relayer's follow-up:
    the fees below the base fee with margin) → `503 gas_price_too_high` (15 s), `daily_cap` → `429 budget_exhausted`,
    `relayer_unconfigured` / `relayer_misconfigured` → `503 sponsorship_unconfigured`, `rpc_unavailable` → `502
    evm_rpc_unavailable`, `deadline_passed` → `400 deadline_out_of_range`, anything else `503 relayer_unavailable`. Any
    other failure is unknown (it may have broadcast): `503 outcome_unknown` (`retry-after: 2`), the row `unknown`,
    the reservation and counts kept (the reconciler settles them), the mark dropped so the same batch can be sent again
    (the relayer is idempotent per digest).
16. **A batch no node took** (`broadcast: "rejected"`: the relayer gave its nonce to its own cancel at once) is answered
    now, never after a wait: the row `rejected` with `rejection` `<cause>:<code>`; the money settles later to the
    cancel's cost (the reconciler, from the relayer's `lookup`: `mined`, `outcome: "cancel"`, `costWei`, or the cancel's
    own receipt). By `rejection.cause`: `request` (the batch's own size or shape) → `422 not_executed`, the failure
    charged (the relayer's `authority_reserved`, the user's own account having other transactions waiting: `422
    account_pending`), but not for `gas_limit`: the gas is the handler's own, so a refusal over it is ours (D847) → `503
    relayer_unavailable` ("couldn't be sent right now", retry after 60 s), the user's attempts, the shared windows and
    the failure slot back, the relayer not halted, logged `evm_sponsor_gas_refused` and the hour's `evm_relay_stuck
    {rejected: "gas_limit", gasModel: true}` for staff; `pricing` (turned away over its fees) → `503 gas_price_too_high` (15 s), the user's attempts, the shared
    windows and the failure slot back, no alert; `relayer`, and any cause this API doesn't know → `503
    sponsorship_paused`, the same given back, and `evm_relay_stuck {rejected: <code>}` (the relayer halts itself on such
    a refusal). A malformed rejection is read as `relayer`.
17. The receipt, polled for up to 30 s with nothing held over the relayer's `lookup`: its mined hash when it has one,
    else every hash it lists for the digest and the one answered. None: `504 timeout {transactionHash}` (the row
    `timeout`, settled later by the reconciler). **Success** is status 1 and an `Executed(digest)` log emitted by the
    account itself with the signed digest, from the first receipt of one of the row's own hashes (at head, not at
    confirmed depth): 200; the failure slot comes back. The account's nonce floor rises past `executeNonce` only on the
    relayer's verdict at confirmed depth (its `lookup` `mined`/`execute` naming this transaction), and the reconciler
    checks every row settled at head against that verdict and corrects a reorg (below). Status 0: `422 reverted {transactionHash}`; status 1
    without that log (an authorization the network skipped, the deadline's self-transfer): `422 not_executed
    {transactionHash}`; both are charged and count as failures.

**Settlement**, once per row whoever gets there first (the request, or the reconciler): the row moves from its open
state to its outcome by a conditional update, and only the caller that moved it changes the budgets and the app's slot.
The reservation less the receipt's cost (`gasUsed × effectiveGasPrice + l1Fee + operatorFee`, as the chain client parses
an OP Stack receipt; an OP receipt without `l1Fee` is charged the bound) comes back into the day window it was taken
from, a spend above it is charged. A receipt outside what was reserved (`gasUsed` below 21 000 or above the gas limit,
`effectiveGasPrice` above the cap, `l1Fee` above twice the bound, an operator fee above its bound) settles at the
reservation and writes `evm_relay_receipt_odd`. Within the cap, the receipt's gas price is never billed above the max
fee per gas the relayer signed for the version that was mined (its `lookup`'s `versionFees`; for a first version the
handler's own fee): a receipt reporting more is billed at that max fee (the billing record's `effective_gas_price_wei`
too), logged `evm_sponsor_receipt_price_capped` and counted in the hour's `evm_relay_receipt_odd`
(`priceAboveMaxFee`, D868). A relayer `replay` (it had sent the digest) gives this copy's
reservation, counts and slot back, after its row records `replay` (and only if this request moved the row), and settles
nothing. A refusal at steps 11–13 or a simulation or RPC failure before the relayer gives back what it took (the mark,
the slot, the shared windows, the failure slot, the budget), except that a simulation revert keeps the windows and the
failure slot. **Copies** are answered from the latest audit row of the same chain, digest and app, never from the chain:
`executed` the same 200 with `replay: true`; `reverted`/`not_executed` the same 422; a rejected batch the same answer as
its send; `sent`/`timeout` `504 timeout` with the hash; `lost` or `mined` (given up, or mined with its result unread)
`409 outcome_unknown` with no retry; `consumed_elsewhere` `422 not_executed`; `duplicate` rows are skipped; anything
else open `409 in_progress` (a row `unknown` or
`refused` has no mark, so its batch goes to the relayer again).

**The reconciler** (every cron run, `reconcileEvmSends`; at most 20 rows a run, oldest update first): every row still
`sent`, `timeout`, `unknown` or `rejected` a minute after its last update, and `sending` only 5 minutes after (a live
request's row is never raced). Every hash the relayer reports for the digest (its answer, and each lookup's list of
versions: fee bumps, the cancel) is persisted on the row (`tx_hashes`) and read. A row settles **only** from (a) a
receipt for one of its own hashes, as above (for a `rejected` row any hash but its batch's is the cancel's: `not_executed`,
billed `cancelled`), or (b) the relayer's `lookup` (D851): `mined` (at confirmed depth) with its cost, at once for a
`rejected` row and for any other when the receipt itself still can't be read an hour past the deadline (the row
`mined`, or `not_executed` for a cancel; the money the relayer's cost, at most the reservation); `closed`
`consumed_elsewhere` (not charged, D869: the row `consumed_elsewhere` settled at 0, the reservation given back to the
app's and the env's day budgets, the user's, the app's and the env's day counts, the user's attempts and failure slot
given back once (a `rejected` row's counts were settled at its rejection: only its money comes back); the row moves
only from the status it was read in; `evm_relay_nonce_taken` with `charged: false`). A
lookup's mined hash counts only when it lists it as one of the batch's versions. Nothing is inferred from the relayer
not knowing a digest: anything else stays open, and an hour past the deadline is `lost` (the reservation kept), but only
when the relayer's `lookup` answered and every receipt read succeeded and found nothing (a failed read decides
nothing). A second row of one digest (a first attempt `unknown` because the relayer failed before saving, then the real
send) whose transaction is billed to the other becomes `duplicate`: settled at zero, its reservation and failure slot
given back, so the money is charged once. **The reorg check:** every row settled from a head receipt (`confirmed_at`
NULL) is compared with the relayer's `lookup` once it says `mined`: the same hash confirms it (and raises the account's
floor); another of the batch's own versions corrects it: the row takes that transaction's outcome and cost, the budgets
move by the difference, and a correction billing record (`fix:<send>`, naming the record it supersedes) is added,
never an edit. A row
moves (with its billing record, below) before anything is given back, and only the caller that moved it gives back. A
row still open 10 minutes after its reservation writes `evm_relay_stuck` (once an hour per chain).

**Billing records** (D852): every sponsored transaction that reached the chain (`executed`, `reverted`, `not_executed`,
`cancelled` for the relayer's cancel, `mined` when only the relayer's cost is known) and every charge without a mined
transaction of its own (`lost`, the kept reservation as the amount; `consumed_elsewhere`, settled at 0 with no cost
figures: not charged, Journear's own loss, D869) leaves one row in
`evm_sponsor_billing`, written in the same D1 batch as the audit row's final move: org, app, chain, environment,
transaction hash, block number and time, gas used, effective gas price, execution cost, L1 data fee, operator fee,
total cost, settled amount, the number of calls, each call's allowlisted target and selector, whether it carried the
one-time setup, times. No account address, user id or IP. Never pruned, kept through a user's erasure. The cron copies
new rows to the usage ledger (`usage.record_evm_sponsored`, migrations-usage 0009) and retries until they land; a
settled send without its record, or a record not copied, an hour on writes `evm_billing_late`. A relayer replay leaves
no record of its own. A record the ledger refuses (the whole batch refused for its input) is retried row by row (at
most 20); one refused on its own is set aside (`quarantined_at`) and counted in `evm_billing_late {quarantined}`, so it
never holds the others back. A correction (`fix:<send>`, `corrects`) supersedes the record it names; the ledger's
monthly view counts the correction. Without the `evm.sponsor` block (every env today) a cron run reads one D1 query
(whether any audit row or uncopied record is left: none, or no table yet, and nothing more runs). A cancel the relayer
or the network's fees caused is billed `cancelled` like any other (the
audit row's `rejection` says whose doing it was; the record doesn't yet).

**`GET /v1/evm/sponsor/status?chainId=`** (exactly that parameter; `400 bad_request` otherwise) → 200 `{available,
reason?, remainingToday?}`: `chain_not_enabled`, `app_not_sponsored`, `paused` (the relayer is halted, D851; its
`status()` read for at most 2 s and kept 15 s per isolate, so anonymous requests never reach the object each time), or `remainingToday` (this app's own day budget left, wei) with `available: false,
reason: "budget_exhausted"` when the app's or the env's day can't take another batch. No chain read; never another app's
or the env's figures.

**The audit table** `evm_sponsor_sends` (migration 0022, D848): one row per send that reached the reservation: app,
chain, account, directory user (`ON DELETE CASCADE`), digest, `executeNonce`, deadline, every hash the relayer reported,
the reservation's parts (gas limit, fee cap, L1 and operator bounds, reserved wei), hash, relayer nonce, settled wei,
whether the relayer answered a replay, a rejected batch's cause and code, status, request id, times. Erased with the
user (the cascade, `uid-erase` by the user's ids and addresses); kept 24 months, then pruned by the cron (500 rows a
run, with or without sponsorship on).

**Security events** (migration 0022): `evm_relay_budget_high` (a chain's day reservations reach 80% of
`dailyBudgetEth`; once a UTC day per chain; `{day, chainId, spentWei, budgetWei, thresholdPct}`); `evm_relay_balance_low`
(the relayer's balance below `lowBalanceEth` from the cron, or below a send's 3 × worst case at send with `neededWei`;
once a UTC day per chain; `{day, chainId, relayer, balanceWei, lowBalanceWei}`); `evm_relay_stuck` (the relayer halted
`{halted, haltCode?}`, its oldest unmined (or, once the relayer reports it, unaccepted) transaction over 2 minutes, a send unsettled over 10 minutes, or a batch
refused for the relayer's own reason `{rejected}`; once an hour per chain; `{chainId, pending, oldestPendingMs}`; and its own
row from the reconciler, `{chainId, receiptsUnread, receiptsDeferred}`: the open sends past their give-up point whose
receipts weren't all read that run, a read failed or no room left);
`evm_relay_receipt_odd` (a receipt outside its reservation, settled at it; once an hour per chain); `evm_relay_nonce_taken`
(staff closed the relayer's record: its nonce went elsewhere; `{chainId, charged: false}`, D869; `corrected: true` when
the row had been settled at head and was corrected); `evm_relay_closed_slot_mined` (D869: within 7 days of a close, one
of that row's own transactions found mined, `{chainId, sendId}`, once per row: the close was mistaken; nothing is
charged); `evm_relay_auto_resumed` (D890, migration 0024: the relayer restarted itself after a refill, from its
`status().autoRestartedAt`; `{chainId, at, today}`, once per restart). The reconciler's last, lowest-priority step reads those closed rows' persisted hashes (at most 4 rows and 8
hashes each a run). A row settled from a receipt at head whose relayer verdict is then `closed` `consumed_elsewhere`
(reorged out, then its slot used elsewhere) is corrected to not charged: the row `consumed_elsewhere` at 0 and a
correction record `fix:<send>` (outcome `consumed_elsewhere`, settled 0, no transaction) superseding the first, in one
D1 batch guarded on the status read and `confirmed_at IS NULL`; the money it was charged and the counts it kept come
back once.

**RPC:** the handlers read through the relayer's own client (`sponsorChainFor`): ONE trusted read endpoint (the keyed
secret `EVM_SPONSOR_RPC_<chainId>`; the manifest's `rpc` only in a `local*` env, since elsewhere sponsorship is off
without the secret), its `eth_chainId` checked once per isolate,
8 s an attempt, at most 45 requests per client; no failover for reads. The relayer object broadcasts. Logs: the
request line (`code`, phases `proof`, `checks`, `session`, `directory`, `limits`, `chain`, `simulate`, `relay`,
`receipt`); `evm_sponsor_config`, `evm_sponsor_audit_failed`, `evm_sponsor_alert_failed`, `evm_sponsor_floor_failed`,
`evm_sponsor_l1_fee`, `evm_sponsor_relayer_refused` (`relayer_balance_short`, `relayer_halted`, `daily_cap`, a
misconfigured relayer), `evm_sponsor_rejected` (`<kind>:<code>`), `evm_sponsor_bad_session_path`,
`evm_sponsor_directory`, `evm_sponsor_relay_check`, `evm_sponsor_reconcile`, `evm_billing_mirror` /
`evm_billing_mirror_failed`, `evm_account_ambiguous`, `evm_rpc_wrong_chain` (endpoint indexes, never a URL). No
address, signature, authorization, digest, session key or RPC URL is logged.

### Identity token · I

The partner identity token (`docs/identity-token-spec.md`, D120, D127; the `email` claim since D411, D438–D443,
`docs/email-sharing-spec.md`): an ES256 JWT the vault mints for its app and the partner's backend verifies against the JWKS below, without calling Hana.
`src/identity/`. No Hana API accepts the token (below, "Refusals elsewhere").

#### `POST /v1/identity/token` (vault only)

`Origin: VAULT_ORIGIN`, `x-hana-key`, `x-hana-parent-origin`; preflight as the vault endpoints'. Body ≤ 4 KiB,
exactly:

```json
{ "sessionPublicKey": [32], "issuedAtMs": 0, "nonce": [16], "signature": [64],
  "walletProofs": { "stellar": { "address": "G…", "signature": [64] },
                    "evm": { "address": "0x…", "signature": [65] } },
  "sealedEmail": "optional, ≤ 1024 characters: the issuer's sealed address for this session (D438), covered by the signature" }
```

`signature`: Ed25519 by the session key over `"hana-id-identity-v1:" ‖ borsh(SIGNER_ACCOUNT) ‖ borsh(appId) ‖
sessionPk(32) ‖ u64le(issuedAtMs) ‖ nonce(16) ‖ sha256(payload)`, `payload = "identity-token" ‖ borsh(parentOrigin)
‖ walletProofsHash(32) ‖ sha256(sealedEmail or "")`. Wallet proofs: Stellar Ed25519 by the address's key, EVM
secp256k1 `r ‖ s ‖ v` over `sha256` of `"hana-id/identity-wallet/v1" ‖ 0x00 ‖ borsh(SIGNER_ACCOUNT) ‖ borsh(appId) ‖
sessionPk(32) ‖ borsh(chain) ‖ borsh(address)` (EVM address in EIP-55 form in the message; any accepted case in the
body). `walletProofsHash = sha256("hana-id/identity-wallet-proofs/v1" ‖ 0x00 ‖ for stellar then evm: borsh(chain) ‖
borsh(address) ‖ borsh(Vec<u8> signature))`. Layouts: `docs/contract-interface.md` "Identity token messages"; vectors
`packages/core/test/vectors/identity-v1.json`.

In order (D176): the vault gate (key, active, Origin, parent, `scope_conflict`, the vault per-IP binding; not the
vault endpoints' app quota) →
`503 identity_unavailable` without the configuration (below) → body (`400 bad_request`, `413`) → clock, ±60 s
(`400 stale_proof {serverTimeMs}`) → session signature (`401 invalid_signature`) → per session key 10/min, *per
location* (`429 rate_limited`, binding `IDENTITY_SESSION_LIMIT`) → `get_config` not paused (`503 paused` with `retry-after`; an unreadable config is `502 near_unavailable`: fail closed)
→ the share, looked up by session key in any app: a share of another app refuses whatever this app's persistence
(`410 session_ended`, `reason: unknown_share`, D178); in an app whose persistence is `session`, the session key's
share must exist and be live, judged as unlock judges it but read-only (`410 session_ended` with `reason`
`unknown_share` (none, or made for another parent),
`share_revoked` (revoked, or its origin removed), `persistence_off` (the app no longer keeps logins), `share_expired`
(`now ≥ idle_until` or `≥ min(abs_expires_at, created_at + session_ttl_ms)`)); in a `none` app a session key without a
share goes to the chain check alone → `get_session`: cached ≤ 10 s, a cached answer that would refuse re-read fresh, a
missing one re-read every 300 ms for up to 2 s (a lagging node) (`410 session_ended` `reason: no_session` for missing,
revoked, before `sessions_valid_from_ms` or expired; `403 scope_mismatch`; `502 near_unavailable`) → the path's root
identity (`scope#provider#sub#key_index`, exactly three parts; else `502 bad_contract_result`) → lifetime (`410
session_ending` with < 30 s left) → both wallet proofs (`400 bad_wallet_proof {chain}`) → single use:
`sha256(sessionPk ‖ u64le(issuedAtMs) ‖ nonce)` reserved on the RateLimiter object `identity-proof:<hex sessionPk>`
until `issuedAtMs + 120 s` (`409 proof_replayed`; reserved only once the session is known live, and the object's alarm
deletes expired markers) → per account root (`429 rate_limited`) → the quota windows, per app, per scope, global
(`429 rate_limited` naming the window, or `503 identity_busy` with `retry-after` for the global breaker, logged
`identity_ceiling` at error level; above the global soft line a critical `identity_volume_alert`, at most every 10 min
per isolate) → sign and self-verify (`503
identity_signer_unavailable`) → `200 {identityToken, expiresAtMs, emailStatus}`.

The name (D714, `src/identity/name.ts` `mintName`, never an error), after the email: the `name_shares` row of this app and
the account's scope-level User ID (also for an 'app' app, D919: the token's `sub` is then the app's own), joined to the sharing identity's `home_profiles` row, counted only while `LIVE_NAME_SHARE` holds (a
root's own share always; a linked login's while the wallet directory lists it as a live member of the account and the
share is no older than its link) → `given_name` and `family_name`, each only when set, after `email`. No row, a missing
table (before migration 0021) or a D1 error: no name claims (an error logged `identity_name_failed` with a code, never the
name).

The email (D441, `src/identity/email.ts` `mintEmail`, never an error), after the quota windows: the app's
`identity_email` `off` → `emailStatus: "off"`; else a `sealedEmail` that opens (`IDENTITY_SEAL_KEY`, or
`IDENTITY_SEAL_KEY_PREVIOUS`, for this app, session key and before its expiry) → the consent row of its address's MAC
decides: `included` (the token gets `email`, the sealed address, and `email_verified: true`), `declined`, `not_asked`;
no `sealedEmail`, or one that doesn't open → the account's most recently `granted` address for the app (`included`),
else `missing` / `invalid`. Missing keys, a D1 error: `missing`, logged as a code.

The signer is the one `IDENTITY_SIGNER` names (`src/identity/signers.ts`): `worker-secret` (testnet: a P-256 private
JWK as a Worker secret) or `aws-kms` (staging and mainnet, D215; no env uses it yet). The KMS signer hashes the JWS
signing input in the Worker and sends one `TrentService.Sign` (`MessageType: DIGEST`, `SigningAlgorithm:
ECDSA_SHA_256`, SigV4) to `kms.<region>.amazonaws.com` for `IDENTITY_KMS_KEY_ARN`, with no retry, a 3 s deadline over
the request and its body, and a 4 KiB answer cap (D216, D218). It checks the answer's `KeyId` and algorithm, converts
the DER signature strictly to JOSE `r ‖ s` (D217), and verifies it with the published key for the active kid. Any
failure (KMS refusing, throttling, timing out, unreachable or answering garbage, missing configuration, a signature the
published key doesn't verify) is `503 identity_signer_unavailable`: no token is ever answered unverified.

Nothing here writes the share: no counter moves, `idle_until` doesn't slide (a mint is never activity, D55, D112).
After the response (`waitUntil`): `identity_issuance_hourly` (+1 for the hour and kid) and `identity_usage` (+1 for the
app and UTC day); a failed write is logged (`identity_count_failed`), never a failed mint.

The token: header `{"alg":"ES256","kid":"<RFC 7638 thumbprint>","typ":"hana-identity+jwt"}`; claims, exactly and in
this order: `iss` (`IDENTITY_ISS`), `aud` (the D1 `apps.id`), `sub` (by the app's `apps.user_ids`, migration 0030,
D919; core `subForApp`: for a `'scope'` app `"u1_" ‖ b64url(HMAC-SHA256(IDENTITY_SUB_KEY, "hana-id/idt-sub/v1" ‖ 0x00
‖ borsh(scope_id) ‖ borsh(root_provider) ‖ borsh(root_sub))[0..16])`, per scope and account root, `key_index`
dropped; for an `'app'` app `"u1_" ‖ b64url(HMAC-SHA256(IDENTITY_SUB_KEY, "hana-id/idt-app-sub/v1" ‖ 0x00 ‖
borsh(scope_id) ‖ borsh(app_id) ‖ scope_sub_bytes(16))[0..16])`, per app and account root, where `scope_sub_bytes`
are the 16 bytes of the scope-level `sub`; any other mode refuses the mint before the body is read, `503
config_unavailable`, logged `identity_bad_user_ids` with the app id), `sid` (`"s1_" ‖ b64url(HMAC-SHA256(IDENTITY_SUB_KEY, "hana-id/idt-sid/v1" ‖ 0x00 ‖
borsh(app_id) ‖ session_pk)[0..16])`), `iat`, `exp` (`min(iat + 3600, on-chain expiry, and in session mode idle_until
and the absolute cap)`, rounded down), `jti` (16 random bytes, b64url), `wallets` (`[{chain: "stellar", address},
{chain: "evm", address}]`, as proven), `login_methods` (the root's provider, `["google"]` today: account linking comes
with email login), then `email` and `email_verified: true` only when `emailStatus` is `included` (above).

### Email sharing (`src/identity/email.ts`; D411, D438–D443) · I

The user's consent to share their address with the app, per app × account (the identity token's `sub`) × address
(`docs/email-sharing-spec.md`). Each body is the mint's session proof (`sessionPublicKey`, `issuedAtMs`, `nonce`,
`signature`) plus the fields below, ≤ 4 KiB; `signature` is over the mint's message with `payload = "email-consent" ‖
borsh(action) ‖ borsh(parentOrigin) ‖ sha256(sealedEmail or "")`, action `state`, `granted`, `declined`, `revoke` or
`preview` (core `emailConsentPayload`; vectors in `identity-v1.json`). Checks, in order: the gate (the vault gate, or for
the preview the same with `Origin: AUTH_ORIGIN`) and the vault per-IP binding → `503 email_sharing_unavailable` without
`IDENTITY_SUB_KEY`, `EMAIL_CONSENT_KEY` or `IDENTITY_SEAL_KEY` → body (`400 bad_request`) → ±60 s (`400 stale_proof`)
→ signature (`401 invalid_signature`) → 10/min per session key (binding `IDENTITY_SESSION_LIMIT`, its own key) → not
paused (`503 paused`; not for a revoke) → the share and the on-chain session as the mint judges them (`410
session_ended`, `403 scope_mismatch`, `502`) → single use (the mint's marker, `409 proof_replayed`) → the action. A
consent read or write that fails is `503 config_unavailable`. Nothing logs an address, a blob, a MAC or a `sub`.

| Endpoint | Caller | Body adds | Answer |
|---|---|---|---|
| `POST /v1/identity/email-consent/state` | vault | `sealedEmail?` | `200 {setting: off/on_request/at_login, state}`: `granted`, `declined` or `not_asked` for the sealed address; without a readable one `granted` when the account shared any address with the app, else `unavailable` |
| `POST /v1/identity/email-consent` | vault | `sealedEmail`, `decision` `granted`/`declined` | `200 {state}`; `409 identity_email_off`; `400 email_unavailable {reason: malformed/unknown_key/expired/bad_seal}` |
| `POST /v1/identity/email-consent/revoke` | vault | — | `200 {state: "declined", revoked}`: every address of the app × account declined, copies cleared; works with the setting off and while paused |
| `POST /v1/identity/email-consent/preview` | auth popup (`/share-email`) | `sealedEmail` | `200 {email}` (the sealed address, for the sheet); `409 identity_email_off`; `400 email_unavailable`. `Origin: VAULT_ORIGIN` is refused: the vault never reads an address |

OPTIONS: the vault preflight for the first three, an `AUTH_ORIGIN`-only one for the preview.

#### `GET /v1/identity/jwks.json`, `GET /v1/identity/.well-known/openid-configuration`

Public, GET and HEAD (OPTIONS: open preflight), `cache-control: public, max-age=600` (jose's `createRemoteJWKSet`
default), CORS `*`, no cookies. Both come from `IDENTITY_PUBLIC_KEYS` alone (the manifest's key list), never from D1 or
a secret. The JWKS: `{"keys": [{kty: "EC", crv: "P-256", x, y, kid, use: "sig", alg: "ES256"}, …]}` (active and
standby; a private member in the configuration refuses the whole set). Discovery: `{issuer, jwks_uri:
"<issuer>/jwks.json", id_token_signing_alg_values_supported: ["ES256"], subject_types_supported: ["pairwise"],
claims_supported: [iss, aud, sub, sid, iat, exp, jti, wallets, login_methods, email, email_verified]}`. Without the
configuration: `503 identity_unavailable`.

#### Refusals elsewhere

Every JWT-accepting path (`/v1/login`, `/v1/sessions`, `/v1/owner-actions` owner tokens and client proofs) runs
`verifyIdToken`, which refuses a token whose header `typ` is `hana-identity+jwt` or whose `iss` is `IDENTITY_ISS`
before anything else: `400 bad_token`. (It would fail anyway: those paths take RS256 Google tokens only.)

### Hana Home (`src/home/`; H1, H2, H3, D473, D474, D500–D503, D520–D529, D540–D543; live on sandbox-dev, not linked: no Home page until H7)

CORS: `homePreflight` and every response echo `AUTH_ORIGIN` only, and allow `x-hana-home`. `docs/hana-home-spec.md` is the
design; what exists today: `GET /v1/home/config`, the identity verifier `homeGate` (`src/home/identity.ts`) and
`GET /v1/home/apps`, the first route that calls it, and `POST /v1/home/login` (H3), the derive. The page `{authOrigin}/home`
(H7, `packages/web/src/auth/home-page.ts`, D550) calls `GET /v1/home/config`, `GET /v1/home/apps` (the first page, `cursor`, `q`,
`scopeId` for a user's own listing, `appId` for another's or the partner's link) and the login relay's read. It calls
`POST /v1/home/login` only when the user opens a wallet from an app's page (H8, `home-export.ts`, D575): once per per-app
sign-in, with `keyIndex` 0, `maxUses` 1 and a 15-minute session. It never repeats a request by itself, the derive included (D581).

**`POST /v1/home/login`** (Home identity; `src/home/login.ts`; per IP 10/hour, per Home key 10/min). `/v1/login`'s body
plus `scopeId` (`a-z0-9`, 1–64), and nothing else: `keyIndex` must be 0, `maxUses` 1, `expiresAtMs` at least 60 s from now (D973) and within 20 minutes; a
`linkJwt`, `linkImmediate` or `exportChain` is refused (400 `bad_request`). No app gate: a suspended, deleted or purged
app, or one with no origin left, doesn't stop it. Checks, in order: the gate (`Origin`, the per-IP hour, the Home token, the
key's signature over this body, single use); shape; the body's token (`verifyLoginToken` with no app; the allow-list; nonce =
`sessionNonce` for this scope and session); its identity equals the Home identity (403 `home_account_mismatch`); the counter
hold; beside each other: the client is admitted for the scope (an exit client in force reaches any registered scope, else
`checkClientScope`'s own-client or shared-client rule: `scope_mismatch`, `shared_login_disabled`, `unregistered_client`,
`unknown_scope`), the session key is free (409 `session_exists`), governance (503 `paused`, `issuer_key_pending`), the
standing (409 `link_pending`; a standing the chain didn't confirm is 502 `near_unavailable`, D522; **404 `home_no_wallet`** when
the chain doesn't show a wallet of this identity in the scope (`opened`, or an active member): "no wallet for this sign-in in that
app", D544; since D1231 also where links aren't open, so `opened` isn't known, nothing counted or relayed, because a derive marks it `opened` for good and it could then never be linked); the session key's
signature (401 `invalid_signature`); the app key's shape (400 `invalid_app_key`); the directory read that sorts known users
(503 `home_directory_unavailable` with `Retry-After`, nothing counted); then every limit (429 `rate_limited`:
3/hour per wallet (`scope`, `sha256(path)`), 10/hour and 20/UTC day per `(provider, sub)`; 429 `home_busy` with
`Retry-After` at the env's daily ceiling (a passkey is held to 20% of it, D540), manifest `homeDerivesPerDay` (var `HOME_DERIVES_PER_DAY`), default 500, 0 turns Home derives off; a limiter or D1 failure refuses, 503
`rate_limiter_unavailable`). A request refused by any of these relays nothing and spends no limit. Then
`create_session_and_derive` through the `home` relayer pool. Answers as `/v1/login`: `200 {result: {big_y, big_c}, session:
{scope_id, expires_at_ms, max_uses, used: 1}, nearTx, supportId?}`; a failure as `loginFailure` (`session_exists`,
`ckd_failed`, `contract_rejected`, …); `relayer_unconfigured` (503) without a Home key. A relay that certainly never ran gives
back the limits it took; `ckd_failed` gives back the wallet's hour only (D528).

**With a passkey (P5-c, D1032; only with `PASSKEYS` on; with it off a passkey proof in `jwt` goes to the token check and
is refused there, `401 invalid_token`, as before).** The body's `jwt` is the passkey's ordinary proof for `aud`
`hana-home` whose nonce is this session's (`sessionNonce` for `scopeId`). Before the token step: a Home sign-in that
isn't a passkey's is `403 home_account_mismatch` (nothing read); the address's passkey block (`429 rate_limited`); the
proof's bytes (`400 invalid_passkey_proof`, `403 not_a_home_client` for an app's `passkey:<scope_id>` proof,
`403 registering_proof`, `400 nonce_mismatch`); the proof as `POST /v1/login` checks one, with the relay's 60 s margin
on both edges of its time (`401 invalid_passkey_proof`, `409 passkey_not_set_up`, `502 near_unavailable`,
`502 passkey_record_unconfirmed`); the address it was made on is the request's `Origin` (`403 passkey_origin_mismatch`).
Then as above, with these differences: the same passkey as the Home sign-in (`403 home_account_mismatch`); its removal
in this scope not in force (read beside the standing on two providers: `409 sign_in_removed`, `502 near_unavailable`); the client is
`("passkey", "hana-home")` on the exit list, never an app's or a shared one (`403 not_a_home_client`); **a passkey
reaches a scope only where it already has a wallet** (the chain's `opened`, or an active member; an `opened` not read,
links not open, is refused too: `404 home_no_wallet`, the contract's `Nothing to open here`); the session key signs the
passkey CKD payload (`401 invalid_signature` otherwise); no directory read, row or `supportId` from this route (D972 choice 18; the directory's rows for a passkey's wallet are the vault's record's, D1047); after
every limit, an open-relay slot for the address (3 open) and one from the wallet's own pool
(`home-login:<scope>:<sha256(path)>`, 20 open), refused `429 rate_limited` `reason: "passkey_busy"` with `Retry-After: 5`
and everything taken given back; the relay carries the slot's 150 s deadline. A refusal of the contract's own passkey
check is a verifier mismatch: the address keeps its slot for an hour and the line `passkey_verifier_mismatch` is the
alarm (Home has no app to count against or stop; a refusal for the address list counts only when a fresh read on both
providers still has the pair in force). The app stop and the first-time limit do not apply: there is no app. **A passkey derive always counts in the smaller
daily share** (D540's 20% of `HOME_DERIVES_PER_DAY`, `unrecorded`), whether or not it has opened: passkey wallets cost
nothing to make (security review of PR 349); a derive given back (a refusal after the count, a relay that never ran)
returns its slot of that share too.

It isn't a login of any app: it marks no app as launched (`first_login_at`, `first_session_at`, session markers untouched),
spends no app's quota. A derive that reaches the relay is one usage event, `home_login`, with no app and no uid, written
for the org that pays for it ("Usage capture" below; D585, D586); a request refused before the relay writes none. After the answer: `key_exported` for the account's user
(`chain` null, `app_id` NULL, D520) and, only for a confirmed linked member or an identity the directory already holds as
`active`, the directory row (D500, D527), both best effort; a derive also records `opened` on chain for good. `supportId` comes back only in that case. A derive by anyone
else writes no row: it doesn't make them `mine` in `GET /v1/home/apps`.

Nothing here derives a key outside that route.

**`POST /v1/home/link/cancel`** (D902, D898 option B; Home identity; `src/home/link-cancel.ts`; per IP 10/min, per Home
key 5/min). Passport Home cancels one link that is still waiting, for a wallet on the shared Google client: the
`cancel_link` the sign-in window's Cancel relays through `/v1/link/cancel`, without an app. Body: exactly `{jwt, memberKey,
epoch, salt, scopeId}` (`jwt` a Google ID token whose nonce is the contract's `link_change` "cancel" nonce over (signer,
scope, root, member, epoch, salt); `memberKey` 64 lowercase hex; `epoch` a u64; `salt` 16–64 bytes; `scopeId` `a-z0-9`,
1–64). Checks, in order, each refusal relaying nothing: (1) the gate (`Origin`, the per-IP minute, the Home token, the
key's signature over this body, single use: `403 origin_not_allowed`, `429 rate_limited`, `401 missing_home_identity` /
`invalid_home_identity` / `invalid_signature` / `nonce_mismatch` / `home_identity_expired` / `not_a_home_client`, `409
counter_reused`); (2) the Home identity is a Google one (`403 google_only`); (3) the shape (`400 bad_request`); (4) the
token (`verifyLoginToken` with no app: its refusals with their codes, e.g. `invalid_token`, `token_expired`,
`token_has_pii`; **a proof refusal is never 401**: what `verifyLoginToken` answers 401 (`invalid_token`, `token_stale`)
is answered **403** here, since a 401 on a Home route means Home's own sign-in ended and the page then signs the person
out of Home; no nonce: `400 nonce_mismatch`); (5) its `(provider, sub)` equals the Home identity's (`403 home_account_mismatch`); (6) its `aud`
is a shared Google client in force (`403 not_shared_client`; a scope's own client and the exit client never are),
admitted for this scope (`checkClientScope`: `403 unknown_scope`, `shared_login_disabled`), the contract not paused and
the token's kid active (`503 paused`, `issuer_key_pending`); a view that can't be read is `502 near_unavailable`; (7) the
chain now (`precheckChange` with `activeActor`): the member is in the token identity's account, the nonce is that
change's, the identity is not the member (`422 link_refused` `not_allowed`) and not pending (`409 link_pending`), the
epoch is the account's (`stale_epoch`) and the member is pending (`no_such_member` for an active member, the root, or a
member of another account); (8) the panic cache; one relay per proof across isolates and across this route and
`/v1/link/cancel` (the `link-tokens` claim: `409 link_in_flight`; `503 rate_limiter_unavailable`); the account's
link-change windows (`429 rate_limited`, the claim released). Then one `cancel_link` from the **session** pool (the
method the window uses; the Home pool still relays derives only). `200 {result: null, nearTx, sharesRevoked}`
(`sharesRevoked`: whether the account's vault shares were revoked; false when that write failed, which never fails the
answer: the cancel is on chain); a relay failure as
`/v1/link/cancel` (`relayFailure`: a known contract rule as `contract_rejected` with its `reason`, reverted; a state panic
as `409 link_pending` / `links_unavailable`; otherwise the relay's code). After a success: every vault share of the
account root's path in every app of the scope revoked (`revokeAccountShares`, as `/v1/link/cancel`), the wallet
directory synced (with the cancelled member as the hint). A request that reaches the relay is one usage event
`home_link_cancel` for Journear's own org (`HANA_ORG_ID`, else `org_legacy`), no app, no uid; no partner is billed and no
app's link counts change. No token, `sub`, identity key or path is logged or returned.

**`POST /v1/home/address-mismatch`** (D967; Home identity; `src/home/mismatch.ts`; window `mismatch`: per IP 10/min, per
Home key 5/min). Passport Home opened a wallet (its addresses alone, or to move it) and an address on Journear's record
for it differs from the one the wallet itself gives: the page sends this once and doesn't wait for or depend on the
answer. Body: exactly `{scopeId, chains, outcome, path, source}`, at most 512 bytes: `scopeId` `a-z0-9`, 1–64; `chains`
1–5 distinct of `stellar`, `evm`, `near`, `solana`, `sui` (the ones that differ; `solana` since D1099, `sui` since D1103); `outcome` `shown` (the page went on with the wallet's own
addresses) or `stopped` (it showed nothing); `path` `own` or `root`; `source` `api` (the API's own derive answer) or
`near` (an answer the page looked up on NEAR). No address and nothing of a key. Checks: the gate (as above: `403
origin_not_allowed`, `429 rate_limited`, `401 …`, `409 counter_reused`); the shape (`400 bad_request`); an active
directory row of this identity in the scope (`404 unknown_wallet` otherwise, whatever the reason, so a scope can't be
probed); `503 home_directory_unavailable` when D1 can't answer or the write fails (before migration 0037, the kind is
refused). Writes one `security_events` row, kind `home_address_mismatch`, `scope_id` set, detail `{supportId, day,
chains, outcome, path, source}` (the Support ID read from the directory, `chains` in the fixed order), with
an id derived from the kind, the scope, the identity key, the UTC day and the outcome, `ON CONFLICT (id) DO NOTHING`
(never `INSERT OR IGNORE`, which would also pass over the kind's CHECK before 0037): at most one row per person, wallet,
day and outcome, so a `stopped` after a `shown` is kept; a repeat answers the same. `200 {reported: true}`. Not proof of
a real difference: any signed-in person can report their own wallets. The admin's Security & monitoring view and feed
show and email it (playbook `home-address-mismatch`). No `sub`, identity key, Support ID or address is logged.

**`GET /v1/home/config`** (`Origin` must be `AUTH_ORIGIN`, 403 `origin_not_allowed` otherwise; per IP 60/min, window
`home:config:ip`): `200 {serverTimeMs, signer, sharedGoogleClientId, exitGoogleClientId, emailSignIn, [passkeySignIn,] requestId}`. `sharedGoogleClientId` is the
first shared Google client in force (`effectiveSharedClients`, cached ≤ 60 s), or `null` when there is none; an email user
can still sign in. `exitGoogleClientId` is the first exit Google client in force (`effectiveExitClients`; contract v4,
D468), or `null` against an older contract or an empty list (fail closed: Home has no exit route then). The page signs in
with the shared client while there is one and with the exit client otherwise (D490, D618, through `/home/callback`), and
opens an app's wallet with the exit client only where the app's coverage is `exit`. `emailSignIn` (H10) is `true` only
when the env has an email issuer (`EMAIL_ISS`) and `("email", "hana-home")` is an exit client in force (the same rule
`homeGate` applies, D494), and only while the env's `EMAIL_ISSUER_URL`, when set, is an http(s) URL (D669); an API from before H10 sends no field and the page reads it as `false`. `passkeySignIn` (passkey piece 6-6, D1039) is
sent **only with `PASSKEYS=on`**, so with the switch off the answer is byte for byte as before; then it is `true` only
while `("passkey", "hana-home")` is an exit client in force (the rule `homeGate` applies to a passkey proof, D1032), and
the page offers "Sign in with a passkey" only when it is exactly `true` (and the build has a passkey domain on the
auth origin's host). Failures: `429 rate_limited`, `502 near_unavailable`, `503 rate_limiter_unavailable`.

**The identity (`homeGate`).** Every later `/v1/home/*` call sends `x-hana-home`: `b64url(json {jwt, key, expiresAtMs, salt,
counter, sig})` (`@hana-id/core/home`: at most 12 288 characters, exactly these six fields, canonical base64url, `key` and
`salt` 32 bytes, `sig` 64). `sig` is the Home key's Ed25519 over `homeMessage(counter, method, path, body)`, where `path`
is the URL's path **and query** (`homeRequestPath`, D473). `homeGate` checks, in this order, and answers the request's
`{provider, sub}` or a refusal (`code`, the usual `{error, code, requestId}` body, never `data` and never the token):

| # | Check | Refusal |
|---|---|---|
| 1 | `Origin === AUTH_ORIGIN` | `403 origin_not_allowed` (no CORS headers) |
| 2 | the per-IP limit (the endpoint's) | `429 rate_limited`, `503 rate_limiter_unavailable` |
| 3 | the header's shape | `401 missing_home_identity`, `401 invalid_home_identity` |
| 4 | the token: signature, `iss`, `exp` with 60 s skew, the claim allow-list (`verifyLoginToken` with no app) | `401` with its code (`invalid_token`, `token_expired`, `token_stale`, `token_has_pii`, `unsupported_issuer`, `bad_token`); outages stay `503 issuer_keys_unavailable`, `503 issuer_key_pending` (`retry-after`), `502 near_unavailable` |
| 5 | `aud`: a shared or exit Google client in force (`route` `shared` or `exit`; a retired or pending shared or exit client refused; an older contract has no exit clients) or the email issuer's Home audience `hana-home` while `("email", "hana-home")` is in force on the exit list (`route` `email`; refused on an older contract, an empty list or a pending entry, and a removal lingers up to 60 s in the cached `get_config`, as for Google) (`homeAudienceRoute`), never a scope client. A partner login never reaches this route: `checkClientScope` stays closed to exit clients (`403 unregistered_client`) | `401 not_a_home_client`, `502 near_unavailable` |
| 6 | nonce = `homeNonce(signer, key, expiresAtMs, salt)` | `401 nonce_mismatch` |
| 7 | `now < expiresAtMs ≤ now + 20 min` | `401 home_identity_expired`, `401 invalid_home_identity` |
| 8 | the Home key's signature over this request's method, path and query, and body (a POST's raw body, at most `MAX_BODY`, is returned with the identity) | `401 invalid_signature`, `413 bad_request` |
| 9 | the per-Home-key limit, on object `home-key:<sha256(key)>`; signed requests only | `429 rate_limited`, `503 rate_limiter_unavailable` |
| 10 | `(key, counter)` unused, then marked single use until `expiresAtMs` (`RateLimiter` `reserve`, marker `counter:<n>`) | `409 counter_reused`, `503 rate_limiter_unavailable` |

The 401s all mean "sign in again" to the page (spec "Expiry"); a 409 or a 429 do not.

**A passkey Home sign-in (P5-c, D1032; only with `PASSKEYS` exactly `on`).** With the switch off a passkey proof's text in
`jwt` is a malformed header at step 3 (`401 invalid_home_identity`), exactly as before passkeys, and nothing is read
from the chain. With it on, `jwt` may be the passkey's **ordinary** proof (`src/home/passkey.ts`), and the steps become:
3; **4'** from the proof's bytes alone, no chain read: the one form (`401 invalid_passkey_proof`), `aud` exactly
`hana-home` (`401 not_a_home_client`: an app's `passkey:<scope_id>` proof is never a Home identity), the ordinary form
(`401 registering_proof`), the 32 nonce bytes equal `homeNonce`'s (`401 nonce_mismatch`); on the two routes that relay
(`POST /v1/home/login` and `POST /v1/home/link/retire/cancel`, the gate's `passkeyBrake`) the address's passkey block
(`429 rate_limited` "Too many passkey sign-ins were refused…"; read-only routes are not held by it); **5'**
`("passkey", "hana-home")` on the exit list in force (`homePasskeyRoute`, `route` `exit`; else `401 not_a_home_client`;
an older contract or an empty list refuses); 7; 8; **8'** the proof itself as `POST /v1/login` checks one (the passkey
domain and address pairs in force, the record read on both RPC providers, the signature; no relay margin here): `401`
with its code (`invalid_passkey_proof`, `passkey_not_set_up`), outages `502 near_unavailable`,
`502 passkey_record_unconfirmed`; then the address the browser signed (`clientDataJSON.origin`) must be the request's
own `Origin` (`401 passkey_origin_mismatch`: a proof made on another listed Journear address is not a Home proof); 9;
10. A proof that passed 8' is remembered by the isolate for at most 60 s and never past the proof's end (by sha256 of
its text and the Origin, `home/passkey.ts`): a later request with it skips only 8''s record read and signature check.
The identity is `{provider: "passkey", sub}`, `sub` computed from the key the proof verified under. **Per scope, a
passkey whose removal is in force gets nothing:** before a route acts on a scope for it (the devices list with
`scopeId`, the profile read with `appId`, the three stops, the fingerprint withdrawal, the derive), `get_identity` is read
on the first two RPC providers, which must agree, uncached (`home/root.ts` `assertSignInKept`): `409 sign_in_removed`
"This sign-in was removed from its wallet" when the removal is in force or due by the Worker's clock, `503
near_unavailable` (`retry-after: 2`) when the chain can't say; the withdrawal answers `{reported: true}` and does nothing.
A waiting removal changes nothing, as on chain. The devices list without `scopeId` lists nothing for a passkey (it has no
directory row). Every Home route takes it; `POST /v1/home/link/cancel` stays Google only (`403 google_only`), Home's name writes refuse it
(`403 passkey_no_name`, below), and the lists read no directory row for it (D972; the wallet's rows, D1047, are found through the chain).

**`GET /v1/home/apps`** (`homeGate`, window `apps`: 30/min per IP, 60/min per Home key). No chain transaction, no key
derived. At most one query parameter, or `400 bad_request`: none (the first page), `cursor` (the next page, the last
page's `nextCursor`), `q` (a search, 2 to 64 characters after trimming; 10/min per Home key, `429 rate_limited`),
`scopeId`, or `appId` (the partner's link, which is how a quiet scope is opened: a stranger's `scopeId` lookup of a quiet
scope answers nothing, D502); and `all=1` after `scopeId` or `appId` only, once (the full answer: every app of the
scope, up to 100, which Home asks for only on "Show all apps"; its own windows, 6/min per Home key and 12/min per IP,
D922). Answer: `200 {scopes: [...], nextCursor, requestId}`, `nextCursor` a scope id
or null (only the list pages have one). `Cache-Control: no-store`.

```
{scopeId, mine, coverage, googleClientId, sharedScope?, supportId?, addresses?, apps: [{appId, name, status, environment, origins, logoUrl}], appsTotal, appsOpen}
```

`sharedScope` (D925): the scope is marked as shared by several partners' apps (`scopes.app_user_ids` = 1), on the user's
own listing only (after PR 153's review: someone else's never carries it). On the user's own such wallet, with two or
more apps, the page says that the company behind these apps can
see which of them the person uses (D913 question 10), and labels `supportId` (the person's scope-level code, which
Journear and the scope's owner resolve) as Journear's own. No other field changes; the Support ID is still the
scope-level one.

- **The list (D462)**: every scope with `scopes.first_session_at` set and at least one app with `apps.first_login_at` set
  (written once at the app's first successful login), in `scope_id` order, 15 a page, test scopes only in
  dev envs, a scope's `home_quiet` listing left out (D502). A stranger sees only apps with the marker, in the list, a search,
  `scopeId` and `appId` (a link to an app with no login answers nothing); a user's own scopes (`mine`) show all their apps.
  Its apps from D1 (live first), suspended and deleted included
  (`status` `active`/`suspended`/`deleted`), at most 10 a scope in every answer (`HOME_APPS_PER_SCOPE`,
  `@hana-id/core/home`) but the full one (`all=1`: at most 100, `HOME_APPS_ALL_MAX`); `appsTotal` how many apps the
  scope has by the listing's rule (a stranger's: the launched apps, closed and paused ones included, as the list shows
  them), `appsOpen` how many of those are neither deleted nor suspended (D922), so a page can say how many it wasn't
  sent and whether some have closed. The read takes one app more than its limit; only a scope that has more is counted,
  in one more statement for all of them (a row per app of those scopes). `googleClientId` prefers the web clients of
  the first 10 live apps, in every answer. `origins` the ones in force, at most 5 an app; `logoUrl` on the files origin
  or null. It survives `purgeDirectory`, so a shut-down app stays findable.
- **The overlay (D466)**: `end_user_identities` by the verified `(provider, sub)`, status `active` only (a matured link
  counts once the member's next login writes it, not on its `effective_at` alone, D500), joined to `end_users`. Those scopes come first (at most 30, newest last-seen first) with
  `mine: true`, `supportId` (`HANA-XXXX-XXXX`, from `end_users.support_code`) and `addresses`
  (`[{chain, address}]`, `key_index` 0 only, may be empty, Stellar first). A member's row names its account, so it gets
  the root's wallet. Everything else is `mine: false` with neither field. No overlay (a purged scope, a user the directory
  doesn't know) means no Support ID (D395) and no addresses: the page sends the user to a derive. The user's own scopes
  come only on the first page, with any `home_quiet` value; a later page or a search marks one `mine` if it finds it.
- **Coverage (`home/coverage.ts`, D501)**, for the identity's own provider: `shared` (shared login on, a shared Google client
  in force), `hana_client` (a scope client the chain lists and `hana_held_clients` records), `exit` (an exit client in force,
  D468, only where the routes above are gone, D490), `partner_client` (only a partner's own client and no exit client, best
  effort), `none` (nothing can open a session, or the chain has no such scope); email identities: `email`, then `exit`, then
  `none`; passkey identities (P5-c, D1032): `exit` while `("passkey", "hana-home")` is on the exit list, else `none` (the
  derive still opens only a scope where the passkey has a wallet). `googleClientId` is the client Home signs in with for that route, null for email or none. `unknown` (no chain read
  for this row: over the budget below, or a failed read): ask for it by `?scopeId=`, or `?appId=` for a quiet scope (D502).
- **Search**: a listed scope by any part of an app's name (ASCII case-insensitive, wildcards as data), a quiet scope only by an
  app's whole name (D502), at most 15 results, no paging.
- **Budget (D500, free plan: 10 ms CPU, 50 subrequests, D417)**: at most 16 `get_scope` reads per request (a read cached
  by this isolate costs none; five at a time, stopping at the first failure), so the worst case with every RPC endpoint failing
  stays under 50 subrequests; own rows are read first; the rest answer `unknown`, and the isolate's cache (at most about
  70 s, D500; 10 s for "no such scope", below) fills them on the next call.

Refusals: `homeGate`'s; `400 bad_request`; `429 rate_limited` (a search); `502 near_unavailable` (`get_config`); `503
home_directory_unavailable` (D1), `503 rate_limiter_unavailable` (a search). Partner-controlled strings are returned as
data, never interpreted. No `sub`, token or address is logged. Coverage is display only: `POST /v1/home/login` (H3) and the
contract check for themselves. Deviation from the spec's shape: no `sharedLoginEndsAtMs` (D480 made turn-offs immediate, so
nothing is pending) and no `liveDevices` (H9's `/devices` reads shares by `path_hash`), D501.

**Whose rows (H9, `src/home/root.ts`, D606).** In a scope, the devices list and the stops act on the account root that the
wallet directory records for the verified `(provider, sub)` with status `active` (a member's row → its account's `root` row,
the rule of the app list's overlay), else on the identity's own: the path `{scope}#{provider}#{sub}#0` (key index 0, the only
one a vault opens), hashed as `vault_shares.path_hash` / `vault_consents.path_hash` hold it, and the account's User ID
(`end_users.token_sub`, or computed with IDENTITY_SUB_KEY for a user with no row) for `email_consents`. Shares and consents
at another key index are invisible to Home (none exist: the vault opens only index 0, D665). A root that is another identity's
(a member's account) is confirmed on chain before Home shows its addresses or stops anything (D661): one uncached
`get_identity` view; where the chain contradicts the directory (a stale `active` row after an unlink whose sync failed), the
identity's own rows are used instead.

**`GET /v1/home/devices`** (`homeGate`, window `devices`: 30/min per IP, 60/min per Home key; H9, D607, D608). At most one
query parameter, or `400 bad_request`: none or `cursor` (the directory's scopes for this identity, 10 a page in scope order,
`nextCursor` the last one's id or null), or `scopeId` (one scope, the identity's own path when the directory has no row; a
scope with nothing of this user's answers its empty entry). One D1 read for the roots; at most 10 `get_identity` views for
member scopes, 5 at a time, stopped after the first batch with a failure (D661); one D1 batch of three or four statements a
scope, which D1 counts as one query (a second batch only before migration 0014). Worst case 3 D1 queries, 3 Durable Object
calls, 4 fetches for an uncached `get_config` and 25 for the member checks (D665). `200 {scopes: [...], nextCursor, requestId}`, `Cache-Control: no-store`:

```
{scopeId, apps: [{appId, name, status}], more, canStop,
 devices: [{shareId, appId, partnerOrigin, label, signedInAtMs, lastUsedAtMs, idleUntilMs, expiresAtMs,
            consent: {consentId, label, grantedAtMs, expiresAtMs} | null}],
 consents: [{consentId, appId, partnerOrigin, label, grantedAtMs, expiresAtMs}],
 email: [{appId, addresses: [string]}] | null}
```

- `devices`: the live shares under the root's path, newest first, at most 25 (`more: true` past that), judged as unlock
  judges them (`shareLive`: not revoked, before `idle_until`, before min(`abs_expires_at`, `created_at` + the app's session TTL),
  persistence `'session'`, the origin still allowed). `shareId` and `consentId` are the 16-byte ids, base64url. `label` is the
  vault's `deviceLabel` or null. `expiresAtMs` is the share's capped end. `lastUsedAtMs` is the later of the share's two stored
  times (D971: `last_opened_at`, the sign-in or the last page load there; `last_approved_at`, the sign-in, the last approved
  signature or the last Allow), never before the sign-in and never later than now; auto-signatures and a quiet tab's wake
  don't count. For a share from before migration 0038 that has not been used since (both NULL) it is the old estimate
  (`idle_until` − the app's idle limit, or null when the slide was cut short by the end, D610, D663). A device whose app the apps read didn't return is still listed (D664).
- `consent`: the device's active consent, read with the device (joined by its share, so no other list's bound hides it, D664),
  judged as `GET /v1/app`'s status read judges it (`consentActive`), so a
  'session'-mode logout (the share revoked, the consent's `revoked_at` still NULL) reads as none (D534). `label` is the policy's
  at grant, the partner's words, returned as data.
- `consents`: active consents with no share (an app with persistence `'none'`), at most 25.
- `email`: the addresses the account shares (`state = 'granted'`) per app of the scope, at most 25; `null` when this env
  can't tell (no IDENTITY_SUB_KEY for a user with no directory row, no migration 0014, or a member's account not confirmed).
- `canStop`: false only for a member's account the chain couldn't confirm (D661): its devices are listed, with no stop and no
  addresses.
- `apps`: the apps named above, with name and status.

Refusals: `homeGate`'s; `400 bad_request`; `503 home_directory_unavailable` (D1). Nothing logs a `sub`, an id, a path hash, a
label or an address.

**The stops** (`homeGate`, window `revoke`: 30/min per IP and 30/min per Home key, shared by the three; H9, D609). Body exactly
its one field. Each finds the row by its id, resolves the root for the row's scope (above) and acts only when the row is that
root's; the write repeats the match. Another user's id and an id that doesn't exist get the same 404. A member's account is
confirmed on chain first (one `get_identity`; a contradiction acts for the identity's own rows; no answer is `503
near_unavailable` with `retry-after: 2`, nothing written, D661). No transaction, so they work through a pause.

| Endpoint | Body | Does | `200` |
|---|---|---|---|
| `POST /v1/home/consents/revoke` | `{consentId}` (base64url, 16 bytes) | `revoked_at` now, `revoked_by = 'home'` | `{revoked: bool}` (false: already ended) |
| `POST /v1/home/shares/revoke` | `{shareId}` | "Sign out this device": the share's `revoked_at` and, in the same batch, its consents' (`revoked_by = 'share'`) | `{revoked: bool}` |
| `POST /v1/home/email-sharing/revoke` | `{appId}` | every address of the account for that app → `declined`, the copies cleared: the session-proof route's write (`/v1/identity/email-consent/revoke`) | `{state: 'declined', revoked: n}` |

Refusals: `homeGate`'s; `400 bad_request`; `404 unknown_consent` / `unknown_share` / `unknown_email_share` (no such row, not
this user's, or for email nothing this account ever decided with the app); `503 email_sharing_unavailable` (no IDENTITY_SUB_KEY
for a user the directory doesn't hold); `503 near_unavailable` (a member's account not confirmed); `503
home_directory_unavailable` (D1). Effect: the vault's next status read (`GET /v1/app` with `x-hana-consent`, at most 10 s old
before any auto-signature, D465) reads `'revoked'`, so auto-signing stops within about 10 s; a signed-out device's open tab
ends at its next `GET /v1/app` (`share: 'revoked'`, D662, D680: within about a minute in every app), touch, unlock or
reload; new identity tokens and the partner's
console lose a stopped address at once, tokens already issued keep it for at most an hour.

**The name** (`home/profile.ts`, D714, migration 0021). The identity's own first and last name, and the apps it shares it
with. No chain transaction; D1 only, apart from one `get_identity` view to confirm a member's account (as the stops, D661).
A name part is `normalizeProfileName`'s (`@hana-id/core/identity`): NFC, trimmed, runs of spaces and tabs folded to one
space, 1–50 code points, one display-safe line; an empty string or null is "not set".

| Endpoint | Window (per IP, per Home key, a minute) | Body / query | `200` |
|---|---|---|---|
| `GET /v1/home/profile` | `profile`: 30, 60 | none, or `?appId=app_…` (one parameter at most, else `400 bad_request`) | `{name: {givenName, familyName} \| null, shares: [{appId, name, scopeId, sharedAtMs}], more, app: {appId, shared} \| null}`: the identity's name, the apps it shares it with (its own shares that count, `LIVE_NAME_SHARE`; apps not deleted; newest first, 100 at most, `more` past that; empty without a name), and with `appId` whether the account shares a name with that app, whichever of its identities shared it and whether or not this one has a name, so any login of the account can see and stop it (`null` for an app Home doesn't list: deleted or never logged in) |
| `POST /v1/home/profile` | `profile-write`: 30, 30 | exactly `{givenName, familyName}`, each a string or null | `{name}`; both unset: the profile and every share of this identity's name deleted in one batch, `{name: null, stopped: n}`. A passkey Home sign-in: `403 passkey_no_name` before any read or write (the row keys a `sub` in clear, D972; the Tech Lead's decision of 2026-12-11, D1032: no name for passkey-only users for now); its GET answers "no name" |
| `POST /v1/home/name-sharing` | `profile-write` (shared with the above) | exactly `{appId, share: boolean}`; a passkey Home sign-in: `403 passkey_no_name` | `{shared: true}` (written only while the name exists, in the same statement: one row per app × account, `via` `own` or `member`, a share by another identity of the account replaced) or `{shared: false, stopped: n}` (any identity of the account may stop it; idempotent) |

Refusals: `homeGate`'s; `400 bad_request` (the body's shape), `400 bad_name` (a part not a string, over 50 code points or
not display-safe); `404 unknown_app` (unknown, deleted, or never logged in: not listed by Home); `409 no_profile_name`
(sharing before a name is set, or the name removed meanwhile); `503 near_unavailable` with `retry-after: 2` (a member's
account not confirmed, nothing written); `503 name_sharing_unavailable` (no IDENTITY_SUB_KEY for a user the directory
doesn't hold); `503 profile_unavailable` (before migration 0021); `503 home_directory_unavailable` (D1). Effect: the app's
next identity token carries the name or loses it (tokens already issued keep theirs for at most an hour), and the partner
console's Users screen shows it at once. Nothing here logs a name, an app id or a `sub`.

### `POST /v1/owner-actions` — owner pool

No app key. `{"method", "args"}` only, `args` exactly as the contract takes them; unknown keys anywhere are refused.

| `method` | `args` |
|---|---|
| `propose_change` | `{scope_id, auth, change, client_proof?}`; `change` is `{"AddClient":{provider, aud}}` (needs `client_proof`), `{"SetOwners":{owners: 1..5}}` or `{"SetAllowShared":{"allow":true}}`; relayed with `client_proof: null` when absent |
| `cancel_change` | `{scope_id, auth, change_id}` |
| `remove_client` | `{scope_id, auth, provider, aud}` |
| `disable_shared_login` | `{scope_id, auth}` |
| `execute_change` | `{scope_id, change_id}` (no `auth`) |

`auth` must be `{"Oidc":{"jwt":"…"}}`. Checks after the per-IP limit and shape (`400 bad_request`):

| Status | Code | When |
|---|---|---|
| 401 / 400 | `invalid_token`, `token_expired` / `unsupported_issuer` | `auth` token (no skew) |
| 403 | `not_console_token` | `(provider, aud)` not in `get_config().console_audiences` |
| 404 | `unknown_scope` | |
| 403 | `not_owner` | token's `(provider, sub)` not an `Oidc` owner |
| 409 | `owner_nonce_mismatch` | the token's nonce isn't `owner_action_nonce(signer, scope_id, method, borsh(args without auth), action_nonce)` for this body at the scope's current `action_nonce` (another action, other args, or the nonce moved): rebuild and sign again |
| 502 | `near_unavailable` | the scope view has no readable `action_nonce` (fail closed) |
| 404 / 409 | `unknown_change` / `change_locked` | cancel, execute |
| 404 / 409 | `unknown_client` / `last_client` | `remove_client` |
| 409 | `shared_login_disabled` / `last_client` | `disable_shared_login` |
| 400 / 409 | `invalid_client_proof` / `client_registered`, `shared_client` | `AddClient`: the proof's signature, its `(provider, aud)`, and its nonce = `client_proof_nonce(signer, scope_id, action_nonce)` |
| 409 | `shared_login_enabled` | `SetAllowShared` already on |
| 409 | `google_not_available` | `SetAllowShared`, or `AddClient` of a Google client, for a scope with an email-only app (not deleted), whatever its other apps offer, without `ADD_GOOGLE_TO_EMAIL_ONLY` (D1228) |
| 400 | `token_has_pii` | the `auth` token or the `client_proof` has a claim outside the allow-list (`data: {claim}`, D274) |
| 409 | `token_used` | this exact token was reserved before |
| 503 / 502 | `issuer_keys_unavailable` / `near_unavailable` | JWKS / chain read failed |

The scope is read with an **uncached** `get_scope` (D236): both nonces commit to its `action_nonce` as it is now, so an
action built before another one landed is refused here, for free, instead of burning gas on chain. The nonce check
comes after the owner check and before the method's own checks; nothing is reserved or counted before every check
passed. The arguments are encoded by `@hana-id/console-core` `ownerActionArgsBorsh` (tested against the contract's
`test_fixture.json`). The `auth` token and the `client_proof` are checked like a login token (RS256, issuer, `exp`
without skew, a finite `exp`), the proof for its `(provider, aud)`. Both are relayed to the chain, where they are
public, so both are held to the login tokens' claim allow-list (D274), on this endpoint and on
`ConsoleRpc.ownerAction` alike (D277): a claim outside it (`email`, `email_verified`, `hd`, …) is `400 token_has_pii`
with `data: {claim}`, right after that token's signature check (the owner token's before any chain read), so before
the reservation and the relay. An
allow-listed claim of the wrong JSON type is ignored here (D201; `ConsoleRpc.ownerAction` checks them strictly). No
claim is logged, returned or stored; only the token's sha256 is kept. The token itself is relayed to the contract
unchanged.

The token's sha256 is reserved atomically (`RateLimiter` object `owner-actions:tokens`, until the token's `exp`)
before relaying. Then the caps (table above) are asked from the most specific in, at one instant; when one refuses,
the hits the earlier ones accepted are taken back (`RateLimiter.unhit`), so a refused request uses up no window, and an
`owner_cap` security event is written (`{method, window, limit, max, windowStart}`, the scope and its org; once per
window, by a deterministic id; never the owner's identity). `execute_change`, which anyone may send, never counts
against the window the scope's owners use, and the safety budget (`cancel_change`, `remove_client`,
`disable_shared_login`) counts only against safety windows: the owner's, the target scope's and a high safety-only
ceiling. Only a verified owner of the target scope on chain (`get_scope().owners`, checked before any window) reaches
the scope's safety window, and it is sized for all of them at their own cap at once.

Remaining starvation limits for the safety budget (APIW-3): within a scope, only all 5 of its owners together (the
contract's `MAX_OWNERS`), each at its own cap, can fill the scope's safety window; any 4 leave the fifth room. The
global safety ceiling needs 20 owner identities at their cap per minute (≥ 4 scopes an attacker fully owns) or 50 per
day (≥ 10 such scopes) plus 1000 actions the scopes' state allows (a cancel needs a pending change, `MAX_PENDING` = 10
per scope; a removal one of the scope's clients; a disable shared login on), so ≥ 100 scopes' worth at once, or more
proposals than the shared 200/day ceiling allows in five days. Registration is invite-only, and an owner can
always cancel directly on chain (`docs/operations.md` "Cancelling a change when the API refuses"). The owner pool's
allowance is the hard spend bound for all of these. A `cancel_change` (or any authenticated action) without an
owner identity is refused, `403 not_owner` (fail closed; the shape check already requires `auth`). `429
rate_limited` names the window in `error`: `owner actions per owner per minute`, `… per scope …`, `executes per scope
…`, `owner actions per day`, `safety actions per owner per minute`, `safety actions per scope per day`, `safety actions
per minute`. The token is released only if a
cap refuses the request or the relay certainly never executed
(`method_not_allowed`, `relayer_unconfigured`, `near_unavailable`, `near_rejected`, `relayer_busy`). Without
`OWNER_RELAYER_KEYS`: `503 relayer_unconfigured`. → `200 {"result": <contract return or null>, "nearTx", "requestId"}`.

## Relay errors (any relayed call)

| Status | Code | Executed? |
|---|---|---|
| 422 | `contract_rejected` (panic text in `error`) | yes, failed |
| 502 | `near_rejected` | no (node refused the tx as invalid) |
| 502 | `near_unavailable` | no (RPC read before sending failed) |
| 502 | `near_error` | unknown; check `nearTx` |
| 502 | `bad_contract_result` | yes; result not the expected shape |
| 503 | `relayer_busy` | no (nonce still invalid after one retry, or tx dropped twice) |
| 503 | `relayer_unconfigured` | no (pool secret missing or empty) |
| 503 | `relayer_unavailable` | unknown (Durable Object call failed) |
| 504 | `timeout` | unknown; outcome not settled within 60 s |

Any other broadcast failure (dropped connection, non-JSON 5xx) is treated as "may have executed" and the hash is
polled.

**Email-login panics (L, `src/panics.ts`, D232).** A `contract_rejected` failure in the signer's own receipt whose
panic is one of email login's is answered as its own error (on `/v1/sessions`, `/v1/login`, `/v1/derive` and the link
relays); the panic text stays in `error`, as for every refusal, and is never logged:

| Panic | Status | Code |
|---|---|---|
| `Links wait until the owner accepts the wallets opened before v3` | 409 | `links_unavailable` |
| `Sign-in method is linked to an account` (the session's own path identity joined an account, D136) | 409 | `identity_linked` |
| `Sign-in method link is pending` | 409 | `link_pending` |
| a link refusal (`Link token nonce doesn't match`, `Link nonce doesn't match`, `This link must be immediate`, `Both sign-in methods already have a wallet`, `This sign-in method was unlinked`, `Account is full`, `Account already has a sign-in method of this kind`, `Sign-in method is already linked`, `Sign-in method already has a wallet`, `Identities must differ`, `Wrong epoch`, `No such member`, `Sign-in method is not in this account`, `Only the root or the member itself can unlink`, `Cannot unlink the root`, and the sign-up backup's `A sign-up backup needs a new wallet`, D1030) | 422 | `contract_rejected` + `reason` (`link_mismatch`, `both_wallets`, `unlinked`, `account_full`, `provider_taken`, `already_linked`, `has_wallet`, `same_identity`, `stale_epoch`, `no_such_member`, `not_in_account`, `not_allowed`, `cannot_unlink_root`, `not_new_wallet`) |

## Idempotency and replay

No idempotency keys. Each endpoint is safe to retry because the second copy is refused:

| Endpoint | A replay or retry gets |
|---|---|
| `/v1/sessions` | `409 session_exists` (`session_key_in_use`, also true for revoked unexpired sessions) |
| `/v1/login` | the same, or `422 contract_rejected` `reason: session_key_in_use` if both reached the chain |
| `/v1/derive`, `/v1/sessions/revoke` | `409 counter_used` with `nextCounter`; no gas spent. Copies racing in different isolates can still reach the chain (all but one fail there, ~2.2 Tgas each) |
| `/v1/owner-actions` | `409 token_used` |
| `/v1/vault/shares` | `409 share_exists` |
| vault share actions | `409 bad_counter` with `expected` |
| login relay | write `409 relay_used`; read `410 relay_gone` |

After `504 timeout` or `502 near_error`, look the tx up by `nearTx` before retrying: a retry of a request that landed
is refused as above.

## Usage capture (`src/usage/`, batch C4)

One UsageEvent v1 (`@hana-id/console-core` `usageEventV1`; the ledger's `usage.record_event` checks the same shape) for
every request that passed the gate of `/v1/login`, `/v1/sessions`, `/v1/derive`, `/v1/sessions/revoke` and
`/v1/vault/unlock` (the vault gate: app, origins and the vault limits), and for `/v1/owner-actions` once the owner
check passed. A Hana Home derive (`POST /v1/home/login`, H11) is one event too, opened later: only once every check and
limit passed, right before the relay (D585), so a refused Home request produces none; so is a Home link cancel
(`POST /v1/home/link/cancel`, D902), opened the same way. Gate rejections, `GET /v1/app`,
share creation, touch, revoke and revoke-all, the identity token and the login relay produce none (logs only). The handler opens the event at its gate (`beginUsage`), the relay notes what
it sent (`lapRelay` → `noteRelay`) and the response closes it (`done` → `finishUsage`); a handler that throws past its
gate records `500 internal`, as the router answers.

| Field | Value |
|---|---|
| `request_id`, `at_ms` | the request id (the idempotency key) and the request's start |
| `org_id`, `app_id`, `scope_id` | from the gate row (owner actions: no app; the scope's org read from `scopes` after the response, `org_legacy` for a scope the hot DB doesn't hold or when D1 can't be read, `usage_org_unavailable`). A Home derive: no app, the request's scope, and the org that pays for it (below) |
| `endpoint` | `login`, `session`, `derive`, `revoke`, `unlock`, `owner_action`, `link`, `link_cancel`, `link_unlink`, `home_login`, `home_link_cancel` (D902, migrations-usage 0011: Passport Home's cancel of a waiting link, no app, Journear's own org), `wallet_fingerprints` (D982, migrations-usage 0012: with its app), `home_link_retire` (D1042, migrations-usage 0013: Passport Home's request to remove a passkey, no app, Journear's own org) |
| `outcome`, `status`, `code`, `latency_ms` | as the request log (`code` null for ok) |
| `relayed` | a transaction that can execute was sent: an ok relay, or `contract_rejected`, `timeout`, `near_error` with a `nearTx`; never `relayer_busy` or `near_rejected` (they name a transaction that can't execute), nor anything that never reached NEAR, nor an unlock |
| `near_tx`, `relayer_pk`, `relayer_nonce` | whenever the relay names a transaction: the pool key that signed it (`ed25519:…`) and its nonce (the `RelayerKey` result, for the admin's daily nonce cross-check) |
| `relay_gas_burnt`, `relay_tokens_burnt_yocto` | BigInt sums of `gas_burnt` / `tokens_burnt` over `transaction_outcome` and every `receipts_outcome` of the settled outcome (`near/tx.ts` `burntGas`); provisional (`EXECUTED_OPTIMISTIC`), never billed; absent when the RPC didn't report them, or when either is past the event's bounds (gas ≤ 2^63 − 1, tokens < 10^39) |
| `uid` | ok `login`, `session` and `derive` only: `HMAC-SHA256(USER_ID_KEY, "hana-id/uid/v1" ‖ borsh(scope) ‖ borsh(provider) ‖ borsh(sub))[0..16]`, b64url, from the request's derivation path (login: the token's; session: the new session's; derive: the session's), which must be `<scope>#provider#sub#key_index` (key index dropped); computed after the response |

Never in an event: a sub, JWT, email, IP, session key, share id or path.

**Who pays for a Home derive** (`src/home/billing.ts`; D461, D586, confirmed by the user 2026-11-10; the `suspended` line is still to be agreed). The
event's `org_id` is the payer, chosen after the response by one hot-DB read, only when capture is on. The whole rule is
the table `HOME_PAYER`:

| The scope's apps | Payer |
|---|---|
| `active`: at least one app that isn't deleted is running | the scope's org (`scopes.org_id`): its "Passport Home logins" statement line |
| `suspended`: it has apps that aren't deleted, all of them suspended (by Hana, the org or the partner) | Hana (for now: D461's note, to be discussed) |
| `gone`: every app deleted, or no row for the scope | Hana |

Hana's own org is the var `HANA_ORG_ID` (manifest `hanaOrgId`, an internal org; D589), else `org_legacy`; `deploy-check --d1` checks the org exists and is internal, and a statement refuses a Home line for a scope that isn't its org's unless the org is internal (D597). When the read
fails Hana pays (`usage_org_unavailable`). A Home event has no uid, so it counts no active or new user. Its relayer key
is a Home pool key, which settlement requires (D590).

**Write** (`usage/record.ts`): `ctx.waitUntil` first yields (`scheduler.wait(0)`: nothing runs before the response
leaves), then runs the check against UsageEvent v1 (a refusal is
`usage_write_rejected`, never sent), then `SELECT usage.record_event($1::jsonb)` over a new `pg` connection to
`USAGE_DB` (Hyperdrive pools; 5 s to connect, 5 s for the statement). Only a `pg.DatabaseError` (the server's
answer) carries a SQLSTATE: any other error, an errno code included, is a connection error. A connection error or
timeout, or a SQLSTATE of class 08, 40, 53, 57 or 58, is retried once after 250 ms with the same event (a duplicate is ignored by
the function); `22023` (the function refused the shape) is `usage_write_rejected`; any other SQLSTATE (e.g. `23514`,
no partition) is not retried. The loss is logged once as `usage_write_failed {requestId, appId, endpoint, code,
attempt}`, never with the connection string or the driver's message. Without `USAGE_DB` nothing is built or sent.
Tests: `apps/api/test/usage.test.ts` (a refusing server: every endpoint answers the same status, body and headers;
a ledger that never answers delays no response).

### Usage ledger: NEAR relayed transactions (`migrations-usage/0010_near_relayed.sql`, D863; live on sandbox-dev since 2026-12-01)

`usage.near_relayed_txs`: the NEAR meta-transaction relay's billing records, copied from the API's D1
`near_relay_billing` by the cron once final, through `usage.record_near_relayed(rows jsonb)` (the writer's; at
most 500 rows, every row validated, unknown fields refused, `ON CONFLICT (network, tx_hash) DO NOTHING`).
`usage.near_relayed_monthly` (staff): per org, app, network, UTC month, kind and outcome, the count and the sums of
tokens burnt, NEAR attached and gas. Rows also carry `had_failed_receipt`, `figures_from` (`relay`/`final`) and
`block_hash`; outcomes `executed`, `failed`, `not_executed`, `unknown`. Pseudonymous (no name, email, account id or user
id; the hash can be traced to an account); never touched by the retention functions or `usage.erase_uid`.
yoctoNEAR only: `usage.near_usd_rates` (the daily NEAR/USD rate the admin Worker fetches) can price them later. **What a
billing job can rely on:** the amounts and the time of recording (`created_at`, `final_at`), not block data. A record
final from the relay's own figures (`figures_from: 'relay'`) or `not_executed` was never read back: no `block_hash`,
`block_height` or `block_time`, and `had_failed_receipt` is always false for it; only `figures_from: 'final'` records
carry a block hash. Unverified: whether newer NEAR versions charge a gas refund penalty outside `tokens_burnt` (a check
at deploy time, `docs/operations.md` "NEAR relay billing records").

### Usage ledger: EVM sponsored transactions (`migrations-usage/0009_evm_sponsored.sql`, D852; not live)

`usage.evm_sponsored_txs`: the billing records of EVM gas sponsorship, copied from the API's D1 `evm_sponsor_billing` by
the cron through `usage.record_evm_sponsored(rows jsonb)` (the writer's; at most 500 rows, every row validated before
any is written, unknown fields refused, `ON CONFLICT (chain_id, record_key) DO NOTHING`, returns how many were new).
`usage.evm_sponsored_monthly` (staff): per org, app, chain, UTC month and outcome, the count and the sums of
`settled_wei`, `total_cost_wei`, `l1_fee_wei`, `operator_fee_wei`; a `consumed_elsewhere` group is the count of
actions lost to Journear's own key, settled at 0 (D869: never part of a partner's cost). No personal data; not partitioned, never touched by
the retention functions or `usage.erase_uid`. Amounts in wei: a billing job needs a daily ETH/USD rate (as
`usage.near_usd_rates`) and a pricing rule, neither decided.

### Usage ledger functions (`migrations-usage/0006_reports.sql`, batch C12)

The owner's `SECURITY DEFINER` functions the reports, statements and settlement use (D320, D321). `EXECUTE` is revoked
from `PUBLIC` and granted by name.

| Function | What | Roles |
|---|---|---|
| `usage.classified(org, from_ts, to_ts, as_of)` | Internal: the org's events with `received_at ≤ as_of` and what billing makes of each (`gas_status` `none` / `pending` / `final` / `unsettled`): `final` only when settled final for that very `(request_id, at)` and no other relayed event received by `as_of` carries its `near_tx` | none (called by the functions below) |
| `usage.org_report(org, from_day, to_day, by, app_ids, as_of)` (replaced by `0008_home_logins.sql`: `kind` and `home_logins` added) | The report rows per UTC day or month: per app (`kind` `app`), per scope for owner actions (`scope`) and per scope for Hana Home logins (`home`, a row of its own carrying only those logins' gas, with `home_logins` the ok ones): counts, MAU (distinct uids), new users (`app_users.first_seen`), identity tokens, failures by code, settled gas and NEAR split into rejected and error, USD per day (round half up of yocto × usd_micros / 10^24, a month the sum of its days; NULL when a day with gas has no rate), exact nearest-rank p50/p95 of ok logins and derives, unsettled, `after_statement`. ≤ 400 days, 1–100 apps (an app filter leaves owner actions and Home rows out) | writer, admin |
| `usage.org_statements(org)` | The org's statements, newest first (≤ 120), with their totals | writer, admin |
| `usage.org_ledger(org, month, as_of, after, lim)` (replaced by 0008) | The partner's ledger rows, keyset `(request_id, at)` over the rows as returned, gas only on final rows. A `home_login` row has no `near_tx`, the UTC day for its time and `home_` + 32 hex characters for its id (D595): its transaction's public arguments carry the user's ID token | writer, admin |
| `usage.org_ledger_full(org, month, as_of, after, lim)` (0008) | Every row in full, a Home derive's transaction, request id and time included: staff's ledger CSV and export, to reconcile against the chain | admin |
| `usage.rejection_rates(day)` | Per org: relayed attempts and relayed-then-rejected ones (D91) | admin |
| `usage.statement_blockers(org, month)` | Relayed events with no settlement row, and the days without a rate | admin |
| `usage.override_rate(day, usd_micros, entered_by, reason)` | The audited override: the rate (`source = 'manual'`) and its `usage.rate_overrides` row together; a future day, a rate ≤ 0 or > 1 000 000 USD, a reason under 10 characters refused (`22023`); a month with a statement refused (`42501`) | admin |

0006 also adds `gas_settlements.reason` (`not_final`, `duplicate_tx`, `signer_mismatch`; only on unsettled rows), an
index on relayed events' `near_tx`, `usage.rate_overrides` (append-only), `ops.settlement_alerts`,
`ops.settlement_tries` and `ops.statement_notices`, and takes the admin role's direct `UPDATE` on `near_usd_rates`
away (a fetched rate is an `INSERT … ON CONFLICT DO NOTHING`; a replacement goes through `override_rate`).

### Usage ledger report functions: per-app platform report (`migrations-usage/0014_platform_report.sql`, D1132)

| Function | What | Roles |
|---|---|---|
| `usage.platform_report(org, from_day, to_day, by, app_ids)` | Per app and UTC day or month (`by` `day`/`month`), for the org's listed apps only: `sign_ins` (login and session `ok`), `wallet_opens` (derive `ok`), `unlocks`, `sign_outs` (revoke `ok`), `new_users` (`app_users.first_seen` in the period), `active_users` (distinct uids, exact), `identity_tokens`, `rejected`, `errors`, `failures` (jsonb code → count). On the shared columns it equals `org_report`'s app rows. No uid, gas, NEAR, USD or latency. An org of 1–64 characters, < 400 days, 1–100 app ids, none null, else `22023`. The API's hourly roll-up (as the writer) and `admin <env> usage:rollup` (as usage_admin) | writer, admin |

### Usage ledger retention functions (`migrations-usage/0007_retention.sql`, batch C13)

D90's periods (D360–D369), as the owner's `SECURITY DEFINER` functions, `EXECUTE` granted to `usage_admin` only (the
admin Worker's monthly job; `scripts/uid-erase.ts` for `erase_uid`). The admin role still can't update an event,
delete an `app_users` row, a settlement or a partition itself.

| Function | What |
|---|---|
| `usage.strip_uids(max_rows = 10000)` → `(events, app_users, more)` | NULLs `uid` on events of every UTC month that ended more than 24 months ago (`at < usage.uid_cutoff()`, the start of the month 24 months before the current one) and deletes `app_users` rows last seen more than 24 months ago, at most `max_rows` of each (1–100 000); `more`: call again |
| `usage.drop_expired_partitions()` → `(partitions, settlements, identity_tokens, email_counts, settlement_alerts, settlement_tries)` | Detaches and drops each `usage.events_YYYY_MM` whose month ended at or before `usage.records_cutoff()` (the month start 7 years back), then deletes `gas_settlements`, `identity_tokens`, `email_counts`, `ops.settlement_alerts` and `ops.settlement_tries` rows before it; `lock_timeout` 5 s (a detach fails rather than queue the writer). Never a statement, a rate or an override |
| `usage.purge_app_users(app)` → count | An app's `app_users` rows (the job passes apps deleted 30 days ago, `AdminRpc.deletedApps`) |
| `usage.erase_uid(uid bytea)` → `(app_users, events)` | An erasure: the uid's `app_users` rows deleted and the uid NULLed on every event carrying it, in any app (a uid names one identity of one scope, D362); a uid that isn't 16 bytes is `22023` |
| `usage.retention_due()` → `(statements, rates, rate_overrides, oldest_statement)` | What is past 7 years and waits for a person (statements, rates and their files are deleted by hand after review) |
| `ops.purge_expired()` → `(nonce_checks, rejection_alerts, scope_watch, retention_runs, erasures)` | `ops.nonce_checks` and `ops.rejection_alerts` after 400 days, notified `ops.scope_watch` rows after 400 days, finished runs and erasure records after 60 months |

0007 also gives `ops.retention_runs` its `month`, `status` (`running`, `ok`, `partial`, `failed`; one `running` row at
most, a unique partial index) and `alerted_at`, adds `ops.erasures` (`at`, `ticket`, `operator`, `scope_id`, `rows`:
counts only; `usage_admin` may insert and read; a trigger refuses any change and any delete before 60 months, for the
owner too) and the indexes `events (uid, at) WHERE uid IS NOT NULL`, `app_users (uid)` and `app_users (last_seen)`.
Tests: `apps/api/test-usage/retention.test.ts`.

## RPC entrypoints (`src/rpc/`, `src/changes/`, batches C5 and C6) · C

`ConsoleRpc` and `AdminRpc` are `WorkerEntrypoint` classes exported by the API Worker (`docs/batch-c-spec.md` "RPC
interfaces"). No route reaches them; the console Worker (batch C7) binds `ConsoleRpc` and the admin Worker (C8)
binds `AdminRpc` (`apps/admin`); both Workers run on sandbox-dev since M4. Every method takes one object: `Ctx`
(`actor`, `requestId`, `clientIp`) plus its fields. The object is validated with its `@hana-id/console-core` zod
schema (`src/rpc.ts`: strict, so an unknown field is `bad_request`). The answer is `{ok: true, …}` or
`{ok: false, code, error?}` (`RpcCode`; the BFFs map it to HTTP with `RPC_HTTP_STATUS`). Nothing throws out of a
method: an unexpected error is logged (`event: "rpc"`, method, request id, `code: internal`) and answered `internal`.

**Actors.** `ConsoleRpc` takes `member` actors only (`cancelChangeByLink`: `link` only) and never `org_legacy`
(`forbidden`). `AdminRpc` takes `hana`; the methods its crons call also take `system` (`listApps` and `getApp`, the watcher's reads, C8; `pendingNotices`,
`getSecurityContacts`, `listScopes`, `changesSince`, `securityEvents`, `markSecurityEventNotified`, `relayerKeys`), and
`ackNotice` and the retention methods (`purgeAudit`, `deletedApps`, `purgeDirectory`, C13; `purgeUserEvents`, D433)
take `system` only (the crons). Any other actor is `forbidden`. The console's member is trusted
(spec "Trust in the actor"); every org method still filters `WHERE org_id = ?`, so another org's app or change is
`not_found`, the same as one that doesn't exist.

| `ConsoleRpc` method | What it does |
|---|---|
| `listApps`, `getApp`, `listChanges` | The org's apps (summaries; `pendingChanges` counts only changes not yet in force, D701; `sharedScope` since D925, the scope is marked shared, which the Users screen reads to offer its owners the search across apps), one app in detail (origins with their ASCII and decoded forms and `idn`, settings in force, and (D915) `sharedScope` (the scope is marked shared), `createdByKind` (`hana` or `platform`) and `sharedWallet` (either: no auto-approve policy, and the screens hide the policy editor), open changes with the status in force now: a `pending` change whose `active_from` has passed is answered `active` before the hourly job records it, and of two `policy_set` changes in force only the latest by `active_from` reads `active`, the older `ended`, D701; every key), the org's `app_changes` newest first (`beforeSeq`, `limit` ≤ 200) |
| `scopeSignIn` (D1228) | `{orgId, scopeId}` → `{methods, activeApps: [{methods, googleClient}], googleMaybeUsed, canAddGoogle}`: what each of the scope's apps offers (not deleted); of those that are on (not suspended), also the Google client each is pinned to (or null); whether anyone may have signed in with Google there (true when unsure), and whether Google may be let in (false with an email-only app there, without `ADD_GOOGLE_TO_EMAIL_ONLY`). One read, no chain; another org's scope is `not_found` |
| `removeOrigins` | Immediate: the rows go; an `origin_add` in force ends, one not yet in force is cancelled; `origins_version` + 1 |
| `frameOnlyOrigins` (D934) | `{appId, origins: [1–20], expectedVersion}` → `{version}`; refused `conflict` when it would leave the app no web address that isn't frame-only (`NO_ANYWHERE_ORIGIN`, also in the commit predicate): those web addresses of the app (in force or waiting) work only inside its other web addresses from the next page load: a tightening, immediate, like a removal (no step-up; open in a frozen org; counted by the breaker); `origins_version` + 1; one `origin.frame_only` row (`origins` with `wasInForce`). `bad_request` for one that isn't the app's or the localhost wildcard, `conflict` for one already frame-only. Never the other way: migration 0035 refuses clearing the flag in place; the way back is `removeOrigins` and a new add, which waits as any |
| `turnOff` (`policy` / `raw_sign` / `email`) | Immediate: the columns cleared, pending values dropped, the guarded changes ended or cancelled; `settings_version` + 1; nothing on → no write. `email` is `conflict` for an email-only app, for an app whose scope takes no Google on chain, and for an app whose scope has another app with email ("Sign-in methods", below) |
| `updateSettings` | `persistence`, `sessionTtlMs` (1 h..23 h 50 min; ..7 days less 10 minutes in an env with longer sessions on, `sessionTtlMaxMs(env)`, D1008; the range is checked only when the length itself changes, so a stored length over the limit does not block another setting; `getApp`'s `settings.sessionTtlMaxMs` names the limit in force), `idleTtlMs` (15 min..session TTL), `googleWebClientId` (one of the scope's Google clients, `get_scope` read uncached; `null` unpins), `name` (`normaliseAppName`: NFC, ≤ 64, display-safe), `identityEmail` (`off`/`on_request`/`at_login`, D411: immediate, recorded as the other settings); `loginMethods` (`google`, `email` or `google,email`; the rules under "Sign-in methods", below); a lowered TTL under a stored or proposed policy's `maxConsentMs` is `policy_invalid`; CAS on `settings_version` |
| `setLogo` | The `logo_key` pointer (`logos/<this app id>/<sha256 hex>.png` or null), CAS on `settings_version` |
| `cancelChange` | A pending change not yet in force: its origin row deleted, or its pending settings value cleared (only while still the change's and in the future); the version bumps; `change.cancelled` |
| `cancelChangeByLink` | The same, by the emailed link: `sha256(token)` must equal the change's `cancel_token_hash` (else `forbidden`, also before the ack), valid until `active_from`, single use; actor `link` |
| `setSuspended` | The partner bit (4) only, set or cleared; a member never touches bits 1 and 2. It records the member as its holder (`apps.partner_bit_by`, D929): suspending an app the platform suspended takes the suspension over (a `suspension.set` row `{bit: 4, suspendedBy, takenOver: true}`; the platform can no longer resume it) |
| `createKey`, `rotateKey`, `revokeKey` | A new `pk_<environment>_` key (at most 5 with `revoked_at` NULL, `key_limit`); rotate: a new key and the old one `revoked_at = now + 24 h`; revoke: `revoked_at = now` (also in the grace), the last valid key included (`warning: 'last_key'`) |
| `changeOrigins` (C6) | A member's origin adds with any removes sent with them, and `stepUpJwt`, which the API verifies itself (below). D934: optional `frameOnly` (a subset of `add`, never the localhost wildcard, else `bad_request`) marks adds the app may use only inside its other web addresses; the step-up's nonce is then the v2 origin-change layout over `frameOnly` too (below); a proposal whose adds are all frame-only and that would leave the app no usable-anywhere web address is `conflict` (`NO_ANYWHERE_ORIGIN`, any proposer; a platform create whose addresses are all frame-only is `400 bad_request`), so a sign-in for a plain add can't be spent on a frame-only one or the other way; the gate rows carry the mark from the proposal; the ledger's `changes` entries carry `frameOnly: true`. The adds are pending `origin_add`s like a staff proposal's, recorded `proposed_by_kind = 'member'` with the verified `proposer_sub`; the removes apply at once in the same batch (their origin_adds end or are cancelled, their rows go); one `origins_version` bump; one `origin.proposed` row (`changes`, and `removed` with `wasInForce`) with `actor_sub`. `bad_request` for an origin both added and removed or a remove that isn't the app's; the add rules are `addOrigins`'s (duplicates, 20 origins counting the removes, `origin_refused`), except the scope-assignment wait, which is staff-only. Not counted by the breaker |
| `proposeChange` (C6) | A member's `policy_set` or `raw_sign_on` with `stepUpJwt` (verified as for `changeOrigins`, the settings-change layout): the staff proposal's rules without the assignment wait (the shared-wallet refusal of D915 included); `proposer_sub` and `actor_sub` set |
| `listLabels` (D894, D899) | `{orgId, scopeId}` → `{labelsVersion, entries: [{id, current, waiting, off, removedAt, recent}], enabled, orgOff, reviewRequired}`: the scope's partner label entries, each with its version in force and its waiting one (`LabelChangeView`: `state`, `apps`, `sha256`, `activeFrom`, `lapsesAt`, `reviewRequired`, `off`, `served`, …, and `text`, the document as proposed), and (D899) the versions that ended in the last 14 days (`recent`, newest first, at most 5 per entry, no text; a blocked one with Journear's `blockNote`); an entry removed in the last 14 days is listed with its `removedAt`. `enabled`: the env's `PARTNER_LABELS` is on (off: listed, nothing can be proposed); `orgOff`: Journear's switch over the org's labels (`org`) or every partner's (`all`), else null; `reviewRequired`: Journear reviews the org's changes before they go live. Two statements |
| `previewLabels` (D894, D899) | `{orgId, scopeId, labelId?, document, appIds}` → `{preview, sha256, bytes, labelsVersion, noChange, diff, reviewRequired}`: every check `proposeLabels` makes, without the step-up and without writing; `label_invalid` with the problems ("code at path: message; …"). `diff` (D899): against the entry's version in force (`LabelDiffLine[]`, every line `added` for a new entry; the apps aren't part of it) |
| `proposeLabels` (D894) | `+ expectedVersion, stepUpJwt` → `{version, change, preview, noChange}`: a pending version (a new entry without `labelId`). The step-up is verified as for `changeOrigins`, the nonce the label-change layout (signer, scope, kind `labels_set`, the entry or "", the document's sha256, the sorted app ids, the scope's `labels_version`). Refused: the switch off `env_mismatch`; the document `label_invalid` (core's parser and text rules; `wrong_environment` when its network isn't the scope's environment's); a scope, entry or app not the org's `not_found` / `bad_request`; an entry staff switched off `forbidden`; a version already waiting, another entry for the same contract, a limit (`LABEL_STORE_LIMITS`) `conflict`. The same document on the same apps as in force: `noChange`, nothing written |
| `removeLabels` (D894) | `{orgId, scopeId, labelId, expectedVersion, stepUpJwt}` → `{version}`: immediate (kind `labels_remove`, no document); the version in force ends, a waiting one is cancelled |
| `pendingUpgrades` (C14) | `{orgId}` → `{pendingUpgrades}`: the pending-upgrades page's view (D86, D333; `@hana-id/console-core` `pendingUpgradesView`) of the `GET /v1/governance` snapshot (the same isolate cache): `{signer, env, readAtMs, paused, governanceDelayMs, upgrade: {codeHash, proposedAtMs, executableAtMs, due, release: {version, commit, buildCommand, previousCommit, diffCommand} \| null} \| null, ownerTransfer, withdrawal, delayDecreases: [{delay, currentMs, valueMs, effectiveAtMs}], consoleAudienceAdditions, anyPending}`. `release` from the registry `CONTRACT_RELEASES` (null: not a published release). Contract-wide and public on chain, nothing filtered by org and nothing staff-only (no access keys, watchdogs, key changes or cron state); charged to the org's budget (cost 2: the snapshot's D1 batch); `near_unavailable` when a view fails or has an unknown shape |
| `ownerAction` (C6) | `{orgId, body}`: an on-chain owner action relayed through the owner pool exactly as `POST /v1/owner-actions` relays it (the same per-IP limiter fed `clientIp`, precheck, token reservation, caps, usage event, endpoint `ConsoleRpc.ownerAction` in the request log). Console rules on top (D237): the scope must be in `scopes` with the org (`not_found`, before any chain read); the owner token's optional claims are checked strictly (`forbidden`). The claim allow-list holds here as on the endpoint, for the owner token and an `AddClient` proof alike (D274, D277: `token_has_pii`, an RpcCode `forbidden` whose message names the claim; both are public once relayed). A refusal before the relay is an RpcCode (the precheck's code first in `error`: `unknown_change: …`): `owner_nonce_mismatch`, `invalid_client_proof`, `token_used`, `not_owner`, `rate_limited`, `not_found` (scope, change, client), `conflict` (locked, last client, shared login state, a registered or shared client), `forbidden` (token), `near_unavailable` (NEAR or Google's keys), `bad_request`. Once relayed: `{ok: true, status, result?, nearTx?, code?, error?}`, the relay's own answer, a contract panic included (`status: 422`, `code: contract_rejected`). The safety methods may spend the kill-switch reserve |

| `listUsers`, `getUser` (W) | The wallet directory for the org's own scopes only (`scopes.org_id`, D315, D346): `{users: PartnerUser[], nextCursor}` newest first by last seen (`scopeId`, `search` = a wallet address, a User ID `u1_…` (exact case), a Support ID or a full email address (D411, D439: matched exactly, trimmed and lowercased, by `EMAIL_CONSENT_KEY`'s MAC among the `granted` consents of the org's live apps only; a prefix or partial address is `bad_request`), `cursor` = `lastSeenAt:u1_…` from the last page, `limit` ≤ 100), `getUser({orgId, userId: 'u1_…'})` → `{user}`. A `PartnerUser` is `{userId, supportId, scopeId, createdAt, lastSeenAt, accounts: [{kind, status: 'active' \| 'pending'}], wallets: [{chain, address, firstSeenAt, lastUsedAt}], email, name}` (`email`: the address most recently shared with one of the org's live apps in the user's scope, or `null`; `getUser` adds `emails: [{appId, appName, email, sharedAt}]`, D411; `name`: `{givenName, familyName}` the user shared from Hana Home with one of the org's live apps in the user's scope, the latest share, or `null`, D714; `sharedScope` (D925): the user's scope is marked as shared, so these are the person's IDs for every app made before the mark): `userId` is the identity token's `sub` (the value the partner's backend stores), `supportId` its short form `HANA-XXXX-XXXX`; never the internal id `hu_…`, a sub, an identity key, or an address the user didn't share. A sub or an internal id as `search` is `bad_request` (and `getUser` with one); another org's user is `not_found`. The search reads the scope-level IDs only: an app's own User ID or Support ID finds nobody here (the owners' search across apps is `linkUser`). Cost 1 each |
| `linkUser` (D925, piece P7) | `{orgId, query, purpose: 'panel' \| 'search'}` → `{link: {userId, supportId, scopeId, match: {kind: 'userId' \| 'supportId', of: 'scope' \| 'app', appId}, apps: [{appId, appName, userId, supportId, firstSeenAt, lastSeenAt}], truncated}, auditRef}`: one person of the org's marked scopes, by a whole User ID (`u1_…`, exact case) or Support ID (any case, `HANA-` and dashes optional, Crockford's look-alikes; console-core `parseLinkQuery`), the scope's or one app's own (`end_users`, `end_user_apps`), with every live app of the org on the person's scope they signed in on (suspended apps included, deleted ones not; at most 100, most recently used first, read down migration 0031's index and stopped at the cap in the SQL; `truncated` when there are more) and the User ID and Support ID each gives them (the scope's for a `'scope'` app). `match` says which code it was (`of: 'scope'` when it is the person's scope-level code, also held by every `'scope'` app's row). `purpose: 'panel'` only by the person's scope-level User ID: an app's code, or any Support ID, with `panel` is `bad_request` ("purpose: the panel opens by the person’s User ID for all your apps; an app’s code is a search"), so the audit's `by` can't be made misleading. `auditRef` (after PR 153's review): `lr1_…`, console-core `linkAuditRef`, HMAC-SHA256 of `IDENTITY_SUB_KEY` over `"hana-id/link-audit-ref/v1"` ‖ 0x00 ‖ the scope-level User ID, first 16 bytes, for the console's audit row (never shown; `internal` without the key, nothing read). One SELECT (`directory/link.ts` `linkStatement`) holding the org, the mark and the app's org and scope; another org's person, an unmarked scope, a deleted app's code and a code nobody holds are the same `not_found` (`No such user`); a prefix, a part or anything that isn't a whole User ID or Support ID is `bad_request`; a Support ID two people of the org hold is `ambiguous` (409, "More than one person has this Support ID: ask for their User ID"; only the org's own people count). Before the read, counted on two `RateLimiter` objects (fixed windows, UTC): `console-link:<member id>` 60 an hour and 300 a day, `console-link-org:<org>` 1 000 a day (`rate_limited`; the member's count given back when the org's refuses); a lookup that finds nothing counts. Past an alert's threshold, one `link_lookup_volume` event per window (soft windows: every look-up past it tries the write once until one succeeds and marks the window written, so a failed write is retried and a written one never repeated): 30 a member in a clock hour (filed under no org, `{memberId, crossedInOrg}`), 200 an org in a UTC day, 500 an org in a 7-day window from the epoch; never a refusal. The console checks the member is an owner and writes the audit row before it answers. `member` actors only; cost 4 (the read and up to three event writes). Rows read held to budgets in `user-linking.test.ts`: measured 26 to 32 for a hit of a person on five apps, 3 for a miss, 8 for another org's person; 208 for a person on 100 apps and 210 on 120 (held to 240) |
| `usage` (C12) | `{orgId, from, to, by: 'day' \| 'month', appIds?}` → `{rows: UsageRow[]}`: `usage.org_report` over the writer's `USAGE_DB` (Neon only: no hot-DB statement, no hot-DB cost). Refused before Neon: more than 400 days, `from` after `to`, more than 100 apps (`bad_request`); per member 60 a minute and 1 200 an hour on the `RateLimiter` (`console-report:<user id>`, `rate_limited`); no `USAGE_DB` or a Neon failure is `internal`. C12's optional fields: `linkActions`, `identityTokens`, `relayedRejectedBurntYocto`, `relayedRejectedUsdMicros`, `afterStatement` (D324) |
| `statements` (C12) | `{orgId}` → `{statements}`: `usage.org_statements` (newest first, ≤ 120): `StatementMeta` plus the stored `totals` (checked against console-core `statementTotals`; a mismatch is `internal`) and the files' `csvKey` / `pdfKey` (server-side reads only) |
| `ledger` (C12) | `{orgId, month, asOf?, after?}` → `{rows: LedgerRow[], next?, asOf}`: one page of 1 000 of `usage.org_ledger`, events with `received_at ≤ asOf` (default: now, answered so the caller pins every page to it), keyset `next` = `<request_id>,<at ms>` |

**The API's step-up verification (`changes/step-up.ts`, spec "API verification", D235).** In order, failing closed, before
anything is written or reserved: (1) RS256 signature, issuer and expiry (`@hana-id/oidc`, optional claims strict); (2)
`(provider, aud)` in the on-chain `console_audiences` in force, `get_config` read fresh; (3) `iat` at most 300 s old
and at most 60 s ahead; the token's `sub` equal to the member actor's; only claims of the login tokens' allow-list (no `email`, `email_verified`, `hd`, name, …; D277); (4) after
the plan read (a replayed `requestId` is `already_applied` here, a moved version `version_conflict`, then every input
and state check), the nonce equal to `b64url` of the origin-change layout (signer, app id, sorted normalised adds and
removes, the stored `origins_version`; D934: with any frame-only adds, the v2 layout
`sha256("hana-id/origin-change/v2" ‖ borsh(signer) ‖ borsh(app_id) ‖ borsh(sorted add) ‖ borsh(sorted remove) ‖
borsh(sorted frameOnly) ‖ origins_version u64 LE)`, console-core `originChangeDigest`) or the settings-change layout (signer, app id, kind, the 32 `policyId` bytes or
zeros, the stored `settings_version`); (5) `sub` an `Owner::Oidc` of the app's scope, `get_scope` uncached; (6)
`sha256(jwt)` reserved in `owner-actions:tokens` until `exp` (shared with `/v1/owner-actions`). Steps 1–4 are
`forbidden`, 5 `not_owner` (`near_unavailable` when NEAR or Google's keys can't be read), 6 `token_used`. A batch that
then fails or finds the version moved gives the token back (nothing was written). The token, its email and hd are never
logged, returned or stored.

`AdminRpc` has the org methods above for any org (`listApps`, `getApp`, `listChanges`, `removeOrigins`, `turnOff`,
`updateSettings`, `setLogo`, `cancelChange`, `createKey`, `rotateKey`, `revokeKey`), with a Hana actor, no breaker and
no budget, plus:

| `AdminRpc` method | What it does |
|---|---|
| `setMainnetDemo` (D428) | `{orgId, appId, on, expectedVersion}`: the mainnet demo switch, immediate (`settings_version` + 1, an `app_changes` row `mainnet_demo.on`/`.off`; already so → no write). `env_mismatch` unless the Worker's env is a dev env on testnet and the app is a test app. `ConsoleRpc` has no such method. `getApp`'s staff view carries `settings.mainnetDemo` only where it can be set (a partner's view never) |
| `createApp` | Refuses `no_security_contact`; reads `get_scope` uncached (`near_unavailable`): the scope must be registered and every `Owner::Oidc` must be in `orgOwnerSubs`, else `scope_conflict`; an existing scope of another org is `scope_conflict`, of the other environment `env_mismatch`, assigned less than `appChangeDelayMs` ago (with origins) `conflict`. Writes the scope row (if new), the app (`apps.publishable_key` = its first key; `session_ttl_ms` and `idle_ttl_ms` both 85,800,000, the default limits since D967, named in the insert), the key, and the origins as staff proposals, with the `no_session` candidate only on a scope row it created. `appUserIds: true` (D915): the scope it creates is marked as shared in the same batch, with a `scope.app_user_ids` ledger row (request id `<id>:mark`) beside `app.created`; a live scope `env_mismatch`; an existing scope must already be marked (`conflict`). The app's sign-in methods are worked out, not asked for: those of the scope's other apps, else what the scope takes on chain ("Sign-in methods", below); `app.created` names them when they aren't Google alone |
| `assignScopeOrg` | Only a scope in `org_legacy` (else `scope_conflict`), the same owner check; moves every app of the scope (trigger) and sets `assigned_at` |
| `setScopeAppUserIds` (D915) | `{orgId, scopeId}` → `{changed}`: marks the org's scope as shared by several partners' apps (`scopes.app_user_ids = 1`), one way (the input has no off; already marked → `{changed: false}`, no write). `conflict` ("An app on this scope has an auto-approve policy in force or waiting: …") while any app of the scope that isn't deleted has a policy in force, waiting in its columns or proposed (an open `policy_set`), in the plan read and in the commit predicate; another org's scope or none `not_found`; a live scope `env_mismatch` ("Only a test scope can be marked as shared for now: …", after PR 145's review), in the read and the predicate. One `app_changes` row `scope.app_user_ids` (`app_id` NULL, detail `{appUserIds: 1, apps}`). Staff only (`hana`) |
| `deleteApp` | Soft delete: `deleted_at`, bit 1, every key revoked, pending changes cancelled, pending origin rows deleted; every later write on it is `not_found` |
| `setSuspended` (`bit` 1, 2 or 4), `suspendOrg` | Any bit set or cleared; bit 2 on every non-deleted app of the org (one `app_changes` row for the org). Staff setting bit 4 hold it as a member would; clearing it clears its holder (D929) |
| `addOrigins`, `proposeChange` | Staff proposals (`origin_add`, counted with every open `origin_add` for duplicates and the cap, a parked one included; `policy_set` validated by `validateAutoApprovePolicy` against the app's session TTL, `policy_invalid`; `policy_set` for an app on a marked scope or created by the platform `policy_invalid` "Auto-approve is off for apps that share a wallet" before the policy is validated, and held again in the commit predicate (a scope marked between the read and the write: `version_conflict`), D915; `raw_sign_on`, `env_mismatch` on a test app): pending, nothing in force, no waiver; `conflict` within `appChangeDelayMs` of the scope's assignment, for a duplicate origin, past 20 active-or-pending origins, while another change of the kind is pending, or for a value already in force; `origin_refused` by the console-core rules; version + 1 |
| `pendingNotices` | Pending changes not yet announced (oldest first, one request's changes next to each other), each with its org's security contacts, the app (`id`, `name`, `orgId`, `scopeId`, `environment`) and a policy's JSON (D226); a platform proposal also `platform: {keyId, keyLabel, requestId, waitMs}` (D930: `waitMs` is the wait its ack gives, the greater of the env's delay, the platform minimum and the wait its proposal recorded, so the email states the real time); on testnet a web address an owner added also `ownerAdd: {requestId, instant, waitMs}`. Optional `changeId`: only the notices of that change's request; optional `exceptOrgs` (at most 50): without those orgs' |
| `startOwnerNotice` | `system` only, testnet only: `{removals: [{changeId, removalTokenHash}], now?: true}`, before the first email of web addresses an owner added (one request on one app, not yet announced). It claims the send for 4 minutes (`conflict` while another sender holds it), then stores each remove link's sha256 in `cancel_token_hash`. `now` (the notice sent right after the add): once a request, at most 30 an hour per org and 300 in all (`rate_limited`); a limiter that can't answer refuses `now` only |
| `ackNotice` | After every send was accepted: `notified_at`, `active_from = now + appChangeDelayMs` (or `now` under a waiver), `cancel_token_hash`, and the origin row's `active_from` or the app's pending policy / raw signing with its `*_effective_at` (a matured pending value is kept as the stored one first). A web address an owner added is in force at once with `OWNER_ORIGIN_ADDS` `instant` (below). No version bump. Already announced or not pending: `not_pending`. `internal` when the delay var is missing or out of range |
| `expediteChange` | Only an announced, pending, member-proposed change not yet in force (staff proposal `forbidden`, else `not_pending`); `reason` ≥ 20 characters; `active_from = now` and the matching `*_effective_at`; `change.expedited` |
| `labelNotices`, `ackLabelNotice` (D894) | The label versions proposed and not yet announced, each with the org's contacts, the preview and the diff against the version in force (`{notices: LabelNotice[]}`); the ack (`system` only, after every send) sets `notified_at`, `active_from = now + appChangeDelayMs` (never a waiver) and the cancel link's hash. `ConsoleRpc.cancelChange` / `cancelChangeByLink` take the version's `lc_` id; `AdminRpc.cancelChange` refuses one (`forbidden`: staff Block a label change, with a note), and `expediteChange` / `ackNotice` take a `gc_` id only (`bad_request`) |
| `labelQueue`, `labelDetail`, `labelControls` (D894) | The staff feed: every version waiting, and those proposed or decided in the last `days` (14), at most 200, each `{change, labelsVersion, preview, diff}`, with the switches (`{all, orgs, entries}`); one version; the switches alone (the status page). `labelQueue` is `hana` only; `labelDetail` and `labelControls` also take the admin Worker's `system` actor (read only: the feed's blocked mail names the apps). `controls.orgs` lists every org with a switch row, also one with both switches off now, with its `version` (what its next switch needs); each feed item carries its entry's switch version (`entryVersion`) |
| `labelStaffAct` (D894) | `{changeId, tool: 'block'\|'allow', note (10–300), seen: {labelsVersion, state}}` → `{change}`: Block (any version proposed, announced, held or in force; one in force stops at once and older ones in force end with it; `labels.blocked`, `label_blocked`); Allow (only while review is required, once; lifts the hold, not the time). A live block ends the older versions still in force too (`end_reason` `blocked_successor`): the plain window, never the earlier labels. `version_conflict` when the page is stale. `hana` only |
| `labelControl` (D894) | `{target: {kind: 'all'} \| {kind: 'org', orgId} \| {kind: 'entry', labelId}, what: 'off'\|'on'\|'review_on'\|'review_off', note, seenVersion}` → `{version, changed}`: a kill switch or the required-review switch (not for an entry); `label_control_log` always, the org's `app_changes` for an org's or an entry's. Back on re-serves only versions that passed the guarded path (one whose time came while off included). Review turned on holds only versions due after it (`label_controls.review_since`). While an org's or everyone's switch is off, `proposeLabels` is refused (`forbidden`). `hana` only |
| `setSecurityContacts`, `getSecurityContacts` | 1–10 lowercased emails replacing the set (CAS on the set as read); `org.security_contacts` lists `old` and `new` |
| `listScopes`, `changesSince`, `securityEvents`, `markSecurityEventNotified` | The feeds: scopes by `scope_id` cursor, `app_changes` after a `seq`, security events (all or unnotified), marked once |
| `relayerKeys` | `{keys: [{pool: 'session' \| 'owner' \| 'home', publicKey}], capture, unreadablePools}`: the public keys of every pool, the Home pool's included (H11, readiness 7.4a); never a secret. `capture`: whether this API writes usage events (D596). Each pool is read on its own: one whose secret doesn't parse, or that shares a key with another pool, lists nothing and is named in `unreadablePools` (D598) |
| `governance` (C14) | `{}` → `{governance}`: the whole `GET /v1/governance` snapshot (above; the same isolate cache, so one read serves the endpoint and the RPCs for 10 s), for the "Security & monitoring" view. `hana` only. `near_unavailable` when a view fails or has an unknown shape (nothing partial) |
| `pendingUpgrades` (C14) | `{}` → `{pendingUpgrades}`: the same view as `ConsoleRpc.pendingUpgrades`, for the admin's page. `hana` only |
| `evmRelayDetail` (D843) | `{chainId}` → `{detail: {chain, records, apps, chainCount: {ok: true, latest, pending} \| {ok: false, code}}}` (`chainCount`: the network's own count for the relayer's address from the trusted endpoint, as the relayer reads it) (console-core `EvmRelayDetail`): one sponsored chain's relayer view (as in `systemStatus.evmRelay`, with the last 50 staff actions), every transaction the relayer holds (slot, action or filler, on the network or not, taken, cancelling, sent, time limit, every copy's hash, its refusal code, the app from `evm_sponsor_sends` by chain and digest; `apps: 'unreadable'` when that read failed), never an account, raw transaction, calldata or signature. `not_found` without `evm.sponsor` or for another chain. Staff only |
| `evmRelayVersion` (D843) | `{}` → `{version: 1}`: the admin Worker asks it before a tool's audit row, so an API older than the admin records and does nothing. Staff only |
| `evmRelayAct` (D843) | `{chainId, tool: 'resume'\|'cancel'\|'close'\|'fill'\|'adopt_nonce', slot?, note, seen: {haltSince, lastStaffSeq}, keyConfirmed?: true}` (`slot` for every tool but `resume`, a safe integer ≥ 0; `note` trimmed, 10–300 characters, one line, no control, zero-width, bidirectional or invisible-operator characters; `keyConfirmed` for `resume` only) → `{result: {done, refused, relayer}}`. Refused before the relayer, as a value: `not_past_deadline` (a Cancel of a slot before its time limit, outside a `stuck_past_deadline` halt), `key_confirmation_required` (a Resume after a halt that means the key may be someone else's, console-core `needsKeyConfirmation`: `isLeakHalt` or the relayer's `leakSeen` mark, without `keyConfirmed`; the relayer's `staffResume(…, keyConfirmed)` refuses the same on its own; with it, the relayer's note starts "[An engineer confirmed the key is safe or replaced]"). Then the one relayer staff tool as the staffer (`who` = their email; `close` with `consumed_elsewhere`), given `seen`: the relayer checks it inside its queue (`version_conflict`), so two simultaneous calls on one view run once. An unknown tool is refused, never mapped to another. `refused`: the relayer's reason (its answer is final; nothing is retried), a coded error's code, or `unknown` when the call failed (whether it acted is in its staff log). Staff only; the admin Worker audits before and after |
| `neonAdminRun` (D872) | `{key: 'cron.last_run'\|'ledger_cron.last_run'\|'ledger.health'}` → `{run: {value, updatedAt} \| null}`: a run's record as `neonWake` stored it; the 5-minute run's catch-up decision at `opsEveryMinutes` 15 (no Neon). `system` or `hana` |
| `neonWake` (D872) | `{startMs, endMs, runs?: [{key: 'cron.last_run'\|'ledger_cron.last_run'\|'ledger.health', value}] ≤ 3}` (`endMs` ≥ `startMs`, at most 15 minutes after; each `value` JSON, 2–4096 characters; `startMs` within an hour of the API's clock, else `bad_request`) → `{noted}`: the admin Worker had the usage ledger open from `startMs` to `endMs` (a cron run, a staff page). With `NEON_PLAN` it is noted as a wake-up (`neon_compute`; `neon_compute_high` at 70% and 90% of the month's estimate) and the runs' records kept (`neon_admin_runs`, a newer one only); without it `{noted: false}` and nothing is written. `system` (the crons) or `hana`. No user data |
| `systemStatus` (D425) | `{}` → `{build, hotDb: {ok, latencyMs}, jwksSync: [{job, atMs, outcome, detail}] \| null, notices: {pending, oldestAt, truncated} \| null, relayerKeys: [{pool, publicKey}] \| null, governance: {ok: true, snapshot} \| {ok: false, code}, evmRelay?}` (`evmRelay`, D843: always sent: `{state: 'absent', chains: []}` without `evm.sponsor`, nothing read; `{state: 'bad_config', chains: []}` when the API refuses the block; `{state: 'timeout', chains: []}` when the reads took longer than 6 s (only this part); else `{state: 'on', chains: [{chainId, readAt, relayerAddress, key: 'ok'\|'missing'\|'wrong', readEndpoint: 'keyed'\|'public'\|'missing', lowBalanceWei, dailyBudgetWei, oneSendWorstWei, budget: {ok: true, spentWei} \| {ok: false, code} (the env's day budget as the handlers count it, its RateLimiter read only), relayer: {ok, started, signerAddress, halted: {reason, since, slot, code} \| null, waiting, awaitingConfirmation, oldestWaitingMs, oldestNotTakenMs, nextSlot, spentTodayWei, unconfirmedRefusals, lastStaffSeq, staffLog (5; an entry's `auto: true` when the relayer restarted itself, D890), autoRestart: {limit, today, recent, pause: {blocked, restartWei, resumeWei, otherSeen, check: {at, blocked, balanceWei, streak} \| null} \| null} (D890; `halted.reason` may be `relayer_has_code`, a leak type, after its review)} \| {ok: false, code}, balance, helper: {address, pinnedCodeHash, codeHash, matches} \| {ok: false, code}}]}`: the relayer object's staff status, `eth_getBalance` of the relayer and `eth_getCode` of the pinned delegate, each failing on its own): the admin's System status page in one call. `build` the deployed `HANA_BUILD` (null unstamped); `hotDb` a timed `SELECT 1`; `jwksSync` the Google-key sync's last run per provider (`issuer_key_sync_runs`, written by every 15-minute cron run); `notices` the guarded changes pending and unannounced (at most 100 counted); `relayerKeys` public keys only; `governance` the `GET /v1/governance` snapshot (its 10 s isolate cache) or why not; `nearRelay` (D784–D786, `apps/api/src/near/relay-status.ts`) `{state: 'off' \| 'bad_config' \| 'no_keys' \| 'bad_keys' \| 'on', offReason: 'none' \| 'no_receivers' \| 'not_testnet' \| null, readAt, account, lowBalanceYocto, dailyBudgetYocto, budgetAlertPct, chain: {ok: true, exists, availableYocto, fullAccessKeys} \| {ok: false, code} \| null, keys: {configured, missing: [publicKey]} \| null, spend: {ok: true, day, spentYocto} \| {ok: false, code} \| null}`: the relay read live (two NEAR reads of `near.relay.account`, `availableYocto` its amount less storage, and one RateLimiter `spent` of the env budget's UTC day under a 2.5 s deadline, past which `spend` is `{ok: false, code: 'rate_limiter_unavailable'}`; nothing read when off or `bad_config`), the API's relay keys compared by public key inside the API (no secret in the answer), amounts in yocto. Each part fails on its own (a D1 failure is `ok: false` / null, never a thrown call). `hana` only, read-only, no user data (`apps/api/src/system-status.ts`) `neon` (D872): `{state: 'off'}` without `NEON_PLAN` (nothing read); `{state: 'error'}` when D1 fails; else `{state: 'on', plan: {computeHoursPerMonth, computeUnits}, readAt, month, row: {firstAt, closedMs, winStart, winEnd, windows, alerted, updatedAt} \| null, runs: {'cron.last_run'?, 'ledger_cron.last_run'?, 'ledger.health'?: {value (the run's JSON), updatedAt}}}` (two D1 reads of `neon_compute` and `neon_admin_runs`). `usageRollup` (D1132): `{okAt, failingSince, lastCode, createdAt}` from `usage_rollup_state` (one D1 read; times and a code only), null when that read fails. |
| `refreshSessionsFloor` (D1077) | `{}` (strict: a value is `400 bad_request`) → `{floor: {floorMs, checkedAt, goodReads, failedReads, providers, sharesEnded, sweepDone}}` (`sweepDone`: `null` when no sweep was due, `false` when one goes on at the next run; `providers` since D1082: one `{host, ok, reason?, status?, step?, blockAgeMs?, retries?}` per endpoint, `NEAR_RPC` first, hosts only): staff's "refresh now" after the owner's `set_sessions_valid_from_ms`, the minute's job run at once ("Cron"). It carries no value: the floor comes from the chain only, and is never lowered. Staff only |
| `listUsers`, `getUser`, `findUsers` (W) | The wallet directory for staff (D315): `listUsers({orgId?, scopeId?, cursor?, limit ≤ 200})`, `getUser({userId})` or `getUser({internalId})`, exactly one (`not_found`), `findUsers({query, provider?})` (a Stellar, EVM, NEAR or Solana address: every user listing it; a User ID `u1_…`; an internal id `hu_…`, any case; a Support ID, any case, with or without `HANA-` and dashes: every user it is the short form of; since D925 a User ID or Support ID also finds the person whose `end_user_apps` row holds it, an app's own; else a sub, which `provider` narrows and forces), at most 50. A `StaffUser` is `{userId, supportId, internalId, scopeId, orgId, createdAt, lastSeenAt, identities: [{provider, sub, identityKey, role, status, effectiveAt, firstSeenAt, observedAt, directoryKey, name}], name, wallets: [{chain, address, keyIndex, firstSeenAt, lastUsedAt, sharedWith}]}`. `status` is read at answer time (a pending member past `effectiveAt` is `active`). `getUser` and `findUsers` (and so `supportLookup`) add `events` (D428, D430): the user's own rows of `user_events` by internal id, `{kind: 'key_exported' \| 'mainnet_signature', appId, chain, network, address, usdMicros, at}`, newest first, up to 20 **of each kind** (one `ROW_NUMBER()` per user and kind, so reported signatures never push an export out; empty before migration 0013); `listUsers` doesn't. The email isn't here: `directoryKey` `{provider, sub}` is the key for D275's `DirectoryRpc` (C8b). `name` (D714) is `{givenName, familyName}` or null: each identity's Hana Home name whatever the user shared, and the user's the root's, else the first identity's that has one |
| `profileNames` (D714) | `{identities: [{provider, sub}] 1..50}` → `{names: [{provider, sub, givenName, familyName}]}`: the Users screen's names for the issuer directory's rows (the issuer doesn't hold names); identities with no name left out. One SELECT of `home_profiles`. `hana` only |
| `appNames` (C8b) | `{appIds: string[1..50]}` → `{apps: [{id, name, orgId, scopeId, environment, deletedAt}]}`: the Users screen's app labels (the issuer's directory names apps by id, and `getApp` needs the org); one SELECT, unknown ids left out, deleted apps included. `hana` only (D391) |
| `supportLookup({query, days?})` (C15) | `hana` only, read only (D394). `query`: a Support ID (any case, `HANA-` and dashes optional), a User ID (`u1_…`) or an internal id (`hu_…`), else `bad_request` (a wallet or a sub goes through `findUsers` first); `days` 1–731, 30 by default → `{query: {kind, …}, since, truncated, matches: [{user: StaffUser, matchedBy: {of: 'scope' \| 'app', appId} \| null, userApps: [{appId, userId, supportId, firstSeenAt, lastSeenAt}], linkAuditRef?, apps: [{appId, name, orgId, environment, persistence, deletedAt}], shares: [{appId, keyIndex, createdAt, idleUntil, absExpiresAt, revokedAt, live}], changes: AppChange[]}]}`: every directory user the query names, by the scope's code or, since D925, an app's own (at most 10 in full, newest first by last seen; `truncated` when more share the code; staff see every match, each saying whose code it is: `matchedBy`, the scope's or that app's, null for an internal id), the apps of a marked scope the person signed in on with each app's IDs (`userApps`, `end_user_apps`, deleted apps until their rows are purged, at most 100 each, cut in the SQL down migration 0031's index; one read for every match: 101 rows for a person on 100 or 120 apps, held to 110), the person's console-audit reference (`linkAuditRef`, D925 after PR 153's review: the network owners' look-ups of them are the `users.link_view` rows with it as target; absent without `IDENTITY_SUB_KEY`), the scope's apps (deleted ones too), the user's `vault_shares` not past `abs_expires_at` (the account root's path at key index 0 and each key index its wallets show; never a share id, key or counter) and the scope's apps' `app_changes` since `since` (at most 50, newest first). No ledger rows: the admin Worker and the CLI read those as `usage_admin` |
| `userShares({appId, path})` (C15) | `hana` only. The `vault_shares` of `sha256(path)` in the app not past `abs_expires_at`, newest first, at most 100 → `{shares: [{createdAt, idleUntil, absExpiresAt, revokedAt}]}`; the path is hashed, never stored or logged |

| `purgeAudit({before, limit ≤ 1000})` (C13) | `system` only. Deletes up to `limit` `app_changes` rows and up to `limit` `guarded_changes` rows older than `min(before, 60 months ago)` (SQLite's `unixepoch('now', '-60 months')`, the trigger's clock) → `{appChanges, guardedChanges}`. Kept whatever their age (D364): a live app's `migration.baseline` and the rows that end its values (`DRIFT_LEDGER_KINDS`, or a `parts` entry of one), while the app has a baseline, so drift detection never reports a value the baseline explains; every `scope.app_user_ids` row (D915: drift reads a scope's mark for as long as the scope exists); open (`pending`, `active`) guarded changes of a live app, and closed ones an origin row still names. Every change of an app deleted 60 months ago goes |
| `deletedApps({before, after?, limit ≤ 1000})` (C13) | `system` only. Apps with `deleted_at ≤ min(before, now − 30 days)`, oldest deletion first, after the cursor `<deleted_at>:<app id>` → `{appIds, next?, more}` (`next`: the cursor after the page's last app; `more`: another page exists). For the ledger's `usage.purge_app_users` |
| `purgeDirectory({before, limit ≤ 1000})` (C13) | `system` only. The wallet directory (0011) of each scope with at least one app deleted at or before `min(before, now − 30 days)` and no app live or deleted since (D363): up to `limit` users with their wallets and identities, and up to `limit` email consents (0014) of apps deleted at or before the cutoff, and up to `limit` name shares (0021, D714) of those apps, in one batch → `{scopes, users, wallets, identities, emailConsents, nameShares, userApps}`. `userApps` (D919, M8): the purged users' `end_user_apps` rows (deleted before them) and up to `limit` `end_user_apps` rows of apps deleted at or before the cutoff. A scope with no app row at all is never purged |
| `purgeUserEvents({before, deletedBefore, limit ≤ 1000})` (D433) | `system` only. `user_events` (0013): up to `limit` rows older than `min(before, 24 months ago)` (SQLite's `unixepoch('now', '-24 months')`), and up to `limit` rows of the scopes `purgeDirectory` empties (an app deleted at or before `min(deletedBefore, now − 30 days)`, none live or deleted since), whatever their age, oldest first, in one batch → `{expired, deadScopes}`. Without 0013 (no table) `{expired: 0, deadScopes: 0}`, not an error |

**A web address an owner added, `OWNER_ORIGIN_ADDS` `instant`** (testnet only; D1247). `ackNotice` sets `active_from`
to now when the change is a member's `origin_add` and its remove link was stored by `startOwnerNotice` first with the
same hash; else (an older admin Worker) the ordinary wait applies. The `change.announced` ledger row says
`waiver: owner_instant`; the change's own `waiver` column stays NULL (its CHECK allows only the two below).

`ConsoleRpc.getApp` answers `ownerAddWaitMs`, how long after its email such an address works (0: at once; null: the delay
isn't configured), and the `origin.add` review's `decoded` carries it as `waitMs`: the portal names only that one.

**Waivers at `ackNotice`.** `loopback`: a member's loopback origin (or `http://localhost:*`) on a test scope in a dev
env on a non-production network. `no_session`: a candidate is a member proposal with an API-verified step-up
(`proposer_sub` set, only by `changeOrigins` / `proposeChange` after the verification above) or one of `createApp`'s
initial origins on a scope row it created. It is granted inside the acking statements while the scope shows no user:
`first_session_at` NULL, no origin of the scope's apps in force except those of the same request, none that a ledger
row records as removed while in force (`origin.removed`, or the `removed` of an `origin.proposed`, D235), and no vault
share, session marker (migration 0009; the legacy `usage` rows until batch C4, D220) or identity count for an app of
the scope.
Anything else gets the full delay. Hana proposals never get `loopback`.

**Compare-and-swap writes (`changes/cas.ts`).** Every write is one D1 batch. Its first statement inserts the write's
`app_changes` row, but only while the predicate holds (the expected version, the key or change as read). A row with
the same `requestId` that already exists also makes it insert, which fails on `request_id UNIQUE` and aborts the
batch: a replay writes nothing. It is `already_applied` when the stored row is the same write (its kind, app and
actor), `conflict` when the request id was used for another write. Every later statement runs only if that row
exists. If the commit inserted nothing, the state moved since the plan read (`version_conflict`, nothing written). The
plan read also answers a replay found before the batch.

**The legacy `apps.publishable_key` (D225).** The API never reads it. The key writes keep it on the app's oldest key
with `revoked_at` NULL, or on a tombstone (`pk_<env>_0revoked…`, never a valid key) when there is none. `deleteApp`
sets the tombstone. A deleted app keeps bit 1, and the CLI refuses `app:resume` on it, so `status` stays
`suspended`. Readers that still use the column and `status` (`apps/email-issuer` until it moves, D206) then never
accept a revoked, rotating or deleted app's key.

**Sign-in methods (`@hana-id/console-core` `sign-in-methods.ts`, D1228).** An app offers `google`, `email` or
`google,email`, never none. One set of rules, shared by `updateSettings`, `turnOff`, `createApp`, the platform's create,
the console's server and the staff CLI; each refusal is `conflict` with its sentence, and nothing is written:
- **Adding Google keeps email**: `email` → `google` is always refused.
- **Google to an email-only app**: refused without `ADD_GOOGLE_TO_EMAIL_ONLY`. `getApp`'s `settings.canAddGoogle` says so
  for an email-only app.
- **Google off** (→ `email`): refused if anything shows that anyone ever signed in on the scope, by any method: its
  `first_session_at`, or for any of its apps, deleted ones too, `first_login_at`, a session marker, a vault share or an
  identity token; or a person of the scope in the directory; or no scope row. Refused for an app with a passkey (0048:
  a passkey only beside Google). Refused unless the scope, read uncached, has our email client and takes no Google: no
  Google client, shared login off, and no waiting change that adds either.
- **Email off** (`google,email` → `google`): refused ("At least one way to sign in must stay on.") when the scope, read
  uncached, has our email client and takes no Google now: no Google client and shared login off. A waiting change that
  would add Google doesn't count. When the chain can't be read, `updateSettings` is `near_unavailable` and the staff CLI
  refuses; `turnOff`, the emergency stop, waits at most 3 s for it and goes on.
- **Apps on one scope**: an app whose scope's other apps offer the same can't change alone (staff change them together:
  `app:settings --login-methods`). Where they already differ, email may be added, never taken from one app while
  another has it, and no app goes email only while another offers Google. An app alone on its scope is unaffected.
- **A new app** offers what the scope's other apps offer (everything, where they differ). The first app of a scope gets
  `email` when the scope has our email client and takes no Google, `google,email` with our email client and Google,
  else `google`. The platform's create reads no chain: with no app left it offers what the deleted ones did.
- The commit repeats what was read (the other apps' methods, and for Google off that still nobody signed in), so a race
  is `version_conflict`.

**`googleRemovalWarning` (D1228).** What an owner must be told before a Google sign-in is taken off a scope's wallet
settings: one of its Google clients removed, or shared login turned off. One value for each, so a page can never show two
warnings. The console's server answers it:

- in the `decoded` of an `owner_action` that removes a Google client or turns shared login off;
- in `GET /api/orgs/:org/scopes/:scope`: `scope.clients[].googleRemovalWarning`, on Google clients only, for removing that
  client; and `scope.sharedLoginRemovalWarning`, for turning shared login off (`null` while it is off).

| Value | True when | Warning |
|---|---|---|
| `"stops_all_sign_in"` | An app loses its Google sign-in and no other app on the scope goes on | "This stops all sign-in, email too." |
| `"locks_out_google_users"` | An app loses its Google sign-in, and another app on the scope goes on | "People who use Google to sign in will be locked out. Turning it back on can take 24 hours." |
| `null` | No app loses it | none |

Only apps that are on count (not suspended or deleted; `scopeSignIn`'s `activeApps`). An app that lists Google loses it when
its pinned client (`google_web_client_id`) goes, whatever else stays; an app without one, when the last Google client goes and
shared login is off. It then doesn't open at all, with email on too (`GET /v1/app`, `409 no_google_client`), so what goes on is an app
with another Google client, or one that offers email alone. When the API doesn't answer, it is `"stops_all_sign_in"`, unless
shared login is turned off beside a Google client of the scope's own, which takes nothing from any app. It never blocks: a
misused client must be stoppable at once.

**Breaker and budget (`changes/guard.ts`, object `console-rpc`).**
- **Budget: two classes that never charge each other (D937).** Every member call first takes its cost
  (`CONSOLE_COSTS`: its plan read, batch and one diagnostic read, 1–8 statements; `ownerAction` 3: its scope-in-org
  read, the scope's apps' sign-in methods, and a cap's event). An **ordinary** call takes it from its org's bucket (`console:bucket:org:<orgId>`, 10/s,
  burst 40) and the global one (`console:bucket`, the spec's 30/s, burst 60), with no reserve; no platform call reads
  or charges either (D938: before, an ordinary platform call needed `console:bucket` at its cost plus 30 and took its
  cost from it). A **kill switch**
  (`setSuspended(true)`, `removeOrigins`, `frameOnlyOrigins`, `turnOff`, `revokeKey`, `removeLabels`,
  `cancelPlatformKey`, an `ownerAction` safety method) takes it from its org's kill bucket
  (`console:kill:org:<orgId>`, 1/s, burst 60: 10 of the largest, 6, at once, 10 a minute after) and the console's
  global kill bucket (`console:kill`, 10/s, burst 300), never from the ordinary buckets; each org's first 5 kill
  switches of a rolling minute (`console:kill:floor:org:<orgId>`) pass whatever the global kill bucket holds, still
  taking what it holds (never below zero). No token is ever given back: a kill switch that changed nothing has paid
  its own org's kill bucket. So no flood of reads, settings writes, kill switches or no-ops by other orgs can refuse an
  org's first 5 kill switches of a minute, and the global kill bucket bites only when more than ten orgs use kill
  switches at their full rate at once. Refused, the call is `rate_limited` (`budget_org`, `budget`, `budget_kill`,
  `budget_kill_global` at the object, with the wait of the longest constraint the call is short of; the RPC answer
  carries no wait).
- **Breaker.** `removeOrigins`, `frameOnlyOrigins`, `rotateKey` and a `googleWebClientId` change (not
  `changeOrigins`' removes, which need an on-chain owner's token) also take a slot in their org's rolling hour (5) and
  the global one (20). With the global 20 full, **each org's first 3 of its rolling hour still pass while the global
  overflow (`console:breaker:overflow`, 60 a rolling hour) has room** (D937), counted there as well as on its org's and
  the global list: at most 80 breaker calls across orgs in any rolling hour. Refused by the global count, the object's
  wait is the sooner of the global list's slide below 20 and the later of the org's floor's and the overflow's
  slides; a retry then is admitted. An admission on the overflow answers `overflow: true`, and its settlement gives the
  slot back on all three lists. A call that changed nothing gets its slot back: `not_found`,
  `conflict`, `version_conflict`, `already_applied`, `bad_request`, a no-op, or (D937, after PR 164's review) any
  refusal before its batch was sent (`policy_invalid`, `near_unavailable`, …); a batch sent with an unknown outcome
  (`internal`) keeps its slot. Not a suspension (D937) or a
  publishable key's revocation (D935). Rotation is counted: it stops nothing for the 24 h grace (`revokeKey` is the
  immediate stop) but can't be undone.
- **An app's suspension (D937).** `setSuspended(true)` is a kill switch outside the breaker: its org's own window on
  `console-stops:<orgId>` (`CONSOLE_SUSPENSIONS`: 20 a clock hour), taken just before the batch, so a suspension that
  changes nothing (already suspended, `not_found`) never counts and a take-over of the platform's suspension does;
  given back if the batch then fails with no ledger row of its request id. Past it: `rate_limited` ("Your
  organisation has suspended many apps this hour …"), writing nothing, logged `suspensions_full`. A limiter error
  refuses the call (`internal`). `setSuspended(false)` (a resume; the console asks for a fresh sign-in first) is an
  ordinary call, neither counted nor in the breaker. Staff's `AdminRpc.setSuspended` is uncounted.
- **A publishable key's revocation (D935).** `revokeKey` is a kill switch outside the breaker (the Tech Lead's
  decision: stopping a publishable key is never blockable by the shared breaker): instead, its org's own window on the
  pinned object `console-stops:<orgId>` (`CONSOLE_KEY_REVOKES`: 20 a clock hour), taken just before the batch, so a
  revocation that changes nothing (`not_found`, `conflict`: already revoked) never counts; given back if the batch
  then fails with no ledger row of its request id. Past it: `rate_limited` ("Your organisation has revoked many
  publishable keys this hour …"), writing nothing, logged `key_revokes_full`. A limiter error refuses the call
  (`internal`, fail closed as the breaker did). Only the org's own members count towards it; staff's
  `AdminRpc.revokeKey` is uncounted.
- **Refusals.** Over any limit, the call is `rate_limited` and writes nothing. The first breaker refusal of a limit
  in a clock hour writes a `breaker` security event; the object remembers it, so later refusals write nothing.
- **Emailed-link cancels** never touch the members' budget. Each takes a slot from a per-client-IP limiter (object
  `cancel-link:<v4 address | v6 /64>`, 5 a minute and 50 a day), then one token of the link-read budget (one D1 read
  each: 50/s, burst 100). Both are taken before the token is read, and nothing limits the cancel after that: one
  whose token verifies on a pending change always runs. A token that isn't canonical b64url is `forbidden`, like a
  wrong one.
- **Statement cap.** A call is held to two reads and one batch of at most eight statements (`changes/db.ts`; going
  over is a bug, answered `internal`).

### `AdminRpc.linkStats` (build plan batch 9, D445)

Staff or a `system` actor (the 15-minute cron) only. `{actor, requestId, clientIp, days?: 1..31 (14), appId?}` → `{rows: LinkStatsRow[]}`,
newest first, at most 2000: `{appId, day, appName, orgId, environment, proposed, linked, activated, cancelled, unlinked, auto, explicit}`
from `link_usage` (migration 0015), per app and UTC day. Counts only. Written by `countLinkUsage` after the response of every relayed
session-pool call, from the NEP-297 lines of receipts the signer executed.

### `IssuerRpc` (entrypoint, no route; the email issuer only; D434)

`IssuerRpc` (`src/rpc/issuer.ts`, readers in `src/issuer-apps.ts`) is a third `WorkerEntrypoint` of the API Worker,
bound only by the email issuer (service binding `API`, `apps/email-issuer/scripts/gen-wrangler.ts`). It replaced the
issuer's read-write `APP_DB` binding of this D1 (D251, readiness row 7.1d): the issuer binds no API D1. It has no
actor, budget or breaker (the issuer's own per-IP and per-app limits run first, as they did over `APP_DB`), and only
four methods, each one strict object in (`@hana-id/console-core` `issuer-apps.ts`) and one or two SELECTs:

| Method | Input | Answer |
|---|---|---|
| `appByKey` | `{pk}` (`pk_test_` / `pk_live_` + base58) | `{ok: true, app: IssuerApp \| null}`: by the gate's model (an `app_keys` row not revoked or in its rotation grace on the API's clock, an undeleted app); `null` for an unknown, revoked or deleted app's key |
| `appById` | `{appId}` (`[A-Za-z0-9_-]{1,96}`) | `{ok: true, app: IssuerApp \| null}`: an undeleted app |
| `scopeHasEmailApp` | `{scopeId}` (`[a-z0-9]{1,64}`) | `{ok: true, hasEmailApp}`: an active, undeleted app of the scope with email on (at most 50 apps read) |
| `isGoogleClient` | `{clientId}` (`[!-~]{1,255}`) | `{ok: true, known}`: an undeleted app set it as its own Google client (`apps.google_web_client_id`, a suspended app's too); which app is never said |

`IssuerApp` is `{id, name, scopeId, active, emailOn, perMinute, perDay, googleWebClientId, signupBackupOn, oneWallet?}`: `active`
needs no suspension bit, the legacy `status` active and (by key) the key's prefix naming the scope's environment;
`emailOn` needs `login_methods` to list `email` (false for every app before migration 0010); `signupBackupOn` (D1034)
needs the API's `PASSKEYS` to be exactly `"on"` and `login_methods` to list `passkey` (where `POST /v1/login` would
take a passkey sign-up). The issuer reads a missing `signupBackupOn` (an API from before it) as false, and any value
but a boolean as a malformed answer (`503 api_unavailable`). `oneWallet` (D1231) is `{on, complete}`: the check before a new
wallet decides, and every wallet of the scope is known to it; absent before migration 0062. A bad input is
`{ok: false, code: "bad_request"}`, a D1 error `{ok: false, code: "internal"}`; only those are logged (`event: "rpc"`,
`method: "issuer.<name>"`, never the key, app or scope). The issuer fails the request closed on any non-`ok` answer
(`503 api_unavailable`, below).

AddClient of the provider `email` takes the issuer's JWS JSON client proof (`aud` `email:<scope>`, `sub` `hana-client-proof`, the client-proof nonce), checked against `EMAIL_PUBLIC_KEYS` and the on-chain signer policy (D447); `remove_client` of the email client works like a Google client's.

## Relayer pools and gas (`src/relayer-config.ts`, `src/gas.ts`)

| Pool | Secret | Durable Object names | Methods | Used by |
|---|---|---|---|---|
| session | `RELAYER_KEYS` | `relayer-key-<i>` | `create_session`, `create_session_and_derive`, `derive_key`, `revoke_session`, `link_identity`, `cancel_link`, `unlink_identity` (L) | `/v1/sessions`, `/v1/login`, `/v1/derive`, `/v1/sessions/revoke`, `/v1/link*`, `/v1/home/link/cancel` (`cancel_link` only, D902) |
| owner | `OWNER_RELAYER_KEYS` | `owner-relayer-key-<i>` | `propose_change`, `cancel_change`, `remove_client`, `disable_shared_login`, `execute_change` | `/v1/owner-actions` |
| near (N, not a pool) | `NEAR_RELAY_KEYS` | `near-relay-key-<i>` | none: a `Delegate` action (a user's checked signed delegate) or the activation `Transfer`, to a user's implicit account | `/v1/near/relay`, `/v1/near/activate` |

The `near` keys are full-access keys of a separate account, `near.relay.account` (a function-call key can't sign a
`Delegate` action, D734), in the same `RelayerKey` class (an object serves one role for its whole life; its stored nonce
reservation names the account and the key). A key in both `NEAR_RELAY_KEYS` and a pool turns the NEAR relay off.

Keys are function-call keys on `RELAYER_ACCOUNT`, receiver `SIGNER_ACCOUNT`, no deposit. A key of the pool is picked
round-robin (random start per isolate), except for a session-signed request (`/v1/derive`, `/v1/sessions/revoke`,
`/v1/login`, `/v1/sessions`): that goes through the key selected by an HMAC of its session key under the pool's secret
(`claimKeyIndex`), so a client can't choose it, and every copy of a request reaches one object, which relays one of them
(D455; a copy gets the endpoint's own `409 counter_used` or `409 session_exists`, with no transaction). If a claimed
relay did not execute on that key (`near_rejected`, `near_unavailable`, `relayer_busy`, or `relayer_unavailable` with
no `nearTx`), `relay()` tries it once more on the next key with the same claim (log `relay_failover`), so a bad key no
longer strands the sessions pinned to it; a one-key pool has no next key. A session's own requests stay on its key, at
most the contract's `MAX_USES` per session. The lists hold only what an endpoint relays (D456). The allowlist is enforced in `relay()` and again in the object (`400
method_not_allowed` otherwise). The session list is allowlist state 1 of `docs/batch-b-spec.md` ("Relayer
allowlists") plus the three link methods (email login batch 6; on chain the keys are deleted and re-added,
`docs/operations.md` "Email login on sandbox-dev").

Gas attached (Tgas; `GAS_<METHOD>_TGAS` var overrides with an integer 1..300, invalid values logged and ignored):
`create_session` 100, `create_session_and_derive` 150 (250 with a `link_jwt`, override
`GAS_CREATE_SESSION_AND_DERIVE_LINKED_TGAS`), `derive_key` 60, `revoke_session` 20,
`link_identity` 250, `cancel_link` and `unlink_identity` 150 (the session and link values cover 4096-bit issuer keys,
D155), plus 70 per token signature beyond what the default covers (a 2-of-2 email token: one per token at the
default; D250), owner methods 50; every value capped at 300. The cron's calls use 30 Tgas with `KEYS_UPDATER_KEY` (on
`SIGNER_ACCOUNT`, not a pool).

**Updater key (G).** `KEYS_UPDATER_KEY` signs only `UPDATER_METHODS` = `set_issuer_key`,
`propose_issuer_key_removal`, `execute_issuer_key_change` (`relayer-config.ts`, the contract's list; the key itself is
a function-call key the contract installed with exactly these, `add_updater_key`). Never `remove_issuer_key`
(owner-only since G). `GOVERNANCE_METHODS` lists every owner, watchdog and governance method; the tests prove that
neither pool nor `/v1/owner-actions` relays any of them or any updater method.

Transactions are answered at `EXECUTED_OPTIMISTIC` (not finality); `tx` is polled every 400 ms for up to 60 s.

## Durable Objects

All SQLite-backed (wrangler migrations `v1`: `RelayerKey`, `RateLimiter`; `v2`: `LoginRelay`).

**Names and placement (`src/placement.ts`).** With manifest `cloudflare.durableObjectLocation` set (var
`DO_LOCATION_HINT`, one of `wnam enam sam weur eeur apac oc afr me`), shared objects get the suffix `@<hint>` and are
created there: `relayer-key-0@apac`, `owner-relayer-key-0@apac`, `app:<appId>@apac`, `owner-actions:global@apac`,
`owner-actions:scope:<scopeId>@apac`, `owner-actions:execute:<scopeId>@apac`, `owner-actions:owner:<hash>@apac`,
`owner-actions:cancel:<scopeId>@apac`, `owner-actions:cancel-global@apac`, `owner-actions:tokens@apac`,
`identity:global@apac`, `identity:scope:<scopeId>@apac`, `console-rpc@apac` (C5: every ConsoleRpc call's breaker and budget, D937's kill buckets, and the global link bucket), `console-stops:<orgId>@apac` (D935, D937: an org's console key revocations and suspensions a clock hour), `identity-proof:<hex sessionPk>@apac` (one per session key:
its proofs' single-use markers, deleted by the object's alarm once expired). Unset or unknown hint: no suffix, Cloudflare places them. Changing
the hint creates new objects (fresh limiter counters; new relayer objects read their nonce from chain once). Never
suffixed: per-IP limiters `ip:v4:<addr>` / `ip:v6:<prefix>::/64` and `cancel-link:v4:…` / `cancel-link:v6:…` (C5) (created near the client) and `LoginRelay` objects
(named by `relayId`).

| Class | State (KV keys) | Notes |
|---|---|---|
| `RelayerKey` | `publicKey`, `nonce` (reservation R), `block` `{hash, at}` | One per pool key; refuses a second pool or index |
| `RateLimiter` | `<window>@<windowStart>` → count; `mark:<sha256>` → until ms; on `console-rpc` (C5) `console:bucket`, `console:bucket:org:<orgId>`, `console:link-read`, `console:kill`, `console:kill:org:<orgId>` (D937) → `{tokens, at}`, `console:kill:floor:org:<orgId>` → kill-switch times of the last minute, `console:breaker:org:<orgId>`, `console:breaker:global` and `console:breaker:overflow` (D937) → call times of the last hour, `console:reserve:org:<orgId>` (before D937; no longer written or read), `console:noticed:*` → the hour of the last breaker event; on `console-link:<member id>` and `console-link-org:<org>` (D925) the linking view's fixed windows `hour@…`, `day@…`, `alert-hour@…` / `day@…`, `alert-day@…`, `alert-week@…` | A window marked `soft` (D925) never refuses and still counts; `hit` names it in `soft` on every hit past its max until `markAlerted` notes its alert was written (`alerted:<name>@<windowStart>`, deleted two windows on). Windows pruned by the next `hit` of the same limit, which lists only that limit's keys; markers deleted by the object's alarm once they end (D475), refused only while live |
| `LoginRelay` | `slot`: `full` / `consumed` / `expired` | Alarm at write + 120 s, then + 120 s |

**Nonce reservation (`relayer-key.ts`).** A promise-chain mutex covers only *nonce → sign → reserve → start
`send_tx`*; outcomes are awaited outside it, so many txs per key are in flight. Storage holds R ("no tx of this key
was ever sent with a nonce above R"). A nonce n > R first writes R' = n + 99 and waits for `storage.sync()`, so one
relay in 100 waits for a confirmed write. Cold start (instances are evicted after ~10 s idle): with an R stored for
this key's public key, start at R with no chain read (skips up to 99 nonces) and reuse the stored block hash if under
60 min old (`BLOCK_HASH_MAX_AGE_MS`, D984; 5 min before it, D21; the age counts from the block header's own
timestamp, not from the read); without one (new or replaced key), read the
access-key nonce and a final block. The block is always a final one; a transaction stays valid for
`transaction_validity_period` = 86,400 blocks past it (testnet and mainnet, protocol config read 2026-12-08), about 14 h
at ~0.58 s a block, so 60 min uses about 7% of it. `InvalidNonce` → re-read `max(local, chain, ak_nonce)` and retry
once; `Expired` or `InvalidChain` (a block too old or unknown to the node, or a node whose head is behind the block or
that is on another fork; nothing ran) →
refresh the block and retry once; a tx superseded twice
2 s apart while unknown → `dropped`, resent once with a fresh nonce.

## Chain views and caches (per isolate, `src/views.ts`)

| View | Cache |
|---|---|
| `get_session` | 10 s; misses not cached; a refusal from cache is re-read fresh |
| `session_key_in_use` | "in use" from a cached unexpired session; "not in use" always fresh |
| `scope_for_client` | 60 s, a miss 10 s; dropped for the scope after an owner action relayed here |
| `get_scope` | 10 s; dropped after an owner action. Read uncached by the owner-action precheck (its `action_nonce`) and by the RPC's owner and client checks |
| `get_scope` for `GET /v1/home/apps` (H2) | At most about 70 s (60 s here on top of the 10 s `get_scope` view, D500), "no such scope" 10 s; dropped after an owner action. Display only |
| `get_config` | 60 s; 10 s while it says `paused` (G); concurrent misses share one read. Read fresh (and the cache refreshed) by the guarded-change step-up check (its `console_audiences`) |
| `get_issuer` (G) | 60 s per provider; a kid not in the set re-reads it at most every 10 s; concurrent misses share one read |
| `get_self_issued` (L, `src/link-views.ts`) | 60 s per provider; a token kid it doesn't list re-reads it at most every 10 s; concurrent misses share one read |
| `get_identity`, `get_account` (L) | never cached (each link precheck reads them fresh) |
| `GET /v1/governance` snapshot (G) | 10 s, `governance-status.ts` |
| Google JWKS | `max-age` clamped to 5 min..6 h; unknown kid refetches at most once a minute; 10 s back-off after a failure; a stale set serves its kids up to 6 h past expiry. Each successful fetch is recorded in `issuer_key_observations` after the response |

## Platform keys (`src/platform/`, migration 0028; D918) · P2

A **platform key** is a network's backend's request-signing key (ECDSA P-256, ES256; `docs/partner-platform-spec.md`
A3): its public half registered for one org, one env and one or two of the org's **test** scopes. Only the public key
is ever sent or stored (65 bytes, uncompressed, with its RFC 7638 thumbprint, the "fingerprint" the screens and emails
show). A key in force authenticates a network's requests to the platform API (D927, "Platform API" below: piece P3,
the key's own credential and self-revoke only; the app operations are piece P4's). Address impact: none.

**Life.** Registered by an on-chain owner of each scope (`pending`) or by staff (`awaiting_acceptance`: unusable until an
owner of each scope accepts it, which counts as its confirmation, or a second staff member approves it, never the
registrant: another Access subject and another email); announced by the admin Worker's notice to the security alias,
every security contact and every owner; in force at the **unconfirmed date** = the announcement + the greater of
`APP_CHANGE_DELAY_MS`, the **platform minimum** (24 h; `local*` envs on testnet only keep their own delay,
`guarded/config.ts` `platformMinDelayMs`) and the key's stored `min_delay_ms`, unless an owner **confirms** it sooner;
an accepted staff key is in force at its announcement. It expires 365 days after it came into force. At most 2 per org
in force, waiting or awaiting acceptance (`key_limit`). A cancelled, revoked or expired key never comes back.

**Refusals shared by registration, acceptance, approval and confirmation:** the org's security contacts changed less
than 7 days ago (`conflict`, the latest `org.security_contacts` row), the org frozen (`forbidden`, the mirror
`platform_orgs.frozen`). Registration also: no security contact (`no_security_contact`), a scope not of the org
(`not_found`) or live (`env_mismatch`), a public key already registered anywhere (`conflict`), a label that isn't one
display-safe line of 1–40 characters or names Journear or looks like a web address, and key text that isn't a P-256
public key (a PEM `PUBLIC KEY` block or a JWK `kty: "EC"`, `crv: "P-256"`; a private key is refused with words that say
so, never echoed; `bad_request`).

**Four eyes** (D914, D917): `four_eyes` is written once at registration from `NETWORK = 'mainnet'`. With it, a
confirmation never names the registrant's console user, Google `sub` or email (lower case, dots and a `+tag` removed
from the local part: console-core `personEmailKey`): refused `forbidden` by the API, and by the table's CHECK for any
writer. The console also requires the confirmer to have been an owner since before the registration.

**The step-ups** (the console's `POST /api/orgs/:org/actions` kinds `platform.key_add`, `platform.key_accept`,
`platform.key_confirm`; console migration 0005): d = sha256(domain ‖ borsh(signer) ‖ borsh(env) ‖ borsh(org_id) ‖
borsh(key_id, "" for a registration) ‖ borsh(thumbprint) ‖ borsh(sorted scopes) ‖ borsh(label)), the domains
`hana-id/console-key-add/v1`, `…-accept/v1`, `…-confirm/v1` (console-core `platformKeyDigest`, vectors from
`scripts/gen-vectors.mjs`). The API verifies the token itself (`verifyStepUpToken`), then `confirmStepUpScopes`: the
nonce, the `sub` an on-chain owner of **each** scope (each read uncached), then one reservation.

**What a revocation, an expiry, a switch-off and a freeze cancel, in the same batch:** every waiting `origin_add`
proposed by the platform (`proposed_by_kind = 'platform'`) with that key (for the switch-off and the freeze: any key)
on the org's apps: one `change.cancelled` row (app NULL, request id `<request id>:cancelled`, detail `{reason:
key_revoked | key_expired | platform_off | org_frozen, keyId, by, changes: [{changeId, appId, origin}]}`), each app's
`origins_version` bumped, the origin rows removed, the changes cancelled. An origin in force stays. The switch-off and
the freeze also cancel the org's waiting keys.

| Method | Who | Input → answer | Notes |
|---|---|---|---|
| `ConsoleRpc.listPlatformKeys` | member | `{orgId}` → `{keys: PlatformKeyView[], platform}` | 50 newest. Partner view: staff as `hana`, no staff email |
| `ConsoleRpc.getPlatformKey` / `AdminRpc.getPlatformKey` | member / staff | `{orgId, keyId}` → `{key}` | `not_found` for another org's |
| `ConsoleRpc.proposePlatformKey` | member | `{orgId, scopeIds: [1..2], label, publicKey, stepUpJwt}` → `{key}` | Cost 4 |
| `ConsoleRpc.acceptPlatformKey` | member | `{orgId, keyId, stepUpJwt}` → `{key}` | A staff key; writes the acceptance and `confirmed_kind = 'acceptance'` |
| `ConsoleRpc.confirmPlatformKey` | member only | `{orgId, keyId, stepUpJwt}` → `{key}` | Only a `pending`, announced, unconfirmed key before its date; in force at once; the commit predicate repeats every rule, so a cancel or revocation that lands first wins (`version_conflict`) |
| `ConsoleRpc.cancelPlatformKey` / `AdminRpc.cancelPlatformKey` | owner (kill switch) / staff | `{orgId, keyId}` → `{key}` | A waiting key only (`not_pending` otherwise) |
| `ConsoleRpc.revokePlatformKey` | owner | `{orgId, keyId, reason?}` → `{key}` | Immediate, any state, frozen orgs too; cost 8. Never the shared budget or breaker, and goes ahead if its limiter errors (`revoke_limiter_failed`, error level): its own limits (`platform/revoke-guard.ts`: per member 20/min and 100/h, per org 40/min and 200/h, before any database work; a no-op repeat answered from the key's 15-minute marker without the database; 300 no-ops a minute across orgs, then a no-op is `rate_limited`; a burst of stops logged as `platform_key_revoke_burst`) |
| `AdminRpc.revokePlatformKey` | staff | `{orgId, keyId, reason}` → `{key}` | As above |
| `ConsoleRpc.cancelPlatformKeyByLink` / `revokePlatformKeyByLink` | `link` | `{keyId, token}` → `{key: {id, label, state}}` | The announcement's cancel link (while waiting); the confirmation notice's stop link (7 days, single use) |
| `AdminRpc.registerPlatformKey` | staff | `{orgId, scopeIds, label, publicKey, reason (≥ 20)}` → `{key}` | `awaiting_acceptance` |
| `AdminRpc.approvePlatformKey` | staff | `{orgId, keyId, reason (≥ 20)}` → `{key}` | Never the registrant (Access subject or email) |
| `AdminRpc.setPlatformOrg` | staff | `{orgId, enabled, reason, reviewedKeys?}` → `{changed, platform}` | Off: at once, cancels as above. On: `reviewedKeys` must name every key in force, waiting or awaiting acceptance (checked again at the commit); refused while frozen; refused (`conflict`) when 20 organisations (`MAX_PLATFORM_ORGS`, D935) already have it on, in the plan read and in the commit predicate |
| `AdminRpc.setPlatformOrgFrozen` | staff, `system` | `{orgId, frozen, expectedVersion?}` → `{changed}` | The mirror of a console freeze; a freeze always writes `frozen_at` and cancels as above. An unfreeze (the caller has just read the console's org as active) is `conflict` while `frozen_at` is less than 10 minutes old (console-core `mirrorUnfreeze`, `PLATFORM_UNFREEZE_GRACE_MS`), in the plan read and the commit predicate; `expectedVersion` makes it a compare-and-swap (`version_conflict`) |
| `AdminRpc.platformOrgs` | staff, `system` | `{limit ≤ 500, cursor?}` → `{orgs: [{orgId, enabled, frozen, version}], next?}` | The switch rows in id order |
| `AdminRpc.platformKeyNotices` | staff, `system` | `{limit}` → `{notices: PlatformKeyNotice[]}` | Kinds `announce` (with `inForceAtOnce`, `waitMs`), `confirmed`, `ended` (revoked or expired after its announcement: `cancelledOrigins`, the org's `waitingKeys`), `expiring` (`stage` 30 or 7). A waiting key is left out within 7 days of a security-contact change; a key whose send failed waits 5 minutes per failure (at most an hour) and comes after every other (`failures`) |
| `AdminRpc.ackPlatformKeyNotice` | `system` only | `{keyId, cancelTokenHash, revokeTokenHash?}` → `{key}` | Starts the wait; an accepted staff key goes in force with its stop link's hash (required then). `conflict` within 7 days of a security-contact change. Resets the failure count |
| `AdminRpc.notePlatformKeyNoticeFailure` | `system` only | `{keyId}` → `{failures}` | A failed send of the key's notice: counted, and the key held back as above |
| `AdminRpc.ackPlatformKeyConfirmNotice` / `ackPlatformKeyEndNotice` / `ackPlatformKeyExpiryNotice` | `system` only | `{keyId, revokeTokenHash}` / `{keyId}` / `{keyId, stage}` → `{}` | No ledger row (the key's state doesn't change) |

The link tokens: HMAC-SHA256(`CANCEL_LINK_KEY`, `hana-id/platform-key-cancel/v1` ‖ borsh(id)) and
`…/platform-key-revoke/v1`; the API stores only their sha256. The ledger's org-level kinds: `platform.key_proposed`,
`…_accepted`, `…_announced`, `…_confirmed`, `…_cancelled`, `…_active`, `…_revoked`, `…_expired`, `platform.org_switch`,
`platform.org_frozen` (titles in console-core `ACTION_TITLES`).

**The hourly job** (`src/platform/cron.ts`, in the API's hourly run): records each key whose date passed (`active`,
`platform.key_active`, request id `cron:platform:active:<id>`); expires a key a year after it came into force
(`expired`, `platform.key_expired`, and the cancels above with the `system` actor); lapses a key not accepted, or not
announced, within 7 days of its registration or of the end of its hold after a security-contact change (the change + 7 days), and at the latest 28 days after its registration (`cancelled`, reason `not_accepted` / `not_announced`). 100 of each a run. A held key's view carries `heldUntil`.
Nothing before migration 0028.

## Platform API (`src/platform/request.ts`, `routes.ts`, migration 0032; D927) · P3

`{API}/v1/platform/…`: a **network's backend** calling with its platform key (above; `docs/partner-platform-spec.md`
A3, A5, A8). Service to service only: never for a browser (no CORS header on any answer; a request with an `Origin`
header is refused). Piece P3 builds the request's authentication and admission and the two routes about the key itself;
the app operations (create, list, read, origins, suspend, publishable keys) are piece P4's ("Platform app operations",
below). Address impact: none.

**Routes (P3).**

| Route | Body | Answer | Notes |
|---|---|---|---|
| `GET /v1/platform/credential` | none | `200 {keyId, label, orgId, scopes, thumbprint, activeFrom, expiresAt, limits: {requestsPerMinute, requestsPerDay, maxApps, appCreationsPerDay, originProposalsPerDay}, requestId}` | The key's own state. Cost 4 |
| `POST /v1/platform/credential/revoke` | `{reason?}` (one line, ≤ 200 characters; `{}` for none) | `200 {revokedAt, requestId}` | The key stops at once and every web address it proposed that still waits is cancelled in the same batch (D918's revocation with the `platform` actor: `platform.key_revoked` and `change.cancelled`, actor id the key's). Allowed while the org's switch is off and while the org is frozen (L5). **A valid revoke** (its body as above) skips check 8's other limits and the nonce cap, since it can succeed once per key; it is held only to its own window, 10 a minute per key (while a revocation can't land, a D1 error, they can't pile up), and if it doesn't stop the key (a concurrent revoke landed first, an error) it is charged to the key's windows afterwards. **An invalid one** (a body that isn't a JSON object, or has anything but a valid `reason`) is an ordinary call: check 8 holds it (`429` past the key's 60 a minute) and, if admitted, it answers `400` and is recorded. `Idempotency-Key` optional; with one, the ledger request id is `pf_` + base64url(sha256(org id ‖ 0x00 ‖ key id ‖ 0x00 ‖ Idempotency-Key))[0..32] (after PR 156's review, F4: the key id is in it, so one Idempotency-Key can stop each of the org's keys; P4's app writes keep A9's org-wide id, where a retry from the org's other key is `conflict`). **A `401` after you sent a revoke means the key is stopped** (an earlier attempt landed, or someone else stopped it): check the key in the partner portal. Cost 11 |

No route registers, accepts, confirms or brings back a key, confirms a web address, or reaches `ConsoleRpc` or
`AdminRpc`; every path under `/v1/platform` that isn't one of these two, P4's nine or the usage report's two (below)
is `404 not_found`, and so
is a path parameter of the wrong form (`apps/api/test/platform-request.test.ts`, "what an authenticated platform request
can reach").

**The request.** `GET` or `POST` only. Headers, each value matched in full:

| Header | Value | Exact form |
|---|---|---|
| `Journear-Key-Id` | the key's id | `^pkc_[1-9A-HJ-NP-Za-km-z]{12,17}$` |
| `Journear-Timestamp` | the sender's clock, unix milliseconds | `^[1-9][0-9]{12}$`, within ±60 s of ours |
| `Journear-Nonce` | 16 fresh random bytes, base64url, no padding; never reused | `^[A-Za-z0-9_-]{21}[AQgw]$` |
| `Journear-Signature` | 64 bytes `r ‖ s` (IEEE P1363, each 32 bytes big-endian, left-padded), base64url, no padding | `^[A-Za-z0-9_-]{85}[AQgw]$` |
| `Idempotency-Key` | a write's operation key, resent unchanged on its retries; never on a `GET` | `^[A-Za-z0-9_-]{8,64}$` |
| `content-type` | a `POST`: `application/json` or `application/json; charset=utf-8` (no case) | a `GET` sends none |

A `POST` has a body of at most 16 KiB of UTF-8 JSON, an object (`{}` when there is nothing to say), and no
`content-encoding`; a `GET` has no body, content type or encoding. All headers together at most 16 KiB. The path is
`^/v1/platform(/[A-Za-z0-9_-]+)+$` (no empty, `.` or `..` segment, no percent-encoding, no trailing slash) and a `GET`'s
query, when present, `^\?[a-z][A-Za-z]{0,31}=[A-Za-z0-9_-]{1,128}(&[a-z][A-Za-z]{0,31}=[A-Za-z0-9_-]{1,128}){0,3}$`;
a `POST` takes none. The API parses the URL once (the runtime's `new URL`: dot segments never reach the Worker, so a
client must not send them) and builds the message from that one parse.

**The signed message** is these ten lines joined by `\n` (0x0A), UTF-8, no trailing newline:

```
journear-platform-v1
<ENV_NAME>                 the env's name (sandbox-dev's is "sandbox-dev"; ask Journear for each env's)
<SIGNER_ACCOUNT>           the env's contract account (with ENV_NAME, a request for one env never verifies in another)
<METHOD>                   GET or POST
<path><query>              exactly as sent, e.g. /v1/platform/credential or /v1/platform/apps?scopeId=s1
<Journear-Key-Id>
<Journear-Timestamp>
<Journear-Nonce>
<Idempotency-Key>          or an empty line
<sha256 of the exact body bytes, lowercase hex>   (e3b0c442…b855 for a GET's empty body)
```

**The signature** is plain ES256 over those bytes: ECDSA P-256 with SHA-256, the signer hashing the message once
(WebCrypto `sign({name: 'ECDSA', hash: 'SHA-256'}, key, message)`; a KMS that signs a digest is given
sha256(message)). Both S values verify (the nonce, not the signature's form, stops a replay). A KMS's DER answer
(`SEQUENCE {INTEGER r, INTEGER s}`) must be converted (each integer's leading 0x00 dropped, left-padded to 32 bytes:
console-core `derToRawSignature`); sent as it is, it fails the header's form and is `401`. The reference signer is
console-core `signPlatformRequest` (`packages/console-core/src/platform-request.ts`); the vectors are
`packages/console-core/test/platform-request-vectors.json` (a key, a GET, a GET with a query, a POST with a body, a POST
with an `Idempotency-Key`, a high-S signature that verifies, a DER one refused, two signed for another env), written by
`packages/console-core/scripts/gen-platform-request-vectors.mjs`, an independent implementation (node:crypto and its own
ECDSA in BigInt). One key per env: each env has its own D1, so a key is registered in one env only; use a different key
pair in each env.

**The checks, in order, failing closed** (each answers before the next is looked at):

| # | Check | Refusal |
|---|---|---|
| 0 | Per IP, **every request** (D943): the flood brake, the Rate Limiting binding `PLATFORM_IP_LIMIT` (100 per 10 s, key `<env>:platform-ip:<subject>`, the subject as in check 1), asked first, before the body is read, any D1 read, any Durable Object or any signature work, from the address alone, so its answer is the same bytes whatever the request names (key id known or not, signature valid or not, route or not). `POST /v1/platform/credential/revoke` past it asks its own allowance, `PLATFORM_REVOKE_IP_LIMIT` (20 per 10 s, key `<env>:platform-revoke-ip:<subject>`). A missing or malformed `cf-connecting-ip` (an `other:*` subject) counts in one shared `other` window. Counted per Cloudflare location, approximately (below). A binding missing or failing: `503 rate_limiter_unavailable` (`flood_brake_failed`, error level), except on the self-revoke's path, which still asks its allowance (20 per 10 s stays its bound) and, if that fails too, goes on to check 1 | `429 rate_limited` (`limit: "platform:ip:requests"`, `retryAfterS: 10`, `retry-after: 10`) |
| 1 | Per IP (`cf-connecting-ip`; IPv4 by address, IPv6 by /48), requests **not admitted**: a hit on `platform:ip:<subject>` (30 a minute, not pinned), given back once the request is admitted (after 8). When that window is full: a `Journear-Key-Id` **not on the isolate's list** of keys announced here and not stopped (read from D1 at most every 30 s), or none well formed, gets the one `401` at once (the same bytes; no body read, no D1 read, no verification); a listed id goes on under **that key's own overflow window for this IP subject** (`platform:keyfail:<keyId>:<subject>`, pinned, 20 a minute, given back on admission), so a valid key behind an IP others fail from is admitted (M2) and one address can't spend another's. Past that too, a **self-revoke's signature is checked against the listed key's point** (CPU only, no D1 read) before any refusal: a valid one goes on to check 5, a failed one is counted (60 a minute per key and IP subject, past which further self-revokes from that subject are refused unchecked) | `429 rate_limited` (`limit: "platform:ip"`) |
| 2 | No `Origin` header | `403 browser_refused` (no CORS header) |
| 3 | The method; the path and query; a known route and its method; the headers' size; the body rules; the `Idempotency-Key`'s form; the four `Journear-*` headers | `405 method_not_allowed` (`allow`), `400 bad_request`, `404 not_found`, `401 unauthenticated` (a missing or malformed `Journear-*` header) |
| 4 | The timestamp within ±60 000 ms of the API's clock | `400 stale_request {serverTimeMs}` (only the time) |
| 5 | The body read (all of it within 5 s, `PLATFORM_REQUEST_LIMITS.bodyDeadlineMs`, D935 H1) and hashed; the clock read again and check 4 again at that time; the key id on the announced list (else no D1 read), then the key in force **in this env** (announced, its date passed, not expired, not revoked: `KEY_IN_FORCE`), its stored point importing, the signature verified with its public key; every later check and record uses the time read after the body | a slower body `400 bad_request` (the same for every key id), a timestamp now past ±60 s `400 stale_request`; else `401 unauthenticated`, whatever the reason |
| 6 | The org's platform switch on (`platform_orgs.enabled`; no row: off), then the org not frozen (the API's mirror `platform_orgs.frozen`, D918). The self-revoke passes both | `403 platform_off`; `403 forbidden` |
| 7 | For the self-revoke, its body checked first. The nonce, reserved until timestamp + 120 s on `platform-nonce:<keyId>` (pinned: its name ends `@<DO_LOCATION_HINT>`); at most 300 fresh nonces a minute per key, a valid self-revoke outside that cap; refused instead when the nonce object's clock is already past timestamp + 60 s (D935, L1: a stall after the checks) | `409 request_replayed`; `429 rate_limited` (`platform:nonce`); `400 stale_request` |
| 8 | A valid self-revoke: its own window only (10 a minute on `platform:key:<keyId>`). Anything else: the key's windows on `platform:key:<keyId>` (pinned: 60 a minute, 2 000 a UTC day; a kill switch they refuse is counted instead on the key's own reserve, `kill:minute` 10 and `kill:day` 100 a UTC day, in the same atomic call, D935; a usage report call, also the report's own `report:minute` 10 and `report:day` 300 a UTC day in the same call, all or none, D1132; a refusal by one of those two gives check 1's slot back, so a report poller never fills its address's window of requests not admitted, PR 505's review), then the platform's admission on the `console-rpc` object (D935: two budget classes that never charge each other; every bucket, window and breaker entry on the object's monotone clock). An ordinary call: the org's bucket `platform:bucket:org:<org>` (8 statements a second, burst 40, no reserve) and the platform's global bucket `platform:bucket` (10 a second, burst 60, no reserve), which alone bounds every org's ordinary calls together, never any of the console's buckets (D938; before, also the console's global bucket `console:bucket`, never below 30 of its 60, refused `platform:budget_shared`). A kill switch (remove, cancel, suspend `true`, key revoke): its org's kill bucket `platform:kill:org:<org>` only (2.5 statements a second, burst 44: about 13 a minute, 4 at once; a no-op pays in full), and at most 20 (`MAX_PLATFORM_ORGS`) distinct orgs' kill buckets in any minute (`platform:kill:orgs`; a further org's kill switch is `kill_orgs`, logged `kill_orgs_full` at error level). For a web address removal also the platform's own breaker (`platform:breaker:org:<org>` 10, `platform:breaker:global` 30 a rolling hour; the org's first 5 of its hour pass whatever the global count, every admitted one counted on both, D935). No tokens are ever given back; only a removal that changed nothing gets its breaker slot back. A refusal's `retry-after` is the longest wait among everything the call is short of (a retry then, nothing else changed, is admitted). A valid self-revoke skips 8 | `429 rate_limited` with `retry-after` and `limit` (`platform:key:req:minute`, `…:req:day`, `platform:key:kill:minute`, `…:kill:day`, `platform:budget_org`, `platform:budget_platform`, `platform:budget_kill`, `platform:kill_orgs`, `platform:breaker_org`, `platform:breaker_global`, `platform:key:revoke:minute`) |

Then the body is parsed (`400 bad_request` for anything but a JSON object), the route runs within
`PLATFORM_DB_LIMITS` (3 reads, 2 batches, 12 statements in all, the key's read included; each route's cost charged to
the bucket before it runs), and the call is written to `platform_calls`. A limiter that errors (the per-IP, nonce, key
or bucket object) is `503 rate_limiter_unavailable`; for the self-revoke it is logged at error level and the stop goes
ahead (a replayed stop can only stop the same key). A D1 failure of the key's read is `500 internal`; a read whose call
can't be recorded is `500 internal` too (a write that committed is answered: its ledger row records it), and gives its
key-window charge back. **Any answer after check 7 (a `429` at check 8 included) has used the request's nonce**: sign a
retry again, with a new nonce and timestamp (and the same `Idempotency-Key` for a write). A key starts authenticating
up to 30 s after its announcement (the announced list's age). A key whose private half is published can't be
registered outside `local*` test envs: the P-256 generator, its double and the test vectors' key are refused.

**What a flood can and can't do** (M2; after the second review of PR 156, N1 and N5). Failures from an IP fill only
that IP's window and, past it, only that key's overflow **for that IP subject**: an attacker on another address spends
nothing of yours. Past full windows a self-revoke signed by the key still gets through (its signature is checked
against the key's point, CPU only), unless that key and subject have had more than 60 failed revokes in the minute.
**The residuals, plainly:** (1) someone who knows a key's id and sends from **the same IP subject** can keep that key's
ordinary calls out of that subject for a minute at a time (20 requests), and its self-revoke too if they send over 60
forged revokes a minute; (2) **a backend on a shared-egress platform** (Cloudflare Workers: every cross-zone Worker
subrequest reaches us as `2a06:98c0:3600::103`; a cloud NAT) shares that subject with every other tenant, and **its
100 requests per 10 s** (check 0) can be used up by any of them, refusing every request from that address for the rest
of the 10 s, self-revokes too once their own 20 are used (any tenant can send those); later the Cloudflare edge rule
(the same numbers, Block for 10 s) can be tripped the same way. **A production backend needs a dedicated egress IP**
(a fixed address of its own). We see the attempts (`platform_auth_failures`, the request log) but can't tell tenants of
one address apart, nor stop another tenant using up the address's budget. Owners and staff can stop a key in the
portals whatever happens here.

**The flood brake (check 0, D943) and the gate.** It does inside the Worker the job of the zone rule
`starts_with(http.request.uri.path, "/v1/platform")`, by IP, 100 requests per 10 s, Block 10 s, which can't be made
while the API is served from `workers.dev` (no zone, so no WAF rules). **Before the platform switch is on for any
organisation on an environment served from `workers.dev`, this brake must be deployed** (a deploy of the API; no
migration). **The zone rule, with the same expression and numbers, is added when the API is on a domain the company
owns, and is required before mainnet**; the brake stays behind it (`operations.md` "Platform API"). What it is: a
**flood brake, not a quota**. Cloudflare's text: "The Rate Limiting API provides an approximate limit. Counts are
eventually consistent: each check uses a local count, and updates reach other running instances in the background.
Requests can exceed your configured limit before those updates arrive"; the limits "are local to the Cloudflare
location that your Worker runs in … These counts do not combine into one worldwide limit". So a burst can briefly pass
more than 100 from one address, and a flood spread over several locations gets 100 in each; every request it refuses
still costs a Worker invocation and a log line (the zone rule's blocks cost neither). Its key is the address alone
(never a key id), so it adds no oracle and nothing a caller chooses opens a new window; Cloudflare advises against IP
keys because addresses "can be shared by many users", which is the shared-egress residual above. The exact quotas stay
the windows and buckets of checks 1 to 8. **IPv6 /48 neighbours:** an IPv6 caller is counted by its /48, and cloud
hosts commonly give each customer a /56 or /64 out of a /48 shared between customers, so a stranger in the same /48
can use up a network's 100 per 10 s and its 20 revokes; unlike check 1 the brake has no per-key overflow to let a
valid key through. A network should call from a dedicated IPv4 address, or from IPv6 only if it holds the whole /48.
**It and check 1 are different limits, both kept:** the brake counts every
request, check 1's window only requests not admitted (30 a minute); a flood of failures from one address meets the
brake at 100 per 10 s, and check 1's window from its 31st failure in the minute. **The self-revoke's allowance:** past
the brake, `POST /v1/platform/credential/revoke` (by its path, before anything is known of the key) has 20 more per
10 s from that address, so a neighbour's (or the network's own runaway loop's) ordinary traffic can't hold back its
stop; anyone on the address sending revokes can use those up too, and a forged revoke admitted there meets checks 1
to 8 as before (the one `401`). Owners and staff stop a key in the portals, which none of this touches.

**Every authentication failure is the same answer**: status 401, the same body (`{error: "This request isn’t signed by
a platform key in force here. Check the key id, the clock, the signed message and the key.", code: "unauthenticated",
requestId}`) and the same headers (`content-type`, `cache-control: no-store`, `www-authenticate: Journear-Signature`,
`x-request-id`), for an unknown, stopped, expired, waiting or never announced key, a bad signature, another env's
request, and a missing or malformed `Journear-*` header. An unknown or not-in-force key is verified against a fixed
dummy key (a point hashed to the curve: nobody knows its private key), so every failure of check 5 is one key import
and one verification; a key id on the announced list also costs one D1 read and one that isn't costs none. **What stays
observable** (after the second review, N4): that timing difference; past a full IP window, an unlisted id's 401 comes
at once, faster than a real verification (it says only "not on the list", which the 429 there used to say outright);
and, past a full IP window, a listed id's own
overflow filling (a `429` after 20 requests naming it from one subject) where an unlisted id keeps getting the `401`: so
someone who already holds a key id can learn whether it is still announced here. Ids are 96 random bits, so nobody
else learns anything. A known key id's failures are counted after the answer (`waitUntil`), on its own
failure object (`platform:keyfail:<keyId>`, apart from the one its admitted calls use), and not at all once its
minute's alert has fired. The reason is in the request log only (`what`: `malformed_header`,
`malformed_signature`, `unknown_key`, `not_in_force`, `bad_signature`).

**Errors** follow "Conventions" (`{error, code, requestId, …}`); the codes, stable: `400 bad_request`,
`400 stale_request {serverTimeMs}`, `401 unauthenticated`, `403 browser_refused`, `403 platform_off`, `403 forbidden`,
`404 not_found`, `405 method_not_allowed`, `409 request_replayed`, `409 conflict`, `409 version_conflict`,
`429 rate_limited {limit, retryAfterS}` (+ `retry-after`), `500 internal`, `503 rate_limiter_unavailable`
(console-core `PLATFORM_ERROR_STATUS`); P4's writes add `409 idempotency_conflict` and `409 app_limit`, and answer the
writers' codes with their usual statuses (`400 origin_refused`, `409 already_applied`, `409 not_pending`,
`409 key_limit`, `409 no_security_contact`).

**What is recorded and what is only counted** (L7). `platform_calls` (migration 0032) holds one row per request that
was authenticated **and admitted** (checks 1 to 8 passed), whatever the route then answered: `at`, `org_id`, `key_id`,
`method`, `route` (the template), `app_id`, `status`, `code`, `request_id` (the answer's), `ip_prefix` (IPv4 /24, IPv6
/48); and `platform_keys.last_used_at` at most once an hour per key. A request refused before that (checks 1 to 8,
including a valid signature refused at 6, 7 or 8) is never stored: it uses the per-IP window and goes to the request
log (`event: "platform"`, the route, method, status, code, the key id when well formed, the IP prefix, never a
signature, nonce or body). Security events: `platform_auth_failures` (`{keyId, failures: 10, windowMs, windowStart}`)
once an hour per key when a known key id fails 10 times in a minute; `platform_quota` (`{limit, keyId, windowStart}`)
for the first refusal of a limit in a clock hour.

**`AdminRpc.purgePlatformCalls`** (`system` only; the admin Worker's monthly retention job, step `platform_calls`):
`{before, limit ≤ 1000}` → `{platformCalls, platformRequests}`: rows older than min(`before`, 13 months ago by the
database's clock), oldest first; the table's delete trigger refuses younger ones whoever asks. An env without 0032
answers 0. In the same batch (D929), up to `limit` idempotency records (`platform_requests`) older than 7 days by the
database's clock (`platformRequests`; 0 without migration 0033; the job adds `platformRequestsDeleted`).

**`AdminRpc.purgeUsageDays`** (`system` only; the admin Worker's monthly retention job, step `usage_days`, D1132):
`{before, deletedBefore, limit ≤ 1000}` → `{expired, deletedApps, activityExpired, activityDeletedApps}`: up to `limit`
`app_usage_days` rows of a day or month older than min(`before`, 25 months ago by the database's clock), and up to
`limit` rows of apps deleted at or before min(`deletedBefore`, 30 days ago); the table's delete trigger refuses younger
ones whoever asks. An env without 0054 answers 0 and 0. In a second batch (D1144), the same two rules on
`app_activity_days` (the browser-counted approvals, migration 0057; a day row by its day, a month row by its month):
`activityExpired` and `activityDeletedApps`; an env
without 0057 answers 0 and 0 there (the job adds `activityDaysExpired` and `activityDaysDeletedApps`).

## Platform app operations (`src/platform/ops.ts`, `routes.ts`, migration 0033; D929) · P4

What a network's backend does with its platform key (the request format, the checks in order and the common codes are
"Platform API" above). **Only on its reach**: apps its org created through the platform (`apps.created_by_kind =
'platform'`), on a test scope the key names, not deleted. A live app, a staff-created app (the network's own site),
an app on a scope the key doesn't name and another org's app answer `404 not_found`, the same bytes (but the request
id) as an app that doesn't exist. The reach is in every plan read **and** every commit predicate (with the key still in
force, by our clock and, for its expiry, by the database's, and the org's switch on and, but for a kill switch, not
frozen): a state that moves between the read and the write (the scope given to another org, the switch off, the key
stopped or expired, the org frozen) makes the write write nothing, `409 version_conflict`. Nothing here confirms
anything, waives or expedites a wait, or touches settings, policies, raw signing, labels or the mainnet demo.

**Writes** need an `Idempotency-Key` (`400 bad_request` without one), are recorded in the ledger with the `platform`
actor (its id the key's) and answer the first result again to a retry:

- the ledger request id is `pf_` + base64url(sha256(org id ‖ 0x00 ‖ Idempotency-Key))[0..32], and the write's
  `platform_requests` row (which key sent which method, path and body sha256) is in the same batch;
- **a retry** (the same key, method, path and body, from the same platform key) within 7 days: `200` with the
  operation's answer as it is now and `"replayed": true`, nothing written again;
- the same Idempotency-Key with **another method, path or body** within 7 days: `409 idempotency_conflict`;
- **from the org's other key** (a rotation mid-retry): `409 conflict` ("used by your organisation's other platform
  key"): read the app to see whether it applied; if it didn't, use a new Idempotency-Key;
- **after 7 days**: `409 already_applied` (the same write by the same key; its message names no ledger position) or
  `409 conflict` (anything else): the ledger's request id is kept 60 months. A replay of a write whose app has left the
  reach since (deleted, its scope dropped from the key) is `404 not_found`, the cancel's included; a replayed key create
  returns that key, however many keys came after it. A write refused or failed records nothing: its key can be used again. Two
  copies of one request sent at once: one writes; the other is `409 already_applied`. **Accepted (to confirm):**
  both copies may have taken a quota unit by then, and the loser's isn't given back (the winner's ledger row exists),
  so a create, proposal or key create sent twice at the same moment can spend two of the org's own units for one
  write; it costs no other org anything.

**The app view** (`PlatformApp`, console-core `platform-ops.ts`), an allowlist:

```json
{ "id": "app_…", "name": "Acme Swap", "scopeId": "s…", "environment": "test", "createdBy": "platform", "createdAt": 0,
  "userIds": "app",
  "suspended": { "byJournear": false, "byOrganisation": false, "byYou": false, "youCanResume": false },
  "originsVersion": 1,
  "origins": [ { "origin": "https://xn--…", "display": "https://bücher.example", "idn": true,
                 "state": "waiting_announcement", "activeFrom": null, "confirmedAt": null, "changeId": "gc_…", "frameOnly": false } ],
  "keys": [ { "id": "key_…", "key": "pk_test_…", "createdAt": 0, "revokedAt": null } ] }
```

`state`: `waiting_announcement` (proposed, not yet emailed; `activeFrom` null), `waiting` (announced; `activeFrom` the
time it comes into force if nobody confirms it), `active` (in force). `confirmedAt` is null until an owner's
confirmation exists (piece P10). `frameOnly` (D934): the app may use it only inside its other web addresses. `byJournear`: Journear's per-app or organisation bit (never why); `byOrganisation`: a
member suspended it (or took the platform's suspension over), only a member resumes it; `byYou`: the platform holds the
suspension. `keys`: the 20 newest publishable keys, oldest first. No settings, policy, mainnet demo, labels, client
id, staff identity or Google `sub`.

| Route | Body | Answer | Codes beyond the common ones | Cost |
|---|---|---|---|---|
| `GET /v1/platform/apps?scopeId=&cursor=` | none; both optional, each once (anything else `400`) | `200 {apps: [PlatformApp], next?}`: 50 a page by app id, `next` the last id when more remain (pass it as `cursor`) | `403 forbidden` (a `scopeId` the key doesn't name) | 5 |
| `GET /v1/platform/apps/:appId` | none | `200 {app}` | `404 not_found` | 5 |
| `POST /v1/platform/apps` | `{scopeId, name, origins?}`: `origins` 0–20, each a string or `{origin, frameOnly: boolean}` (D934; a partner on the network's widget: the widget's origin, `frameOnly: true`, and the partner's pages) | `201 {app, publishableKey, changes: [{changeId, origin, frameOnly?}]}` (`frameOnly: true` only on a marked one) | `403 forbidden` (the scope isn't one of the key's, isn't the org's test scope, or isn't marked as a shared wallet: one answer for all), `409 no_security_contact`, `400 bad_request` (the name's rules; an origin that isn't one), `400 origin_refused` (the live rules, below), `409 conflict` (a name that reads like another app's on the same scope; web addresses on a scope given to the org less than `appChangeDelayMs` ago), `409 app_limit {maxApps}`, `429 rate_limited` (`platform:creations:hour`, `…:day`, `platform:proposals:hour`, `…:day`, `platform:waiting_origins`) | 13 |
| `POST /v1/platform/apps/:appId/origins` | `{add: [1–20], expectedVersion}`, each entry as in a create (D934) | `202 {version, changes: [{changeId, origin, frameOnly?}]}` | `404`, `400 origin_refused`, `409 version_conflict` (a stale `expectedVersion`), `409 conflict` (already an origin of the app, in force or waiting; more than 20; the scope given to the org just now), `429 rate_limited` (as above) | 12 |
| `POST /v1/platform/apps/:appId/origins/remove` | `{remove: [1–20], expectedVersion}` | `200 {version}`: stopped at once (a waiting one cancelled, one in force ended) | `404`, `400 bad_request` (not an origin of the app), `409 version_conflict` | 11 |
| `POST /v1/platform/changes/:changeId/cancel` | `{}` | `200 {change: {changeId, appId, origin, display, idn, status, activeFrom, cancelledAt}}` | `404 not_found` (also any change no platform key of the org proposed: a member's, staff's or another kind's), `409 not_pending` (already in force, cancelled or ended) | 11 |
| `POST /v1/platform/apps/:appId/suspend` | `{suspended: true \| false}` | `200 {suspended}` (the view's object); already in that state: nothing written, nothing counted | `404`, `403 forbidden` (resuming a suspension a member set or took over), `429 platform:suspensions:hour` (a suspension past the org's 60 a clock hour, D935) | 10 |
| `POST /v1/platform/apps/:appId/keys` | `{}` | `201 {key: {id, key, createdAt, revokedAt: null}}` | `404`, `409 key_limit` (5 unrevoked), `429 rate_limited` (`platform:keys:hour`, `…:day`), `503 rate_limiter_unavailable` | 10 |
| `POST /v1/platform/apps/:appId/keys/:keyId/revoke` | `{}` | `200 {}`, or `{warning: "last_key"}` when it was the app's last valid key (the app stops working) | `404` (no such key of the app), `409 conflict` (already revoked; not counted), `429 platform:key-revokes:hour` (past the org's 20 a clock hour: a revocation can't be undone, so fewer than suspensions; D935 after PR 161's review) | 10 |

Every write can also answer `409 idempotency_conflict`, `409 conflict` and `409 already_applied` (idempotency, above)
and `409 version_conflict` (the state moved). **Costs** are hot-DB statements at most (the key's read, the announced
keys' list, the call log's row and its last-used mark, and the operation's plan read, batch and a failed batch's
diagnostic read), charged to the org's bucket before the route runs; each route holds `PLATFORM_DB_LIMITS` (3 reads, 2
batches, 12 statements through the hot DB; the announced keys' list is read outside it). Rows read on an org with 10
apps of 20 web addresses and 5 keys each, pinned by `apps/api/test/platform-ops.test.ts`: the list about 350, a read
about 40, a create about 250 and a proposal about 280 (both count the org's waiting web addresses; a proposal twice, in its plan
read and its batch), the others 25 to
70. An app with thousands of revoked keys costs the platform no more: the view reads its 20 newest keys down an
index, and every key write (the console's and staff's too) reads only the keys unrevoked or in their grace and the one
it names (after PR 157's review; tested with 3 000 revoked keys). Not yet the console's and staff's own app read
(`getApp`), which still lists every key of the app (open, D929).

**The rules, by operation:**

- **Create** (A4.4, L15, L16): only on an existing scope (no chain read, no new scope); the app's User ID mode and its
  creator come from the scope's row inside the batch (`INSERT … SELECT`: `user_ids = 'app'`, `created_by_kind =
  'platform'`); its first publishable key; its web addresses as **platform proposals** (below), never staff
  proposals, never a waiver. The name follows the app name rules and must not read like another app's name **on the
  same scope** (any creator; compared as console-core `appNameLookalikeKey`: the look-alike skeleton, "rn" as "m",
  "vv" as "w", spaces, punctuation and the Arabic tatweel left out, so "ACME-swap", "Acrne Swap" and "Àcmé Swap" are
  "Acme Swap"); apps of other scopes or orgs are never compared. The refusal never names the other app. Two creates racing on one scope: one writes (the batch holds the scope's
  apps as read).
- **Web addresses** (A4.5, M7, N3): checked with the **live-scope rules on every scope** (no loopback, no
  `http://localhost:*`, no `http`, no host label mixing scripts); at most 20 in force or waiting per app (a partner on
  the network's widget spends one on the widget's origin; two apps may list the same origin). Each is a guarded change
  proposed by the `platform` (its proposer id the key's), announced by the admin Worker's email (never by the CLI's
  `app:changes:announce`, which refuses it) and in force **at least 24 hours after its announcement** (the greater of
  `appChangeDelayMs` and the platform minimum; a `local*` test env on testnet keeps its own delay), unless an owner
  of the organisation who is an on-chain owner of the scope confirms it first ("Owner confirmations" below: then it is
  in force at once; nothing else brings one in sooner). No waiver, no expedite. The database holds that time (`platform_origin_waits`, migration 0033): no writer, the CLI or a bare D1
  write included, can bring it forward. A revocation of the key, the switch-off and a freeze cancel every one still
  waiting (D918).
- **Cancel** (H2): only a waiting web address a platform key of the org proposed, on an app in the reach.
- **Suspend and resume** (L4): the partner bit (4). The platform's suspend holds it only when it was clear
  (`apps.partner_bit_by = 'platform'`); a member's suspend (`ConsoleRpc.setSuspended`) always leaves it a member's,
  and over the platform's it takes it over (a `suspension.set` ledger row `{bit: 4, takenOver: true}`). The platform
  resumes only a suspension it holds; Journear's bits are never the platform's to clear.
- **Kill switches** (A4.3): remove, cancel, suspend (`true`) and key revoke work while the org is frozen, are paid
  from the org's own kill bucket only (never the ordinary buckets or the console's) and, past a key's ordinary windows,
  counted on the key's own kill-switch reserve (10 a minute, 100 a UTC day). **D935:** only the remove is counted by the
  platform's breaker (10 an org, 30 across orgs a rolling hour; each org's first 5 of its hour pass whatever the global
  count), and one that changed nothing gets its slot back; its `breaker_global` wait is when it would pass (the org
  under its limit and, under its floor or the global count under its limit). Suspend (`true`) and key revoke are **stops**: outside the
  breaker, each on its own quota on `platform:<orgId>`, taken just before the batch like the other quotas, so one
  already in that state, already revoked or not found never counts: `suspensions:hour` (60 a clock hour) and, since a
  revocation can't be undone, `key-revokes:hour` (20 a clock hour, the console's figure; after PR 161's review);
  `429 platform:suspensions:hour` / `platform:key-revokes:hour`. The cancel is counted by none of these. Everything else answers `403 forbidden` while the org is frozen.

**Quotas** (A5; console-core `PLATFORM_OPS_LIMITS`; per org, on the pinned object `platform:<orgId>`): app creations
2 a clock hour and `platform_orgs.creations_per_day` (default 5) a UTC day; web address proposals, counted per address,
20 a clock hour and `platform_orgs.proposals_per_day` (default 30) a UTC day; publishable key creations 20 a clock
hour and 50 a UTC day; suspensions that change something 60 a clock hour
(`suspensions:hour`) and publishable key revocations that do 20 (`key-revokes:hour`, D935); at most 30 web addresses waiting at once across the org's apps (checked in the plan read of a create and, since PR
160's review (M1), of a proposal, answering `429` `platform:waiting_origins` with `retry-after: 3600` before any quota
unit is taken; and again in the batch's predicate, where a race still answers `409 version_conflict`); at
most `platform_orgs.max_apps` (default 10) apps created through the platform and not deleted (in the create's
predicate: `409 app_limit`). A window is taken only after the write's plan read and checks, just before its batch, so
a refused write or a retry answered by its replay never spends it; one taken is given back only when no ledger row
with the request id exists (a write that committed but whose answer was lost keeps its count). A refusal is `429
rate_limited` with `limit` and `retry-after`; the first of each window in a clock hour writes a `platform_quota`
security event. The windows' limiter failing is `503 rate_limiter_unavailable`.

## Platform usage report (`src/platform/usage.ts`, `routes.ts`, console-core `platform-usage.ts`; D1132 phase 2)

What a network's backend reads about its partners' apps with its platform key (Sodax only today, D1132 item 1): per
app and UTC day or month, counts copied hourly from the usage ledger into the hot DB (`app_usage_days`, "Per-app usage
roll-up" in `docs/operations.md`). **Both routes read the hot DB only, never the usage ledger: a call never wakes
Neon.** The request format, the checks in order and the common codes are "Platform API" above. **Billing never reads
this report**: the monthly statement is what is billed (D31, D1132 item 2); the two can differ while a period is open.
Each row also carries **`approvals`** (phase 3, D1144): the vault frame's own count of its approval windows, reported by
the browser (`POST /v1/vault/activity` below), always marked `reportedByBrowser: true`: **an estimate, never
billing-grade**. And **`pilotSignatures`** (phase 4, D1158): the real-money pilot's signatures (D428's staff mainnet
demo), **counted by chain, no amounts**, also the vault's word and marked the same way.

| Route | Query (each at most once; anything else `400`) | Answer | Codes beyond the common ones | Cost |
|---|---|---|---|---|
| `GET /v1/platform/usage` | `from`, `to` (UTC days `YYYY-MM-DD`), `by` (`day`, the default, or `month`), `cursor` (a `nextCursor`) | `200 PlatformUsageAnswer`: every app in the key's reach | `400 bad_request` (below) | 5 |
| `GET /v1/platform/apps/:appId/usage` | the same | `200 PlatformUsageAnswer`: that app only | `404 not_found` (an app outside the reach, the same bytes, but the request id, as an app that doesn't exist), `400 bad_request` | 5 |

**The reach** is the app operations' (`platformReach`, H1), in the one SQL statement that reads the rows: the key's
org, created through the platform, **not deleted** (a deleted app leaves the report at once, D1132 item 8; its
history stays on the statements), on a test scope the key names, the key in force, the org's switch on and not frozen;
the row's own `org_id` is compared too. Staff-made apps (the network's own site) and another org's apps are never in
it. The switch off is `403 platform_off` and a frozen org `403 forbidden`, as every platform read; and even past those
checks the statement itself returns no row of an org switched off or an app deleted (PR 496's review). No route takes
an org or a scope from the caller.

**The query.** Without `to`: today (UTC). Without `from`: the last 30 days (`by=day`) or the last 12 months
(`by=month`, from the 1st of the month 11 months before `to`'s). `by=day` reads at most **92 days** (`from` and `to`
included); `by=month` at most **25 months** (the months of `from` and `to` included; a month row is read when its month
is in the range). `400 bad_request` for a day that isn't a real one (a `from` worked out from `to` too: `to=0000-01-05`
alone is refused, PR 505's review), `from` after `to`, a longer range, another `by`, or a cursor that isn't a
`nextCursor` of the same `by`.

**The answer** (`platformUsageAnswer`, a strict schema: every field is named in console-core, so a column added to
the table later never appears until it is added there):

```json
{ "available": true, "from": "2026-12-01", "to": "2026-12-17", "by": "day", "asOf": 1797500000000, "stale": false,
  "rows": [ { "appId": "app_…", "environment": "test", "period": "2026-12-16", "final": false,
              "signIns": 41, "walletOpens": 40, "unlocks": 118, "signOuts": 6, "newUsers": 9, "activeUsers": 27,
              "identityTokens": 52, "failed": { "rejected": 3, "error": 0, "byCode": { "rate_limited": 3 } },
              "approvals": { "reportedByBrowser": true,
                             "rows": [ { "chain": "evm", "kind": "evm_tx", "shown": 12, "approved": 10, "rejected": 2, "auto": 0 } ] },
              "pilotSignatures": { "reportedByBrowser": true, "rows": [ { "chain": "evm", "n": 2 } ] } } ],
  "nextCursor": null, "requestId": "…" }
```

- `rows`: one per app and period with activity (the ledger's, pilot signatures, or browser-counted approvals), ordered by app id then period, **500 a page**; `nextCursor` (else
  null) is the last row's `<appId>_<period>`: pass it as `cursor` with the same `from`, `to` and `by`. A period with no
  activity has no row (never a zero row); a day the roll-up never read is missing too.
- `period`: a UTC day `YYYY-MM-DD` (`by=day`) or month `YYYY-MM` (`by=month`). `final`: its period ended 3 days ago
  (a month: on the 4th of the next) and it never changes again; `false`: still open, recomputed each hour.
- `environment`: `test` or `live` (D1132 item 9; every app a platform key reaches today is a test app).
- The figures (exact, small numbers included, D1132 item 5): `signIns` (sessions created), `walletOpens` (key
  derivations), `unlocks` (a returning browser opening its saved wallet), `signOuts`, `newUsers` (people first seen on
  this app in the period), `activeUsers` (distinct people with a sign-in or wallet open; a month's is its own distinct
  count, never the sum of its days), `identityTokens`, `failed.rejected` (4xx), `failed.error` (5xx), `failed.byCode`
  (by the API's stable code: the 30 largest, the rest summed under `other`). Requests refused before the app gate (a
  wrong key, a web address not allowed) are not counted.
- `approvals` (phase 3, D1144; console-core `platformUsageApprovals`, strict): `reportedByBrowser: true` always, and
  `rows`, one per chain (`stellar`, `evm`, `near`, `solana`, `sui`) and approval kind (the approval window's, e.g.
  `evm_tx`, `eip712`, `stellar_tx`, `near_tx`, `evm_sponsored`; at most 100), ordered by chain then kind, with `shown`
  (windows that showed a request), `approved` (approved in the window and signed), `rejected` (rejected, the window
  closed or the request ran out; a request queued behind another and dismissed before it was shown counts here too,
  so `rejected` can exceed `shown`) and `auto` (signed under an accepted auto-approve policy, no window). Signatures are
  `approved + auto`. A month's are the sum of its days. `rows: []`: none reported. **The browser's word**: counted
  and sent by the vault frame (`POST /v1/vault/activity`), so a user of any app on the same scope can raise an app's
  counts up to that endpoint's caps (or fill them, so that later reports that day are refused), and a report lost on
  the way (a closed tab, a refusal) is never sent again: an estimate of use, never billed on. A period with approvals and no ledger row has a row too, with 0 for every ledger
  figure and `final` by the same rule (a day from D + 3, a month from the 4th).
- `pilotSignatures` (phase 4, D1158, D1132 item 10; console-core `platformUsagePilotSignatures`, strict):
  `reportedByBrowser: true` always, and `rows`, one per chain with at least one signature, `{ "chain", "n" }` only:
  `chain` is `evm` or `stellar` (every chain a real-money pilot signature can carry today; `evm` covers Base and
  Arbitrum, with no network named), `n` the number of signatures, in that order. `rows: []`: none. A month's is its own
  count. **Counts only**: never the amount, the value in USD, the address, the user, the network or the transaction.
  Counted from the vault's own reports of the staff mainnet demo's signatures (`POST /v1/mainnet-demo/events`, the
  `mainnet_signature` rows of `user_events`), copied hourly by the roll-up into the same rows; never billed on. A
  period with pilot signatures and no ledger row has a row too, with 0 for every ledger figure. Kept as long as its row
  (25 months; it stays in a final row when the person is later erased). Rows that were already final when this phase
  was installed (hot-DB migration 0058) read `rows: []`; open ones are filled within the hour.
- **Nothing across apps** (D1132 item 4): no distinct users of several apps, no overlap, no total, no ranking. No uid,
  User ID, Support ID, address, email, token, scope, amount or money.
- `asOf`: when the roll-up last ran well (ms; null before its first good run): the figures are up to about an hour old.
  `stale: true`: no good roll-up run for 6 hours (since the last good one, or since the roll-up was installed when none
  was); the figures may be behind, and staff are told (`usage_rollup_stale`, playbook `usage-rollup-stale`).
- `available: false` (with no rows, `asOf` null, `stale` false): this env records no usage (no usage ledger bound). The
  one-app route still answers `404` outside the reach.

**Limits.** Inside the key's ordinary windows (60 a minute, 2 000 a UTC day) and the org's hot-DB bucket, and **its own
windows on top**, counted in the same hit: **10 a minute and 100 a UTC day per key** (D1149; `platform:key:report:minute`,
`…:day`; console-core `PLATFORM_USAGE_LIMITS`). Partners see this limit, Sodax included: 100 calls a day per key. Past one: `429 rate_limited` with `limit` and `retry-after`, and the
refused call spends none of the key's ordinary windows and gives back its address's slot of requests not admitted
(check 1), so app operations and kill switches from the same address still work (PR 505's review). The figures change once an hour:
one all-apps call an hour is enough. Each call is one row of `platform_calls` (the route's template; the one-app
route's app id), as every platform call. Cost 5: the four every call costs and the one read (the roll-up's state, the
app's reach and the page of rows with their approvals, in one statement). The page is a keyset walk (PR 505's review): the org's apps in id
order down the platform's live apps' index `apps_platform_org_id` (migration 0055) from the cursor's app on, and per app only its rows of the range down
the table's primary key, so a page reads about its own rows (measured at 40 apps over the full range: 291 to 2 707
rows read a page, where filtering every app's range first took 4 170 to 5 888 on every page). Phase 3 (D1144) adds a
second walk of the periods with browser-counted approvals and no ledger row (`app_activity_days`, one row per app and
period, down its primary key), bounded by the first: when the ledger's walk fills the page, the second stops at its
last key, so it passes at most a page of the ledger's periods and a page of its own. The two are merged and cut to the
page, and each row's approvals are its period's one row (phase 4 adds no read: the pilot signatures are a column of the
ledger's row, `pilot_json`; measured at 40 apps with twelve chain-and-kind approvals on
every period: 945 to 6 866 rows read a page, about 8 to 14 a row sent; the walk once read every approval row of the
range). So one key's day of report calls (100) reads at most about 0.7 M rows, near the 0.8 M before phase 3 at 300
calls, against D1's free 5 M (D417); that is why the report's daily window is 100 (D1149). **Answer size**: a full page
measured 0.63 MB with twelve approval rows on each of its 500 rows; at most about 2 MB (every row with 32 approval
rows, the table's cap, 31 failure codes and both pilot chains). Not capped by bytes: the row count bounds it. Tests: `apps/api/test/platform-usage.test.ts`, console-core
`platform-usage.test.ts`; phase 4 also `apps/api/test/usage-rollup.test.ts`, `migration-0058.test.ts` and
`scripts/test/admin-usage-rollup.test.ts`.

## Platform screens (`src/platform/activity.ts`; D930) · P5

What the partner console's and the admin portal's platform screens read (`docs/partner-platform-spec.md` A11). Reads
only; no route, field or method here gives anyone a reach they didn't have (a console member already sees every app
of the org; staff every org).

| Method | Who | Input | Answer |
|---|---|---|---|
| `ConsoleRpc.platformCalls` | a member (the console's route lets any member read it, frozen orgs too) | `{orgId, appId?, before?, limit ≤ 50}` | `{calls: PlatformCallView[], next?}`: the org's `platform_calls`, newest first, without `ipPrefix`. Cost 1 read |
| `AdminRpc.platformCalls` | staff | the same | the same with `ipPrefix` (the caller's /24 or /48) |
| `AdminRpc.platformQueue` | staff | `{limit ≤ 100}` | `{origins: PlatformQueueOrigin[], keys: PlatformKeyView[]}`: every `origin_add` a platform key proposed that is pending and not in force (unannounced first, then the soonest), on an app not deleted, with its app, org, scope, decoded form, key id and label, proposal time, `notifiedAt` and `activeFrom` once announced; and every key awaiting acceptance or waiting, oldest first (the staff view) |

`platformCalls` reads one page through a window of the org's newest `PLATFORM_CALLS_SCAN` (1 000) calls before
`before` (the index is `(org_id, seq)`; narrowed to an app, the page holds that app's calls among them), so a page
reads at most that many rows. `next` is the last call shown when there are more, else, narrowed to an app with the
window full, the window's oldest call (Older looks further back).

The app views (`getApp`, staff's and the console's): `createdByKey` (an app the platform created: the `pkc_…` that
created it, the creator of its first publishable key, which the create's batch writes) and `partnerBitBy` (`member`
or `platform`, only while bit 4 is set; a bit set before migration 0033 reads `member`); `listApps`' summaries carry
`createdByKind`. The console's app and audit answers add `keyLabels` (`{pkc_…: label}`, from `listPlatformKeys`, the
org's own keys) when the app or a page row names a platform key; nothing else reads it.

**The change notice of a platform request** (`apps/admin/src/notices.ts`, D930; finding L14): the platform proposals of
one request on one app (`platform.requestId`) go as **one** email to the security alias and every security contact,
listing every web address with its own cancel link, then one `ackNotice` each. A request that reaches the end of a full
page (20) is read again whole from a page wider by one request's most (`pendingNotices` with `limit` 40, from the same
start), so no notice ahead of it can hold it back; only one still cut off then waits, logged `request_cut`. The email
states the wait its ack gives (`platform.waitMs`: 24 hours outside `local*` test envs) as a **lower bound** ("no sooner
than {date}, at least 24 hours after this email": the ack comes after every send, and a recipient may hold an earlier
attempt's copy), and no waiver (none applies). `ConsoleRpc.setSuspended` answers `takenOver: true` when a member took the
platform's suspension over; the console's `app.suspended` audit row then carries `takenOver` and the Audit titles it
"Suspension taken over from your backend". Owners as recipients, the Confirm link and the
"or sooner if an owner confirms it" line are piece P10's (next section).

## Owner confirmations (`src/changes/confirm.ts`, migration 0034, console migration 0007; D931) · P10

A web address the platform proposed, or one staff add to a platform-created app or to any app of a scope marked as
shared (**four eyes**, D917), waits at least 24 hours after its email (every env but a `local*` test env) unless a
second person confirms it; then it is in force at once (`docs/partner-platform-spec.md` A15). The confirmation is a
console step-up (kind `origin.confirm`, console migration 0007) or a second staff member's write; no platform route
confirms.

| Method | Who | Input | Answer |
|---|---|---|---|
| `ConsoleRpc.confirmOrigins` | a member actor only (the console: an `owner` of an active org, checked in the step-up's callback) | `{orgId, appId, changeIds: [1..20], stepUpJwt, stepUpId?}` | `{confirmedAt, changes: [{changeId, origin, display, idn}]}`. The token is verified (signature, console audience, `iat` ≤ 300 s, the member's own `sub`, the claim allow-list), then the plan read, then its nonce (console-core `originConfirmDigest`, domain `hana-id/console-origin-confirm/v1`, over the signer, env, org, app, scope and the sorted change ids with their web addresses), the on-chain owner of the app's scope (uncached `get_scope`) and the single use (`owner-actions:tokens`). Codes: `forbidden` (another actor, the token, the org frozen, the proposer), `not_owner`, `token_used`, `not_found` (one identical answer for any change not on this app of this org), `bad_request` (two requests, a repeat, more than 20), `not_pending` (not announced, cancelled, in force, confirmed, a member's or a plain staff proposal), `conflict` (the key, the switch, a Journear suspension), `version_conflict` (the state moved before the batch), `rate_limited`. Cost 6 |
| `AdminRpc.confirmStaffOrigins` | staff (the Access identity) | `{orgId, appId, changeIds: [1..20], reason (≥ 20)}` | the same answer; only a staff proposal under four eyes, never by the staff member who proposed it (another Access subject **and** another email), never a platform proposal (`forbidden`) |
| `ConsoleRpc.getConfirmation` | a member | `{orgId, changeId}` | `{confirmation: ConfirmationView}`: the app (name, scope, shared, up to 5 other app names of the scope and their count), the proposing request, who asked (`platform` with the key's id and label, or `hana`), when, and every web address of that request on that app with its state (`waiting_announcement`, `waiting`, `in_force`, `cancelled`, `ended`), its date if nobody confirms it and `confirmable`. `not_found` for a change that isn't the org's, or isn't a platform or four-eyes proposal. Cost 1 |
| `ConsoleRpc.removalPreview` | the `link` actor (`POST /api/remove/preview`) | `{changeId, token}` | `{removal: {changeId, appName, origin, display, idn, confirmedAt, confirmedByKind, confirmedBy, orgId, until, removable}}` (the console answers the confirmer's email only for a current member of the org, staff as "Journear staff"); reads only. On testnet also the remove link of a web address an owner added (from before its first email until 7 days after the notice, live or not): then `added: true`, and `confirmedAt`/`confirmedBy` are when and who added it. `forbidden` for a wrong, missing or expired token. Cost 1 |
| `ConsoleRpc.removeOriginByLink` | the `link` actor (`POST /api/remove`) | `{changeId, token}` | `{removed: {changeId, appName, origin, display, idn}}`: the web address stops at once (its gate row goes, its change ends, one `origin.removed` ledger row with the `link` actor and `byLink: confirmation_notice`, or `owner_notice` for a web address an owner added), the token held in the commit predicate; `not_pending` once removed; `forbidden` after its 7 days. Cost 6 |
| `AdminRpc.confirmationNotices` | staff or the system | `{limit ≤ 50}` | `{notices: ConfirmationNotice[], stuck, notSent}`: one per confirmation call not yet noticed (its request id), oldest first (one that failed before after the rest, each backing off 5 minutes a failure up to an hour, retried until 7 days after the confirmation; after PR 159's third review); `stuck` counts those still retrying after 24 failures, `notSent` those whose 7 days ended unsent in the last 7 days, with the app, the org's security contacts, who confirmed (kind and id), who proposed (the key and its label, or the staff member's Access subject) and the web addresses |
| `AdminRpc.armConfirmationLinks` | the system only | `{requestId, removals: [{changeId, removalTokenHash}]}` | `{removalUntil}`: before the notice's first send, each removal link's sha256 and its end (7 days from now), written once; the list must be exactly the confirmation's web addresses (`bad_request`); the same hashes again change nothing, others are `conflict` (after PR 159's review: a link that reached anyone works even while another recipient refuses) |
| `AdminRpc.ackConfirmationNotice` | the system only | `{requestId}` | `{}`: every send was accepted (`conflict` before the links are armed); the notice's time is the database's now, once; a second ack `not_pending` |
| `AdminRpc.noteConfirmationNoticeFailure` | the system only | `{requestId}` | `{failures}`: this run failed (owners unreadable, the email not rendered, the arming refused, a recipient refused); `confirmationNotices` offers it again only 5 minutes more after each failure (at most an hour), until 7 days after the confirmation (`CONFIRM_NOTICE_RETRY_MS`, after PR 159's third review); from 24 failures (`CONFIRM_NOTICE_STUCK_FAILURES`) it counts as `stuck` |

**A confirmation's batch** (one compare-and-swap, four statements): the `origin.confirmed` ledger row (actor `member`
with the step-up's `sub`, or `hana`; detail: the changes, the proposing request, the proposer kind, the key id or the
staff reason), inserted only if the count of qualifying changes among the listed ids equals the list's length (the
reach, the state, the key, the switch, the freeze, the suspension and the person, as read by the batch); then one
`origin_confirmations` row per change; then the changes' `active_from` and their `app_origins` rows' `active_from` =
now. No version bump (an owner's step-up in flight survives it). **The waits of staff proposals under four eyes**:
`AdminRpc.addOrigins` and `AdminRpc.createApp` write a `staff_origin_waits` row per web address in the proposal's
batch, by `INSERT … SELECT` from the app's creator and its scope's mark (the wait: the greater of `APP_CHANGE_DELAY_MS`
and the platform minimum; the proposer's Access subject and email key); `ackNotice` then writes the earliest time and
`active_from` from it, with no waiver; `pendingNotices` gives such a notice `secondPerson: {requestId, waitMs}`. A scope
`createApp` marks as shared gives its first web addresses no `no_session` waiver. The views: `getApp`'s changes carry
`requestId` (platform and four-eyes proposals), `secondPerson` and `confirmedAt`/`confirmedByKind`; the platform's
`PlatformApp` origins carry `confirmedAt` (never who); D934: `getApp`'s origins and origin-add changes,
`pendingNotices`' changes, the confirmation view's and the confirmation notice's changes, and every row of
`AdminRpc.platformQueue` carry `frameOnly: true` for a frame-only web address (absent otherwise); `AdminRpc.platformQueue` adds `confirmed` (every web address a
second person confirmed in the last 7 days, newest first, with who, when, `removed`, and `notice`: `sent`, `waiting`,
`retrying` or `not_sent` (its 7 days of retries ended; such a row is kept 7 days more) with `noticeFailures`, after
PR 159's second and third reviews) and `secondPerson` (staff
proposals waiting for a second person). **Limits**: 20 confirmations a clock hour per member and 40 per org; staff in
buckets of their own (20 per staffer, 100 across staff), never an org's, so a staffer naming an org can't use up its
owners' confirmations (after PR 159's review); `origin-confirm:*` RateLimiter objects, every attempt counted before
anything is read; a limiter that can't answer refuses (`rate_limited`). **Marking a scope as shared**
(`AdminRpc.setScopeAppUserIds`) is refused (`conflict`, in words) while an app of the scope has a staff web address not
working yet (waiting for its email or its time; a `no_session` waiver candidate among them), in the plan read and the
commit predicate, and by 0034's triggers `scopes_app_user_ids_no_waiting_staff_origin` (an update) and
`scopes_app_user_ids_insert_rules` (an insert that replaces the row, which also holds 0027's no-policy rule; after the
second review) (after PR 159's review, L1): otherwise it would stay on the plain path. An app that was deleted doesn't
count. Since the third review a scope row's `scope_id` never changes (`scopes_id_fixed`) and a scope with apps is never
deleted (`scopes_no_delete_with_apps`), so no row can be renamed or swapped onto a marked scope's id.

**The console's routes** (`apps/console/src/confirmations.ts`): `GET /api/confirmations/:changeId/org` (a session:
`{orgId, appId}` of the first of the member's organisations, at most 10, whose change it is); `GET
/api/orgs/:org/confirmations/:changeId` (any member: `{confirmation, ability: {allowed} | {allowed: false, reason,
code}, role, now}`; the ability reads the scope's owners on chain to hide Confirm from an owner who isn't one);
`POST /api/orgs/:org/actions {kind: 'origin.confirm', params: {appId, changeIds}}` (an owner: built from the API's
view, each listed change confirmable, refused before any sign-in when it can't succeed), its callback runs
`ConsoleRpc.confirmOrigins` and writes the `origin.confirmed` audit row with the step-up's id; `POST
/api/remove/preview` and `POST /api/remove` (no session, the per-IP link limit and the CSRF rules, audited
`origin.link_remove`).

**The admin Worker** (`apps/admin/src/notices.ts`): a platform request's email (and a four-eyes staff request's, grouped
by `secondPerson.requestId`) goes to the security alias, every security contact **and every owner** of the org (the
console's members with role `owner`, not disabled; an org the console doesn't know has none), says "or sooner if an
owner of your organisation confirms them" (staff: "or sooner if a second person confirms them") beside its lower-bound
date, and carries a **Check and confirm in the partner portal** link to `{console}/confirm/:changeId` that only opens the
page. `runConfirmationNotices` (second in the notice run; purpose `origin_confirmed`, past the provider's suppression
lists) reads `confirmationNotices` and sends one email per confirmation to the same people ("Web address(es) confirmed
for {app}": who confirmed, both people for a staff proposal, one removal link `{console}/remove/:changeId#t=` per web
address, valid 7 days): it first arms the links (`armConfirmationLinks`, each link's sha256), then sends, then acks
(`ackConfirmationNotice {requestId}`) once every send was accepted; a refused send acks nothing and the retry sends the
same links. The staff route `POST /api/platform/confirm-staff-origins {orgId, appId, changeIds, reason}`
calls `AdminRpc.confirmStaffOrigins` with the Access identity as the actor (CSRF and Access as every staff write).
Since PR 159's review the notice step arms the removal links (`armConfirmationLinks`) before its first send, acks after
every send was accepted, notes a failed run (`noteConfirmationNoticeFailure`, logging `notice_stuck` at error level
from the 24th). Since the second review every failure counts (owners unreadable, the email not rendered, the arming
refused, a send refused); since the third, a notice is retried until 7 days after its confirmation whatever the count,
and `confirmationNotices`' `stuck` and `notSent` are logged as `notice_stuck` and `notice_not_sent` (error, `count`) on
every run while any is left. **Which emails omit the staff id**: the
confirmation email ("Journear staff" / "a second Journear staff member") and the proposal email of a staff request
under four eyes ("Proposed by: Journear staff"). Other partner emails still name a staff proposer by Access subject
(`changePending`'s "Proposed by: Journear staff (<Access sub>)", the platform key emails' `byWords`), as D704 decided;
the ledger and the admin portal keep who. A second staff member's `reason` is in the `origin.confirmed` row's `detail`,
which the partner portal's audit shows to the org's members (the admin form says so).

## D1 schema (`apps/api/migrations`)

| Table | Key columns | Migration |
|---|---|---|
| `scopes` (added, H2) | `home_quiet` 0/1 (default 0; CHECK): the quieter listing (D98 item 8, D502), set by `admin home:listing`; partial index `scopes_home_listed (environment, scope_id) WHERE first_session_at IS NOT NULL AND home_quiet = 0` | 0016 |
| `hana_held_clients` (H2) | (`provider`, `aud`) PK, `scope_id` (indexed), `added_at`: the Google clients Hana holds for an Enterprise scope (D42, D503), written by `admin home:client:add`; `home/coverage.ts` reads it for `hana_client`, only for a client the chain still lists in the scope. Public values, no user data | 0016 |
| `link_usage` | `(app_id, day)` PK, `proposed`, `linked`, `activated`, `cancelled`, `unlinked`, `auto`, `explicit` (batch 9, D445; counts only, `ON DELETE CASCADE` with the app) | 0015 |
| `plans` | `id` PK, `per_minute`, `per_day`, `per_ip_minute` (default 20); seeds `free` 60 / 5000 / 20 | 0001 |
| `apps` | `id` PK, `name`, `scope_id` (indexed), `publishable_key` UNIQUE, `status` `active`/`suspended`, `plan` → plans, `created_at` ms | 0001 |
| `apps` (added) | `persistence` `session`/`none` (default `session`), `session_ttl_ms` 1 h..23 h 50 min (1 h..7 days less 10 minutes, 604,200,000, since migration 0046, D1008: the two columns were added again with the wider CHECK, copied, checked, the old ones dropped and the new renamed, so they are now the last two columns of `apps`; what an env accepts is the API's own range) (column DEFAULT 12 h), `idle_ttl_ms` 15 min..session TTL (column DEFAULT 2 h); since D967 no writer uses those DEFAULTs: every insert of an app names both with 85,800,000 (23 h 50 min, `@hana-id/console-core` `DEFAULT_SESSION_TTL_MS` / `DEFAULT_IDLE_TTL_MS`), and migration 0036 (data only: one `UPDATE apps`, no ledger row) set the same on every existing app not deleted, `raw_sign` `off`/`approval` + `raw_sign_pending`, `raw_sign_effective_at`, `auto_approve_policy` / `auto_approve_pending` (JSON) + `auto_approve_effective_at`, `google_web_client_id` | 0003 |
| `app_origins` | (`app_id`, `origin`) PK, `origin` indexed; `http://localhost:*` wildcard allowed (0006 adds `active_from`, `change_id`, below) | 0001 |
| `usage` (legacy) | (`app_id`, `day` `YYYY-MM-DD` UTC) PK, `sessions`, `derives`. **Not written since batch C4** (usage goes to the Neon ledger, "Usage capture"); kept until C4b exports it and 0007 drops it | 0001 |
| `usage` (added) | `unlocks` | 0003 |
| `issuer_key_missing` | (`provider`, `kid`) PK, `first_missing_at` ms | 0002 |
| `issuer_key_observations` | (`provider`, `kid`) PK, `first_seen_jwks_ms`, `last_seen_jwks_ms`, `removed_jwks_ms` (first fetch without the kid after `last_seen`; cleared if it reappears), `first_token_ms` (first verified token by the kid), `max_age_s_last` (the JWKS Cache-Control max-age when last listed); all nullable, ms / s. Public data only (no token, `sub` or user data). D33's key lead time (`admin issuer-keys:lead-times`) | 0004 |
| `issuer_key_proposals` (G) | (`provider`, `kid`, `op` `Add`/`Remove`) PK, `change_id`, `proposed_at` ms, `cancelled_seen_at` ms: changes the JWKS cron proposed and hasn't seen resolved | 0005 |
| `issuer_key_sync_runs` (G) | `provider` PK, `at_ms`, `outcome` `ok`/`error`/`skipped`, `code`, `summary` (JSON `SyncResult`): the cron's last run, for `GET /v1/governance` | 0005 |
| `identity_issuance_hourly` (I) | (`hour` ms at the UTC hour, `kid`) PK, `count`: tokens signed per key and hour (the KMS reconciliation, build step 7); 24 months | 0008 |
| `identity_usage` (I) | (`app_id` → apps, `day` `YYYY-MM-DD` UTC) PK, `tokens`: the spec's `usage.identity_tokens`, kept out of the legacy `usage` table batch C's 0007 drops; 24 months | 0008 |
| `scopes` (C) | `scope_id` PK, `org_id`, `environment` `test`/`live` (fixed: a trigger refuses a change), `first_session_at` ms (NULL until the first session-pool relay attempt), `created_at`, `assigned_at` ms (the last org change) | 0006 |
| `apps` (added, C) | `org_id` (default `org_legacy`; a trigger keeps it equal to its scope's), `suspended_by` 0..7 (bitmask; a trigger sets `status` from it), `origins_version`, `settings_version` (compare-and-swap counters), `logo_key`, `deleted_at` (soft delete); indexes `apps_org_id` and `apps_platform_org_id` (`org_id`, `id`, partial: `created_by_kind = 'platform' AND deleted_at IS NULL`, so only the platform's reach can use it; 0055, the platform usage report's walk, PR 505's review). Inserting an app needs its `scopes` row in its org with the environment its key's prefix names (trigger); changing one app's `org_id` or `scope_id` alone is refused, moving a scope's org moves all its apps | 0006, 0055 |
| `app_keys` (C) | `id` PK (`key_…`; `key_legacy_<app id>` for the key each app had before 0006), `app_id`, `key` UNIQUE, `created_by`, `created_at`, `revoked_at` (may be in the future), `revoked_by`; the insert trigger needs the app and the prefix of its scope's environment | 0006 |
| `app_origins` (added, C) | `active_from` ms (NULL: not announced, never matches; 0: migrated), `change_id` → `guarded_changes.id` | 0006 |
| `platform_keys`, `platform_orgs` (D918) | `platform_keys`: `id` PK (`pkc_…`), `org_id`, `label` (1–40), `alg` `ES256`, `public_key` BLOB(65, 0x04…) UNIQUE, `thumbprint` UNIQUE, `scopes_json` (1–2 test scopes of the org: insert trigger), `status` `awaiting_acceptance`/`pending`/`active`/`cancelled`/`revoked`/`expired` (moves forward only: trigger), the registrant (`proposed_by_kind` `member`/`hana`, `proposed_by`, `proposer_sub`, `proposer_email_key`, staff's `proposer_email` and `proposal_note`), the acceptance, `notified_at`, `unconfirmed_active_from` (≥ `notified_at` + `min_delay_ms`; fixed once written), `active_from`, `expires_at`, `four_eyes` and `min_delay_ms` (written once), the confirmation (`confirmed_kind` `confirm`/`acceptance`, by, sub, email key, at; written once; four eyes in a CHECK), `cancel_token_hash`, `revoke_link_hash` + `revoke_link_until`, the cancel and revocation, `end_request_id`, the notices' marks, `last_used_at` (P3), `request_id` UNIQUE; triggers `platform_keys_insert`, `_fixed`, `_confirm_fixed`, `_not_early` (no earlier `active_from` without a confirmation), `_status_moves`, `_no_early_delete` (60 months after it stopped). `platform_orgs`: `org_id` PK, `enabled`, `frozen`, the quotas (`max_apps` 10, `creations_per_day` 5, `proposals_per_day` 30; for P4), `set_by`, `set_at`, `version`, `frozen_at` (every freeze's time; CHECK: a frozen row has one; an unfreeze waits 10 minutes from it), `review_json` (the switch-on's review). `platform_keys` also: `notice_failures`, `notice_failed_at`; CHECKs that four eyes' confirmation and a staff acceptance carry their email keys, that `active`/`expired` carry `active_from`, and that `expires_at` = `active_from` + 365 days; `_life_fixed` (a key's dates fixed once in force); triggers `_announced_now` (the first announcement never more than 5 minutes back by the database's clock, its wait from the database's now less 2 minutes), `_active_on_time` (`active` without a confirmation never before its date, plus 2 minutes), `_no_replace_update`, and the insert trigger refusing any id, public key, thumbprint or request id already held (no `INSERT OR REPLACE`). `platform_orgs` triggers: `_insert` (never replaced, never inserted with the switch on), `_org_fixed` (no row moved to another org), `_switch_on` (only with a review naming exactly the org's current keys, key expiry by the database's clock, never while frozen). A rebuild of either table must create every one of 0028's triggers again (its header names them). Nothing outside reads them; no trigger of 0028 reads the ledger's tables | 0028 |
| `platform_requests` (D929) | `org_id`, `idem_hash` (sha256 of the Idempotency-Key, hex; PK with `org_id`), `key_id`, `method` `POST`, `path` (as sent), `body_sha256`, `request_id` UNIQUE (the ledger row's `pf_…`), `at`; index `at`. One row per platform write that committed, in its batch: a retry within 7 days is told from another call. Its insert trigger wants a ledger row of that key with that request id and refuses a replacing insert; no update; no delete within 7 days; purged after 7 days by `AdminRpc.purgePlatformCalls` (`platformRequests`) | 0033 |
| `platform_origin_waits` (D929) | `change_id` PK (`gc_…`), `app_id`, `origin`, `key_id` (the proposing key), `min_delay_ms` (≥ 60 000: the wait from the announcement, 24 h outside `local*` test envs), `unconfirmed_active_from` (written once by the ack: at least the wait from the database's now), `at`. One per web address the platform proposed, written before its guarded change (whose insert trigger wants it); with the triggers of 0033 on `guarded_changes` and `app_origins` it holds the earliest time such a web address comes into force: never sooner, no waiver, no expedite, announced once and never back-dated (5 minutes' grace), recorded `active` only once due, never deleted while waiting, a cancelled one never back, never replaced. Goes with its change (an AFTER DELETE trigger). Not a column of `guarded_changes`: `ledger-check` holds that table's shape | 0033 |
| `origin_confirmations` (D931) | `change_id` PK (`gc_…`), `app_id`, `origin`, `proposal_request_id`, `request_id` (the confirmation's ledger row), `confirmed_by_kind` `member`/`hana`, `confirmed_by` (the console user id or the Access subject), `confirmed_sub` (a member's step-up `sub`), `confirmed_email_key`, `token_sha256` (sha256 of the step-up token, never the token), `step_up_id` (the console action), `reason` (a staffer's, ≥ 20), `confirmed_at`, `notice_at`, `removal_token_hash` UNIQUE + `removal_until` (= `notice_at` + 7 days); indexes on `request_id`, the unnoticed and `confirmed_at`. One per confirmed change: the only record that lets `active_from` come before its earliest time (to the confirmation's time). Insert trigger: the confirmer's own `origin.confirmed` ledger row, never back-dated, no notice yet, a waiting announced platform proposal (a member confirming, the app in the key's reach, the key not revoked nor expired, the switch on) or a four-eyes staff proposal (another Access subject and email for a staffer), never by its proposer, the org not frozen, the app not deleted nor suspended by Journear; one token one set. Fixed but for its notice (once); kept while its change exists; goes with it | 0034 |
| `staff_origin_waits` (D931) | `change_id` PK, `app_id`, `origin`, `proposed_by` (the Access subject), `proposer_email_key`, `min_delay_ms` (≥ 60 000), `unconfirmed_active_from` (written once by the ack), `at`. A staff `origin_add` on a platform-created app or a scope marked as shared needs it (trigger); with 0034's triggers on `guarded_changes` and `app_origins`: no waiver or expedite, announced once with its earliest time, never in force sooner unless confirmed, never back, never replaced or deleted while waiting. 0034 also replaces 0033's `guarded_changes_platform_not_early` and `app_origins_platform_not_early*` (a confirmation's time is the one earlier time allowed) | 0034 |
| `app_keys` (indexes, P4) | `app_keys_app_recent` (`app_id`, `created_at` DESC, `id` DESC): the platform view's 20 newest keys; `app_keys_app_revoked` (`app_id`, `revoked_at`): the key writers' unrevoked and in-grace keys. Revoked keys are kept, so neither read grows with them (D929) | 0033 |
| `apps` (added, P4) | `partner_bit_by` `'member'`/`'platform'`/NULL: who holds the partner suspension (bit 4); NULL with bit 4 set (as every suspension before 0033) reads as a member's. Never set while bit 4 is clear (triggers on update and insert); a replacing insert can't change it, nor `created_by_kind` | 0033 |
| `platform_calls` (D927) | `seq` PK, `at`, `org_id`, `key_id` (`pkc_…`), `method` `GET`/`POST`, `route` (the template, `/v1/platform/…`), `app_id`, `status`, `code`, `request_id`, `ip_prefix` (CHECKs on each); indexes (`org_id`, `seq`) and `at`. One row per platform request authenticated and admitted ("Platform API"); append-only (triggers `platform_calls_no_replace`, `_no_update`, `_no_early_delete`: kept 13 months), purged monthly by `AdminRpc.purgePlatformCalls`. Nothing else reads it; no trigger of it reads another table. No secret, signature, nonce or body | 0032 |
| `partner_labels`, `label_changes`, `label_controls`, `label_control_log` (D894) | An entry (`pl_…`: org, scope, removed, staff switch with its version); its versions (`lc_…`: the text as proposed, `doc_schema`, `doc_sha256`, `doc_bytes`, `context_key`, `apps_json` (1–8 live apps of the scope and org, trigger), `previous_id`, `status` `pending`/`active`/`cancelled`/`lapsed`/`blocked`/`ended`, the proposer and its step-up `sub`, `notified_at`, `active_from`, `cancel_token_hash`, allow, block (note, `was_live`), cancel and end fields with `end_reason`; what it says is fixed by trigger, kept 60 months); the switches (`'*'` or an org: `labels_off`, `review_required`, `version`) and their append-only log; `scopes.labels_version`; `security_events` kinds `label_proposed`, `label_blocked`, `label_live` | 0025 |
| `guarded_changes` (C) | `id` PK (`gc_…`), `app_id`, `kind` `origin_add`/`policy_set`/`raw_sign_on` with its `origin` or `policy_json` + `policy_id`, `status` `pending`/`active`/`cancelled`/`ended`, the proposer (`member`/`hana`/`system`/`platform`, id, step-up `sub`, time, country; the kind held by the triggers `guarded_changes_proposer_kind` on insert and `guarded_changes_proposer_kind_update` on an update of it since 0027, D916: a new kind is a trigger change, never a rebuild; nothing proposes as `platform` yet), `waiver` `loopback`/`no_session`, `notified_at`, `active_from`, `cancel_token_hash`, `activated_recorded_at`, expedite and end/cancel fields, `request_id`; indexes by app and status, unnotified, due | 0006, 0027 (rebuilt: every row, index and trigger kept) |
| `app_changes` (C) | `seq` PK, `at`, `org_id`, `app_id`, `scope_id`, `kind`, `detail_json` (valid JSON, allowlisted fields), `actor_kind` `member`/`hana`/`system`/`link`/`platform` (the trigger `app_changes_actor_kind` since 0027, D916, was a column CHECK; `platform` is a network's platform key, its id the key's `pkc_…`, and nothing writes it yet), `actor_id`, `actor_sub`, `request_id` UNIQUE. Append-only: UPDATE refused, DELETE refused until a row is 60 months old, an insert with a request id or `seq` already recorded refused (so `INSERT OR REPLACE` can't rewrite a row: `app_changes_no_replace`, 0027) (triggers). 0006 wrote one `migration.baseline` row per app (its origins, stored policies as stored, raw-signing values, suspension). 0027 rebuilt it keeping every row and its `seq` (the admin feed reads `changesSince(seq)`) | 0006, 0027 |
| `security_events` (C) | `id` PK, `detected_at`, `kind` `drift`/`breaker`/`owner_cap`/`owner_allowance_low`/`home_budget_high` (0018, D541: `{day, derives, ceiling, thresholdPct}`, counts only)/`near_relay_budget_high`/`near_relay_balance_low` (0020, D736: amounts and the relay account, "NEAR relay")/`evm_relay_budget_high`/`evm_relay_balance_low`/`evm_relay_stuck`/`evm_relay_receipt_odd`/`evm_relay_nonce_taken`/`evm_billing_late` (0022, D848, D852: amounts, chain ids and the relayer's address, "EVM gas sponsorship")/`neon_compute_high` (0023, D872: `{month, threshold, hoursUsed, allowanceHours, computeUnits, estimate: true}`, once per month and threshold, 70 and 90)/`platform_quota`/`platform_auth_failures`/`link_lookup_volume` (0027, D916: the platform API's and the linking view's; the linking view writes it since D925: `{limit: 'member_hour' \| 'org_day' \| 'org_week', windowStart, windowMs, threshold}`, an org's with `org_id`, a member's with no `org_id` and `memberId`, `crossedInOrg`; written by the first look-up past the threshold whose write succeeds, its id deterministic per window)/`shared_wallet_policy`/`shared_scope_unmarked` (0027, D916: D915's drift findings, with the `drift` finding's detail)/`home_address_mismatch` (0037, D967: Passport Home's report of an address on record that differs from the wallet's own, `{supportId, day, chains, outcome, path, source}`, no address; one a person, wallet, UTC day and outcome)/`passkey_first_time_high` (0039, D972: an app past 80% of its hourly first-time passkey limit, `{window, windowStart, max, thresholdPct}`, one an app and clock hour)/`passkey_verifier_mismatch` (0039, D972: the contract refused a passkey proof the API accepted, `{nearTx, overThreshold, threshold, stopped}`, one a transaction; nothing of a proof in either)/`sessions_floor_raised` (0050, D1077: the owner's "end every session" time rose and the sweep finished, `{signer, fromMs, toMs, sharesEndedThisRun}`, one a signer and value)/`usage_rollup_stale` (0054, D1132: no good per-app usage roll-up for 6 hours, `{lastOkAt, failingSince, hours, code}`, one a stretch of failures), org/app/scope, `detail_json`, `notified_at`. Every writer's id is deterministic and its insert ignores a repeat of that id only (`ON CONFLICT (id) DO NOTHING`, never `INSERT OR IGNORE`): a row the CHECK or a NOT NULL refuses (a kind before its migration) is an error, which a best-effort alert logs (its request or job goes on) and a write the event belongs to (a label version's, the drift checks') fails with. `issuer_key_missing` and `issuer_key_proposals` the same on their keys; a source test lists the only `INSERT OR IGNORE`s left, the NEAR relay's and EVM sponsorship's billing records | 0006, 0018, 0020, 0022, 0023, 0024, 0025, 0027, 0037, 0039, 0050, 0054 |
| `passkey_seen` (D972, 0039) | (`app_id` → apps, cascade; `key_hash`) PK, WITHOUT ROWID; `key_hash` = hex sha256(`"hana-id/api/passkey-seen/v1"` ‖ 0x00 ‖ app id ‖ 0x00 ‖ hex of the passkey key's fingerprint), 64 lowercase hex (CHECK): no fingerprint, `sub`, credential id or key is stored; `first_ok_at`, `first_ok_day` (`YYYY-MM-DD`, UTC, CHECK), `returned_at` (NULL until the first success on a later UTC day). Written after a passkey login succeeds; read to tell a first-time proof | 0039 |
| `passkey_relay_stops` (D972, 0039) | `app_id` PK → apps (cascade), `stopped_at`, `mismatches` (≥ 0, default 0: a person's row), `expires_at` (null: until deleted; else after `stopped_at`). A row stops the app's passkey relays (`503 passkey_relays_stopped`) while `expires_at` is null or ahead. Written by a person (`operations.md` "Passkey brakes": the staff commands `passkey:stop:set` and `passkey:stop:clear` take a required `--reason` and write, in the same write, an `app_changes` row `passkey.stop_set` / `passkey.stop_cleared` with detail `{ reason }`, which the partner reads as "Journear paused passkey sign-in for this app. Other ways to sign in still work. Reason: …" / "Journear turned passkey sign-in back on for this app. Reason: …", D1005; clearing a stop that was not in force writes none); the automatic stop (one hour, only for the contract's own passkey refusals) writes none until the contract piece lists them | 0039 |
| `neon_compute` (D872) | `month` (`YYYY-MM`, UTC) PK, WITHOUT ROWID; `first_at` (the month's first noted wake-up: after the 1st in the month counting began), `closed_ms` (the closed awake windows' total), `win_start`, `win_end` (the open window: a wake-up's opening to 5 minutes after its close), `windows`, `alerted` (0, 70, 90), `updated_at`: one row a month, one UPSERT per usage-ledger wake-up, only with `NEON_PLAN` (`apps/api/src/usage/neon-compute.ts`). No user data; kept | 0023 |
| `neon_admin_runs` (D872) | `key` PK (`cron.last_run`, `ledger_cron.last_run`, `ledger.health`), `value_json` (≤ 4096, JSON), `updated_at`, WITHOUT ROWID: the admin crons' records as handed over by `AdminRpc.neonWake`, for the System status page | 0023 |
| `near_relay_billing` (N, D863) | (`network`, `tx_hash` base58) PK, WITHOUT ROWID; `org_id`, `app_id`, `environment`, `kind` `delegate`/`activation`, `relay_code`, `outcome` `pending`/`executed`/`failed`/`not_executed`/`unknown`, `had_failed_receipt`, `figures_from`, `block_hash`, `block_height`, `block_time`, `gas_burnt`, `tokens_burnt`, `attached_yocto`, `receiver` (a delegate's contract; NULL for an activation), `methods_json`, `relayer_pk`, `relayer_nonce`, `created_at`, `final_at`, `mirrored_at`, `tries`, `next_try_at`; indexes: the to-do list (`next_try_at` where not copied), the key's nonces |
| `evm_sponsor_billing` (X, D852) | (`chain_id`, `record_key`: the transaction hash, or `send:<id>` for a charge without one) PK, `send_id` UNIQUE (no foreign key), `org_id`, `app_id`, `environment`, `tx_hash`, `block_number`, `block_timestamp`, `outcome` `executed`/`reverted`/`not_executed`/`cancelled`/`mined`/`lost`/`consumed_elsewhere`, `gas_used`, `effective_gas_price_wei`, `execution_wei`, `l1_fee_wei`, `operator_fee_wei`, `total_cost_wei`, `settled_wei`, `call_count`, `targets_json`, `with_setup`, `created_at`, `settled_at`, `mirrored_at` (copied to the ledger). No personal data; never pruned, not erased with a user. Not live | 0022 |
| `evm_sponsor_sends` (X, D848) | `id` PK (`es_` + 32 hex), `app_id`, `chain_id`, `account` (EIP-55), `user_id` → end_users ON DELETE CASCADE (NULL without a directory user), `digest`, `execute_nonce`, `tx_hash`, `relayer_nonce`, `reserved_wei`, `settled_wei` (decimal strings), `tx_hashes` (JSON, every hash the relayer reported, ≤ 80), `deadline`, `gas_limit`, `fee_cap_wei`, `l1_bound_wei`, `op_bound_wei`, `replay`, `call_count`, `targets_json`, `with_setup` (the batch's shape, for its billing record), `status` `sending`/`sent`/`executed`/`reverted`/`not_executed`/`mined`/`timeout`/`unknown`/`refused`/`lost`/`consumed_elsewhere`, `request_id`, `created_at`, `updated_at`; indexes (`chain_id`, `digest`, `created_at`), `account`, `user_id`, (`app_id`, `created_at`), the open rows, `created_at`. One row per sponsored send that reached the reservation; read for a copy's answer and by the reconciler; erased with the user (cascade; `uid-erase` by ids and addresses); pruned after 24 months. Not live | 0022 |
| `org_security_contacts` (C) | (`org_id`, `email` lowercased) PK, `added_by`, `added_at` | 0006 |
| `session_markers` (C) | `app_id` PK → apps, `first_at` ms: written once, when the relay of a session-pool request on a scope with no `first_session_at` settled; the `no_session` waiver's sign besides `first_session_at` (D220). No user data | 0009 |
| `apps` (added, H2, 0016) | `first_login_at` ms or NULL: the app's first successful login (Google or email), written once by `markFirstLogin` while the gate read it as NULL; no write after that. NULL hides the app from anyone but its scope's own users in `GET /v1/home/apps` (D462). Backfilled from session markers, vault shares, user events, identity tokens and email sessions |
| `apps` (added, L) | `login_methods` `'google'` (default) / `'email'` / `'google,email'` / `'google,passkey'` / `'google,email,passkey'` (CHECK): the sign-in methods the app offers (read only by `GET /v1/app`, for email tokens and for passkey proofs at `POST /v1/login`, never in the gate; the email issuer reads it too). The console shows and sets only its Google and email part; a partner's change, and email's kill switch, keep a `passkey` in it, and the ledger row names the part the partner set. Only staff write `passkey` (`admin app:settings <app> --passkey on|off --reason …`, D1069: a `pk_test_` app with Google, in a dev env on testnet whose manifest has the `passkey` block; one guarded write with an `app_changes` row `passkey.login_on` / `passkey.login_off`, detail `{ loginMethods, reason }`, which the partner reads); the console's switch is piece 7 | 0010; 0048 (passkey-spec.md piece 6, P5-a: the two passkey values; the column replaced, not `apps` rebuilt, as 0046 did, so it is now `apps`' last column and no row of any table changes) |
| `email_usage` (L) | (`app_id` → apps, `day` `YYYY-MM-DD` UTC) PK, `email_sessions`, `links`: email logins and new links per app and day, as `identity_usage`; copied hourly to the ledger's `usage.email_counts` (D233) | 0010 |
| `end_users` (W) | `user_id` PK (the internal id: `hu_` + 26 Crockford base32 characters of the uid of the account root, D312; staff only), `token_sub` (the User ID partners see: the identity token's `sub` on the scope's `'scope'` apps, `u1_…`, 25 characters; unique, D346; an `'app'` app's own is in `end_user_apps`, D919), `support_code` (the Support ID's 8 characters: Crockford base32 of the first 5 bytes of `token_sub`'s 16; indexed), `scope_id`, `created_at` (MIN), `last_seen_at` (MAX); indexes by scope and by recency, ties by `token_sub`. Personal data (pseudonyms per scope) | 0011 |
| `end_user_wallets` (W) | (`user_id` → end_users, `chain` `stellar`/`evm`/`near` (0019, D756)/`solana` (0052, D1099)/`sui` (0053, D1103), `address`: 42 to 64 characters, a NEAR implicit account id 64 lowercase hex; a Solana address 32 to 44 base58 characters; a Sui address exactly 66, `0x` and 64 lowercase hex) PK, `key_index`, `first_seen_at` (MIN), `last_used_at` (MAX: the last login that recorded it; both are the client's `issuedAtMs`, ±5 min, so never a basis for a choice); index on `address` (a Stellar or EVM address may be under several users: a reused key); unique `end_user_wallets_one_near` on (`user_id`, `key_index`) where `chain = 'near'` (D762), and `end_user_wallets_one_solana` where `chain = 'solana'` (D1099), and `end_user_wallets_one_sui` where `chain = 'sui'` (D1103) | 0011, 0019, 0052, 0053 |
| `end_user_identities` (W) | (`scope_id`, `identity_key` hex) PK, `user_id` → end_users (indexed), `provider`, `sub` (NULL for a member seen only on chain; indexed), `role` `root`/`member`, `status` `active`/`pending`/`unlinked`/`cancelled`, `effective_at` (a member's link; pending reads as active once passed), `first_seen_at`, `observed_at` (a write lands only when no older than the row's). Holds Google and email `sub`s: staff only; `ConsoleRpc` never selects `sub` or `identity_key` | 0011 |
| `scopes.app_user_ids`, `apps.created_by_kind` (D915) | `app_user_ids` 0/1 (default 0; CHECK): the scope is shared by several partners' apps (`AdminRpc.setScopeAppUserIds`); trigger `scopes_app_user_ids_one_way` refuses 1 → 0, `scopes_app_user_ids_no_policy` refuses 0 → 1 while an app of the scope that isn't deleted has `auto_approve_policy`, `auto_approve_pending` or an open `policy_set` (migration 0027 re-creates it word for word around its `guarded_changes` rebuild), `scopes_app_user_ids_test_only` and `scopes_app_user_ids_insert` refuse a mark on a live scope, `scopes_app_user_ids_insert` also an insert that would replace a marked row unmarked (`INSERT OR REPLACE`, an upsert), `scopes_app_user_ids_no_delete` deleting a marked row. `created_by_kind` `'hana'` (default) / `'platform'` (CHECK; console-core `APP_CREATOR_KINDS`): who created the app; `apps_created_by_kind_fixed` refuses a change. Nothing writes `'platform'` until the platform API (spec piece P4). Read in every app read (`APP_COLUMNS`), so the migration goes before the API | 0026 |
| `apps.user_ids` (D919) | `'scope'` (default) / `'app'` (CHECK; core `APP_USER_ID_MODES`): which User ID the app gives its users (the identity token's `sub`, the session answers' `supportId`). Written once at creation by `INSERT … SELECT` of the scope's mark (`AdminRpc.createApp`, `admin app:create`): `'app'` on a scope with `app_user_ids` = 1, `'scope'` otherwise. Triggers: `apps_user_ids_insert` refuses an insert whose mode isn't the mark's (the default on a marked scope included, a missing scope row, and a replacing insert or upsert that would change an existing app's mode or, for an app whose mode isn't `'scope'`, its scope), `apps_user_ids_fixed` any change, `apps_app_ids_scope_fixed` a change of `scope_id` for any app whose mode isn't `'scope'`, `apps_user_ids_no_delete` a hard delete of such an app or of any app on a marked scope (apps are only soft-deleted). `createApp`'s commit predicate holds the mark it read (a mark set in between: `version_conflict`), and its `app.created` ledger row records `userIds`. Every app that existed before 0030 is `'scope'`. Read in every app read (`getAppByKey`, `APP_COLUMNS`), so the migration goes before the API; `getApp` answers `userIds` | 0030 |
| `end_user_apps` (W, D919) | (`user_id` → end_users `ON DELETE CASCADE`, `app_id` → apps `ON DELETE CASCADE`, as `name_shares`) PK, `app_sub` (`u<digit>_…`, 25 characters: the User ID that app gives the person, `u1_` today, a `u2_` re-key allowed; indexed), `support_code` (8 Crockford characters; indexed), `first_seen_at`, `last_seen_at` (MIN and MAX of every write; both IDs rewritten with every write, from the env's key); `app_id` indexed (a soft delete cascades nothing: the rows outlive an app's deletion by 30 days). Which apps of a marked scope a person signed in on, with that app's IDs (the scope-level ones for a `'scope'` app): upserted in the directory's batch after `/v1/login` (`syncAfterLogin`, and the linked login's `syncAccount`) and `/v1/wallets/record`, by an `INSERT … SELECT` that writes only for an app of a marked scope and picks the ID by the stored mode (7 rows read on a marked scope, 3 elsewhere: pinned in `app-user-ids.test.ts`); trigger `end_user_apps_insert` refuses a row for an app not on the person's scope or a scope not marked. Nothing is backfilled. Purged with the person (`purgeDirectory`, the erase script) and 30 days after the app's deletion. Personal data, as the directory; no Google `sub`, email or address | 0030 |
| `end_user_apps_user_recent` (D925, after PR 153's review) | Index `(user_id, last_seen_at DESC, app_id)` on `end_user_apps`: a person's apps newest first, so the linking view's and the staff lookup's per-person lists stop at their 100-app cap. Additive, no row written; the API works without it (a person on many apps then costs a sort) | 0031 |
| `apps.mainnet_demo` (D428) | 0/1, default 0: Hana staff's switch for the mainnet demo exception to D39 (`AdminRpc.setMainnetDemo`, `admin app:settings --mainnet-demo`); triggers `apps_mainnet_demo_test_only_insert`/`_update` refuse 1 for an app whose scope isn't `test` | 0013 |
| `user_events` (D428, D430) | `id` PK, `kind` `key_exported`/`mainnet_signature`, `app_id` (NULL only for a `key_exported` row, a Hana Home derive: D520, 0018), `scope_id`, `user_id` (`hu_…`; required for both kinds), `chain` (`stellar`/`evm`, and `near` for a `key_exported` row only since 0019, D759, `solana` and `sui` for a `key_exported` row since 0052 (D1099) and 0053 (D1103), and on a `mainnet_signature` row too since 0061 (M3b); never `near` on a signature, D726), `network` (EVM chain ID, `pubnet`, or `mainnet` for Solana and Sui), `address` (a signature's wallet: Solana 32 to 44 characters, Sui exactly 66, the others 42 to 56, since 0061), `usd_micros`, `request_id`, `at`; indexed by user, by address and by app. No key, token, signature, bytes or path. Personal data (an internal id or an address with times): kept 24 months, and no longer than its scope's wallet directory (the monthly job's `AdminRpc.purgeUserEvents`); an erasure request (`uid-erase`) deletes the user's rows by internal id and by each of their wallet addresses (D433) | 0013, 0019, 0052, 0053, 0061 |
| `home_usage` (D523, D540, 0018) | `day` PK (`YYYY-MM-DD`, UTC), `unrecorded` (those held to the 20% share, D540), `derives` (Home derives of that day): incremented atomically by `POST /v1/home/login` right before it relays, refused at `HOME_DERIVES_PER_DAY`. A count only, one row a day: nothing personal |
| `apps` (added, I) | `identity_email` `'off'` (default) / `'on_request'` / `'at_login'` (CHECK): when Hana asks a user to share their address with the app (D411). Read beside the gate (`GET /v1/app`, the mint, the consent endpoints; an API before 0014 reads `'off'`), written by `updateSettings` and `app:settings --identity-email` | 0014 |
| `home_profiles` (D714, 0021) | (`provider`, `sub`) PK (a sign-in identity, as `end_user_identities` keys it), `given_name`, `family_name` (each NULL or 1–50 characters, at least one set; `normalizeProfileName`'s values), `updated_at`. Written only by `POST /v1/home/profile`; deleted by "Remove my name" and by `uid-erase` once the identity is seen in no other scope |
| `name_shares` (D714, 0021) | (`app_id` → apps, `user_sub` `u1_…`) PK, `provider`, `sub` (the identity whose name is shared; no copy of the name), `via` `own`/`member`, `shared_at`; indexes on (`provider`, `sub`) and `user_sub`. Read by the mint, the console's Users reads and Home; counted only while `LIVE_NAME_SHARE` holds. Deleted with the profile, by "Stop sharing", by `uid-erase`, and by the retention job 30 days after the app's deletion |
| `email_consents` (I) | (`app_id`, `user_sub` `u1_…`, `email_mac` BLOB(32)) PK, `state` `granted`/`declined`, `email` (the shared copy: set exactly while `granted`), `scope_id`, `decided_at`; indexes on `user_sub` and (`email_mac`, `state`). `email_mac` = HMAC-SHA256(`EMAIL_CONSENT_KEY`, `"hana-id/email-consent/v1" ‖ 0x00 ‖ lowercase address`). Personal data: read by the mint and `ConsoleRpc` (granted rows of the org's live apps), deleted by `uid-erase` and 30 days after the app's deletion (`purgeDirectory`) | 0014 |
| `vault_shares` | `share_id` BLOB(16) PK, `app_id`, `session_pk` BLOB(32) UNIQUE, `path_hash` = sha256(path), `partner_origin`, `share_enc` = iv ‖ AES-GCM(KEK, K_s, aad = share_id ‖ app_id ‖ session_pk), `kek_id`, `counter`, `created_at`, `idle_until`, `abs_expires_at`, `revoked_at`, `device_label` (0017: a coarse "Chrome on macOS", or null, D512), `last_opened_at` and `last_approved_at` (0038, D971: unix ms on the API's clock or NULL; the sign-in and each page load's unlock, and the sign-in, each approved signature's touch and each Allow; written only inside the share's own INSERT and counter UPDATEs), `revoked_key` and `revoked_pk` BLOB(32) or NULL (0044, D996: the values of the record of revoked shares; nothing reads them since D1014 and this API writes neither, so they are NULL for every share it makes; the values of older shares go with their rows), `session_opened_at` (0050, D1077: the session's open time on the chain's clock from `get_session_opened`, or NULL for a share made before 0050 or when the read failed; written only by the INSERT), `session_checked_at` and `session_check_counter` (0060, D1162 part B: when, on the API's clock, and by which counter move an unlock or wake last claimed the background `get_session` read; NULL until the first claim, `created_at` standing for it; written only inside the unlock's and wake's counter UPDATE); indexes (`app_id`, `path_hash`), `abs_expires_at`, `kek_id`, `path_hash` (0017). Its trigger `vault_shares_revoked_record` (0044) was dropped by 0047 (D1014) | 0003, 0017, 0038, 0044, 0047, 0050, 0060 |
| `sessions_floor` (0050, D1077) | `signer` TEXT PK (the contract account), `floor_ms` (≥ 0: the highest `sessions_valid_from_ms` read; only ever raised), `checked_at` (the last good read, API clock), `swept_ms` (≥ 0, default 0: the floor the sweep last finished for). One row per signer, written by the minute's cron, staff's refresh and a stale request's own read | 0050 |
| `app_usage_days` (0054, D1132) | (`app_id` `app_…`, `period` a UTC day `YYYY-MM-DD` or month `YYYY-MM`) PK, `org_id`, `scope_id` (the app's, when written), nine counts (`sign_ins`, `wallet_opens`, `unlocks`, `sign_outs`, `new_users`, `active_users`, `identity_tokens`, `rejected`, `errors`: integers 0 to 10^12), `failures_json` (a JSON object of code → count, ≤ 2,048 characters: the 30 largest codes, the rest under `other`), `computed_at` (API clock of the run that wrote the figures), `final` 0/1; index `period`. The per-app usage roll-up's copy of the ledger (`usage/rollup.ts`, the hourly cron), for platform-made live apps of orgs whose switch is on; a day final from D + 3, a month from the 4th of the next. Triggers: a final row is never updated or replaced (`_final_kept`, `_no_replace`), `app_id`, `org_id` and `period` never change (`_keys_fixed`), a delete only of a day or month older than 25 months, or of an app deleted 30 days ago, by the database's clock (`_no_early_delete`); purged monthly by `AdminRpc.purgeUsageDays`. Read by the platform usage report ("Platform usage report" above), never by billing. Counts only: no uid, User ID, address or token | 0054 |
| `usage_rollup_state` (0054, D1132) | `id` = 1 PK, `ok_at` (the last good roll-up run's time, or NULL), `failing_since` (the first failure since it, or NULL), `last_code` (`[a-z0-9_]`, ≤ 64: the last failure's code, lower-cased), `created_at` (the row's creation: the migration inserts it, so a stretch before any good run starts there), `updated_at`. Written by each run; the stale notice and the :15 check read it | 0054 |
| `one_wallet` (0062, D1231) | the switch: `id` = 1 PK, `state` `off`/`report`/`closing`/`on` (starts `off`), `changed_at`, `changed_by`, `ready_at` (the first `on` since the last reset, or NULL). Can't be deleted; no row, or a failed read, opens no new wallet. Changed by `admin <env> one-wallet:*` only |
| `one_wallet_changes` (0062) | one line per change: `at`, `action`, `from_state`, `to_state`, `scope_id`, `actor`, `reason`, `request_id`. Append only (triggers) |
| `one_wallet_scopes` (0062) | `scope_id` PK, `at`, `how` `created` (written with the scope while the state is `on`) or `staff`: every wallet of the scope is known to the check. No row: older, so NEAR is read too |
| `one_wallet_unchecked` (0062) | the sign-ins relayed without a check: `mark_id` PK, `scope_id`, `provider`, `sub`, `at`, `token_end_ms`, `copied_at`. Deleted if the attempt certainly sent nothing; 400 days after its copy otherwise |
| `one_wallet_hours` (0062) | (`hour_ms`, `who`, `metric`) PK, `count`; `who` an app (`new` logins sent, `link` sign-ins added with `/v1/link`, `refused:<reason>` and `would:<reason>` of both, at most one `would:` per attempt, `listed` those sent without a mark) or a scope (`unknown`; `link_waits`, the marks of links that went out and wait their day, under the hour the :31 job counts them in). 400 days |
| `one_wallet_import` (0062) | `id` = 1 PK, the last directory row sent (`scope_id`, `identity_key`) and its time (`row_at`) |
| `passkey_late_outcomes` (0051, D1097) | `near_tx` TEXT PK (the public transaction hash, 1 to 64 characters), `queued_at` (API clock), `relayer_pk`, `relayer_nonce` (decimal; NULL in a row the request made), `answered` (the relayer's answer code, never the contract's text), `ticket` (JSON ≤ 2,048, NULL in a row the request made: the app or null for Home, `requestId`, `endpoint`, `rpId`, `origin`, `pairWasInForce`, `lease` {`id`, `ipLimiter`, `slotLimiter`: Durable Object ids}; no proof, token, key, `sub` or IP address), `state` `pending`/`on_time`/`recorded`/`no_verdict`/`gave_up`/`unreadable` (default `pending`), `attempts` (≥ 0: reads that found no outcome yet), `dropped_seen` (≥ 0: runs that found it unknown with the key's nonce past it), `judge_next` (0/1: read, its judging waits for the next run's budget), `settled_at`; indexes `(state, queued_at)` and `(queued_at)`. Written by the relayer object for a passkey relay's failure that may have run (`ON CONFLICT DO NOTHING`), taken by the request that heard it (`on_time`) or by the cron (one conditional UPDATE each); deleted 7 days after `queued_at` |
| `revoked_shares` (D996; retired, D1014) | `share_key` BLOB(32) PK, `app_id` → apps ON DELETE CASCADE, `masked_pk` BLOB(32), `revoked_at`; WITHOUT ROWID; indexes `revoked_at`, `app_id`. **Empty since 0047**, which deleted every record; written by nothing and read by no code of this build. Kept only so an API from before D1014 still runs (its lookup finds nothing, its cron's delete succeeds); dropped with the two columns above by a later migration | 0044, 0047 |
| `vault_consents` (H4) | `consent_id` BLOB(16) PK, `app_id` (cascade), `share_id` BLOB(16) or NULL in `'none'` mode (no foreign key: a consent whose share row is pruned reads `revoked`), `session_pk` BLOB(32), `path_hash` = sha256(path), `partner_origin`, `policy_id` BLOB(32), `label` (the policy's, ≤ 80 chars, text only), `granted_at`, `expires_at`, `revoked_at`, `revoked_by` `device`/`home`/`share`; partial UNIQUE (`session_pk`) where not revoked (one active consent per session key); indexes `path_hash`, `expires_at`, partial `revoked_at`. No `sub`, address, key or token | 0017 |

## Cron (`* * * * *`)

One trigger every minute since D1077 (every 15 min before; the free plan allows 5 cron triggers per account; this keeps
the API at one). Each run is one invocation with the free plan's 50 outside calls, so the jobs are spread over the
hour's minutes (D1141; `cron-schedule.ts`) and no minute's worst case passes 40 (docs/operations.md "The API cron's
call budget"): the issuer keys at :00, :15, :30 and :45 (`isQuarterHourRun`); the NEAR relay's billing and EVM
sponsorship's relay check at :01, :16, :31 and :46 (`isBillingRun`); the usage ledger's partitions and copies at :01
(`isUsageRun`); the one-wallet job at :31 (`isOneWalletRun`); the owner pool's allowance and the relay funds at :05 (`isSafetyRun`); "the same hourly run" below is
minute 10 (`isHourlyRun`); the late outcomes every minute but the issuer and billing ones (`isLateOutcomesRun`). None
runs more often than before; they all need the one-minute trigger (a run from any other schedule logs
`cron_trigger_unexpected`, error). A call the platform refuses (`fetch()` itself throws "Too many subrequests": the
invocation's subrequests spent) is never a failover and never marks an endpoint down; it is logged `subrequest_limit`
(error) and the job's own line says `subrequest_limit`, never `near_unavailable`. A provider's answer with the same
words is an ordinary failure (only the runtime's own throw is the limit).

**One budget a run** (D1141 phase 2; `cron-run.ts` `runScheduled`, `call-limit.ts` `CronBudget`): 40 calls shared by
the run's jobs, each NEAR fetch, JWKS fetch, ledger statement and EVM chain read taken before it is sent. The safety
jobs get their whole ceilings first and run first (the floor 10, the allowance 4, the funds 4, the nonce check one a
relay key, then the issuer keys 23); when they are done their unused calls go back, and the backlogs get their ceiling
or what is left, in order: late outcomes, the billing reads and copy, usage, the roll-up, the EVM relay check (8 reads
a sponsored chain). A call past a share throws `OutOfBudget` before it is sent: never a failover, never an endpoint
marked down, never a billing try, a late row `deferred`, an EVM row left open with its receipt reads carried to the
next run, its receipts read whole in one run in JSON-RPC batches of 20 (one call each) or not at all, so a `lost` rests
only on that run's reads (a partial or malformed batch answer is unknown, never "no receipt"; D1146) and never
billed without its block's time. One `api_cron_budget` line a run gives each job's ceiling,
share, use and refusals and the jobs that left work (operations.md "The API cron's call budget"). Requests never pass
a budget. Independent jobs (one failing doesn't skip the others):

- **The one-wallet job, at :31** (`one-wallet-job.ts`, D1231). Unless the switch is `off`, sends the wallet directory's
  active Google and email sign-ins to the email issuer (`/v1/email/wallet-import`), oldest first, at most 5 calls of 200, the
  place kept in `one_wallet_import` at the end of the run (with the `unmarked_wallet` event in one transaction, and only if
  the switch hasn't changed since the run began); after the first pass only what is new, and a waiting link once it has started. Counts
  the attempts with no known end (`unknown`, without the links that only wait their day: `link_waits`), raises `one_wallet` security events (`operations.md` "One wallet per
  person"), and drops counts and handed-over list entries after 400 days. It logs `one_wallet_import`.
- **The owner's "end every session" time, every minute** (`vault/floor.ts` `refreshSessionsFloor`, D1077). Reads
  `get_config().sessions_valid_from_ms` from every RPC endpoint of the env (`NEAR_RPC` and its fallbacks) on its own,
  in parallel (8 s each), and keeps the highest good read: an answer of the right shape (a non-negative integer),
  from a block under 60 s old (its `timestamp_nanosec` read with `block`), and no more than now + 2 minutes. A
  provider's HTTP 429 is retried up to twice (after 150 to 400 ms, or its `Retry-After` when longer) while its 8 s
  leave at least 300 ms, at most 2 retries a run over every provider (D1082). A request's own read (the vault
  endpoints' floor check past the grace, and the background refresh) retries nothing, gives the last provider 250 ms
  once all the others have answered with two good reads among them (both, with two providers; failures don't
  count), records a read with one good read, or one that stopped waiting for a provider, as fresh for 30 s only, and its result is reused by the isolate's requests for 2 s (`requestRead`). It
  writes `sessions_floor` with `floor_ms = MAX(floor_ms, read)` and `checked_at`, so the value is never lowered.
  Each provider whose read was no good logs `sessions_floor_provider_failed` (warn: `rpcEndpoint`, `rpcHost` (the
  host only), `code` (`timeout`, `network`, `http_429`, `http_5xx`, `not_jsonrpc`, `not_synced`, `rpc_error`,
  `shape`, `no_block_time`, `old_block`, `future_value`, `subrequest_limit`, `out_of_budget` (the cron run's
  `floorRunCalls` spent), `internal`), `floorRun` (`cron` or `request`), `boundMs`
  (8000 or 1500), `status`, `floorStep` (`view` or `block`),
  `blockAgeMs`, `retries`), also when another read was good (D1082).
  No good read writes nothing and logs `sessions_floor_read_failed` (error, `failedReads`, `floorAgeMs`, code
  `near_unavailable`, or `subrequest_limit` when the platform refused every failed read; never a URL), with `sessions_floor_stale` (error) once the last good read turns 3 minutes old (`stale`) and once at 15
  (`unavailable`), or when there is no row. Then, while `floor_ms > swept_ms`, it **sweeps**: up to 10 pages of
  2000 live shares the floor cuts off (the rule under "Vault endpoints"), each `revoked_at` = now with the wrapped
  key blanked (`BLANK_SHARE`); when a page comes back short it writes `swept_ms = floor_ms`, logs
  `sessions_floor_raised` (warn, `floorMs`, `previousFloorMs`, `ended`) and writes one `sessions_floor_raised`
  security event (`{signer, fromMs, toMs, sharesEndedThisRun}`, id per signer and value). A sweep that doesn't finish
  logs `sessions_floor_sweep` (`more`) and goes on at the next run; a run that fails half way leaves `swept_ms` as it
  was. Consents need nothing: they read their share. Staff's `AdminRpc.refreshSessionsFloor` runs the same job.

- **Passkey relay outcomes nobody heard, every minute but :00, :01, :15, :16, :30, :31, :45 and :46** (`passkey/late.ts`
  `settleLatePasskeyOutcomes`, D972 T8, D1097, D1141). Up to 10 `passkey_late_outcomes` rows still `pending` a minute after their write: first those read but not
  yet judged (`judge_next`, oldest first), then those past 24 h, then fewest reads, oldest first;
  one after another within **20 outbound calls a run, or one row's worst case when that is more** (`lateCallBudget`:
  2 × endpoints + 13, so 21 with sandbox-dev's four endpoints; an RPC call counted once per configured endpoint, a
  limiter call once, D1 not counted). A row is read only when its reads fit and judged only when the judge and the
  record fit; the rest wait as `deferred` (one stopped at the judge is marked `judge_next`; the budget alone never
  gives a row up; a read the platform refused is `deferred` too, its `attempts` and dropped count unchanged, and ends
  the run's reads). Each: **one** `tx` read with `wait_until: NONE` (no polling, no waiting on the node; judged only
  once the node reports `EXECUTED_OPTIMISTIC` or later, as the request's read; known but not settled resets the
  dropped count); unknown, one access key read (the dropped check: the key's nonce
  past the transaction in two runs is `no_verdict`, `passkey_late_outcome_dropped` warn); then judged as the request
  would have (an address refusal read again on both providers; a look that could not read the list waits for the
  next run), the row taken (`recorded` or `no_verdict`), the address's slot held an hour from now on a mismatch (the
  cron never gives a slot back) and the record written with `late: true`. Not known yet: one more `attempts`, it
  waits; 24 h after its write the row is `gave_up` (`passkey_late_outcome_unread`, error); an unreadable ticket is
  `unreadable` (`passkey_late_outcome_unreadable`, error). A run that read rows logs `passkey_late_outcomes`
  (`lateOutcomes` counts, `deferred` included; warn with a give-up or an unreadable row); a failed read of the table
  `passkey_late_outcomes` (error). The
  same hourly run (minute 10) deletes rows queued over 7 days ago. Nothing before migration 0051.

- **Google JWKS → contract, at :00, :15, :30 and :45** (`issuer-keys.ts`, G; the governance spec's P = 15 min). Issuer keys change
  on chain only through a public, cancellable delay (`docs/contract-interface.md` "Issuers"). Each run fetches the
  JWKS (recorded in `issuer_key_observations`, with or without the key), reads `get_issuer`, `get_key_changes` and
  `get_config`, then, signed with `KEYS_UPDATER_KEY`:
  1. **executes** (`execute_issuer_key_change`) each matured change of the provider (`executable_at_ms ≤ now`) that
     agrees with this fetch: an Add whose `n`, `e` equal Google's key for that kid (after stripping leading zeros),
     a Remove of a kid Google no longer lists, never one that would leave no active key; none while paused (or when
     `get_config` can't be read). Changes it disagrees with are left to the watchdog and the owner (the cron can't
     cancel). A change someone else applied or cancelled meanwhile is a race (`execute_raced`), not a failure;
  2. **proposes** an Add (`set_issuer_key`) for each JWKS kid that is neither active nor pending, within the
     contract's caps (≤ 6 pending changes over all issuers, active + pending adds ≤ 10);
  3. **proposes** a Remove (`propose_issuer_key_removal`) for each active kid missing from every fetch for ≥ 24 h
     (`issuer_key_missing`), unless it signed a verified token in the last 24 h (`issuer_key_observations.last_token_ms`,
     migration 0012; note `recent_token_kept`), already has a pending change, would leave the issuer without an active
     key (active − pending removals ≥ 1 always), or an Add proposal of this run failed.
  Each run fetches the JWKS 3 times (`JWKS_FETCHES_PER_RUN`): a kid any fetch lists is published, a kid is missing only
  when all 3 succeeded and none listed it. A run with a failed or empty fetch neither starts, resets nor completes a
  removal, and executes no matured Remove (note `removal_evidence_incomplete`); a matured Remove of a kid that signed a
  token in the last 24 h isn't executed either (rollout hysteresis, D422: Google's edges serve different key sets
  during a rotation).
  It never calls `remove_issuer_key`. Proposals and executions are judged against the state read at the start of the
  run (a kid with any pending change gets no new proposal; the caps count every pending change), so what an
  execution frees is used by the next run. Each proposal is remembered in `issuer_key_proposals` with its change id
(a pending change by the signer account it has no row for, e.g. a send whose outcome it never saw, is adopted);
  one that later is neither pending nor applied was **cancelled** (owner or watchdog): logged once at error level
  (`issuer_key_change_cancelled`), and that kid and op is not proposed again for 1 h (`REPROPOSE_AFTER_CANCEL_MS`,
  note `held_after_cancel`). The run's result is written to `issuer_key_sync_runs` for `GET /v1/governance`.
  **The transactions' cap** (D1141): the nonce read, every send and every status poll take at most 8 outside fetches a
  run (`ISSUER_TX_FETCHES`, failovers included); a transaction starts only when its send and a poll fit, one whose
  polls the cap stopped is left unknown (`jwks_tx` `out_of_budget`, warn), and the changes not sent are deferred to
  the next quarter hour (`jwks_sync_deferred`, warn, outcome `error`, with the count; `deferred` in the run's result,
  recorded in `issuer_key_sync_runs` as `error` with code `deferred`), removals after the Adds and never while an Add
  waits. The next run reads the chain again: a landed proposal is pending (adopted, never proposed
  twice), a landed execution is gone (a repeat is `execute_raced`). Skips (nothing sent): `jwks_fetch_failed`,
  `jwks_empty`, `no_keys_updater_key` (warn), `get_issuer_failed`, `issuer_not_configured`, `key_changes_unavailable`
  (the view failed or is malformed; also a contract still on v1), `bad_keys_updater_key`, `subrequest_limit` (the
  platform refused the fetches or the views).
- **Vault maintenance, the hourly run (minute 10)** (`cron-schedule.ts` `isHourlyRun`; `vault/cron.ts`,
  B): empties `share_enc` on shares that ran out more than a minute ago or are revoked and still hold one (`blankEndedShares`, D1008: a dead share's row is a tombstone and keeps no wrapped key; every revoking statement empties it itself; a failure logs `vault_blank_ended_failed` and the run goes on; the count is `blanked` in the `vault_maintenance` line); deletes shares past `abs_expires_at` or revoked once they are older than 7 days (`SHARE_TOMBSTONE_MS`: the contract's `MAX_SESSION_MS` from layout v6, in every env since D1008; 24 h before:
  until then a dead share is the identity token's tombstone, D178); deletes consents past `expires_at` and share consents
  revoked more than an hour ago (a `'none'`-mode consent stays until it expires: it's its own replay check, D510); re-wraps up to 2000 rows from `VAULT_KEK_PREVIOUS` to
  `VAULT_KEK`; counts rows under a KEK id neither key has (logged as an error); both pass rows with an empty `share_enc` by (D1008).
- **Identity counts' retention, the same hourly run** (`identity/maintenance.ts`, I): deletes `identity_issuance_hourly`
  and `identity_usage` rows older than 24 months (D90).
- **Usage partitions, at minute 1** (`usage/partitions.ts`, C4; in the Neon window the admin's :00 run opened, D872): with `USAGE_DB`, `usage.ensure_partitions(12)`
  as the writer (migrations-usage 0003), so the ledger always has its next 12 months; a failure is logged
  (`usage_partitions_failed`) and never fails the run. Runs before the identity copy.
- **Identity counts to the usage ledger, at minute 1** (`usage/identity-sync.ts`, C4): with `USAGE_DB`, copies
  the last 7 UTC days of `identity_usage` (with each app's org and scope) to `usage.identity_tokens` through
  `usage.record_identity_tokens` (500 rows a call, at most 2 calls a run, newest days first, D1141: past 1,000 rows the
  oldest days wait, `identity_usage_sync` `capped`, warn), which keeps the larger count per app and day; a failure is logged
  (`identity_usage_sync_failed`) and repaired by the next run. It never fails the cron run (D223).
- **Email counts to the usage ledger, at minute 1** (`usage/email-sync.ts`, L): the same (and the same cap) for `email_usage`
  (email sessions and new links per app and day) into `usage.email_counts` through `usage.record_email_counts`
  (migrations-usage 0004; the larger count of each column kept); `email_usage_sync` / `email_usage_sync_failed` (D233).
- **The per-app usage roll-up, at minute 1** (`usage/rollup.ts`, D1132): with `USAGE_DB`, after the identity
  and email copies (a throw past its own catches, which it never should, is logged by the cron as
  `usage_rollup_failed` `internal`) (in the Neon window the partitions call opened), copies `usage.platform_report` (migrations-usage
  0014) for the platform-made live apps of orgs whose switch is on into `app_usage_days`: at most 40 apps a run (with
  more, the hour's slice), the days from today − 3 to today and the current month (the previous one through the 4th),
  or after an outage from the last good run's window (at most 7 days back). One ledger statement, one D1 batch; it
  writes only changed rows and never a final one, then marks final the due rows of the apps it just read (an app it
  didn't read keeps its open rows) and notes the run in `usage_rollup_state`. A failure is logged
  (`usage_rollup_failed`, `code`; stored lower case) and never fails the run; after 6 hours with no good run, one
  `usage_rollup_stale` security event per stretch, raised by a failing run and by the stale check in the run at :15
  (`checkRollupStale`: one D1 read, the same event when no run happened, `code` `not_run`).
- **Guarded changes, the same hourly run** (`guarded/cron.ts`, C): nothing waits for it (an origin is in force by
  `active_from <= now`, a policy or raw signing by batch B's `*_effective_at`), so it changes no answer the gate gives.
  For each announced pending change whose `active_from` has passed (≤ 100 a run; the reads already answer it `active`, D701): records it once (`status = 'active'`,
  `activated_recorded_at`, `app_changes <kind>.activated`, actor `system`/`cron`); a `policy_set` moves the matured
  `auto_approve_pending` into `auto_approve_policy` (pending columns cleared) and ends the `policy_set` it replaced
  (`policy.ended`); a `raw_sign_on` sets `raw_sign = 'approval'` (pending cleared). A due change whose value is no
  longer in force or pending in `apps` (cleared by a direct write) is cancelled (`change.cancelled`, reason
  `not_in_force`). A change not announced within 7 days of its proposal is cancelled by `system` (reason
  `not_announced`): its `app_origins` row is deleted and the app's version bumped. Each change is one D1 batch whose
  writes after the first depend on the first, and each ledger row has a request id derived from the change, so
  overlapping runs record a change once.
- **Owner-pool allowance, at minute 5** (`owner-pool.ts`, C6; a minute of its own, D1141). One `view_access_key_list` of `RELAYER_ACCOUNT`:
  each `OWNER_RELAYER_KEYS` key below 25% of its initial allowance (`OWNER_POOL_ALLOWANCE_YOCTO`, default 0.5 NEAR,
  deploy-contract's `--owner-relayer-allowance` default), or missing from the account, writes an `owner_allowance_low`
  security event (`{publicKey, allowanceYocto, missing, initialYocto, thresholdPct, day}`), once per key and UTC day.
  A full-access key or an unlimited allowance is skipped. NEAR down is logged (`owner_allowance_check`
  `near_unavailable`; the platform's limit `subrequest_limit`) and never fails the run.
- **NEAR relay funds, at minute 5** (`near/relay-funds.ts`, D736). One `view_account` of `near.relay.account`:
  below `near.relay.lowBalanceNear` (default 2 NEAR) or missing writes one `near_relay_balance_low` security event a UTC
  day. Off without `NEAR_RELAY` and `NEAR_RELAY_KEYS`, or off testnet. NEAR down is logged (`near_relay_funds_check`
`near_unavailable`; the platform's limit `subrequest_limit`).
- **EVM sponsorship's relayer, at :01, :16, :31 and :46** (`evm/sponsor.ts` `checkEvmSponsorRelay`, D848; not live). First the audit
  rows' retention (rows older than 24 months, 500 a run, with or without sponsorship on); then per configured chain:
  the relayer's balance below `lowBalanceEth` writes `evm_relay_balance_low` (once a UTC day per chain); the relayer
  object's oldest pending transaction over 5 minutes writes `evm_relay_stuck` (once an hour per chain); then the
  reconciler (`evm/sponsor-settle.ts`, "EVM gas sponsorship"). Before the config check (records outlive sponsorship being
  switched off): the billing records' copy to the usage ledger (`mirrorEvmBilling`, 5 × 200 a run, only with
  `USAGE_DB`) and the late-record check (`evm_billing_late`). Nothing but these and the retention without the config,
  the binding and the key secret; outside the positional job list; RPC or relayer failures are logged (`evm_sponsor_relay_check`)
  and never fail the run.
- **Drift detection, the same hourly run** (`changes/drift.ts`, C5). It checks that every origin in force is explained
  by an announced `origin_add` whose clock had passed when the row came into force, or by the 0006 baseline
  (`active_from = 0`, listed in `migration.baseline`). It checks that every stored or pending policy and every
  raw-signing enable is explained by an announced change (a stored value by one in force by then; a pending value by
  one whose `active_from` is no later than its `*_effective_at`), or by the baseline. A baseline value counts only
  while no later `app_changes` row ended it (`origin.removed` or the `removed` of a member's `origin.proposed`,
  `policy.removed` / `.activated` / `.pending_dropped`, `raw_sign.off`). Keys, suspension bits and deletion aren't checked. Anything else is a direct D1
  write: it gets a `drift` security event, once per finding (the id is derived from the finding), at most 100 per
  kind per run. An `app.created` row alone explains nothing (D228). D915: an auto-approve policy on an app of a marked
  scope or created by the platform (not deleted) is a finding whatever explains it, a `shared_wallet_policy` event
  since migration 0027 (D916; a `drift` event on a D1 without it, chosen by reading `security_events`' SQL once a run
  with such a finding; one recorded under either kind isn't recorded again): `what: 'shared_wallet_policy'`
  with `source` `policy` or `policy_pending` (with its `policyId` and the app's `settingsVersion`) or `change` (an open
  `policy_set`, its `changeId`). A scope counts as marked by its column, a missing scope row, or a `scope.app_user_ids`
  ledger row; an app by a creator other than `hana`. One finding per app, source and `settings_version` (or change
  id): a policy forged again after the kill switch (which bumps the version) is reported again. Findings already
  recorded are left out of the read, in a fixed order, so standing ones never crowd out a new one. A scope whose latest
  ledger mark isn't in its column (or whose row is gone) is a `shared_scope_unmarked` event (`drift` before 0027), `what: 'shared_scope_unmarked'` (`app_id` NULL, `markSeq`,
  `scopeRow`), once per mark.

## Configuration (Worker bindings)

Vars are generated from `envs/<env>.json` by `apps/api/scripts/gen-wrangler.ts` into `apps/api/wrangler.jsonc`
(gitignored, per env; the tests generate their own `wrangler.vitest.jsonc`); secrets are set with
`wrangler secret put` (`VAULT_KEK` through `scripts/vault-kek.ts`). Schema: `packages/env/src/schema.ts`; types: `apps/api/src/env.ts`.

| Binding | Kind | Source | Notes |
|---|---|---|---|
| `NEAR_RPC` | var | `rpc` | |
| `NEAR_RPC_FALLBACK` | var, optional | `rpcFallback` | only written when set; the vault page's and the export page's `connect-src` (the API's own fallbacks are `NEAR_RPC_FALLBACKS`) |
| `NEAR_RPC_FALLBACK_SPARES` | var, optional | `rpcFallbackSpares` (JSON array) | only written when set; the second providers the pages ask after `rpcFallback` fails a two-provider read, in the vault page's and the export and home pages' `connect-src` beside it (D1209); the API never calls them |
| `SHARED_GOOGLE_CLIENTS` | var, optional | `sharedGoogleClientIds` | a JSON array of client ids, written only when non-empty (D1040). Read by the wallet lookup only, to decide whether the identity budget may be asked beside the audience's chain reads; it admits no token (the chain decides which clients are shared and which scopes allow them); anything but a JSON array of non-empty strings counts as none |
| `NEAR_RPC_FALLBACKS` | var, optional | `apiRpcFallbacks`, else `[rpcFallback]` | a JSON array of URLs, written only when non-empty: the endpoints the API asks after `NEAR_RPC`, in order ("RPC view timeout and failover", D435); entries that aren't http(s) URLs or repeat one are dropped, at most 3 kept |
| `SIGNER_ACCOUNT` | var | `signer` | only receiver ever called |
| `RELAYER_ACCOUNT` | var | `relayer` | pays gas |
| `ENV_NAME` | var | `name` | `local*` / `sandbox*` = dev env |
| `MPC_ACCOUNT` | var | `mpc` | `/v1/login` failure mapping |
| `VAULT_ORIGIN`, `AUTH_ORIGIN` | var | `vaultOrigin`, `authOrigin` | `gen` refuses an env without both |
| `API_URL` | var | `apiUrl` | vault page `connect-src` |
| `EMAIL_ISSUER_URL` | var, optional | `emailIssuer.url`, else `apiUrl` (only with an `emailIssuer` block) | the vault page's `connect-src` (google-match, batch 8b) |
| `DO_LOCATION_HINT` | var | `cloudflare.durableObjectLocation` | only written when set |
| `LONG_SESSIONS` | var, optional | `gen-wrangler` writes `"on"` only when the manifest has `longSessions.enabled: true` (testnet `local*`/`sandbox*` envs only, D1008, D1074; it refuses the switch in any other env); otherwise absent | exactly `"on"`, and read only where `ENV_NAME` is `local*`/`sandbox*` and `NETWORK` is `testnet` (D1074; elsewhere the var is ignored): a session may end up to 7 days ahead (`maxSessionMs`) and an app's session length may be up to 7 days less 10 minutes (`sessionTtlMaxMs`); anything else, or absent: 24 hours and 23 h 50 min. The email issuer has the same var. On in sandbox-dev (D1074; refused off testnet and outside `local*`/`sandbox*` envs); needs the contract at layout v6 (`operations.md` "Longer sessions (up to 7 days)") |
| `ADD_GOOGLE_TO_EMAIL_ONLY` | var, optional | `gen-wrangler` writes `"on"` only when the manifest has `addGoogleToEmailOnly.enabled: true`; otherwise absent (every env) | exactly `"on"`: Google may be added to an email-only app (D1228); anything else: refused, in the app's settings and in the owner actions that would let Google into its scope |
| `PASSKEYS` | var, optional | `gen-wrangler` writes `"on"` only when the manifest has a `passkey` block (testnet only, its `rpId` the auth origin's host; passkey-spec.md piece 6, P5-a); otherwise absent (D972 until then: nothing wrote it) | exactly `"on"` lets `POST /v1/login` take a passkey proof for an app whose `login_methods` names `passkey`, and `GET /v1/app` list `passkey` for such an app with its scope's passkey client in force, and lets Passport Home take the passkey's `hana-home` proof in `x-hana-home` and in `POST /v1/home/login`'s body (P5-c, D1032); anything else, or absent: `403 login_method_disabled`, no `passkey` in `loginMethods`, and every Home route answers a passkey as before passkeys. Only sandbox-dev's manifest has the block (D1068), deployed there only after its contract has the pair in force, Passport Home's passkey exit client and the test scope's passkey client (`operations.md` "Passkey brakes", "Switching passkeys on (sandbox-dev)") |
| `BLS_PRECHECK` | var | `gen` writes `"0"` | `"1"` turns it on (`REJECT_PII_ON_SESSIONS` is retired: the claim allow-list is always on, and a leftover var is ignored, D271) |
| `APP_CHANGE_DELAY_MS` | var | `appChangeDelayMs` | the guarded-change delay (`guarded/config.ts`): missing, not an integer, outside 60 s..7 d, or under 24 h on `mainnet` makes every guarded change refuse with `internal` (`AdminRpc.addOrigins`, `proposeChange`, `createApp`, `ackNotice`) |
| `OWNER_ORIGIN_ADDS` | var | `ownerOriginAdds` | `instant`: a web address an owner adds works once its notice is accepted. Written only for `instant`; missing, any other value, or any network but `testnet` means the ordinary wait |
| `NETWORK` | var | `network` | the production origin rules on `mainnet` (`guarded/config.ts`) |
| `REFUSED_ORIGINS` | var | every Hana origin (`@hana-id/env` `hanaOwnOrigins`), JSON array | refused as app origins (`guarded/config.ts`; the CLI applies the same list from the manifest) |
| `FILES_ORIGIN` | var, optional | `files.origin` | only with the dashboard blocks; `logoUrl` (batch C11) |
| `GAS_<METHOD>_TGAS` | var, optional | not generated | per-method gas; `GAS_CREATE_SESSION_AND_DERIVE_LINKED_TGAS` for a linked login |
| `EMAIL_ISS` (L) | var, optional | `emailIssuer.iss` (`{emailIssuer.url}/v1/email`) | absent → every email token `400 unsupported_issuer` |
| `EMAIL_PUBLIC_KEYS` (L) | var, optional | `emailIssuer.publicKeys`, JSON | the issuer's public keys (its JWKS); public members only |
| `RELAYER_KEYS` | secret | `.secrets/<env>/relayer-keys.json` | JSON array of `ed25519:` secret keys |
| `OWNER_RELAYER_KEYS` | secret | `.secrets/<env>/owner-relayer-keys.json` | same format; absent → owner actions 503 |
| `NEAR_RELAY` (N) | var, optional | `near.relay` | JSON `{account, receivers, maxGasTgas?, dailyBudgetNear?, appDailyBudgetNear?, perSenderPerDay?, perAppPerDay?, relaysPerDay?, activationsPerAppPerDay?, activationsPerDay?, lowBalanceNear?, activationYocto?, requireKnownAccount?}`; unreadable or absent → the NEAR relay answers 503 (D733) |
| `NEAR_RELAY_KEYS` (N) | secret, optional | `.secrets/<env>/near-relay-keys.json` | JSON array of `ed25519:` full-access keys of `near.relay.account`; absent → the NEAR relay answers 503 (D734) |
| `EVM_SPONSOR` (X) | var, optional | `evm.sponsor` (D834) | JSON: the relayer address, chains and staff-only allowlist (`evm/sponsor-config.ts`); absent or refused → every sponsorship route `503 sponsorship_unconfigured` |
| `EVM_RELAY_KEYS` (X) | secret, optional | `.secrets/<env>/evm-relay-keys.json` | JSON array of one `0x`-hex secp256k1 key, the relayer EOA's; read by the relayer object only (the handlers check it is set) |
| `EVM_SPONSOR_RPC_<chainId>` (X) | secret, required for each sponsored chain outside `local*` envs | set by the Tech Lead | a keyed https RPC URL, the one endpoint sponsorship reads that chain from; without it a non-local env is `503 sponsorship_unconfigured` and `deploy-check` fails; never logged |
| `EVM_RELAYER` (X) | Durable Object binding, optional | the relayer build's `gen` (not yet) | `EvmRelayer`, one object `evm-relayer-<chainId>-0`; absent → `503 sponsorship_unconfigured` |
| `OWNER_POOL_ALLOWANCE_YOCTO` (C6) | var, optional | not generated | the allowance (decimal yocto) the owner-pool keys were added with, when deploy-contract ran with another `--owner-relayer-allowance` than 0.5 NEAR: the base of the hourly `owner_allowance_low` check |
| `COINGECKO_API_KEY` | secret, optional (D436) | set by the user; `.secrets/<env>/coingecko-api-key` if a copy is kept | a CoinGecko key (Pro, else Demo) for the sandbox mainnet demo's prices; without it the public API, then the fixed table |
| `KEYS_UPDATER_KEY` | secret | `.secrets/<env>/keys-updater.json` `private_key` | function-call key on the signer with exactly the updater methods (installed by `add_updater_key`, G); absent → cron skips JWKS sync |
| `VAULT_KEK` | secret | `.secrets/<env>/vault-kek`, from `scripts/vault-kek.ts init` | `<id>:<base64 of 32 bytes>`; absent → vault 503 |
| `VAULT_KEK_PREVIOUS` | secret, rotation only | `.secrets/<env>/vault-kek.previous`, from `vault-kek rotate` | |
| `IDENTITY_ISS` (I) | var, optional | `identityToken.iss` (`{apiUrl}/v1/identity`) | absent → `/v1/identity/*` 503 `identity_unavailable` |
| `IDENTITY_PUBLIC_KEYS` (I) | var, optional | `identityToken.publicKeys`, JSON | the JWKS; public members only |
| `IDENTITY_SIGNER` (I) | var, optional | `identityToken.signer.kind` | `worker-secret` or `aws-kms` (D215); absent (a config generated before build step 7) means `worker-secret`, unless `IDENTITY_KMS_KEY_ARN` is set (then every mint is refused); any other value → `503 identity_signer_unavailable` |
| `IDENTITY_ACTIVE_KID` (I) | var, optional | `identityToken.signer.activeKid`, or `.keys.active.kid` for `aws-kms` | the key that signs: whichever of the two signing-key secrets has this thumbprint, or the KMS key; it must be in `IDENTITY_PUBLIC_KEYS` |
| `IDENTITY_KMS_KEY_ARN` (I) | var, `aws-kms` only | `identityToken.signer.keys.active.arn` | the active key's ARN (single-region key); its region is the KMS endpoint's. The standby, next and previous ARNs stay in the manifest |
| `IDENTITY_GLOBAL_HOURLY_MAX` (I) | var, optional | not generated | the global mint breaker per hour (default 1 000 000; the soft alert line is 100 000) |
| `IDENTITY_SIGNING_KEY`, `IDENTITY_SIGNING_KEY_STANDBY` (I) | secret, testnet and `local*` only | `.secrets/<env>/identity-signing-key.json`, `identity-signing-key-standby.json`, from `scripts/identity-key.ts init` | P-256 private JWKs; no key with the active kid → `503 identity_signer_unavailable` |
| `IDENTITY_AWS_ACCESS_KEY_ID`, `IDENTITY_AWS_SECRET_ACCESS_KEY` (I) | secret, `aws-kms` only | `.secrets/<env>/identity-aws-access-key.json` (`aws iam create-access-key` for `identityToken.signer.credentials.iamUser`), from `identity-key kms-put-aws-key` (one `wrangler secret bulk`) | a long-term `AKIA…` key of the IAM user whose only permission is `kms:Sign` on the active key (D219); never logged; missing → `503 identity_signer_unavailable` |
| `IDENTITY_SUB_KEY` (I) | secret | `.secrets/<env>/identity-sub-key`, from `identity-key init` | base64 of 32 bytes; the `sub`/`sid` HMAC key; never rotated |
| `IDENTITY_SEAL_KEY`, `IDENTITY_SEAL_KEY_PREVIOUS` (I) | secret | `.secrets/<env>/identity-seal-key`, from `identity-key <env> email-keys` (the issuer has the same value) | `<id>:<base64 of 32 bytes>`: opens the issuer's sealed addresses (D438); the previous one only during a rotation. Without it no consent endpoint works and tokens carry no email |
| `EMAIL_CONSENT_KEY` (I) | secret | `.secrets/<env>/email-consent-key`, from `identity-key <env> email-keys` | base64 of 32 bytes: the consent rows' address MAC (D439), API only; never rotated (a new one asks every user again) |
| `USER_ID_KEY` (C4) | secret, optional | `.secrets/<env>/user-id-key`, from `usage-setup <env> user-id-key` | base64 of 32 bytes; the uid key. Absent or malformed → events without uid (`usage_uid_unavailable`); never logged |
| `DB` | D1 | `cloudflare.d1Name`, id from `--d1-id` | `migrations_dir: migrations` |
| `USAGE_DB` (C4) | Hyperdrive, optional | `gen --usage-hyperdrive-id <id>` (kept on regeneration for the same Worker and D1 database; `off` drops it; `localConnectionString` an unroutable placeholder for `wrangler dev`) | the ledger writer's config (role `usage_writer`, caching disabled). Absent → capture off, every endpoint as before |
| `NEON_PLAN` (D872) | var, optional | `usage.neonPlan` | JSON `{computeHoursPerMonth, computeUnits}`: a Neon plan with a monthly compute allowance (the free plan). With it every usage-ledger connection is noted in D1 (`neon_compute`) and `neon_compute_high` raised at 70% and 90% of the estimate; absent, nothing is noted (the admin Worker gets the same var) |
| `RELAYER_KEY`, `RATE_LIMITER`, `LOGIN_RELAY` | Durable Objects | classes `RelayerKey`, `RateLimiter`, `LoginRelay` | |
| `VAULT_IP_LIMIT`, `VAULT_SHARE_LIMIT` | Rate Limiting (`ratelimits`) | `gen` writes them (`src/vault/limits.ts`): namespaces `95001`, `95002`; 60 and 10 per 60 s | vault per-IP and per-share limits, per location (D95); a namespace id is account-wide, keys carry the env name |
| `VAULT_STATUS_IP_LIMIT`, `VAULT_STATUS_SHARE_LIMIT` | Rate Limiting (`ratelimits`) | `gen` writes them (`src/vault/limits.ts`): namespaces `95005`, `95006`; 600 and 30 per 60 s | `POST /v1/vault/share-status` per IP and per share, per location (D690) |
| `IDENTITY_SESSION_LIMIT` (I) | Rate Limiting (`ratelimits`) | `gen` writes it (`src/identity/limits.ts`): namespace `95003`; 10 per 60 s | `/v1/identity/token` per session key, per location |
| `IDENTITY_ROOT_LIMIT` (I) | Rate Limiting (`ratelimits`) | `gen` writes it: namespace `95004`; 30 per 60 s | `/v1/identity/token` per account root (keyed by the HMAC `sub` bytes, never the Google `sub`), per location (D176) |
| `PLATFORM_IP_LIMIT`, `PLATFORM_REVOKE_IP_LIMIT` | Rate Limiting (`ratelimits`) | `gen` writes them (`src/platform/ip-limit.ts`): namespaces `95007`, `95008`; 100 and 20 per 10 s | The platform API's per-IP flood brake on every `/v1/platform…` request and the self-revoke's allowance past it, per location (D943); missing or failing → `503 rate_limiter_unavailable` (the self-revoke's path asks its allowance, then goes on) |

`gen` also writes the page Workers' `wrangler.vault.jsonc` (var `VAULT_ORIGIN`, assets, service binding `API` to this
Worker) and `wrangler.auth.jsonc` (vars `AUTH_ORIGIN`, `API_URL`, `NEAR_RPC`, `NEAR_RPC_FALLBACK` when set; assets),
both gitignored (`apps/api/scripts/pages-wrangler.ts`).

`HANA_BUILD` (all three Workers, and the email issuer's): the build id (D384), never written by `gen`; `deploy` and
`deploy:pages` pass it as `wrangler deploy --var HANA_BUILD:<id>`, read from the checkout's HEAD and working tree
(`@hana-id/env/local-build`). A raw `wrangler deploy` leaves it unset.

Also generated: `name` = `cloudflare.workerName`, `compatibility_date` 2026-10-01, `nodejs_compat`, alias
`secp256k1` → `src/shims/secp256k1.ts`, `observability.enabled` with `logs.invocation_logs: false` (Workers Logs
keeps the Worker's own log lines, not the platform's per-request records, which carry the URL and so, on the relay's
route before D984, its `relayId`; security sweep APIV-3, D100; kept off for good, or until someone has checked how
`x-hana-relay-id` and `x-hana-relay-key` appear in Cloudflare's request records and tail events, D984), the cron.

## Timings

A `pk_test_` app's successful `GET /v1/app`, `POST /v1/login`, `POST /v1/vault/shares` and `POST /v1/vault/unlock`
answer with the request's own timings, so a test page can set the API's time against its own round trip (apps/smoke, README
"Timings"). The vault reports the login's and the unlock's; share creation's arrive after the login reply (D79), so
the vault drops them (the request log keeps them). Unlock's phases are `app` (the cached app row), `limits` (the IP
and share limits, local bindings, and the app quota object; D95), `share` (the KEK, the share and settings rows) and
`advance` (the counter update). These four add up as before; since 2026-12-09 the log and the timings also carry the
parts of a lap, each wait's own time, which are **not** added to them: `ipLimit`, `appLimit` and `shareLimit` inside
`limits` (D78's separate `shareLimit` stage is not back: this one is inside `limits`), `shareRow` and `settingsRow`
inside `share`. `/v1/login` has parts too ("Logs" below). `GET /v1/app`'s are `app`, `limits`
(the gate), `settings` and `chain` (from the gate's end to each read's answer; they overlap, D261), which the vault
reports inside the login's `app` stage (`appServer*`). `POST /v1/wallets/lookup` answers with them too, but only on a
wallet answer (`{known: true, …}`): every "no" stays exactly `{known: false}`, so its phases never tell which step
refused. Its phases are those in "Logs" below; the vault reports them as `lookupRtt` and `lookupServer*` (core
`LOGIN_TIMING_LOOKUP`, one group added only while the login's record has room for all of it):

```json
"timings": { "totalMs": 0, "phases": { "app": 0, "limits": 0, "…": 0 } }
```

**RPC view timeout and failover.** Every NEAR RPC call the API makes goes through `src/near/rpc.ts` (`nearRpc(env)`,
D435) over `NEAR_RPC`, then `NEAR_RPC_FALLBACKS` in order. Each read (`Rpc.view`, `call_function`: the scope, config,
session, issuer and link views on every endpoint, `/v1/login`'s and `/v1/sessions`' checks included; the access-key
views and `block`) gives an endpoint 8 s (`VIEW_TIMEOUT_MS`, D261); `send_tx` and `tx` give it 20 s (`TX_TIMEOUT_MS`,
above the node's own ~10 s wait, whose `TIMEOUT_ERROR` is an answer). A call moves to the next endpoint only when one
gives no JSON-RPC answer: a network error, its timeout, HTTP 5xx or 429, a body that isn't JSON-RPC (not JSON, or
neither `result` nor `error`), or `NO_SYNCED_BLOCKS` / `NOT_SYNCED_YET`. Any other answer is final, a JSON-RPC error
included (an unknown account, a contract panic, `InvalidNonce`, `TIMEOUT_ERROR`, `UNKNOWN_TRANSACTION`): no answer is
put to another provider. Within one request, relay or cron run the calls stay on the endpoint that answered last; an
endpoint that failed is asked after the others by the isolate for 30 s (`RPC_DOWN_MS`). A `send_tx` that fails over
sends the same signed bytes to the next endpoint (one hash, one nonce: included at most once), and any error after
that is an unknown outcome (no node text), which the relayer and the keys-updater poll by hash; they never re-sign on a
failed-over broadcast's `InvalidNonce` or `Expired`. When every endpoint fails, the call fails as an unreachable node
does (`502 near_unavailable` on the endpoints). Each failover logs `near_rpc_failover` ("Logs").
A shared `get_config` read in flight that hasn't settled within 10 s is no longer shared, so a read cancelled with its
request can't hold up the isolate's later requests.

`totalMs` runs from the request reaching the Worker to the answer; `phases` are the request log's (below). Durations
only, under phase names: no request field, key, token or transaction. Like the log, they move only on I/O (the Workers
clock), so CPU-only work shows as 0. `pk_live_` apps never get them, nor does any error answer or any other endpoint
(`apps/api/test/timings.test.ts`).

## Logs

One JSON line per event (`src/log.ts`): `{"level", "ts", "event", …}`. Only typed fields can be logged: never JWTs,
signatures, bodies, keys, CKD responses, relay bodies or panic text. At runtime `log()` also drops any field named
`x-hana-home`, `sub`, `pathHash`, `path_hash`, `jwt`, `token`, `idToken` or `id_token`, wherever it is nested (D473).

`event: "request"`, one per API request:

| Field | |
|---|---|
| `requestId`, `appId`, `endpoint`, `method` (login relay only) | `endpoint` is the path; a login relay is always `/v1/login-relay`, never with its relayId |
| `relayIdIn` (login relay only, D984) | `header` (the fixed route) or `path` (the route before D984): when no `path` line is left, the old route can go |
| `outcome` | `ok` (< 400), `rejected` (4xx), `error` (5xx; logged at level `error`) |
| `status`, `code`, `nearTx`, `latencyMs` | |
| `colo` | Cloudflare data center that ran the request (`SIN`, …) |
| `phases` | ms per stage, below |
| `relayInstance` | `{cold, coldChainRead, blockRefresh, served, ageMs, warmed?}` of the relayer key object |
| `kid` | `/v1/identity/token`: the signing key's thumbprint (I); never the token, `sub`, `sid`, an address or the body |

| Phase | Covers |
|---|---|
| `app` | D1 app lookup (vault endpoints: ~0 when the per-isolate cache has the app, D78) |
| `limits` | rate-limiter round trips (vault endpoints: the IP and share limits are local bindings with no round trip, then the app quota object; the body read is in it too, D95) |
| `checks` | body, token, nonce, chain reads, signature, pre-checks (everything before the relay) |
| `settings` | share creation: the app's settings row (D1); `GET /v1/app`: the settings and `login_methods` rows, from the gate's end (overlaps `chain`) |
| `chain` | `GET /v1/app`: `get_scope` (and `get_config` when read), from the gate's end (overlaps `settings`) |
| `session` | share creation: signature check, then the session read and its retries (every 300 ms for up to 2 s while the node lags) |
| `insert` | share creation: wrapping K_s and the D1 insert |
| `share` | share actions: the KEK, the share row and (unlock, touch) the settings row (D1; the two rows side by side since 2026-12-09, so about the larger of `shareRow` and `settingsRow`, not their sum) |
| `advance` | unlock: re-wrap if needed and the counter update (D1) |
| `proof`, `limits`, `share`, `session`, `wallets`, `sign` | `/v1/identity/token` (I): the session signature, the per-session limit and marker, the share and settings rows, the chain session, the wallet proofs, signing |
| `records`, `session`, `insert`, `near`, `solana`, `sui` | `/v1/wallets/record` (W): the records' checks, the chain session, the D1 batch, the NEAR wallet's own write (D756), the Solana wallet's (D1099), the Sui wallet's (D1103) |
| `checks`, `budgets`, `path`, `rows` | `POST /v1/wallets/lookup` (D982), one after another: the body, token, nonce and signature; the audience and chain-gate reads with the three budgets; `get_identity` (and a member's root budget); the rows and the lookup's record (D1) |
| `audience`, `identityBudget`, `appBudget`, `sessionCount` | `POST /v1/wallets/lookup`, inside `budgets` (not added up): each read's own round trip (`audience` from the end of `checks`: `get_config` and `get_issuer` start earlier, beside the token check, so it is what is left of them, plus `scope_for_client`): the audience and chain-gate chain reads, the identity budget's limiter object, the app's limiter object, the session-key count (D1). The last two always run side by side; the first two only when the audience was known good without a chain read (the app's own web client, a cached `scope_for_client`, or since D1040 a shared client the env's config lists), else one after the other |
| `audClient`, `audConfig`, `audScope`, `audIssuer` | `/v1/login`, inside `scope` (`audClient`, `audScope`) and `chainGate` (`audConfig`, `audIssuer`), for the session token's check only; and `POST /v1/wallets/lookup`, inside `audience` (D1040; overlapping, not added up): the wait this request saw for `scope_for_client`, `get_config`, `get_scope` (only when the check asks for the scope's view: a shared client; summed if asked twice) and `get_issuer`. About 0 for an answer this instance had cached; the rest of the read when it was already in flight (the views started beside the token check). Never longer than the phase it is part of: `scope`, `chainGate` and `audience` start their clocks before their reads start (since 2026-12-16; before, a part could come out a millisecond or more longer on a busy machine, and the whole missed its reads' start) |
| `tokenCheck`, `standing`, `counter`, `scope`, `sessionKey`, `chainGate`, `link` | `/v1/login`, inside `checks` (parts of the lap, each read's own round trip, overlapping, **not added up**; 2026-12-09): the token check (a JWKS fetch when the keys aren't cached; a link token's is added; never named `token`, a field name the log drops, D473), `get_identity` (the standing), a copy of the same request in flight in this isolate, the audience read, the session-key read, the chain gate, the link precheck's reads (only with `linkJwt`; beside the three before it since D1246, judged after them). The nonce and the signatures are CPU only (0) |
| `quota` | `/v1/login`, inside `relay`: the app's quota on its limiter object, asked after every check (D100) |
| `keysWarm`, `relayWarm` | `/v1/login` (D1006; parts, overlapping, **not added up**, each absent when it did not run): `keysWarm` the fetch of Google's keys begun beside the gate (absent when the isolate held fresh keys; `tokenCheck` then holds only what was left of this request's own fetch); `relayWarm` the round trip that told the relayer key object beside the chain reads (begun after the token check; never for a passkey proof). Absent from a line written before they settled |
| `tail` | `/v1/login`: from the relay's answer to the response. Every write after the relay runs after the response (`waitUntil`), so this is 0 on the Workers clock; anything else means something there waits |
| `ipLimit`, `appLimit`, `shareLimit` | the vault's limits, inside `limits` (parts, not added up; 2026-12-09): the per-IP binding, the app's quota object, the per-share binding. The two bindings answer from a local count (D95), so they should read 0; `appLimit` is the one round trip. `ipLimit` alone on the endpoints that ask only the per-IP limit (the lookup and the other instant sign-in routes, the identity token) |
| `shareRow`, `settingsRow` | share actions, inside `share`: the share row and (unlock, touch) the settings row (D1) |
| `switch`, `tokenCheck`, `standing`, `pathBudget`, `rowsRead`, `record` | `POST /v1/wallets/lookup` (parts, not added up; 2026-12-09): inside `checks` the env's switch (one D1 statement at every lookup) and the token check; inside `path` `get_identity` and, for a member only, its account root's budget object; the rows read (`rowsRead`: it starts beside `get_identity`, so it overlaps `path`; a second read, a member's root's or a retry, is added to it) and, inside `rows`, the lookup's record (D1) |
| `relay` | round trip to the relayer key object (on `/v1/login`: from the end of `checks`, so the app's quota, `quota`, is in it) |
| `relayDispatch` | inside it, until broadcast: = `relayQueue` + `relayChainRead` + `relaySign` + `relayPersist` (summed over retries) |
| `relayQueue` | waiting for earlier critical sections of the same key |
| `relayChainRead` | access-key / block reads (cold start without reservation, block > 60 min old by its own timestamp, recovery) |
| `relaySign` | signing (~0: the Workers clock moves only on I/O) |
| `relayPersist` | confirming a new nonce reservation (0 inside one) |
| `relayOutcome` | broadcast to executed outcome |

`relayInstance`: `cold` this relay started the instance; `coldChainRead` that start read the chain; `blockRefresh`
the block hash was re-read; `served` relays this instance handled before; `ageMs` since it started; `warmed: true`
(D1006) when a warm-up sent ahead of this relay did the cold start or the block read, so `cold`, `coldChainRead` and
`blockRefresh` read false for a relay that would have had them true (set on the first relay after it only).

Passkey events (D972, `/v1/login`; each with `appId` and `requestId`, never a proof, key, `sub` or credential id):
`passkey_verifier_mismatch` (error; `nearTx`), `passkey_relays_stopped` (error), `passkey_alarm_failed` (error;
`what` `first_time_high` / `app_mismatch_count` / `ip_mismatch_count` / `verifier_mismatch`: a count or event that
could not be written), `passkey_seen_write_failed` (error), `rate_limit_unhit_failed` (warn). The late-outcome queue
(D1097): `late: true` on `passkey_verifier_mismatch` and `passkey_address_refusal` lines the cron writes,
`passkey_late_unqueued` (error, from the relayer object: `nearTx`, `code` `write_failed` / `ticket_too_long`),
`passkey_late_claim_failed` (warn: the claim's write failed or took over 3 s; the request records the refusal
itself), `passkey_late_outcome_failed` (warn: a row left for the next run), `passkey_late_hold_failed` (warn: the address's
hour-long hold after a late mismatch could not be written), `passkey_late_pruned_unrecorded` (error, `pruned`: rows
still `pending` deleted by the 7-day prune, outcomes never recorded), and the cron's lines above. A `tx` answer
without `final_execution_status` is judged on the settled check alone. Every
passkey route's lines carry its own `endpoint` (they all said `/v1/login` before D1097).

Other events: `relay_dispatched` (`pool`, `keyIndex`, `method`, `nearTx`, `nonce`, `attempt`), `relay_retry`
(`code` `invalid_nonce` / `expired` / `dropped`), `relay_dispatch_failed`, `relay_failover` (`pool`, `keyIndex` the failed
one, `method`, `code`: a claimed relay moving to the next key, D455), `jwks_sync` (`added` = Adds proposed,
`removed` = Removes proposed, `executed`, `kids`), `jwks_sync_failed` / `jwks_sync_skipped` (`code`),
`jwks_sync_note` (`code`, `kids`, `changeId`; warn or error, G: `paused`, `unpublished_change` (error),
`removal_of_published_kid`, `pending_mismatch` (error), `held_after_cancel`, `queue_full`, `issuer_full`,
`last_key_kept`, `execute_raced`), `issuer_key_change_cancelled` (error, G: `method`, `kids`, `changeId`), `jwks_tx`
(`method`, `nearTx`, `code` `raced` / `send_failed` / `method_not_allowed`), `chain_gate_unavailable` (warn, G:
`code` `get_config_failed` / `get_issuer_failed`), `near_rpc_failover` (warn, D435: `method` the JSON-RPC method, `code` `network` / `timeout` / `http_5xx` / `http_429` / `not_jsonrpc` / `not_synced`, `rpcEndpoint` and `nextRpcEndpoint` indexes, 0 being `NEAR_RPC`; never a URL), `jwks_stale`, `key_observation_failed` (`code` `jwks` / `token`), `vault_page` (`latencyMs`: its D1 reads), `vault_maintenance`
(`pruned`, `prunedConsents`, `blanked` (D1008: dead shares whose wrapped key was emptied this run), `rewrapped`, `unknownKek`), `vault_blank_ended_failed` (error, D1008: that update failed; the rest of the run went on), `revoked_shares_prune_failed` and `revoked_record_unavailable` (D996) are gone with the record (D1014), `consent_status_unavailable` (warn, D511), `vault_rewrap_unreadable` (`unreadable`), `vault_kek_unavailable`, `vault_share_unreadable`,
`first_session_write_failed` (`what` `scope` / `marker`), the usage writer's (C4) `usage_write_failed` (`code`
`connection` or `pg_<SQLSTATE>`, `attempt`), `usage_write_rejected` (`code` `invalid_event` with `problems`, or
`pg_22023`), `usage_uid_unavailable` (`code` `missing_key` / `bad_key` / `bad_path`), `usage_org_unavailable`,
`identity_usage_sync` (`synced`) / `identity_usage_sync_failed`, `usage_partitions_failed` (`code`), the usage roll-up's (D1132) `usage_rollup` (`rollup`: `{apps, slices, rows, written, finalized}`), `usage_rollup_failed` (`code`: `connection`, `pg_<SQLSTATE>`, `d1_unavailable`, `bad_row`, `state_unwritten`, `stale_unwritten`), `usage_rollup_check` (warn, `code` `d1_unavailable`) and `usage_rollup_stale` (warn, `code`, `hours`), `owner_token_release_failed`, `gas_override_ignored`, `auto_approve_policy_invalid`
(`problems`), the check before a new wallet's (D1231) `wallet_check_failed` (error, `code` `no_issuer_binding` / `issuer_<status>` / `bad_answer` / `issuer_unreachable` / `timeout`; with `trial_` in front for report's second question, which changes no sign-in), `wallet_result_failed` (warn), `wallet_check_cleanup_failed` (error), `one_wallet_count_failed` (warn), `one_wallet_import`, `one_wallet_alert` (warn, `code` the reason) and `one_wallet_job` (error), none with a sign-in or a mark id, and `walletCheck` on `/v1/login` lines (`open`, `listed` or the reason it was refused), the identity token's (I) `identity_unavailable` (`code`: `no_identity_config`, `bad_public_keys`,
`active_kid_not_published`, `no_sub_key`, `bad_sub_key`), `identity_signer_unavailable` / `identity_sign_failed`
(`code`: `no_signing_key_for_active_kid`, `signing_key_unusable`, `self_verify_failed`, `unknown_signer_kind`, `signer_kind_missing` (a KMS key ARN without `IDENTITY_SIGNER`), and for
the KMS signer `no_kms_key_arn`, `no_aws_credentials`, `kms_bad_key_arn`, `kms_bad_credentials_format`, `kms_timeout`,
`kms_unreachable`, `kms_access_denied`, `kms_bad_credentials`, `kms_key_disabled`, `kms_key_not_found`,
`kms_key_usage`, `kms_throttled`, `kms_internal`, `kms_error`, `kms_bad_answer`, `kms_bad_signature`; never a
credential, a request or a signature), `identity_ceiling` (error), `identity_volume_alert` (error: past the global soft line),
`identity_bad_session_path` (error), `identity_count_failed`, `identity_maintenance` (`pruned`), batch C's `rpc`
(`method`, `requestId`, `orgId`, `actorKind`, `outcome`, `code`: one per RPC call, never its input or the actor's id
or email), `drift_detection` (`added`; error `code: internal`), `console_rpc` (`code: breaker_event_failed`,
`settle_failed`), C6's `owner_cap_event_failed` and `owner_allowance_check` (`code` `owner_allowance_low` (warn),
`near_unavailable` / `event_write_failed` (error)), and `owner_token_release_failed` with `endpoint: step_up`; the
wallet directory's (W) `directory_write_failed` (error, `code` `no_table` / `internal`), `directory_sync_failed` (warn,
`near_unavailable`) and `directory_unavailable` (warn, `no_user_id_key`, `no_sub_key` or `bad_sub_key`, at most every 10 min per isolate), each with
`requestId`, `endpoint` and `appId` only, never a sub, an address or a user id; a console
owner action's request line has `endpoint: ConsoleRpc.ownerAction`; and from the page
Workers `vault_host` and `auth_page` (`code`).

## Console Worker (`apps/console`, its own Worker) and console-auth · C7, C9, C10

The partner console's Worker (`hana-id-console-<env>`), on `console.origin`, and the thin console-auth Worker
(`hana-id-console-auth-<env>`) on `console.authOrigin`. Batch C7 built the backend; C9 (branch `feat/batch-c-9`, not
merged) adds partner sign-in, the read-only routes, the SPA and the route config: `workers_dev: true` on its own
`workers.dev` name in a dev env, else a Custom Domain on the origin's host; never preview URLs (D294). C10 (from
`feat/batch-c-10`, merged) adds fresh sign-in and the write routes ("Fresh sign-in", "Signed-in writes" below).
D240–D244, D290–D297, D342, D343, D350–D358.

**Every request.** The Worker runs first (assets with `run_worker_first`). A host other than `CONSOLE_ORIGIN`: `404`
`Not found`. A non-GET/HEAD request without all four CSRF checks (`Sec-Fetch-Site: same-origin`, `Origin` =
`CONSOLE_ORIGIN`, `x-hana-console: 1`, `content-type: application/json`, or exactly `application/octet-stream` on
`/api/orgs/:org/apps/:app/logo`, D300): `403 {"error":{"code":"csrf",…}}`. `/api/*` goes
to the routes below (any other path `404 not_found`, a wrong method `405` with `allow`); anything else is the SPA
(`GET`/`HEAD` only: the Vite build of `apps/console/web`, with the single-page fallback for unknown paths). Every
response carries the console CSP, `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy: same-origin`,
`X-Content-Type-Options: nosniff` and `Strict-Transport-Security: max-age=63072000; includeSubDomains`; `/api/*` also
`Cache-Control: no-store`. Errors are `{error: {code, message}}` with the RpcCode → HTTP map of console-core
(`RPC_HTTP_STATUS`, `CONSOLE_ERROR_STATUS`); the message is the console's own, never the API's text.

**The build id (D406).** Both Workers answer `GET`/`HEAD /.well-known/hana-build` on their own origin with
`{"build": "<id>" | null}\n` (`application/json; charset=utf-8`): the build id the Worker was deployed with (the
`HANA_BUILD` var, set only by its `run deploy`, the shared wrapper `packages/env/src/stamped-deploy.ts`; `null` when
unset or not an id). The console's carries its usual headers and `no-store`, needs no CSRF check, and answers any other
method `405` (`allow: GET, HEAD`); console-auth's carries the auth origin's headers (the allow-nothing CSP, `no-store`)
without reaching the console, and any other method is its usual `404`. The SPA's `index.html` (`GET /`) carries
`<meta name="hana-build" content="<id>">`, written by its `vite build` (`apps/console/scripts/build-stamp.ts`).
`deploy-check <env>` reads all three (`docs/operations.md` "Checking a deploy").

### Sign-in (the Google code flow with PKCE; D75, D290–D293)

| Route | Request → answer | Notes |
|---|---|---|
| `POST /api/auth/start` | `{purpose: "login", invite?: <b64url of 32 bytes>}` → `{startUrl: "<authOrigin>/start?f=<43 chars>"}` and `Set-Cookie: __Host-hana_pre=…; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=600` | CSRF rules. Stores an `auth_flows` row: `sha256(f)`, `sha256(state)` (state = `b64url(sha256("hana-console/auth-state/v1\0" ‖ f))`), a PKCE verifier, the login nonce (console-core `consoleLoginNonce`), `scope = 'openid email'`, the pre-flow cookie's sha256, 5 min. An `invite` whose sha256 names no open, notified invite: `403 invite_invalid`, no flow (D293); a valid one binds the flow to it and its address becomes Google's `login_hint`. `400` for another purpose or field |
| `GET <authOrigin>/start?f=` | → `303` to `https://accounts.google.com/o/oauth2/v2/auth` with `client_id`, `redirect_uri=<authOrigin>/callback`, `response_type=code`, `scope`, `prompt=select_account`, `state`, `nonce`, `code_challenge` (S256), `login_hint` when set; `Set-Cookie: __Host-hana_af=…` (same attributes) | The flow is found and marked started in one statement: unknown, expired, already started, a malformed or extra query: the static 400 page. No client id configured: the static page with `503` |
| `GET <authOrigin>/callback?code&state` | → `303` to `<console.origin>/api/auth/complete?h=<43 chars>#` (an empty fragment: the implicit-flow guard), `__Host-hana_af` cleared | Only with `code` and `state` (each once), `sha256(state)` a started, unused, unexpired flow and `sha256(__Host-hana_af)` its cookie: found and marked used in one statement (a wrong or missing cookie consumes nothing). Then the code exchange (`https://oauth2.googleapis.com/token`, the client secret, the verifier; 8 s, 32 KiB) and the token check (`auth-token.ts`: RS256 on Google's JWKS, `iss`, `aud` and `azp` the console client, the flow's nonce, `exp`, `iat` ≤ 120 s old and ≤ 60 s ahead, the claims by scope: D290). A login writes a 60 s `handoff_codes` row with `{provider, sub, email, hd}` only. A step-up flow (C10) runs its pending action instead and answers `303 <console.origin>/actions/:id#` ("Fresh sign-in" below). Anything else (`error=`, no query, a token in place of a code, a refused token, a Google 4xx): the static 400 page, no `Location`; Google 5xx, timeout, JWKS down or no secret: the same page with `503` |
| `GET /api/auth/complete?h=` | → `303 /` with `Set-Cookie: __Host-hana_cs=…; Path=/; Secure; HttpOnly; SameSite=Strict` and `__Host-hana_pre` cleared, or `303 /signin#error=<code>` | The handoff must be unused, inside its 60 s and its flow's `pre_cookie_hash` this request's `__Host-hana_pre` (found and used in one statement, then scrubbed). The membership rules then run (spec "Membership rules at sign-in": a disabled user `user_disabled`; an invite bound to the flow is accepted in one D1 batch, `invite_invalid` or `already_member`; no invite: an existing user with a membership in an active org whose `required_hd` is null or the token's `hd`, else `not_invited`); success writes the session (2 h idle, 12 h absolute, `/24` or `/48` and country kept for staff), the user's `last_sign_in_at` and current verified address, and `session.signed_in`, in one batch. Codes: `not_invited`, `invite_invalid`, `already_member`, `user_disabled`, `expired`, `rate_limited`, `internal` (D292) |
| `POST /api/auth/logout` | `{}` → `{}`, the session cookie cleared | Session and CSRF rules; revokes this session (`session.signed_out`); `401` without a session |

The static page (auth origin): `text/html`, no script, one link to `<console.origin>/signin#`, the same text for every
refusal. Every auth-origin answer carries `Content-Security-Policy: default-src 'none'; frame-ancestors 'none';
form-action 'none'; base-uri 'none'`, `Cache-Control: no-store`, `Referrer-Policy: no-referrer`,
`X-Content-Type-Options: nosniff`, `Cross-Origin-Opener-Policy: same-origin` and HSTS. `/api/auth/*` and the two
auth-origin routes share a per-IP limit: 10 a minute per IP (IPv6 by /64), key `<env>:console-auth:<ip subject>` on
`CONSOLE_IP_LIMIT`; past it `429` (`retry-after: 60`; the static page on the auth origin, `/signin#error=rate_limited`
from complete). Audit rows: `session.signed_in` (`invite: true|false`), `session.signed_out`, `signin.refused`
(`not_invited` with the address's sha256 only, `user_disabled` with the user id; system actor `console-sign-in`).
Logs: `auth_start`, `auth_callback`, `auth_complete`, `invite_accept`, with codes and, for a refused claim, its name
only; never a token, code, cookie, address or `sub`.

**`AuthHandler`** (named export, a `WorkerEntrypoint` with `fetch`; no route: bound only by console-auth as
`CONSOLE`): answers only `GET /start` and `GET /callback` on `CONSOLE_AUTH_ORIGIN` (anything else `404`, with the
auth-origin headers). **console-auth** (`apps/console-auth/src/index.ts`): forwards exactly those two requests
unchanged (URL, cookies, `cf-connecting-ip`) to `CONSOLE` and sets the auth-origin headers again on the answer;
any other path, method or host is `404 text/plain` without calling the console; a failing binding is `503`. It has no
secret, D1, Hyperdrive or R2; vars `AUTH_ORIGIN`; invocation logs off.

### Signed-in reads (read-only; D296)

Each needs a live session (`401 unauthenticated` otherwise) and, under `/api/orgs/:org`, a membership of that org
whose `required_hd` (if set) is the session's `hd`; anything else, a malformed id included, is `404 not_found`. The
role is read from `members` on every request.

| Route | Answer |
|---|---|
| `GET /api/me` | `{user: {id, email}, memberships: [{orgId, orgName, status, role}], features: {users}, sessionExpiresAt, envName}`: every hd-matching membership, frozen orgs included (read-only); `features.users` is whether the Users screen is on (`USERS_SCREEN`, from the manifest's `console.usersScreen`, D357, D702); `envName` is the env's name (`ENV_NAME`, only in a manifest name's shape), for the client snippet's `environment` (D703); `sessionExpiresAt` (ms) is this session's 12 h absolute end, for the SPA's warning before it (D424; the 2 h idle end isn't answered: each request moves it) |
| `GET /api/orgs/:org` | `{org: {id, name, status, requiredHd?}, role}` |
| `GET /api/orgs/:org/apps` | `{apps: AppSummary[]}` (`ConsoleRpc.listApps`) |
| `GET /api/orgs/:org/apps/:app` | `{app: AppDetail, now}` (`now`: the answer's time on the server's clock, by which the SPA judges what is still waiting, D701; `ConsoleRpc.getApp`: origins with their display form and IDN flag, pending and active guarded changes, keys, settings); another org's app `404` |
| `GET /api/orgs/:org/members` | `{members, invites, grants}`: members (address, role in force, `pendingOwnerFrom`, `addedBy` a user id or `hana`; no `sub`), open invites (`notified` says whether the link works yet), live owner grants |
| `GET /api/orgs/:org/audit?cursor=` | `{entries, next?}`: the org's `audit_log` rows (`source: "console"`) merged newest first with `ConsoleRpc.listChanges` (`source: "api"`), 50 a page, cursor `<audit seq>.<change seq>`; staff shown as `hana` with no address, no `sub`, no IP prefix; a malformed cursor `400` |

The ConsoleRpc calls carry the member actor (`id`, `sub`, `email`, `sessionHash` = b64url of the session's id hash),
the request's id and `cf-connecting-ip`.

### Fresh sign-in (step-up; C10, D354)

| Route | Request → answer | Notes |
|---|---|---|
| `POST /api/orgs/:org/actions` | `{kind, params, returnTo?}` → `{id: "act_…", kind, decoded, expiresAt, returnTo}` | An owner of an active org. Builds the canonical action and its Google nonce: the origin-change layout (`origin.add` `{appId, add, remove?, frameOnly?}`: normalised, checked against the API's origin rules with `NETWORK` and `REFUSED_ORIGINS`, ≤ 20 origins; D934: `frameOnly` a subset of `add`, not the localhost wildcard, and the v2 layout when it isn't empty), the settings-change layout (`policy.set` `{appId, policy}`, validated by `@hana-id/core/policy` at the app's session TTL, and refused `policy_invalid` "Auto-approve is off for apps that share a wallet" before any sign-in for an app whose `sharedWallet` is set (D915); `raw_sign.on` `{appId}`, live apps only), the contract's owner-action layout at the scope's `action_nonce` read with an uncached `get_scope` (`owner_action` `{scopeId, method, change?, changeId?, aud?}`: `propose_change` with `{kind: "AddClient", aud, clientProof, piiWarningAccepted: true}`, `{kind: "SetAllowShared"}` or `{kind: "SetOwners"}` (built from the org's owners, D353), `cancel_change`, `remove_client`, `disable_shared_login`; the member must be an on-chain owner, else `403 not_owner`), else the generic step-up layout bound to this session (`app.resume` `{appId}`, `app.settings` `{appId, persistence?, sessionTtlMs?, idleTtlMs?, googleWebClientId?}`, `member.invite` `{email, role}`, `member.role` `{userId, role}` (both: one owner more than 20 is `409 owner_limit`, before any sign-in and again in the write, D1249), `member.remove` `{userId}`, `org.policy` `{requiredHd}`, D355), and the partner-labels layout (D894: `labels.set` `{scopeId, labelId?, document, appIds}`, which the API previews first (`ConsoleRpc.previewLabels`: its problems refuse the action as `400 label_invalid`, and `decoded.preview` is what users would see, with example values), the nonce over the document's sha256, the sorted apps and the scope's `labels_version`; `labels.remove` `{scopeId, labelId}`; both return to the scope's page; no console screen offers them yet, piece 4). `returnTo` `{page, appId?}` names the page that started the action, where the action page's back link goes (D711): `page` from the kind's allowlist (`origin.add` origins; `policy.set`, `raw_sign.on` signing; `app.resume` suspend; `app.settings` sessions or email; `owner_action` scope or email; `member.*`, `org.policy` members; the first is the default without `returnTo`), and an app's page names the action's own app (`appId`, if given, must match) or, for `owner_action` from the Email login tab, an app of this org on the action's scope (`getApp`). A bad `returnTo` is refused before anything is stored: `400 bad_request` (not `{page, appId?}`, a page the kind has no use for, an app that isn't the action's or isn't on its scope), or `404 not_found` for an app that isn't this org's (missing, deleted or another org's: the same answer). The answer's `returnTo` is the path the console built from those ids (`/orgs/:org/apps/:app/<page>`, `/orgs/:org/scopes/:scope`, `/orgs/:org/members`), never a value from the request; it is stored with the action. Stores `pending_actions` for 5 min. `decoded` is what the page shows: origins with their display form and IDN flag, the validated policy with its `policyId` and label (the consent preview), on-chain owners as members, never a `sub`. Refused before any sign-in: `400 bad_request`, `origin_refused`, `policy_invalid`, `invalid_client_proof` (a pasted proof checked for its signature, `aud`, the client-proof nonce and the claim allow-list, D350), `403 not_owner`, `404`, `409 conflict` (a pending change of the same kind, 10 open invites, …), `503 near_unavailable`; a 48 KiB body cap |
| `POST /api/actions/:id/google` | `{}` → `{startUrl}` | The action's own session only (else `404`), unused and unexpired (else `409 step_up_expired`). Creates the `auth_flows` row: `purpose = 'step_up'`, `scope = 'openid'`, the action's nonce, the session's `sub` as `login_hint`, expiring with the action. Shares the per-IP limit of `/api/auth/*` |
| the callback (above) | → `303 <console.origin>/actions/:id#` | After the token checks (`scope=openid`: exactly the claim allow-list, `at_hash` matching the exchange's access token): the token's `sub` must be the session user's (`sub_mismatch`), the action unused and unexpired (`step_up_expired`), its session live (`session_ended`), the member still an owner of the active org (`forbidden`). Then it runs: `origin.add` → `ConsoleRpc.changeOrigins`, `policy.set` / `raw_sign.on` → `proposeChange` (the token as `stepUpJwt`; the API verifies it itself), `app.resume` → `setSuspended(false)`, `app.settings` → `updateSettings`, `owner_action` → `get_scope` again (a moved `action_nonce` is `nonce_moved` and nothing is sent), then `ConsoleRpc.ownerAction` with `auth: {Oidc: {jwt}}` on the stored arguments; `member.*` and `org.policy` consume the action, apply the change and write its audit row in one D1 batch. The action is used once whatever the outcome; the token is never stored |
| `GET /api/actions/:id` | → `{id, kind, status: "pending" \| "ok" \| "failed" \| "expired", decoded, expiresAt, returnTo, outcome?}` | The action's user only (`404` otherwise). `returnTo`: the stored path (an action stored before it existed: the kind's default page from its ids, D711); the SPA uses it only when it is one of its own action pages. `outcome`: `{status, code?, message?, version?, changeId?, inviteId?, grantId?, nearTx?, relayStatus?, noChange?}`. A refusal after the token verified is also an audit row, `step_up.failed` |

**Request labels (D899).** `labels.set` `{scopeId, labelId?, document, appIds}` is built from `previewLabels` (a refusal
there, such as `label_invalid`, `env_mismatch` when labels are off here, `forbidden` while Journear has them switched
off, or `conflict`, is answered before any fresh sign-in); its `decoded` is the confirmation page's review: `apps` by
name, `preview`, `diff` and `reviewRequired`. `labels.remove` `{scopeId, labelId}`'s `decoded` names the `apps` that lose
their labels and the `waiting` change it cancels too. Both may return to an app's Request labels tab
(`returnTo: {page: "labels", appId}`, an app of the action's scope) or, by default, to the scope's page.

### Email login page (build plan batch 9, D444, D447)

`GET /api/orgs/:org/apps/:app/email` (any member, a frozen org too): `{emailOn, scopeId, scope: {clientOnChain, pending: {changeId, unlockAt, executable} | null, youAreOnChainOwner} | {unavailable}, otherAppsEmailOn, available, deliverability: {days: [{day, sent, bounced, complained, refused}]} | {unavailable}, now}`. `executable` is judged by the Worker's clock, `now` (D713): the page measures its own clock against it, re-reads once at `unlockAt` and shows Execute when the answer says `executable`. 404 for another org's app (`getApp` first; the issuer is asked only after it).
Writes: `POST …/actions` `{kind: 'app.settings', params: {appId, loginMethods: 'google,email'}}` (fresh sign-in; any of the three values; email refused without an email issuer bound; adding Google to an email-only app, or leaving email out of it, refused before the sign-in, and so is an owner action that would let Google into its scope, D1228) and `{kind: 'owner_action', params: {scopeId, method: 'propose_change', change: {kind: 'AddEmailClient'}}}` (fresh sign-in, the on-chain owner's; the console asks `ISSUER.clientProof`: `email_not_enabled` is 409 "Turn email login on…", `rate_limited`, a pending or present client 409) or `{method: 'remove_client', aud: 'email:<scope>'}`; `POST …/apps/:app/off` `{what: 'email', expectedVersion}` (owner, immediate, a frozen org too). `execute_change` is the existing `POST …/scopes/:scope/execute`.

### Signed-in writes (C10, D356)

The session, the membership (as for the reads) and the CSRF rules, then the role: a viewer (a pending owner included)
gets `403 forbidden` on every owner route. In a frozen org only the cancels and the kill switches stay open (✓ below);
any other write is `403 org_frozen`. Each ConsoleRpc write writes an outcome `audit_log` row after the RPC returns
(app_changes stays authoritative), with the RpcCode of a refusal.

| Route | Body → answer | ConsoleRpc / effect | Frozen |
|---|---|---|---|
| `POST /api/orgs/:org/apps/:app/origins/remove` | `{remove, expectedVersion}` → `{version}` | `removeOrigins` (immediate; counted by the breaker); `origins.removed` | ✓ |
| `POST /api/orgs/:org/apps/:app/origins/frame-only` | `{origins, expectedVersion}` → `{version}` | `frameOnlyOrigins` (D934: immediate, an owner, no fresh sign-in, open while frozen; counted by the breaker); `origin.frame_only` | ✓ |
| `POST /api/orgs/:org/apps/:app/off` | `{what: "policy" \| "raw_sign" \| "email", expectedVersion}` → `{version}` | `turnOff`; `app.turned_off` | ✓ |
| `POST /api/orgs/:org/changes/:id/cancel` | `{}` → `GuardedChange` (a `gc_` id) or `LabelChangeView` (an `lc_` id: a waiting request labels change, D899) | `cancelChange`; `change.cancelled` (an `lc_` cancel's row names no app and carries `{changeId}`) | ✓ |
| `GET /api/orgs/:org/scopes/:scope/labels` | → `listLabels`' answer and `now` (the server's clock, D701) | any member (D899, the Request labels tab); `404` for a scope not of the org | ✓ |
| `POST /api/orgs/:org/apps/:app/suspend` | `{}` → `{suspendedBy}` | `setSuspended(true)`, bit 4; `app.suspended` (resuming is the `app.resume` action) | ✓ |
| `POST /api/orgs/:org/apps/:app/profile` | `{name, expectedVersion}` → `{version}` | `updateSettings({name})`; `app.renamed` | — |
| `POST /api/orgs/:org/apps/:app/logo?expectedVersion=` | the raw image → `{logoUrl, version}` | `logoUploadRoute` (below) | — |
| `POST /api/orgs/:org/apps/:app/logo/remove` | `{expectedVersion}` → `{version}` | `logoRemoveRoute` (`setLogo(null)`) | — |
| `POST /api/orgs/:org/apps/:app/policy/check` | `{policy}` → `{policyId, label, policy}`, or `400 {error: {code: "policy_invalid", …}, problems}` | `getApp` (the session TTL), then the validator; writes nothing (the editor's preview, D352) | — |
| `POST /api/orgs/:org/apps/:app/keys` | `{}` → `KeyView` | `createKey`; `key.created` (`409 key_limit` past 5) | — |
| `POST /api/orgs/:org/apps/:app/keys/:key/rotate` | `{}` → `KeyView` and `oldKeyRevokedAt` | `rotateKey` (the old key works 24 h more); `key.rotated` | — |
| `POST /api/orgs/:org/apps/:app/keys/:key/revoke` | `{}` → `{}` | `revokeKey` (immediate; never the breaker, 20 an org a clock hour, D935); `key.revoked` | ✓ |
| `POST /api/orgs/:org/invites/:id/revoke` | `{}` → `{}` | CONSOLE_DB: the org's open invite and its grant (`409 not_pending` once ended) | ✓ |
| `POST /api/orgs/:org/owner-grants/:id/cancel` | `{}` → `{}` | CONSOLE_DB: until `owner_from`; the person stays a viewer | ✓ |
| `GET /api/orgs/:org/platform-keys` (D918) | → `{keys, platform: {enabled, frozen}, scopes (the org's test scopes), people: {userId: email}, role, now}` | any member; `listPlatformKeys`; `people` names only current members of the org (a registrant who left reads as "a former member") | ✓ |
| `GET /api/orgs/:org/platform-activity?app=&before=` (D930) | → `{calls: [{seq, at, keyId, method, route, appId?, status, code?, requestId}], next?, keyLabels: {keyId: label}, apps: [{id, name}] (the platform-created ones, the filter), appNames: {appId: name}, platform: {enabled} \| null}` | any member, frozen orgs too; `platformCalls` (50 a page; never the caller's network), `listPlatformKeys`, `listApps`; `400 bad_request` for a malformed `app` or `before` | ✓ |
| `GET /api/orgs/:org/platform-keys/:keyId` (D918) | → `{key, people, role, accept, confirm, owners (D930: the org's owners now), now}` (`accept`/`confirm`: `{allowed}` or `{allowed: false, reason}`) | any member; reads only: the role, the org's state, the key's state, four eyes' person checks and an uncached on-chain read of each scope's owners | ✓ |
| `POST /api/orgs/:org/platform-keys/:keyId/revoke` (D918) | `{reason?}` → `{key}` | `revokePlatformKey` (immediate; a kill switch); `platform_key.revoked` | ✓ |
| `POST /api/orgs/:org/platform-keys/:keyId/cancel` (D918) | `{}` → `{key}` | `cancelPlatformKey` (a waiting key); `platform_key.cancelled` | ✓ |
| `POST /api/orgs/:org/scopes/:scope/execute` | `{changeId}` → `{status, nearTx?}` (`422` with the relay's `code` when the contract refuses) | `ownerAction(execute_change)` (no token: anyone may execute a matured change); `owner_action.executed` | — |
| `GET /api/orgs/:org/scopes/:scope` (viewer) | → `{scope: {id, actionNonce, allowShared, clients, sharedLoginRemovalWarning, owners, pending}, drift: {hasDrift, missingOnChain, notOrgOwners, unknownOnChain}, youAreOnChainOwner, emailOnly, signInUnread, now}` (`emailOnly`: the scope takes no Google sign-in on chain and its apps, not deleted, offer email alone, so the page shows nothing about Google; `signInUnread`: the API didn’t say how users sign in, `emailOnly` is then false and the page says so and offers only what stops a way to sign in (removing a client, turning shared login off); `now`: the Worker's clock that judged each pending change's `executable`, D713) | `get_scope`, uncached; owners as `{kind: "member", userId, email, orgOwner}`, `{kind: "near", accountId}` or `{kind: "other_google"}`, never a `sub` | ✓ |
| `GET /api/orgs/:org/scopes/:scope/client-proof-helper?clientId=` | → the helper page, `Content-Disposition: attachment` | The scope's client-proof nonce at its current `action_nonce`; Google's implicit flow with `scope=openid` (D351) | ✓ |
| `GET /api/orgs/:org/users?scope&search&cursor`, `GET /api/orgs/:org/users/:userId` (viewer) | → `{users, next?}`, `{user}` | `404` while `USERS_SCREEN` is off (D357). `ConsoleRpc.listUsers` / `getUser` (the wallet directory's), re-shaped field by field: `{userId (u1_…, D346), supportId, scopeId, createdAt, lastSeenAt, accounts: [{kind, status}], wallets: [{chain, address, firstSeenAt, lastUsedAt}], email, name}` (`name`, D714: `{givenName, familyName}` the user shared from Hana Home with one of the org's live apps in the scope, or null; a malformed one drops the row, an older API's missing one reads null) and, for one user, `emails: [{appId, appName, email, sharedAt}]` (D411: only addresses the user shared with the org's apps; a malformed address drops the row, an app name that isn't one display-safe line shows as "Unnamed app"); never a `sub`, an identity key or an unshared address. `search` also takes a full email address (exact, among shared ones). Each user carries `sharedScope` (D925; a missing one reads false) | ✓ |
| `POST /api/orgs/:org/users/link` (owner, D925) | `{query, purpose: 'panel' \| 'search'}` (strict; `query` 1–64 characters) → `{link}` (`ConsoleRpc.linkUser`'s, rebuilt field by field by `userLinkView`, the audit reference never in it; a malformed answer is `500`) | `404` while `USERS_SCREEN` is off. A viewer is `403 forbidden` by the route matrix, before anything is counted or read. Then (after PR 153's review): the console's own flood limit, 10 a minute a member (`CONSOLE_IP_LIMIT`, key `<env>:console-lookup:<member id>`; `429`, its row written at most once per member per clock hour, read through console migration 0006's index); a frozen org is `403 org_frozen` (the route is not `frozenOk`, and records the refusal); an API without the method (a console deployed first) is `500 internal` "Looking up a person across your apps isn’t available yet. Try again later.". After the RPC, before the answer, the `users.link_view` audit row: `target` the person's audit reference (`lr1_…`, not their ID; null when nothing was found), `app_id` the app whose own code matched, `details` `{by: purpose, kind, of}` or `{by, code}` for a refusal (`not_found`, `ambiguous`, `bad_request`, `rate_limited` once an hour, `org_frozen`, `unavailable`, `forbidden`), outcome `ok`/`failed`; never the code typed. The answer's row is inserted only while the member is an owner now (`ownerNow`), not disabled, within the org's `required_hd` and the org not frozen (read in the insert); when that fails, an unguarded row with no target and `{by, code: 'forbidden' \| 'org_frozen'}` and `403 forbidden` with no data; a row that can't be written `500 internal` and no answer. The API's words for `rate_limited`, `ambiguous` and the panel's `bad_request` are passed on; every other refusal is its code. POST, so no code lands in a URL; a GET of `/users/link` is the user detail's (`404`) | ✓ |

C12's report routes and C14's pending-upgrades page are routed here too, for any member (frozen orgs included), each
its own backend's checks and answers: `GET /api/orgs/:org/usage?from&to&by&apps`, `/statements`, `/statements/:month`,
`/statements/:month.csv` and `.pdf`, `/ledger/:month.csv` (reports.ts, "Report backend" below) and
`/governance/pending-upgrades` (governance.ts, "Pending upgrades" below). The SPA's screens over them (D370–D374):
`/orgs/:org/usage` (the report form and table), `/orgs/:org/statements` (the list, the ledger CSV of any month) and
`/orgs/:org/statements/:month` (the on-screen statement), and `/orgs/:org/upgrades` (the pending-upgrades view); the
files are plain `<a href download>` links to these routes (the browser builds no file; the ledger of an issued month at
its statement's `?asOf=`).

**The SPA's pages (D421).** A sidebar frame (the org, a switcher when the member has several, the sections, sign
out). `/orgs/:org` lists the apps (an empty org shows what to send Hana); `/orgs/:org/apps/:app` is the app's overview
(the copyable App ID and publishable key, changes waiting, the getting-started checklist, a settings summary) and its
sections are nested routes: `/origins`, `/keys`, `/sessions` (login and session settings), `/signing` (the
auto-approve policy and raw signing), `/branding` (name and logo), `/suspend`. The other pages: `/orgs/:org/members`,
`/scopes/:scope`, `/users`, `/usage`, `/statements`, `/statements/:month`, `/upgrades`, `/audit`; `/actions/:id`,
`/signin`, `/invite`, `/cancel/:changeId`, `/cancel-owner/:grantId` as above; D918: `/orgs/:org/platform-keys` and
`/orgs/:org/platform-keys/:keyId` (the keys; Register, Accept and Confirm are fresh sign-ins, Stop and Cancel at once;
D930: each key's wallet settings, last use, who accepted it, "Working, expires soon" within 30 days, the one-owner and
another-owner lines for a real-money key's registrant), `/orgs/:org/platform-activity` (D930: the backend's calls),
`/confirm-platform-key/:keyId` (the announcement's Confirm link: `GET /api/platform-keys/:keyId/org` finds which of the
member's organisations holds the key, then opens its page; a GET only), `/cancel-platform-key/:keyId` and
`/revoke-platform-key/:keyId`. They call exactly the routes in this
section with the same bodies. Every error answer is shown as plain text for its `code` (`web/src/messages.ts`), the
answer's `message` under it when it adds something (a refused origin's reason, `policy_invalid`'s `problems`, one per
line), and the code and HTTP status small, for support. Local preview with fake answers: `apps/console/README.md`.

### Emailed links (no session; C7)

| Route | Body → answer | Notes |
|---|---|---|
| `POST /api/cancel` | `{changeId: "gc_…", token: <b64url of 32 bytes>}` → the cancelled `GuardedChange` | The guarded change's emailed link (`/cancel/:changeId#t=…` posts it). Calls `ConsoleRpc.cancelChangeByLink` (`link` actor, the request's `cf-ray` as request id, `cf-connecting-ip`); its answer's code maps to the status (`403 forbidden` for a wrong token, `409 not_pending` once cancelled or in force). Audited (`change.link_cancel`) for a cancel or a refusal of a real link only |
| `POST /api/owner-grants/cancel` | `{grantId: "og_…", token: <b64url of 32 bytes>}` → `{}` | An owner grant's emailed link (`/cancel-owner/:grantId#t=…`). sha256(token) must equal the grant's `cancel_token_hash`; single use; `409 not_pending` once cancelled, applied or past `owner_from`; `403 forbidden` for a wrong token or an unknown or unannounced grant |
| `POST /api/platform-keys/cancel`, `POST /api/platform-keys/revoke` (D918) | `{keyId: "pkc_…", token}` → `{id, label, state}` | A platform key's emailed links (`/cancel-platform-key/:keyId#t=…`: a waiting key; `/revoke-platform-key/:keyId#t=…`: one an owner confirmed or accepted, 7 days). `ConsoleRpc.cancelPlatformKeyByLink` / `revokePlatformKeyByLink` with the `link` actor; audited `platform_key.link_cancel` / `platform_key.link_revoke` for a real cancel or a refusal of a valid link |

Both: `400 bad_request` for any other body shape (strict), `413` over 4 KiB (1 KiB without a `Content-Length`; the body is read as a stream and cut off at the cap), `429 rate_limited` (`retry-after: 60`) past
10 requests a minute per IP (IPv6 by /64; the `CONSOLE_IP_LIMIT` rate-limiting binding, namespace `95101`, key
`<env>:console-link:<ip subject>`), checked before the body is read.

**Pending upgrades (C14's backend behind C10's session route, D335).** `pendingUpgradesRoute` in
`src/governance.ts` serves `GET /api/orgs/:org/governance/pending-upgrades` for a signed-in member (any role), routed by C10
(`writes.ts`) after the session check. It checks again that the member belongs to the org (a `members` row, the user not
disabled): another org, an unknown or malformed org id, or a disabled user is `404 not_found`, with no RPC call. Then
`ConsoleRpc.pendingUpgrades` with the member actor and the org → `200 {pendingUpgrades}` (the view above). RPC
refusals keep their status with the console's own message (`429 rate_limited`, `403 forbidden` for `org_legacy`,
`503 near_unavailable`); a binding that throws is `503 near_unavailable`. Logged as `console_rpc` `pendingUpgrades`.

**Logo upload (C11's backend behind C10's session route, D300, D301).** `logoUploadRoute` in
`src/logo.ts` serves `POST /api/orgs/:org/apps/:app/logo?expectedVersion=<settingsVersion>` for a caller the session
route has checked (session, org member, owner role, an active org): the image as the raw body (`application/octet-stream`,
`Content-Length` required) → `200 {logoUrl, version}`. In order:

1. ≤ 512 KiB (`413 logo_too_large`); PNG, JPEG or WebP by magic bytes, one well-formed static image with nothing after
   it (`400 logo_type`: SVG, GIF, AVIF, polyglots, APNG and animated WebP, bad CRCs; D302).
2. `IMAGES.info`: the same type and size as the header, 128–2048 px per side, aspect ratio ≤ 1.25 (`400 logo_type`).
3. `ConsoleRpc.getApp`: the org's app (`404 not_found`) at `expectedVersion` (`409 version_conflict`).
4. The re-encode: `{width: 256, height: 256, fit: 'pad', background: 'rgba(0,0,0,0)'}` → PNG; the answer is checked
   (a static 256 × 256 PNG), stripped to IHDR/PLTE/tRNS/IDAT/IEND, ≤ 128 KiB (`413 logo_too_large`) and decoded
   again (D303).
5. `logo_objects` (upsert, unmarked), then `LOGOS.put("logos/<app>/<sha256 of the stored bytes>.png", image/png)`.
6. `ConsoleRpc.setLogo` (CAS); then the replaced key is marked `replaced_at` (the hourly cron deletes it 30 days on),
   and `audit_log` gets `app.logo_set` (`ok`, or `failed` with the code).

The current image again changes nothing. Uploads are limited to 10 a minute per org (`CONSOLE_IP_LIMIT`, key
`<env>:console-logo:<org>`; `429 rate_limited`). Without the `IMAGES` binding (or `LOGOS`) it answers `500 internal`.
`logoRemoveRoute` (`{expectedVersion}` → `{version}`; `setLogo(null)`, `app.logo_removed`) serves
`POST /api/orgs/:org/apps/:app/logo/remove` (C10; the spec lists no route for it, D358).

**`StaffRpc`** (named export, a `WorkerEntrypoint`; no route: bound only by the admin Worker as `CONSOLE`, batch C8).
Inputs are console-core's strict zod schemas (`packages/console-core/src/staff.ts`); answers `{ok: true, …}` or
`{ok: false, code, error?}`. Staff writes take a `hana` actor; the reads the admin Worker's crons use also take
`system`; `ackMemberNotice` takes `system` only.

| Method | What it does |
|---|---|
| `listOrgs({cursor?, limit ≤ 200})`, `getOrg({orgId})`, `listMembers({orgId})` | Orgs by id (`org_legacy` included); an org with its members (email, `sub`, the role in force, `pendingOwnerFrom` for a pending owner), invites (newest first) and, in `getOrg`, its live owner grants (`grants`: not cancelled, not applied, newest first, no hash column; C8, D283) |
| `issueInvite({email, role, orgId? \| newOrgName?, kind?})` | An invite (`token_hash` NULL until the notice is acked), 7 days from creation; an owner invite to an existing org also creates its owner grant. Refused: `org_legacy` (`forbidden`), unknown org (`not_found`), frozen org, 11th open invite, a second open invite of the address to the org (`conflict`), one owner more than 20 (`owner_limit`, D1249: owners, disabled ones too, plus open owner invites and waiting grants, counted inside the write), a second partner org while passkeys haven't shipped, on every network but testnet (`passkeys_required`; the console's `NETWORK` exactly `testnet` lifts it, D698). Returns the invite view, never a token |
| `revokeInvite({inviteId})` | Revokes an open invite and cancels its grant (`not_pending` once ended) |
| `newOrgInvites({limit ≤ 100})` (D696) | Hana only, a read (no audit row, as `getOrg`): invites to organisations not created yet (`org_id` NULL): every open one and those that ended (accepted, else revoked, else expired: that time) less than 30 days ago (`NEW_ORG_INVITES_WINDOW_MS`), open first, then newest first; → `{invites, truncated}` (`truncated`: more matched than `limit`). Invite views as `getOrg`'s (every invite view now also carries `newOrgKind`, `partner` or `internal`, on a new-org invite: additive); never a token or hash |
| `pendingMemberNotices({limit ≤ 100})` | The blocking notices to send, oldest first: open invites and live grants not yet acked, each with the org's current owners (a promotion also with the promoted member); none of a frozen org's (D343) |
| `ackMemberNotice({inviteId \| grantId, tokenHash})` | After every send was accepted: stores the link token's sha256 (an invite's link works from now; a promotion's wait starts, and an accepted owner invite's whose notice a freeze undid: `owner_from = now + OWNER_GRANT_DELAY_MS`). Same hash again: no-op; another: `conflict`; a frozen org's: `not_pending` (D343) |
| `cancelOwnerGrant({grantId})` | Until `owner_from` (`not_pending` after) |
| `setMember({orgId, userId, role \| null})` | Add, remove, demote or promote (through a grant when the org has another owner); the last usable owner stays (`conflict`); a disabled user is never added or promoted (`conflict`); one owner more than 20 is refused (`owner_limit`, as `issueInvite`) |
| `disableUser({userId, disabled})`, `freezeOrg({orgId, frozen})` | Revoke sessions as the spec's "Sessions" says. A freeze also pauses the org's pending memberships in the same batch (D343): open invites lose their notice (`token_hash`, `notified_at` cleared: the link stops working and must be announced again after the unfreeze), live grants still waiting lose their notice and clock (`notified_at`, `cancel_token_hash`, `owner_from` cleared: re-announced after the unfreeze, then the full delay); the hourly cron records no grant of a frozen org |
| `auditSince({seq, limit ≤ 500})`, `queryAudit({filters, cursor?, limit ≤ 500})` | The feed (oldest first) and the staff screen's query (newest first; filters `orgId`, `appId`, `actorKind`, `actorId`, `action`, `target` (D925: a person's audit reference `lr1_…` only, the network owners' look-ups of them), `from`, `to`); `seq`, the cursor and the times are safe integers (`bad_request` past 2^53 − 1) |

| `recordStaffAction({orgId?, action, target?, details})` (C12, D327) | Hana only: the `audit_log` row of an admin act with no RPC write of its own: `statement.issued` (`month`, `csvSha256`, `pdfSha256`, `asOf`, `lines`), `ledger.exported` (`month`, `asOf`, `rows`, `sha256`), `rate.overridden` (`day`, `usdMicros`, `overrideId`), `support.lookup` (C15, D396: `by`, `ticket`, `requestIds`, `requestIdList` (the request IDs, ≤ 20 in the request-ID form: the only list a detail may be, D410), `days`) and `users.find` (D410: `by`, `ticket`), both org-less (an `orgId` is `bad_request`, so no partner audit view or feed shows them, and the feed never emails them); another detail key, or a list on another key, is `bad_request`; a repeat of (request id, action) is `already_applied` and writes nothing |

| `health({})` (D425) | Hana only, read-only: `{build, db: {ok, latencyMs}, cron: {job, atMs, outcome, detail} \| null \| 'missing', notices: {pending, oldestAt, truncated} \| null, logos: 'ok' \| 'error' \| null}` for the admin's System status page: the deployed `HANA_BUILD`, a timed `SELECT 1` on `CONSOLE_DB`, the hourly cron's last run (`cron_runs`; `missing` without migration 0003), the invite and owner-grant notices `pendingMemberNotices` would send (at most 100 counted), a `head` of a LOGOS key nothing writes (null without the binding). No email, sub or name |
| `purgeAudit({before, limit ≤ 1000})` (C13, D364) | `system` only (the admin Worker's monthly job). Deletes up to `limit` `audit_log` rows older than `min(before, 60 months ago)` (the table's trigger refuses a younger one anyway) and up to `limit` owner grants applied or cancelled that long ago (an open grant stays) → `{auditLog, ownerGrants}` |

A replayed request id is `already_applied` (same actor and
target) or `conflict`; a write whose state moved meanwhile is `conflict`.

**Report backend** (`src/reports.ts`, batch C12; routed by C10's session routes, `writes.ts`, for a
member of the org, as the logo routes): `usageRoute` (`GET /api/orgs/:org/usage?from&to&by&apps` → `ConsoleRpc.usage`),
`statementsRoute` (`/statements`: metadata and hashes, no file keys; `issuedBy` is always `hana`, never the staff
address, D371), `statementViewRoute` (`/statements/:month`: `{statement, view}`, the stored totals and console-core
`statementView`, the same view the PDF prints), `statementFileRoute`
(`/statements/:month.csv` / `.pdf`: `STATEMENTS.get` of a key under `statements/<org>/<month>/`, served only when its
sha256 equals the statement's, with `x-hana-sha256`), `ledgerCsvRoute` (`/ledger/:month.csv?asOf`: `ConsoleRpc.ledger`
streamed page by page at one as_of, `x-hana-as-of`; a page failing after the first ends the file with an `# incomplete`
line; at most 200 pages).

**Bindings** (`apps/console/scripts/gen-wrangler.ts`): `CONSOLE_DB` (D1, `migrations/` 0001–0003; 0003 the hourly cron's `cron_runs`, D425: one row per job, `at_ms`, `outcome` `ok`/`error`, `failed_steps`, written after each run, a failed write logged as `console_cron` `record`), `API` → the API
Worker's `ConsoleRpc` (every method but `usage`, `statements` and `ledger`, which C12 adds; `listUsers` and `getUser`
once the wallet directory lands), `LOGOS` and `STATEMENTS` (R2; `STATEMENTS` read only by code), `IMAGES` (the Images binding,
C11), `ASSETS` (`./dist`, the SPA build), `CONSOLE_IP_LIMIT`; vars `ENV_NAME`, `CONSOLE_ORIGIN`, `CONSOLE_AUTH_ORIGIN`,
`CONSOLE_GOOGLE_CLIENT_ID` (the manifest's one `google` console audience, D294), `FILES_ORIGIN`, `NEAR_RPC`,
`SIGNER_ACCOUNT`, `OWNER_GRANT_DELAY_MS`, `NETWORK` and `REFUSED_ORIGINS` (the API's origin rules, C10), `USERS_SCREEN`
(`"1"` turns the Users screen on; written by `gen` from the manifest's `console.usersScreen`, `"0"` when absent, D357, D702); secret `CONSOLE_GOOGLE_CLIENT_SECRET` (the code exchange only). **Cron**
`0 * * * *` (`docs/operations.md` "Partner console Worker"). **Logs**: `staff_rpc`, `link_cancel`, `csrf_refused`,
`auth_*`, `invite_accept`, `console_rpc`, `console_cron`, `audit_write_failed`, `console_error`, `step_up_create`,
`step_up_start`, `step_up_run`, `console_write`, `users_shape`, `logo` (`code` is
`logo_type:<reason>` for a refused file, never its bytes), with method, request id, actor kind, org id, outcome, code
and a refused claim's name only.

**Hourly purge of replaced logos** (D301): the due `logo_objects` rows are deleted first (only while still marked and
replaced more than 30 days ago, `RETURNING`), then those objects from `LOGOS`; if the object delete fails, the rows
are put back for the next hour.

## Files Worker (`apps/files`, its own Worker) · C11

`hana-id-files-<env>` (`files.workerName`) on `files.origin`: partner logos from the `LOGOS` bucket, and nothing else
(D74, D304). No secret, D1, Hyperdrive, service binding, cookie or cron. Bindings (`apps/files/scripts/gen-wrangler.ts`):
`LOGOS` (R2, read only by code: `get` is its only call, a source test) and the var `FILES_ORIGIN`. Placement follows the
origin (D307): `<files.workerName>.<subdomain>.workers.dev` in a `local*`/`sandbox*` env, else a Custom Domain;
preview URLs off.

| Request | Answer |
|---|---|
| `GET`/`HEAD` `/logos/<app_…>/<64 hex>.png` on `FILES_ORIGIN` | `200` with the object, when it exists, is ≤ 128 KiB, has `contentType: image/png`, starts with the PNG signature and its sha256 is the hash in its key. Headers exactly: `Content-Type: image/png`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Cross-Origin-Resource-Policy: cross-origin`, `Content-Disposition: inline; filename="logo.png"`, `Cache-Control: public, max-age=31536000, immutable`, `Referrer-Policy: no-referrer` (plus `Content-Length`). A query string is ignored |
| the same path, any object failing a check | `404` (logged `logo` `rejected` with a code, never the key) |
| `GET`/`HEAD` `/.well-known/hana-build` on `FILES_ORIGIN` (D406) | `200 {"build": "<id>" \| null}`: the build id the Worker was deployed with (`HANA_BUILD`, set only by `run deploy`; `null` when unset or not an id), `application/json; charset=utf-8` with the non-`200` answers' headers below (`no-store`, the sandbox CSP); the bucket never read |
| any other path or host | `404`, the bucket never read |
| any other method | `405`, `allow: GET, HEAD` |
| R2 fails | `503` |

Every non-`200` answer is `text/plain` with `nosniff`, `default-src 'none'; sandbox`, `no-referrer` and
`Cache-Control: no-store`.

## Admin Worker (`apps/admin`, its own Worker; on sandbox-dev since M4) · C8

The Hana staff console's Worker (`hana-id-admin-<env>`) on `admin.origin`, behind Cloudflare Access. It binds the
API's `AdminRpc` (`API`) and the console's `StaffRpc` (`CONSOLE`) and is the only caller of both; nothing binds it.
Built in C8 (merged; on sandbox-dev since milestone M4, `docs/operations.md` "Admin Worker"; D278–D285); the reports,
statements, rates, exports, settlement and the daily ledger checks in C12 (`feat/batch-c-12`, D320–D329; milestone M6,
`docs/operations.md` "Reports and statements"); the monthly retention job and its screen in C13 (`feat/batch-c-13`,
D360–D369; milestone M6, `docs/operations.md` "Retention").

**The build id (D406): no route.** The Worker is deployed with the `HANA_BUILD` var (its `run deploy`, the shared
wrapper), but no path serves it: the origin is behind Access, with no exception. `deploy-check` reads it from the
deployed version's metadata with wrangler (`docs/operations.md` "Checking a deploy"). The same holds for the watchdog,
whose every route needs its status token.

**Every request.** The Worker runs first (assets with `run_worker_first`). A host other than `ADMIN_ORIGIN`: `404 Not
found`. **`/api/*`**: first the Access check, then (non-GET) the CSRF checks, then the route:
- **Access** (D88): the `Cf-Access-Jwt-Assertion` header only (no cookie, no `ctx.access`), verified with
  `@hana-id/oidc` `AccessJwtVerifier`: RS256 with a `kid` in `https://<ACCESS_TEAM_DOMAIN>/cdn-cgi/access/certs` (cached
  ≤ 10 min, never stale), `iss = https://<ACCESS_TEAM_DOMAIN>`, `aud` contains `ACCESS_AUD`, `exp`/`nbf` (60 s skew),
  `type = 'app'`, a non-empty `sub` (no service token) and `email`; then the lowercased email must be in
  `STAFF_EMAILS`. No or a bad token: `401 unauthenticated`; not on the list: `403 not_staff`; `ACCESS_AUD` `UNSET`, an
  unusable staff list or unreachable certs: `503 access_unavailable`.
- **CSRF** (every non-GET request, any path): `Sec-Fetch-Site: same-origin`, `Origin` = `ADMIN_ORIGIN`,
  `x-hana-admin: 1`, `content-type: application/json`, else `403 csrf`.
- The staff actor `{kind: 'hana', id: <Access sub>, email}` is the actor of every RPC call (into `app_changes` and
  `audit_log`); the request id is the `cf-ray` (else a random one), the client IP `cf-connecting-ip`. A route builds
  its RPC input from named fields only.

Everything else is the SPA (`public/`: plain HTML, CSS and JavaScript; `GET`/`HEAD` only, its fallback for unknown
paths; Access guards it at the edge). Every response carries the console's CSP and headers (`docs/batch-c-spec.md`
"Response headers"); `/api/*` also `Cache-Control: no-store`; no response sets a cookie. Errors are
`{error: {code, message}}`; RpcCodes keep console-core's status; `503 upstream_unavailable` when the API or console
binding throws; `405` with `allow`; `413` over 64 KiB (16 KiB without a `Content-Length`).

| Route | Body or query → answer | Calls |
|---|---|---|
| `GET /api/me` | → `{email, sub, env, consoleOrigin, accessExp, renewUrl?, scopeRegistration}`: `scopeRegistration` is the `SCOPE_REGISTRATION` var checked (`src/scope-registration.ts`; `{ownerKind, owner, councilMembers, devCouncilKeys, sharedClientIds, emailLogin}`, public manifest values, `null` when absent or malformed), from which the organisation page's "Register a scope" panel writes the `scope:register` command (D651; nothing is sent); `accessExp` is the verified Access token's `exp` (seconds), when this sign-in ends, for the SPA's warning before it (D424); `renewUrl` is the Access team's login for this application (`https://<team>/cdn-cgi/access/login/<admin host>?kid=<aud>&redirect_url=%2Fsigned-in`, public values; omitted when the team domain or AUD is malformed), which mints a fresh token while the team session lasts, for the SPA's Renew (D424 amended); the token itself is never answered | — |
| `GET /api/status` (D425) | → the System status answer (below) | watchdog `GET /status`, `AdminRpc.systemStatus`, `StaffRpc.health`, `DirectoryRpc.health`, the public build reads, NEAR `block` on `NEAR_RPC`, each of `NEAR_RPC_FALLBACKS` and a separate `NEAR_RPC_FALLBACK`, one ledger connection, a `get` on `STATEMENTS` and `EXPORTS`; kept 30 s in the isolate |
| `GET /api/orgs?cursor` | → `{orgs, next?}` (100 a page) | `StaffRpc.listOrgs` |
| `GET /api/orgs/:org` | → `{org, members, invites, grants, securityContacts, apps, flags: {noSecurityContacts, ownersNotContacts}}` | `getOrg`, `getSecurityContacts`, `AdminRpc.listApps` |
| `POST /api/orgs/:org/freeze`, `/suspend` | `{frozen}`, `{suspended}` | `StaffRpc.freezeOrg`, `AdminRpc.suspendOrg` |
| `POST /api/orgs/:org/freeze` (D918) | `{frozen}` → `{platformMirrored: true}` | After `StaffRpc.freezeOrg`, `AdminRpc.setPlatformOrgFrozen` (the API's mirror, which cancels the org's waiting platform keys and waiting platform web addresses); a failed mirror answers `502 mirror_failed` with the console's freeze kept (pressing again repeats it; the hourly check, `src/platform.ts`, repeats it too: it pages through every org and every mirror row, fixes 10 a run, logs a backlog at error level, never unfreezes from a list it couldn't read in full) |
| `GET /api/orgs/:org/platform-calls?app=&before=`, `GET /api/platform-queue` (D930) | → AdminRpc's answers ("Platform screens") | `platformCalls` (50 a page, with `ipPrefix`), `platformQueue` (100 of each); reads only |
| `GET /api/orgs/:org/platform`, `POST /api/orgs/:org/platform-keys`, `…/platform-keys/:id/approve`, `…/revoke`, `…/cancel`, `POST /api/orgs/:org/platform-switch` (D918) | as AdminRpc's methods ("Platform keys") | `listPlatformKeys`, `registerPlatformKey`, `approvePlatformKey`, `revokePlatformKey`, `cancelPlatformKey`, `setPlatformOrg` (the org page's "Platform keys" panel sends every key working or waiting as the review) |
| `PUT /api/orgs/:org/security-contacts` | `{emails}` (trimmed and lowercased here) → `{emails}` | `setSecurityContacts` |
| `GET /api/orgs/:org/members` | → `{members, invites, grants}` | `getOrg` |
| `POST /api/orgs/:org/members/:user` | `{role: 'owner' \| 'viewer' \| null}` | `setMember` |
| `GET /api/orgs/:org/changes?beforeSeq` | → `{changes}` (100) | `AdminRpc.listChanges` |
| `POST /api/invites`, `/api/invites/:id/revoke` | `{email, role, orgId? \| newOrgName?, kind?}` → `{invite}` (never a token; the cron emails it) | `issueInvite`, `revokeInvite` |
| `GET /api/invites/new-orgs` (D696) | → `{invites, truncated}`: the Organisations page's "Pending invites" (invites to organisations not created yet: open, and ended in the last 30 days; at most 100) | `StaffRpc.newOrgInvites` |
| `POST /api/users/:user/disable`, `/api/owner-grants/:id/cancel` | `{disabled}`, `{}` | `disableUser`, `cancelOwnerGrant` |
| `POST /api/apps` | `{orgId, scopeId, environment, name, origins, appUserIds?}` → `{app, publishableKey, createdScope}` | `listMembers` (the org's usable owners' subs), `createApp`; `appUserIds` with a live environment refused `env_mismatch` before anything is read (D915) |
| `POST /api/scopes/:scope/assign` | `{orgId}` → `{apps}` | `listMembers`, `assignScopeOrg` |
| `POST /api/scopes/:scope/app-user-ids` (D915) | `{orgId}` → `{changed}` | `listApps` (a live scope refused `env_mismatch` here first), `setScopeAppUserIds` (one way; the app page's "Mark the scope as shared", test scopes only) |
| `GET /api/apps/:app?org=` | → `{app}` | `getApp` |
| `POST /api/apps/:app/suspend`, `/resume`, `/delete` | `{bit}` (suspend: 1 by default) → `{suspendedBy}`; `{}` | `setSuspended`, `deleteApp` |
| `POST /api/apps/:app/origins`, `/origins/remove`, `/changes`, `/off` | `{orgId, add, expectedVersion}`, `{orgId, remove, expectedVersion}`, `{orgId, kind, policy?, expectedVersion}`, `{orgId, what, expectedVersion}` | `addOrigins`, `removeOrigins`, `proposeChange`, `turnOff` |
| `POST /api/apps/:app/origins/frame-only` | `{orgId, origins, expectedVersion}` | `frameOnlyOrigins` (D934: staff, immediate); `POST /api/apps/:app/origins` also takes `frameOnly` (a subset of `add`) for `addOrigins` |
| `POST /api/apps/:app/mainnet-demo` (D428) | `{orgId, on, expectedVersion}` | `setMainnetDemo` (a dev testnet env, a test app) |
| `POST /api/apps/:app/keys/:key/revoke` | `{orgId}` | `revokeKey` |
| `POST /api/changes/:id/cancel`, `/expedite` | `{orgId}`, `{reason}` (≥ 20 characters) | `cancelChange`, `expediteChange` |
| `GET /api/audit?orgId&appId&actorKind&actorId&action&from&to&cursor&changesBefore&dirStaff&dirAction&dirBefore` | → `{rows, next?, changes, directory}` (`changes`: the org's `app_changes` when `orgId` is set, else null; `directory` (C8b): the email issuer's `email_admin_audit` rows, newest first, 100 a page, `{rows, next?}` (`next`: the `dirBefore` of the next page), `{error}` when the issuer fails (the page stays up), null without an `ISSUER` binding) | `queryAudit`, `listChanges`, `DirectoryRpc.auditSince` |
| `POST /api/audit?…`, `POST /api/audit.csv?…` (D925 after PR 153's review) | The same as the GET forms, with `{target}` in the body: a person's audit reference (`lr1_…`), the network owners' look-ups of them | Never from a URL: the GET forms ignore a `target` query parameter, and the SPA holds the reference in memory, sends it in the body and downloads that CSV from memory, so it is in no address, history entry, link or log line |
| `GET /api/audit.csv?…` (same filters) | CSV (`source, seq, at, org_id, app_id, scope_id, action, actor_kind, actor_id, actor_email, target, outcome, request_id, near_tx, country, detail`), newest first, ≤ 5 000 rows per source (`x-hana-truncated: 1` past it); text cells starting `=`, `+`, `-`, `@`, tab or CR get a `'` | as above |
| `GET /api/security` | → the notice backlog, unnotified security events (each with `title`, its kind in words, and `playbook: {id, title} \| null`, D843), each feed cursor with its lag, the watcher's cursor, the last cron run; C12's `ledger`: each relayer key's latest nonce check, rejection-rate alerts, settlement alerts, the settlement backlog (`pending`, `oldestAt`), `partitionsAhead` and `partitionsLow` (< 2) | `pendingNotices`, `pendingMemberNotices`, `securityEvents`, `changesSince`, `auditSince`, `ops.state`, the ledger |
| `GET /api/monitoring` (C14) | → `{now, env, watchdog, governance, events, findings}` (below); each event with `title` and `playbook: {id, title} \| null`, as `GET /api/security`'s (D873) | watchdog `GET /status`, `AdminRpc.governance`, `securityEvents({unnotifiedOnly: false, limit: 100})`, in parallel, each failing on its own |
| `GET /api/monitoring/alerts?cursor&severity` (C14) | → `{alerts: [alert view], nextCursor}` (25 a page, newest first); `cursor` a positive integer, `severity` `critical`/`warning`/`info`, else `400` | watchdog `GET /alerts` |
| `GET /api/monitoring/actions?cursor` (C14) | → `{actions: [{id, runId, at, method, args, reason, ok, txHash, txUrl, error}], nextCursor}` (50 a page); `txUrl` a nearblocks link for a valid hash on testnet or mainnet | watchdog `GET /actions` |
| `POST /api/monitoring/alerts/:id/ack` (C14) | `{}` (any body field is ignored) → `{alert}`; `409 already_acknowledged` with the alert (the first ack is kept); `404` for an unknown alert or an id that isn't a positive integer (no call) | watchdog `POST /alerts/:id/ack {by}`, `by` = `<email> (access:<sub>)` (or `access:<sub>` when the email has characters the watchdog refuses) |
| `GET /api/governance/pending-upgrades` (C14) | → `{pendingUpgrades}` (the view of `ConsoleRpc.pendingUpgrades` above) | `AdminRpc.pendingUpgrades` |
| `GET /api/playbooks?q&kind&severity` (C14) | → `{notes, actors, lastVerified, playbooks: [{id, title, kind, severity, status, summary, alertKinds}]}`: every playbook of `@hana-id/playbooks` (bundled; `lastVerified` is a `YYYY-MM-DD` date since D1015, the newest `docs/verified/` note's for `docs/playbooks.md`), filtered by kind and severity, and by `q`: every word in the title, summary, signals or impact (case-insensitive); `400` for another kind or severity or a `q` over 200 characters | — |
| `GET /api/playbooks/:id` (C14) | → `{notes, playbook: {id, title, kind, severity, status, summary, alertKinds, signals, impact, steps: [{n, title, who, detail, commands}], verify, followUps, refs: [{ref, href}], related: [{id, title}]}}` (commands verbatim, placeholders unfilled; `href` the repo's file on GitHub); `404` | — |
| `GET /api/reports?org&from&to&by&apps` (C12) | → `{rows: UsageRow[]}` for any org (no as_of bound; `afterStatement` counts late events) | `usage.org_report` |
| `GET /api/statements?org` (C12) | → `{statements}` (metadata, hashes, totals, keys) | `usage.org_statements` |
| `GET /api/statements/:org/:month` (C12) | issued: `{statement, view}` (console-core `statementView` of the stored totals, D92); not issued: `{statement: null, issuableFrom, blockers: {pending, missingRateDays}}` | `org_statements`, `statement_blockers` |
| `GET /api/statements/:org/:month.csv`, `.pdf` (C12) | the file from `STATEMENTS`, only when its sha256 equals the one frozen in Neon (else `500` and an error line), `x-hana-sha256` | `STATEMENTS.get` |
| `POST /api/statements/:org/:month/issue` (C12) | `{}` → `{statement, view, auditRecorded}`; `409 conflict` before the 3rd of the next month 00:00 UTC, with a relayed event not settled, with a day without a rate, or when issued already | `statements.ts` (D326), `StaffRpc.getOrg`, `AdminRpc.listApps`, `recordStaffAction` |
| `POST /api/exports/:org/:month` (C12) | `{asOf?}` (ms; a statement's, to reconcile) → `{key, file, sha256, rows, asOf, finalGas, finalTokens}`; more than 200 000 rows is `409` | `usage.org_ledger`, `EXPORTS.put`, `recordStaffAction` |
| `GET /api/exports/:org/:month/:file` (C12) | the export CSV (kept 30 days by the lifecycle rule) | `EXPORTS.get` |
| `GET /api/rates?month` (C12) | → `{month, rates, overrides, missing}` | `near_usd_rates`, `rate_overrides` |
| `PUT /api/rates/:day` (C12) | `{usd: '2.345678', reason}` (≤ 6 decimals as a string; reason 10–500 characters) → `{day, usdMicros, source: 'manual', overrideId}`; a month with a statement is `409`, a future day `400` | `usage.override_rate`, `recordStaffAction` |

| `GET /api/retention` (C13) | → `{month, dueAt, done, state, nextRunAt, maxCallsPerRun, warning, runs, due, erasures}`: the month's state (`due`, `continuing`, `done`, `not_yet`, `running`, `retry_later`), a `warning` while the last run failed or the month has no complete run an hour after its due time, the last 24 runs (`id`, `month`, `startedAt`, `finishedAt`, `status`, `rows` per table, `error`), the latest `retention_due` counts and the last 20 erasures (ticket, operator, scope, counts) | `ops.retention_runs`, `ops.erasures`, the job's `dueState` |
| `GET /api/evm-relay/:chain` (D843) | → `{chainId, title, chainName, plain, readAt, relayerAddress, nextSlot, seen, token, apps, records, tools, closeBilling, staffLog}` (an older API: `503 api_outdated`): the "Gas sponsorship" page in words (`src/evm-relay.ts`): the state, why and numbered steps, the code for engineers, each record's state in words with block-explorer links built here for well-formed hashes only (the slot of a `nonce_consumed_elsewhere` pause: state `used_elsewhere`, no Cancel, D873), and the tools that may apply now | `AdminRpc.evmRelayDetail` |
| `POST /api/evm-relay/:chain/act` (D843) | `{token, tool, slot?, note, seen, keyConfirmed?}` (`token`: the page's one-time `evmact_…` token from the GET, the audit rows' request id; checked with `evmRelayActInput` before anything; an extra field is `400`) → `{result: {done, refused}, words: {tone, title, text, steps, code}}` (`steps`: after a refusal, the relayer's latest condition's steps); a stale page `409 version_conflict`. Order: `AdminRpc.evmRelayVersion` (an older API: `503 api_outdated`, nothing recorded), the audit row `evm_relay.staff_action` (no row, no action: `503`/`500`; an older console `503 console_outdated`; the same token again `409 already_applied`), the tool, the row `evm_relay.staff_result` | `evmRelayVersion`, `recordStaffAction`, `AdminRpc.evmRelayAct` |
| `POST /api/sessions-floor/refresh` (D1077) | `{}` (any field ignored) → `{floor: {floorMs, checkedAt, goodReads, failedReads, providers, sharesEnded, sweepDone}}` (`providers` passed on from the API as it is, D1082; not in the audit row): staff's "refresh now" (`admin <env> floor:refresh`, which sends the staff member's own Access token as `cf-access-token` with the CSRF headers). Audited, org-less: the row `sessions_floor.refresh` (the staff member's email) first, no row no call (an older console: `503 console_outdated`); then `sessions_floor.refresh_result` (`result`, `floorMs`, `goodReads`, `failedReads`, `sharesEnded`, `sweepDone`) | `recordStaffAction`, `AdminRpc.refreshSessionsFloor` |
| `GET /api/labels` (D894) | → `{items, controls, orgNames, token}`: the Partner labels screen: every label change waiting (for its whole wait) and those decided in the last 14 days (`AdminRpc.labelQueue`: each `{change, labelsVersion, entryVersion, preview, diff}`), the switches, the orgs' names, and a one-time `lblact_…` token for one tool | `AdminRpc.labelQueue`, `StaffRpc.listOrgs` |
| `GET /api/labels/:changeId` (D894) | → `{item, orgName, token}`: one change's page | `AdminRpc.labelDetail` |
| `POST /api/labels/:changeId/act` (D894) | `{token, tool: 'block'\|'allow', note, seen: {labelsVersion, state}}` → `{result, words}`. Order: `AdminRpc.labelControls` (an older API: `503 api_outdated`, nothing recorded), the audit row `labels.staff_action` (no row, no action; the same token again `409 already_applied`), `AdminRpc.labelStaffAct` (a stale page `409 version_conflict`, in plain words), the row `labels.staff_result` | `labelControls`, `recordStaffAction`, `labelStaffAct` |
| `POST /api/labels/controls` (D894) | `{token, target: {kind: 'all'}\|{kind: 'org', orgId}\|{kind: 'entry', labelId}, what: 'off'\|'on'\|'review_on'\|'review_off', note, seenVersion}` → `{result, words}`: a switch, in the same order as `/act` | `labelControls`, `recordStaffAction`, `labelControl` |
| `POST /api/support/lookup` (C15) | `{query, ticket, requestIds?, days?}` → `SupportLookupView` plus `emails` (below); the audit row first | `recordStaffAction`, `AdminRpc.supportLookup`, `usage.events`, `DirectoryRpc.get` (`purpose: 'support_lookup'`) |

The C12 and C13 routes open one ledger connection per request (`USAGE_DB`, `usage_admin`); without it they answer `503
ledger_unavailable`.

**The Users screen (C8b; D275 as confirmed 2026-11-05, D388–D392).** POST only, so no address, sub or code is in a
URL; each forwards the request's `Cf-Access-Jwt-Assertion` as it came, for the issuer's own check.

| Route | Body → answer | Calls |
|---|---|---|
| `POST /api/users/search` | `{q?, provider?, appId?, sub?, unverifiedOnly?, cursor?, limit? (≤ 50, default 50: one `profileNames` call covers the page, D714), ticket?}` → `{users: [{provider, sub, email, emailVerified, hosted, unverifiedClaim, firstSeenMs, lastSeenMs, appCount, name}], next?, unverifiedWarning, namesError?}` (`name` `{givenName, familyName}` or null, from `AdminRpc.profileNames`, one call a page; that call failing leaves the rows without `name` and sets `namesError` to its code, the list still answers); `q` a full address (exact) or ≥ 3 characters of one (substring); `ticket` required with `sub` or a full address (`400` before any call, D410), optional otherwise | `DirectoryRpc.search`, `AdminRpc.profileNames` |
| `POST /api/users/find` | `{query, ticket}` (a wallet address, User ID `u1_…`, internal id `hu_…` or Support ID; a sub is `400`; the ticket required) → `{users: StaffUser[]}` (no address; the SPA sends a Support ID to the lookup screen, `POST /api/support/lookup` below, and calls `find` for the rest and for the lookup screen's "Wallet directory only"). The `audit_log` row first (`recordStaffAction`, `users.find`, org-less, `target` the normalized id or address, `details {by, ticket}`), `503` / `500` with nothing read when it can't be written (D410) | `recordStaffAction`, `AdminRpc.findUsers` |
| `POST /api/users/get` | `{provider, sub, ticket}` (the ticket required: `400` before any call) → `{provider, sub, user \| null, warning?, apps: [{appId, scopeId, firstSeenMs, lastSeenMs, name, orgId, environment, deletedAt}], appsTruncated?, appNamesError?, name?, nameError?, walletUsers: StaffUser[] \| null, walletError?, chain: [{scopeId, ok: true, blockHeight, status, opened, identityKey, path, root, effectiveAtMs, account, accountUnread?} \| {scopeId, ok: false, reason: 'chain_unavailable' \| 'not_read'}]}`; `user` null when the directory has no row (the miss is audited) (`name`: the identity's Hana Home name or null, read beside the issuer within the same budget, D714; `nameError` its code when it failed) | `DirectoryRpc.get`, `AdminRpc.findUsers({query: sub, provider})`, `AdminRpc.appNames`, `AdminRpc.profileNames`, `get_identity` / `get_account` per scope (at most 8) |

| `GET /api/me/directory-reads` | (D951) → `{recent: {count, limit, windowMs, retryAt \| null}, calls: {count, limit, windowMs, retryAt \| null} \| null, today: {day, count, alertAfter, alerted}}`: the signed-in staff member's own user-record reads, for the SPA's Your account page: `recent` the last 5 minutes' records against the read limit (300), `retryAt` (ms) when it is full; `calls` the last 5 minutes' look-ups against the look-up limit (30; after PR 183's review), `null` from an issuer before it; `wide` (same shape) the last 5 minutes' broad searches against their limit (5; D951 option a), `null` from an issuer before it; `today` the UTC day (`YYYY-MM-DD`) against the daily alert (2 000), `alerted` once the issuer's alert email was accepted by the provider. Counts only, never anyone else's (no parameter); not counted, not audited. Errors as the routes above | `DirectoryRpc.readCount` |

Errors: `503 directory_unavailable` (no `ISSUER`, the issuer didn't answer, or its own Access check can't run), `502
directory_refused` (the issuer refused a staff identity this Worker accepted: the two Access configs differ), `429
rate_limited` with `Retry-After`, `error.retryAt` (ms) and `error.limitKind` (`records`, `calls` or `wide`) past any of
the staff member's read limits (D951: 300 identities in any 5 minutes, `message` "You’ve read 300 user records in the last
5 minutes, the most allowed. Try again at HH:MM UTC."; or, after PR 183's review, 30 look-ups in any 5 minutes, every
search, list and opened user counted whether or not it found anyone, `message` "You’ve made 30 user look-ups in the
last 5 minutes, the most allowed. Try again at HH:MM UTC."; or, D951 option a, 5 broad searches in any 5 minutes, a
search by part of an address, by a sub alone, or with a provider, app or unverified filter and no full address, each
page counted, `message` "You’ve made 5 broad searches (by part of an email address, or by a filter alone) in the last 5
minutes, the most allowed. Searching by a full email address, with a support reference, still works. Try again at
HH:MM UTC.", named only while the other two limits have room; when more
than one is full, the time is the latest and the kind the record or look-up limit that frees up later; the time
rounded up to the minute; a kind this Worker doesn't know is answered in the issuer's own words, with `retryAt` and
no `limitKind`; nobody is emailed), `400` / `404` / `500` as the issuer answers. A search or
an open whose read takes the staff member's UTC day past 2 000 records answers as usual: the issuer emails the security
alias itself (`DirectoryRpc` below, D951), and this Worker sends nothing. A detail's outbound calls come out of one
budget of 40 (at most 30 RPCs, D380): what doesn't fit is `not_read`. The SPA's Support ID lookup screen (`/support`)
calls `POST /api/support/lookup` below.

**The Support ID lookup (C15; D394–D396, D399; `src/support.ts`).** `POST /api/support/lookup` `{query, ticket,
requestIds?, days?}` (console-core `supportLookupBody`, strict: `query` as `AdminRpc.supportLookup` takes it; `ticket`
in console-core `SUPPORT_TICKET_RE`, 1–64 letters, digits or `._#:-`, the issuer's rule too (D399); up to 20
`requestIds` as the API's `x-request-id`; `days` 1–731, 30 by default; else `400 bad_request`) → console-core
`SupportLookupView` and the email join (below): `AdminRpc.supportLookup`'s answer plus
`days`, `ledger` (`{available: true}` or `{available: false, reason}`, the reason starting `ledger unavailable`),
`activity` (per match, its ok `login`, `session` and `derive` events by uid over the window, newest first, at most 400:
`{requestId, at, appId, endpoint, status, latencyMs, relayed, nearTx}`; null without the ledger), `requests` (the
request IDs' events whatever the outcome, at most 100: `{requestId, at, orgId, appId, scopeId, endpoint, outcome, code,
status, latencyMs, relayed, nearTx, byMatch}`, `byMatch` when it carries a match's uid; null without the ledger) and
`requestsNotFound`. Order: the `audit_log` row first (`StaffRpc.recordStaffAction`, action `support.lookup`, no org,
`target` the query as given, `details {by, ticket, requestIds, requestIdList?, days}`, `requestIdList` the distinct request IDs, D410), and `503 upstream_unavailable` / `500
internal` with nothing read when it can't be written; then `AdminRpc.supportLookup` (its refusal as is); then the
ledger over `USAGE_DB` (`usage_admin`, `SUPPORT_ACTIVITY_SQL` on `events_uid_at`, `SUPPORT_REQUESTS_SQL` on the
primary key). Without the binding, a connection or a read: still `200`, with `ledger: {available: false}`. Together
with the ledger, **the email join** (D399): for each distinct `directoryKey` of the matches' identities, at most
`SUPPORT_EMAILS_MAX` (20) in parallel, `DirectoryRpc.get({…, ticket, provider, sub, purpose: 'support_lookup'})` with
the request's Access JWT, so the issuer audits each read as `support_lookup` (the same ticket, `detail.lookup` = this
request's id, the console row's `request_id`) and counts it against the staff member's read limit (D951). The answer adds `emails:
[{provider, sub, found: true, email, emailVerified, hosted, unverifiedClaim, firstSeenMs, lastSeenMs} | {provider, sub,
found: false, reason: 'not_found' | 'not_read' | 'no_directory' | 'directory_unavailable' | 'directory_refused' |
'rate_limited' | 'failed'}]`, `emailsNote?` (no issuer bound; the read limit reached, with when to try again, and
nobody emailed; identities past 20) and `unverifiedWarning?`
(console-core `UNVERIFIED_CLAIM_WARNING`, when an address is a Google account's unverified claim). An issuer failure
never fails the lookup: each identity says why. POST only (`405` otherwise), CSRF rules as every write. Logs carry
counts only (`calls: {directoryRead, directoryMissing}`), never the query, a sub or an address.

**System status (D425; `src/status.ts`, `src/status-probes.ts`; apps/admin/README.md "System status" has every
check and threshold).** `GET /api/status` → `{checkedAt, env, verdict: {state: 'ok' | 'warning' | 'critical', title,
critical, warning}, issues: [{id, severity: 'critical' | 'warning', component, componentName, title, affects, action,
since, sinceSource: 'source' | 'first_seen', link: {path, label} | null, playbook: {id, title} | null}] (critical
first), groups: [{id, title, tiles: [{id, group, name, state: 'ok' | 'warning' | 'critical' | 'unknown' |
'not_measured', detail, affects, latencyMs, build, link, lines?: [{label, state, detail}]}]}], builds: {majority, mixed, pieces: [{component, build}]},
notMeasured: [{what, why}], calls: {total, byKind}, cacheMs, freshMinMs, staleAfterMs, cached, ageMs, fresh?}`.
D890: `?fresh=1` (the Gas sponsorship tile's Check again) skips the 30 s cache, at most once per `freshMinMs` (10 s)
per isolate: sooner, the last read with `fresh: {refused: true, retryInMs}`; a fresh read has `fresh: {refused:
false}`; a Gas sponsorship tile has `checkAgain: true`. `verdict.title` is "All systems
operational" only with no issue; a tile that couldn't be checked is `unknown`, and every unknown tile is behind an
issue (its own, or the one failure that hid it). A cold read makes at most 22 outbound calls (20 on sandbox-dev: one
NEAR read per endpoint, `calls`; the Access certs fetch before the route adds one on a cold isolate), every source in parallel with its own deadline (the public
build and NEAR reads 5 s with the body, at most 16 KiB read, 256 B of `vault.js`, no redirect followed, no
credential); the answer is kept in the isolate for 30 s (`cached: true`, `ageMs`) and concurrent misses share one
read. No secret is in it: the admin's own keys are named present or missing, never shown. The **NEAR relay** tile
(`near-relay`, group `funds`, D784–D786) judges `systemStatus`'s `nearRelay` with `lines` Balance, Today's spend and
Keys; its account, codes, day and public keys are shown only when well formed (a missing key whose public key isn't
is still counted and judged; a balance or line that doesn't parse is `unknown`, never `ok`). The **Gas sponsorship**
tiles (`evm-relay-<chainId>`, group `funds`, after the NEAR relay; D843) judge `systemStatus`'s `evmRelay` in plain
words: a tile's `stateLabel` (Working, Paused: needs a person, Paused: needs money and Restarting by itself (D890),
Low on money, Not set up, Needs a person, Can't check right now) and `explain: {why, steps, code}`, its lines' `stateLabel`, and an issue's `steps` and `code`; without
`evmRelay` one grey `evm-relay` tile "Not set up", never an issue. **Neon compute this month** (`neon-compute`, group
`headroom`, D872) judges `systemStatus`'s `neon`. **API hourly: usage report copy** (`usage-rollup`, group `jobs`,
D1132) judges `systemStatus`'s `usageRollup`: "Last good run … ago" (and "failing since … (code)" while a run fails);
no good run for 6 hours (since the last good one, or since the state row exists) is `warning` with the playbook
`usage-rollup-stale`; `not_measured` while the API's usage capture is off; `unknown` (no issue) when the API didn't
answer, is older than the field, or couldn't read its record. Neon compute: the month's estimate against `computeHoursPerMonth`, `warning` from
70%, `critical` from 90% (playbook `neon-compute-high`); a `firstAt` within 48 hours of the 1st adds the time
before it as awake (the detail says "(counting began on <date>; the hours before are assumed awake)" when it is over
30 minutes; the API's alerts count it too); one later than 48 hours is `warning` "Counted since <date>: about N
compute-hours since then. Neon's own figure for the month is higher: check Neon's console." (no projection, no share;
`critical` if what was counted reaches 90%); `not_measured` without the admin's `NEON_PLAN`, `unknown`
for an older API, an API without the plan or a D1 failure. With `NEON_PLAN` the answer makes no Hyperdrive connection:
the `ledger` tile and the admin cron tiles read `neon.runs` (the `ledger` tile `unknown` with no report or one older
than 35 minutes). `500 internal` only if the
mapping itself throws (not cached).

**Security & monitoring (C14; D83, D126, D330–D338).** The watchdog is called **server-side only**
(`src/watchdog.ts`): `Authorization: Bearer <WATCHDOG_STATUS_TOKEN>` to `WATCHDOG_URL` (an https origin exactly; else
nothing is called), `redirect: 'manual'` (a 3xx is refused, never followed), an 8 s deadline that covers the body, and
a cap per route (`/status` 1 MiB, `/alerts` 2 MiB, `/actions` 512 KiB, an ack 64 KiB) by `Content-Length` and while
streaming. Its failures are admin codes, never its text: `503 watchdog_unconfigured` (no URL or usable token here, or
the watchdog's own 503), `502 watchdog_unauthorized` (its 401: the token copies differ), `504 watchdog_timeout`, `502
watchdog_too_large`, `502 watchdog_bad_answer` (a redirect, not a JSON object), `502 watchdog_unavailable` (network, 5xx).
The token is in no response, log line or error. Everything the watchdog answered is reduced to bounded plain data
(`src/plain.ts`: C0/C1 controls and bidi overrides become U+FFFD, strings cut at 2 000 characters, arrays at 500 items,
objects at 200 keys, depth 8) and picked field by field; the SPA writes it as text. An **alert view** is `{id, kind,
severity, title, details, createdAt, resolvedAt, ackedAt, ackedBy, ackedVia, lastSentAt, sendCount, channels,
resendsUntilAck, open, canAck, deliveries (the last 20), deliveriesTotal, deliveriesLatest (the newest row of each
channel, out of all the watchdog served), playbook: {id, title} | null}`: `open` is
the condition (an ack never changes it), `canAck` an unacknowledged alert that is re-sent until acknowledged
(critical), `playbook` the id the watchdog serves for the kind if it names a package playbook, else
`playbookForAlertKind`, else null (the SPA shows "no playbook"). `GET /api/monitoring`'s `watchdog` is `{ok: false,
code}` or `{ok: true, env, network, signer, watchdogAccount, now, runIntervalMs, resendMs, initializedAt, lastRun,
silent (no finished run within two intervals, by the watchdog's or this Worker's clock), sinceLastRunMs, checks: [{id,
title, shownIn, description, outcome, detail, known}] (every check of `src/monitoring-registry.ts` and every one the
watchdog serves; `known: false` for one the portal has no rendering for), heartbeat, channels, seenKids, relayerFunds,
email, linkStats, identity, actions, openAlerts, alertKinds: [{kind, severity, check, description, playbook}]}`;
`governance` is `{ok: false, code}` or the snapshot plus `keyChanges[].watchdogSeen` (the watchdog's sighting of the
kid), `pause: {paused, unpausedAtMs, lastWatchdogPause}`, `updaterKeyCheck: [{publicKey, onAccount, permissionOk}]` and
`otherSignerKeys`; `findings` is `[{severity, source: watchdog | governance | portal, text, playbook?}]`, critical
first (D337).

**Cron** `*/5 * * * *` (`src/cron.ts`; D280, D380), as the `system` actor, with at most 40 outbound calls a run, every
kind counted: the ops connection, every `AdminRpc` and `StaffRpc` call (at most 30 of the 40: a request's 32 Worker
invocations), every email and every `get_scope`. A notice is started only when its lookups, every email and its ack
fit what is left, a digest or a scope only when its reads and emails do, a page only with room for one of them after
it; what doesn't fit waits whole for the next run (the cursors stay). Each job's share is in `cron.last_run` (`calls`)
and the run's `cron` `budget` log line:
1. **Blocking notices** (`src/notices.ts`; D279): `AdminRpc.pendingNotices` → one message to the security alias and to
   each security contact, with `<CONSOLE_ORIGIN>/cancel/<id>#t=<T>` (T = HMAC(`CANCEL_LINK_KEY`, cancel-link layout))
   → `AdminRpc.ackNotice({changeId, cancelTokenHash: b64url(sha256(T))})`. `StaffRpc.pendingMemberNotices`: an invite's
   notice to every owner, the contacts and the alias, then the invitee's `<CONSOLE_ORIGIN>/invite#t=<T>` (key
   `INVITE_LINK_KEY`) → `ackMemberNotice({inviteId, tokenHash})`; an owner grant's notice with
   `<CONSOLE_ORIGIN>/cancel-owner/<id>#t=<T>` (key `CANCEL_LINK_KEY`) → `ackMemberNotice({grantId, tokenHash})`. **An
   ack only after every send was accepted** (SendGrid `202`, D401); a missing key or sender acks nothing.
   On testnet, web addresses an owner added go out one email per request, to every owner, the contacts and the alias,
   with a remove link for each (`<CONSOLE_ORIGIN>/remove/<id>#t=<T>`, T = HMAC(`CANCEL_LINK_KEY`, origin-remove layout)) in place of the cancel link:
   `startOwnerNotice` before the first send, `ackNotice` after the last. A change notice that
   doesn't fit what is left of a run is skipped and the run goes on with the others; one that wouldn't fit a whole run
   (about 35 recipients) is never sent: `too_many_recipients`, an error (invites, owner grants, key notices and
   confirmations the same). An organisation has at most 20 owners and 10 security contacts, 31 people with the alias, so
   only one that was above 20 before the limit can be too big (D1249, which also names the two cases still short: a run
   that opens the ledger too, and a platform or staff request of more than 7 web addresses). An org with a change notice that didn't go out can't fill the page either: after a full page
   the next one is read without such orgs (`exceptOrgs`), and the rest of their notices are tried last. The **`NoticesNow`** entrypoint
   (`src/notices-now.ts`, `sendNow({changeId})`, bound only by the console) sends one such notice right after the add; it
   takes the id only, reads everything else itself, answers nothing and never throws. The job stays the backup.
2. **The feed** (`src/feed.ts`; D281): `securityEvents({unnotifiedOnly})` → the alias and the org's contacts →
   `markSecurityEventNotified`; `changesSince(feed.app_changes.seq)` and `StaffRpc.auditSince(feed.audit_log.seq)` →
   one digest per org to its contacts (the alias when it has none), the cursor in `ops.state` moved only past
   accepted rows. A `settings.changed` row with `loginMethods` also gets its own mail to the alias and the org's contacts
   (`login_methods_changed:<seq>`, `getApp` for the app's name, D444 as amended; for `email` alone it says Google sign-in was turned off; for email turned on in an app with others on its wallet, `getApp`'s `otherAppsOnWallet`, it says to suspend the app or ask Journear; staff's `reason` adds no digest line); a row that changes nothing else then
   leaves the digest. A cursor with no row yet is first set to the source's latest seq without sending anything (D344;
   pages of 500, at most 10 a run, the place kept in `<key>.init` until the end is reached). Skipped: proposals and announcements (the blocking notice covers them), the notices' own audit rows,
   the console's link-cancel row.
3. **The watcher** (`src/watcher.ts`; D282): 15 scopes a run from `listScopes` (round-robin, `watch.scope_cursor`),
   `get_scope` uncached on `NEAR_RPC`; each pending change emailed once (`ops.scope_watch`), each owners/clients/
   `allow_shared` diff against `ops.scope_snapshot` emailed once; a first sight is stored silently as the baseline.

Steps 2 and 3 need `USAGE_DB`; without it (or with Neon down) they are skipped and step 1 still runs.

**Cron** `*/15 * * * *` (C12, `src/ledger-cron.ts`; D322, D380), one ledger connection and its own 40 outbound calls,
every kind counted: the connection, `AdminRpc.relayerKeys`, the retention RPCs, each statement notice's
`getSecurityContacts` and `StaffRpc.getOrg`, every email, `tx`, `view_access_key` and rate fetch. Each job's share is in
the run's `ledger_cron` `budget` log line (`calls`), and from D425 the run is recorded in `ops.state` `ledger_cron.last_run`
(`{at, budgetLeft, calls, failed}`, the failed steps' names) on the run's open connection, a query, not a call:
1. **Alerts** (`src/alerts.ts`): one digest each to the security alias of the unexplained nonce checks
   (`nonce_unexplained`), the rejection-rate alerts (`rejection_rate`) and the settlement alerts not yet sent,
   `alerted_at` set only after the send was accepted.
2. **Statement notices**: each statement without an `ops.statement_notices` row is emailed (org name, month, as_of,
   both sha256s) to the org's security contacts, its `billing_email` and the alias; the row is written once every send
   was accepted. At most 5 a run, each two RPCs and one call per recipient; one that doesn't fit what is left waits,
   with the rest, for the next run.
3. **Settlement** (`src/settlement.ts`; D321, D322, D590): `AdminRpc.relayerKeys` (every pool, each key with its pool), then relayed events without
   a settlement row, oldest first, at most the budget left (≤ 500), each read at most once an hour
   (`ops.settlement_tries`). A `near_tx` another relayed event carries → `unsettled` `duplicate_tx`; a `relayer_pk`
   not in the pools, or in the wrong one (a `home_login` event must carry a Home pool key, and no other event may:
   `wrongPool` in the alert) → `unsettled` `signer_mismatch` (a refusal is final: the event is never read again, D599); otherwise `tx` at `wait_until: FINAL` (`sender_account_id` =
   `RELAYER_ACCOUNT`): signed by `RELAYER_ACCOUNT` with that key at that nonce, to `SIGNER_ACCOUNT`, with that hash →
   `final` with the BigInt sums over the transaction and every receipt; any mismatch → `unsettled`
   `signer_mismatch` with the chain's values. Each refusal also writes `ops.settlement_alerts` (emailed by step 1).
   Not final after 24 h → `unsettled` `not_final`. Needs `RELAYER_ACCOUNT` (else skipped, logged).

**Daily, in the 00:30 UTC run of the `*/15` cron** (C12, D329; before that run's alerts, notices and settlement, sharing its 40 calls): the **nonce cross-check** (`src/nonce-check.ts`; D323: from H11 it runs in every `*/15` run from 00:30 UTC on, reading at most three keys a run until each of the day's keys was tried once (D598); while the API reports usage capture off it records baselines with reason `capture_off` and alerts nobody, and the first check after capture is back is a fresh baseline (D596); each pool key's
`view_access_key` nonce at final against the ledger's relayed `(relayer_pk, relayer_nonce)`; one `ops.nonce_checks`
row per key), the **rejection-rate check** for the previous UTC day (`src/rejections.ts`: ≥ 100 relayed and > 5 %
rejected → one `ops.rejection_alerts` row per org and day), `usage.ensure_partitions(12)` (the second keeper beside
the API's hourly one), the alerts (as above), then the **NEAR/USD rate** (`src/rates.ts`; D325: CoinGecko's daily
history for each day of the last 10 without a rate, never replacing one; `COINGECKO_API_KEY` optional).

**Monthly, in the `*/15` cron from the 1st 01:00 UTC** (C13, `src/retention.ts`; D360; after the daily work and
before the alerts, at most 12 of the run's 40 calls): the **retention job** while the month has no `ok` run. One
`ops.retention_runs` row per run (a second can't start while one runs; one `running` for more than 30 min is closed as
`failed`, `abandoned`); each step on its own, its error recorded as the step and a code: `strip_uids` (≤ 20 calls of
10 000), `drop_expired_partitions`, `ops.purge_expired`, `retention_due` (Neon, no outbound call), then
`AdminRpc.deletedApps` → `usage.purge_app_users` per app (the cursor in `ops.state` `retention.deleted_apps_after`,
moved after each page), `AdminRpc.purgeDirectory`, `AdminRpc.purgeUserEvents` (24 months and dead scopes, D433),
`AdminRpc.purgeAudit` and `StaffRpc.purgeAudit` in batches of 500
(each call one of the budget). A run out of calls ends `partial` and the next 15-minute run continues; a `failed` one
is retried an hour after. **`retention_failed`** to the alias: the failed runs not yet emailed, at most one digest a day
(a failure whose month has since completed is marked without an email); once a month, a month with no complete run a
day after its due time (overdue); and from the due tick only, a run that couldn't start for want of the ledger
(skipped). The issuer's directory isn't reached from here: `admin <env> retention:issuer` (D365).

**Email** (`src/email/`): `EmailSender` (one message in, accepted or an error), the SendGrid adapter
(`sendgridSender` over `@hana-id/sendgrid`: `POST https://api.sendgrid.com/v3/mail/send` with `EMAIL_API_KEY`, accepted
only on `202`, 10 s timeout, click, open and subscription tracking off, category `hana-id-admin`; errors name the HTTP
status only; D401). SendGrid has no idempotency key: `sendToAll` (`mail.ts`) keys each message by sha256(purpose ‖
recipient) and, per isolate for 24 h, doesn't send again one SendGrid accepted, so a retry goes only to the recipients
that failed; across isolates a message can arrive twice, never zero times. One message per recipient, plain text plus simple HTML, no remote image, links only to
`CONSOLE_ORIGIN`, never an approve link; partner text escaped and stripped of control characters, subjects on one line.

**Bindings** (`apps/admin/scripts/gen-wrangler.ts`; D284): `API` → `AdminRpc`, `CONSOLE` → `StaffRpc`, `USAGE_DB`
(Hyperdrive, the admin config, `--admin-hyperdrive-id`), `ASSETS`; vars `ENV_NAME`, `ENV_LABEL` (a non-production env's subject label, `[SANDBOX]` etc., D419; absent on production), `ADMIN_ORIGIN`, `CONSOLE_ORIGIN`,
`FILES_ORIGIN`, `NEAR_RPC`, `SIGNER_ACCOUNT`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `STAFF_EMAILS` (JSON),
`EMAIL_FROM`, `SECURITY_ALIAS`, `APP_CHANGE_DELAY_MS`, `OWNER_GRANT_DELAY_MS`, from D425 `API_URL`, `VAULT_ORIGIN`, `AUTH_ORIGIN`, `EMAIL_ISSUER_URL`, `CONSOLE_AUTH_ORIGIN`,
`NEAR_RPC_FALLBACK` (each only when the manifest has it) and `ACCOUNT_CRONS` (JSON `[{worker, crons}]`: the manifest's cron
Workers on the API's account), and from C14 `NEAR_NETWORK` and
`WATCHDOG_URL` (manifest `watchdog.url`; absent in a dev env without it, required on a production manifest), and
`SCOPE_REGISTRATION` (JSON: the manifest's owner kind, owner, council members, whether the env has email sign-in, whether the council's keys are on disk
here, shared client ids; D651), and from D872 `OPS_EVERY_MINUTES` (`"15"` only off the default: the 5-minute trigger
opens the ledger for the feed and the watcher only at `:00`, `:15`, `:30`, `:45`) and `NEON_PLAN` (as the API's: each
ledger wake-up reported through `AdminRpc.neonWake`); secrets
`EMAIL_API_KEY`, `CANCEL_LINK_KEY`, `INVITE_LINK_KEY` and from C14 `WATCHDOG_STATUS_TOKEN` (never in the config).
`preview_urls: false`; `workers_dev: true` only for a workers.dev `admin.origin` in a dev env, else a Custom Domain
route. No D1. From C12 the R2 buckets `STATEMENTS` (`put` of new keys and `get` only: a source check) and
`EXPORTS`, the var `RELAYER_ACCOUNT`, the optional secret `COINGECKO_API_KEY` and the `*/15 * * * *` cron; a
statement's network is `NEAR_NETWORK`. **Logs**: `access_refused`, `csrf_refused`, `bff`, `notice`, `feed`, `watcher`, `cron`,
`admin_error`, from C12 `ledger_cron` (C13 adds its steps `retention`, `retention_alerts`), `statement`, `export`, and from C14 `watchdog_call` (route, outcome, status, code) and `watchdog_ack` (`target: alert:<id>`),
with route patterns, request ids, org, scope and target ids, outcomes, codes and counts only: never an email, a `sub`,
a JWT, a link token or its hash, nor the watchdog's token.

### Email login views (build plan batch 9, D446, D448)

`GET /api/email/issuer?days=` (default 14, up to 31): `{days, appNames, stats: {days, truncated, issuance: [{day, appId|null, purpose, count}], metrics: [{day, appId|null, metric, count}]} | {unavailable}, policy: {required, signers, keys: [{kid, signer, onChain, pinned}], iss, matchesPins, pinsConfigured} | {unavailable}, kms: {signerKind, note}}`. Counts from `DirectoryRpc.issuerStats`; the policy from `get_self_issued`, `get_issuer_keys`, `get_issuer` against `EMAIL_PINNED_KEYS`; a part that can't be read is `{unavailable}` beside the rest (200).
`GET /api/email/links?days=`: `{days, today, rows, jumps: [{appId, appName, today, median, jumped}]}` (`AdminRpc.linkStats`; 503 when the API doesn't answer). Staff only, like every admin route. No audit row (no person's data).

## Email issuer (`apps/email-issuer`, its own Worker) · E

**E** marks the email login's issuer (`docs/email-login-spec.md` "Email issuer (Hana-run)", build plan batch 4,
D195–D199). It is a separate Worker from the API (Q1): it alone holds the email signing key, K_sub, K_code, K_rl and
the SendGrid key; the API holds none of them. It serves `{url}/v1/email/*`, `url` being `emailIssuer.url` (on a
`workers.dev` env the issuer's own `workers.dev` URL) or, absent, the API's URL with a zone route that sends those paths
to this Worker; its iss is `{url}/v1/email`. Requests never pass through the API Worker (D230). Below, `/v1/email/…`
is under that `url`. Its browser caller is the login popup's `/login/email` (`packages/web/src/auth/email-api.ts`,
batch 8a: `start` with purpose `session`, the session commitment and this device's ticket for the address, then
`resend` and `verify`; it never calls `google-match` yet). On sandbox-dev since 2026-11-03, where the demo's app has email in its `login_methods`. It reads the chain (views only) and
the API's apps through `IssuerRpc` (above; no API D1 binding, D434); it writes nothing on chain.

### Conventions

- Browser routes are `POST` JSON (`Content-Type: application/json`, else 415) from exactly one origin each (D199):
  `start`, `resend`, `verify`, `unlock`, `confirm`, `google-seen` from `AUTH_ORIGIN`, `google-match` and `google-record` from `VAULT_ORIGIN`; any other or missing `Origin` is
  `403 origin_not_allowed` with no CORS headers; an allowed origin's responses (preflight `204` too) carry
  `access-control-expose-headers: retry-after`, so the vault and the auth page can read it, and
  `access-control-max-age: 7200` (D984; 600 before it; the public documents' `*` preflight too): a browser may skip the
  preflight for 2 h, while every real request is still judged on its Origin and on the app it names, read through the
  API each time, so an app suspended after the preflight is refused at its next request (`test/cors-cache.test.ts`). No cookies, no credentials (D70). Bodies ≤ 8 KB, exactly the listed
  fields (else `400 bad_request`); only `start` carries an address. Every response `Cache-Control: no-store`.
- Errors are `{error, code, data?}`. Thrown failures: `503 signer_unavailable` (no, a malformed or a non-active
  ISSUER_SIGNING_KEY, a self-check failure), `503 issuer_unavailable` (a missing HMAC key), `503 api_unavailable` (an app lookup the API's `IssuerRpc`
  didn't answer: no binding, the API not serving it yet, a refusal or a malformed answer; D434), `502 near_unavailable`,
  `502 google_unavailable`, `500 internal`. `429` carries `retry-after`.
- **The app gate** (`start`, `google-match`): `pk` → the API's app through `IssuerRpc.appByKey`, by the gate's model (D233): an `app_keys` row
  not revoked or still in its rotation grace, of an app not deleted (`401 invalid_key`); active only with
  `suspended_by = 0` and `status = 'active'` (`403 app_suspended`); `login_methods` lists `email`
  (`403 email_not_enabled`; the API's migration 0010, absent = email off; `google-match`
  alone, and only while the wallet check is on (`oneWallet.on`, D1230), takes an app without email login too, and skips
  the client check below for it); `apps.publishable_key` is never read; and the scope holds the client `("email", "email:" + scope_id)` on chain (cached 60
  s; `409 no_email_client`). The commitment's `scopeId` must be the app's (`400 scope_mismatch`). On google-match only
  (D983), that `get_scope` starts beside the lookup when this isolate remembers the key's scope id from the last gate
  that passed for it here (after the per-IP limit and the key's shape, as the lookup); the lookup decides every answer
  as before, an early answer for another scope id is dropped, an early read that had failed by the lookup's answer is
  read again (one failing later is the answer, so never slower to fail than before), and any refusal
  or failure forgets the key. The lookup itself is never cached.
- **Tokens** are JWS General JSON (`{"payload", "signatures": [{"protected", "signature"}]}`, protected header exactly
  `{"alg":"RS256","kid":<thumbprint>}`), claims exactly `iss aud sub iat exp nonce jti` (`aud` = `email:<scope_id>`,
  `exp` = `iat` + 600, `jti` 16 random bytes). The issuer computes every nonce itself (`docs/contract-interface.md`
  byte layouts, checked against `email_fixture.json`). Each signature is verified against the published key before the
  answer; each token is a row in `email_issuance` before it is signed.

### `POST /v1/email/start` · E

`{pk, email, purpose, commitment, deviceTicket?, unlockToken?}` → `202 {challengeId, expiresAtMs, resendAfterMs}`
(absolute ms).

`purpose`: `session` (commitment = the session nonce fields `{scopeId, sessionPublicKey: [32 bytes], expiresAtMs (next
24 h, the issuer's own looser check at the time the code is asked for: `(now, now + 24 h + 5 min]`, or `(now, now + 7 d + 5 min]` and "commitment.expiresAtMs must be in the next 7 days" where the issuer's `LONG_SESSIONS` var is `"on"`, D1008; the API applies D973's margins when the session is opened), keyIndex (0..2^31−1), maxUses (1..500), salt: [16..64 bytes]}`), `link_new` `{scopeId, rootIk, epoch, salt}`,
`link_account` `{scopeId, rootIk, newIk, epoch, salt}`, `link_change` `{scopeId, action: "cancel"|"unlink", rootIk,
memberIk, epoch, salt}` (iks 64 lowercase hex), `signup_backup` (D1034: this address as the backup chosen at a
passkey's sign-up; commitment = the `session` fields of the sign-up's session plus `passkeyIk`, the passkey's identity
key; nonce = the `signup_backup` nonce, `src/layouts.ts` `signupBackupPreimage`, checked against core's shared vectors;
no sealed address; `403 signup_backup_disabled` "A backup at sign-up is not turned on for this app" unless the app's
`signupBackupOn` is true, after the commitment's checks and before any mailbox or app limit is counted, and again at
`verify`). `auto_link` is refused here (google-match prepares it, D195). The
address is normalized by `@hana-id/email` (`400 invalid_email`); a disposable domain or its subdomain is `400
email_domain_not_allowed`.

The requester pays first (D198): the IP subject's limits, then the owner proof (`deviceTicket`, `unlockToken`) is
checked, then (unless it was valid) the prefixes' limits (IPv4 /24, IPv6 /56 and /48, 1000 a day each), then the app
gate and the body, then in one atomic call the mailbox's (the address without its `+tag`):
the requester's lock, at most 5 live challenges, 35 challenges a day (dev envs: 20 and 250, D340), and the code limits per (mailbox, requester) and
per mailbox; then the recipient domain's day, then the app's quota, then the global budget and the app's share of it.
A later refusal refunds the mailbox, domain and app counts (never the IP ones) and stores nothing. Every mailbox-level
refusal (the mailbox's limits and locks, the domain cap) is the same `429 rate_limited` body with `retry-after: 900`.

**A valid device ticket or unlock grant never waits on the IP prefix limits, an app's quota, a recipient domain's cap or the general budget pool**; its mail comes from the owner pool (30% of the budget, beside it), which fresh tickets fill only to half and 20% per app, and falls back to the app's general share (D198). `deviceTicket` (from an
earlier `verify` of this exact address, 30 days, not revoked): the start uses that ticket's own allowance, 3 code mails
a day, outside the code limits, the live cap and the challenge cap, and its checks may use the ticket slot.
`unlockToken` (mailed to the address by a staff `admin/unlock`, kept by `/email/unlock` once its button was pressed,
D866): the mailbox's one-time grant, only once `POST /v1/email/unlock` made it active, only within 24 h, and only for
the exact address it was mailed to (another `+tag` of the mailbox gets nothing); used by this start only; with a
`deviceTicket` too, an active grant decides (the ticket's allowance is untouched; the start's checks use the ticket
slot, then the grant's own 2);
its challenge's mails are free and its checks use the ticket slot then the grant slot; given back if the start is
refused later or its mail fails; logged `unlock_grant_used` (the mailbox key's prefix). Either skips the prefix limits, the app's quota, the recipient domain's cap and the
general budget pool (it draws on the owner pool). An invalid one is ignored, never an error.

A suppressed address (its exact address, `+tag` included: a complaint, or a bounce of the last 30 days) takes the same
path, counted and never refunded, and gets the same answer; only the mail is skipped, and its challenge holds no address
and no code. The code mail goes to the normalized address (its `+tag` kept), after the response, with the purpose's own
subject and wording (`src/mail.ts`, D199). `signup_backup`'s, chosen by the Tech Lead on 2026-12-11 (D1034): subject
"Your code to add this email as a backup in App", heading "Your code to add this email as a backup", first line "Your
code to add this email as a backup in “App”:", then the code, and last line "Didn’t just sign up with a passkey?
Ignore this email."

### `POST /v1/email/home/start` · E (H10, D463, D616–D621)

Hana Home's code, from `AUTH_ORIGIN` only: `{email, kind, commitment, identity?}` and no other field (no `pk`, no
nonce) → `202 {challengeId, expiresAtMs, resendAfterMs}`, then the shared `resend` and `verify`. `identity` is required for
`derive` and `retire` and refused for `identity` (`400 bad_request`): the caller's Hana Home identity token, minted by this issuer for
this address (signature, `iss`, audience `hana-home`, unexpired with 60 s of skew, issuance purpose `home`, `sub` the
address's own), else `401 home_identity_invalid` and nothing mailed (D629).

- `kind: 'identity'`: the Home sign-in. `commitment = {homePublicKey: [32 bytes], expiresAtMs, salt: [32 bytes]}`, the
  end after now and at most 20 minutes away; the token's nonce is `homeNonce` (`@hana-id/core/home`) of these, computed
  here.
- `kind: 'derive'`: opening one app's wallet. `commitment = {scopeId, sessionPublicKey: [32 bytes], expiresAtMs, keyIndex:
  0, maxUses: 1, salt: [16..64 bytes]}`, the end at most 20 minutes away (the API's Home session rule); the nonce is the
  session nonce of these.
- `kind: 'retire'` (D1046; only on a contract with removals, layout v7: on an older one it is the unknown kind it
  always was, `400 bad_request` in the same words): the code for Passport Home's "Remove this passkey", asked by an
  email backup. `commitment = {scopeId, rootIk: 64 lowercase hex, epoch, salt: [32 bytes]}` and nothing else: no
  action, no actor, no nonce. The nonce is the `retire-root` `link_change` nonce of the signer, the scope, that root,
  **the address's own identity key as the actor** (computed here from the address's `sub`), the epoch and the salt.
  Order: the requester's IP limits; the address (`400 invalid_email`) and the body's shape, with no chain read (a
  malformed commitment or a missing `identity` is `400 bad_request` in the words of an unknown kind, on any
  contract); the contract's settings (the kind exists or not); the identity check (`401 home_identity_invalid`). Then
  the wallet is read from NEAR on both providers and must stand exactly so: Home's email sign-in is in force
  (`("email", "hana-home")` on the exit list, so the emergency removal stops this code and its mail too), the scope
  lists its email client `email:{scope}`, the address's
  identity is in an account whose own sign-in is a passkey with that `rootIk` and that `epoch`, no removal waits or is
  in force, and the address is an active backup of it. Every way it doesn't is one answer, `409 retire_refused`,
  with one sentence and nothing mailed (it says nothing a signed-in person can't read on NEAR for their own address;
  an address that isn't the caller's own never gets this far); a chain that can't be read is `502`. Then the
  mailbox, domain and budget limits exactly as `derive`. The wallet is read again at `resend` and at `verify` before
  the code is compared (`409 retire_refused` then, the code unspent, D668). The mail is the removal code mail in its
  form without an app's name (subject "Your code to remove a sign-in method", D1022). `verify` answers `200
  {idToken}` only: audience `email:{scope}` (what the contract's `retire_root` takes), purpose `link_change`, the
  address's own `sub`, that nonce, and a `jti` of `home-retire.` and 22 base64url characters. Only this route mints
  that `jti` form, and `POST /v1/home/link/retire` takes an email proof only with it. Minting it sends the removal
  notices as for an app's `retire-root` code (D1021).

The nonce is never taken from the request (H1's review condition): a `hana-home` token's nonce is always a Home or a
session nonce, never a client proof's, so no owner can register `("email", "hana-home")` with one (the contract refuses
that client by its shape too). The gate is the chain alone, no app and no `IssuerRpc` read (D434): `identity` needs
`("email", "hana-home")` in force on the exit list (`409 home_email_unavailable` otherwise); `derive` needs the scope
registered (`409 not_covered` otherwise) and gets the audience `email:{scope}` while the scope holds its email client,
else `hana-home` while the email exit is in force (D485, D490), else `409 not_covered`; any registered scope, one that
never had email included (D544's `home_no_wallet` at the derive is what stops an empty one, D667). A suspended, deleted
or purged app's scope works. The audience is read again at `resend` (nothing mailed once it fails) and at `verify`
**before** the code is compared, so a refusal or a chain outage never spends the code (D668). Limits, in `start`'s
order: the IP's start windows and Home's own (3 per 10 min, 10 a day; dev 10 and 60), the aggregate prefixes and Home's
own (50 a day each), the mailbox (the same windows as every login: a Home code counts in them), the recipient domain,
then the general pool within Hana Home's share: 6% of the budget for anyone, then 4% only for a returning mailbox (a code
verified within 30 days; the mailbox object keeps that time only), D628; half of either raises `email_budget` `app_50`.
No owner path (no device ticket is taken or issued) and no partner quota. Enumeration-safe as `start`. The mail names Passport Home and the
action, never an app ("Your sign-in code for Passport Home", "Your code to open a wallet in Passport Home", D620, D765). `verify` of a
Home challenge answers `200 {idToken}` only: no device ticket, no `sealedEmail`, no case B, and no user-directory row
(D621); the token's `sub` is the address's own (`HMAC(K_sub, address)`, as at any login). The issuance row's `app_id` and
the daily counts' app are `hana-home`.

### `POST /v1/email/resend` · E

`{challengeId}` → `202 {challengeId, expiresAtMs, resendAfterMs}`: a new code, the old one dead. `410
challenge_expired` (expired, used, out of attempts or unknown), `429 rate_limited {resendAfterMs}` (< 30 s after the
last code), `429 resend_limit` (2 resends done), `429 rate_limited` (`retry-after: 900`: the mailbox's code limits for
this requester, its lock, or for a ticketed challenge the ticket allowance; the send is reserved before the code
changes). For a challenge google-match prepared (case A, D195), the first call sends its first code (not counted as a
resend). The challenge still ends 10 min after it was created (D197).

The challenge id is 32 bytes (base64url): a public half that names the challenge's object and a secret half that
decrypts its address (D197); only the client holds both.

### `POST /v1/email/verify` · E

`{challengeId, code}` (6 digits) → `200 {idToken, googleWallet: false, deviceTicket, sealedEmail?}`, or in case B `200 {googleWallet:
true, linkTicket?, sub?, root?, deviceTicket}` with no token (`sub`, this address's `e1.` pseudonym, only with `linkTicket`: the vault signs a case-B link only for a link token of that `sub`, D139, D256). Each check is reserved in the mailbox's limiter before the code is
compared (one atomic call, refunded when the code is right), and the challenge counts its attempts atomically, so
parallel guesses can't outrun either (D198). Errors: `400 code_invalid {attemptsLeft}` (5 wrong codes kill the
challenge; 10 wrong from one requester lock it out of that mailbox for an hour; past 18 failed checks a day per mailbox
only the owner slot (4) and the ticket slot (3) are open, and past 25 nothing until the UTC day ends), `410
challenge_expired`, `429 rate_limited` (IP, or a lock), `403 email_not_enabled` (the app was suspended or turned email
off meanwhile: nothing is minted). A correct code is single use: the challenge is deleted before the token is minted.
Every `200` (each purpose, case B included: the code proved the address) also records the email identity in the user
directory (`user_emails`, `user_email_apps`: its `e1.` sub, the normalized address, the app and scope; D269), after the
answer and never changing it; errors and `409`s record nothing.

- `deviceTicket`: `dt2.` + 75 characters, an owner device ticket for this exact address (30 days, its own nonce;
  registered in the mailbox object, at most 5 live per address, a newer one revoking the oldest); batch 8's popup keeps it on `authOrigin` and sends it with the next `start`. A verified challenge also
  gives its recipient-domain places back and raises that domain's cap (D198).
- `session`: case B is when a Google identity that reported this address as verified has the wallet in this scope and the email identity has none. The email login then gets no `idToken`, so
  it can't open a second wallet; the popup continues with Google. `linkTicket` (32 random bytes, single use, 10 min,
  bound to the app, this address's `sub` and the hinted Google identities) only when the contract would accept the join
  and the target account's root is not a passkey. `root: "passkey"` (D1061) when a hinted Google identity is in an
  account whose root is a passkey (a backup of a wallet made with a passkey): such a wallet takes no automatic link,
  so there is no ticket for it; the window draws that wallet's own sentence. Sent only when no ticket is (another
  hinted Google wallet that takes the link gets today's answer). Absent otherwise (a Google or email
  root's answer is as before); an older window ignores it. **Which Google identities are looked at** (D1230): while the
  app's scope has the wallet check on (`oneWallet.on`, below), every one that ever showed this address, in any scope
  and with no time limit (`google_addresses`); otherwise, off or report only, this scope's match records (`email_hints`):
  the latest four, a non-Google-hosted one only within 180 days (D199; an older row is kept but never counts, D1227).
  None: nothing is read on NEAR. At most the latest 10 are read, two calls each and two for the address (44 when the first NEAR provider is down).
- `sealedEmail` (D438): only on a `session` purpose's `idToken` answer, with `IDENTITY_SEAL_KEY` set: the normalized
  login address sealed for the app and the session key and expiry of the challenge's commitment (`start` keeps them in
  the challenge record as `seal`; a challenge made before the deploy has none and gets no blob). The popup relays it
  beside the email token; only the API opens it. Never on case B, the link purposes or `auto_link`.
- `session`, **a link that waits** (D1234; only while the wallet check is on): when no Google wallet was found, a Google
  identity known at the address is a pending member of an account other than the email identity's own, and the email identity has no wallet and waits for none itself: `409
  link_pending` and no token (the code is spent, no ticket). An email identity that is pending **itself** gets its token as
  before: it opens nothing, and with it the window offers "Cancel this link".
- `link_new`, `link_account`, `link_change`: `googleWallet: false`. `409 links_unavailable` while
  `get_config().unrecorded_wallets` (D135).
- `signup_backup` (D1034): `200 {idToken, googleWallet: false, deviceTicket}`, `409 links_unavailable` as above,
  `200 {googleWallet: true, deviceTicket}` and no token when a Google identity known at the address opens a wallet in
  this scope or waits to be linked to one (D1230; only while the wallet check is on),
  `403 signup_backup_disabled` when the app's `signupBackupOn` is no longer true (the switch or the app's methods
  changed since `start`: no token, no notice; the code is spent). The
  token's nonce serves that one sign-up's `linkJwt` (`POST /v1/login`, "The backup chosen at sign-up") and no other
  route. **A notice goes to this address at minting** (as `auto_link`'s, the Tech Lead's choice of 2026-12-11), to
  nobody else: subject "A sign-in method was added in App", heading "A sign-in method was added"; "This email and a passkey now both open your
  Journear wallet in “App”." and "Not you? Someone made a wallet with your email as its backup. Change your email
  password, then sign in to “App” with this email to remove it. Don’t add money to that wallet." It goes even if
  the sign-up then never lands.
- `auto_link` (a challenge google-match prepared; the one purpose an app without email login has, and only when
  google-match prepared it for such an app after `confirmed` and the wallet check is still on, else `403
  email_not_enabled`): the join is read from the chain now; `200 {idToken, googleWallet:
  false, decision: "case_a", linkImmediate: true, deviceTicket}`, or `409 link_refused {decision}` when the case moved
  on. A link notice goes to the address.

### `POST /v1/email/google-match` · E

`{pk, accessToken, googleIdToken, commitment, link, linkTicket?, confirmed?}` (commitment = the session nonce fields;
`confirmed` is `true` or absent) → `200 {decision, googleHosted, linkable, check, address, emailToken?, linkImmediate?,
challenge?, sealedEmail?}`. `check` and `address` (D1230) are for the wallet page's screens only; what decides is the
login's own wallet check. `check`: `clear` (nothing stands in the way), `match` (`case_a`), `in_use` (the email method
was just used and NEAR shows no wallet yet), `pending`, or `unsure`. `address`: `known`, `not_verified` or
`not_shared`. `sealedEmail` (D438): with
`IDENTITY_SEAL_KEY` set and a Google-verified address that normalizes, whatever the decision: userinfo's address,
lowercased, sealed (`@hana-id/email` sealed.ts, src `google`) for the app and the commitment's session key and expiry; a
sealing failure is logged `seal_failed` and only drops the field.

1. The app gate, which here takes an app without email login too while the wallet check is on (D1230; in every other
   state it is `403 email_not_enabled` as ever); the Google ID token is RS256 against Google's JWKS, `iss` Google's, `aud` one of the app's Google
   clients (its scope's own, only its web client when it set one; shared clients in an `allow_shared` scope), unexpired
   (`400 google_token_invalid`), and its nonce is the commitment's session nonce (`400 nonce_mismatch`).
2. `tokeninfo` (POST): the access token's `aud` (and `azp`) is the ID token's, its `sub` the ID token's; `userinfo`:
   `email`, `email_verified`, `hd` (`400 google_token_invalid`; a token whose person took the email permission away has
   no `email`: the same 400, but while the wallet check is on `200 {decision: "none", googleHosted: false, linkable:
   false, check: "unsure", address: "not_shared"}`). An access token of another Google account (tokeninfo's
   or userinfo's `sub` isn't the ID token's: the user picked another account on Google's permission screen) is `400
   google_account_mismatch` (D264). The access token is never revoked (D265: revocation ends the user's whole grant to
   the client) or stored; it expires within the hour. Tokens never appear in a URL or a log. Per IP: 120 per 10 min
   (`429 rate_limited` with `retry-after`; the vault retries a 429 or 503 within the login, D267).
3. `email_verified` not true (or an address that doesn't normalize): `{decision: "none", googleHosted: false,
   linkable: false, check: "unsure", address: "not_verified"}`, no hint. Otherwise the address's `sub` (the Gmail `+tag` kept, dots dropped, D159) and the
   Google-hosted rule (`@hana-id/email` `isGoogleHosted`, D158); the hint `(scope, sub, Google sub)` is upserted for every
   verified address (D119; a non-Google-hosted case B then links only after 24 h, D199's residual risk). In the same
   transaction the address goes to `google_addresses` (D1230). With the wallet check on, every wallet of the scope
   marked (`oneWallet.complete`), `link: true` and no ticket, an address whose email sign-in has no mark is answered
   here: `none`, `check: "clear"`, nothing read on NEAR.
4. The case, from `get_identity` and `get_account` of both identities (each view's identity key must be the one the
   issuer computes, else `502 near_unavailable`), as the contract judges it (D199): `none` (case
   C), `linked`, `pending`, `both_wallets`, `unlinked`, `case_a`, `case_b`; `linkable` false when the contract would
   refuse the join or `unrecorded_wallets` is set, and (D1061) when the target account's root is a passkey: the
   contract would take that join, but a wallet made with a passkey takes no automatic link, so no `emailToken`, no
   `challenge` and no ticket is ever given for it (the decision is still `case_a` or `case_b`).
5. `emailToken` (an `auto_link` token for the email identity, nonce over this session, the Google identity and the
   join) only when `link` is true and: Google-hosted `case_a` (`linkImmediate: true`), or `case_b` with a `linkTicket`
   bound to this address's `sub` and to this Google identity (`linkImmediate` = Google-hosted). Any presented ticket
   is spent. A link notice goes to the address. `case_a` not Google-hosted (linkable): `challenge: {challengeId,
   expiresAtMs, to: "a…@domain"}`, a prepared `auto_link` challenge whose first code `resend` sends (D195); none for a
   suppressed mailbox or one the mailbox limits refuse. **In an app without email login** (only while the wallet check is on) none of these comes, and no
   mail goes, before the page sends `confirmed: true` (its person said "Link and continue"), and `linkable` is true only
   if the scope lists its email client on chain (D1230).

   **`link: false`** (D995; the vault's background match for a sign-in that did not wait, architecture.md "Sign-in
   step 4"): steps 1–4 and 6 run unchanged (every check, the hint, the directory row, the sealed address), and the
   answer is `{decision, googleHosted, linkable, check, address, sealedEmail?}` only: no `emailToken`, no notice mail (a
   presented ticket is still spent), and since D995 no `challenge` either (before it, a non-hosted case A prepared one whatever `link` said;
   nothing sent `link: false` then). A `case_a` decision with `link: false` writes one warn-level log line, `event:
   "late_match_disagrees"` with `requestId`, `endpoint`, `outcome: "ok"`, `appId` and `decision` (never the `sub`,
   the address or a token): the vault's two NEAR providers said this identity has its own opened wallet and the
   issuer's reads say it has none (operations.md "Sign-in step 4: the email match in the background"). Anyone can
   send that body for their own Google account, so the line is a reason to look, not a proof.

6. Once steps 1–2 pass, whatever the decision, the Google identity goes to the user directory (D269, `src/directory.ts`
   `recordUserEmailLater`, after the answer, best effort): `user_emails` (`google`, the Google `sub`, userinfo's
   address lowercased, `email_verified`, `hosted`: Google-hosted by D158, false when unverified) and `user_email_apps`
   (this app and scope). A failed write logs `directory_write_failed` (app and scope only) and never changes the answer.

### `POST /v1/email/google-record` · E

`{pk, accessToken, googleIdToken, commitment}` → `200 {accepted: true, sealedEmail?}` (D270; `sealedEmail` as
google-match's, D438). Under `GOOGLE_EMAIL_FLOW =
'token_first'` (`packages/web/src/auth/google.ts`; in force since 2026-11-04) a Google login of an app without email login
asks Google for the email too, and the vault sends the access token here, in the background, only for the user
directory (D269).

- Its own app gate: `pk` → an app as above (`401 invalid_key`, `403 app_suspended`), **email login need not be on** and
  the scope needs no email client.
- google-match's steps 1 and 2 exactly (the same code, `checkGoogleSignIn`): the ID token, its nonce over the
  commitment, the commitment's scope, `tokeninfo`, `userinfo`, `google_account_mismatch`, the access token never
  revoked or stored. Per IP: 120 per 10 min in a window of its own (`ip:record:10m`; a login calls google-match or
  google-record, never both), `429` with `retry-after`.
- The answer carries no match data (no decision, no hosted flag, no hint, no token, no challenge); nothing is matched,
  minted, mailed or hinted. After it, google-match's step 6 (the directory row), best effort.
- A verified address is stored in `google_addresses` (D1230): before the answer while the wallet check is on, so a link
  asked for right after it finds it, else after the answer. A failure logs `address_write_failed` (app only) and changes no answer.
- The vault calls it once per login, gives up after 30 s and never retries; any failure is dropped and never reaches
  the login (`packages/web/src/vault/login.ts` `recordGoogle`).

### `POST /v1/email/google-seen` · E · built, called by `/login/callback` (D1230)

`{accessToken}`, from the auth origin → always `202 {accepted: true}` once the shape (`400 bad_request`) and the limit
pass: 30 a minute per IP in a window of its own (`ip:seen:1m`, `429`). The sign-in window's head start: Google's answer
reaches it about a second before the wallet page signs in. The work runs after the answer: `tokeninfo` says whose token
it is and for which client (not asked at all once every IP together has sent 600 in the minute, `seen:1m`: a sign-in then loses its head start
only, as google-match brings the address too; adding a Google account whose address isn't known stays `google_address_needed` until the minute is over, D1242); only a shared client in force on chain, or one an app of ours set (`IssuerRpc.isGoogleClient`),
goes on; then `userinfo`, for the same account. A verified, valid address is stored in `google_addresses` under the time
the request came in. Anything else writes nothing. No directory row, app or scope is involved, and no answer says which
it was. One more log line, `google_seen`, with a word (`stored`, `client`, `token`, `account`, `not_shared`,
`not_verified`, `limit`, `unavailable`) and the step times.

### One wallet per person: the API's private calls · E · built, called by `POST /v1/login`, `POST /v1/link` and the :31 job once the switch is not `off` (D1230, D1231, D1234)

One person, one scope: Google and email with the same address must open the same wallet. Right before `POST /v1/login`
sends a login that would open a **new** wallet, or `POST /v1/link` adds a sign-in to one, the API asks the issuer. Three `POST` JSON routes, called only through
the `EMAIL_ISSUER` binding: a request with a client address (`cf-connecting-ip`) or an `Origin` gets `404 not_found`, as
an unknown path. No limit of any kind: a refused check would refuse a person's wallet. The bodies and answers are typed and
parsed strictly on both sides by `packages/console-core/src/one-wallet.ts` (a missing or unknown key: `400`).

| Route | Body | Answer |
|---|---|---|
| `/v1/email/wallet-check` | the mode (`on`, `report` or `trial`), the scope, `complete`, the attempt's id (one per attempt, never used again), its sign-in or two (each with its token's end, **in milliseconds**: a value in seconds is refused), `joins` (required with two sign-ins), `unread`, `noGoogleHere` | `200` `open` (`marked`, `how`: `first`, `replaced`, `joined`, `anyway`, `known`; in report also `would`, in a trial `would: "unavailable"` or nothing) or `refused` (`reason`, `method?`, `root?`, `person?`); `5xx` when the database fails: the API then opens nothing |
| `/v1/email/wallet-result` | the scope, the attempt's id, `has_wallet` or `not_sent` | `204` |
| `/v1/email/wallet-import` | up to 200 sign-ins of the wallet directory, and a span of time | `200`: which are known from the directory only (from this call or an earlier one), and per scope how many attempts of that span have no known result |

- **A trial** (sent in report only, once a sign-in that was let in is on its way to NEAR): reads the marks and, where `on` would, NEAR, within
  the same 1.8 s, and writes nothing. It answers only whether there would have been an answer.
- **A mark** (`wallet_marks`) is one attempt to open a wallet, written before the login is sent. In one D1 transaction the
  attempt writes its own mark only if the marks of the *other* method at the address are exactly the ones it judged
  (none, for the usual new person), so of two sign-ins at the same moment one always sees the other. Two Google accounts
  never stop each other.
- **Marks stand against it:** each other sign-in is read on NEAR from two providers, which must agree. In order:
  unreadable, or more than 8 of them (the request's own two not counted): `unavailable`; waiting to be linked: `link_pending`, unless it waits for the very account this attempt joins or opens (below); it opens a wallet that isn't
  the one being joined, and wasn't unlinked from this one: `has_wallet`; its token may still be used: `in_use`. A mark
  with no wallet (an account record without members counts as none) is replaced only when both providers' final blocks are later than its token's end and, **read at those
  blocks**, show nothing. The Worker's own clock can only say "not yet".
- **Waiting for the same account** (D1234): Google and email of one address may be added to one wallet on the same day, and
  an account without a wallet opens it while its added sign-in still waits. It passes (`joined`) only when no login of the
  waiting sign-in can be under way. Its only mark is the link's own if both final blocks are later than that mark and
  still show it waiting (later: by 5 seconds or more, for the clocks); with more marks, every token must have ended, as the blocks say. Otherwise `in_use`.
- **Active members** (D1234): a sign-in removed a second ago still looks like one in the final block. So the other sign-in, an
  active member of the account being joined or of one this sign-in was removed from, passes only if it has no mark or a block
  5 seconds later than its newest one still shows it there; otherwise `in_use`. The asking sign-in itself: with a wallet of its
  own, `known`. A member: `unavailable` when the API did read NEAR (the two blocks differ, for a second or two); with
  `unread`, the usual judgement and a mark, `unavailable` for whatever stands against it, and never `google_unknown` from
  that judgement.
- **At most 42 NEAR calls** a check: two providers, two calls per sign-in, one more each for the block. A second
  judgement that wouldn't fit isn't started: `unavailable`.
- **The mark is tried first** (D1246), before anything is looked up, for one sign-in whose scope is `complete` or that is an email one: a database trip
  that writes it only if nothing stands against it, and reads what the judgement needs if not. In a scope that isn't `complete` it is
  written so only while no Google account is known at the address. A late address is waited for with the same write.
- **`complete`** is the API's word that every wallet of the scope has a mark. Without it, every sign-in known at the
  address is read on NEAR as well; there, more than 8 Google accounts at the address stay `unavailable`
  for good, and an account record with neither a wallet nor a mark until that sign-in is used again (D1230).
- **A Google sign-in needs its address**, confirmed within the last 15 minutes; a late one is waited for about a second,
  then `no_address`. A Google wallet here with no known address makes a new email sign-in answer `google_unknown`; the
  person is asked, and `noGoogleHere` is their "No". It never passes a real match, the Google wallet being joined
  doesn't count, and nobody is asked when the login joins the wallet its own email sign-in has (`own` and `opened` on
  both providers; not read in time: `unavailable`).
- **`unread`** (the API couldn't read the sign-in on NEAR): a mark that says "has a wallet" lets its owner in without a read, if
  no mark of the other method stands against it, and writes a mark for this login (`known`, `marked`). With one against it
  the whole check runs, and lets in whoever has a wallet on NEAR: that mark also stays with a sign-in removed from a wallet (D1234).
- **After it:** `not_sent` removes that attempt's own mark, never one with a wallet; `has_wallet` keeps it for good; a login
  of unknown result reports nothing and its mark stays.
- **`report`** writes the mark whatever stands, refuses nobody, reads nothing on NEAR and says in `would` what the marks
  alone would have said (no `google_unknown` for a login that joins its own email sign-in's wallet, when a mark shows one).
- It answers within 1.8 s; out of time is `unavailable`, and what it wrote is taken back.
- Log lines: the scope, the result and the reason. Never a `sub`, an address, a mark's id or the marks judged.

### `DirectoryRpc` (entrypoint, no route; batch C8b) · E

A named `WorkerEntrypoint` export (`src/directory-rpc.ts`, D275 as confirmed 2026-11-05, D388–D392), bound only by the
admin Worker as `ISSUER`; the public `fetch` doesn't reach it. Every call carries `{requestId, accessJwt}` (the staff
request's `Cf-Access-Jwt-Assertion`), which the issuer verifies itself with `@hana-id/oidc` against the admin
application (`ADMIN_ACCESS_TEAM_DOMAIN`, `ADMIN_ACCESS_AUD`, type `app`, a `sub`, an email) and `ADMIN_STAFF_EMAILS`;
that email is the actor. Answers `{ok: true, …}` or `{ok: false, code, error?, budget?}`: `bad_request`, `not_found`,
`rate_limited` (`budget: {window: '1h'|'1d', limit, retryAfterMs}`), `internal`, `unauthenticated`, `not_staff`,
`access_unavailable` (missing or unusable config, unreachable certs). Nothing is read or audited before the check.

| Method | Input → answer |
|---|---|
| `search` | `{q?, provider?, appId?, sub?, unverifiedOnly?, cursor?, limit? ≤ 100 (50), ticket?}` → `{users: [{provider, sub, email, emailVerified, hosted, unverifiedClaim, firstSeenMs, lastSeenMs, appCount}], next?}`. `q`: a full address matches exactly (as typed lowercased and normalized), else a substring of ≥ 3 characters; newest first by last seen, an address search with Google's unverified claims after the verified rows; `next` with a full page (`<claim>:<lastSeenMs>:<provider>:<sub>`) |
| `get` | `{provider, sub, ticket, purpose?}` (the ticket required; `purpose` `user_view`, the default, or `support_lookup`, D399) → `{user, apps: [{appId, scopeId, firstSeenMs, lastSeenMs}] (≤ 200, newest first), appsTruncated?}`; `not_found` without a row (audited, costs no row) |
| `auditSince` | `{id}` (after it, oldest first) or `{before}` (newest first), `staff?`, `action?`, `limit ≤ 200` → `{rows: [{id, atMs, staff, action, ticket, scopeId, actionNonce, jti, subject, detail}]}`; not counted, no audit row |
| `health` (D425) | `{}` (beyond `requestId`, `accessJwt`) → `{build, db: {ok, latencyMs}}`: the deployed `HANA_BUILD` (null unstamped) and a timed `SELECT 1`, for the admin's System status page; the staff check first, then no directory read, not counted, no audit row |
| `readCount` (D951) | `{}` (beyond `requestId`, `accessJwt`) → `{recent: {count, limit, windowMs, retryAfterMs \| null}, calls: {count, limit, windowMs, retryAfterMs \| null}, wide: {…the same}, today: {day, count, alertAfter, alerted}}` (`calls`: the look-ups, after PR 183's review; `wide`: the broad searches, D951 option a): the caller's own counts (the JWT's staff email, never a parameter), for the admin's Your account page; not counted, no audit row |

`search` and `get` take their rows first from the staff member's read limits (`staff-dir:<sha256 of the email>`, D951:
at most 300 identities and 30 calls in any 5 minutes, and of those calls at most 5 broad `search`es (console-core
`directorySearchShape` null: a part of an address, a sub without its provider, a provider, app or unverified filter
without a full address, every page of one; the list and its later pages, a full address with any filters, a sub with
its provider and every `get` are narrow, each reading through an index named in its SQL with `INDEXED BY`,
`USER_EMAILS_INDEX`: a missing index fails the read rather than scanning), one sliding window on the object's own clock, all checked in one synchronous call; a page past what is left
is cut to it, rows not returned are given back, the call and the broad search never are; past any
`{ok: false, code: 'rate_limited', error, rate: {kind: 'records' | 'calls' | 'wide', limit, windowMs, retryAfterMs}}`,
`retryAfterMs` the latest of the full limits', `kind` `wide` only while records and calls have room, nothing read,
audited or written, no D1 query; `error` for `wide`: "Broad search limit reached: 5 searches by part of an email or
with a filter in 5 minutes. A full email address can still be searched. Try again in N min.") and write one
`email_admin_audit` row **in the same D1 batch** as the read (a failed insert returns no rows): `user_search` with the
ticket if given and `detail` `{filters, q: {match, hash}, page, rows, budgetCut?}` (`hash`: 12 characters of HMAC(K_rl),
the mailbox subject form for a full address), or `user_view` with the ticket and `{provider, sub, found}`, or for the
Support ID lookup's email join `support_lookup` with the ticket and `{provider, sub, lookup, found}` (`lookup` the admin
request's id: the console's `support.lookup` row of the same request, D399). `budgetCut` (the name kept from D275)
is the rows a page was cut to by the read limit. The UTC day's count never refuses (D951, after the security review): when a settled read takes it past 2 000, the
staff member's limiter object claims the day's alert in its own storage and sends it itself from its alarm (the
issuer's sender, `kind: 'alert'`, to `SECURITY_ALIAS`; `src/directory-alert.ts`): no read waits for it or carries it,
and none is needed after. A failed send is tried again after 1, 2, 4, 8, 16 and 32 minutes, then hourly, 30 tries in
all (about a day). Each try is recorded before it is made, so one try runs at a time (one alarm runs at a time; a read
arriving while the alarm waits for SendGrid sees the recorded try): not exactly once, since a duplicate is possible if
the object stops between SendGrid accepting the email and recording it. From the 6th failed try (about 30 minutes), or
the first when the sender can't work at all (`misconfigured`: no alias or key, SendGrid 401 or 403), each failure logs
`directory_alert_stuck` (error) and the day counts `alert:directory_daily:retrying` once in `email_daily` (the admin's
Email issuer page: "NOT SENT YET, STILL TRYING"), taken off again when it is sent; after the 30th it logs
`directory_alert_not_sent` (error), takes the retrying count off and counts `alert:directory_daily:not_sent`. A take that passes 2 000 also asks the
alarm to check the day a minute later, so a read whose settle never arrives is still alerted on. Never an address in a
row or a log line (`directory_read`, `directory_refused`, `directory_rate_limited`, `directory_daily_alert`,
`directory_alert_sent`, `directory_alert_retry`, `directory_alert_stuck`, `directory_alert_not_sent`,
`directory_read_failed`, `directory_unavailable`, `directory_settle_failed` carry codes and counts).

### `POST /v1/email/removal-notice` · E · built, unreachable (D1021)

The API's word that it relayed a passkey's removal. Body `{scopeId, rootSub}` (`rootSub`: the passkey's `sub`, 64
lowercase hex characters), else `400 bad_request`. **No browser and no other caller reaches it:** it is called only
through the API Worker's service binding (`EMAIL_ISSUER`); a request that carries a client address
(`cf-connecting-ip`) or an `Origin` is answered `404 not_found` as an unknown path, and so is every request while the
env's contract is before layout v7. 120 a minute across all callers (`429`). It carries no secret and none is needed:
what it does is decided by the chain alone.

It reads `get_account` for the passkey from the first two RPC providers separately (`accountOnBoth`; they must agree,
else `502 near_unavailable` after 4 tries 1.5 s apart, as when the removal is not final yet). With a removal
**waiting**, every **active email** member of the wallet other than the removal's `requested_by` gets one mail
(`removalNoticeMail`, below). `202 {sent}`: how many were sent now. No removal, one in force, or no such wallet:
`202 {sent: 0}`.

- **Finding the address.** The chain lists members by identity key. `email_identity_keys` (migration 0006) holds
  which identity key an email `sub` is in a scope, written after the answer whenever that address verifies a code for
  the scope; the address is then `user_emails`' row. A row whose `sub` does not hash to the key is not believed. An
  email member with no row (it has not signed in since the migration) gets nothing, logged as `unknown_address`.
- **Once per request.** `removal_notices` (scope, root key, member key, epoch, `requested_at_ms`): written before the
  send, deleted when the provider refuses it (the budget is refunded), so a later call sends. A request on chain is
  the same request only by its own `requested_at_ms`: it is mailed once, however often it is reported and whatever
  the epoch is by then. A suppressed address (a bounce or a spam report) is sent nothing.
- **One try.** A notice that fails (the provider refuses it, the budget is empty, the two providers do not show the
  request within about 4.5 s) is a log line and is not tried again unless the route is called again; nothing calls
  it again today (`mainnet-readiness.md` 4.31).
- **Budget.** The mailbox owners' own pool (as a ticketed owner's code), not the general one.
- Logs: one `removal_notice` line with a count and an outcome word; never an address, a `sub` or an identity key.

**The same notices when a `retire-root` token is issued.** `POST /v1/email/verify` for a `link_change` challenge whose
declared action is `retire-root` sends the notices to the other active email members of the asker's own account
before the token leaves the issuer, with the date `now + retire_delay_ms`, when the commitment's root and epoch are
that account's (once per account and epoch). **A notice at issue never stands in for the notice of the request
itself** (security review of PR 332, finding 2): when the token is used and the request is on chain, the members
are mailed again, with the chain's date. Otherwise whoever holds an email sign-in could ask for a code, let the
others find nothing to stop, and remove the passkey later at the same epoch in silence. (The contract allows one
sign-in of a kind, so today no wallet has two email sign-ins and this path has nobody to tell; it is built and
tested for when that changes.)

**The two removal actions of `POST /v1/email/start`.** A `link_change` commitment's `action` may also be
`retire-root` or `cancel-retire-root` (`memberIk` is then the actor's own identity key). Only on a v7 contract:
before it, both are refused `400 bad_request` "Malformed link_change commitment", the answer an unknown action has
always had, before any limit is counted or anything is mailed. The code mail's first line follows the declared
action, which is also what the token's nonce is computed from:

| Mail | Text |
|---|---|
| Code mail, `retire-root` | First line: "This code removes a passkey from your wallet. Not you? Don’t use it." (D1017). Then the code, "It expires in 10 minutes.", the existing "Type this code only in…" line, and last: "Removing this passkey won’t make this wallet safe. If someone else may have it, move your money to a new wallet." (the decided "move your money" line). Subject and heading: the existing `link_change` ones ("Your code to remove a sign-in method in <app>", "Your code to remove a sign-in method") |
| Code mail, `cancel-retire-root` | **Unchanged `link_change` wording** ("Your code to remove or cancel a sign-in method of the wallet this email opens in “<app>” with Journear:"): it keeps the existing wording (the Tech Lead, 2026-12-10, D1021) |
| Notice mail | First line: "A passkey is being removed from your wallet on 17 December. Not you? Stop it:" (D1017), then a button. **Approved by the Tech Lead on 2026-12-10 (D1021):** the subject and heading "A passkey is being removed from your wallet" and the button's label "Keep this passkey". The button's link is `{authOrigin}/home`; where it should lead is an open choice (`mainnet-readiness.md` 4.33). Nothing else: no address of another sign-in, no `sub`, no app name |

The date is the removal's `effective_at_ms` in UTC, "17 December"; when the env's wait is under a day it also gives
the time, "17 December, 14:05 UTC" (the form approved by the Tech Lead, 2026-12-10; the rule is `@hana-id/core/removal-text`,
which `src/removal-text.ts` re-exports and Passport Home's list uses too, so both say the same date on every device, D1023; the wait in its largest whole unit is `removalWaitText`,
for the pages).

### Staff routes (`/v1/email/admin/*`) · E

Common to all of them (D199): a valid Cloudflare Access JWT (`Cf-Access-Jwt-Assertion`: RS256 against the team's certs,
`iss`, `aud` the application's AUD tag, unexpired, non-empty `sub`; a failed certs fetch or an unknown kid is cached for
30 s) whose email is on `emailIssuer.access.staffEmails` (`403 forbidden`); `404` when the env configures no Access.
`Content-Type: application/json` (else 415) and **no `Origin` header** (`403 origin_not_allowed`: a browser can't
reach them). Every body carries `ticket`, the support reference (1–64 of `A–Z a–z 0–9 . _ # : -`), kept in the audit
row. One shared bucket of 20 staff actions an hour per staff member, all routes together. The audit row in
`email_admin_audit` is written **before** the action; an action that then fails leaves its row. No CORS.

- **`POST /v1/email/admin/client-proof`** `{scopeId, actionNonce, ticket}` → `200 {token, client: ["email",
  "email:<scopeId>"]}`: a token with `sub` `hana-client-proof` and nonce `client_proof_nonce(signer, scopeId,
  actionNonce)`, for `propose_change(AddClient)`. The scope is read from `get_scope` now (no cache): `404
  unknown_scope`, `409 stale_action_nonce {actionNonce}` when `actionNonce` isn't its current `action_nonce`, `403
  email_not_enabled` when no active app of the scope has email on. Audit: staff, ticket, scope, nonce, jti.
- **`POST /v1/email/admin/unlock`** `{email, ticket}` → `200 {mailed, note}` (or `{mailed: false, reason:
  "suppressed", note}`, which mails nothing and uses no place): stores a one-time grant for that exact address (state
  `mailed`) and a link record, and **mails the token to the address** (`{authOrigin}/email/unlock#ug1.…`, 24 h; only
  its sha256 names them), never to staff. The grant does nothing until its holder presses the page's button (`POST
  /v1/email/unlock`, D866); then the one `start` presenting it counts as an owner's (D198). Clears nothing: the shared
  guess counters, the trip and every lock stay. Never logged. `429 staff_cap` past 1 a day or 3 in 30 days per
  mailbox (a mail the provider refused, `mailed: false`, gives its place back). Audit (first): `action: "unlock"`,
  staff, ticket, `subject` = 12 characters of the mailbox key (never the address); log `mailbox_unlocked` (warn).
  `note`: a fixed plain sentence for staff, what the user gets and does (`STAFF_NOTES`, D866). `{mailed: false}`: the
  provider refused the mail with an HTTP error (or the staff pool is spent): the place comes back. `{mailed: false,
  reason: "unsure"}`: no answer (a timeout, a network error): the mail may have gone, so the place stays used. Not for
  Passport Home: `POST /v1/email/home/start` takes no `unlockToken` (D619).
- **`POST /v1/email/admin/unsuppress`** `{email, ticket}` → `200 {mailed, note}` (or `{mailed: false, reason:
  "not_suppressed", note}`, which mails nothing and uses no place): mails the address a one-time confirmation
  (`{authOrigin}/email/confirm#uc1.…`, 24 h); the suppression row goes only when its holder presses the page's button
  (`POST /v1/email/confirm`). Capped like unlock (its own count), audited (`action: "unsuppress"`). SendGrid's own
  suppression list is cleaned by hand first (`docs/operations.md`).
- **`POST /v1/email/admin/revoke-tickets`** `{email, ticket}` → `200 {revoked: true}`: every device ticket of that
  exact address issued until now stops counting. Capped like unlock, audited (`action: "revoke_tickets"`); log
  `device_tickets_revoked` (warn).

### `POST /v1/email/unlock` and `POST /v1/email/confirm` · E (D866)

The support pages' presses (`{authOrigin}/email/unlock`, `/email/confirm`), after the user pressed the page's one
button: `{token}` and no other field (else `400 bad_request`), from `AUTH_ORIGIN` only. Limits: 10 per 10 min per IP
(`ip:link:10m`, every env), then 10 an hour per token (`link:1h`, whoever presses). A token not of the route's form
(`ug1.` / `uc1.` + 43 characters; the other action's included) or unknown is `400 link_invalid`; a used one `410
link_used`; one past its 24 h `410 link_expired` (for a week after; then `link_invalid`).

- **`/v1/email/unlock`** → `200 {unlocked: true, email, expiresAtMs}`: the staff unlock's grant is active for the
  exact address it was mailed to (`email`, the address the mail went to; `expiresAtMs`, when the grant lapses). Pressing
  again while the grant is unused answers the same; once a `start` used it, `410 link_used`. Clears nothing. Every
  press writes an audit row (`staff` `email-link`, `action: "unlock"`, the staff row's ticket and subject, `detail`
  `{"step":"link_pressed"}`) before the grant changes, until one was written (two presses at once may write two; a
  press whose row fails changes nothing); the first is logged `unlock_link_pressed` (warn).
- **`/v1/email/confirm`** → `200 {confirmed: "unsuppress", email}`: that exact address's suppression is removed (log
  `suppression_removed`), nothing else. Single use. The audit row (`staff` `email-link`, `action: "unsuppress"`, the
  staff row's ticket, `detail` `{"step":"confirmed"}`) and the removal are one D1 batch; if it fails (`500`), the link
  is live again.

### `GET /v1/email/jwks.json`, `GET /v1/email/.well-known/openid-configuration` · E

The JWKS: every key of `emailIssuer.publicKeys` (`kty, n, e, kid, use: "sig", alg: "RS256"`; kid = RFC 7638
thumbprint, the watchdog's pin, D190). Discovery: `issuer`, `jwks_uri`, `id_token_signing_alg_values_supported:
["RS256"]`, `response_types_supported`, `subject_types_supported`, `claims_supported`. CORS `*`. Informational: the
contract never fetches them and the watchdog pins instead of trusting them.

### `GET /v1/email/health` · E

D384. No auth, no limits, CORS `*`, `GET` only (`405` otherwise). → `200 {"ok": true, "env": ENV_NAME, "build":
"<id>" | null}`: the build id the issuer was deployed with (the var `HANA_BUILD`, set only by `pnpm --filter
@hana-id/email-issuer run deploy`, the shared wrapper `packages/env/src/stamped-deploy.ts`, D406), as in the API's `GET /v1/health`.

### `POST /v1/email/webhooks/sendgrid` · E

SendGrid's signed Event Webhook (D199): 120 per 10 min per IP; the headers are checked before the body is read
(`x-twilio-email-event-webhook-timestamp` within 10 min, `x-twilio-email-event-webhook-signature` base64 DER ECDSA
P-256 of a plausible size; `401 bad_signature`), then the signature over timestamp ‖ body, verified with
`SENDGRID_WEBHOOK_PUBLIC_KEY` (imported once per isolate). Body ≤ 1 MB, ≤ 1000 events. Only events whose `category`
is one of the issuer's (`hana-id-code`, `hana-id-link_notice`) count: `bounce` (not `blocked`) and `spamreport` become
`email_suppressions` rows keyed by the exact normalized address (a bounce on `x+tag@` suppresses only that address); a
bounce lapses after 30 days, a complaint stays until `admin/unsuppress`. The suppressions, the `email_daily` counts per
(app, metric) and the events' dedupe keys (`email_webhook_events`, migration 0005: the SHA-256 of `sg_event_id`, or of the
event's fields without one) are one D1 batch, so a delivery applies whole or not at all and a redelivered event adds
nothing (D446 as amended). A D1 failure answers `500` with nothing written and SendGrid retries for up to 24 h. `200 {stored}`. More than 5 complaints in 24 h
logs `email_complaint_rate` (error). `404` when no key is configured.

### Limits (D198; provisional, D123 Q22; the review defaults to confirm)

The numbers are production's. **Dev envs** (`local*`, `sandbox*`: `isDevEnv` on `ENV_NAME`, D340) raise the rows
marked "dev:"; every other row is the same in every env. The issuer picks the set once per request (`limitsFor`) and
sends the mailbox object its set with each call; counters are keyed by window name and start, never by max, so a
mailbox over production's numbers but under the dev ones passes at once on a dev env. A wrong-code lock is keyed by the
max that set it, so production's lock doesn't hold under the dev set. A ticketed start's own code allowance (a device that
signed in before: production 3 a day per address, 9 per mailbox) is 100 and 300 on a dev env; once it is used up the
start counts as a plain one and meets the code limits like any requester (D345).

All exact, on the issuer's `RateLimiter` objects (named `<env>:<subject>`). A mailbox is the normalized address
without its `+tag` (`normalizeEmail().mailbox`), keyed by HMAC under K_rl; a requester inside it is a hash of the IP
subject. Every mailbox decision is one atomic call (D198). Every mailbox-level refusal answers `retry-after: 900`.

| Subject | Limit | Refusal |
|---|---|---|
| Mailbox × requester: code mails | 3 per 15 min, 10 per day (resends included); dev: 20 per 15 min, 100 per day; sandbox-dev: 5 per 15 min, 15 per day (D793) | 429 |
| Mailbox: code mails | 10 per 15 min, 30 per day (dev: 30 per 15 min, 200 per day); then 5 a day for requesters new to it that day | 429 |
| Device ticket | 3 code mails a UTC day **per exact address** (all its tickets together) for the challenges they started, outside the two rows above, the live cap and the challenge cap; ≤ 5 live tickets per address (a 6th revokes the oldest); ≤ 10 ticket challenges per exact address a day; per mailbox (all its `+tag`s) ≤ 9 ticket mails and ≤ 30 owner challenges (grants included) a day, which never block the untagged address or a grant (they count toward them); past these the proof counts as nothing | 429 |
| Unlock grant | one start within 24 h of the unlock, for the exact address it was mailed to, once its page's button was pressed (D866); its challenge's mails free (≤ 2 resends); its checks in the ticket slot then a grant slot of 2 outside the ceiling | – |
| Mailbox: live challenges | 5 at once; dev: 20 | 429 |
| Mailbox × requester: wrong codes | 10 per hour → that requester locked out of the mailbox for 1 h; dev: 30 per hour | 429 (start, resend, verify) |
| Mailbox: failed code checks | hard ceiling 25 per UTC day, from everyone: any requester for the first 18 (the backstop), then an owner slot of 4 (requesters that started a challenge before the trip and have no failure, one each) and a ticket slot of 3 (ticketed challenges); dev: ceiling 100 = backstop 80 + owner slot 17 + ticket slot 3 | 429 until the UTC day ends; `mailbox_guess_limit` logged |
| Mailbox: challenges created | 35 per UTC day, every kind; dev: 250 | 429 |
| Mailbox: staff unlocks, unsuppressions, ticket revocations | 1 a day and 3 in 30 days each | `429 staff_cap` |
| Challenge | 10 min from creation; 5 wrong codes; ≤ 2 resends ≥ 30 s apart | 410 / 429 |
| IP (IPv4 address, IPv6 /64): `start` | 10 per 10 min, 50 per day; dev: 30 per 10 min, 300 per day; sandbox-dev (`tighterLimits`, D793): 10 per 10 min, 30 per day | 429 |
| IP prefix (IPv4 /24, IPv6 /56, IPv6 /48): `start` | 1000 per day each; sandbox-dev 100 (`tighterLimits`, D793); skipped with a valid ticket or grant | 429 |
| IP: `google-seen` (D1230) | 30 a minute, every env (`ip:seen:1m`) | 429 |
| All IPs together: `google-seen` | 600 a minute, every env (`seen:1m`) | the same `202`; Google isn't asked (a sign-in goes on, an unknown Google account can't be added to a wallet meanwhile) |
| IP: `verify` / `resend` / `google-match` (its prepared challenges too) / `google-record` / webhook | 30 / 10 / 120 / 120 / 120 per 10 min; dev: `verify` 90, `resend` 30; sandbox-dev `resend` 10 (D793) | 429 |
| IP: the support pages' presses, `unlock` and `confirm` together (D866) | 10 per 10 min, every env (`ip:link:10m`) | 429 |
| Token: one support link's presses (D866) | 10 an hour, from any IP (`link:1h`) | 429 |
| No usable `cf-connecting-ip` (IP-limited routes) | refused | `400 missing_client_ip`, logged |
| Recipient domain (registrable, Public Suffix List): code mails | 100 + 2 × its distinct verified mailboxes a day over the trailing 7 days (only challenges that took a domain place), at most 2,000, per day; a verified challenge's places given back; except the listed consumer providers (`src/domain.ts`); each requester prefix (IPv4 /24, IPv6 /56, /48) ≤ 20% of the day's cap; ticketed and unlock-grant challenges not counted | 429; `email_domain_cap` logged when a day fills |
| App: `start` | plan `per_minute` per minute; plan `per_day` per day; owner starts not counted | 429 |
| Env: user mail | `emailIssuer.dailySendBudget` per day (required outside `local*`; 1000 in `local*`; sandbox-dev 333, sized to 30% of a shared SendGrid Essentials 50K month, D793): a staff pool (1%, at least 5: unlock and unsuppress mails) and the general pool (the rest), in which an app's share is 2% of its plan's `per_day` (at least 10, at most the pool; 10% of the budget without a plan value; on testnet `emailIssuer.appShares` can name an app's share instead, at most the pool, D793) and the last 20% only for apps under half their share; beside them the owner pool, 30% of the budget (all mail ≤ 1.3 × the budget), for a ticket's or grant's mail: a fresh ticket (< 7 days) only below half of it and within 20% of it per app; aged tickets and grants without a per-app cap; owner mail it refuses falls back to the app's general share | `start`, `resend` 429; logs `email_budget` (50%, 80% of the general pool and of each app's share), `email_owner_pool` (50%, 80% of the owner pool), `send_budget_exhausted` (error; `code` `global`, `app`, `reserve`, `owner`, `staff` or `unconfigured`) |
| Staff | 20 actions per hour per staff member, all staff routes together | 429 |

The guess bound: ≤ 25 failed checks a day per mailbox plus ≤ 2 per unlock (≤ 3 unlocks in 30 days): 365 × 25 + 37 × 2 =
≈ 9,199 a year (≈ 9,273 in the worst case), ≈ 0.92% a year against a 6-digit code (D198). On a dev env (ceiling 100,
D340): 365 × 100 + 37 × 2 ≈ 36,574 a year, ≈ 3.7% (testnet: no real funds).

### `ConsoleIssuerRpc` (entrypoint, no route; the console Worker only; batch 9, D447)

`clientProof({requestId, actorId, orgId, scopeId, actionNonce})` → `{ok, token, client}` or `{ok: false, code: 'email_not_enabled' | 'stale_action_nonce' | 'unknown_scope' | 'rate_limited' | 'unavailable' | 'bad_request'}`: the staff route's checks, audited as `partner-console` (20 per scope and UTC day). `deliverability({requestId, appId, days})` → `{ok, days: [{day, sent, bounced, complained, refused}]}` for that one app.
`DirectoryRpc.issuerStats({requestId, accessJwt, days})`: the staff check, then issuance per day, app and purpose and the `email_daily` counters (counts only: no audit row, not counted against the read limit).

### Durable Objects, D1 and bindings

| Object | Holds |
|---|---|
| `Challenge` (binding `EMAIL_CHALLENGE`), one per `c:` + b64url(sha256(public half of the challengeId)) | `{appId, appName, scopeId, purpose, nonce \| autoLink: {googleSub, sessionHash}, silent, emailEnc (AES-256-GCM under a key from the id's secret half; '' when silent), mailboxKey, domainKey, owner (the ticket's id or the grant used, or null), budgetShare, domainRes (the domain places its mails took), codeMac = HMAC(K_code, challengeId ‖ code), attempts, createdAtMs, expiresAtMs, lastSentAtMs, resends}`; deleted at the correct code or by an alarm at expiry. Link tickets: one object per `t:` + b64url(sha256(ticket)), `{appId, scopeId, sub, googleSubs, expiresAtMs}`, deleted at first use. Unsuppress confirmations: one per `u:` + b64url(sha256(token)), `{action, emailKey, expiresAtMs}`, deleted at first use |
| `RateLimiter`, one per subject (`mbx:<mailbox key>`, `dom:<domain key>`, `ip:<subject or prefix>`, `app:<id>`, `global`, `staff:<sha256 hex>`, `staff-dir:<sha256 hex of the staff email>`: DirectoryRpc's read limit, C8b, D951) | fixed-window counts (a `staff-dir:` object: the read limit's sliding window as one list of `[at, rows]`, the UTC day's count, who it counts for, and the day's alert: claimed, tried from the object's alarm until sent or given up after 30 tries, D951); in a mailbox's object also the live challenges' expiry times, the requesters' locks, the unlock grant (sha256 of its token, 24 h), per-ticket send counts, ticket revocations (per address key, 30 days) and 30 days of staff actions; in a domain's, the per-prefix shares (hashed prefixes) and 8 days of verified-login counts; in `global`, the owner pool and per-app use; in `global` the per-app budget use; an alarm drops what ended |
| `Outbox` (binding `OUTBOX`, `local*` envs only) | the outbox stub's last 200 messages, read by tests through the binding; no route |

Issuer D1 (`apps/email-issuer/migrations/0001_init.sql`, `0002_user_emails.sql`, `0003_directory_audit.sql`, `0007_one_wallet.sql`): `email_issuance(jti, app_id, purpose, kid, iat)` (24 months,
D90; the pruning job is a batch C13 follow-up), `email_hints(scope_id, email_sub, google_sub, hosted, updated_at_ms)`
(kept with no end date; nothing deletes them, not even when a scope has no app left: D122, D1227; a
hosted one always counts, a non-hosted one for 180 days after its last login, D199; read by `verify` only while the
wallet check is not on, and written until every env has it on, D1230), `google_addresses(google_sub, email_sub, hosted,
seen_ms)` and `wallet_marks(scope_id, sign_in, mark_id, how, at_ms, token_end_ms, has_wallet, no_address, blocked_ms)`
(0007, D1230: every address Google confirmed for an account, as the email `sub`, never replaced by another address and
with no end date; `hosted` is the latest sighting's word, an older one landing late changes nothing; 0007 fills it from
`email_hints`, hosted if any of a pair's rows is), `email_suppressions(email_key = HMAC(K_sup, exact normalized address), reason
bounce|complaint, at_ms)` (K_sup derived from K_sub), `email_admin_audit(id, at_ms, staff, action
client_proof|unlock|unsuppress|revoke_tickets|user_search|user_view|support_lookup, ticket (1–64; null only on a
user_search), scope_id?, action_nonce?, jti?, subject?, detail? JSON)` (rebuilt by 0003 with every row kept; indexes
`(staff, id)`, `at_ms`); the user directory
(0002, D269): `user_emails(provider email|google, sub, email, email_verified, hosted?, first_seen_ms, last_seen_ms)`,
key (provider, sub), indexes on `email` and `last_seen_ms`, and `user_email_apps(provider, sub, app_id, scope_id,
first_seen_ms, last_seen_ms)`, key (provider, sub, app_id), index (app_id, last_seen_ms); written by `src/directory.ts`
after the answer (`waitUntil`): email rows by `verify`, Google rows by google-match and google-record (D270); upserts
in which the write with the newest `last_seen_ms` sets `email`, `email_verified`, `hosted` (and an app row's
`scope_id`), `first_seen_ms` is the MIN and `last_seen_ms` the MAX, so a late write never restores older values; read
by Hana staff with `admin user:list` / `user:find`, `admin one-wallet:pairs` (counts only) and, through `DirectoryRpc` below, the admin console's Users screen
(no route serves it). The
verified address is stored readably there and only there: no log line, other table or Durable Object holds it
(a live challenge's copy is encrypted, D197). SendGrid also keeps addresses: its suppression lists keep an address until it
is removed there, whatever the activity retention below. The issuer has no binding to the API's D1 (D434): its one
service binding, `API`, is the API Worker's `IssuerRpc` entrypoint.

Vars (from `emailIssuer`, `scripts/gen-wrangler.ts`): `ENV_NAME`, `NEAR_RPC`, `NEAR_RPC_FALLBACK`, `SIGNER_ACCOUNT`,
`EMAIL_ISS`, `EMAIL_PUBLIC_KEYS`, `EMAIL_ACTIVE_KID`, `EMAIL_SIGNER_KIND`, `EMAIL_SENDER`, `MAIL_FROM`, `AUTH_ORIGIN`,
`VAULT_ORIGIN`, `DAILY_SEND_BUDGET`, `LONG_SESSIONS` (`"on"` only from the manifest's `longSessions.enabled`, D1008), testnet only `EMAIL_APP_SHARES` and `EMAIL_TIGHTER_LIMITS` (D793: `emailIssuer.appShares`, read only when
`NEAR_NETWORK` is `testnet`; `emailIssuer.tighterLimits`, which only ever lowers the env's own limits; either one
malformed, or the shares off testnet, is ignored with one `config_ignored` warning per isolate naming the var, never
its value), `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `ACCESS_STAFF_EMAILS`,
`SENDGRID_WEBHOOK_PUBLIC_KEY`; with a dashboard (`admin` block, C8b) `ADMIN_ACCESS_TEAM_DOMAIN`, `ADMIN_ACCESS_AUD`,
`ADMIN_STAFF_EMAILS` (the admin console's Access application, for DirectoryRpc's own check). Secrets: `ISSUER_SIGNING_KEY`, `EMAIL_SUB_KEY`, `EMAIL_CODE_KEY`, `EMAIL_RL_KEY`,
`SENDGRID_API_KEY`, and `IDENTITY_SEAL_KEY` (optional, D438: the API's value; without it no answer carries `sealedEmail`)
(`docs/security.md` "Key and secret inventory"). Placement `aws:ap-east-1`; no invocation logs.

SendGrid keeps each message's recipient and events in its Email Activity (3 days on the plans without the paid Email
Activity History add-on, per SendGrid's docs when written; check at setup); Hana can't shorten that, and doesn't buy
the add-on.

### Logs

`{"level", "ts", "service": "email-issuer", "event", …}` with typed fields only (`src/log.ts`): `requestId`,
`endpoint`, `outcome` (`ok`, `rejected`, `error`, `suppressed`), `status`, `code`, `appId`, `scopeId`, `purpose`,
`jti`, `kid`, `decision`, `limit` (its name, never its key), `subject` (12 characters of a mailbox key, an HMAC),
`providerStatus`, `count`, and on some `request` lines the step times below. Events: `request`, `token_minted` (jti, purpose, app, scope, kid), `code_mail`
(`ok`; `suppressed`; `error` with the provider's reason and status), `link_notice`, `limit` (`mailbox:locked` /
`mailbox:live` / `mailbox:codes` / `domain`, or the window's name), `email_budget` (warn: `code` `global_50`,
`global_80`, `app_50`, `app_80`), `send_budget_exhausted` (error: `code` `global`, `app` or `reserve`),
`email_owner_pool` (warn: `code` `owner_50` / `owner_80`), `email_complaint_rate` (error: `count` complaints in 24 h), `email_domain_cap` (warn: `subject` = 12 characters of
the domain key, the mail that filled the domain's day), `staff_mail` (`code` `unlock` / `confirm`, or the provider's
reason), `device_tickets_revoked` (warn, staff), `missing_client_ip` (warn), `mailbox_unlocked` (warn,
staff), `suppression_removed` (warn, staff), `mailbox_guess_limit` (error: `code` `backstop` or `ceiling`, `subject` =
12 characters of the mailbox key; staff see targeted mailboxes), `google_revoke` (warn), `directory_write_failed`
(warn: `appId`, `scopeId`; a user directory write failed, the login went on, D269). Never an address, a code, a
`sub`, a token, a device or link ticket, an unlock or confirmation token, an access token, a key or a body: `test/privacy.test.ts` greps every line of
every flow for them.

**Step times.** The `request` line of `google-match`, `google-record`, `verify`, `wallet-check` and `google-seen` also
carries these, whatever the answer (`src/timing.ts`; no response carries them). `src/log.ts` writes only the step names below, whole milliseconds
and true or false, and drops anything else (`test/step-times.test.ts`):

| Field | Meaning |
|---|---|
| `latencyMs` | ms from the request reaching the Worker's code to the line |
| `phases` | ms per finished step, below; absent when none finished |
| `firstInInstance` | true for the first of these requests a Worker instance serves, so it usually holds no cached reads or keys yet. Preflights and other routes don't count (a `start` before it may have cached `get_scope`). Absent when the router refused the request (`403 origin_not_allowed`, …) |
| `scopeCached` | true when every `get_scope` of the request came from the instance's 60 s cache; absent when none was needed |
| `rpcFailover` | true when a NEAR provider gave no answer and the next one was asked (not said for Passport Home's removal code, which asks two providers on purpose) |

| Phase | `google-match` | `google-record` | `verify` | What it waits for |
|---|---|---|---|---|
| `limit` | yes | yes | yes | the per-IP limiter object |
| `app` | yes | yes | yes | the app lookup through the API (`IssuerRpc`); not for a Passport Home code |
| `scope` | yes | yes | Passport Home codes | `get_scope`; about 0 when cached |
| `config` | yes | yes | links, Passport Home codes | `get_config`: the shared Google clients (cached 60 s), and a fresh read for a link, beside the reads that judge it. The first read starts once the app has passed, beside `scope`, and is waited for only when the app needs a shared client |
| `keys` | yes | yes | | the ID token check: Google's public keys; about 0 when the instance holds them. Otherwise their fetch starts beside `scope`, and this is what is left of it (D1246) |
| `tokeninfo`, `userinfo` | yes | yes | | Google's two calls, side by side |
| `hint` | yes | while the wallet check is on | sign-in codes | the issuer's D1: the address's write, or (`verify`) the read of the Google accounts |
| `identities` | yes | | with a Google record, or a link | NEAR: two `get_identity` and two `get_account` side by side, so the slowest of the four. `verify` reads the address once and every Google account found, all side by side (at most 10, and 4 while the wallet check is not on). For Passport Home's removal code, `get_account` on two providers |
| `sign` | when a token is minted | | when a token is minted | the issuance row's D1 write and the signing |

`wallet-check` has `marks` (its database transactions), `address` (waiting for a late address, its looks included) and `identities` (the
other sign-ins on both providers). Its line also says which kind of check it was, true or false (D1246): `complete` (the API's word that every wallet of the scope
has a mark) and `google` (a Google sign-in is among those checked, so its address is needed). A trial's line says `decision: "trial"`, and `code: "unavailable"` when there would have been no answer: its
`identities` is how long `on` would have waited for NEAR. `google-seen` answers before its work, so its times (`tokeninfo`, `config`, `app`,
`userinfo`, `hint`) are on its `google_seen` line.

A step made more than once is summed. A step that failed is timed up to its failure; one still on its way when the
answer left is not in the line. The phases don't add up to `latencyMs`: some overlap, and some waits have no name
(`docs/operations.md` "The email issuer's step times").
