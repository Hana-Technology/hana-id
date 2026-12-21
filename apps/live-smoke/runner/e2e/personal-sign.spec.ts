// The runner end to end on the local e2e stack: page build and server, a kept profile, the ledger, the budget, the
// example check and the approval window checks (reload, close, Try again), the report and the exit code. Sign-in is a fake over the stack's email outbox (the real helper reads
// a real mailbox and is tested on its own).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { Plugin } from 'vite';
import { API_URL, E2E_ENV, ISSUER_URL, PREVIEW_RPCS } from '../../../e2e/src/stack.ts';
import { liveSmokeConfig } from '../../src/config.ts';
import { Budget, capsFor, readBudgetFile } from '../budget.ts';
import { defaultChecks } from '../checks/index.ts';
import { smokeOrigins } from '../origins.ts';
import { buildPage } from '../page-build.ts';
import { startPageServer, type PageServer } from '../page-server.ts';
import { profileDir } from '../profiles.ts';
import { summaryLine, writeReport } from '../report.ts';
import { runSmoke } from '../run.ts';
import type { SignIn } from '../signin-seam.ts';
import { EXIT, exitCodeFor } from '../verdicts.ts';

/** createHana's environments in this build: the e2e env alone (as apps/e2e builds its partner page). */
const e2eEnvs: Plugin = {
  name: 'live-smoke-e2e-envs',
  enforce: 'pre',
  resolveId: (id) => (/\/envs\.generated(\.ts)?$/u.test(id) ? '\0live-smoke-e2e-envs' : null),
  load: (id) => (id === '\0live-smoke-e2e-envs' ? `export const HANA_ENVS = Object.freeze({ ${JSON.stringify(E2E_ENV.name)}: Object.freeze(${JSON.stringify(E2E_ENV)}) });` : null),
};

const origins = smokeOrigins({ name: E2E_ENV.name, network: 'testnet', apiUrl: E2E_ENV.apiUrl, vaultOrigin: E2E_ENV.vaultOrigin, authOrigin: E2E_ENV.authOrigin, emailIssuer: { url: ISSUER_URL }, rpc: E2E_ENV.rpc, rpcFallback: E2E_ENV.rpcFallback });

async function codeFor(to: string): Promise<string> {
  let code: string | undefined;
  await expect
    .poll(async () => {
      const mails = (await (await fetch(`${ISSUER_URL}/__e2e/outbox?to=${encodeURIComponent(to)}`)).json()) as { kind: string; text: string }[];
      code = /\b(\d{6})\b/u.exec(mails.filter((m) => m.kind === 'code').at(-1)?.text ?? '')?.[1];
      return code;
    }, { timeout: 15_000 })
    .toBeTruthy();
  return code as string;
}

/** The fake sign-in: the page's email login, with the code from the stack's outbox. */
const emailSignIn = (to: string, calls: { n: number }): SignIn => async (page: Page) => {
  calls.n += 1;
  const popupP = page.waitForEvent('popup');
  await page.click('[data-action="login"]');
  const popup = await popupP;
  await popup.waitForURL(/\/login\/email#/u);
  await popup.fill('#email-address', to);
  await expect(async () => {
    await popup.click('#email-send');
    await expect(popup.locator('#email-code')).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await popup.fill('#email-code', await codeFor(to));
  await Promise.all([popup.waitForEvent('close'), popup.click('#email-verify')]);
  await page.waitForSelector('body[data-state="signed-in"]');
  return { ok: true, address: ((await page.locator('[data-address]').textContent()) ?? '').trim() as `0x${string}` };
};

let server: PageServer;
test.beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lsr-page-'));
  server = await startPageServer(dir, 0);
  const res = await fetch(`${API_URL}/__e2e/apps`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ origins: [server.origin], loginMethods: 'google,email' }) });
  expect(res.status).toBe(201);
  const { pk } = (await res.json()) as { pk: string };
  const config = liveSmokeConfig({ name: E2E_ENV.name, network: 'testnet', vaultOrigin: E2E_ENV.vaultOrigin, evm: { preview: { chains: PREVIEW_RPCS } } }, pk);
  await buildPage(dir, { configFile: false, define: { __HANA_LIVE_SMOKE__: JSON.stringify(config) }, plugins: [e2eEnvs] });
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
      checks: defaultChecks().select(ids),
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
  expect(first.results.map((r) => [r.check, r.engine, r.verdict])).toEqual(['personal-sign', 'window-reload', 'window-close', 'window-try-again'].map((id) => [id, 'chromium', { kind: 'passed' }]));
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
  expect(summaryLine(report)).toBe(`live smoke ${origins.env}: 4 passed, exit 0`);

  const second = await run(['personal-sign']);
  expect(second.results.map((r) => r.verdict.kind)).toEqual(['passed']);
  expect(calls.n).toBe(1);
});
