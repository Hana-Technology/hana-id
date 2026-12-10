### D831. One approval for the one-time setup and the first batch; the window's words
- Date 2026-11-17 · Status: **decided by the user 2026-11-17** (one approval, the wording, never "upgrade" or "smart
  account"), **confirmed by the user 2026-11-18** (the setup note keeps its wording) · Built on `feat/evm-sponsored-approval`, not merged, not deployed: `packages/core/src/decode/summary.ts`
  (`SPONSORED_FEE`, `accountSetupNote`), `packages/web/src/auth/render-approval.ts` (`sponsoredDetails`, `validUntil`);
  tests `packages/core/test/evm-sponsored-approval.test.ts`, `packages/web/test/auth/render-approval-sponsored.test.ts`,
  `apps/e2e/tests/approval-summary.spec.ts`.
- Decision: a sponsored action is one approval; the account's one-time setup (its EIP-7702 authorization) rides with
  the first batch. The headline is the calls' own summary. The fee row reads "Network fee: none. Journear pays it for
  you." Only when the approval also signs the authorization, an amber note: "One-time setup: this also turns on free
  network fees for your account on {chain name}. Your address stays the same and you still approve every action." The
  words "upgrade" and "smart account" never appear in user-visible text (tested); EIP-7702 is named only in the folded
  details: "Account setup (EIP-7702): account helper 0x… ✓ Journear Passport account helper v1, chain N, account nonce
  N" (later: "Account helper (EIP-7702): 0x… ✓ … (no setup in this approval)"), "Paid by: Journear’s relayer 0x…",
  "Valid until: HH:MM" (with the date when it isn't today, and the raw value). "Turn it off" in Passport Home is
  phase 2, before mainnet.
- Address impact: none (EIP-7702 keeps the account's address).

