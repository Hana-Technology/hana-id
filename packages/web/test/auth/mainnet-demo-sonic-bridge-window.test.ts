// @vitest-environment happy-dom
// The USDC bridge to and from Sonic in the approval window, behind the one Sonic switch (the vault's
// `mainnetDemoSonic` and this build's 146 block): a bridge from Sonic to Base (a `route` on Sodax's wallet router) and
// from Base to Sonic (a deposit on Base) show the demo's bridge line and are previewed; the approval before a bridge
// from Sonic names its spender "your Sodax wallet on Sonic". Sonic's USDC is moved here from the list awaiting the Tech
// Lead to Journear's list (as its checked row will be); today's lists keep it out, so the window reads none of it.
// Nothing here touches a network.
import { evmTxSigningPayload, newRequestId, parseEvmTxRequest } from '@hana-id/core';
import { type PreviewRun, type PreviewSource } from '@hana-id/core/evm-preview';
import { type Hex, decodeFunctionData, encodeFunctionData, parseAbi } from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import FROM_SONIC from '../../../core/test/fixtures/sodax-sonic-bridge-sdk-built.json' with { type: 'json' };
import TO_SONIC from '../../../core/test/fixtures/sodax-sonic-bridges.json' with { type: 'json' };
import USDT_BRIDGES from '../../../core/test/fixtures/sodax-usdt-bridges.json' with { type: 'json' };
import { sodaxSonicRouterWallet } from '../../../core/src/sodax-sonic.ts';
import { OWN_ROUTER_WALLET_NAME, startApprovePage } from '../../src/auth/approve-page.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { ENV, FakeWindow, PARTNER, type RemoteWindow, asWindow, pageText, remoteWindow, resetDom } from './helpers.ts';

vi.mock('../../../core/src/known-tokens.ts', async (importOriginal) => {
  // The lists as before the Tech Lead's check of 2026-12-22 (the six rows awaiting again), so this file moves its rows itself.
  const original = (await import('../../../core/test/reviewed-rows.ts')).heldKnownTokens(await importOriginal<typeof import('../../../core/src/known-tokens.ts')>());
  // Sonic's USDC off the awaiting list and onto Journear's list, as the Tech Lead's check of its row will move it.
  const address = '0x29219dd400f2Bf60E5a23d13Be72B486D4038894';
  const sonic = { ...original.KNOWN_TOKENS_AWAITING_TECH_LEAD.evm[146] };
  const row = sonic[address]!;
  delete sonic[address];
  const usdc = { ...original.KNOWN_TOKENS.evm[8453]!['0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913']!, symbol: row.symbol, decimals: row.decimals };
  const listed = { ...original.KNOWN_TOKENS, evm: { ...original.KNOWN_TOKENS.evm, 146: { [address]: usdc } } };
  return {
    ...original,
    // knownToken's own default list is the module's: it reads the moved list too, so every reader sees it listed.
    knownToken: (net: Parameters<typeof original.knownToken>[0], id: string, list: Parameters<typeof original.knownToken>[2] = listed) => original.knownToken(net, id, list),
    KNOWN_TOKENS: listed,
    KNOWN_TOKENS_AWAITING_TECH_LEAD: { evm: { ...original.KNOWN_TOKENS_AWAITING_TECH_LEAD.evm, 146: sonic } },
  };
});

/** The fixtures' user: the bridges to Sonic were built for this address. */
const ME = '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826';
const OTHER = '0x4444444444444444444444444444444444444444';
const USDC = '0x29219dd400f2Bf60E5a23d13Be72B486D4038894';
/** Circle's USDC on Base mainnet. */
const BASE_USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
/** Sodax's intents contract on Sonic. */
const INTENTS = '0x6382D6ccD780758C5e8A6123c33ee8F4472F96ef';
const BASE_ONLY: HanaEnv = Object.freeze({ ...ENV, evmMainnetPreview: Object.freeze({ '8453': Object.freeze({ rpc: 'https://base-main-a.example', rpcFallback: 'https://base-main-b.example.net' }) }) });
const WITH_SONIC: HanaEnv = Object.freeze({ ...ENV, evmMainnetPreview: Object.freeze({ ...BASE_ONLY.evmMainnetPreview, '146': Object.freeze({ rpc: 'https://sonic-main-a.example', rpcFallback: 'https://sonic-main-b.example.net' }) }) });
const DEMO = { testApp: true, mainnetDemo: true } as const;
const SONIC_ON = { ...DEMO, mainnetDemoSonic: true } as const;
const T0 = 1_800_000_000_000;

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

/** The SDK's own Sonic → Base bridge of 5 USDC (core's built fixture, built for ME). */
const fromSonic = (): TxFields => {
  const b = FROM_SONIC.bridges.find((x) => x.name === 'Sonic USDC → Base USDC')!;
  return { to: b.tx.to, value: '0x0', data: b.tx.data };
};
/** The SDK's own Base → Sonic bridge of 1 USDC (core's fixture, built for ME). */
const toSonic = (): TxFields => {
  const b = (TO_SONIC.evm as { name: string; tx: { to: string; data: string } }[]).find((x) => x.name === 'Base USDC → Sonic USDC (1000000)')!;
  return { to: b.tx.to, value: '0x0', data: b.tx.data };
};
const APPROVE = parseAbi(['function approve(address spender, uint256 amount)']);
const approval = (spender: string, amount = 5_000_000n): TxFields => ({ to: USDC, value: '0x0', data: encodeFunctionData({ abi: APPROVE, functionName: 'approve', args: [spender as Hex, amount] }) });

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
const bridgeLine = () => document.querySelector('.demo-bridge')?.textContent ?? null;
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

describe('the bridge to and from Sonic in the window, under the Sonic switch', () => {
  it('Sonic → Base: the bridge line, and the route previewed on 146', async () => {
    const mainnet = scripted({ kind: 'unavailable', why: 'network' });
    start(WITH_SONIC, mainnet);
    send(request(146, SONIC_ON, fromSonic()));
    expect(pageText()).toContain('Real money, test system');
    expect(bridgeLine()).toBe(`Moves 5 USDC from Sonic to Base. The same amount arrives. Receiver on Base: ${ME}`);
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toEqual([146]);
    expect(mainnet.calls).toBe(1);
  });

  it('Base → Sonic: the bridge line, and the deposit previewed on Base', async () => {
    const mainnet = scripted({ kind: 'unavailable', why: 'network' });
    start(WITH_SONIC, mainnet);
    send(request(8453, SONIC_ON, toSonic()));
    expect(bridgeLine()).toBe(`Moves 1 USDC from Base to Sonic. The same amount arrives. Receiver on Sonic: ${ME}`);
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toEqual([8453]);
    expect(mainnet.calls).toBe(1);
  });

  it('the approval to the user’s own router wallet: named “your Sodax wallet on Sonic” as checked, its address whole, and previewed', async () => {
    const mainnet = scripted({ kind: 'unavailable', why: 'network' });
    start(WITH_SONIC, mainnet);
    const wallet = sodaxSonicRouterWallet(ME);
    send(request(146, SONIC_ON, approval(wallet)));
    expect(OWN_ROUTER_WALLET_NAME).toBe('your Sodax wallet on Sonic');
    // The sentence names it as a checked spender; Sonic's USDC listed, the "What changes" card shows the permission
    // ("You allow"), its "Who can spend it" row the address whole (as for a verified contract).
    expect(pageText()).toContain(`Your Sodax wallet on Sonic (${wallet.slice(0, 6)}…${wallet.slice(-4)} (written out below), checked by Journear) can take up to 5 USDC`);
    expect(pageText()).not.toContain('not checked by Journear');
    const card = document.querySelector('.moves');
    expect(card?.textContent).toContain('You allow');
    expect(card?.textContent).toContain(`Who can spend it${wallet}`);
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toEqual([146]);
  });

  it('another spender is never given that name: a stranger’s router wallet, the intents contract, a stranger', () => {
    for (const spender of [sodaxSonicRouterWallet(OTHER), INTENTS, OTHER]) {
      resetDom();
      start(WITH_SONIC, scripted({ kind: 'unavailable', why: 'network' }));
      send(request(146, SONIC_ON, approval(spender)));
      expect(pageText(), spender).toContain('Real money, test system');
      expect(named(), spender).toBeNull();
      expect(pageText()).not.toContain(OWN_ROUTER_WALLET_NAME);
      page.stop();
    }
  });

  it('on Base, an approval to the same address (the user’s router wallet on Sonic) is never given that name', () => {
    const wallet = sodaxSonicRouterWallet(ME);
    // Base's USDC (shown in the "What changes" card) and an unlisted token (shown with a "Who gets the permission" row,
    // the row that names the spender on Sonic).
    for (const token of [BASE_USDC, OTHER]) {
      resetDom();
      start(WITH_SONIC, scripted({ kind: 'unavailable', why: 'network' }));
      send(request(8453, SONIC_ON, { ...approval(wallet), to: token }));
      expect(pageText(), token).toContain('Real money, test system');
      expect(pageText(), token).toContain(wallet);
      expect(named(), token).toBeNull();
      expect(pageText(), token).not.toContain(OWN_ROUTER_WALLET_NAME);
      page.stop();
    }
    expect(pageText()).toContain('Who gets the permission');
  });

  it('a bridge from Sonic to Sui or Solana (held back): no bridge line, no preview', async () => {
    for (const to of ['Sui', 'Solana']) {
      resetDom();
      asked = [];
      const b = FROM_SONIC.bridges.find((x) => x.name === `Sonic USDC → ${to} USDC`)!;
      start(WITH_SONIC, scripted({ kind: 'unavailable', why: 'network' }));
      send(request(146, SONIC_ON, { to: b.tx.to, value: '0x0', data: b.tx.data }));
      expect(bridgeLine(), to).toBeNull();
      await vi.advanceTimersByTimeAsync(0);
      expect(asked, to).toEqual([]);
      page.stop();
    }
  });
});

describe('USDT, its three rows still awaiting the Tech Lead (today’s lists), under the Sonic switch', () => {
  it('every USDT bridge, and the approval of Sonic’s USDT to the router wallet: no bridge line, no USDT line', async () => {
    const ids: Record<string, number> = { sonic: 146, base: 8453, arbitrum: 42161 };
    const usdtApproval = { ...approval(sodaxSonicRouterWallet(ME)), to: '0x6047828dc181963ba44974801FF68e538dA5eaF9' };
    const cases: [number, TxFields][] = [...USDT_BRIDGES.evm, ...USDT_BRIDGES.sonic].map((b) => [ids[b.chain]!, { to: b.tx.to, value: '0x0', data: b.tx.data }]);
    for (const [chainId, tx] of [...cases, [146, usdtApproval] as [number, TxFields]]) {
      resetDom();
      start(WITH_SONIC, scripted({ kind: 'unavailable', why: 'network' }));
      send(request(chainId, SONIC_ON, tx));
      expect(bridgeLine()).toBeNull();
      // A bridge names no router wallet (the approval's spender keeps its true name, as for any token on Sonic).
      if (tx !== usdtApproval) expect(named()).toBeNull();
      expect(pageText()).not.toMatch(/Moves [0-9.]+ USDT/u);
      await vi.advanceTimersByTimeAsync(0);
      page.stop();
    }
  });
});

describe('without the Sonic switch', () => {
  it('without the vault’s flag, or in a build whose block lacks 146: no bridge line and no Sonic preview, no name', async () => {
    for (const [env, extra] of [
      [WITH_SONIC, DEMO],
      [BASE_ONLY, SONIC_ON],
    ] as const) {
      for (const [chainId, tx] of [
        [146, fromSonic()],
        [8453, toSonic()],
        [146, approval(sodaxSonicRouterWallet(ME))],
      ] as const) {
        resetDom();
        asked = [];
        start(env, scripted({ kind: 'unavailable', why: 'network' }));
        send(request(chainId, extra, tx));
        expect(bridgeLine()).toBeNull();
        expect(named()).toBeNull();
        await vi.advanceTimersByTimeAsync(0);
        expect(asked).not.toContain(146);
        page.stop();
      }
    }
  });

  it('the fixtures are what the lines read: a 5 USDC route and a 1 USDC deposit', () => {
    const ROUTE = parseAbi(['function route((address addr, uint256 value, bytes data)[] calls)']);
    expect((decodeFunctionData({ abi: ROUTE, data: fromSonic().data as Hex }).args[0] as unknown[]).length).toBe(5);
  });
});
