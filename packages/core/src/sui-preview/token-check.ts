// The token send's check (Sui phase 3b): the two providers' runs of the unsigned send, agreed by phase 2's rule
// (agree.ts agreeSuiRuns, unchanged), then held to the card's exact change; and what each says is at the recipient's
// address. Pure; never throws.
//
// D1109's lesson, carried over: anything but the card's exact change is "not exact" (red, Approve off), in either
// direction. With amount a, token T, coins c0…ck (c0 split from, the rest merged into it) and the run's own fee f =
// computation + storage − rebate:
//
//   the fee f                          at most the gas budget (the window's "Max fee")
//   balance changes                    exactly these, and no other: the user, T, −a · the recipient, T, +a · the user,
//                                      SUI, −f (left out when f is 0). Types compared parsed, never as text
//   c0                                 still the user's, written, its type `0x2::coin::Coin<T>`
//   c1…ck                              deleted (merged), each one there
//   the gas coins                      still the user's, or merged away (phase 2's rule)
//   any other object that was the      none changes
//     user's
//   created objects                    exactly one: a `0x2::coin::Coin<T>` owned by the recipient's address
//   any other object ending with an    none
//     address as its owner
//   anything else                      only when the fee comes from the SUI address balance (no gas coin, or a coin
//                                      reservation): at most one accumulator write, no owner before or after, that
//                                      splits exactly f (f over 0) from the user's `0x2::balance::Balance<0x2::sui::SUI>`
//                                      (its bytes read, never taken unread); nothing else
//
// A run that leaves out a type the rule needs (c0's or the new coin's) can't be held to it: "can't check", never a
// guess.
//
// Agreement (agreeSuiTokenReads): either provider unavailable: unavailable. More than SUI_MAX_CHECKPOINT_GAP
// checkpoints apart: unavailable (stale). Both find an object at the recipient's address: lost (red), whatever the
// run says and before anything can turn it into "can't check". One finds an object and the other doesn't: asked once
// more, then "disagree". Then phase 2's agreeSuiRuns on the two runs: "retry" is asked once more; a run they both
// gave is held to the rule above; "would fail" and "disagree" are as they are. One answer alone is never used.
import { SUI_COIN_TYPE, SUI_FRAMEWORK, type SuiTokenSend } from '../sui/token.ts';
import { type SuiTypeTag, suiTypeText } from '../sui/codec.ts';
import { SUI_MAX_CHECKPOINT_GAP, agreeSuiRuns } from './agree.ts';
import {
  ACCUMULATOR_SPLIT,
  ID_CREATED,
  ID_DELETED,
  ID_NONE,
  OUTPUT_ACCUMULATOR_WRITE,
  OUTPUT_DOES_NOT_EXIST,
  OUTPUT_OBJECT_WRITE,
  OWNER_ADDRESS,
  type SuiChangedObject,
  type SuiOwner,
  canonicalSuiAddress,
  parseAccumulatorWrite,
} from './messages.ts';
import type { SuiTestRun, SuiTokenAgreement, SuiTokenProviderRead } from './types.ts';
import { suiRunFee } from './view.ts';

/** The deepest a type read from a provider may nest (the decoder's own limit). */
const MAX_TYPE_DEPTH = 16;
const IDENTIFIER = /^(?:[A-Za-z][A-Za-z0-9_]*|_[A-Za-z0-9_]+)/u;
const PRIMITIVES = new Set(['bool', 'u8', 'u16', 'u32', 'u64', 'u128', 'u256', 'address', 'signer']);

/**
 * A type as a provider prints it, in Sui's one spelling (sui/codec.ts suiTypeText: each struct's address as "0x" and 64
 * lowercase hex characters), or null when it isn't a Move type. Accepts an address written short (`0x2`) or in either
 * case, and `, ` or `,` between type parameters.
 */
export function canonicalSuiType(text: string): string | null {
  let at = 0;
  const fail = (): never => {
    throw new SyntaxError('not a type');
  };
  const eat = (lit: string) => {
    if (!text.startsWith(lit, at)) fail();
    at += lit.length;
  };
  const ident = (): string => {
    const m = IDENTIFIER.exec(text.slice(at));
    if (!m) return fail();
    at += m[0].length;
    return m[0];
  };
  const type = (depth: number): SuiTypeTag => {
    if (depth > MAX_TYPE_DEPTH) fail();
    if (text.startsWith('vector<', at)) {
      at += 7;
      const of = type(depth + 1);
      eat('>');
      return { kind: 'vector', of };
    }
    const hex = /^0x[0-9a-fA-F]{1,64}/u.exec(text.slice(at));
    if (!hex) {
      const p = ident();
      if (!PRIMITIVES.has(p)) fail();
      return { kind: p } as SuiTypeTag;
    }
    at += hex[0].length;
    const address = canonicalSuiAddress(hex[0]);
    if (address === null) return fail();
    eat('::');
    const module = ident();
    eat('::');
    const name = ident();
    const params: SuiTypeTag[] = [];
    if (text.startsWith('<', at)) {
      at++;
      for (;;) {
        params.push(type(depth + 1));
        if (text.startsWith('>', at)) break;
        eat(',');
        if (text.startsWith(' ', at)) at++;
      }
      eat('>');
    }
    return { kind: 'struct', address, module, name, params };
  };
  try {
    const t = type(0);
    return at === text.length ? suiTypeText(t) : null;
  } catch {
    return null;
  }
}

/** The type of a coin of `coinType` (as Sui prints it): `0x2::coin::Coin<T>`. */
export const suiCoinObjectType = (coinType: string): string => `${SUI_FRAMEWORK}::coin::Coin<${coinType}>`;

type Run = Extract<SuiTestRun, { kind: 'run' }>;

/** The type an address's SUI balance has: `0x2::balance::Balance<0x2::sui::SUI>`. */
const SUI_BALANCE_TYPE = `${SUI_FRAMEWORK}::balance::Balance<${SUI_COIN_TYPE}>`;

/**
 * Whether `o` is exactly the fee's draw from the SUI address balance: no owner before or after, not created or
 * deleted, and its write (read from its bytes) splits exactly `fee` (over 0) from `from`'s SUI balance.
 */
function feeDraw(o: SuiChangedObject, from: string, fee: bigint): boolean {
  if (o.inputOwner !== null || o.outputOwner !== null || (o.idOperation !== null && o.idOperation !== ID_NONE) || o.accumulatorWrite === null || fee <= 0n) return false;
  try {
    const w = parseAccumulatorWrite(o.accumulatorWrite);
    return w.address === from && canonicalSuiType(w.accumulatorType) === SUI_BALANCE_TYPE && w.operation === ACCUMULATOR_SPLIT && w.integerValue === fee;
  } catch {
    return false;
  }
}

/** Whether one provider's run, agreed by both, is exactly the send: 'exact', 'not_exact', or 'cannot' (a type left out). */
export function suiTokenVerdict(send: SuiTokenSend, run: Run): 'exact' | 'not_exact' | 'cannot' {
  const fee = suiRunFee(run);
  if (fee > send.gasBudget) return 'not_exact';

  // The balance changes: exactly the expected ones, each once, by exactly these amounts.
  const expected = new Map<string, bigint>([
    [`${send.from} ${send.coinType}`, -send.amount],
    [`${send.to} ${send.coinType}`, send.amount],
  ]);
  if (fee !== 0n) expected.set(`${send.from} ${SUI_COIN_TYPE}`, -fee);
  if (run.balanceChanges.length !== expected.size) return 'not_exact';
  const seen = new Set<string>();
  for (const c of run.balanceChanges) {
    const t = canonicalSuiType(c.coinType);
    if (t === null) return 'not_exact';
    const key = `${c.address} ${t}`;
    if (seen.has(key) || expected.get(key) !== c.amount) return 'not_exact';
    seen.add(key);
  }

  // The objects.
  const coinObject = suiCoinObjectType(send.coinType);
  const mine = (o: SuiOwner | null) => o?.kind === OWNER_ADDRESS && o.address === send.from;
  const c0 = (send.coins[0] as SuiTokenSend['coins'][number]).objectId;
  const merged = new Set(send.coins.slice(1).map((c) => c.objectId));
  const gas = new Set(send.gasCoins.map((c) => c.objectId));
  const gone = (o: Run['changed'][number]) => o.outputState === OUTPUT_DOES_NOT_EXIST && o.idOperation === ID_DELETED;
  let sawC0 = false;
  const sawMerged = new Set<string>();
  let created = 0;
  let draws = 0;
  const fromBalance = send.feeFromBalance || send.reservation !== null;
  let cannot = false;
  for (const o of run.changed) {
    if (o.objectId === c0) {
      if (sawC0 || !mine(o.inputOwner) || !mine(o.outputOwner) || o.outputState !== OUTPUT_OBJECT_WRITE || o.idOperation === ID_CREATED || o.idOperation === ID_DELETED) return 'not_exact';
      if (o.objectType === null) cannot = true;
      else if (canonicalSuiType(o.objectType) !== coinObject) return 'not_exact';
      sawC0 = true;
    } else if (merged.has(o.objectId)) {
      if (sawMerged.has(o.objectId) || !mine(o.inputOwner) || !gone(o)) return 'not_exact';
      sawMerged.add(o.objectId);
    } else if (gas.has(o.objectId)) {
      const kept = mine(o.outputOwner) && o.outputState === OUTPUT_OBJECT_WRITE;
      if (!mine(o.inputOwner) || (!kept && !gone(o))) return 'not_exact';
    } else if (o.idOperation === ID_CREATED) {
      created++;
      if (created > 1 || o.outputOwner?.kind !== OWNER_ADDRESS || o.outputOwner.address !== send.to || o.outputState !== OUTPUT_OBJECT_WRITE) return 'not_exact';
      if (o.objectType === null) cannot = true;
      else if (canonicalSuiType(o.objectType) !== coinObject) return 'not_exact';
    } else if (o.inputOwner?.kind === OWNER_ADDRESS || o.outputOwner?.kind === OWNER_ADDRESS) {
      // Another of the user's objects changed, or any object ends with (or leaves) an address as its owner.
      return 'not_exact';
    } else if (o.outputState === OUTPUT_ACCUMULATOR_WRITE) {
      // Only the fee's one draw from the SUI address balance, and only when the send pays its fee from there.
      draws++;
      if (!fromBalance || draws > 1 || !feeDraw(o, send.from, fee)) return 'not_exact';
    } else {
      return 'not_exact';
    }
  }
  if (!sawC0 || sawMerged.size !== merged.size || created !== 1) return 'not_exact';
  return cannot ? 'cannot' : 'exact';
}

/**
 * The two providers' readings of `send`, combined (the file's head). `retried`: this is already the one retry (then
 * any difference is "disagree"). Pure; never throws.
 */
export function agreeSuiTokenReads(send: SuiTokenSend, a: SuiTokenProviderRead, b: SuiTokenProviderRead, retried: boolean): SuiTokenAgreement {
  if (a.kind === 'unavailable') return a;
  if (b.kind === 'unavailable') return b;
  const gap = a.checkpoint > b.checkpoint ? a.checkpoint - b.checkpoint : b.checkpoint - a.checkpoint;
  if (gap > SUI_MAX_CHECKPOINT_GAP) return { kind: 'unavailable', why: 'stale' };
  // The recipient first: both finding an object there is red whatever either run says.
  if (a.recipient === 'object' && b.recipient === 'object') return { kind: 'lost' };
  const again: SuiTokenAgreement = retried ? { kind: 'disagree' } : { kind: 'retry' };
  if (a.recipient !== b.recipient) return again;
  const run = agreeSuiRuns({ kind: 'read', checkpoint: a.checkpoint, simulation: a.simulation }, { kind: 'read', checkpoint: b.checkpoint, simulation: b.simulation }, retried);
  switch (run.kind) {
    case 'retry':
    case 'disagree':
      return run;
    case 'unavailable':
      return run;
    case 'would_fail':
      return run.err === undefined ? { kind: 'would_fail' } : { kind: 'would_fail', err: run.err };
    case 'run': {
      const v = suiTokenVerdict(send, run);
      return v === 'cannot' ? { kind: 'unavailable', why: 'malformed' } : { kind: v };
    }
  }
}
