### D1096. Transaction preview phases 5 and 6: double-check every approval; OP Sepolia first
- Date 2026-12-16 · Status: **decided by the Tech Lead 2026-12-16** (relayed via the hana-id-decisions session: "all
  recommended" on the plan's nine questions) · Branch: `docs/decisions-console-p2-chains` · Continues D976 (the EVM
  preview's six phases) and D1076 · Built: phase 5 with phase 6's first candidate, OP Sepolia (PR 455, with D1100
  and D1101), and Arbitrum Sepolia as a second probe-only candidate (PR 465, D1107), both merged into `next`
  2026-12-16 and deployed to sandbox-dev on 2026-12-17 (tag `sandbox-dev-2026-12-17`); phase 5's after-deploy browser check
  is not yet recorded
- **Decision, phase 5 ("double-check every approval").** On windows whose card already says exactly what moves (a plain
  coin send, a listed token's transfer or approval, a collectible send), the preview's test run happens silently.
  1. Only on a mismatch the existing red line shows ("more leaving" / "also lets someone take"), **with the test run's
     rows under it**.
  2. When the transaction itself stops the test run (an app or contract can force "no result"), an amber line shows:
     "Journear couldn't try this out first. Approve only if you expected this from {App}." (two existing sentences
     joined; the only new wording).
  3. "This would fail if sent now" shows on these windows too.
  4. The up-to-3-second re-check at Approve stays on these windows.
  5. Every ordinary EVM transaction on the covered **test networks**, plain sends included, now goes to the two
     preview providers. Test networks only.
- **Decision, phase 6 (more EVM test networks).**
  6. **OP Sepolia now, Arbitrum Sepolia next**, the rest (Polygon Amoy, BNB testnet, Sonic testnet) when a partner
     asks. Each after a person's probe and a four-eyes Permit2 pin.
  7. A provider's free-tier account only if the probe finds a gap; no paid plans (D417).
  8. A chain without Permit2 is left out.
  9. Order: phase 5 first, with phase 6's first chain (OP Sepolia) alongside.
- **Why.** Phase 5 turns the preview into a net under the exact cards as well, without adding text to the normal case;
  the amber line covers the case where the transaction itself forces "no result", which would otherwise be silent.
  Phase 6 adds chains in order of likely partner use; Arbitrum's block rules probably need engine changes and its own
  security review.
- **Rejected.** No line when the test run is blocked (a drain could pass in silence). Dropping the re-check at
  Approve. Sending mainnet transactions to the providers. All five chains at once. Paid provider plans. Including
  chains without Permit2 reading.
- Address impact: **none**.
