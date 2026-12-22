### D1236. A long check starts only on a green GitHub run, and a failing check shows more at once
- Date 2026-12-22 · Status: **decided by the Tech Lead (2026-12-22)** · Branch: `chore/verify-shows-all-failures`
- **Decision.** The long checks are the merge check (`pnpm verify` on a batch) and the release check
  (`pnpm verify --full`). Five rules:
  1. **A long check starts only on a green GitHub run of the exact commit**: each PR's last commit for a merge check,
     the release branch's for a release check. The coordinator's scripts ask GitHub and refuse otherwise; going on
     without it (GitHub down) needs a written reason, which is kept.
  2. **Builders use GitHub for full runs**: locally the typecheck and the tests they are working on, then push, and hand
     in a PR once GitHub is green on its last commit.
  3. **Every long check's result and cause is kept**, one line each; a failed one's cause is written down before the next
     long check starts.
  4. **A failing check finishes what is already running** and starts nothing new; the tests run on through every
     package. A step still running 15 minutes after the first failure is stopped. It ends with one list of what failed. What counts as a pass, and what is recorded for a deploy, stays as
     strict as before.
  5. **Tests that broke without finding a bug** are changed to check what matters, one at a time, never by making a race
     or timing-dependent security test more forgiving. So a test that looks like a race test no longer has to be
     listed when it isn't one; instead its pass on a retry never counts (it fails the check).
- **Why.** Of the 16 long checks that failed on 2026-12-21 and 22, 11 or 12 held a failure already in one branch's own
  commit, which a green GitHub run (free, about 13 minutes, for every PR at once) would have kept out. One failure also
  hid the next: a time limit in one run hid four real failures, found only by the run after it.
- **Rejected.**
  - *A short check first (2 to 3 minutes).* It makes a failure cheaper, not rarer, and it would be added to every check
    that passes. It has to guess which browser tests a change needs, and a wrong guess is how one of these failures got
    through. GitHub already gives the whole answer before the queue.
  - *Skipping steps whose files didn't change.* It saves about 2 to 4 minutes of a release check. The list of files each
    step reads is kept by hand, and one missing line would let an old pass cover a changed contract: a deploy's record
    must keep meaning "this exact tree passed everything". `--resume` already covers the same commit.
  - *Running a failing check to its very end.* It would hold the one machine everything waits for about 10 minutes more
    each time; GitHub already shows every failure of a PR.
  - *Retrying a failed test only after a time limit, never after a wrong answer.* A lost race can also show as a hang, so
    a race test would still need its own rule; and Playwright can't tell the two apart (its wrong answers end as time
    limits).
- Address impact: **none**.

Amends: D985, D1211
