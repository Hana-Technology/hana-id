### D1140. The upgrade check prints a notice when the owner Safe's counter or Stellar's last-change marker moves
- Date 2026-12-17 · Status: **decided by the Tech Lead 2026-12-17** (relayed by the hana-id-decisions session) · Branch: `docs/sodax-solana-sui-mainnet-answers`
- **Decision.** The Sodax upgrade check (`scripts/check-reviewed-programs.ts`) records the owner Safe's transaction counter
  (`nonce`) on Sonic and Base, and Stellar's last-change marker (`lastModified`), and prints a notice for a person to
  read when either moves. It does not fail the check. This catches a change-and-change-back inside one transaction
  that a point-in-time read misses.
- **Why.** The Safe transacts routinely (its counter was 449 on Sonic), so failing would block every run; a notice keeps a person informed.
- **Rejected.** Failing the check on any move; not watching the counter.
- Address impact: **none**.

Amends: D1078
