// The runner end to end on the local e2e stack: page build and server, a kept profile, the ledger, the budget, the
// example check and the approval window checks (reload, close, Try again), the report and the exit code. Sign-in is a fake over the stack's email outbox (the real helper reads
// a real mailbox and is tested on its own).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { E2E_ENV } from '../../../e2e/src/stack.ts';
import { Budget, capsFor, readBudgetFile } from '../budget.ts';
import { defaultChecks } from '../checks/index.ts';
import type { PageServer } from '../page-server.ts';
import { profileDir } from '../profiles.ts';
import { summaryLine, writeReport } from '../report.ts';
import { runSmoke } from '../run.ts';
import { EXIT, exitCodeFor } from '../verdicts.ts';
import { emailSignIn, e2eOrigins, startTestPage } from './helpers.ts';

const origins = e2eOrigins();
let server: PageServer;
test.beforeAll(async () => {
  server = await startTestPage();
});
test.afterAll(() => server?.close());

test('the example and window checks pass, every request is in the ledger, and the kept profile skips the next sign-in', async () => {
  test.setTimeout(360_000);
  const profiles = mkdtempSync(join(tmpdir(), 'lsr-profiles-'));
  const calls = { n: 0 };
  const run = async (ids?: string[]) => {
    const budget = new Budget(capsFor(origins, readBudgetFile()));
    const out = await runSmoke({
      origins,
      engines: ['chromium'],
      // Without ids: every check that calls no provider (the preview checks have their own spec, preview.spec.ts).
      checks: ids ? defaultChecks().select(ids) : defaultChecks().select().filter((c) => !c.uses),
      signIn: emailSignIn(`live-smoke-${Date.now()}@example.com`, calls),
      pageUrl: `${server.origin}/`,
      profileDirOf: (engine) => profileDir(profiles, engine),
      budget,
      headless: true,
      staggerMs: 0,
      signInTimeoutMs: 60_000,
    });
    return { ...out, budget };
  };

  const first = await run();
  expect(first.results.map((r) => [r.check, r.engine, r.verdict])).toEqual(['personal-sign', 'window-reload', 'window-close', 'window-try-again', 'login-policy'].map((id) => [id, 'chromium', { kind: 'passed' }]));
  expect(exitCodeFor(first.results.map((r) => r.verdict))).toBe(EXIT.passed);
  expect(calls.n).toBe(1);
  const hosts = first.ledger.hosts().map((h) => h.host);
  for (const h of [new URL(E2E_ENV.vaultOrigin).host, new URL(E2E_ENV.authOrigin).host, new URL(E2E_ENV.apiUrl).host, new URL(server.origin).host]) expect(hosts).toContain(h);
  // Nothing but loopback. The capped hosts spent are the vault's NEAR reads (the stack's mocked NEAR RPC), within
  // their cap; personal_sign itself calls no provider, nor do the window checks.
  for (const h of hosts) expect(h).toMatch(/^(localhost|127\.0\.0\.1):\d+$/u);
  const spent = first.budget.table().filter((b) => b.spent > 0 && b.cap !== null);
  expect(spent.map((b) => b.host).every((h) => origins.nearHosts.includes(h))).toBe(true);
  expect(first.budget.overCap()).toEqual([]);
  const report = { env: origins.env, startedAt: new Date().toISOString(), durationMs: 1, forced: false, engines: ['chromium'], results: first.results, hosts: first.ledger.hosts(), budget: first.budget.table(), notes: [] };
  writeReport(report, mkdtempSync(join(tmpdir(), 'lsr-report-')));
  expect(summaryLine(report)).toBe(`live smoke ${origins.env}: 5 passed, exit 0`);

  const second = await run(['personal-sign']);
  expect(second.results.map((r) => r.verdict.kind)).toEqual(['passed']);
  expect(calls.n).toBe(1);
});
