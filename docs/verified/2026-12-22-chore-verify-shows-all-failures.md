# Verified on 2026-12-22: `chore/verify-shows-all-failures`

- `docs/operations.md`: "CI and git" against `scripts/verify.mjs` (`schedule`, `failureList`, `execute`): a failed step starts nothing new, what is running finishes, `--no-bail`, the list at the end, no pass recorded; and the green GitHub run before a long check (D1236) against the coordinator's scripts, which are outside this repository; the race-test rule against `scripts/race-tests.mjs` and `vitestResults`; the 15-minute limit (`LATE_LIMIT_MS`)
