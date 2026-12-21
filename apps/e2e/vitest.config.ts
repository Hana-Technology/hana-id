import { defineConfig } from 'vitest/config';
import { verifyRetry } from '../../scripts/vitest-retry.mjs';
import { NETWORK_GUARD } from '../../scripts/vitest-network.mjs';

// Unit tests of the e2e stack itself (test/): the mocks must behave as the real services do for the suite to mean
// anything. The Playwright specs are in tests/ and run with `pnpm e2e`.
export default defineConfig({
  resolve: {
    // apps/api's Durable Object classes, run in Node (src/server/workers.ts does the same for tsx).
    alias: { 'cloudflare:workers': new URL('./src/server/cloudflare-workers.ts', import.meta.url).pathname },
  },
  test: {
    // One retry for a failing test under `pnpm verify` only (D985, scripts/vitest-retry.mjs); nothing otherwise.
    ...verifyRetry(),
    // No live network: every host but the loopback is refused (scripts/vitest-network.mjs; docs/operations.md "No live network in the unit tests").
    setupFiles: [NETWORK_GUARD],
    include: ['test/**/*.test.ts'],
    environment: 'node',
    // The stack's tests load apps/api's and the issuer's Workers in-process and make RSA keys: real work that outran
    // vitest's 5 s / 10 s defaults while the unit tests' other lanes ran beside them on a loaded machine (D942: a
    // beforeAll and an issuer test, at load averages of 40–70). apps/api's suite has the same limits for that reason.
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // apps/api's structured JSON request logs are noise in test output (set LOG=1 to see them).
    onConsoleLog: (log: string) => (process.env.LOG || !log.startsWith('{"level"') ? undefined : false),
  },
});
