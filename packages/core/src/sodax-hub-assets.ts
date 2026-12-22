// The Sodax hub-asset table (simpler approvals piece 6, piece C; D1078): each Sodax hub asset on Sonic that a reviewed
// Sodax call may spend or pay out, with the token it stands for on its own chain. A Sodax deposit's hub calls name only
// hub assets, so without this table Journear can't say which token a swap pays out, or in which units its minimum is
// (a hub asset's own `decimals()` on Sonic answers 0; the minimum is in the destination token's smallest unit, D492).
//
// Pinned data built into the popup's bundle, reviewed like known-tokens.ts: a code release changes it, never D1, the
// API or a chain. Every entry is a token on Journear's token list (known-tokens.ts, or the chain's own coin) together
// with its hub asset from @sodax/sdk 2.2.0's packaged config (Base's and Stellar's are the six the mainnet demo pins;
// Arbitrum's two and piece F4's nine were read from the chain). The symbol and the decimals are never this table's own: the core tests
// take them from KNOWN_TOKENS (or the chain's coin) and from MAINNET_DEMO, and packages/sodax's test checks each hub
// asset against the installed @sodax/types.
// docs/program-review.md: a token a partner's Sodax call uses is listed here and on the token list together, never
// alone.
import type { SodaxAssetListing, SodaxListedAsset } from './sodax-deposit.ts';
import type { SolanaTokenNetwork, SuiTokenNetwork } from './known-tokens.ts';
import { SODAX_NETWORKS, type SodaxEvmNetwork, type SodaxNetworkId } from './sodax-networks.ts';

export interface SodaxHubAsset {
  /** The hub asset on Sonic (EIP-55). */
  readonly hubAsset: string;
  /** The Sodax network the token lives on (sodax-networks.ts). */
  readonly network: SodaxNetworkId;
  /**
   * The token on its own network: `native` for the network's coin (ETH, POL, BNB, AVAX, XLM, SUI, SOL), an ERC-20
   * address (EIP-55) on an EVM network, a classic asset `CODE:ISSUER` on Stellar, a coin type on Sui as Sui prints it
   * (`0x` and 64 lowercase hex characters, `::module::NAME`: the full address form a deposit's type argument carries), a
   * mint (base58) on Solana.
   */
  readonly spoke: 'native' | string;
  /** On Stellar, the token's asset contract (C…): what a deposit's `token` argument names. */
  readonly assetContract?: string;
  /** As Journear's token list has it (checked by test). */
  readonly symbol: string;
  /** As Journear's token list has it (checked by test): the units of an amount and of a swap's minimum. */
  readonly decimals: number;
}

// The later networks: plan piece F4.
/**
 * Base's and Stellar's read 2026-11-09 from @sodax/sdk 2.2.0's packaged config (each token's `hubAsset`), as the mainnet
 * demo pins them; Arbitrum's and the later networks' from the chain (below).
 */
export const SODAX_HUB_ASSETS: readonly SodaxHubAsset[] = Object.freeze([
  Object.freeze({ hubAsset: '0x70178089842Be7f8E4726b33F0D1569dB8021fAa', network: 'base', spoke: 'native', symbol: 'ETH', decimals: 18 }),
  Object.freeze({ hubAsset: '0x72E852545B024ddCbc5b70C1bCBDAA025164259C', network: 'base', spoke: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', symbol: 'USDC', decimals: 6 }),
  Object.freeze({ hubAsset: '0x228615A4e0cB4cB1A8931605301661dB2782adb8', network: 'base', spoke: '0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42', symbol: 'EURC', decimals: 6 }),
  Object.freeze({ hubAsset: '0x8ac68AF223907fB1B893086601A3D99E00F2FA9D', network: 'stellar', spoke: 'native', assetContract: 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA', symbol: 'XLM', decimals: 7 }),
  Object.freeze({
    hubAsset: '0x348007B53F25A9A857aB8eA81ec9E3CCBCf440f2',
    network: 'stellar',
    spoke: 'USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
    assetContract: 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75',
    symbol: 'USDC',
    decimals: 7,
  }),
  Object.freeze({
    hubAsset: '0x93D5d2382f302fA78350c18b4df3ee0bd09B3945',
    network: 'stellar',
    spoke: 'EURC:GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4ITNPP2',
    assetContract: 'CDTKPWPLOURQA2SGTKTUQOWRCBZEORB4BWBOMJ3D3ZTQQSGE5F6JBQLV',
    symbol: 'EURC',
    decimals: 7,
  }),
  // Arbitrum (chain 42161, relay 23): read 2026-12-16 UTC on both Sonic providers, `assetInfo(hub asset)` on the hub
  // asset manager gives relay 23 and the token, and `assets(23, token)` the hub asset. Not in the mainnet demo.
  Object.freeze({ hubAsset: '0xDcd9578b51EF55239B6e68629D822A8D97C95b86', network: 'arbitrum', spoke: 'native', symbol: 'ETH', decimals: 18 }),
  Object.freeze({ hubAsset: '0xdB7BdA65c3a1C51D64dC4444e418684677334109', network: 'arbitrum', spoke: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', symbol: 'USDC', decimals: 6 }),
  // Piece F4 (read 2026-12-16 about 20:40 UTC on both Sonic providers, block 84,202,987, the same way: `assetInfo` gives
  // each network's relay id and the token, `assets(relay id, token)` the hub asset; each as @sodax/types 2.4.0 lists it).
  // Each network's coin and Circle's USDC; BNB Chain its coin only (its USDC is Binance-Peg's, D1131 point 3). No USDT
  // (D1131 point 6). Not in the mainnet demo.
  Object.freeze({ hubAsset: '0xad332860dd3b6f0E63F4F66e9457900917AC78cD', network: 'optimism', spoke: 'native', symbol: 'ETH', decimals: 18 }),
  Object.freeze({ hubAsset: '0xb7C213CbD24967dE9838fa014668FDDB338f724B', network: 'optimism', spoke: '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85', symbol: 'USDC', decimals: 6 }),
  Object.freeze({ hubAsset: '0x9Ee17486571917837210824b0d4CAdfe3B324D12', network: 'polygon', spoke: 'native', symbol: 'POL', decimals: 18 }),
  Object.freeze({ hubAsset: '0xa36893ba308b332FDEbfa95916D1dF3a2e3CF8B3', network: 'polygon', spoke: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359', symbol: 'USDC', decimals: 6 }),
  Object.freeze({ hubAsset: '0x13b70564b1ec12876B20FAb5D1Bb630311312f4f', network: 'bnb', spoke: 'native', symbol: 'BNB', decimals: 18 }),
  Object.freeze({ hubAsset: '0xc9e4f0B6195F389D9d2b639f2878B7674eB9D8cD', network: 'avalanche', spoke: 'native', symbol: 'AVAX', decimals: 18 }),
  Object.freeze({ hubAsset: '0x41abF4B1559FF709Ef8150079BcB26DB1Fffd117', network: 'avalanche', spoke: '0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E', symbol: 'USDC', decimals: 6 }),
  Object.freeze({ hubAsset: '0xaeAfA26E43F46CD83efe89B1E57C858eB5685a24', network: 'ethereum', spoke: 'native', symbol: 'ETH', decimals: 18 }),
  Object.freeze({ hubAsset: '0x46BD0cE9b2b455ac4377cD142eCB8B719715197D', network: 'ethereum', spoke: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', symbol: 'USDC', decimals: 6 }),
  // Sui (piece M5b): SUI and Circle's USDC, as @sodax/types 2.4.0 lists them and the hub's `assetInfo` names them back
  // (both Sonic providers, 2026-12-16 about 16:30 UTC, when they were payout-only); the real deposit
  // 5AUmRHrQ…moAc's hub calls approve exactly SUI's hub asset (the M5 plan). USDC's coin type is Circle's (its USDC
  // page, row "Sui", 2026-12-17). In the reviewed listing since Sui's entries and the demo’s priced listing.
  Object.freeze({ hubAsset: '0x4676b2a551b25c04e235553c1C81019337384673', network: 'sui', spoke: 'native', symbol: 'SUI', decimals: 9 }),
  Object.freeze({ hubAsset: '0x5635369c8a29A081d26C2e9e28012FCa548BA0Cb', network: 'sui', spoke: '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC', symbol: 'USDC', decimals: 6 }),
  // Solana (piece M6b; payout-only before it, as the mainnet demo lists them): SOL and Circle's USDC by mint, as
  // @sodax/types 2.4.0 lists them and the hub's `assetInfo` names them back (both Sonic providers, 2026-12-16 about
  // 16:30 UTC). The real deposits (sodax-solana-deposits.json) hand the hub exactly these; Circle's page checked by the
  // Tech Lead on 2026-12-18. Not in the demo as a source.
  Object.freeze({ hubAsset: '0x0c09e69a4528945de6d16c7E469deA6996Fdf636', network: 'solana', spoke: 'native', symbol: 'SOL', decimals: 9 }),
  Object.freeze({ hubAsset: '0xC3f020057510ffE10Ceb882e1B48238b43d78a5e', network: 'solana', spoke: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', symbol: 'USDC', decimals: 6 }),
] as const);

/** A listed asset of the reviewed listing, with the table's token id beside it (what the card names). */
export interface ReviewedSodaxAsset extends SodaxListedAsset {
  readonly sodaxHubAsset: string;
  readonly network: SodaxNetworkId;
  readonly token: 'native' | string;
}

const asset = (h: SodaxHubAsset): ReviewedSodaxAsset => Object.freeze({ symbol: h.symbol, decimals: h.decimals, sodaxHubAsset: h.hubAsset, network: h.network, token: h.spoke });

/**
 * `table` as the shared reader's listing (sodax-deposit.ts SodaxAssetListing): for each EVM network the table has a
 * token on, Stellar, Sui and Solana, its coin and its tokens, keyed as the reader keys them (an EVM network by its chain
 * id, Stellar as `stellar`, Sui as `sui` with its coins by full coin type, Solana as `solana` with its tokens by mint).
 * The reader pays out on Sui and Solana only where the receivers can receive there (sodax-deposit.ts listedNetworks),
 * so a caller whose receivers name neither reads every request as before. A network with tokens but no coin, a token on
 * a network Sodax doesn't have, no Stellar coin, or a hub asset or token listed twice, throws (two tokens may share a
 * symbol: nothing looks a token up by it): the table is pinned data, so that is a build that doesn't load. A table with
 * no Sui row has no `sui`, and one with no Solana row no `solana`.
 */
export function sodaxListingOf(table: readonly SodaxHubAsset[]): SodaxAssetListing<ReviewedSodaxAsset, ReviewedSodaxAsset, ReviewedSodaxAsset> {
  const stellar = SODAX_NETWORKS.find((n) => n.kind === 'stellar');
  if (!stellar) throw new Error('no Stellar network');
  for (const h of table) if (!SODAX_NETWORKS.some((n) => n.id === h.network)) throw new Error(`no Sodax network ${h.network}`);
  // Each hub asset once, and each token once on its network: a row is never silently replaced by another.
  const twice = (keys: readonly string[]) => new Set(keys).size !== keys.length;
  if (twice(table.map((h) => h.hubAsset.toLowerCase())) || twice(table.map((h) => `${h.network} ${h.spoke.toLowerCase()}`))) throw new Error('a hub asset or a token listed twice');
  const on = (network: SodaxNetworkId) => table.filter((h) => h.network === network);
  const nativeOn = (network: SodaxNetworkId): SodaxHubAsset => {
    const n = on(network).find((h) => h.spoke === 'native');
    if (!n) throw new Error(`no native hub asset on ${network}`);
    return n;
  };
  const evm = SODAX_NETWORKS.filter((n): n is SodaxEvmNetwork => n.kind === 'evm' && on(n.id).length > 0);
  const stellarNative = nativeOn(stellar.id);
  const sui = SODAX_NETWORKS.find((n) => n.kind === 'sui' && on(n.id).length > 0);
  const solana = SODAX_NETWORKS.find((n) => n.kind === 'solana' && on(n.id).length > 0);
  const coinAndTokens = (id: SodaxNetworkId) =>
    Object.freeze({
      native: asset(nativeOn(id)),
      tokens: Object.freeze(Object.fromEntries(on(id).filter((h) => h.spoke !== 'native').map((h) => [h.spoke, asset(h)]))),
    });
  return Object.freeze({
    evm: Object.freeze(
      Object.fromEntries(
        evm.map((n) => [
          n.chainId,
          Object.freeze({
            native: asset(nativeOn(n.id)),
            tokens: Object.freeze(Object.fromEntries(on(n.id).filter((h) => h.spoke !== 'native').map((h) => [h.spoke, asset(h)]))),
          }),
        ]),
      ),
    ),
    stellar: Object.freeze({
      native: Object.freeze({ ...asset(stellarNative), assetContract: stellarNative.assetContract as string }),
      assets: Object.freeze(Object.fromEntries(on(stellar.id).filter((h) => h.spoke !== 'native').map((h) => [h.spoke, Object.freeze({ ...asset(h), assetContract: h.assetContract as string })]))),
    }),
    ...(sui ? { sui: coinAndTokens(sui.id) } : {}),
    ...(solana ? { solana: coinAndTokens(solana.id) } : {}),
  });
}

/**
 * The table as the shared reader's listing: what a reviewed Sodax call may deposit and pay out, on every Sodax network
 * the table has a token on (Base 8453, Arbitrum 42161, Optimism 10, Polygon 137, BNB Chain 56, Avalanche 43114,
 * Ethereum 1, Stellar's public network, Sui mainnet and Solana mainnet today; the reader itself also pins each
 * network's chain id, passphrase, chain identifier or genesis hash).
 */
export const REVIEWED_SODAX_LISTING: SodaxAssetListing<ReviewedSodaxAsset, ReviewedSodaxAsset, ReviewedSodaxAsset> = sodaxListingOf(SODAX_HUB_ASSETS);

// Open with the Tech Lead: the rate-limit program's single key.
/**
 * Whether the reviewed list takes payouts on Solana: the one switch for every route that delivers on Solana. True:
 * Solana is a destination of every other network's entries (their upgrade-watch records name Solana's) and a card may
 * pay out there once Solana's own entry of that reading is live too (reviewed-programs.ts destinationCovered). False:
 * no entry delivers on Solana and no card ever pays out there, whatever is signed; a deposit made on Solana (Solana's
 * own entries) is unchanged. Solana's rate-limit program, which can pause payouts to Solana,
 * answers to one Sodax key, not the multisig (the upgrade watch compares it daily). Flipping it changes every other
 * entry's `code`, so an entry signed before the flip drops back to unsigned.
 */
export const REVIEWED_SODAX_SOLANA_PAYOUTS: boolean = true;

/** A hub asset token's network, as known-tokens.ts keys it. */
export type SodaxHubAssetNetwork =
  | { readonly kind: 'evm'; readonly chainId: number }
  | { readonly kind: 'stellar'; readonly networkPassphrase: string }
  | { readonly kind: 'sui'; readonly network: SuiTokenNetwork }
  | { readonly kind: 'solana'; readonly network: SolanaTokenNetwork };

const hubAssetNetworkOf = (n: (typeof SODAX_NETWORKS)[number]): SodaxHubAssetNetwork => {
  switch (n.kind) {
    case 'evm':
      return { kind: 'evm', chainId: n.chainId };
    case 'stellar':
      return { kind: 'stellar', networkPassphrase: n.networkPassphrase };
    case 'sui':
      return { kind: 'sui', network: 'mainnet' };
    case 'solana':
      return { kind: 'solana', network: 'mainnet' };
  }
};

/** The network a hub asset's token lives on, by Sodax network id, as known-tokens.ts keys it. */
export const SODAX_HUB_ASSET_NETWORKS: Readonly<Record<SodaxNetworkId, SodaxHubAssetNetwork>> = Object.freeze(
  Object.fromEntries(SODAX_NETWORKS.map((n) => [n.id, Object.freeze(hubAssetNetworkOf(n))])),
) as Readonly<Record<SodaxNetworkId, SodaxHubAssetNetwork>>;
