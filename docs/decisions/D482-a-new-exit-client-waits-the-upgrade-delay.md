### D482. A new exit client waits the upgrade delay
- Date 2026-11-09 · Status: **decided by the user 2026-11-09** · Not built (batch H6) · Source: `docs/hana-home-h6-design.md`
  section 1
- Decision: a new exit client comes into force only after `governance_delay_ms` (72 h on mainnet), through
  `set_exit_clients`.
- Options: (a) the scope delay (`change_delay_ms`, at most 7 days); (b) the upgrade delay.
- Why (b): an exit client reaches every scope, including those that refused shared login. That is close to the power of an
  upgrade, so it gets the upgrade's delay.


Amends: D468
