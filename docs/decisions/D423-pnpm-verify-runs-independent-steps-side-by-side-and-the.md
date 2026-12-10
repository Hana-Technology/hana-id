### D423. `pnpm verify` runs independent steps side by side, and the sandbox e2e 8 tests at a time
- Date 2026-11-06 · Status: **asked for by the user 2026-11-06** ("`--full` ≈ 7 min without any flakiness, the
  default tier no slower") · Built: `scripts/verify.mjs` (lanes in a phase, `schedule`, `SANDBOX_TEST_THREADS`, the
  summary's start column, wall-clock total and steps added up), `scripts/test/verify.test.ts`; the CI `e2e` job's
  `--test-threads=8`; `contracts/integration-tests/tests/e2e.rs` (`access_keys_are_limited` split into the eight
  `access_keys_*` tests, `sandbox_starts_set_no_env_vars`), `contracts/integration-tests/.cargo/config.toml`;
  docs/operations.md "CI and git" · Amends D413 (phases one step at a time except gitleaks beside the typecheck and
  the docs checks beside the unit tests) and the sandbox job's `--test-threads=1` (no record said why) · Number note:
  D423 was the next free number on `origin/develop` (D422 the highest); the unmerged `feat/email-sharing` holds
  D420–D425 locally and renumbers at its merge
- Context: `--full` took 21–22 min on the dev Mac, ~18.5 of them the sandbox e2e run one test at a time with the CPU
  mostly idle (sandbox startup and block waits). Measured on this branch's base: the suite one at a time 1096 s
  (e2e 674 s, email 126 s, governance 295 s), and one test, `access_keys_are_limited`, ~530 s of it: ~250
  transactions, most of them rejected by an access key, which near-workspaces retries 4 times each (~2.4 s per
  rejection).
- Decision:
  - **Lanes.** A phase's lanes run side by side, a lane's steps one after another; phases still run in order:
    (0) lockfile; (1) gitleaks | typecheck | contract; (2) unit tests | docs checks; (3) sandbox e2e | pack check →
    Playwright. The contract moved beside the typecheck (from cold it builds on every core for minutes: never
    beside the unit tests, D140); the unit tests' phase holds only the docs checks, in every tier (a test checks it).
    The pack check and Playwright share a lane (pack's `build:lib` rewrites `packages/web/src/envs.generated.ts` and
    the SDK's `dist/` while the stack's build bundles `@hana-id/web`). The sandbox nodes take ephemeral ports from
    the OS with near-sandbox's lock files; the Playwright stack keeps its fixed `HANA_E2E_PORT_BASE` … +50.
  - **Failure.** The first failure stops the running steps ("stopped"), nothing else starts ("not run"), its log's
    tail is printed. The table adds each step's start offset, the wall-clock total and the steps added up.
  - **Sandbox e2e at `--test-threads=8`**, in verify and CI. Every test already had its own sandbox (own ports,
    temp home dir and accounts); the wasm builds are per-binary `OnceLock`s into separate target dirs; the
    near-sandbox binary is installed by its build script (lock file and atomic rename), so nothing downloads during
    the run. One shared-state hazard was fixed: near-workspaces and near-sandbox `set_var("NEAR_SANDBOX_LOG")` at
    each sandbox start, a `setenv` while other test threads may read the environment from C (undefined behaviour
    on glibc); `contracts/integration-tests/.cargo/config.toml` sets `NEAR_ENABLE_SANDBOX_LOG` (and the same log
    filter) so they don't, and `sandbox_starts_set_no_env_vars` fails if it isn't set. The binaries still run one
    after another (one `cargo test`, as in CI).
  - **`access_keys_are_limited` split** into eight tests, one per key and check, each on its own sandbox, with
    every assertion kept (the updater key's calls now spend its 1 NEAR allowance in two tests rather than one: no
    test asserted the cumulative spend). The longest sandbox test is now ~140 s.
- Measured (dev Mac, 16 cores, idle, warm caches): the suite at 4 threads 443 s, at 8 threads 299 s, then five runs
  in a row at 8 with no failure: 310, 303, 300, 303, 306 s (e2e 131–142 s, email 32–35 s, governance 133–136 s;
  8 nodes, ~3.2 GB, 1-min load ≤ 8.6). Both long binaries are now bound by their longest test, so more threads
  barely help. `pnpm verify --full` twice on the branch: 6m18s and 5m53s (from 21–22 min), the sandbox e2e 5m05s and
  4m59s beside Playwright's 1m43s.
- Trade-offs: 8 nodes need ~3.3 GB and load a small machine; CI's 4-vCPU runner is untested at 8 (CI is off,
  D387): on its first run there, watch for sandbox start or RPC timeouts and lower the number rather than retry.
  Playwright now runs beside 8 sandbox nodes.
- Rejected: retries (they hide flakes); running the three test binaries at once (another ~2.5 min off, but three
  processes would build the same wasm into the same target dirs and race on `target/near/*.wasm`, `target/v2-src`
  and the Sputnik download: it needs a cross-process lock in the harness first); unit tests beside anything heavy
  (D140); faster sandbox blocks (changes the timing the delay tests rely on).
- Amended 2026-11-06: Playwright moved to a phase of its own after the sandbox e2e. Beside the 8 sandbox nodes,
  Firefox's `linking.spec.ts:234` (case B, link pending) timed out at 13.2 s in a `--full` run (it passes in 4–5 s alone,
  3/3); the risk was named above. `--full` gains about 1.7 min (Playwright no longer overlaps the sandbox suite).

Amends: D413
