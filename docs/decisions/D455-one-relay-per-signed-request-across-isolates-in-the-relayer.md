### D455. One relay per signed request across isolates, in the relayer key objects
- Date 2026-11-09 · Status: decided while building, confirmed by the user 2026-11-09 · Built on `fix/before-mainnet-sweep`
  (`apps/api/src/relayer-pool.ts` `claimKeyIndex`, `relayer-key.ts` `claims`) · Closes security.md (g)
- Decision: a session-signed request (derive, revoke, login, create session) goes through the relayer key its session
  key selects, with a claim of session key, session expiry and counter. The object holds a copy while the original is
  in flight, refuses it after a success (remembered 30 s, in memory) and relays it after a failure. Refused copies
  answer the endpoint's own 409, so clients see nothing new.
- Why: every copy has to meet in one place, and the relayer key object is already on each relay's path. Free-tier check
  (D417): no new Durable Object class, call, storage write or cron; replays stop costing transactions. Keys are still
  spread evenly, because session keys are random.
- Trade-offs: memory only, so an eviction or deploy forgets (the copy then fails on chain, the old cost); a change in
  the number of keys moves sessions between objects for that moment.
- Alternatives: (a) a Durable Object per session: an extra object call on every derive, for a cost of ~2.2 Tgas per
  copy. Not recommended. (b) the rate-limiter object's `reserve`, as `/v1/link*` does: an extra call and a storage
  write per relay. (c) D1: writes on the login path.
- Note (2026-11-09, independent review of `fix/before-mainnet-sweep`): two changes on `fix/before-mainnet-sweep-2`.
  **Failover.** A pure function of the session key meant a session on a bad key (out of allowance, deleted in a rotation,
  object unavailable) had no second chance: the vault's resend hit the same key. Now `relay()` retries a claimed relay
  once at `(keyIndex + 1) % count` with the same claim, for `near_rejected`, `near_unavailable`, `relayer_busy` and
  `relayer_unavailable` with no `nearTx`. Copies still meet, at the next object, because the next index depends only on
  the first. All but the last are "this transaction never ran": `near_rejected` is a definite rejection (a failed-over
  broadcast isn't; it's polled by hash, D435), `relayer_busy` a dropped or nonce-refused one, `near_unavailable` an RPC
  failure before sending. A thrown object
  call may have sent, but then the contract's check (session_key_in_use, or the counter) refuses the second transaction,
  at ~2.2 Tgas; if it isn't refused, the second is the first to land. When a first attempt that may have sent is followed
  by a definite failure, the client gets the first answer, so it polls instead of resending. A pool of one key doesn't
  fail over; revocation works through a bad key like any claimed relay. Cost: one extra object call on a failing relay.
  Limit: a copy reaching a recovered key after the original moved on is relayed again and fails on chain (the old cost).
  **Routing.** The first four bytes of a client-generated key let a client steer sessions to one index by grinding keys
  offline against a visible pool size. The index is now HMAC-SHA256 of the session key under the pool's secret
  (`RELAYER_KEYS`, the JSON value every isolate of a deploy has), with the label `hana-id-relayer-route-v1:<pool>`
  (`claimKeyIndex`), modulo the pool. Reusing that secret is sound here because it is API-only and always present
  (the optional `IDENTITY_SUB_KEY`/`USER_ID_KEY`/`VAULT_KEK` are not); HMAC-SHA256 under a distinct label doesn't relate
  to Ed25519's SHA-512 use of the seeds, and only the index mod N (a few bits) is observable. An upload of a changed
  `RELAYER_KEYS` reshuffles sessions between objects for a moment, like a change in the number of keys. A client now
  learns a session's key only after opening it; a session's own uses stay on one key (at most `MAX_USES`).

