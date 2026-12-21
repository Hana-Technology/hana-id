// What the runner's own e2e specs share: the test calls page built for the e2e env and served, its app registered on
// the stack, the env's hosts, and the fake sign-in over the stack's email outbox.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';
import type { Plugin } from 'vite';
import { API_URL, E2E_ENV, ISSUER_URL, PREVIEW_RPCS } from '../../../e2e/src/stack.ts';
import { liveSmokeConfig } from '../../src/config.ts';
import { smokeOrigins, type SmokeOrigins } from '../origins.ts';
import { buildPage } from '../page-build.ts';
import { startPageServer, type PageServer } from '../page-server.ts';
import type { SignIn } from '../signin-seam.ts';

/** createHana's environments in this build: the e2e env alone (as apps/e2e builds its partner page). */
const e2eEnvs: Plugin = {
  name: 'live-smoke-e2e-envs',
  enforce: 'pre',
  resolveId: (id) => (/\/envs\.generated(\.ts)?$/u.test(id) ? '\0live-smoke-e2e-envs' : null),
  load: (id) => (id === '\0live-smoke-e2e-envs' ? `export const HANA_ENVS = Object.freeze({ ${JSON.stringify(E2E_ENV.name)}: Object.freeze(${JSON.stringify(E2E_ENV)}) });` : null),
};

/** The e2e env's hosts as the runner reads a manifest; with `preview`, its `evm.preview` names the stack's providers. */
export const e2eOrigins = (preview = false): SmokeOrigins =>
  smokeOrigins({
    name: E2E_ENV.name,
    network: 'testnet',
    apiUrl: E2E_ENV.apiUrl,
    vaultOrigin: E2E_ENV.vaultOrigin,
    authOrigin: E2E_ENV.authOrigin,
    emailIssuer: { url: ISSUER_URL },
    rpc: E2E_ENV.rpc,
    rpcFallback: E2E_ENV.rpcFallback,
    ...(preview ? { evm: { preview: { chains: PREVIEW_RPCS } } } : {}),
  });

/** Builds the test calls page into a fresh folder, serves it, and registers its origin as an app on the stack. */
export async function startTestPage(): Promise<PageServer> {
  const dir = mkdtempSync(join(tmpdir(), 'lsr-page-'));
  const server = await startPageServer(dir, 0);
  const res = await fetch(`${API_URL}/__e2e/apps`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ origins: [server.origin], loginMethods: 'google,email' }) });
  expect(res.status).toBe(201);
  const { pk } = (await res.json()) as { pk: string };
  const config = liveSmokeConfig({ name: E2E_ENV.name, network: 'testnet', vaultOrigin: E2E_ENV.vaultOrigin, evm: { preview: { chains: PREVIEW_RPCS } } }, pk);
  await buildPage(dir, { configFile: false, define: { __HANA_LIVE_SMOKE__: JSON.stringify(config) }, plugins: [e2eEnvs] });
  return server;
}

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
export const emailSignIn = (to: string, calls: { n: number }): SignIn => async (page: Page) => {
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
