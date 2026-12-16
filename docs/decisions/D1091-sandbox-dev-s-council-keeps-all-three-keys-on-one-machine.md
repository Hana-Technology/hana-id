### D1091. sandbox-dev's council keeps all three keys on one machine; mainnet needs one real person per member
- Date 2026-12-16 · Status: **decided by the Tech Lead 2026-12-16** (relayed via the hana-id-decisions session: option C,
  keep it as is) · Branch: `docs/sandbox-dev-council-keep`
- **Decision.** sandbox-dev's 2-of-3 council stays as set up by `council-setup`: all three member keys stay in
  `.secrets/sandbox-dev/council/` on the one machine that deploys, and no member changes. On sandbox-dev the two-person
  rule for contract upgrades and owner calls is therefore a habit, not something the keys enforce. Mainnet is
  unchanged: each council member is a different real person holding their own key (a Ledger, never on disk, D81).
- **Why.** sandbox-dev is a testnet environment with throwaway accounts; per-person members there would add setup for
  2–3 people now without protecting real funds. The deploy console investigation (2026-12-16) found the single-machine
  keys; this records that it is known and accepted.
- **Rejected.** One member per real person on sandbox-dev now (practises the two-person rule before mainnet; needs
  each person's own testnet account and `council:replace-member`). Doing it at the move to the company accounts (not
  chosen either; it can be raised again then).
- Address impact: **none**.
