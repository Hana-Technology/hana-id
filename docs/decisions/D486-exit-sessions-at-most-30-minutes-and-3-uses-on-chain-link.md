### D486. Exit sessions: at most 30 minutes and 3 uses on chain; `link_jwt` refused
- Date 2026-11-09 · Status: **decided by the user 2026-11-09** · Not built (batch H6) · Source:
  `docs/hana-home-h6-design.md` section 2
- Decision: the contract limits an exit session to 30 minutes and 3 uses, and refuses `link_jwt` on it.
- Options: (a) these limits; (b) none.
- Why (a): they stop exit becoming a general login route, and 2 or more uses are needed to retry an MPC failure. They don't
  stop a compromised page.

