// Sodax rows piece B in the vault: `ownAddresses` on hana:approve-request is the session's own two addresses, sent only
// beside a request the vault itself reads (core sodaxOwnAddresses, with the shared reader's full checks) as a Sodax swap
// or bridge to the user's own wallets, for a demo app and a live app alike, and beside every Sodax call of a demo app
// (whose window says when it pays someone else); every other request is exactly the message older windows take. The partner page can't set it, can't change it, and can't get it sent for someone else's swap.
// Its validator and the deploy mixes are in packages/core/test/sodax-own-addresses.test.ts; the window's side in
// packages/web/test/auth/approve-page.test.ts.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { STELLAR_MAINNET_PASSPHRASE } from '@hana-id/core';
import { Asset, Operation } from '@stellar/stellar-base';
import { type Google, Browser, HOUR, type Tab, answer, google, login, makeConfig, openApproval, readyTab, sleepReal, waitLauncher } from './harness.ts';
import { EVM_FRIEND, EVM_VAULT, OTHER, SODAX_ASSET_MANAGER_BASE, evmTx, sodaxBridgeDeposit, sodaxEmptyDeposit, sodaxEvmSwapDeposit, sodaxSwapDeposit, stellarTx } from './chains.ts';

let g: Google;
const tabs: Tab[] = [];
beforeAll(async () => {
  g = await google();
});
afterEach(() => {
  for (const t of tabs.splice(0)) {
    t.close();
    t.browser.timers.dispose();
  }
});

/** The time chains.ts's swap deadline is ten minutes after (and inside the demo price table's validity). */
const NOW = Date.UTC(2026, 10, 10);
const BASE = '0x2105';
const LIVE = 'pk_live_1111111111111111111111';

async function session(o: { live?: boolean } = {}) {
  const browser = new Browser();
  browser.backend.serverNow = () => NOW;
  if (!o.live) browser.backend.app = { ...browser.backend.app, mainnetDemo: true };
  const t = await readyTab(browser, { googleJwk: g.jwk, config: makeConfig({ serverTimeMs: NOW, ...(o.live ? { publishableKey: LIVE } : {}) }) });
  tabs.push(t);
  const { reply } = await login(t, g, { iat: Math.floor(NOW / 1000), exp: Math.floor(NOW / 1000) + HOUR / 1000 });
  if (!reply.result) throw new Error(`login failed: ${JSON.stringify(reply.error)}`);
  const a = (reply.result as { addresses: { stellar: string; evm: string } }).addresses;
  return { t, ...a };
}
type S = Awaited<ReturnType<typeof session>>;

const sodax = (data: string) => evmTx({ chainId: BASE, to: SODAX_ASSET_MANAGER_BASE, value: '0x0', data });
const send = () => evmTx({ chainId: BASE, to: EVM_VAULT, value: `0x${(10n ** 15n).toString(16)}`, data: '0x' });

/** Sends `params` for `method`, opens the approval popup, and returns the hana:approve-request it was sent (then rejects it). */
async function requestShown(s: S, method: string, params: unknown, extra?: Record<string, unknown>): Promise<Record<string, unknown>> {
  const reply = s.t.request(method, params, extra);
  await waitLauncher(s.t, 'Review in Journear Passport');
  const popup = openApproval(s.t);
  const m = await popup.next('hana:approve-request');
  answer(s.t, popup, m, false);
  await reply;
  return m;
}

describe('the vault sends ownAddresses (Sodax rows piece B)', () => {
  it.each([
    ['a demo app', false],
    ['a live app', true],
  ] as const)('%s: beside a Sodax swap to the user’s own Stellar account, the session’s own two addresses', async (_, live) => {
    const s = await session({ live });
    const m = await requestShown(s, 'eth_signTransaction', { tx: sodax(sodaxSwapDeposit(s.stellar, s.evm)) });
    expect(m.ownAddresses).toEqual({ evm: s.evm, stellar: s.stellar });
    expect(Object.keys(m.ownAddresses as object).sort()).toEqual(['evm', 'stellar']);
    // The field is the window's alone to read: it changes nothing about the request.
    expect(m).toMatchObject({ kind: 'evm_tx', chain: 'evm', address: s.evm, context: { chainId: 8453 } });
  });

  it('beside the Sodax USDC bridge to the user’s own Stellar account', async () => {
    const s = await session();
    const m = await requestShown(s, 'eth_signTransaction', { tx: sodax(sodaxBridgeDeposit(s.stellar, s.evm)) });
    expect(m.ownAddresses).toEqual({ evm: s.evm, stellar: s.stellar });
  });

  it.each([
    ['a plain Base send', (_s: S) => send(), false],
    ['a live app’s Sodax deposit with no hub calls', (s: S) => sodax(sodaxEmptyDeposit(s.evm)), true],
  ] as const)('not beside %s: the message older windows take', async (_, make, live) => {
    const s = await session({ live });
    const m = await requestShown(s, 'eth_signTransaction', { tx: make(s) });
    expect('ownAddresses' in m).toBe(false);
  });

  it('beside a demo app’s Sodax deposit with no hub calls: its window compares whom the deposit credits', async () => {
    const s = await session();
    const m = await requestShown(s, 'eth_signTransaction', { tx: sodax(sodaxEmptyDeposit(s.evm)) });
    expect(m.ownAddresses).toEqual({ evm: s.evm, stellar: s.stellar });
  });

  it('not beside a Stellar payment', async () => {
    const s = await session();
    const xdr = stellarTx(s.stellar, [Operation.payment({ destination: OTHER, asset: Asset.native(), amount: '2' })]);
    const m = await requestShown(s, 'stellar_signTransaction', { xdr, networkPassphrase: STELLAR_MAINNET_PASSPHRASE });
    expect('ownAddresses' in m).toBe(false);
  });

  it('a live app’s swap to someone else reaches the window (nothing new is refused) but carries no addresses', async () => {
    const s = await session({ live: true });
    const m = await requestShown(s, 'eth_signTransaction', { tx: sodax(sodaxSwapDeposit(OTHER, s.evm)) });
    expect('ownAddresses' in m).toBe(false);
  });

  it('a live app’s swap whose deadline is over an hour away carries no addresses (the vault’s full checks)', async () => {
    const s = await session({ live: true });
    const m = await requestShown(s, 'eth_signTransaction', { tx: sodax(sodaxSwapDeposit(s.stellar, s.evm, { deadline: BigInt(NOW / 1000 + 2 * 3600) })) });
    expect('ownAddresses' in m).toBe(false);
  });
});

describe('the vault reads ownAddresses with the reviewed listing (piece F3): Arbitrum’s swaps get them too', () => {
  const ARBITRUM = '0xa4b1';
  const onArbitrum = (data: string) => evmTx({ chainId: ARBITRUM, to: SODAX_ASSET_MANAGER_BASE, value: '0x0', data });

  it('a live app’s Sodax swap on Arbitrum to the user’s own Base wallet: the session’s own two addresses', async () => {
    const s = await session({ live: true });
    const m = await requestShown(s, 'eth_signTransaction', { tx: onArbitrum(sodaxEvmSwapDeposit('arbitrum', 'base', s.evm, s.evm)) });
    expect(m.ownAddresses).toEqual({ evm: s.evm, stellar: s.stellar });
    expect(m).toMatchObject({ kind: 'evm_tx', chain: 'evm', address: s.evm, context: { chainId: 42161 } });
  });

  it('a live app’s Sodax swap on Base to the user’s own Arbitrum wallet: the session’s own two addresses', async () => {
    const s = await session({ live: true });
    const m = await requestShown(s, 'eth_signTransaction', { tx: sodax(sodaxEvmSwapDeposit('base', 'arbitrum', s.evm, s.evm)) });
    expect(m.ownAddresses).toEqual({ evm: s.evm, stellar: s.stellar });
  });

  it('not beside an Arbitrum swap to someone else', async () => {
    const s = await session({ live: true });
    const other = await requestShown(s, 'eth_signTransaction', { tx: onArbitrum(sodaxEvmSwapDeposit('arbitrum', 'base', s.evm, EVM_FRIEND)) });
    expect('ownAddresses' in other).toBe(false);
  });

  it('not beside an Arbitrum swap’s bytes sent on Base (Arbitrum’s hub wallet isn’t the user’s on Base)', async () => {
    const s = await session({ live: true });
    const wrongChain = await requestShown(s, 'eth_signTransaction', { tx: sodax(sodaxEvmSwapDeposit('arbitrum', 'base', s.evm, s.evm)) });
    expect('ownAddresses' in wrongChain).toBe(false);
  });
});

describe('a piece F4 network (Optimism), read with the reviewed listing: ownAddresses for the user’s own wallet only', () => {
  const onOptimism = (data: string) => evmTx({ chainId: '0xa', to: SODAX_ASSET_MANAGER_BASE, value: '0x0', data });

  it('a live app’s Sodax swap on Optimism to the user’s own Base wallet: the session’s own two addresses', async () => {
    const s = await session({ live: true });
    const m = await requestShown(s, 'eth_signTransaction', { tx: onOptimism(sodaxEvmSwapDeposit('optimism', 'base', s.evm, s.evm)) });
    expect(m.ownAddresses).toEqual({ evm: s.evm, stellar: s.stellar });
    expect(m).toMatchObject({ kind: 'evm_tx', address: s.evm, context: { chainId: 10 } });
  });

  it('not beside an Optimism swap to someone else', async () => {
    const s = await session({ live: true });
    const m = await requestShown(s, 'eth_signTransaction', { tx: onOptimism(sodaxEvmSwapDeposit('optimism', 'base', s.evm, EVM_FRIEND)) });
    expect('ownAddresses' in m).toBe(false);
  });
});

describe('the partner page can’t set ownAddresses', () => {
  const FORGED = { evm: '0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB', stellar: OTHER };

  /** Posts a port request as the page would, then checks the vault answered nothing and opened no popup. */
  async function dropped(s: S, message: Record<string, unknown>): Promise<void> {
    s.t.port.postMessage(message);
    await sleepReal(50);
    expect(s.t.replies.filter((r) => (r as { id?: unknown }).id === message.id)).toHaveLength(0);
    expect(s.t.opened.filter((w) => w.url.endsWith('/approve'))).toHaveLength(0);
    expect(s.t.launcher.label).not.toBe('Review in Journear Passport');
  }

  it('in the request’s params: the request is dropped (the port’s exact keys), no popup', async () => {
    const s = await session();
    await dropped(s, { v: 1, id: 'forged-params', method: 'eth_signTransaction', params: { tx: sodax(sodaxSwapDeposit(s.stellar, s.evm)), ownAddresses: FORGED } });
    // The control: the same post without the forged key reaches the window, with the session's own addresses.
    s.t.port.postMessage({ v: 1, id: 'control', method: 'eth_signTransaction', params: { tx: sodax(sodaxSwapDeposit(s.stellar, s.evm)) } });
    await waitLauncher(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t);
    const m = await popup.next('hana:approve-request');
    expect(m.ownAddresses).toEqual({ evm: s.evm, stellar: s.stellar });
    answer(s.t, popup, m, false);
    await s.t.waitUntil(() => s.t.replies.some((r) => (r as { id?: unknown }).id === 'control'), 'the control’s reply');
  });

  it('beside the request on the port message: dropped, no popup', async () => {
    const s = await session();
    await dropped(s, { v: 1, id: 'forged-envelope', method: 'eth_signTransaction', params: { tx: sodax(sodaxSwapDeposit(s.stellar, s.evm)) }, ownAddresses: FORGED });
  });

  it('in the transaction itself: a swap paying the page’s chosen account gets no addresses (never the page’s as the user’s)', async () => {
    const s = await session({ live: true });
    const forged = await requestShown(s, 'eth_signTransaction', { tx: sodax(sodaxSwapDeposit(FORGED.stellar, s.evm)) });
    expect('ownAddresses' in forged).toBe(false);
  });
});
