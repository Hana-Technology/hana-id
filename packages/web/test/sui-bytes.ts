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
  return Uint8Array.from([0, 0, ...uleb(2), ...inputs, ...commands, ...hex32(sender), ...gas, 0]);
}
