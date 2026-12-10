### D483. An exit client can be removed at once by the council and is then retired forever
- Date 2026-11-09 · Status: **decided by the user 2026-11-09** · Not built (batch H6) · Amends D468's "under a timelock",
  for removals only · Source: `docs/hana-home-h6-design.md` section 1
- Decision: the council can remove an exit client immediately. A removed client is retired forever (an `#exit` marker, as
  `RETIRED_SHARED`), so it can never be claimed again.
- Options: (a) immediate; (b) under the timelock, as D468's wording had it.
- Why (a): it is the only way to stop a compromised Home without pausing every partner, and a removal can't steal
  anything.


Amends: D468, D474
