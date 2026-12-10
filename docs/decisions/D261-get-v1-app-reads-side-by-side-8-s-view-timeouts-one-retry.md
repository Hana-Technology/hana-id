### D261. GET /v1/app: reads side by side, 8 s view timeouts, one retry from the login, its own timings
- Date 2026-11-03 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Source: a demo login with `app: 9954` (normally 0–500 ms)
- Findings (from the code; the request log of that login wasn't available here): the `app` stage is only the wait
  for `GET /v1/app`, which the vault asks right after `ready`. The vault's email-chain views (8a) and the registry
  check start after `app` and run in parallel, and the vault's RPC fallback (8 s, then `rpc.testnet.near.org` at
  ≈ 3.3 s a view, measured from Malaysia) only affects `verify`/`scopeWait`, so neither can make `app` slow. Smart
  Placement was replaced by a fixed region (D97). What remains is the request itself on a cold isolate after a deploy:
  the gate (D1 and the IP limiter object), two D1 rows, then `get_scope` and, for a shared-client app such as the
  demo's, `get_config`, one after the other, each a fetch with no timeout. Measured warm from here: `GET /v1/app` 0.4–
  1.3 s, a fastnear view 0.3 s.
- Decision: the API reads the settings rows and the registry side by side, awaiting both on every path (`get_config`
  only after `get_scope` shows a shared client is needed; its failure counts only where it is used), and gives every
  contract view an 8 s timeout (as the vault's own RPC calls; transactions keep waiting for the node). The shared
  in-flight `get_config` read is dropped once older than 10 s, so a read cancelled with its request (Workers cancel a
  request's unawaited I/O) can't hang the isolate's later `getConfig` calls (review H1). The vault's login asks `GET /v1/app` once more after a
  5xx or a network failure. `pk_test_` responses carry the API's timings, phases `app`, `limits`, `settings`, `chain`,
  and the login reports them inside `app` with the vault's round trip: `appRtt`, `appServer`, `appServerGate`,
  `appServerSettings`, `appServerChain`. The next slow `app` therefore says whether it was the API (and which part)
  or the network.
- Rejected: prefetching `GET /v1/app` before the unlock (it would compete with the unlock call on the reload path,
  D79's reason); an API-side RPC fallback (the API reads only `NEAR_RPC` today; a second endpoint is its own decision).


Superseded by: `apps/api/src/near/rpc.ts`; docs/api.md "RPC view timeout and failover": Every read gives an endpoint 8 s, `send_tx` and `tx` 20 s; the API fails over to `apiRpcFallbacks` (else `rpcFallback`) when an endpoint gives no JSON-RPC answer, never for an answer; a failed-over broadcast is polled by hash, never re-signed (D435) (was: D261: transactions (`send_tx`, `tx`) and the relayer's access-key and block reads wait as long as the node does; the API reads only `NEAR_RPC`)
