# Verified on 2026-12-21: `test/wrangler-child-env-flake`

- `docs/operations.md`: the local gate and its one retry (D985) checked against `scripts/vitest.config.ts` and `scripts/vitest-retry.mjs`: unchanged; the fix is test-only (`scripts/test/wrangler-child-env.test.ts` points its spawners at an empty private folder instead of the shared `tmpdir()`, whose listing for `.env` files timed the test out under load), and no current-state doc describes that test (not merged, not deployed)
