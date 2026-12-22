// @vitest-environment happy-dom
// The EVM transaction preview on the staff mainnet demo's mainnets (Base's cases here, Sonic's in
// evm-mainnet-preview-sonic.test.ts), behind the build's `evmMainnetPreview` (manifest `evm.mainnet.preview`, in
// sandbox-dev's manifest alone). The window builds a mainnet
// source only when (a) the build has the block, (b) the request's chain is in it and in the engine's mainnet-demo
// table, and (c) the request is the demo's: the vault opened it under the mainnet demo and the window's own assessment
// of the bytes is ok. Otherwise nothing runs and nothing is fetched for it. It never holds Approve. The CSP names the
// block's origins only in a build with it. Nothing here touches a network.
import { evmTxSigningPayload, newRequestId, parseEvmTxRequest } from '@hana-id/core';
import { type PreviewRun, type PreviewSource } from '@hana-id/core/evm-preview';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GUARD_DELAY_MS } from '../../src/auth/approve-guard.ts';
import { startApprovePage } from '../../src/auth/approve-page.ts';
import { connectSources, previewOrigins } from '../../src/auth/pages.ts';
import { FIRST_RUN_WAIT_MS, PREVIEW_TIMEOUT_MS, RECHECK_AFTER_MS, mainnetDemoPreviewWanted, mainnetPreviewChains, windowMainnetPreviewSource } from '../../src/auth/preview/window-preview.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { HANA_ENVS } from '../../src/envs.generated.ts';
import SDK_SWAPS from '../../../core/test/fixtures/sodax-sdk-requests.json' with { type: 'json' };
import { MAINNET_PREVIEW_STATES, mainnetPreviewStateOf } from '../../../env/src/mainnet-preview.fixture.ts';
import { ENV, FakeWindow, PARTNER, type RemoteWindow, asWindow, pageText, remoteWindow, resetDom } from './helpers.ts';

const ME = '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23';
const OTHER = '0x4444444444444444444444444444444444444444';
const MAIN_A = 'https://base-main-a.example';
const MAIN_B = 'https://base-main-b.example.net';
const TEST_A = 'https://preview-a.example';
const TEST_B = 'https://preview-b.example.net';
/** A demo build with the mainnet block for Base (and no test-network preview). */
const MAINNET_ENV: HanaEnv = Object.freeze({ ...ENV, evmMainnetPreview: Object.freeze({ '8453': Object.freeze({ rpc: MAIN_A, rpcFallback: MAIN_B }) }) });
/** The same with the test networks' preview on too. */
const BOTH_ENV: HanaEnv = Object.freeze({ ...MAINNET_ENV, evmPreview: Object.freeze({ '84532': Object.freeze({ rpc: TEST_A, rpcFallback: TEST_B }) }) });
/** The real origins of the design (Coinbase's and PublicNode's on Base, Sonic Labs' and PublicNode's on Sonic). */
const MAINNET_RPC_ORIGINS = ['https://mainnet.base.org', 'https://base-rpc.publicnode.com', 'https://rpc.soniclabs.com', 'https://sonic-rpc.publicnode.com'];
const DEMO_NOW = Date.UTC(2026, 10, 10);

/** 0.001 ETH: $8 at the fixed table's $8,000, under the demo's $9.99 with the fee. */
const txOf = (chainId: number, over: Record<string, string> = {}) => ({ chainId: `0x${chainId.toString(16)}`, nonce: '0x1', gas: '0x5208', maxFeePerGas: '0x2', maxPriorityFeePerGas: '0x1', to: OTHER, value: '0x38d7ea4c68000', data: '0x', ...over });
const request = (chainId = 8453, extra: Record<string, unknown> = { testApp: true, mainnetDemo: true }, over: Record<string, string> = {}) => ({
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

/** A scripted source: answers `run` (or never), counting its calls and keeping each request's chain. */
function scripted(run: PreviewRun | 'never'): PreviewSource & { calls: number; chains: number[] } {
  const s = {
    name: 'scripted',
    calls: 0,
    chains: [] as number[],
    run(req: { chainId: number }) {
      s.calls++;
      s.chains.push(req.chainId);
      return run === 'never' ? new Promise<PreviewRun>(() => undefined) : Promise.resolve(run);
    },
  };
  return s as unknown as PreviewSource & { calls: number; chains: number[] };
}
const SHORT: PreviewRun = { kind: 'reverted', baseBlock: 1000n, why: 'insufficient_funds' };

let win: FakeWindow;
let vault: RemoteWindow;
let page: ReturnType<typeof startApprovePage>;
let fetches: { url: string; body: string }[];
let asked: number[];

const send = (m: unknown) => win.message(m, ENV.vaultOrigin, vault);
const results = () => vault.postMessage.mock.calls.map((c) => c[0] as Record<string, unknown>).filter((m) => m.t === 'hana:approve-result');
const primary = () => document.querySelector<HTMLButtonElement>('button.primary');
const slot = () => document.querySelector<HTMLElement>('.preview-slot');
/** Every fetch the page made to a preview provider (the balance line's reads go to its own pinned origins). */
const previewFetches = () => fetches;

/**
 * Starts the window for `env`. `mainnet`/`test`: scripted sources injected for the mainnet table and the test networks
 * (the chain each was asked for is kept in `asked`); without them, the build's own providers over the recording fetch.
 */
function start(env: HanaEnv, o: { mainnet?: PreviewSource; test?: PreviewSource } = {}): void {
  win = new FakeWindow('/approve');
  vault = remoteWindow();
  win.opener = asWindow(vault);
  page = startApprovePage({
    win,
    env,
    isGesture: () => true,
    now: () => Date.now() - T0 + DEMO_NOW,
    fetch: vi.fn(async (url: string, init: RequestInit) => {
      fetches.push({ url, body: typeof init.body === 'string' ? init.body : '' });
      return new Response('{}', { status: 500 });
    }),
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
const T0 = 1_800_000_000_000;
const arm = () => {
  vi.advanceTimersByTime(GUARD_DELAY_MS);
  win.dispatch('pointermove', { pointerType: 'mouse', movementX: 3, movementY: 1 });
};
const click = (b: Element | null) => {
  if (!b) return;
  win.dispatch('pointerdown', { pointerType: 'mouse' });
  b.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
};

beforeEach(() => {
  resetDom();
  fetches = [];
  asked = [];
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});
afterEach(() => {
  page?.stop();
  vi.useRealTimers();
});

describe('the window’s gate: a demo request on Base in a build with the block', () => {
  it('previews it: the mainnet source is asked for 8453, and its result shows (a send short of funds: its warning line)', async () => {
    const mainnet = scripted(SHORT);
    const test = scripted(SHORT);
    start(BOTH_ENV, { mainnet, test });
    send(request());
    expect(pageText()).not.toContain('Real money');
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toEqual([8453]);
    expect(mainnet.calls).toBe(1);
    expect(mainnet.chains).toEqual([8453]);
    // Never the test networks' source for a mainnet request.
    expect(test.calls).toBe(0);
    expect(slot()?.hidden).toBe(false);
    expect(slot()?.textContent ?? '').not.toBe('');
  });

  it('through the build’s own providers: the two mainnet endpoints are asked (JSON-RPC), and nothing else', async () => {
    start(MAINNET_ENV);
    send(request());
    await vi.advanceTimersByTimeAsync(PREVIEW_TIMEOUT_MS);
    const origins = [...new Set(previewFetches().map((f) => new URL(f.url).origin))].sort();
    expect(origins).toEqual([MAIN_A, MAIN_B]);
    for (const f of previewFetches()) expect(JSON.parse(f.body)).toMatchObject({ jsonrpc: '2.0' });
  });

  it('never holds Approve: with the run still out, the press goes through (at most the double-check’s short wait)', async () => {
    start(MAINNET_ENV, { mainnet: scripted('never') });
    send(request());
    await vi.advanceTimersByTimeAsync(0);
    arm();
    click(primary());
    await vi.advanceTimersByTimeAsync(FIRST_RUN_WAIT_MS);
    expect(results()).toHaveLength(1);
    expect(results()[0]).toMatchObject({ t: 'hana:approve-result', approved: true });
  });

  it('a failed run (one provider down: unavailable) shows the amber line (the Tech Lead’s answer to M1), and the press goes through at once', async () => {
    start(MAINNET_ENV, { mainnet: scripted({ kind: 'unavailable', why: 'network' }) });
    send(request());
    await vi.advanceTimersByTimeAsync(0);
    expect(slot()?.textContent ?? '').toContain('couldn’t try this out first.');
    arm();
    click(primary());
    await vi.advanceTimersByTimeAsync(0);
    expect(results()).toHaveLength(1);
    expect(results()[0]).toMatchObject({ approved: true });
  });
});

describe('a Sodax swap on Base: the test run is a silent double-check of what goes in', () => {
  const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
  const swap = SDK_SWAPS.swaps.find((c) => c.name === 'Base USDC → Stellar XLM' && c.fee === 'none') as unknown as { tx: { to: string; data: string; value: string } };
  const OWN = { evm: SDK_SWAPS.evmUser, stellar: SDK_SWAPS.user };
  const sodax = (ownAddresses: Record<string, string> = OWN) => request(8453, { testApp: true, mainnetDemo: true, address: SDK_SWAPS.evmUser, ownAddresses }, { to: swap.tx.to, data: swap.tx.data, value: '0x0' });
  const ran = (usdcOut: bigint): PreviewRun => ({ kind: 'ok', baseBlock: 1000n, gasUsed: 21_000n, feePaidWei: 42_000n, deltas: [{ asset: { kind: 'native' }, before: 10n ** 18n, after: 10n ** 18n - 42_000n }, { asset: { kind: 'erc20', token: USDC }, before: 10n ** 12n, after: 10n ** 12n - usdcOut }], permissions: [], items: [], counts: [] });
  const amountIn = 1_000_000n;
  const show = async (run: PreviewRun, own?: Record<string, string>) => {
    resetDom();
    start(MAINNET_ENV, { mainnet: scripted(run) });
    send(sodax(own));
    await vi.advanceTimersByTimeAsync(0);
    return slot()?.textContent ?? '';
  };
  const warnings = () => [...document.querySelectorAll('.jp-alert, .risk-box')].filter((e) => !e.closest('details') && !(e as HTMLElement).closest('[hidden]'));

  it('takes exactly what the card says: nothing more on screen', async () => {
    expect(await show(ran(amountIn))).toBe('');
    expect(document.querySelector('.moves')?.textContent).toContain('−1');
    expect(warnings()).toHaveLength(0);
  });

  it('takes more than the card says: the red line', async () => {
    expect(await show(ran(amountIn + 1n))).toContain('The test run shows more leaving your account than this request says.');
  });

  it('couldn’t run: its one line on a swap to the user; beside the "pays someone else" warning it stays out', async () => {
    expect(await show({ kind: 'unavailable', why: 'network' })).toContain('couldn’t try this out first.');
    expect(warnings()).toHaveLength(1);
    page.stop();
    const other = { ...OWN, stellar: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN' };
    expect(await show({ kind: 'unavailable', why: 'network' }, other)).toBe('');
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]!.textContent).toContain('This pays someone else, not you.');
    page.stop();
    // Only a Sodax call's: a permission to a stranger keeps the line beside its own warning, as before.
    page.stop();
    resetDom();
    start(MAINNET_ENV, { mainnet: scripted({ kind: 'unavailable', why: 'network' }) });
    send(request(8453, undefined, { to: USDC, value: '0x0', data: `0x095ea7b3${OTHER.slice(2).padStart(64, '0')}${(1_000_000n).toString(16).padStart(64, '0')}` }));
    await vi.advanceTimersByTimeAsync(0);
    expect(slot()?.textContent).toContain('couldn’t try this out first.');
    page.stop();
    // A run that found something still says so there.
    expect(await show(ran(amountIn + 1n), other)).toContain('more leaving your account');
  });
});

describe('the window’s gate: nothing runs and nothing is fetched', () => {
  /** Runs `env` and the request, then checks no mainnet source was asked and no provider fetched. */
  async function nothing(env: HanaEnv, req: Record<string, unknown>, injected = true): Promise<void> {
    resetDom();
    fetches = [];
    asked = [];
    const mainnet = scripted(SHORT);
    start(env, injected ? { mainnet } : {});
    send(req);
    await vi.advanceTimersByTimeAsync(PREVIEW_TIMEOUT_MS + RECHECK_AFTER_MS);
    expect(asked).toEqual([]);
    expect(mainnet.calls).toBe(0);
    expect(previewFetches()).toEqual([]);
    expect(slot()).toBeNull();
    page.stop();
  }

  it('a build without the block (every build today), whatever the request', async () => {
    for (const injected of [true, false]) {
      await nothing(ENV, request(), injected);
      // The test networks' preview on, the mainnet block absent: a Base request is still never tried.
      await nothing({ ...ENV, evmPreview: BOTH_ENV.evmPreview } as HanaEnv, request(), injected);
    }
  });

  it('a request not under the demo: a test app without the demo flag, and a live app', async () => {
    for (const injected of [true, false]) {
      await nothing(MAINNET_ENV, request(8453, { testApp: true }), injected);
      await nothing(MAINNET_ENV, request(8453, {}), injected);
      // A live app's message carrying the demo flag without `testApp` (the message check refuses it before the gate).
      await nothing(MAINNET_ENV, request(8453, { mainnetDemo: true }), injected);
    }
  });

  it('a request the window’s own assessment refuses: over the $9.99 limit, and a call the demo can’t read', async () => {
    for (const injected of [true, false]) {
      // 0.01 ETH: $80 at the fixed table.
      await nothing(MAINNET_ENV, request(8453, undefined, { value: '0x2386f26fc10000' }), injected);
      await nothing(MAINNET_ENV, request(8453, undefined, { value: '0x0', data: '0xdeadbeef' }), injected);
    }
  });

  it('Arbitrum mainnet (a demo network the preview doesn’t cover), even in a build whose block names it', async () => {
    const arb = { ...MAINNET_ENV, evmMainnetPreview: { ...MAINNET_ENV.evmMainnetPreview, '42161': { rpc: MAIN_A, rpcFallback: MAIN_B } } } as HanaEnv;
    for (const injected of [true, false]) {
      await nothing(MAINNET_ENV, request(42161), injected);
      await nothing(arb, request(42161), injected);
    }
  });

  it('a test network asked through the mainnet table: never the mainnet source, and the block’s entry for it builds nothing', async () => {
    const odd = { ...ENV, evmMainnetPreview: { '84532': { rpc: MAIN_A, rpcFallback: MAIN_B } } } as HanaEnv;
    for (const injected of [true, false]) await nothing(odd, request(84532), injected);
    const f = vi.fn();
    expect(windowMainnetPreviewSource(odd, 84532, f)).toBeNull();
    expect(mainnetPreviewChains(odd)).toEqual([]);
    expect(f).not.toHaveBeenCalled();
  });

  it('a build that is not a testnet dev build, the block present (the build refuses that first)', async () => {
    for (const env of [{ ...MAINNET_ENV, devEnv: false }, { ...MAINNET_ENV, network: 'mainnet' }] as HanaEnv[]) {
      await nothing(env, request(), true);
      expect(windowMainnetPreviewSource(env, 8453, vi.fn())).toBeNull();
    }
  });
});

describe('mainnetDemoPreviewWanted: the three-part gate on its own', () => {
  const demo = { chainId: 8453, testApp: true, mainnetDemo: true, demoNetwork: true, assessedOk: () => true };
  it('true only with every part', () => {
    expect(mainnetDemoPreviewWanted(MAINNET_ENV, demo)).toBe(true);
    expect(mainnetDemoPreviewWanted(ENV, demo)).toBe(false);
    expect(mainnetDemoPreviewWanted({ ...MAINNET_ENV, devEnv: false }, demo)).toBe(false);
    expect(mainnetDemoPreviewWanted({ ...MAINNET_ENV, network: 'mainnet' } as unknown as HanaEnv, demo)).toBe(false);
    for (const k of ['testApp', 'mainnetDemo', 'demoNetwork'] as const) expect(mainnetDemoPreviewWanted(MAINNET_ENV, { ...demo, [k]: false }), k).toBe(false);
    expect(mainnetDemoPreviewWanted(MAINNET_ENV, { ...demo, assessedOk: () => false })).toBe(false);
    // An assessment that throws is a refusal.
    expect(
      mainnetDemoPreviewWanted(MAINNET_ENV, {
        ...demo,
        assessedOk: () => {
          throw new Error('x');
        },
      }),
    ).toBe(false);
    for (const chainId of [null, 146, 42161, 84532, 1]) expect(mainnetDemoPreviewWanted(MAINNET_ENV, { ...demo, chainId }), String(chainId)).toBe(false);
    // Sonic (146) in a build whose block names it: also needs the pinned-target part (core sonicPreviewTarget).
    const sonicEnv = { ...MAINNET_ENV, evmMainnetPreview: { ...MAINNET_ENV.evmMainnetPreview, '146': { rpc: 'https://sonic-a.example', rpcFallback: 'https://sonic-b.example.net' } } };
    expect(mainnetDemoPreviewWanted(sonicEnv, { ...demo, chainId: 146, pinnedTarget: () => true })).toBe(true);
    expect(mainnetDemoPreviewWanted(sonicEnv, { ...demo, chainId: 146 })).toBe(false);
    expect(mainnetDemoPreviewWanted(sonicEnv, { ...demo, chainId: 146, pinnedTarget: () => false })).toBe(false);
    expect(
      mainnetDemoPreviewWanted(sonicEnv, {
        ...demo,
        chainId: 146,
        pinnedTarget: () => {
          throw new Error('x');
        },
      }),
    ).toBe(false);
    // Base needs no pinned target.
    expect(mainnetDemoPreviewWanted(sonicEnv, { ...demo, pinnedTarget: () => false })).toBe(true);
  });
  it('the assessment is asked only once the other parts pass', () => {
    const assessedOk = vi.fn(() => true);
    mainnetDemoPreviewWanted(ENV, { ...demo, assessedOk });
    mainnetDemoPreviewWanted(MAINNET_ENV, { ...demo, mainnetDemo: false, assessedOk });
    expect(assessedOk).not.toHaveBeenCalled();
  });
});

describe('/approve’s CSP: the block’s origins only in a build with it', () => {
  it('a build with the block adds exactly its two origins to connect-src', () => {
    const without = connectSources(ENV, 'approve');
    expect(connectSources(MAINNET_ENV, 'approve').sort()).toEqual([...new Set([...without, MAIN_A, MAIN_B])].sort());
    expect(previewOrigins(MAINNET_ENV)).toEqual([MAIN_A, MAIN_B]);
    // Not a testnet dev build: none (the build refuses the block there first).
    expect(previewOrigins({ ...MAINNET_ENV, devEnv: false })).toEqual([]);
    expect(previewOrigins({ ...MAINNET_ENV, network: 'mainnet' } as unknown as HanaEnv)).toEqual([]);
  });

  it('every checked-in build but sandbox-dev’s (the switch): no `evmMainnetPreview`, no mainnet preview origin in its preview list, and never Base’s or Sonic’s second provider', () => {
    const envs = Object.values(HANA_ENVS);
    expect(envs.length).toBeGreaterThan(0);
    const dev = HANA_ENVS['sandbox-dev']!;
    // sandbox-dev's page has one of the two reviewed blocks (Base alone, or Base and Sonic), and asks exactly its origins.
    const state = mainnetPreviewStateOf({ evm: { mainnet: { preview: { chains: dev.evmMainnetPreview } } } } as never);
    expect(previewOrigins(dev).filter((o) => MAINNET_RPC_ORIGINS.includes(o)).sort()).toEqual([...state.origins].sort());
    // Either state, whichever the manifest is in.
    for (const s of MAINNET_PREVIEW_STATES) {
      const e = { ...dev, evmMainnetPreview: s.chains } as HanaEnv;
      expect(previewOrigins(e).filter((o) => MAINNET_RPC_ORIGINS.includes(o)).sort(), s.name).toEqual([...s.origins].sort());
      expect(connectSources(e, 'approve'), s.name).toEqual(expect.arrayContaining([...s.origins]));
    }
    for (const e of envs.filter((x) => x.name !== 'sandbox-dev')) {
      expect(e.evmMainnetPreview, e.name).toBeUndefined();
      for (const o of MAINNET_RPC_ORIGINS) expect(previewOrigins(e), `${e.name} ${o}`).not.toContain(o);
      // connect-src is the test runs' providers, nothing more.
      expect(connectSources(e, 'approve').sort(), e.name).toEqual(previewOrigins(e));
      expect(connectSources(e, 'approve'), e.name).not.toContain('https://base-rpc.publicnode.com');
    }
  });
});
