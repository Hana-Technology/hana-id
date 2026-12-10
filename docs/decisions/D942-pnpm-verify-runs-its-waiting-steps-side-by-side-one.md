### D942. `pnpm verify` runs its waiting steps side by side: one Playwright stack per browser on its own ports (base, + 60, + 120) beside the sandbox suite's four lanes, the API's unit suite first, the approval-window specs close answered windows with Close now; verify checks every stack port before it starts; no retries
- Date 2026-12-01 · Status: **built** (branch `chore/verify-speed`, from `next` @ `27d5ac45`, not merged, nothing
  deployed); **asked for by the Tech Lead 2026-12-01** ("the full check takes about 23–26 minutes and the machine's CPU
  is mostly idle while it runs"); the choices below are for the Tech Lead to confirm (list at the end) · Amends D413
  and D423 (the phases; D423's amendment that put Playwright after the sandbox suite), D731 (the API's sandbox files one
  at a time) · Built: `scripts/verify.mjs` (`browserLanes`, `checkLanePorts`, `runPortBase`, `checkoutPortBase`,
  `e2eWorkers`, `sandboxBinaries`, `descendants` and the stop of a step's whole tree, the `after` wait in `schedule`, the unit, sandbox and Playwright steps),
  `scripts/test/verify.test.ts`; `apps/e2e/src/stack.ts` (`BUILD_DIR` per base), `apps/e2e/playwright.config.ts`
  (`outputDir` per base), `apps/e2e/test/parallel-stacks.test.ts`, `apps/e2e/vitest.config.ts` (its limits);
  `apps/e2e/tests/fixtures.ts` (`closeAnswered`, `KEEP_OPEN_MS`), `approval-dividers.spec.ts`,
  `approval-summary.spec.ts`, `partner-labels-window.spec.ts`, `partner-labels-contracts.spec.ts`, `approval.spec.ts`
  (the window closing by itself), `home-shell.spec.ts`; `contracts/integration-tests/tests/common/mod.rs`
  (`lock_beside`); `apps/api/vitest.sandbox.config.ts`, `apps/api/test-sandbox/sandbox.ts`;
  `apps/api/test/other-apps.test.ts`, `user-linking.test.ts`, `platform-guide.test.ts`;
  `packages/web/test/auth/home-devices.test.ts`, `home-sign-ins.test.ts`; docs/operations.md ("CI and git"),
  apps/e2e/README.md, docs/go-live-after-freeze.md (1.5) · Number note: D940 and D941 are held by other branches; this
  is the next after them
- **What was measured** (`hana-id-review-files/verify-speed/timings-before.md`; the dev Mac under other agents' load
  the whole time, load averages 15–94): `--full`'s time went to three waits, not to work. (1) The sandbox suite, 11m30s,
  was a compile (1m23s) then six test binaries one after another, each bound by its longest test, then the API's three
  sandbox files one after another, its nodes using well under a core (the API's part ~0.01 core for 218–232 s).
  (2) Playwright, 10m30s (14m27s under load), ran 788 tests on Playwright's default 8 workers shared by the three
  browsers: bound by the worker count, not the machine (2.2 cores on average; the stack 12 % of a core). A third of
  each browser's test time (about 550 s) was the approval window's 15 s countdown, waited out 3 to 10 times by the
  four slowest specs (`done()`/`finish()` waited for the window to close by itself before the next request), and the
  longest of them (168 s) was the floor of any run. (3) Playwright started only after the sandbox suite: phase
  order, not a shared resource (the nodes take OS-assigned ports, the stack its fixed ones). The unit tests (3m01s)
  ended with the API's suite alone for their last ~70 s: pnpm's dependency order started it after core, env and
  console-core.
- **Decision.**
  - **Sandbox suite in four lanes.** Its compile moves to phase 1 (`cargo test --locked --no-run`, beside the other
    builds). Phase 3 runs `tests/e2e.rs`, `tests/governance.rs`, `tests/stamps.rs` then the API's `test:sandbox`, and
    the rest (`--lib --bins`, every other `tests/*.rs`, `--doc`) side by side, each `--test-threads=8`; the same
    targets as CI's one `cargo test`: verify reads the test targets from `cargo metadata --no-deps --offline` (any
    form: `tests/x.rs`, `tests/x/main.rs`, a `[[test]]` table; without a working cargo, the files Cargo would
    discover), a new one joins the last lane by itself, and a test checks the lanes against what Cargo reports, each
    target once. The binaries share `target/wasm*`, the v3 source copy and the Sputnik download: each build, export and
    download now holds an OS file lock beside its folder (`lock_beside`, released when the process ends), the
    cross-process lock D423 named as missing. The API's three sandbox files run side by side (232 s → 140 s); a node
    that exits before answering (a port picked free, taken before it bound it) is started once more on fresh ports,
    saying `near-sandbox start RETRIED` in the output; a second early exit fails at once, naming its ports.
  - **A stack per browser, beside the sandbox suite.** The default tier runs Chromium on the run's base; `--full`
    runs Chromium on the base, Firefox on base + 60 and WebKit on base + 120, three Playwright runs side by side, each
    starting when the pack check ends (a step may now wait on another lane's step: `after`). Each stack builds into
    `apps/e2e/.build/base-<base>/` and writes its traces to `test-results/base-<base>/` (sharing one output folder,
    a parallel run's three Playwright processes deleted each other's traces mid-test, `.playwright-artifacts-<n>`
    being per worker number: every failure of that run, 6 tests). Each stack serves one browser, so no browser's tests share another's D1, chain or relayer (the class of
    flake D939 fixed twice), and each stack sees at most the concurrency one stack saw before. Workers: one stack keeps
    Playwright's default (half the cores, 8 here); the three share one worker per core (5 each on 16 cores, 15 in
    all; ~28 GB at the peak with the sandbox nodes, from ~19 GB). Beside the sandbox nodes because nothing builds
    there any more: D423's amendment saw Firefox time out beside the sandbox step while it compiled.
  - **Ports.** A run uses base … base + 50 (default tier) or base … base + 170 (`--full`). verify works the bases out
    when it plans (a base whose stacks hit a port browsers refuse is an error then: for `--full`, 4890–5060 and
    5830–6000), and before running anything checks that every port is free, stopping at once with the ports taken and
    the way out. The first measuring run here lost 16 minutes without it: base 5430 put a stack port on Postgres's
    5432 (and AirPlay holds 5000 on the dev Mac). A stack already up is refused too, even this checkout's own: each run
    starts its own (below). The check comes minutes before the stacks start, so verify's Playwright steps also set
    `HANA_E2E_NO_REUSE=1` (`playwright.config.ts`: `reuseExistingServer: !CI && !HANA_E2E_NO_REUSE`): a server that
    took a stack's port in between fails the run at that stack's start ("already used"), checked by hand. A run by hand
    still reuses a stack already up, as before.
  - **A stopped step stops everything it started.** verify stopped a step by its process group, but Playwright starts
    its webServer (the stack) in a group of its own, so every stopped Playwright run left its stack running, holding
    its ports and answering the health check. A later run on that base reused it (outside CI Playwright reuses a
    listening server, and the fingerprint matched), and the stack died at its next log line, its stdout gone: one
    measuring run here failed 360 tests that way ("Could not connect to the server"). verify now also signals every
    descendant of the step by pid (`descendants`, from one `ps` listing); checked by hand: before, a stopped run left
    the stack running; now none is left. `HANA_E2E_PORT_BASE` keeps its meaning (the
    first stack's base; the default per checkout unchanged). **Agents running side by side: bases 200 apart when any
    run is `--full`**; 100 is still enough for the default tier and `--quick`. A worktree's default base is on a grid
    100 apart, so `--full` needs an explicit base.
  - **Unit tests.** Still 4 packages at a time in all (D140): `@hana-id/api`'s suite starts at once in a lane of its
    own, the rest 3 at a time beside it.
  - **Real-clock waits cut, meaning kept.** The four specs whose subject is the next approval window close each
    answered one with Close now (after its 1 s guard) instead of waiting out the 15 s countdown: `approval-dividers`
    `done()`, `approval-summary` `done()`, `partner-labels-window` `finish()`, `partner-labels-contracts` `finish()`.
    They asserted nothing about the close (`.catch(() => undefined)`); the close itself is now checked where it is the
    subject: a new `approval.spec.ts` test waits for an answered window to close by itself (not before 12 s) and the
    next request to open a new one, in every browser (the countdown's timing stays in `approve-page.test.ts`).
  - **No retries.** None added: local runs keep `retries: 0` and Playwright reports every failure. The timing
    failures found were fixed at their cause (below), each named in the evidence.
- **Flakes fixed at their cause.** `other-apps.test.ts` "a partner page can’t use up the vault’s reads": its 40 reads
  could cross a clock minute (the limiter's windows), so the partner got a fresh 20: `minuteHeadroom(20_000)` first,
  and 90 s for the test (that wait plus 44 reads).
  `user-linking.test.ts` "an org: 1000 a UTC day…": ~1 060 look-ups through the limiter objects and D1, real work over
  the suite's 30 s under load: 120 s for that test. `platform-guide.test.ts` "a stalled answer": the 300 ms attempt
  limit covered the API's own work before the headers, so under load the abort fired before the stall began, the
  stalled body never saw it and the test hung to 30 s: 3 s, an attempt already aborted there fails at once saying so,
  and the test counts stalls begun in the body (exactly 1, then 2) and early ones (0), since the client retries an
  early one and would pass without a stall. `home-devices.test.ts` and `home-sign-ins.test.ts`: the harness's idle counted 200 event-loop turns while
  WebCrypto ran on the thread pool: time-bound (10 s), as D924 did for `home-link-cancel` and `home-profile`.
  `home-shell.spec.ts` "an email account at 320 px" (and 390): the who line was measured before its fonts were in
  (63 px in a fallback face, the page keeps 60): fonts and the bar settled first. `apps/e2e`'s own unit tests: 30 s /
  60 s limits like apps/api's (they start Workers in-process and make RSA keys; a `beforeAll` and the issuer test
  timed out at 10 s and 5 s at load averages of 40–70 once the API's suite ran from the start). And one that was not
  timing: `apps/admin` `routes.test.ts` "GET /api/orgs/:org…" looked for `hash|token` anywhere in the answer's text,
  and a random user id spelled it (`usr_33eMbhAsh3…`): it now looks at the field names, and at the text with the
  random ids (letter-and-digit runs with a digit) taken out. Found failing on the base of
  this branch under the same load (the old layout): `platform-ops.test.ts` "the key expiring between the plan read and
  the batch" made its key 2.5 s from expiry before the rest of its setup, so a slow setup let it expire before the
  request (404, not the batch's 409): the setup first, then the key with 6 s to spare, and 90 s for the test (three
  writes each waiting out its key). `platform-limits.test.ts`
  "with 5 other orgs…" ran past its own 180 s there once; left as it is (thousands of real requests; it passed in
  every run of this branch). Not fixed: `popup-close.spec.ts:123` (Chromium) "closed within 8 s on Google’s page…"
  failed once, at a load average of 119 with two of this branch's verify runs side by side: the test closes the
  window 2 s after Google's page in real time and expects it inside the vault's 8 s window, and the steps between took
  over 6 s. Making it immune means pausing the clock in the vault's frame across the close: left for a change of its
  own (To confirm, 7).
- **Measured after** (`hana-id-review-files/verify-speed/timings-after.md`, every run listed there; all under the
  same outside load, load averages 30–100): `--full` 11m33s, passing, against about 30 minutes for the old layout under
  that load (16m11s to Playwright's start, then 14m27s of Playwright) and 23–26 minutes quiet; the default tier with
  every job (this branch's `verify --base origin/next`) 8m29s beside another verify, against 7m45s–8m20s quiet before.
  The sandbox suite's lanes 1–3 minutes each (governance up to 5m51s when the machine was short of CPU), from 11m30s
  one binary after another; Playwright 4m49s–6m24s per browser side by side (Firefox the slowest), from 14m27s; on
  Chromium alone 2m27s, from about 4.4 minutes. Peak memory of the run's processes about 27 GB, from 19 GB. The
  unit tests are now the default tier's long pole: the API's suite 2m56s–4m36s under this load.
- **Not done, and why.** (1) More than 4 unit-test packages at a time: the API's suite is the long pole however many
  run beside it, and more neighbours slow it (D140's reason stands). (2) Fake clocks in the API's workerd tests (the
  `minuteHeadroom` waits, the 11 s D1 stall of `platform-limits.test.ts`): the limiter windows and the stall run on the
  isolate's real clock, which is what those tests check. (3) `partner-labels-contracts.spec.ts`' four waits for the
  vault's 10 s code-read window (about 42 s a browser) and `home-devices.spec.ts`' minute-long waits for an open tab's
  periodic read (60–78 s): the real timing against the real API is their subject; a fake clock across the vault's
  frame and the stack would be a bigger change than the time it saves beside the other lanes. (4) Sharing Cargo target
  folders between worktrees, or caching the wasm builds: Cargo already rebuilds nothing when the contracts are
  unchanged (the contract step 11–22 s warm), and a shared folder would make agents' builds wait on each other's locks
  and mix code versions. The browsers and near-sandbox are already cached (Playwright's cache, `NEAR_SANDBOX_BIN_PATH`).
  (5) More workers for Firefox, the slowest stack: left equal until quiet-machine runs show the split is worth it.
  (6) Unit tests beside the sandbox suite (D140).
- **To confirm (the Tech Lead).**
  1. The new spacing rule for agents' `HANA_E2E_PORT_BASE`: 200 apart when any run is `--full` (each `--full` uses
     171 ports), with verify refusing taken ports before it starts.
  2. Playwright workers in `--full`: one per core shared by the three stacks (5 each here, 15 in all, from 8 in all);
     about 28 GB at the peak with the sandbox nodes (from about 19 GB). On a machine with less than ~48 GB free, lower
     `E2E_WORKERS_PER_CORE`.
  3. Playwright beside the sandbox suite in `--full` and in the default tier with a Rust change (D423's amendment
     reversed, since nothing builds beside it now).
  4. The four specs closing answered windows with Close now (the close by itself checked once per browser in
     `approval.spec.ts`).
  5. No retry policy: none added; every failure stays a failure.
  6. The unit tests' total concurrency kept at 4 (the API's suite plus 3); not raised toward the core count.
  7. Whether to make `popup-close.spec.ts`' quick-close cases independent of real time (seen failing once under extreme
     load), as a change of its own. Closed by D956.
- Address impact: **none.** Tests, the local gate and docs; no contract, key, path or derivation change.

