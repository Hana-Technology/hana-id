### D413. `pnpm verify` runs CI's checks for the change locally; the default tier before every merge into develop, `--full` before a deploy; an optional pre-push hook
- Date 2026-11-05 · Status: **asked for by the user; confirmed by the user** (2026-11-05: the contract and sandbox e2e
  jobs in the default tier when Rust changed, and every package on a push to `main`, both kept as recommended) · Built:
  `scripts/verify.mjs`, `scripts/verify-hook.mjs`, `.githooks/pre-push`, the root `verify` and
  `verify:install-hook` scripts; `scripts/test/verify.test.ts` · Amends D387 ("checks run locally before a merge",
  by a list of commands nothing ran for you) · Number note: D413 was taken with D409 the highest on `origin/develop`,
  D401/D402 held on an unmerged branch and D410–D412 left to branches in flight (D410–D412 merged before this branch,
  as expected); a branch racing this one may take D413 too: renumber on merge
- Context: CI is off (D387) and merges into `develop` are done locally by an assistant, so the only gate is what is
  run by hand; the list in docs/operations.md was easy to run partly, or against a stale tree.
- Decision:
  - **Three tiers, one command.** `pnpm verify --quick`: `pnpm install --frozen-lockfile`, gitleaks (history, the
    uncommitted changes, the rule self-test), typecheck and unit tests of the affected packages, the docs checks
    (`@hana-id/playbooks`, `examples/identity-verify`, core's `integration-doc` test). `pnpm verify` (default): plus
    what a `develop` push ran in CI, picked by `scripts/ci-changes.mjs` `classify` (D383): contract and sandbox e2e
    when Rust changed, the pack check and Playwright on Chromium when web code changed. `--full`: everything, all
    three browsers.
  - **The rule.** The assistant runs the default tier on the merged result before every push of `develop`, and
    `--full` on the commit to be deployed before any deploy; nothing merges or deploys on a failure. Recorded in
    docs/operations.md "CI and git".
  - **Affected packages.** The change is merge-base(`origin/develop`, HEAD) to the working tree, untracked files
    included. A package's change runs it, its dependents and the packages whose code names a path in it,
    transitively, and the packages whose tests name a path in those (found by scanning tracked files for `../`
    paths, `join(repoRoot, …)` and root-relative strings, comments ignored); a doc outside the packages runs the
    suites that name it; any other file outside the packages, or a change to the CI or verify definitions, runs
    every package.
  - **Order and output.** Phases cheapest first, stopping at the first failure; gitleaks beside the typecheck, the
    docs checks beside the unit tests, nothing beside the unit tests' 4-at-a-time run (the PGlite and workerd suites'
    timeouts, D140); `CI=true` for vitest (no stray `.only`), `--forbid-only` for Playwright; each step's output in a
    temp-dir log, the failing one's tail printed, and a step / result / duration table.
  - **Pre-push hook, optional.** `pnpm verify:install-hook` sets `hana.verifyPrePush` in the clone's git config;
    `.githooks/pre-push`, beside the gitleaks pre-commit hook and installed the same way (`core.hooksPath`), then runs
    `--quick` on a push to `develop` (from the remote tip it replaces) or `main` (every package) and stops the push on
    a failure. Feature branches and tags skip. It refuses a push whose commit isn't the checked-out HEAD or whose tree
    is dirty (it would check the wrong tree), and has no skip switch.
- Why: CI's own selection rules, reused, keep local and CI runs comparable; the tiers match how often each is
  affordable (`--quick` in minutes, the e2e and Rust jobs only when they can be affected); a hook only on the two
  shared branches doesn't slow feature work.
- Trade-offs: the workspace is densely linked, so most code changes still select every package (docs-only and leaf
  changes are the ones narrowed; the full TS suite is about a minute and a half on an idle machine anyway). The path
  scan is a heuristic: a read built at run time from parts it can't see would be missed (over-reporting only runs
  more tests). Local runs are macOS, not Linux (D381's WebKit bug would pass). The hook is opt-in per clone, and
  `git push --no-verify` skips any hook: the rule above, not the hook, is the gate.
- Rejected: husky or lefthook (a dependency for what `core.hooksPath` already does); a hook always on (every push of
  a feature branch would pay for it); running unit tests at full parallelism or beside the typecheck (PGlite
  timeouts); an environment variable to skip the hook (a silent bypass); always every package (docs-only branches
  are common, D383 counted 17 of 73 commits).
- 2026-12-07, the Tech Lead: **one verify run at a time on the machine; the others wait their turn.** Several agents
  ran `pnpm verify` side by side in their worktrees (load averages 50 to 150 that day), and timing tests failed by
  chance and were rerun. Built (branch `chore/verify-lock`): `scripts/verify-lock.mjs`, taken by `scripts/verify.mjs`
  before it measures the change and held to its exit, the steps it starts included, in every tier (`--quick`,
  docs-only runs and `--full` alike; `--plan` runs nothing and takes none). The lock is `<git common
  dir>/hana-verify-lock/` (shared by every worktree of the clone, as the `--full` stamps are; another clone has its
  own; never in a working tree; not the OS temp dir, which can differ between agents' sandboxes), taken atomically (a
  record hard-linked into place), first come first served through a queue of tickets. A holder whose process is gone,
  or that has held it over 45 minutes (`HANA_VERIFY_LOCK_STALE_MIN`), is taken over with a printed note; a run gives
  up after 60 minutes of waiting (`HANA_VERIFY_LOCK_WAIT_MIN`) with exit code 75 and runs nothing; `--no-lock` or
  `HANA_VERIFY_NO_LOCK=1` skips the lock. What verify checks, its other exit codes, its output (but for the new
  waiting lines) and the `--full` stamp are unchanged. Docs-only runs share the lock: they are short, and a queue
  with one rule is the simplest fair one. Tests: `scripts/test/verify-lock.test.ts`. docs/operations.md "CI and
  git" has the waiting lines, the skip and how to clear a stuck lock.


Amends: D387
Superseded by: D423: Lanes side by side in four phases (sandbox e2e beside the pack check then Playwright; the contract beside the typecheck; the unit tests still alone but for the docs checks); the sandbox e2e 8 tests at a time, in verify and CI (was: D413: verify's phases ran one step at a time except gitleaks beside the typecheck and the docs checks beside the unit tests; the sandbox e2e one test at a time (`--test-threads=1`, also CI's))
