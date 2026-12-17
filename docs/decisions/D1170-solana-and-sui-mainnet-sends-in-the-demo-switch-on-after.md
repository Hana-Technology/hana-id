### D1170. Solana and Sui mainnet sends in the demo: switch-on after D1165, an 80% swap floor, the price table's date kept, every demo app
- Date 2026-12-17 · Status: **decided by the Tech Lead 2026-12-17** (relayed by the hana-id-decisions session; all four of the M3 plan's questions, option A) · Branch: `docs/d1169-m5-sui-deposits`
- **Decision.** For SOL and SUI prices and the cap in the staff mainnet demo (stage A2, part M3):
  1. Solana and Sui are switched on in sandbox-dev (devnet and testnet) only after D1165's check, that a test send is
     not really a mainnet send, is live. D1137 point 3's wording is corrected: the accepted risk was bounded by the
     wallet's mainnet balance, not the $9.99 cap, because a send that claims a test network is never valued; D1165
     closes it before switch-on.
  2. A swap must return at least 80% of the value sent, checked only when both prices are live.
  3. The price table keeps its 2027-01-28 expiry; SOL and SUI join the same review.
  4. Every demo app may have Solana and Sui mainnet sends; each still needs the staff switch (D428).
- **Why.** Sodax is the first customer (D1126); the order closes the risk before any Solana or Sui wallet is used, and
  the floor and the shared review keep the demo's money bounds as they are for Base, Arbitrum and Stellar.
- **Rejected.** Switching on sooner with two test-network providers until D1165 is live; no swap floor; moving the
  table's date; the Sodax demo only.
- Address impact: **none**.

Amends: D1137
