### D435. The API fails over to an ordered list of NEAR RPCs, never for an answer; a failed-over broadcast is polled
- Date 2026-11-06 · Status: asked for by the user (readiness row 7.13: an ordered list from the manifest; failover on
  network errors, 5xx, 429 and timeouts, never on a valid JSON-RPC answer; think through broadcasts); the mechanics
  **confirmed by the user 2026-11-09** · Built: `apps/api/src/near/rpc.ts` (`Rpc`, `nearRpc`, `rpcEndpoints`, `RpcHealth`),
  `packages/env/src/schema.ts` (`apiRpcFallbacks`, `apiRpcFallbacksOf`), `apps/api/scripts/gen-wrangler.ts`
  (`NEAR_RPC_FALLBACKS`), `envs/sandbox-dev.json`; tests `apps/api/test/near-rpc.test.ts`, `test/cron.test.ts`,
  `scripts/test/rpc-endpoints.test.ts` · Amends D261 (transactions and the relayer's access-key and block reads waited
  as long as the node did) · Extends D65
- Findings: every API call to NEAR went to `NEAR_RPC` alone (`new Rpc(env.NEAR_RPC)` at 15 call sites), so a provider
  outage stopped every login, derive, link and owner action, while the vault, the export window and the watchdog
  already fell back to `rpcFallback` (`packages/web/src/near-call.ts`, `apps/watchdog/src/near.ts`). The watchdog's
  pattern (try each URL while the error is transient; a node's own error answer is final) is the closest; its rules
  were taken over, not its code (the API's client also tells transactions apart, below). `send_tx` is idempotent by
  hash on chain, but the API's callers read the node's error: on `InvalidNonce` or `Expired` the relayer
  (`relayer-key.ts`) and the keys-updater (`issuer-keys.ts`) sign a **new** transaction with a fresh nonce. A broadcast
  that the first endpoint forwarded before failing, sent again to a second node, gets `InvalidNonce` there (its nonce
  is used), and re-signing on that would execute the call twice (a second session, CKD request or key change).
- Decision:
  1. **The list**: the manifest's optional `apiRpcFallbacks` (1–3 https URLs, http only for a loopback host in
     `local*`; distinct; never `rpc`), asked in order after `rpc`; unset, `rpcFallback` alone. `gen` writes it as
     `NEAR_RPC_FALLBACKS` (a JSON array), only when non-empty. Only the API reads it: the pages, the watchdog and the
     admin keep `rpc` and `rpcFallback` (D263's two independent providers are unchanged). sandbox-dev:
     `https://rpc.testnet.near.org` (its `rpcFallback`), then `https://near-testnet.drpc.org` (both testnet, both
     already among `ckdNetworkKeySource`'s providers).
  2. **When a call moves on**: only when an endpoint gives no JSON-RPC answer: a network error, its timeout, HTTP 5xx or
     429 (whatever the body), a body that isn't a JSON-RPC response (not JSON, or neither `result` nor `error`: a
     proxy's 408/504, a captive page), or `NO_SYNCED_BLOCKS` / `NOT_SYNCED_YET` (the node says it can't answer at all;
     the watchdog treats them the same). Every other answer is final, a JSON-RPC error included (an unknown account, a
     contract panic, `InvalidNonce`, `Expired`, `TIMEOUT_ERROR`, `UNKNOWN_TRANSACTION`): no answer is put to another
     provider to get a different one. The same request body goes to the next endpoint.
  3. **Timeouts per endpoint**: every read (views, access keys, `block`) 8 s (D261's view bound, now also the relayer's
     chain reads, which run inside its nonce lock); `send_tx` and `tx` 20 s, above the node's own ~10 s wait (whose
     `TIMEOUT_ERROR` is an answer: the caller polls). Worst case per call: the timeouts of every endpoint in turn.
  4. **Order**: within one `Rpc` (made per request, relay or cron run by `nearRpc(env)`) calls stay on the endpoint
     that answered last, so a transaction's broadcast, its status polls and the relayer's "superseded" nonce check
     read one node unless it fails. Per isolate, an endpoint that failed is asked after the others for 30 s
     (`RPC_DOWN_MS`), so an outage of `rpc` costs one timeout per isolate per 30 s, not one per call; when all are
     down they are asked in the configured order.
  5. **Broadcasts**: `send_tx` fails over like a read and sends the same signed bytes (one hash, one nonce: included at
     most once). After a failover, any error from a later endpoint is reported as an unknown outcome (an `RpcError`
     with no body and no node text), so `invalidNonce`, `isExpired` and `isDefiniteRejection` never match and the
     callers poll the hash (`waitForOutcome`), as they already do after a dropped connection; a result is returned (it
     is the same transaction's). Without a failover the node's rejection stays definite, as before.
  6. **Logs**: each failover logs `near_rpc_failover` (warn: `method`, `code` the reason, `rpcEndpoint` and
     `nextRpcEndpoint` indexes, 0 being `rpc`), never a URL (a provider's URL can carry an API key).
- Why: the API is the only part that stopped on one provider's outage; reads and polls by hash are safe on any node,
  and the broadcast rule keeps "at most one execution" without giving up failover for the one call that most needs it.
- Trade-offs: (a) a broadcast that failed over and then got a genuine `InvalidNonce` or `Expired` (a stale nonce or
  block hash, not the first broadcast) is polled instead of retried at once: an `InvalidNonce` resolves through the
  relayer's existing "superseded" check (about 4 s, then one resend with a fresh nonce), an `Expired` waits out the
  60 s and answers `504 timeout` (the keys-updater, which has no superseded check, waits out the 60 s on either and
  its next cron run tries again); both need a failover first, so only during an outage. (b) Every listed provider is trusted
  like `rpc` for the API's views whenever the ones before it fail (security.md "Parties"); someone who can make the
  earlier ones fail picks which listed provider answers, never an unlisted one. (c) The not-synced errors count as no
  answer although they are JSON-RPC errors; a lagging but synced node's answer (an account not found yet) is final.
- Alternatives: (a) Broadcasts to the first endpoint only, with polls failing over: a dead `rpc` would then fail every
  relay (the transaction never reaches a node). Not done. (b) Broadcasting to every endpoint at once: more load and
  log noise for the same at-most-once result. Not done. (c) Reusing `rpcFallback` alone: the user asked for an ordered
  list; it stays the default when `apiRpcFallbacks` is unset. (d) Asking a second provider when an answer looks wrong
  (a view error): that is the "different answer" this rule forbids. Not done.
- Not done: the admin console's System status probes only `rpc` and `rpcFallback`, not `apiRpcFallbacks`; e2e's API
  runs with `NEAR_RPC` alone.
- Note, 2026-11-09 (branch `chore/status-access-followups`; the choices below made while building, confirmed by the user 2026-11-09): the
  admin's System status page now probes every endpoint the API can use, so the "Only the API reads it" above no longer
  holds for that page (`gen` writes `NEAR_RPC_FALLBACKS` for the admin too; nothing but the page reads it, the admin's
  on-chain watcher still reads `NEAR_RPC` alone). One tile, **NEAR RPC**, one line per endpoint ("Primary", "Backup 1…",
  labels only, no URL, as D425's other tiles). Choices the brief left open: (1) `rpcFallback` stays probed when
  `apiRpcFallbacks` doesn't include it (line "Vault's fallback"), since the vault and the watchdog still ask it, so the
  page never lost a check it had. (2) The verdict follows what the failover does: critical when no endpoint the API
  can use answers, when the one serving the API (the first that answers) is more than 10 min behind (an answer isn't
  failed over), or when `rpc` and `rpcFallback` are both down even if another of the API's backups answers (the vault
  and the watchdog only have those two); a backup down, or the primary down with a backup serving, is a warning (D425
  had the primary down as red). (3) A cold read grows from 19 calls to 17 + the endpoints: 20 on sandbox-dev (3), 22
  at the manifest's maximum (5: `rpc`, 3 backups, a separate `rpcFallback`); the status route, not a cron, so D380's
  40-call cron budget is untouched and the request stays well under Workers Free's 50 (`test/status.test.ts`).
- 2026-12-08 (D977, the Tech Lead): item 1's sandbox-dev list becomes `https://near-testnet.drpc.org` (its new
  `rpcFallback`), then `https://rpc.testnet.near.org` last; so the API's first two endpoints (the passkey pair, D972)
  are fastnear and dRPC. dRPC's free plan ends a request open longer than about 2 s with HTTP 408 and its own error
  body: the API takes it as an answer (no failover), transient, so a cut-off broadcast is polled by hash (tested).
  Not deployed yet.


Amends: D261
Superseded by: `apps/admin/src/status.ts`, `status-probes.ts`, `scripts/gen-wrangler.ts`: One NEAR RPC tile, a line per endpoint the API can use plus a separate `rpcFallback`; red only when none serves the API, or the serving one is stuck, or both `rpc` and `rpcFallback` are down; else amber (D435's note, 2026-11-09) (was: D425: System status probes `rpc` and `rpcFallback`, two tiles; the primary down is red. D435: the admin keeps those two)
Superseded by: `envs/sandbox-dev.json`: `rpcFallback` `https://near-testnet.drpc.org` (dRPC); `apiRpcFallbacks` dRPC, then `rpc.testnet.near.org` last: the old second provider took 3.2 to 3.7 s a read, and every both-provider check waited for it (D977, the Tech Lead 2026-12-08) (was: D65 and D435 (sandbox-dev's values): `rpcFallback` `https://rpc.testnet.near.org`; `apiRpcFallbacks` `rpc.testnet.near.org`, then `near-testnet.drpc.org`)
