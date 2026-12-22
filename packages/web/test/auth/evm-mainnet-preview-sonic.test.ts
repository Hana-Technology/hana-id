// @vitest-environment happy-dom
// Sonic mainnet (146) in the approval window, behind the one Sonic switch: the window reads a 146 request with the Sonic
// config, previews it and names Sonic in its lists only when the vault says its switch is on (`mainnetDemoSonic`) AND
// this build's own `evmMainnetPreview` names 146. And the Tech Lead's answer to PR 651's review (M1, answer A): in the
// staff mainnet demo a run that couldn't be done shows the amber "couldn't try this out first" line, and never holds
// Approve; the test networks keep the quiet line. Nothing here touches a network.
import { evmTxSigningPayload, newRequestId, parseEvmTxRequest } from '@hana-id/core';
import { type PreviewRun, type PreviewSource } from '@hana-id/core/evm-preview';
import { type Hex, decodeFunctionData, encodeFunctionData, parseAbi } from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import BUILT from '../../../core/test/fixtures/sodax-sonic-sdk-built.json' with { type: 'json' };
import { sodaxSonicRouterWallet } from '../../../core/src/sodax-sonic.ts';
import { fixedMainnetDemoPrices } from '../../../core/src/mainnet-demo-prices.ts';
import { GUARD_DELAY_MS } from '../../src/auth/approve-guard.ts';
import { TEST_APP_DEMO_DETAILS, TEST_APP_DEMO_DETAILS_WITH_SONIC, TEST_APP_DEMO_NOTE, TEST_APP_DEMO_NOTE_WITH_SONIC, startApprovePage, testAppMarks } from '../../src/auth/approve-page.ts';
import { FIRST_RUN_WAIT_MS, RECHECK_AFTER_MS } from '../../src/auth/preview/window-preview.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { ENV, FakeWindow, PARTNER, type RemoteWindow, asWindow, pageText, remoteWindow, resetDom } from './helpers.ts';

const ME = '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23';
const OTHER = '0x4444444444444444444444444444444444444444';
/** Sodax's intents contract on Sonic. */
const INTENTS = '0x6382D6ccD780758C5e8A6123c33ee8F4472F96ef';
const BASE_ONLY: HanaEnv = Object.freeze({ ...ENV, evmMainnetPreview: Object.freeze({ '8453': Object.freeze({ rpc: 'https://base-main-a.example', rpcFallback: 'https://base-main-b.example.net' }) }) });
const WITH_SONIC: HanaEnv = Object.freeze({ ...ENV, evmMainnetPreview: Object.freeze({ ...BASE_ONLY.evmMainnetPreview, '146': Object.freeze({ rpc: 'https://sonic-main-a.example', rpcFallback: 'https://sonic-main-b.example.net' }) }) });
/** A test-network build with the test networks' preview only. */
const TEST_ONLY: HanaEnv = Object.freeze({ ...ENV, evmPreview: Object.freeze({ '84532': Object.freeze({ rpc: 'https://preview-a.example', rpcFallback: 'https://preview-b.example.net' }) }) });
const DEMO = { testApp: true, mainnetDemo: true } as const;
const SONIC_ON = { ...DEMO, mainnetDemoSonic: true } as const;
const DEMO_NOW = Date.UTC(2026, 10, 10);
const T0 = 1_800_000_000_000;

/** 0.001 of the coin to someone: well under $9.99 at S's ceiling and at ETH's. */
const txOf = (chainId: number, over: Record<string, string> = {}) => ({ chainId: `0x${chainId.toString(16)}`, nonce: '0x1', gas: '0x5208', maxFeePerGas: '0x2', maxPriorityFeePerGas: '0x1', to: OTHER, value: '0x38d7ea4c68000', data: '0x', ...over });
const request = (chainId: number, extra: Record<string, unknown>, over: Record<string, string> = {}) => ({
  v: 1,
  t: 'hana:approve-request',
  id: newRequestId(),
  appName: 'SwapDemo',
  parentOrigin: PARTNER,
  kind: 'evm_tx',
  chain: 'evm',
  address: ME,
  bytes: evmTxSigningPayload(parseEvmTxRequest(txOf(chainId, over))),
  context: { chainId },
  position: 1,
  queued: 1,
  ...extra,
});

const INTENT_ABI = parseAbi([
  'function createIntent((uint256 intentId, address creator, address inputToken, address outputToken, uint256 inputAmount, uint256 minOutputAmount, uint256 deadline, bool allowPartialFill, uint256 srcChain, uint256 dstChain, bytes srcAddress, bytes dstAddress, address solver, bytes data) intent)',
]);
/** The demo's book with every price live (at its ceiling): a Sonic swap is refused while either side's is fixed. */
const LIVE_PRICES = (() => {
  const b = fixedMainnetDemoPrices();
  return { atMs: T0, assets: Object.fromEntries(Object.entries(b.assets).map(([k, v]) => [k, { usdMicros: v.usdMicros, source: 'live' }])) };
})();
const SONIC_ON_LIVE = { ...SONIC_ON, demoPrices: LIVE_PRICES } as const;
/** The SDK's own S → Base USDC swap (core's built fixture), remade for ME: 10 S (about $1.50 at S's ceiling), at least 1.50 USDC out. */
const sonicSwap = (): Record<string, string> => {
  const built = (BUILT as unknown as { swaps: { name: string; tx: { data: Hex } }[] }).swaps.find((x) => x.name === 'Sonic S → Base USDC')!;
  const intent = decodeFunctionData({ abi: INTENT_ABI, data: built.tx.data }).args[0];
  const amount = 10n * 10n ** 18n;
  const data = encodeFunctionData({ abi: INTENT_ABI, functionName: 'createIntent', args: [{ ...intent, creator: sodaxSonicRouterWallet(ME) as Hex, inputAmount: amount, minOutputAmount: 1_500_000n, srcAddress: ME.toLowerCase() as Hex, dstAddress: ME.toLowerCase() as Hex }] });
  return { to: INTENTS, value: `0x${amount.toString(16)}`, data, gas: '0x493e0' };
};

function scripted(run: PreviewRun | 'never' | 'throw'): PreviewSource & { calls: number } {
  const s = {
    name: 'scripted',
    calls: 0,
    run() {
      s.calls++;
      if (run === 'throw') return Promise.reject(new Error('fault'));
      return run === 'never' ? new Promise<PreviewRun>(() => undefined) : Promise.resolve(run);
    },
  };
  return s as unknown as PreviewSource & { calls: number };
}

let win: FakeWindow;
let vault: RemoteWindow;
let page: ReturnType<typeof startApprovePage>;
let asked: number[];

function start(env: HanaEnv, o: { mainnet?: PreviewSource; test?: PreviewSource } = {}): void {
  win = new FakeWindow('/approve');
  vault = remoteWindow();
  win.opener = asWindow(vault);
  page = startApprovePage({
    win,
    env,
    isGesture: () => true,
    now: () => Date.now() - T0 + DEMO_NOW,
    fetch: vi.fn(async () => new Response('{}', { status: 500 })),
    ...(o.mainnet
      ? {
          mainnetPreviewSource: (id: number) => {
            asked.push(id);
            return o.mainnet ?? null;
          },
        }
      : {}),
    ...(o.test ? { previewSource: () => o.test ?? null } : {}),
  });
  win.dispatch('focus');
}
const send = (m: unknown) => win.message(m, ENV.vaultOrigin, vault);
const results = () => vault.postMessage.mock.calls.map((c) => c[0] as Record<string, unknown>).filter((m) => m.t === 'hana:approve-result');
const primary = () => document.querySelector<HTMLButtonElement>('button.primary');
const slotText = () => document.querySelector<HTMLElement>('.preview-slot')?.textContent ?? '';
const slotState = () => document.querySelector<HTMLElement>('.preview-slot')?.dataset.state;
/** The amber line's words (render-preview.ts `not_tried`: its lead, then "Approve only if you expected this from …"). */
const AMBER = 'Approve only if you expected this from';
const arm = () => {
  vi.advanceTimersByTime(GUARD_DELAY_MS);
  win.dispatch('pointermove', { pointerType: 'mouse', movementX: 3, movementY: 1 });
};
const press = () => {
  const b = primary();
  if (!b) return;
  win.dispatch('pointerdown', { pointerType: 'mouse' });
  b.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
};

beforeEach(() => {
  resetDom();
  asked = [];
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});
afterEach(() => {
  page?.stop();
  vi.useRealTimers();
});

describe('Sonic in the window: only with the vault’s switch and the build’s 146 block', () => {
  it('a swap through the intents contract under the switch, in a build whose block names 146: the mainnet source asked for 146', async () => {
    const mainnet = scripted({ kind: 'reverted', baseBlock: 1000n, why: 'insufficient_funds' });
    start(WITH_SONIC, { mainnet });
    send(request(146, SONIC_ON_LIVE, sonicSwap()));
    expect(document.querySelector('details p.test-app-details')?.textContent).toContain('test keys');
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toEqual([146]);
    expect(mainnet.calls).toBe(1);
  });

  it('without the vault’s flag, or in a build whose block lacks 146: no Sonic source, no fetch for it, no Sodax reading', async () => {
    for (const [env, extra] of [
      [WITH_SONIC, DEMO],
      [BASE_ONLY, SONIC_ON],
      [ENV, SONIC_ON],
    ] as const) {
      resetDom();
      asked = [];
      const mainnet = scripted({ kind: 'unavailable', why: 'network' });
      start(env, { mainnet });
      send(request(146, extra));
      await vi.advanceTimersByTimeAsync(0);
      expect(asked, JSON.stringify(extra)).toEqual([]);
      expect(mainnet.calls).toBe(0);
      expect(pageText()).not.toContain('Swap on Sodax');
      page.stop();
    }
  });

  it('a plain S send on 146 (no data): no preview, since the address may run code the window can’t see', async () => {
    for (const to of [OTHER, ME]) {
      resetDom();
      asked = [];
      const mainnet = scripted({ kind: 'unavailable', why: 'network' });
      start(WITH_SONIC, { mainnet });
      send(request(146, SONIC_ON, { to }));
      expect(document.querySelector('details p.test-app-details')?.textContent).toContain('test keys');
      await vi.advanceTimersByTimeAsync(0);
      expect(asked, to).toEqual([]);
      expect(mainnet.calls).toBe(0);
      // No preview tried, so no amber line either: the window shows it as on a network without one.
      expect(slotState()).not.toBe('not-tried');
      page.stop();
    }
  });

  it('a call to a contract the demo hasn’t pinned on 146: never previewed (the window’s gate and its assessment both refuse)', async () => {
    const mainnet = scripted({ kind: 'unavailable', why: 'network' });
    start(WITH_SONIC, { mainnet });
    send(request(146, SONIC_ON, { data: '0xdeadbeef', value: '0x0' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toEqual([]);
  });

  it('a call to the intents contract that isn’t a swap: no preview', async () => {
    const mainnet = scripted({ kind: 'unavailable', why: 'network' });
    start(WITH_SONIC, { mainnet });
    send(request(146, SONIC_ON, { to: INTENTS, data: '0xdeadbeef', value: '0x0' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toEqual([]);
  });

  it('Base is unchanged by the switch: previewed with or without it', async () => {
    for (const extra of [DEMO, SONIC_ON]) {
      resetDom();
      asked = [];
      start(WITH_SONIC, { mainnet: scripted({ kind: 'unavailable', why: 'network' }) });
      send(request(8453, extra));
      await vi.advanceTimersByTimeAsync(0);
      expect(asked).toEqual([8453]);
      page.stop();
    }
  });

  it('the lists of networks name Sonic only under the switch (testAppMarks, the consent note)', () => {
    const base = { testApp: true, demoOn: true, demoRequest: false } as const;
    expect(testAppMarks({ ...base, kind: 'plain' }).inDetails).toBe(TEST_APP_DEMO_DETAILS);
    expect(testAppMarks({ ...base, kind: 'plain', demoSonic: false }).inDetails).toBe(TEST_APP_DEMO_DETAILS);
    expect(testAppMarks({ ...base, kind: 'plain', demoSonic: true }).inDetails).toBe(TEST_APP_DEMO_DETAILS_WITH_SONIC);
    expect(testAppMarks({ ...base, kind: 'near_delegate', demoSonic: true }).inView).toBe(TEST_APP_DEMO_NOTE_WITH_SONIC);
    expect(testAppMarks({ ...base, kind: 'near_delegate' }).inView).toBe(TEST_APP_DEMO_NOTE);
    // The approved wording (plan section 5): "Sonic" in the list, nothing else changed.
    expect(TEST_APP_DEMO_DETAILS_WITH_SONIC).toBe(TEST_APP_DEMO_DETAILS.replace('Base, Arbitrum and Stellar', 'Base, Arbitrum, Sonic and Stellar'));
    expect(TEST_APP_DEMO_NOTE_WITH_SONIC).toBe(TEST_APP_DEMO_NOTE.replace('Base, Arbitrum and Stellar', 'Base, Arbitrum, Sonic and Stellar'));
  });
});

describe('the demo’s amber line when a run can’t be done (M1, answer A), Approve never held', () => {
  for (const [name, run] of [
    ['one provider down', { kind: 'unavailable', why: 'network' }],
    ['both providers late', { kind: 'unavailable', why: 'timeout' }],
    ['a fault of ours (the source throws)', 'throw'],
  ] as const) {
    it(`${name}: the amber line on Base, and the press goes through at once`, async () => {
      start(BASE_ONLY, { mainnet: scripted(run as PreviewRun | 'throw') });
      send(request(8453, DEMO));
      await vi.advanceTimersByTimeAsync(0);
      expect(slotText()).toContain(AMBER);
      expect(slotState()).toBe('not-tried');
      arm();
      press();
      await vi.advanceTimersByTimeAsync(0);
      expect(results()).toEqual([expect.objectContaining({ approved: true })]);
    });
  }

  it('on Sonic too, under the switch', async () => {
    start(WITH_SONIC, { mainnet: scripted({ kind: 'unavailable', why: 'network' }) });
    send(request(146, SONIC_ON_LIVE, sonicSwap()));
    await vi.advanceTimersByTimeAsync(0);
    expect(slotText()).toContain(AMBER);
    arm();
    press();
    await vi.advanceTimersByTimeAsync(0);
    expect(results()).toEqual([expect.objectContaining({ approved: true })]);
  });

  it('a press while the first run is out, which then can’t be done: the amber line, and the press is not held', async () => {
    let finish: (r: PreviewRun) => void = () => undefined;
    const source = { name: 'late', run: () => new Promise<PreviewRun>((r) => (finish = r)) } as unknown as PreviewSource;
    start(BASE_ONLY, { mainnet: source });
    send(request(8453, DEMO));
    await vi.advanceTimersByTimeAsync(0);
    arm();
    press();
    expect(results()).toEqual([]);
    finish({ kind: 'unavailable', why: 'network' });
    // Answered as soon as the run lands, well before the wait's end: not held for the amber line.
    await vi.advanceTimersByTimeAsync(0);
    expect(results()).toEqual([expect.objectContaining({ approved: true })]);
    expect(FIRST_RUN_WAIT_MS).toBeGreaterThan(0);
  });

  it('a re-check that can’t be done (the window open past RECHECK_AFTER_MS): the amber line, and the press goes through', async () => {
    let n = 0;
    const source = { name: 'then-down', run: () => Promise.resolve<PreviewRun>(n++ === 0 ? { kind: 'reverted', baseBlock: 1000n, why: 'insufficient_funds' } : { kind: 'unavailable', why: 'network' }) } as unknown as PreviewSource;
    start(BASE_ONLY, { mainnet: source });
    send(request(8453, DEMO));
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(RECHECK_AFTER_MS + 1);
    arm();
    press();
    await vi.advanceTimersByTimeAsync(0);
    expect(n).toBe(2);
    expect(results()).toEqual([expect.objectContaining({ approved: true })]);
  });

  it('the test networks keep the quiet line: no amber line for a provider down there', async () => {
    start(TEST_ONLY, { test: scripted({ kind: 'unavailable', why: 'network' }) });
    send(request(84532, { testApp: true }));
    await vi.advanceTimersByTimeAsync(0);
    // A double-check there says nothing when it couldn't run (the quiet rule), never the amber line.
    expect(slotState()).not.toBe('not-tried');
    expect(slotText()).not.toContain(AMBER);
  });
});
