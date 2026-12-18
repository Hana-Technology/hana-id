### D1178. Mainnet network labels in the approval window
- Date 2026-12-18 · Status: **decided by the Tech Lead 2026-12-18** (relayed by the hana-id-decisions session, after PR 561's review) · Branch: `feat/solsui-mainnet-m3d-vault-solana`
- **Decision.** The approval window names a Solana mainnet send's network "Solana mainnet" (and, from M3e, a Sui
  mainnet send's "Sui mainnet"). Devnet and testnet keep "Solana (test network)" and "Sui (test network)". The staff
  mainnet demo's red real-money banner stays as it is. The row follows the approval context's network
  (`summary.ts` `solanaNetworkLabel`), for the plain send and the token send.
- **Why.** PR 561's review: with Solana mainnet open to the window, the row still said "Solana (test network)" next to the red banner. The banner already says it is real money, so the row only needs to name the network.
- **Rejected.** "Solana (real money)" (the M3 plan's section 7 proposal; the banner already says it) and "Solana" alone (it would not tell mainnet from the test network).
- Address impact: **none**.
