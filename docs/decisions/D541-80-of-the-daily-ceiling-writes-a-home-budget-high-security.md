### D541. 80% of the daily ceiling writes a `home_budget_high` security event (amends D523)
- Date 2026-11-09 · Status: **decided by the user 2026-11-09** · Built on `feat/hana-home-h3` (migration 0018, `noteBudgetHigh`, playbook `home-budget-high`)
- Decision: when a day's derives reach 80% of the ceiling the API writes one `security_events` row of kind `home_budget_high` (a fixed id per day; counts only, no `sub`, path or scope), shown in the admin's Security & monitoring and emailed by its existing feed. No new cron (D417). It replaces D523's log line.
- Note 2026-11-10: filling the 20% share (D540) raises no alert of its own. Accepted: with links open that share is empty, and where it applies the derives also count in the total, so real demand still reaches the 80% alert; a refused stranger costs nothing.

