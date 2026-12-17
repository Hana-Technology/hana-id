### D1127. Sodax piece F: shared code, six networks, and the mainnet demo widened to Arbitrum
- Date 2026-12-17 · Status: **decided by the Tech Lead 2026-12-17** (relayed by the hana-id-decisions session, re-asked under D1126) · Branch: `docs/sodax-first-customer`
- **Decision.** Build Sodax piece F (D1078 decision 7) now: the shared code made general for many EVM networks, plus
  six networks: Arbitrum, Optimism, Polygon, BNB, Avalanche and Ethereum. The mainnet demo is widened to Arbitrum, so
  piece F can be tested with real funds under the demo's $9.99 cap; this amends D428's "Base and Stellar only" for
  Arbitrum alone, with Arbitrum's token list and prices (D429) and its hub-wallet and destination checks (D476, D492).
  Every network entry stays off until the two-person review (the Tech Lead and Mark Jones, D1078 decision 4). Each
  network's data is verified from the chain, not only from the Sodax SDK's config. The vault change gets its own
  security review. Hedera, LightLink, Kaia, Redbelly, Robinhood and HyperEVM are out for now.
- **Why.** Sodax is the first customer (D1126); its partners use these networks, and one network live in the demo lets the
  shared code be tested end to end with real funds under a small cap.
- **Rejected.** Waiting until a partner asks (no longer fits D1126); the shared code alone (nothing could be tested);
  all twelve networks (Hedera needs its own value rules, and several have no reviewed USDC).
- Address impact: **none**.

Amends: D428, D1078
