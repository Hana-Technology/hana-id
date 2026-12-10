### D383. CI runs only the jobs a change can affect; WebKit and Firefox nightly; the identity probe every 3 hours
- Date 2026-11-05 · Status: **asked for by the user** (implementation choices: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code)) · Built:
  `.github/workflows/ci.yml` (job `changes`, the gates, the nightly schedule), `scripts/ci-changes.mjs`,
  `.github/workflows/identity-probe.yml` (`17 */3 * * *`) · Amends D382
- Context: Nov 1–5 hana-id used about 2 270 billed Actions minutes (about $13.60 at $0.006 a minute; the org's
  included minutes, shared by every repo, were already used up). About 14 pushes a day to `develop` each ran every
  job (about 33 billed minutes): sandbox e2e 698 min, Playwright 526, TypeScript 424, the probe 303 (most of it
  before D382). Only 5 of the 73 `develop` commits touched `contracts/`, and 17 changed only docs.
- Decision: a `changes` job decides per run (docs/operations.md "CI and git"). The Rust jobs run only for changes
  under `contracts/` or the three files the Rust tests read outside it; Playwright and the pack check only for changes
  outside `docs/`, `contracts/` and Markdown; gitleaks and the TypeScript job always (its tests read docs and
  contracts). A push is measured from the last successful push run on its branch, not the previous commit, so a
  cancelled or failed run's changes are tested again. Playwright runs Chromium on pushes and PRs; WebKit and Firefox
  nightly on `develop` (when web code changed since the last good nightly), all three on `main` and manual runs. The
  probe runs every 3 hours at :17 (about 240 billed minutes a month, from about 720).
- Trade-offs: a WebKit- or Firefox-only regression (D381's was one) is caught within a day, not on its push; a new
  Rust read outside `contracts/` that isn't added to the script would skip the Rust jobs (a test fails for the
  `repo root` reads the Rust tests make today, and `main` and manual runs always run everything); a key of an
  attacker's own served to the probe is caught within 3 hours rather than one (the watchdog's check is unchanged,
  and neither closes D210's gap).
- Revisit at the mainnet-readiness check: with D382's question (the probe's interval or a cheaper outside runner).
- Rejected: `dorny/paths-filter` (a third-party action with the repo's checkout; the script is short and tested);
  skipping the TypeScript job for docs-only changes (`packages/playbooks` tests read `docs/`); measuring a push from
  `github.event.before` (a cancelled run's changes would never be tested); disabling `cancel-in-progress` instead (it
  costs the minutes back).


Amends: D382, D387
Superseded by: GitHub workflow settings; `docs/mainnet-readiness.md` 4.20, 5.10: Both workflows disabled while only testnet runs; before mainnet CI back on and the probe on AWS Lambda + EventBridge (D387) (was: The outside identity-JWKS probe runs every 3 hours on GitHub Actions (D383); CI runs on every push and PR (D383))
Superseded by: `.github/workflows/ci.yml`, `scripts/ci-changes.mjs`, `scripts/test/workflows.test.ts`; docs/operations.md "CI and git": CI ready to switch on at no cost while the repository is public (standard runners only, artifacts on failure, 3 days), on PRs and pushes to `develop`, `next` and `main`; all three browsers on each push, no nightly; the EVM delegate job; the probe still off (D857) (was: D387: CI off while only testnet runs; D383: Playwright's WebKit and Firefox nightly on `develop`, CI on pushes to `develop` and `main`)
