// Node-side tests of the usage ledger's Postgres DDL (apps/api/migrations-usage) on PGlite, or on a real Postgres when
// USAGE_TEST_DATABASE_URL is set (test-usage/db.ts). Never Neon.
import { defineConfig } from 'vitest/config';
import { verifyRetry } from '../../scripts/vitest-retry.mjs';
import { NETWORK_GUARD } from '../../scripts/vitest-network.mjs';

export default defineConfig({
  test: {
    // One retry for a failing test under `pnpm verify` only (D985, scripts/vitest-retry.mjs); nothing otherwise.
    ...verifyRetry(),
    // No live network: every host but the loopback is refused (scripts/vitest-network.mjs; docs/operations.md "No live network in the unit tests").
    setupFiles: [NETWORK_GUARD],
    include: ['test-usage/**/*.test.ts'],
    environment: 'node',
    // PGlite starts a WASM Postgres per test file.
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
