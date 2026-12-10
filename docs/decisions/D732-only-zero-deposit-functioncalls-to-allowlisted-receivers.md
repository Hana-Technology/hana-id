### D732. Only zero-deposit FunctionCalls to allowlisted receivers, with bounded gas and expiry, are relayed (proposed)
- Date 2026-11-11 · Status: as D730 · Built: `near/delegate.ts` (`decodeSignedDelegate`, `policyRefusal`), `relay.ts`
- Fact (measured): the relayer pays every deposit the inner actions attach (a delegated 1 NEAR Transfer from a
  zero-balance account moved the relayer's NEAR), and all their gas. A delegate action can make the relayer pay anyone.
- Decision: a strict borsh decoder (exact length, ≤ 4096 bytes, ≤ 4 actions, Ed25519 only, account-id rules); only
  `FunctionCall`, zero deposit, receiver in `near.relay.receivers` (sandbox-dev: the guestbook), inner gas together ≤
  `near.relay.maxGasTgas` (default 50, sandbox-dev 30); the sender is hex of the delegate's own key and the signature
  verifies; from the chain: the account and key exist, the nonce is unused and below (height + 1) × 10^6, and
  `max_block_height` is 3 to 1000 blocks ahead (NEAR accepts any height ahead). The relayed `Delegate` carries the
  exact bytes decoded. A failed inner call is answered `contract_rejected` (the transaction's own status is
  `SuccessValue`; every receipt is read).
- Rejected: per-method allowlists (receivers are Hana-chosen contracts; revisit with partner receivers, readiness 1.21).
- Address impact: none.

