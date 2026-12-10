### D228. Drift and breaker events: one per finding; what explains a value
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09, after reading the review's note; built (`apps/api/src/changes/drift.ts`, `changes/guard.ts`) · Source: spec
  "Drift detection" ("flags … once"), §RPC "Destructive-call breaker"
- Decision:
  - An origin in force is explained by an announced, open `origin_add` for that row whose `active_from` is no later
    than the row's, or by the 0006 baseline (`active_from = 0`, listed in `migration.baseline`).
  - An `app.created` row explains nothing on its own: since 0006 its origins are guarded changes, and counting it
    would let a forged in-force row for an unannounced initial origin pass.
  - A stored policy or `raw_sign = 'approval'` is explained by an announced change in force by then; a pending one by
    an announced change whose `active_from` is no later than its `*_effective_at` (catches a hand-advanced effective
    time); or by the baseline, whose policies are compared as stored text (D205), but only while no later
    `app_changes` row ended the baseline value (review M1: a value put back by hand after a kill switch is drift).
  - Each finding is written once: the event id is derived from it (app, what, the value or the origin and its
    `active_from`). A breaker refusal writes one event per org (or for the global limit) per clock hour.
  - The breaker and the hot-DB budget live on one `RateLimiter` object (`console-rpc`). A call is admitted or refused
    in one step, nothing taken on a refusal. The breaker keeps exact call times for the rolling hour. Each method is
    charged its declared ceiling (`CONSOLE_COSTS`: plan read + batch + one diagnostic read) before it runs.
  - The budget, after the C5 review (H2): per-org buckets (10/s, burst 40) under the spec's global one (30/s, burst
    60). The kill switches (`removeOrigins`, `turnOff`, `revokeKey`, `setSuspended(true)`) alone may spend the last
    10 of an org's bucket and the last 20 of the global one.
  - The global reserve after the follow-up scan (`fix/c5-budgets`):
    - one org takes at most 12 tokens of it in any minute (two kill switches);
    - a kill switch that changed nothing (`not_found`, `conflict`, `version_conflict`, `already_applied`,
      `bad_request`, a no-op) gives back what it took of the reserve, charged to its org's own bucket instead (which
      may go below zero), so empty kill switches can't drain what every org's kill switches rely on.
  - Emailed-link cancels (review H1) never touch the members' budget: they take a per-client-IP limiter (5 a minute,
    50 a day; IPv6 by /64) before the token is read. The read budget is D229.
  - The breaker (review M2, M3, L6):
    - it also counts a `googleWebClientId` change, which can stop an app's logins;
    - it gives the slot back when a call changed nothing (`not_found`, `conflict`, `version_conflict`,
      `already_applied`, `bad_request`, a no-op);
    - the event is written for the first refusal of a limit in a clock hour only (the object remembers it).
  - Question to confirm (review M2): the spec counts `removeOrigins` and `setSuspended(true)` in the global 20 per hour
    too (D93 Q21). Kept as built. One compromised console can then use the global limit to stop other orgs' removals
    and suspensions for an hour, though not their `turnOff` or `cancelChange`.

