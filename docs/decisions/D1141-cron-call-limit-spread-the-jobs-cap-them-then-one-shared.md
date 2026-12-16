### D1141. Cron call limit: spread the jobs, cap them, then one shared budget of 40 calls with the safety checks first
- Date 2026-12-17 · Status: **decided by the Tech Lead 2026-12-17** (relayed by the hana-id-decisions session; all six questions A) · Branch: `docs/sodax-solana-sui-mainnet-answers`
- **Decision.** The API Worker's cron runs stay within Cloudflare's free-plan limit of 50 outside calls per run:
  1. Both phases. First, spread the jobs over minutes of the existing trigger (sandbox-dev is at 5 of 5 triggers),
     cap the key-change and usage jobs, and add a recount test that fails when anyone adds a call. Then one shared
     budget per run, with the safety checks (owner allowance, relay funds) first and backlogs taking what is left.
  2. Stay on the free plan; no Workers Paid.
  3. Late passkey outcomes are skipped on the 8 busiest minutes of each hour.
  4. Key-change transactions are capped per run.
  5. The usage roll-up (PR 496) merges now; it adds one call.
  6. The budget is 40 of the 50 calls, leaving 10 spare.
- **Why.** The worst case reached 69 calls at minute 0 and 57 at the quarter hours; when the limit is hit, the jobs
  at the end are cut, and a hung provider could cut a safety check with only a misleading log.
- **Rejected.** Spreading the jobs only; paying for Workers Paid; a smaller cap for late outcomes on busy minutes;
  giving key changes a whole minute; holding PR 496; a budget of 45.
- Address impact: **none**.

Amends: D1097
