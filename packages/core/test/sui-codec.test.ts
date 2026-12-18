// The Sui codec, phase 1 (D1095): the strict BCS decoder of TransactionData checked byte for byte against @mysten/sui
// (the official library, a dev dependency only), the plain-send rule and every refusal, and the signer: the same
// signature and serialized form as @mysten/sui's keypair, verified by its own verifier.
import { bcs } from '@mysten/sui/bcs';
import { TransactionDataBuilder } from '@mysten/sui/transactions';
import { verifyTransactionSignature } from '@mysten/sui/verify';
import { describe, expect, it } from 'vitest';
import { base64Decode, base64Encode, toHex } from '../src/bytes.ts';
import { DecodeError } from '../src/decode/errors.ts';
import {
  SUI_MAX_GAS_COINS,
  SUI_MAX_TRANSACTION_BYTES,
  SUI_REFUSALS,
  SUI_TESTNET_CHAIN_IDENTIFIER,
  type SuiTransactionData,
  decodeSuiTransactionData,
  isSuiCoinReservation,
  signSuiTransfer,
  suiPureBytes,
  suiPlainSend,
  suiTransactionDigest,
  suiTransactionSignedBy,
} from '../src/sui/index.ts';
import { BUDGET, GAS_COIN, GAS_COIN_2, OTHER_ADDRESS, PLAIN, PRICE, RECIPIENT, RESERVATION, USER, USER_ADDRESS, USER_SEED, VALID_DURING, build, plainData, sendShape, sendShapeResult, serialize } from './sui-fixtures.ts';

const codeOf = (f: () => unknown): string => {
  try {
    f();
    return 'no error';
  } catch (e) {
    return e instanceof DecodeError ? e.code : `other: ${(e as Error).message}`;
  }
};
const rule = (bytes: Uint8Array, me = USER_ADDRESS) => suiPlainSend(decodeSuiTransactionData(bytes), me, 'testnet');
const reason = (bytes: Uint8Array, me = USER_ADDRESS) => {
  const r = rule(bytes, me);
  return r.ok ? 'ok' : r.reason;
};
const json = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x)));

describe('decodeSuiTransactionData against @mysten/sui', () => {
  it('reads the plain send @mysten/sui builds, field for field', async () => {
    const bytes = await PLAIN();
    const ours = decodeSuiTransactionData(bytes);
    const theirs = bcs.TransactionData.parse(bytes).V1!;
    expect(ours.sender).toBe(theirs.sender);
    expect(json(ours.gas)).toEqual({ payment: [GAS_COIN], owner: theirs.gasData.owner, price: String(PRICE), budget: String(BUDGET) });
    expect(ours.expiration).toEqual({ kind: 'None' });
    expect(ours.inputs.map((i) => (i.kind === 'Pure' ? toHex(i.bytes) : i.kind))).toEqual(theirs.kind.ProgrammableTransaction!.inputs.map((i) => toHex(base64Decode(i.Pure!.bytes))));
    expect(ours.commands).toEqual([
      { kind: 'SplitCoins', coin: { kind: 'GasCoin' }, amounts: [{ kind: 'Input', index: 0 }] },
      { kind: 'TransferObjects', objects: [{ kind: 'NestedResult', index: 0, result: 0 }], address: { kind: 'Input', index: 1 } },
    ]);
  });

  it('the digest is @mysten/sui’s', async () => {
    for (const bytes of [await PLAIN(), await build(sendShapeResult()), await PLAIN({ payment: [GAS_COIN, GAS_COIN_2] })]) {
      expect(suiTransactionDigest(bytes)).toBe(TransactionDataBuilder.getDigestFromBytes(bytes));
    }
  });

  it('decodes every command, input and expiration @mysten/sui can write (and refuses them by the rule, not by failing)', () => {
    const d = plainData();
    const pt = d.V1.kind.ProgrammableTransaction;
    const all = serialize({
      V1: {
        ...d.V1,
        kind: {
          ProgrammableTransaction: {
            inputs: [
              ...pt.inputs,
              { Object: { ImmOrOwnedObject: GAS_COIN_2 } },
              { Object: { SharedObject: { objectId: `0x${'06'.padStart(64, '0')}`, initialSharedVersion: '1', mutable: true } } },
              { Object: { Receiving: GAS_COIN } },
              { FundsWithdrawal: { reservation: { MaxAmountU64: '5' }, typeArg: { Balance: '0x2::sui::SUI' }, withdrawFrom: { Sender: true } } },
            ],
            commands: [
              ...pt.commands,
              { MoveCall: { package: `0x${'02'.padStart(64, '0')}`, module: 'coin', function: 'join', typeArguments: ['0x2::coin::Coin<0x2::sui::SUI>', 'vector<u8>'], arguments: [{ Input: 2 }, { Result: 1 }] } },
              { MergeCoins: { destination: { GasCoin: true }, sources: [{ Input: 2 }] } },
              { Publish: { modules: [new Uint8Array([1, 2])], dependencies: [`0x${'01'.padStart(64, '0')}`] } },
              { MakeMoveVec: { type: 'u64', elements: [{ Input: 0 }] } },
              { MakeMoveVec: { type: null, elements: [] } },
              { Upgrade: { modules: [], dependencies: [], package: `0x${'03'.padStart(64, '0')}`, ticket: { NestedResult: [4, 0] } } },
            ],
          },
        },
        expiration: { Validity: { minEpoch: null, maxEpoch: '3', minTimestamp: '1', maxTimestamp: null, chain: SUI_TESTNET_CHAIN_IDENTIFIER, nonce: 9, allowedProposers: { epoch: '2', proposers: [1, 4] } } },
      },
    });
    const tx = decodeSuiTransactionData(all);
    expect(tx.inputs.map((i) => i.kind)).toEqual(['Pure', 'Pure', 'ImmOrOwnedObject', 'SharedObject', 'Receiving', 'FundsWithdrawal']);
    expect(tx.inputs[3]).toEqual({ kind: 'SharedObject', objectId: `0x${'06'.padStart(64, '0')}`, initialSharedVersion: 1n, mutable: true });
    expect(tx.commands.map((c) => c.kind)).toEqual(['SplitCoins', 'TransferObjects', 'MoveCall', 'MergeCoins', 'Publish', 'MakeMoveVec', 'MakeMoveVec', 'Upgrade']);
    expect(tx.commands[2]).toMatchObject({ module: 'coin', function: 'join' });
    expect(tx.expiration).toEqual({ kind: 'Validity', chain: SUI_TESTNET_CHAIN_IDENTIFIER, minEpoch: null, maxEpoch: 3n });
    expect(reason(all)).toBe('sui_move_call');
    expect(decodeSuiTransactionData(serialize({ V1: { ...d.V1, expiration: { Epoch: 12 } } })).expiration).toEqual({ kind: 'Epoch', epoch: 12n });
    expect(decodeSuiTransactionData(serialize({ V1: { ...d.V1, expiration: VALID_DURING() } })).expiration).toEqual({ kind: 'ValidDuring', chain: SUI_TESTNET_CHAIN_IDENTIFIER, minEpoch: 10n, maxEpoch: 11n });
  });

  it('pins that @mysten/sui’s variant lists haven’t grown (protocol drift: look before widening the decoder)', () => {
    expect(bcs.TransactionData.name).toBe('TransactionData');
    // The enums' names in the order @mysten/sui 3.1.2 writes them (their BCS tags are these indexes).
    const command = bcs.Command.serialize({ Upgrade: { modules: [], dependencies: [], package: `0x${'0'.repeat(64)}`, ticket: { GasCoin: true } } }).toBytes();
    expect(command[0]).toBe(6);
    expect(() => bcs.Command.serialize({ Unknown: true } as never)).toThrow();
    expect(bcs.TransactionExpiration.serialize({ Validity: { minEpoch: null, maxEpoch: null, minTimestamp: null, maxTimestamp: null, chain: SUI_TESTNET_CHAIN_IDENTIFIER, nonce: 0, allowedProposers: null } }).toBytes()[0]).toBe(3);
    expect(bcs.CallArg.serialize({ FundsWithdrawal: { reservation: { MaxAmountU64: '1' }, typeArg: { Balance: 'u8' }, withdrawFrom: { Sponsor: true } } }).toBytes()[0]).toBe(2);
  });
});

/** A plain send's data with these inputs added after its own two (the rule then refuses it: `sui_other_inputs`). */
const withInputs = (extra: unknown[]): Uint8Array => {
  const d = plainData();
  const pt = d.V1.kind.ProgrammableTransaction;
  return serialize({ V1: { ...d.V1, kind: { ProgrammableTransaction: { inputs: [...pt.inputs, ...extra] as never, commands: pt.commands } } } });
};
const U64_MAX = 2n ** 64n - 1n;
// Two shared objects of the size M5's reader pins: made-up ids, with the initial shared versions of Sodax's Sui Config
// and connection State on mainnet (515,353,333 and 515,353,329, read 2026-12-17). M5b records the real ids.
const SODAX_CONFIG = { objectId: `0x${'c1'.repeat(32)}`, initialSharedVersion: 515_353_333n };
const SODAX_STATE = { objectId: `0x${'5e'.repeat(32)}`, initialSharedVersion: 515_353_329n };

describe('decodeSuiTransactionData keeps a shared object whole (M5a)', () => {
  it('its id, initial shared version and access, as @mysten/sui writes and reads them', () => {
    const cases: [mutability: 'Immutable' | 'Mutable' | 'NonExclusiveWrite', version: bigint][] = [
      ['Mutable', SODAX_CONFIG.initialSharedVersion],
      ['Immutable', SODAX_STATE.initialSharedVersion],
      ['NonExclusiveWrite', 1n],
      ['Mutable', 0n],
      ['Immutable', U64_MAX],
    ];
    const ids = [SODAX_CONFIG.objectId, SODAX_STATE.objectId, `0x${'06'.padStart(64, '0')}`, `0x${'0'.repeat(64)}`, `0x${'f'.repeat(64)}`];
    const bytes = withInputs(cases.map(([mutability, version], i) => ({ Object: { SharedObject: { objectId: ids[i], initialSharedVersion: String(version), mutable: mutability === 'Mutable', mutability } } })));
    // The bytes really carry NonExclusiveWrite: its access byte (after the id and the 8-byte version) is 2.
    const nonExclusive = Buffer.from(bytes).indexOf(Buffer.from(ids[2]!.slice(2), 'hex')) + 32 + 8;
    expect(bytes[nonExclusive]).toBe(2);
    const ours = decodeSuiTransactionData(bytes).inputs.slice(2);
    const theirs = bcs.TransactionData.parse(bytes).V1!.kind.ProgrammableTransaction!.inputs.slice(2).map((x) => x.Object!.SharedObject!);
    expect(ours).toEqual(cases.map(([mutability, version], i) => ({ kind: 'SharedObject', objectId: ids[i], initialSharedVersion: version, mutable: mutability === 'Mutable' })));
    // @mysten/sui's own reading: `mutable` true only for Mutable; NonExclusiveWrite reads as not mutable.
    expect(ours.map((x) => (x.kind === 'SharedObject' ? [x.objectId, String(x.initialSharedVersion), x.mutable] : null))).toEqual(theirs.map((x) => [x.objectId, x.initialSharedVersion, x.mutable]));
    // Still an input the plain-send rule doesn't take.
    expect(reason(bytes)).toBe('sui_other_inputs');
  });

  it('refuses an access it doesn’t know, and a version cut short', () => {
    const bytes = withInputs([{ Object: { SharedObject: { objectId: SODAX_CONFIG.objectId, initialSharedVersion: '7', mutable: true } } }]);
    // The access byte (Mutable, 1) is the one after the id and the 8-byte version.
    const id = Uint8Array.from(Buffer.from(SODAX_CONFIG.objectId.slice(2), 'hex'));
    const at = Buffer.from(bytes).indexOf(Buffer.from(id)) + 32 + 8;
    expect(bytes[at]).toBe(1);
    expect(codeOf(() => decodeSuiTransactionData(Uint8Array.from([...bytes.subarray(0, at), 3, ...bytes.subarray(at + 1)])))).toBe('unsupported');
    expect(codeOf(() => decodeSuiTransactionData(Uint8Array.from([...bytes.subarray(0, at), 0x81, 0x00, ...bytes.subarray(at + 1)])))).toBe('malformed');
    expect(codeOf(() => decodeSuiTransactionData(bytes.subarray(0, at - 3)))).toBe('malformed');
    expect(codeOf(() => decodeSuiTransactionData(bytes))).toBe('no error');
  });
});

describe('suiPureBytes: a pure input as exactly one BCS vector<u8> (M5a)', () => {
  const vec = (b: Uint8Array | number[]) => bcs.vector(bcs.u8()).serialize(Array.from(b)).toBytes();
  const ok = (b: Uint8Array) => {
    const r = suiPureBytes(b);
    return r.ok ? toHex(r.bytes) : r.reason;
  };

  it('reads what @mysten/sui writes, at every length-prefix width', () => {
    for (const n of [0, 1, 19, 20, 21, 32, 127, 128, 300, 16_383, 16_384, 70_000]) {
      const body = Uint8Array.from({ length: n }, (_, i) => (i * 31 + 7) & 0xff);
      expect(ok(vec(body)), `length ${n}`).toBe(toHex(body));
    }
    // A hub wallet as Sodax's `to` is passed: one length byte 0x14, then 20 bytes. Its length is the reader's to check.
    const to = Uint8Array.from({ length: 20 }, (_, i) => 0xa0 + i);
    expect(Array.from(vec(to).subarray(0, 1))).toEqual([0x14]);
    expect(ok(Uint8Array.from([0x14, ...to]))).toBe(toHex(to));
  });

  it.each([
    ['empty', [], 'length_past_end'],
    ['20 as 0x94 0x00 (not the shortest form)', [0x94, 0x00, ...new Array(20).fill(1)], 'length_not_canonical'],
    ['0 as 0x80 0x00', [0x80, 0x00], 'length_not_canonical'],
    ['128 as 0x80 0x81 0x00', [0x80, 0x81, 0x00, ...new Array(128).fill(1)], 'length_not_canonical'],
    ['a length over 5 bytes', [0x80, 0x80, 0x80, 0x80, 0x80, 0x00], 'length_not_canonical'],
    ['a length over 2^31 − 1', [0xff, 0xff, 0xff, 0xff, 0x0f], 'length_not_canonical'],
    ['a length byte that never ends', [0x80], 'length_past_end'],
    ['0x14 then 19 bytes', [0x14, ...new Array(19).fill(1)], 'length_past_end'],
    ['0x14 then 21 bytes', [0x14, ...new Array(21).fill(1)], 'bytes_after_end'],
    ['a bare 32-byte address (no length)', [0x14, ...new Array(31).fill(0xee)], 'bytes_after_end'],
    ['data with a trailing byte', [0x03, 1, 2, 3, 0], 'bytes_after_end'],
    ['a length past the input', [0x05, 1, 2, 3], 'length_past_end'],
    ['a two-byte length past the input', [0x80, 0x01, ...new Array(127).fill(1)], 'length_past_end'],
  ])('refuses %s', (_name, b, why) => {
    const bytes = Uint8Array.from(b as number[]);
    expect(ok(bytes)).toBe(why);
    // @mysten/sui agrees it isn't one canonical vector<u8>: it fails to read, or writes it back differently.
    let same = false;
    try {
      same = toHex(vec(bcs.vector(bcs.u8()).parse(bytes))) === toHex(bytes);
    } catch {
      same = false;
    }
    expect(same).toBe(false);
  });

  it('returns a copy, and refuses what isn’t bytes as a programming error', () => {
    const b = Uint8Array.from([2, 9, 9]);
    const r = suiPureBytes(b);
    if (!r.ok) throw new Error('expected ok');
    b[1] = 0;
    expect(Array.from(r.bytes)).toEqual([9, 9]);
    expect(() => suiPureBytes([1, 2] as unknown as Uint8Array)).toThrow(TypeError);
  });
});

describe('decodeSuiTransactionData is strict', () => {
  it.each([
    ['empty', () => new Uint8Array()],
    ['a TransactionData version after V1', async () => Uint8Array.from([1, ...(await PLAIN()).subarray(1)])],
    ['a system transaction kind', async () => Uint8Array.from([0, 1, ...(await PLAIN()).subarray(2)])],
    ['one trailing byte', async () => Uint8Array.from([...(await PLAIN()), 0])],
    ['one byte short', async () => (await PLAIN()).subarray(0, -1)],
    ['a non-minimal length', async () => {
      const b = await PLAIN();
      // inputs count 2 written as 0x82 0x00
      return Uint8Array.from([b[0]!, b[1]!, 0x82, 0x00, ...b.subarray(3)]);
    }],
    ['an unknown expiration', async () => {
      const b = await PLAIN();
      return Uint8Array.from([...b.subarray(0, -1), 9]);
    }],
    ['an unknown command', () => {
      const b = serialize(plainData());
      // The first command's tag (SplitCoins, 2) → 7.
      const at = b.indexOf(2, 2 + 1 + (1 + 1 + 8) + (1 + 1 + 32) + 1);
      return Uint8Array.from([...b.subarray(0, at), 7, ...b.subarray(at + 1)]);
    }],
    ['a gas coin listed twice', () => serialize({ V1: { ...plainData().V1, gasData: { ...plainData().V1.gasData, payment: [GAS_COIN, GAS_COIN] } } })],
    ['over the size cap', () => new Uint8Array(SUI_MAX_TRANSACTION_BYTES + 1)],
  ])('refuses %s', async (_name, make) => {
    const bytes = await make();
    expect(codeOf(() => decodeSuiTransactionData(bytes))).toMatch(/^(malformed|unsupported|too_large)$/u);
  });

  it('refuses a digest that isn’t 32 bytes and a name that isn’t UTF-8', () => {
    const b = serialize(plainData());
    // The gas coin's digest length prefix (0x20) sits after the sender, the coin count and its id and version.
    const digestAt = b.length - (32 + 8 + 8 + 1) - 32 - 1;
    expect(b[digestAt]).toBe(32);
    expect(codeOf(() => decodeSuiTransactionData(Uint8Array.from([...b.subarray(0, digestAt), 31, ...b.subarray(digestAt + 1)])))).toBe('malformed');
    const call = serialize({ V1: { ...plainData().V1, kind: { ProgrammableTransaction: { inputs: [], commands: [{ MoveCall: { package: `0x${'02'.padStart(64, '0')}`, module: 'ab', function: 'f', typeArguments: [], arguments: [] } }] } } } });
    const at = call.indexOf(0x61); // 'a' of the module name
    expect(codeOf(() => decodeSuiTransactionData(Uint8Array.from([...call.subarray(0, at), 0xff, ...call.subarray(at + 1)])))).toBe('malformed');
    expect(codeOf(() => decodeSuiTransactionData(call))).toBe('no error');
  });
});

describe('suiPlainSend: the one shape phase 1 signs', () => {
  it('a plain send as @mysten/sui builds it, nested or whole result', async () => {
    const r = rule(await PLAIN());
    expect(r).toEqual({ ok: true, send: { from: USER_ADDRESS, to: RECIPIENT, mist: 1_500_000_000n, gasBudget: BigInt(BUDGET), gasPrice: BigInt(PRICE), gasCoins: [{ ...GAS_COIN, version: 5n }], reservation: null } });
    expect(rule(await build(sendShapeResult(1000)))).toMatchObject({ ok: true, send: { mist: 1000n, to: RECIPIENT } });
    expect(rule(await PLAIN({ payment: [GAS_COIN, GAS_COIN_2] }))).toMatchObject({ ok: true });
    expect(rule(await PLAIN({ expiration: { Epoch: 40 } }))).toMatchObject({ ok: true });
    expect(rule(serialize({ V1: { ...plainData().V1, expiration: VALID_DURING() } }))).toMatchObject({ ok: true });
    // The inputs in the other order are the same send.
    const d = plainData();
    const pt = d.V1.kind.ProgrammableTransaction;
    const swapped = serialize({
      V1: { ...d.V1, kind: { ProgrammableTransaction: { inputs: [pt.inputs[1], pt.inputs[0]], commands: [{ SplitCoins: { coin: { GasCoin: true }, amounts: [{ Input: 1 }] } }, { TransferObjects: { objects: [{ NestedResult: [0, 0] }], address: { Input: 0 } } }] } } },
    });
    expect(rule(swapped)).toMatchObject({ ok: true, send: { mist: 1_500_000_000n, to: RECIPIENT } });
  });

  it('every refusal has its reason and its words', async () => {
    const d = plainData();
    const pt = d.V1.kind.ProgrammableTransaction;
    const withPt = (inputs: unknown[], commands: unknown[]) => serialize({ V1: { ...d.V1, kind: { ProgrammableTransaction: { inputs, commands } } } } as never);
    const cases: [string, Uint8Array, string][] = [
      ['another sender', await PLAIN({ sender: OTHER_ADDRESS, gasOwner: USER_ADDRESS }), 'sui_other_sender'],
      ['sponsored gas', await PLAIN({ gasOwner: OTHER_ADDRESS }), 'sui_sponsored'],
      ['a reservation of no one’s balance (sui-address-balance.test.ts has the user’s)', await PLAIN({ payment: [RESERVATION, GAS_COIN] }), 'sui_other_inputs'],
      ['no gas payment at all', serialize({ V1: { ...d.V1, gasData: { ...d.V1.gasData, payment: [] }, expiration: VALID_DURING() } }), 'sui_no_gas_payment'],
      [
        'too many gas coins',
        serialize({ V1: { ...d.V1, gasData: { ...d.V1.gasData, payment: Array.from({ length: SUI_MAX_GAS_COINS + 1 }, (_, i) => ({ ...GAS_COIN, objectId: `0x${i.toString(16).padStart(64, '0')}` })) } } }),
        'sui_too_many_gas_coins',
      ],
      ['a mainnet expiration', serialize({ V1: { ...d.V1, expiration: VALID_DURING('4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S') } }), 'sui_other_network'],
      ['a Move call', await build((tx) => tx.moveCall({ target: '0x2::coin::zero', typeArguments: ['0x2::sui::SUI'] })), 'sui_move_call'],
      ['a send then a Move call', await build((tx) => (sendShape()(tx), tx.moveCall({ target: '0x2::clock::timestamp_ms', arguments: [tx.object.clock()] }))), 'sui_move_call'],
      ['one command', withPt([pt.inputs[0]], [pt.commands[0]]), 'sui_not_a_send'],
      ['three commands', withPt(pt.inputs as never, [...pt.commands, { MergeCoins: { destination: { GasCoin: true }, sources: [{ NestedResult: [0, 0] }] } }]), 'sui_not_a_send'],
      ['the whole gas coin sent', withPt([pt.inputs[1]], [{ SplitCoins: { coin: { GasCoin: true }, amounts: [] } }, { TransferObjects: { objects: [{ GasCoin: true }], address: { Input: 0 } } }]), 'sui_not_a_send'],
      ['two amounts split', withPt([pt.inputs[0], pt.inputs[1]], [{ SplitCoins: { coin: { GasCoin: true }, amounts: [{ Input: 0 }, { Input: 0 }] } }, pt.commands[1]]), 'sui_not_a_send'],
      ['a split of another coin', withPt([...pt.inputs, { Object: { ImmOrOwnedObject: GAS_COIN_2 } }], [{ SplitCoins: { coin: { Input: 2 }, amounts: [{ Input: 0 }] } }, pt.commands[1]]), 'sui_not_a_send'],
      ['the transfer of something else', withPt(pt.inputs as never, [pt.commands[0], { TransferObjects: { objects: [{ NestedResult: [0, 1] }], address: { Input: 1 } } }]), 'sui_not_a_send'],
      ['the amount as the recipient', withPt(pt.inputs as never, [pt.commands[0], { TransferObjects: { objects: [{ NestedResult: [0, 0] }], address: { Input: 0 } } }]), 'sui_not_a_send'],
      ['an unused input', withPt([...pt.inputs, { Pure: { bytes: new Uint8Array([1]) } }], pt.commands as never), 'sui_other_inputs'],
      ['an object as the recipient', withPt([pt.inputs[0], { Object: { ImmOrOwnedObject: GAS_COIN_2 } }], pt.commands as never), 'sui_other_inputs'],
      ['a u32 amount', withPt([{ Pure: { bytes: new Uint8Array([1, 0, 0, 0]) } }, pt.inputs[1]], pt.commands as never), 'sui_other_inputs'],
      ['a 20-byte recipient', withPt([pt.inputs[0], { Pure: { bytes: new Uint8Array(20).fill(5) } }], pt.commands as never), 'sui_other_inputs'],
      ['a send to oneself', await build(sendShape(5n, USER_ADDRESS)), 'sui_send_to_self'],
      ['zero SUI', await build(sendShape(0n)), 'sui_zero_amount'],
    ];
    for (const [name, bytes, want] of cases) {
      const r = rule(bytes);
      expect(r.ok ? 'ok' : r.reason, name).toBe(want);
      if (!r.ok) expect(r.message).toBe(SUI_REFUSALS[r.reason]);
    }
    // Another address's view of the user's send: not its own.
    expect(reason(await PLAIN(), OTHER_ADDRESS)).toBe('sui_other_sender');
    const plain = await PLAIN();
    expect(() => rule(plain, USER_ADDRESS.toUpperCase())).toThrow();
  });

  it('a coin reservation is recognized by its digest alone', () => {
    expect(isSuiCoinReservation({ ...RESERVATION, version: 0n })).toBe(true);
    expect(isSuiCoinReservation({ ...GAS_COIN, version: 5n })).toBe(false);
  });

  it('the refusals never quote a value and fit on one line', () => {
    for (const text of Object.values(SUI_REFUSALS)) {
      expect(text).not.toMatch(/0x|\n/u);
      expect(text.length).toBeLessThan(120);
    }
  });
});

describe('suiTransactionSignedBy', () => {
  it('is true for exactly those bytes, their digest, signed by that address’s key (as @mysten/sui signs)', async () => {
    const bytes = await PLAIN();
    expect(suiTransactionSignedBy(signSuiTransfer(USER_SEED, bytes, 'testnet'), bytes, USER_ADDRESS)).toBe(true);
    expect(suiTransactionSignedBy(await USER.signTransaction(bytes).then((r) => ({ ...r, digest: suiTransactionDigest(bytes) })), bytes, USER_ADDRESS)).toBe(true);
  });

  it('is false for other bytes, another digest, a bad signature, another key, another flag or anything malformed', async () => {
    const bytes = await PLAIN();
    const other = await build(sendShape(7n));
    const ours = signSuiTransfer(USER_SEED, bytes, 'testnet');
    const edit = (f: (b: Uint8Array) => void): string => {
      const b = base64Decode(ours.signature);
      f(b);
      return base64Encode(b);
    };
    expect(suiTransactionSignedBy(ours, other, USER_ADDRESS)).toBe(false);
    expect(suiTransactionSignedBy(signSuiTransfer(USER_SEED, other, 'testnet'), bytes, USER_ADDRESS)).toBe(false);
    expect(suiTransactionSignedBy({ ...ours, bytes: base64Encode(other) }, bytes, USER_ADDRESS)).toBe(false);
    expect(suiTransactionSignedBy({ ...ours, digest: suiTransactionDigest(other) }, bytes, USER_ADDRESS)).toBe(false);
    expect(suiTransactionSignedBy({ ...ours, signature: edit((b) => (b[10]! ^= 1)) }, bytes, USER_ADDRESS)).toBe(false);
    expect(suiTransactionSignedBy({ ...ours, signature: edit((b) => (b[0] = 1)) }, bytes, USER_ADDRESS)).toBe(false);
    expect(suiTransactionSignedBy(ours, bytes, OTHER_ADDRESS)).toBe(false);
    expect(suiTransactionSignedBy({ ...ours, signature: base64Encode(base64Decode(ours.signature).subarray(0, 96)) }, bytes, USER_ADDRESS)).toBe(false);
    expect(suiTransactionSignedBy({ ...ours, signature: '!!' }, bytes, USER_ADDRESS)).toBe(false);
    expect(suiTransactionSignedBy({ ...ours, bytes: '!!' }, bytes, USER_ADDRESS)).toBe(false);
  });
});

describe('signSuiTransfer', () => {
  it('signs as @mysten/sui does: the same serialized signature, verified by its verifier as the user’s', async () => {
    const bytes = await PLAIN();
    const ours = signSuiTransfer(USER_SEED, bytes, 'testnet');
    const theirs = await USER.signTransaction(bytes);
    expect(ours.signature).toBe(theirs.signature);
    expect(ours.bytes).toBe(theirs.bytes);
    expect(ours.digest).toBe(TransactionDataBuilder.getDigestFromBytes(bytes));
    expect(base64Decode(ours.signature)).toHaveLength(97);
    expect(base64Decode(ours.signature)[0]).toBe(0);
    const pk = await verifyTransactionSignature(bytes, ours.signature, { offline: true, address: USER_ADDRESS });
    expect(pk.toSuiAddress()).toBe(USER_ADDRESS);
  });

  it('refuses whatever the rule refuses, and a seed of another length', async () => {
    const zero = await build(sendShape(0n));
    const sponsored = await PLAIN({ gasOwner: OTHER_ADDRESS });
    const plain = await PLAIN();
    expect(() => signSuiTransfer(USER_SEED, zero, 'testnet')).toThrow(SUI_REFUSALS.sui_zero_amount);
    expect(() => signSuiTransfer(USER_SEED, sponsored, 'testnet')).toThrow(SUI_REFUSALS.sui_sponsored);
    // Another key's seed: the transaction is not from its address.
    expect(() => signSuiTransfer(new Uint8Array(32).fill(7), plain, 'testnet')).toThrow(SUI_REFUSALS.sui_other_sender);
    expect(() => signSuiTransfer(new Uint8Array(31), plain, 'testnet')).toThrow(/32 bytes/u);
    expect(() => signSuiTransfer(USER_SEED, new Uint8Array([1, 2]), 'testnet')).toThrow(DecodeError);
  });

  it('the decoded shape is what was signed (no second reading)', async () => {
    const bytes = await PLAIN();
    const tx: SuiTransactionData = decodeSuiTransactionData(bytes);
    expect(tx.sender).toBe(USER_ADDRESS);
    expect(suiTransactionDigest(bytes)).toBe(signSuiTransfer(USER_SEED, bytes, 'testnet').digest);
  });
});
