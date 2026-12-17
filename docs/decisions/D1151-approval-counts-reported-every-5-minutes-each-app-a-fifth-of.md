### D1151. Approval counts: reported every 5 minutes, each app a fifth of the env's budget
- Date 2026-12-17 · Status: **accepted by the Tech Lead 2026-12-17** (option A, through the decisions session) · Branch: `feat/sodax-usage-approvals` · Amends D1144
- **Decision.** The vault reports its approval counts every 5 minutes instead of every minute, and at once when the
  page is hidden or closes (best effort, as before); at most 20 reports an hour a tab. The API's per-session window is
  40 reports an hour (two tabs). Each app gets a fifth of the env's daily rows budget instead of a tenth: 100 000 rows
  read and 2 000 written a UTC day at the env's 500 000 and 10 000; a session a fifth of its app's (20 000 and 400). The
  env's window stays the last breaker (5 full apps reach it).
- **Why.** The reviewer measured 185 to 500 reports a day per app at a tenth with one report a minute, so a busy app
  like Sodax would lose counts by midday UTC. Five times fewer reports and twice the share give about 10 times the
  active users per app, within the same env budget (a tenth of D1's free tier, D417).
- **Rejected.** Keeping the budgets and stating the ceiling (a busy partner would lose counts every day). Cutting the
  SQL's cost further (the triggers were already cut to about four reads a member; more would weaken the checks).
- Address impact: **none**.
