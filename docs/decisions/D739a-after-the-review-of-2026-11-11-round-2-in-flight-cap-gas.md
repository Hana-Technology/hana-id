### D739a. After the review of 2026-11-11 (round 2): in-flight cap, gas-only settlement, reads counted first (proposed)
- Date 2026-11-11 · Status: as D730 · Built: `relay-config.ts` (`inFlightCapPerKey`, `inFlightNear`, `relaysPerMinute`),
  `relayer-key.ts` (`maxInFlight`, `not_enough_balance`), `relay.ts` (`budgetSettlement`, `cachedHead`, the pre-chain
  windows), `rate-limiter.ts` (`charge`), `test/near-mock.ts` (keys and transactions bound to their account)
- Decision: each key object takes at most `inFlightNear ÷ (keys × (maxGas + 5 Tgas) × gas price × 12)` relays in flight
  (`503 relayer_busy` beyond); a `NotEnoughBalance` refusal keeps its reservation; an env-wide minute window; sandbox-dev
  `maxGasTgas` 10, `inFlightNear` 3, `relaysPerMinute` 200. A settlement gives back the reservation less what burnt
  less what an activation transferred, and charges a spend above it. The sender's day and the app's and env's minute
  (activate: 60 a minute per app, 300 across the env, existing accounts included) count before any chain read; the head
  block is cached a second. Per directory user: 2 activations and 200 relays a day. Amended after the next review the
  same day: a counter aimed at the sender (its day, the user's day) counts only a delegate that passed the nonce, expiry
  and already-relayed checks; before the chain reads only the sender's minute (10), the app's and the env's minute; a
  delegate's hash is remembered 20 minutes (refused `already_relayed` before any count), forgotten if nothing ran.
  Amended again (the review after): no sender-scoped window before the delegate is known fresh: a durable per-sender
  nonce floor (the highest nonce sent; only grows) drops anything at or below it with no chain read; the sender's
  minute window is gone; the daily windows are given back when nothing is sent or created. And once more: the sender's
  minute window comes back, after the floor (only the key's holder reaches it); a chain answer of a used nonce raises
  the floor to the chain's nonce and gives the app's and env's minute hits back; a failed floor write fails closed.
  Last, after the re-review of 8b6fbdf5: the optional session proof is removed from both routes (it cost chain reads
  before any counted window; the directory gives the user); a chain-stale delegate gives the sender's minute back too;
  activate counts an account's own minute (5) before the shared minutes; three explicit states: certainly not sent
  (the key object's `notSent`, before any broadcast) forgets the request, anything else (sent or unknown) raises the
  floor and keeps the copy mark; a `delegate_nonce_used` answer's `accessKeyNonce` is the lowest nonce Hana won't take (the larger of its floor and the chain's), which the SDK and the demo read; no field or code renamed. A concurrent copy of one activation
  answers `created: false`. The key-in-a-pool check compares public keys; the relay account is never `RELAYER_ACCOUNT`
  or `SIGNER_ACCOUNT`.
- Address impact: none.

