# Verified on 2026-12-22: `test/ci-timeouts`

- `docs/operations.md`: "CI and git", the bullet on heavy tests: set-up in hooks with their own limit, `MINUTE_WAIT_LIMIT_MS` for the tests that wait 15 s or more for a clock minute, and the remembered package lookup in `scripts/change-reach.mjs`, against the tests changed on this branch and the test times of the CI runs of 2026-12-22 (tests and tooling only)
