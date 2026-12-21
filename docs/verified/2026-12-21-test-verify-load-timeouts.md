# Verified on 2026-12-21: `test/verify-load-timeouts`

- `docs/operations.md`: the unit-test workers paragraph checked against `unitWorkers` in `scripts/verify.mjs` (at most 2 vitest workers a core across the 4 packages side by side: 5 per package on 10 cores, 8 on 16) and `VERIFY_TEST_TIMEOUT` in `scripts/vitest-retry.mjs` (15 s under verify where a config sets none; every config with its own `testTimeout` sets it after the spread), with the mini timings from verify-bm647, bm650, bm650c and bm650d (not merged, not deployed)
