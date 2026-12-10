### D839. A sponsored action is never auto-approved
- Date 2026-11-17 · Status: **decided by the user 2026-11-17** (the setup note's promise, D831: "you still approve
  every action"), **confirmed by the user 2026-11-18** · Built on `feat/evm-sponsored-approval`: `evm_sponsored` in `NEVER_AUTO_APPROVED_KINDS`
  (`packages/core/src/approval.ts`); the matcher answers `never_covered` (tested).
- Decision: every sponsored action shows the approval popup with its guarded Approve (D36), whatever policy the app
  has: its first one also sets up the account, and each one spends Journear's fee budget. No policy format covers it.
- Address impact: none.

