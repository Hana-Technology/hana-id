// The thin Worker's tests run in Node: its fetch uses only Request, Response and its service binding, which the tests
// stand in for (the console's AuthHandler is tested in apps/console, end to end).
import { defineConfig } from 'vitest/config';
import { verifyRetry } from '../../scripts/vitest-retry.mjs';
import { NETWORK_GUARD } from '../../scripts/vitest-network.mjs';

export default defineConfig({
  test: {
    // One retry for a failing test under `pnpm verify` only (D985, scripts/vitest-retry.mjs); nothing otherwise.
    ...verifyRetry(),
    // No live network: every host but the loopback is refused (scripts/vitest-network.mjs; docs/operations.md "No live network in the unit tests").
    setupFiles: [NETWORK_GUARD],
    include: ['test/**/*.test.ts'],
    environment: 'node',
    // gen refuses a shell CLOUDFLARE_ACCOUNT_ID naming another account than a manifest's (D404): tests never inherit one.
    env: { CLOUDFLARE_ACCOUNT_ID: '' },
  },
});
