### D737. Answers: `{transactionHash, status}`, waiting up to 30 s for every receipt (proposed)
- Date 2026-11-11 · Status: as D730 · Built: `relay.ts` `relayAnswer`, `relayer-key.ts` `NEAR_RELAY_OUTCOME_MS`
- Decision: `200 {transactionHash, status: "executed"}`; `422 contract_rejected` / `delegate_rejected` (`reason`) with
  `status: "failed"`; `504 timeout` with `status: "pending"` (poll the hash, never resend blind); the other relay codes
  as the pools'. The wait is `EXECUTED_OPTIMISTIC`, 30 s (a meta transaction settles in about three blocks).
- Address impact: none.

