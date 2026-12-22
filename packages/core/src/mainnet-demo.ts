// The mainnet demo exception to D39 (docs/mainnet-demo-and-key-export-spec.md, D428, D429): a `pk_test_` app that Hana
// staff switched to `mainnet_demo` in a dev testnet env may sign on Base (8453), Arbitrum (42161; D1131, D1143) and
// Stellar's public network, one transaction at a time, only when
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
// Arbitrum (piece F3) signs exactly as Base does, under the same cap and checks, its hub wallet and intents bound with
// its own relay id. That is the staff demo only: a partner app's reviewed card still needs Journear's signed review of
// the network's entries (reviewed-programs.ts), as does every deposit from Sui, even in the demo.
//
// Solana and Sui (stage A1 of Solana and Sui mainnet) are payout networks: a swap or the USDC bridge from Base,
// Arbitrum or Stellar may deliver SOL, SUI or USDC there, to the session's own Solana or Sui address, under the same
// cap (the deposit on the source chain is what is valued).
//
// Solana and Sui sends (stage A2, piece M3c): a plain SOL send, a USDC send on Solana, a plain SUI send and a USDC send
// on Sui are valued here (assessSolana, assessSui) under the same cap, each with the largest fee it can pay: on Solana
// 5,000 lamports (one signature; a compute-budget instruction is refused, so no priority fee) and, for a token send,
// the setup fee counted as SOLANA_TOKEN_SETUP_MAX_LAMPORTS always (it is not in the bytes); on Sui the gas budget (Sui
// never charges more; rebates are ignored). Only a request that claims mainnet is valued: one that claims devnet or
// testnet is no demo network. Since M3d (Solana) and M3e (Sui) the port takes `mainnet`, so an approval subject can
// name either; the vault lets one reach the demo's check only under the staff demo's rule (signing.ts).
import { type ApprovalSubject } from './approval.ts';
import { decodeFunctionData, parseFunctionSignature } from './decode/abi.ts';
import { DecodeError } from './decode/errors.ts';
import type { DecodedEvmTx } from './decode/evm.ts';
import { type DecodedApproval, UnreadSolanaDeposit, UnreadSuiDeposit, decodeApprovalRequest } from './decode/request.ts';
import { liveSolanaRoute } from './solana/sodax-entry.ts';
import { sodaxRouteTo } from './sodax-route.ts';
import { SOLANA_SODAX_NEEDS_DATA } from './solana/sodax-transaction.ts';
import { KNOWN_TOKENS, KNOWN_TOKENS_AWAITING_TECH_LEAD, type KnownTokenEntry } from './known-tokens.ts';
import { SODAX_HUB_DESTINATION, SODAX_NETWORKS, SODAX_USDT_VAULT_HUB_MEMBER, SODAX_USDT_VAULT_MEMBERS } from './sodax-networks.ts';
import { readSodaxSonicIntent } from './sodax-sonic-intent.ts';
import { SODAX_SONIC, SODAX_SONIC_TOKENS, type SodaxSonicAsset, sodaxSonicRouterWallet } from './sodax-sonic.ts';
import { SODAX_SONIC_BRIDGE_TOKENS, type SodaxSonicBridge, readSodaxSonicBridge } from './sodax-sonic-bridge.ts';
import type { StellarTransaction } from './decode/stellar.ts';
import type { OwnSpender } from './decode/summary.ts';
import { SODAX_SONIC_BRIDGE_READING } from './reviewed-programs.ts';
import type { SolanaCheckNetwork } from './solana/codec.ts';
import { SOLANA_TOKEN_SETUP_MAX_LAMPORTS } from './solana/token.ts';
import { suiGasRule } from './sui/codec.ts';
import { liveSuiRoute } from './sui/sodax.ts';
import { from0xHex } from './bytes.ts';
import {
  SODAX,
  SODAX_SOLANA,
  SODAX_SUI,
  paysOutOnSonic,
  readSodaxSolanaDeposit,
  readSodaxSuiDeposit,
  type SodaxBridge,
  type SodaxBridgeAsset,
  type SodaxDepositFacts,
  type SodaxDepositReading,
  type SodaxDestinationName,
  type SodaxHubListing,
  type SodaxPayoutListing,
  type SodaxSuiListing,
  type SodaxSuiWholeCoinAmount,
  type SodaxSwap,
  type SodaxReceivers,
  type SodaxRoute,
  type SodaxSpokeDeposit,
  type SodaxNetworkId,
  type SodaxSpokeChain,
  type SodaxUnread,
  readSodaxEvmDeposit,
  readSodaxStellarDeposit,
  sodaxHubWalletOf as sodaxNetworkHubWalletOf,
} from './sodax-deposit.ts';
import { MAINNET_DEMO_BALANCE_ENDPOINTS, MAINNET_DEMO_EVM_CHAINS, MAINNET_DEMO_TX_CAP_USD_MICROS, STELLAR_MAINNET_PASSPHRASE } from './networks.ts';
import { MAINNET_DEMO_ARBITRUM_SDK_MIN, MAINNET_DEMO_SOLSUI_PRICES_SDK_MIN, MAINNET_DEMO_SONIC_CHAIN_ID, MAINNET_DEMO_SONIC_SDK_MIN } from './demo-config.ts';
import { sdkAtLeast } from './support-id.ts';
import { MAINNET_DEMO_ASSETS, MAINNET_DEMO_PRICE_BOUNDS, MAINNET_DEMO_SONIC_PRICE_ASSETS, type MainnetDemoAsset, type MainnetDemoPriceBook, type MainnetDemoPricesEvent, fixedMainnetDemoPrices, mainnetDemoPagePrices } from './mainnet-demo-prices.ts';

export {
  MAINNET_DEMO_ASSETS,
  MAINNET_DEMO_PAGE_ASSETS,
  MAINNET_DEMO_PRICE_BOUNDS,
  MAINNET_DEMO_SONIC_PRICE_ASSETS,
  type MainnetDemoAsset,
  type MainnetDemoPageAsset,
  type MainnetDemoPagePriceBook,
  type MainnetDemoPriceBook,
  type MainnetDemoPriceEntry,
  type MainnetDemoPriceSource,
  type MainnetDemoPricesEvent,
  fixedMainnetDemoPrices,
  mainnetDemoPagePrices,
  parseMainnetDemoPagePrices,
  parseMainnetDemoPrices,
  parseMainnetDemoPricesEvent,
  usdMicrosToString,
} from './mainnet-demo-prices.ts';
export { sodaxHubWallet } from './sodax-deposit.ts';
export { type SodaxOwnAddressesOptions, sodaxOwnAddresses } from './sodax-own-addresses.ts';
export { REVIEWED_SODAX_LISTING } from './sodax-hub-assets.ts';
export { SODAX_SONIC_TOKENS, sodaxSonicRouterWallet } from './sodax-sonic.ts';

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
  /** What the approval window writes after an amount. Never used to price it: `priceAsset` is. */
  readonly symbol: string;
  /** The book's asset this is valued at (wS at S's price, Sonic's WETH at ETH's): MAINNET_DEMO_ASSETS. */
  readonly priceAsset: MainnetDemoAsset;
  readonly decimals: number;
  /** The fixed table's USD price per whole unit, in micros: the band's ceiling (a request is valued with a book). */
  readonly priceUsdMicros: UsdMicros;
  /** The asset's Sodax hub asset on Sonic (what a Sodax deposit's hub calls must spend), when Sodax lists it. */
  readonly sodaxHubAsset?: string;
  /**
   * Moved through Sodax only by its bridge (MAINNET_DEMO_SPOKE_USDT): a swap that spends it or pays it out is refused.
   * Sends and approvals of it are read as any priced token's.
   */
  readonly bridgeOnly?: true;
}

export interface DemoEvmChain {
  readonly chainId: number;
  readonly name: string;
  readonly native: DemoAsset;
  /** ERC-20 tokens by EIP-55 address. */
  readonly tokens: Readonly<Record<string, DemoAsset>>;
  /** Sodax's spoke asset manager (EIP-55). Sonic has none: Sodax's hub is there, and a swap from it is `sodaxIntents`'s. */
  readonly sodaxAssetManager?: string;
  /**
   * Sodax's intents contract, on Sonic only (sodax-sonic.ts SODAX_SONIC.intents): a swap from Sonic is a `createIntent`
   * on it (sodax-sonic-intent.ts), and an approval on this chain is read only with it as the spender.
   */
  readonly sodaxIntents?: string;
  /**
   * Sodax's wallet router, on Sonic only (sodax-sonic.ts SODAX_SONIC.walletRouter): a USDC bridge from Sonic is a
   * `route` on it (sodax-sonic-bridge.ts), and an approval of Sonic's USDC may name the signer's own router wallet.
   */
  readonly sodaxRouter?: string;
  /** The public RPC the approval popup reads the balance from (never the partner's), or a pair that must agree (Sonic). */
  readonly balanceRpc: string | readonly [string, string];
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
 * SUI, SOL and their listed tokens. Deposits and fees count toward the cap. A payout is valued only for
 * the swap floor, at the book's live price for its price asset.
 */
type PricedListedAsset = SodaxPayoutListing['native'] & { readonly priceUsdMicros: UsdMicros; readonly priceAsset: MainnetDemoAsset };
export interface DemoPayoutListing extends SodaxPayoutListing {
  readonly native: PricedListedAsset;
  readonly tokens: Readonly<Record<string, PricedListedAsset>>;
}

// The Tech Lead checked the Solana and Sui USDC identifiers against Circle's page on 2026-12-18: both match (D1175).
// Cleared: off the list awaiting the Tech Lead and on KNOWN_TOKENS.
/**
 * The reviewed config (identifiers 2026-11-06, from Circle's USDC contract addresses page and @sodax/sdk 2.2.0's
 * packaged config, except the Solana and Sui USDC identifiers, which are from @sodax/types 2.4.0 and the hub, pinned by test/mainnet-demo.test.ts; Arbitrum's from the same sources and the chain, 2026-12-16;
 * prices re-checked against the market 2026-12-14; SOL and SUI priced 2026-12-17 at their bands' ceilings, looked at
 * against the market 2026-12-16, under the same review date and expiry; S and USDT have bands from 2026-12-21, under the
 * same review date and expiry). The fixed prices are above the market on purpose. The fixed table is what is used when no
 * live price can be. `evm` is every EVM network the demo signs on. Base's and Arbitrum's USDT are not here: they join
 * only the Sonic config, each once its row is cleared (MAINNET_DEMO_SPOKE_USDT).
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
   * Sodax's USDC ⇄ USDC bridge, as the shared reader pins it (sodax-deposit.ts SODAX, from @sodax/sdk's packaged
   * config): Sui is a source under a live entry, Solana a payout member only.
   */
  sodaxBridge: Object.freeze({
    vault: SODAX.bridge.vault,
    hubAssetManager: SODAX.bridge.hubAssetManager,
    /** Sodax's hub wallet factory on Sonic, which a user's hub wallet derives from (sodaxHubWallet). */
    hubWalletFactory: SODAX.hubWalletFactory,
    // Solana's member is a spoke member of the reader's since piece M6b (its deposit reader). The demo reads a deposit
    // signed on Solana only behind its own live entry (assessSodaxSolana), so here it stays a member it delivers to.
    usdc: Object.freeze(SODAX.bridge.usdc.filter((m) => m.chain !== 'solana')),
    payoutUsdc: Object.freeze(SODAX.bridge.usdc.filter((m) => m.chain === 'solana')) as readonly SodaxBridgeAsset<'solana' | 'sui'>[],
  }),
  evm: Object.freeze({
    8453: Object.freeze({
      chainId: 8453,
      name: 'Base',
      native: Object.freeze({ symbol: 'ETH', priceAsset: 'ETH', decimals: 18, priceUsdMicros: MAINNET_DEMO_PRICE_BOUNDS.ETH.ceilingUsdMicros, sodaxHubAsset: '0x70178089842be7f8e4726b33f0d1569db8021faa' }),
      tokens: Object.freeze({
        '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913': Object.freeze({ symbol: 'USDC', priceAsset: 'USDC', decimals: 6, priceUsdMicros: MAINNET_DEMO_PRICE_BOUNDS.USDC.ceilingUsdMicros, sodaxHubAsset: '0x72E852545B024ddCbc5b70C1bCBDAA025164259C' }),
        '0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42': Object.freeze({ symbol: 'EURC', priceAsset: 'EURC', decimals: 6, priceUsdMicros: MAINNET_DEMO_PRICE_BOUNDS.EURC.ceilingUsdMicros, sodaxHubAsset: '0x228615a4e0cb4cb1a8931605301661db2782adb8' }),
      }),
      sodaxAssetManager: SODAX.assetManagers.evm[8453] as string,
      balanceRpc: MAINNET_DEMO_BALANCE_ENDPOINTS.evm[8453] as string,
    }),
    // ETH and USDC (Circle has no EURC on Arbitrum; its USDT joins under the Sonic switch only, MAINNET_DEMO_SPOKE_USDT),
    // at the same prices as Base's. USDC is Circle's
    // (its USDC contract addresses page, and Journear's token list); the hub assets are sodax-hub-assets.ts's, read from
    // the chain (the hub's `assetInfo`, both Sonic providers, 2026-12-16).
    42161: Object.freeze({
      chainId: 42161,
      name: 'Arbitrum',
      native: Object.freeze({ symbol: 'ETH', priceAsset: 'ETH', decimals: 18, priceUsdMicros: MAINNET_DEMO_PRICE_BOUNDS.ETH.ceilingUsdMicros, sodaxHubAsset: '0xDcd9578b51EF55239B6e68629D822A8D97C95b86' }),
      tokens: Object.freeze({
        '0xaf88d065e77c8cC2239327C5EDb3A432268e5831': Object.freeze({ symbol: 'USDC', priceAsset: 'USDC', decimals: 6, priceUsdMicros: MAINNET_DEMO_PRICE_BOUNDS.USDC.ceilingUsdMicros, sodaxHubAsset: '0xdB7BdA65c3a1C51D64dC4444e418684677334109' }),
      }),
      sodaxAssetManager: SODAX.assetManagers.evm[42161] as string,
      balanceRpc: MAINNET_DEMO_BALANCE_ENDPOINTS.evm[42161] as string,
    }),
  }) as Readonly<Record<number, DemoEvmChain>>,
  stellar: Object.freeze({
    networkPassphrase: STELLAR_MAINNET_PASSPHRASE,
    native: Object.freeze({ symbol: 'XLM', priceAsset: 'XLM', decimals: 7, priceUsdMicros: MAINNET_DEMO_PRICE_BOUNDS.XLM.ceilingUsdMicros, assetContract: 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA', sodaxHubAsset: '0x8ac68af223907fb1b893086601a3d99e00f2fa9d' }),
    assets: Object.freeze({
      'USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN': Object.freeze({
        symbol: 'USDC',
        priceAsset: 'USDC',
        decimals: 7,
        priceUsdMicros: MAINNET_DEMO_PRICE_BOUNDS.USDC.ceilingUsdMicros,
        assetContract: 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75',
        sodaxHubAsset: '0x348007B53F25A9A857aB8eA81ec9E3CCBCf440f2',
      }),
      'EURC:GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4ITNPP2': Object.freeze({
        symbol: 'EURC',
        priceAsset: 'EURC',
        decimals: 7,
        priceUsdMicros: MAINNET_DEMO_PRICE_BOUNDS.EURC.ceilingUsdMicros,
        assetContract: 'CDTKPWPLOURQA2SGTKTUQOWRCBZEORB4BWBOMJ3D3ZTQQSGE5F6JBQLV',
        sodaxHubAsset: '0x93d5d2382f302fa78350c18b4df3ee0bd09b3945',
      }),
    }),
    sodaxAssetManager: SODAX.assetManagers.stellar,
    horizon: MAINNET_DEMO_BALANCE_ENDPOINTS.stellar,
  }) as DemoStellar,
  // SOL and USDC by mint on Solana, SUI and USDC by coin type on Sui.
  solana: Object.freeze({
    native: Object.freeze({ symbol: 'SOL', priceAsset: 'SOL', decimals: 9, priceUsdMicros: MAINNET_DEMO_PRICE_BOUNDS.SOL.ceilingUsdMicros, sodaxHubAsset: '0x0c09e69a4528945de6d16c7e469dea6996fdf636' }),
    tokens: Object.freeze({
      EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: Object.freeze({ symbol: 'USDC', priceAsset: 'USDC', decimals: 6, priceUsdMicros: MAINNET_DEMO_PRICE_BOUNDS.USDC.ceilingUsdMicros, sodaxHubAsset: '0xC3f020057510ffE10Ceb882e1B48238b43d78a5e' }),
    }),
  }) as DemoPayoutListing,
  sui: Object.freeze({
    native: Object.freeze({ symbol: 'SUI', priceAsset: 'SUI', decimals: 9, priceUsdMicros: MAINNET_DEMO_PRICE_BOUNDS.SUI.ceilingUsdMicros, sodaxHubAsset: '0x4676b2a551b25c04e235553c1c81019337384673' }),
    tokens: Object.freeze({
      '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC': Object.freeze({ symbol: 'USDC', priceAsset: 'USDC', decimals: 6, priceUsdMicros: MAINNET_DEMO_PRICE_BOUNDS.USDC.ceilingUsdMicros, sodaxHubAsset: '0x5635369c8a29A081d26C2e9e28012FCa548BA0Cb' }),
    }),
  }) as SodaxSuiListing<DemoAsset>,
});

export { MAINNET_DEMO_BALANCE_ORIGINS } from './networks.ts';

const usdtMember = (network: 'base' | 'arbitrum'): string => {
  const m = SODAX_USDT_VAULT_MEMBERS.find((x) => x.network === network);
  if (m === undefined) throw new Error(`no USDT vault member on ${network}`);
  return m.hubAsset;
};
const spokeUsdt = (network: 'base' | 'arbitrum'): DemoAsset =>
  Object.freeze({ symbol: 'USDT', priceAsset: 'USDT', decimals: 6, priceUsdMicros: MAINNET_DEMO_PRICE_BOUNDS.USDT.ceilingUsdMicros, sodaxHubAsset: usdtMember(network), bridgeOnly: true });

// The unreviewed rows await the Tech Lead.
/**
 * USDT on Base and Arbitrum, the two other ends of the USDT bridge (to and from Sonic, and directly between them), by
 * chain id and EIP-55 address. Bridge-only (`bridgeOnly`): no swap spends or pays out either. Priced by USDT's price
 * asset ($0.95 to $1.05), never by symbol; the hub assets are the USDT vault's spoke members (sodax-networks.ts). Arbitrum's
 * token calls itself "USD₮0"; the window says "USDT", as Sodax's SDK does. Listed only in the Sonic config
 * (mainnetDemoWithSonic), and only once all three USDT rows (Sonic's too) are cleared: off the list of unreviewed
 * rows and on KNOWN_TOKENS as USDT with 6 decimals at that exact address (allUsdtCleared).
 */
export const MAINNET_DEMO_SPOKE_USDT: Readonly<Record<number, Readonly<Record<string, DemoAsset>>>> = Object.freeze({
  8453: Object.freeze({ '0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2': spokeUsdt('base') }),
  42161: Object.freeze({ '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9': spokeUsdt('arbitrum') }),
});

// ---- Sonic mainnet (146): built, behind its one switch ----
//
// MAINNET_DEMO never names Sonic. A build signs on 146 under the demo only with the Sonic config (mainnetDemoConfig(true)),
// which the vault picks only when its Sonic switch is on (mainnetDemoSonicOn: the build's `evm.mainnet.preview` names
// 146, so the window can preview it, and the SDK is MAINNET_DEMO_SONIC_SDK_MIN or later). Without it, 146 is any other
// mainnet (`mainnet_not_allowed`), and a swap that pays out on Sonic reads as a swap to a chain the demo doesn't list,
// whatever network it starts on: the listing's `hub` member exists only in the Sonic config.

/** The listing and the read config of the demo: MAINNET_DEMO, or with Sonic (mainnetDemoWithSonic). */
export type MainnetDemoConfig = typeof MAINNET_DEMO & { readonly hub?: SodaxHubListing<DemoAsset> };

const sonicDemoAsset = (t: SodaxSonicAsset, priceAsset: MainnetDemoAsset): DemoAsset =>
  Object.freeze({ symbol: t.symbol, priceAsset, decimals: t.decimals, priceUsdMicros: MAINNET_DEMO_PRICE_BOUNDS[priceAsset].ceilingUsdMicros });

/** Each network's USDT a bridge may move, by chain id: Sonic's (the USDT vault's member there), Base's and Arbitrum's. */
const BRIDGE_USDT: Readonly<Record<number, string>> = Object.freeze({
  [MAINNET_DEMO_SONIC_CHAIN_ID]: SODAX_USDT_VAULT_HUB_MEMBER.hubAsset,
  ...Object.fromEntries(Object.entries(MAINNET_DEMO_SPOKE_USDT).flatMap(([id, t]) => Object.keys(t).map((a) => [Number(id), a] as const))),
});

type EvmRows = Readonly<Record<number, Readonly<Record<string, unknown>> | undefined>>;
type EvmListed = Readonly<Record<number, Readonly<Record<string, KnownTokenEntry>> | undefined>>;
const ownRows = <T>(table: Readonly<Record<number, T | undefined>>, chainId: number): T | undefined => (Object.hasOwn(table, chainId) ? table[chainId] : undefined);

/**
 * Whether the row for `address` on `chainId` is cleared: off `awaiting` (any letter case) AND on the reviewed list
 * (`listed`, KNOWN_TOKENS' EVM rows) under exactly that address, as kind `token` with `want`'s symbol and decimals. A
 * row the Tech Lead deletes instead of listing (its check failed) is in neither, so it stays held: absence from the
 * awaiting list alone never clears a token.
 */
function rowCleared(chainId: number, address: string, want: { readonly symbol: string; readonly decimals: number }, awaiting: EvmRows, listed: EvmListed): boolean {
  const held = ownRows(awaiting, chainId) ?? {};
  if (Object.keys(held).some((a) => a.toLowerCase() === address.toLowerCase())) return false;
  const rows = ownRows(listed, chainId);
  const row = rows !== undefined && Object.hasOwn(rows, address) ? rows[address] : undefined;
  return row !== undefined && row.kind === 'token' && row.symbol === want.symbol && row.decimals === want.decimals;
}

const USDT_ROW = Object.freeze({ symbol: 'USDT', decimals: 6 });

/**
 * Whether all three USDT rows (BRIDGE_USDT) are cleared (rowCleared: off `awaiting` and listed as USDT with 6 decimals
 * at that exact address): by default the two lists as they are at the time of the call.
 */
function allUsdtCleared(awaiting: EvmRows = KNOWN_TOKENS_AWAITING_TECH_LEAD.evm, listed: EvmListed = KNOWN_TOKENS.evm): boolean {
  return Object.entries(BRIDGE_USDT).every(([id, address]) => rowCleared(Number(id), address, USDT_ROW, awaiting, listed));
}

// `awaiting` is KNOWN_TOKENS_AWAITING_TECH_LEAD's rows by default.
// All four since the Tech Lead's check, 2026-12-22.
/**
 * What the demo may spend and pay out on Sonic: S, and only the Sonic tokens whose row is cleared (rowCleared: off
 * `awaiting`, the unreviewed rows for 146, and on `listed`, KNOWN_TOKENS' rows for 146, at that
 * exact address as a token with its symbol and decimals). All four are listed. Each is priced by its price
 * asset (wS at S's, WETH at ETH's), never by symbol.
 */
export function mainnetDemoSonicListing(
  awaiting: Readonly<Record<string, unknown>> = KNOWN_TOKENS_AWAITING_TECH_LEAD.evm[MAINNET_DEMO_SONIC_CHAIN_ID] ?? {},
  listed: Readonly<Record<string, KnownTokenEntry>> = KNOWN_TOKENS.evm[MAINNET_DEMO_SONIC_CHAIN_ID] ?? {},
): SodaxHubListing<DemoAsset> {
  const id = MAINNET_DEMO_SONIC_CHAIN_ID;
  const tokens = Object.entries(SODAX_SONIC_TOKENS.tokens)
    .filter(([address, t]) => rowCleared(id, address, t, { [id]: awaiting }, { [id]: listed }))
    .map(([address, t]) => {
      // Its price asset, by address (MAINNET_DEMO_SONIC_PRICE_ASSETS, own keys, any letter case); none, no entry.
      const key = Object.keys(MAINNET_DEMO_SONIC_PRICE_ASSETS.tokens).find((k) => k.toLowerCase() === address.toLowerCase());
      if (key === undefined) throw new Error(`no price asset for the Sonic token ${address}`);
      return [address, sonicDemoAsset(t, MAINNET_DEMO_SONIC_PRICE_ASSETS.tokens[key] as MainnetDemoAsset)] as const;
    });
  return Object.freeze({ native: sonicDemoAsset(SODAX_SONIC_TOKENS.native, MAINNET_DEMO_SONIC_PRICE_ASSETS.native), tokens: Object.freeze(Object.fromEntries(tokens)) });
}

// The unreviewed rows await the Tech Lead.
/**
 * MAINNET_DEMO with Sonic: the 146 chain (S and `hub`'s tokens, the intents contract, the wallet router, the balance pair) and the
 * listing's `hub` member, the same assets, so the readers read a swap from Sonic and a payout on Sonic, from every
 * source; and Base's and Arbitrum's USDT (MAINNET_DEMO_SPOKE_USDT) on their chains, only when all three USDT rows
 * (Sonic's, Base's, Arbitrum's) are cleared: off `awaiting` (the unreviewed rows by chain id) and listed in
 * `listed` (KNOWN_TOKENS' EVM rows) as USDT with 6 decimals at the exact address (allUsdtCleared). Nothing else
 * differs: a chain that gains no USDT is MAINNET_DEMO's own.
 */
export function mainnetDemoWithSonic(
  hub: SodaxHubListing<DemoAsset> = mainnetDemoSonicListing(),
  awaiting: Readonly<Record<number, Readonly<Record<string, unknown>>>> = KNOWN_TOKENS_AWAITING_TECH_LEAD.evm,
  listed: EvmListed = KNOWN_TOKENS.evm,
): MainnetDemoConfig {
  const evm: Record<number, DemoEvmChain> = { ...MAINNET_DEMO.evm };
  // All three USDT rows at once (Sonic's, Base's, Arbitrum's): with any of them awaiting or unlisted, no spoke USDT is listed.
  if (allUsdtCleared(awaiting, listed)) {
    for (const [id, usdt] of Object.entries(MAINNET_DEMO_SPOKE_USDT)) {
      const chainId = Number(id);
      const chain = Object.hasOwn(evm, chainId) ? evm[chainId] : undefined;
      if (chain !== undefined) evm[chainId] = Object.freeze({ ...chain, tokens: Object.freeze({ ...chain.tokens, ...usdt }) });
    }
  }
  const sonic: DemoEvmChain = Object.freeze({
    chainId: MAINNET_DEMO_SONIC_CHAIN_ID,
    name: 'Sonic',
    native: hub.native,
    tokens: hub.tokens,
    sodaxIntents: SODAX_SONIC.intents,
    sodaxRouter: SODAX_SONIC.walletRouter,
    balanceRpc: MAINNET_DEMO_BALANCE_ENDPOINTS.evm[MAINNET_DEMO_SONIC_CHAIN_ID] as readonly [string, string],
  });
  return Object.freeze({ ...MAINNET_DEMO, evm: Object.freeze({ ...evm, [MAINNET_DEMO_SONIC_CHAIN_ID]: sonic }) as Readonly<Record<number, DemoEvmChain>>, hub });
}

/** The Sonic config, built once from today's token list. */
export const MAINNET_DEMO_WITH_SONIC: MainnetDemoConfig = mainnetDemoWithSonic();

/** What the window calls the signer's own Sodax router wallet on Sonic wherever it is the spender. */
export const SODAX_SONIC_OWN_WALLET_NAME = 'your Sodax wallet on Sonic';

// The unreviewed rows await the Tech Lead.
/**
 * The tokens the demo lets the signer approve to their own router wallet on Sonic (the approval before a bridge from
 * Sonic, assessEvm's rule), as `demo` lists them on 146 (priced, so cleared: off the list of unreviewed rows and on
 * KNOWN_TOKENS, rowCleared): Sonic's USDC, and its USDT once cleared (usdtCleared, read now). None on a config without Sonic's router.
 */
export function sonicRouterWalletTokens(demo: MainnetDemoConfig): readonly string[] {
  const chain = Object.hasOwn(demo.evm, MAINNET_DEMO_SONIC_CHAIN_ID) ? (demo.evm[MAINNET_DEMO_SONIC_CHAIN_ID] as DemoEvmChain) : undefined;
  if (chain?.sodaxRouter === undefined) return [];
  return Object.keys(chain.tokens).filter((a) => {
    const bridged = SODAX_SONIC_BRIDGE_TOKENS.find((t) => eq(a, t.address));
    return bridged !== undefined && (bridged.vault.symbol === 'USDC' || usdtCleared(demo, MAINNET_DEMO_SONIC_CHAIN_ID));
  });
}

/**
 * The signer's own Sodax router wallet on Sonic as a spender the window names as checked (summary.ts OwnSpender), or
 * null. Both of these, always:
 * - the address is derived here from `signer` alone, the user's own address (sodaxSonicRouterWallet, the derivation
 *   the demo's approval rule uses), never taken from a request;
 * - the code every router wallet runs is pinned: SODAX_SONIC_BRIDGE_READING.routerWallet, the upgrade watch's
 *   `sodax-sonic-router-wallet` record (the router's slot 0 and the code there), held equal to it by test. Without
 *   that pin there is no checked spender.
 * Only on 146, and only for the tokens the demo lets the signer approve to it (sonicRouterWalletTokens): none, null.
 */
export function sonicOwnRouterWalletSpender(signer: string, demo: MainnetDemoConfig): OwnSpender | null {
  const pin = SODAX_SONIC_BRIDGE_READING.routerWallet as { readonly code?: string; readonly holder?: string } | undefined;
  if (pin?.code !== 'sodax-sonic-router-wallet' || !SODAX_SONIC_BRIDGE_READING.records.includes(pin.code) || pin.holder === undefined || !eq(pin.holder, SODAX_SONIC.walletRouter)) return null;
  const tokens = sonicRouterWalletTokens(demo);
  if (tokens.length === 0) return null;
  let address: string;
  try {
    address = sodaxSonicRouterWallet(signer);
  } catch {
    return null;
  }
  return Object.freeze({ chainId: MAINNET_DEMO_SONIC_CHAIN_ID, address, name: SODAX_SONIC_OWN_WALLET_NAME, tokens: Object.freeze([...tokens]) });
}

/**
 * Whether a Sonic request's target is one the demo names, for the window's preview there: Sodax's intents contract
 * and Sodax's wallet router (a bridge from Sonic), whose code is reviewed and pinned (reviewed-programs.ts, the
 * upgrade watch), or a token the config lists on 146, which is pinned by address only (USDC, USDT and WETH are
 * upgradeable proxies whose code their admin can replace). Only these: Sonic's test run is always 12 s after its base block while
 * its real blocks come far faster, so any other contract could tell a run from the real send. A send with no data is
 * not among them: sent to a contract (or to an address with delegate code) it runs that code's receive or fallback,
 * and the window can't tell from the request whether the address has code. Such a send gets no preview on 146; the
 * window shows it as on any network without one. False on every config without 146 and for every other chain.
 */
export function sonicPreviewTarget(tx: { readonly chainId: bigint; readonly to: string | null; readonly data: string }, demo: MainnetDemoConfig): boolean {
  if (tx.chainId !== BigInt(MAINNET_DEMO_SONIC_CHAIN_ID) || !Object.hasOwn(demo.evm, MAINNET_DEMO_SONIC_CHAIN_ID) || tx.to === null) return false;
  const chain = demo.evm[MAINNET_DEMO_SONIC_CHAIN_ID] as DemoEvmChain;
  const to = tx.to.toLowerCase();
  if (chain.sodaxIntents !== undefined && to === chain.sodaxIntents.toLowerCase()) return true;
  if (chain.sodaxRouter !== undefined && to === chain.sodaxRouter.toLowerCase()) return true;
  return Object.keys(chain.tokens).some((a) => a.toLowerCase() === to);
}

/** The config a request is read with: with Sonic only for exactly `true` (mainnetDemoSonicOn's answer). */
export const mainnetDemoConfig = (sonic: boolean | undefined): MainnetDemoConfig => (sonic === true ? MAINNET_DEMO_WITH_SONIC : MAINNET_DEMO);

/**
 * The one Sonic switch: the build's `evm.mainnet.preview` names 146 (its own key; the window's providers, so the swap
 * is never live without its preview) and the SDK's `hana:hello` names MAINNET_DEMO_SONIC_SDK_MIN or later (an older
 * SDK's checks drop a state naming 146). The vault also needs its demo build and the app's staff switch, as for every
 * demo network.
 */
export function mainnetDemoSonicOn(evmMainnetPreview: Readonly<Record<string, unknown>> | undefined, sdk: string | null | undefined): boolean {
  return typeof evmMainnetPreview === 'object' && evmMainnetPreview !== null && Object.hasOwn(evmMainnetPreview, String(MAINNET_DEMO_SONIC_CHAIN_ID)) && sdkAtLeast(sdk, MAINNET_DEMO_SONIC_SDK_MIN);
}

/** One side of the USDC bridge (sodax-deposit.ts). */
export type DemoBridgeAsset = SodaxBridgeAsset;

/** A checked Sodax bridge, for the approval popup to say what it does (always 1:1; sodax-deposit.ts), from Sonic too. */
export type DemoBridge = SodaxBridge | SodaxSonicBridge;

/**
 * Who a bridge or a swap may deliver to (sodax-deposit.ts SodaxReceivers). `wallets`: the user's own addresses, which
 * the recipient must be (the vault always passes these, its Solana and Sui addresses when the session has them, and
 * they are compared in the encoded form the hub receives).
 * `'shown'`: only the popup, which holds the signing chain's address alone and shows the recipient; the vault has
 * already checked it. Omitted: a bridge or a swap is refused. Whichever is given, every Sodax deposit's spoke `to` must
 * be the signing address's own hub wallet (checked offline from the signing address, in both the vault and the popup).
 */
export type DemoBridgeRecipients = SodaxReceivers;

/** A checked Sodax swap, for the approval popup to say where its output goes. */
export interface DemoSwap {
  readonly toChain: SodaxDestinationName;
  /** On the destination chain: StrKey G…, EIP-55 0x…, a Solana address (base58) or a Sui address (0x and 64 hex). */
  readonly recipient: string;
  /**
   * The intent's minimum output as a decimal number ("1.234"), for the popup to show. With both prices live, the vault
   * has refused a minimum worth under MAINNET_DEMO_SWAP_FLOOR_PERCENT of the deposit (demoSwapFloor).
   */
  readonly minimumOutput: string;
  /** The symbol `minimumOutput` is in. */
  readonly outputSymbol: string;
}

/** What a deposit's hub calls do beyond spending the deposit: a bridge or a swap, each with its checked recipient. */
export type DemoRoute = { readonly bridge: DemoBridge } | { readonly swap: DemoSwap };

/** One thing a request can move out, valued. */
export interface DemoMovement {
  // Plan piece M3c.
  /** `setup`: a Solana token send's setup fee (the recipient's token account), counted at its most. */
  readonly what: 'fee' | 'send' | 'token' | 'approval' | 'deposit' | 'setup';
  readonly symbol: string;
  /** In the asset's smallest unit. */
  readonly amount: bigint;
  readonly usdMicros: UsdMicros;
}

export type DemoRefusalReason =
  | 'mainnet_not_allowed'
  | 'mainnet_demo_unknown_call'
  | 'mainnet_demo_unpriced'
  | 'mainnet_demo_wrong_destination'
  | 'mainnet_demo_over_cap'
  | 'mainnet_demo_prices_stale'
  | 'mainnet_demo_low_minimum';

/** A swap's minimum against what it takes (demoSwapFloor). */
export interface DemoSwapFloor {
  /** The deposit, rounded up to the micro. */
  readonly inputUsdMicros: UsdMicros;
  /** The intent's minimum output, rounded down to the micro. */
  readonly minimumUsdMicros: UsdMicros;
  /** Whether the minimum is worth less than MAINNET_DEMO_SWAP_FLOOR_PERCENT of the input: the swap is refused. */
  readonly below: boolean;
}

/**
 * What a `mainnet_demo_low_minimum` refusal carries, for a developer (never the user's line): the two values and the
 * minimum as `floor(minimum × 10,000 / input)` basis points. A refused swap's input is always worth more than 0.
 */
export interface DemoLowMinimum {
  readonly inputUsdMicros: UsdMicros;
  readonly minimumUsdMicros: UsdMicros;
  readonly ratioBps: bigint;
}

export type DemoAssessment =
  | { readonly ok: true; readonly network: DemoNetwork; readonly usdMicros: UsdMicros; readonly capUsdMicros: UsdMicros; readonly movements: readonly DemoMovement[]; readonly bridge?: DemoBridge; readonly swap?: DemoSwap }
  | {
      readonly ok: false;
      readonly reason: DemoRefusalReason;
      readonly message: string;
      readonly network: DemoNetwork | null;
      readonly usdMicros?: UsdMicros;
      // Plan piece M3c.
      /** For developers (error data, logs), when `message` is the short line (Solana and Sui): the case, in words. */
      readonly detail?: string;
      /** The token a `mainnet_demo_unpriced` refusal has no price for (a Solana mint, a Sui coin type), with `detail`. */
      readonly token?: string;
      /** A `mainnet_demo_low_minimum` refusal's values, for developers. */
      readonly swapFloor?: DemoLowMinimum;
    };

/**
 * What the vault tells the SDK about an app with the mainnet demo on (the `mainnetDemo` port event), so the page can
 * show it and its EVM provider lets exactly these chains through its early check. The vault stays the authority.
 * `sdk` is the version the SDK's `hana:hello` named: Arbitrum is named only to an SDK at MAINNET_DEMO_ARBITRUM_SDK_MIN or
 * later, and Sonic only at MAINNET_DEMO_SONIC_SDK_MIN or later (an older one's check drops an event naming either);
 * none or malformed gets Base alone, and a pre-release counts as below its own version (mainnetDemoEvmChainsForSdk).
 * `sonic`: the vault's Sonic switch (mainnetDemoSonicOn); without it 146 is never named.
 */
export function mainnetDemoState(sdk: string | null | undefined, sonic = false): { evmChains: number[]; stellarNetworkPassphrase: string; txCapUsdMicros: string; pricesReviewedAt: string; pricesValidUntilMs: number } {
  return {
    evmChains: mainnetDemoEvmChainsForSdk(Object.keys(mainnetDemoConfig(sonic).evm).map(Number), sdk),
    stellarNetworkPassphrase: MAINNET_DEMO.stellar.networkPassphrase,
    txCapUsdMicros: MAINNET_DEMO.txCapUsdMicros.toString(),
    pricesReviewedAt: MAINNET_DEMO.reviewedAt,
    pricesValidUntilMs: MAINNET_DEMO.validUntilMs,
  };
}

/**
 * The first SDK version whose `mainnetDemo` check takes each EVM mainnet: Base every SDK's (null), Arbitrum from
 * MAINNET_DEMO_ARBITRUM_SDK_MIN, Sonic (146) from MAINNET_DEMO_SONIC_SDK_MIN. A chain not listed is named to no SDK.
 */
const EVM_CHAIN_SDK_MIN: Readonly<Record<number, string | null>> = Object.freeze({ 8453: null, 42161: MAINNET_DEMO_ARBITRUM_SDK_MIN, 146: MAINNET_DEMO_SONIC_SDK_MIN });

/**
 * `chains` less each one the SDK's check would drop the whole event for (EVM_CHAIN_SDK_MIN), in the caller's order;
 * which chains may be listed at all is the caller's (MAINNET_DEMO.evm). None or malformed is below every minimum; a
 * pre-release is below its own version's minimum and those above (`0.10.0-rc.1` is below 0.10.0, not 0.9.0).
 */
export function mainnetDemoEvmChainsForSdk(chains: readonly number[], sdk: string | null | undefined): number[] {
  return chains.filter((c) => {
    if (!Object.hasOwn(EVM_CHAIN_SDK_MIN, c)) return false;
    const min = EVM_CHAIN_SDK_MIN[c];
    return min === null || sdkAtLeast(sdk, min as string);
  });
}

/**
 * The prices the vault sends an SDK (the `mainnetDemoPrices` port event): the whole book (eight assets) to an SDK whose
 * `hana:hello` names both MAINNET_DEMO_SOLSUI_PRICES_SDK_MIN and MAINNET_DEMO_SONIC_SDK_MIN or later, else the
 * four-asset view (an older SDK's check drops any other book; none, malformed or a pre-release of 0.10.0 or lower
 * gets the view too).
 */
export function mainnetDemoPricesForSdk(book: MainnetDemoPriceBook, sdk: string | null | undefined): MainnetDemoPricesEvent {
  return sdkAtLeast(sdk, MAINNET_DEMO_SOLSUI_PRICES_SDK_MIN) && sdkAtLeast(sdk, MAINNET_DEMO_SONIC_SDK_MIN) ? book : mainnetDemoPagePrices(book);
}

/** The demo network a request is for. */
export type DemoNetwork =
  | { readonly chain: 'evm'; readonly chainId: number }
  | { readonly chain: 'stellar'; readonly network: 'pubnet' }
  | { readonly chain: 'solana'; readonly network: 'mainnet' }
  | { readonly chain: 'sui'; readonly network: 'mainnet' };

/** A decoded request with its `network` widened to `N` (each variant kept apart). */
type WithNetwork<T, N> = T extends unknown ? Omit<T, 'network'> & { readonly network: N } : never;
// Both since plan piece M3d.
/** A decoded Solana transaction on either network a check can name (the decoder's own type names both). */
export type DemoSolanaTx = WithNetwork<Extract<DecodedApproval, { kind: 'solana_tx' }>, SolanaCheckNetwork>;
// Both since plan piece M3e.
/** A decoded Sui transaction on either network a check can name (the decoder's own type names both). */
export type DemoSuiTx = Extract<DecodedApproval, { kind: 'sui_tx' }>;
type DemoSuiSend = Exclude<DemoSuiTx, { send: 'sodax' }>;
type DemoSolanaSend = Exclude<DemoSolanaTx, { send: 'sodax' }>;
/** What the demo reads: any decoded request, a Solana or Sui transaction on mainnet included. */
export type DemoDecoded = DecodedApproval | DemoSolanaTx | DemoSuiTx;

/** `ceil(amount × price / 10^decimals)`: an asset amount in USD micros, rounded up (never under). */
export function usdOf(amount: bigint, asset: Pick<DemoAsset, 'decimals' | 'priceUsdMicros'>): UsdMicros {
  if (amount <= 0n) return 0n;
  const scale = 10n ** BigInt(asset.decimals);
  return (amount * asset.priceUsdMicros + scale - 1n) / scale;
}

/** `floor(amount × price / 10^decimals)`: an asset amount in USD micros, rounded down (never over). */
export function usdOfDown(amount: bigint, asset: Pick<DemoAsset, 'decimals' | 'priceUsdMicros'>): UsdMicros {
  if (amount <= 0n) return 0n;
  return (amount * asset.priceUsdMicros) / 10n ** BigInt(asset.decimals);
}

/**
 * The least a swap's minimum output may be worth, as a percentage of what it takes: checked only when both
 * the deposited and the output asset have live prices. On the fixed table a price can be several times the market (S's
 * ceiling is about 6.1 times its 2026-12-21 market), so the ratio means nothing there and there is no floor. A swap with
 * S's price on either side (S or wS in or out) is not signed at all while S is on the fixed table (refuseOnFixedS).
 */
export const MAINNET_DEMO_SWAP_FLOOR_PERCENT = 80n;

/**
 * A swap's minimum output against its deposit, in exact integer maths and against the user: the deposit's value
 * rounded up, the minimum's rounded down. `below` when `minimum × 100 < input × MAINNET_DEMO_SWAP_FLOOR_PERCENT`, so
 * exactly 80% passes. Each side's asset carries the price to value it with.
 */
export function demoSwapFloor(
  input: { readonly amount: bigint; readonly asset: Pick<DemoAsset, 'decimals' | 'priceUsdMicros'> },
  minimum: { readonly amount: bigint; readonly asset: Pick<DemoAsset, 'decimals' | 'priceUsdMicros'> },
): DemoSwapFloor {
  const inputUsdMicros = usdOf(input.amount, input.asset);
  const minimumUsdMicros = usdOfDown(minimum.amount, minimum.asset);
  return {
    inputUsdMicros,
    minimumUsdMicros,
    below: minimumUsdMicros * 100n < inputUsdMicros * MAINNET_DEMO_SWAP_FLOOR_PERCENT,
  };
}

const isPriceAsset = (a: unknown): a is MainnetDemoAsset => typeof a === 'string' && (MAINNET_DEMO_ASSETS as readonly string[]).includes(a);

/**
 * `asset` at the price the book gives its price asset (never its symbol). An asset that names no price asset the book
 * has is refused, not valued at the table's.
 */
export function pricedDemoAsset<A extends DemoAsset>(asset: A, prices: MainnetDemoPriceBook): A {
  if (!isPriceAsset(asset.priceAsset)) return unpriced(`the asset ${asset.symbol}`);
  return { ...asset, priceUsdMicros: BigInt(prices.assets[asset.priceAsset].usdMicros) };
}

/**
 * A request's valuer over `prices` (pricedDemoAsset, then usdOf), and whether anything it valued leaned on a fixed
 * price: every price asset it was asked about, whatever the token, so wS counts as S and Sonic's WETH as ETH.
 */
export function demoValuation(prices: MainnetDemoPriceBook): { readonly value: DemoValuer; readonly usedFixed: () => boolean } {
  const used = new Set<MainnetDemoAsset>();
  return {
    value: (amount, asset) => {
      const priced = pricedDemoAsset(asset, prices);
      used.add(asset.priceAsset);
      return usdOf(amount, priced);
    },
    usedFixed: () => [...used].some((a) => prices.assets[a].source === 'fixed'),
  };
}

/** What a request's movements are valued with. */
export type DemoValuer = (amount: bigint, asset: DemoAsset) => UsdMicros;
type Valuer = DemoValuer;

/** `$9.99`, `$12.40`, `$0.01` (rounded up to the cent; never shows less than it is). */
export function formatUsd(micros: UsdMicros): string {
  const cents = (micros + 9_999n) / 10_000n;
  return `$${(cents / 100n).toString()}.${(cents % 100n).toString().padStart(2, '0')}`;
}

export const MAINNET_DEMO_RULE = `Journear’s mainnet demo signs at most ${formatUsd(MAINNET_DEMO.txCapUsdMicros)} per transaction, on Base, Arbitrum and Stellar only`;
/** MAINNET_DEMO_RULE with Sonic in its list of networks, under the Sonic switch. */
export const MAINNET_DEMO_RULE_WITH_SONIC = `Journear’s mainnet demo signs at most ${formatUsd(MAINNET_DEMO.txCapUsdMicros)} per transaction, on Base, Arbitrum, Sonic and Stellar only`;

class Refusal extends Error {
  constructor(
    readonly reason: Exclude<DemoRefusalReason, 'mainnet_demo_over_cap' | 'mainnet_demo_prices_stale' | 'mainnet_not_allowed'>,
    message: string,
    readonly extra: { readonly detail?: string; readonly token?: string } = {},
  ) {
    super(message);
  }
}

// The Tech Lead's approved words for Solana and Sui sends (2026-12-17, D1172): one short line each; the case stays in
// the refusal's `detail` (and the token in `token`), for developers.
/** A Solana or Sui send the demo can't value. */
export const DEMO_CANT_VALUE_WORDS = 'The demo can’t value this, so it won’t sign it';
/** A Solana or Sui token the demo has no price for. */
export const DEMO_NO_PRICE_WORDS = 'No price for this token, so the demo won’t sign it';
// The Tech Lead's 2026-12-18 wording.
/** A Solana or Sui send from another wallet than the signing one. */
export const DEMO_OTHER_WALLET_WORDS = 'This send is from another wallet, so the demo won’t sign it.';
const otherWallet = (): never => {
  throw new Refusal('mainnet_demo_unknown_call', DEMO_OTHER_WALLET_WORDS, { detail: 'a send from another address' });
};
const cantValue = (detail: string): never => {
  throw new Refusal('mainnet_demo_unknown_call', DEMO_CANT_VALUE_WORDS, { detail });
};
const noPrice = (token: string): never => {
  throw new Refusal('mainnet_demo_unpriced', DEMO_NO_PRICE_WORDS, { detail: 'a token the demo has no price for', token });
};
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
/**
 * Whether `chainId`'s USDT is both listed in `demo` (its chain's own `tokens`; on Sonic those are the `hub` member's) and
 * cleared: all three USDT rows off the list awaiting the Tech Lead and on KNOWN_TOKENS (allUsdtCleared), read at the
 * time of the request. The listed half
 * repeats what the shared reader already requires of each end (a token the listing lacks is never read), and stays as
 * a second check.
 */
function usdtCleared(demo: MainnetDemoConfig, chainId: number): boolean {
  const address = Object.hasOwn(BRIDGE_USDT, chainId) ? BRIDGE_USDT[chainId] : undefined;
  const chain = Object.hasOwn(demo.evm, chainId) ? demo.evm[chainId] : undefined;
  if (address === undefined || chain === undefined || !Object.keys(chain.tokens).some((a) => eq(a, address))) return false;
  return allUsdtCleared();
}

/**
 * Refuses one of the three USDTs (by its chain and address) as a token without a price while any USDT row awaits the
 * Tech Lead or is missing from KNOWN_TOKENS (allUsdtCleared), read at the time of the request, whatever the config lists: a send, an approval, a swap's input or a
 * payout of it.
 */
function refuseHeldUsdt(chainId: number, address: string): void {
  const usdt = Object.hasOwn(BRIDGE_USDT, chainId) ? BRIDGE_USDT[chainId] : undefined;
  if (usdt !== undefined && eq(address, usdt) && !allUsdtCleared()) unpriced(`the token ${address}`);
}

/** The words for a bridge of a token the demo doesn't bridge: USDC, and USDT once Sonic's is cleared. */
const otherBridgeAsset = (demo: MainnetDemoConfig): string => `a bridge of an asset other than USDC${usdtCleared(demo, MAINNET_DEMO_SONIC_CHAIN_ID) ? ' or USDT' : ''}`;

/**
 * The demo's rule for a read bridge's token, whichever way it goes and on whichever network it starts (`fromChainId`,
 * null off EVM): USDC as read; USDT only when both ends' USDT is listed and cleared (usdtCleared), and Sonic's too, the
 * USDT vault's own member, when the bridge goes directly between Base and Arbitrum (the shared reader reads no USDT
 * bridge without it). Anything else is refused, before it is valued.
 */
function checkBridgeToken(bridge: { readonly symbol: string; readonly toChain: string }, fromChainId: number | null, demo: MainnetDemoConfig): void {
  if (bridge.symbol === 'USDC') return;
  const to = Object.values(demo.evm).find((c) => c.name === bridge.toChain)?.chainId;
  const ends = fromChainId === null || to === undefined ? [] : [fromChainId, to, MAINNET_DEMO_SONIC_CHAIN_ID];
  // The words of a bridge the demo doesn't move (as before USDT), for a USDT end not yet cleared too.
  if (bridge.symbol !== 'USDT' || ends.length === 0 || !ends.every((id) => usdtCleared(demo, id))) unknownCall('a bridge of an asset other than USDC');
}

/** Whether `hubAsset` is a bridge-only asset's hub asset on one of `demo`'s EVM chains (MAINNET_DEMO_SPOKE_USDT). */
const bridgeOnlyHubAsset = (demo: MainnetDemoConfig, hubAsset: string): boolean =>
  Object.values(demo.evm).some((c) => Object.values(c.tokens).some((t) => t.bridgeOnly === true && t.sodaxHubAsset !== undefined && eq(t.sodaxHubAsset, hubAsset)));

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

function failedReading(e: unknown, network: DemoNetwork): DemoAssessment {
  if (e instanceof Refusal) return { ok: false, reason: e.reason, network, message: e.message, ...e.extra };
  return { ok: false, reason: 'mainnet_demo_unknown_call', network, message: 'Journear can’t tell how much this moves, so the mainnet demo won’t sign it' };
}

/** The demo's description of a route: a bridge as read, a swap's recipient and minimum only. */
function demoRoute(route: SodaxRoute): DemoRoute {
  if ('bridge' in route) return { bridge: route.bridge };
  const { toChain, recipient, minimumOutput, outputSymbol } = route.swap;
  return { swap: { toChain, recipient, minimumOutput, outputSymbol } };
}

/** A deposit's spoke side, for the hub wallet and intent checks (sodax-deposit.ts). */
export type DemoSpokeDeposit = SodaxSpokeDeposit;

/** A read swap's terms, for the minimum's floor: the deposit (its listed asset and amount) and the intent's output. */
/** A read swap's terms, as the floor needs them. */
export interface SwapTerms {
  readonly input: DemoAsset;
  readonly amount: bigint;
  readonly outputHubAsset: string;
  readonly minOutputAmount: bigint;
}

/** What an assessment knows about a bridge or swap: who may receive one, and the one it found. */
interface BridgeContext {
  readonly recipients: DemoBridgeRecipients | undefined;
  /** The request's signing address, which every Sodax deposit's hub wallet must derive from. */
  readonly signer: string;
  /** The server-corrected time. */
  readonly nowMs: number;
  found: DemoRoute | null;
  /** The swap `found` is, if it is one: paid out on a spoke network (by hub asset) or on Sonic itself (by token). */
  swap: SwapTerms | SonicSwapTerms | null;
  /** A Sui deposit of whole coins: their amount as the caller read it, bound to exactly those coins (M5g). */
  readonly suiWholeCoin?: SodaxSuiWholeCoinAmount;
  /** The config and listing every reader is given (MAINNET_DEMO, or with Sonic under its switch). */
  readonly demo: MainnetDemoConfig;
}

/** Records a read swap, the request's only bridge or swap (the popup describes it; the floor values it). */
function foundSwap(ctx: BridgeContext, input: DemoAsset, amount: bigint, swap: SodaxSwap): void {
  // A bridge-only asset (Base's and Arbitrum's USDT) is never spent or paid out by a swap; Sonic's USDT is paid out
  // only once every USDT row is cleared.
  if (input.bridgeOnly === true || (!paysOutOnSonic(swap) && bridgeOnlyHubAsset(ctx.demo, swap.outputHubAsset))) unknownCall('a Sodax call other than a bridge');
  if (paysOutOnSonic(swap)) refuseHeldUsdt(MAINNET_DEMO_SONIC_CHAIN_ID, swap.outputToken);
  if (ctx.found) unknownCall('more than one bridge or swap in a request');
  ctx.found = demoRoute({ swap });
  ctx.swap = paysOutOnSonic(swap)
    ? { input, amount, outputToken: swap.outputToken, minOutputAmount: swap.minOutputAmount }
    : { input, amount, outputHubAsset: swap.outputHubAsset, minOutputAmount: swap.minOutputAmount };
}

/** A read deposit, or the demo's refusal; at most one bridge or swap per request, so the popup can describe all of it. */
function readDeposit<A extends DemoAsset>(ctx: BridgeContext, reading: SodaxDepositReading<A>, fromChainId: number | null = null): SodaxDepositFacts<A> {
  if (reading.kind === 'unread') return refuse(reading);
  if (reading.kind === 'not_sodax') return unknownCall('a Sodax call other than a deposit');
  // A bridge-only asset is deposited only as a bridge: a plain deposit would leave it in the hub wallet with no way out.
  if (reading.kind === 'deposit' && reading.asset.bridgeOnly === true) unknownCall('a Sodax call other than a bridge');
  if (reading.kind === 'swap') foundSwap(ctx, reading.asset, reading.amount, reading.swap);
  else if (reading.kind === 'bridge') {
    checkBridgeToken(reading.bridge, fromChainId, ctx.demo);
    if (ctx.found) unknownCall('more than one bridge or swap in a request');
    ctx.found = demoRoute({ bridge: reading.bridge });
  }
  return reading;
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
  // Sonic: Sodax's intents contract takes exactly one call, a swap's `createIntent` (sodax-sonic-intent.ts), read
  // whole by the shared reader before anything else, a plain send to it included. The transaction is valued on its own:
  // what it spends (S as its value, or the token the contract pulls) and its fee, never the approval before it. Any
  // other call to it (a cancel, a fill, a plain send) is `mainnet_demo_unknown_call`.
  if (chain.sodaxIntents !== undefined && eq(to, chain.sodaxIntents)) {
    const r = readSodaxSonicIntent(tx, ctx.signer, { listing: ctx.demo, receivers: ctx.recipients, nowMs: ctx.nowMs });
    if (r.kind === 'not_sodax') return unknownCall('a Sodax call other than a swap');
    if (r.kind === 'unread') return refuse(r);
    // The first Sonic switch-on holds back every Solana and Sui leg on Sonic, both ways (paysOnSonic for the other).
    if (heldBackFromSonic(r.swap.toChain)) return cantValue('no live review for a swap from Sonic to Solana or Sui');
    // The token it spends, by the address the intent names: Sonic's USDT only once every USDT row is cleared.
    refuseHeldUsdt(chain.chainId, r.token);
    foundSwap(ctx, r.asset, r.amount, r.swap);
    out.push({ what: 'deposit', symbol: r.asset.symbol, amount: r.amount, usdMicros: value(r.amount, r.asset) });
    return out;
  }
  // Sonic: Sodax's wallet router takes exactly one call, a USDC or USDT bridge's `route` (sodax-sonic-bridge.ts), read
  // whole by the shared reader with the caller's receivers (the vault's are the session's own wallets), a plain send to
  // it included. Valued as a deposit of the amount the user's router wallet pulls, plus the fee at its most (above).
  // Any other call to it (a swap through the router, any other list of calls) is `mainnet_demo_unknown_call`.
  if (chain.sodaxRouter !== undefined && eq(to, chain.sodaxRouter)) {
    const r = readSodaxSonicBridge(tx, ctx.signer, { listing: ctx.demo, ...(ctx.recipients !== undefined ? { receivers: ctx.recipients } : {}) });
    if (r.kind === 'not_sodax') return unknownCall('a Sodax call other than a bridge');
    if (r.kind === 'unread') return refuse(r);
    // The first Sonic switch-on holds back every Solana and Sui leg on Sonic (as for a swap from Sonic, above).
    if (heldBackFromSonic(r.bridge.toChain)) return cantValue('no live review for a bridge from Sonic to Solana or Sui');
    // USDT only with both ends' USDT listed and cleared (checkBridgeToken), as for a bridge to Sonic.
    checkBridgeToken(r.bridge, chain.chainId, ctx.demo);
    if (ctx.found) unknownCall('more than one bridge or swap in a request');
    ctx.found = { bridge: r.bridge };
    out.push({ what: 'deposit', symbol: r.asset.symbol, amount: r.amount, usdMicros: value(r.amount, r.asset) });
    return out;
  }
  if (data.length === 0) {
    out.push({ what: 'send', symbol: native.symbol, amount: tx.value, usdMicros: value(tx.value, native) });
    return out;
  }
  // Sodax's spoke asset manager: a deposit of native ETH (value == amount) or of a priced token.
  if (chain.sodaxAssetManager !== undefined && eq(to, chain.sodaxAssetManager)) {
    const { asset, amount, extraNativeValue } = readDeposit(ctx, readSodaxEvmDeposit(tx, chain.chainId, ctx.signer, { listing: ctx.demo, receivers: ctx.recipients, nowMs: ctx.nowMs }), chain.chainId);
    out.push({ what: 'deposit', symbol: asset.symbol, amount, usdMicros: value(amount, asset) });
    // A native deposit's value is its amount (the reader checked); a token deposit's value is a send of its own.
    if (extraNativeValue > 0n) out.push({ what: 'send', symbol: native.symbol, amount: extraNativeValue, usdMicros: value(extraNativeValue, native) });
    return out;
  }
  // ERC-20 transfers and approvals of a priced token.
  const erc20 = [ERC20_TRANSFER, ERC20_TRANSFER_FROM, ERC20_APPROVE].find((f) => f.selector === tx.selector);
  if (!erc20) return unknownCall('a contract call Journear can’t read');
  const asset = tokenOf(chain, to);
  // Any of the three USDTs while a USDT row awaits: no price, whatever the config lists.
  refuseHeldUsdt(chain.chainId, to);
  const args = decodeOr(erc20, data, 'a token call that doesn’t decode');
  // Sonic: an approval only to Sodax's intents contract (what a swap from Sonic spends through) or, of Sonic's USDC or
  // (once cleared) its USDT only, to the signer's own router wallet (what a bridge from Sonic pulls from), with no S
  // beside it; its amount counts in full, so an unlimited one is over the cap, and an approval of 0 (a reset) moves
  // nothing. Base and Arbitrum keep their rule: any spender, the amount in full.
  if (chain.sodaxIntents !== undefined && erc20 === ERC20_APPROVE) {
    const spender = args[0];
    const routerWallet = chain.sodaxRouter !== undefined && spender?.kind === 'address' && eq(spender.value, sodaxSonicRouterWallet(ctx.signer));
    const bridged = SODAX_SONIC_BRIDGE_TOKENS.find((t) => eq(to, t.address));
    if (routerWallet && (bridged === undefined || (bridged.vault.symbol !== 'USDC' && !usdtCleared(ctx.demo, chain.chainId)))) unknownCall(otherBridgeAsset(ctx.demo));
    if (!routerWallet && (!spender || spender.kind !== 'address' || !eq(spender.value, chain.sodaxIntents))) unknownCall('an approval to another spender');
    if (tx.value > 0n) throw new Refusal('mainnet_demo_unknown_call', 'Journear can’t tell how much this moves, so the mainnet demo won’t sign it');
  }
  const last = args[args.length - 1];
  const amount = last && (last.kind === 'uint' || last.kind === 'int') ? last.value : unknownCall('a malformed argument');
  out.push({ what: erc20 === ERC20_APPROVE ? 'approval' : 'token', symbol: asset.symbol, amount, usdMicros: value(amount, asset) });
  if (tx.value > 0n) out.push({ what: 'send', symbol: native.symbol, amount: tx.value, usdMicros: value(tx.value, native) });
  return out;
}

/**
 * The price asset of a Sonic token by address (MAINNET_DEMO_SONIC_PRICE_ASSETS), compared without letter case, own
 * keys only; an address it doesn't map is refused (`mainnet_demo_unpriced`), never given a price.
 */
export function sonicPriceAssetOf(address: string): MainnetDemoAsset {
  const tokens = MAINNET_DEMO_SONIC_PRICE_ASSETS.tokens;
  const hit = typeof address === 'string' ? Object.keys(tokens).find((a) => eq(a, address)) : undefined;
  return hit === undefined ? unpriced(`the token ${String(address)}`) : (tokens[hit] as MainnetDemoAsset);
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
  const { asset: token, amount } = readDeposit(ctx, readSodaxStellarDeposit(tx, networkPassphrase, index, signer, { listing: ctx.demo, receivers: ctx.recipients, nowMs: ctx.nowMs, anotherRoute: ctx.found !== null }));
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

// ---- Solana and Sui ----

/**
 * The kinds of network a swap or bridge from Sonic may not pay out on in the demo: the first Sonic switch-on keeps every
 * Solana and Sui leg on Sonic out (from Sonic here, to Sonic by paysOnSonic), so they come later together. Base,
 * Arbitrum and Stellar stay.
 */
const SONIC_HELD_BACK_KINDS: readonly string[] = Object.freeze(['solana', 'sui']);
/**
 * Whether a swap or bridge from Sonic to `toChain` is held back: by the network's kind (Solana's, Sui's) in Sodax's
 * table, never by its name alone, so a renamed network stays held back; a name the table lacks (other than Sonic's) is
 * held back too.
 */
const heldBackFromSonic = (toChain: string): boolean => {
  const n = SODAX_NETWORKS.find((x) => x.name === toChain);
  return n === undefined ? toChain !== SODAX_HUB_DESTINATION.name : SONIC_HELD_BACK_KINDS.includes(n.kind);
};
/**
 * Whether a Solana or Sui deposit's route pays out on Sonic (a swap or a bridge to it). The demo refuses every one, even
 * with the Sonic switch on and whatever the reviewed entries say: Solana and Sui stay out of Sonic's first switch-on.
 * Base, Arbitrum and Stellar deposits to Sonic are not affected.
 */
const paysOnSonic = (r: { readonly kind: 'swap'; readonly swap: { readonly toChain: string } } | { readonly kind: 'bridge'; readonly bridge: { readonly toChain: string } }): boolean => sodaxRouteTo(r) === SODAX_HUB_DESTINATION.name;

/** Ignore the cached deposit. Read the transaction again with the demo's own listing, clock and receivers. */
function assessSodaxSui(decoded: Extract<DemoSuiTx, { send: 'sodax' }>, value: Valuer, ctx: BridgeContext): DemoMovement[] {
  // The caller's network gate already holds this; checked again here so the deposit reading never runs off mainnet.
  if (decoded.network !== 'mainnet') return cantValue('a Sui deposit for another network');
  const gas = suiGasRule(decoded.tx, ctx.signer, 'coins_or_balance', decoded.network);
  if (!gas.ok) return cantValue(gas.reason);
  // M5g: a deposit of whole coins only with the amount read for exactly its coins (the reader compares each ref).
  const whole = ctx.suiWholeCoin ? { wholeCoin: ctx.suiWholeCoin } : {};
  const r = readSodaxSuiDeposit(decoded.tx, SODAX_SUI.chainIdentifier, ctx.signer, { listing: ctx.demo, receivers: ctx.recipients, nowMs: ctx.nowMs, ...whole });
  if (r.kind === 'unread') return refuse(r);
  // Both ends of the route reviewed: the source entry and the payout network's own (sodax-route.ts liveSodaxRoute).
  // And never to Sonic, whatever the entries say: the first Sonic switch-on keeps the Sui leg out (paysOnSonic).
  if ((r.kind !== 'bridge' && r.kind !== 'swap') || paysOnSonic(r) || !liveSuiRoute(r.kind, sodaxRouteTo(r))) return cantValue('no live review for this Sui deposit');
  const { amount, asset, maxFee } = readDeposit(ctx, r);
  const sui = MAINNET_DEMO.sui.native;
  return [
    { what: 'fee', symbol: sui.symbol, amount: maxFee, usdMicros: value(maxFee, sui) },
    { what: 'deposit', symbol: asset.symbol, amount, usdMicros: value(amount, asset) },
  ];
}

/**
 * A Sodax deposit on Solana mainnet (the decoder's `sodax` variant): read again from its message and details with the
 * demo's own listing, clock and receivers, never the cached reading. Only a swap or bridge whose own entry is live:
 * unsigned (every entry at merge), it is refused. Movements: `maxFee` in SOL (the base and priority fee on the limit
 * asked for, never below what the cluster charges) and the deposit, both counted in the cap; a swap's floor as on Base.
 */
function assessSodaxSolana(decoded: Extract<DemoSolanaTx, { send: 'sodax' }>, value: Valuer, ctx: BridgeContext): DemoMovement[] {
  if (decoded.network !== 'mainnet') return cantValue('a Solana deposit for another network');
  const r = readSodaxSolanaDeposit(decoded.message, SODAX_SOLANA.genesisHash, ctx.signer, { listing: ctx.demo, receivers: ctx.recipients, nowMs: ctx.nowMs, data: decoded.sodaxData });
  // `needs_data` is not a reading: refused here, never valued or capped.
  if (r.kind === 'needs_data') throw new Refusal('mainnet_demo_unknown_call', SOLANA_SODAX_NEEDS_DATA);
  if (r.kind === 'unread') return refuse(r);
  // Both ends of the route reviewed: the source entry and the payout network's own (sodax-route.ts liveSodaxRoute).
  // And never to Sonic, whatever the entries say: the first Sonic switch-on keeps the Solana leg out (paysOnSonic).
  if ((r.kind !== 'bridge' && r.kind !== 'swap') || paysOnSonic(r) || !liveSolanaRoute(r.kind, sodaxRouteTo(r))) return cantValue('no live review for this Solana deposit');
  const { amount, asset, maxFee } = readDeposit(ctx, r);
  const sol = MAINNET_DEMO.solana.native;
  return [
    { what: 'fee', symbol: sol.symbol, amount: maxFee, usdMicros: value(maxFee, sol) },
    { what: 'deposit', symbol: asset.symbol, amount, usdMicros: value(amount, asset as DemoAsset) },
  ];
}

/** Who a decoded Solana or Sui send is from (the rule's `from`: the fee payer, sender and only signer). */
const demoSender = (d: DemoSolanaSend | DemoSuiSend): string => (d.send === 'token' ? d.tokenSend.from : d.transfer.from);

/** The setup fee's movement: always counted, whether or not an account is opened (SOLANA_TOKEN_SETUP_MAX_LAMPORTS). */
const solanaSetup = (value: Valuer): DemoMovement => {
  const sol = MAINNET_DEMO.solana.native;
  return { what: 'setup', symbol: sol.symbol, amount: SOLANA_TOKEN_SETUP_MAX_LAMPORTS, usdMicros: value(SOLANA_TOKEN_SETUP_MAX_LAMPORTS, sol) };
};

/**
 * What a Solana mainnet send can move out: the fee (exactly the bytes' one signature: the rule refuses a compute-budget
 * instruction, another signer and a lookup table), then the SOL sent, or the USDC sent and the setup fee at its most.
 * A token whose mint is not MAINNET_DEMO.solana's is unpriced; one whose stated decimals are not the listing's is
 * refused. Everything is read from the bytes (the decoder ran the rule on mainnet's token list). `signer` is the
 * subject's address: a send from any other address is refused, so a direct caller can't value someone else's.
 */
export function assessSolana(decoded: DemoSolanaTx, signer: string, value: DemoValuer): DemoMovement[] {
  if (decoded.network !== 'mainnet') return cantValue('a Solana request for another network');
  if (decoded.send === 'sodax') return cantValue('a Solana deposit needs the full demo assessment');
  if (demoSender(decoded) !== signer) return otherWallet();
  const sol = MAINNET_DEMO.solana.native;
  if (decoded.send === 'sol') {
    const t = decoded.transfer;
    return [
      { what: 'fee', symbol: sol.symbol, amount: t.feeLamports, usdMicros: value(t.feeLamports, sol) },
      { what: 'send', symbol: sol.symbol, amount: t.lamports, usdMicros: value(t.lamports, sol) },
    ];
  }
  const t = decoded.tokenSend;
  const tokens = MAINNET_DEMO.solana.tokens;
  const asset = Object.hasOwn(tokens, t.mint) ? (tokens[t.mint] as DemoAsset) : noPrice(t.mint);
  if (t.decimals !== asset.decimals) cantValue('a token send that states other decimals');
  return [
    { what: 'fee', symbol: sol.symbol, amount: t.feeLamports, usdMicros: value(t.feeLamports, sol) },
    { what: 'token', symbol: asset.symbol, amount: t.amount, usdMicros: value(t.amount, asset) },
    solanaSetup(value),
  ];
}

/**
 * What a Sui mainnet send can move out: the fee at its most (the gas budget: Sui never charges more, and rebates are
 * ignored), then the SUI sent, or the USDC sent (its whole type in the signed bytes, `split_and_transfer<T>`). A coin
 * type that is not exactly MAINNET_DEMO.sui's is unpriced. `signer` as assessSolana's.
 */
export function assessSui(decoded: DemoSuiTx, signer: string, value: DemoValuer): DemoMovement[] {
  if (decoded.network !== 'mainnet') return cantValue('a Sui request for another network');
  if (decoded.send === 'sodax') return cantValue('a Sui deposit needs the full demo assessment');
  if (demoSender(decoded) !== signer) return otherWallet();
  const sui = MAINNET_DEMO.sui.native;
  if (decoded.send === 'sui') {
    const t = decoded.transfer;
    return [
      { what: 'fee', symbol: sui.symbol, amount: t.gasBudget, usdMicros: value(t.gasBudget, sui) },
      { what: 'send', symbol: sui.symbol, amount: t.mist, usdMicros: value(t.mist, sui) },
    ];
  }
  const t = decoded.tokenSend;
  const tokens = MAINNET_DEMO.sui.tokens;
  const asset = Object.hasOwn(tokens, t.coinType) ? (tokens[t.coinType] as DemoAsset) : noPrice(t.coinType);
  return [
    { what: 'fee', symbol: sui.symbol, amount: t.gasBudget, usdMicros: value(t.gasBudget, sui) },
    { what: 'token', symbol: asset.symbol, amount: t.amount, usdMicros: value(t.amount, asset) },
  ];
}

// ---- the entry point ----

/**
 * The demo network a decoded request is for, or null when it names none of the demo's (another mainnet, a test
 * network, or none). A Solana or Sui transaction is the demo's only on mainnet; a message never is. `demo`: the config
 * (Sonic's 146 only in the Sonic config).
 */
export function demoNetworkOf(decoded: DemoDecoded, demo: MainnetDemoConfig = MAINNET_DEMO): DemoNetwork | null {
  if (decoded.kind === 'solana_tx') return decoded.network === 'mainnet' ? { chain: 'solana', network: 'mainnet' } : null;
  if (decoded.kind === 'sui_tx') return decoded.network === 'mainnet' ? { chain: 'sui', network: 'mainnet' } : null;
  if (decoded.kind === 'evm_tx' || decoded.kind === 'eip712') {
    // One list for both: the config's `evm` (MAINNET_DEMO's keys are MAINNET_DEMO_EVM_CHAINS, pinned by the config test;
    // the Sonic config's add 146 alone).
    return decoded.chainId !== null && Object.hasOwn(demo.evm, decoded.chainId) ? { chain: 'evm', chainId: decoded.chainId } : null;
  }
  if (decoded.kind === 'stellar_tx' || decoded.kind === 'stellar_auth_entry') {
    return decoded.networkPassphrase === MAINNET_DEMO.stellar.networkPassphrase ? { chain: 'stellar', network: 'pubnet' } : null;
  }
  return null;
}

// `suiWholeCoin`: plan piece M5g.
/**
 * Whether the mainnet demo may sign this mainnet request, and what it can move, valued with `prices` (default: the
 * fixed table). `nowMs` is the server-corrected time, against which a fixed price's validity is checked: a request
 * valued with any expired fixed price is refused (`mainnet_demo_prices_stale`), one valued only with live prices is
 * not. Never throws: anything that doesn't decode is refused. `prices` is a book parseMainnetDemoPrices accepted.
 * `recipients` is who a Sodax bridge or swap may deliver to (DemoBridgeRecipients); without it both are refused.
 * `suiWholeCoin`: for a Sodax deposit from Sui that hands over whole coins, their amount as the vault read it from
 * both mainnet providers (never from the request); used only when it names exactly the deposit's coins.
 * `demo`: the config every reader is given (default MAINNET_DEMO: no Sonic); the vault passes mainnetDemoConfig of its
 * Sonic switch, the window of its own.
 */
export function assessMainnetDemo(
  subject: ApprovalSubject,
  nowMs: number,
  prices: MainnetDemoPriceBook = fixedMainnetDemoPrices(),
  recipients?: DemoBridgeRecipients,
  suiWholeCoin?: SodaxSuiWholeCoinAmount,
  solanaSodaxData?: Uint8Array,
  demo: MainnetDemoConfig = MAINNET_DEMO,
): DemoAssessment {
  let decoded: DecodedApproval;
  try {
    const whole = suiWholeCoin ? { wholeCoin: suiWholeCoin } : {};
    const details = solanaSodaxData !== undefined ? { data: solanaSodaxData } : {};
    decoded = decodeApprovalRequest(
      subject,
      subject.kind === 'sui_tx' && recipients
        ? { sodaxSui: { chainIdentifier: SODAX_SUI.chainIdentifier, listing: demo, receivers: recipients, nowMs, ...whole } }
        : subject.kind === 'solana_tx' && recipients
          ? { sodaxSolana: { listing: demo, receivers: recipients, nowMs, ...details } }
          : {},
    );
  } catch (e) {
    if (e instanceof UnreadSolanaDeposit) {
      const network: DemoNetwork = { chain: 'solana', network: 'mainnet' };
      if (e.unread === null) return { ok: false, reason: 'mainnet_demo_unknown_call', network, message: SOLANA_SODAX_NEEDS_DATA };
      try {
        return refuse(e.unread);
      } catch (error) {
        return failedReading(error, network);
      }
    }
    if (e instanceof UnreadSuiDeposit) {
      try {
        return refuse(e.unread);
      } catch (error) {
        return failedReading(error, { chain: 'sui', network: 'mainnet' });
      }
    }
    return { ok: false, reason: 'mainnet_demo_unknown_call', network: null, message: `Journear can’t read this request (${e instanceof DecodeError ? e.message : 'malformed'})` };
  }
  return assessMainnetDemoDecoded(decoded, subject.address, nowMs, prices, recipients, suiWholeCoin, demo);
}

/**
 * assessMainnetDemo on a request already decoded (by decodeApprovalRequest, or for Solana and Sui mainnet the same rules
 * on mainnet's token list): `signer` is the subject's address. The same checks, in the same order. Never throws.
 */
export function assessMainnetDemoDecoded(
  decoded: DemoDecoded,
  signer: string,
  nowMs: number,
  prices: MainnetDemoPriceBook = fixedMainnetDemoPrices(),
  recipients?: DemoBridgeRecipients,
  suiWholeCoin?: SodaxSuiWholeCoinAmount,
  demo: MainnetDemoConfig = MAINNET_DEMO,
): DemoAssessment {
  const network = demoNetworkOf(decoded, demo);
  if (!network) return { ok: false, reason: 'mainnet_not_allowed', network: null, message: demo === MAINNET_DEMO_WITH_SONIC ? MAINNET_DEMO_RULE_WITH_SONIC : MAINNET_DEMO_RULE };
  const expired = !(nowMs < MAINNET_DEMO.validUntilMs);
  const stale: DemoAssessment = {
    ok: false,
    reason: 'mainnet_demo_prices_stale',
    network,
    message: `Journear’s mainnet demo prices were last reviewed on ${MAINNET_DEMO.reviewedAt} and have expired: nothing is signed until they are reviewed`,
  };
  // With the whole table in use nothing is asked of the request first, as before live prices.
  if (expired && MAINNET_DEMO_ASSETS.every((a) => prices.assets[a].source === 'fixed')) return stale;
  const { value, usedFixed } = demoValuation(prices);
  const ctx: BridgeContext = { recipients, signer, nowMs, found: null, swap: null, demo, ...(suiWholeCoin ? { suiWholeCoin } : {}) };
  let movements: DemoMovement[];
  try {
    if (decoded.kind === 'evm_tx') movements = assessEvm(decoded.tx, demo.evm[decoded.chainId] as DemoEvmChain, value, ctx);
    else if (decoded.kind === 'stellar_tx') {
      if (decoded.envelope.envelope === 'fee_bump') unknownCall('a fee-bump transaction');
      movements = assessStellar(decoded.envelope.tx, decoded.networkPassphrase, signer, value, ctx);
    } else if (decoded.kind === 'sui_tx' && decoded.send === 'sodax') {
      movements = assessSodaxSui(decoded, value, ctx);
    } else if (decoded.kind === 'solana_tx' && decoded.send === 'sodax') {
      movements = assessSodaxSolana(decoded, value, ctx);
    } else if (decoded.kind === 'solana_tx' || decoded.kind === 'sui_tx') {
      // The send must be the signer's own (the decoder checked it against the subject; a direct caller may not have).
      if (demoSender(decoded) !== signer) otherWallet();
      movements = decoded.kind === 'solana_tx' ? assessSolana(decoded, signer, value) : assessSui(decoded, signer, value);
    }
    else if (decoded.kind === 'eip712') movements = unknownCall('typed data, which can authorize token moves');
    else movements = unknownCall('a Soroban authorization');
  } catch (e) {
    return failedReading(e, network);
  }
  // A mixed book after the table's expiry: refused only if this request leans on a fixed price (each movement's value
  // came through `value`, so `usedFixed` covers every one, by price asset).
  if (expired && usedFixed()) return stale;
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
  // Valuing the output can refuse (an asset the book doesn't price): a refusal here is the request's, as above.
  let swapFloor: DemoSwapFloor | null | 'unlisted';
  try {
    swapFloor = ctx.swap ? ('outputToken' in ctx.swap ? sonicSwapFloor(ctx.swap, prices, Object.hasOwn(demo, 'hub') ? demo.hub : undefined) : liveSwapFloor(ctx.swap, prices)) : null;
    // No floor at all (a price on the fixed table): a page could then set any minimum. A swap that starts or ends on
    // Sonic is refused; the other networks' swaps keep the older rule (signed without a floor).
    if (swapFloor === null && ctx.swap && ('outputToken' in ctx.swap || (decoded.kind === 'evm_tx' && decoded.chainId === MAINNET_DEMO_SONIC_CHAIN_ID))) {
      cantValue('a swap that starts or ends on Sonic while a price it needs is on the fixed price table');
    }
  } catch (e) {
    return failedReading(e, network);
  }
  if (swapFloor === 'unlisted') return { ok: false, reason: 'mainnet_demo_unknown_call', network, message: 'Journear can’t tell what this swap returns, so the mainnet demo won’t sign it' };
  if (swapFloor?.below) {
    // `below` means minimum × 100 < input × 80, so the input is worth more than 0.
    const { inputUsdMicros, minimumUsdMicros } = swapFloor;
    return {
      ok: false,
      reason: 'mainnet_demo_low_minimum',
      network,
      swapFloor: { inputUsdMicros, minimumUsdMicros, ratioBps: (minimumUsdMicros * 10_000n) / inputUsdMicros },
      message: `This swap could return much less than it takes: its minimum is worth under ${MAINNET_DEMO_SWAP_FLOOR_PERCENT.toString()}% of what goes in, so the mainnet demo won’t sign it`,
    };
  }
  return { ok: true, network, usdMicros, capUsdMicros: cap, movements, ...ctx.found };
}

/**
 * A swap valued at S's price on either side (S or wS in or out, by price asset) while S's price is on the fixed table:
 * refused in the demo's "can't value" words. With S fixed such a swap would have no floor, and S's ceiling is several
 * times its market, so nothing would hold its minimum to a fair price. Another fixed price gives no floor (null), which
 * the assessment refuses for a swap that starts or ends on Sonic and takes for the others.
 */
function refuseOnFixedS(input: MainnetDemoAsset, output: MainnetDemoAsset, prices: MainnetDemoPriceBook): void {
  if ((input === 'S' || output === 'S') && prices.assets.S.source !== 'live') cantValue('a swap valued at S’s price while S is on the fixed price table');
}

/** Every asset the demo lists, deposited or paid out, with the hub asset that names it. */
function listedDemoAssets(): DemoAsset[] {
  const evm = Object.values(MAINNET_DEMO.evm).flatMap((c) => [c.native, ...Object.values(c.tokens)]);
  const payout = [MAINNET_DEMO.solana, MAINNET_DEMO.sui].flatMap((p) => [p.native, ...Object.values(p.tokens)]);
  return [...evm, MAINNET_DEMO.stellar.native, ...Object.values(MAINNET_DEMO.stellar.assets), ...payout];
}

/**
 * A read swap's floor (demoSwapFloor) at the book's prices, or null when it has none: either side's price asset on the
 * fixed table (but S fixed on either side refuses the swap: refuseOnFixedS). The output asset is the one in `listed` (default: every asset the demo lists) the intent's hub asset
 * names; `unlisted` (unreachable from the demo: the reader returns only a listed output, from the same listing) is
 * refused, as nothing could value it. Both sides are priced by price asset, never by symbol.
 */
export function liveSwapFloor(terms: SwapTerms, prices: MainnetDemoPriceBook, listed: readonly DemoAsset[] = listedDemoAssets()): DemoSwapFloor | null | 'unlisted' {
  const output = listed.find((a) => a.sodaxHubAsset !== undefined && eq(a.sodaxHubAsset, terms.outputHubAsset));
  if (!output || !isPriceAsset(output.priceAsset) || !isPriceAsset(terms.input.priceAsset)) return 'unlisted';
  refuseOnFixedS(terms.input.priceAsset, output.priceAsset, prices);
  if (prices.assets[terms.input.priceAsset].source !== 'live' || prices.assets[output.priceAsset].source !== 'live') return null;
  return demoSwapFloor({ amount: terms.amount, asset: pricedDemoAsset(terms.input, prices) }, { amount: terms.minOutputAmount, asset: pricedDemoAsset(output, prices) });
}

/** A read swap that pays out on Sonic itself, for the floor: the deposit and the intent's output, named by its token there. */
export interface SonicSwapTerms {
  readonly input: DemoAsset;
  readonly amount: bigint;
  /** EIP-55 on Sonic; the zero address for S (sodax-deposit.ts SodaxSonicSwap). */
  readonly outputToken: string;
  readonly minOutputAmount: bigint;
}

/**
 * What MAINNET_DEMO lists on Sonic itself (its listing's `hub` member): nothing. So the reader, given MAINNET_DEMO, reads
 * no payout on Sonic, and sonicSwapFloor values none; the assessment passes the Sonic config's `hub` under the switch.
 */
const DEMO_HUB: SodaxHubListing<DemoAsset> | undefined = Object.hasOwn(MAINNET_DEMO, 'hub') ? (MAINNET_DEMO as { readonly hub?: SodaxHubListing<DemoAsset> }).hub : undefined;

/**
 * A Sonic payout's floor, as liveSwapFloor's (null when either side's price asset is on the fixed table, a refusal when
 * that is S's): the output is
 * the entry of `hub` (default: MAINNET_DEMO's, none) that the intent's token names on Sonic, by its address there
 * (S for the zero address), never by hub asset, and is valued at the book's price for its price asset (wS at S's, WETH
 * at ETH's), never at its own `priceUsdMicros` or by its symbol. `unlisted` (nothing to value it with) is refused.
 */
export function sonicSwapFloor(terms: SonicSwapTerms, prices: MainnetDemoPriceBook, hub: SodaxHubListing<DemoAsset> | undefined = DEMO_HUB): DemoSwapFloor | null | 'unlisted' {
  const output = hub === undefined ? undefined : /^0x0{40}$/u.test(terms.outputToken) ? hub.native : Object.entries(Object.hasOwn(hub, 'tokens') ? hub.tokens : {}).find(([a]) => eq(a, terms.outputToken))?.[1];
  if (!output || !isPriceAsset(output.priceAsset) || !isPriceAsset(terms.input.priceAsset)) return 'unlisted';
  refuseOnFixedS(terms.input.priceAsset, output.priceAsset, prices);
  if (prices.assets[terms.input.priceAsset].source !== 'live' || prices.assets[output.priceAsset].source !== 'live') return null;
  return demoSwapFloor({ amount: terms.amount, asset: pricedDemoAsset(terms.input, prices) }, { amount: terms.minOutputAmount, asset: pricedDemoAsset(output, prices) });
}
