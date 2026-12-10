### D960. The external audit is planned for Q1 2027, before mainnet; the contract and key-handling code are frozen at an agreed commit before it starts; gas sponsorship is left out of its scope; the report is published after the fixes
- Date 2026-12-03 · Status: **decided by the Tech Lead 2026-12-03** · Built: nothing in code. A scope document was
  written (kept outside the repository) and goes to an outside audit firm for a rough quote. `docs/roadmap.md`
  carries the plan; `docs/security.md` "Parties" was corrected on the same branch (below). Branch
  `docs/audit-decisions`, from `next` @ `ce6473e6`, docs only, not merged · Number note: D958
  (`feat/deploy-env-script`) and D959 are reserved by other open work, so this is D960.
- Why: D2 puts an external audit before mainnet and before any `pk_live_` key, and `mainnet-readiness.md` row 6.1
  lists it as not started, with no auditor named. A firm needs a scope and a time window to quote; D957's roadmap
  recorded only that a quote was being sought.
- Decision:
  1. **When and who.** The audit is planned for **Q1 2027**, with an outside audit firm, before mainnet. No firm is
     chosen: the scope document is sent for a rough quote first.
  2. **Scope.** Three tiers, quoted separately: core (must) 16,748 lines, should 26,836, optional pentest-style
     71,503 (source lines at `86d29403`, tests not counted). **EVM gas sponsorship is left out**: the delegate
     contract and its off-chain code (D831 to D852) are built and switched off, and would be reviewed on their own
     before they are switched on. The audit is asked only to confirm the off switch: with no sponsorship
     configuration, no such path is reachable.
  3. **Code freeze.** The contract and the key-handling code are frozen at a commit agreed with the firm before the
     audit starts. Fixes for findings are re-reviewed by the firm; other changes made after the freeze are not
     covered by the audit.
  4. **Report.** The report is published after the fixes.
- **Not the address freeze.** The code freeze here is a separate step from the address freeze (D2,
  `mainnet-readiness.md` 8.1). Which of the audit and the address freeze comes first stays open
  (`docs/roadmap.md`, open decision 4).
- Still open: the firm, the price and the dates within the quarter; contest or private audit; which tiers are bought;
  the audit before or after the address freeze. `mainnet-readiness.md` row 6.1 keeps its status until a firm is named.
- Added 2026-12-04: the audit comes **before** the address freeze (D965). The scope document's "to be confirmed" line
  on the order was replaced that day with: "It comes after the audit, once the fixes are re-reviewed, so a finding in
  the derivation code can still be fixed without moving any address." The timing isn't firm: quotes and funding are
  still being arranged (the Tech Lead: "it may be in the next 3-4 weeks time").
- Also on this branch: `docs/roadmap.md` said PR 183 (D951) was open; it merged into `next` on 2026-12-03. Its audit
  row gave the "should" tier as about 32.9k lines, counted before gas sponsorship was left out. `docs/security.md`
  "Parties" still said the operator could upgrade the contract with the signer's full-access key and no lock, and
  post an issuer key at once; the row now matches the governed, delayed paths of "What a compromise gives" and
  `governance-spec.md`. No security property changed.
- Address impact: **none.** Docs only; no contract, key, path or derivation change.


Superseded by: `docs/passkey-spec.md` "Two variants for the audit" (not built): The first audit covers today's system; passkeys get a follow-up review of the change after it, before the address freeze. Only the toolchain step comes before the first audit's freeze (D966 items 1 and 2, the Tech Lead 2026-12-04, "agree to all") (was: D964 item 11: the passkey contract change is built and tested on testnet before the audit's code freeze (D960); D964's open point on the audit: passkeys intended to be in the first audit's scope)
