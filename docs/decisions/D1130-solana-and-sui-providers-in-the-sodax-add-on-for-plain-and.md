### D1130. Solana and Sui providers in the Sodax add-on, for plain and token sends
- Date 2026-12-17 · Status: **decided by the Tech Lead 2026-12-17** (relayed by the hana-id-decisions session; Q5 of the Sodax list, D1129) · Branch: `docs/sodax-first-customer`
- **Decision.** Build Solana and Sui wallet providers into `@hana-id/sodax` now, as it has for EVM and Stellar, so
  Sodax partner apps can use a Journear user's Solana and Sui wallets. This lifts D1104's deferral. It covers plain
  sends and token sends only: Sodax swaps on Solana and Sui stay refused until each has its own reviewed-program
  review. Solana and Sui stay switched off in every env until their own switch-on.
- **Why.** Sodax is the first customer (D1126), and its partners' apps find wallets per chain; without these providers
  a Journear user has no Solana or Sui wallet there.
- **Rejected.** Keeping D1104's deferral; adding Sodax swaps on Solana and Sui at the same time (they need their own
  program review first).
- Address impact: **none**.

Amends: D1104
