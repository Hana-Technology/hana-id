// The EVM preview's anvil lane (D976): the engine against a real EVM node, `anvil --hardfork prague` on a free
// loopback port started by each test file, with honest and deliberately dishonest fixture contracts
// (test-anvil/evm-preview/fixtures). Nothing here talks to a public network. Run by
// `pnpm --filter @hana-id/core test:anvil` and by `pnpm verify`'s `anvil-preview` lane; without anvil on the PATH every
// test skips and says so, unless HANA_ANVIL_REQUIRED=1 (then they fail).
import { defineConfig } from 'vitest/config';
import { verifyRetry } from '../../scripts/vitest-retry.mjs';
import { NETWORK_GUARD } from '../../scripts/vitest-network.mjs';

export default defineConfig({
  test: {
    // One retry for a failing test under `pnpm verify` only (D985, scripts/vitest-retry.mjs); nothing otherwise.
    ...verifyRetry(),
    // No live network: every host but the loopback is refused (scripts/vitest-network.mjs; docs/operations.md "No live network in the unit tests").
    setupFiles: [NETWORK_GUARD],
    include: ['test-anvil/**/*.test.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
