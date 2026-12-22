import { realpathSync } from 'node:fs';
import { loadEnv as loadManifest } from '@hana-id/env';
import { defineConfig } from 'vitest/config';
import { DEFAULT_ENV, LIVE_SMOKE_PORT, liveSmokeConfig } from './src/config.ts';
import { verifyRetry } from '../../scripts/vitest-retry.mjs';
import { NETWORK_GUARD } from '../../scripts/vitest-network.mjs';

// Local only: served on http://localhost:5176 by `pnpm dev` and never deployed (no wrangler config, no deploy script;
// test/local-only.test.ts). The env and key come from the shell only (src/config.ts), never from .env files, and the
// configuration is resolved for every serve or build but the unit tests' (which need neither), so a refused env
// stops both.
/**
 * Vite takes a stray command-line word (a pasted `# comment`) as its root and serves that folder instead of the page.
 * The scripts name this file with `--config`, so it still loads, and any root but this package is refused.
 */
const packageRootOnly = {
  name: 'live-smoke-package-root-only',
  configResolved(c: { root: string }) {
    const real = (p: string) => {
      try {
        return realpathSync(p);
      } catch {
        return p;
      }
    };
    if (real(c.root) !== real(import.meta.dirname)) throw new Error(`live smoke page: unexpected argument: ${c.root} is not this package (run it with no arguments)`);
  },
};

export default defineConfig(() => {
  const config = !process.env.VITEST ? liveSmokeConfig(loadManifest(process.env.HANA_LIVE_SMOKE_ENV || DEFAULT_ENV), process.env.HANA_LIVE_SMOKE_PUBLISHABLE_KEY) : null;
  return {
    envDir: false as const,
    plugins: [packageRootOnly],
    define: config ? { __HANA_LIVE_SMOKE__: JSON.stringify(config) } : {},
    server: { port: LIVE_SMOKE_PORT, strictPort: true, host: 'localhost' },
    preview: { port: LIVE_SMOKE_PORT, strictPort: true, host: 'localhost' },
    test: {
      // One retry for a failing test under `pnpm verify` only (scripts/vitest-retry.mjs); nothing otherwise.
      ...verifyRetry(),
      // No live network: every host but the loopback is refused (scripts/vitest-network.mjs).
      setupFiles: [NETWORK_GUARD],
      include: ['test/**/*.test.ts', 'runner/test/**/*.test.ts', 'runner/signin/test/**/*.test.ts'],
      environment: 'node',
    },
  };
});
