### D736. Limits and a daily NEAR budget, in the RateLimiter objects; two security event kinds (proposed)
- Date 2026-11-11 · Status: as D730 · Built: `relay.ts` (`quota`, `reserveBudget`, `settleBudget`), `relay-funds.ts`,
  migration 0020, `console-core` `SECURITY_EVENT_KINDS`
- Decision: per IP 30 relays / 10 activations a minute (the app gate's window); per sender `perSenderPerDay` (100;
  sandbox-dev 50); per user 200 relays and 5 activations a day (later 2, the directory's user); per app 120 a minute and
  `perAppPerDay` (5000; sandbox-dev 2000) and `activationsPerAppPerDay` (200) a day; across the env `relaysPerDay`
  (20000; sandbox-dev 10000) and `activationsPerDay` (1000); the per-IP windows hold across every app (window names
  without the app id); each per-app cap and the per-app budget `appDailyBudgetNear` (1) must be below the env's (the
  schema and the parser refuse otherwise; after the security review of 2026-11-11); a later window's refusal gives the earlier back. The env's budget `dailyBudgetNear` (5) is an
  amount counter (`RateLimiter.spend`): a relay reserves (inner gas + 5 Tgas) × gas price, an activation 100 Tgas × gas
  price + its amount, then gives back the difference to what burnt (all of it when nothing executed). Past 80%:
  `near_relay_budget_high` (one a day); hourly, the account below `lowBalanceNear` (2) or missing:
  `near_relay_balance_low`. No D1 counter; 0020 only adds the two kinds. Not in the app's relay quota or the usage
  ledger (not billed).
- Address impact: none.

