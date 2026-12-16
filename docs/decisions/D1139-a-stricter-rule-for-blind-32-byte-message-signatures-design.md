### D1139. A stricter rule for blind 32-byte message signatures: design first
- Date 2026-12-17 · Status: **decided by the Tech Lead 2026-12-17** (relayed by the hana-id-decisions session) · Branch: `docs/sodax-solana-sui-mainnet-answers`
- **Decision.** Design a stricter rule now for a plain message signature over 32 unreadable bytes (Sodax authorises hub-wallet
  actions such as withdrawals that way on its MPC-relay chains, Monad among them, and our window ties such a message to
  no chain or app, so even a test app isn't refused). Design only; any new wording goes to the Tech Lead before it
  is built.
- **Why.** A blind 32-byte signature can move funds; the exposure is small today but grows with Sodax's newer chains.
- **Rejected.** Leaving it and only noting it in the security doc.
- Address impact: **none**.

Amends: D1134
