### D921. The next sandbox-dev deploy waits for Neon's monthly allowance to reset (amends D920's deploy timing)

- **Date:** 2026-11-25 · **Status:** decided by the Tech Lead (their word below); docs only, nothing built or deployed
  · **Amends:** D920 (the deploy "from 2026-11-26"); its readiness half stands.
- **What changed.** Asked for the Neon figure the deploy needs, the Tech Lead read from Neon's console: "98% of
  monthly compute allowance used". On the free plan (D417; 100 compute-hours a month, `docs/operations.md` "Neon
  compute on the free plan", D872) that leaves about 2 hours, likely gone within a day whether or not anything is
  deployed. At 100% Neon suspends the database until its next period: logins, wallets and partner apps keep working;
  usage records (lost), the security feed and watcher emails, gas settlement, reports, statements and the console's
  Usage and Statements pages stop until the reset.
- **Why not deploy on the 26th.** The deploy includes the usage ledger's migration, which must be applied before the
  API: with Neon suspended it can't run and the deploy stalls halfway; and a deploy spends the remaining hours faster.
- **The options put:** A, wait for the reset and then deploy (recommended); B, pay for Neon for a month (the Tech
  Lead's personal account, D417: not without asking); C, deploy on the 26th anyway, first thing.
- **The Tech Lead's word:** "A".
- **Decided:** no deploy until Neon's allowance has reset. The reset date is to be read from Neon's console (the
  period's end; probably 2026-12-01, not confirmed). `develop` stays frozen at `7243d2af` and both demos stay as they
  are until then; work keeps going into `next`, and the deploy holds whatever is merged and reviewed by that date.
  Still required then: the Tech Lead's "go ahead deploy", `verify --full` on the deploy commit, and the migrations
  applied by the Tech Lead. The deployed admin Worker keeps its hand-set 30-minute trigger until that deploy.
- Address impact: **none** (docs only).

