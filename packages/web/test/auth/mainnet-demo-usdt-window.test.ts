// @vitest-environment happy-dom
// The USDT bridge in the approval window, behind the one Sonic switch: to and from Sonic and directly between Base and
// Arbitrum, each showing the demo's bridge line with "USDT" (Arbitrum's token too) and previewed on the network it is
// signed on; the approval before a bridge from Sonic names its spender "your Sodax wallet on Sonic". The three USDT rows
// (Sonic's, Base's and Arbitrum's) are moved here from the list awaiting the Tech Lead to Journear's list, as their
// checked rows now are; while held, the window reads none of it (mainnet-demo-sonic-bridge-window.test.ts).
// Nothing here touches a network.
import { evmTxSigningPayload, newRequestId, parseEvmTxRequest } from '@hana-id/core';
import { type PreviewRun, type PreviewSource } from '@hana-id/core/evm-preview';
import { type Hex, encodeFunctionData, parseAbi } from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import USDT_BRIDGES from '../../../core/test/fixtures/sodax-usdt-bridges.json' with { type: 'json' };
import { sodaxSonicRouterWallet } from '../../../core/src/sodax-sonic.ts';
import { OWN_ROUTER_WALLET_NAME, startApprovePage } from '../../src/auth/approve-page.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { ENV, FakeWindow, PARTNER, type RemoteWindow, asWindow, pageText, remoteWindow, resetDom } from './helpers.ts';

vi.mock('../../../core/src/known-tokens.ts', async (importOriginal) => {
  // The lists as before the Tech Lead's check of 2026-12-22 (the six rows awaiting again), so this file moves its rows itself.
  const original = (await import('../../../core/test/reviewed-rows.ts')).heldKnownTokens(await importOriginal<typeof import('../../../core/src/known-tokens.ts')>());
  // The three USDT rows off the awaiting list and onto Journear's list, as the Tech Lead's checks of them did.
  const rows: Record<number, string> = { 146: '0x6047828dc181963ba44974801FF68e538dA5eaF9', 8453: '0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2', 42161: '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9' };
  const awaiting: Record<number, Record<string, unknown>> = {};
  const listed: Record<number, Record<string, unknown>> = { ...original.KNOWN_TOKENS.evm };
  for (const [id, r] of Object.entries(original.KNOWN_TOKENS_AWAITING_TECH_LEAD.evm)) {
    const address = rows[Number(id)]!;
    const { owed: _owed, ...row } = r[address] as { owed: string };
    awaiting[Number(id)] = Object.fromEntries(Object.entries(r).filter(([a]) => a !== address));
    listed[Number(id)] = { ...(listed[Number(id)] ?? {}), [address]: row };
  }
  return { ...original, KNOWN_TOKENS: { ...original.KNOWN_TOKENS, evm: listed }, KNOWN_TOKENS_AWAITING_TECH_LEAD: { evm: awaiting } };
});

/** The fixtures' user: the USDT bridges were built for this address. */
const ME = USDT_BRIDGES.user;
const OTHER = '0x4444444444444444444444444444444444444444';
const SONIC_USDT = '0x6047828dc181963ba44974801FF68e538dA5eaF9';
const PREVIEW = (rpc: string) => Object.freeze({ rpc: `https://${rpc}-a.example`, rpcFallback: `https://${rpc}-b.example.net` });
const BASE_ONLY: HanaEnv = Object.freeze({ ...ENV, evmMainnetPreview: Object.freeze({ '8453': PREVIEW('base-main'), '42161': PREVIEW('arb-main') }) });
const WITH_SONIC: HanaEnv = Object.freeze({ ...ENV, evmMainnetPreview: Object.freeze({ ...BASE_ONLY.evmMainnetPreview, '146': PREVIEW('sonic-main') }) });
const DEMO = { testApp: true, mainnetDemo: true } as const;
const SONIC_ON = { ...DEMO, mainnetDemoSonic: true } as const;
const T0 = 1_800_000_000_000;
const IDS: Record<string, number> = { sonic: 146, base: 8453, arbitrum: 42161 };
const NAMES: Record<string, string> = { sonic: 'Sonic', base: 'Base', arbitrum: 'Arbitrum' };

type TxFields = { to: string; value: string; data: string };
const request = (chainId: number, extra: Record<string, unknown>, tx: TxFields) => ({
  v: 1,
  t: 'hana:approve-request',
  id: newRequestId(),
  appName: 'SwapDemo',
  parentOrigin: PARTNER,
  kind: 'evm_tx',
  chain: 'evm',
  address: ME,
  bytes: evmTxSigningPayload(parseEvmTxRequest({ chainId: `0x${chainId.toString(16)}`, nonce: '0x1', gas: '0x7a120', maxFeePerGas: '0x2', maxPriorityFeePerGas: '0x1', ...tx })),
  context: { chainId },
  position: 1,
  queued: 1,
  ...extra,
});
/** The SDK's own 1 USDT bridge from `from` to `to` (core's built fixture, built for ME). */
const bridge = (from: string, to: string): TxFields => {
  const b = [...USDT_BRIDGES.evm, ...USDT_BRIDGES.sonic].find((x) => x.chain === from && x.to === to && x.amount === '1000000')!;
  return { to: b.tx.to, value: '0x0', data: b.tx.data };
};
const APPROVE = parseAbi(['function approve(address spender, uint256 amount)']);
const approval = (spender: string, amount = 5_000_000n): TxFields => ({ to: SONIC_USDT, value: '0x0', data: encodeFunctionData({ abi: APPROVE, functionName: 'approve', args: [spender as Hex, amount] }) });

function scripted(run: PreviewRun): PreviewSource & { calls: number } {
  const s = {
    name: 'scripted',
    calls: 0,
    run() {
      s.calls++;
      return Promise.resolve(run);
    },
  };
  return s as unknown as PreviewSource & { calls: number };
}

let win: FakeWindow;
let vault: RemoteWindow;
let page: ReturnType<typeof startApprovePage>;
let asked: number[];

function start(env: HanaEnv, mainnet: PreviewSource): void {
  win = new FakeWindow('/approve');
  vault = remoteWindow();
  win.opener = asWindow(vault);
  page = startApprovePage({
    win,
    env,
    isGesture: () => true,
    now: () => Date.UTC(2026, 11, 21, 12),
    fetch: vi.fn(async () => new Response('{}', { status: 500 })),
    mainnetPreviewSource: (id: number) => {
      asked.push(id);
      return mainnet;
    },
  });
  win.dispatch('focus');
}
const send = (m: unknown) => win.message(m, ENV.vaultOrigin, vault);
const heading = () => document.querySelector('.summary-headline')?.textContent ?? '';
const card = () => document.querySelector('.moves')?.textContent ?? '';
const named = () => document.querySelector('.spender-named')?.textContent ?? null;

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

describe('the USDT bridge in the window, its three rows cleared, under the Sonic switch', () => {
  it.each(([
    ['sonic', 'base'],
    ['sonic', 'arbitrum'],
    ['base', 'sonic'],
    ['arbitrum', 'sonic'],
    ['base', 'arbitrum'],
    ['arbitrum', 'base'],
  ] as const).flatMap(([from, to]) => [[from, to, 'off'], [from, to, 'on']] as const))('%s → %s, logos %s: the short view with "USDT", previewed on Sonic and Base (Arbitrum has no mainnet preview)', async (from, to, logos) => {
    const on = logos === 'on';
    const mainnet = scripted({ kind: 'unavailable', why: 'network' });
    start(on ? { ...WITH_SONIC, logos: true } : WITH_SONIC, mainnet);
    send(request(IDS[from]!, SONIC_ON, bridge(from, to)));
    expect(heading()).toContain(`Move USDT to ${NAMES[to]}`);
    expect(card()).toContain('−1');
    expect(card()).toContain(`+1On ${NAMES[to]}`);
    // With the logos, both rows by the bridged coin's name, on both networks, and the network it arrives on by its own
    // logo; without, both by the symbol and a letter, as before.
    const rows = [...document.querySelectorAll('.moves .move')];
    expect(rows.map((r) => r.getAttribute('aria-label')?.split(', ')[0])).toEqual(on ? ['You send 1 Bridged USDT', 'You get 1 Bridged USDT'] : ['You send 1 USDT', 'You get 1 USDT']);
    expect(rows.map((r) => [r.querySelector('.name')?.textContent, r.querySelector('.move-sub')?.textContent, r.querySelector('img')?.className])).toEqual(
      Array.from({ length: 2 }, () => (on ? ['Bridged USDT', 'On Journear’s list', 'tok-mark mark-usdt'] : ['USDT', 'Real USDT, checked by Journear', undefined])),
    );
    expect(document.querySelector('.move-network img')?.className).toBe(on ? `net-mark mark-${to}` : undefined);
    if (on) expect(pageText()).not.toMatch(/\breal USDT|Real /u);
    expect(pageText()).not.toContain('USD₮0');
    await vi.advanceTimersByTimeAsync(0);
    const previewed = from === 'arbitrum' ? [] : [IDS[from]];
    expect(asked).toEqual(previewed);
    expect(mainnet.calls).toBe(previewed.length);
  });

  it('the approval of Sonic’s USDT to the user’s own router wallet: named “your Sodax wallet on Sonic”, and previewed', async () => {
    start(WITH_SONIC, scripted({ kind: 'unavailable', why: 'network' }));
    const wallet = sodaxSonicRouterWallet(ME);
    send(request(146, SONIC_ON, approval(wallet)));
    expect(named()).toContain(OWN_ROUTER_WALLET_NAME);
    expect(named()).toContain(wallet);
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toEqual([146]);
  });

  it('a stranger’s router wallet is never given that name', () => {
    start(WITH_SONIC, scripted({ kind: 'unavailable', why: 'network' }));
    send(request(146, SONIC_ON, approval(sodaxSonicRouterWallet(OTHER))));
    expect(named()).toBeNull();
    expect(pageText()).not.toContain(OWN_ROUTER_WALLET_NAME);
  });
});

describe('without the Sonic switch, the rows cleared', () => {
  it('without the vault’s flag, or in a build whose block lacks 146: no USDT line, no Sonic preview', async () => {
    for (const [env, extra] of [
      [WITH_SONIC, DEMO],
      [BASE_ONLY, SONIC_ON],
    ] as const) {
      for (const [from, to] of [
        ['sonic', 'base'],
        ['base', 'sonic'],
        ['base', 'arbitrum'],
      ] as const) {
        resetDom();
        asked = [];
        start(env, scripted({ kind: 'unavailable', why: 'network' }));
        send(request(IDS[from]!, extra, bridge(from, to)));
        expect(heading(), `${from} → ${to}`).not.toContain('Move USDT');
        await vi.advanceTimersByTimeAsync(0);
        expect(asked).not.toContain(146);
        page.stop();
      }
    }
  });
});
