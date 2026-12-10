### D730. A Hana NEAR wallet's first transactions go through NEP-366 meta transactions that Hana's relay pays for (proposed)
- Date 2026-11-11 · Status: asked for by the user 2026-11-11 (NEAR support for the NEAR hackathon); details decided
  while building, confirmed by the user 2026-11-12 · Built: `apps/api/src/near/` (`relay.ts`, `delegate.ts`, `relay-chain.ts`,
  `relay-config.ts`, `relay-funds.ts`), `relayer-key.ts` (`relayNear`), `rate-limiter.ts` (`spend`, `giveBack`)
- Decision: a user's NEAR implicit account (64 hex, zero NEAR) acts by signing a `DelegateAction`; `POST /v1/near/relay`
  wraps it in a transaction of Hana's relay account (receiver = the user's account, one `Delegate` action) and sends
  it; the user pays nothing. Testnet only.
- Rejected: funding each user's account (gives users NEAR to spend elsewhere and costs more per user); relaying
  arbitrary signed transactions (a user's own transaction needs the user's NEAR).
- Address impact: none (no derivation changes; the address is the core build's, D720–D729).

