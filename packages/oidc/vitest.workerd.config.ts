// The whole suite again inside workerd (the runtime of the API, console and admin Workers), through the same
// @cloudflare/vitest-plugin the API and the watchdog use. No bindings, no network: every fetch is stubbed.
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';
import { verifyRetry } from '../../scripts/vitest-retry.mjs';
import { NETWORK_TEARDOWN, refuseOutbound } from '../../scripts/vitest-network.mjs';

export default defineConfig({
  plugins: [cloudflareTest({ miniflare: { compatibilityDate: '2026-10-01', outboundService: refuseOutbound } })],
  test: {
    // One retry for a failing test under `pnpm verify` only (D985, scripts/vitest-retry.mjs); nothing otherwise.
    ...verifyRetry(),
    // Fails the run when a Worker's fetch reached a live host (refuseOutbound, scripts/vitest-network.mjs).
    globalSetup: [NETWORK_TEARDOWN],
    include: ['test/**/*.test.ts', 'test-workerd/**/*.test.ts'],
  },
});
