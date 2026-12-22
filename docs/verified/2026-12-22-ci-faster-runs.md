# Verified on 2026-12-22: `ci/faster-runs`

- `docs/operations.md`: "CI and git" checked against `.github/workflows/ci.yml` and `scripts/test/workflows.test.ts` on this branch, and the durations against runs 50955113588 (before) 50971440745 (after, by hand on the branch, cold Rust cache) and 50974024227 (after, the PR's, warm); the two anvil lanes' job name (not merged)
