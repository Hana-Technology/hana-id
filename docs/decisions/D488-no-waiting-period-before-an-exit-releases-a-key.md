### D488. No waiting period before an exit releases a key
- Date 2026-11-09 · Status: **decided by the user 2026-11-09** · Source: `docs/hana-home-h6-design.md` section 4
- Decision: an exit releases the key with no waiting period.
- Options: (a) a delay on exit derives; (b) none.
- Why (b): a delay would cover only scopes with shared login off, needs a marker on every session and a two-visit Home flow,
  and would slow the rescue exactly when it's needed. The only real gain, time for a mass-harvest alarm, comes mostly from
  the counter (D487), without touching real users.

