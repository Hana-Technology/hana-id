### D1082. sandbox-dev's API reads NEAR through FastNear, dRPC, ZAN and Intear: rpc.testnet.near.org is dropped, and a provider's 429 is retried within its time bound
- Date 2026-12-15 · Status: **asked for by the main session after a live failure (the brief: replace near.org with a
  better provider from another company, log each failed provider, consider a 429 retry); built here, not merged, not
  deployed; PR 429's security review: no high or medium, its lows fixed (4 below), its point 1 left to confirm; confirmed by the Tech Lead 2026-12-15 (asked "Shall I merge `next` into `develop` and prepare the deploy with these four?", after the provider list and the point that the API's single-answer reads trust whichever of the four answers first; their words: "yes")** · Branch: `fix/sessions-floor-providers` · Relates to D435 (the
  API's failover), D903 and D904 (operators), D972 (the passkey pair, unchanged)
- **What failed.** After the deploy of tag `sandbox-dev-2026-12-15c` the sessions floor's `floor:refresh` read
  "read now from 1 provider(s), 2 failed". Not a code bug: `rpc.testnet.near.org` is deprecated (about 3.2 s a call,
  6.5 to 7.2 s a read against the cron's 8 s, then 429 "THIS ENDPOINT IS DEPRECATED"; a request's 1.5 s can never be
  met), and `test.rpc.fastnear.com` answered 429 "Rate limits exceeded" on 22 of 40 back-to-back reads (Workers share
  egress addresses). Only `near-testnet.drpc.org` answered all 40 (about 0.5 s). If it had failed too, unlocks would
  have answered 503 after 15 minutes. The logs said only how many reads failed, not which or why.
- **Decision.** (1) `envs/sandbox-dev.json` `apiRpcFallbacks`: `near-testnet.drpc.org`, `api.zan.top/near-testnet`
  (ZAN), `testnet-rpc.intea.rs` (Intear), in that order; `rpc` stays FastNear and `rpcFallback` dRPC (the pages, the
  watchdog and the passkey pair are unchanged). Four companies, so the floor needs one of four. `fetch-ckd-key`'s
  built-in top-up list drops `rpc.testnet.near.org` for ZAN then Intear (the recorded `ckdNetworkKeySource` is left
  as it was read). (2) Each failed provider is logged (`sessions_floor_provider_failed`, warn) with its index, host
  (never the URL) and reason (timeout, network, HTTP status, no JSON-RPC answer, the node's JSON-RPC error, shape, no
  block time, block age, future value), also when another read was good, and `floor:refresh` prints one line per
  provider. (3) A provider's 429, on the view or on the block read, is retried up to twice after 150 to 400 ms while at
  least 300 ms of its bound is left, honouring a longer `Retry-After`, at most 2 retries a run over every provider;
  it never counts against another provider (each read has its own health record: already true, now tested).
  (4, after PR 429's security review) A request's own read (past the grace, and the background refresh) retries
  nothing; once every provider but one has answered (both, with two) with a good read among them the last gets 250 ms
  (so Intear, about 1.3 s a call, never holds a request up, and the fastest provider never decides alone: the
  re-review); a read one provider alone made good keeps the row fresh 30 s, not 3 minutes; its result is reused by the
  isolate's requests for 2 s (a value, never another request's promise); the log names the run and its bound
  (`floorRun` `cron`/`request`, `boundMs`).
  (4b, the security review after PR 429's merge, branch `fix/floor-quorum-good-reads`) Only good reads count toward
  the settle: two of them (all, with fewer providers) besides all-but-one answers, so two fast failures and one good
  old floor wait for a slower provider's raise; a read that stopped waiting for a provider also keeps the row fresh
  30 s only.
  The floor's worst case is 10 of a run's 50 outside fetches; the hourly run about 28 (`operations.md`).
- **Measured** (2026-12-15, from Malaysia, read-only, a generic User-Agent; one read is `get_config` optimistic plus
  that `block`): ZAN about 0.07 s a read, about 20 good of 40 back to back, then 429 (a burst limit; a lone 429 also
  at 1 call a second; CORS allowed); Intear 3.6 to 3.9 s a read (about 1.3 s of a call in the server, the rest
  distance), 40 good of 40, CORS `*`; dRPC 40 of 40, about 0.43 s; FastNear 21 of 40. Both new ones answered the MPC
  `state` view at a final height (what `fetch-ckd-key` reads). Source: NEAR's list,
  https://docs.near.org/api/rpc/providers (public free testnet endpoints: FastNear, NEAR, dRPC, Intear, ZAN).
- **Why.** No public testnet endpoint passes everything: ZAN is fast but rate-limits bursts, Intear never limited but
  is slow. Together with dRPC they cover each other, and the retry covers ZAN's lone 429s. A third and fourth company
  is also what D904's three CKD sources needed (`rpc.testnet.near.org` is FastNear's, so the old top-up gave two).
- **Rejected.** Lava (`near-testnet.lava.build`: 410 discontinued; the gateway needs a key); Tatum (429 at 3 a
  second); FastNear's other host (same company as `rpc`); `archival-rpc.testnet.near.org` (NEAR's, "severely rate
  limited", FastNear behind it); `rpc.testnet.pagoda.co` (403 deprecated); OnFinality, BlockPI, Blast, Pocket,
  PublicNode, NodeReal, Grove (no public NEAR testnet endpoint answered). Keeping `rpc.testnet.near.org` as a fourth
  (it fails every read). A paid key (keys don't belong in the committed manifest; D417's free tier).
- **To confirm (the Tech Lead), from PR 429's security review:** `Rpc.call` takes the first answer it gets, so every
  other API view (one provider's answer, moving on only when one gives none) now trusts up to four companies, where it
  trusted two before (`rpc.testnet.near.org` is FastNear's).
- **Security.** Every listed provider can, by lying, raise the floor (at most now + 2 minutes) and so sign everyone
  out; adding two providers adds two such parties (`security.md` "Ending every session"). They are also trusted like
  `rpc` for the API's views when the earlier ones fail (D435). Testnet only.
- Address impact: **none**.

Amends: D977, D1077
