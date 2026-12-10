### D785. Today's spend is read from the budget's own RateLimiter, read only, env-wide, amounts only
- Date 2026-11-12 · Status: decided while building 2026-11-12, confirmed by the user 2026-11-12 · Built: `apps/api/src/rate-limiter.ts` (`spent`), `apps/api/src/near/relay.ts` (`nearRelaySpent`)
- Decision: a new read-only `RateLimiter.spent(name, windowMs, now)` returns the window's total that `spend` counted (`budget:<name>@<start>`, '0' when none) on `near-relay:budget`, window `near-relay:day` (the UTC day the budget uses). The answer carries the total in yocto and the day; no per-app split (the per-app budgets stay in their own objects; the playbook's request logs answer "which app").
- Why: it is the number the budget refuses on, so the tile and the 503 agree; a new method on an existing Durable Object class needs no migration.
- Address impact: none.

