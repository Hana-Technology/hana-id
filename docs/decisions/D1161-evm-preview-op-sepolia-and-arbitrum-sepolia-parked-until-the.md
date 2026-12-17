### D1161. EVM preview: OP Sepolia and Arbitrum Sepolia parked until the Sodax work is done
- Date 2026-12-17 · Status: **decided by the Tech Lead 2026-12-17** (option A, through hana-id-decisions) · Branch: `docs/evm-preview-park-chains`
- **Decision.** Switching the EVM transaction preview on for OP Sepolia and Arbitrum Sepolia is parked until the Sodax
  work is done or a partner asks for it. This amends D1096's and D1102's order ("OP Sepolia now"). Both chains stay
  probe-only candidates; nothing in the code changes. The Arbitrum Sepolia Permit2 pin check (gate A4) stays parked
  with them, so the Tech Lead doesn't run that re-derive for now. Defaults accepted with it: sends to a Safe keep the
  amber "couldn't try" line (D1101 point 2); a mainnet preview stays with mainnet preparation; Polygon Amoy, BNB
  testnet and Sonic testnet come only when a partner asks.
- **Why.** Sodax runs on mainnets, where the preview doesn't run (D1126), so these two chains give Sodax nothing.
  Sodax is the first customer (D1126); the Tech Lead's time goes there first.
- **Rejected.** B, OP Sepolia now (the probe run and Permit2 re-derive would come before the Sodax work). C, both
  chains now (adds the Arbitrum gates A1 to A4 on top).
- Address impact: **none**.

Amends: D1096, D1102
