// The Sui provider probe's small BCS and base58 writers (sui-provider-probe.ts, sui-token-probe.ts): enough to write a
// plain send's and a token send's TransactionData by hand. Every transaction written with them is read back by core's
// own decoder and rule before any provider sees it.
import { canonicalSuiAddress } from '@hana-id/core/sui-preview';
import { CliError } from './cli.ts';

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/** base58 (Bitcoin's alphabet, as Sui prints digests) to bytes. */
export function base58Decode(s: string): Uint8Array {
  let n = 0n;
  for (const c of s) {
    const i = B58.indexOf(c);
    if (i < 0) throw new CliError(`${s} is not base58`);
    n = n * 58n + BigInt(i);
  }
  const out: number[] = [];
  while (n > 0n) {
    out.unshift(Number(n & 0xffn));
    n >>= 8n;
  }
  for (const c of s) {
    if (c !== '1') break;
    out.unshift(0);
  }
  return Uint8Array.from(out);
}

/** Bytes as base58. */
export function base58Encode(b: Uint8Array): string {
  let x = 0n;
  for (const byte of b) x = (x << 8n) | BigInt(byte);
  let s = '';
  while (x > 0n) {
    s = B58[Number(x % 58n)] + s;
    x /= 58n;
  }
  for (const byte of b) {
    if (byte !== 0) break;
    s = `1${s}`;
  }
  return s;
}

export const uleb = (n: number): number[] => {
  const out: number[] = [];
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n > 0) b |= 0x80;
    out.push(b);
  } while (n > 0);
  return out;
};

export const u64 = (n: bigint): number[] => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return [...b];
};

/** A Sui address as its 32 bytes. */
export const addr = (a: string): number[] => {
  const c = canonicalSuiAddress(a);
  if (c === null) throw new CliError(`${a} is not a Sui address`);
  return Array.from({ length: 32 }, (_, i) => parseInt(c.slice(2 + 2 * i, 4 + 2 * i), 16));
};
