// The staff mainnet demo's EVM preview in the real approval window, built and served for PREVIEW_ENV (src/stack.ts:
// its `evmMainnetPreview` names Base mainnet's two providers, `.test` names). The window is opened from a page on the
// vault's origin and each request posted to it as its vault would, with the demo's flags (`testApp`, `mainnetDemo`).
// The providers are answered in this browser context's routes by core's scripted node as chain 8453; the demo
// balance line's pinned mainnet origins are refused here, so no request leaves the machine.
//
// The guard checks here are timing-dependent: never retried.
import type { BrowserContext, Page, Route } from '@playwright/test';
import { approvalContent } from '@hana-id/core';
import { MAINNET_DEMO_BALANCE_ORIGINS } from '@hana-id/core/demo-config';
import { type World, answer, header, transferLog, world } from '../../../packages/core/test/evm-preview/fake-node.ts';
import { MAINNET_PREVIEW_RPCS, PARTNER_ORIGIN, PREVIEW_AUTH_ORIGIN, PREVIEW_ORIGINS, PREVIEW_RPCS, VAULT_ORIGIN } from '../src/stack.ts';
import { expect, test } from './fixtures.ts';
import FROM_SONIC from '../../../packages/core/test/fixtures/sodax-sonic-bridge-sdk-built.json' with { type: 'json' };
import TO_SONIC from '../../../packages/core/test/fixtures/sodax-sonic-bridges.json' with { type: 'json' };

test.describe.configure({ retries: 0 });

const BASE = 8453;
const ME = '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23';
const OTHER = '0x4444444444444444444444444444444444444444';
/** Circle's USDC on Base mainnet (core known-tokens.ts). */
const USDC_BASE = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const MAIN = MAINNET_PREVIEW_RPCS[BASE];
const TEST_ORIGINS = Object.values(PREVIEW_RPCS).flatMap((c) => [c.rpc, c.rpcFallback]);

/** 0.001 ETH to someone (a demo send: $8 at the fixed table, under the $9.99 limit with its fee). */
const demoSend = () => ({ type: '0x2', chainId: `0x${BASE.toString(16)}`, nonce: '0x0', gas: '0x5208', maxFeePerGas: '0x3b9aca00', maxPriorityFeePerGas: '0x1', to: OTHER, value: '0x38d7ea4c68000', data: '0x' });

type Script = (origin: string) => World | 'hang' | 'fail';
interface Providers {
  script: Script;
  calls: string[];
}

async function provide(context: BrowserContext): Promise<Providers> {
  const p: Providers = { script: () => 'hang', calls: [] };
  const cors = { 'access-control-allow-origin': PREVIEW_AUTH_ORIGIN, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type' };
  await context.route(
    (url) => PREVIEW_ORIGINS.includes(url.origin),
    async (route: Route) => {
      const r = route.request();
      const origin = new URL(r.url()).origin;
      if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      p.calls.push(origin);
      const w = p.script(origin);
      if (w === 'hang') return;
      if (w === 'fail') return route.fulfill({ status: 503, headers: cors, body: 'down' }).catch(() => undefined);
      await route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify(answer(w, r.postData() ?? '')) }).catch(() => undefined);
    },
  );
  // The balance line's pinned mainnet providers: refused here ("Couldn't read the balance"), never reached.
  await context.route((url) => MAINNET_DEMO_BALANCE_ORIGINS.includes(url.origin), (route) => route.abort());
  return p;
}

async function openWindow(page: Page): Promise<Page> {
  await page.goto(`${VAULT_ORIGIN}/e2e-preview-opener`);
  const [popup] = await Promise.all([
    page.waitForEvent('popup'),
    page.evaluate((url) => {
      const got: unknown[] = [];
      (window as unknown as { __got: unknown[] }).__got = got;
      addEventListener('message', (e) => got.push(e.data));
      window.open(url, 'hana-approve', 'popup,width=420,height=680');
    }, `${PREVIEW_AUTH_ORIGIN}/approve`),
  ]);
  await popup.setViewportSize({ width: 420, height: 680 });
  await expect(popup.getByText('Loading the request…')).toBeVisible();
  return popup;
}

/** Posts the demo send (or `tx`, from `address`) to the window as its vault would, with `flags` (the demo's by default). */
async function show(popup: Page, flags: Record<string, true> = { testApp: true, mainnetDemo: true }, tx: Record<string, string> = demoSend(), address = ME): Promise<string> {
  const { bytes } = approvalContent({ v: 1, id: 'e2e', method: 'eth_signTransaction', params: { tx: tx as never } });
  const chainId = Number(tx.chainId);
  return popup.evaluate(
    ({ bytes, address, vaultOrigin, parentOrigin, flags, chainId }) => {
      const id = crypto.randomUUID().replace(/-/gu, '');
      const data = { v: 1, t: 'hana:approve-request', id, appName: 'SwapDemo', parentOrigin, kind: 'evm_tx', chain: 'evm', address, bytes: new Uint8Array(bytes), context: { chainId }, position: 1, queued: 1, ...flags };
      const event = new MessageEvent('message', { data, origin: vaultOrigin });
      Object.defineProperty(event, 'source', { value: window.opener });
      window.dispatchEvent(event);
      return id;
    },
    { bytes: Array.from(bytes), address, vaultOrigin: VAULT_ORIGIN, parentOrigin: PARTNER_ORIGIN, flags, chainId },
  );
}

const results = async (page: Page) => ((await page.evaluate(() => (window as unknown as { __got: { t: string }[] }).__got)) ?? []).filter((m) => m.t === 'hana:approve-result') as unknown as { id: string; approved: boolean }[];
async function arm(popup: Page): Promise<void> {
  await popup.waitForTimeout(1_100);
  await popup.mouse.move(5, 5);
  await popup.mouse.move(40, 40, { steps: 3 });
}
const approveButton = (popup: Page) => popup.getByRole('button', { name: 'Approve', exact: true });
const line = (popup: Page, kind: string) => popup.locator(`.preview-slot .preview-line.${kind}`);
/** Base mainnet's blocks: a 40,000,000 gas limit (the engine's round fits under it, as on the chain). */
const baseHeaders = () => new Map(Array.from({ length: 20 }, (_, i) => [1000n - BigInt(i), { ...header(1000n - BigInt(i)), gasLimit: 40_000_000n }]));
const baseWorld = (over: Partial<World> = {}): World => world({ chainId: BASE, headers: baseHeaders(), before: { native: 10n ** 18n }, user: { kind: 'ok', gasUsed: 21_000n, logs: [] }, ...over });
const poor = () => baseWorld({ user: { kind: 'error', code: -32000, message: `insufficient funds for gas * price + value: address ${ME} have 0 want 1` } });

test.describe('the staff mainnet demo’s EVM preview (PREVIEW_ENV’s `evmMainnetPreview`)', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium: the routes answer cross-origin fetches the same way in every engine, the window is the same page');
  test.setTimeout(60_000);

  test('/approve’s policy names Base mainnet’s two providers, header and page alike', async ({ page }) => {
    const res = await page.request.get(`${PREVIEW_AUTH_ORIGIN}/approve`);
    const policy = res.headers()['content-security-policy'] ?? '';
    const meta = ((await res.text()).match(/<meta http-equiv="content-security-policy" content="([^"]+)"/iu)?.[1] ?? '').replace(/&#39;|&apos;/gu, "'");
    for (const o of [MAIN.rpc, MAIN.rpcFallback]) {
      expect(policy, o).toContain(o);
      expect(meta, o).toContain(o);
    }
  });

  test('a demo send on Base: both mainnet providers asked (never the test networks’), its line shown, and Approve answers', async ({ page, context }) => {
    const providers = await provide(context);
    providers.script = () => poor();
    const popup = await openWindow(page);
    const id = await show(popup);
    await expect(popup.getByText('Real money, test system: you could lose it.')).toBeVisible();
    await expect(line(popup, 'would-fail-funds')).toBeVisible();
    expect([...new Set(providers.calls)].sort()).toEqual([MAIN.rpc, MAIN.rpcFallback].sort());
    for (const o of TEST_ORIGINS) expect(providers.calls).not.toContain(o);
    await arm(popup);
    await approveButton(popup).click();
    await expect.poll(async () => (await results(page)).map((r) => [r.id, r.approved])).toEqual([[id, true]]);
  });

  // In the staff mainnet demo a run that can't be done shows the amber "couldn't try this out first" line (the test
  // networks stay quiet), and Approve is never held by it.
  test('one provider fails: the amber line, and Approve answers at once', async ({ page, context }) => {
    const providers = await provide(context);
    providers.script = (o) => (o === MAIN.rpc ? baseWorld() : 'fail');
    const popup = await openWindow(page);
    const id = await show(popup);
    await expect.poll(() => new Set(providers.calls).size).toBe(2);
    await expect(line(popup, 'not-tried')).toBeVisible();
    await expect(popup.locator('.preview-slot')).toHaveAttribute('data-state', 'not-tried');
    await arm(popup);
    await approveButton(popup).click();
    await expect.poll(async () => (await results(page)).map((r) => [r.id, r.approved]), { timeout: 1_500 }).toEqual([[id, true]]);
  });

  test('one provider answers otherwise: the amber line, and Approve still answers', async ({ page, context }) => {
    const providers = await provide(context);
    // The two providers report different amounts of Base's USDC leaving: their answers don't agree.
    const moving = (units: bigint) => baseWorld({ before: { native: 10n ** 18n, [USDC_BASE]: 100_000_000n }, change: { [USDC_BASE]: -units }, user: { kind: 'ok', gasUsed: 21_000n, logs: [transferLog(USDC_BASE, ME, OTHER, units)] } });
    const [a, b] = [moving(1_000_000n), moving(2_000_000n)];
    providers.script = (o) => (o === MAIN.rpc ? a : b);
    const popup = await openWindow(page);
    const id = await show(popup);
    await expect(line(popup, 'disagree')).toBeVisible();
    await arm(popup);
    await approveButton(popup).click();
    await expect.poll(async () => (await results(page)).map((r) => [r.id, r.approved])).toEqual([[id, true]]);
  });

  test('providers that never answer: Approve is never held by it', async ({ page, context }) => {
    const providers = await provide(context);
    providers.script = () => 'hang';
    const popup = await openWindow(page);
    const id = await show(popup);
    await expect.poll(() => providers.calls.length).toBeGreaterThan(0);
    await arm(popup);
    await approveButton(popup).click();
    // At most the double-check's short wait (2 s) for a first run still out.
    await expect.poll(async () => (await results(page)).map((r) => [r.id, r.approved]), { timeout: 4_000 }).toEqual([[id, true]]);
  });

  test('a request not under the demo (a test app without the demo flag): no provider asked, no slot', async ({ page, context }) => {
    const providers = await provide(context);
    providers.script = () => poor();
    const popup = await openWindow(page);
    await show(popup, { testApp: true });
    await expect(popup.getByRole('heading').first()).toBeVisible();
    await popup.waitForTimeout(1_500);
    expect(providers.calls).toEqual([]);
    await expect(popup.locator('.preview-slot')).toHaveCount(0);
  });
});

// The USDC bridge to and from Sonic is built but off: this build's block names Base alone, so the window reads every
// request with the demo's config without Sonic, even when the vault's message says its Sonic switch is on. A bridge from
// Base to Sonic (the SDK's own, core's fixture) then shows no bridge line and gets no preview, and a bridge from Sonic
// (a `route` on 146) is no demo request at all. With the switch on (a build whose block names 146, and Sonic's USDC
// checked) both show the bridge line and the preview: packages/web/test/auth/mainnet-demo-sonic-bridge-window.test.ts.
test.describe('the USDC bridge to and from Sonic in a build without Sonic’s block', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium: the window is the same page in every engine');
  test.setTimeout(60_000);
  const SONIC_ON = { testApp: true, mainnetDemo: true, mainnetDemoSonic: true } as const;
  const gas = { nonce: '0x1', gas: '0x7a120', maxFeePerGas: '0x3b9aca00', maxPriorityFeePerGas: '0x1', type: '0x2' };

  test('Base → Sonic: no bridge line, no preview, no Sonic in the lists', async ({ page, context }) => {
    const providers = await provide(context);
    providers.script = () => baseWorld();
    const b = TO_SONIC.evm.find((x) => x.name === 'Base USDC → Sonic USDC (1000000)')!;
    const popup = await openWindow(page);
    await show(popup, SONIC_ON, { ...gas, chainId: '0x2105', to: b.tx.to, value: '0x0', data: b.tx.data }, TO_SONIC.evmUser);
    await expect(popup.getByText('Real money, test system: you could lose it.')).toBeVisible();
    await popup.waitForTimeout(500);
    await expect(popup.locator('.demo-bridge')).toHaveCount(0);
    expect(providers.calls).toEqual([]);
    await expect(popup.getByText('Sonic', { exact: false })).toHaveCount(0);
  });

  test('Sonic → Base: no demo banner, no bridge line, no preview', async ({ page, context }) => {
    const providers = await provide(context);
    const b = FROM_SONIC.bridges.find((x) => x.name === 'Sonic USDC → Base USDC')!;
    const popup = await openWindow(page);
    await show(popup, SONIC_ON, { ...gas, chainId: '0x92', to: b.tx.to, value: '0x0', data: b.tx.data }, FROM_SONIC.user);
    await expect(popup.getByRole('button', { name: 'Reject' })).toBeVisible();
    await popup.waitForTimeout(500);
    await expect(popup.getByText('Real money, test system: you could lose it.')).toHaveCount(0);
    await expect(popup.locator('.demo-bridge')).toHaveCount(0);
    expect(providers.calls).toEqual([]);
  });
});
