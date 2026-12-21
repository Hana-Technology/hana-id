// @vitest-environment happy-dom
// hana.ethereum, the EIP-1193 provider, and EIP-6963 (docs/batch-b-spec.md "EIP-1193"; Tests → Web unit → "EIP-1193
// and EIP-6963: announce on load, re-announce on eip6963:requestProvider; 4902 for an unknown chain; tx fields cross
// the port as 0x hex strings").
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProviderRpcError } from '../../src/client/errors.ts';
import { HanaEthereumProvider, READ_ONLY_METHODS, SIGN_OUT_WAIT_MS, rdnsFor } from '../../src/client/ethereum.ts';
import { HanaIdModule } from '../../src/stellar-wallets-kit.ts';
import { HANA_ID_ICON } from '../../src/client/icon.ts';
import { EVM, LOGGED_IN, LOGGED_OUT, ORIGINS, STELLAR, type Setup, flush, rpcFetch, setup } from './harness.ts';

const SEPOLIA = 11155111;
const BASE_SEPOLIA = 84532;
const EVM_CONFIG = {
  chains: [
    { id: SEPOLIA, rpcUrl: 'https://sepolia.rpc.test' },
    { id: BASE_SEPOLIA, rpcUrl: 'https://base-sepolia.rpc.test' },
  ],
  defaultChainId: SEPOLIA,
};
const TO = '0x00000000000000000000000000000000000000bb';
const HASH = `0x${'ab'.repeat(32)}`;
const RAW = '0x02f8aa';
const SIG = `0x${'11'.repeat(64)}1b`;
const CHAIN = { eth_getTransactionCount: '0x3', eth_estimateGas: '0x5208', eth_getBlockByNumber: { baseFeePerGas: '0x3b9aca00' }, eth_maxPriorityFeePerGas: '0x59682f00', eth_gasPrice: '0x4a817c800', eth_sendRawTransaction: HASH, eth_blockNumber: '0x10' };

let s: Setup;
let announced: CustomEvent[];
const onAnnounce = (e: Event) => announced.push(e as CustomEvent);
beforeEach(() => {
  announced = [];
  window.addEventListener('eip6963:announceProvider', onAnnounce);
});
afterEach(() => {
  window.removeEventListener('eip6963:announceProvider', onAnnounce);
  s?.client.destroy();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

async function refused(p: Promise<unknown>, code: number): Promise<ProviderRpcError> {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(ProviderRpcError);
  expect((e as ProviderRpcError).code).toBe(code);
  return e as ProviderRpcError;
}

async function loggedIn(answers: Record<string, unknown> = CHAIN) {
  const rpc = rpcFetch(answers);
  s = setup({ config: { evm: EVM_CONFIG }, fetch: rpc });
  await s.vault.connect(LOGGED_IN);
  return rpc;
}

describe('EIP-6963', () => {
  it('announces on creation with {uuid, name, icon, rdns} and the provider, and re-announces on requestProvider', async () => {
    s = setup({ config: { evm: EVM_CONFIG } });
    expect(announced).toHaveLength(1);
    const detail = announced[0]!.detail as { info: { uuid: string; name: string; icon: string; rdns: string }; provider: { request(a: { method: string }): Promise<unknown>; isHanaId?: boolean } };
    // The announced provider is the page's (D936; eip6963-lifecycle.test.ts), forwarding to hana.ethereum.
    expect(detail).toBe(s.client.eip6963);
    expect(detail.provider).not.toBe(s.client.ethereum);
    expect(detail.provider.isHanaId).toBe(true);
    expect(await detail.provider.request({ method: 'eth_chainId' })).toBe('0xaa36a7');
    expect(detail.info.uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
    expect(detail.info.name).toBe('Journear Passport');
    expect(detail.info.icon).toBe(HANA_ID_ICON);
    expect(detail.info.icon.startsWith('data:image/svg+xml,')).toBe(true);
    expect(detail.info.rdns).toBe('test.hana.auth');
    expect(Object.isFrozen(detail) && Object.isFrozen(detail.info)).toBe(true);
    window.dispatchEvent(new Event('eip6963:requestProvider'));
    expect(announced).toHaveLength(2);
    expect(announced[1]!.detail).toBe(detail);
  });

  it('stops re-announcing after destroy, and does not announce without evm config', () => {
    s = setup({ config: { evm: EVM_CONFIG } });
    s.client.destroy();
    window.dispatchEvent(new Event('eip6963:requestProvider'));
    expect(announced).toHaveLength(1);
    announced = [];
    s = setup();
    expect(announced).toHaveLength(0);
    expect(s.client.eip6963).toBeNull();
  });

  it('rdns is the reverse of the authOrigin host', () => {
    expect(rdnsFor(ORIGINS.authOrigin)).toBe('test.hana.auth');
    expect(rdnsFor('https://hana-id-auth-sandbox-dev.tingtc.workers.dev')).toBe('dev.workers.tingtc.hana-id-auth-sandbox-dev');
  });
});

describe('chains', () => {
  it('eth_chainId is the default chain; wallet_switchEthereumChain moves among evm.chains and emits chainChanged', async () => {
    await loggedIn();
    const p = s.client.ethereum;
    expect(await p.request({ method: 'eth_chainId' })).toBe('0xaa36a7');
    const changed: string[] = [];
    p.on('chainChanged', (c) => changed.push(c));
    await expect(p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x14a34' }] })).resolves.toBeNull();
    expect(await p.request({ method: 'eth_chainId' })).toBe('0x14a34');
    await p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x14a34' }] });
    expect(changed).toEqual(['0x14a34']);
  });

  it('an unknown chain gives 4902, and the chain stays', async () => {
    await loggedIn();
    const p = s.client.ethereum;
    // Holesky: a test network (so a test app may use it), but not in evm.chains.
    const e = await refused(p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x4268' }] }), 4902);
    expect(e.data).toEqual({ chainId: '0x4268' });
    expect(await p.request({ method: 'eth_chainId' })).toBe('0xaa36a7');
    await refused(p.request({ method: 'wallet_addEthereumChain', params: [{ chainId: '0x4268' }] }), 4902);
    await expect(p.request({ method: 'wallet_addEthereumChain', params: [{ chainId: '0xaa36a7' }] })).resolves.toBeNull();
    await refused(p.request({ method: 'wallet_switchEthereumChain', params: [{}] }), -32602);
  });

  it('a test app (pk_test_) refuses mainnet chains: switching, adding and sending give 4100 mainnet_not_allowed (D39)', async () => {
    const rpc = rpcFetch(CHAIN);
    s = setup({ config: { evm: { chains: [{ id: 1, rpcUrl: 'https://mainnet.rpc.test' }, ...EVM_CONFIG.chains], defaultChainId: 1 } }, fetch: rpc });
    await s.vault.connect(LOGGED_IN);
    const p = s.client.ethereum;
    for (const method of ['wallet_switchEthereumChain', 'wallet_addEthereumChain']) {
      const e = await refused(p.request({ method, params: [{ chainId: '0x1' }] }), 4100);
      expect(e.message).toMatch(/test networks/u);
      expect(e.data).toEqual({ reason: 'mainnet_not_allowed', chainId: '0x1' });
    }
    // A chain nobody listed counts as a mainnet too, configured or not (Sonic 146 included: not a demo chain).
    expect((await refused(p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0xa' }] }), 4100)).data).toMatchObject({ reason: 'mainnet_not_allowed' });
    expect((await refused(p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x92' }] }), 4100)).data).toMatchObject({ reason: 'mainnet_not_allowed' });
    // The default chain is mainnet here: sending and signing are refused before anything is filled or asked.
    const calls = rpc.calls.length;
    for (const method of ['eth_sendTransaction', 'eth_signTransaction']) {
      const e = await refused(p.request({ method, params: [{ from: EVM, to: TO, value: '0x1' }] }), 4100);
      expect(e.data).toEqual({ reason: 'mainnet_not_allowed', chainId: '0x1' });
    }
    expect(rpc.calls.length).toBe(calls);
    expect(s.vault.requests.filter((r) => r.method === 'eth_signTransaction')).toHaveLength(0);
    // A test network still works.
    await expect(p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0xaa36a7' }] })).resolves.toBeNull();
  });

  it('a test app (pk_test_) may switch to and add Sonic testnet (14601), and is refused Sonic (146) before anything is filled or asked', async () => {
    const rpc = rpcFetch(CHAIN);
    const chains = [{ id: 14601, rpcUrl: 'https://sonic-testnet.rpc.test' }, { id: 146, rpcUrl: 'https://sonic.rpc.test' }, ...EVM_CONFIG.chains];
    s = setup({ config: { evm: { chains, defaultChainId: SEPOLIA } }, fetch: rpc });
    await s.vault.connect(LOGGED_IN);
    const p = s.client.ethereum;
    await expect(p.request({ method: 'wallet_addEthereumChain', params: [{ chainId: '0x3909' }] })).resolves.toBeNull();
    await expect(p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x3909' }] })).resolves.toBeNull();
    expect(await p.request({ method: 'eth_chainId' })).toBe('0x3909');
    for (const method of ['wallet_switchEthereumChain', 'wallet_addEthereumChain']) {
      const e = await refused(p.request({ method, params: [{ chainId: '0x92' }] }), 4100);
      expect(e.data).toEqual({ reason: 'mainnet_not_allowed', chainId: '0x92' });
    }
    expect(await p.request({ method: 'eth_chainId' })).toBe('0x3909');
    s.client.destroy();

    const mainnetRpc = rpcFetch(CHAIN);
    s = setup({ config: { evm: { chains, defaultChainId: 146 } }, fetch: mainnetRpc });
    await s.vault.connect(LOGGED_IN);
    const calls = mainnetRpc.calls.length;
    for (const method of ['eth_sendTransaction', 'eth_signTransaction']) {
      const e = await refused(s.client.ethereum.request({ method, params: [{ from: EVM, to: TO, value: '0x1' }] }), 4100);
      expect(e.data).toEqual({ reason: 'mainnet_not_allowed', chainId: '0x92' });
    }
    expect(mainnetRpc.calls.length).toBe(calls);
    expect(s.vault.requests.filter((r) => r.method === 'eth_signTransaction')).toHaveLength(0);
  });

  it('a test app uses Base only while its vault says the mainnet demo is on (D428): exactly the chains it names', async () => {
    const rpc = rpcFetch(CHAIN);
    s = setup({ config: { evm: { chains: [{ id: 8453, rpcUrl: 'https://base.rpc.test' }, { id: 10, rpcUrl: 'https://op.rpc.test' }, ...EVM_CONFIG.chains], defaultChainId: SEPOLIA } }, fetch: rpc });
    await s.vault.connect(LOGGED_IN);
    const p = s.client.ethereum;
    const switchTo = (chainId: string) => p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId }] });
    // Before the vault says anything: refused, as D39 says.
    expect((await refused(switchTo('0x2105'), 4100)).data).toMatchObject({ reason: 'mainnet_not_allowed' });
    expect(s.client.mainnetDemo).toBeNull();
    const seen: unknown[] = [];
    s.client.on('mainnetDemoChanged', (d) => seen.push(d));
    const state = { evmChains: [8453], stellarNetworkPassphrase: 'Public Global Stellar Network ; September 2015', txCapUsdMicros: '9990000', pricesReviewedAt: '2026-12-14', pricesValidUntilMs: Date.UTC(2027, 0, 28) };
    s.vault.emit('mainnetDemo', state);
    await vi.waitFor(() => expect(s.client.mainnetDemo).not.toBeNull());
    expect(s.client.mainnetDemo).toEqual({ ...state, txCapUsd: '9.99', prices: null });
    expect(seen).toEqual([{ ...state, txCapUsd: '9.99', prices: null }]);
    await expect(switchTo('0x2105')).resolves.toBeNull();
    expect(await p.request({ method: 'eth_chainId' })).toBe('0x2105');
    // Another mainnet stays refused, configured or not.
    expect((await refused(switchTo('0xa'), 4100)).data).toMatchObject({ reason: 'mainnet_not_allowed' });
    // A vault naming a chain outside the demo's list is dropped (the event doesn't validate).
    s.vault.emit('mainnetDemo', { ...state, evmChains: [8453, 10] });
    await new Promise((r) => setTimeout(r, 20));
    expect(s.client.mainnetDemo?.evmChains).toEqual([8453]);
    // Off again: refused again.
    await switchTo('0xaa36a7');
    s.vault.emit('mainnetDemo', null);
    await vi.waitFor(() => expect(s.client.mainnetDemo).toBeNull());
    expect((await refused(switchTo('0x2105'), 4100)).data).toMatchObject({ reason: 'mainnet_not_allowed' });
    expect(seen.at(-1)).toBeNull();
  });

  it('lets Arbitrum (42161) through its early check only while the vault’s event names it; refused when the demo is off', async () => {
    const rpc = rpcFetch(CHAIN);
    s = setup({ config: { evm: { chains: [{ id: 8453, rpcUrl: 'https://base.rpc.test' }, { id: 42161, rpcUrl: 'https://arb.rpc.test' }, ...EVM_CONFIG.chains], defaultChainId: SEPOLIA } }, fetch: rpc });
    await s.vault.connect(LOGGED_IN);
    const p = s.client.ethereum;
    const switchTo = (chainId: string) => p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId }] });
    const state = { evmChains: [8453], stellarNetworkPassphrase: 'Public Global Stellar Network ; September 2015', txCapUsdMicros: '9990000', pricesReviewedAt: '2026-12-14', pricesValidUntilMs: Date.UTC(2027, 0, 28) };
    // The demo off (no event yet): refused.
    expect((await refused(switchTo('0xa4b1'), 4100)).data).toMatchObject({ reason: 'mainnet_not_allowed' });
    // On, naming Base alone (what a vault tells an SDK older than Arbitrum's): Base passes, Arbitrum doesn't.
    s.vault.emit('mainnetDemo', state);
    await vi.waitFor(() => expect(s.client.mainnetDemo?.evmChains).toEqual([8453]));
    await expect(switchTo('0x2105')).resolves.toBeNull();
    expect((await refused(switchTo('0xa4b1'), 4100)).data).toMatchObject({ reason: 'mainnet_not_allowed' });
    // Naming both: Arbitrum passes too.
    s.vault.emit('mainnetDemo', { ...state, evmChains: [8453, 42161] });
    await vi.waitFor(() => expect(s.client.mainnetDemo?.evmChains).toEqual([8453, 42161]));
    await expect(switchTo('0xa4b1')).resolves.toBeNull();
    expect(await p.request({ method: 'eth_chainId' })).toBe('0xa4b1');
    // Off again: Arbitrum refused again.
    await switchTo('0xaa36a7');
    s.vault.emit('mainnetDemo', null);
    await vi.waitFor(() => expect(s.client.mainnetDemo).toBeNull());
    expect((await refused(switchTo('0xa4b1'), 4100)).data).toMatchObject({ reason: 'mainnet_not_allowed' });
  });

  it('carries the prices the vault values with, and whether the state is known yet', async () => {
    const book = { atMs: 1_800_000_000_000, assets: { ETH: { usdMicros: '2251798500', source: 'live' }, XLM: { usdMicros: '155400', source: 'live' }, USDC: { usdMicros: '1050000', source: 'fixed' }, EURC: { usdMicros: '1165500', source: 'live' } } };
    const state = { evmChains: [8453], stellarNetworkPassphrase: 'Public Global Stellar Network ; September 2015', txCapUsdMicros: '9990000', pricesReviewedAt: '2026-12-14', pricesValidUntilMs: Date.UTC(2027, 0, 28) };
    s = setup({ config: { evm: EVM_CONFIG } });
    expect(s.client.mainnetDemoKnown).toBe(false);
    await s.vault.connect(LOGGED_IN);
    expect(s.client.mainnetDemoKnown).toBe(true);
    // Prices first (the vault's order): nothing is announced until the demo is on, then one change carries both.
    const seen: unknown[] = [];
    s.client.on('mainnetDemoChanged', (d) => seen.push(d));
    s.vault.emit('mainnetDemoPrices', book);
    s.vault.emit('mainnetDemo', state);
    await vi.waitFor(() => expect(s.client.mainnetDemo).not.toBeNull());
    expect(seen).toHaveLength(1);
    expect(s.client.mainnetDemo?.prices).toEqual({
      source: 'fixed',
      atMs: 1_800_000_000_000,
      assets: {
        ETH: { usd: '2251.7985', usdMicros: '2251798500', source: 'live' },
        XLM: { usd: '0.1554', usdMicros: '155400', source: 'live' },
        USDC: { usd: '1.05', usdMicros: '1050000', source: 'fixed' },
        EURC: { usd: '1.1655', usdMicros: '1165500', source: 'live' },
      },
    });
    // New prices: one change, the same state otherwise.
    const allLive = { ...book, assets: { ...book.assets, USDC: { usdMicros: '1048950', source: 'live' } } };
    s.vault.emit('mainnetDemoPrices', allLive);
    await vi.waitFor(() => expect(seen).toHaveLength(2));
    expect(s.client.mainnetDemo?.prices?.source).toBe('live');
    expect(s.client.mainnetDemo?.txCapUsd).toBe('9.99');
    // A vault's book outside the band is dropped: the last good one stays.
    s.vault.emit('mainnetDemoPrices', { atMs: book.atMs, assets: { ...book.assets, ETH: { usdMicros: '99000000000', source: 'live' } } });
    await new Promise((r) => setTimeout(r, 20));
    expect(seen).toHaveLength(2);
    // The whole book (a vault telling an SDK from 0.10.0): SOL, SUI, S and USDT too, in the book's order.
    s.vault.emit('mainnetDemoPrices', { atMs: book.atMs, assets: { ...allLive.assets, SOL: { usdMicros: '56112000', source: 'live' }, SUI: { usdMicros: '1617000', source: 'live' }, S: { usdMicros: '25935', source: 'live' }, USDT: { usdMicros: '1049790', source: 'live' } } });
    await vi.waitFor(() => expect(seen).toHaveLength(3));
    expect(Object.keys(s.client.mainnetDemo?.prices?.assets ?? {})).toEqual(['ETH', 'XLM', 'USDC', 'EURC', 'SOL', 'SUI', 'S', 'USDT']);
    expect(s.client.mainnetDemo?.prices?.assets.SOL).toEqual({ usd: '56.112', usdMicros: '56112000', source: 'live' });
    expect(s.client.mainnetDemo?.prices?.assets.SUI).toEqual({ usd: '1.617', usdMicros: '1617000', source: 'live' });
    expect(s.client.mainnetDemo?.prices?.assets.S).toEqual({ usd: '0.025935', usdMicros: '25935', source: 'live' });
    expect(s.client.mainnetDemo?.prices?.assets.USDT).toEqual({ usd: '1.04979', usdMicros: '1049790', source: 'live' });
    expect(s.client.mainnetDemo?.prices?.source).toBe('live');
    // `live` only when all eight are: SUI on the fixed table makes it `fixed`.
    s.vault.emit('mainnetDemoPrices', { atMs: book.atMs, assets: { ...allLive.assets, SOL: { usdMicros: '56112000', source: 'live' }, SUI: { usdMicros: '3000000', source: 'fixed' }, S: { usdMicros: '25935', source: 'live' }, USDT: { usdMicros: '1049790', source: 'live' } } });
    await vi.waitFor(() => expect(seen).toHaveLength(4));
    expect(s.client.mainnetDemo?.prices?.source).toBe('fixed');
    // A book of seven, a six-asset book (an SDK side that never shipped), or a SOL or S price outside its band, is
    // dropped whole: the last good one stays.
    s.vault.emit('mainnetDemoPrices', { atMs: book.atMs, assets: { ...allLive.assets, SOL: { usdMicros: '56112000', source: 'live' }, SUI: { usdMicros: '1617000', source: 'live' }, S: { usdMicros: '25935', source: 'live' } } });
    s.vault.emit('mainnetDemoPrices', { atMs: book.atMs, assets: { ...allLive.assets, SOL: { usdMicros: '56112000', source: 'live' }, SUI: { usdMicros: '1617000', source: 'live' } } });
    s.vault.emit('mainnetDemoPrices', { atMs: book.atMs, assets: { ...allLive.assets, SOL: { usdMicros: '400000000', source: 'live' }, SUI: { usdMicros: '1617000', source: 'live' }, S: { usdMicros: '25935', source: 'live' }, USDT: { usdMicros: '1049790', source: 'live' } } });
    s.vault.emit('mainnetDemoPrices', { atMs: book.atMs, assets: { ...allLive.assets, SOL: { usdMicros: '56112000', source: 'live' }, SUI: { usdMicros: '1617000', source: 'live' }, S: { usdMicros: '150001', source: 'live' }, USDT: { usdMicros: '1049790', source: 'live' } } });
    await new Promise((r) => setTimeout(r, 20));
    expect(seen).toHaveLength(4);
    expect(s.client.mainnetDemo?.prices?.assets.SUI?.source).toBe('fixed');
    // The four-asset view again (a vault that predates the whole book): SOL and SUI are absent, not stale.
    s.vault.emit('mainnetDemoPrices', allLive);
    await vi.waitFor(() => expect(seen).toHaveLength(5));
    expect(Object.keys(s.client.mainnetDemo?.prices?.assets ?? {})).toEqual(['ETH', 'XLM', 'USDC', 'EURC']);
    // Off clears the prices; on again without any starts from null.
    s.vault.emit('mainnetDemo', null);
    await vi.waitFor(() => expect(s.client.mainnetDemo).toBeNull());
    s.vault.emit('mainnetDemo', state);
    await vi.waitFor(() => expect(s.client.mainnetDemo).not.toBeNull());
    expect(s.client.mainnetDemo?.prices).toBeNull();
  });

  it('ignores the prices event on a live app', async () => {
    s = setup({ config: { publishableKey: 'pk_live_1111111111111111111111', evm: EVM_CONFIG } });
    await s.vault.connect(LOGGED_IN);
    s.vault.emit('mainnetDemoPrices', { atMs: null, assets: { ETH: { usdMicros: '8000000000', source: 'fixed' }, XLM: { usdMicros: '1000000', source: 'fixed' }, USDC: { usdMicros: '1050000', source: 'fixed' }, EURC: { usdMicros: '1350000', source: 'fixed' } } });
    await new Promise((r) => setTimeout(r, 20));
    expect(s.client.mainnetDemo).toBeNull();
  });

  it('a live app (pk_live_) may switch to mainnet chains', async () => {
    s = setup({ config: { publishableKey: 'pk_live_1111111111111111111111', evm: { chains: [{ id: 1, rpcUrl: 'https://mainnet.rpc.test' }, ...EVM_CONFIG.chains], defaultChainId: SEPOLIA } } });
    await s.vault.connect(LOGGED_IN);
    await expect(s.client.ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x1' }] })).resolves.toBeNull();
    expect(await s.client.ethereum.request({ method: 'eth_chainId' })).toBe('0x1');
  });

  it('without evm config, chain methods give 4902', async () => {
    s = setup();
    await s.vault.connect(LOGGED_IN);
    await refused(s.client.ethereum.request({ method: 'eth_chainId' }), 4902);
    await refused(s.client.ethereum.request({ method: 'eth_blockNumber' }), 4902);
    expect(s.client.ethereum.chainIds).toEqual([]);
  });

  it('chainIds lists evm.chains in config order, as a copy', async () => {
    await loggedIn();
    const ids = s.client.ethereum.chainIds;
    expect(ids).toEqual([SEPOLIA, BASE_SEPOLIA]);
    ids.push(1);
    expect(s.client.ethereum.chainIds).toEqual([SEPOLIA, BASE_SEPOLIA]);
  });

  it('createHana validates evm config', () => {
    expect(() => setup({ config: { evm: { chains: [], defaultChainId: 1 } } })).toThrow(TypeError);
    expect(() => setup({ config: { evm: { chains: [{ id: 1, rpcUrl: 'https://a.test' }], defaultChainId: 2 } } })).toThrow(/defaultChainId/u);
    expect(() => setup({ config: { evm: { chains: [{ id: 1, rpcUrl: 'ftp://a.test' }], defaultChainId: 1 } } })).toThrow(/http/u);
    expect(() => setup({ config: { evm: { chains: [{ id: 1, rpcUrl: 'https://a.test' }, { id: 1, rpcUrl: 'https://b.test' }], defaultChainId: 1 } } })).toThrow(/twice/u);
    expect(() => setup({ config: { evm: { chains: [{ id: 0, rpcUrl: 'https://a.test' }], defaultChainId: 0 } } })).toThrow(/positive/u);
  });
});

describe('accounts', () => {
  it('eth_accounts asks the vault; eth_requestAccounts returns [address] at once when logged in', async () => {
    await loggedIn();
    s.vault.handle('eth_accounts', () => ({ result: [EVM] }));
    await expect(s.client.ethereum.request({ method: 'eth_accounts' })).resolves.toEqual([EVM]);
    await expect(s.client.ethereum.request({ method: 'eth_requestAccounts' })).resolves.toEqual([EVM]);
    expect(s.open).not.toHaveBeenCalled();
  });

  it('eth_requestAccounts while logged out opens the login popup synchronously and resolves after login', async () => {
    s = setup({ config: { evm: EVM_CONFIG } });
    await s.vault.connect(LOGGED_OUT);
    s.vault.handle('hana_login', () => 'manual');
    const p = s.client.ethereum.request({ method: 'eth_requestAccounts' });
    expect(s.open).toHaveBeenCalledTimes(1);
    await flush();
    s.vault.emit('loginProgress', { stage: 'popup_connected' });
    s.vault.reply(s.vault.last('hana_login').id, { addresses: { stellar: STELLAR, evm: EVM }, expiresAtMs: 1_900_000_000_000, persistence: 'session' });
    await expect(p).resolves.toEqual([EVM]);
  });

  it('eth_requestAccounts after a blocked popup goes through the launcher (hana_login {popupBlocked: true})', async () => {
    s = setup({ config: { evm: EVM_CONFIG }, popup: 'blocked' });
    await s.vault.connect(LOGGED_OUT);
    s.vault.handle('hana_login', () => ({ result: { addresses: { stellar: STELLAR, evm: EVM }, expiresAtMs: 1_900_000_000_000, persistence: 'session' } }));
    await expect(s.client.ethereum.request({ method: 'eth_requestAccounts' })).resolves.toEqual([EVM]);
    expect(s.vault.last('hana_login').params).toEqual({ popupBlocked: true });
  });

  it('a sign-in that does not complete is 4001 with the Hana code in data', async () => {
    vi.useFakeTimers();
    s = setup({ config: { evm: EVM_CONFIG } });
    await s.vault.connect(LOGGED_OUT);
    s.vault.handle('hana_login', () => 'manual');
    s.vault.handle('hana_cancelLogin', () => ({ result: null }));
    const p = s.client.ethereum.request({ method: 'eth_requestAccounts' });
    p.catch(() => {});
    await flush();
    s.popups[0]!.closed = true;
    await vi.advanceTimersByTimeAsync(100);
    const e = await refused(p, 4001);
    expect(e.data).toEqual({ code: 'coop_blocks_popup' });
  });

  it('emits connect when the vault is ready, accountsChanged on login and logout, and disconnect when the vault dies', async () => {
    s = setup({ config: { evm: EVM_CONFIG } });
    const events: unknown[] = [];
    const p = s.client.ethereum;
    p.on('connect', (c) => events.push(['connect', c]));
    p.on('accountsChanged', (a) => events.push(['accounts', a]));
    p.on('disconnect', (e) => events.push(['disconnect', e.code]));
    await s.vault.connect(LOGGED_IN);
    s.vault.handle('hana_logout', () => ({ result: null }));
    await s.client.logout();
    s.vault.emit('accountsChanged', { addresses: { stellar: STELLAR, evm: EVM } });
    await flush();
    s.vault.load(); // the vault document was replaced
    await flush();
    expect(events).toEqual([['accounts', [EVM]], ['connect', { chainId: '0xaa36a7' }], ['accounts', []], ['accounts', [EVM]], ['accounts', []], ['disconnect', 4900]]);
  });

  it('supports removeListener and once (EventEmitter-compatible)', async () => {
    s = setup({ config: { evm: EVM_CONFIG } });
    const p = s.client.ethereum;
    const a = vi.fn();
    const b = vi.fn();
    p.on('chainChanged', a);
    p.once('chainChanged', b);
    p.removeListener('chainChanged', a);
    await s.vault.connect(LOGGED_IN);
    await p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x14a34' }] });
    await p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0xaa36a7' }] });
    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledTimes(1);
  });
});

describe('signing', () => {
  it('eth_sendTransaction fills from the RPC, sends eth_signTransaction with 0x hex strings, and broadcasts', async () => {
    const rpc = await loggedIn();
    s.vault.handle('eth_signTransaction', () => ({ result: RAW }));
    const hash = await s.client.ethereum.request({ method: 'eth_sendTransaction', params: [{ from: EVM, to: TO, value: '0x1', data: '0x' }] });
    expect(hash).toBe(HASH);
    const req = s.vault.last('eth_signTransaction');
    const tx = (req.raw.params as { tx: Record<string, unknown> }).tx;
    expect(tx).toEqual({ type: '0x2', from: EVM, chainId: '0xaa36a7', nonce: '0x3', gas: '0x5208', to: TO, value: '0x1', data: '0x', maxFeePerGas: '0xd09dc300', maxPriorityFeePerGas: '0x59682f00' });
    for (const v of Object.values(tx)) expect(typeof v).toBe('string');
    for (const k of ['chainId', 'nonce', 'gas', 'value', 'data', 'maxFeePerGas', 'maxPriorityFeePerGas']) expect(tx[k]).toMatch(/^0x[0-9a-f]*$/u);
    expect(rpc.calls.map((c) => c.method)).toContain('eth_sendRawTransaction');
    expect(rpc.calls.find((c) => c.method === 'eth_sendRawTransaction')?.params).toEqual([RAW]);
    expect(s.fetch.mock.calls.every(([url]) => url === 'https://sepolia.rpc.test')).toBe(true);
  });

  it('broadcasts on the switched chain, with its chainId in the tx', async () => {
    await loggedIn();
    s.vault.handle('eth_signTransaction', () => ({ result: RAW }));
    await s.client.ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x14a34' }] });
    await s.client.ethereum.request({ method: 'eth_sendTransaction', params: [{ to: TO }] });
    expect((s.vault.last('eth_signTransaction').params as { tx: { chainId: string } }).tx.chainId).toBe('0x14a34');
    expect(s.fetch.mock.calls.every(([url]) => url === 'https://base-sepolia.rpc.test')).toBe(true);
  });

  it('a chain switch during the approval still broadcasts on the chain the transaction was filled and signed for', async () => {
    await loggedIn();
    s.vault.handle('eth_signTransaction', () => 'manual');
    const p = s.client.ethereum.request({ method: 'eth_sendTransaction', params: [{ to: TO }] });
    await flush();
    const req = s.vault.last('eth_signTransaction');
    expect((req.params as { tx: { chainId: string } }).tx.chainId).toBe('0xaa36a7');
    await s.client.ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x14a34' }] });
    s.vault.reply(req.id, RAW);
    await expect(p).resolves.toBe(HASH);
    const broadcasts = s.fetch.mock.calls.filter(([, init]) => (JSON.parse(String((init as RequestInit).body)) as { method: string }).method === 'eth_sendRawTransaction');
    expect(broadcasts.map(([url]) => url)).toEqual(['https://sepolia.rpc.test']);
  });

  it('a chain switch while the transaction is still being filled refuses it before the approval', async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const rpc = rpcFetch(CHAIN);
    // The nonce lookup is held until the switch has happened.
    const fetch = async (url: string, init: RequestInit) => {
      if ((JSON.parse(String(init.body)) as { method: string }).method === 'eth_getTransactionCount') await held;
      return rpc(url, init);
    };
    s = setup({ config: { evm: EVM_CONFIG }, fetch });
    await s.vault.connect(LOGGED_IN);
    const p = s.client.ethereum.request({ method: 'eth_sendTransaction', params: [{ to: TO }] });
    await flush();
    await s.client.ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x14a34' }] });
    release();
    await refused(p, -32602);
    expect(s.vault.seen('eth_signTransaction')).toEqual([]);
  });

  it('back-to-back eth_sendTransaction calls on one chain run one at a time and get consecutive nonces', async () => {
    let broadcast = 0;
    const rpc = await loggedIn({
      ...CHAIN,
      // The node's 'pending' count includes every transaction broadcast so far.
      eth_getTransactionCount: () => `0x${(3 + broadcast).toString(16)}`,
      eth_sendRawTransaction: () => {
        broadcast += 1;
        return HASH;
      },
    });
    s.vault.handle('eth_signTransaction', () => 'manual');
    const approve = s.client.ethereum.request({ method: 'eth_sendTransaction', params: [{ to: TO, data: '0x095ea7b3' }] });
    const swap = s.client.ethereum.request({ method: 'eth_sendTransaction', params: [{ to: TO, data: '0x38ed1739' }] });
    await flush();
    // The second is not filled until the first has been broadcast.
    expect(s.vault.seen('eth_signTransaction')).toHaveLength(1);
    expect(rpc.calls.filter((c) => c.method === 'eth_getTransactionCount')).toHaveLength(1);
    s.vault.reply(s.vault.last('eth_signTransaction').id, RAW);
    await expect(approve).resolves.toBe(HASH);
    await flush();
    const signs = s.vault.seen('eth_signTransaction');
    expect(signs).toHaveLength(2);
    s.vault.reply(signs[1]!.id, RAW);
    await expect(swap).resolves.toBe(HASH);
    const txs = signs.map((r) => (r.params as { tx: { nonce: string; data: string } }).tx);
    expect(txs.map((t) => [t.data, t.nonce])).toEqual([
      ['0x095ea7b3', '0x3'],
      ['0x38ed1739', '0x4'],
    ]);
    expect(broadcast).toBe(2);
  });

  it('a lagging RPC node (pending count not yet counting the last broadcast) still gets the next nonce', async () => {
    let broadcast = 0;
    await loggedIn({
      ...CHAIN,
      // Every 'pending' count comes from a node that never saw this page's broadcasts.
      eth_getTransactionCount: '0x3',
      eth_sendRawTransaction: () => {
        broadcast += 1;
        return HASH;
      },
    });
    s.vault.handle('eth_signTransaction', () => ({ result: RAW }));
    for (let i = 0; i < 3; i++) await s.client.ethereum.request({ method: 'eth_sendTransaction', params: [{ to: TO }] });
    // A dapp's own nonce is left alone; eth_signTransaction (no broadcast here) moves nothing.
    await s.client.ethereum.request({ method: 'eth_sendTransaction', params: [{ to: TO, nonce: '0x1' }] });
    await s.client.ethereum.request({ method: 'eth_signTransaction', params: [{ to: TO }] });
    const nonces = s.vault.seen('eth_signTransaction').map((r) => (r.params as { tx: { nonce: string } }).tx.nonce);
    expect(nonces).toEqual(['0x3', '0x4', '0x5', '0x1', '0x6']);
    expect(broadcast).toBe(4);
    // The floor is per chain: another chain's count is used as the RPC gives it.
    await s.client.ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x14a34' }] });
    await s.client.ethereum.request({ method: 'eth_sendTransaction', params: [{ to: TO }] });
    expect((s.vault.last('eth_signTransaction').params as { tx: { nonce: string } }).tx.nonce).toBe('0x3');
  });

  it('a failed broadcast does not move the nonce floor', async () => {
    let fail = true;
    await loggedIn({
      ...CHAIN,
      eth_sendRawTransaction: () => {
        if (fail) throw Object.assign(new Error('nonce too low'), { code: -32000 });
        return HASH;
      },
    });
    s.vault.handle('eth_signTransaction', () => ({ result: RAW }));
    await expect(s.client.ethereum.request({ method: 'eth_sendTransaction', params: [{ to: TO }] })).rejects.toBeDefined();
    fail = false;
    await s.client.ethereum.request({ method: 'eth_sendTransaction', params: [{ to: TO }] });
    expect(s.vault.seen('eth_signTransaction').map((r) => (r.params as { tx: { nonce: string } }).tx.nonce)).toEqual(['0x3', '0x3']);
  });

  it('a rejected or failed send does not block the next one in the queue', async () => {
    const rpc = await loggedIn();
    s.vault.handle('eth_signTransaction', () => 'manual');
    const first = s.client.ethereum.request({ method: 'eth_sendTransaction', params: [{ to: TO }] });
    first.catch(() => {});
    const second = s.client.ethereum.request({ method: 'eth_sendTransaction', params: [{ to: TO }] });
    await flush();
    s.vault.replyError(s.vault.last('eth_signTransaction').id, 4001, 'User rejected');
    await refused(first, 4001);
    await flush();
    const signs = s.vault.seen('eth_signTransaction');
    expect(signs).toHaveLength(2);
    s.vault.reply(signs[1]!.id, RAW);
    await expect(second).resolves.toBe(HASH);
    expect(rpc.calls.filter((c) => c.method === 'eth_sendRawTransaction')).toHaveLength(1);
  });

  it('sends on different chains do not wait for each other', async () => {
    await loggedIn();
    s.vault.handle('eth_signTransaction', () => 'manual');
    const onSepolia = s.client.ethereum.request({ method: 'eth_sendTransaction', params: [{ to: TO }] });
    await flush();
    await s.client.ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x14a34' }] });
    const onBase = s.client.ethereum.request({ method: 'eth_sendTransaction', params: [{ to: TO }] });
    await flush();
    const signs = s.vault.seen('eth_signTransaction');
    expect(signs.map((r) => (r.params as { tx: { chainId: string } }).tx.chainId)).toEqual(['0xaa36a7', '0x14a34']);
    s.vault.reply(signs[1]!.id, RAW);
    await expect(onBase).resolves.toBe(HASH);
    s.vault.reply(signs[0]!.id, RAW);
    await expect(onSepolia).resolves.toBe(HASH);
  });

  it('a rejected approval is 4001 and nothing is broadcast', async () => {
    const rpc = await loggedIn();
    s.vault.handle('eth_signTransaction', () => ({ error: { code: 4001, message: 'User rejected' } }));
    await refused(s.client.ethereum.request({ method: 'eth_sendTransaction', params: [{ to: TO }] }), 4001);
    expect(rpc.calls.map((c) => c.method)).not.toContain('eth_sendRawTransaction');
  });

  it('D695: a signature refused because Hana signed the device out is 4900 with data.reason signed_out, as the vault said', async () => {
    const rpc = await loggedIn();
    s.vault.handle('eth_signTransaction', () => ({ error: { code: 4900, message: 'This session was revoked', data: { reason: 'signed_out' } } }));
    const e = await s.client.ethereum.request({ method: 'eth_sendTransaction', params: [{ to: TO }] }).then(
      () => null,
      (err: unknown) => err,
    );
    expect(e).toBeInstanceOf(ProviderRpcError);
    expect(e).toMatchObject({ code: 4900, data: { reason: 'signed_out' } });
    expect(rpc.calls.map((c) => c.method)).not.toContain('eth_sendRawTransaction');
  });

  it('eth_signTransaction fills and returns the raw signed tx without broadcasting', async () => {
    const rpc = await loggedIn();
    s.vault.handle('eth_signTransaction', () => ({ result: RAW }));
    await expect(s.client.ethereum.request({ method: 'eth_signTransaction', params: [{ to: TO, gas: '0x5208' }] })).resolves.toBe(RAW);
    expect(rpc.calls.map((c) => c.method)).not.toContain('eth_sendRawTransaction');
    expect(rpc.calls.map((c) => c.method)).not.toContain('eth_estimateGas');
  });

  it('refuses another from (4100), a logged-out signer (4100) and bad params (-32602) before any RPC call', async () => {
    const rpc = await loggedIn();
    await refused(s.client.ethereum.request({ method: 'eth_sendTransaction', params: [{ from: TO, to: TO }] }), 4100);
    await refused(s.client.ethereum.request({ method: 'eth_sendTransaction', params: [{ to: TO, foo: 1 }] }), -32602);
    await refused(s.client.ethereum.request({ method: 'eth_sendTransaction', params: [] }), -32602);
    expect(rpc.calls).toEqual([]);
    s.vault.emit('accountsChanged', { addresses: null });
    await flush();
    await refused(s.client.ethereum.request({ method: 'eth_sendTransaction', params: [{ to: TO }] }), 4100);
    await refused(s.client.ethereum.request({ method: 'personal_sign', params: ['0x68', EVM] }), 4100);
  });

  it('personal_sign: hex goes as is, text as its UTF-8 hex; the address must be the vault account', async () => {
    await loggedIn();
    s.vault.handle('personal_sign', () => ({ result: SIG }));
    await expect(s.client.ethereum.request({ method: 'personal_sign', params: ['0x68656c6c6f', EVM.toLowerCase()] })).resolves.toBe(SIG);
    expect(s.vault.last('personal_sign').params).toEqual(['0x68656c6c6f', EVM]);
    await s.client.ethereum.request({ method: 'personal_sign', params: ['hello', EVM] });
    expect(s.vault.last('personal_sign').params).toEqual(['0x68656c6c6f', EVM]);
    await refused(s.client.ethereum.request({ method: 'personal_sign', params: ['0x68', TO] }), 4100);
  });

  it('eth_signTypedData_v4 sends the JSON string (an object is stringified)', async () => {
    await loggedIn();
    s.vault.handle('eth_signTypedData_v4', () => ({ result: SIG }));
    const typed = { types: { EIP712Domain: [] }, primaryType: 'EIP712Domain', domain: {}, message: {} };
    await s.client.ethereum.request({ method: 'eth_signTypedData_v4', params: [EVM, JSON.stringify(typed)] });
    expect(s.vault.last('eth_signTypedData_v4').params).toEqual([EVM, JSON.stringify(typed)]);
    await s.client.ethereum.request({ method: 'eth_signTypedData_v4', params: [EVM, typed] });
    expect(s.vault.last('eth_signTypedData_v4').params).toEqual([EVM, JSON.stringify(typed)]);
    await refused(s.client.ethereum.request({ method: 'eth_signTypedData_v4', params: [EVM, 5] }), -32602);
  });

  it('eth_sign and other signing or wallet methods are 4200, and never reach the vault or the RPC', async () => {
    const rpc = await loggedIn();
    // wallet_requestPermissions and wallet_getPermissions too (D949): wagmi's connect asks for the first, takes 4200 as
    // "not supported" and goes on with eth_requestAccounts.
    for (const method of ['eth_sign', 'eth_signTypedData', 'eth_signTypedData_v3', 'wallet_showCallsStatus', 'eth_sendUserOperation', 'wallet_requestPermissions', 'wallet_getPermissions', 'eth_coinbase']) {
      await refused(s.client.ethereum.request({ method, params: [] }), 4200);
    }
    expect(s.vault.requests).toEqual([]);
    expect(rpc.calls).toEqual([]);
  });

  it('forwards read-only methods to the current chain RPC, passing RPC errors through', async () => {
    const rpc = await loggedIn();
    await expect(s.client.ethereum.request({ method: 'eth_blockNumber' })).resolves.toBe('0x10');
    expect(rpc.calls).toEqual([{ method: 'eth_blockNumber', params: [] }]);
    await refused(s.client.ethereum.request({ method: 'eth_getBalance', params: [EVM, 'latest'] }), -32601);
    await refused(s.client.ethereum.request(null as never), -32602);
  });

  it('eth_sendRawTransaction is not a read-only method, but is still passed to the current chain RPC as is (PART-6)', async () => {
    expect(READ_ONLY_METHODS.has('eth_sendRawTransaction')).toBe(false);
    const rpc = await loggedIn();
    await expect(s.client.ethereum.request({ method: 'eth_sendRawTransaction', params: ['0x02f8'] })).resolves.toBe(HASH);
    expect(rpc.calls).toEqual([{ method: 'eth_sendRawTransaction', params: ['0x02f8'] }]);
    // Nothing went to the vault: Hana signs nothing for it.
    expect(s.vault.requests.filter((r) => r.method === 'eth_signTransaction')).toEqual([]);
  });
});

describe('wallet_revokePermissions: a disconnect signs this app out (D949)', () => {
  const REVOKE = { method: 'wallet_revokePermissions', params: [{ eth_accounts: {} }] } as const;
  const LOGIN_RESULT = { addresses: { stellar: STELLAR, evm: EVM }, expiresAtMs: 1_900_000_000_000, persistence: 'session' as const };

  /** The vault's logout as the page sees it: `accountsChanged null` (when it had a session), then the reply. */
  function vaultLogsOut(manual = false): void {
    s.vault.handle('hana_logout', () => {
      if (manual) return 'manual';
      s.vault.emit('accountsChanged', { addresses: null });
      return { result: null };
    });
  }

  function finishLogout(): void {
    s.vault.emit('accountsChanged', { addresses: null });
    s.vault.reply(s.vault.last('hana_logout').id, null);
  }

  /** Every event the client and its provider gave, in order. */
  function record(): unknown[] {
    const events: unknown[] = [];
    for (const name of ['statusChanged', 'accountsChanged', 'disconnect', 'identityTokenChanged', 'supportIdChanged', 'sessionExpired'] as const) {
      s.client.on(name, (...args: unknown[]) => events.push(['hana', name, args[0] ?? null]));
    }
    for (const name of ['accountsChanged', 'disconnect', 'connect', 'chainChanged'] as const) {
      s.client.ethereum.on(name, (...args: unknown[]) => events.push(['ethereum', name, args[0] ?? null]));
    }
    return events;
  }

  it('[{eth_accounts: {}}] is hana.logout(): the same call, null back, no window, accountsChanged [] and no disconnect', async () => {
    await loggedIn();
    vaultLogsOut();
    const logout = vi.spyOn(s.client, 'logout');
    const events = record();
    // Through the EIP-6963 entry, as wagmi sends it.
    await expect(s.client.eip6963!.provider.request(REVOKE)).resolves.toBeNull();
    expect(logout).toHaveBeenCalledTimes(1);
    expect(logout).toHaveBeenCalledWith();
    expect(s.vault.seen('hana_logout')).toHaveLength(1);
    // Nothing of the request reaches the vault: hana_logout takes no params.
    expect(s.vault.last('hana_logout').params).toBeUndefined();
    expect(s.open).not.toHaveBeenCalled();
    expect(s.client.status).toBe('logged_out');
    expect(s.client.addresses).toBeNull();
    expect(events).toEqual([
      ['hana', 'accountsChanged', null],
      ['ethereum', 'accountsChanged', []],
      ['hana', 'statusChanged', 'logged_out'],
    ]);
  });

  it('gives exactly the events hana.logout() gives', async () => {
    const run = async (signOut: () => Promise<unknown>) => {
      await loggedIn();
      vaultLogsOut();
      const events = record();
      await signOut();
      await flush();
      const seen = s.vault.requests.map((r) => r.method);
      s.client.destroy();
      return { events, seen };
    };
    const byLogout = await run(() => s.client.logout());
    const byRevoke = await run(() => s.client.ethereum.request(REVOKE));
    expect(byRevoke).toEqual(byLogout);
  });

  it('the next connect is a real sign-in: eth_requestAccounts opens the sign-in window', async () => {
    await loggedIn();
    vaultLogsOut();
    expect(await s.client.ethereum.request({ method: 'eth_requestAccounts' })).toEqual([EVM]);
    expect(s.open).not.toHaveBeenCalled(); // signed in: answered at once
    await s.client.ethereum.request(REVOKE);
    s.vault.handle('hana_login', () => 'manual');
    const again = s.client.ethereum.request({ method: 'eth_requestAccounts' });
    expect(s.open).toHaveBeenCalledTimes(1);
    expect(String(s.open.mock.calls[0]![0])).toMatch(/^https:\/\/auth\.hana\.test\/login/u);
    await flush();
    s.vault.reply(s.vault.last('hana_login').id, LOGIN_RESULT);
    await expect(again).resolves.toEqual([EVM]);
  });

  it('validates the params strictly: anything malformed is -32602 and signs nothing out', async () => {
    await loggedIn();
    vaultLogsOut();
    const bad: unknown[] = [
      undefined,
      [],
      [{}],
      [null],
      ['eth_accounts'],
      [[{ eth_accounts: {} }]],
      [{ eth_accounts: true }],
      [{ eth_accounts: null }],
      [{ eth_accounts: [] }],
      [{ eth_accounts: {}, other: 'x' }],
      [{ '': {} }],
      [{ eth_accounts: {} }, { eth_accounts: {} }],
      { eth_accounts: {} },
      'eth_accounts',
    ];
    for (const params of bad) {
      await refused(s.client.ethereum.request({ method: 'wallet_revokePermissions', ...(params === undefined ? {} : { params: params as never }) }), -32602);
    }
    expect(s.vault.seen('hana_logout')).toEqual([]);
    expect(s.client.status).toBe('logged_in');
  });

  it("naming only other permissions revokes nothing (none is held): null, and the session stays", async () => {
    await loggedIn();
    vaultLogsOut();
    await expect(s.client.ethereum.request({ method: 'wallet_revokePermissions', params: [{ snap_dialog: {} }] })).resolves.toBeNull();
    await expect(s.client.ethereum.request({ method: 'wallet_revokePermissions', params: [{ endowment: {}, personal_sign: {} }] })).resolves.toBeNull();
    expect(s.vault.seen('hana_logout')).toEqual([]);
    expect(s.client.status).toBe('logged_in');
    // eth_accounts among others, with caveats (ignored): signed out.
    await expect(s.client.ethereum.request({ method: 'wallet_revokePermissions', params: [{ snap_dialog: {}, eth_accounts: { caveats: [] } }] })).resolves.toBeNull();
    expect(s.vault.seen('hana_logout')).toHaveLength(1);
    expect(s.client.status).toBe('logged_out');
  });

  it("already signed out: null, the same logout call (nothing changes in this tab; the vault's logout still clears the stored session and tells the app's other tabs, as logout() does), no event and no window", async () => {
    s = setup({ config: { evm: EVM_CONFIG }, fetch: rpcFetch(CHAIN) });
    await s.vault.connect(LOGGED_OUT);
    s.vault.handle('hana_logout', () => ({ result: null }));
    const events = record();
    await expect(s.client.ethereum.request(REVOKE)).resolves.toBeNull();
    expect(s.vault.seen('hana_logout')).toHaveLength(1);
    expect(events).toEqual([]);
    expect(s.open).not.toHaveBeenCalled();
  });

  it('two at once: one sign-out, both get its outcome; a later one signs out again', { retry: 0 }, async () => {
    await loggedIn();
    vaultLogsOut(true);
    const a = s.client.ethereum.request(REVOKE);
    const b = s.client.eip6963!.provider.request(REVOKE);
    await flush();
    expect(s.vault.seen('hana_logout')).toHaveLength(1);
    finishLogout();
    await expect(Promise.all([a, b])).resolves.toEqual([null, null]);
    vaultLogsOut();
    await s.client.ethereum.request(REVOKE);
    expect(s.vault.seen('hana_logout')).toHaveLength(2);
  });

  it('two at once share a failure too, as a ProviderRpcError each', async () => {
    await loggedIn();
    vaultLogsOut(true);
    const a = s.client.ethereum.request(REVOKE);
    const b = s.client.ethereum.request(REVOKE);
    await flush();
    s.vault.replyError(s.vault.last('hana_logout').id, 'api_unavailable');
    const [ea, eb] = await Promise.all([a.catch((e: unknown) => e), b.catch((e: unknown) => e)]);
    expect(ea).toBeInstanceOf(ProviderRpcError);
    expect(eb).toBeInstanceOf(ProviderRpcError);
    expect((ea as ProviderRpcError).code).toBe((eb as ProviderRpcError).code);
    expect(s.vault.seen('hana_logout')).toHaveLength(1);
  });

  it('account requests made while it signs out wait for it: no answer from the session being ended', async () => {
    await loggedIn();
    vaultLogsOut(true);
    s.vault.handle('eth_accounts', () => ({ result: s.client.addresses ? [EVM] : [] }));
    s.vault.handle('hana_login', () => 'manual');
    const revoke = s.client.ethereum.request(REVOKE);
    const accounts = s.client.ethereum.request({ method: 'eth_accounts' });
    const connect = s.client.ethereum.request({ method: 'eth_requestAccounts' });
    let connected: unknown = 'pending';
    void connect.then((v) => (connected = v), (e: unknown) => (connected = e));
    await flush();
    expect(s.vault.seen('eth_accounts')).toEqual([]);
    expect(connected).toBe('pending');
    expect(s.open).not.toHaveBeenCalled();
    finishLogout();
    await revoke;
    await expect(accounts).resolves.toEqual([]);
    await flush();
    // The connect then runs as any connect does when signed out: a new sign-in.
    expect(connected).toBe('pending');
    expect(s.vault.seen('hana_login')).toHaveLength(1);
    s.vault.reply(s.vault.last('hana_login').id, LOGIN_RESULT);
    await expect(connect).resolves.toEqual([EVM]);
  });

  it('while a sign-in window is open: the sign-in ends as on hana.logout() (4001 login_cancelled), and nothing else opens', async () => {
    s = setup({ config: { evm: EVM_CONFIG }, fetch: rpcFetch(CHAIN) });
    await s.vault.connect(LOGGED_OUT);
    s.vault.handle('hana_login', () => 'manual');
    const connect = s.client.ethereum.request({ method: 'eth_requestAccounts' });
    connect.catch(() => {});
    await flush();
    expect(s.open).toHaveBeenCalledTimes(1);
    const login = s.vault.last('hana_login');
    // The vault's logout ends its pending sign-in first (login_cancelled), then answers.
    s.vault.handle('hana_logout', () => {
      s.vault.replyError(login.id, 'login_cancelled', 'Logged out');
      return { result: null };
    });
    await expect(s.client.ethereum.request(REVOKE)).resolves.toBeNull();
    const e = await refused(connect, 4001);
    expect((e.data as { code?: unknown }).code).toBe('login_cancelled');
    expect(s.open).toHaveBeenCalledTimes(1);
    expect(s.client.status).toBe('logged_out');
  });

  it('while an approval waits: the request ends as a logout from another tab ends it (4900), and the session is gone', async () => {
    await loggedIn();
    s.vault.handle('personal_sign', () => 'manual');
    const sign = s.client.ethereum.request({ method: 'personal_sign', params: ['0x68', EVM] });
    sign.catch(() => {});
    await flush();
    const pending = s.vault.last('personal_sign');
    s.vault.handle('hana_logout', () => {
      s.vault.replyError(pending.id, 4900, 'The session ended');
      s.vault.emit('accountsChanged', { addresses: null });
      return { result: null };
    });
    await expect(s.client.ethereum.request(REVOKE)).resolves.toBeNull();
    await refused(sign, 4900);
    expect(s.client.status).toBe('logged_out');
  });

  it('turned off: 4900 and no logout, from hana.ethereum after destroy() and from the entry with no client', async () => {
    await loggedIn();
    const entry = s.client.eip6963!.provider;
    vaultLogsOut();
    s.client.destroy();
    await refused(s.client.ethereum.request(REVOKE), 4900);
    const e = await refused(entry.request(REVOKE), 4900);
    expect(e.message).toBe('Journear Passport is turned off on this page.');
    expect(s.vault.seen('hana_logout')).toEqual([]);
  });

  it('destroyed while it signs out: it and the account requests waiting on it reject with 4900', async () => {
    await loggedIn();
    vaultLogsOut(true);
    const revoke = s.client.ethereum.request(REVOKE);
    const accounts = s.client.ethereum.request({ method: 'eth_accounts' });
    const connect = s.client.ethereum.request({ method: 'eth_requestAccounts' });
    await flush();
    s.client.destroy();
    await refused(revoke, 4900);
    await refused(accounts, 4900);
    await refused(connect, 4900);
    expect(s.open).not.toHaveBeenCalled();
  });

  it('account requests wait for any sign-out in flight, not only a revoke: hana.logout() and the Stellar module\'s disconnect', async () => {
    for (const signOut of [() => s.client.logout(), () => new HanaIdModule(s.client).disconnect()]) {
      await loggedIn();
      vaultLogsOut(true);
      s.vault.handle('eth_accounts', () => ({ result: s.client.addresses ? [EVM] : [] }));
      s.vault.handle('hana_login', () => 'manual');
      const out = signOut();
      const accounts = s.client.ethereum.request({ method: 'eth_accounts' });
      const connect = s.client.ethereum.request({ method: 'eth_requestAccounts' });
      connect.catch(() => {});
      await flush();
      expect(s.vault.seen('eth_accounts')).toEqual([]);
      expect(s.open).not.toHaveBeenCalled();
      finishLogout();
      await out;
      await expect(accounts).resolves.toEqual([]);
      await flush();
      // The connect then signs in afresh, rather than answering with the ended session's account.
      expect(s.vault.seen('hana_login')).toHaveLength(1);
      s.client.destroy();
    }
  });

  it(`the wait is bounded: a sign-out that never answers holds account requests ${SIGN_OUT_WAIT_MS} ms, then they answer as usual`, async () => {
    vi.useFakeTimers();
    await loggedIn();
    vaultLogsOut(true); // never answered
    s.vault.handle('eth_accounts', () => ({ result: [EVM] }));
    const revoke = s.client.ethereum.request(REVOKE);
    revoke.catch(() => {});
    let accounts: unknown = 'pending';
    let connected: unknown = 'pending';
    void s.client.ethereum.request({ method: 'eth_accounts' }).then((v) => (accounts = v));
    void s.client.ethereum.request({ method: 'eth_requestAccounts' }).then((v) => (connected = v));
    await vi.advanceTimersByTimeAsync(SIGN_OUT_WAIT_MS - 1);
    expect(accounts).toBe('pending');
    expect(connected).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    await flush();
    // The session hasn't ended: they answer from it, as they would without a sign-out.
    expect(accounts).toEqual([EVM]);
    expect(connected).toEqual([EVM]);
    expect(s.open).not.toHaveBeenCalled();
    // The sign-out itself is still waiting, and still ends the session when the vault answers.
    finishLogout();
    await expect(revoke).resolves.toBeNull();
    expect(s.client.status).toBe('logged_out');
  });

  it('a host without logout (an older embedding of the provider) answers 4200 and signs nothing out', async () => {
    const request = vi.fn(() => Promise.resolve(null));
    const p = new HanaEthereumProvider({ evmAddress: () => EVM, login: () => Promise.reject(new Error('no')), request: request as never, fetch: rpcFetch(CHAIN) }, EVM_CONFIG);
    await refused(p.request(REVOKE), 4200);
    expect(request).not.toHaveBeenCalled();
    // Without a sign-out in flight nothing waits.
    request.mockImplementation(() => Promise.resolve([EVM]) as never);
    await expect(p.request({ method: 'eth_accounts' })).resolves.toEqual([EVM]);
    p.retire();
  });
});
