### D1203. CI back on as a second check; Playwright one job per browser
- Date 2026-12-21 · Status: **decided by the Tech Lead 2026-12-21** (switch hosted CI back on, free while the
  repository is public, as a second check beside `pnpm verify`, once they have changed the three Actions settings and
  checked the $0 budget); the workflow changes below built 2026-12-21, not yet run on a runner · Branch:
  `chore/ci-reenable`
- **Decision.** (1) The Tech Lead switches CI on (`gh workflow enable CI -R Hana-Technology/hana-id`) after
  `go-live-after-freeze.md` 0.7 and 0.8, then starts a first run on `next` by hand (`gh workflow run CI --ref next`);
  assistants still never enable, run or disable a workflow nor change a setting (D857), and read the results with
  `gh run view <id> --log-failed`. `pnpm verify` stays the gate before a merge. (2) The Playwright job becomes one job
  per browser (`strategy.matrix.browser` from the `changes` job's new `playwright_browsers` output, a JSON list:
  `["chromium"]` on a PR, all three otherwise, replacing `playwright_args`), side by side, `fail-fast: false`, 55
  minutes each; each uploads its own report on a failure (`playwright-report-<browser>-<attempt>`, 3 days, capped at
  25 MB as before). (3) Timeouts raised where the suites have grown since the last measured run (2026-11-04): the
  TypeScript job 30 to 45 minutes, the sandbox e2e 45 to 60 (the cap). (4) On a CI runner Playwright gives the local
  stack 5 minutes to build and start (2 locally). Triggers, permissions, caching, the pinned actions and the other
  jobs unchanged (D857).
- **Why.** The three browsers ran one after another in one job with a 40-minute limit. The suite has grown from about
  50 tests (2026-11-04, when all three took 13 minutes on a runner) to about 800; on the dev Mac in
  `pnpm verify --full` (2026-12-18) Chromium took 17 minutes, Firefox 16 and WebKit 13, with three stacks sharing 16
  cores, so a 4-vCPU runner with 2 workers is expected to need about 20-35 minutes per browser. In parallel jobs each
  browser has its own runner and limit, and the wall clock is the slowest browser's, not the sum.
- **Rejected.** Sharding every browser now (`--shard`, six jobs on a push): the first run's durations decide it, and
  each shard repeats the install and the build; it is the next step for a browser that still runs out of time. More
  Playwright workers on the runner: the suite's timing-sensitive tests failed under load before (D942, D985). A larger
  runner: billed even for a public repository (D857). A timeout above 60 minutes: the workflow test's cap.
- Not verified (no runner available to the assistant, 2026-12-21): every job's duration on a runner; that the suite
  passes on Linux (it has run only on macOS since 2026-11-05: WebKit on Linux is not Safari's port, and
  `site-b.localhost` must resolve to loopback in each browser); the sandbox tests' 8 threads on 4 vCPUs; whether the
  $0 stop budget blocks free runs (D857's open point); the v4 actions' Node 20 runtime, which GitHub is retiring;
  `actionlint` was not run on this version of `ci.yml`.
- Address impact: **none**.

Amends: D857
