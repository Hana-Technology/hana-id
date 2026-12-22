// Sonic mainnet's prices and SDK gate, before the demo signs on Sonic: each listed token is valued at its price asset
// (wS as S, Sonic's WETH as ETH), never by its symbol; and the vault names 146 and sends the eight-asset book only to an
// SDK at MAINNET_DEMO_SONIC_SDK_MIN or later, while every older SDK gets exactly what its own frozen checks take.
import { describe, expect, it } from 'vitest';
import { checksumEvmAddress } from '../src/addresses.ts';
import { from0xHex } from '../src/bytes.ts';
import { MAINNET_DEMO_ARBITRUM_SDK_MIN, MAINNET_DEMO_EVM_CHAINS, MAINNET_DEMO_SDK_EVM_CHAINS, MAINNET_DEMO_SOLSUI_PRICES_SDK_MIN, MAINNET_DEMO_SONIC_SDK_MIN } from '../src/demo-config.ts';
import {
  DEMO_CANT_VALUE_WORDS,
  type DemoAsset,
  MAINNET_DEMO,
  type SwapTerms,
  demoValuation,
  liveSwapFloor,
  mainnetDemoEvmChainsForSdk,
  mainnetDemoPricesForSdk,
  mainnetDemoState,
  pricedDemoAsset,
  sonicPriceAssetOf,
} from '../src/mainnet-demo.ts';
import {
  MAINNET_DEMO_ASSETS,
  MAINNET_DEMO_PRICE_BOUNDS,
  MAINNET_DEMO_SONIC_PRICE_ASSETS,
  type MainnetDemoAsset,
  type MainnetDemoPriceBook,
  fixedMainnetDemoPrices,
  mainnetDemoPagePrices,
} from '../src/mainnet-demo-prices.ts';
import { parsePortEvent } from '../src/protocol.ts';
import { sdk090TakesMainnetDemoPrices } from './mainnet-demo-prices-sdk-0.9.ts';

const NOW = Date.UTC(2026, 11, 21, 12);
const WEI = 10n ** 18n;
const WS = '0x039e2fB66102314Ce7b64Ce5Ce3E5183bc94aD38';
const SONIC_USDC = '0x29219dd400f2Bf60E5a23d13Be72B486D4038894';
const SONIC_USDT = '0x6047828dc181963ba44974801FF68e538dA5eaF9';
const SONIC_WETH = '0x50c42dEAcD8Fc9773493ED674b675bE577f2634b';

/** Every price live, at round values inside each band. */
const LIVE_PRICES: Record<MainnetDemoAsset, bigint> = { ETH: 2_000_000_000n, XLM: 200_000n, USDC: 1_000_000n, EURC: 1_100_000n, SOL: 100_000_000n, SUI: 1_000_000n, S: 25_000n, USDT: 999_000n };
const book = (fixed: readonly MainnetDemoAsset[] = []): MainnetDemoPriceBook => {
  const table = fixedMainnetDemoPrices();
  const assets = Object.fromEntries(MAINNET_DEMO_ASSETS.map((a) => [a, fixed.includes(a) ? table.assets[a] : { usdMicros: LIVE_PRICES[a].toString(), source: 'live' as const }]));
  return { atMs: fixed.length === MAINNET_DEMO_ASSETS.length ? null : NOW, assets: assets as MainnetDemoPriceBook['assets'] };
};
const LIVE = book();

/** Sonic's tokens as the demo will list them: the price asset from MAINNET_DEMO_SONIC_PRICE_ASSETS, the rest the plan's. */
const sonic = (address: string | null, symbol: string, decimals: number): DemoAsset => {
  const priceAsset = address === null ? MAINNET_DEMO_SONIC_PRICE_ASSETS.native : MAINNET_DEMO_SONIC_PRICE_ASSETS.tokens[address]!;
  return { symbol, priceAsset, decimals, priceUsdMicros: MAINNET_DEMO_PRICE_BOUNDS[priceAsset].ceilingUsdMicros };
};
const S_COIN = sonic(null, 'S', 18);
const W_S = sonic(WS, 'wS', 18);
const USDC_146 = sonic(SONIC_USDC, 'USDC', 6);
const USDT_146 = sonic(SONIC_USDT, 'USDT', 6);
const WETH_146 = sonic(SONIC_WETH, 'WETH', 18);

describe('Sonic’s price assets', () => {
  it('are S for the coin and wS, USDC, USDT, and ETH for WETH, by EIP-55 address, and nothing else', () => {
    expect(MAINNET_DEMO_SONIC_PRICE_ASSETS).toEqual({ native: 'S', tokens: { [WS]: 'S', [SONIC_USDC]: 'USDC', [SONIC_USDT]: 'USDT', [SONIC_WETH]: 'ETH' } });
    for (const address of Object.keys(MAINNET_DEMO_SONIC_PRICE_ASSETS.tokens)) expect(checksumEvmAddress(from0xHex(address)), address).toBe(address);
    expect(Object.isFrozen(MAINNET_DEMO_SONIC_PRICE_ASSETS) && Object.isFrozen(MAINNET_DEMO_SONIC_PRICE_ASSETS.tokens)).toBe(true);
  });

  it('name only assets the book prices', () => {
    for (const a of [MAINNET_DEMO_SONIC_PRICE_ASSETS.native, ...Object.values(MAINNET_DEMO_SONIC_PRICE_ASSETS.tokens)]) expect(MAINNET_DEMO_ASSETS).toContain(a);
  });

  it('every token the demo lists today names its own symbol as its price asset, so nothing it signs today is valued differently', () => {
    const evm = Object.values(MAINNET_DEMO.evm).flatMap((c) => [c.native, ...Object.values(c.tokens)]);
    const listed: DemoAsset[] = [...evm, MAINNET_DEMO.stellar.native, ...Object.values(MAINNET_DEMO.stellar.assets), MAINNET_DEMO.solana.native, ...Object.values(MAINNET_DEMO.solana.tokens), MAINNET_DEMO.sui.native, ...Object.values(MAINNET_DEMO.sui.tokens)];
    expect(listed.length).toBe(12);
    for (const a of listed) {
      expect(a.priceAsset, a.symbol).toBe(a.symbol);
      expect(a.priceUsdMicros, a.symbol).toBe(MAINNET_DEMO_PRICE_BOUNDS[a.priceAsset].ceilingUsdMicros);
    }
  });

  it('the demo lists no Sonic chain yet', () => {
    expect(Object.keys(MAINNET_DEMO.evm)).toEqual(['8453', '42161']);
  });
});

describe('pricing by price asset, not by symbol', () => {
  it('values wS at S’s price and WETH at ETH’s, live', () => {
    expect(pricedDemoAsset(W_S, LIVE).priceUsdMicros).toBe(25_000n);
    expect(pricedDemoAsset(S_COIN, LIVE).priceUsdMicros).toBe(25_000n);
    expect(pricedDemoAsset(WETH_146, LIVE).priceUsdMicros).toBe(2_000_000_000n);
    expect(pricedDemoAsset(USDT_146, LIVE).priceUsdMicros).toBe(999_000n);
    expect(pricedDemoAsset(USDC_146, LIVE).priceUsdMicros).toBe(1_000_000n);
  });

  it('values wS and WETH at the fixed table’s S and ETH when those are fixed', () => {
    const fixed = fixedMainnetDemoPrices();
    expect(pricedDemoAsset(W_S, fixed).priceUsdMicros).toBe(150_000n);
    expect(pricedDemoAsset(WETH_146, fixed).priceUsdMicros).toBe(8_000_000_000n);
    expect(pricedDemoAsset(USDT_146, fixed).priceUsdMicros).toBe(1_050_000n);
  });

  it('ignores the symbol: the same symbol with another price asset takes that asset’s price', () => {
    expect(pricedDemoAsset({ ...W_S, symbol: 'USDT' }, LIVE).priceUsdMicros).toBe(25_000n);
    expect(pricedDemoAsset({ ...USDT_146, symbol: 'S' }, LIVE).priceUsdMicros).toBe(999_000n);
    expect(pricedDemoAsset({ ...WETH_146, symbol: 'ETH' }, LIVE)).toEqual({ ...WETH_146, symbol: 'ETH', priceUsdMicros: 2_000_000_000n });
  });

  it.each<[string, unknown]>([
    ['WETH', 'WETH'],
    ['wS', 'wS'],
    ['BTC', 'BTC'],
    ['none', undefined],
    ['an inherited name', 'toString'],
  ])('refuses a price asset the book doesn’t have (%s), whatever the symbol says', (_name, priceAsset) => {
    const asset = { ...S_COIN, symbol: 'S', priceAsset } as unknown as DemoAsset;
    expect(() => pricedDemoAsset(asset, LIVE)).toThrow(/no price for the asset S/u);
    expect(() => demoValuation(LIVE).value(1n, asset)).toThrow(/no price/u);
  });

  it('values amounts exactly, rounded up: 100 wS at $0.025 is $2.50, 0.001 WETH at $2,000 is $2.00', () => {
    const { value } = demoValuation(LIVE);
    expect(value(100n * WEI, W_S)).toBe(2_500_000n);
    expect(value(WEI / 1000n, WETH_146)).toBe(2_000_000n);
    expect(value(1n, W_S)).toBe(1n);
    expect(value(5_000_000n, USDT_146)).toBe(4_995_000n);
  });

  it('the cap at S’s floor: $9.99 is at most 1,248.75 S, as the plan says', () => {
    const atFloor: MainnetDemoPriceBook = { ...LIVE, assets: { ...LIVE.assets, S: { usdMicros: MAINNET_DEMO_PRICE_BOUNDS.S.floorUsdMicros.toString(), source: 'live' } } };
    const { value } = demoValuation(atFloor);
    const most = (MAINNET_DEMO.txCapUsdMicros * WEI) / MAINNET_DEMO_PRICE_BOUNDS.S.floorUsdMicros;
    expect(most).toBe(1_248_750_000_000_000_000_000n);
    expect(value(most, W_S)).toBe(MAINNET_DEMO.txCapUsdMicros);
    expect(value(most + 1n, W_S)).toBe(MAINNET_DEMO.txCapUsdMicros + 1n);
  });
});

describe('whether a valuation leaned on a fixed price (the stale-prices rule after the table expires)', () => {
  it('is false before anything is valued, and with every price used live', () => {
    const v = demoValuation(book(['XLM', 'EURC', 'SOL', 'SUI', 'USDC']));
    expect(v.usedFixed()).toBe(false);
    v.value(WEI, W_S);
    v.value(WEI, WETH_146);
    v.value(1_000_000n, USDT_146);
    expect(v.usedFixed()).toBe(false);
  });

  it('counts wS as S: fixed S makes a wS valuation lean on the table, fixed ETH doesn’t', () => {
    const sFixed = demoValuation(book(['S']));
    sFixed.value(WEI, W_S);
    expect(sFixed.usedFixed()).toBe(true);
    const ethFixed = demoValuation(book(['ETH']));
    ethFixed.value(WEI, W_S);
    expect(ethFixed.usedFixed()).toBe(false);
  });

  it('counts WETH as ETH: fixed ETH makes a WETH valuation lean on the table, fixed S doesn’t', () => {
    const ethFixed = demoValuation(book(['ETH']));
    ethFixed.value(WEI, WETH_146);
    expect(ethFixed.usedFixed()).toBe(true);
    const sFixed = demoValuation(book(['S']));
    sFixed.value(WEI, WETH_146);
    expect(sFixed.usedFixed()).toBe(false);
  });

  it('counts USDT apart from USDC', () => {
    const usdtFixed = demoValuation(book(['USDT']));
    usdtFixed.value(1n, USDC_146);
    expect(usdtFixed.usedFixed()).toBe(false);
    usdtFixed.value(1n, USDT_146);
    expect(usdtFixed.usedFixed()).toBe(true);
  });

  it('counts a zero amount too: the request still names the asset', () => {
    const v = demoValuation(book(['S']));
    expect(v.value(0n, S_COIN)).toBe(0n);
    expect(v.usedFixed()).toBe(true);
  });

  it('keeps each valuation apart', () => {
    const prices = book(['S']);
    demoValuation(prices).value(WEI, W_S);
    expect(demoValuation(prices).usedFixed()).toBe(false);
  });
});

// sdk-v0.9.0's own check of the `mainnetDemo` event's chains (protocol.ts there, MAINNET_DEMO_EVM_CHAINS [8453, 42161]),
// frozen: it drops the whole event when `evmChains` names Sonic. Never edit it to match a change.
const takenBySdk090 = (chains: readonly unknown[]): boolean => chains.length <= 2 && new Set(chains).size === chains.length && chains.every((c) => typeof c === 'number' && [8453, 42161].includes(c));
// sdk-v0.8.0's, likewise ([8453]).
const takenBySdk080 = (chains: readonly unknown[]): boolean => chains.length <= 1 && new Set(chains).size === chains.length && chains.every((c) => typeof c === 'number' && [8453].includes(c));
const takenByThisSdk = (evmChains: readonly number[]): boolean => parsePortEvent({ v: 1, event: 'mainnetDemo', data: { ...mainnetDemoState('0.10.0'), evmChains } }) !== null;

/** The chains the vault will list once Sonic joins: what C1's MAINNET_DEMO.evm will hold. */
const WITH_SONIC = [8453, 42161, 146] as const;

describe('the SDK gate for Sonic', () => {
  it('is 0.10.0, the same release as SOL and SUI’s whole book', () => {
    expect(MAINNET_DEMO_SONIC_SDK_MIN).toBe('0.10.0');
    expect(MAINNET_DEMO_SOLSUI_PRICES_SDK_MIN).toBe('0.10.0');
    expect(MAINNET_DEMO_ARBITRUM_SDK_MIN).toBe('0.9.0');
  });

  it('this SDK’s check takes Base, Arbitrum and Sonic, the vault’s chains included, and no other', () => {
    expect(MAINNET_DEMO_SDK_EVM_CHAINS).toEqual([8453, 42161, 146]);
    for (const c of MAINNET_DEMO_EVM_CHAINS) expect(MAINNET_DEMO_SDK_EVM_CHAINS).toContain(c);
    for (const chains of [[], [8453], [146], [8453, 146], [146, 42161], [8453, 42161, 146]]) expect(takenByThisSdk(chains), JSON.stringify(chains)).toBe(true);
    for (const chains of [[146, 146], [8453, 42161, 146, 10], [8453, 42161, 146, 146], [64165], [57054], [1], [146.5], [-146]]) expect(takenByThisSdk(chains), JSON.stringify(chains)).toBe(false);
    expect(parsePortEvent({ v: 1, event: 'mainnetDemo', data: { ...mainnetDemoState('0.10.0'), evmChains: ['146'] } })).toBeNull();
  });

  it.each([['0.10.0'], ['0.10.1'], ['0.11.0'], ['1.0.0']] as const)('an SDK at %s is named Sonic, with Base and Arbitrum, and takes it', (sdk) => {
    const chains = mainnetDemoEvmChainsForSdk(WITH_SONIC, sdk);
    expect(chains).toEqual([8453, 42161, 146]);
    expect(takenByThisSdk(chains)).toBe(true);
    expect(takenBySdk090(chains)).toBe(false);
  });

  it.each([['0.9.0'], ['0.9.1'], ['0.9.99'], ['0.10.0-rc.1'], ['0.10.0-beta.2']] as const)('an SDK at %s is never named Sonic: Base and Arbitrum, exactly what sdk-v0.9.0 takes', (sdk) => {
    const chains = mainnetDemoEvmChainsForSdk(WITH_SONIC, sdk);
    expect(chains).toEqual([8453, 42161]);
    expect(takenBySdk090(chains)).toBe(true);
  });

  it.each([['0.8.0'], ['0.1.0'], ['0.9.0-rc.1'], [''], ['garbage'], ['v0.10.0'], ['0.10'], [' 0.10.0'], [null], [undefined]] as const)('an SDK at %j gets Base alone, exactly what sdk-v0.8.0 takes', (sdk) => {
    const chains = mainnetDemoEvmChainsForSdk(WITH_SONIC, sdk);
    expect(chains).toEqual([8453]);
    expect(takenBySdk080(chains)).toBe(true);
  });

  it('keeps the caller’s order, and names a chain with no SDK minimum of its own to no SDK', () => {
    expect(mainnetDemoEvmChainsForSdk([146, 8453], '0.9.0')).toEqual([8453]);
    expect(mainnetDemoEvmChainsForSdk([146, 8453], '0.10.0')).toEqual([146, 8453]);
    expect(mainnetDemoEvmChainsForSdk([], '0.10.0')).toEqual([]);
    for (const sdk of [null, '0.8.0', '0.10.0', '9.9.9']) expect(mainnetDemoEvmChainsForSdk([10, 1, 8453, 64165, 57054], sdk), String(sdk)).toEqual([8453]);
  });

  it('every chain the vault may list and every chain this SDK takes has its minimum', () => {
    for (const c of [...MAINNET_DEMO_EVM_CHAINS, ...MAINNET_DEMO_SDK_EVM_CHAINS]) expect(mainnetDemoEvmChainsForSdk([c], '0.10.0'), String(c)).toEqual([c]);
  });

  it('the demo state names no Sonic to any SDK yet: the vault doesn’t sign there', () => {
    for (const sdk of ['0.8.0', '0.9.0', '0.10.0-rc.1', '0.10.0', '9.9.9', null]) expect(mainnetDemoState(sdk).evmChains, String(sdk)).not.toContain(146);
    expect(mainnetDemoState('0.10.0').evmChains).toEqual([8453, 42161]);
  });
});

describe('the book each SDK version is sent', () => {
  const books: [string, MainnetDemoPriceBook][] = [
    ['live', LIVE],
    ['fixed', fixedMainnetDemoPrices()],
    ['live only in S and USDT', book(['ETH', 'XLM', 'USDC', 'EURC', 'SOL', 'SUI'])],
  ];

  it.each(books)('0.10.0 and later get the whole %s book (eight assets), which this SDK’s check takes and 0.9.0’s doesn’t', (_name, b) => {
    for (const sdk of ['0.10.0', '0.10.1', '1.0.0']) {
      const sent = mainnetDemoPricesForSdk(b, sdk);
      expect(sent, sdk).toBe(b);
      expect(Object.keys(sent.assets)).toEqual(['ETH', 'XLM', 'USDC', 'EURC', 'SOL', 'SUI', 'S', 'USDT']);
      expect(parsePortEvent({ v: 1, event: 'mainnetDemoPrices', data: sent })).not.toBeNull();
      expect(sdk090TakesMainnetDemoPrices(sent)).toBe(false);
    }
  });

  it.each(books)('0.8.0, 0.9.0 and a 0.10.0 pre-release get the %s book’s four-asset view, exactly what sdk-v0.9.0 takes', (_name, b) => {
    for (const sdk of ['0.8.0', '0.9.0', '0.9.9', '0.10.0-rc.1', null]) {
      const sent = mainnetDemoPricesForSdk(b, sdk);
      expect(sent, String(sdk)).toEqual(mainnetDemoPagePrices(b));
      expect(Object.keys(sent.assets)).toEqual(['ETH', 'XLM', 'USDC', 'EURC']);
      expect(sdk090TakesMainnetDemoPrices(sent), String(sdk)).toBe(true);
      expect(parsePortEvent({ v: 1, event: 'mainnetDemoPrices', data: sent })).not.toBeNull();
    }
  });
});

describe('sonicPriceAssetOf', () => {
  it('maps each Sonic token by address, without letter case', () => {
    expect(sonicPriceAssetOf(WS)).toBe('S');
    expect(sonicPriceAssetOf(WS.toLowerCase())).toBe('S');
    expect(sonicPriceAssetOf(`0x${WS.slice(2).toUpperCase()}`)).toBe('S');
    expect(sonicPriceAssetOf(SONIC_WETH.toLowerCase())).toBe('ETH');
    expect(sonicPriceAssetOf(SONIC_USDT)).toBe('USDT');
    expect(sonicPriceAssetOf(SONIC_USDC)).toBe('USDC');
  });

  it.each<[string, unknown]>([
    ['an unmapped token', '0x0000000000000000000000000000000000000001'],
    ['the zero address (the coin is `native`, not a token)', '0x0000000000000000000000000000000000000000'],
    ['an address one character off', `${WS.slice(0, -1)}9`],
    ['constructor', 'constructor'],
    ['__proto__', '__proto__'],
    ['toString', 'toString'],
    ['hasOwnProperty', 'hasOwnProperty'],
    ['empty', ''],
    ['not a string', 42],
  ])('refuses %s as unpriced', (_name, address) => {
    expect(() => sonicPriceAssetOf(address as string)).toThrow(/no price for the token/u);
  });
});

describe('the swap floor prices both sides by price asset, never by symbol', () => {
  const WS_HUB = '0x1111111111111111111111111111111111111111';
  const HOSTILE_HUB = '0x2222222222222222222222222222222222222222';
  /** wS as a listed output, and a hostile listing that names USDC as its symbol but S as its price asset. */
  const OUT_WS: DemoAsset = { ...W_S, sodaxHubAsset: WS_HUB };
  const OUT_HOSTILE: DemoAsset = { symbol: 'USDC', priceAsset: 'S', decimals: 18, priceUsdMicros: 150_000n, sodaxHubAsset: HOSTILE_HUB };
  const LISTED = [OUT_WS, OUT_HOSTILE];
  /** 1 USDC (live $1.00) in, for at least `min` wS-sized units out. */
  const terms = (hub: string, min: bigint): SwapTerms => ({ input: USDC_146, amount: 1_000_000n, outputHubAsset: hub, minOutputAmount: min });

  it('wS out: valued at S’s live price (80% of $1.00 is 32 wS at $0.025)', () => {
    expect(liveSwapFloor(terms(WS_HUB, 32n * WEI), LIVE, LISTED)).toEqual({ inputUsdMicros: 1_000_000n, minimumUsdMicros: 800_000n, below: false });
    expect(liveSwapFloor(terms(WS_HUB, 32n * WEI - 1n), LIVE, LISTED)).toMatchObject({ below: true });
  });

  it('wS out with S on the fixed table: refused (no floor to hold it to); with ETH or USDT fixed instead: the floor holds', () => {
    expect(() => liveSwapFloor(terms(WS_HUB, 1n), book(['S']), LISTED)).toThrow(DEMO_CANT_VALUE_WORDS);
    expect(liveSwapFloor(terms(WS_HUB, 1n), book(['ETH', 'USDT']), LISTED)).toMatchObject({ below: true });
  });

  it('a hostile listing named USDC but priced as S is valued as S, and follows S’s source, not USDC’s', () => {
    expect(liveSwapFloor(terms(HOSTILE_HUB, 32n * WEI), LIVE, LISTED)).toEqual({ inputUsdMicros: 1_000_000n, minimumUsdMicros: 800_000n, below: false });
    // At USDC's price 1 unit (10^-18) would be worth nothing either way; 1 whole unit at $1 would pass, at S's $0.025 it doesn't.
    expect(liveSwapFloor(terms(HOSTILE_HUB, WEI), LIVE, LISTED)).toMatchObject({ below: true, minimumUsdMicros: 25_000n });
    expect(() => liveSwapFloor(terms(HOSTILE_HUB, WEI), book(['S']), LISTED)).toThrow(DEMO_CANT_VALUE_WORDS);
    expect(liveSwapFloor(terms(HOSTILE_HUB, WEI), book(['USDC']), LISTED)).toBeNull();
    expect(liveSwapFloor(terms(HOSTILE_HUB, 32n * WEI), book(['USDT', 'ETH']), LISTED)).toMatchObject({ below: false });
  });

  it('an input whose price asset is S is valued as S, whatever its symbol', () => {
    const t: SwapTerms = { input: { ...W_S, symbol: 'USDC' }, amount: 40n * WEI, outputHubAsset: WS_HUB, minOutputAmount: 32n * WEI };
    expect(liveSwapFloor(t, LIVE, LISTED)).toEqual({ inputUsdMicros: 1_000_000n, minimumUsdMicros: 800_000n, below: false });
  });

  it('an output no listing names, or a listing with no price asset, is unlisted', () => {
    expect(liveSwapFloor(terms('0x3333333333333333333333333333333333333333', 1n), LIVE, LISTED)).toBe('unlisted');
    expect(liveSwapFloor(terms(WS_HUB, 1n), LIVE, [{ ...OUT_WS, priceAsset: 'wS' as never }])).toBe('unlisted');
  });

  it('defaults to the demo’s own listing, which has no Sonic token yet', () => {
    expect(liveSwapFloor(terms(WS_HUB, 1n), LIVE)).toBe('unlisted');
  });
});

describe('Sonic price assets follow the Sonic token listing', () => {
  it('names a price asset for exactly the listed tokens, and S for the coin', async () => {
    const { SODAX_SONIC_TOKENS } = await import('../src/sodax-sonic.ts');
    expect(Object.keys(MAINNET_DEMO_SONIC_PRICE_ASSETS.tokens).sort()).toEqual(Object.keys(SODAX_SONIC_TOKENS.tokens).sort());
    expect(MAINNET_DEMO_SONIC_PRICE_ASSETS.native).toBe(SODAX_SONIC_TOKENS.native.symbol);
  });
});
