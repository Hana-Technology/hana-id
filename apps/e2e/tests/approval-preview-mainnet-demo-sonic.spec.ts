// Sonic's one switch on, in the real approval window: PREVIEW_SONIC_ENV's build names 146 in `evmMainnetPreview`
// (as sandbox-dev's manifest does), and each request is posted as the vault would under the switch (`mainnetDemoSonic`).
// A Sonic swap is allowed and previewed on Sonic's two providers; the USDC bridge to Sonic shows its line and preview
// once Sonic's USDC is off the list awaiting the Tech Lead, and none while it awaits; another mainnet stays refused.
// The switch off: PREVIEW_ENV's build (tests/approval-preview-mainnet-demo.spec.ts, its Sonic cases) and the vault's
// `mainnet_not_allowed` for 146 (tests/mainnet-demo.spec.ts). Every provider is a `.test` name answered by this
// browser context's routes (core's scripted node); the balance line's mainnet origins are refused: nothing leaves.
//
// The guard checks here are timing-dependent: never retried.
import type { BrowserContext, Page, Route } from '@playwright/test';
import { approvalContent } from '@hana-id/core';
import { MAINNET_DEMO_BALANCE_ORIGINS } from '@hana-id/core/demo-config';
import { fixedMainnetDemoPrices } from '@hana-id/core/mainnet-demo';
import { KNOWN_TOKENS_AWAITING_TECH_LEAD } from '../../../packages/core/src/known-tokens.ts';
import { sodaxSonicRouterWallet } from '../../../packages/core/src/sodax-sonic.ts';
import { type Hex, decodeFunctionData, encodeFunctionData, parseAbi } from 'viem';
import { type World, answer, header, world } from '../../../packages/core/test/evm-preview/fake-node.ts';
import { MAINNET_PREVIEW_RPCS, PARTNER_ORIGIN, PREVIEW_SONIC_AUTH_ORIGIN, PREVIEW_SONIC_ORIGINS, SONIC_PREVIEW_RPCS, VAULT_ORIGIN } from '../src/stack.ts';
import { expect, test } from './fixtures.ts';
import SONIC_SWAPS from '../../../packages/core/test/fixtures/sodax-sonic-sdk-built.json' with { type: 'json' };
import TO_SONIC from '../../../packages/core/test/fixtures/sodax-sonic-bridges.json' with { type: 'json' };

test.describe.configure({ retries: 0 });

const SONIC = SONIC_PREVIEW_RPCS[146];
const BASE = MAINNET_PREVIEW_RPCS[8453];
const SONIC_ON = { testApp: true, mainnetDemo: true, mainnetDemoSonic: true } as const;
const GAS = { nonce: '0x1', gas: '0x7a120', maxFeePerGas: '0x3b9aca00', maxPriorityFeePerGas: '0x1', type: '0x2' };
/**
 * The demo's price book as the vault sends it, with S's price live (at its fixed value): a swap valued at S's price is
 * refused while S is on the fixed table, so the allowed swap needs S live.
 */
const sLivePrices = () => {
  const b = fixedMainnetDemoPrices();
  return { atMs: Date.now(), assets: { ...b.assets, S: { usdMicros: b.assets.S.usdMicros, source: 'live' } } };
};
/** The same book with every price on the fixed table, S's included. */
const fixedPrices = () => ({ ...fixedMainnetDemoPrices(), atMs: Date.now() });
/** Sonic's USDC (core known-tokens.ts): awaiting the Tech Lead's check of Circle's page until its row moves. */
const SONIC_USDC = '0x29219dd400f2Bf60E5a23d13Be72B486D4038894';
const usdcAwaiting = Object.keys(KNOWN_TOKENS_AWAITING_TECH_LEAD.evm[146] ?? {}).some((a) => a.toLowerCase() === SONIC_USDC.toLowerCase());

const INTENT_ABI = parseAbi([
  'function createIntent((uint256 intentId, address creator, address inputToken, address outputToken, uint256 inputAmount, uint256 minOutputAmount, uint256 deadline, bool allowPartialFill, uint256 srcChain, uint256 dstChain, bytes srcAddress, bytes dstAddress, address solver, bytes data) intent)',
]);
/** The fixtures' user. */
const ME = SONIC_SWAPS.user;
/** The SDK's own S → Base USDC swap (core's built fixture), remade for 10 S (about $1.50 at S's ceiling: under the cap). */
const sonicSwap = (): Record<string, string> => {
  const built = SONIC_SWAPS.swaps.find((x) => x.name === 'Sonic S → Base USDC')!;
  const intent = decodeFunctionData({ abi: INTENT_ABI, data: built.tx.data as Hex }).args[0];
  const amount = 10n * 10n ** 18n;
  const data = encodeFunctionData({ abi: INTENT_ABI, functionName: 'createIntent', args: [{ ...intent, creator: sodaxSonicRouterWallet(ME) as Hex, inputAmount: amount, minOutputAmount: 1n, srcAddress: ME.toLowerCase() as Hex, dstAddress: ME.toLowerCase() as Hex }] });
  return { ...GAS, gas: '0x493e0', chainId: '0x92', to: built.tx.to, value: `0x${amount.toString(16)}`, data };
};

interface Providers {
  script: (origin: string) => World | 'hang';
  calls: string[];
}

async function provide(context: BrowserContext): Promise<Providers> {
  const p: Providers = { script: () => 'hang', calls: [] };
  const cors = { 'access-control-allow-origin': PREVIEW_SONIC_AUTH_ORIGIN, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type' };
  await context.route(
    (url) => PREVIEW_SONIC_ORIGINS.includes(url.origin),
    async (route: Route) => {
      const r = route.request();
      const origin = new URL(r.url()).origin;
      if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      p.calls.push(origin);
      const w = p.script(origin);
      if (w === 'hang') return;
      await route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify(answer(w, r.postData() ?? '')) }).catch(() => undefined);
    },
  );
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
    }, `${PREVIEW_SONIC_AUTH_ORIGIN}/approve`),
  ]);
  await popup.setViewportSize({ width: 420, height: 680 });
  await expect(popup.getByText('Loading the request…')).toBeVisible();
  return popup;
}

/** Posts `tx` from `address` to the window as its vault would, with the Sonic switch's flags and `extra` (its prices). */
async function show(popup: Page, tx: Record<string, string>, address: string, extra: Record<string, unknown> = {}): Promise<string> {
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
    { bytes: Array.from(bytes), address, vaultOrigin: VAULT_ORIGIN, parentOrigin: PARTNER_ORIGIN, flags: { ...SONIC_ON, ...extra }, chainId },
  );
}

const results = async (page: Page) => ((await page.evaluate(() => (window as unknown as { __got: { t: string }[] }).__got)) ?? []).filter((m) => m.t === 'hana:approve-result') as unknown as { id: string; approved: boolean }[];
async function arm(popup: Page): Promise<void> {
  await popup.waitForTimeout(1_100);
  await popup.mouse.move(5, 5);
  await popup.mouse.move(40, 40, { steps: 3 });
}
const headers = () => new Map(Array.from({ length: 20 }, (_, i) => [1000n - BigInt(i), { ...header(1000n - BigInt(i)), gasLimit: 40_000_000n }]));
const chainWorld = (chainId: number): World => world({ chainId, ...(chainId === 146 ? { family: 'sonic' as const } : {}), headers: headers(), before: { native: 10n ** 21n }, user: { kind: 'ok', gasUsed: 200_000n, logs: [] } });

test.describe('Sonic’s one switch on (PREVIEW_SONIC_ENV’s `evmMainnetPreview` names 146)', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium: the routes answer cross-origin fetches the same way in every engine, the window is the same page');
  test.setTimeout(60_000);

  test('/approve’s policy names Sonic’s two providers beside Base’s', async ({ page }) => {
    const policy = (await page.request.get(`${PREVIEW_SONIC_AUTH_ORIGIN}/approve`)).headers()['content-security-policy'] ?? '';
    for (const o of [SONIC.rpc, SONIC.rpcFallback, BASE.rpc, BASE.rpcFallback]) expect(policy, o).toContain(o);
  });

  test('a Sonic swap (10 S → USDC on Base), S’s price live: the demo’s banner, its preview asked of Sonic’s two providers, and Approve answers', async ({ page, context }) => {
    const providers = await provide(context);
    providers.script = () => chainWorld(146);
    const popup = await openWindow(page);
    const id = await show(popup, sonicSwap(), ME, { demoPrices: sLivePrices() });
    await expect(popup.getByText(/This can move about \$/u)).toBeVisible();
    await expect(popup.getByText('Real money, test system: you could lose it.')).toBeVisible();
    await expect(popup.locator('.preview-slot')).toBeVisible();
    await expect.poll(() => [...new Set(providers.calls)].sort()).toEqual([SONIC.rpc, SONIC.rpcFallback].sort());
    await arm(popup);
    await popup.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect.poll(async () => (await results(page)).map((r) => [r.id, r.approved])).toEqual([[id, true]]);
  });

  test('the same swap with S’s price on the fixed table: the can’t-value state (no amount), and no preview', async ({ page, context }) => {
    const providers = await provide(context);
    providers.script = () => chainWorld(146);
    const popup = await openWindow(page);
    await show(popup, sonicSwap(), ME, { demoPrices: fixedPrices() });
    // The window can't value it, so it shows the limit alone and previews nothing; the vault refuses it in the demo's
    // can't-value words before the key is used (core mainnet-demo-sonic-fixed-s.test.ts).
    await expect(popup.locator('.mainnet-demo')).toContainText('Journear’s limit is $9.99 each time.');
    await expect(popup.getByText(/This can move about/u)).toHaveCount(0);
    await popup.waitForTimeout(500);
    await expect(popup.locator('.preview-slot')).toHaveCount(0);
    expect(providers.calls).toEqual([]);
  });

  test(`the USDC bridge Base → Sonic: ${usdcAwaiting ? 'Sonic’s USDC awaits the Tech Lead, so it can’t be valued: no amount, no bridge line, no preview' : 'the bridge line, previewed on Base'}`, async ({ page, context }) => {
    const providers = await provide(context);
    providers.script = () => chainWorld(8453);
    const b = TO_SONIC.evm.find((x) => x.name === 'Base USDC → Sonic USDC (1000000)')!;
    const popup = await openWindow(page);
    await show(popup, { ...GAS, chainId: '0x2105', to: b.tx.to, value: '0x0', data: b.tx.data }, TO_SONIC.evmUser);
    await expect(popup.getByText('Real money, test system: you could lose it.')).toBeVisible();
    if (usdcAwaiting) {
      // The refusal state: the window can't value it (its token is on no list), so it shows the limit alone, no amount,
      // no bridge line and no preview. The vault, which values every request again before the key is used, refuses it
      // as unpriced (core mainnet-demo-sonic.test.ts, "every awaiting token refused").
      await expect(popup.locator('.mainnet-demo')).toContainText('Journear’s limit is $9.99 each time.');
      await expect(popup.getByText(/This can move about/u)).toHaveCount(0);
      await popup.waitForTimeout(500);
      await expect(popup.locator('.demo-bridge')).toHaveCount(0);
      expect(providers.calls).toEqual([]);
    } else {
      await expect(popup.locator('.demo-bridge')).toBeVisible();
      await expect.poll(() => [...new Set(providers.calls)].sort()).toEqual([BASE.rpc, BASE.rpcFallback].sort());
    }
  });

  test('another mainnet (Ethereum, chain 1) under the switch: no demo banner, no provider asked', async ({ page, context }) => {
    const providers = await provide(context);
    providers.script = () => chainWorld(1);
    const popup = await openWindow(page);
    await show(popup, { ...GAS, chainId: '0x1', to: '0x4444444444444444444444444444444444444444', value: '0x38d7ea4c68000', data: '0x' }, SONIC_SWAPS.user);
    await expect(popup.getByRole('button', { name: 'Reject' })).toBeVisible();
    await popup.waitForTimeout(500);
    await expect(popup.getByText('Real money, test system: you could lose it.')).toHaveCount(0);
    await expect(popup.locator('.preview-slot')).toHaveCount(0);
    expect(providers.calls).toEqual([]);
  });
});
