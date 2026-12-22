// Frozen copy of src/sodax-sonic-bridge.ts before the Sonic swaps plan's USDT bridge piece (the USDT bridge), at add4784da (piece D1's head, with
// piece D3), for test/sodax-s6d5a-differential.test.ts. Unchanged but for its imports, re-pointed to src/ (and, for
// the bridge reader, to the frozen deposit reader beside it). Never edit.
// The reader of a Sodax USDC bridge that starts on Sonic mainnet (146): one `route(calls)` transaction from the user's
// own address on Sodax's wallet router, as @sodax/sdk builds it (BridgeService `createBridgeIntent`, SonicSpokeService
// `deposit`). The router runs the calls from the sender's own Sodax wallet on Sonic (its router wallet), all or nothing.
// Pure: it reads only the signed bytes, the signing address and the caller's listing, and derives the user's router
// wallet offline. Nothing calls it yet, and no build signs anything on 146 because of it.
//
// A bridge is read completely or not read: `not_sodax` (not a call to the wallet router on Sonic), `unread` with the
// reason and the words (the deposit reader's reasons), or `bridge`, the same bridge reading a deposit's hub calls give
// (sodax-deposit.ts SodaxBridge), from "Sonic". Never thrown. The decoder is the approval page's own (canonical
// encodings only, nothing trailing), so what is read here is what the chain executes.
//
// SECURITY: what the reading rests on is the router and its wallet code read from their source (the Sodax integration
// doc, section 13; reviewed-programs.ts SODAX_SONIC_BRIDGE_READING, held equal to the upgrade watch's records by test).
// In that code `route` takes the wallet from the sender alone, runs every call from it and reverts whole if any call
// reverts; a call that returns `false` without reverting, or a call to an address with no code, is not caught. So the
// reader holds exactly five calls, each with value 0, each on a pinned contract that reverts on failure (Sonic's USDC,
// Sodax's sodaUSDC vault, Sodax's hub asset manager), and the transaction's value 0. Sonic's USDC is pinned by its
// address only: it is Circle's upgradeable proxy, its code is Circle's and the upgrade watch doesn't record it (it is
// not among SODAX_SONIC_BRIDGE_READING.records), as for USDC on every network the demo uses:
// 1. on Sonic's USDC, `transferFrom(the signer, the signer's own router wallet, amount)`, amount above 0: the router
//    wallet pulls exactly the approved amount from the user, and from no one else;
// 2. to 5. the USDC bridge's four vault calls from Sonic's USDC (sodax-deposit.ts checkBridgeVaultCalls, the deposit
//    reader's own check, in its order and with its words): `approve(vault, amount)` on Sonic's USDC,
//    `deposit(Sonic's USDC, amount)` and `withdraw(a listed member's hub asset on another network, amount × 10^12)` on
//    the vault, `transfer(that hub asset, the user's own wallet there, delivered exactly, no data)` on the hub asset
//    manager. "The user's own wallet" holds only with `receivers: { wallets }`; with 'shown' the recipient is read
//    (canonically, to be shown), never bound, as for every bridge (SodaxReceivers).
// Every amount is exact, so the calls spend exactly what call 1 pulled and nothing stays in the router wallet. USDC
// only: no other Sonic token is bridged. The listing's `hub` member must list Sonic's USDC; without it nothing is read.
import { parseFunctionSignature } from '../../src/decode/abi.ts';
import type { DecodedEvmTx } from '../../src/decode/evm.ts';
import { from0xHex } from '../../src/bytes.ts';
import {
  type SodaxAssetListing,
  type SodaxBridge,
  type SodaxHubListing,
  type SodaxListedAsset,
  type SodaxReceivers,
  type SodaxUnread,
  bridgeAddressOf as addressOf,
  bridgeBytesOf as bytesOf,
  bridgeDecodeOr as decodeOr,
  bridgeReading as reading,
  bridgeTokenOf as tokenOf,
  bridgeUintOf as uintOf,
  bridgeUnknownCall as unknownCall,
  bridgeWrongDestination as wrongDestination,
  checkBridgeVaultCalls,
} from './sodax-deposit.ts';
import { SODAX_USDC_VAULT_HUB_MEMBER } from '../../src/sodax-networks.ts';
import { SODAX_SONIC, sodaxSonicRouterWallet } from '../../src/sodax-sonic.ts';

/**
 * Sonic's USDC (Circle's, sodax-sonic.ts SODAX_SONIC_TOKENS), as the sodaUSDC vault takes it: the vault's own member on
 * Sonic (sodax-networks.ts SODAX_USDC_VAULT_HUB_MEMBER, which this is derived from: one pin for both directions of the
 * bridge), no hub asset in front of it, 6 decimals. The vault's `tokenInfo` for it (supported, no deposit or
 * withdrawal fee, 6 decimals) is recorded in test/fixtures/sodax-sonic-vault-reads.json. A fee the vault later charged
 * would fail closed: the withdrawal would no longer cover the exact delivery, so the route reverts whole. Pinned by
 * address only: Circle's upgradeable proxy, whose code is Circle's and unwatched. The one Sonic token a bridge from
 * Sonic moves.
 */
export const SODAX_SONIC_USDC = Object.freeze({ address: SODAX_USDC_VAULT_HUB_MEMBER.hubAsset, decimals: SODAX_USDC_VAULT_HUB_MEMBER.decimals });

/** `route((address,uint256,bytes)[])` on the wallet router: the calls its sender's own router wallet runs. */
const ROUTE = parseFunctionSignature('route((address,uint256,bytes)[])');
const ERC20_TRANSFER_FROM = parseFunctionSignature('transferFrom(address,address,uint256)');
/** Exactly this many calls: the pull into the router wallet, then the bridge's four vault calls. */
const ROUTE_CALLS = 5;

/** A read bridge from Sonic: the deposit reader's bridge, from Sonic. */
export type SodaxSonicBridge = Omit<SodaxBridge, 'fromChain'> & { readonly fromChain: 'Sonic' };

/** What the bridge spends on Sonic, and through whose router wallet. */
export interface SodaxSonicBridgeFacts<H extends SodaxListedAsset = SodaxListedAsset> {
  /** The listing's own entry for Sonic's USDC: its `hub` member's. */
  readonly asset: H;
  /** What leaves the user's address, in USDC's smallest unit (6 decimals): exactly what the router wallet pulls. */
  readonly amount: bigint;
  /** The signing address's own Sodax wallet on Sonic (sodaxSonicRouterWallet), EIP-55: what the user approves. */
  readonly routerWallet: string;
  /** The most the transaction's network fee can be, in wei of S. */
  readonly maxFee: bigint;
}

export type SodaxSonicBridgeReading<H extends SodaxListedAsset = SodaxListedAsset> =
  | { readonly kind: 'not_sodax' }
  | SodaxUnread
  | (SodaxSonicBridgeFacts<H> & { readonly kind: 'bridge'; readonly bridge: SodaxSonicBridge });

export interface SodaxSonicBridgeOptions<H extends SodaxListedAsset = SodaxListedAsset> {
  /**
   * The caller's listing: its `hub` member must list Sonic's USDC, or nothing on Sonic is read; its other networks are
   * where a bridge may deliver (as for every bridge).
   */
  readonly listing: SodaxAssetListing & { readonly hub?: SodaxHubListing<H> };
  /** Who the bridge may deliver to (SodaxReceivers); without it a bridge is `unread`. */
  readonly receivers?: SodaxReceivers;
}

const eq = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/**
 * A transaction on Sonic mainnet to Sodax's wallet router: `not_sodax` unless the chain is 146 and `tx.to` is exactly
 * the router (SODAX_SONIC.walletRouter). Then exactly `route(calls)` with value 0 and the five calls above, read in
 * this order, the first failing check giving the refusal: the listing, the call and its value, the number of calls,
 * the receivers, call 1, then calls 2 to 5. Any other call to the router, or any other list of calls (a swap through
 * the router, a cancel, fewer or more calls), is `unread`. Never throws.
 */
export function readSodaxSonicBridge<H extends SodaxListedAsset>(tx: DecodedEvmTx, signer: string, options: SodaxSonicBridgeOptions<H>): SodaxSonicBridgeReading<H> {
  if (tx.chainId !== BigInt(SODAX_SONIC.chainId) || tx.to === null || !eq(tx.to, SODAX_SONIC.walletRouter)) return { kind: 'not_sodax' };
  return reading(() => {
    const hub = (Object.hasOwn(options.listing, 'hub') ? options.listing.hub : undefined) ?? unknownCall('a Sodax bridge on a chain Journear doesn’t list');
    const asset = tokenOf(hub.tokens, SODAX_SONIC_USDC.address);
    if (tx.selector !== ROUTE.selector || tx.value !== 0n) unknownCall('a Sodax call other than a bridge');
    const [list] = decodeOr(ROUTE, from0xHex(tx.data), 'a Sodax call other than a bridge');
    if (!list || list.kind !== 'array' || list.items.length !== ROUTE_CALLS) return unknownCall('a Sodax call other than a bridge');
    if (!options.receivers) return unknownCall('a bridge whose recipient can’t be checked');
    const receivers = options.receivers;

    // Call 1: the user's own router wallet pulls the amount from the user, on Sonic's USDC, with no value.
    const [pull, ...vaultCalls] = list.items;
    if (!pull || pull.kind !== 'tuple') return unknownCall('a malformed hub call');
    const [target, value, data] = pull.items;
    if (!eq(addressOf(target), SODAX_SONIC_USDC.address)) unknownCall('a bridge of an asset other than USDC');
    if (uintOf(value) !== 0n) unknownCall('a bridge call on another contract');
    const [from, to, pulled] = decodeOr(ERC20_TRANSFER_FROM, from0xHex(bytesOf(data)), 'a bridge call other than transferFrom');
    const routerWallet = sodaxSonicRouterWallet(signer);
    if (!eq(addressOf(from), signer) || !eq(addressOf(to), routerWallet)) wrongDestination('a bridge from another wallet');
    const amount = uintOf(pulled);
    if (amount <= 0n) unknownCall('a bridge of nothing');

    // Calls 2 to 5: the deposit reader's own bridge check, from Sonic's USDC, for exactly the amount pulled.
    const read = checkBridgeVaultCalls(vaultCalls, { hubAsset: SODAX_SONIC_USDC.address, decimals: SODAX_SONIC_USDC.decimals, network: 'sonic' }, amount, receivers, options.listing);
    const bridge: SodaxSonicBridge = { symbol: read.symbol, amount: read.amount, fromChain: 'Sonic', toChain: read.toChain, recipient: read.recipient };
    return { kind: 'bridge', asset, amount, routerWallet, maxFee: tx.maxFeeWei, bridge };
  });
}
