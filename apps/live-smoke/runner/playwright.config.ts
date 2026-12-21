// The runner's own test against the local e2e stack (apps/e2e's, started here; never sandbox-dev): the runner drives
// the real test calls page, vault and approval window with a fake sign-in, and the example check must pass.
//   corepack pnpm --filter @hana-id/live-smoke test:runner-e2e
// The stack's ports follow HANA_E2E_PORT_BASE (apps/e2e/src/port-env.ts); the page server takes a free port.
import '../../e2e/src/port-env.ts';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from '@playwright/test';
import { API_URL, portBase } from '../../e2e/src/stack.ts';

export default defineConfig({
  testDir: 'e2e',
  outputDir: join(tmpdir(), `hana-live-smoke-runner-e2e-${portBase()}`),
  workers: 1,
  retries: 0,
  timeout: 180_000,
  reporter: [['list']],
  webServer: {
    command: 'node --import tsx src/server/main.ts',
    cwd: '../../e2e',
    url: `${API_URL}/__e2e/health`,
    // Always a stack of its own: a server already on these ports fails the start instead of being tested.
    reuseExistingServer: false,
    timeout: 180_000,
    stdout: 'pipe',
  },
});
