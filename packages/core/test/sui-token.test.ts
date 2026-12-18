// Sui phase 3a: the token send (sui/token.ts), checked against @mysten/sui 3.1.2 (a dev dependency of the tests only):
// the decoder keeps a Move call's type arguments, printed as Sui prints them; the one shape
// (0x2::pay::split_and_transfer<T>, with a merge first when there are 2 or more coins) is accepted as the plan's recipe
// builds it; every refusal of the plan's table 1.5 has its own reason, including each shape the library builds by
// default (built here by its own resolver from an offline fake client); the empty-payment gas form; the signer; the
// reviewed list's Sui entry. sui-token-fuzz.test.ts has the property tests.
import { ed25519 } from '@noble/curves/ed25519';
import { base58 } from '@scure/base';
import { bcs } from '@mysten/sui/bcs';
import { verifyPersonalMessageSignature, verifyTransactionSignature } from '@mysten/sui/verify';
import { describe, expect, it } from 'vitest';
import { base64Decode, base64Encode, toHex } from '../src/bytes.ts';
import { DecodeError } from '../src/decode/errors.ts';
import { KNOWN_TOKENS, codeShape, imitatedSymbolOn, knownToken } from '../src/known-tokens.ts';
import { SUI_EMPTY_PAYMENT_MAX_EPOCHS, SUI_REFUSALS, SUI_TESTNET_CHAIN_IDENTIFIER, decodeSuiTransactionData, suiPersonalMessageSigningDigest, suiTransactionSigningDigest, suiTypeText } from '../src/sui/index.ts';
import { signSuiPersonalMessage, signSuiTransfer } from '../src/sui/sign.ts';
import { SUI_COIN_TYPE, SUI_FRAMEWORK, SUI_MAX_TOKEN_COINS, SUI_TOKEN_REFUSALS, SUI_TRANSACTION_REFUSALS, suiTokenSend, suiTransaction } from '../src/sui/token.ts';
import { BUDGET, GAS_COIN, GAS_COIN_2, OTHER_ADDRESS, PLAIN, PRICE, RECIPIENT, USER_ADDRESS, USER_SEED, plainData, serialize as serializePlain } from './sui-fixtures.ts';
import { COIN_A, COIN_B, COIN_C, COPY_USDC, RESERVED_DIGEST, TESTNET_USDC, UNLISTED, VALID_DURING, coins, edited, librarySend, ptbOf, serialize, tokenData, tokenSend, validDuring } from './sui-token-fixtures.ts';

const { createCoinReservationRef } = (await import(new URL('../node_modules/@mysten/sui/dist/utils/coin-reservation.mjs', import.meta.url).href)) as {
  createCoinReservationRef: (reserved: bigint, owner: string, chainIdentifier: string, epoch: string | number) => { objectId: string; version: string; digest: string };
};
const SUI_MAINNET_CHAIN_IDENTIFIER = '4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S';
/** Sui mainnet USDC (M3c), as MAINNET_DEMO.sui lists it. */
const MAINNET_USDC_TYPE = '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC';

const decode = (b: Uint8Array) => decodeSuiTransactionData(b);
const entry = (b: Uint8Array, me = USER_ADDRESS) => suiTransaction(decode(b), me, 'testnet');
const reason = (b: Uint8Array, me = USER_ADDRESS): string => {
  const r = entry(b, me);
  return r.ok ? `ok:${r.send}` : r.reason;
};
const token = (b: Uint8Array) => {
  const r = entry(b);
  if (!r.ok || r.send !== 'token') throw new Error(`not a token send: ${r.ok ? r.send : r.reason}`);
  return r.tokenSend;
};
const codeOf = (f: () => unknown): string => {
  try {
    f();
    return 'ok';
  } catch (e) {
    if (e instanceof DecodeError) return e.code;
    throw e;
  }
};
const addr = (n: number | bigint) => `0x${BigInt(n).toString(16).padStart(64, '0')}`;
const FRAMEWORK = SUI_FRAMEWORK;

/** The first MoveCall of a parsed transaction, as the library reads it. */
const libraryCall = (b: Uint8Array) => {
  const pt = (bcs.TransactionData.parse(b) as { V1: { kind: { ProgrammableTransaction: { commands: { MoveCall?: { typeArguments: string[] } }[] } } } }).V1.kind.ProgrammableTransaction;
  return pt.commands.find((c) => c.MoveCall)?.MoveCall;
};

describe('the decoder keeps type arguments (canonical, as Sui prints them)', () => {
  it('the recipe’s one type argument is the token, read whole, the same text the library prints', async () => {
    const b = await tokenSend();
    const call = decode(b).commands.find((c) => c.kind === 'MoveCall');
    expect(call?.kind === 'MoveCall' && call.typeArguments.map(suiTypeText)).toEqual([TESTNET_USDC]);
    expect(call?.kind === 'MoveCall' && call.typeArguments).toEqual([{ kind: 'struct', address: TESTNET_USDC.slice(0, 66), module: 'usdc', name: 'USDC', params: [] }]);
    expect(libraryCall(b)?.typeArguments).toEqual([TESTNET_USDC]);
  });

  it('a short address is printed whole (0x2 is 0x and 64 characters): one spelling only', async () => {
    const b = await tokenSend({ coinType: '0x2::sui::SUI' });
    const call = decode(b).commands.find((c) => c.kind === 'MoveCall');
    expect(call?.kind === 'MoveCall' && suiTypeText(call.typeArguments[0]!)).toBe(SUI_COIN_TYPE);
    expect(SUI_COIN_TYPE).toBe(`0x${'0'.repeat(63)}2::sui::SUI`);
  });

  it('nested, vector and every primitive type: each printed exactly as bcs.TransactionData.parse prints it', () => {
    const types = [
      'bool',
      'u8',
      'u16',
      'u32',
      'u64',
      'u128',
      'u256',
      'address',
      'signer',
      'vector<u8>',
      'vector<vector<address>>',
      '0x2::coin::Coin<0x2::sui::SUI>',
      '0x2::table::Table<address, vector<0x2::coin::Coin<0x2::sui::SUI>>>',
      `${UNLISTED.slice(0, 66)}::m::Pair<u64, bool>`,
      '0x1::_x::_9',
    ];
    const b = serialize({ V1: { ...plainData().V1, kind: { ProgrammableTransaction: { inputs: [], commands: [{ MoveCall: { package: FRAMEWORK, module: 'm', function: 'f', typeArguments: types, arguments: [] } }] } } } } as never);
    const call = decode(b).commands[0];
    expect(call?.kind === 'MoveCall' && call.typeArguments.map(suiTypeText)).toEqual(libraryCall(b)?.typeArguments);
    expect(call?.kind === 'MoveCall' && call.typeArguments[11]).toEqual({ kind: 'struct', address: FRAMEWORK, module: 'coin', name: 'Coin', params: [{ kind: 'struct', address: FRAMEWORK, module: 'sui', name: 'SUI', params: [] }] });
  });

  it('the depth limit: 16 nested levels decode, 17 are too large', () => {
    const nest = (n: number): string => (n === 0 ? 'u8' : `vector<${nest(n - 1)}>`);
    const of = (n: number) => serialize({ V1: { ...plainData().V1, kind: { ProgrammableTransaction: { inputs: [], commands: [{ MoveCall: { package: FRAMEWORK, module: 'm', function: 'f', typeArguments: [nest(n)], arguments: [] } }] } } } } as never);
    expect(codeOf(() => decode(of(16)))).toBe('ok');
    expect(codeOf(() => decode(of(17)))).toBe('too_large');
  });

  it('a module, function or type name that isn’t a Move identifier is malformed (it can’t be on chain, and can’t hide :: or <)', () => {
    const struct = (module: string, name: string) => ({ struct: { address: FRAMEWORK, module, name, typeParams: [] } });
    const call = (module: string, fn: string, typeArguments: unknown[] = []) => serialize({ V1: { ...plainData().V1, kind: { ProgrammableTransaction: { inputs: [], commands: [{ MoveCall: { package: FRAMEWORK, module, function: fn, typeArguments, arguments: [] } }] } } } } as never);
    expect(codeOf(() => decode(call('pay', 'split_and_transfer', [struct('usdc', 'USDC')])))).toBe('ok');
    for (const bad of ['', 'us dc', 'usdc::USDC', 'USDC<u8>', '9usdc', '_', '<SELF>', 'USDС' /* a Cyrillic С */, 'usdc\u0000']) {
      expect(codeOf(() => decode(call('pay', 'split_and_transfer', [struct('usdc', bad)]))), bad).toBe('malformed');
      expect(codeOf(() => decode(call('pay', 'split_and_transfer', [struct(bad, 'USDC')]))), bad).toBe('malformed');
      expect(codeOf(() => decode(call(bad, 'split_and_transfer'))), bad).toBe('malformed');
      expect(codeOf(() => decode(call('pay', bad))), bad).toBe('malformed');
    }
  });

  it('a module, function or type name over 128 characters (Sui’s max_move_identifier_len) is malformed; 128 decodes', () => {
    const struct = (module: string, name: string) => ({ struct: { address: FRAMEWORK, module, name, typeParams: [] } });
    const call = (module: string, fn: string, typeArguments: unknown[] = []) => serialize({ V1: { ...plainData().V1, kind: { ProgrammableTransaction: { inputs: [], commands: [{ MoveCall: { package: FRAMEWORK, module, function: fn, typeArguments, arguments: [] } }] } } } } as never);
    const at = `a${'b'.repeat(127)}`;
    const over = `${at}c`;
    expect([at.length, over.length]).toEqual([128, 129]);
    expect(codeOf(() => decode(call(at, at, [struct(at, at)])))).toBe('ok');
    expect(codeOf(() => decode(call('pay', 'split_and_transfer', [struct('usdc', over)])))).toBe('malformed');
    expect(codeOf(() => decode(call('pay', 'split_and_transfer', [struct(over, 'USDC')])))).toBe('malformed');
    expect(codeOf(() => decode(call(over, 'split_and_transfer')))).toBe('malformed');
    expect(codeOf(() => decode(call('pay', over)))).toBe('malformed');
  });

  it('a type tag variant Sui doesn’t have (11 and up) is unsupported, never skipped', () => {
    const b = serialize({ V1: { ...plainData().V1, kind: { ProgrammableTransaction: { inputs: [], commands: [{ MoveCall: { package: FRAMEWORK, module: 'm', function: 'f', typeArguments: ['u256'], arguments: [] } }] } } } } as never);
    // V1, programmable, no inputs, one command (MoveCall), the package (32), "m", "f", one type argument: byte 42.
    const at = 42;
    expect([b[at - 1], b[at]]).toEqual([1, 10]); // u256 is variant 10
    const patched = Uint8Array.from(b);
    patched[at] = 11;
    expect(codeOf(() => decode(patched))).toBe('unsupported');
  });
});

describe('suiTokenSend: the one shape is accepted', () => {
  it('one coin, no merge: everything from the signed bytes', async () => {
    const t = token(await tokenSend());
    expect(t).toEqual({
      from: USER_ADDRESS,
      to: RECIPIENT,
      coinType: TESTNET_USDC,
      coinPackage: TESTNET_USDC.slice(0, 66),
      coinName: 'USDC',
      amount: 25_000_000n,
      coins: [{ ...COIN_A, version: BigInt(COIN_A.version) }],
      gasBudget: BigInt(BUDGET),
      gasPrice: BigInt(PRICE),
      gasCoins: [{ ...GAS_COIN, version: BigInt(GAS_COIN.version) }],
      reservation: null,
      feeFromBalance: false,
    });
  });

  it('2 coins and 32 coins, merged first into coin 0: coins in the bytes’ order', async () => {
    expect(token(await tokenSend({ coins: [COIN_A, COIN_B] })).coins.map((c) => c.objectId)).toEqual([COIN_A.objectId, COIN_B.objectId]);
    const many = coins(SUI_MAX_TOKEN_COINS);
    expect(token(await tokenSend({ coins: many })).coins.map((c) => c.objectId)).toEqual(many.map((c) => c.objectId));
  });

  it('the raw data form is the bytes the recipe builds (one shape, one encoding)', async () => {
    expect(serialize(tokenData() as never)).toEqual(await tokenSend());
    expect(serialize(tokenData({ coins: [COIN_A, COIN_B, COIN_C] }) as never)).toEqual(await tokenSend({ coins: [COIN_A, COIN_B, COIN_C] }));
  });

  it('an unlisted token is a token send too (the window names it as unlisted); a recipient at 0x10000 is an ordinary address', async () => {
    expect(token(await tokenSend({ coinType: UNLISTED })).coinType).toBe(UNLISTED);
    expect(token(await tokenSend({ to: addr(0x10000) })).to).toBe(addr(0x10000));
  });

  it('the entry: a plain SUI send is still phase 1’s (send "sui"), a token send is "token"', async () => {
    expect(reason(await PLAIN())).toBe('ok:sui');
    expect(reason(await tokenSend())).toBe('ok:token');
  });
});

describe('the gas: phase 1’s forms, and the empty payment (the fee from the SUI address balance)', () => {
  it('an empty payment with ValidDuring or Validity naming testnet’s chain is signed: feeFromBalance, no gas coin', async () => {
    const t = token(await tokenSend({ payment: [], expiration: VALID_DURING() }));
    expect(t.feeFromBalance).toBe(true);
    expect(t.gasCoins).toEqual([]);
    const validity = edited((d) => {
      d.V1.gasData.payment = [];
      d.V1.expiration = { Validity: { minEpoch: '10', maxEpoch: '11', minTimestamp: null, maxTimestamp: null, chain: SUI_TESTNET_CHAIN_IDENTIFIER, nonce: 1, allowedProposers: null } };
    });
    expect(token(validity).feeFromBalance).toBe(true);
  });

  it('an empty payment naming mainnet’s chain is another network; with no chain (None, Epoch) there is nothing to pay from', async () => {
    expect(reason(await tokenSend({ payment: [], expiration: VALID_DURING(SUI_MAINNET_CHAIN_IDENTIFIER) }))).toBe('sui_other_network');
    expect(reason(await tokenSend({ payment: [], expiration: { None: true } }))).toBe('sui_no_gas_payment');
    expect(reason(await tokenSend({ payment: [], expiration: { Epoch: 12 } }))).toBe('sui_no_gas_payment');
  });

  it('an empty payment must be bounded in time: both epochs, in order, at most one apart (this epoch and the next)', async () => {
    expect(SUI_EMPTY_PAYMENT_MAX_EPOCHS).toBe(1n);
    for (const [min, max] of [['10', '10'], ['10', '11'], ['0', '1']] as const) expect(reason(await tokenSend({ payment: [], expiration: validDuring(min, max) })), `${min}..${max}`).toBe('ok:token');
    for (const [min, max] of [[null, null], ['10', null], [null, '11'], ['11', '10'], ['10', '12'], ['0', '18446744073709551615']] as const) {
      const b = await tokenSend({ payment: [], expiration: validDuring(min, max) });
      expect(reason(b), `${min}..${max}`).toBe('sui_no_gas_payment');
      expect(() => signSuiTransfer(USER_SEED, b, 'testnet'), `${min}..${max}`).toThrow(SUI_REFUSALS.sui_no_gas_payment);
    }
    // Validity's bounds, the same rule.
    const open = edited((d) => {
      d.V1.gasData.payment = [];
      d.V1.expiration = { Validity: { minEpoch: '10', maxEpoch: null, minTimestamp: null, maxTimestamp: null, chain: SUI_TESTNET_CHAIN_IDENTIFIER, nonce: 1, allowedProposers: null } };
    });
    expect(reason(open)).toBe('sui_no_gas_payment');
    // With a gas coin the window isn't needed: an open ValidDuring stays as phase 1 had it.
    expect(reason(await tokenSend({ expiration: validDuring(null, null) }))).toBe('ok:token');
  });

  it('a plain SUI send with an empty payment is still refused, even naming testnet (no library builds one)', () => {
    const plain = serializePlain({ V1: { ...plainData().V1, gasData: { ...plainData().V1.gasData, payment: [] }, expiration: VALID_DURING() } } as never);
    expect(reason(plain)).toBe('sui_no_gas_payment');
  });

  it('phase 1’s forms unchanged for a token send: coins, coins with the user’s testnet SUI balance, a mainnet reservation refused', async () => {
    expect(token(await tokenSend({ payment: [GAS_COIN, GAS_COIN_2] })).gasCoins).toHaveLength(2);
    const mine = createCoinReservationRef(9_000_000n, USER_ADDRESS, SUI_TESTNET_CHAIN_IDENTIFIER, 10);
    const t = token(await tokenSend({ payment: [mine, GAS_COIN] }));
    expect(t.reservation).toEqual({ amount: 9_000_000n, epoch: 10 });
    expect(t.gasCoins.map((c) => c.objectId)).toEqual([GAS_COIN.objectId]);
    expect(reason(await tokenSend({ payment: [createCoinReservationRef(9n, USER_ADDRESS, SUI_MAINNET_CHAIN_IDENTIFIER, 10)] }))).toBe('sui_other_network');
    expect(reason(await tokenSend({ payment: [createCoinReservationRef(9n, OTHER_ADDRESS, SUI_TESTNET_CHAIN_IDENTIFIER, 10)] }))).toBe('sui_other_inputs');
    expect(reason(await tokenSend({ payment: [createCoinReservationRef(0n, USER_ADDRESS, SUI_TESTNET_CHAIN_IDENTIFIER, 10)] }))).toBe('sui_no_gas_payment');
    expect(reason(await tokenSend({ payment: coins(33).map((c) => ({ ...c, objectId: addr(0x900000 + Number(c.version)) })) }))).toBe('sui_too_many_gas_coins');
  });
});

describe('the refusals of table 1.5, each with its own reason', () => {
  it('sui_token_no_type: every shape @mysten/sui builds by default for coins (plan 1.1 rows 1 and 2), and by hand', async () => {
    // Row 1: the coins hold more than the amount: MergeCoins, SplitCoins, TransferObjects.
    expect(reason(await librarySend({ coins: [{ ...COIN_A, balance: 30_000_000n }, { ...COIN_B, balance: 5n }] }))).toBe('sui_token_no_type');
    // Row 2: they hold exactly the amount: the same with 0x2::coin::destroy_zero<T> (T in the bytes, by accident).
    expect(reason(await librarySend({ coins: [{ ...COIN_A, balance: 25_000_000n }] }))).toBe('sui_token_no_type');
    // Row 1 with the fee from the SUI address balance (empty payment, ValidDuring testnet).
    expect(reason(await librarySend({ coins: [{ ...COIN_A, balance: 30_000_000n }], suiAddressBalance: 10_000_000_000n }))).toBe('sui_token_no_type');
    // By hand: one coin split and transferred.
    const split = edited((d) => {
      const pt = ptbOf(d);
      pt.commands = [{ SplitCoins: { coin: { Input: 0 }, amounts: [{ Input: 1 }] } }, { TransferObjects: { objects: [{ NestedResult: [0, 0] }], address: { Input: 2 } } }];
    });
    expect(reason(split)).toBe('sui_token_no_type');
    expect(SUI_TOKEN_REFUSALS.sui_token_no_type).toBe('This token send doesn’t name its token');
  });

  it('sui_token_no_amount: a whole coin moved (TransferObjects of a coin, pay::join_vec_and_transfer)', () => {
    const whole = edited((d) => {
      const pt = ptbOf(d);
      pt.inputs = [pt.inputs[0], pt.inputs[2]];
      pt.commands = [{ TransferObjects: { objects: [{ Input: 0 }], address: { Input: 1 } } }];
    });
    expect(reason(whole)).toBe('sui_token_no_amount');
    const joinVec = edited((d) => {
      const pt = ptbOf(d);
      pt.inputs = [pt.inputs[0], pt.inputs[2]];
      pt.commands = [
        { MakeMoveVec: { type: null, elements: [{ Input: 0 }] } },
        { MoveCall: { package: FRAMEWORK, module: 'pay', function: 'join_vec_and_transfer', typeArguments: [TESTNET_USDC], arguments: [{ Result: 0 }, { Input: 1 }] } },
      ];
    });
    expect(reason(joinVec)).toBe('sui_token_no_amount');
  });

  it('sui_token_address_balance: plan 1.1 rows 3 and 4 as the library builds them, and any FundsWithdrawal input', async () => {
    expect(reason(await librarySend({ coins: [], addressBalance: 40_000_000n }))).toBe('sui_token_address_balance');
    // Row 4: coins and the address balance together (checked before the shape: the one fault rebuilding can't fix).
    expect(reason(await librarySend({ coins: [{ ...COIN_A, balance: 10_000_000n }], addressBalance: 20_000_000n }))).toBe('sui_token_address_balance');
    const beside = edited((d) => {
      ptbOf(d).inputs.push({ FundsWithdrawal: { reservation: { MaxAmountU64: '1' }, typeArg: { Balance: TESTNET_USDC }, withdrawFrom: { Sender: true } } });
    });
    expect(reason(beside)).toBe('sui_token_address_balance');
  });

  it('sui_token_is_sui: split_and_transfer<0x2::sui::SUI> (a plain SUI send exists)', async () => {
    expect(reason(await tokenSend({ coinType: '0x2::sui::SUI' }))).toBe('sui_token_is_sui');
    expect(reason(await tokenSend({ coinType: SUI_COIN_TYPE, coins: [COIN_A, COIN_B] }))).toBe('sui_token_is_sui');
    // Not SUI: another package's `sui::SUI`, and SUI inside another type (refused as not the shape).
    expect(reason(await tokenSend({ coinType: `${UNLISTED.slice(0, 66)}::sui::SUI` }))).toBe('ok:token');
    expect(reason(await tokenSend({ coinType: '0x2::coin::Coin<0x2::sui::SUI>' }))).toBe('sui_not_a_token_send');
  });

  describe('sui_not_a_token_send: a split_and_transfer call that breaks rule 2, 3 or 4', () => {
    const cases: [string, () => Uint8Array][] = [
      ['an unused input', () => edited((d) => void ptbOf(d).inputs.push({ Pure: { bytes: new Uint8Array([1]) } }))],
      ['an unused coin (2 coins, no merge)', () => edited((d) => void (ptbOf(d).commands = [ptbOf(d).commands[1]!]), { coins: [COIN_A, COIN_B] })],
      ['the merge second', () => edited((d) => void ptbOf(d).commands.reverse(), { coins: [COIN_A, COIN_B] })],
      ['the merge into another coin', () => edited((d) => void ((ptbOf(d).commands[0]!.MergeCoins as Record<string, unknown>).destination = { Input: 1 }), { coins: [COIN_A, COIN_B] })],
      ['the merge with no sources', () => edited((d) => void (ptbOf(d).commands = [{ MergeCoins: { destination: { Input: 0 }, sources: [] } }, ptbOf(d).commands[0]!]))],
      ['two merges', () => edited((d) => void ptbOf(d).commands.unshift({ MergeCoins: { destination: { Input: 0 }, sources: [{ Input: 2 }] } }), { coins: [COIN_A, COIN_B, COIN_C] })],
      ['the gas coin merged in', () => edited((d) => void ((ptbOf(d).commands[0]!.MergeCoins as Record<string, unknown>).sources = [{ GasCoin: true }]), { coins: [COIN_A, COIN_B] })],
      ['the gas coin as the coin', () => edited((d) => void ((ptbOf(d).commands[0]!.MoveCall as { arguments: unknown[] }).arguments[0] = { GasCoin: true }))],
      ['a result as the amount', () => edited((d) => void ((ptbOf(d).commands[0]!.MoveCall as { arguments: unknown[] }).arguments[1] = { Result: 0 }))],
      ['a fourth argument', () => edited((d) => void (ptbOf(d).commands[0]!.MoveCall as { arguments: unknown[] }).arguments.push({ Input: 1 }))],
      ['the amount and recipient swapped (a 32-byte amount)', () => edited((d) => void ((ptbOf(d).commands[0]!.MoveCall as { arguments: unknown[] }).arguments = [{ Input: 0 }, { Input: 2 }, { Input: 1 }]))],
      ['no type argument', () => edited((d) => void ((ptbOf(d).commands[0]!.MoveCall as Record<string, unknown>).typeArguments = []))],
      ['two type arguments', () => edited((d) => void ((ptbOf(d).commands[0]!.MoveCall as Record<string, unknown>).typeArguments = [TESTNET_USDC, UNLISTED]))],
      ['a generic T', () => edited((d) => void ((ptbOf(d).commands[0]!.MoveCall as Record<string, unknown>).typeArguments = [`${UNLISTED.slice(0, 66)}::m::Wrap<u8>`]))],
      ['a nested T', () => edited((d) => void ((ptbOf(d).commands[0]!.MoveCall as Record<string, unknown>).typeArguments = [`0x2::coin::Coin<${TESTNET_USDC}>`]))],
      ['a vector T', () => edited((d) => void ((ptbOf(d).commands[0]!.MoveCall as Record<string, unknown>).typeArguments = ['vector<u8>']))],
      ['a primitive T', () => edited((d) => void ((ptbOf(d).commands[0]!.MoveCall as Record<string, unknown>).typeArguments = ['u64']))],
      ['a second call to it', () => edited((d) => void ptbOf(d).commands.push(ptbOf(d).commands[0]!))],
      ['another Move call beside it', () => edited((d) => void ptbOf(d).commands.unshift({ MoveCall: { package: FRAMEWORK, module: 'clock', function: 'timestamp_ms', typeArguments: [], arguments: [] } }))],
      ['a coin twice', () => edited((d) => void (ptbOf(d).inputs[1] = { Object: { ImmOrOwnedObject: COIN_A } }), { coins: [COIN_A, COIN_B] })],
      ['a coin that is also a gas coin', () => serialize(tokenData({ coins: [GAS_COIN] }) as never)],
      ['a shared object as the coin', () => edited((d) => void (ptbOf(d).inputs[0] = { Object: { SharedObject: { objectId: COIN_A.objectId, initialSharedVersion: '1', mutable: true } } }))],
      ['a receiving object as the coin', () => edited((d) => void (ptbOf(d).inputs[0] = { Object: { Receiving: COIN_A } }))],
      ['a pure value as the coin', () => edited((d) => void (ptbOf(d).inputs[0] = { Pure: { bytes: new Uint8Array(32).fill(1) } }))],
      ['a 4-byte amount', () => edited((d) => void (ptbOf(d).inputs[1] = { Pure: { bytes: new Uint8Array([1, 0, 0, 0]) } }))],
      ['a 20-byte recipient', () => edited((d) => void (ptbOf(d).inputs[2] = { Pure: { bytes: new Uint8Array(20).fill(5) } }))],
      ['an object as the recipient', () => edited((d) => void (ptbOf(d).inputs[2] = { Object: { ImmOrOwnedObject: COIN_B } }))],
      ['an input index past the end', () => edited((d) => void ((ptbOf(d).commands[0]!.MoveCall as { arguments: unknown[] }).arguments[2] = { Input: 9 }))],
    ];
    it.each(cases)('%s', (_, bytes) => {
      expect(reason(bytes())).toBe('sui_not_a_token_send');
    });
    it('in the approved words', () => expect(SUI_TOKEN_REFUSALS.sui_not_a_token_send).toBe('Journear signs only a plain SUI or token send on Sui for now'));
  });

  it('sui_token_too_many_coins: 33 coins (32 is the most)', async () => {
    expect(reason(await tokenSend({ coins: coins(33) }))).toBe('sui_token_too_many_coins');
    expect(reason(await tokenSend({ coins: coins(32) }))).toBe('ok:token');
  });

  it('sui_token_bad_recipient: a coin, a merged coin, a gas coin, T’s package, and anything below 0x10000', async () => {
    const pkg = TESTNET_USDC.slice(0, 66);
    for (const to of [COIN_A.objectId, COIN_B.objectId, GAS_COIN.objectId, pkg, addr(0x6), addr(0), addr(2), addr(0xacc), addr(0xffff)]) {
      expect(reason(await tokenSend({ to, coins: [COIN_A, COIN_B] })), to).toBe('sui_token_bad_recipient');
    }
    const mine = createCoinReservationRef(9n, USER_ADDRESS, SUI_TESTNET_CHAIN_IDENTIFIER, 10);
    expect(reason(await tokenSend({ to: mine.objectId, payment: [mine, GAS_COIN] }))).toBe('sui_token_bad_recipient');
    expect(SUI_TOKEN_REFUSALS.sui_token_bad_recipient).toBe('This recipient isn’t a wallet address');
  });

  it('sui_token_send_to_self and sui_token_zero_amount', async () => {
    expect(reason(await tokenSend({ to: USER_ADDRESS }))).toBe('sui_token_send_to_self');
    expect(reason(await tokenSend({ amount: 0n }))).toBe('sui_token_zero_amount');
    expect(token(await tokenSend({ amount: 1n })).amount).toBe(1n);
    expect(token(await tokenSend({ amount: 2n ** 64n - 1n })).amount).toBe(2n ** 64n - 1n);
  });

  it('existing, unchanged: another Move call (package, module or function), another sender, a sponsor', async () => {
    for (const [pkg, module, fn] of [['0x3', 'pay', 'split_and_transfer'], ['0x2', 'coin', 'split_and_transfer'], ['0x2', 'pay', 'split'], [UNLISTED.slice(0, 66), 'pay', 'split_and_transfer']] as const) {
      const other = edited((d) => {
        const call = ptbOf(d).commands[0]!.MoveCall as Record<string, unknown>;
        Object.assign(call, { package: pkg, module, function: fn });
      });
      expect(reason(other), `${pkg}::${module}::${fn}`).toBe('sui_move_call');
    }
    expect(reason(await tokenSend({ sender: OTHER_ADDRESS, gasOwner: OTHER_ADDRESS }))).toBe('sui_other_sender');
    expect(reason(await tokenSend({ gasOwner: OTHER_ADDRESS }))).toBe('sui_sponsored');
  });

  it('the order: phase 1’s sender, sponsor and network reasons first, then the token reasons', async () => {
    expect(reason(await tokenSend({ sender: OTHER_ADDRESS, gasOwner: OTHER_ADDRESS, coinType: '0x2::sui::SUI', amount: 0n }))).toBe('sui_other_sender');
    expect(reason(await tokenSend({ gasOwner: OTHER_ADDRESS, to: USER_ADDRESS }))).toBe('sui_sponsored');
    expect(reason(await tokenSend({ expiration: VALID_DURING(SUI_MAINNET_CHAIN_IDENTIFIER), coins: coins(33) }))).toBe('sui_other_network');
    expect(reason(await tokenSend({ coinType: '0x2::sui::SUI', coins: coins(33) }))).toBe('sui_token_is_sui');
    expect(reason(await tokenSend({ coins: coins(33), to: USER_ADDRESS }))).toBe('sui_token_too_many_coins');
    expect(reason(await tokenSend({ to: COIN_A.objectId, amount: 0n }))).toBe('sui_token_bad_recipient');
    expect(reason(await tokenSend({ to: USER_ADDRESS, amount: 0n }))).toBe('sui_token_send_to_self');
  });

  it('the entry routes what isn’t a token send to the reasons phase 1 gave it', async () => {
    const pt = plainData().V1.kind.ProgrammableTransaction;
    const withPt = (inputs: unknown[], commands: unknown[]) => serializePlain({ V1: { ...plainData().V1, kind: { ProgrammableTransaction: { inputs, commands } } } } as never);
    expect(reason(withPt([pt.inputs[0], { Object: { ImmOrOwnedObject: GAS_COIN_2 } }], pt.commands as never))).toBe('sui_other_inputs');
    expect(reason(withPt([...pt.inputs, { Object: { ImmOrOwnedObject: GAS_COIN_2 } }], pt.commands as never))).toBe('sui_other_inputs');
    expect(reason(withPt([{ Object: { ImmOrOwnedObject: COIN_A } }], [{ MergeCoins: { destination: { GasCoin: true }, sources: [{ Input: 0 }] } }]))).toBe('sui_other_inputs');
    expect(reason(withPt([], [{ MoveCall: { package: FRAMEWORK, module: 'coin', function: 'destroy_zero', typeArguments: [TESTNET_USDC], arguments: [] } }]))).toBe('sui_not_a_send');
    expect(reason(withPt([], [{ MoveCall: { package: FRAMEWORK, module: 'coin', function: 'zero', typeArguments: [TESTNET_USDC], arguments: [] } }]))).toBe('sui_move_call');
  });

  it('every reason has its words, one line, no value in it; phase 1’s three reworded for two shapes', () => {
    // The two Sodax deposit lines are the Tech Lead's approved sentences, full stops included.
    const sodax = new Set(['sui_sodax_changed', 'sui_reload']);
    for (const [r, words] of Object.entries(SUI_TRANSACTION_REFUSALS)) {
      expect(words, r).toMatch(sodax.has(r) ? /^[A-Z][^\n]+\.$/u : /^[A-Z][^\n]+[^.]$/u);
      expect(words, r).not.toMatch(/0x|\d{3}/u);
    }
    expect(SUI_TRANSACTION_REFUSALS.sui_sodax_changed).toBe('Sodax changed this program since Journear checked it.');
    expect(SUI_TRANSACTION_REFUSALS.sui_reload).toBe('Reload this page and try again.');
    expect(SUI_REFUSALS.sui_move_call).toBe('Journear signs only a plain SUI or token send on Sui for now: this calls another Move function');
    expect(SUI_REFUSALS.sui_not_a_send).toBe('Journear signs only a plain SUI or token send on Sui for now');
    expect(SUI_REFUSALS.sui_other_inputs).toBe('Journear signs only a plain SUI or token send on Sui for now: this uses other objects or inputs');
    expect(SUI_TOKEN_REFUSALS).toEqual({
      sui_token_no_type: 'This token send doesn’t name its token',
      sui_token_no_amount: 'This token send doesn’t state its amount',
      sui_token_address_balance: 'Journear doesn’t send tokens from an address balance yet',
      sui_token_is_sui: 'Journear sends SUI only as a plain SUI send',
      sui_not_a_token_send: 'Journear signs only a plain SUI or token send on Sui for now',
      sui_token_too_many_coins: 'Journear signs only Sui token sends that use at most 32 coins',
      sui_token_bad_recipient: 'This recipient isn’t a wallet address',
      sui_token_send_to_self: 'This Sui transaction sends tokens to your own address',
      sui_token_zero_amount: 'This Sui transaction sends no tokens',
      sui_token_check_off: 'Token sends aren’t on in this Journear Passport environment',
    });
  });

  it('suiTokenSend on a plain SUI send says what it is (a coin split from the gas coin isn’t a token send)', async () => {
    const r = suiTokenSend(decode(await PLAIN()), USER_ADDRESS, 'testnet');
    expect(r.ok ? 'ok' : r.reason).toBe('sui_not_a_send');
  });
});

describe('a token coin in the coin reservation form (the address balance as an object ref)', () => {
  it('is sui_token_address_balance, whichever coin it is and however it is marked, in the rule and the signer', async () => {
    const reserved = { objectId: COIN_B.objectId, version: '0', digest: RESERVED_DIGEST };
    const real = createCoinReservationRef(9_000_000n, USER_ADDRESS, SUI_TESTNET_CHAIN_IDENTIFIER, 10);
    for (const cs of [[reserved], [COIN_A, reserved], [reserved, COIN_A], [real], [COIN_A, real]]) {
      const b = await tokenSend({ coins: cs });
      expect(reason(b)).toBe('sui_token_address_balance');
      expect(() => signSuiTransfer(USER_SEED, b, 'testnet')).toThrow(SUI_TOKEN_REFUSALS.sui_token_address_balance);
    }
    // Before the shape: with the call doubled (otherwise sui_not_a_token_send), the reservation is still the reason.
    const doubled = edited((d) => {
      const p = ptbOf(d);
      p.inputs[0] = { Object: { ImmOrOwnedObject: reserved } };
      p.commands.push(p.commands[p.commands.length - 1]!);
    });
    expect(reason(doubled)).toBe('sui_token_address_balance');
    // A digest one byte off the marker is an ordinary coin.
    const near = base58.decode(RESERVED_DIGEST);
    near[31] = 0xab;
    expect(reason(await tokenSend({ coins: [{ ...reserved, digest: base58.encode(near) }] }))).toBe('ok:token');
  });
});

describe('the signer: signs only what the rule accepts, from the key’s own address', () => {
  it('a token send verifies with @mysten/sui as the user’s transaction signature', async () => {
    const b = await tokenSend({ coins: [COIN_A, COIN_B] });
    const signed = signSuiTransfer(USER_SEED, b, 'testnet');
    expect(base64Decode(signed.bytes)).toEqual(b);
    const pk = await verifyTransactionSignature(b, signed.signature, { offline: true, address: USER_ADDRESS });
    expect(pk.toSuiAddress()).toBe(USER_ADDRESS);
  });

  it('a pinned signature (Ed25519 is deterministic: a change to what is signed shows here)', async () => {
    const signed = signSuiTransfer(USER_SEED, serialize(tokenData({ coins: [COIN_A, COIN_B] }) as never), 'testnet');
    expect(signed.digest).toBe(PINNED.digest);
    expect(signed.signature).toBe(PINNED.signature);
    await expect(verifyTransactionSignature(serialize(tokenData({ coins: [COIN_A, COIN_B] }) as never), PINNED.signature, { offline: true, address: USER_ADDRESS })).resolves.toBeDefined();
  });

  it('refuses every refused shape, and a token send from another address, in the rule’s words', async () => {
    expect(() => signSuiTransfer(USER_SEED, Uint8Array.from(serialize(tokenData({ amount: 0n }) as never)), 'testnet')).toThrow(SUI_TOKEN_REFUSALS.sui_token_zero_amount);
    expect(() => signSuiTransfer(USER_SEED, Uint8Array.from(awaitedLibrary), 'testnet')).toThrow(SUI_TOKEN_REFUSALS.sui_token_no_type);
    const other = await tokenSend({ sender: OTHER_ADDRESS, gasOwner: OTHER_ADDRESS });
    expect(() => signSuiTransfer(USER_SEED, other, 'testnet')).toThrow(SUI_REFUSALS.sui_other_sender);
    // The key's own address is the sender, so a token send naming the user as the recipient is to itself.
    expect(() => signSuiTransfer(USER_SEED, serialize(tokenData({ to: USER_ADDRESS }) as never), 'testnet')).toThrow(SUI_TOKEN_REFUSALS.sui_token_send_to_self);
  });

  it('separation: a token send’s signature is never a personal-message signature, nor the reverse', async () => {
    const b = await tokenSend();
    const asTx = signSuiTransfer(USER_SEED, b, 'testnet').signature;
    const pk = ed25519.getPublicKey(USER_SEED);
    const asMessage = base64Encode(Uint8Array.from([0, ...ed25519.sign(suiPersonalMessageSigningDigest(b), USER_SEED), ...pk]));
    await expect(verifyPersonalMessageSignature(b, asTx, { offline: true, address: USER_ADDRESS })).rejects.toThrow();
    await expect(verifyTransactionSignature(b, asMessage, { offline: true, address: USER_ADDRESS })).rejects.toThrow();
    expect(toHex(suiPersonalMessageSigningDigest(b))).not.toBe(toHex(suiTransactionSigningDigest(b)));
    // The message signer refuses a token send's bytes (not text).
    expect(() => signSuiPersonalMessage(USER_SEED, b)).toThrow();
  });
});

/** USER_SEED (the first public Sui derivation vector's key) over the two-coin recipe; checked to verify above. */
const PINNED = {
  digest: '99d7Qt3zDQY78e35nzuZDTU9MAixPNM1DucBo7vSVKNk',
  signature: 'ABHW+sRGXFIaHzaXWgK+d1iZkPgcsXhjR21SwgxBs+MNO/tIv4RubPEj8UxUPQ/K4EZVRV4pKpcCrPxJ97i7agH1lH+FhcUD3FtmHswfNVbN0AaoT5ZiJpakQtKIroCxrw==',
};
const awaitedLibrary = await librarySend({ coins: [{ ...COIN_A, balance: 30_000_000n }] });

/**
 * Probed 2026-12-16, read-only, on Mysten's public testnet GraphQL (`graphql.testnet.sui.io`): the chain identifier
 * (testnet's) and `coinMetadata` of Circle's testnet USDC; and `0x2::pay::split_and_transfer`'s signature (package
 * version 61). Recordings, for the list's cross-check and the shape's pin: never read at run time.
 */
const RECORDED = {
  chain: '69WiPg3DAQiwdxfncX6wYQ2siKwAe6L9BZthQea3JNMD',
  usdcMetadata: { decimals: 6, symbol: 'USDC', name: 'USDC' },
  splitAndTransfer: {
    visibility: 'PUBLIC',
    isEntry: true,
    typeParameters: [{ constraints: [] }],
    parameters: ['&mut 0x0000000000000000000000000000000000000000000000000000000000000002::coin::Coin<$0>', 'u64', 'address', '&mut 0x0000000000000000000000000000000000000000000000000000000000000002::tx_context::TxContext'],
  },
};

/** Circle's USDC on Sui mainnet (its USDC page, row "Sui", 2026-12-17). */
const MAINNET_USDC = '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC';

describe('the reviewed list: Sui testnet USDC (Circle’s page), and its copies', () => {
  it('the one testnet entry: Circle’s type, 6 decimals from Circle’s decimals page, read on the day; mainnet Circle’s mainnet USDC only (piece M5b)', () => {
    expect(Object.keys(KNOWN_TOKENS.sui.testnet)).toEqual([TESTNET_USDC]);
    // Mainnet: Circle's USDC page, row "Sui", read 2026-12-17 for the Sodax Sui reader's hub asset table.
    expect(Object.keys(KNOWN_TOKENS.sui.mainnet)).toEqual([MAINNET_USDC]);
    expect(KNOWN_TOKENS.sui.mainnet[MAINNET_USDC]).toMatchObject({ symbol: 'USDC', decimals: 6, kind: 'token', read: '2026-12-17' });
    expect(KNOWN_TOKENS.sui.mainnet[MAINNET_USDC]?.sources).toEqual(['https://developers.circle.com/stablecoins/usdc-contract-addresses', 'https://developers.circle.com/gateway/concepts/non-usdc-assets']);
    // The mainnet demo's USDC (M3c) is the same type.
    expect(MAINNET_USDC_TYPE).toBe(MAINNET_USDC);
    const e = KNOWN_TOKENS.sui.testnet[TESTNET_USDC]!;
    expect(e).toMatchObject({ symbol: 'USDC', decimals: 6, kind: 'token', read: '2026-12-16' });
    expect(e.sources).toEqual(['https://developers.circle.com/stablecoins/usdc-contract-addresses', 'https://developers.circle.com/gateway/concepts/non-usdc-assets']);
    for (const id of Object.keys(KNOWN_TOKENS.sui.testnet)) expect(id).toMatch(/^0x[0-9a-f]{64}::[A-Za-z][A-Za-z0-9_]*::[A-Za-z][A-Za-z0-9_]*$/u);
  });

  it('every entry on either network: a canonical whole type (as the decoder prints it), not SUI, one symbol each', () => {
    for (const table of Object.values(KNOWN_TOKENS.sui)) {
      const ids = Object.keys(table);
      for (const id of ids) {
        expect(id).toMatch(/^0x[0-9a-f]{64}::[A-Za-z][A-Za-z0-9_]*::[A-Za-z][A-Za-z0-9_]*$/u);
        expect(id).not.toBe(SUI_COIN_TYPE);
      }
      const symbols = Object.values(table).map((e) => e.symbol.toUpperCase());
      expect(new Set(symbols).size).toBe(symbols.length);
    }
  });

  it('the decimals agree with the chain’s recorded CoinMetadata (a cross-check only), and the recording is testnet’s', () => {
    expect(RECORDED.chain).toBe(SUI_TESTNET_CHAIN_IDENTIFIER);
    expect(KNOWN_TOKENS.sui.testnet[TESTNET_USDC]).toMatchObject({ decimals: RECORDED.usdcMetadata.decimals, symbol: RECORDED.usdcMetadata.symbol });
  });

  it('the shape’s function as the chain has it: split_and_transfer<T>(&mut Coin<T>, u64, address, &mut TxContext), entry', () => {
    expect(RECORDED.splitAndTransfer.parameters.slice(0, 3)).toEqual([`&mut ${FRAMEWORK}::coin::Coin<$0>`, 'u64', 'address']);
    expect(RECORDED.splitAndTransfer.typeParameters).toHaveLength(1);
    expect(RECORDED.splitAndTransfer.isEntry).toBe(true);
  });

  it('matched exactly: testnet never answers for mainnet; one character, a short address or another case is not the entry', () => {
    expect(knownToken({ kind: 'sui', network: 'testnet' }, TESTNET_USDC)?.symbol).toBe('USDC');
    expect(knownToken({ kind: 'sui', network: 'mainnet' }, TESTNET_USDC)).toBeNull();
    expect(knownToken({ kind: 'sui', network: 'testnet' }, TESTNET_USDC.replace('::usdc::USDC', '::usdc::USDc'))).toBeNull();
    expect(knownToken({ kind: 'sui', network: 'testnet' }, TESTNET_USDC.toUpperCase())).toBeNull();
    expect(knownToken({ kind: 'sui', network: 'testnet' }, `${TESTNET_USDC.slice(0, 65)}0${TESTNET_USDC.slice(66)}`)).toBeNull();
    expect(knownToken({ kind: 'sui', network: 'testnet' }, '0xa1ec7fc00a6f40db9693ad1415d0c193ad3906494428cf252621037bd7117e29::usdc::USDC ')).toBeNull();
    // Circle's mainnet type (same page, listed in piece M5b; the mainnet demo's since M3c) answers for mainnet only.
    expect(knownToken({ kind: 'sui', network: 'mainnet' }, MAINNET_USDC)?.symbol).toBe('USDC');
    expect(knownToken({ kind: 'sui', network: 'testnet' }, MAINNET_USDC)).toBeNull();
  });

  it('a copy: an unlisted type whose name has USDC’s shape (usdc::USDC, USDC1, USDc from another package); not for another name', () => {
    const on = { kind: 'sui', network: 'testnet' } as const;
    for (const t of [COPY_USDC, `${COPY_USDC.slice(0, 66)}::usdc::USDC1`, `${COPY_USDC.slice(0, 66)}::usdc::USDc`, `${COPY_USDC.slice(0, 66)}::coin::U5DC`]) {
      expect(imitatedSymbolOn(on, t.split('::')[2]!), t).toBe('USDC');
    }
    expect(imitatedSymbolOn(on, 'POINTS')).toBeNull();
    expect(imitatedSymbolOn(on, 'USDCX')).toBeNull();
    // On mainnet a copy of USDC's name is one now that Circle's mainnet USDC is listed (M5b; the demo's since M3c).
    expect(imitatedSymbolOn({ kind: 'sui', network: 'mainnet' }, 'USDC')).toBe('USDC');
    expect(imitatedSymbolOn({ kind: 'sui', network: 'mainnet' }, 'USDC1')).toBe('USDC');
    expect(codeShape('USDc')).toBe(codeShape('USDC'));
  });
});
