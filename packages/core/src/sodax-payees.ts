// Who a call to one of Sodax's own contracts names as paid or credited, wherever that part can be read, even when the
// rest of the call can't: the staff mainnet demo's window says when one of them isn't the user. The full readers
// (sodax-deposit.ts and the two Sonic ones) read a call only as a whole, so on their own they would leave a legible
// stranger inside an odd call unnamed.
//
// Pure, and never throws: a part that can't be read names nobody, and says nothing about the others. It decides
// nothing and binds nothing; the window compares each address with the user's own (mainnet-demo.ts demoSodaxView).
import { type AbiType, type AbiValue, decodeAbiParameters, parseFunctionSignature } from './decode/abi.ts';
import { STRKEY_VERSION, encodeStrKey } from './addresses.ts';
import { from0xHex, toHex } from './bytes.ts';
import { SODAX_HUB_ASSETS } from './sodax-hub-assets.ts';
import { SODAX_BRIDGE_VAULTS, SODAX_HUB_DESTINATION, SODAX_NETWORKS } from './sodax-networks.ts';
import { ERC20_APPROVE, ERC20_TRANSFER, HUB_CALLS, SODAX, SODAX_CREATE_INTENT, SODAX_SPOKE_TRANSFER, addressOf, bytesOf, decodeOr, ownRecipient, reading, uintOf, unknownCall } from './sodax-deposit.ts';

export interface SodaxPayee {
  /** Where the address is: a network's own, or `hub`, Sonic, where a user also has Sodax wallets. */
  readonly at: 'hub' | 'evm' | 'stellar' | 'solana' | 'sui';
  readonly address: string;
  /** Only named for a fee: how much, in feeUnits. Whether that is a fee or most of the money, the window decides. */
  readonly fee?: bigint;
}

/** A bridge vault's token, which Sodax's SDK pays a bridge's partner fee in, has 18 decimals whatever it holds. */
const FEE_DECIMALS = 18;
/** `amount` of a token with `decimals` in the units every fee is given in: 18 decimals, the most a listed token has. */
export const feeUnits = (amount: bigint, decimals: number): bigint => amount * 10n ** BigInt(FEE_DECIMALS - decimals);

const eq = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** What `read` names; nobody when that part can't be read. */
function named(read: () => readonly SodaxPayee[]): readonly SodaxPayee[] {
  const r = reading(read);
  return 'kind' in r ? [] : r;
}

/** `hex` as an address on the network with relay id `relayId`. */
function onNetwork(relayId: bigint, hex: string): SodaxPayee {
  if (relayId === BigInt(SODAX_HUB_DESTINATION.relayChainId)) return onHub(hex);
  const kind = SODAX_NETWORKS.find((n) => BigInt(n.relayChainId) === relayId)?.kind ?? unknownCall('a network Journear doesn’t list');
  if (kind === 'evm') return { at: kind, address: evmAddress(hex) };
  if (kind === 'stellar' && from0xHex(hex).length === 40 && hex.toLowerCase().startsWith(STELLAR_CONTRACT_PREFIX)) return { at: kind, address: encodeStrKey(STRKEY_VERSION.contract, from0xHex(hex).subarray(8)) };
  return { at: kind, address: ownRecipient(hex, kind, 'shown') };
}
const onHub = (address: string): SodaxPayee => ({ at: 'hub', address: evmAddress(address) });

/** The first 8 bytes of an SCV_ADDRESS holding a contract: type 18, contract. */
const STELLAR_CONTRACT_PREFIX = '0x0000001200000001';
/** An EVM address, as its 20 bytes or as a word (12 zero bytes before them). */
const evmAddress = (hex: string): string => ownRecipient(/^0x0{24}[0-9a-f]{40}$/iu.test(hex) ? `0x${hex.slice(26)}` : hex, 'evm', 'shown');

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

/**
 * Who a swap's intent names: where it pays out, whoever its delivery data names, its creator (who can cancel it), the
 * address a refund goes to, and the receiver of each fee, in the input token's `decimals`.
 */
export function intentPayees(items: readonly AbiValue[], decimals: number): readonly SodaxPayee[] {
  const entries = (type: number) => intentEntries(from0xHex(bytesOf(items[13]))).filter((e) => e.type === type);
  return [
    ...named(() => [onNetwork(uintOf(items[9]), bytesOf(items[11]))]),
    ...named(() => entries(INTENT_DATA_DELIVERY).map((e) => onNetwork(uintOf(items[9]), addressOf(decoded(ABI_DELIVERY, e.data)[0])))),
    ...named(() => [onHub(addressOf(items[1]))]),
    ...named(() => [onNetwork(uintOf(items[8]), bytesOf(items[10]))]),
    ...named(() =>
      entries(INTENT_DATA_FEE)
        .map((e) => feeEntryOf(e.data))
        .map((f) => ({ ...onHub(f.receiver), fee: feeUnits(f.amount, decimals) })),
    ),
  ];
}

// ---- hub calls ----

const ERC20_TRANSFER_FROM = parseFunctionSignature('transferFrom(address,address,uint256)');
/** Wrapped S's own: how Sodax's SDK pays S out on Sonic. */
const WITHDRAW_TO = parseFunctionSignature('withdrawTo(address,uint256)');
const WRAPPED_S = '0x039e2fB66102314Ce7b64Ce5Ce3E5183bc94aD38';
/** The hub contracts of Sodax's a call may let take a token: its intents contract and its vaults. */
const SODAX_SPENDERS: readonly string[] = [SODAX.intents, ...SODAX_BRIDGE_VAULTS.map((v) => v.vault)];

/**
 * Who a list of hub calls (a deposit's `data`, or a `route`'s from Sonic) names, each call read on its own; `decimals`
 * are the spent token's, which a swap's fee is in.
 */
export function hubCallPayees(calls: readonly AbiValue[], decimals: number): readonly SodaxPayee[] {
  return calls.flatMap((c) => named(() => callPayees(c, calls, decimals)));
}

function callPayees(call: AbiValue, list: readonly AbiValue[], decimals: number): readonly SodaxPayee[] {
  if (call.kind !== 'tuple') return [];
  const target = addressOf(call.items[0]);
  // The hub's coin sent with no call. Wrapped S gives the sender its token for it.
  if (bytesOf(call.items[2]) === '0x') return uintOf(call.items[1]) > 0n && !eq(target, WRAPPED_S) ? [onHub(target)] : [];
  const data = from0xHex(bytesOf(call.items[2]));
  const args = (of: typeof ERC20_TRANSFER): AbiValue[] | null => (`0x${toHex(data.subarray(0, 4))}` === of.selector ? decodeOr(of, data, 'a hub call that doesn’t decode') : null);
  if (eq(target, SODAX.intents)) {
    const intent = args(SODAX_CREATE_INTENT)?.[0];
    return intent?.kind === 'tuple' ? intentPayees(intent.items, decimals) : [];
  }
  if (eq(target, SODAX.bridge.hubAssetManager)) {
    const out = args(SODAX_SPOKE_TRANSFER);
    if (!out) return [];
    const asset = addressOf(out[0]);
    const network = [...SODAX_HUB_ASSETS, ...SODAX_BRIDGE_VAULTS.flatMap((v) => v.members)].find((a) => eq(a.hubAsset, asset))?.network;
    const relayId = SODAX_NETWORKS.find((n) => n.id === network)?.relayChainId ?? unknownCall('a token Journear doesn’t list');
    return [onNetwork(BigInt(relayId), bytesOf(out[1]))];
  }
  const allowed = args(ERC20_APPROVE);
  if (allowed) {
    const spender = addressOf(allowed[0]);
    // Only a spender the list doesn't also call is named. Sodax's SDK approves contracts of its own that aren't pinned
    // here (some 200 vaults, one per asset) or can't be (pool tokens whose address it reads from the chain), always to
    // call them in the same list: naming every other spender would call those someone else. A stranger's contract can
    // hide the same way, behind a call to it that does nothing. That costs only the name: a list with any call beyond
    // an ordinary swap's or bridge's is never read, so the window's red "can't check" line stays and no "You get" shows.
    const works = SODAX_SPENDERS.some((s) => eq(s, spender)) || list.some((c) => c.kind === 'tuple' && c.items[0]?.kind === 'address' && eq(c.items[0].value, spender));
    return works || uintOf(allowed[1]) === 0n ? [] : [onHub(spender)];
  }
  const moved = args(ERC20_TRANSFER) ?? args(WITHDRAW_TO) ?? args(ERC20_TRANSFER_FROM)?.slice(1);
  if (!moved) return [];
  // A bridge's partner fee is a transfer of the vault's own token; every other transfer is a payment.
  const to = onHub(addressOf(moved[0]));
  return [SODAX_BRIDGE_VAULTS.some((v) => eq(v.vault, target)) ? { ...to, fee: uintOf(moved[1]) } : to];
}

/** Who a deposit names: the Sodax wallet it is credited to (`to`), then whoever its hub calls (`data`) do. */
export function depositPayees(to: string, data: string, decimals: number): readonly SodaxPayee[] {
  const hex = (h: string): string => (h.startsWith('0x') ? h : `0x${h}`);
  return [
    ...named(() => [onHub(hex(to))]),
    ...named(() => {
      const [calls] = decodeAbiParameters(HUB_CALLS, from0xHex(hex(data)));
      return calls?.kind === 'array' ? hubCallPayees(calls.items, decimals) : [];
    }),
  ];
}
