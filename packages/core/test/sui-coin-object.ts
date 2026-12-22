// M5g's test coins: a `Coin<T>` object's BCS (`Object`, as a provider's BatchGetObjects gives it with the `bcs` read
// mask) and its digest, BLAKE2b-256("Object::" ‖ bytes) in base58, so a test can name a coin whose balance a provider
// then vouches for. REAL_USDC_COIN is the real one (read-only, Sui mainnet, 2026-12-18, both providers alike): the
// whole USDC coin the recorded deposit 5ERyJ1cC hands over, at the version and digest it names.
import { blake2b } from '@noble/hashes/blake2';
import { base58 } from '@scure/base';
import { fromHex } from '../src/bytes.ts';

export const SUI_USDC_TYPE = '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC';

const u64 = (v: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, v, true);
  return b;
};
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
const text = (s: string) => {
  const b = new TextEncoder().encode(s);
  return concat(Uint8Array.of(b.length), b);
};
const addr = (a: string) => fromHex(a.replace(/^0x/u, '').padStart(64, '0'));

export interface CoinObject {
  readonly objectId: string;
  readonly version: bigint;
  readonly owner: string;
  readonly balance: bigint;
  /** `0x…::module::Name` (default SUI_USDC_TYPE). */
  readonly coinType?: string;
  /** The MoveObjectType variant (default 3, `Coin(TypeTag)`). */
  readonly variant?: number;
  /** Bytes added after the end (default none). */
  readonly trailing?: Uint8Array;
}

/** A coin object's BCS: Data::Move, Coin(T), public transfer, the version, {id, balance}, AddressOwner, a previous digest, a rebate. */
export function coinObjectBcs(c: CoinObject): Uint8Array {
  const [address, module, name] = (c.coinType ?? SUI_USDC_TYPE).split('::') as [string, string, string];
  return concat(
    Uint8Array.of(0, c.variant ?? 3, 7),
    addr(address),
    text(module),
    text(name),
    Uint8Array.of(0, 1),
    u64(c.version),
    Uint8Array.of(40),
    addr(c.objectId),
    u64(c.balance),
    Uint8Array.of(0),
    addr(c.owner),
    Uint8Array.of(32),
    new Uint8Array(32).fill(7),
    u64(1_322_400n),
    c.trailing ?? new Uint8Array(0),
  );
}

/** The digest a transaction names for an object with these bytes. */
export const objectDigest = (bcs: Uint8Array): string => base58.encode(blake2b(concat(new TextEncoder().encode('Object::'), bcs), { dkLen: 32 }));

/** A coin as a transaction names it (id, version, digest) and its BCS. */
export function coin(c: CoinObject): { ref: { objectId: string; version: bigint; digest: string }; bcs: Uint8Array } {
  const bcs = coinObjectBcs(c);
  return { ref: { objectId: c.objectId, version: c.version, digest: objectDigest(bcs) }, bcs };
}

/** The real coin (see the head), its owner and balance. */
export const REAL_USDC_COIN = Object.freeze({
  ref: { objectId: '0x107916faa96a18865cd50450125c76c41deca33f15a247aa60deeffac82eb421', version: 1_144_922_990n, digest: '5n3isymjQK8YgNow24KWHjSqiWG3S8MdBxgBeAKnaD3Y' },
  owner: '0x9cfa39b639ec256482a09e23b8f382c25e72f4c521c6d5803cae5a884f9d5fb2',
  balance: 2_888_766_767n,
  bcs: fromHex(
    '000307dba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e70475736463045553444300016e233e440000000028107916faa96a18865cd50450125c76c41deca33f15a247aa60deeffac82eb4212f152fac00000000009cfa39b639ec256482a09e23b8f382c25e72f4c521c6d5803cae5a884f9d5fb220f8924833a6057468acc11d50367e531e3a3cdf002c679ba39450a4866e067c4aa02d140000000000',
  ),
});

/** A 32-byte big-endian word, as Sodax's hub calls write an amount. */
const word = (v: bigint) => fromHex(v.toString(16).padStart(64, '0'));
function replaceAll(bytes: Uint8Array, from: Uint8Array, to: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = Uint8Array.from(bytes);
  for (let i = 0; i + from.length <= out.length; i++) if (from.every((b, j) => out[i + j] === b)) out.set(to, i);
  return out;
}

/**
 * A built USDC bridge of 1 USDC (1e6 on Sui, 1e18 on the hub) rewritten to move `usdc` (smallest units) instead: every
 * hub-call word of either amount replaced, the same length. A test's way to a whole-coin deposit above the cap.
 */
export const bridgeOf = (bytes: Uint8Array, usdc: bigint): Uint8Array<ArrayBuffer> => replaceAll(replaceAll(bytes, word(1_000_000n), word(usdc)), word(10n ** 18n), word(usdc * 10n ** 12n));

/** `bytes` naming the coin `ref` (id, version, digest, as BCS writes an object reference) at the digest `to` instead. */
export const withDigest = (bytes: Uint8Array, ref: { objectId: string; version: bigint; digest: string }, to: string): Uint8Array<ArrayBuffer> => {
  const at = (digest: string) => concat(addr(ref.objectId), u64(ref.version), Uint8Array.of(32), base58.decode(digest));
  return replaceAll(bytes, at(ref.digest), at(to));
};
