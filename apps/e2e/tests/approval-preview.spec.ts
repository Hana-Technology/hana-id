// D976 phase 2: the EVM transaction preview in the real approval window, built and served for PREVIEW_ENV (src/stack.ts:
// E2E_ENV with `evm.preview` on) and for E2E_ENV (the switch off, as in every env today). The window is opened from a
// page on the vault's origin, and each request is posted to it as its vault would (origin vaultOrigin, source the
// opener), so the screen is the real one. The two providers per chain are answered in this browser context's routes
// with recorded answers: core's scripted node (packages/core/test/evm-preview/fake-node.ts), which answers each request
// from its own values, as a provider does (a fixed file can't: every run asks with fresh random values). No request
// leaves the machine. D976 phase 3: the "You allow" rows (a permission the run reads from the contract), the red "more
// allowed" line, a larger permission at Approve, and "short of funds" when the provider's error doesn't name the account.
// D976 phase 4 (D1076): collectibles (`p4-*`): one leaving, one bought, one allowed, 20 arriving folded, 20 leaving, an
// item number of 78 digits, and more than Journear can list.
//
// With HANA_SHOTS_DIR set, the states are also saved as PNGs at the real popup's size, for the Tech Lead (Chromium):
//
//   HANA_SHOTS_DIR=<dir> corepack pnpm exec playwright test --project=chromium tests/approval-preview.spec.ts
//
// The folded rows' look has two variants (render-preview.ts FOLD_VARIANT, V1 the default). With the constant switched
// to V2 for a run, set HANA_FOLD_VARIANT=V2 too: the scenes then expect V2's rows (and name its screens "-V2").
//
// The guard checks here are timing-dependent: never retried.
import type { BrowserContext, Page, Route } from '@playwright/test';
import { approvalContent } from '@hana-id/core';
import { parseFunctionSignature } from '@hana-id/core/decode';
import { SYSTEM, type World, ZERO, addressAnswer, answer, approvalLog, itemReadKey, nftApprovalLog, nftTransferLog, operatorLog, permit2Log, permKey, transferLog, world } from '../../../packages/core/test/evm-preview/fake-node.ts';
import { API_URL, AUTH_ORIGIN, PARTNER_ORIGIN, PREVIEW_AUTH_ORIGIN, PREVIEW_ORIGINS, PREVIEW_RPCS, VAULT_ORIGIN } from '../src/stack.ts';
import { animationsDone, expect, fontsLoaded, test, unlessLinuxCi, whoWhereOnFirstScreen } from './fixtures.ts';

test.describe.configure({ retries: 0 });

const SHOTS = process.env.HANA_SHOTS_DIR;
const POPUP = { width: 420, height: 680 } as const;
/** The folded rows' variant the window was built with (render-preview.ts FOLD_VARIANT): V2 keeps one sample row. */
const V2 = process.env.HANA_FOLD_VARIANT === 'V2';
const VARIANT = V2 ? 'V2' : 'V1';
/** The screens that differ between the variants, saved as "<name>-V1.png" or "-V2.png" for the Tech Lead to choose. */
const VARIANT_SHOTS: Record<string, string> = {
  'p2-13-many-arriving': 'p2-13-arrivals',
  'p2-13b-many-arriving-fold-open': 'p2-13b-arrivals-fold-open',
  'p3-6-many-allowances-folded': 'p3-6',
  'p3-6b-many-allowances-fold-open': 'p3-6b-fold-open',
  'p3-7-mixed-allowances': 'p3-7-mixed',
};

/** The user's account (any address: the window shows it, the providers' answers don't depend on it). */
const ME = '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23';
/** A program Journear doesn't know. */
const UNKNOWN = '0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD';
/** A token not on Journear's list. */
const UNLISTED = '0x7a3b000000000000000000000000000000000001';
/** Circle's USDC on Base Sepolia and on Sepolia (core known-tokens.ts). */
const USDC_BASE_SEPOLIA = '0x036cbd53842c5426634e7929541ec2318f3dcf7e';
const USDC_SEPOLIA = '0x1c7d4b196cb0c7b01d743fbc6116a902379c7238';
const BASE_SEPOLIA = 84532;
const SEPOLIA = 11155111;
const APPROVAL_TOPIC = '0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925';
/** Someone the request doesn't name, given a permission (phase 3). */
const SPENDER = '0x9b5e6c5a1cbd0c5b1e3bd4d61e4c1b4f8b3a2c10';
/** A collection not on Journear's list. */
const COLLECTION = '0x5555555555555555555555555555555555555555';
const MAX = 2n ** 256n - 1n;
/** A collection not on Journear's list (phase 4: its items are read, ownerOf and getApproved). */
const NFT = '0x6a6a000000000000000000000000000000000001';

const word = (v: bigint | string) => (typeof v === 'string' ? v.slice(2).toLowerCase().padStart(64, '0') : v.toString(16).padStart(64, '0'));
const call = (sig: string, ...args: (bigint | string)[]) => `${parseFunctionSignature(sig).selector}${args.map(word).join('')}`;
/** Error(string) return data, as a contract's `require(…, reason)` gives it. */
const errorData = (reason: string) => {
  const hex = Buffer.from(reason, 'utf8').toString('hex');
  return `0x08c379a0${word(32n)}${word(BigInt(reason.length))}${hex.padEnd(Math.ceil(hex.length / 64) * 64, '0')}`;
};
const evmTx = (chainId: number, over: { to?: string; value?: bigint; data?: string; gas?: bigint } = {}) => ({
  type: '0x2',
  chainId: `0x${chainId.toString(16)}`,
  nonce: '0x0',
  gas: `0x${(over.gas ?? 200_000n).toString(16)}`,
  maxFeePerGas: '0x3b9aca00',
  maxPriorityFeePerGas: '0x1',
  to: over.to ?? UNKNOWN,
  value: `0x${(over.value ?? 0n).toString(16)}`,
  data: over.data ?? '0xdeadbeef',
});

// ---- the providers ----

/** What each provider answers: a world per origin (the scripted node), or `hang` (never answers). */
type Script = (origin: string) => World | 'hang';
interface Providers {
  script: Script;
  /** Every request the window made to a provider: its origin, body and headers. */
  calls: { origin: string; method: string; body: string; headers: Record<string, string> }[];
}

const baseWorld = (chainId: number, over: Partial<World> = {}): World =>
  world({ chainId, before: { native: 10n ** 18n, [USDC_BASE_SEPOLIA]: 1_000_000_000n, [USDC_SEPOLIA]: 1_000_000_000n }, ...over });
const same = (w: World): Script => () => w;

async function provide(context: BrowserContext): Promise<Providers> {
  const p: Providers = { script: () => 'hang', calls: [] };
  const cors = { 'access-control-allow-origin': PREVIEW_AUTH_ORIGIN, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type' };
  await context.route(
    (url) => PREVIEW_ORIGINS.includes(url.origin),
    async (route: Route) => {
      const r = route.request();
      const origin = new URL(r.url()).origin;
      if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      const body = r.postData() ?? '';
      p.calls.push({ origin, method: r.method(), body, headers: await r.allHeaders() });
      const w = p.script(origin);
      if (w === 'hang') return; // never answered: the window's own limit decides
      await route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify(answer(w, body)) }).catch(() => undefined);
    },
  );
  return p;
}

// ---- the window ----

/**
 * Opens `{auth}/approve` from a page on the vault's origin (its 404 page: an empty document there), as the vault's
 * launcher does, and keeps what the window posts back in that page.
 */
async function openWindow(page: Page, auth: string): Promise<Page> {
  await page.goto(`${VAULT_ORIGIN}/e2e-preview-opener`);
  const [popup] = await Promise.all([
    page.waitForEvent('popup'),
    page.evaluate((url) => {
      const got: unknown[] = [];
      (window as unknown as { __got: unknown[] }).__got = got;
      addEventListener('message', (e) => got.push(e.data));
      window.open(url, 'hana-approve', 'popup,width=420,height=680');
    }, `${auth}/approve`),
  ]);
  await popup.setViewportSize(POPUP);
  await expect(popup.getByText('Loading the request…')).toBeVisible();
  return popup;
}

/** Posts an evm_tx request to the window as its vault would. */
async function show(popup: Page, chainId: number, tx: ReturnType<typeof evmTx>, appName = 'SwapDemo', parentOrigin = PARTNER_ORIGIN): Promise<string> {
  const { bytes } = approvalContent({ v: 1, id: 'e2e', method: 'eth_signTransaction', params: { tx: tx as never } });
  return popup.evaluate(
    ({ bytes, chainId, address, vaultOrigin, parentOrigin, appName }) => {
      const id = crypto.randomUUID().replace(/-/gu, '');
      const data = { v: 1, t: 'hana:approve-request', id, appName, parentOrigin, kind: 'evm_tx', chain: 'evm', address, bytes: new Uint8Array(bytes), context: { chainId }, position: 1, queued: 1 };
      const event = new MessageEvent('message', { data, origin: vaultOrigin });
      Object.defineProperty(event, 'source', { value: window.opener });
      window.dispatchEvent(event);
      return id;
    },
    { bytes: Array.from(bytes), chainId, address: ME, vaultOrigin: VAULT_ORIGIN, parentOrigin, appName },
  );
}

const results = async (page: Page) => ((await page.evaluate(() => (window as unknown as { __got: { t: string }[] }).__got)) ?? []).filter((m) => m.t === 'hana:approve-result') as unknown as { id: string; approved: boolean }[];

/** Waits the guard's second and moves the pointer: Approve is then live (unless something new restarts the guard). */
async function arm(popup: Page): Promise<void> {
  await popup.waitForTimeout(1_100);
  await popup.mouse.move(5, 5);
  await popup.mouse.move(40, 40, { steps: 3 });
}

async function shot(popup: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  await popup.setViewportSize(POPUP);
  await fontsLoaded(popup);
  // `-v3`: phase 2's screens after PR 265's re-check (2 inflows in view, arriving tokens' addresses in the folded
  // details), beside the earlier sets; `-v4` for the one PR 270's review reworded (short of funds). Phase 3's (`p3-*`):
  // `-v2`, after PR 270's review; `-v3` for the folded allowances (`p3-6*`), 1 in view after PR 270's failed verify.
  // Phase 4's (`p4-*`): no suffix (their first set).
  const suffix = name === 'p2-6-would-fail-funds' ? '-v4' : name.startsWith('p2-') ? '-v3' : name.startsWith('p4-') ? '' : '-v2';
  const file = VARIANT_SHOTS[name] ? `${VARIANT_SHOTS[name]}-${VARIANT}` : `${name}${suffix}`;
  await popup.screenshot({ path: `${SHOTS}/${file}.png`, fullPage: true, animations: 'disabled' });
}

/**
 * The window's own facts ("Your account", "Network", "Network fee") wholly on the first screen of the 420×680 popup,
 * scrolled to the top, after the fonts load, also 17 px narrower (a classic scrollbar, as on Windows), with at least a
 * line's height to spare under the fee (so one more wrapped line anywhere above it still fits).
 */
async function firstScreen(popup: Page): Promise<void> {
  await fontsLoaded(popup);
  for (const width of [POPUP.width, POPUP.width - 17]) {
    await popup.setViewportSize({ width, height: POPUP.height });
    await popup.evaluate(() => window.scrollTo(0, 0));
    await animationsDone(popup);
    for (const label of ['Your account', 'Network', 'Network fee']) await expect(popup.locator('.request dt:not(details *)', { hasText: new RegExp(`^${label}$`, 'u') }).locator('xpath=following-sibling::dd[1]'), `${label} at ${width} px`).toBeInViewport({ ratio: 1 });
    const fee = await popup.locator('.request dt:not(details *)', { hasText: /^Network fee$/u }).locator('xpath=following-sibling::dd[1]').boundingBox();
    expect(POPUP.height - (fee?.y ?? 0) - (fee?.height ?? 0), `room under the fee at ${width} px`).toBeGreaterThanOrEqual(20);
  }
  await popup.setViewportSize(POPUP);
}

/**
 * A summary row's button (the folded rows): pressed (a click, or Enter from the keyboard), it opens "More details" and
 * brings its card to the top, focused; no decision button is then under the pointer where it was pressed.
 */
async function seeAll(popup: Page, summary: ReturnType<Page['locator']>, cardSelector: string, by: 'click' | 'keyboard'): Promise<void> {
  await popup.evaluate(() => window.scrollTo(0, 0));
  await animationsDone(popup);
  const box = await summary.boundingBox();
  if (!box) throw new Error('no summary row');
  if (by === 'click') await summary.click();
  else {
    await summary.focus();
    await popup.keyboard.press('Enter');
  }
  await expect(popup.locator('details.request-details')).toHaveJSProperty('open', true);
  await expect(popup.locator('summary.details-toggle')).toHaveText('Hide details');
  const target = popup.locator(`.preview-fold ${cardSelector}`);
  await expect(target).toBeFocused();
  await expect(target).toBeInViewport();
  const under = await popup.evaluate(([x, y]) => document.elementFromPoint(x as number, y as number)?.closest('button')?.className ?? '', [box.x + box.width / 2, box.y + box.height / 2]);
  expect(under, 'no decision button under the pointer after the jump').not.toMatch(/\b(primary|secondary)\b/u);
}

const slot = (popup: Page) => popup.locator('.preview-slot');
const card = (popup: Page) => popup.locator('.preview-slot section.preview-card');
const approveButton = (popup: Page) => popup.getByRole('button', { name: 'Approve', exact: true });

// ---- the scenes ----

/** Window A of the design: 25 USDC out to the program, 1,234,500,000 units of an unlisted token back. */
const swapWorld = (chainId = BASE_SEPOLIA, usdc = USDC_BASE_SEPOLIA, out = 25_000_000n) =>
  baseWorld(chainId, {
    change: { [usdc]: -out, [UNLISTED]: 1_234_500_000n },
    user: { kind: 'ok', gasUsed: 120_000n, logs: [transferLog(usdc, ME, UNKNOWN, out), transferLog(UNLISTED, UNKNOWN, ME, 1_234_500_000n)] },
  });

test.describe('the EVM transaction preview, switched off (every env today)', () => {
  test('no slot, no request to any provider, and /approve’s policy as before', async ({ page, context }) => {
    const providers = await provide(context);
    providers.script = same(swapWorld());
    const outside: string[] = [];
    context.on('request', (r) => {
      const o = new URL(r.url()).origin;
      if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/u.test(o)) outside.push(r.url());
    });
    const res = await page.request.get(`${AUTH_ORIGIN}/approve`);
    const policy = res.headers()['content-security-policy'] ?? '';
    expect(policy).not.toMatch(/e2e-preview/u);
    // A dev testnet env: the mainnet demo's balance reads (Sonic's pair, Base, Arbitrum, Stellar), nothing more (D429).
    expect(policy).toContain('connect-src https://rpc.soniclabs.com https://sonic-rpc.publicnode.com https://mainnet.base.org https://arb1.arbitrum.io https://horizon.stellar.org');
    const popup = await openWindow(page, AUTH_ORIGIN);
    let id = '';
    for (const [chainId, usdc] of [[BASE_SEPOLIA, USDC_BASE_SEPOLIA], [SEPOLIA, USDC_SEPOLIA]] as const) {
      id = await show(popup, chainId, evmTx(chainId, { data: call('swap(address,uint256)', usdc, 25_000_000n) }));
      await expect(popup.locator('.danger-box')).toBeVisible();
      await popup.waitForTimeout(1_000);
      await expect(slot(popup)).toHaveCount(0);
    }
    expect(providers.calls).toEqual([]);
    expect(outside).toEqual([]);
    // Approve as before: the guard's second and a moving pointer, then it answers.
    await arm(popup);
    await approveButton(popup).click();
    await expect.poll(async () => (await results(page)).filter((r) => r.approved).map((r) => r.id)).toEqual([id]);
  });
});

test.describe('the EVM transaction preview, switched on (PREVIEW_ENV)', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium: the routes answer cross-origin fetches the same way in every engine, the window is the same page');
  test.setTimeout(120_000);

  test('/approve’s policy names exactly the providers, header and page alike', async ({ page }) => {
    const res = await page.request.get(`${PREVIEW_AUTH_ORIGIN}/approve`);
    const policy = res.headers()['content-security-policy'] ?? '';
    expect(policy).toContain(`connect-src https://rpc.soniclabs.com https://sonic-rpc.publicnode.com https://mainnet.base.org https://arb1.arbitrum.io https://horizon.stellar.org ${PREVIEW_ORIGINS.join(' ')}`);
    const meta = (await res.text()).match(/<meta http-equiv="content-security-policy" content="([^"]+)"/iu)?.[1] ?? '';
    expect(meta.replace(/&#39;|&apos;/gu, "'")).toContain(`connect-src https://rpc.soniclabs.com https://sonic-rpc.publicnode.com https://mainnet.base.org https://arb1.arbitrum.io https://horizon.stellar.org ${PREVIEW_ORIGINS.join(' ')}`);
    // The other pages are unchanged.
    for (const path of ['/login', '/export']) expect((await page.request.get(`${PREVIEW_AUTH_ORIGIN}${path}`)).headers()['content-security-policy'], path).not.toMatch(/e2e-preview/u);
  });

  test('/login with passkeys off (this host, D1088 review): its policy is `frame-ancestors \'none\'` alone, and the page loads under it; the main host’s /login (passkeys on) may reach the API', async ({ page }) => {
    const off = (await page.request.get(`${PREVIEW_AUTH_ORIGIN}/login`)).headers()['content-security-policy'] ?? '';
    expect(off).toContain("frame-ancestors 'none'");
    expect(off).not.toContain('connect-src');
    const on = (await page.request.get(`${AUTH_ORIGIN}/login`)).headers()['content-security-policy'] ?? '';
    expect(on).toContain(`connect-src ${new URL(API_URL).origin}`);
    const refused: string[] = [];
    page.on('console', (m) => {
      if (/Content Security Policy|Refused to/iu.test(m.text())) refused.push(m.text());
    });
    const res = await page.goto(`${PREVIEW_AUTH_ORIGIN}/login`);
    expect(res?.status()).toBe(200);
    expect(res?.headers()['content-security-policy']).toBe(off);
    await expect(page.locator('body')).not.toBeEmpty();
    await page.waitForTimeout(500);
    expect(refused).toEqual([]);
  });

  test('window A: loading, then the estimate card; the guard restarts when it lands; the providers asked privately, at most 8 calls', async ({ page, context }) => {
    const providers = await provide(context);
    let release: () => void = () => undefined;
    const held = new Promise<void>((r) => {
      release = r;
    });
    // Both providers answer only once the loading line has been seen (and saved).
    providers.script = same(swapWorld());
    await context.unroute((url) => PREVIEW_ORIGINS.includes(url.origin)).catch(() => undefined);
    await context.route(
      (url) => PREVIEW_ORIGINS.includes(url.origin),
      async (route) => {
        const r = route.request();
        if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': PREVIEW_AUTH_ORIGIN, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type' } });
        await held;
        const body = r.postData() ?? '';
        providers.calls.push({ origin: new URL(r.url()).origin, method: r.method(), body, headers: await r.allHeaders() });
        await route.fulfill({ status: 200, headers: { 'access-control-allow-origin': PREVIEW_AUTH_ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(answer(swapWorld(), body)) }).catch(() => undefined);
      },
    );
    const popup = await openWindow(page, PREVIEW_AUTH_ORIGIN);
    const id = await show(popup, BASE_SEPOLIA, evmTx(BASE_SEPOLIA, { data: call('swap(address,uint256)', USDC_BASE_SEPOLIA, 25_000_000n) }));
    await expect(slot(popup)).toHaveText('Checking what this would do…');
    await expect(slot(popup).getByRole('status')).toBeVisible();
    await shot(popup, 'p2-1-loading');
    // The guard runs as before while it loads: Approve is live after its second and a moving pointer.
    await arm(popup);
    await expect(approveButton(popup)).toBeEnabled();
    release();
    await expect(card(popup)).toBeVisible();
    // The rows landed: Approve is held again for a second and a fresh pointer move.
    await expect(approveButton(popup)).toBeDisabled();
    await expect(card(popup).locator('h3')).toHaveText('Test run');
    await expect(card(popup).locator('.preview-tag')).toHaveText('Estimate');
    await expect(card(popup)).toContainText('Journear tried this just now without sending it. The real result can differ.');
    await expect(popup.getByRole('group', { name: 'Estimate: You send 25 USDC' })).toBeVisible();
    await expect(popup.getByRole('group', { name: 'Estimate: You get 1,234,500,000 units of an unlisted token' })).toBeVisible();
    // The arriving unlisted token's address: not in view (a pointer for screen readers), whole in the folded details.
    await expect(card(popup).locator('dl.preview-token')).toHaveCount(0);
    await expect(card(popup).locator('.preview-pointer')).toHaveText(' Its address is under “More details”.');
    await expect(popup.locator('.preview-fold .preview-more dl.preview-token dd')).toHaveText(/^0x7A3B/iu);
    // The red line of a call Journear can't read stays first, above the card.
    await expect(popup.locator('.request > .danger-box')).toBeVisible();
    await whoWhereOnFirstScreen(popup);
    await shot(popup, 'p2-2-window-a-card');
    // The providers: only the two, with no cookies or referrer, and nothing of the app's in what they're sent.
    expect(providers.calls.length).toBeGreaterThan(0);
    expect(providers.calls.length).toBeLessThanOrEqual(8);
    expect(new Set(providers.calls.map((c) => c.origin))).toEqual(new Set([PREVIEW_RPCS[BASE_SEPOLIA].rpc, PREVIEW_RPCS[BASE_SEPOLIA].rpcFallback]));
    for (const c of providers.calls) {
      expect(c.method).toBe('POST');
      expect(c.headers.cookie).toBeUndefined();
      expect(c.headers.referer).toBeUndefined();
      for (const secret of ['SwapDemo', PARTNER_ORIGIN, id]) expect(c.body).not.toContain(secret);
    }
    await arm(popup);
    await approveButton(popup).click();
    await expect.poll(async () => (await results(page)).map((r) => [r.id, r.approved])).toEqual([[id, true]]);
  });

  test('the other states, each in the real window (saved for the Tech Lead with HANA_SHOTS_DIR)', async ({ page, context }) => {
    const providers = await provide(context);
    const popup = await openWindow(page, PREVIEW_AUTH_ORIGIN);
    const scene = async (name: string, script: Script, chainId: number, tx: ReturnType<typeof evmTx>, check: () => Promise<void>, appName?: string, parentOrigin?: string) => {
      providers.script = script;
      await show(popup, chainId, tx, appName, parentOrigin);
      await check();
      // The account and the network on the first screen, in every scene (D976, 2026-12-09).
      const at = await whoWhereOnFirstScreen(popup);
      if (SHOTS) console.log(`who-where ${name}: ${JSON.stringify(at)}`);
      await shot(popup, name);
    };
    const unknownCall = (chainId: number, usdc: string) => evmTx(chainId, { data: call('swap(address,uint256)', usdc, 25_000_000n) });

    // Window B: the exact card says "and maybe more"; the test run shows more leaving (500 USDC on top of the coin).
    const moreLeaving = baseWorld(BASE_SEPOLIA, {
      change: { native: -(10n ** 17n), [USDC_BASE_SEPOLIA]: -500_000_000n },
      user: { kind: 'ok', gasUsed: 90_000n, logs: [transferLog(USDC_BASE_SEPOLIA, ME, UNKNOWN, 500_000_000n)] },
    });
    await scene('p2-3-window-b-more-leaving', same(moreLeaving), BASE_SEPOLIA, evmTx(BASE_SEPOLIA, { value: 10n ** 17n, data: call('deposit()') }), async () => {
      await expect(popup.locator('section.moves')).toBeVisible();
      await expect(card(popup).locator('.jp-alert').first()).toHaveText('The test run shows more leaving your account than this request says. If you’re not sure, reject it.');
      await expect(popup.getByRole('group', { name: 'Estimate: You send 500 USDC' })).toBeVisible();
    });

    // Nothing moved.
    await scene('p2-4-nothing-found', same(baseWorld(BASE_SEPOLIA)), BASE_SEPOLIA, unknownCall(BASE_SEPOLIA, USDC_BASE_SEPOLIA), async () => {
      await expect(card(popup).locator('.preview-nothing')).toHaveText('In the test run none of your coins or tokens moved, apart from the network fee. It can’t see every kind of change.');
    });

    // Window D: it would fail; the program's own words only in the fold.
    const reverts = baseWorld(BASE_SEPOLIA, { user: { kind: 'revert', gasUsed: 40_000n, returnData: errorData('Too late: deadline passed'), message: 'execution reverted: Too late: deadline passed' } });
    await scene('p2-5-window-d-would-fail', same(reverts), BASE_SEPOLIA, unknownCall(BASE_SEPOLIA, USDC_BASE_SEPOLIA), async () => {
      await expect(card(popup).locator('.preview-line.would-fail')).toHaveText('This would fail if sent now. You may still pay the network fee. Approve only if you expected this from SwapDemo.');
      await expect(slot(popup)).not.toContainText('deadline');
      await expect(popup.locator('.preview-fold')).toBeHidden();
    });
    await popup.getByText('More details').click();
    await expect(popup.locator('.preview-fold')).toHaveText('Why it would fail, in the program’s own words: Too late: deadline passed');
    await shot(popup, 'p2-5b-window-d-fold-open');
    await popup.locator('summary.details-toggle').click();

    // Short of funds.
    const poor = baseWorld(BASE_SEPOLIA, { user: { kind: 'error', code: -32000, message: `insufficient funds for gas * price + value: address ${ME} have 0 want 1` } });
    await scene('p2-6-would-fail-funds', same(poor), BASE_SEPOLIA, unknownCall(BASE_SEPOLIA, USDC_BASE_SEPOLIA), async () => {
      await expect(card(popup).locator('.preview-line.would-fail-funds')).toHaveText('This would fail if sent now. Your account doesn’t have enough ETH for it and its fee. It could still go through later, so approve only if you expected this from SwapDemo.');
    });

    // The two providers disagree.
    const a = swapWorld();
    const b = swapWorld(BASE_SEPOLIA, USDC_BASE_SEPOLIA, 26_000_000n);
    await scene('p2-7-disagree', (o) => (o === PREVIEW_RPCS[BASE_SEPOLIA].rpc ? a : b), BASE_SEPOLIA, unknownCall(BASE_SEPOLIA, USDC_BASE_SEPOLIA), async () => {
      await expect(card(popup).locator('.preview-line.disagree')).toHaveText('Journear’s two test runs didn’t agree. No estimate is shown. Approve only if you expected this from SwapDemo.');
      await expect(card(popup).locator('.preview-row')).toHaveCount(0);
    });

    // More tokens than it can list.
    const many = Array.from({ length: 21 }, (_, i) => `0x7a3c${(i + 1).toString(16).padStart(36, '0')}`);
    const tooMany = baseWorld(BASE_SEPOLIA, { user: { kind: 'ok', gasUsed: 150_000n, logs: many.map((t) => transferLog(t, UNKNOWN, ME, 1n)) } });
    await scene('p2-8-too-many', same(tooMany), BASE_SEPOLIA, unknownCall(BASE_SEPOLIA, USDC_BASE_SEPOLIA), async () => {
      await expect(card(popup).locator('.preview-line.too-many')).toHaveText('The test run involved more items than Journear can list. No estimate is shown.');
    });

    // Something it can't measure (a permission whose contract can't be read: its `allowance` read fails): its rows, and
    // the amber line.
    const partial = baseWorld(BASE_SEPOLIA, {
      change: { [USDC_BASE_SEPOLIA]: -25_000_000n },
      user: { kind: 'ok', gasUsed: 90_000n, logs: [transferLog(USDC_BASE_SEPOLIA, ME, UNKNOWN, 25_000_000n), { address: UNKNOWN, topics: [APPROVAL_TOPIC, `0x${word(ME)}`, `0x${word(UNKNOWN)}`], data: `0x${word(2n ** 256n - 1n)}` }] },
    });
    await scene('p2-9-not-measured', same(partial), BASE_SEPOLIA, unknownCall(BASE_SEPOLIA, USDC_BASE_SEPOLIA), async () => {
      await expect(card(popup).locator('.preview-line.not-measured')).toHaveText('This test run may not show everything. It may miss other changes, such as a permission or a collectible, that Journear can’t list.');
      await expect(popup.getByRole('group', { name: 'Estimate: You send 25 USDC' })).toBeVisible();
    });

    // Many tokens arriving (review L2 of PR 265, and its re-check): every outflow and 2 inflows in view, with no address
    // rows; every inflow in the folded details.
    const airdrop = Array.from({ length: 15 }, (_, i) => `0x7a3d${(i + 1).toString(16).padStart(36, '0')}`);
    const manyIn = baseWorld(BASE_SEPOLIA, {
      change: { [USDC_BASE_SEPOLIA]: -25_000_000n, ...Object.fromEntries(airdrop.map((t, i) => [t, BigInt(1_000 * (i + 1))])) },
      user: { kind: 'ok', gasUsed: 150_000n, logs: [transferLog(USDC_BASE_SEPOLIA, ME, UNKNOWN, 25_000_000n), ...airdrop.map((t, i) => transferLog(t, UNKNOWN, ME, BigInt(1_000 * (i + 1))))] },
    });
    // The Tech Lead's note on p3-6 (2026-12-09), for arrivals too: the whole count beside the title, and the folded
    // ones one summary row that looks like many (V2: one sample row first).
    const arriving = `${V2 ? '14 more' : '15'} unlisted tokens`;
    await scene('p2-13-many-arriving', same(manyIn), BASE_SEPOLIA, unknownCall(BASE_SEPOLIA, USDC_BASE_SEPOLIA), async () => {
      await expect(popup.getByRole('group', { name: 'Estimate: You send 25 USDC' })).toBeVisible();
      await expect(card(popup).locator('.group.in h4')).toHaveText('You get 15 tokens');
      await expect(slot(popup).locator('.preview-row.in')).toHaveCount(V2 ? 1 : 0);
      await expect(slot(popup).locator('dl.preview-token')).toHaveCount(0);
      const summary = popup.getByRole('button', { name: `Estimate: You get ${arriving}; all listed under “More details”` });
      await expect(summary.locator('.what')).toHaveText(`${arriving}Not on Journear’s list`);
      await expect(summary.locator('.preview-summary-end')).toHaveText('See all 15 ›');
      await expect(summary.locator('.tok')).toHaveCount(4);
      await expect(summary.locator('.tok.more')).toHaveText(`+${V2 ? 11 : 12}`);
      await firstScreen(popup);
    });
    await seeAll(popup, popup.locator('.preview-slot button.preview-summary.in'), 'section.preview-more:not(.preview-more-allowed)', 'click');
    await expect(popup.locator('.preview-fold .preview-more .preview-row.in')).toHaveCount(15);
    await expect(popup.locator('.preview-fold .preview-more dl.preview-token')).toHaveCount(15);
    await shot(popup, 'p2-13b-many-arriving-fold-open');
    await popup.locator('summary.details-toggle').click();

    // Phase 3: "You allow": 25 USDC leaves, and the run gives someone no limit on USDC and all the user's collectibles
    // in a collection. Each is read from the contract before and after the call.
    const allowing = baseWorld(BASE_SEPOLIA, {
      change: { [USDC_BASE_SEPOLIA]: -25_000_000n },
      user: { kind: 'ok', gasUsed: 120_000n, logs: [transferLog(USDC_BASE_SEPOLIA, ME, UNKNOWN, 25_000_000n), approvalLog(USDC_BASE_SEPOLIA, ME, SPENDER, MAX), operatorLog(COLLECTION, ME, SPENDER)] },
      perms: new Map([
        [permKey('allowance', USDC_BASE_SEPOLIA, SPENDER), { before: [0n], after: [MAX] }],
        [permKey('operator', COLLECTION, SPENDER), { before: [0n], after: [1n] }],
      ]),
    });
    await scene('p3-1-you-allow', same(allowing), BASE_SEPOLIA, unknownCall(BASE_SEPOLIA, USDC_BASE_SEPOLIA), async () => {
      await expect(popup.getByRole('group', { name: 'Estimate: You send 25 USDC' })).toBeVisible();
      await expect(card(popup).locator('.group.allow h4')).toHaveText('You allow 2 permissions');
      await expect(popup.getByRole('group', { name: 'Estimate: You allow no limit on USDC' })).toBeVisible();
      await expect(popup.getByRole('group', { name: 'Estimate: You allow all your collectibles' })).toBeVisible();
      await expect(card(popup).locator('dl.preview-allow-id dt')).toHaveText(['Who can spend it', 'Collection', 'Who can take them']);
      // The spender whole once (D859), its second mention short.
      await expect(popup.locator('code.id-full', { hasText: /^0x9b5e6c5a1cbd0c5b1e3bd4d61e4c1b4f8b3a2c10$/iu })).toHaveCount(1);
      await expect(card(popup).locator('.preview-line')).toHaveCount(0);
    });

    // Phase 3: a Permit2 permit inside a swap (Uniswap's way): the permission through Permit2, to the program itself.
    const permitting = baseWorld(BASE_SEPOLIA, {
      change: { [USDC_BASE_SEPOLIA]: -25_000_000n },
      user: { kind: 'ok', gasUsed: 140_000n, logs: [permit2Log(ME, USDC_BASE_SEPOLIA, UNKNOWN, (1n << 160n) - 1n, 1_900_000_000n, 'permit'), transferLog(USDC_BASE_SEPOLIA, ME, UNKNOWN, 25_000_000n)] },
      perms: new Map([[permKey('permit2', USDC_BASE_SEPOLIA, UNKNOWN), { before: [0n, 0n, 0n], after: [(1n << 160n) - 1n, 1_900_000_000n, 1n] }]]),
    });
    await scene('p3-2-you-allow-permit2', same(permitting), BASE_SEPOLIA, unknownCall(BASE_SEPOLIA, USDC_BASE_SEPOLIA), async () => {
      await expect(popup.getByRole('group', { name: 'Estimate: You allow no limit on USDC through a shared permission service (Permit2)' })).toBeVisible();
      await expect(card(popup).locator('.preview-via')).toHaveText('Through a shared permission service (Permit2)');
      // The program is written out whole in its own row: here, its short form.
      await expect(card(popup).locator('dl.preview-allow-id code.short-id')).toHaveCount(1);
    });

    // Phase 3, window B: coin sent with a call Journear can't read ("and maybe more"), and the run gives a permission.
    const moreAllowed = baseWorld(BASE_SEPOLIA, {
      change: { native: -(10n ** 17n) },
      user: { kind: 'ok', gasUsed: 90_000n, logs: [approvalLog(USDC_BASE_SEPOLIA, ME, SPENDER, MAX)] },
      perms: new Map([[permKey('allowance', USDC_BASE_SEPOLIA, SPENDER), { before: [0n], after: [MAX] }]]),
    });
    await scene('p3-3-window-b-more-allowed', same(moreAllowed), BASE_SEPOLIA, evmTx(BASE_SEPOLIA, { value: 10n ** 17n, data: call('deposit()') }), async () => {
      await expect(popup.locator('section.moves')).toBeVisible();
      await expect(card(popup).locator('.jp-alert').first()).toHaveText('The test run shows this also lets someone take your tokens or collectibles, which this request doesn’t say. If you’re not sure, reject it.');
      await expect(popup.getByRole('group', { name: 'Estimate: You allow no limit on USDC' })).toBeVisible();
    });

    // Phase 3, follow-up (b): a provider whose "not enough funds" error doesn't name the account (as anvil's): the
    // account's coin is read; short of the value and the most fee, it says so.
    const poorUnnamed = baseWorld(BASE_SEPOLIA, { before: { native: 1_000n }, user: { kind: 'error', code: -32003, message: 'Insufficient funds for gas * price + value' } });
    await scene('p3-4-would-fail-funds-unnamed', same(poorUnnamed), BASE_SEPOLIA, unknownCall(BASE_SEPOLIA, USDC_BASE_SEPOLIA), async () => {
      await expect(card(popup).locator('.preview-line.would-fail-funds')).toHaveText('This would fail if sent now. Your account doesn’t have enough ETH for it and its fee. It could still go through later, so approve only if you expected this from SwapDemo.');
    });

    // Review L3 of PR 270 and the Tech Lead's note on it: allowances sprayed on 18 worthless tokens the user doesn't
    // have (each read: 0 before and after): the count beside the title, one summary row that looks like many (V2: one
    // sample row first, with no address rows), pressed from the keyboard; all 18 with their addresses in the folded
    // details; the window's facts stay on the first screen.
    const junk = Array.from({ length: 18 }, (_, i) => `0x7a3f${(i + 1).toString(16).padStart(36, '0')}`);
    const sprayed = baseWorld(BASE_SEPOLIA, {
      change: { [USDC_BASE_SEPOLIA]: -25_000_000n },
      user: { kind: 'ok', gasUsed: 150_000n, logs: [transferLog(USDC_BASE_SEPOLIA, ME, UNKNOWN, 25_000_000n), ...junk.map((t) => approvalLog(t, ME, SPENDER, MAX))] },
      perms: new Map(junk.map((t) => [permKey('allowance', t, SPENDER), { before: [0n], after: [MAX] }])),
    });
    await scene('p3-6-many-allowances-folded', same(sprayed), BASE_SEPOLIA, unknownCall(BASE_SEPOLIA, USDC_BASE_SEPOLIA), async () => {
      await expect(popup.getByRole('group', { name: 'Estimate: You send 25 USDC' })).toBeVisible();
      await expect(card(popup).locator('.group.allow h4')).toHaveText('You allow 18 tokens');
      await expect(card(popup).locator('.preview-row.allow')).toHaveCount(V2 ? 1 : 0);
      const tokens = `${V2 ? '17 more' : '18'} unlisted tokens`;
      const summary = popup.getByRole('button', { name: `Estimate: You allow no limit on ${tokens} you don’t have; all listed under “More details”` });
      await expect(summary.locator('.what')).toHaveText(`${tokens}Not on Journear’s list · you don’t have any of them`);
      await expect(summary.locator('.preview-summary-end')).toHaveText('No limiton all of themSee all 18 ›');
      await expect(summary.locator('.tok')).toHaveCount(4);
      await expect(summary.locator('.tok.more')).toHaveText(`+${V2 ? 14 : 15}`);
      await unlessLinuxCi('the fee above the fold with 18 allowances', () => firstScreen(popup));
    });
    await seeAll(popup, popup.locator('.preview-slot button.preview-summary.allow'), 'section.preview-more-allowed', 'keyboard');
    await expect(popup.locator('.preview-fold .preview-more-allowed .preview-row.allow')).toHaveCount(18);
    await expect(popup.locator('.preview-fold .preview-more-allowed dl.preview-allow-id')).toHaveCount(36);
    await shot(popup, 'p3-6b-many-allowances-fold-open');
    await popup.locator('summary.details-toggle').click();

    // The Tech Lead's note, mixed: no limit on USDC (listed), a permission through Permit2 on another token, and 6
    // sprayed ones: the first two stay rows with their addresses; the 6 are the summary row (V2: one sample first).
    const permitted = '0x7a3e000000000000000000000000000000000001';
    const mixed = baseWorld(BASE_SEPOLIA, {
      change: { [USDC_BASE_SEPOLIA]: -25_000_000n },
      user: {
        kind: 'ok',
        gasUsed: 160_000n,
        logs: [transferLog(USDC_BASE_SEPOLIA, ME, UNKNOWN, 25_000_000n), approvalLog(USDC_BASE_SEPOLIA, ME, SPENDER, MAX), permit2Log(ME, permitted, UNKNOWN, (1n << 160n) - 1n, 1_900_000_000n, 'permit'), ...junk.slice(0, 6).map((t) => approvalLog(t, ME, SPENDER, MAX))],
      },
      perms: new Map([
        [permKey('allowance', USDC_BASE_SEPOLIA, SPENDER), { before: [0n], after: [MAX] }],
        [permKey('permit2', permitted, UNKNOWN), { before: [0n, 0n, 0n], after: [(1n << 160n) - 1n, 1_900_000_000n, 1n] }],
        ...junk.slice(0, 6).map((t): [string, { before: bigint[]; after: bigint[] }] => [permKey('allowance', t, SPENDER), { before: [0n], after: [MAX] }]),
      ]),
    });
    await scene('p3-7-mixed-allowances', same(mixed), BASE_SEPOLIA, unknownCall(BASE_SEPOLIA, USDC_BASE_SEPOLIA), async () => {
      await expect(card(popup).locator('.group.allow h4')).toHaveText('You allow 8 tokens');
      await expect(popup.getByRole('group', { name: 'Estimate: You allow no limit on USDC' })).toBeVisible();
      await expect(popup.getByRole('group', { name: 'Estimate: You allow no limit on an unlisted token through a shared permission service (Permit2)' })).toBeVisible();
      await expect(card(popup).locator('.preview-row.allow')).toHaveCount(V2 ? 3 : 2);
      const tokens = `${V2 ? '5 more' : '6'} unlisted tokens`;
      const summary = popup.getByRole('button', { name: `Estimate: You allow no limit on ${tokens} you don’t have; all listed under “More details”` });
      await expect(summary).toContainText('See all 6');
      await expect(summary.locator('.tok.more')).toHaveText(`+${V2 ? 2 : 3}`);
      // Not measured for the first screen: the rows that always stay in view (a listed token's, Permit2's), with their
      // addresses, already take the window's facts below it, in either variant.
    });
    await seeAll(popup, popup.locator('.preview-slot button.preview-summary.allow'), 'section.preview-more-allowed', 'click');
    await expect(popup.locator('.preview-fold .preview-more-allowed .preview-row.allow')).toHaveCount(6);
    await popup.locator('summary.details-toggle').click();

    // The worst padded case for the account and the network (D976, 2026-12-09): a long app name and origin in the
    // header, coin sent with a call Journear can't read (the red box and "and maybe more"), and 19 permissions, the most
    // under the engine's cap of 20 tokens with the coin (no limit on USDC, one through Permit2, a collection, 16 sprayed),
    // so the test run's red "also lets someone take" line too.
    // They sit right under the header, so nothing below can move them: the scene checks it (scene()).
    const worst = baseWorld(BASE_SEPOLIA, {
      change: { native: -(10n ** 17n) },
      user: {
        kind: 'ok',
        gasUsed: 200_000n,
        logs: [approvalLog(USDC_BASE_SEPOLIA, ME, SPENDER, MAX), permit2Log(ME, permitted, UNKNOWN, (1n << 160n) - 1n, 1_900_000_000n, 'permit'), operatorLog(COLLECTION, ME, SPENDER), ...junk.slice(0, 16).map((t) => approvalLog(t, ME, SPENDER, MAX))],
      },
      perms: new Map([
        [permKey('allowance', USDC_BASE_SEPOLIA, SPENDER), { before: [0n], after: [MAX] }],
        [permKey('permit2', permitted, UNKNOWN), { before: [0n, 0n, 0n], after: [(1n << 160n) - 1n, 1_900_000_000n, 1n] }],
        [permKey('operator', COLLECTION, SPENDER), { before: [0n], after: [1n] }],
        ...junk.slice(0, 16).map((t): [string, { before: bigint[]; after: bigint[] }] => [permKey('allowance', t, SPENDER), { before: [0n], after: [MAX] }]),
      ]),
    });
    await scene(
      'p3-8-worst-case-header-and-permissions',
      same(worst),
      BASE_SEPOLIA,
      evmTx(BASE_SEPOLIA, { value: 10n ** 17n, data: call('deposit()') }),
      async () => {
        await expect(card(popup).locator('.group.allow h4')).toHaveText('You allow 19 permissions');
        await expect(card(popup).locator('.preview-line.more-allowed')).toBeVisible();
        await expect(popup.locator('.request > .danger-box')).toBeVisible();
      },
      'Northern Lights Decentralised Exchange Pro',
      'https://app.northern-lights-decentralised-exchange-staging.example.co.uk',
    );

    // ---- D976 phase 4 (D1076): collectibles, each item read from its collection before and after the call ----
    const owner = (id: bigint, before: string | null, after: string | null): [string, { before: bigint[] | null; after: bigint[] | null }] => [itemReadKey('owner', NFT, id), { before: before === null ? null : [addressAnswer(before)], after: after === null ? null : [addressAnswer(after)] }];
    const listCall = (id: bigint) => evmTx(BASE_SEPOLIA, { data: call('list(address,uint256)', NFT, id) });

    // One item leaving: the exact card's look and words, its collection once; the collection's count (3 to 2) is
    // accounted for by the item, so no "Unlisted token" row (D2).
    const sendOne = baseWorld(BASE_SEPOLIA, {
      before: { native: 10n ** 18n, [NFT]: 3n },
      change: { [NFT]: -1n },
      user: { kind: 'ok', gasUsed: 90_000n, logs: [nftTransferLog(NFT, ME, UNKNOWN, 42n)] },
      perms: new Map([owner(42n, ME, UNKNOWN)]),
    });
    await scene('p4-1-send-collectible', same(sendOne), BASE_SEPOLIA, listCall(42n), async () => {
      const row = popup.getByRole('group', { name: 'Estimate: You send collectible 42' });
      await expect(row).toBeVisible();
      await expect(row.locator('.name')).toHaveText('Collectible');
      await expect(row.locator('.move-sub')).toHaveText(['Item 42', 'Not on Journear’s list']);
      await expect(row.locator('.amt-main')).toHaveText('−1 item');
      await expect(card(popup).locator('dl.preview-collection dt')).toHaveText('Collection');
      await expect(card(popup).locator('dl.preview-collection code.id-full')).toHaveText(/^0x6a6a/iu);
      await expect(card(popup)).not.toContainText('Unlisted token');
      await expect(card(popup).locator('.preview-line')).toHaveCount(0);
      await firstScreen(popup);
    });

    // A marketplace buy: 0.01 ETH out, item 7 in (a mint: no owner before).
    const buy = baseWorld(BASE_SEPOLIA, {
      before: { native: 10n ** 18n, [NFT]: 0n },
      change: { native: -(10n ** 16n), [NFT]: 1n },
      user: { kind: 'ok', gasUsed: 110_000n, logs: [nftTransferLog(NFT, ZERO, ME, 7n)] },
      perms: new Map([owner(7n, null, ME)]),
    });
    await scene('p4-2-get-collectible', same(buy), BASE_SEPOLIA, evmTx(BASE_SEPOLIA, { value: 10n ** 16n, data: call('buy(address,uint256)', NFT, 7n) }), async () => {
      await expect(popup.getByRole('group', { name: 'Estimate: You send 0.01 ETH' })).toBeVisible();
      const row = popup.getByRole('group', { name: 'Estimate: You get collectible 7' });
      await expect(row.locator('.amt-main')).toHaveText('+1 item');
      await expect(row.locator('.preview-pointer')).toHaveText(' Its address is under “More details”.');
      await expect(card(popup).locator('.jp-alert-danger')).toHaveCount(0);
      // Not measured for the first screen: coin sent with a call Journear can't read puts the exact card ("and maybe
      // more") and the red box above the test run, as in window B.
    });

    // A single item allowed: who can take it.
    const allowOne = baseWorld(BASE_SEPOLIA, {
      user: { kind: 'ok', gasUsed: 60_000n, logs: [nftApprovalLog(NFT, ME, SPENDER, 42n)] },
      perms: new Map([[itemReadKey('approved', NFT, 42n), { before: [addressAnswer(ZERO)], after: [addressAnswer(SPENDER)] }]]),
    });
    await scene('p4-3-allow-collectible', same(allowOne), BASE_SEPOLIA, listCall(42n), async () => {
      const row = popup.getByRole('group', { name: 'Estimate: You allow collectible 42' });
      await expect(row.locator('.amt-main')).toHaveText('1 item');
      await expect(card(popup).locator('dl.preview-allow-id dt')).toHaveText(['Collection', 'Who can take it']);
    });

    // 20 items arriving (the most it lists, D5): one summary row, every one in the folded details.
    const twenty = Array.from({ length: 20 }, (_, i) => BigInt(i + 1));
    const airdropItems = baseWorld(BASE_SEPOLIA, {
      before: { native: 10n ** 18n, [NFT]: 0n },
      change: { [NFT]: 20n },
      user: { kind: 'ok', gasUsed: 180_000n, logs: twenty.map((id) => nftTransferLog(NFT, ZERO, ME, id)) },
      perms: new Map(twenty.map((id) => owner(id, null, ME))),
    });
    await scene('p4-4-many-arriving-folded', same(airdropItems), BASE_SEPOLIA, listCall(1n), async () => {
      await expect(card(popup).locator('.group.in h4')).toHaveText('You get 20 items');
      const summary = popup.getByRole('button', { name: 'Estimate: You get 20 items; all listed under “More details”' });
      await expect(summary.locator('.what')).toHaveText('20 itemsNot on Journear’s list');
      await expect(summary.locator('.preview-summary-end')).toHaveText('See all 20 ›');
      await firstScreen(popup);
    });
    await seeAll(popup, popup.locator('.preview-slot button.preview-summary.in'), 'section.preview-more:not(.preview-more-allowed)', 'click');
    await expect(popup.locator('.preview-fold .preview-more .preview-row.in')).toHaveCount(20);
    await expect(popup.locator('.preview-fold .preview-more dl.preview-collection')).toHaveCount(1);
    await shot(popup, 'p4-4b-many-arriving-fold-open');
    await popup.locator('summary.details-toggle').click();

    // 20 items leaving: every one a row in view (what leaves is never folded), the collection once after them.
    const sweep = baseWorld(BASE_SEPOLIA, {
      before: { native: 10n ** 18n, [NFT]: 20n },
      change: { [NFT]: -20n },
      user: { kind: 'ok', gasUsed: 180_000n, logs: twenty.map((id) => nftTransferLog(NFT, ME, UNKNOWN, id)) },
      perms: new Map(twenty.map((id) => owner(id, ME, UNKNOWN))),
    });
    await scene('p4-5-many-leaving', same(sweep), BASE_SEPOLIA, listCall(1n), async () => {
      await expect(card(popup).locator('.preview-row.out')).toHaveCount(20);
      await expect(card(popup).locator('dl.preview-collection')).toHaveCount(1);
    });

    // An item number of 78 digits (D6): its first 6 and last 4 in view, the whole number once under "More details".
    const longId = MAX;
    const sendLong = baseWorld(BASE_SEPOLIA, {
      before: { native: 10n ** 18n, [NFT]: 1n },
      change: { [NFT]: -1n },
      user: { kind: 'ok', gasUsed: 90_000n, logs: [nftTransferLog(NFT, ME, UNKNOWN, longId)] },
      perms: new Map([owner(longId, ME, UNKNOWN)]),
    });
    await scene('p4-6-long-item-number', same(sendLong), BASE_SEPOLIA, listCall(longId), async () => {
      const row = popup.getByRole('group', { name: 'Estimate: You send collectible 115792…9935' });
      await expect(row.locator('.preview-item code')).toHaveText('115792…9935');
      await expect(row.locator('.preview-pointer')).toHaveText(' Full number under “More details”.');
    });
    await popup.locator('summary.details-toggle').click();
    await expect(popup.locator('.preview-fold dl.preview-item-ids code.id-full')).toHaveText(longId.toString());
    await popup.locator('.preview-fold dl.preview-item-ids').scrollIntoViewIfNeeded();
    await shot(popup, 'p4-6b-long-item-number-fold-open');
    await popup.locator('summary.details-toggle').click();

    // More items than it can list (21): the amber line, no rows (W4).
    const tooManyItems = baseWorld(BASE_SEPOLIA, {
      user: { kind: 'ok', gasUsed: 190_000n, logs: Array.from({ length: 21 }, (_, i) => nftTransferLog(NFT, ZERO, ME, BigInt(i + 1))) },
    });
    await scene('p4-7-too-many', same(tooManyItems), BASE_SEPOLIA, listCall(1n), async () => {
      await expect(card(popup).locator('.preview-line.too-many')).toHaveText('The test run involved more items than Journear can list. No estimate is shown.');
      await expect(card(popup).locator('.preview-row')).toHaveCount(0);
    });

    // Window E: the providers can't run it: one quiet line, no card.
    const refuses = baseWorld(BASE_SEPOLIA, { user: { kind: 'error', code: -32601, message: 'the method eth_simulateV1 does not exist/is not available' } });
    await scene('p2-10-window-e-unavailable', same(refuses), BASE_SEPOLIA, unknownCall(BASE_SEPOLIA, USDC_BASE_SEPOLIA), async () => {
      await expect(slot(popup)).toHaveText('Journear couldn’t try this out first.');
      await expect(card(popup)).toHaveCount(0);
    });

    // Sepolia: its own two providers, its own listed USDC.
    const before = providers.calls.length;
    await scene('p2-11-sepolia-card', same(swapWorld(SEPOLIA, USDC_SEPOLIA)), SEPOLIA, unknownCall(SEPOLIA, USDC_SEPOLIA), async () => {
      await expect(popup.getByRole('group', { name: 'Estimate: You send 25 USDC' })).toBeVisible();
    });
    expect(new Set(providers.calls.slice(before).map((c) => c.origin))).toEqual(new Set([PREVIEW_RPCS[SEPOLIA].rpc, PREVIEW_RPCS[SEPOLIA].rpcFallback]));

    // Phase 5 (D1096): where the exact card says it all (a listed token's transfer), the test run is a silent
    // double-check: asked of both providers, the slot hidden and empty for an honest run ...
    const asked = providers.calls.length;
    const transfer = evmTx(BASE_SEPOLIA, { to: USDC_BASE_SEPOLIA, data: call('transfer(address,uint256)', UNKNOWN, 5_000_000n) });
    providers.script = same(baseWorld(BASE_SEPOLIA, { change: { [USDC_BASE_SEPOLIA]: -5_000_000n }, user: { kind: 'ok', gasUsed: 50_000n, logs: [transferLog(USDC_BASE_SEPOLIA, ME, UNKNOWN, 5_000_000n)] } }));
    await show(popup, BASE_SEPOLIA, transfer);
    await expect(popup.locator('h2.summary-headline')).toContainText('5 USDC');
    await expect.poll(() => new Set(providers.calls.slice(asked).map((c) => c.origin)).size).toBe(2);
    await popup.waitForTimeout(500);
    await expect(slot(popup)).toHaveAttribute('data-state', 'none');
    await expect(slot(popup)).toBeHidden();
    await expect(slot(popup)).toHaveText('');
    // ... and the red line with the run's rows when more leaves than the card says.
    await scene('p5-1-double-check-more-leaving', same(baseWorld(BASE_SEPOLIA, { change: { [USDC_BASE_SEPOLIA]: -500_000_000n }, user: { kind: 'ok', gasUsed: 50_000n, logs: [transferLog(USDC_BASE_SEPOLIA, ME, UNKNOWN, 500_000_000n)] } })), BASE_SEPOLIA, transfer, async () => {
      await expect(popup.locator('section.moves')).toBeVisible();
      await expect(card(popup).locator('.jp-alert').first()).toHaveText('The test run shows more leaving your account than this request says. If you’re not sure, reject it.');
      await expect(popup.getByRole('group', { name: 'Estimate: You send 500 USDC' })).toBeVisible();
    });
    // A gas limit too near the block's (the scripted block's is 60 million; the reads at every cap need 13.4 million
    // more): the transaction itself stops the run, so the amber line (both providers see it before any simulation).
    await scene('p5-2-double-check-not-tried', same(baseWorld(BASE_SEPOLIA)), BASE_SEPOLIA, evmTx(BASE_SEPOLIA, { to: USDC_BASE_SEPOLIA, gas: 50_000_000n, data: call('transfer(address,uint256)', UNKNOWN, 5_000_000n) }), async () => {
      await expect(slot(popup).locator('.jp-alert')).toHaveText('Journear couldn’t try this out first. Approve only if you expected this from SwapDemo.');
      await expect(card(popup)).toHaveCount(0);
    });
    // Off the preview's chains (OP Sepolia: phase 6's candidate, which only the probe runs on): no slot, no call.
    const off = providers.calls.length;
    await show(popup, 11155420, evmTx(11155420, { to: UNKNOWN, value: 10n ** 15n, data: '0x' }));
    await popup.waitForTimeout(500);
    await expect(slot(popup)).toHaveCount(0);
    expect(providers.calls.length).toBe(off);
  });

  test('Sepolia, where every coin move writes a log of its own (EIP-7708): a plain send stays silent, a WETH9 deposit shows its rows', async ({ page, context }) => {
    const providers = await provide(context);
    const popup = await openWindow(page, PREVIEW_AUTH_ORIGIN);
    const weth = '0xfff9976782d46cc05630d1f6ebab18b2324d6b14';
    const coinLog = (to: string) => transferLog(SYSTEM, ME, to, 1n);
    // The send: both providers asked, and no line (the amber "couldn't try this out first" was the bug).
    providers.script = same(baseWorld(SEPOLIA, { change: { native: -1n }, user: { kind: 'ok', gasUsed: 21_000n, logs: [coinLog(UNKNOWN)] } }));
    await show(popup, SEPOLIA, evmTx(SEPOLIA, { value: 1n, data: '0x', gas: 21_000n }));
    await expect.poll(() => new Set(providers.calls.filter((c) => c.body.includes('eth_simulateV1')).map((c) => c.origin)).size).toBe(2);
    await popup.waitForTimeout(500);
    await expect(slot(popup)).toHaveAttribute('data-state', 'none');
    await expect(slot(popup)).toBeHidden();
    // The deposit: the coin's log, then WETH9's own note of it.
    const deposit = { address: weth, topics: ['0xe1fffcc4923d04b559f4d29a8bfc6cda04eb5b0d3c460751c2402c5c5cc9109c', `0x${word(ME)}`], data: `0x${word(1n)}` };
    providers.script = same(baseWorld(SEPOLIA, { change: { native: -1n, [weth]: 1n }, user: { kind: 'ok', gasUsed: 133_058n, logs: [coinLog(weth), deposit] } }));
    await show(popup, SEPOLIA, evmTx(SEPOLIA, { to: weth, value: 1n, data: '0xd0e30db0' }));
    await expect(popup.getByRole('group', { name: 'Estimate: You send less than 0.000001 ETH' })).toBeVisible();
    await expect(popup.getByRole('group', { name: 'Estimate: You get 1 unit of an unlisted token' })).toBeVisible();
    await expect(popup.getByText('couldn’t try this out first')).toHaveCount(0);
  });

  test('the 8 s limit: providers that never answer give the quiet line', async ({ page, context }) => {
    const providers = await provide(context);
    providers.script = () => 'hang';
    const popup = await openWindow(page, PREVIEW_AUTH_ORIGIN);
    await show(popup, BASE_SEPOLIA, evmTx(BASE_SEPOLIA, { data: call('swap(address,uint256)', USDC_BASE_SEPOLIA, 25_000_000n) }));
    await expect(slot(popup)).toHaveText('Checking what this would do…');
    await popup.waitForTimeout(6_500);
    await expect(slot(popup)).toHaveText('Checking what this would do…');
    await expect(slot(popup)).toHaveText('Journear couldn’t try this out first.', { timeout: 4_000 });
  });

  test('changed at Approve: after 10 s it tries again; more leaving now holds the answer and says so', async ({ page, context }) => {
    const providers = await provide(context);
    providers.script = same(swapWorld());
    const popup = await openWindow(page, PREVIEW_AUTH_ORIGIN);
    const id = await show(popup, BASE_SEPOLIA, evmTx(BASE_SEPOLIA, { data: call('swap(address,uint256)', USDC_BASE_SEPOLIA, 25_000_000n) }));
    await expect(popup.getByRole('group', { name: 'Estimate: You send 25 USDC' })).toBeVisible();
    await popup.waitForTimeout(10_500);
    // Meanwhile the program's price moved: 900 USDC would leave now.
    providers.script = same(swapWorld(BASE_SEPOLIA, USDC_BASE_SEPOLIA, 900_000_000n));
    await arm(popup);
    await approveButton(popup).click();
    await expect(card(popup).locator('.jp-alert').first()).toHaveText('This changed since you opened it. Check the test run again before you approve.');
    await expect(popup.getByRole('group', { name: 'Estimate: You send 900 USDC' })).toBeVisible();
    await expect(approveButton(popup)).toBeDisabled();
    expect(await results(page)).toEqual([]);
    await shot(popup, 'p2-12-changed-at-approve');
    // Looked at again and pressed again within 10 s: it answers.
    await arm(popup);
    await approveButton(popup).click();
    await expect.poll(async () => (await results(page)).map((r) => [r.id, r.approved])).toEqual([[id, true]]);
  });

  test('review M1 of PR 265: what was arriving is gone at Approve: it holds the answer and shows the fresh result', async ({ page, context }) => {
    const providers = await provide(context);
    // On show: 0.1 ETH leaving, 1,000 USDC arriving.
    const promise = baseWorld(BASE_SEPOLIA, {
      change: { native: -(10n ** 17n), [USDC_BASE_SEPOLIA]: 1_000_000_000n },
      user: { kind: 'ok', gasUsed: 90_000n, logs: [transferLog(USDC_BASE_SEPOLIA, UNKNOWN, ME, 1_000_000_000n)] },
    });
    providers.script = same(promise);
    const popup = await openWindow(page, PREVIEW_AUTH_ORIGIN);
    const id = await show(popup, BASE_SEPOLIA, evmTx(BASE_SEPOLIA, { value: 10n ** 17n, data: call('claim()') }));
    await expect(popup.getByRole('group', { name: 'Estimate: You get 1,000 USDC' })).toBeVisible();
    await popup.waitForTimeout(10_500);
    // The pool drained: only the coin leaves now.
    providers.script = same(baseWorld(BASE_SEPOLIA, { change: { native: -(10n ** 17n) } }));
    await arm(popup);
    await approveButton(popup).click();
    await expect(card(popup).locator('.jp-alert').first()).toHaveText('This changed since you opened it. Check the test run again before you approve.');
    await expect(popup.getByRole('group', { name: 'Estimate: You get 1,000 USDC' })).toHaveCount(0);
    await expect(approveButton(popup)).toBeDisabled();
    expect(await results(page)).toEqual([]);
    await shot(popup, 'p2-14-arriving-gone-at-approve');
    await arm(popup);
    await approveButton(popup).click();
    await expect.poll(async () => (await results(page)).map((r) => [r.id, r.approved])).toEqual([[id, true]]);
  });

  test('review L1 of PR 265: the providers disagree at Approve: its own line, not the old card, and the answer held', async ({ page, context }) => {
    const providers = await provide(context);
    providers.script = same(swapWorld());
    const popup = await openWindow(page, PREVIEW_AUTH_ORIGIN);
    const id = await show(popup, BASE_SEPOLIA, evmTx(BASE_SEPOLIA, { data: call('swap(address,uint256)', USDC_BASE_SEPOLIA, 25_000_000n) }));
    await expect(card(popup)).toBeVisible();
    await popup.waitForTimeout(10_500);
    const a = swapWorld();
    const b = swapWorld(BASE_SEPOLIA, USDC_BASE_SEPOLIA, 26_000_000n);
    providers.script = (o) => (o === PREVIEW_RPCS[BASE_SEPOLIA].rpc ? a : b);
    await arm(popup);
    await approveButton(popup).click();
    await expect(card(popup).locator('.preview-line.disagree')).toBeVisible();
    await expect(card(popup).locator('.jp-alert').first()).toHaveText('This changed since you opened it. Check the test run again before you approve.');
    await expect(card(popup).locator('.preview-row')).toHaveCount(0);
    expect(await results(page)).toEqual([]);
    await shot(popup, 'p2-15-disagree-at-approve');
    await arm(popup);
    await approveButton(popup).click();
    await expect.poll(async () => (await results(page)).map((r) => [r.id, r.approved])).toEqual([[id, true]]);
  });

  test('phase 3: a larger permission at Approve: it holds the answer and shows the fresh result', async ({ page, context }) => {
    const providers = await provide(context);
    const giving = (after: bigint) =>
      baseWorld(BASE_SEPOLIA, {
        change: { [USDC_BASE_SEPOLIA]: -25_000_000n },
        user: { kind: 'ok', gasUsed: 120_000n, logs: [transferLog(USDC_BASE_SEPOLIA, ME, UNKNOWN, 25_000_000n), approvalLog(USDC_BASE_SEPOLIA, ME, SPENDER, after)] },
        perms: new Map([[permKey('allowance', USDC_BASE_SEPOLIA, SPENDER), { before: [0n], after: [after] }]]),
      });
    providers.script = same(giving(25_000_000n));
    const popup = await openWindow(page, PREVIEW_AUTH_ORIGIN);
    const id = await show(popup, BASE_SEPOLIA, evmTx(BASE_SEPOLIA, { data: call('swap(address,uint256)', USDC_BASE_SEPOLIA, 25_000_000n) }));
    await expect(popup.getByRole('group', { name: 'Estimate: You allow up to 25 USDC' })).toBeVisible();
    await popup.waitForTimeout(10_500);
    providers.script = same(giving(MAX));
    await arm(popup);
    await approveButton(popup).click();
    await expect(card(popup).locator('.jp-alert').first()).toHaveText('This changed since you opened it. Check the test run again before you approve.');
    await expect(popup.getByRole('group', { name: 'Estimate: You allow no limit on USDC' })).toBeVisible();
    await expect(approveButton(popup)).toBeDisabled();
    expect(await results(page)).toEqual([]);
    await shot(popup, 'p3-5-larger-permission-at-approve');
    await arm(popup);
    await approveButton(popup).click();
    await expect.poll(async () => (await results(page)).map((r) => [r.id, r.approved])).toEqual([[id, true]]);
  });

  test('review L1 of PR 270’s note round: “See all” on a short page, pressed low in the window, restarts the guard: a click where it was pressed, or straight after on Approve, does nothing; a fresh wait and move, then Approve answers', async ({ page, context }) => {
    const providers = await provide(context);
    // 2 allowances on tokens the user doesn't have: a small folded card, so the page's end stops the jump.
    const two = ['0x7a3f000000000000000000000000000000000001', '0x7a3f000000000000000000000000000000000002'];
    providers.script = same(
      baseWorld(BASE_SEPOLIA, {
        change: { [USDC_BASE_SEPOLIA]: -25_000_000n },
        user: { kind: 'ok', gasUsed: 120_000n, logs: [transferLog(USDC_BASE_SEPOLIA, ME, UNKNOWN, 25_000_000n), ...two.map((t) => approvalLog(t, ME, SPENDER, MAX))] },
        perms: new Map(two.map((t) => [permKey('allowance', t, SPENDER), { before: [0n], after: [MAX] }])),
      }),
    );
    const popup = await openWindow(page, PREVIEW_AUTH_ORIGIN);
    const id = await show(popup, BASE_SEPOLIA, evmTx(BASE_SEPOLIA, { data: call('swap(address,uint256)', USDC_BASE_SEPOLIA, 25_000_000n) }));
    const summary = popup.locator('.preview-slot button.preview-summary.allow');
    await expect(summary).toHaveAttribute('aria-label', 'Estimate: You allow no limit on 2 unlisted tokens you don’t have; all listed under “More details”');
    await arm(popup);
    await expect(approveButton(popup)).toBeEnabled();
    // Scrolled as far down as the page goes (the row as low in the window as it can be), then pressed there.
    await popup.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await animationsDone(popup);
    const box = (await summary.boundingBox())!;
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await popup.mouse.click(at.x, at.y);
    await expect(popup.locator('details.request-details')).toHaveJSProperty('open', true);
    // The jump restarted the guard: Approve is off until a fresh wait and move.
    await expect(approveButton(popup)).toBeDisabled();
    // A second click where the row was, the pointer not moved, answers nothing, whatever is under it now; nor does a
    // quick click on Approve itself (as if the jump had brought it under the pointer: here the page's end stops the
    // scroll on the folded card, which the app's call data and the window's layout decide).
    await popup.mouse.click(at.x, at.y);
    await approveButton(popup).scrollIntoViewIfNeeded();
    const ok = (await approveButton(popup).boundingBox())!;
    await popup.mouse.click(ok.x + ok.width / 2, ok.y + ok.height / 2);
    await popup.waitForTimeout(300);
    expect(await results(page)).toEqual([]);
    await arm(popup);
    await approveButton(popup).click();
    await expect.poll(async () => (await results(page)).map((r) => [r.id, r.approved])).toEqual([[id, true]]);
  });

  test('the same at Approve after 10 s: it tries again, then answers', async ({ page, context }) => {
    const providers = await provide(context);
    providers.script = same(swapWorld());
    const popup = await openWindow(page, PREVIEW_AUTH_ORIGIN);
    const id = await show(popup, BASE_SEPOLIA, evmTx(BASE_SEPOLIA, { data: call('swap(address,uint256)', USDC_BASE_SEPOLIA, 25_000_000n) }));
    await expect(card(popup)).toBeVisible();
    const first = providers.calls.length;
    await popup.waitForTimeout(10_500);
    await arm(popup);
    await approveButton(popup).click();
    await expect.poll(async () => (await results(page)).map((r) => [r.id, r.approved])).toEqual([[id, true]]);
    expect(providers.calls.length).toBeGreaterThan(first);
    expect(providers.calls.length - first).toBeLessThanOrEqual(8);
  });
});
