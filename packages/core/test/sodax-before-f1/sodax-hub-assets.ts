// FROZEN (test only): packages/core/src/sodax-hub-assets.ts exactly as it was at 0d601a63 (origin/next, before Sodax piece F1 made
// the shared code general for many EVM networks), unchanged but for its imports of unchanged modules, re-pointed to
// ../../src/. For sodax-f1-differential.test.ts: the code before F1 and after it must agree on every fixture. Never
// edit it; a later, deliberate change to what Base or Stellar read deletes this folder and states its change in its tests.

// The Sodax hub-asset table (simpler approvals piece 6, piece C; D1078): each Sodax hub asset on Sonic that a reviewed
// Sodax call may spend or pay out, with the token it stands for on its own chain. A Sodax deposit's hub calls name only
// hub assets, so without this table Journear can't say which token a swap pays out, or in which units its minimum is
// (a hub asset's own `decimals()` on Sonic answers 0; the minimum is in the destination token's smallest unit, D492).
//
// Pinned data built into the popup's bundle, reviewed like known-tokens.ts: a code release changes it, never D1, the
// API or a chain. Every entry is a token on Journear's token list (known-tokens.ts, or the chain's own coin) together
// with its hub asset from @sodax/sdk 2.2.0's packaged config (the same six the mainnet demo pins). The symbol and the
// decimals are never this table's own: test/sodax-hub-assets.test.ts takes them from KNOWN_TOKENS (or the chain's
// coin) and from MAINNET_DEMO, and packages/sodax's test checks each hub asset against the installed @sodax/types.
// docs/program-review.md: a token a partner's Sodax call uses is listed here and on the token list together, never
// alone.
import { STELLAR_MAINNET_PASSPHRASE } from '../../src/networks.ts';
import type { SodaxAssetListing, SodaxListedAsset } from './sodax-deposit.ts';

/** Where a hub asset's token lives: Base (8453) or Stellar's public network. */
export type SodaxHubAssetChain = 'Base' | 'Stellar';

export interface SodaxHubAsset {
  /** The hub asset on Sonic (EIP-55). */
  readonly hubAsset: string;
  readonly chain: SodaxHubAssetChain;
  /**
   * The token on its own chain: `native` for the chain's coin (ETH on Base, XLM on Stellar), an ERC-20 address
   * (EIP-55) on Base, a classic asset `CODE:ISSUER` on Stellar.
   */
  readonly spoke: 'native' | string;
  /** On Stellar, the token's asset contract (C…): what a deposit's `token` argument names. */
  readonly assetContract?: string;
  /** As Journear's token list has it (checked by test). */
  readonly symbol: string;
  /** As Journear's token list has it (checked by test): the units of an amount and of a swap's minimum. */
  readonly decimals: number;
}

/** Read 2026-11-09 from @sodax/sdk 2.2.0's packaged config (each token's `hubAsset`), as the mainnet demo pins them. */
export const SODAX_HUB_ASSETS: readonly SodaxHubAsset[] = Object.freeze([
  Object.freeze({ hubAsset: '0x70178089842Be7f8E4726b33F0D1569dB8021fAa', chain: 'Base', spoke: 'native', symbol: 'ETH', decimals: 18 }),
  Object.freeze({ hubAsset: '0x72E852545B024ddCbc5b70C1bCBDAA025164259C', chain: 'Base', spoke: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', symbol: 'USDC', decimals: 6 }),
  Object.freeze({ hubAsset: '0x228615A4e0cB4cB1A8931605301661dB2782adb8', chain: 'Base', spoke: '0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42', symbol: 'EURC', decimals: 6 }),
  Object.freeze({ hubAsset: '0x8ac68AF223907fB1B893086601A3D99E00F2FA9D', chain: 'Stellar', spoke: 'native', assetContract: 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA', symbol: 'XLM', decimals: 7 }),
  Object.freeze({
    hubAsset: '0x348007B53F25A9A857aB8eA81ec9E3CCBCf440f2',
    chain: 'Stellar',
    spoke: 'USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
    assetContract: 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75',
    symbol: 'USDC',
    decimals: 7,
  }),
  Object.freeze({
    hubAsset: '0x93D5d2382f302fA78350c18b4df3ee0bd09B3945',
    chain: 'Stellar',
    spoke: 'EURC:GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4ITNPP2',
    assetContract: 'CDTKPWPLOURQA2SGTKTUQOWRCBZEORB4BWBOMJ3D3ZTQQSGE5F6JBQLV',
    symbol: 'EURC',
    decimals: 7,
  }),
] as const);

/** A listed asset of the reviewed listing, with the table's token id beside it (what the card names). */
export interface ReviewedSodaxAsset extends SodaxListedAsset {
  readonly sodaxHubAsset: string;
  readonly chain: SodaxHubAssetChain;
  readonly token: 'native' | string;
}

const asset = (h: SodaxHubAsset): ReviewedSodaxAsset => Object.freeze({ symbol: h.symbol, decimals: h.decimals, sodaxHubAsset: h.hubAsset, chain: h.chain, token: h.spoke });
const on = (chain: SodaxHubAssetChain) => SODAX_HUB_ASSETS.filter((h) => h.chain === chain);
const nativeOn = (chain: SodaxHubAssetChain): SodaxHubAsset => {
  const n = on(chain).find((h) => h.spoke === 'native');
  if (!n) throw new Error(`no native hub asset on ${chain}`);
  return n;
};

/**
 * The table as the shared reader's listing (sodax-deposit.ts SodaxAssetListing): what a reviewed Sodax call may deposit
 * and pay out. Base is chain 8453 only; Stellar is its public network only (the reader itself also pins both).
 */
export const REVIEWED_SODAX_LISTING: SodaxAssetListing<ReviewedSodaxAsset> = Object.freeze({
  evm: Object.freeze({
    8453: Object.freeze({
      native: asset(nativeOn('Base')),
      tokens: Object.freeze(Object.fromEntries(on('Base').filter((h) => h.spoke !== 'native').map((h) => [h.spoke, asset(h)]))),
    }),
  }),
  stellar: Object.freeze({
    native: Object.freeze({ ...asset(nativeOn('Stellar')), assetContract: nativeOn('Stellar').assetContract as string }),
    assets: Object.freeze(Object.fromEntries(on('Stellar').filter((h) => h.spoke !== 'native').map((h) => [h.spoke, Object.freeze({ ...asset(h), assetContract: h.assetContract as string })]))),
  }),
});

/** The network a hub asset's token lives on, as known-tokens.ts keys it. */
export const SODAX_HUB_ASSET_NETWORKS = Object.freeze({ Base: Object.freeze({ kind: 'evm', chainId: 8453 }), Stellar: Object.freeze({ kind: 'stellar', networkPassphrase: STELLAR_MAINNET_PASSPHRASE }) } as const);
