### D78. The vault endpoints cache the app per isolate for 30 s; the share limit runs alongside the gate's
- Date 2026-10-29 · Status: the app cache in force (`apps/api/src/app-cache.ts`, `apps/api/src/vault/endpoints.ts`
  `vaultApp`); the share limit alongside the gate's, with its refund, superseded by D95 · Source: `docs/context.md`
  "Login timings with stage breakdown" (unlock gate 0.24 s)
- Decision: `/v1/vault/*` reads the app (`getAppByKey`, two D1 queries) from an in-isolate cache whose entries live
  30 s from the D1 read (at most 256 apps; unknown keys and failed reads never cached). Nothing in the Worker writes
  `apps`, so the bound is the TTL: a suspension, a removed or changed publishable key, a removed origin, a scope
  conflict or a plan change reaches the vault endpoints within 30 s per isolate. The relay endpoints, `GET /v1/app`
  and the vault page still read D1 every time, so a suspension stops logins (gas) and new vault loads at once. Rate
  limits keep their order and counts: the IP window, then the app window only once the IP window accepted (so a
  request the IP refuses never holds any of the app's shared quota); the share window (`share:<id>`, 10/min) is asked
  alongside them and refunded when the IP or app window refuses, so it counts exactly as before.
- Why: a reload's unlock paid the D1 reads and three limiter round trips one after another; a warm unlock now pays two
  limiter round trips. Suspension and key removal are operator actions where 30 s is acceptable; nothing on the vault
  endpoints spends gas.
- Rejected: asking the IP and app windows in parallel with a refund (a client the IP window refuses would hold app
  quota while its requests are in flight, so one client with many requests open could lock out every user); caching
  for the relay endpoints (a suspension must stop spending at once); an invalidation signal (no Worker code changes
  apps today; revisit with batch C's console).
- **2026-12-09: the unlock's and the vault page's reads side by side; the limits stay one after another** (cut 12 of
  the "tighten every second" design, D979's dated line of this day; branch `perf/signin-api-cuts`, not merged, not
  deployed). The design asked for three things; one is not built.
  - **Not built: the three limits side by side (the design's U1).** Its premise was three waits in a row. Two of the
    three are Rate Limiting bindings that answer from a local count with no network hop (D95), so the only wait is
    the app's quota object, and there is nothing to overlap it with. Asking the app's object beside the IP limit is
    the shape this decision already rejected (a client the IP limit refuses would count against the app's shared
    quota, so one client with many requests open could lock out every user): "stricter" for the attacker is weaker
    for everyone else, and the saving would be about 0 ms. The order IP, app, share is unchanged
    (`test/vault.test.ts` "the app window is asked only once the IP window accepted").
  - **Not built, decided by the Tech Lead 2026-12-09: the share's rows read beside the app's quota.** It would take
    the quota's round trip (about 20 to 40 ms warm, more when the object is cold) off every unlock. The cost: a
    request the app's quota or the share's limit refuses would reach D1 (two reads), which it never does today; the
    per-IP limit (60 a minute) would still bound it. Asked "Are you fine with 'no' on both refused trade-offs?" (this
    one, and `get_identity` beside the lookup's budgets, D982's dated line of this day), the Tech Lead answered:
    "also no on the two refused API trade-offs." Don't re-propose it.
  - **Built: the share row beside the settings row** (`shareAction`, for unlock, a wake and touch; revoke and
    revoke-all read no settings, as before). The settings statement takes only the app's id, which the gate has. Both
    start after the IP limit, the app's quota and the share's limit accepted the request. Judged in the old order:
    404 `unknown_share`, then a share made for an origin since removed (revoked, 410), then the settings (`persistence
    = 'none'` revokes, the session-length cap), then the signature and the counter; a settings read that fails is 503
    `config_unavailable` only where it was read before (a share that exists, for an allowed origin). The re-read after
    a refused counter update is unchanged (fresh). **A call the old code skipped: the settings read (one D1 statement)
    for a request answered 404 `unknown_share` or 410 for a removed origin**, which passed all three limits first. It
    is settled and under `waitUntil`, so it is never cut off or left unhandled. Expected saving: one D1 round trip on
    every unlock and touch, about 20 to 50 ms where the database's primary is near the Worker and more where it is
    not (unmeasured; the new `shareRow` and `settingsRow` parts against the `share` lap will say).
  - **Built: the vault page's reads** (`vault/page.ts`). Before: the app's row, its origins, its settings, and (dev
    envs, test apps) the mainnet-demo switch, one after another. Now: the row alone first (`appRowByKey`), then, for
    an app that isn't suspended, the origins (`appWithOrigins`), the settings and the switch side by side; each takes
    only the row's id. Still D1 on every page load, never the endpoints' cache. An unknown key reads the row alone and
    a suspended app the row and its origins, exactly as before, so no refused page load reads more than it did; every
    answer (403s, 503 `config_unavailable` when any read fails, the 20-origin cap) is as before. One call the old
    code skipped, in dev envs and for test apps only: the switch is read for an app that has no settings row (answered
    403 as before; an app without that row is a broken record, not something a caller can make). `getAppByKey` is
    those two functions in turn and every other caller is unchanged. Not one query, as the design put it: the row and
    its origins are two tables with different filters, and one statement would change the gate's read for every
    endpoint. Expected saving: two D1 round trips off the page load (one in production envs' terms: origins and
    settings overlap; the switch is dev only), about 40 to 100 ms, on every vault page load, cold or warm.
  - **Found, not built (out of this brief's scope): `getAppByKey`'s two statements could be one D1 batch**, saving
    about one round trip on every gated request, `/v1/login`'s `app` lap included. It changes the gate every endpoint
    shares, so it deserves its own change and review.
  - Tests: `test/vault.test.ts` "share actions: the share row and the settings row are read side by side…" and
    `test/vault-page.test.ts` "the vault page reads the app's origins and settings side by side…" (`{ retry: 0 }`:
    the overlap proven by holding one statement until the other was sent; every refusal with its code; what a refused
    request reads; failing reads with nothing unhandled). After PR 276's security review (same day): the settings
    read is started inside an async call, so a statement that throws as it is made is a failed read like any other
    (never a 500, never ahead of the share's 404), with a test. Address impact: **none.**


Superseded by: `docs/api.md` "Rate limits": Rate Limiting bindings `VAULT_IP_LIMIT` and `VAULT_SHARE_LIMIT`, per location and approximate, asked in turn with no refund; the app quota stays on the object (D95) (was: Vault per-IP and per-share limits on `RateLimiter` objects, the share hit sent alongside the IP one and refunded (D78))
