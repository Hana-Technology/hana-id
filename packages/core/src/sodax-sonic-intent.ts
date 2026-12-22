// The reader of a Sodax swap that starts on Sonic mainnet (146): one plain transaction from the user's own address,
// `createIntent(intent)` straight on Sodax's intents contract, as @sodax/sdk builds it (SonicSpokeService
// `createSwapIntent`). No deposit, no hub wallet, no hub calls: the contract pulls the input from the sender itself.
// Pure: it reads only the signed bytes, the signing address and the caller's listing, and derives the user's Sodax
// wallet on Sonic offline. The staff mainnet demo calls it, with a listing that has Sonic, only in a build whose env
// manifest names Sonic (`evm.mainnet.preview`, chain 146); no other build signs anything on 146.
//
// A swap is read completely or not read: `not_sodax` (not a call to the intents contract on Sonic), `unread` with
// the reason and the words (the deposit reader's reasons), or `swap`, the same swap reading a deposit's hub calls give
// (sodax-deposit.ts SodaxSwap). Never thrown. The decoder is the approval page's own (canonical encodings only,
// nothing trailing), so what is read here is what the chain executes.
//
// SECURITY: what the reading rests on is the intents implementation read from its source (reviewed-programs.ts
// SODAX_SONIC_INTENT_READING, held equal to the upgrade watch's `sodax-intents` record by test). In that code, with
// no intent data (no hook), `createIntent` takes `inputAmount + fee` of the input token from the sender: a token by
// `transferFrom(msg.sender)`, S by requiring `msg.value` to equal it, while a token intent's `msg.value` is not
// checked and would stay in the contract. `creator` is not compared with the sender; it may cancel at any time, and
// anyone may after the deadline, with the refund sent to `srcAddress` on `srcChain` (straight to that address when
// `srcChain` is the hub's own id, 146). `createIntent` checks no deadline, ratio or destination, and `fillIntent`
// never reads the deadline: a fill stays possible after it until someone cancels, so the minimum output is the only
// price protection. So the reader holds:
// - the creator is exactly the signing address's own Sodax wallet on Sonic (sodaxSonicRouterWallet), nothing else;
// - the input is S (`0x0`) or a token the listing's `hub` member has, above 0; the transaction's value is exactly the
//   input amount for S and exactly 0 for a token, so nothing is left behind in the contract;
// - the source is Sonic (146) and the signing address's own 20 bytes, so a refund comes straight back to the user;
// - then the shared destination and terms checks of every deposit reader (sodax-deposit.ts checkSwapDestination,
//   checkSwapTerms): a network the listing has, the user's own wallet there, a listed asset of that network; no named
//   solver, no intent data at all (no hook, no delivery data, no array; with `fees: 'read'`, one partner fee entry), not
//   partly fillable, a deadline that exists and, unless the caller only shows the receiver, is after now and at most
//   an hour away.
import { from0xHex } from './bytes.ts';
import type { DecodedEvmTx } from './decode/evm.ts';
import {
  SODAX_CREATE_INTENT,
  type SodaxAssetListing,
  type SodaxListedAsset,
  type SodaxReceivers,
  type SodaxSwap,
  type SodaxUnread,
  addressOf,
  bytesOf,
  checkSwapDestination,
  checkSwapTerms,
  decodeOr,
  reading,
  swapFeeEntry,
  tokenOf,
  uintOf,
  unknownCall,
  wrongDestination,
} from './sodax-deposit.ts';
import { SODAX_SONIC, sodaxSonicRouterWallet } from './sodax-sonic.ts';

/** What the swap spends on Sonic, and who created it: the signing address's own Sodax wallet. */
export interface SodaxSonicIntentFacts<H extends SodaxListedAsset = SodaxListedAsset> {
  /** The listing's own entry for the input: its `hub` member's S or token. */
  readonly asset: H;
  /** The input's address as the intent names it: a listed `hub` token, or the zero address for S. */
  readonly token: string;
  /** The input is S, the coin (`0x0`), sent as the transaction's value. */
  readonly native: boolean;
  /** What leaves the user's address, in the input's smallest unit: the intent's input amount, and its fee when one is read. */
  readonly amount: bigint;
  /** The intent's creator, EIP-55: the signing address's own Sodax wallet on Sonic (sodaxSonicRouterWallet). */
  readonly creator: string;
  /** The most the transaction's network fee can be, in wei of S. */
  readonly maxFee: bigint;
}

export type SodaxSonicIntentReading<H extends SodaxListedAsset = SodaxListedAsset> =
  | { readonly kind: 'not_sodax' }
  | SodaxUnread
  | (SodaxSonicIntentFacts<H> & { readonly kind: 'swap'; readonly swap: SodaxSwap });

export interface SodaxSonicIntentOptions<H extends SodaxListedAsset = SodaxListedAsset> {
  /** The caller's listing: its `hub` member is what a swap may spend on Sonic; without it nothing on Sonic is read. */
  readonly listing: SodaxAssetListing & { readonly hub?: { readonly native: H; readonly tokens: Readonly<Record<string, H>> } };
  /** Who the swap may deliver to (SodaxReceivers); without it a swap is `unread`. */
  readonly receivers?: SodaxReceivers;
  /** The server-corrected time. */
  readonly nowMs: number;
  /** `'read'`: the intent may carry exactly one partner fee entry (SodaxSwapFee), taken on top of the input. */
  readonly fees?: 'read';
}

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const eq = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/**
 * A transaction on Sonic mainnet to Sodax's intents contract: `not_sodax` unless the chain is 146 and `tx.to` is exactly
 * the intents contract (SODAX_SONIC.intents). Then exactly `createIntent(intent)` (the approval page's decoder: one
 * canonical encoding, nothing trailing), read in this order, the first failing check giving the refusal: the input
 * and the value, the receivers, the source (creator, source chain, source address), the destination, the terms.
 * Any other call to the intents contract (a cancel, a fill) is `unread`. Never throws.
 */
export function readSodaxSonicIntent<H extends SodaxListedAsset>(tx: DecodedEvmTx, signer: string, options: SodaxSonicIntentOptions<H>): SodaxSonicIntentReading<H> {
  if (tx.chainId !== BigInt(SODAX_SONIC.chainId) || tx.to === null || !eq(tx.to, SODAX_SONIC.intents)) return { kind: 'not_sodax' };
  return reading(() => {
    const hub = (Object.hasOwn(options.listing, 'hub') ? options.listing.hub : undefined) ?? unknownCall('a Sodax swap on a chain Journear doesn’t list');
    if (tx.selector !== SODAX_CREATE_INTENT.selector) unknownCall('a Sodax call other than a swap');
    const [intent] = decodeOr(SODAX_CREATE_INTENT, from0xHex(tx.data), 'a Sodax swap that doesn’t decode');
    if (!intent || intent.kind !== 'tuple') return unknownCall('a malformed intent');
    const items = intent.items;

    // What it spends: S (the value) or a listed Sonic token (pulled from the sender), never both.
    const inputToken = addressOf(items[2]);
    const native = eq(inputToken, ZERO_ADDRESS);
    // `tokens` only as hub's own member: inherited, hub lists no tokens.
    const asset = native ? hub.native : tokenOf(Object.hasOwn(hub, 'tokens') ? hub.tokens : {}, inputToken);
    const inputAmount = uintOf(items[4]);
    if (inputAmount === 0n) unknownCall('a swap of nothing');
    const data = from0xHex(bytesOf(items[13]));
    // The contract pulls the partner fee on top of the input amount.
    const amount = inputAmount + (options.fees === 'read' && data.length > 0 ? swapFeeEntry(data).amount : 0n);
    if (native ? tx.value !== amount : tx.value !== 0n) unknownCall('a swap sent with the wrong amount of S');

    if (!options.receivers) return unknownCall('a swap whose recipient can’t be checked');
    const receivers = options.receivers;

    // The source: the user's own Sodax wallet on Sonic creates it, and a refund goes straight back to the user on Sonic.
    const creator = sodaxSonicRouterWallet(signer);
    if (!eq(addressOf(items[1]), creator)) wrongDestination('a swap created for another wallet');
    if (uintOf(items[8]) !== BigInt(SODAX_SONIC.chainId)) wrongDestination('a swap that names another source chain');
    if (!eq(bytesOf(items[10]), signer)) wrongDestination('a swap that names another source address');

    const to = checkSwapDestination(items, options.listing, receivers);
    // Without the fee option any intent data is refused, so the input amount is what leaves the user's address.
    const swap = checkSwapTerms(items, amount, options.nowMs, receivers, to, options.fees);
    return { kind: 'swap', asset, token: inputToken, native, amount, creator, maxFee: tx.maxFeeWei, swap };
  });
}
