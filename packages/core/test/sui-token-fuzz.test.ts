// Property and fuzz tests for Sui phase 3a (the decoder's type arguments and the token-send rule). Everything is drawn
// from a seeded generator, so a failure is reproducible: the seed and the round are in the failure message.
// SUI_FUZZ_ROUNDS multiplies the number of rounds (default 1), e.g. `SUI_FUZZ_ROUNDS=50 pnpm --filter @hana-id/core test
// sui-token-fuzz`.
//
// The properties:
//   1  shapes: from the one accepted shape, 0 to 3 random edits (commands moved, dropped or doubled, inputs added,
//      dropped or changed in kind, arguments, merge, type arguments, call target, sender, gas, expiration, amount,
//      recipient), serialized by @mysten/sui. The rule accepts exactly the transactions an independent reading of
//      @mysten/sui's own parse (`oracle`, below) says are the shape, and then reads the same recipient, amount, token
//      and coins. Every refusal has a known reason and its words.
//   2  bytes: every random byte change, cut or insertion of an accepted send either fails to decode with the decoder's
//      own error, or decodes; and whatever the rule then accepts, @mysten/sui parses too, writes back to the same bytes,
//      and the oracle accepts with the same reading. Nothing else is ever thrown.
//   3  inputs (M5a): random input lists (pure, owned, shared with any id, initial shared version and access, receiving)
//      decode to exactly what @mysten/sui's parse says, a shared object's version and `mutable` included.
//   4  pure bytes (M5a): suiPureBytes accepts exactly the byte strings that are one canonical BCS vector<u8> (those
//      @mysten/sui reads and writes back identically), and returns the vector's own bytes.
import { bcs } from '@mysten/sui/bcs';
import { describe, expect, it, vi } from 'vitest';
import { base58 } from '@scure/base';
import { base64Decode, toHex } from '../src/bytes.ts';
import { DecodeError } from '../src/decode/errors.ts';
import { SUI_TESTNET_CHAIN_IDENTIFIER, decodeSuiTransactionData, suiPureBytes } from '../src/sui/codec.ts';
import { SUI_COIN_TYPE, SUI_FRAMEWORK, SUI_TRANSACTION_REFUSALS, suiTransaction } from '../src/sui/token.ts';
import { GAS_COIN, GAS_COIN_2, OTHER_ADDRESS, RECIPIENT, USER_ADDRESS } from './sui-fixtures.ts';
import { COPY_USDC, RESERVED_DIGEST, TESTNET_USDC, UNLISTED, VALID_DURING, validDuring, coins as manyCoins, ptbOf, serialize, tokenCoin, tokenData } from './sui-token-fixtures.ts';

const ROUNDS = Math.max(1, Number(process.env.SUI_FUZZ_ROUNDS ?? '1') || 1);
vi.setConfig({ testTimeout: 120_000 + 60_000 * ROUNDS });
const SEED = 0x5017e3a;

/** mulberry32: small, fast, and the same numbers on every machine. */
function generator(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(next() * n);
  const pick = <T>(xs: readonly T[]): T => xs[int(xs.length)] as T;
  return { next, int, pick };
}
type Gen = ReturnType<typeof generator>;

const MAINNET_CHAIN = '4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S';
const addr = (n: number | bigint) => `0x${BigInt(n).toString(16).padStart(64, '0')}`;
const TYPES = [TESTNET_USDC, UNLISTED, COPY_USDC, '0x2::sui::SUI', `0x2::coin::Coin<${TESTNET_USDC}>`, 'vector<u8>', 'u64', `${UNLISTED.slice(0, 66)}::m::Wrap<u8>`, `${UNLISTED.slice(0, 66)}::sui::SUI`];
const TARGETS: [string, string, string][] = [
  [SUI_FRAMEWORK, 'pay', 'split_and_transfer'],
  [SUI_FRAMEWORK, 'pay', 'split_and_transfer'],
  [addr(3), 'pay', 'split_and_transfer'],
  [SUI_FRAMEWORK, 'coin', 'split_and_transfer'],
  [SUI_FRAMEWORK, 'pay', 'join_vec_and_transfer'],
  [SUI_FRAMEWORK, 'coin', 'destroy_zero'],
  [SUI_FRAMEWORK, 'clock', 'timestamp_ms'],
];
// The last: a coin in the coin reservation form (the address balance as an object ref), never a coin to send.
const COIN_POOL = [tokenCoin(0x21), tokenCoin(0x22), tokenCoin(0x23), GAS_COIN, { objectId: addr(0x77), version: '0', digest: RESERVED_DIGEST }];
const RECIPIENTS = [RECIPIENT, RECIPIENT, USER_ADDRESS, addr(6), addr(0xffff), addr(0x10000), TESTNET_USDC.slice(0, 66), COIN_POOL[0]!.objectId, GAS_COIN.objectId];
const AMOUNTS = [25_000_000n, 1n, 0n, 2n ** 64n - 1n];
const PAYMENTS = [[GAS_COIN], [GAS_COIN], [GAS_COIN, GAS_COIN_2], [], [GAS_COIN, GAS_COIN]];
const EXPIRATIONS: unknown[] = [{ None: true }, { None: true }, { Epoch: 12 }, VALID_DURING(), VALID_DURING(), VALID_DURING(MAINNET_CHAIN), validDuring(null, null), validDuring('10', null), validDuring('11', '10'), validDuring('10', '12'), validDuring('10', '10')];
const ARGS: unknown[] = [{ GasCoin: true }, { Result: 0 }, { NestedResult: [0, 0] }];
const pure = (n: number, fill = 1) => ({ Pure: { bytes: new Uint8Array(n).fill(fill) } });
const u64 = (v: bigint) => ({ Pure: { bytes: bcs.u64().serialize(v).toBytes() } });
const address = (a: string) => ({ Pure: { bytes: bcs.Address.serialize(a).toBytes() } });

const SHARED_VERSIONS = [0n, 1n, 515_353_329n, 515_353_333n, 2n ** 32n, 2n ** 64n - 1n];
const MUTABILITIES = ['Immutable', 'Mutable', 'NonExclusiveWrite'] as const;
/** A shared-object input with a random id, initial shared version and access. */
const sharedInput = (g: Gen) => {
  const mutability = g.pick(MUTABILITIES);
  return { Object: { SharedObject: { objectId: g.next() < 0.5 ? g.pick(COIN_POOL).objectId : addr(g.int(2 ** 31)), initialSharedVersion: String(g.pick(SHARED_VERSIONS)), mutable: mutability === 'Mutable', mutability } } };
};

type Data = ReturnType<typeof tokenData>;
type Call = { package: string; module: string; function: string; typeArguments: string[]; arguments: unknown[] };
const callOf = (d: Data): Call | undefined => {
  const last = ptbOf(d).commands.at(-1) as { MoveCall?: Call } | undefined;
  return last?.MoveCall;
};

/** One random edit of the data. */
function mutate(g: Gen, d: Data): void {
  const pt = ptbOf(d);
  const anyArg = (): unknown => (g.next() < 0.7 ? { Input: g.int(pt.inputs.length + 1) } : g.pick(ARGS));
  switch (g.int(14)) {
    case 0:
      if (pt.commands.length > 1) pt.commands.reverse();
      break;
    case 1:
      pt.commands.splice(g.int(pt.commands.length), 1);
      break;
    case 2:
      pt.commands.push(structuredClone(g.pick(pt.commands)) as never);
      break;
    case 3:
      pt.inputs.push(g.pick([pure(g.int(40)), u64(5n), address(RECIPIENT), { Object: { ImmOrOwnedObject: g.pick(COIN_POOL) } }]));
      break;
    case 4:
      pt.inputs.splice(g.int(pt.inputs.length), 1);
      break;
    case 5: {
      const i = g.int(pt.inputs.length);
      pt.inputs[i] = g.pick([pure(g.pick([4, 8, 20, 32, 33])), { Object: { ImmOrOwnedObject: g.pick(COIN_POOL) } }, { Object: { Receiving: g.pick(COIN_POOL) } }, sharedInput(g), { FundsWithdrawal: { reservation: { MaxAmountU64: '1' }, typeArg: { Balance: TESTNET_USDC }, withdrawFrom: { Sender: true } } }]);
      break;
    }
    case 6: {
      const c = callOf(d);
      if (c) c.arguments[g.int(c.arguments.length + 1)] = anyArg();
      break;
    }
    case 7: {
      const m = pt.commands.find((x) => x.MergeCoins)?.MergeCoins as { destination: unknown; sources: unknown[] } | undefined;
      if (m) {
        if (g.next() < 0.5) m.destination = anyArg();
        else m.sources[g.int(m.sources.length + 1)] = anyArg();
      } else pt.commands.unshift({ MergeCoins: { destination: { Input: 0 }, sources: [anyArg()] } } as never);
      break;
    }
    case 8: {
      const c = callOf(d);
      if (c) c.typeArguments = g.next() < 0.2 ? [] : g.next() < 0.2 ? [g.pick(TYPES), g.pick(TYPES)] : [g.pick(TYPES)];
      break;
    }
    case 9: {
      const c = callOf(d);
      if (c) [c.package, c.module, c.function] = g.pick(TARGETS);
      break;
    }
    case 10:
      if (g.next() < 0.5) d.V1.sender = OTHER_ADDRESS;
      else d.V1.gasData.owner = OTHER_ADDRESS;
      break;
    case 11:
      d.V1.gasData.payment = g.pick(PAYMENTS);
      d.V1.expiration = g.pick(EXPIRATIONS);
      break;
    case 12: {
      const c = callOf(d);
      const i = c?.arguments[1] as { Input?: number } | undefined;
      if (i?.Input !== undefined && i.Input < pt.inputs.length) pt.inputs[i.Input] = u64(g.pick(AMOUNTS));
      break;
    }
    default: {
      const c = callOf(d);
      const i = c?.arguments[2] as { Input?: number } | undefined;
      if (i?.Input !== undefined && i.Input < pt.inputs.length) pt.inputs[i.Input] = address(g.pick(RECIPIENTS));
    }
  }
}

/** A random starting point: the one shape with random coins, token, amount, recipient, gas and expiration. */
function start(g: Gen): Data {
  const n = g.pick([1, 1, 2, 3, 32, 33]);
  const cs = n <= 3 ? COIN_POOL.slice(0, 3).slice(0, n) : manyCoins(n);
  const d = tokenData({ coins: cs, amount: g.pick(AMOUNTS), to: g.pick(RECIPIENTS), coinType: g.pick(TYPES) });
  if (g.next() < 0.3) {
    d.V1.gasData.payment = g.pick(PAYMENTS);
    d.V1.expiration = g.pick(EXPIRATIONS);
  }
  return d;
}

type Parsed = {
  V1: {
    kind: { ProgrammableTransaction?: { inputs: Record<string, unknown>[]; commands: Record<string, unknown>[] } };
    sender: string;
    gasData: { payment: { objectId: string }[]; owner: string };
    expiration: { ValidDuring?: Window; Validity?: Window };
  };
};
type Window = { chain: string; minEpoch: string | null; maxEpoch: string | null };
type Reading = { to: string; amount: bigint; coinType: string; coins: string[] };
/** A digest in the coin reservation form: twenty 0xac bytes at the end. */
const reserved = (digest: string) => base58.decode(digest).subarray(12).every((b) => b === 0xac);
type Arg = { $kind: string; Input?: number };

/**
 * The shape, read again independently from @mysten/sui's own parse of the bytes (its JSON, not our decoder): the
 * sender and gas owner `me`; at most 32 distinct gas entries, an expiration naming a chain naming testnet's, an empty
 * payment only with one; commands exactly [MergeCoins?] then 0x2::pay::split_and_transfer with one struct type
 * argument (no type parameters) other than SUI and three Input arguments; every input used once; the coins owned
 * objects, at most 32, distinct and not gas; an 8-byte amount over 0; a 32-byte recipient that isn't `me`, a coin, a
 * gas entry, T's package, or below 0x10000. Null for anything else.
 */
function oracle(p: Parsed, me: string): Reading | null {
  const v = p.V1;
  const pt = v.kind.ProgrammableTransaction;
  if (!pt || v.sender !== me || v.gasData.owner !== me) return null;
  const pay = v.gasData.payment.map((x) => x.objectId);
  if (pay.length > 32 || new Set(pay).size !== pay.length) return null;
  const chain = v.expiration.ValidDuring?.chain ?? v.expiration.Validity?.chain;
  if (chain !== undefined && chain !== SUI_TESTNET_CHAIN_IDENTIFIER) return null;
  if (pay.length === 0 && chain === undefined) return null;
  // An empty payment: both epochs named, in order, at most one apart.
  const w = v.expiration.ValidDuring ?? v.expiration.Validity;
  if (pay.length === 0 && (!w || w.minEpoch === null || w.maxEpoch === null || BigInt(w.minEpoch) > BigInt(w.maxEpoch) || BigInt(w.maxEpoch) - BigInt(w.minEpoch) > 1n)) return null;
  const cmds = pt.commands;
  const call = cmds.at(-1)?.MoveCall as { package: string; module: string; function: string; typeArguments: string[]; arguments: Arg[] } | undefined;
  if (!call || call.package !== SUI_FRAMEWORK || call.module !== 'pay' || call.function !== 'split_and_transfer' || cmds.length > 2) return null;
  const merge = cmds.length === 2 ? (cmds[0]?.MergeCoins as { destination: Arg; sources: Arg[] } | undefined) : null;
  if (merge === undefined) return null;
  const t = call.typeArguments;
  if (t.length !== 1 || !/^0x[0-9a-f]{64}::[A-Za-z_][A-Za-z0-9_]*::[A-Za-z_][A-Za-z0-9_]*$/u.test(t[0] as string) || t[0] === SUI_COIN_TYPE) return null;
  const args = call.arguments;
  if (args.length !== 3 || args.some((a) => a.$kind !== 'Input')) return null;
  const [c, a, r] = args.map((x) => x.Input as number) as [number, number, number];
  const coinIdx = [c];
  if (merge) {
    if (merge.destination.$kind !== 'Input' || merge.destination.Input !== c || merge.sources.length === 0 || merge.sources.some((s) => s.$kind !== 'Input')) return null;
    coinIdx.push(...merge.sources.map((s) => s.Input as number));
  }
  if (coinIdx.length > 32) return null;
  const used = [...coinIdx, a, r];
  if (new Set(used).size !== used.length || used.length !== pt.inputs.length || used.some((i) => i >= pt.inputs.length)) return null;
  const refs = coinIdx.map((i) => (pt.inputs[i]?.Object as { ImmOrOwnedObject?: { objectId: string; digest: string } } | undefined)?.ImmOrOwnedObject);
  if (refs.some((x) => x === undefined || reserved(x.digest))) return null;
  const ids = refs.map((x) => (x as { objectId: string }).objectId);
  const amountIn = pt.inputs[a]?.Pure as { bytes: string } | undefined;
  const toIn = pt.inputs[r]?.Pure as { bytes: string } | undefined;
  if (!amountIn || !toIn) return null;
  const amountBytes = base64Decode(amountIn.bytes);
  const toBytes = base64Decode(toIn.bytes);
  if (amountBytes.length !== 8 || toBytes.length !== 32) return null;
  if (new Set(ids).size !== ids.length || ids.some((id) => pay.includes(id))) return null;
  const to = `0x${toHex(toBytes)}`;
  const pkg = (t[0] as string).split('::')[0];
  if (ids.includes(to) || pay.includes(to) || to === pkg || BigInt(to) < 0x10000n || to === me) return null;
  const amount = new DataView(amountBytes.buffer, amountBytes.byteOffset).getBigUint64(0, true);
  if (amount === 0n) return null;
  return { to, amount, coinType: t[0] as string, coins: ids };
}

/** The rule's reading, or null; throws only if the rule itself throws (never expected). */
function ours(bytes: Uint8Array): { reading: Reading | null; refusal: string | null } {
  const r = suiTransaction(decodeSuiTransactionData(bytes), USER_ADDRESS, 'testnet');
  if (!r.ok) {
    expect(SUI_TRANSACTION_REFUSALS[r.reason as keyof typeof SUI_TRANSACTION_REFUSALS]).toBe(r.message);
    return { reading: null, refusal: r.reason };
  }
  if (r.send !== 'token') return { reading: null, refusal: null };
  const t = r.tokenSend;
  return { reading: { to: t.to, amount: t.amount, coinType: t.coinType, coins: t.coins.map((c) => c.objectId) }, refusal: null };
}

describe('property 1: the rule accepts exactly the shape, read again from @mysten/sui’s own parse', () => {
  it('over edited shapes', () => {
    const g = generator(SEED);
    let accepted = 0;
    let refused = 0;
    const reasons = new Set<string>();
    for (let round = 0; round < 2500 * ROUNDS; round++) {
      const d = start(g);
      const edits = g.int(4);
      for (let i = 0; i < edits; i++) mutate(g, d);
      let bytes: Uint8Array;
      try {
        bytes = serialize(d as never);
      } catch {
        continue; // a shape the library won't write
      }
      const where = `seed ${SEED}, round ${round}`;
      let mine: ReturnType<typeof ours>;
      try {
        mine = ours(bytes);
      } catch (e) {
        // The decoder may refuse (a gas coin twice): then the oracle must not call it the shape.
        expect(e, where).toBeInstanceOf(DecodeError);
        expect(oracle(bcs.TransactionData.parse(bytes) as unknown as Parsed, USER_ADDRESS), where).toBeNull();
        continue;
      }
      const theirs = oracle(bcs.TransactionData.parse(bytes) as unknown as Parsed, USER_ADDRESS);
      expect(mine.reading, where).toEqual(theirs);
      if (mine.reading) accepted++;
      else refused++;
      if (mine.refusal) reasons.add(mine.refusal);
    }
    // The generator reaches both sides and most reasons (so the property isn't vacuous).
    expect(accepted).toBeGreaterThan(100);
    expect(refused).toBeGreaterThan(500);
    for (const r of ['sui_token_is_sui', 'sui_not_a_token_send', 'sui_token_too_many_coins', 'sui_token_bad_recipient', 'sui_token_send_to_self', 'sui_token_zero_amount', 'sui_token_address_balance', 'sui_move_call', 'sui_other_sender', 'sui_sponsored', 'sui_other_network', 'sui_no_gas_payment', 'sui_token_no_amount'])
      expect(reasons, r).toContain(r);
  });
});

describe('property 2: random byte changes never get past the decoder unread, and nothing new is accepted', () => {
  it('flips, cuts and insertions of accepted sends', () => {
    const g = generator(SEED ^ 0xb17e5);
    const bases = [serialize(tokenData() as never), serialize(tokenData({ coins: COIN_POOL.slice(0, 3) }) as never), serialize({ ...tokenData(), V1: { ...tokenData().V1, gasData: { ...tokenData().V1.gasData, payment: [] }, expiration: VALID_DURING() } } as never)];
    let decoded = 0;
    for (let round = 0; round < 4000 * ROUNDS; round++) {
      const base = g.pick(bases);
      const b = Array.from(base);
      const changes = 1 + g.int(3);
      for (let i = 0; i < changes; i++) {
        const k = g.int(10);
        if (k < 6) b[g.int(b.length)] = g.int(256);
        else if (k < 8) b.splice(g.int(b.length), 1 + g.int(4));
        else b.splice(g.int(b.length + 1), 0, g.int(256));
      }
      const bytes = Uint8Array.from(b);
      const where = `seed ${SEED ^ 0xb17e5}, round ${round}`;
      let mine: ReturnType<typeof ours>;
      try {
        mine = ours(bytes);
      } catch (e) {
        expect(e, where).toBeInstanceOf(DecodeError);
        continue;
      }
      decoded++;
      if (!mine.reading) continue;
      // Accepted: the library reads the same bytes, writes them back identically, and calls them the shape too.
      const parsed = bcs.TransactionData.parse(bytes) as unknown as Parsed;
      expect(bcs.TransactionData.serialize(parsed as never).toBytes(), where).toEqual(bytes);
      expect(oracle(parsed, USER_ADDRESS), where).toEqual(mine.reading);
    }
    expect(decoded).toBeGreaterThan(100);
  });
});

describe('property 3: every input decodes to what @mysten/sui reads, a shared object whole (M5a)', () => {
  it('over random input lists', () => {
    const g = generator(SEED ^ 0x5a5ed);
    let shared = 0;
    for (let round = 0; round < 1500 * ROUNDS; round++) {
      const d = tokenData();
      const pt = ptbOf(d);
      const n = 1 + g.int(6);
      pt.inputs = Array.from({ length: n }, () => g.pick([sharedInput(g), sharedInput(g), pure(g.int(40), g.int(256)), { Object: { ImmOrOwnedObject: g.pick(COIN_POOL) } }, { Object: { Receiving: g.pick(COIN_POOL) } }])) as never;
      const bytes = serialize(d as never);
      const where = `seed ${SEED ^ 0x5a5ed}, round ${round}`;
      const ours = decodeSuiTransactionData(bytes).inputs;
      const theirs = (bcs.TransactionData.parse(bytes) as unknown as Parsed).V1.kind.ProgrammableTransaction!.inputs;
      expect(ours.length, where).toBe(theirs.length);
      ours.forEach((x, i) => {
        const t = theirs[i] as { Pure?: { bytes: string }; Object?: { SharedObject?: { objectId: string; initialSharedVersion: string; mutable: boolean }; ImmOrOwnedObject?: { objectId: string }; Receiving?: { objectId: string } } };
        if (x.kind === 'SharedObject') {
          shared++;
          const s = t.Object?.SharedObject;
          expect(s, where).toBeDefined();
          expect([x.objectId, String(x.initialSharedVersion), x.mutable], where).toEqual([s!.objectId, s!.initialSharedVersion, s!.mutable]);
        } else if (x.kind === 'Pure') expect(toHex(x.bytes), where).toBe(toHex(base64Decode(t.Pure!.bytes)));
        else if (x.kind === 'ImmOrOwnedObject') expect(x.ref.objectId, where).toBe(t.Object?.ImmOrOwnedObject?.objectId);
        else if (x.kind === 'Receiving') expect(x.ref.objectId, where).toBe(t.Object?.Receiving?.objectId);
        else throw new Error(`${where}: unexpected ${x.kind}`);
      });
    }
    expect(shared).toBeGreaterThan(1000);
  });
});

describe('property 4: suiPureBytes accepts exactly one canonical vector<u8> (M5a)', () => {
  const VEC = bcs.vector(bcs.u8());
  /** @mysten/sui's reading: the vector, when the bytes are exactly its canonical writing; else null. */
  const theirs = (b: Uint8Array): string | null => {
    try {
      const v = VEC.parse(b);
      return toHex(VEC.serialize(Array.from(v)).toBytes()) === toHex(b) ? toHex(Uint8Array.from(v)) : null;
    } catch {
      return null;
    }
  };

  it('over canonical vectors with random edits, and random bytes', () => {
    const g = generator(SEED ^ 0x9e7e);
    let accepted = 0;
    let refused = 0;
    const reasons = new Set<string>();
    for (let round = 0; round < 6000 * ROUNDS; round++) {
      let b: number[];
      if (g.next() < 0.2) b = Array.from({ length: g.int(12) }, () => g.int(256));
      else {
        const n = g.pick([0, 1, 19, 20, 21, 32, 127, 128, 129, 300]);
        b = Array.from(VEC.serialize(Array.from({ length: n }, () => g.int(256))).toBytes());
        const edits = g.int(3);
        for (let i = 0; i < edits; i++) {
          const k = g.int(10);
          if (k < 3) b[g.int(Math.min(b.length, 3))] = g.int(256); // a length byte
          else if (k < 5) b[g.int(b.length)] = g.int(256);
          else if (k < 7) b.splice(g.int(b.length + 1), 0, g.int(256));
          else if (k < 9) b.splice(g.int(b.length), 1);
          else b.splice(1, 0, 0x80 | (b[0] ?? 0)); // the length's first byte, now with a continuation
        }
      }
      const bytes = Uint8Array.from(b);
      const where = `seed ${SEED ^ 0x9e7e}, round ${round}`;
      const r = suiPureBytes(bytes);
      expect(r.ok ? toHex(r.bytes) : null, where).toBe(theirs(bytes));
      if (r.ok) accepted++;
      else {
        refused++;
        reasons.add(r.reason);
      }
    }
    expect(accepted).toBeGreaterThan(1000);
    expect(refused).toBeGreaterThan(1000);
    expect([...reasons].sort()).toEqual(['bytes_after_end', 'length_not_canonical', 'length_past_end']);
  });
});
