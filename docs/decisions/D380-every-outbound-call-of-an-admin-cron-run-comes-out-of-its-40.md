### D380. Every outbound call of an admin cron run comes out of its 40, RPCs and the connection included; at most 30 RPCs
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09, after reading the review's note · Built: `apps/admin/src/mail.ts` (`Budget`,
  `metered`, `meteredEnv`, `RPC_BUDGET`, `OutOfBudget`), `cron.ts`, `ledger-cron.ts`, `notices.ts`, `feed.ts`,
  `watcher.ts`, `alerts.ts`, `retention.ts`; `apps/admin/test-ops/budget.test.ts` · Amends D280, D322 and D360
- The bug: D280 counted emails and `get_scope` only, with "room for the RPC calls between them". C12 added RPCs that
  weren't charged (`AdminRpc.relayerKeys` every 15-minute run, two reads per statement notice: up to 11 a run), and
  the 5-minute cron's own RPCs weren't either (the notice pages, every ack, an org's name and contacts, the feed's
  pages, lookups and marks, `listScopes`, `listApps` / `getApp`): a full page of 20 change notices is 20 acks beside
  its emails. A worst-case run could pass the free plan's 50 subrequests and fail part-way (a notice emailed and not
  acked, a cursor not stored).
- Decision:
  - **What counts** (Cloudflare's docs, read 2026-11-04, cited in `mail.ts`): every `fetch` (Resend, NEAR, CoinGecko;
    Workers limits, "Subrequests"); every service-binding call ("Each request to a Worker via a Service binding counts
    toward your subrequest limit", Service bindings, "Limits"); R2, KV and D1 (the crons use none). Hyperdrive isn't
    named as a subrequest anywhere: `pg` opens one socket per run with `connect()`, which the docs count only toward
    the six simultaneous connections. Charged anyway, one call per run's connection (the 5-minute run sets it aside
    before the notices); the queries on it take none.
  - **At most 30 RPCs** a run (`RPC_BUDGET`, inside the 40): "A single request has a maximum of 32 Worker invocations,
    and each call to a Service binding counts towards this limit"; the cron's own invocation is one.
  - **Enforced at one place**: each job meters the bindings it is given (`meteredEnv`, a no-op on a binding already
    metered by the same budget), so a call without budget left is refused (a rejected `OutOfBudget`) instead of made,
    and an RPC added later can't go uncounted. `Budget.as(job)` records each job's share: the 15-minute run's summary
    and `ledger_cron` `budget` line, the 5-minute run's `cron.last_run` and `cron` `budget` line (`calls`).
  - **Clean stops**: before each unit of work a job checks that all of it fits (`fits(calls, rpcs)`): a change notice
    with every email and its ack; an invite with its org's lookups, every email, the link and the ack; a digest with
    its org's contacts, every email and (security events) the mark; a scope with its `get_scope` and its org's
    contacts, a SetAllowShared's `listApps` and `getApp`s with its emails; a statement's two reads and at least the
    alias. A page is read only with room for one unit after it. What doesn't fit waits whole: the next run carries on
    from the cursors, the queues and a `partial` retention run, as settlement and retention already did.
  - The order and priorities stay (D280, D322, D329, D360). `RUN_BUDGET` stays 40: the 10 under 50 are now a margin
    for what the docs leave open, not room for uncounted calls. Settlement reads at most 38 a run (was "about 35"),
    fewer in a run that also sends notices or runs the monthly job. The shares and the measured worst cases are in
    `docs/operations.md` "The crons' call budget".
- Why: a run that dies at its 51st subrequest loses work in the middle of a step; a budget that counts every call can't.
- Trade-offs: a statement notice whose recipients turn out not to fit has spent its two reads (and an invite its
  lookups); they are read again next run. In a run where the blocking notices take everything, the feed and the
  watcher wait (by design: the notices hold changes back).
- To confirm (unsure from the docs): (1) whether a service-binding callee's own subrequests (the API's D1 queries inside
  an `AdminRpc` call) count toward the caller's 50; if they do, one RPC costs more than one call and the budget is too
  generous: measure on sandbox-dev before M4 (a run with a full notice page, `wrangler tail`). (2) Whether Hyperdrive's
  socket counts at all (charged here). (3) Whether the 32-invocation limit is the total or the depth of a request's
  calls (the total assumed).
- Rejected: charging RPCs by hand in the jobs that make them (D360's way: the next RPC added would be missed again);
  raising the budget to 48 (no margin for the open questions); a fixed share per job (an idle job's share would be
  wasted while a backlog waits).


Amends: D280, D360
Superseded by: `apps/admin/src/cron.ts`, `ledger-cron.ts`, `neon.ts`: With `admin.opsEveryMinutes` 15 (testnet only) only the `:00`/`:15`/`:30`/`:45` run opens it; with `usage.neonPlan` each run that opens it sets aside one call for its wake-up report (`neon_mark`) (D872) (was: D280/D380: the admin's 5-minute cron opens the ledger every run for the feed and the watcher; each run's budget shares as listed)
