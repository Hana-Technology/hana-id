### D436. The mainnet demo values with CoinGecko's live prices, in a band ending at the fixed table
- Date 2026-11-09 · Status: **asked for by the user 2026-11-09**; the mechanics below confirmed by the user 2026-11-09 · Built:
  `feat/mainnet-demo-live-prices`, not merged, not deployed · Amends D429's price table. Closes the sample's FRICTION 23–28.
- The problem: with D429's fixed table (ETH $8,000, XLM $1.00, USDC $1.05, EURC $1.35) the $9.99 cap really allowed
  about $2.68 of ETH or $1.48 of XLM at the market of 2026-11-09, and the page couldn't see the prices, so its own
  "Max" was refused.
- Decision (the user's): live prices from CoinGecko, with the user's Pro key, falling back to non-Pro if there's no key
  or the key isn't Pro.
  1. **The API Worker fetches, never the vault or the browser.** Worker secret `COINGECKO_API_KEY`, optional. Only for
     `GET /v1/app` of an app with the demo on, in a dev env on testnet (`mainnetDemoOn`); a production manifest never
     reaches it.
  2. **Source order per refresh**: key → Pro API with `x-cg-pro-api-key`; if the key is refused → the public host with
     it as `x-cg-demo-api-key`; then, or without a key → the public host with no key; then the fixed table. The key is
     only ever in its header. CoinGecko's 400/401/403 and its codes 10002/10010/10011 (checked against its error
     reference and a live call on 2026-11-09: an invalid key answers `401` with `error_code: 10002`) mean "refused";
     anything else from Pro skips the Demo attempt (a real Pro key isn't valid on the public host).
  3. **Cache** 5 minutes, in the Cache API and in the isolate (below), up to 15 minutes old while a background refresh
     runs (`waitUntil`). A live price older than 15 minutes isn't used.
  4. **The band**: price used = live × 1.05, rounded up to the micro in exact decimal arithmetic, clamped to a floor (ETH
     $1,000, XLM $0.07, USDC $0.95, EURC $1.00) and a ceiling (the fixed table), per asset; out of range is clamped and
     logged (warning, no value or key); an asset missing, malformed or older than 15 minutes is the fixed price for
     that asset. The fixed table's expiry still refuses (`mainnet_demo_prices_stale`) a request that depends on a fixed
     price past 2026-12-21; live prices don't depend on that date.
  5. **The vault stays the decider**: it receives the book in `GET /v1/app`'s `mainnetDemoPrices`, re-validates it
     strictly against the same constants (`parseMainnetDemoPrices`, `@hana-id/core/mainnet-demo-prices`) and values each
     request with it; the approval popup does the same with the book the vault sends it, for its value and balance lines.
  6. **The page sees the prices in force**: `hana.mainnetDemo.prices` (per asset, source, time) and `mainnetDemoChanged`.
- To confirm (details chosen while building):
  - **Isolate memo as well as the Cache API.** Cloudflare documents the Cache API for custom domains; on `workers.dev`
    (sandbox-dev's API) it is reported to do nothing. So the isolate's copy is what bounds the calls there, and the
    Cache API adds a colo-wide bound where it does work. Calls are at most one refresh per isolate per 5 minutes while
    healthy; a failing CoinGecko is asked at most once per isolate per 60 s (`REFRESH_GATE_MS`). No new cron, D1 row or
    paid feature (D417).
  - **Cold path**: with no live price at all, a request waits at most 1.2 s (`COLD_WAIT_MS`) for the refresh (each attempt
    2.5 s, in the background under `waitUntil`), then answers the fixed table. One in 15 minutes per isolate pays it.
  - **Redirects aren't followed** (`redirect: 'manual'`; Workers has no `'error'` mode), so the key header can't be
    carried to another host.
  - **Per-asset source and the expiry** when an answer is partial: only assets actually used by the request can make it
    `prices_stale`; a book entirely on the table refuses first, as before.
  - **The book's `atMs` is the oldest live price's own CoinGecko time** (`last_updated_at`, which every attempt asks for
    and an asset without one is treated as malformed), so the 15-minute rule covers CoinGecko's age too.
  - **A separate `mainnetDemoPrices` port event** (sent before `mainnetDemo` when it first turns on, and on each
    change), not a new field on `mainnetDemo`: that event's validator takes exact keys, so a new field would make an
    SDK 0.2.0 drop the whole state. An older SDK drops the new event and keeps working. `mainnetDemo.prices` is null
    with a vault that predates it.
  - **The vault re-reads `GET /v1/app` every 5 minutes while the demo is on** (every minute while only the table could
    be had), so `hana.mainnetDemo.prices` follows the market without a sign request; a demo build only.
  - **The popup's book isn't part of the approval digest.** It only changes what the popup shows; the vault decides with
    the same book, and a vault compromised enough to lie here can sign without it anyway.
  - **`hana.mainnetDemoKnown` / `useMainnetDemo()`'s `known`** is true once `ready` resolved (the vault announces before
    `ready`), the answer to FRICTION 27; the React hook gives `{ demo, known }`.
  - The shipped `.d.ts` comments were cleared of decision numbers and internal paths, and `pack:check` now fails on any
    new one (`typeCommentProblems`); SDK versions bumped to 0.2.1 (lockstep, D72).
- Why this and not alternatives: (a) Pyth or another on-chain feed: the vault doesn't read an oracle, and Base/Stellar
  feeds would add RPC trust for no gain over a band. (b) Fetching in the vault or the browser: exposes a key and adds a
  CSP origin. (c) Removing the fixed table: it is what fails closed. (d) D1 as the cache store, a globally consistent
  bound: writes and a migration for a dev-only demo; revisit if the isolate bound proves too loose.
- Security: CoinGecko is now trusted within the band, no more (security.md "The mainnet demo"). Worst case: a lying feed
  drives ETH to its floor, so the cap passes 0.00999 ETH; at the market of 2026-11-09 ($2,144) that is about $21.42 for
  one transaction, and at most $79.92 if ETH were at the band's top. XLM the same way: 142.7 XLM, about $21.12 at the
  market, $142.71 at the band's top. USDC and EURC are bounded by their narrow bands ($11.04, $13.49). No per-day cap
  (the user's choice, D428), so the exposure is per signed transaction; every one is still an approval popup.
- Deploy order: the secret, then the API, then the vault and auth pages together (`deploy:pages`); the tarballs last. An
  older vault ignores the API's field; a newer vault without it uses the fixed table; a newer SDK with an older vault
  sees `prices: null`.

Amends: D429
