### D738. The sandbox lane runs the relay's own code against a real node (proposed)
- Date 2026-11-11 · Status: as D730 · Built: `apps/api/test-sandbox/`, `vitest.sandbox.config.ts`, `pnpm verify`'s
  sandbox step
- Decision: a Node vitest suite starts near-sandbox (the binary the contract lane downloads, or
  `NEAR_SANDBOX_BIN_PATH`), deploys a tiny hand-assembled contract (`note()` stores its caller), and runs fresh key →
  activation → a delegate signed by @near-js → decoded, checked and wrapped by the API's code → state changed, the user's
  balance 0; it pins the facts of D731 and D732. Skipped without a binary unless `HANA_SANDBOX_REQUIRED=1` (the verify
  step sets it). The Worker's routes and the key object are tested with the fake RPC (`test/near-relay.test.ts`).
- Address impact: none.

