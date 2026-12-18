// Sui phase 3c: the token-send builder behind hana.sui.tokenSend (sui/token-build.ts). Its bytes equal @mysten/sui
// 3.1.2's `Transaction` for the same inputs, byte for byte, with gas coins and with the fee from the SUI address
// balance (no gas coin); the library parses them back as the same send; phase 3a's rule (suiTransaction) accepts them
// as exactly that send; what the rule refuses comes back as the rule's reason and words; the four argument errors are
// the approved ones, verbatim. And the partner guide's recipe, built by the library's own resolver from an offline
// fake client, passes the rule and is the builder's bytes.
import { bcs } from '@mysten/sui/bcs';
import { Transaction } from '@mysten/sui/transactions';
import { base58 } from '@scure/base';
import { describe, expect, it } from 'vitest';
import {
  SUI_MAX_U64,
  SUI_TESTNET_CHAIN_IDENTIFIER,
  SUI_TOKEN_SEND_ERRORS,
  SUI_TRANSACTION_REFUSALS,
  type SuiObjectRef,
  type SuiTokenSendInput,
  type SuiTransactionRefusalReason,
  buildSuiTokenSend,
  decodeSuiTransactionData,
  encodeSuiTokenSend,
  suiCoinReservationId,
  suiTransaction,
} from '../src/sui/index.ts';
import { BUDGET, GAS_COIN, GAS_COIN_2, PRICE, RECIPIENT, USER_ADDRESS } from './sui-fixtures.ts';
import { COIN_A, COIN_B, COIN_C, TESTNET_USDC, UNLISTED, coins } from './sui-token-fixtures.ts';

const { createCoinReservationRef } = (await import(new URL('../node_modules/@mysten/sui/dist/utils/coin-reservation.mjs', import.meta.url).href)) as {
  createCoinReservationRef: (reserved: bigint, owner: string, chainIdentifier: string, epoch: string | number) => { objectId: string; version: string; digest: string };
};

type Ref = { objectId: string; version: string; digest: string };
const ref = (r: Ref): SuiObjectRef => ({ objectId: r.objectId, version: BigInt(r.version), digest: r.digest });
const FRAMEWORK = `0x${'0'.repeat(63)}2`;

const input = (o: Partial<SuiTokenSendInput> = {}): SuiTokenSendInput => ({
  from: USER_ADDRESS,
  coinType: TESTNET_USDC,
  to: RECIPIENT,
  amount: 25_000_000n,
  coins: [ref(COIN_A)],
  gasPrice: BigInt(PRICE),
  gasBudget: BigInt(BUDGET),
  gasPayment: [ref(GAS_COIN)],
  ...o,
});

/** What @mysten/sui builds for the same inputs: the plan's recipe with every gas field set (offline). */
function libraryWire(p: SuiTokenSendInput): Promise<Uint8Array> {
  const tx = new Transaction();
  tx.setSender(p.from);
  tx.setGasPrice(p.gasPrice);
  tx.setGasBudget(p.gasBudget);
  const asRef = (r: SuiObjectRef) => ({ objectId: r.objectId, version: String(r.version), digest: r.digest });
  tx.setGasPayment(p.gasPayment.map(asRef));
  if (p.gasPayment.length === 0) {
    const epoch = p.epoch as bigint;
    tx.setExpiration({ ValidDuring: { minEpoch: String(epoch), maxEpoch: String(epoch + 1n), minTimestamp: null, maxTimestamp: null, chain: SUI_TESTNET_CHAIN_IDENTIFIER, nonce: p.nonce as number } });
  }
  const [first, ...rest] = p.coins.map((c) => tx.objectRef(asRef(c)));
  if (rest.length > 0) tx.mergeCoins(first!, rest);
  tx.moveCall({ target: '0x2::pay::split_and_transfer', typeArguments: [p.coinType], arguments: [first!, tx.pure.u64(p.amount), tx.pure.address(p.to)] });
  return tx.build();
}

const BALANCE_PAYS: Partial<SuiTokenSendInput> = { gasPayment: [], epoch: 812n, nonce: 0x9a3c_51e7 };

const CASES: [string, Partial<SuiTokenSendInput>][] = [
  ['25 USDC from one coin, the fee from one SUI coin', {}],
  ['from 2 coins (merged first)', { coins: [ref(COIN_A), ref(COIN_B)] }],
  ['from 32 coins', { coins: coins(32).map(ref) }],
  ['the fee from the SUI address balance (no gas coin): ValidDuring this epoch and the next, testnet', BALANCE_PAYS],
  ['3 coins, the fee from the balance, epoch 0 and nonce 0', { coins: [ref(COIN_A), ref(COIN_B), ref(COIN_C)], gasPayment: [], epoch: 0n, nonce: 0 }],
  ['the largest epoch and nonce', { gasPayment: [], epoch: SUI_MAX_U64 - 1n, nonce: 0xffff_ffff }],
  ['the largest amount, price and budget, of an unlisted token', { coinType: UNLISTED, amount: SUI_MAX_U64, gasPrice: SUI_MAX_U64, gasBudget: SUI_MAX_U64 }],
  ['1 unit, two gas coins', { amount: 1n, gasPayment: [ref(GAS_COIN), ref(GAS_COIN_2)] }],
  ['a gas coin and the user’s testnet SUI balance reserved (as the library pays a fee from both)', { gasPayment: [ref(createCoinReservationRef(4_000_000n, USER_ADDRESS, SUI_TESTNET_CHAIN_IDENTIFIER, 812)), ref(GAS_COIN)] }],
  ['a token whose package is short (0x5::…), printed whole', { coinType: '0x5::points::POINTS' }],
  ['addresses and the type in capitals (the same address)', { to: `0x${RECIPIENT.slice(2).toUpperCase()}`, coinType: TESTNET_USDC.replace('0xa1ec7fc00a6f', '0xA1EC7FC00A6F') }],
  ['a coin of a version past 2^53', { coins: [{ ...ref(COIN_A), version: 2n ** 60n + 7n }] }],
  ['a module and a type name of 128 characters (Sui’s longest)', { coinType: `0x5::m${'o'.repeat(127)}::T${'y'.repeat(127)}` }],
];

describe('encodeSuiTokenSend: the bytes @mysten/sui builds', () => {
  it.each(CASES)('%s: byte for byte the library’s Transaction', async (_, o) => {
    expect(encodeSuiTokenSend(input(o))).toEqual(await libraryWire(input(o)));
  });

  it('equals it for 200 mixed inputs too (coins, amounts, recipients, gas, epochs and nonces)', async () => {
    let seed = 0x2545f491;
    const next = () => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return seed;
    };
    const hex32 = () => Array.from({ length: 32 }, () => (next() & 0xff).toString(16).padStart(2, '0')).join('');
    for (let i = 0; i < 200; i++) {
      const n = 1 + (next() % 32);
      const cs = Array.from({ length: n }, () => ({ objectId: `0x${hex32()}`, version: BigInt(next()) * BigInt(next()), digest: base58.encode(Uint8Array.from({ length: 32 }, () => next() & 0xff)) }));
      const balance = next() % 3 === 0;
      const gas = balance ? [] : Array.from({ length: 1 + (next() % 4) }, () => ({ objectId: `0x${hex32()}`, version: BigInt(next()), digest: base58.encode(Uint8Array.from({ length: 32 }, () => next() & 0xff)) }));
      const p = input({
        coins: cs,
        to: `0x${hex32()}`,
        coinType: `0x${hex32()}::m${next() % 100}::T${next() % 100}`,
        amount: 1n + BigInt(next()) * BigInt(next()),
        gasPrice: BigInt(next() % 5000),
        gasBudget: BigInt(next()),
        gasPayment: gas,
        ...(balance ? { epoch: BigInt(next() % 100_000), nonce: next() } : {}),
      });
      expect(encodeSuiTokenSend(p)).toEqual(await libraryWire(p));
    }
  });

  it('the library reads it back as the same send: the inputs, the merge, then split_and_transfer<T>, and the gas', () => {
    const p = input({ coins: [ref(COIN_A), ref(COIN_B)], ...BALANCE_PAYS });
    type V1 = { kind: { ProgrammableTransaction: { inputs: unknown[]; commands: unknown[] } }; sender: string; gasData: unknown; expiration: unknown };
    const v1 = (bcs.TransactionData.parse(encodeSuiTokenSend(p)) as unknown as { V1: V1 }).V1;
    expect(v1.sender).toBe(USER_ADDRESS);
    expect(v1.gasData).toEqual({ payment: [], owner: USER_ADDRESS, price: String(PRICE), budget: String(BUDGET) });
    expect(v1.expiration).toMatchObject({ ValidDuring: { minEpoch: '812', maxEpoch: '813', minTimestamp: null, maxTimestamp: null, chain: SUI_TESTNET_CHAIN_IDENTIFIER, nonce: 0x9a3c_51e7 } });
    const { inputs, commands } = v1.kind.ProgrammableTransaction;
    expect(inputs).toMatchObject([
      { Object: { ImmOrOwnedObject: COIN_A } },
      { Object: { ImmOrOwnedObject: COIN_B } },
      { Pure: { bytes: Buffer.from(bcs.u64().serialize(25_000_000n).toBytes()).toString('base64') } },
      { Pure: { bytes: Buffer.from(bcs.Address.serialize(RECIPIENT).toBytes()).toString('base64') } },
    ]);
    expect(commands).toMatchObject([
      { MergeCoins: { destination: { Input: 0 }, sources: [{ Input: 1 }] } },
      { MoveCall: { package: FRAMEWORK, module: 'pay', function: 'split_and_transfer', typeArguments: [TESTNET_USDC], arguments: [{ Input: 0 }, { Input: 2 }, { Input: 3 }] } },
    ]);
  });

  it('a nonce left out is random (a u32, as the library’s): two builds differ only there, and only with no gas coin', () => {
    const a = encodeSuiTokenSend(input({ gasPayment: [], epoch: 812n }));
    const b = encodeSuiTokenSend(input({ gasPayment: [], epoch: 812n }));
    expect(a.length).toBe(b.length);
    expect(a.subarray(0, -4)).toEqual(b.subarray(0, -4));
    expect(a.subarray(-4)).not.toEqual(b.subarray(-4));
    expect(encodeSuiTokenSend(input())).toEqual(encodeSuiTokenSend(input()));
    // With gas coins the expiration is None: an epoch given is not used.
    expect(encodeSuiTokenSend(input({ epoch: 812n, nonce: 1 }))).toEqual(encodeSuiTokenSend(input()));
  });

  it('is unsigned TransactionData well under Sui’s size limit, even at 32 coins and 32 gas coins', () => {
    const wire = encodeSuiTokenSend(input({ coins: coins(32).map(ref), gasPayment: Array.from({ length: 32 }, (_, i) => ({ ...ref(GAS_COIN), objectId: `0x${(0x80 + i).toString(16).repeat(32)}` })) }));
    expect(decodeSuiTransactionData(wire).commands).toHaveLength(2);
    expect(wire.length).toBeLessThan(6000);
  });
});

describe('buildSuiTokenSend: round trip through the vault’s rule', () => {
  it.each(CASES)('%s: the rule accepts exactly this send', (_, o) => {
    const p = input(o);
    const built = buildSuiTokenSend(p);
    const wire = encodeSuiTokenSend(p);
    const checked = suiTransaction(decodeSuiTransactionData(wire), USER_ADDRESS, 'testnet');
    expect(checked.ok && checked.send === 'token').toBe(true);
    if (!checked.ok || checked.send !== 'token') return;
    expect(built).toEqual({ ok: true, transaction: wire, send: checked.tokenSend });
    const s = checked.tokenSend;
    expect(s.to).toBe(p.to.toLowerCase());
    expect(s.amount).toBe(p.amount);
    expect(s.coins).toEqual(p.coins.map((c) => ({ ...c, objectId: c.objectId.toLowerCase() })));
    expect(s.gasBudget).toBe(p.gasBudget);
    expect(s.feeFromBalance).toBe(p.gasPayment.length === 0);
  });

  it('names the token whole, as the window and the list read it (a short package printed as 64 hex characters)', () => {
    const r = buildSuiTokenSend(input({ coinType: '0x5::points::POINTS' }));
    expect(r.ok && r.send.coinType).toBe(`0x${'0'.repeat(63)}5::points::POINTS`);
    const u = buildSuiTokenSend(input());
    expect(u.ok && [u.send.coinType, u.send.coinName]).toEqual([TESTNET_USDC, 'USDC']);
  });

  const refusals: [string, Partial<SuiTokenSendInput>, SuiTransactionRefusalReason][] = [
    ['to oneself', { to: USER_ADDRESS }, 'sui_token_send_to_self'],
    ['SUI itself', { coinType: '0x2::sui::SUI' }, 'sui_token_is_sui'],
    ['SUI itself, spelled whole', { coinType: `${FRAMEWORK}::sui::SUI` }, 'sui_token_is_sui'],
    ['to one of its own coins', { coins: [ref(COIN_A), ref(COIN_B)], to: COIN_B.objectId }, 'sui_token_bad_recipient'],
    ['to its gas coin', { to: GAS_COIN.objectId }, 'sui_token_bad_recipient'],
    ['to the token’s own package', { coinType: UNLISTED, to: UNLISTED.split('::')[0] }, 'sui_token_bad_recipient'],
    ['to the clock (0x6)', { to: `0x${'0'.repeat(63)}6` }, 'sui_token_bad_recipient'],
    ['to 0xffff, below 0x10000', { to: `0x${'0'.repeat(60)}ffff` }, 'sui_token_bad_recipient'],
    ['a coin listed twice', { coins: [ref(COIN_A), ref(COIN_A)] }, 'sui_not_a_token_send'],
    ['a coin that also pays the fee', { coins: [ref(GAS_COIN)] }, 'sui_not_a_token_send'],
    ['the reservation of another network’s balance', { gasPayment: [ref(createCoinReservationRef(1n, USER_ADDRESS, '4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S', 1))] }, 'sui_other_network'],
    ['a reservation of nothing', { gasPayment: [ref(createCoinReservationRef(0n, USER_ADDRESS, SUI_TESTNET_CHAIN_IDENTIFIER, 1))] }, 'sui_no_gas_payment'],
  ];
  it.each(refusals)('%s: refused with the rule’s reason and words', (_, o, reason) => {
    expect(buildSuiTokenSend(input(o))).toEqual({ ok: false, reason, message: SUI_TRANSACTION_REFUSALS[reason] });
  });

  it('reads every field once: getters that change their answer can’t show the checks one send and write another', () => {
    const reads: Record<string, number> = {};
    /** An object whose fields answer `first` on their first read and `then` on every later one, counting reads. */
    const shifting = <T extends object>(tag: string, first: T, then: Partial<T>): T => {
      const o = {} as T;
      for (const k of Object.keys(first) as (keyof T & string)[]) {
        Object.defineProperty(o, k, {
          enumerable: true,
          get: () => {
            const n = (reads[`${tag}.${k}`] = (reads[`${tag}.${k}`] ?? 0) + 1);
            return n === 1 || !(k in then) ? first[k] : then[k];
          },
        });
      }
      return o;
    };
    const coin = shifting('coin', ref(COIN_A), { objectId: GAS_COIN.objectId, version: 0n });
    const gas = shifting('gas', ref(GAS_COIN), { objectId: COIN_A.objectId });
    const coinList = [coin, ref(COIN_B)];
    const p = shifting('p', input({ coins: coinList, gasPayment: [gas] }), { from: RECIPIENT, to: USER_ADDRESS, amount: 0n, coinType: '0x2::sui::SUI', coins: [], gasPrice: SUI_MAX_U64 + 1n, gasPayment: [], epoch: null });
    const built = buildSuiTokenSend(p);
    const plain = input({ coins: [ref(COIN_A), ref(COIN_B)] });
    expect(built).toEqual(buildSuiTokenSend(plain));
    expect(built.ok && encodeSuiTokenSend(plain)).toEqual(built.ok && built.transaction);
    for (const [k, n] of Object.entries(reads)) expect([k, n]).toEqual([k, 1]);
    expect(Object.keys(reads).sort()).toEqual(
      ['amount', 'coinType', 'coins', 'epoch', 'from', 'gasBudget', 'gasPayment', 'gasPrice', 'nonce', 'to'].filter((k) => k in p).map((k) => `p.${k}`).concat(['coin.digest', 'coin.objectId', 'coin.version', 'gas.digest', 'gas.objectId', 'gas.version']).sort(),
    );
  });

  it('the reservation the rule takes is the user’s testnet balance (the id the decoder checks)', () => {
    const r = createCoinReservationRef(1n, USER_ADDRESS, SUI_TESTNET_CHAIN_IDENTIFIER, 1);
    expect(r.objectId).toBe(suiCoinReservationId(USER_ADDRESS, SUI_TESTNET_CHAIN_IDENTIFIER));
  });
});

describe('the argument errors, in the approved words', () => {
  const shape = 'tokenSend takes { coinType, to, amount, coins, gasPrice, gasBudget, gasPayment, epoch }';
  const amount = 'amount must be a whole number of units above 0';
  const coinsError = 'coins must be 1 to 32 object references';
  const epoch = 'epoch is needed when gasPayment is empty';

  // The fifth: the developer error for the fee-from-balance form on mainnet (the mainnet token send, M4).
  const mainnetBalanceFee = 'gasPayment must list SUI coins on mainnet: the fee from the address balance is for testnet only';

  it('are exactly the five strings', () => {
    expect(SUI_TOKEN_SEND_ERRORS).toEqual({ shape, amount, coins: coinsError, epoch, mainnetBalanceFee });
  });

  // D1184: on mainnet only the gas-coin form is built; the fee-from-balance form names testnet's chain.
  it('mainnet with an empty gasPayment: throws the mainnet line, whatever else is given; testnet builds it', () => {
    for (const e of [5n, 0n, null]) {
      expect(() => buildSuiTokenSend(input({ gasPayment: [], epoch: e }), 'mainnet')).toThrow(new TypeError(mainnetBalanceFee));
    }
    expect(buildSuiTokenSend(input({ gasPayment: [], epoch: 5n }))).toMatchObject({ ok: true });
    expect(buildSuiTokenSend(input({ gasPayment: [], epoch: 5n }), 'testnet')).toMatchObject({ ok: true });
  });

  const bad = (o: Record<string, unknown>) => input(o as Partial<SuiTokenSendInput>);
  it.each([
    ['not an object', null],
    ['no coin type', bad({ coinType: undefined })],
    ['a coin type with type parameters', bad({ coinType: `${TESTNET_USDC}<u8>` })],
    ['a coin type with no name', bad({ coinType: `${TESTNET_USDC.split('::').slice(0, 2).join('::')}` })],
    ['a coin type with a name that isn’t a Move identifier', bad({ coinType: '0x5::points::PO-INTS' })],
    ['a coin type whose package is over 32 bytes', bad({ coinType: `0x1${'0'.repeat(64)}::a::B` })],
    ['a coin type with spaces', bad({ coinType: ` ${TESTNET_USDC}` })],
    ['a short recipient (a typo is never padded)', bad({ to: RECIPIENT.slice(0, -1) })],
    ['a recipient without 0x', bad({ to: RECIPIENT.slice(2) })],
    ['a recipient that isn’t a string', bad({ to: 7 })],
    ['a sender that isn’t an address', bad({ from: 'me' })],
    ['a gas price that isn’t a bigint', bad({ gasPrice: 1000 })],
    ['a negative budget', bad({ gasBudget: -1n })],
    ['a budget past u64', bad({ gasBudget: SUI_MAX_U64 + 1n })],
    ['a gas payment that isn’t a list', bad({ gasPayment: GAS_COIN })],
    ['33 gas coins', bad({ gasPayment: Array.from({ length: 33 }, () => ref(GAS_COIN)) })],
    ['a malformed gas coin', bad({ gasPayment: [{ ...ref(GAS_COIN), digest: 'nope' }] })],
    ['an epoch past u64’s last', bad({ gasPayment: [], epoch: SUI_MAX_U64 })],
    ['an epoch that isn’t a bigint', bad({ gasPayment: [], epoch: 812 })],
    ['a nonce past u32', bad({ gasPayment: [], epoch: 1n, nonce: 2 ** 32 })],
  ])('%s: the shape error', (_, p) => {
    expect(() => encodeSuiTokenSend(p as SuiTokenSendInput)).toThrow(new TypeError(shape));
  });

  it.each([0n, -1n, SUI_MAX_U64 + 1n, 1 as unknown as bigint, '1' as unknown as bigint])('amount %s: the amount error', (a) => {
    expect(() => encodeSuiTokenSend(input({ amount: a }))).toThrow(new RangeError(amount));
  });

  it.each([
    ['no coin', []],
    ['33 coins', coins(33).map(ref)],
    ['not a list', ref(COIN_A)],
    ['an id without 0x', [{ ...ref(COIN_A), objectId: COIN_A.objectId.slice(2) }]],
    ['a short id', [{ ...ref(COIN_A), objectId: '0x2' }]],
    ['a version that isn’t a bigint', [{ ...ref(COIN_A), version: 4 }]],
    ['a version past u64', [{ ...ref(COIN_A), version: SUI_MAX_U64 + 1n }]],
    ['a digest of 31 bytes', [{ ...ref(COIN_A), digest: base58.encode(new Uint8Array(31).fill(1)) }]],
    ['a digest that isn’t base58', [{ ...ref(COIN_A), digest: '0OIl' }]],
    ['null in the list', [null]],
  ])('%s: the coins error', (_, cs) => {
    const thrown = (() => {
      try {
        encodeSuiTokenSend(input({ coins: cs as unknown as SuiObjectRef[] }));
      } catch (e) {
        return e as Error;
      }
      return null;
    })();
    expect(thrown?.message).toBe(coinsError);
  });

  it('a module or type name over 128 characters (Sui’s max_move_identifier_len): the shape error', () => {
    expect(() => encodeSuiTokenSend(input({ coinType: `0x5::m${'o'.repeat(128)}::POINTS` }))).toThrow(new TypeError(shape));
    expect(() => encodeSuiTokenSend(input({ coinType: `0x5::points::T${'y'.repeat(128)}` }))).toThrow(new TypeError(shape));
  });

  it('a sparse coins list (a hole is no coin): the coins error, never a raw TypeError', () => {
    const holed = [ref(COIN_A), , ref(COIN_B)] as unknown as SuiObjectRef[];
    for (const cs of [holed, new Array(2) as SuiObjectRef[]]) {
      expect(() => encodeSuiTokenSend(input({ coins: cs }))).toThrow(new TypeError(coinsError));
      expect(() => buildSuiTokenSend(input({ coins: cs }))).toThrow(new TypeError(coinsError));
    }
    const holedGas = [ref(GAS_COIN), , ref(GAS_COIN_2)] as unknown as SuiObjectRef[];
    expect(() => buildSuiTokenSend(input({ gasPayment: holedGas }))).toThrow(new TypeError(shape));
  });

  it('a gas coin listed twice (in either case): the shape error, never the decoder’s', () => {
    for (const twice of [[ref(GAS_COIN), ref(GAS_COIN)], [ref(GAS_COIN), { ...ref(GAS_COIN), objectId: GAS_COIN.objectId.toUpperCase().replace('0X', '0x'), version: 9n }]]) {
      expect(() => encodeSuiTokenSend(input({ gasPayment: twice }))).toThrow(new TypeError(shape));
      expect(() => buildSuiTokenSend(input({ gasPayment: twice }))).toThrow(new TypeError(shape));
    }
  });

  it('no gas coin and no epoch: the epoch error', () => {
    expect(() => encodeSuiTokenSend(input({ gasPayment: [] }))).toThrow(new TypeError(epoch));
    expect(() => encodeSuiTokenSend(input({ gasPayment: [], epoch: null }))).toThrow(new TypeError(epoch));
  });
});

// The partner guide's recipe (docs/integration.md, "Sui token sends"), as an app that already uses @mysten/sui writes
// it: coins by id, nothing about the gas, built by the library's own resolver. The fake client answers exactly the reads
// it makes, offline (getMoveFunction, getObjects, getCurrentSystemState, getBalance, listCoins, getChainIdentifier,
// simulateTransaction); returning no resolveTransactionPlugin makes the library use its own core resolver.
describe('the recipe for apps that use @mysten/sui', () => {
  const SUI_TYPE = `${FRAMEWORK}::sui::SUI`;
  const EPOCH = 812n;
  const GAS_USED = { computationCost: '1000000', storageCost: '2964000', storageRebate: '978120', nonRefundableStorageFee: '9880' };

  function fakeClient(tokenCoins: Ref[], suiAddressBalance: bigint) {
    const owner = { $kind: 'AddressOwner', AddressOwner: USER_ADDRESS };
    const coinParam = { reference: 'mutable', body: { $kind: 'datatype', datatype: { typeName: '0x2::coin::Coin', typeParameters: [{ $kind: 'typeParameter', index: 0 }] } } };
    const ctx = { reference: 'mutable', body: { $kind: 'datatype', datatype: { typeName: '0x2::tx_context::TxContext', typeParameters: [] } } };
    const core = {
      resolveTransactionPlugin: () => undefined,
      getMoveFunction: async ({ packageId, moduleName, name }: Record<string, string>) => {
        if (BigInt(packageId as string) !== 2n || moduleName !== 'pay' || name !== 'split_and_transfer') throw new Error('unexpected function');
        return { function: { packageId: FRAMEWORK, moduleName, name, visibility: 'public', isEntry: true, typeParameters: [{ constraints: [], isPhantom: false }], parameters: [coinParam, { reference: null, body: { $kind: 'u64' } }, { reference: null, body: { $kind: 'address' } }, ctx], returns: [] } };
      },
      getObjects: async ({ objectIds }: { objectIds: string[] }) => ({
        objects: objectIds.map((id) => {
          const c = tokenCoins.find((x) => x.objectId === id);
          if (!c) return new Error(`no object ${id}`);
          return { ...c, owner, type: `${FRAMEWORK}::coin::Coin<${TESTNET_USDC}>` };
        }),
      }),
      getCurrentSystemState: async () => ({ systemState: { epoch: String(EPOCH), referenceGasPrice: String(PRICE) } }),
      getBalance: async () => ({ balance: { coinType: SUI_TYPE, balance: String(9_000_000_000n + suiAddressBalance), coinBalance: '9000000000', addressBalance: String(suiAddressBalance) } }),
      listCoins: async () => ({ objects: [{ ...GAS_COIN, balance: '9000000000', type: `${FRAMEWORK}::coin::Coin<${SUI_TYPE}>`, owner }], hasNextPage: false, cursor: null }),
      getChainIdentifier: async () => ({ chainIdentifier: SUI_TESTNET_CHAIN_IDENTIFIER }),
      simulateTransaction: async () => ({ $kind: 'Transaction', Transaction: { effects: { gasUsed: GAS_USED } } }),
    };
    return { core } as never;
  }

  /** The guide’s recipe: the same calls. */
  async function recipe(client: never, coinIds: string[], coinType: string, amount: bigint, to: string): Promise<Uint8Array> {
    const tx = new Transaction();
    tx.setSender(USER_ADDRESS);
    const ids = coinIds.slice(0, 32);
    if (ids.length > 1) tx.mergeCoins(ids[0]!, ids.slice(1));
    tx.moveCall({ target: '0x2::pay::split_and_transfer', typeArguments: [coinType], arguments: [tx.object(ids[0]!), tx.pure.u64(amount), tx.pure.address(to)] });
    return tx.build({ client });
  }

  // The budget the library sets from the simulation: computation + 1000 × price + storage − rebate.
  const budget = 1_000_000n + 1000n * BigInt(PRICE) + 2_964_000n - 978_120n;

  it.each([
    ['one coin', [COIN_A]],
    ['three coins', [COIN_A, COIN_B, COIN_C]],
  ])('%s, the fee from a SUI coin: the rule accepts it, and it is the builder’s bytes', async (_, cs) => {
    const wire = await recipe(fakeClient(cs, 0n), cs.map((c) => c.objectId), TESTNET_USDC, 25_000_000n, RECIPIENT);
    const checked = suiTransaction(decodeSuiTransactionData(wire), USER_ADDRESS, 'testnet');
    expect(checked).toMatchObject({ ok: true, send: 'token', tokenSend: { to: RECIPIENT, coinType: TESTNET_USDC, amount: 25_000_000n, coins: cs.map(ref), gasBudget: budget, gasCoins: [ref(GAS_COIN)], feeFromBalance: false } });
    expect(encodeSuiTokenSend(input({ coins: cs.map(ref), gasBudget: budget }))).toEqual(wire);
  });

  it('the fee from the SUI address balance (no gas coin): accepted, and the builder’s bytes with the library’s nonce', async () => {
    const wire = await recipe(fakeClient([COIN_A, COIN_B], 50_000_000n), [COIN_A.objectId, COIN_B.objectId], TESTNET_USDC, 7n, RECIPIENT);
    const checked = suiTransaction(decodeSuiTransactionData(wire), USER_ADDRESS, 'testnet');
    expect(checked).toMatchObject({ ok: true, send: 'token', tokenSend: { amount: 7n, coins: [ref(COIN_A), ref(COIN_B)], gasCoins: [], reservation: null, feeFromBalance: true } });
    const nonce = new DataView(wire.buffer, wire.byteOffset + wire.length - 4).getUint32(0, true);
    expect(encodeSuiTokenSend(input({ coins: [ref(COIN_A), ref(COIN_B)], amount: 7n, gasBudget: budget, gasPayment: [], epoch: EPOCH, nonce }))).toEqual(wire);
  });
});

// The SDK's builder writes testnet's expiry only (the SDK signs Sui testnet only). A mainnet request made with it is
// refused offline by the mainnet rule when its fee comes from the address balance (the expiry names testnet), and a
// mainnet payment of a reservation alone with no expiry is refused too (`sui_no_gas_payment`): intended, so a
// reservation-only mainnet signature is always bounded in time and named to mainnet. With gas coins it passes.
describe('the builder’s bytes under the mainnet rule (the staff demo’s Sui mainnet sends)', () => {
  const MAINNET_USDC = '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC';
  const onMainnet = (o: Partial<SuiTokenSendInput>) => suiTransaction(decodeSuiTransactionData(encodeSuiTokenSend(input({ coinType: MAINNET_USDC, ...o }))), USER_ADDRESS, 'mainnet');

  it('the fee from gas coins (no expiry): accepted on mainnet', () => {
    expect(onMainnet({})).toMatchObject({ ok: true, send: 'token' });
  });

  it('the fee from the address balance: the builder’s expiry names testnet, so mainnet refuses it (sui_other_network)', () => {
    expect(onMainnet({ gasPayment: [], epoch: 10n })).toMatchObject({ ok: false, reason: 'sui_other_network' });
  });
});
