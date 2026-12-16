// The mainnet demo exception to D39 (docs/mainnet-demo-and-key-export-spec.md, D428, D429): a `pk_test_` app that Hana
// staff switched to `mainnet_demo` in a dev testnet env may sign on Base (8453) and Stellar's public network, and on
// Arbitrum (42161) once its reviewed entries are signed (D1127, D1131; below), one transaction at a time, only when
// Hana can value everything the transaction can move out and the total, fee included, is at most
// MAINNET_DEMO.txCapUsdMicros. The vault enforces it (vault/signing.ts) before any popup; the
// approval popup runs the same function on the bytes it decodes itself to show the value.
//
// Fail closed: a shape not listed here, an asset without a configured price, a contract not pinned here, or calldata
// that doesn't decode exactly as expected is refused. The decoders are the approval page's own (decode/), which
// accept only canonical encodings, so what is valued here is what the chain executes. A Sodax deposit is read by the
// shared Sodax reader (sodax-deposit.ts); this file maps what it can't read to the demo's refusals, and values the rest.
//
// SECURITY: a request is valued with a price book (mainnet-demo-prices.ts, D436): the reviewed, deliberately high table
// (a higher price makes the cap stricter), or live prices that the vault re-checked against the same band, floor to
// that table. The table is valid until `validUntilMs`; after that a request valued with any fixed price is refused until
// someone reviews and rebuilds. Live prices don't depend on that date. Nothing here reads a key or the network.
//
// SECURITY (piece F): a network the demo waits on a review for (DEMO_REVIEW_GATES: Arbitrum) is, until one of its
// Sodax entries in reviewed-programs.ts is live (signed and waiting on nothing), exactly what it was before: a request
// on it is `mainnet_not_allowed`, and the reader is given a listing without it, so a swap or bridge to it reads as one
// to a network the demo doesn't list. Once one is live, a swap or bridge that starts or ends on it also needs its entry
// of that reading live. The live entries are pinned data (a signed review is a code release), never D1, the API or a
// chain; Base and Stellar wait on nothing, as before.
import { type ApprovalSubject } from './approval.ts';
import { decodeFunctionData, parseFunctionSignature } from './decode/abi.ts';
import { DecodeError } from './decode/errors.ts';
import type { DecodedEvmTx } from './decode/evm.ts';
import { type DecodedApproval, decodeApprovalRequest } from './decode/request.ts';
import type { StellarTransaction } from './decode/stellar.ts';
import { from0xHex } from './bytes.ts';
import {
  SODAX,
  type SodaxBridge,
  type SodaxBridgeAsset,
  type SodaxDepositFacts,
  type SodaxDepositReading,
  type SodaxReceivers,
  type SodaxRoute,
  type SodaxSpokeDeposit,
  type SodaxNetworkId,
  type SodaxSpokeChain,
  type SodaxUnread,
  readSodaxEvmDeposit,
  readSodaxStellarDeposit,
  sodaxEvmNetwork,
  sodaxHubWalletOf as sodaxNetworkHubWalletOf,
  sodaxNetworkNamed,
} from './sodax-deposit.ts';
import { REVIEWED_PROGRAMS, isLiveReviewedCall } from './reviewed-programs.ts';
import { MAINNET_DEMO_BALANCE_ENDPOINTS, MAINNET_DEMO_EVM_CHAINS, MAINNET_DEMO_TX_CAP_USD_MICROS, STELLAR_MAINNET_PASSPHRASE } from './networks.ts';
import { MAINNET_DEMO_ASSETS, MAINNET_DEMO_PRICE_BOUNDS, type MainnetDemoAsset, type MainnetDemoPriceBook, fixedMainnetDemoPrices } from './mainnet-demo-prices.ts';

export { MAINNET_DEMO_ASSETS, MAINNET_DEMO_PRICE_BOUNDS, type MainnetDemoAsset, type MainnetDemoPriceBook, type MainnetDemoPriceEntry, type MainnetDemoPriceSource, fixedMainnetDemoPrices, parseMainnetDemoPrices } from './mainnet-demo-prices.ts';
export { sodaxHubWallet } from './sodax-deposit.ts';
export { type SodaxOwnAddressesOptions, sodaxOwnAddresses } from './sodax-own-addresses.ts';
export { REVIEWED_SODAX_LISTING } from './sodax-hub-assets.ts';

/**
 * The hub wallet of `address` on a Sodax network (sodax-deposit.ts sodaxHubWalletOf, by the network's id), or by the
 * family the demo first named them with: `'evm'` is Base (8453), the EVM network the demo first signed on (Arbitrum
 * is only ever `'arbitrum'`), and `'stellar'` is Stellar. Never used to read a request (the reader takes the
 * request's own network).
 */
export function sodaxHubWalletOf(network: SodaxNetworkId | SodaxSpokeChain, address: string): string {
  return sodaxNetworkHubWalletOf(network === 'evm' ? 'base' : network, address);
}

/** USD in millionths of a dollar. */
export type UsdMicros = bigint;

export interface DemoAsset {
  readonly symbol: string;
  readonly decimals: number;
  /** The fixed table's USD price per whole unit, in micros: the band's ceiling (a request is valued with a book). */
  readonly priceUsdMicros: UsdMicros;
  /** The asset's Sodax hub asset on Sonic (what a Sodax deposit's hub calls must spend), when Sodax lists it. */
  readonly sodaxHubAsset?: string;
}

export interface DemoEvmChain {
  readonly chainId: number;
  readonly name: string;
  readonly native: DemoAsset;
  /** ERC-20 tokens by EIP-55 address. */
  readonly tokens: Readonly<Record<string, DemoAsset>>;
  /** Sodax's spoke asset manager (EIP-55). */
  readonly sodaxAssetManager: string;
  /** The public RPC the approval popup reads the balance from (never the partner's). */
  readonly balanceRpc: string;
}

export interface DemoStellar {
  readonly networkPassphrase: string;
  readonly native: DemoAsset & { readonly assetContract: string };
  /** Classic assets by `CODE:ISSUER`, each with its Stellar asset contract (C…). */
  readonly assets: Readonly<Record<string, DemoAsset & { readonly assetContract: string }>>;
  readonly sodaxAssetManager: string;
  /** Horizon, where the approval popup reads the balance. */
  readonly horizon: string;
}

/**
 * The reviewed config (identifiers 2026-11-06, from Circle's USDC contract addresses page and @sodax/sdk 2.2.0's
 * packaged config, pinned by test/mainnet-demo.test.ts; Arbitrum's from the same sources and the chain, 2026-12-16;
 * prices re-checked against the market 2026-12-14). The fixed prices are above the market on purpose. The fixed table
 * is what is used when no live price can be. `evm` is every EVM network the demo may ever sign on: Arbitrum is on only
 * once its review is signed (mainnetDemoEvmChains).
 */
export const MAINNET_DEMO = Object.freeze({
  reviewedAt: '2026-12-14',
  /** 45 days after the review: then every demo request is refused (`mainnet_demo_prices_stale`). */
  validUntilMs: Date.UTC(2027, 0, 28),
  /** At most $9.99 per transaction, fee included (the user: "limit funds to <$10"). */
  txCapUsdMicros: MAINNET_DEMO_TX_CAP_USD_MICROS,
  /** The approval popup warns when the wallet holds more than this (a warning, never a block). */
  balanceWarnUsdMicros: 10_000_000n,
  /** Sodax's intents contract on the hub (Sonic): the shared reader's (sodax-deposit.ts SODAX). */
  sodaxIntents: SODAX.intents,
  /**
   * Sodax's USDC ⇄ USDC bridge between Base and Stellar, as the shared reader pins it (sodax-deposit.ts SODAX, from
   * @sodax/sdk 2.2.0's packaged config, pinned by test/mainnet-demo.test.ts): the sodaUSDC vault, the hub asset manager,
   * and the two USDC hub assets with their spoke decimals. The demo's bridge reading takes any two vault members on
   * different listed networks (Arbitrum's USDC too, once Arbitrum is in the demo), checked by the shared reader. A bridge of anything else is refused, and a Sodax redeploy
   * of any of these fails closed.
   */
  sodaxBridge: Object.freeze({
    vault: SODAX.bridge.vault,
    hubAssetManager: SODAX.bridge.hubAssetManager,
    /** Sodax's hub wallet factory on Sonic, which a user's hub wallet derives from (sodaxHubWallet). */
    hubWalletFactory: SODAX.hubWalletFactory,
    usdc: SODAX.bridge.usdc,
  }),
  evm: Object.freeze({
    8453: Object.freeze({
      chainId: 8453,
      name: 'Base',
      native: Object.freeze({ symbol: 'ETH', decimals: 18, priceUsdMicros: MAINNET_DEMO_PRICE_BOUNDS.ETH.ceilingUsdMicros, sodaxHubAsset: '0x70178089842be7f8e4726b33f0d1569db8021faa' }),
      tokens: Object.freeze({
        '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913': Object.freeze({ symbol: 'USDC', decimals: 6, priceUsdMicros: MAINNET_DEMO_PRICE_BOUNDS.USDC.ceilingUsdMicros, sodaxHubAsset: '0x72E852545B024ddCbc5b70C1bCBDAA025164259C' }),
        '0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42': Object.freeze({ symbol: 'EURC', decimals: 6, priceUsdMicros: MAINNET_DEMO_PRICE_BOUNDS.EURC.ceilingUsdMicros, sodaxHubAsset: '0x228615a4e0cb4cb1a8931605301661db2782adb8' }),
      }),
      sodaxAssetManager: SODAX.assetManagers.evm[8453] as string,
      balanceRpc: MAINNET_DEMO_BALANCE_ENDPOINTS.evm[8453] as string,
    }),
    // ETH and USDC only (Circle has no EURC on Arbitrum; USDT is out), at the same prices as Base's. USDC is Circle's
    // (its USDC contract addresses page, and Journear's token list); the hub assets are sodax-hub-assets.ts's, read from
    // the chain (the hub's `assetInfo`, both Sonic providers, 2026-12-16).
    42161: Object.freeze({
      chainId: 42161,
      name: 'Arbitrum',
      native: Object.freeze({ symbol: 'ETH', decimals: 18, priceUsdMicros: MAINNET_DEMO_PRICE_BOUNDS.ETH.ceilingUsdMicros, sodaxHubAsset: '0xDcd9578b51EF55239B6e68629D822A8D97C95b86' }),
      tokens: Object.freeze({
        '0xaf88d065e77c8cC2239327C5EDb3A432268e5831': Object.freeze({ symbol: 'USDC', decimals: 6, priceUsdMicros: MAINNET_DEMO_PRICE_BOUNDS.USDC.ceilingUsdMicros, sodaxHubAsset: '0xdB7BdA65c3a1C51D64dC4444e418684677334109' }),
      }),
      sodaxAssetManager: SODAX.assetManagers.evm[42161] as string,
      balanceRpc: MAINNET_DEMO_BALANCE_ENDPOINTS.evm[42161] as string,
    }),
  }) as Readonly<Record<number, DemoEvmChain>>,
  stellar: Object.freeze({
    networkPassphrase: STELLAR_MAINNET_PASSPHRASE,
    native: Object.freeze({ symbol: 'XLM', decimals: 7, priceUsdMicros: MAINNET_DEMO_PRICE_BOUNDS.XLM.ceilingUsdMicros, assetContract: 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA', sodaxHubAsset: '0x8ac68af223907fb1b893086601a3d99e00f2fa9d' }),
    assets: Object.freeze({
      'USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN': Object.freeze({
        symbol: 'USDC',
        decimals: 7,
        priceUsdMicros: MAINNET_DEMO_PRICE_BOUNDS.USDC.ceilingUsdMicros,
        assetContract: 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75',
        sodaxHubAsset: '0x348007B53F25A9A857aB8eA81ec9E3CCBCf440f2',
      }),
      'EURC:GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4ITNPP2': Object.freeze({
        symbol: 'EURC',
        decimals: 7,
        priceUsdMicros: MAINNET_DEMO_PRICE_BOUNDS.EURC.ceilingUsdMicros,
        assetContract: 'CDTKPWPLOURQA2SGTKTUQOWRCBZEORB4BWBOMJ3D3ZTQQSGE5F6JBQLV',
        sodaxHubAsset: '0x93d5d2382f302fa78350c18b4df3ee0bd09b3945',
      }),
    }),
    sodaxAssetManager: SODAX.assetManagers.stellar,
    horizon: MAINNET_DEMO_BALANCE_ENDPOINTS.stellar,
  }) as DemoStellar,
});

export { MAINNET_DEMO_BALANCE_ORIGINS } from './networks.ts';

/** One side of the USDC bridge (sodax-deposit.ts). */
export type DemoBridgeAsset = SodaxBridgeAsset;

/** A checked Sodax bridge, for the approval popup to say what it does (always 1:1; sodax-deposit.ts). */
export type DemoBridge = SodaxBridge;

/**
 * Who a bridge or a swap may deliver to (sodax-deposit.ts SodaxReceivers). `wallets`: the user's own addresses, which
 * the recipient must be (the vault always passes these, and they are compared in the encoded form the hub receives).
 * `'shown'`: only the popup, which holds the signing chain's address alone and shows the recipient; the vault has
 * already checked it. Omitted: a bridge or a swap is refused. Whichever is given, every Sodax deposit's spoke `to` must
 * be the signing address's own hub wallet (checked offline from the signing address, in both the vault and the popup).
 */
export type DemoBridgeRecipients = SodaxReceivers;

/** A checked Sodax swap, for the approval popup to say where its output goes. */
export interface DemoSwap {
  readonly toChain: DemoBridgeAsset['chainName'];
  /** On the destination chain: StrKey G… or EIP-55 0x…. */
  readonly recipient: string;
  /** The intent's minimum output as a decimal number ("1.234"), for the popup to show. Never checked against a value. */
  readonly minimumOutput: string;
  /** The symbol `minimumOutput` is in. */
  readonly outputSymbol: string;
}

/** What a deposit's hub calls do beyond spending the deposit: a bridge or a swap, each with its checked recipient. */
export type DemoRoute = { readonly bridge: DemoBridge } | { readonly swap: DemoSwap };

/** One thing a request can move out, valued. */
export interface DemoMovement {
  readonly what: 'fee' | 'send' | 'token' | 'approval' | 'deposit';
  readonly symbol: string;
  /** In the asset's smallest unit. */
  readonly amount: bigint;
  readonly usdMicros: UsdMicros;
}

export type DemoRefusalReason = 'mainnet_not_allowed' | 'mainnet_demo_unknown_call' | 'mainnet_demo_unpriced' | 'mainnet_demo_wrong_destination' | 'mainnet_demo_over_cap' | 'mainnet_demo_prices_stale';

export type DemoAssessment =
  | { readonly ok: true; readonly network: DemoNetwork; readonly usdMicros: UsdMicros; readonly capUsdMicros: UsdMicros; readonly movements: readonly DemoMovement[]; readonly bridge?: DemoBridge; readonly swap?: DemoSwap }
  | { readonly ok: false; readonly reason: DemoRefusalReason; readonly message: string; readonly network: DemoNetwork | null; readonly usdMicros?: UsdMicros };

/** The ids of Journear's reviewed Sodax entries that are live (signed and waiting on nothing), as built. */
export type DemoLiveEntries = readonly string[];

/** The live entries of this build (frozen): what turns on a demo network that waits on its review (DEMO_REVIEW_GATES). */
export const MAINNET_DEMO_LIVE_ENTRIES: DemoLiveEntries = Object.freeze(REVIEWED_PROGRAMS.filter((e) => isLiveReviewedCall(e)).map((e) => e.id));

/**
 * The demo's EVM networks that wait on Journear's review of their Sodax entries, by chain id: the Sodax network whose
 * entries (`sodax-{id}-swap`, `sodax-{id}-bridge`) must be live. Base isn't here: it signs as it always has.
 */
const DEMO_REVIEW_GATES: Readonly<Record<number, SodaxNetworkId>> = Object.freeze({ 42161: 'arbitrum' });

/** The gated network `chainId` is, if it waits on a review. */
const gateOf = (chainId: number): SodaxNetworkId | undefined => (Object.hasOwn(DEMO_REVIEW_GATES, chainId) ? DEMO_REVIEW_GATES[chainId] : undefined);
const entryLive = (network: SodaxNetworkId, reading: 'swap' | 'bridge', live: DemoLiveEntries): boolean => live.includes(`sodax-${network}-${reading}`);

/**
 * The EVM chains the demo signs on in this build, in MAINNET_DEMO's order: each of MAINNET_DEMO.evm that waits on no
 * review, and a gated one only while one of its entries is live in `live`.
 */
export function mainnetDemoEvmChains(live: DemoLiveEntries = MAINNET_DEMO_LIVE_ENTRIES): number[] {
  return Object.keys(MAINNET_DEMO.evm)
    .map(Number)
    .filter((id) => {
      const gate = gateOf(id);
      return gate === undefined || entryLive(gate, 'swap', live) || entryLive(gate, 'bridge', live);
    });
}

/**
 * The listing the demo reads Sodax deposits with (the shared reader's): MAINNET_DEMO with only the EVM chains on in
 * `live`. A network that isn't on is, for the reader, not a Sodax destination at all (as before the network was
 * added). With nothing live: Base and Stellar.
 */
export function mainnetDemoListing(live: DemoLiveEntries = MAINNET_DEMO_LIVE_ENTRIES): typeof MAINNET_DEMO {
  const on = mainnetDemoEvmChains(live);
  if (on.length === Object.keys(MAINNET_DEMO.evm).length) return MAINNET_DEMO;
  return Object.freeze({ ...MAINNET_DEMO, evm: Object.freeze(Object.fromEntries(on.map((id) => [id, MAINNET_DEMO.evm[id] as DemoEvmChain]))) as Readonly<Record<number, DemoEvmChain>> });
}

/**
 * What the vault tells the SDK about an app with the mainnet demo on (the `mainnetDemo` port event), so the page can
 * show it and its EVM provider lets exactly these chains through its early check. The vault stays the authority.
 */
export function mainnetDemoState(live: DemoLiveEntries = MAINNET_DEMO_LIVE_ENTRIES): { evmChains: number[]; stellarNetworkPassphrase: string; txCapUsdMicros: string; pricesReviewedAt: string; pricesValidUntilMs: number } {
  return {
    evmChains: mainnetDemoEvmChains(live),
    stellarNetworkPassphrase: MAINNET_DEMO.stellar.networkPassphrase,
    txCapUsdMicros: MAINNET_DEMO.txCapUsdMicros.toString(),
    pricesReviewedAt: MAINNET_DEMO.reviewedAt,
    pricesValidUntilMs: MAINNET_DEMO.validUntilMs,
  };
}

/** The demo network a request is for. */
export type DemoNetwork = { readonly chain: 'evm'; readonly chainId: number } | { readonly chain: 'stellar'; readonly network: 'pubnet' };

/** `ceil(amount × price / 10^decimals)`: an asset amount in USD micros, rounded up (never under). */
export function usdOf(amount: bigint, asset: Pick<DemoAsset, 'decimals' | 'priceUsdMicros'>): UsdMicros {
  if (amount <= 0n) return 0n;
  const scale = 10n ** BigInt(asset.decimals);
  return (amount * asset.priceUsdMicros + scale - 1n) / scale;
}

const isDemoSymbol = (s: string): s is MainnetDemoAsset => (MAINNET_DEMO_ASSETS as readonly string[]).includes(s);

/** `asset` at the price the book gives it. An asset the book doesn't price is refused, not valued at the table's. */
export function pricedDemoAsset<A extends DemoAsset>(asset: A, prices: MainnetDemoPriceBook): A {
  if (!isDemoSymbol(asset.symbol)) return unpriced(`the asset ${asset.symbol}`);
  return { ...asset, priceUsdMicros: BigInt(prices.assets[asset.symbol].usdMicros) };
}

/** What a request's movements are valued with. */
type Valuer = (amount: bigint, asset: DemoAsset) => UsdMicros;

/** `$9.99`, `$12.40`, `$0.01` (rounded up to the cent; never shows less than it is). */
export function formatUsd(micros: UsdMicros): string {
  const cents = (micros + 9_999n) / 10_000n;
  return `$${(cents / 100n).toString()}.${(cents % 100n).toString().padStart(2, '0')}`;
}

export const MAINNET_DEMO_RULE = `Journear’s mainnet demo signs at most ${formatUsd(MAINNET_DEMO.txCapUsdMicros)} per transaction, on Base, Arbitrum and Stellar only`;

class Refusal extends Error {
  constructor(
    readonly reason: Exclude<DemoRefusalReason, 'mainnet_demo_over_cap' | 'mainnet_demo_prices_stale' | 'mainnet_not_allowed'>,
    message: string,
  ) {
    super(message);
  }
}
const unknownCall = (why: string): never => {
  throw new Refusal('mainnet_demo_unknown_call', `Journear can’t tell how much this moves (${why}), so the mainnet demo won’t sign it`);
};
const wrongDestination = (why: string): never => {
  throw new Refusal('mainnet_demo_wrong_destination', `This sends funds somewhere other than your own wallet (${why}), so the mainnet demo won’t sign it`);
};
const unpriced = (what: string): never => {
  throw new Refusal('mainnet_demo_unpriced', `Journear has no price for ${what}, so the mainnet demo won’t sign it`);
};

const eq = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

// ---- the Sodax deposit, read by the shared reader (sodax-deposit.ts) ----

/** What the reader couldn't read, as the demo's refusal (same reason, same words); `malformed` as before: no words. */
function refuse(r: SodaxUnread): never {
  switch (r.reason) {
    case 'unknown_call':
      return unknownCall(r.why);
    case 'wrong_destination':
      return wrongDestination(r.why);
    case 'unlisted_asset':
      return unpriced(r.why);
    case 'malformed':
      throw new Error('malformed Sodax deposit');
  }
}

/** The demo's description of a route: a bridge as read, a swap's recipient and minimum only. */
function demoRoute(route: SodaxRoute): DemoRoute {
  if ('bridge' in route) return { bridge: route.bridge };
  const { toChain, recipient, minimumOutput, outputSymbol } = route.swap;
  return { swap: { toChain, recipient, minimumOutput, outputSymbol } };
}

/** A deposit's spoke side, for the hub wallet and intent checks (sodax-deposit.ts). */
export type DemoSpokeDeposit = SodaxSpokeDeposit;

/** What an assessment knows about a bridge or swap: who may receive one, and the one it found. */
interface BridgeContext {
  readonly recipients: DemoBridgeRecipients | undefined;
  /** The request's signing address, which every Sodax deposit's hub wallet must derive from. */
  readonly signer: string;
  /** The server-corrected time. */
  readonly nowMs: number;
  /** MAINNET_DEMO with only the networks on in this assessment (mainnetDemoListing). */
  readonly listing: typeof MAINNET_DEMO;
  /** The live reviewed entries a gated network's swap or bridge needs (checkRouteGates). */
  readonly live: DemoLiveEntries;
  found: DemoRoute | null;
}

/**
 * A read deposit, or the demo's refusal; at most one bridge or swap per request, so the popup can describe all of it.
 * `from` is the name of the network the deposit is made on.
 */
function readDeposit<A extends DemoAsset>(ctx: BridgeContext, reading: SodaxDepositReading<A>, from: string | undefined): SodaxDepositFacts<A> {
  if (reading.kind === 'unread') return refuse(reading);
  if (reading.kind === 'not_sodax') return unknownCall('a Sodax call other than a deposit');
  if (reading.kind !== 'deposit') {
    if (ctx.found) unknownCall('more than one bridge or swap in a request');
    if (reading.kind === 'bridge') checkRouteGates(ctx, 'bridge', reading.bridge.fromChain, reading.bridge.toChain);
    else checkRouteGates(ctx, 'swap', from, reading.swap.toChain);
    ctx.found = demoRoute(reading.kind === 'bridge' ? { bridge: reading.bridge } : { swap: reading.swap });
  }
  return reading;
}

/**
 * A swap or bridge that starts or ends on a gated network (DEMO_REVIEW_GATES) only once that network's entry of the
 * same reading is live: refused otherwise, in the words the reader uses for a network the demo doesn't list. Both
 * ends are checked; an end on a network that waits on no review needs nothing. A network that isn't named is refused.
 */
function checkRouteGates(ctx: BridgeContext, reading: 'swap' | 'bridge', from: string | undefined, to: string): void {
  const gated = (name: string | undefined): boolean => {
    const n = name === undefined ? undefined : sodaxNetworkNamed(name);
    if (!n) return true;
    const gate = n.kind === 'evm' ? gateOf(n.chainId) : undefined;
    return gate !== undefined && !entryLive(gate, reading, ctx.live);
  };
  if (gated(from)) unknownCall('a Sodax deposit on a chain Journear doesn’t list');
  if (gated(to)) {
    if (reading === 'swap') wrongDestination('a swap to a chain the demo doesn’t list');
    unknownCall('a bridge withdrawal that differs from the deposit');
  }
}

// ---- EVM ----

const fn = (sig: string) => parseFunctionSignature(sig);
const ERC20_TRANSFER = fn('transfer(address,uint256)');
const ERC20_TRANSFER_FROM = fn('transferFrom(address,address,uint256)');
const ERC20_APPROVE = fn('approve(address,uint256)');

function decodeOr(fnAbi: ReturnType<typeof fn>, data: Uint8Array, what: string) {
  try {
    return decodeFunctionData(fnAbi, data);
  } catch {
    return unknownCall(what);
  }
}

function assessEvm(tx: DecodedEvmTx, chain: DemoEvmChain, value: Valuer, ctx: BridgeContext): DemoMovement[] {
  const out: DemoMovement[] = [];
  const native = chain.native;
  out.push({ what: 'fee', symbol: native.symbol, amount: tx.maxFeeWei, usdMicros: value(tx.maxFeeWei, native) });
  if (tx.to === null) unknownCall('a contract creation');
  const data = from0xHex(tx.data);
  const to = tx.to as string;
  if (data.length === 0) {
    out.push({ what: 'send', symbol: native.symbol, amount: tx.value, usdMicros: value(tx.value, native) });
    return out;
  }
  // Sodax's spoke asset manager: a deposit of native ETH (value == amount) or of a priced token.
  if (eq(to, chain.sodaxAssetManager)) {
    const { asset, amount, extraNativeValue } = readDeposit(ctx, readSodaxEvmDeposit(tx, chain.chainId, ctx.signer, { listing: ctx.listing, receivers: ctx.recipients, nowMs: ctx.nowMs }), sodaxEvmNetwork(chain.chainId)?.name);
    out.push({ what: 'deposit', symbol: asset.symbol, amount, usdMicros: value(amount, asset) });
    // A native deposit's value is its amount (the reader checked); a token deposit's value is a send of its own.
    if (extraNativeValue > 0n) out.push({ what: 'send', symbol: native.symbol, amount: extraNativeValue, usdMicros: value(extraNativeValue, native) });
    return out;
  }
  // ERC-20 transfers and approvals of a priced token.
  const erc20 = [ERC20_TRANSFER, ERC20_TRANSFER_FROM, ERC20_APPROVE].find((f) => f.selector === tx.selector);
  if (!erc20) return unknownCall('a contract call Journear can’t read');
  const asset = tokenOf(chain, to);
  const args = decodeOr(erc20, data, 'a token call that doesn’t decode');
  const last = args[args.length - 1];
  const amount = last && (last.kind === 'uint' || last.kind === 'int') ? last.value : unknownCall('a malformed argument');
  out.push({ what: erc20 === ERC20_APPROVE ? 'approval' : 'token', symbol: asset.symbol, amount, usdMicros: value(amount, asset) });
  if (tx.value > 0n) out.push({ what: 'send', symbol: native.symbol, amount: tx.value, usdMicros: value(tx.value, native) });
  return out;
}

function tokenOf(chain: DemoEvmChain, address: string): DemoAsset {
  const hit = Object.entries(chain.tokens).find(([a]) => eq(a, address));
  return hit ? hit[1] : unpriced(`the token ${address}`);
}

// ---- Stellar ----

const STROOPS = (s: string): bigint => {
  if (!/^\d{1,20}$/u.test(s)) unknownCall('a malformed amount');
  return BigInt(s);
};

function stellarAsset(code: string): DemoAsset & { assetContract: string } {
  const s = MAINNET_DEMO.stellar;
  if (code === 'native') return s.native;
  return s.assets[code] ?? unpriced(`the asset ${code}`);
}

/** Operation `index`, the Sodax Stellar deposit, read by the shared reader (readSodaxStellarDeposit, which says what it accepts). */
function assessSodaxStellar(tx: StellarTransaction, networkPassphrase: string, index: number, signer: string, value: Valuer, ctx: BridgeContext): DemoMovement {
  const { asset: token, amount } = readDeposit(ctx, readSodaxStellarDeposit(tx, networkPassphrase, index, signer, { listing: ctx.listing, receivers: ctx.recipients, nowMs: ctx.nowMs, anotherRoute: ctx.found !== null }), SODAX.networks.find((n) => n.kind === 'stellar')?.name);
  return { what: 'deposit', symbol: token.symbol, amount, usdMicros: value(amount, token) };
}

function assessStellar(tx: StellarTransaction, networkPassphrase: string, signer: string, value: Valuer, ctx: BridgeContext): DemoMovement[] {
  const s = MAINNET_DEMO.stellar;
  const out: DemoMovement[] = [];
  const fee = STROOPS(tx.fee);
  out.push({ what: 'fee', symbol: s.native.symbol, amount: fee, usdMicros: value(fee, s.native) });
  for (const [index, op] of tx.operations.entries()) {
    switch (op.type) {
      case 'payment': {
        const a = stellarAsset(op.asset);
        const amount = STROOPS(op.amount);
        out.push({ what: 'send', symbol: a.symbol, amount, usdMicros: value(amount, a) });
        break;
      }
      case 'createAccount': {
        const amount = STROOPS(op.startingBalance);
        out.push({ what: 'send', symbol: s.native.symbol, amount, usdMicros: value(amount, s.native) });
        break;
      }
      case 'changeTrust':
        // Moves no funds (it reserves part of the account's own XLM); only for an asset Hana prices.
        stellarAsset(op.asset);
        break;
      case 'invokeHostFunction': {
        const hf = op.hostFunction;
        if (hf.type !== 'invokeContract' || hf.contract !== s.sodaxAssetManager) unknownCall('a Soroban call Journear can’t read');
        out.push(assessSodaxStellar(tx, networkPassphrase, index, signer, value, ctx));
        break;
      }
      default:
        unknownCall(`a ${op.type} operation`);
    }
  }
  return out;
}

// ---- the entry point ----

/**
 * The demo network a decoded request is for, or null when it names none of the demo's that are on in `live`
 * (another mainnet, a network waiting on its review, or none).
 */
export function demoNetworkOf(decoded: DecodedApproval, live: DemoLiveEntries = MAINNET_DEMO_LIVE_ENTRIES): DemoNetwork | null {
  const on = mainnetDemoEvmChains(live);
  if (decoded.kind === 'evm_tx') return Object.hasOwn(MAINNET_DEMO.evm, decoded.chainId) && on.includes(decoded.chainId) ? { chain: 'evm', chainId: decoded.chainId } : null;
  if (decoded.kind === 'eip712') return decoded.chainId !== null && MAINNET_DEMO_EVM_CHAINS.includes(decoded.chainId) && on.includes(decoded.chainId) ? { chain: 'evm', chainId: decoded.chainId } : null;
  if (decoded.kind === 'stellar_tx' || decoded.kind === 'stellar_auth_entry') {
    return decoded.networkPassphrase === MAINNET_DEMO.stellar.networkPassphrase ? { chain: 'stellar', network: 'pubnet' } : null;
  }
  return null;
}

/**
 * Whether the mainnet demo may sign this mainnet request, and what it can move, valued with `prices` (default: the
 * fixed table). `nowMs` is the server-corrected time, against which a fixed price's validity is checked: a request
 * valued with any expired fixed price is refused (`mainnet_demo_prices_stale`), one valued only with live prices is
 * not. Never throws: anything that doesn't decode is refused. `prices` is a book parseMainnetDemoPrices accepted.
 * `recipients` is who a Sodax bridge or swap may deliver to (DemoBridgeRecipients); without it both are refused.
 * `live` is the reviewed entries that are live (default: this build's, MAINNET_DEMO_LIVE_ENTRIES), which decide whether
 * a network waiting on its review (Arbitrum) is on; only tests pass another.
 */
export function assessMainnetDemo(subject: ApprovalSubject, nowMs: number, prices: MainnetDemoPriceBook = fixedMainnetDemoPrices(), recipients?: DemoBridgeRecipients, live: DemoLiveEntries = MAINNET_DEMO_LIVE_ENTRIES): DemoAssessment {
  let decoded: DecodedApproval;
  try {
    decoded = decodeApprovalRequest(subject);
  } catch (e) {
    return { ok: false, reason: 'mainnet_demo_unknown_call', network: null, message: `Journear can’t read this request (${e instanceof DecodeError ? e.message : 'malformed'})` };
  }
  const network = demoNetworkOf(decoded, live);
  if (!network) return { ok: false, reason: 'mainnet_not_allowed', network: null, message: MAINNET_DEMO_RULE };
  const expired = !(nowMs < MAINNET_DEMO.validUntilMs);
  const stale: DemoAssessment = {
    ok: false,
    reason: 'mainnet_demo_prices_stale',
    network,
    message: `Journear’s mainnet demo prices were last reviewed on ${MAINNET_DEMO.reviewedAt} and have expired: nothing is signed until they are reviewed`,
  };
  // With the whole table in use nothing is asked of the request first, as before live prices.
  if (expired && MAINNET_DEMO_ASSETS.every((a) => prices.assets[a].source === 'fixed')) return stale;
  const value: Valuer = (amount, asset) => usdOf(amount, pricedDemoAsset(asset, prices));
  const ctx: BridgeContext = { recipients, signer: subject.address, nowMs, listing: mainnetDemoListing(live), live, found: null };
  let movements: DemoMovement[];
  try {
    if (decoded.kind === 'evm_tx') movements = assessEvm(decoded.tx, MAINNET_DEMO.evm[decoded.chainId] as DemoEvmChain, value, ctx);
    else if (decoded.kind === 'stellar_tx') {
      if (decoded.envelope.envelope === 'fee_bump') unknownCall('a fee-bump transaction');
      movements = assessStellar(decoded.envelope.tx, decoded.networkPassphrase, subject.address, value, ctx);
    } else if (decoded.kind === 'eip712') movements = unknownCall('typed data, which can authorize token moves');
    else movements = unknownCall('a Soroban authorization');
  } catch (e) {
    if (e instanceof Refusal) return { ok: false, reason: e.reason, network, message: e.message };
    return { ok: false, reason: 'mainnet_demo_unknown_call', network, message: 'Journear can’t tell how much this moves, so the mainnet demo won’t sign it' };
  }
  // A mixed book after the table's expiry: refused only if this request leans on a fixed price.
  if (expired && movements.some((m) => isDemoSymbol(m.symbol) && prices.assets[m.symbol].source === 'fixed')) return stale;
  const usdMicros = movements.reduce((sum, m) => sum + m.usdMicros, 0n);
  const cap = MAINNET_DEMO.txCapUsdMicros;
  if (usdMicros > cap) {
    return {
      ok: false,
      reason: 'mainnet_demo_over_cap',
      network,
      usdMicros,
      message: `Journear’s mainnet demo signs at most ${formatUsd(cap)} per transaction; this one can move about ${formatUsd(usdMicros)}`,
    };
  }
  return { ok: true, network, usdMicros, capUsdMicros: cap, movements, ...ctx.found };
}
