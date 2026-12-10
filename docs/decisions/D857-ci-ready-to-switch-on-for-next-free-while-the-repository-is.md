### D857. CI ready to switch on for `next`, free while the repository is public; the Tech Lead switches it on
- Date 2026-11-18 · Status: **confirmed by the user 2026-11-18** (decided by the user 2026-11-18: CI back on for
  `next`; it must cost nothing; `next` among the branches checked after a merge; saved test reports expire after 3
  days; the Tech Lead enables the workflow; the details below confirmed 2026-11-18, "confirm D857"; the changes after
  the branch's independent review, under "Amended while building", to confirm) · Built:
  `.github/workflows/ci.yml`, `scripts/ci-changes.mjs` (`evm` output, no schedule), `scripts/test/workflows.test.ts`
  (new; `yaml` 2.9.1 as a dev dependency of `@hana-id/scripts`), `scripts/test/ci-changes.test.ts`,
  `scripts/test/verify.test.ts`, `scripts/verify.mjs` (header), `.github/workflows/publish-sdk.yml` (no pnpm cache in
  its build job), docs/operations.md "CI and git" · Amends D387 and D383;
  completes D841's CI note
- Context: D387 turned CI off on 2026-11-05 because the org's included minutes were used up while the repository was
  private. It is public since 2026-11-13. GitHub's billing docs (read 2026-11-18): standard GitHub-hosted runners in
  public repositories are free and don't use the included minutes; larger runners are billed even for public
  repositories; artifacts share the plan's storage allowance with Packages (the docs don't say public repositories
  are exempt); 10 GB of cache per repository, billed only when the limit is raised above it. `develop` is frozen for
  judging and `next` holds the work.
- Decision: (1) `push.branches` is `develop`, `next`, `main`; PRs as before (`pull_request`). (2) Every job on
  `ubuntu-latest`, with a `timeout-minutes`; a test fails on any other runner, an unpinned action, `pull_request_target`
  or `workflow_run`, top-level permissions other than read, an artifact without `retention-days` ≤ 3. (3) The only
  artifact is the Playwright HTML report with the failed tests' traces, on a failure only, kept 3 days, its traces
  dropped above 25 MB (about 1 MB plus a few MB per failed attempt; no video or screenshots are recorded);
  `test-results/` is no longer uploaded (the same traces again); was 7 days and every failure. (4) Rust caches saved by
  pushes only, so PRs fill none of the 10 GB. (5) No `schedule`: GitHub runs one only on the default branch, `develop`,
  frozen; instead every push (after a merge into `next`, `develop` or `main`) runs Playwright on all three browsers,
  PRs Chromium. GitHub reads the schedule from `develop`'s copy, so until `next` merges into `develop` enabling CI
  also runs `develop`'s old nightly (see "Amended while building"); once it merges nothing runs nightly, and a
  WebKit- or Firefox-only regression is caught on the merge's push rather than overnight. (6) A new `evm` job (D841)
  gated on `evmChanged`; the sandbox job also runs the API's `test:sandbox` with `HANA_SANDBOX_REQUIRED=1`, as
  verify's sandbox lane; Playwright runs with `--forbid-only`; Foundry in the TypeScript job, so the EVM deploy tests
  on anvil (D849) run as on a machine with Foundry. (7) Every checkout with `persist-credentials: false`; no job
  reads a secret; permissions `contents: read`, the `changes` job adding `actions: read`. (8) `concurrency` unchanged
  (a newer push to the same branch or PR cancels the older run). (9) The identity probe stays disabled (D387; Lambda
  before mainnet). (10) `pnpm verify` stays the gate before a merge, CI on or not; its default tier is what CI runs on
  a PR.
- Who does what: the Tech Lead checks the organisation's $0 Actions budget is in place (it already is) and changes the
  repository settings listed in docs/operations.md "CI and git", then switches CI on (`gh workflow enable CI -R
  Hana-Technology/hana-id`, or Actions → CI → Enable workflow). Assistants never enable, run or disable a workflow,
  nor change repository or organisation settings.
- Amended while building (after the branch's independent review, 2026-11-18; to confirm): (a) **`develop`'s nightly
  runs once CI is enabled**: GitHub runs a `schedule` from the default branch's copy, and `develop`'s `ci.yml` still
  has D383's `41 3 * * *`, so until `next` merges into `develop` each night runs `develop`'s old jobs (the first night
  Playwright on WebKit and Firefox, about 10–15 min, since there is no good nightly to measure from; then only
  `changes` and the advisories while `develop` stays frozen). A failure uploads `develop`'s old artifact (the report
  and `test-results/`, no cap, 7 days, or 3 once the repository's retention is 3): about 10–40 MB for one or two
  failing tests, up to several hundred MB if a whole browser fails. Free compute, nothing deployed, no secret read.
  (b) **The $0 budget already exists**: organisation scope, Actions, $0, stop usage on, alerts to two members (read
  through the API 2026-11-18), beside $0 stop budgets for Packages, Codespaces and Git LFS; the Tech Lead's step became
  checking it. Open point, settled by the first run: whether a $0 stop budget blocks free public-repository runs; if
  it does (every job fails at once without a runner, a billing annotation), untick "stop usage" on it and keep the
  alerts. (c) Settings for the Tech Lead before switching on: artifact and log retention 3 days (caps every
  workflow's `retention-days`, a fork PR's edited copy and `develop`'s nightly included); fork PR approval for all
  external contributors; the default `GITHUB_TOKEN` read-only; optionally an allowed-actions list and SHA pinning
  required. (d) Foundry from its release tarball (`foundry_v1.5.1_linux_amd64.tar.gz`), checked against a sha256
  pinned in the workflow (GitHub's asset digest, re-computed on download), in the `evm` and TypeScript jobs, instead
  of `foundry-rs/foundry-toolchain` (which downloads without a pinned hash); `scripts/test/workflows.test.ts` now
  fails on any `curl`/`wget` download without a pinned `*_SHA256` and a `sha256sum -c` per download, and on a
  download piped into a shell. (e) `cache: ''` for setup-node in the `evm` job (its filtered install must not save a
  partial pnpm store under the lockfile's shared key) and in `publish-sdk.yml`'s build job (a release build installs
  from the registry, never from a store a CI run saved). (f) Residuals: a fork's PR runs its own `ci.yml` and can name
  `next`'s push concurrency group to cancel its runs (CI disruption only; the next push re-tests; approval for all
  external contributors closes it); advisories are re-checked only on pushes and PRs now that no nightly runs on
  `next` (Dependabot alerts are on, read 2026-11-18).
- Not verified: that free public-repository minutes never count against the $0 stop budget (they are not billed, so
  they shouldn't; the first run shows it); whether artifact storage is free for public repositories (assumed not:
  hence the size cap and 3 days); the jobs' durations on a runner (estimated from the 2026-11-04 runs, the last before
  D387); the exact label of the read-only token option and of a blocked run's annotation.
- Trade-offs: CI is free only while the repository stays public: making it private again bills every minute from the
  shared allowance (D383's numbers), so switch CI off first. Pushes to `next` and `develop` now take longer (three
  browsers), which nobody waits on. A fork's PR runs its own version of `ci.yml`, with a read-only token and no
  secrets, and a first-time contributor's waits for approval (the repository's policy, read 2026-11-18).
- Rejected: a nightly on `next` (GitHub would ignore a `schedule` there); keeping `test-results/` in the artifact (it
  doubles the traces); `pull_request_target` for fork PRs (secrets and a write token next to fork code); a third-party
  paths-filter action (D383's reason stands).


Amends: D383, D387
