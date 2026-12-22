// Sodax on its hub's own network, Sonic mainnet (146): the data a swap that starts or pays out on Sonic is read
// with. It switches nothing on: the staff mainnet demo reads it, and signs on 146 only in a build whose env manifest
// names Sonic (`evm.mainnet.preview`, chain 146).
//
// - SODAX_SONIC: the chain, Sodax's intents contract (the shared reader's) and its wallet router.
// - sodaxSonicRouterWallet: the address Sodax's wallet router answers for a user on Sonic itself, derived offline.
//   It is Sodax's contract wallet, computed for a check, never one of Journear's wallets: no user key, path or address
//   of Journear's is derived here (test/sodax-sonic.test.ts pins the existing derivations unchanged beside it).
// - SODAX_SONIC_ROUTER_READING: the router code that derivation was read from, held equal to the upgrade watch's
//   `sodax-sonic-wallet-router` record by test. A router upgrade fails the watch and names this reading.
// - SODAX_SONIC_TOKENS: S and the four Sonic tokens, by EIP-55 address, as a listing's `hub` member takes them. Every
//   token is also a row on Journear's token list (known-tokens.ts, KNOWN_TOKENS, checked by the Tech Lead on
//   2026-12-22); test/sodax-sonic.test.ts holds the two equal and both to the chain's answers.
import { keccak_256 } from '@noble/hashes/sha3';
import { checksumEvmAddress } from './addresses.ts';
import { concatBytes, from0xHex } from './bytes.ts';
import { CREATE3_PROXY_INITCODE_HASH, SODAX, type SodaxHubListing } from './sodax-deposit.ts';

export const SODAX_SONIC = Object.freeze({
  chainId: 146,
  /** Sodax's intents contract on Sonic (the shared reader's SODAX.intents): a Sonic-start swap's `createIntent` goes here. */
  intents: SODAX.intents,
  /**
   * Sodax's wallet router on Sonic (@sodax/sdk 2.4.0's packaged config, `walletRouter`): the factory of a Sonic user's
   * own Sodax wallet, the intent's creator for a swap that starts on Sonic. A 163-byte EIP-1967 proxy (UUPS), owned by
   * Sodax's Safe (read 2026-12-21, two providers).
   */
  walletRouter: '0xC67C3e55c665E78b25dc9829B3Aa5af47d914733',
});

/**
 * The router's code sodaxSonicRouterWallet's derivation was read against (2026-12-21, Sonic Labs and PublicNode agreeing; its source
 * is not verified on an explorer we could read, so the derivation is pinned to the router's own answers, six addresses,
 * by test). `code` names the upgrade watch's record; test/sodax-sonic.test.ts holds the rest equal to it.
 */
export const SODAX_SONIC_ROUTER_READING = Object.freeze({
  code: 'sodax-sonic-wallet-router',
  proxy: '0xc67c3e55c665e78b25dc9829b3aa5af47d914733',
  implementation: '0x6325cdcbfa700ce5bf662e273a65a54ad1d435fa',
  implementationCodeHash: '0x6f46bfb818e45977e78368d44c3226b475fe66d97a1d8b4c8bc70beb7a53f7d2',
});

/**
 * The address Sodax's wallet router answers from `getDeployedAddress(user)` for the EVM address `user` on Sonic:
 * salt = keccak256(router ‖ user's 20 bytes), proxy = the CREATE2 address (deployer the router) of the CREATE3 proxy
 * under that salt, wallet = the address that proxy's first CREATE gives. The same CREATE3 steps as sodaxHubWallet, with
 * the router as deployer and no relay chain id in the salt, so it is never the user's hub wallet for 146. Offline, so a
 * signature needs no network read. A router upgrade that changes this is the watch's to catch (fail closed).
 */
export function sodaxSonicRouterWallet(user: string): string {
  const bytes = from0xHex(user);
  if (bytes.length !== 20) throw new Error('EVM address must be 20 bytes');
  const router = from0xHex(SODAX_SONIC.walletRouter);
  const salt = keccak_256(concatBytes(router, bytes));
  const proxy = keccak_256(concatBytes(Uint8Array.of(0xff), router, salt, from0xHex(CREATE3_PROXY_INITCODE_HASH))).subarray(12);
  return checksumEvmAddress(keccak_256(concatBytes(Uint8Array.of(0xd6, 0x94), proxy, Uint8Array.of(0x01))).subarray(12));
}

/** One Sonic asset: its symbol and decimals, the token list's (known-tokens.ts). Unpriced: prices are the demo's. */
export interface SodaxSonicAsset {
  readonly symbol: string;
  readonly decimals: number;
}

// One constant per token, so each can be dropped on its own (with its row in known-tokens.ts) if its review fails.
/** Wrapped S: Sonic Labs' own wrapper of S. */
const WS = Object.freeze({ symbol: 'wS', decimals: 18 });
/** USDC: Circle's (its USDC contract addresses page, row "Sonic"). */
const USDC = Object.freeze({ symbol: 'USDC', decimals: 6 });
/** USDT, bridged: Sonic Labs' page ("USDT (Bridged)") is its source, by the Tech Lead's decision; the page names no issuer. Priced as USDT. */
const USDT = Object.freeze({ symbol: 'USDT', decimals: 6 });
/** WETH, bridged ("Wrapped Ether on Sonic", minted by Sonic Labs' Gateway bridge). To be priced as ETH. */
const WETH = Object.freeze({ symbol: 'WETH', decimals: 18 });

// KNOWN_TOKENS: the Tech Lead's check, 2026-12-22.
/**
 * S (the coin, `0x0` in an intent) and the four Sonic tokens a swap may spend or pay out on Sonic, by EIP-55 address.
 * No hub asset: Sonic's own tokens are not hub assets (the hub asset manager's `assetInfo` answers chain 0 for each),
 * so none of them can ever match another network's output. Each token is listed on KNOWN_TOKENS;
 * the demo takes one only while its row is listed (mainnet-demo.ts rowCleared).
 */
export const SODAX_SONIC_TOKENS: SodaxHubListing<SodaxSonicAsset> = Object.freeze({
  native: Object.freeze({ symbol: 'S', decimals: 18 }),
  tokens: Object.freeze({
    '0x039e2fB66102314Ce7b64Ce5Ce3E5183bc94aD38': WS,
    '0x29219dd400f2Bf60E5a23d13Be72B486D4038894': USDC,
    '0x6047828dc181963ba44974801FF68e538dA5eaF9': USDT,
    '0x50c42dEAcD8Fc9773493ED674b675bE577f2634b': WETH,
  }),
});
