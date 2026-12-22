### D1200. Checks: off the laptop, fewer and faster
- Date 2026-12-21 · Status: **decided by the Tech Lead (2026-12-21); two answers are against the assistant's recommended option, marked below** · Branch: `docs/d1200-d1202-decisions`
- **Decision.** The Tech Lead's answers of 2026-12-21 to the plan for making the checks lighter. This amends the
  working rules of D985 (2026-12-08: batch reviewed branches under one standard check, docs-only branches get
  `verify --quick`):
  1. **Where batch checks run.** On the Mac mini over SSH, with the laptop as the fallback. The full check before a
     deploy (`verify --full`) stays on the laptop, where the deploy stamp is.
  2. **The mini's tools.** Hermes on the mini calls a hosted model only. Claude installs the mini's tools over SSH once
     the Tech Lead has set up a standard user and a key.
  3. **Hosted GitHub CI goes back on** after the Tech Lead has changed the three Actions settings and checked that the
     $0 budget still exists (`docs/go-live-after-freeze.md` 0.7 and 0.8). This lifts the "CI is off" state of D387 for
     the time after those steps (D857 had made CI ready to switch on).
  4. **No lower priority (`nice`) on the laptop. Against the recommended option (the recommendation was to lower it).**
  5. **The merge queue.** Reviewed PRs are batched into one check once 3 are ready or the oldest has waited 60
     minutes, whichever comes first.
  6. **Browser-test workers.** The worker count is sized when that step starts, at least 4, at normal priority. The
     low-priority part of the proposal was not chosen (the same answer as point 4; **against the recommended
     option**).
  7. **Skip the browser tests** when a change can't reach the test stack: scripts, unit tests, the deploy console, the
     watchdog, contracts.
  8. **When a batch fails**, drop the PR the failing test points to and re-run the rest once. When it is unclear which
     PR it is, split the batch in halves.
  9. **A fake clock for the timer tests is parked** until after the Sodax showcase.
  10. **Unchanged:** a standard check before every merge to `next`, `verify --full` before every deploy, and the
      independent review per branch.
- **Why.** The checks hogged the laptop's CPU and took too long. A look at the 24 most recent checks found batching
  barely used (21 had a single PR), so most of the cost was repeated runs of the same suite. A second machine takes
  the load off the laptop; a batch rule that fires on a count or a wait makes batching happen; skipping the browser
  tests where the stack can't be reached removes the longest step for changes that cannot affect it. `verify --full`
  stays on the laptop because the deploy stamp lives there.
- **Rejected.** Lowering the laptop's priority with `nice` and running the browser tests at low priority (the
  assistant recommended it; the Tech Lead chose not to). A model running on the mini itself (Hermes uses a hosted
  model only). Running `verify --full` on the mini. A fake clock for the timer tests before the Sodax showcase
  (parked, not dropped). Dropping the independent review per branch, or the standard check before a merge to `next`.
- Address impact: **none**.

Amends: D985
Superseded by: D1229: the full check before a deploy can also run on the Mac mini (point 1 and the "Rejected" line said laptop only)
