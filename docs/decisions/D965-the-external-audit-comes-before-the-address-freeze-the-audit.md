### D965. The external audit comes before the address freeze: the audit's code freeze, the audit, the fixes re-reviewed, then the address freeze, then the launch
- Date 2026-12-04 · Status: **decided by the Tech Lead 2026-12-04** ("yes" to the proposed order) · Built: nothing ·
  Docs: `roadmap.md` (the paragraph on the audit and the address freeze, blockers 3 and 7, open decision 4, the audit
  row), `mainnet-readiness.md` (blockers 3 and 7, rows 6.1 and 8.1, section 8's note), D960 (a dated line) · Settles
  the order D960 left open (`roadmap.md` open decision 4) · Relates to D2, D960, D964 · Number note: D965 appeared on
  no remote branch on 2026-12-04.
- Decision: the order before mainnet is (1) the audit's code freeze (D960), (2) the audit, (3) its fixes
  re-reviewed, (4) the **address freeze**: the first mainnet deploy, with the final contract accounts deployed and
  the mainnet MPC key pinned, (5) the launch. The address freeze is not the launch: there are no users and no live
  keys at that point. It needs mainnet support in the manifest schema and the scripts first (already a blocker,
  `mainnet-readiness.md` 4.4).
- Why (the reasons given to the Tech Lead, and accepted):
  1. A finding in the code that derives addresses can still be fixed without moving any address.
  2. Freezing first would put contract code nobody has audited on mainnet, under account names that can never change.
  3. Nothing needs final addresses today.
  4. Passkeys (D964) add a new part to the address path, which should be reviewed before it is locked.
- The audit's scope document (kept outside the repository): its "to be confirmed" line on the order was replaced on
  2026-12-04 with "It comes after the audit, once the fixes are re-reviewed, so a finding in the derivation code can
  still be fixed without moving any address."
- Noted, not decided: the audit's timing is not firm. Quotes and funding are still being arranged (the Tech Lead: "it
  may be in the next 3-4 weeks time"). So whether passkeys are in the first audit or get a review of their own
  afterwards is open again (D964), pending the passkey spec's timeline; either way they are reviewed before the
  address freeze, by this order.
- Address impact: **none.** It orders steps; no contract, key, path or derivation change.
- 2026-12-04, later (no change to this decision): the open point in "Noted, not decided" is settled by D966. Passkeys
  get a review of their own after the first audit, still before the address freeze.

