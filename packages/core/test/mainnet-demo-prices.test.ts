// The mainnet demo's price book (D436): the band, the margin, the one strict check, and the valuation with a book. The
// book is what the vault re-checks and values with; a price outside the band changes nothing, and the cap holds at any
// price in it.
import { serializeTransaction } from 'viem';
import { describe, expect, it } from 'vitest';
import { type ApprovalSubject, validateApprovalSubject } from '../src/approval.ts';
import { MAINNET_DEMO, assessMainnetDemo, demoNetworkOf, mainnetDemoPricesForSdk } from '../src/mainnet-demo.ts';
import { MAINNET_DEMO_SOLSUI_PRICES_SDK_MIN, MAINNET_DEMO_SONIC_SDK_MIN } from '../src/demo-config.ts';
import { VERSION } from '../src/index.ts';
import { sdkAtLeast } from '../src/support-id.ts';
import { decodeApprovalRequest } from '../src/decode/request.ts';
import { PLAIN_LEGACY, USER_ADDRESS as SOLANA_USER, messageOf } from './solana-fixtures.ts';
import { PLAIN_BYTES, USER_ADDRESS as SUI_USER } from './sui-fixtures.ts';
import {
  MAINNET_DEMO_ASSETS,
  MAINNET_DEMO_LIVE_MAX_AGE_MS,
  MAINNET_DEMO_PAGE_ASSETS,
  MAINNET_DEMO_PRICE_BOUNDS,
  type MainnetDemoPriceBook,
  fixedMainnetDemoPrices,
  mainnetDemoPagePrices,
  mainnetDemoPriceFromLive,
  parseMainnetDemoPagePrices,
  parseMainnetDemoPrices,
  usdMicrosToString,
} from '../src/mainnet-demo-prices.ts';
import { parsePortEvent, parseWindowMessage } from '../src/protocol.ts';
import { sdk090TakesMainnetDemoPrices } from './mainnet-demo-prices-sdk-0.9.ts';

const NOW = Date.UTC(2026, 10, 9, 12);
const AFTER_TABLE = MAINNET_DEMO.validUntilMs + 86_400_000;
const EVM_USER = '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826';
const FRIEND = '0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB';
const WEI = 10n ** 18n;

/** Today's market, in force: ETH $2,144.57 × 1.05, and the others likewise (SOL $53.44, SUI $1.54, S $0.0247, USDT $0.9998). */
const LIVE: MainnetDemoPriceBook = {
  atMs: NOW,
  assets: {
    ETH: { usdMicros: '2251798500', source: 'live' },
    XLM: { usdMicros: '155400', source: 'live' },
    USDC: { usdMicros: '1048950', source: 'live' },
    EURC: { usdMicros: '1165500', source: 'live' },
    SOL: { usdMicros: '56112000', source: 'live' },
    SUI: { usdMicros: '1617000', source: 'live' },
    S: { usdMicros: '25935', source: 'live' },
    USDT: { usdMicros: '1049790', source: 'live' },
  },
};
/** LIVE as the page sees it: the four a 0.9.0 SDK takes. */
const LIVE_PAGE = { atMs: NOW, assets: { ETH: LIVE.assets.ETH, XLM: LIVE.assets.XLM, USDC: LIVE.assets.USDC, EURC: LIVE.assets.EURC } };
const FIXED_SOL = { usdMicros: '300000000', source: 'fixed' } as const;
const FIXED_SUI = { usdMicros: '3000000', source: 'fixed' } as const;
const FIXED_S = { usdMicros: '150000', source: 'fixed' } as const;
const FIXED_USDT = { usdMicros: '1050000', source: 'fixed' } as const;
/** LIVE as an API before S and USDT answers it: six assets. */
const { S: _s, USDT: _usdt, ...SIX_ASSETS } = LIVE.assets;
const LIVE_SIX = { atMs: NOW, assets: SIX_ASSETS };

const send = (value: bigint): ApprovalSubject => ({
  kind: 'evm_tx',
  chain: 'evm',
  address: EVM_USER,
  context: { chainId: 8453 },
  bytes: Buffer.from(serializeTransaction({ type: 'eip1559', chainId: 8453, nonce: 1, maxFeePerGas: 0n, maxPriorityFeePerGas: 0n, gas: 21_000n, to: FRIEND, value } as never).slice(2), 'hex'),
});

/** The largest value in wei whose USD value at `priceMicros` is at most the cap. */
const capWei = (priceMicros: bigint) => (MAINNET_DEMO.txCapUsdMicros * WEI) / priceMicros;

describe('the band', () => {
  it('is the reviewed floor and the fixed table, for exactly the eight assets (SOL and SUI: D1137 point 4; S and USDT: the Tech Lead, 2026-12-21)', () => {
    expect(MAINNET_DEMO_ASSETS).toEqual(['ETH', 'XLM', 'USDC', 'EURC', 'SOL', 'SUI', 'S', 'USDT']);
    expect(MAINNET_DEMO_PRICE_BOUNDS).toEqual({
      ETH: { floorUsdMicros: 1_000_000_000n, ceilingUsdMicros: 8_000_000_000n },
      XLM: { floorUsdMicros: 70_000n, ceilingUsdMicros: 1_000_000n },
      USDC: { floorUsdMicros: 950_000n, ceilingUsdMicros: 1_050_000n },
      EURC: { floorUsdMicros: 1_000_000n, ceilingUsdMicros: 1_350_000n },
      SOL: { floorUsdMicros: 35_000_000n, ceilingUsdMicros: 300_000_000n },
      SUI: { floorUsdMicros: 300_000n, ceilingUsdMicros: 3_000_000n },
      S: { floorUsdMicros: 8_000n, ceilingUsdMicros: 150_000n },
      USDT: { floorUsdMicros: 950_000n, ceilingUsdMicros: 1_050_000n },
    });
  });

  it('the page is told about the four a 0.9.0 SDK takes, until M4', () => {
    expect(MAINNET_DEMO_PAGE_ASSETS).toEqual(['ETH', 'XLM', 'USDC', 'EURC']);
  });

  it('the table’s review date and expiry are not moved by SOL, SUI, S and USDT joining', () => {
    expect(MAINNET_DEMO.reviewedAt).toBe('2026-12-14');
    expect(MAINNET_DEMO.validUntilMs).toBe(Date.UTC(2027, 0, 28));
  });

  it('its ceiling is the fixed table the valuation has always used', () => {
    expect(MAINNET_DEMO.evm[8453]!.native.priceUsdMicros).toBe(8_000_000_000n);
    expect(MAINNET_DEMO.stellar.native.priceUsdMicros).toBe(1_000_000n);
    expect(Object.values(MAINNET_DEMO.evm[8453]!.tokens).map((t) => t.priceUsdMicros)).toEqual([1_050_000n, 1_350_000n]);
    expect(Object.values(MAINNET_DEMO.stellar.assets).map((t) => t.priceUsdMicros)).toEqual([1_050_000n, 1_350_000n]);
    expect(MAINNET_DEMO.solana.native.priceUsdMicros).toBe(300_000_000n);
    expect(MAINNET_DEMO.sui.native.priceUsdMicros).toBe(3_000_000n);
    expect(Object.values(MAINNET_DEMO.solana.tokens).map((t) => [t.symbol, t.priceUsdMicros])).toEqual([['USDC', 1_050_000n]]);
    expect(Object.values(MAINNET_DEMO.sui.tokens).map((t) => [t.symbol, t.priceUsdMicros])).toEqual([['USDC', 1_050_000n]]);
    expect(fixedMainnetDemoPrices()).toEqual({
      atMs: null,
      assets: {
        ETH: { usdMicros: '8000000000', source: 'fixed' },
        XLM: { usdMicros: '1000000', source: 'fixed' },
        USDC: { usdMicros: '1050000', source: 'fixed' },
        EURC: { usdMicros: '1350000', source: 'fixed' },
        SOL: { usdMicros: '300000000', source: 'fixed' },
        SUI: { usdMicros: '3000000', source: 'fixed' },
        S: { usdMicros: '150000', source: 'fixed' },
        USDT: { usdMicros: '1050000', source: 'fixed' },
      },
    });
  });
});

describe('mainnetDemoPriceFromLive', () => {
  it('is the market × 1.05, rounded up to the micro, exactly', () => {
    expect(mainnetDemoPriceFromLive('ETH', 2144.57)).toEqual({ usdMicros: 2_251_798_500n, clamped: null });
    expect(mainnetDemoPriceFromLive('XLM', 0.148)).toEqual({ usdMicros: 155_400n, clamped: null });
    expect(mainnetDemoPriceFromLive('USDC', 0.999)).toEqual({ usdMicros: 1_048_950n, clamped: null });
    expect(mainnetDemoPriceFromLive('EURC', 1.11)).toEqual({ usdMicros: 1_165_500n, clamped: null });
    // One part per billion above a micro boundary rounds up: never under the market × 1.05.
    expect(mainnetDemoPriceFromLive('XLM', 0.14000000095)).toEqual({ usdMicros: 147_001n, clamped: null });
    expect(mainnetDemoPriceFromLive('XLM', 1.5e-7)).toEqual({ usdMicros: 70_000n, clamped: 'floor' });
  });

  it('clamps to the band and says which end', () => {
    expect(mainnetDemoPriceFromLive('ETH', 7_999)).toEqual({ usdMicros: 8_000_000_000n, clamped: 'ceiling' });
    expect(mainnetDemoPriceFromLive('ETH', 1e20)).toEqual({ usdMicros: 8_000_000_000n, clamped: 'ceiling' });
    expect(mainnetDemoPriceFromLive('ETH', 1)).toEqual({ usdMicros: 1_000_000_000n, clamped: 'floor' });
    expect(mainnetDemoPriceFromLive('USDC', 0.5)).toEqual({ usdMicros: 950_000n, clamped: 'floor' });
  });

  it('SOL and SUI: × 1.05 inside the band, clamped at $35 and $300, and at $0.30 and $3.00', () => {
    expect(mainnetDemoPriceFromLive('SOL', 53.44)).toEqual({ usdMicros: 56_112_000n, clamped: null });
    expect(mainnetDemoPriceFromLive('SUI', 1.54)).toEqual({ usdMicros: 1_617_000n, clamped: null });
    expect(mainnetDemoPriceFromLive('SOL', 33.34)).toEqual({ usdMicros: 35_007_000n, clamped: null });
    expect(mainnetDemoPriceFromLive('SOL', 33.33)).toEqual({ usdMicros: 35_000_000n, clamped: 'floor' });
    expect(mainnetDemoPriceFromLive('SOL', 1)).toEqual({ usdMicros: 35_000_000n, clamped: 'floor' });
    expect(mainnetDemoPriceFromLive('SOL', 285.71)).toEqual({ usdMicros: 299_995_500n, clamped: null });
    expect(mainnetDemoPriceFromLive('SOL', 285.72)).toEqual({ usdMicros: 300_000_000n, clamped: 'ceiling' });
    expect(mainnetDemoPriceFromLive('SOL', 1_000_000)).toEqual({ usdMicros: 300_000_000n, clamped: 'ceiling' });
    expect(mainnetDemoPriceFromLive('SUI', 0.2857)).toEqual({ usdMicros: 300_000n, clamped: 'floor' });
    expect(mainnetDemoPriceFromLive('SUI', 0.01)).toEqual({ usdMicros: 300_000n, clamped: 'floor' });
    expect(mainnetDemoPriceFromLive('SUI', 2.8571)).toEqual({ usdMicros: 2_999_955n, clamped: null });
    expect(mainnetDemoPriceFromLive('SUI', 2.86)).toEqual({ usdMicros: 3_000_000n, clamped: 'ceiling' });
  });

  it('S: × 1.05 rounded up inside the band, clamped at $0.008 and $0.15', () => {
    expect(mainnetDemoPriceFromLive('S', 0.0247)).toEqual({ usdMicros: 25_935n, clamped: null });
    // CoinGecko's full precision: 0.024491984615517465 × 1.05 = 0.025716583846…, up to the next micro.
    expect(mainnetDemoPriceFromLive('S', 0.024491984615517465)).toEqual({ usdMicros: 25_717n, clamped: null });
    expect(mainnetDemoPriceFromLive('S', 0.0076191)).toEqual({ usdMicros: 8_001n, clamped: null });
    // Rounding up reaches the floor itself: 0.0076181 × 1.05 = 0.007999005, up to $0.008, inside the band.
    expect(mainnetDemoPriceFromLive('S', 0.0076181)).toEqual({ usdMicros: 8_000n, clamped: null });
    expect(mainnetDemoPriceFromLive('S', 0.007618)).toEqual({ usdMicros: 8_000n, clamped: 'floor' });
    expect(mainnetDemoPriceFromLive('S', 0.0076)).toEqual({ usdMicros: 8_000n, clamped: 'floor' });
    expect(mainnetDemoPriceFromLive('S', 1e-9)).toEqual({ usdMicros: 8_000n, clamped: 'floor' });
    expect(mainnetDemoPriceFromLive('S', 0.142857)).toEqual({ usdMicros: 150_000n, clamped: null });
    expect(mainnetDemoPriceFromLive('S', 0.1428572)).toEqual({ usdMicros: 150_000n, clamped: 'ceiling' });
    expect(mainnetDemoPriceFromLive('S', 0.1428581)).toEqual({ usdMicros: 150_000n, clamped: 'ceiling' });
    expect(mainnetDemoPriceFromLive('S', 50)).toEqual({ usdMicros: 150_000n, clamped: 'ceiling' });
  });

  it('USDT: × 1.05 rounded up inside the band, clamped at $0.95 and $1.05', () => {
    expect(mainnetDemoPriceFromLive('USDT', 0.9998)).toEqual({ usdMicros: 1_049_790n, clamped: null });
    expect(mainnetDemoPriceFromLive('USDT', 0.9995870264446404)).toEqual({ usdMicros: 1_049_567n, clamped: null });
    expect(mainnetDemoPriceFromLive('USDT', 0.904762)).toEqual({ usdMicros: 950_001n, clamped: null });
    expect(mainnetDemoPriceFromLive('USDT', 0.9047619)).toEqual({ usdMicros: 950_000n, clamped: null });
    expect(mainnetDemoPriceFromLive('USDT', 0.904761)).toEqual({ usdMicros: 950_000n, clamped: null });
    expect(mainnetDemoPriceFromLive('USDT', 0.90476)).toEqual({ usdMicros: 950_000n, clamped: 'floor' });
    expect(mainnetDemoPriceFromLive('USDT', 0.5)).toEqual({ usdMicros: 950_000n, clamped: 'floor' });
    expect(mainnetDemoPriceFromLive('USDT', 1)).toEqual({ usdMicros: 1_050_000n, clamped: null });
    expect(mainnetDemoPriceFromLive('USDT', 1.0000001)).toEqual({ usdMicros: 1_050_000n, clamped: 'ceiling' });
    expect(mainnetDemoPriceFromLive('USDT', 2)).toEqual({ usdMicros: 1_050_000n, clamped: 'ceiling' });
  });

  it.each([[0], [-1], [Number.NaN], [Number.POSITIVE_INFINITY], ['2144.57'], [null], [undefined]])('refuses %s', (usd) => {
    expect(mainnetDemoPriceFromLive('ETH', usd)).toBeNull();
    expect(mainnetDemoPriceFromLive('S', usd)).toBeNull();
    expect(mainnetDemoPriceFromLive('USDT', usd)).toBeNull();
  });
});

describe('parseMainnetDemoPrices', () => {
  it('accepts a live book, a mixed book and the fixed book', () => {
    expect(parseMainnetDemoPrices(LIVE, NOW)).toEqual(LIVE);
    const mixed = { atMs: NOW, assets: { ...LIVE.assets, XLM: { usdMicros: '1000000', source: 'fixed' } } };
    expect(parseMainnetDemoPrices(mixed, NOW)).toEqual(mixed);
    expect(parseMainnetDemoPrices(fixedMainnetDemoPrices(), NOW)).toEqual(fixedMainnetDemoPrices());
  });

  it('accepts SOL and SUI live at exactly their band’s ends, and fixed at their ceilings', () => {
    for (const [SOL, SUI] of [
      ['35000000', '300000'],
      ['300000000', '3000000'],
    ]) {
      const book = { atMs: NOW, assets: { ...LIVE.assets, SOL: { usdMicros: SOL, source: 'live' }, SUI: { usdMicros: SUI, source: 'live' } } };
      expect(parseMainnetDemoPrices(book, NOW)).toEqual(book);
    }
    const onlySolSuiFixed = { atMs: NOW, assets: { ...LIVE.assets, SOL: FIXED_SOL, SUI: FIXED_SUI } };
    expect(parseMainnetDemoPrices(onlySolSuiFixed, NOW)).toEqual(onlySolSuiFixed);
  });

  it('accepts S and USDT live at exactly their band’s ends, and fixed at their ceilings', () => {
    for (const [S, USDT] of [
      ['8000', '950000'],
      ['150000', '1050000'],
    ]) {
      const book = { atMs: NOW, assets: { ...LIVE.assets, S: { usdMicros: S, source: 'live' }, USDT: { usdMicros: USDT, source: 'live' } } };
      expect(parseMainnetDemoPrices(book, NOW)).toEqual(book);
    }
    const onlySUsdtFixed = { atMs: NOW, assets: { ...LIVE.assets, S: FIXED_S, USDT: FIXED_USDT } };
    expect(parseMainnetDemoPrices(onlySUsdtFixed, NOW)).toEqual(onlySUsdtFixed);
  });

  const withAsset = (asset: string, entry: unknown) => ({ atMs: NOW, assets: { ...LIVE.assets, [asset]: entry } });
  it.each<[string, unknown]>([
    ['not an object', 'x'],
    ['no assets', { atMs: NOW }],
    ['an extra key', { ...LIVE, extra: 1 }],
    ['an extra asset', { atMs: NOW, assets: { ...LIVE.assets, BTC: { usdMicros: '1', source: 'live' } } }],
    ['a missing asset', { atMs: NOW, assets: { ...SIX_ASSETS, S: LIVE.assets.S } }],
    ['a four-asset book (an API before M3a)', LIVE_PAGE],
    ['a four-asset fixed book', { atMs: null, assets: LIVE_PAGE.assets }],
    ['a six-asset book (an API before S and USDT)', LIVE_SIX],
    ['a six-asset fixed book', { atMs: null, assets: { ...SIX_ASSETS, ...Object.fromEntries(Object.keys(SIX_ASSETS).map((a) => [a, fixedMainnetDemoPrices().assets[a as 'ETH']])) } }],
    ['S live under the floor ($0.007999)', withAsset('S', { usdMicros: '7999', source: 'live' })],
    ['S live over the ceiling ($0.150001)', withAsset('S', { usdMicros: '150001', source: 'live' })],
    ['USDT live under the floor ($0.949999)', withAsset('USDT', { usdMicros: '949999', source: 'live' })],
    ['USDT live over the ceiling ($1.050001)', withAsset('USDT', { usdMicros: '1050001', source: 'live' })],
    ['S fixed at a price that isn’t the ceiling', withAsset('S', { usdMicros: '25935', source: 'fixed' })],
    ['USDT fixed at a price that isn’t the ceiling', withAsset('USDT', { usdMicros: '1000000', source: 'fixed' })],
    ['S at USDT’s price (a swapped entry)', withAsset('S', LIVE.assets.USDT)],
    ['a live S with no time', { atMs: null, assets: { ...fixedMainnetDemoPrices().assets, S: LIVE.assets.S } }],
    ['a live USDT with no time', { atMs: null, assets: { ...fixedMainnetDemoPrices().assets, USDT: LIVE.assets.USDT } }],
    ['a WETH entry (WETH is priced as ETH, never on its own)', { atMs: NOW, assets: { ...LIVE.assets, WETH: LIVE.assets.ETH } }],
    ['a wS entry (wS is priced as S, never on its own)', { atMs: NOW, assets: { ...LIVE.assets, wS: LIVE.assets.S } }],
    ['SOL live under the floor ($34.999999)', withAsset('SOL', { usdMicros: '34999999', source: 'live' })],
    ['SOL live over the ceiling ($300.000001)', withAsset('SOL', { usdMicros: '300000001', source: 'live' })],
    ['SUI live under the floor ($0.299999)', withAsset('SUI', { usdMicros: '299999', source: 'live' })],
    ['SUI live over the ceiling ($3.000001)', withAsset('SUI', { usdMicros: '3000001', source: 'live' })],
    ['SOL fixed at a price that isn’t the ceiling', withAsset('SOL', { usdMicros: '56112000', source: 'fixed' })],
    ['SUI fixed at a price that isn’t the ceiling', withAsset('SUI', { usdMicros: '300000', source: 'fixed' })],
    ['a live SOL with no time', { atMs: null, assets: { ...fixedMainnetDemoPrices().assets, SOL: LIVE.assets.SOL } }],
    ['a live SUI with no time', { atMs: null, assets: { ...fixedMainnetDemoPrices().assets, SUI: LIVE.assets.SUI } }],
    ['a live price above the band', withAsset('ETH', { usdMicros: '8000000001', source: 'live' })],
    ['a live price below the band', withAsset('ETH', { usdMicros: '999999999', source: 'live' })],
    ['a fixed price that isn’t the table’s', withAsset('XLM', { usdMicros: '900000', source: 'fixed' })],
    ['an unknown source', withAsset('XLM', { usdMicros: '155400', source: 'oracle' })],
    ['a number price', withAsset('XLM', { usdMicros: 155400, source: 'live' })],
    ['a non-canonical price', withAsset('XLM', { usdMicros: '0155400', source: 'live' })],
    ['a negative price', withAsset('XLM', { usdMicros: '-1', source: 'live' })],
    ['a price with a decimal point', withAsset('XLM', { usdMicros: '155400.5', source: 'live' })],
    ['a live book with no time', { atMs: null, assets: LIVE.assets }],
    ['a fixed book with a time', { atMs: NOW, assets: fixedMainnetDemoPrices().assets }],
    ['a time in the future', { atMs: NOW + 120_000, assets: LIVE.assets }],
    ['a time past the age limit', { atMs: NOW - MAINNET_DEMO_LIVE_MAX_AGE_MS - 1, assets: LIVE.assets }],
    ['a non-integer time', { atMs: NOW + 0.5, assets: LIVE.assets }],
  ])('refuses %s', (_name, raw) => {
    expect(parseMainnetDemoPrices(raw, NOW)).toBeNull();
  });

  it('skips only the time checks with nowMs null, for the approval popup', () => {
    const old = { atMs: NOW - MAINNET_DEMO_LIVE_MAX_AGE_MS - 1, assets: LIVE.assets };
    expect(parseMainnetDemoPrices(old, null)).toEqual(old);
    expect(parseMainnetDemoPrices({ atMs: NOW, assets: { ...LIVE.assets, ETH: { usdMicros: '9000000000', source: 'live' } } }, null)).toBeNull();
  });

  it('accepts the age limit itself', () => {
    expect(parseMainnetDemoPrices({ atMs: NOW - MAINNET_DEMO_LIVE_MAX_AGE_MS, assets: LIVE.assets }, NOW)).not.toBeNull();
  });
});

describe('the page’s four-asset view', () => {
  const fixed = fixedMainnetDemoPrices();
  const fixedPage = { atMs: null, assets: { ETH: fixed.assets.ETH, XLM: fixed.assets.XLM, USDC: fixed.assets.USDC, EURC: fixed.assets.EURC } };
  /** Every price fixed but SOL or SUI: a book whose only live prices the page isn't told about. */
  const onlySolSuiLive = { atMs: NOW, assets: { ...fixed.assets, SOL: LIVE.assets.SOL, SUI: LIVE.assets.SUI } };
  /** Every price fixed but S and USDT. */
  const onlySonicLive = { atMs: NOW, assets: { ...fixed.assets, S: LIVE.assets.S, USDT: LIVE.assets.USDT } };
  const mixed = { atMs: NOW, assets: { ...fixed.assets, XLM: LIVE.assets.XLM, SOL: LIVE.assets.SOL } };

  it('is the four entries, with the book’s time when any of the four is live', () => {
    expect(mainnetDemoPagePrices(LIVE)).toEqual(LIVE_PAGE);
    expect(mainnetDemoPagePrices(fixed)).toEqual(fixedPage);
    expect(mainnetDemoPagePrices(mixed)).toEqual({ atMs: NOW, assets: { ...fixedPage.assets, XLM: LIVE.assets.XLM } });
    expect(Object.keys(mainnetDemoPagePrices(LIVE).assets)).toEqual(['ETH', 'XLM', 'USDC', 'EURC']);
  });

  it('carries no time when only SOL or SUI is live (the page sees an all-fixed book)', () => {
    expect(parseMainnetDemoPrices(onlySolSuiLive, NOW)).not.toBeNull();
    expect(mainnetDemoPagePrices(onlySolSuiLive)).toEqual(fixedPage);
    expect(mainnetDemoPagePrices({ atMs: NOW, assets: { ...fixed.assets, SOL: LIVE.assets.SOL } }).atMs).toBeNull();
    expect(mainnetDemoPagePrices({ atMs: NOW, assets: { ...fixed.assets, SUI: LIVE.assets.SUI } }).atMs).toBeNull();
  });

  it('carries no time when only S or USDT is live', () => {
    expect(parseMainnetDemoPrices(onlySonicLive, NOW)).not.toBeNull();
    expect(mainnetDemoPagePrices(onlySonicLive)).toEqual(fixedPage);
    expect(mainnetDemoPagePrices({ atMs: NOW, assets: { ...fixed.assets, S: LIVE.assets.S } }).atMs).toBeNull();
    expect(mainnetDemoPagePrices({ atMs: NOW, assets: { ...fixed.assets, USDT: LIVE.assets.USDT } }).atMs).toBeNull();
  });

  it.each<[string, MainnetDemoPriceBook]>([
    ['live', LIVE],
    ['fixed', fixed],
    ['mixed', mixed],
    ['live only in SOL and SUI', onlySolSuiLive],
    ['live only in S and USDT', onlySonicLive],
  ])('of a %s book passes parseMainnetDemoPagePrices and a 0.9.0 SDK’s own check', (_name, book) => {
    const view = mainnetDemoPagePrices(book);
    expect(parseMainnetDemoPagePrices(view, null)).toEqual(view);
    expect(parseMainnetDemoPagePrices(view, NOW)).toEqual(view);
    expect(sdk090TakesMainnetDemoPrices(view)).toBe(true);
  });

  it('the whole book (and a six-asset one) fails the page’s check and a 0.9.0 SDK’s: why the page gets the view', () => {
    expect(parseMainnetDemoPagePrices(LIVE, null)).toBeNull();
    expect(parseMainnetDemoPagePrices(fixed, null)).toBeNull();
    expect(parseMainnetDemoPagePrices(LIVE_SIX, null)).toBeNull();
    expect(sdk090TakesMainnetDemoPrices(LIVE)).toBe(false);
    expect(sdk090TakesMainnetDemoPrices(fixed)).toBe(false);
    expect(sdk090TakesMainnetDemoPrices(LIVE_SIX)).toBe(false);
  });

  it('the page’s check keeps the band and the table: a lying view is refused', () => {
    expect(parseMainnetDemoPagePrices({ ...LIVE_PAGE, assets: { ...LIVE_PAGE.assets, ETH: { usdMicros: '9000000000', source: 'live' } } }, null)).toBeNull();
    expect(parseMainnetDemoPagePrices({ ...LIVE_PAGE, assets: { ...LIVE_PAGE.assets, XLM: { usdMicros: '900000', source: 'fixed' } } }, null)).toBeNull();
    expect(parseMainnetDemoPagePrices({ atMs: null, assets: LIVE_PAGE.assets }, null)).toBeNull();
    expect(parseMainnetDemoPagePrices({ ...LIVE_PAGE, atMs: NOW - MAINNET_DEMO_LIVE_MAX_AGE_MS - 1 }, NOW)).toBeNull();
  });
});

describe('usdMicrosToString', () => {
  it('shows every significant digit, at least two decimals, and rounds nothing', () => {
    expect(usdMicrosToString(2_251_798_500n)).toBe('2251.7985');
    expect(usdMicrosToString(1_050_000n)).toBe('1.05');
    expect(usdMicrosToString(155_400n)).toBe('0.1554');
    expect(usdMicrosToString(9_990_000n)).toBe('9.99');
    expect(usdMicrosToString(1_000_000n)).toBe('1.00');
    expect(usdMicrosToString(1_000_001n)).toBe('1.000001');
  });
});

describe('the valuation with a book', () => {
  it('values with the book: what the fixed table refuses passes at the market, and the cap still holds', () => {
    const atLive = capWei(2_251_798_500n);
    // $9.99 of ETH at the market is about four times what the fixed table allows.
    const ok = assessMainnetDemo(send(atLive), NOW, LIVE);
    expect(ok.ok).toBe(true);
    expect(ok.ok && ok.usdMicros).toBeLessThanOrEqual(MAINNET_DEMO.txCapUsdMicros);
    expect(assessMainnetDemo(send(atLive), NOW)).toMatchObject({ ok: false, reason: 'mainnet_demo_over_cap' });
    // One wei over the live cap is refused with that value.
    expect(assessMainnetDemo(send(atLive + 1n), NOW, LIVE)).toMatchObject({ ok: false, reason: 'mainnet_demo_over_cap', usdMicros: 9_990_001n });
  });

  it('holds the cap at the band’s edges: a feed can move the price within it, not the cap', () => {
    const floor: MainnetDemoPriceBook = { atMs: NOW, assets: { ...LIVE.assets, ETH: { usdMicros: MAINNET_DEMO_PRICE_BOUNDS.ETH.floorUsdMicros.toString(), source: 'live' } } };
    expect(assessMainnetDemo(send(capWei(1_000_000_000n)), NOW, floor).ok).toBe(true);
    expect(assessMainnetDemo(send(capWei(1_000_000_000n) + 1n), NOW, floor)).toMatchObject({ reason: 'mainnet_demo_over_cap' });
    expect(assessMainnetDemo(send(capWei(8_000_000_000n)), NOW, fixedMainnetDemoPrices()).ok).toBe(true);
    expect(assessMainnetDemo(send(capWei(8_000_000_000n) + 1n), NOW, fixedMainnetDemoPrices())).toMatchObject({ reason: 'mainnet_demo_over_cap' });
  });

  it('a request valued only with live prices doesn’t depend on the table’s expiry', () => {
    expect(assessMainnetDemo(send(10n ** 15n), AFTER_TABLE, LIVE).ok).toBe(true);
  });

  it('refuses with prices_stale when the whole table is in use and expired, or when a fixed price it needs has expired', () => {
    expect(assessMainnetDemo(send(1n), AFTER_TABLE, fixedMainnetDemoPrices())).toMatchObject({ ok: false, reason: 'mainnet_demo_prices_stale' });
    expect(assessMainnetDemo(send(1n), AFTER_TABLE)).toMatchObject({ ok: false, reason: 'mainnet_demo_prices_stale' });
    // ETH on the fixed table (a partial answer): a Base request leans on it for its fee and value.
    const mixed: MainnetDemoPriceBook = { atMs: NOW, assets: { ...LIVE.assets, ETH: { usdMicros: '8000000000', source: 'fixed' } } };
    expect(assessMainnetDemo(send(1n), AFTER_TABLE, mixed)).toMatchObject({ ok: false, reason: 'mainnet_demo_prices_stale' });
  });

  it('after the expiry, a book live only in SOL still refuses an ETH send as stale (its fixed ETH price is what it needs)', () => {
    const onlySol: MainnetDemoPriceBook = { atMs: NOW, assets: { ...fixedMainnetDemoPrices().assets, SOL: LIVE.assets.SOL } };
    expect(parseMainnetDemoPrices(onlySol, NOW)).not.toBeNull();
    // Not every asset is fixed, so the whole-table shortcut doesn't apply: the per-movement check is what refuses.
    expect(assessMainnetDemo(send(1n), AFTER_TABLE, onlySol)).toMatchObject({ ok: false, reason: 'mainnet_demo_prices_stale' });
    expect(assessMainnetDemo(send(10n ** 15n), AFTER_TABLE, { ...onlySol, assets: { ...onlySol.assets, SUI: LIVE.assets.SUI } })).toMatchObject({ ok: false, reason: 'mainnet_demo_prices_stale' });
    // Before the expiry the same book values the send at the fixed ETH price.
    expect(assessMainnetDemo(send(10n ** 15n), NOW, onlySol)).toMatchObject({ ok: true, usdMicros: 8_000_000n });
  });

  it('a mixed book before the table’s expiry is still valued', () => {
    const mixed: MainnetDemoPriceBook = { atMs: NOW, assets: { ...LIVE.assets, ETH: { usdMicros: '8000000000', source: 'fixed' } } };
    expect(assessMainnetDemo(send(10n ** 15n), NOW, mixed)).toMatchObject({ ok: true, usdMicros: 8_000_000n });
  });
});

describe('SOL and SUI prices enable nothing (M3a)', () => {
  // A Solana or Sui mainnet request is no approval subject at all yet (the port's names take only the test networks
  // until M3d and M3e; the type refuses it too, hence the casts), and the demo values no Solana or Sui request: a price
  // in the book changes neither. The bytes are real transactions (a plain SOL send, a plain SUI send), so what refuses
  // is demoNetworkOf, not a decode failure (a Solana subject's bytes are the transaction's message).
  const solanaSend = (network: 'devnet' | 'mainnet'): ApprovalSubject => ({ kind: 'solana_tx', chain: 'solana', address: SOLANA_USER, context: { solanaNetwork: network as never }, bytes: messageOf(PLAIN_LEGACY()) });
  const suiSend = (network: 'testnet' | 'mainnet'): ApprovalSubject => ({ kind: 'sui_tx', chain: 'sui', address: SUI_USER, context: { suiNetwork: network as never }, bytes: PLAIN_BYTES() });
  const onTestNetworks: [string, ApprovalSubject][] = [
    ['a plain SOL send on devnet', solanaSend('devnet')],
    ['a plain SUI send on testnet', suiSend('testnet')],
  ];

  it.each(onTestNetworks)('%s decodes, and at a live book with SOL and SUI is refused as no demo network', (_name, subject) => {
    expect(() => validateApprovalSubject(subject)).not.toThrow();
    const decoded = decodeApprovalRequest(subject);
    expect(demoNetworkOf(decoded)).toBeNull();
    expect(assessMainnetDemo(subject, NOW, LIVE)).toMatchObject({ ok: false, reason: 'mainnet_not_allowed', network: null });
    expect(assessMainnetDemo(subject, NOW, fixedMainnetDemoPrices())).toMatchObject({ ok: false, reason: 'mainnet_not_allowed', network: null });
  });

  it('the same sends naming mainnet: each is a demo network (Solana since M3d, Sui since M3e), valued under the cap', () => {
    expect(() => validateApprovalSubject(solanaSend('mainnet'))).not.toThrow();
    expect(demoNetworkOf(decodeApprovalRequest(solanaSend('mainnet')))).toEqual({ chain: 'solana', network: 'mainnet' });
    expect(assessMainnetDemo(solanaSend('mainnet'), NOW, LIVE)).toMatchObject({ ok: false, reason: 'mainnet_demo_over_cap' });
    expect(() => validateApprovalSubject(suiSend('mainnet'))).not.toThrow();
    expect(demoNetworkOf(decodeApprovalRequest(suiSend('mainnet')))).toEqual({ chain: 'sui', network: 'mainnet' });
    expect(assessMainnetDemo(suiSend('mainnet'), NOW, LIVE)).toMatchObject({ network: { chain: 'sui', network: 'mainnet' } });
  });
});

describe('the wire', () => {
  it('the prices event (this SDK’s check) carries the whole book or the four-asset view, and drops anything else', () => {
    // The six-asset book (an SDK side that never shipped) is no longer one this SDK takes.
    expect(parsePortEvent({ v: 1, event: 'mainnetDemoPrices', data: LIVE_SIX })).toBeNull();
    const { USDT: _u, ...seven } = LIVE.assets;
    expect(parsePortEvent({ v: 1, event: 'mainnetDemoPrices', data: { atMs: NOW, assets: seven } })).toBeNull();
    expect(parsePortEvent({ v: 1, event: 'mainnetDemoPrices', data: { atMs: NOW, assets: { ...LIVE.assets, S: { usdMicros: '150001', source: 'live' } } } })).toBeNull();
    expect(parsePortEvent({ v: 1, event: 'mainnetDemoPrices', data: LIVE_PAGE })).toEqual({ v: 1, event: 'mainnetDemoPrices', data: LIVE_PAGE });
    expect(parsePortEvent({ v: 1, event: 'mainnetDemoPrices', data: mainnetDemoPagePrices(fixedMainnetDemoPrices()) })).not.toBeNull();
    expect(parsePortEvent({ v: 1, event: 'mainnetDemoPrices', data: LIVE })).toEqual({ v: 1, event: 'mainnetDemoPrices', data: LIVE });
    expect(parsePortEvent({ v: 1, event: 'mainnetDemoPrices', data: fixedMainnetDemoPrices() })).not.toBeNull();
    // One of SOL and SUI missing, an odd price, an extra asset: dropped whole.
    const { SUI: _sui, ...five } = LIVE.assets;
    expect(parsePortEvent({ v: 1, event: 'mainnetDemoPrices', data: { atMs: NOW, assets: five } })).toBeNull();
    expect(parsePortEvent({ v: 1, event: 'mainnetDemoPrices', data: { atMs: NOW, assets: { ...LIVE_PAGE.assets, ETH: { usdMicros: '9000000000', source: 'live' } } } })).toBeNull();
    expect(parsePortEvent({ v: 1, event: 'mainnetDemoPrices', data: { atMs: NOW, assets: { ...LIVE.assets, SOL: { usdMicros: '400000000', source: 'live' } } } })).toBeNull();
    expect(parsePortEvent({ v: 1, event: 'mainnetDemoPrices', data: { atMs: NOW, assets: { ...LIVE.assets, BTC: LIVE.assets.ETH } } })).toBeNull();
  });

  it('an SDK is sent the whole book from 0.10.0 (both minimums), else the view a 0.9.0 SDK takes', () => {
    expect(MAINNET_DEMO_SOLSUI_PRICES_SDK_MIN).toBe('0.10.0');
    expect(MAINNET_DEMO_SONIC_SDK_MIN).toBe('0.10.0');
    for (const sdk of ['0.10.0', '0.10.1', '0.11.0', '1.0.0']) expect(mainnetDemoPricesForSdk(LIVE, sdk), sdk).toBe(LIVE);
    for (const sdk of ['0.9.0', '0.9.9', '0.8.0', '0.10.0-rc.1', '0.10', 'x', '', null, undefined]) {
      const sent = mainnetDemoPricesForSdk(LIVE, sdk);
      expect(sent, String(sdk)).toEqual(LIVE_PAGE);
      expect(sdk090TakesMainnetDemoPrices(sent), String(sdk)).toBe(true);
    }
    // The fixed table too: an older SDK still takes what it is sent.
    expect(sdk090TakesMainnetDemoPrices(mainnetDemoPricesForSdk(fixedMainnetDemoPrices(), '0.9.0'))).toBe(true);
    expect(sdk090TakesMainnetDemoPrices(mainnetDemoPricesForSdk(LIVE, '0.10.0'))).toBe(false);
  });

  it('this SDK is at the gate, so the vault sends it the whole book its check takes', () => {
    expect(sdkAtLeast(VERSION, MAINNET_DEMO_SOLSUI_PRICES_SDK_MIN)).toBe(true);
    expect(sdkAtLeast(VERSION, MAINNET_DEMO_SONIC_SDK_MIN)).toBe(true);
    expect(mainnetDemoPricesForSdk(LIVE, VERSION)).toBe(LIVE);
    expect(parsePortEvent({ v: 1, event: 'mainnetDemoPrices', data: mainnetDemoPricesForSdk(LIVE, VERSION) })).not.toBeNull();
  });

  it('a mainnet demo event with extra keys stays refused, so a vault can’t change that event’s shape under an old SDK', () => {
    expect(parsePortEvent({ v: 1, event: 'mainnetDemo', data: { evmChains: [8453], stellarNetworkPassphrase: 'Public Global Stellar Network ; September 2015', txCapUsdMicros: '9990000', pricesReviewedAt: '2026-11-06', pricesValidUntilMs: 1, prices: LIVE } })).toBeNull();
  });

  it('the approval request carries the book only as an object: its contents are the popup’s to check', () => {
    const request = (extra: Record<string, unknown>) => ({
      v: 1,
      t: 'hana:approve-request',
      id: 'ab'.repeat(16),
      appName: 'App',
      parentOrigin: 'https://app.test',
      kind: 'evm_tx',
      chain: 'evm',
      address: EVM_USER,
      bytes: Uint8Array.from(send(1n).bytes),
      context: { chainId: 8453 },
      position: 1,
      queued: 1,
      ...extra,
    });
    expect(parseWindowMessage(request({ demoPrices: LIVE }), ['hana:approve-request'])).not.toBeNull();
    expect(parseWindowMessage(request({}), ['hana:approve-request'])).not.toBeNull();
    expect(parseWindowMessage(request({ demoPrices: 'nope' }), ['hana:approve-request'])).toBeNull();
  });
});
