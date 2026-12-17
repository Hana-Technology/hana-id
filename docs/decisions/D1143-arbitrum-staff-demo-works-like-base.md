### D1143. Arbitrum staff demo works like Base
- Date 2026-12-17 · Status: **decided by the Tech Lead 2026-12-17** (answer A, relayed by the hana-id-decisions session) · Branch: `feat/sodax-f3-demo-arbitrum`
- **Decision.** The staff mainnet demo signs on Arbitrum (42161) exactly as it does on Base, now. The per-env switch,
  the $9.99 cap and every check are the same: the price table, the hub wallet and intent checks (with Arbitrum's relay
  id 23), same-network swaps and the three-way USDC bridge (D1131 points 8 and 9). The demo doesn't wait on
  Journear's review of Arbitrum's Sodax entries. That review still gates the partner card: no partner app shows
  Arbitrum's card until the Tech Lead signs Arbitrum's entries and the destination's entry of the same reading is
  live, as for Base. The vault names Arbitrum to the SDK only from SDK 0.9.0 (`MAINNET_DEMO_ARBITRUM_SDK_MIN`):
  sdk-v0.8.0's check drops an event naming it, so an older SDK is told Base alone and keeps the demo on Base.
- **Why.** Staff can try Arbitrum now under the same bound as Base. The demo is staff-only, on test keys in a dev
  testnet env, with every request asked in the popup. The review protects partner users' plain-language card. The demo
  never shows that card.
- **Rejected.** Keeping Arbitrum refused in the demo until its entries are signed. The first F3 build did this, with a
  per-route gate. It would have held staff testing behind the signature for no added protection on the demo, whose
  checks are Base's.
- Address impact: **none**.

Amends: D1127
