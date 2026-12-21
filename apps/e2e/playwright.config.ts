// Playwright suite (docs/batch-b-spec.md "Tests → Playwright"): Chromium, WebKit and Firefox against the local stack
// (src/server/main.ts), which builds the bundles for the e2e env and serves them on loopback origins.
//
//   pnpm --filter @hana-id/e2e e2e:install   # once: the three browsers (CI adds their system dependencies)
//   pnpm --filter @hana-id/e2e e2e [--project webkit] [tests/login.spec.ts]
// First: this checkout's port base (src/port-env.ts) before src/stack.ts reads it.
import './src/port-env.ts';
import { applyFakeDate } from './src/clock-offset.ts';
import { defineConfig, devices } from '@playwright/test';
import { API_URL, portBase } from './src/stack.ts';

const CI = Boolean(process.env.CI);
// HANA_E2E_FAKE_DATE=<ISO date>: the whole run on that date (src/clock-offset.ts), one offset for the stack and every worker.
applyFakeDate();

export default defineConfig({
  testDir: 'tests',
  // A folder per port base (D942): Playwright empties its output folder when a run starts and each worker's
  // `.playwright-artifacts-<n>` when it ends, so runs side by side in one checkout (`pnpm verify --full`: a stack per
  // browser) must not share one, or each deletes the others' traces mid-test (ENOENT, a failed test).
  outputDir: `test-results/base-${portBase()}`,
  fullyParallel: true,
  forbidOnly: CI,
  // A retry keeps the failing attempt's trace, but a test that only passed on retry still fails the run: several cases
  // are timing-dependent security checks (the Approve guard, the double-click, the reused popup), where an intermittent
  // pass is a regression, not flakiness. `pnpm verify` passes --retries=1 and names each test that passed only on it
  // (D985); those checks set their own retries to 0, by file or by describe (test/no-retry.test.ts keeps it so).
  retries: CI ? 1 : 0,
  failOnFlakyTests: CI,
  workers: CI ? 2 : undefined,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: CI ? [['list'], ['html', { open: 'never' }]] : [['list']],
  use: {
    trace: 'retain-on-failure',
    actionTimeout: 15_000,
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    {
      name: 'firefox',
      use: {
        ...devices['Desktop Firefox'],
        // Firefox's shipped default (Total Cookie Protection: storage partitioned by top-level site); Playwright's own
        // profile turns it off.
        launchOptions: { firefoxUserPrefs: { 'network.cookie.cookieBehavior': 5 } },
      },
    },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
  // The stack listening on the fixed ports must be this checkout's current code (src/fingerprint.ts).
  globalSetup: './tests/global-setup.ts',
  webServer: {
    command: 'node --import tsx src/server/main.ts',
    url: `${API_URL}/__e2e/health`,
    // `pnpm verify` sets HANA_E2E_NO_REUSE (D942): its stacks are always its own, so a server that took a stack's ports
    // after verify checked them fails the run at the stack's start instead of being tested in its place.
    reuseExistingServer: !CI && !process.env.HANA_E2E_NO_REUSE,
    // The stack builds every bundle before it listens: about 6 s on the dev Mac, more on a cold 4-vCPU CI runner.
    timeout: CI ? 300_000 : 120_000,
    stdout: 'pipe',
  },
});
