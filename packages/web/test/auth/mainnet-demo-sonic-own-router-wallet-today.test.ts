// @vitest-environment happy-dom
// The approval to the user's own Sodax router wallet on Sonic (146) while Sonic's USDC awaits the Tech Lead (the lists as
// before the check of 2026-12-22, mocked: reviewed-rows.ts heldKnownTokens), so the demo allows no token to that wallet and the window names it only in its row ("your Sodax wallet
// on Sonic"), never as checked. The red box is the token's (Journear doesn't know its code yet) and stays, for every
// spender, the intents contract too. Nothing here touches a network.
import { evmTxSigningPayload, newRequestId, parseEvmTxRequest } from '@hana-id/core';
import { type PreviewRun, type PreviewSource } from '@hana-id/core/evm-preview';
import { type Hex, encodeFunctionData, parseAbi } from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sodaxSonicRouterWallet } from '../../../core/src/sodax-sonic.ts';
import { OWN_ROUTER_WALLET_NAME, startApprovePage } from '../../src/auth/approve-page.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { ENV, FakeWindow, PARTNER, type RemoteWindow, asWindow, pageText, remoteWindow, resetDom } from './helpers.ts';

vi.mock('../../../core/src/known-tokens.ts', async (importOriginal) => (await import('../../../core/test/reviewed-rows.ts')).heldKnownTokens(await importOriginal<typeof import('../../../core/src/known-tokens.ts')>()));

/** The fixtures' user: the bridges to Sonic were built for this address. */
const ME = '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826';
const OTHER = '0x4444444444444444444444444444444444444444';
const USDC = '0x29219dd400f2Bf60E5a23d13Be72B486D4038894';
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


const redBox = () => document.querySelector('.danger-box');
const DERIVED = sodaxSonicRouterWallet(ME);
const show = (chainId: number, tx: TxFields, extra: Record<string, unknown> = SONIC_ON): string => {
  resetDom();
  start(WITH_SONIC, scripted({ kind: 'unavailable', why: 'network' }));
  send(request(chainId, extra, tx));
  return pageText();
};

describe('the user’s own router wallet with the Sonic rows held', () => {
  it('named in its row, but the tag and the token’s red box stay, as for every spender', () => {
    for (const spender of [DERIVED, sodaxSonicRouterWallet(OTHER), INTENTS, OTHER]) {
      const text = show(146, approval(spender));
      expect(redBox(), spender).not.toBeNull();
      expect(text, spender).toContain('Journear can’t check what this does');
      expect(text, spender).not.toContain('Sodax wallet on Sonic (');
      if (spender !== INTENTS) expect(text, spender).toContain('(not checked by Journear)');
      // The row's name for the user's own wallet only, as before.
      if (spender === DERIVED) expect(named()).toContain(OWN_ROUTER_WALLET_NAME);
      else expect(named(), spender).toBeNull();
      page.stop();
    }
  });

  it('without the Sonic switch (the vault’s flag off): no named row for the user’s own wallet', () => {
    const text = show(146, approval(DERIVED), DEMO);
    expect(named()).toBeNull();
    expect(text).not.toContain(OWN_ROUTER_WALLET_NAME);
    page.stop();
  });
});
