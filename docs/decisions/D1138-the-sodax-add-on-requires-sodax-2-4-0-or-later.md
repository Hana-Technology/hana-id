### D1138. The Sodax add-on requires Sodax 2.4.0 or later
- Date 2026-12-17 · Status: **decided by the Tech Lead 2026-12-17** (relayed by the hana-id-decisions session) · Branch: `docs/sodax-solana-sui-mainnet-answers`
- **Decision.** `@hana-id/sodax` requires `@sodax/types` 2.4.0 or later (peer range `^2.4.0`), as PR 495 shipped it.
  Partners still on Sodax 2.2 or 2.3 must move to 2.4.0 to use the add-on.
- **Why.** Sodax and the sample partner are on 2.4.0; one tested version is simpler to support.
- **Rejected.** Keeping 2.2 to 2.4 (the review found the code would work on them, but only 2.4.0 is tested).
- Address impact: **none**.

Amends: D1134
