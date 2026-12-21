### D1197. Sonic support: networks, preview, sponsorship, demo
- Date 2026-12-21 · Status: **decided by the Tech Lead (2026-12-21, the Sonic plan's questions)** · Branch: `feat/sonic-s1-network`
- **Decision.** The Tech Lead's answers of 2026-12-21 to the Sonic plan's questions:
  1. **Sonic Blaze testnet (57054) is removed** (question 1, A). It no longer runs. It leaves the test-chain allowlist, the coin table and both sponsor chain lists, so a test app now refuses it like any chain Journear doesn't know.
  2. **Where the preview runs** (question 2). It runs on Sonic testnet (14601). It also runs on Sonic mainnet (146), but only in the staff mainnet demo's windows, for the swaps that start on Sonic (item 5). This amends D976 decision 1 (the preview on test networks only) for the staff mainnet demo alone. The Sonic mainnet part is planned with piece S6 and gets its own independent security review.
  3. **Permit2 on Sonic testnet** (question 3, A). The Tech Lead deploys the standard Permit2 on 14601 (one testnet transaction), and we prepare the exact command. After that it is pinned as on other chains.
  4. **Sponsorship caps on Sonic testnet** (question 4, A). The same as Base Sepolia's, counted in test S:
     - 1 S a day for the env and 0.5 S per app, with a top-up line at 2 S;
     - a fee cap of 5 gwei and 300,000 gas a send;
     - 30 sends per user a day, 2,000 per app, 5,000 for the env, and 60 a minute;
     - sponsorship on Sonic testnet stays off until the Tech Lead switches it on.
  5. **The staff mainnet demo and Sonic** (question 5, B). The demo supports Sodax swaps that start on Sonic mainnet. A design study comes first (piece S6).
  6. **A real send on Sonic testnet** (question 6, A). The Tech Lead tries one send from the sample partner app set to chain 14601. The product doesn't change.
  7. **Wording** (question 7, A). Approved as proposed:
     - the window keeps "Sonic (test network)" and the coin "S";
     - the explorer link name is "SonicScan (testnet)";
     - staff screens say "test S" where Base Sepolia says "test ETH", and the tile is "Gas sponsorship (Sonic testnet)";
     - the developer error reads "…only for calls that send no coins".
- **Why.** Blaze's RPC no longer resolves, no provider serves it, and its explorer link now belongs to 14601, so keeping it would let a test app sign for a network nobody can use. The preview on Sonic mainnet is limited to the staff demo's own windows because that is the one place a user signs on Sonic for real money. Deploying the standard Permit2 is one testnet transaction, and it keeps the preview's pinning rule the same on every chain. Base Sepolia's caps are already reviewed, and S on testnet has no value. A swap that starts on Sonic is a different transaction from the deposits the demo reads today, so it needs its own design first.
- **Rejected.**
  - Keeping Blaze listed.
  - Keeping the preview off Sonic mainnet entirely, or turning it on for every Sonic mainnet window.
  - Teaching the preview "no Permit2 on this chain", or no preview on Sonic testnet.
  - Other sponsorship caps.
  - A Sonic choice in the hosted demo.
- Address impact: **none**. An EVM address is the same on every EVM chain, and no path or key derivation changes.

Amends: D976
