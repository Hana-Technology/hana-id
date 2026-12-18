// Sui TransactionData bytes for the web tests, written by hand in BCS (core's sui-codec tests check its decoder byte
// for byte against @mysten/sui; these only need a plain send and a few variants of it).
import { SUI_TESTNET_CHAIN_IDENTIFIER, suiCoinReservationId } from '@hana-id/core';
import { base58 } from '@scure/base';

const uleb = (n: number): number[] => {
  const out: number[] = [];
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n > 0) b |= 0x80;
    out.push(b);
  } while (n > 0);
  return out;
};
const u16 = (n: number) => [n & 0xff, n >> 8];
const u64 = (n: bigint): number[] => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return [...b];
};
const hex32 = (a: string): number[] => {
  const h = a.slice(2);
  return Array.from({ length: 32 }, (_, i) => parseInt(h.slice(2 * i, 2 * i + 2), 16));
};

export interface SuiCoin {
  objectId: string;
  version: bigint;
  /** base58 of 32 bytes. */
  digest: string;
}

/** A coin of `seed`'s making: id 0x{seed}…, version `version`, a digest of the seed byte. */
export const coin = (seed: number, version = 7n): SuiCoin => ({ objectId: `0x${seed.toString(16).padStart(2, '0').repeat(32)}`, version, digest: base58.encode(new Uint8Array(32).fill(seed)) });

/**
 * A coin reservation of `owner`'s SUI address balance (Sui's form for a fee paid from it): the id masked by `chain`'s
 * identifier (testnet by default), version 0, the digest the amount ‖ the epoch ‖ twenty 0xac bytes.
 */
export const reservation = (owner: string, amount = 2_000_000_000n, chain = SUI_TESTNET_CHAIN_IDENTIFIER, epoch = 742): SuiCoin => {
  const d = new Uint8Array(32).fill(0xac);
  const v = new DataView(d.buffer);
  v.setBigUint64(0, amount, true);
  v.setUint32(8, epoch, true);
  return { objectId: suiCoinReservationId(owner, chain), version: 0n, digest: base58.encode(d) };
};

export interface SuiTxOver {
  to?: string;
  mist?: bigint;
  gasOwner?: string;
  coins?: SuiCoin[];
  budget?: bigint;
  /** A MoveCall (0x2::coin::zero) after the send. */
  moveCall?: boolean;
  /** A ValidDuring expiration naming this chain (testnet's when true), epochs `[min, max]` (10 and 11 by default). */
  validDuring?: boolean | string;
  epochs?: [bigint, bigint];
}

/** A plain send of `mist` from `sender` to `to`: SplitCoins(GasCoin, [Input 0]) then TransferObjects([NestedResult(0,0)], Input 1). */
export function suiSend(sender: string, over: SuiTxOver = {}): Uint8Array {
  const to = over.to ?? `0x${'ab'.repeat(32)}`;
  const coins = over.coins ?? [coin(0x11)];
  const inputs = [0, ...uleb(8), ...u64(over.mist ?? 250_000_000n), 0, ...uleb(32), ...hex32(to)];
  const split = [2, 0, ...uleb(1), 1, ...u16(0)];
  const transfer = [1, ...uleb(1), 3, ...u16(0), ...u16(0), 1, ...u16(1)];
  const call = over.moveCall ? [0, ...hex32(`0x${'00'.repeat(31)}02`), ...uleb(4), ...[...'coin'].map((c) => c.charCodeAt(0)), ...uleb(4), ...[...'zero'].map((c) => c.charCodeAt(0)), ...uleb(0), ...uleb(0)] : [];
  const commands = [...uleb(over.moveCall ? 3 : 2), ...split, ...transfer, ...call];
  const payment = [...uleb(coins.length), ...coins.flatMap((c) => [...hex32(c.objectId), ...u64(c.version), ...uleb(32), ...base58.decode(c.digest)])];
  const gas = [...payment, ...hex32(over.gasOwner ?? sender), ...u64(1000n), ...u64(over.budget ?? 5_000_000n)];
  const chain = over.validDuring === undefined || over.validDuring === false ? null : over.validDuring === true ? SUI_TESTNET_CHAIN_IDENTIFIER : over.validDuring;
  const [min, max] = over.epochs ?? [10n, 11n];
  const expiration = chain === null ? [0] : [2, 1, ...u64(min), 1, ...u64(max), 0, 0, ...uleb(32), ...base58.decode(chain), 7, 0, 0, 0];
  return Uint8Array.from([0, 0, ...uleb(2), ...inputs, ...commands, ...hex32(sender), ...gas, ...expiration]);
}

/** Circle's Sui testnet USDC (core's reviewed list). */
export const TESTNET_USDC = '0xa1ec7fc00a6f40db9693ad1415d0c193ad3906494428cf252621037bd7117e29::usdc::USDC';

export interface SuiTokenOver {
  to?: string;
  amount?: bigint;
  /** The token's type, `0x<64 hex>::module::NAME` (TESTNET_USDC by default). */
  coinType?: string;
  /** The token's coins: merged into the first when 2 or more (coin(0x21) by default). */
  tokenCoins?: SuiCoin[];
  /** The gas payment; `[]` with `validDuring` is the fee from the SUI address balance. */
  gasCoins?: SuiCoin[];
  gasOwner?: string;
  /** A ValidDuring expiration naming this chain (testnet's when true). */
  validDuring?: boolean | string;
  /** The library's shape instead (SplitCoins of the first coin, then TransferObjects): refused as naming no type. */
  libraryShape?: boolean;
}

const str = (s: string): number[] => [...uleb(s.length), ...[...s].map((c) => c.charCodeAt(0))];
const objectRef = (c: SuiCoin): number[] => [...hex32(c.objectId), ...u64(c.version), ...uleb(32), ...base58.decode(c.digest)];

/**
 * A token send in the one shape the vault signs (core sui/token.ts): MergeCoins(Input 0, [Input 1 …]) when 2 or more
 * coins, then MoveCall 0x2::pay::split_and_transfer<T>(Input 0, Input amount, Input recipient). Hand-written BCS, as
 * suiSend; core's sui-token tests check the shape against @mysten/sui's own builder.
 */
export function suiTokenSend(sender: string, over: SuiTokenOver = {}): Uint8Array {
  const to = over.to ?? `0x${'ab'.repeat(32)}`;
  const cs = over.tokenCoins ?? [coin(0x21)];
  const [pkg, module, name] = (over.coinType ?? TESTNET_USDC).split('::') as [string, string, string];
  const n = cs.length;
  const inputs = [...uleb(n + 2), ...cs.flatMap((c) => [1, 0, ...objectRef(c)]), 0, ...uleb(8), ...u64(over.amount ?? 25_000_000n), 0, ...uleb(32), ...hex32(to)];
  const merge = n > 1 ? [3, 1, ...u16(0), ...uleb(n - 1), ...cs.slice(1).flatMap((_, i) => [1, ...u16(i + 1)])] : [];
  const call = [0, ...hex32(`0x${'00'.repeat(31)}02`), ...str('pay'), ...str('split_and_transfer'), ...uleb(1), 7, ...hex32(pkg), ...str(module), ...str(name), ...uleb(0), ...uleb(3), 1, ...u16(0), 1, ...u16(n), 1, ...u16(n + 1)];
  // The library's: SplitCoins(Input 0, [Input amount]), TransferObjects([NestedResult(k, 0)], Input recipient).
  const split = [2, 1, ...u16(0), ...uleb(1), 1, ...u16(n)];
  const transfer = [1, ...uleb(1), 3, ...u16(n > 1 ? 1 : 0), ...u16(0), 1, ...u16(n + 1)];
  const commands = over.libraryShape ? [...uleb(n > 1 ? 3 : 2), ...merge, ...split, ...transfer] : [...uleb(n > 1 ? 2 : 1), ...merge, ...call];
  const gasCoins = over.gasCoins ?? [coin(0x11)];
  const gas = [...uleb(gasCoins.length), ...gasCoins.flatMap(objectRef), ...hex32(over.gasOwner ?? sender), ...u64(1000n), ...u64(5_000_000n)];
  const chain = over.validDuring === undefined || over.validDuring === false ? null : over.validDuring === true ? SUI_TESTNET_CHAIN_IDENTIFIER : over.validDuring;
  const expiration = chain === null ? [0] : [2, 1, ...u64(10n), 1, ...u64(11n), 0, 0, ...uleb(32), ...base58.decode(chain), 7, 0, 0, 0];
  return Uint8Array.from([0, 0, ...inputs, ...commands, ...hex32(sender), ...gas, ...expiration]);
}
