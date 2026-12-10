### D943. The platform API's per-IP flood limit runs inside the Worker for now (a Workers Rate Limiting binding, 100 requests per 10 s per IP, before anything else); the Cloudflare zone rule comes with a company domain, before mainnet
- Date 2026-12-01 · Status: **built** (branch `feat/platform-ip-limit`, from `next`, not merged, not deployed;
  **deployed to sandbox-dev 2026-12-02, D950**; the `cf-connecting-ip` live check still owed); the
  decision to do the zone rule's job inside the Worker now is **the Tech Lead's, 2026-12-01**; the points under "To
  confirm" are **to confirm (the Tech Lead)** · Relates to D927 (F5, the zone rule as a gate; N5, shared egress), D95
  (the Rate Limiting bindings), D935 and D938 (the limits after it, unchanged) · Built: `apps/api/src/platform/ip-limit.ts`
  (new), `platform/request.ts` (check 0, `floodBrake`), `src/env.ts`, `scripts/gen-wrangler.ts`; tests
  `apps/api/test/platform-ip-limit.test.ts` (new), `platform-guide.test.ts`, `scripts/test/gen-wrangler.test.ts`;
  the e2e local stack's API env (`apps/e2e/src/server/api.ts`) binds both to its always-allowing stand-in, as it does
  every other Rate Limiting binding (without them its platform lane would answer 503)
- **Why.** D927 made a Cloudflare rate-limiting rule on the API's zone a gate before the platform switch is on for any
  organisation: `starts_with(http.request.uri.path, "/v1/platform")`, by IP, 100 requests per 10 seconds, Block, 10 s.
  It can't be made today: the test environment's API is served on Cloudflare's shared `workers.dev` hostname, which has
  no zone and so no WAF rules. **Decision (the Tech Lead):** do the same job inside the Worker with a Workers Rate
  Limiting binding now; add the zone rule when the API moves to a domain the company owns (with the move to the
  company accounts), and before mainnet.
- **What it does.**
  1. **Check 0, first of all.** Every request whose path starts with `/v1/platform` (the router's `isPlatformPath`,
     the zone rule's `starts_with`) is counted on the binding `PLATFORM_IP_LIMIT` (namespace `95007`, `limit: 100,
     period: 10`), key `<env>:platform-ip:<subject>`, the subject as the platform's own per-IP failure window derives it
     (`platformIpSubject`: `ipSubject`'s IPv4 address, and an IPv6 address by its /48 rather than `ipSubject`'s /64,
     D927 F5's reason: a /64 per subject let one /48 holder spread 65 536 windows). It runs before the body is read,
     before any D1 read (the announced keys' list included), before any Durable Object (the failure window's, the
     nonce's, the key's, the buckets') and before any signature work: a flood costs one Worker invocation and one
     binding call a request.
  2. **The numbers.** Workers Rate Limiting bindings allow a period of 10 or 60 s only (checked in the installed
     wrangler 4.151.1's `config-schema.json`: `"enum": [10, 60]`, "The time period in seconds (10 for ten seconds, 60
     for one minute)"; miniflare's binding refuses any other `unsupported period`; Cloudflare's page: "Must be either
     `10` or `60`"). So the zone rule's numbers map one to one: `limit: 100, period: 10`.
  3. **Its refusal.** `429 rate_limited`, `limit: "platform:ip:requests"`, `retryAfterS: 10`, `retry-after: 10`, the
     platform's error shape and `x-request-id`. Decided from the address and the path alone, so it is the same bytes for
     a known or unknown key id, a valid or invalid signature, a route or none: no oracle, and the identical 401 of
     everything after it is unchanged. The name is its own, not check 1's `platform:ip` (failed requests), so a network
     and our logs tell "too many requests" from "too many failures".
  4. **With check 1, both kept.** The brake counts every request; check 1's window (30 a minute) only requests not
     admitted, given back on admission. They answer different floods: the brake a volume flood of anything; check 1 a
     flood of failures, with its per-key overflow and the self-revoke's pre-check behind it (D927 N1).
  5. **Fail closed.** A binding missing, or its call throwing: `503 rate_limiter_unavailable` (the platform's existing
     shape), logged `flood_brake_failed` at error level, **except on the self-revoke's path**, which still asks its
     allowance (point 6), so 20 per 10 s stays its bound, and only if that binding fails too goes on to check 1 (after
     the first review).
     The precedent: the vault's bindings fail closed (`vaultLimits`, `vaultIpLimit`, `shareLimit` in
     `vault/endpoints.ts` answer `503 rate_limiter_unavailable`, "never lets through"), and so does every platform
     limiter, except that the self-revoke goes ahead when one errors (`security.md`: "A valid one goes ahead if a
     limiter errors … Every other request fails closed"), since a stop can only stop the key. The exception keeps that
     rule; the self-revoke is still bounded by checks 1 to 8 (its Durable Object windows), so a broken binding opens no
     unbounded path. Every env's config (`local*` and the tests' `wrangler.vitest.jsonc` included) has the binding, so
     no test skips it.
  6. **The self-revoke's own allowance.** A flood from the network's address (a neighbour on shared egress, or the
     network's own runaway loop of ordinary calls) would otherwise refuse its `POST /v1/platform/credential/revoke`
     for as long as it lasts. Exempting the route outright would leave the brake open for anything sent to that path.
     So, once the brake refuses a request on that path (known from the method and path alone, before anything else),
     it asks a second binding, `PLATFORM_REVOKE_IP_LIMIT` (namespace `95008`, 20 per 10 s, key
     `<env>:platform-revoke-ip:<subject>`), keyed by the address only, never by the key id (a key id in the key would
     let random ids open new windows). At most 120 requests per 10 s per address and location reach check 1. Someone on
     the same address sending revokes can use up the 20 too: the same residual as D927's (someone sharing the key's IP
     subject), and the portal's stop is untouched.
  7. **Malformed addresses (after the first review).** Every `other:*` subject (a missing or malformed
     `cf-connecting-ip`) is counted in **one** shared `other` window (`brakeSubject`), so a distinct garbage value
     can't open a fresh window each time. Check 1's failure window is **left as it was** (`other:<value>`, the value cut
     to 64 characters): sharing one failure window there would let anyone with a malformed address lock out every
     other such caller's listed keys for a minute, and the brake now bounds the volume in front of it. Cloudflare sets
     `cf-connecting-ip` itself; a live check that a caller can't choose it is **owed** before the switch is on
     (`operations.md` "Platform API": from a Worker on another account, `x-real-ip: 198.51.100.7` and a garbage value
     sent, the address the API sees confirmed as Cloudflare's).
  8. **Gate, in two stages.** (a) On an environment served from `workers.dev`, this brake must be **deployed** before
     the platform switch is on for any organisation. (b) The zone-level rule (same expression and numbers) is added when
     the API is on a domain the company owns, and is **required before mainnet**: it stops a flood before the Worker
     runs at all; the brake stays behind it. **Deploy: the API only, no migration** (`gen` writes both bindings).
- **What it gives and doesn't (Cloudflare's text, developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/,
  read 2026-12-01; the installed packages carry no wording beyond the types).** "The Rate Limiting API provides an
  approximate limit. Counts are eventually consistent: each check uses a local count, and updates reach other running
  instances in the background. Requests can exceed your configured limit before those updates arrive." Limits "are local
  to the Cloudflare location that your Worker runs in. Requests served in another Cloudflare location count toward a
  separate limit, even with the same namespace and key. These counts do not combine into one worldwide limit." A
  **flood brake, not an exact quota**: a burst can briefly pass more than 100, a flood spread over locations gets 100
  per 10 s in each, and each refused request still costs an invocation and a warn-level log line (the zone rule's
  blocks cost neither). The exact quotas remain the per-key windows and buckets after it (D935, D938). Cloudflare
  also advises against IP keys, since addresses "can be shared by many users in many valid cases": the shared-egress
  residual.
- **Shared egress, more strongly now.** Every Cloudflare Worker reaches us from `2a06:98c0:3600::103`, so every
  network backend on Workers (or behind any shared NAT) shares one subject's 100 per 10 s with every other tenant there,
  and can be refused for 10 s at a time by any of them, its self-revokes too once their 20 are used. The advice is
  unchanged and now in the guide's limits table and section 11: a dedicated egress IP.
- **Tests** (`platform-ip-limit.test.ts`, 16 after the first review: also one shared `other` window for a missing
  header and four garbage values, and, with the brake binding missing or throwing on the self-revoke's path, its
  allowance still asked: full gives the same 429 with nothing touched, room lets the stop through; the real-binding
  tests never check a run that crossed a 10 s window, and retry with a fresh address until 45 s, then fail saying
  so, inside a 60 s timeout. Originally 13): the binding in the tests' config with 100 / 10 / 20; the real binding
  filled to 100 for an address, the next request `429 platform:ip:requests` with `retry-after: 10`, another address
  unaffected; a refusal with `DB` and `RATE_LIMITER` replaced by objects that throw on any touch: nothing touched, a
  POST's body never read, no `platform_calls` row, the key's minute and the IP's failure window still empty, and the
  same signed request (its nonce) admitted afterwards; the same bytes for a valid signature, a bad one, an unknown key
  id, no `Journear-*` headers and an unknown route; under the limit the answers as before and the key the env and the
  subject (IPv6 by /48, two addresses of one /48 one key); through the real router a route outside `/v1/platform`
  never asks the binding; the binding missing and throwing: 503 with nothing touched, the self-revoke's path going on
  (a forged one 401, a valid one stops the key); the self-revoke's allowance asked only on its path, keyed by the
  subject, the stop going through while the brake refuses, both full the same 429 with nothing touched; the real
  bindings: 100 requests then 20 revokes pass the brake, the 21st doesn't. Mutation check: with the brake skipped, 12
  of the 13 fail. `platform-guide.test.ts`: the reference client waits out a `429 platform:ip:requests`'s 10 s (fake
  timers: not sent again at 9.999 s, sent at 10 s with a new nonce, then 200), and with one attempt returns it as is;
  the guide's row, its limit name and the numbers pinned. `gen-wrangler.test.ts`: both bindings in every env's config
  and the tests', distinct namespaces. The platform's other test files pass unchanged (256 tests).
- **To confirm (the Tech Lead):**
  1. The numbers: 100 requests per 10 s per IP subject (the zone rule's, IPv6 by /48 as the platform's failure window),
     `retry-after: 10`; the self-revoke's 20 more per 10 s.
  2. Fail closed: a missing or failing binding refuses every platform request with `503 rate_limiter_unavailable`,
     except the self-revoke's path, which still asks its own allowance and, only if that fails too, goes on to the
     checks after it (the existing rule for the stop).
  3. The self-revoke: included in the brake, with its own allowance of 20 per 10 s per address past it (not exempt).
  4. The limit name `platform:ip:requests` (apart from check 1's `platform:ip`).
  5. Later, if IPv6 /48 sharing proves a problem (residual (e)): two levels, 100 per 10 s per /64 plus a larger cap
     per /48 (such as 1 000 per 10 s), instead of 100 per /48. Not built.
- **Residual risks.** (a) Approximate and per location (above): a distributed flood gets 100 per 10 s per location
  per address, and each of its requests still runs the Worker and writes a log line; the Workers' request and log
  allowances on the free plan (D417) are the real ceiling until the zone rule stops floods at the edge. (b) Shared
  egress: one tenant can refuse every other tenant of its address for 10 s at a time; the network's remedy is a
  dedicated egress IP, ours the portals' stops. (c) A missing `PLATFORM_REVOKE_IP_LIMIT` binding with a working
  `PLATFORM_IP_LIMIT` lets the self-revoke's path through the brake unbounded (to check 1, which still bounds it):
  only a broken deploy could do that, and `gen` writes both. (d) Until the API is deployed with this branch, the gate
  isn't met: the platform switch stays off for every organisation. (e) **IPv6 /48 neighbours** (after the first
  review): cloud hosts hand out /56 or /64 blocks from /48s shared between customers, so a stranger in the same /48
  can use up a network's 100 per 10 s and its 20 revokes; unlike check 1, the brake has no per-key overflow. The
  guide says so: call from a dedicated IPv4 address, or from IPv6 only when holding the whole /48 (an "own" /64 is not
  enough); "To confirm" 5 is the later option. (f) **Logs:** every refused request writes a warn-level `platform` line,
  so a flood spread over many addresses or locations can use up the free plan's daily log allowance and bury other
  events; left as it is for now. (g) Owed: the live check that `cf-connecting-ip` can't be chosen by the caller
  (point 7).
- **Docs:** `operations.md` ("Platform API": the gate in two stages, what the brake gives, shared egress, the
  `flood_brake_failed` line, the post-deploy check; the `gen` bindings list), `security.md` ("Platform API"), `api.md`
  ("Platform API": check 0, the flood brake and the gate; the bindings table), `architecture.md` (the Platform API
  and Rate Limiting rows), `partner-platform-spec.md` ("Where it stands" and the gates row), `platform-guide.md`
  (sections 8, 11 and 13).
- Address impact: **none.** A request limit only; nothing touches the contract, a key, a path or an address derivation.

