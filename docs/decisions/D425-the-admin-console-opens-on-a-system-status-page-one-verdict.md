### D425. The admin console opens on a System status page: one verdict, the issues with what they affect, a tile per component
- Date 2026-11-06 · Status: **asked for by the user 2026-11-06** ("add some pages so there's a 'birds eye view' of the
  whole system, basically I can look at the page and feel confident that 'all systems operational' and 'no issues'.
  The page should also give warnings if issues found … an overview dashboard of our whole system and to check if all
  parts of system is up or down"); the checks, thresholds and wording decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) with the
  screenshots · Built: `apps/admin/src/status.ts`, `status-probes.ts`, `routes.ts` (`GET /api/status`),
  `ledger-cron.ts` (`ledger_cron.last_run`), `scripts/gen-wrangler.ts` (the new vars, `accountCrons`), `public/`
  (`statusPage`, the Overview nav), `test/status.test.ts`, `test-spa/status.test.ts`, `test-spa/preview-status.ts`;
  `apps/api/src/system-status.ts` (`AdminRpc.systemStatus`); `apps/console/src/staff-rpc.ts` (`StaffRpc.health`),
  `cron.ts`, migration 0003 (`cron_runs`); `apps/email-issuer/src/directory-rpc.ts` (`DirectoryRpc.health`);
  `apps/watchdog/src/status.ts` (`build`); console-core `health.ts` · Extends D420 (its UI principles), D380 (the call
  budget), D406 (the build ids), D417 (free tiers) · Number note: D425 was the next free number on `origin/develop`
  (D424 the highest); renumber at the merge if another branch took it
- Decision:
  1. **The landing page.** `/` (nav **Overview → Status**, first) is the System status page; Organisations moved to
     `/orgs` only. A verdict banner, "All systems operational" (green) only when every check answered and passed, else
     "N issues" (amber, or red with a critical one), when it was checked and how many checks passed; the issues,
     critical first, each with what it affects in plain words, since when (the source's own time when it has one,
     else "first seen" by the isolate), the component, what to do, and the screen or playbook; then one tile per
     component in seven groups, and what isn't measured yet with how to check it meanwhile.
  2. **Unknown is never green.** Five tile states: OK, Warning, Critical, Unknown (grey, dashed) and Not measured
     (outlined). A check that should have answered and didn't is Unknown and always behind an issue: its own, or the
     single failure that hid it (a watchdog that can't be read is one critical issue, not six), so the verdict can't
     be green while anything is unknown. Not measured (nothing can see it yet, or the piece isn't in this env) is not
     an issue.
  3. **Reuse, don't re-derive.** The contract tile is Security & monitoring's own `findingsOf` (governance part, same
     severities); the watchdog's checks, alerts, heartbeat, channels and relayer reading come from its `/status`; the
     build comparison is `deploy-check`'s, from the same public endpoints. Three new read-only methods answer each
     Worker's own state in one call: `AdminRpc.systemStatus` (build, hot-D1 probe, the Google-key sync's runs, the
     notice backlog, the pool keys, the governance snapshot), `StaffRpc.health` (build, D1 probe, hourly cron run, the
     member-notice backlog, LOGOS) and `DirectoryRpc.health` (build, D1 probe), each authenticated as its entrypoint's
     other methods and answering no user data. The watchdog's `/status` gains `build`.
  4. **What runs record their last run.** The console's hourly cron writes `cron_runs` (migration 0003) and the admin's
     15-minute cron `ops.state` `ledger_cron.last_run` (a query on its open connection: no call of D380's 40); the API's
     15-minute run was already recorded (`issuer_key_sync_runs`). A cron is amber after 2 intervals + 5 min and red
     after 6; the watchdog keeps its own silence rule (2 intervals, red).
  5. **Within the Free plan.** A cold read makes 19 outbound calls (20 with the Access certs fetch of a cold isolate)
     and 3 Worker invocations, every source in parallel with a 5 s deadline; the answer is kept 30 s in the isolate and
     concurrent misses share one read, so refreshes cost nothing. No cron does more work. Free-tier usage that needs
     Cloudflare's GraphQL or SendGrid's stats is shown as Not measured (no new token without the user, D417), listed in
     `docs/mainnet-readiness.md` 5.12; the account's cron triggers are counted from the manifest by `gen` (5 of 5 on
     sandbox-dev is green, "full").
- Thresholds chosen (to confirm): a Worker slower than 2 s amber, no answer in 5 s red; a D1 query over 1 s amber;
  NEAR's final block 2–10 min old amber, over 10 min red (the fallback only ever amber); blocking notices waiting over
  15 min amber, over 1 h red; the relayer at the watchdog's own warn and critical lines, a reading older than 30 min
  amber; settlement's oldest event over 2 h amber; a cron run using 38 or more of its 40 calls amber.
- Why: until now "is everything fine?" meant opening Security & monitoring, Feed and notices, the Cloudflare dashboard
  and `deploy-check` in turn; a stale bundle (2026-11-05) or a silent cron was found only by its symptoms.
- Rejected: probing from the admin's cron and showing the last result (its 40-call budget, D380, and staler answers);
  an API token for Cloudflare's GraphQL now (a new secret on the personal account: the user's call, D417); counting
  Not measured as an issue (the page would never be green); the watchdog doing the probes (it's on its own account to
  stay independent, D86, and alerts, where this page only shows); auto-refresh (a page that redraws while read; Check
  again reads on demand).


Superseded by: `apps/admin/src/status.ts`, `status-probes.ts`, `scripts/gen-wrangler.ts`: One NEAR RPC tile, a line per endpoint the API can use plus a separate `rpcFallback`; red only when none serves the API, or the serving one is stuck, or both `rpc` and `rpcFallback` are down; else amber (D435's note, 2026-11-09) (was: D425: System status probes `rpc` and `rpcFallback`, two tiles; the primary down is red. D435: the admin keeps those two)
Superseded by: `apps/admin/src/status.ts`, `apps/api/src/usage/neon-compute.ts`: With `usage.neonPlan` it opens no ledger connection: the crons hand the API what it shows (`AdminRpc.neonWake`, `systemStatus`'s `neon`) (D872) (was: D425: the System status page reads the crons' records, partitions and settlement from the ledger itself)
