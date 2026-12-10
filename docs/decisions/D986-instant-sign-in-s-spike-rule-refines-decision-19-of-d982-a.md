### D986. Instant sign-in's spike rule (refines decision 19 of D982): a held report stops only that one record; the environment switches itself off only on a signal that grows with traffic

- **Decided:** the Tech Lead approved this on 2026-12-08 ("go with your recommendation"), after PR 246's review showed
  the earlier hold rule (D982, "decision 19's mechanism refined") could be tripped cheaply (one account in 11 scopes;
  4 accounts in 3 scopes). What decision 19 is for is unchanged: a burst of "this isn't my address" reports must stop
  early addresses being trusted before staff look, and staff resolve each disputed record by a playbook.
- **The rule** (`apps/api/src/fingerprints/withdraw.ts`). Every measure is per scope and per hour, and counts
  **distinct wallets**, never requests: "looked up" is the wallets whose lookup in the hour **returned an established
  record** (`COUNT(DISTINCT user_id)` on `wallet_lookups` with `chains` not empty; since the re-review, A1: a lookup
  that found nothing never counts); "reporting" is the wallets whose established record (`on_chain` or
  `confirmed`) was reported (a `pending` row's report never counts).
  1. **Held reports, per scope.** Past max(5, 1% of the wallets looked up) reporting wallets, the scope's reports
     are held: each later report there turns **that one record** `disputed` (recoverable by staff; nothing is erased)
     instead of withdrawing it, and staff get one alert. Holding does **not** stop lookups or confirms: everyone
     else's early addresses keep working, so an abuser can only take away their own early display.
  2. **The environment switches itself off** only when at least **3** scopes are **spike scopes** in the same hour. A
     spike scope has at least **50** wallets looked up, at least **2** reporting wallets, and reporting wallets at
     least **10%** of those looked up. Then every scope's reports are held (`*`), the switch goes off (lookups answer
     no, nothing new is sent to pages), and staff get one alert. The old fixed "3 scopes held" rule and the
     env-wide sum are gone.
  3. **Staff can always switch it off by hand**, as before (`instant-signin:off`).
- **Why these numbers.** 50 wallets looked up keeps a quiet scope (a test app, an app the attacker controls) from
  counting at all; 10% is far above the background of real "not my address" reports and well within what a faulty
  vault or Passport Home release produces (it misreports for every wallet that signs in); 3 scopes because a faulty
  release shows in every busy app at once, while an attacker must reach 10% of real traffic in three apps.
- **What an attacker needs now** (corrected 2026-12-08 after PR 246's re-review, A1: the first text counted lookups
  that found nothing, which ~45 throwaway accounts could fill with one cheap lookup each). Exactly what the code
  guarantees: a scope counts towards switching the env off only when, in one hour, **at least 50 distinct wallets
  whose lookup returned an established record** (a record written on chain, which took that wallet a full sign-in
  and a relayed write; a lookup that found nothing counts for nothing) and **at least 10% of them (and at least 2)
  reported their established record**. Raw lookups beyond the wallets that made them change nothing (one wallet per
  account and scope). So: in **quiet** scopes the attacker brings the floor themselves: about 50 wallets of their own
  with established records in each of 3 scopes (≈150 established wallets; at least 50 accounts, one wallet per scope
  each), each looking up within the hour, 5 of each 50 reporting. In scopes with **real traffic**, real lookups fill
  the floor and the attacker needs only reporters: 10% of the scope's established-wallet lookups in the hour (for a
  scope with 45 real ones, 5 accounts of their own), in each of 3 such scopes. That second case is the honest cost in
  busy environments, and it is the same signal a faulty release gives. Below that they can only hold reports in a scope (6 accounts
  in a quiet scope), which disputes their own records and nobody else's. Tested: one account in 11 scopes, 4 accounts
  in 3 scopes and 6 accounts in 3 quiet scopes (with lookups inflated to the budget) never trip the env, and each only
  disputes its own records.
- **Accepted cost, stated plainly:** in a **quiet** environment (fewer than three apps with 50 wallets signing in an
  hour), a faulty release is held and alerted, not switched off automatically, until staff act. Records already
  `confirmed` keep being shown until then; held records are recoverable.
- **Count and decide are one step:** each report inserts its counted log line, counts, and moves the row in one D1
  batch (one transaction); a lost compare-and-swap takes its log line back and reads the row again once. Twenty
  reports at once in a scope withdraw at most the threshold (a `{ retry: 0 }` test).
- **What "release" means now:** `instant-signin:release <scope>` removes the scope's held-reports state, so the
  next reports are withdrawn again; it is refused while any record of the scope is still `disputed` (resolve them
  first with `instant-signin:resolve-disputed`). `instant-signin:on` releases the env's (`*`) state and is refused
  while any record anywhere is disputed; the check is inside the write, so a record disputed in between leaves
  nothing written. Status shows "reports held (each later report disputes only its own record)".
- **Rejected alternative:** counting by person across scopes (so one person in many apps counts once). Rejected
  because it needs a new id linking a person across apps, which the design keeps apart on purpose (D982).
- **If a further choice was needed, the safer reading was built:** a `pending` row reported while its scope's reports
  are held becomes `disputed` too (rather than deleted), and the env's spike count includes the reporting scope.
- **2026-12-08, from PR 246's re-review (A4), inside what the Tech Lead approved above (holding is automatic and
  costs other users nothing):** reports held in **2 or more scopes within an hour** hold every scope's reports (`*`)
  **without** switching anything off: each later report anywhere disputes only its own record; lookups and confirms go
  on for everyone; staff get one alert (`fingerprint_withdrawals_held`, level `all_scopes`); staff release it with
  `instant-signin:release '*'` (refused while any record is disputed) or `instant-signin:on`. The spike rule still
  switches the env off even when `*` is already held. **Residual:** before any hold starts, up to max(5, 1% of the
  wallets looked up) reports per scope are final (`withdrawn`), and with the low signal at most that many in each of
  two scopes; an attacker tripping it disputes only their own records. Also from the re-review: `resolve-disputed
  --as restored` puts a formerly confirmed record back to `on_chain`, never straight to `confirmed` (A2), and has a
  per-wallet form (`--support-id`); the staff commands' audit lines count their records inside the write.
- **2026-12-09, from PR 246's final check:** reports a wallet's owner made **on purpose** are resolved as `withdrawn`,
  never `restored`: withdrawing costs only that person and uses up their wallets, while restoring would let the same
  ~12 wallets hold every scope again each hour. `restored` is only for a faulty release that has been rolled back.
  `instant-signin:resolve-disputed … --release` resolves and releases in one transaction (both audit lines), and
  `instant-signin:release '*'` (like `instant-signin:on`) releases every hold, the env's and every scope's: releasing
  only `*` would be undone at the next report while two scope holds are still fresh.
- **2026-12-09, from PR 246's re-check:** no hold goes without the operator seeing it: `instant-signin:on` names the
  holds it releases in its dry run and its result, and a `*` release's audit line names the holds removed, read inside
  the same INSERT (before the DELETE). `resolve-disputed <scope> --release` is refused when the scope has no hold of
  its own (its records were disputed only under `*`), at the dry count and in the write (every statement needs the
  hold), so it never says "released" when nothing was: use `'*'` instead.
- **2026-12-08, the API side of the Tech Lead's call recorded as D988 point 1** (the sign-in window shows early
  addresses for every app once the env's switch is on; a partner page gets them only from an app that opted in):
  GET /v1/app's vault read adds `instantSignin: true` (the env's switch alone) beside `earlyAddresses` (app and env),
  from the same statement, both absent when off or without migration 0040. Lookup and confirm already checked only
  the env's switch, so they serve every app. A withdrawal with `sentToPage: true` or a discard report from an app that
  hasn't opted in is impossible and refused quietly (the same answer, nothing written). Budgets: every app's sign-ins
  now look up when the env is on; the per-app budget (twice the app's plan `per_minute` a minute) still fits, since
  the window makes one lookup per sign-in and sign-ins are bounded by that same quota; the per-identity (30 an hour)
  and per-session-key budgets are per person and unchanged.
- **Beside the rule, PR 246's other review fixes (2026-12-08),** each a fix to the design as written, no new
  product choice:
  - **A `pending` row reported is deleted**, not withdrawn for good: nothing of it ever reached the chain, so the
    wallet's next proven record makes it again. While the scope's reports are held it becomes `disputed` instead. One
    alert per scope and hour once more than 20 pending rows are reported (`fingerprint_mismatch`, level `pending`).
  - **A trail outside the database:** every withdrawal or dispute logs one `fingerprint_withdrawal_trail` line (scope,
    Support ID, chain, outcome, source; never an address or `sub`), at most 200 per scope and hour, then one
    `..._capped` line. After a D1 restore that crosses a held period, staff replay them with `instant-signin:replay`.
  - **Per-wallet mismatch alerts** stop at 10 per scope and hour, then one summary alert (the trail keeps every one).
  - **Confirms need a recent lookup** (within 10 minutes), so an old session's unlock can't confirm (the spec's "never
    from an unlock" claim needed this).
  - **Discard reports** count only chains the lookup answered `confirmed` (recorded on the lookup row), a lookup that
    found nothing backs none, `reason` is one of the named codes or `other`, and the alert budget is per app.
  - **GET /v1/app before migration 0040** (not applied, or a D1 restored to before it) loads with early addresses off
    instead of failing; the runbook's rollback now rolls the API back first, then restores.
  - **Switch off costs nothing extra:** the record reads the switch at most once per 10 s per API instance; the hourly
    prune deletes in batches of 2000 (at most 10 a run) and says nothing before migration 0040.
  - **Staff commands with an audit line** (`env_setting_changes`): `instant-signin:resolve-disputed <scope|*> --as
    withdrawn|restored`, `instant-signin:stop-sending <scope|*>` (confirmed → on_chain, for after a restore),
    `instant-signin:replay <scope> --support-id --chain`. The playbooks use these instead of raw SQL.
  - **Migration 0040's triggers:** a row that ever left `pending` can't be deleted, `INSERT OR REPLACE` can't wipe one,
    `on_chain_at` never changes once set, `confirmed_by_pk` only clears as the row stops being confirmed.
  - **The instant sign-in routes have their own per-IP bucket**, so a real sign-in behind a shared IP isn't slowed by
    them (the review's reading was right: they shared the vault's).
  - **Known and accepted:** with the switch off, the lookup answers `{known: false}` before checking the token, which
    tells anyone whether the env's switch is on (security.md).
- Address impact: **none.** Nothing here changes a path, a key or a contract's code.
- **2026-12-09: the whole-feature review, API side** (branch `fix/instant-signin-review-api`). Two fixes to the rule's
  bookkeeping, no change to the rule: (1) **a release is remembered** (`fingerprint_hold_releases`, the time of the
  latest release per scope and for `*`), and the rule counts only reports made after the latest release covering the
  scope, so switching on again within the hour isn't undone by the hour's earlier reports; a hold's alert is named by
  the time the hold was set, so a new hold after a release alerts again; the dry runs of `on` and `release` say how
  many reports of the last hour they set aside. (2) The `all_scopes` and `environment` alerts carry no app or org.
- **2026-12-09: the reviewer's finding on the spike rule (decided the same day: see the next line).** The rule's cost to an attacker
  is lower than "What an attacker needs" (security.md) suggested, because it can be repeated cheaply. A wallet counts
  as "looked up" once its record is on chain and it makes a lookup, which needs only a fresh login token and a session
  key the attacker makes itself (no session on chain). So the ~45 quiet wallets per scope fill the 50-wallet floor
  again every hour, and only the 5 reporting wallets per scope are used up (their records end `withdrawn`). After a
  setup of about 150 wallets (50 in each of 3 scopes), each repeat costs about 15 fresh wallets plus about 150 cheap
  lookups. With email sign-in and a catch-all domain, new identities cost close to nothing. Each repeat switches the
  env off until staff turn it on. **Proposed change (not built):** count toward the spike rule only reports on records
  that have been on chain for at least 24 hours, or only reports on `confirmed` records. Either is small: a
  `spike_counted` flag on `fingerprint_withdrawals` (a column in 0041 while it is unmerged), set from the record's
  state or `on_chain_at` when the report is logged, and the spike part of `HELD_CTE` counting it instead of `counted`
  (the per-scope hold unchanged): about 15 lines in `withdraw.ts` and 3 or 4 tests. `confirmed` is the cleaner (a
  state the record already has, no new time constant); it makes each reporting wallet need a second full sign-in, and
  the 24-hour variant a day's lead time; neither changes the 45 refilling wallets, so both raise the cost of a repeat
  rather than prevent it. A faulty release would still trip either: it reports returning people's records, which are
  confirmed and older than a day, except in the first day after an env is first switched on (the 24-hour variant is
  blind then) or where returning people have not signed in twice yet (the `confirmed` variant).
- **2026-12-09: decided: the 24-hour variant** (the Tech Lead: "spike rule: yes"). Built on branch
  `feat/instant-signin-spike-age` (not merged, not deployed). **The rule:** a report counts towards the spike rule (the
  automatic switch-off) only when the reported record had been on chain for at least 24 hours when the report came in
  (`SPIKE_RECORD_AGE_MS`; the report's time minus the record's `on_chain_at`). It is decided once, when the report is
  logged, and kept in `fingerprint_withdrawals.spike_counted` (migration **0042**, a new file: 0041 is merged on `next`
  and wrangler tracks migrations by name, so a database that applied 0041 would never see an edit to it). Only an
  established record's report can be spike-counted; a `pending` record's, or a report on a `disputed` record, never
  is. `on_chain_at` is chain time (the block's) and the report's time is the Worker's clock; their skew is seconds,
  nothing next to a day. **What doesn't change:** the per-scope holds (max(5, 1%)) and the "holds in two scopes hold
  every scope" rule keep counting every established record's report, whatever its age: holds only pause reports
  (each later one disputes only its own record) and alert staff, they switch nothing off, so young records still
  raise holds and alerts as early as before. **What it buys** (corrected after review the same day, 2026-12-09: this line
  first said each round needs a day's lead time, which overstated it; the Tech Lead was first told that overstated
  version, and then this correction): it removes the cheapest attack (reporting wallets only minutes old) and forces a
  day of preparation, **once**; each round still uses up its reporting wallets for good (their records end
  `withdrawn` or `disputed`). **What it doesn't stop:** an attacker who ages a pool of wallets in advance can switch
  the env off again each time it is switched back on. Each round uses up about 15 day-old wallets (5 per scope × 3
  scopes; as few as 5 identities, since one identity has a separate wallet in each scope); the ~45 quiet wallets per
  scope (~135 across three scopes) are reused every round, since a lookup is cheap. With cheap email identities the
  bound is how fast the attacker makes identities, a day ahead. **The blind spot:** in the first day after an
  env's first records, no report counts towards a switch-off; a faulty release then is held and alerted, not switched
  off, until staff act (the same as a faulty release in a quiet env, already accepted above). A faulty release later
  still trips it, as it reports returning people's records. Tests: `apps/api/test/instant-signin.test.ts` (23 h 59 m
  doesn't count, 24 h does; the reviewer's 150-wallet attack holds and alerts but doesn't switch off; a faulty release on
  day-old records switches off), `migration-0042.test.ts`. The deploy now needs D1 0040, 0041 and 0042
  (`--require-migrations DB:0042_instant_signin_spike_age.sql`). Address impact: **none.**
- **2026-12-09: confirmed after the correction.** Told that the rule adds one day of preparation and does not limit
  repeats, and that the reading built applies it to the automatic switch-off only (holds keep counting every
  established report), the Tech Lead was asked "Keep the 24-hour rule?" and answered "yes". Merged into `next` as
  PR 260. The numbers are still to be revisited with real traffic before production. Address impact: **none.**


Amends: D982
