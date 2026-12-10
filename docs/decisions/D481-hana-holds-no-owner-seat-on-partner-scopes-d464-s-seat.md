### D481. Hana holds no owner seat on partner scopes (D464's seat dropped)
- Date 2026-11-09 · Status: **decided by the user 2026-11-09** · Drops D464; D98's item 3 no longer needs a right to enable
  shared login at exit · Source: `docs/hana-home-h6-design.md` section 3
- Decision: D464's Hana owner seat is dropped. Hana has no owner rights over partner scopes. D464's note that the Hana
  council would hold the seat stays only as history.
- Options: (a) keep the seat; (b) drop it.
- Why (b): the seat's only purpose was proposing `SetAllowShared` at exit, which the exit client now makes unnecessary.
  Keeping it would leave Hana with `SetOwners` and `AddClient` proposal rights over partner scopes for no gain.
- Consequences: the build plan's open item 6 closes; readiness 9.11 closes, because there is nothing to word.


Amends: D98, D464
