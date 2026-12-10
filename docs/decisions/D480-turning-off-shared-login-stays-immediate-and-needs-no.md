### D480. Turning off shared login stays immediate and needs no remaining Google client (D460 dropped)
- Date 2026-11-09 · Status: **decided by the user 2026-11-09** · Reverses the user's D460 and D98's item 4 · Source:
  `docs/hana-home-h6-design.md` section 3
- Decision: D460 is dropped. `disable_shared_login` keeps working unchanged (neither removed nor a stub), turning shared
  login off stays immediate, and it needs no remaining Google client. `remove_client` of the last Google client keeps
  today's rule.
- Options: (a) keep D460 (the scope's delay, a remaining Google client); (b) drop it.
- Why (b): the exit client (D468) covers users, so the delay no longer protects anyone, and a delayed turn-off would break
  an existing defence: owners answer a new shared client by turning shared login off first, and a delay of the same length
  can't land first.
- Falls away: the delayed turn-off, Home's notice of a pending turn-off, the caller changes (`validate.ts`,
  `SAFETY_METHODS`, the console) and the partner notice.


Amends: D98, D460
