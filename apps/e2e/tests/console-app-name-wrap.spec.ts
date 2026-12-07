// An app name shaped like a wallet address (D970: stored before the app-name rule refused it, so one long run with no
// spaces) on the partner console at phone width: the apps list, the app's header and its Branding page wrap the name
// instead of making the page wider than the screen. Run in each browser's admin lane (its lease held), the real console
// over the lane's own API; the name is written by SQL (`POST /__e2e/lane/labels {action: 'name'}`), as no rule applies
// to a name stored before it.
import type { Page, TestInfo } from '@playwright/test';
import { CONSOLE_LANES } from '../src/stack.ts';
import { expect, test } from './admin-fixtures.ts';

test.describe.configure({ mode: 'default' });

const PHONE = { width: 390, height: 844 } as const;
const ADDRESS_NAME = 'Send to 0x9f1E4b7A0c3D5e6F8a1B2c3D4e5F6a7B8c9D0e1F';
const NOTE = 'Users see this name as “Unnamed app” because it looks like a wallet address. Rename it.';

const consoleOf = (info: TestInfo): string => (CONSOLE_LANES as Record<string, { origin: string }>)[info.project.name]!.origin;

async function labels(lane: string, body: Record<string, unknown>): Promise<{ state: { orgId: string; appId: string } }> {
  const res = await fetch(`${lane}/__e2e/lane/labels`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const text = await res.text();
  expect(res.status, text).toBe(200);
  return JSON.parse(text) as { state: { orgId: string; appId: string } };
}

async function fitsTheScreen(page: Page, what: string): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth), `${what}: the page is wider than the screen`).toBeLessThanOrEqual(PHONE.width);
}

test('a wallet-address app name wraps at 390 px: the apps list, the app’s header and Branding never scroll sideways', async ({ page, lane }, info) => {
  const origin = consoleOf(info);
  await labels(lane, { action: 'reset' });
  const { state } = await labels(lane, { action: 'name', name: ADDRESS_NAME });
  await page.setViewportSize(PHONE);

  await page.goto(`${origin}/__e2e/console/sign-in?to=${encodeURIComponent(`/orgs/${state.orgId}`)}`);
  await expect(page.locator('.app-row-name', { hasText: ADDRESS_NAME })).toBeVisible();
  await fitsTheScreen(page, 'the apps list');

  await page.goto(`${origin}/orgs/${state.orgId}/apps/${state.appId}`);
  await expect(page.locator('h1', { hasText: ADDRESS_NAME })).toBeVisible();
  await fitsTheScreen(page, 'the app’s overview');

  await page.goto(`${origin}/orgs/${state.orgId}/apps/${state.appId}/branding`);
  await expect(page.getByText(NOTE)).toBeVisible();
  await fitsTheScreen(page, 'Branding');
});
