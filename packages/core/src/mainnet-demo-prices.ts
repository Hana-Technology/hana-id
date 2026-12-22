// The mainnet demo's prices (D429 as amended by D436): the fixed table, the band a live price must stay in, how a
// market price becomes the price used, and the one strict check of a price book. No imports, so the API Worker takes
// it without the rest of core; the valuation that uses a book is `@hana-id/core/mainnet-demo`.
//
// SECURITY: the band is the whole trust placed in the price feed. A book is what the API answers, what the vault
// re-checks and values requests with, and what the approval popup shows; each of them runs parseMainnetDemoPrices, so
// a feed, a cache or an API that says anything outside the band changes nothing. The fixed table is the band's
// ceiling: the highest price, and so the strictest cap.
//
// SOL and SUI (M3a of Solana and Sui mainnet, D1137 point 4, D1167) are in the book so the demo can value Solana and
// Sui sends (M3c); a price alone enables nothing (no Solana or Sui mainnet request is signed before the Tech Lead's
// switch-on of the env's `demoSends` flags). S and USDT (Sonic mainnet) are in it the same way: a price alone signs
// nothing on Sonic, where the demo signs only in a build whose env manifest names it. The SDK's page gets the whole book from SDK 0.10.0
// (MAINNET_DEMO_SOLSUI_PRICES_SDK_MIN and MAINNET_DEMO_SONIC_SDK_MIN), and a four-asset view of it
// (mainnetDemoPagePrices) before that: a 0.9.0 SDK checks the `mainnetDemoPrices` event for exactly ETH, XLM, USDC and
// EURC and drops anything else.
//
// A price belongs to a price asset, never to a token's symbol: each token the demo lists names the asset it is valued
// at (`DemoAsset.priceAsset`, MAINNET_DEMO_SONIC_PRICE_ASSETS), so wS is valued at S's price and Sonic's WETH at ETH's.

/** The assets the mainnet demo can value: each listed token names one (its price asset). */
export const MAINNET_DEMO_ASSETS = Object.freeze(['ETH', 'XLM', 'USDC', 'EURC', 'SOL', 'SUI', 'S', 'USDT'] as const);
export type MainnetDemoAsset = (typeof MAINNET_DEMO_ASSETS)[number];

/**
 * The assets an SDK before 0.10.0 is told about (the `mainnetDemoPrices` port event): frozen at the four a 0.9.0 SDK's
 * check takes. SDK 0.10.0 and later get every asset (MAINNET_DEMO_ASSETS).
 */
export const MAINNET_DEMO_PAGE_ASSETS = Object.freeze(['ETH', 'XLM', 'USDC', 'EURC'] as const satisfies readonly MainnetDemoAsset[]);
export type MainnetDemoPageAsset = (typeof MAINNET_DEMO_PAGE_ASSETS)[number];

/**
 * The USD price a demo asset may be valued at, in micros (millionths of a dollar). The ceiling is the reviewed fixed
 * table; the floor is what a price feed can at worst talk the valuation down to.
 */
export const MAINNET_DEMO_PRICE_BOUNDS: Readonly<Record<MainnetDemoAsset, { readonly floorUsdMicros: bigint; readonly ceilingUsdMicros: bigint }>> = Object.freeze({
  ETH: Object.freeze({ floorUsdMicros: 1_000_000_000n, ceilingUsdMicros: 8_000_000_000n }),
  XLM: Object.freeze({ floorUsdMicros: 70_000n, ceilingUsdMicros: 1_000_000n }),
  USDC: Object.freeze({ floorUsdMicros: 950_000n, ceilingUsdMicros: 1_050_000n }),
  EURC: Object.freeze({ floorUsdMicros: 1_000_000n, ceilingUsdMicros: 1_350_000n }),
  // D1137 point 4: SOL $35 to $300, SUI $0.30 to $3.00.
  SOL: Object.freeze({ floorUsdMicros: 35_000_000n, ceilingUsdMicros: 300_000_000n }),
  SUI: Object.freeze({ floorUsdMicros: 300_000n, ceilingUsdMicros: 3_000_000n }),
  // The Tech Lead's ranges for Sonic (2026-12-21): S $0.008 to $0.15, USDT $0.95 to $1.05.
  S: Object.freeze({ floorUsdMicros: 8_000n, ceilingUsdMicros: 150_000n }),
  USDT: Object.freeze({ floorUsdMicros: 950_000n, ceilingUsdMicros: 1_050_000n }),
});

/**
 * The price asset of each Sonic mainnet (146) token the demo will list, by EIP-55 address (the token data on Journear's
 * list must name the same addresses): wS is S wrapped 1:1, and WETH on Sonic is valued as ETH, at ETH's price and band,
 * though it is only a claim on bridged ETH. `native` is the coin S. A request is read with these only in
 * the Sonic config (mainnetDemoWithSonic), behind the Sonic switch. A token with no issuer page is dropped here (its line) and from the token data together; dropping
 * USDT also drops its price asset.
 */
export const MAINNET_DEMO_SONIC_PRICE_ASSETS: Readonly<{ native: MainnetDemoAsset; tokens: Readonly<Record<string, MainnetDemoAsset>> }> = Object.freeze({
  native: 'S',
  tokens: Object.freeze({
    '0x039e2fB66102314Ce7b64Ce5Ce3E5183bc94aD38': 'S', // wS
    '0x29219dd400f2Bf60E5a23d13Be72B486D4038894': 'USDC',
    '0x6047828dc181963ba44974801FF68e538dA5eaF9': 'USDT',
    '0x50c42dEAcD8Fc9773493ED674b675bE577f2634b': 'ETH', // WETH
  }),
});

/** A live price is used at this percentage of the market (above it: the cap errs on the strict side). */
export const MAINNET_DEMO_LIVE_MARGIN_PERCENT = 105n;
/** A live price is refreshed once it is this old. */
export const MAINNET_DEMO_LIVE_FRESH_MS = 5 * 60_000;
/** A live price older than this is never used: the asset falls back to the fixed table. */
export const MAINNET_DEMO_LIVE_MAX_AGE_MS = 15 * 60_000;
/** How far ahead of the reader's clock a book's time may be (clock skew between Workers and the vault). */
const FUTURE_SKEW_MS = 60_000;

export type MainnetDemoPriceSource = 'live' | 'fixed';

export interface MainnetDemoPriceEntry {
  /** USD per whole unit, in micros, in decimal. */
  readonly usdMicros: string;
  readonly source: MainnetDemoPriceSource;
}

/** A book over `A`: the time and one entry per asset. */
interface PriceBookOf<A extends MainnetDemoAsset> {
  /** The oldest live price's time (ms), or null when every asset is on the fixed table. */
  readonly atMs: number | null;
  readonly assets: Readonly<Record<A, MainnetDemoPriceEntry>>;
}

/** The prices in force for every demo asset: what `GET /v1/app` answers as `mainnetDemoPrices`. */
export interface MainnetDemoPriceBook extends PriceBookOf<MainnetDemoAsset> {}

/**
 * The four-asset view of a book the vault sends the SDK's page (the `mainnetDemoPrices` port event): exactly what a
 * 0.9.0 SDK's check takes. Never used to value anything.
 */
export interface MainnetDemoPagePriceBook extends PriceBookOf<MainnetDemoPageAsset> {}

/** The fixed table as a book: what is used when no live price can be, and the strictest valuation. */
export function fixedMainnetDemoPrices(): MainnetDemoPriceBook {
  const assets = Object.fromEntries(MAINNET_DEMO_ASSETS.map((a) => [a, Object.freeze({ usdMicros: MAINNET_DEMO_PRICE_BOUNDS[a].ceilingUsdMicros.toString(), source: 'fixed' as const })]));
  return Object.freeze({ atMs: null, assets: Object.freeze(assets) as MainnetDemoPriceBook['assets'] });
}

/** Whether a price is within the band for `asset`. */
export const withinMainnetDemoBand = (asset: MainnetDemoAsset, usdMicros: bigint): boolean =>
  usdMicros >= MAINNET_DEMO_PRICE_BOUNDS[asset].floorUsdMicros && usdMicros <= MAINNET_DEMO_PRICE_BOUNDS[asset].ceilingUsdMicros;

/**
 * `ceil(usd × margin × 10^6)` in exact decimal arithmetic: a float multiplication could round a price down. `usd` is
 * positive and finite; its shortest decimal form is exactly what the JSON said.
 */
function microsWithMargin(usd: number): bigint {
  const m = /^(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/u.exec(String(usd));
  if (!m) throw new RangeError('not a decimal');
  const fraction = m[2] ?? '';
  // value = digits × 10^exponent; micros × 100 = value × margin × 10^6 × 100 / 100
  const digits = BigInt(`${m[1]}${fraction}`) * MAINNET_DEMO_LIVE_MARGIN_PERCENT;
  const exponent = Number(m[3] ?? 0) - fraction.length + 4;
  if (exponent >= 0) return digits * 10n ** BigInt(exponent);
  const scale = 10n ** BigInt(-exponent);
  return (digits + scale - 1n) / scale;
}

export interface LiveMainnetDemoPrice {
  readonly usdMicros: bigint;
  /** Which end of the band the value was pulled to, or null when it was inside. */
  readonly clamped: 'floor' | 'ceiling' | null;
}

/**
 * The price used for a market price: live × 1.05, rounded up to the micro, clamped to the asset's band. Null when
 * `usd` isn't a positive finite number (the caller then uses the fixed price for that asset).
 */
export function mainnetDemoPriceFromLive(asset: MainnetDemoAsset, usd: unknown): LiveMainnetDemoPrice | null {
  if (typeof usd !== 'number' || !Number.isFinite(usd) || usd <= 0) return null;
  const { floorUsdMicros: floor, ceilingUsdMicros: ceiling } = MAINNET_DEMO_PRICE_BOUNDS[asset];
  const micros = microsWithMargin(usd);
  if (micros < floor) return { usdMicros: floor, clamped: 'floor' };
  if (micros > ceiling) return { usdMicros: ceiling, clamped: 'ceiling' };
  return { usdMicros: micros, clamped: null };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const sameKeys = (v: Record<string, unknown>, keys: readonly string[]): boolean => {
  const present = Object.keys(v);
  return present.length === keys.length && keys.every((k) => Object.hasOwn(v, k));
};

/**
 * A price book, exactly as it may be, or null. Refused as a whole for any odd field: an unknown or missing asset or
 * key, a price that isn't a canonical positive decimal string, a live price outside the band, a fixed price that isn't
 * the table's, a live book with no time, a time ahead of `nowMs` or older than MAINNET_DEMO_LIVE_MAX_AGE_MS. `nowMs`
 * null skips the time checks (the approval popup: its clock is the device's, and the vault re-checks the age).
 */
export function parseMainnetDemoPrices(raw: unknown, nowMs: number | null): MainnetDemoPriceBook | null {
  return parseBook(raw, nowMs, MAINNET_DEMO_ASSETS);
}

/**
 * `next` with each asset it has only on the fixed table kept at `held`'s live price while that book is still within
 * MAINNET_DEMO_LIVE_MAX_AGE_MS: the API answers with the whole fixed table while it has just started, and the table's
 * price for S is several times the market. The book's time is the older of the two. Both are parsed books.
 */
export function keepLiveMainnetDemoPrices(next: MainnetDemoPriceBook, held: MainnetDemoPriceBook, nowMs: number): MainnetDemoPriceBook {
  const kept = MAINNET_DEMO_ASSETS.filter((a) => next.assets[a].source === 'fixed' && held.assets[a].source === 'live');
  if (kept.length === 0 || parseMainnetDemoPrices(held, nowMs) === null) return next;
  const atMs = Math.min(held.atMs as number, next.atMs ?? Number.POSITIVE_INFINITY);
  return Object.freeze({ atMs, assets: Object.freeze({ ...next.assets, ...Object.fromEntries(kept.map((a) => [a, held.assets[a]])) }) });
}

/**
 * The page's four-asset view, exactly as it may be, or null: parseMainnetDemoPrices' rules over MAINNET_DEMO_PAGE_ASSETS
 * (so a whole book is refused). What the `mainnetDemoPrices` port event's check runs.
 */
export function parseMainnetDemoPagePrices(raw: unknown, nowMs: number | null): MainnetDemoPagePriceBook | null {
  return parseBook(raw, nowMs, MAINNET_DEMO_PAGE_ASSETS);
}

/** What the `mainnetDemoPrices` port event carries: the whole book (SDK 0.10.0 and later) or its four-asset view. */
export type MainnetDemoPricesEvent = MainnetDemoPriceBook | MainnetDemoPagePriceBook;

/**
 * The `mainnetDemoPrices` event's check from SDK 0.10.0: the whole book (all eight assets) or the four-asset view (a
 * vault that predates the whole book), each exactly as it may be; anything else (a six-asset book, a book of five, an
 * odd field) is null.
 */
export function parseMainnetDemoPricesEvent(raw: unknown, nowMs: number | null): MainnetDemoPricesEvent | null {
  return parseMainnetDemoPrices(raw, nowMs) ?? parseMainnetDemoPagePrices(raw, nowMs);
}

/**
 * The page's view of a book: its four entries, and the book's time when any of the four is live, else null (a book
 * whose only live prices are SOL, SUI, S or USDT carries no time for the page). The book's time is its oldest live
 * price's, so it may be one of those: never newer than the four's own. Passes parseMainnetDemoPagePrices whenever
 * `book` passed parseMainnetDemoPrices.
 */
export function mainnetDemoPagePrices(book: MainnetDemoPriceBook): MainnetDemoPagePriceBook {
  const assets = Object.fromEntries(MAINNET_DEMO_PAGE_ASSETS.map((a) => [a, book.assets[a]])) as Record<MainnetDemoPageAsset, MainnetDemoPriceEntry>;
  const live = MAINNET_DEMO_PAGE_ASSETS.some((a) => book.assets[a].source === 'live');
  return Object.freeze({ atMs: live ? book.atMs : null, assets: Object.freeze(assets) });
}

function parseBook<A extends MainnetDemoAsset>(raw: unknown, nowMs: number | null, list: readonly A[]): PriceBookOf<A> | null {
  if (!isRecord(raw) || !sameKeys(raw, ['atMs', 'assets']) || !isRecord(raw.assets) || !sameKeys(raw.assets, list)) return null;
  let live = 0;
  const assets = {} as Record<A, MainnetDemoPriceEntry>;
  for (const asset of list) {
    const e = raw.assets[asset];
    if (!isRecord(e) || !sameKeys(e, ['usdMicros', 'source']) || typeof e.usdMicros !== 'string' || !/^[1-9]\d{0,15}$/u.test(e.usdMicros)) return null;
    const micros = BigInt(e.usdMicros);
    if (e.source === 'live') {
      if (!withinMainnetDemoBand(asset, micros)) return null;
      live += 1;
    } else if (e.source !== 'fixed' || micros !== MAINNET_DEMO_PRICE_BOUNDS[asset].ceilingUsdMicros) return null;
    assets[asset] = Object.freeze({ usdMicros: e.usdMicros, source: e.source });
  }
  const { atMs } = raw;
  if (live === 0) {
    if (atMs !== null) return null;
  } else {
    if (!Number.isSafeInteger(atMs) || (atMs as number) <= 0) return null;
    if (nowMs !== null && ((atMs as number) > nowMs + FUTURE_SKEW_MS || nowMs - (atMs as number) > MAINNET_DEMO_LIVE_MAX_AGE_MS)) return null;
  }
  return Object.freeze({ atMs: atMs as number | null, assets: Object.freeze(assets) });
}

/** Micros in dollars for a person or a page: `"2251.7985"`, `"1.05"`, at least two decimals, nothing rounded. */
export function usdMicrosToString(usdMicros: bigint): string {
  const whole = usdMicros / 1_000_000n;
  const fraction = (usdMicros % 1_000_000n).toString().padStart(6, '0').replace(/0{1,4}$/u, '');
  return `${whole.toString()}.${fraction.padEnd(2, '0')}`;
}
