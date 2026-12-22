### D1226. Switching gas sponsorship on needs a gas rules check on each chain first, and again while it is on
- Date 2026-12-22 · Status: **decided by the Tech Lead 2026-12-22** · Branch: `docs/sponsor-gas-remeasure`
- **Decision.** a required step before switching EVM gas sponsorship on, on any chain: check whether the chain has Ethereum's Glamsterdam gas changes, and if so measure the cost model, the cancel cost and the caps again and correct them in a reviewed PR first; check again while it is on, and switch it off for a chain that upgrades. Sponsorship stays off; no code changes now (`docs/operations.md` "Gas rules check").
- **Why.** the gas figures were worked out before the upgrade; Sepolia and Hoodi have it, and any chain can adopt it later.
- **Rejected.** changing `op-fee.ts` or the caps now: sponsorship is off and neither chain it would run on shows the upgrade.
- Address impact: **none**.
