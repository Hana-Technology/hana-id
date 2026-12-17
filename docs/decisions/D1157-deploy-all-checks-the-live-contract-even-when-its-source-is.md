### D1157. deploy:all checks the live contract even when its source is unchanged
- Date 2026-12-17 · Status: **accepted (decided by the Tech Lead 2026-12-17: option A, strict)** (relayed by the hana-id-decisions session; a tooling fix from PR 526's security review, L1) · Branch: `fix/deploy-gate-deferred-upgrade` · Amends D1051's contract gate and D1117
- **Decision.** `deploy:all`'s contract gate asks for the same evidence whether `contracts/hana-signer` changed since
  the env's last deploy tag or not: a `contract:verify` pass noted for this env and this checkout's contract source
  (or for a build it differs from only in test-only files, D1117) whose code hash the signer runs now (a public
  `view_account`, read only). An unchanged source, or one changed only in test-only files, no longer goes ahead on
  the tag's word alone. Without that evidence the run is refused before any code is given, with one choice a line:
  `corepack pnpm contract:verify <env>` when nothing is owed (it only reads, and notes the pass); `contract:prepare
  <env>` at this commit, then `contract:verify`, when `.secrets/<env>/contract-upgrade.json` is gone; the upgrade
  (`contract:prepare`, then its steps) when it is owed; or `--contract-after` from a terminal (the deploy console has
  no such option). When the noted pass is for older source and the signer still runs that pass's code, the refusal
  first says that an earlier release put the upgrade off and it still hasn't run, and lists the upgrade first. A live
  hash that can't be read, or no such account, refuses (fail closed), as for a changed source. `--contract-after`
  still goes ahead. The deploy console's contract panel shows the gate's own refusal text.
- **Why.** After one release with `--contract-after` (or one deployed step by step while the contract waited), the
  new deploy tag carries the new contract source, so the next `deploy:all` said "unchanged: no contract upgrade in
  this release" although the upgrade never ran, and nothing reminded the operator that the live contract was still
  the old code. sandbox-dev's 2026-12-14 release was that pattern, done by hand.
- **The first run after this ships.** sandbox-dev's only `contract:verify` (the v7 upgrade, 2026-12-14, at `develop`
  @ `48a92ee0`) ran before passes were noted (D1051), so its first `deploy:all` after this is refused until one
  `corepack pnpm contract:verify sandbox-dev` (reads only; it uses the 2026-12-14 `contract-upgrade.json`) notes the
  pass, or until the allocator upgrade, which ends with one. That pass (source `0cdaaad37c01`, code `HFWuVq9J…`)
  differs from `next`'s contract source only in `src/tests/`, so the gate takes it by D1117's same-build rule.
- **Rejected.** (B) Taking `contract:prepare`'s record alone (the live hash equals the prepared build's) when no pass
  is noted: no extra command, but it skips `contract:verify`'s layout, pending-upgrade and migration-flag checks and
  adds a second kind of evidence. (C) Letting an env with no noted pass at all go ahead with a warning: it misses a
  put-off upgrade on exactly such an env, which is sandbox-dev today. (D) `deploy:all` running `contract:verify`'s
  checks itself and noting the pass: the same evidence without the command, but `deploy:all` would write
  `contract-verified.json` and still depend on `contract-upgrade.json`. A marker written by `--contract-after` runs:
  a second record, and blind to deploys made step by step. Building the wasm to compare hashes: not reproducible
  across machines, and minutes a run.
- Address impact: **none**.
