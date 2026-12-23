// The reader of a Sodax USDC or USDT bridge that starts on Sonic mainnet (146): one `route(calls)` transaction from the user's
// own address on Sodax's wallet router, as @sodax/sdk builds it (BridgeService `createBridgeIntent`, SonicSpokeService
// `deposit`). The router runs the calls from the sender's own Sodax wallet on Sonic (its router wallet), all or nothing.
// Pure: it reads only the signed bytes, the signing address and the caller's listing, and derives the user's router
// wallet offline. Its one caller is the staff mainnet demo (mainnet-demo.ts assessEvm), with the Sonic config only (its
// one Sonic switch).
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
// reader holds exactly five calls (six with a partner fee, where the caller reads one: the demo's window), each with value 0, each on a pinned contract that reverts on failure (the Sonic
// token bridged, its Sodax vault, Sodax's hub asset manager), and the transaction's value 0. The Sonic token is one of
// SODAX_SONIC_BRIDGE_TOKENS: Sonic's USDC (the sodaUSDC vault's member there) or Sonic's USDT (the sodaUSDT vault's),
// each pinned by its address only: upgradeable proxies whose code is their issuers' and which the upgrade watch
// doesn't record (not among SODAX_SONIC_BRIDGE_READING.records), as for USDC on every network the demo uses. Both
// revert on failure (Circle's USDC; Sonic's USDT is OpenZeppelin's ERC-20, read from its verified source):
// 1. on the token, `transferFrom(the signer, the signer's own router wallet, amount)`, amount above 0: the router
//    wallet pulls exactly the approved amount from the user, and from no one else;
// 2. to 5. the bridge's four vault calls from that token (sodax-deposit.ts checkBridgeVaultCalls, the deposit reader's
//    own check, in its order and with its words), bound to the token's own vault: `approve(vault, amount)` on the
//    token, `deposit(the token, amount)` and `withdraw(a listed member of that vault on another network, amount ×
//    10^12)` on the vault, `transfer(that hub asset, the user's own wallet there, delivered exactly, no data)` on the
//    hub asset manager. "The user's own wallet" holds only with `receivers: { wallets }`; with 'shown' the recipient is
//    read (canonically, to be shown), never bound, as for every bridge (SodaxReceivers).
// Every amount is exact, so the calls spend exactly what call 1 pulled and nothing stays in the router wallet. The
// listing's `hub` member must list the token; USDT is read only when it does (sodax-deposit.ts bridgeVaultsOf), so for
// every other listing a USDT route reads as before, a bridge of an asset other than USDC.
import { parseFunctionSignature } from './decode/abi.ts';
import type { DecodedEvmTx } from './decode/evm.ts';
import { from0xHex } from './bytes.ts';
import {
  type SodaxAssetListing,
  type SodaxBridge,
  type SodaxHubListing,
  type SodaxListedAsset,
  type SodaxReceivers,
  type SodaxUnread,
  bridgeAddressOf as addressOf,
  bridgeOtherAsset as otherAsset,
  bridgeVaultsOf,
  bridgeBytesOf as bytesOf,
  bridgeDecodeOr as decodeOr,
  bridgeReading as reading,
  bridgeTokenOf as tokenOf,
  bridgeUintOf as uintOf,
  bridgeUnknownCall as unknownCall,
  bridgeWrongDestination as wrongDestination,
  checkBridgeVaultCalls,
} from './sodax-deposit.ts';
import { SODAX_BRIDGE_VAULTS, SODAX_USDC_VAULT_HUB_MEMBER, type SodaxBridgeVault } from './sodax-networks.ts';
import { SODAX_SONIC, sodaxSonicRouterWallet } from './sodax-sonic.ts';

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

/** A Sonic token a bridge from Sonic may move: its address, its decimals and the vault that takes it. */
export interface SodaxSonicBridgeToken {
  readonly address: string;
  readonly decimals: number;
  readonly vault: SodaxBridgeVault;
}
/**
 * The Sonic tokens a bridge from Sonic may move, one per bridge vault (sodax-networks.ts SODAX_BRIDGE_VAULTS): each
 * vault's member on Sonic. Sonic's USDC (as SODAX_SONIC_USDC) and Sonic's USDT (Tether's published code, an OpenZeppelin
 * ERC-20 whose `transferFrom` and `approve` revert on failure; bridged, its source Sonic Labs' page, which names no issuer; its vault
 * `tokenInfo` is recorded in test/fixtures/sodax-usdt-vault-reads.json). A token is read only for a listing whose `hub`
 * member lists it, and USDT only for a listing that reads the USDT vault at all.
 */
export const SODAX_SONIC_BRIDGE_TOKENS: readonly SodaxSonicBridgeToken[] = Object.freeze(
  SODAX_BRIDGE_VAULTS.map((vault) => Object.freeze({ address: vault.hubMember.hubAsset, decimals: vault.hubMember.decimals, vault })),
);

/** `route((address,uint256,bytes)[])` on the wallet router: the calls its sender's own router wallet runs. */
const ROUTE = parseFunctionSignature('route((address,uint256,bytes)[])');
const ERC20_TRANSFER_FROM = parseFunctionSignature('transferFrom(address,address,uint256)');
/** Exactly this many calls: the pull into the router wallet, then the bridge's four vault calls (one more with a fee). */
const ROUTE_CALLS = 5;

/** A read bridge from Sonic: the deposit reader's bridge, from Sonic. */
export type SodaxSonicBridge = Omit<SodaxBridge, 'fromChain'> & { readonly fromChain: 'Sonic' };

/** What the bridge spends on Sonic, and through whose router wallet. */
export interface SodaxSonicBridgeFacts<H extends SodaxListedAsset = SodaxListedAsset> {
  /** The listing's own entry for the Sonic token bridged (Sonic's USDC or USDT): its `hub` member's. */
  readonly asset: H;
  /** What leaves the user's address, in that token's smallest unit (6 decimals): exactly what the router wallet pulls. */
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
   * The caller's listing: its `hub` member must list the Sonic token bridged (Sonic's USDC, or Sonic's USDT), or
   * nothing on Sonic is read; its other networks are where a bridge may deliver (as for every bridge).
   */
  readonly listing: SodaxAssetListing & { readonly hub?: SodaxHubListing<H> };
  /** Who the bridge may deliver to (SodaxReceivers); without it a bridge is `unread`. */
  readonly receivers?: SodaxReceivers;
  /** `'read'`: the bridge may carry exactly one partner fee (SodaxBridgeFee), as a sixth call. Omitted: `unread`. */
  readonly bridgeFee?: 'read';
}

const eq = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/**
 * A transaction on Sonic mainnet to Sodax's wallet router: `not_sodax` unless the chain is 146 and `tx.to` is exactly
 * the router (SODAX_SONIC.walletRouter). Then exactly `route(calls)` with value 0 and the bridge's five calls, read in
 * this order, the first failing check giving the refusal: the listing, the call and its value, the number of calls,
 * the receivers, call 1, then calls 2 to 5. Any other call to the router, or any other list of calls (a swap through
 * the router, a cancel, fewer or more calls), is `unread`. Never throws.
 */
export function readSodaxSonicBridge<H extends SodaxListedAsset>(tx: DecodedEvmTx, signer: string, options: SodaxSonicBridgeOptions<H>): SodaxSonicBridgeReading<H> {
  if (tx.chainId !== BigInt(SODAX_SONIC.chainId) || tx.to === null || !eq(tx.to, SODAX_SONIC.walletRouter)) return { kind: 'not_sodax' };
  return reading(() => {
    const hub = (Object.hasOwn(options.listing, 'hub') ? options.listing.hub : undefined) ?? unknownCall('a Sodax bridge on a chain Journear doesn’t list');
    // The Sonic tokens this listing reads: Sonic's USDC, and Sonic's USDT only with the USDT vault (bridgeVaultsOf). A
    // hub member that lists none of them reads nothing (for a listing without USDT: unless it lists Sonic's USDC).
    const vaults = bridgeVaultsOf(options.listing);
    const tokens = SODAX_SONIC_BRIDGE_TOKENS.filter((t) => vaults.includes(t.vault));
    // Only the hub member's own `tokens`: an inherited list is none.
    const listed: SodaxHubListing<H>['tokens'] = Object.hasOwn(hub, 'tokens') ? hub.tokens : {};
    if (!tokens.some((t) => Object.keys(listed).some((a) => eq(a, t.address)))) tokenOf(listed, SODAX_SONIC_USDC.address);
    if (tx.selector !== ROUTE.selector || tx.value !== 0n) unknownCall('a Sodax call other than a bridge');
    const [list] = decodeOr(ROUTE, from0xHex(tx.data), 'a Sodax call other than a bridge');
    if (!list || list.kind !== 'array' || (list.items.length !== ROUTE_CALLS && !(options.bridgeFee === 'read' && list.items.length === ROUTE_CALLS + 1))) return unknownCall('a Sodax call other than a bridge');
    if (!options.receivers) return unknownCall('a bridge whose recipient can’t be checked');
    const receivers = options.receivers;

    // Call 1: the user's own router wallet pulls the amount from the user, on a Sonic token it reads, with no value.
    const [pull, ...vaultCalls] = list.items;
    if (!pull || pull.kind !== 'tuple') return unknownCall('a malformed hub call');
    const [target, value, data] = pull.items;
    const token = tokens.find((t) => eq(addressOf(target), t.address)) ?? unknownCall(otherAsset(vaults));
    const asset = tokenOf(listed, token.address);
    if (uintOf(value) !== 0n) unknownCall('a bridge call on another contract');
    const [from, to, pulled] = decodeOr(ERC20_TRANSFER_FROM, from0xHex(bytesOf(data)), 'a bridge call other than transferFrom');
    const routerWallet = sodaxSonicRouterWallet(signer);
    if (!eq(addressOf(from), signer) || !eq(addressOf(to), routerWallet)) wrongDestination('a bridge from another wallet');
    const amount = uintOf(pulled);
    if (amount <= 0n) unknownCall('a bridge of nothing');

    // Calls 2 to 5: the deposit reader's own bridge check, from that token and bound to its vault, for exactly the
    // amount pulled.
    const read = checkBridgeVaultCalls(vaultCalls, { hubAsset: token.address, decimals: token.decimals, network: 'sonic', vault: token.vault }, amount, receivers, options.listing, options.bridgeFee);
    const bridge: SodaxSonicBridge = { symbol: read.symbol, amount: read.amount, fromChain: 'Sonic', toChain: read.toChain, recipient: read.recipient, ...(read.fee ? { fee: read.fee } : {}) };
    return { kind: 'bridge', asset, amount, routerWallet, maxFee: tx.maxFeeWei, bridge };
  });
}
