### D1191. Solana Sodax deposits: a test run that would fail keeps Approve off
- Date 2026-12-18 · Status: **decided by the Tech Lead 2026-12-18 (option A of PR 601's review question M1); in core in PR 601 (`solanaDepositCheckHolds`), the window builds it in piece M6h** · Branch: `feat/solsui-mainnet-m6e-gates-core`
- **Decision.** When the deposit check (gate 2) of a Sodax deposit on Solana says it would fail, Approve stays off:
  only `exact` lets it on (`solanaDepositCheckHolds`). The person tops up first and asks again. The token send's check
  is unchanged (there a run that would fail keeps Approve on, with the amber line). The window's words for it are a
  proposal for the Tech Lead to sign before M6h builds them.
- **Why.** D1183 point 1 lets these entries be signed without reading Sodax's Solana code, because the held test run
  must show the changes matching the card exactly. A run that fails shows none of them, so nothing would stand for the
  read; and a page could ask for slightly more than the balance, then have the person top up after signing, so the
  deposit lands without ever having been checked. Holding loses nothing: the deposit would fail anyway.
- **Rejected.** Approve on, as the token send does, with the amber "would fail" line: it accepts that gap for deposits
  whose code nobody read.
- Address impact: **none**.
- **2026-12-18, wording signed off.** The Tech Lead signed off the window's words (via the decisions session): "This
  would fail if sent now. Check your balance, then check again.", the existing lead line and the existing "Check
  again" button. Built in piece M6h (2026-12-19, `feat/solsui-mainnet-m6h-window`,
  `packages/web/src/auth/preview/solana-deposit-check.ts`).

Amends: D1183
