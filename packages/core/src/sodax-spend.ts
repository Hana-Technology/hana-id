// What a call to one of Sodax's own contracts takes from the signer: which asset and how much, and who it names as paid
// (sodax-payees.ts, for the window only). The staff mainnet demo (mainnet-demo.ts) values a Sodax swap or bridge with it
// against its limit per transaction. The demo trusts the Sodax SDK for the rest of the call: who is paid, what comes out,
// a minimum, a deadline, a partner fee are not checked here (the full readers, sodax-deposit.ts and the two Sonic ones,
// still read them for the window to show).
//
// Pure: signed bytes, the signing address and the caller's listing. `unread` (with the full readers' reasons and words)
// when the asset or the amount can't be read, or the asset isn't listed. Never throws. The caller has checked that the
// call is to Sodax's contract, on its network.
//
// SECURITY: it reads what leaves the signer's own address. What the call does with something already in the user's own
// Sodax wallet (the hub wallet of a deposit, the router wallet on Sonic) is not counted.
import { parseFunctionSignature } from './decode/abi.ts';
import type { DecodedEvmTx } from './decode/evm.ts';
import type { StellarTransaction } from './decode/stellar.ts';
import { from0xHex } from './bytes.ts';
import { SODAX_BRIDGE_VAULTS, SODAX_NETWORKS, type SodaxNetwork } from './sodax-networks.ts';
import { SODAX_HUB_ASSETS } from './sodax-hub-assets.ts';
import { INTENT_DATA_FEE, type SodaxPayee, depositPayees, feeEntryOf, hubCallPayees, intentEntries, intentPayees } from './sodax-payees.ts';
import {
  SODAX_CREATE_INTENT,
  type SodaxAssetListing,
  type SodaxHubListing,
  type SodaxListedAsset,
  type SodaxUnread,
  addressOf,
  bytesOf,
  checkDepositAuth,
  decodeOr,
  evmDepositSpend,
  reading,
  stellarDepositSpend,
  tokenOf,
  uintOf,
  unknownCall,
} from './sodax-deposit.ts';

export interface SodaxSpend<A extends SodaxListedAsset = SodaxListedAsset> {
  readonly kind: 'spend';
  /** The listing's own entry for what is spent. */
  readonly asset: A;
  /** The token's address on its network (EVM) or its Stellar asset contract; null for the network's own coin. */
  readonly token: string | null;
  /** What leaves the signer's address, in the asset's smallest unit. */
  readonly amount: bigint;
  /** The network's coin sent beside a token, in its smallest unit (0n when none, or when the asset is that coin). */
  readonly extraNativeValue: bigint;
  /** Everyone the call names as paid or credited, as far as it can be read. For the window: it refuses nothing. */
  readonly pays: readonly SodaxPayee[];
}

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const eq = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** A deposit on an EVM network's asset manager: exactly `transfer(token, to, amount, data)`. */
export function sodaxEvmDepositSpend<A extends SodaxListedAsset>(tx: DecodedEvmTx, chainId: number, listing: SodaxAssetListing<A, A>): SodaxSpend<A> | SodaxUnread {
  return reading(() => {
    const { asset, native, token, amount, extraNativeValue, to, data } = evmDepositSpend(tx, chainId, listing);
    return { kind: 'spend', asset, token: native ? null : token, amount, extraNativeValue, pays: depositPayees(to, data, { amount, decimals: asset.decimals }) };
  });
}

/**
 * Operation `index`, a deposit on Stellar's asset manager. Every authorization must be the signer's, for exactly this
 * deposit and its own token transfer: they bound what the call can take.
 */
export function sodaxStellarDepositSpend<A extends SodaxListedAsset>(tx: StellarTransaction, index: number, signer: string, listing: SodaxAssetListing<A, A>): SodaxSpend<A> | SodaxUnread {
  return reading(() => {
    const op = tx.operations[index];
    if (!op || op.type !== 'invokeHostFunction' || op.hostFunction.type !== 'invokeContract') return unknownCall('a Sodax call other than a deposit');
    const call = op.hostFunction;
    const { asset, contract, amount, to, data } = stellarDepositSpend(call, signer, listing);
    checkDepositAuth(op.auth, call, contract, signer, call.contract, amount);
    return { kind: 'spend', asset, token: contract === listing.stellar.native.assetContract ? null : contract, amount, extraNativeValue: 0n, pays: depositPayees(to, data, { amount, decimals: asset.decimals }) };
  });
}

/** A swap from Sonic: `createIntent` on Sodax's intents contract takes the input and its partner fee from the sender. */
export function sodaxSonicIntentSpend<H extends SodaxListedAsset>(tx: DecodedEvmTx, hub: SodaxHubListing<H> | undefined): (SodaxSpend<H> & { readonly toNetwork: SodaxNetwork | null }) | SodaxUnread {
  return reading(() => {
    if (hub === undefined) return unknownCall('a Sodax swap on a chain Journear doesn’t list');
    if (tx.selector !== SODAX_CREATE_INTENT.selector) unknownCall('a Sodax call other than a swap');
    const [intent] = decodeOr(SODAX_CREATE_INTENT, from0xHex(tx.data), 'a Sodax swap that doesn’t decode');
    if (!intent || intent.kind !== 'tuple') return unknownCall('a malformed intent');
    const items = intent.items;
    const token = addressOf(items[2]);
    const relayId = uintOf(items[9]);
    const toNetwork = SODAX_NETWORKS.find((n) => BigInt(n.relayChainId) === relayId) ?? null;
    // S goes with the transaction, so its value is exactly what leaves.
    if (eq(token, ZERO_ADDRESS)) return { kind: 'spend', asset: hub.native, token: null, amount: tx.value, extraNativeValue: 0n, toNetwork, pays: intentPayees(items, { amount: tx.value, decimals: hub.native.decimals }) };
    const asset = tokenOf(ownTokens(hub), token);
    const amount = uintOf(items[4]) + intentFee(from0xHex(bytesOf(items[13])));
    return { kind: 'spend', asset, token, amount, extraNativeValue: tx.value, toNetwork, pays: intentPayees(items, { amount, decimals: asset.decimals }) };
  });
}

const ROUTE = parseFunctionSignature('route((address,uint256,bytes)[])');
const ERC20_TRANSFER_FROM = parseFunctionSignature('transferFrom(address,address,uint256)');

/**
 * A bridge from Sonic: `route(calls)` on Sodax's wallet router runs the calls from the signer's own router wallet, which
 * takes from the signer only by a token's `transferFrom` naming them. Exactly one token, listed; its pulls added up.
 */
export function sodaxSonicRouteSpend<H extends SodaxListedAsset>(tx: DecodedEvmTx, signer: string, hub: SodaxHubListing<H> | undefined): (SodaxSpend<H> & { readonly toHeldNetwork: boolean }) | SodaxUnread {
  return reading(() => {
    if (hub === undefined) return unknownCall('a Sodax bridge on a chain Journear doesn’t list');
    if (tx.selector !== ROUTE.selector) unknownCall('a Sodax call other than a bridge');
    const [calls] = decodeOr(ROUTE, from0xHex(tx.data), 'a Sodax call other than a bridge');
    if (!calls || calls.kind !== 'array') return unknownCall('a Sodax call other than a bridge');
    const pulls: { token: string; asset: H; amount: bigint }[] = [];
    for (const call of calls.items) {
      if (call.kind !== 'tuple') return unknownCall('a malformed hub call');
      const target = addressOf(call.items[0]);
      const data = bytesOf(call.items[2]);
      if (!data.toLowerCase().startsWith(ERC20_TRANSFER_FROM.selector)) continue;
      const [from, , value] = decodeOr(ERC20_TRANSFER_FROM, from0xHex(data), 'a bridge call that doesn’t decode');
      if (!eq(addressOf(from), signer)) continue;
      const asset: H = tokenOf(ownTokens(hub), target);
      pulls.push({ token: target, asset, amount: uintOf(value) });
    }
    const [first] = pulls;
    if (!first) return unknownCall('a bridge of nothing');
    if (!pulls.every((p) => eq(p.token, first.token))) return unknownCall('a bridge that takes more than one token');
    const data = tx.data.toLowerCase();
    const amount = pulls.reduce((sum, p) => sum + p.amount, 0n);
    return { kind: 'spend', token: first.token, asset: first.asset, amount, extraNativeValue: tx.value, pays: hubCallPayees(calls.items, { amount, decimals: first.asset.decimals }), toHeldNetwork: SOLANA_SUI_HUB_ASSETS.some((a) => data.includes(a)) };
  });
}

/** The hub assets that stand for Solana's and Sui's tokens, as they are written in a call's data. */
const SOLANA_SUI_HUB_ASSETS: readonly string[] = Object.freeze(
  [...SODAX_HUB_ASSETS, ...SODAX_BRIDGE_VAULTS.flatMap((v) => v.members)].filter((a) => a.network === 'solana' || a.network === 'sui').map((a) => a.hubAsset.slice(2).toLowerCase()),
);

/** `tokens` only as the listing's own member: inherited, it lists none. */
const ownTokens = <H extends SodaxListedAsset>(hub: SodaxHubListing<H>): SodaxHubListing<H>['tokens'] => (Object.hasOwn(hub, 'tokens') ? hub.tokens : {});

/**
 * The partner fee the intents contract takes on top of the input: a fee entry's, or 0 without one. The contract takes
 * the first fee entry that isn't all zero; the largest is never below it.
 */
const intentFee = (data: Uint8Array): bigint =>
  intentEntries(data)
    .filter((e) => e.type === INTENT_DATA_FEE)
    .reduce((most, e) => {
      const { amount } = feeEntryOf(e.data);
      return amount > most ? amount : most;
    }, 0n);
