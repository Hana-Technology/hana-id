# Verified on 2026-12-22: `test/ci-slow-test-warning`

- `docs/operations.md`: "CI and git", the new bullet on the tests close to their time limit, against `scripts/vitest-slow.mjs`, its tests (a real vitest run included), the runner's own reading of `::` and `##[` lines (actions/runner `ActionCommand.cs`) and the log and annotations of CI run 50966119484 (tests and tooling only)
