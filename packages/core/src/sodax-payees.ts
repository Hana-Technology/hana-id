// Who a call to one of Sodax's own contracts names as paid or credited, wherever that part can be read, even when the
// rest of the call can't: the staff mainnet demo's window says when one of them isn't the user. The full readers
// (sodax-deposit.ts and the two Sonic ones) read a call only as a whole, so on their own they would leave a legible
// stranger inside an odd call unnamed.
//
// Pure, and never throws: a part that can't be read names nobody, and says nothing about the others. It decides
// nothing and binds nothing; the window compares each address with the user's own (mainnet-demo.ts demoSodaxView).
import { type AbiType, type AbiValue, decodeAbiParameters, parseFunctionSignature } from './decode/abi.ts';
import { from0xHex, toHex } from './bytes.ts';
import { SODAX_HUB_ASSETS } from './sodax-hub-assets.ts';
import { SODAX_BRIDGE_VAULTS, SODAX_HUB_DESTINATION, SODAX_NETWORKS } from './sodax-networks.ts';
import { ERC20_TRANSFER, HUB_CALLS, SODAX, SODAX_CREATE_INTENT, SODAX_SPOKE_TRANSFER, addressOf, bytesOf, decodeOr, ownRecipient, reading, uintOf, unknownCall } from './sodax-deposit.ts';

export interface SodaxPayee {
  /** Where the address is: a network's own, or `hub`, Sonic, where a user also has Sodax wallets. */
  readonly at: 'hub' | 'evm' | 'stellar' | 'solana' | 'sui';
  readonly address: string;
}

/** What the call takes: an amount beside which a fee is small or most of it. */
export interface SodaxSpent {
  readonly amount: bigint;
  readonly decimals: number;
}

const eq = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** What `read` names; nobody when that part can't be read. */
function named(read: () => readonly SodaxPayee[]): readonly SodaxPayee[] {
  const r = reading(read);
  return 'kind' in r ? [] : r;
}

/** `hex` as an address on the network with relay id `relayId`. */
function onNetwork(relayId: bigint, hex: string): SodaxPayee {
  if (relayId === BigInt(SODAX_HUB_DESTINATION.relayChainId)) return { at: 'hub', address: ownRecipient(hex, 'evm', 'shown') };
  const kind = SODAX_NETWORKS.find((n) => BigInt(n.relayChainId) === relayId)?.kind ?? unknownCall('a network Journear doesn’t list');
  return { at: kind, address: ownRecipient(hex, kind, 'shown') };
}
const onHub = (address: string): SodaxPayee => ({ at: 'hub', address: ownRecipient(address, 'evm', 'shown') });

// ---- an intent ----

// An intent's `data` (IntentDataLib): a type byte and its bytes, or type 0 and a list of them.
const INTENT_DATA_ARRAY = 0;
export const INTENT_DATA_FEE = 1;
const INTENT_DATA_DELIVERY = 3;
const ABI_ENTRIES: readonly AbiType[] = parseFunctionSignature('f(((uint8,bytes)[]))').params;
const ABI_FEE: readonly AbiType[] = parseFunctionSignature('f(uint256,address)').params;
const ABI_DELIVERY: readonly AbiType[] = parseFunctionSignature('f(address)').params;
const FEE_UNREAD = 'a swap whose fee can’t be read';

/** The entries of an intent's `data`; Unread when a list doesn't decode. */
export function intentEntries(data: Uint8Array): { readonly type: number; readonly data: Uint8Array }[] {
  if (data.length === 0) return [];
  if (data[0] !== INTENT_DATA_ARRAY) return [{ type: data[0]!, data: data.subarray(1) }];
  const entries = decoded(ABI_ENTRIES, data.subarray(1))[0];
  const list = entries?.kind === 'tuple' ? entries.items[0] : undefined;
  if (!list || list.kind !== 'array') return unknownCall(FEE_UNREAD);
  return list.items.map((e) => (e.kind === 'tuple' ? { type: Number(uintOf(e.items[0])), data: from0xHex(bytesOf(e.items[1])) } : unknownCall(FEE_UNREAD)));
}

/** A fee entry's amount and receiver. */
export function feeEntryOf(data: Uint8Array): { readonly amount: bigint; readonly receiver: string } {
  const [amount, receiver] = decoded(ABI_FEE, data);
  return { amount: uintOf(amount), receiver: addressOf(receiver) };
}

function decoded(types: readonly AbiType[], data: Uint8Array): AbiValue[] {
  try {
    return decodeAbiParameters(types, data);
  } catch {
    return unknownCall(FEE_UNREAD);
  }
}

/** Half or more of what the call takes: no longer a fee beside a swap or bridge, but where the money goes. */
const takesMost = (fee: bigint, spent: bigint): boolean => fee > 0n && fee * 2n >= spent;

/**
 * Who a swap's intent names: where it pays out, whoever its delivery data names, its creator (who can cancel it), the
 * address a refund goes to, and the receiver of a fee that takes most of it.
 */
export function intentPayees(items: readonly AbiValue[], spent: SodaxSpent): readonly SodaxPayee[] {
  const entries = (type: number) => intentEntries(from0xHex(bytesOf(items[13]))).filter((e) => e.type === type);
  return [
    ...named(() => [onNetwork(uintOf(items[9]), bytesOf(items[11]))]),
    ...named(() => entries(INTENT_DATA_DELIVERY).map((e) => onNetwork(uintOf(items[9]), addressOf(decoded(ABI_DELIVERY, e.data)[0])))),
    ...named(() => [onHub(addressOf(items[1]))]),
    ...named(() => [onNetwork(uintOf(items[8]), bytesOf(items[10]))]),
    ...named(() =>
      entries(INTENT_DATA_FEE)
        .map((e) => feeEntryOf(e.data))
        .filter((f) => takesMost(f.amount, spent.amount))
        .map((f) => onHub(f.receiver)),
    ),
  ];
}

// ---- hub calls ----

const ERC20_TRANSFER_FROM = parseFunctionSignature('transferFrom(address,address,uint256)');
/** Wrapped S's own: how Sodax's SDK pays S out on Sonic. */
const WITHDRAW_TO = parseFunctionSignature('withdrawTo(address,uint256)');
/** A bridge vault's token, which Sodax's SDK pays a bridge's partner fee in, has 18 decimals whatever it holds. */
const VAULT_DECIMALS = 18;

/** Who a list of hub calls (a deposit's `data`, or a `route`'s from Sonic) names, each call read on its own. */
export function hubCallPayees(calls: readonly AbiValue[], spent: SodaxSpent): readonly SodaxPayee[] {
  return calls.flatMap((c) => named(() => callPayees(c, spent)));
}

function callPayees(call: AbiValue, spent: SodaxSpent): readonly SodaxPayee[] {
  if (call.kind !== 'tuple') return [];
  const target = addressOf(call.items[0]);
  const data = from0xHex(bytesOf(call.items[2]));
  const args = (of: typeof ERC20_TRANSFER): AbiValue[] | null => (`0x${toHex(data.subarray(0, 4))}` === of.selector ? decodeOr(of, data, 'a hub call that doesn’t decode') : null);
  if (eq(target, SODAX.intents)) {
    const intent = args(SODAX_CREATE_INTENT)?.[0];
    return intent?.kind === 'tuple' ? intentPayees(intent.items, spent) : [];
  }
  if (eq(target, SODAX.bridge.hubAssetManager)) {
    const out = args(SODAX_SPOKE_TRANSFER);
    if (!out) return [];
    const asset = addressOf(out[0]);
    const network = [...SODAX_HUB_ASSETS, ...SODAX_BRIDGE_VAULTS.flatMap((v) => v.members)].find((a) => eq(a.hubAsset, asset))?.network;
    const relayId = SODAX_NETWORKS.find((n) => n.id === network)?.relayChainId ?? unknownCall('a token Journear doesn’t list');
    return [onNetwork(BigInt(relayId), bytesOf(out[1]))];
  }
  const moved = args(ERC20_TRANSFER) ?? args(WITHDRAW_TO) ?? args(ERC20_TRANSFER_FROM)?.slice(1);
  if (!moved) return [];
  // A bridge's partner fee is a transfer of the vault's own token; every other transfer is a payment.
  const fee = SODAX_BRIDGE_VAULTS.some((v) => eq(v.vault, target));
  return fee && !takesMost(uintOf(moved[1]), spent.amount * 10n ** BigInt(VAULT_DECIMALS - spent.decimals)) ? [] : [onHub(addressOf(moved[0]))];
}

/** Who a deposit names: the Sodax wallet it is credited to (`to`), then whoever its hub calls (`data`) do. */
export function depositPayees(to: string, data: string, spent: SodaxSpent): readonly SodaxPayee[] {
  const hex = (h: string): string => (h.startsWith('0x') ? h : `0x${h}`);
  return [
    ...named(() => [onHub(hex(to))]),
    ...named(() => {
      const [calls] = decodeAbiParameters(HUB_CALLS, from0xHex(hex(data)));
      return calls?.kind === 'array' ? hubCallPayees(calls.items, spent) : [];
    }),
  ];
}
