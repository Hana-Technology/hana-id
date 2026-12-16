### D1131. Sodax piece F plan accepted as recommended
- Date 2026-12-17 · Status: **decided by the Tech Lead 2026-12-17** (relayed by the hana-id-decisions session; all nine questions A) · Branch: `docs/sodax-first-customer`
- **Decision.** The piece F build plan (D1127) is accepted with every recommendation:
  1. One entry per source network and reading; a card shows only when the destination network's entry of the same
     reading is live too (amends D1080 point 2).
  2. The vault's list of the user's own addresses moves to the reviewed listing now.
  3. BNB ships with its coin only for now (no bridge entry for Binance-Peg USDC).
  4. Ethereum stays in, built last; it is dropped from the batch if its own code reads differently.
  5. dRPC is accepted as the second provider for Polygon and Ethereum, and the nine-network check runs in deploy-check.
  6. USDT is out of piece F.
  7. Wording: "Move USDC to {network}", "On {network}", short network names on the card (Arbitrum, Optimism, BNB
     Chain, Avalanche), and the demo lines read "Base, Arbitrum and Stellar".
  8. The demo's Arbitrum balance source is Offchain Labs' `arb1.arbitrum.io`.
  9. Same-network swaps on Arbitrum are allowed in the demo, as on Base (D492); the bridge becomes three-way (amends D476).
  For Sodax, S5 (Ethereum's different build), S6 (published spoke source) and S8 (BNB's Binance-Peg USDC) are added
  to the written questions. S7 is dropped: the Tech Lead decided on 2026-12-16 not to ask Sodax about upgrade keys or
  announcements.
- **Why.** Each option is the smaller, stricter one: both ends reviewed, no unreviewed token, one wording rule for every
  network.
- **Rejected.** One entry per network pair (56 of each); listing Binance-Peg USDC now; long network names; USDT now.
- Address impact: **none**.

Amends: D1080, D476
