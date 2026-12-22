// @vitest-environment happy-dom
// The approval to the user's own Sodax router wallet on Sonic (146) in the window, under the Sonic switch, once Sonic's
// USDC is on Journear's token list (the rows are held by a mock and moved here, as the Tech Lead's check moved it; every reader of the
// list sees the move). The window works the wallet out itself from the user's own address and names it as a checked
// spender, as a verified contract is named: no "(not checked by Journear)" tag and, the token being known, no red box.
// Every other spender, and the same address on Base, reads exactly as without it. Nothing here touches a network.
import { evmTxSigningPayload, newRequestId, parseEvmTxRequest } from '@hana-id/core';
import { type PreviewRun, type PreviewSource } from '@hana-id/core/evm-preview';
import { type Hex, encodeFunctionData, parseAbi } from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sodaxSonicRouterWallet } from '../../../core/src/sodax-sonic.ts';
import { sodaxHubWalletOf } from '../../../core/src/sodax-deposit.ts';
import { OWN_ROUTER_WALLET_NAME, startApprovePage } from '../../src/auth/approve-page.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { ENV, FakeWindow, PARTNER, type RemoteWindow, asWindow, pageText, remoteWindow, resetDom } from './helpers.ts';

vi.mock('../../../core/src/known-tokens.ts', async (importOriginal) => {
  // The lists as before the Tech Lead's check of 2026-12-22 (the six rows awaiting again), so this file moves its rows itself.
  const original = (await import('../../../core/test/reviewed-rows.ts')).heldKnownTokens(await importOriginal<typeof import('../../../core/src/known-tokens.ts')>());
  // Sonic's USDC off the awaiting list and onto Journear's list, as the Tech Lead's check of its row did.
  const address = '0x29219dd400f2Bf60E5a23d13Be72B486D4038894';
  const sonic = { ...original.KNOWN_TOKENS_AWAITING_TECH_LEAD.evm[146] };
  const row = sonic[address]!;
  delete sonic[address];
  const usdc = { ...original.KNOWN_TOKENS.evm[8453]!['0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913']!, symbol: row.symbol, decimals: row.decimals };
  const listed = { ...original.KNOWN_TOKENS, evm: { ...original.KNOWN_TOKENS.evm, 146: { [address]: usdc } } };
  return {
    ...original,
    // knownToken's own default list is the module's: it reads the moved list too, so every reader agrees.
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


const redBox = () => document.querySelector('.danger-box');
const DERIVED = sodaxSonicRouterWallet(ME);
const HUB_WALLET = sodaxHubWalletOf('base', ME);
/** One character off the user's router wallet (lower case, so no checksum to break). */
const LOOKALIKE = `${DERIVED.slice(0, -1)}${DERIVED.endsWith('0') ? '1' : '0'}`.toLowerCase();
/** Sodax's wallet router on Sonic. */
const ROUTER = '0xC67C3e55c665E78b25dc9829B3Aa5af47d914733';
const show = (chainId: number, tx: TxFields, extra: Record<string, unknown> = SONIC_ON): string => {
  resetDom();
  start(WITH_SONIC, scripted({ kind: 'unavailable', why: 'network' }));
  send(request(chainId, extra, tx));
  return pageText();
};

describe('the user’s own router wallet as a checked spender (Sonic’s USDC listed)', () => {
  it('says what Sodax may use: no red box, no “not checked” tag, no warning', () => {
    const text = show(146, approval(DERIVED));
    expect(text).toContain('Let Sodax use your USDC');
    expect(text).not.toContain('not checked by Journear');
    expect(redBox()).toBeNull();
    expect(document.querySelector('.warning-box')).toBeNull();
    expect(text).not.toContain('Journear can’t check what this does');
    page.stop();
  });

  it('an approval the demo refuses never gets the checked name: unlimited, an increaseAllowance, S sent beside it, over the cap', () => {
    const INCREASE = parseAbi(['function increaseAllowance(address spender, uint256 amount)']);
    const refused: [string, TxFields][] = [
      ['unlimited', approval(DERIVED, 2n ** 256n - 1n)],
      ['over the cap', approval(DERIVED, 50_000_000n)],
      ['increaseAllowance', { to: USDC, value: '0x0', data: encodeFunctionData({ abi: INCREASE, functionName: 'increaseAllowance', args: [DERIVED as Hex, 5_000_000n] }) }],
      ['S beside it', { ...approval(DERIVED), value: '0x1' }],
    ];
    for (const [what, tx] of refused) {
      const text = show(146, tx);
      expect(text, what).toContain('(not checked by Journear)');
      expect(text, what).not.toContain('Let Sodax');
      expect(text, what).not.toContain(', checked by Journear) can');
      page.stop();
    }
  });

  it('a stranger’s router wallet, a lookalike, the user’s hub wallet, a stranger: the tag as today', () => {
    for (const spender of [sodaxSonicRouterWallet(OTHER), LOOKALIKE, HUB_WALLET, OTHER]) {
      const text = show(146, approval(spender));
      expect(text, spender).toContain('(not checked by Journear)');
      expect(text, spender).not.toContain('Sodax wallet on Sonic');
      page.stop();
    }
  });

  it('the intents contract is Sodax’s too; the router, which no Sodax call needs a permission for, keeps its name and its warning', () => {
    expect(show(146, approval(INTENTS))).toContain('Let Sodax use your USDC');
    page.stop();
    expect(show(146, approval(ROUTER))).toContain('Sodax Sonic Router (');
    page.stop();
  });

  it('on Base, an approval to the same address: the tag as today, never the name', () => {
    const text = show(8453, { ...approval(DERIVED), to: BASE_USDC });
    expect(text).toContain('(not checked by Journear)');
    expect(text).not.toContain('Sodax wallet on Sonic');
    page.stop();
  });

  it('from another user’s window, the first user’s router wallet is a stranger’s', () => {
    const text = show(146, approval(DERIVED), { ...SONIC_ON, address: OTHER });
    expect(text).toContain('(not checked by Journear)');
    expect(text).not.toContain(', checked by Journear) can take');
    page.stop();
  });

  it('without the Sonic switch: the tag as today', () => {
    const text = show(146, approval(DERIVED), DEMO);
    expect(text).not.toContain('Sodax wallet on Sonic');
    page.stop();
  });
});
