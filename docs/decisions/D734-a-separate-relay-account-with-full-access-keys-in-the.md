### D734. A separate relay account with full-access keys, in the RelayerKey objects (proposed)
- Date 2026-11-11 · Status: as D730 · Built: `relayer-key.ts` (`relayNear`, the role, `near-relay-key-<i>`),
  `NEAR_RELAY_KEYS`, `scripts/near-relay-keys.ts`
- Decision: a function-call key can't sign a `Delegate` action, so the pools can't be reused; the relay has its own
  account (`near.relay.account`) whose full-access keys are the Worker secret `NEAR_RELAY_KEYS`. Each key is one
  RelayerKey object (the same nonce reservations and retries as the pools; an object serves one role for its life; its
  stored reservation names account and key), picked by sha256(sender) so a request's copies meet (claims, D455). A key
  also in a pool turns the relay off. The account's balance is all a stolen key can take: keep it small.
- Rejected: a full-access key on `relayer` (would put the pools' account balance and keys at a full-access key's
  mercy); a new Durable Object class (a wrangler migration for the same nonce logic).
- Address impact: none.

