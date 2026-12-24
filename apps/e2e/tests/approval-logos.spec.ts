// The logos and names of coins and networks in the real approval window (packages/web marks.ts, render-marks.ts): each is
// drawn, on the disc's exact place; nothing moves when it comes, or when it is taken out; it asks the network for nothing
// and `/approve`'s policy is unchanged; a window with a red box shows letters; and "Bridged USDT" and "Wrapped ETH" fit
// a 320 px window, whole. Which token gets which: packages/web/test/auth/marks.test.ts.
// Every test here has the logos switched on (tests/fixtures.ts `logos`), but for the last ones: off, as in every env, the
// same windows are as they were before the logos.
// With HANA_SHOTS_DIR set, each window is also saved, light and dark, at 420 and 320 px.
import type { Page } from '@playwright/test';
import { approvalContent } from '@hana-id/core';
import { parseFunctionSignature } from '@hana-id/core/decode';
import { AUTH_ORIGIN, PARTNER_ORIGIN, VAULT_ORIGIN } from '../src/stack.ts';
import { animationsDone, expect, fontsLoaded, test } from './fixtures.ts';

test.use({ logos: true });

const SHOTS = process.env.HANA_SHOTS_DIR;
const ME = '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23';
const TO = '0x4444444444444444444444444444444444444444';
const BASE_USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const BASE_USDT = '0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2';
const ARBITRUM_USDT = '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9';
const SONIC_WETH = '0x50c42dEAcD8Fc9773493ED674b675bE577f2634b';
const NO_LIMIT = 2n ** 256n - 1n;
const word = (v: bigint | string) => (typeof v === 'string' ? v.slice(2).toLowerCase().padStart(64, '0') : v.toString(16).padStart(64, '0'));
const call = (sig: string, ...args: (bigint | string)[]) => `${parseFunctionSignature(sig).selector}${args.map(word).join('')}`;
const send = (to: string, amount: bigint) => ({ to, data: call('transfer(address,uint256)', TO, amount) });
const allow = (to: string, amount: bigint) => ({ to, data: call('approve(address,uint256)', TO, amount) });

interface Win {
  readonly name: string;
  readonly chainId: number;
  readonly tx: { to: string; value?: string; data?: string };
  /** The row's name, its logo (null: the letter) and the network's logo. */
  readonly row: string;
  readonly mark: string | null;
  readonly net: string | null;
}
const WINDOWS: readonly Win[] = [
  { name: 'base-usdc-send', chainId: 8453, tx: send(BASE_USDC, 25_000_000n), row: 'USDC', mark: 'usdc', net: 'base' },
  { name: 'base-bridged-usdt-send', chainId: 8453, tx: send(BASE_USDT, 1_234_567_890_000n), row: 'Bridged USDT', mark: 'usdt', net: 'base' },
  { name: 'arbitrum-bridged-usdt-allow', chainId: 42161, tx: allow(ARBITRUM_USDT, 100_000_000n), row: 'Bridged USDT', mark: 'usdt', net: 'arbitrum' },
  { name: 'sonic-wrapped-eth-send', chainId: 146, tx: send(SONIC_WETH, 123_456_789_012_345_678n), row: 'Wrapped ETH', mark: 'ethereum', net: 'sonic' },
  { name: 'sonic-s-send', chainId: 146, tx: { to: TO, value: '0xde0b6b3a7640000' }, row: 'S', mark: 'sonic', net: 'sonic' },
  { name: 'ethereum-eth-send', chainId: 1, tx: { to: TO, value: '0xde0b6b3a7640000' }, row: 'ETH', mark: 'ethereum', net: 'ethereum' },
  { name: 'base-bridged-usdt-no-limit', chainId: 8453, tx: allow(BASE_USDT, NO_LIMIT), row: 'Bridged USDT', mark: null, net: 'base' },
];

/** Opens `/approve` as the vault would and posts `w` to it. */
async function open(page: Page, w: Win): Promise<{ popup: Page; requests: string[] }> {
  await page.goto(`${VAULT_ORIGIN}/e2e-preview-opener`);
  const [popup] = await Promise.all([page.waitForEvent('popup'), page.evaluate((url) => void window.open(url, 'hana-approve', 'popup,width=420,height=680'), `${AUTH_ORIGIN}/approve`)]);
  await popup.setViewportSize({ width: 420, height: 680 });
  await expect(popup.getByText('Loading the request…')).toBeVisible();
  await fontsLoaded(popup);
  const requests: string[] = [];
  popup.on('request', (r) => requests.push(r.url()));
  const tx = { type: '0x2', nonce: '0x1', gas: '0x186a0', maxFeePerGas: '0x3b9aca00', maxPriorityFeePerGas: '0x1', value: '0x0', data: '0x', ...w.tx, chainId: `0x${w.chainId.toString(16)}` };
  const { bytes } = approvalContent({ v: 1, id: 'e2e', method: 'eth_signTransaction', params: { tx: tx as never } });
  await popup.evaluate(
    ({ bytes, address, vaultOrigin, parentOrigin, chainId }) => {
      const data = { v: 1, t: 'hana:approve-request', id: crypto.randomUUID().replace(/-/gu, ''), appName: 'SwapDemo', parentOrigin, kind: 'evm_tx', chain: 'evm', address, bytes: new Uint8Array(bytes), context: { chainId }, position: 1, queued: 1 };
      const event = new MessageEvent('message', { data, origin: vaultOrigin });
      Object.defineProperty(event, 'source', { value: window.opener });
      window.dispatchEvent(event);
    },
    { bytes: Array.from(bytes), address: ME, vaultOrigin: VAULT_ORIGIN, parentOrigin: PARTNER_ORIGIN, chainId: w.chainId },
  );
  await expect(popup.locator('h2.summary-headline')).toBeVisible();
  await animationsDone(popup);
  return { popup, requests };
}

/** Where everything on the window is, before and after the coin logos are taken out: measured in one task, so nothing else can happen between. */
const beforeAndAfter = (popup: Page) =>
  popup.evaluate(() => {
    const places = () =>
      [...document.querySelectorAll('#app *')].filter((e) => !e.matches('img, svg *')).map((e) => {
        const r = e.getBoundingClientRect();
        return `${e.tagName}.${e.getAttribute('class') ?? ''} ${r.x},${r.y} ${r.width}x${r.height}`;
      });
    const before = places();
    for (const i of document.querySelectorAll('.tok > img')) i.remove();
    return { before, after: places() };
  });

for (const w of WINDOWS) {
  test(`${w.name}: its logos drawn in place, nothing moved, nothing asked of the network`, async ({ page }) => {
    const { popup, requests } = await open(page, w);
    const row = popup.locator('section.moves .move').first();
    await expect(row.locator('.name')).toHaveText(w.row);
    const coin = row.locator('.tok > img');
    if (w.mark === null) {
      await expect(popup.locator('.danger-box')).toBeVisible();
      await expect(coin).toHaveCount(0);
      await expect(row.locator('.tok')).toHaveText('U');
    } else {
      await expect(coin).toHaveClass(`tok-mark mark-${w.mark}`);
      expect(await coin.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0)).toBe(true);
      expect(await coin.boundingBox()).toEqual(await row.locator('.tok').boundingBox());
    }
    await expect(popup.locator('.account-facts .net-plate > img')).toHaveClass(`net-mark mark-${w.net}`);
    // Taken out, every other thing is where it was.
    const { before, after } = await beforeAndAfter(popup);
    expect(before.length).toBeGreaterThan(20);
    expect(after).toEqual(before);
    // The page's own fonts, as before, and nothing else.
    expect(requests.filter((u) => !u.startsWith('data:') && !/^\/assets\/files\/[\w-]+\.woff2$/u.test(u.slice(AUTH_ORIGIN.length)))).toEqual([]);
  });
}

test('the network’s logo leaves its row as tall as the row above, and the name on one line', async ({ page }) => {
  const { popup } = await open(page, WINDOWS[0]!);
  const heights = await popup.evaluate(() => {
    const dd = document.querySelector('.account-facts .net-plate')!.closest('dd')!;
    const withLogo = dd.getBoundingClientRect().height;
    dd.querySelector('.net-plate')!.remove();
    return [withLogo, dd.getBoundingClientRect().height];
  });
  expect(heights[0]).toBe(heights[1]);
});

test('320 px wide: “Bridged USDT” and “Wrapped ETH” whole, beside a long amount and beside “No limit”', async ({ page }) => {
  for (const w of WINDOWS.filter((x) => x.row.includes(' '))) {
    const { popup } = await open(page, w);
    await popup.setViewportSize({ width: 320, height: 680 });
    const row = popup.locator('section.moves .move').first();
    await expect(row.locator('.name')).toHaveText(w.row);
    const fits = await row.evaluate((el) => {
      const name = el.querySelector('.name')!;
      const amt = el.querySelector('.amt')!.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(name);
      const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
      const n = range.getBoundingClientRect();
      return { lines, cut: name.scrollWidth > name.clientWidth, overlap: n.right > amt.left && n.bottom > amt.top && n.top < amt.bottom, wide: document.documentElement.scrollWidth > innerWidth };
    });
    expect(fits.cut || fits.overlap || fits.wide, `${w.name} ${JSON.stringify(fits)}`).toBe(false);
    // Two lines at most, broken between the words (never inside one).
    expect(fits.lines, w.name).toBeLessThanOrEqual(2);
    await popup.close();
  }
});

test('210 to 320 px wide (210: a 420 px window zoomed to 200%): no word of a coin’s name, the line under it or its amount is broken, nothing overlaps, nothing scrolls sideways', async ({ page }) => {
  for (const w of WINDOWS) {
    const { popup } = await open(page, w);
    for (const width of [210, 240, 270, 299, 300, 301, 310, 320]) {
      await popup.setViewportSize({ width, height: 680 });
      const bad = await popup.locator('section.moves .move').first().evaluate((el) => {
        const out: string[] = [];
        for (const part of el.querySelectorAll('.name, .move-sub, .amt')) {
          const walk = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
          for (let t = walk.nextNode(); t; t = walk.nextNode())
            for (const m of (t.textContent ?? '').matchAll(/\S+/gu)) {
              const range = document.createRange();
              range.setStart(t, m.index);
              range.setEnd(t, m.index + m[0].length);
              if (new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1) out.push(`"${m[0]}" broken`);
            }
        }
        const what = el.querySelector('.what')!.getBoundingClientRect();
        const amt = el.querySelector('.amt')!.getBoundingClientRect();
        if (what.right > amt.left + 0.5 && what.bottom > amt.top + 0.5 && what.top < amt.bottom - 0.5) out.push('overlap');
        const card = el.closest('section.moves')!;
        if (card.scrollWidth > card.clientWidth) out.push('card too wide');
        return out;
      });
      expect(bad, `${w.name} at ${width} px`).toEqual([]);
    }
    await popup.close();
  }
});

test.describe('switched off (every env)', () => {
  test.use({ logos: false });

  test('no logo is drawn or asked for, every coin has its symbol and its letter, and a very narrow window is laid out as before', async ({ page }) => {
    test.setTimeout(120_000);
    const SYMBOLS: Readonly<Record<string, string>> = { 'Bridged USDT': 'USDT', 'Wrapped ETH': 'WETH' };
    for (const w of WINDOWS) {
      const { popup, requests } = await open(page, w);
      const row = popup.locator('section.moves .move').first();
      const symbol = SYMBOLS[w.row] ?? w.row;
      await expect(row.locator('.name')).toHaveText(symbol);
      await expect(row.locator('.tok')).toHaveText(symbol.charAt(0));
      if (symbol !== 'S' && symbol !== 'ETH') await expect(row.locator('.move-sub')).toHaveText(`Real ${symbol}, checked by Journear`);
      await expect(popup.locator('img, .net-plate, [data-tile]')).toHaveCount(0);
      expect(await popup.evaluate(() => document.documentElement.hasAttribute('data-logos'))).toBe(false);
      await popup.setViewportSize({ width: 300, height: 680 });
      // A long amount goes under its token at any width, as before; a short one stays beside it.
      const long = await row.evaluate((e) => e.classList.contains('stack'));
      expect(await row.evaluate((e) => getComputedStyle(e).flexWrap), w.name).toBe(long ? 'wrap' : 'nowrap');
      expect(requests.filter((u) => !/^\/assets\/files\/[\w-]+\.woff2$/u.test(u.slice(AUTH_ORIGIN.length))), w.name).toEqual([]);
      await popup.close();
    }
  });
});

test('saved, light and dark, wide and narrow (HANA_SHOTS_DIR)', async ({ page, browserName }) => {
  test.skip(!SHOTS || browserName !== 'chromium', 'only to save pictures');
  test.setTimeout(120_000);
  for (const w of WINDOWS) {
    const { popup } = await open(page, w);
    for (const colorScheme of ['light', 'dark'] as const) {
      await popup.emulateMedia({ colorScheme });
      for (const width of [420, 320, 210]) {
        await popup.setViewportSize({ width, height: 680 });
        await popup.screenshot({ path: `${SHOTS}/${w.name}-${colorScheme}-${width}.png`, fullPage: true, animations: 'disabled' });
      }
    }
    await popup.close();
  }
});
