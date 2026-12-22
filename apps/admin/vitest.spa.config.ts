// The staff SPA's DOM tests (test-spa): public/app.js run as the browser runs it, in a happy-dom window per test, with the admin Worker's
// API mocked at `fetch` (the routes themselves are tested in workerd: vitest.config.ts).
import { defineConfig } from 'vitest/config';
import { verifyRetry } from '../../scripts/vitest-retry.mjs';
import { NETWORK_GUARD } from '../../scripts/vitest-network.mjs';

export default defineConfig({
  test: {
    // One retry for a failing test under `pnpm verify` only (D985, scripts/vitest-retry.mjs); nothing otherwise.
    ...verifyRetry(),
    // No live network: every host but the loopback is refused (scripts/vitest-network.mjs; docs/operations.md "No live network in the unit tests").
    setupFiles: [NETWORK_GUARD],
    include: ['test-spa/**/*.test.ts'],
    environment: 'node',
    // Two files load the Worker's preview module in a `beforeAll` (its first transform is slow): the default 10 s ran
    // out on a loaded machine (2026-12-09). The same bound as the ops and API configs.
    hookTimeout: 60_000,
  },
});
