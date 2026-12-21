// The NEAR meta-transaction tests against a real node (test-sandbox/, D731): Node, the files side by side (D942: each
// starts its own near-sandbox, with its own home and ports, and mostly waits for blocks; 232 s one at a time, 140 s
// so). Run by `pnpm --filter @hana-id/api test:sandbox` and by `pnpm verify`'s sandbox lane after the stamps tests
// (they build the stamps wasm these read); skipped when no binary is found unless HANA_SANDBOX_REQUIRED=1.
import { defineConfig } from 'vitest/config';
import { verifyRetry } from '../../scripts/vitest-retry.mjs';
import { NETWORK_GUARD } from '../../scripts/vitest-network.mjs';

export default defineConfig({
  test: {
    // One retry for a failing test under `pnpm verify` only (D985, scripts/vitest-retry.mjs); nothing otherwise.
    ...verifyRetry(),
    // No live network: every host but the loopback is refused (scripts/vitest-network.mjs; docs/operations.md "No live network in the unit tests").
    setupFiles: [NETWORK_GUARD],
    include: ['test-sandbox/**/*.test.ts'],
    environment: 'node',
    fileParallelism: true,
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
