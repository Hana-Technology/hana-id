// The frozen vectors again, inside workerd (the Workers runtime the email issuer runs on), through the same
// @cloudflare/vitest-plugin the API and the watchdog use. No bindings, no network: the test only computes.
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';
import { verifyRetry } from '../../scripts/vitest-retry.mjs';
import { refuseOutbound } from '../../scripts/vitest-network.mjs';

export default defineConfig({
  plugins: [cloudflareTest({ miniflare: { compatibilityDate: '2026-10-01', outboundService: refuseOutbound } })],
  test: {
    // One retry for a failing test under `pnpm verify` only (D985, scripts/vitest-retry.mjs); nothing otherwise.
    ...verifyRetry(),
    include: ['test-workerd/**/*.test.ts'],
  },
});
