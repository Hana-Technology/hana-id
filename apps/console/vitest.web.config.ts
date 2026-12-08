// The partner SPA's component tests (web/test), in happy-dom with the console's API mocked at `fetch`.
import { defineConfig } from 'vitest/config';
import { verifyRetry } from '../../scripts/vitest-retry.mjs';

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  test: {
    // One retry for a failing test under `pnpm verify` only (D985, scripts/vitest-retry.mjs); nothing otherwise.
    ...verifyRetry(),
    include: ['web/test/**/*.test.tsx'],
    environment: 'happy-dom',
  },
});
