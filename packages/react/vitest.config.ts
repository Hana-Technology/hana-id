import { defineConfig } from 'vitest/config';
import { verifyRetry } from '../../scripts/vitest-retry.mjs';
import { NETWORK_GUARD } from '../../scripts/vitest-network.mjs';

export default defineConfig({
  test: {
    // One retry for a failing test under `pnpm verify` only (D985, scripts/vitest-retry.mjs); nothing otherwise.
    ...verifyRetry(),
    // No live network: every host but the loopback is refused (scripts/vitest-network.mjs; docs/operations.md "No live network in the unit tests").
    setupFiles: [NETWORK_GUARD],
    include: ['test/**/*.test.{ts,tsx}'],
    environment: 'node',
  },
});
