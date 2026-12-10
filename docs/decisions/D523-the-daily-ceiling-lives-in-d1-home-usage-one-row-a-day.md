### D523. The daily ceiling lives in D1 `home_usage` (one row a day), counted atomically; 80% is a log line for now
- Date 2026-11-09 · Status: confirmed by the user 2026-11-09 · Built on `feat/hana-home-h3` (migration 0018, `home/login.ts` `countHomeDerive`, `homeDerivesPerDay`) · D98 item 11, D85
- Decision: one statement (`INSERT … ON CONFLICT DO UPDATE … WHERE derives < ?`) both counts and refuses at the ceiling, so concurrent isolates can't overshoot; the ceiling is `HOME_DERIVES_PER_DAY` (default 500). D1 failing refuses the derive (fail closed). Reaching 80% writes a `warn` log line `home_derives_high` once a day (the first request to cross it).
- Why not the rate limiter object: this count is the budget H11's statement reads; it should be queryable and survive DO eviction. A `security_events` kind would make the alert an email, but needs another rebuild (`security_events` CHECK) and admin work: left out of H3, raised here.
- Confirmed with a real alert: the log line is replaced by a `security_events` kind, D541.

