### D1165. Solana and Sui test sends in a demo build are checked against the two mainnet providers
- Date 2026-12-17 · Status: **decided by the Tech Lead 2026-12-17** (relayed by the hana-id-decisions session), option A · Branch: `docs/d1165-test-sends-mainnet-check`
- **Decision.** Once the two mainnet providers are in (M2), each Solana devnet and Sui testnet request in a demo build
  also asks both mainnet providers whether it is really a mainnet transaction. It is refused if either says yes or
  can't answer (fail closed). For Solana, the check is whether the blockhash is current on mainnet; for Sui, whether
  the coins exist on mainnet at those versions for that sender, as the plan says. It is built as piece M2g, stacked on
  M2e.
- **Cost.** About two more calls per provider on each test-network request in a demo build (about 0.3 s, in
  parallel), and a test send fails while a mainnet provider is down.
- **Why.** It closes D1137 point 3's accepted risk without a second test-network provider.
- **Rejected.** B, keeping D1137 point 3's accepted risk as it was.
- Address impact: **none**.

Amends: D1137
