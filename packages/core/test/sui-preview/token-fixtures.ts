// The Sui token send's check (phase 3b): test runs of a token send, written with `@mysten/sui`'s own generated gRPC
// types (a dev dependency only) so the reader is checked against the official encoder. 25 USDC (Circle's testnet
// type) from the first Sui vector's address, two coins merged (COIN_A split from, COIN_B merged into it), the fee from
// one gas coin; a run that is exactly the send unless a test changes it. Scripted transports only.
import { GrpcTypes } from '@mysten/sui/grpc';
import { decodeSuiTransactionData, suiTransactionDigest } from '../../src/sui/codec.ts';
import { type SuiTokenSend, suiTransaction } from '../../src/sui/token.ts';
import type { SuiTestRun } from '../../src/sui-preview/types.ts';
import { parseSimulation } from '../../src/sui-preview/messages.ts';
import { GAS_COIN, RECIPIENT, USER_ADDRESS } from '../sui-fixtures.ts';
import { COIN_A, COIN_B, TESTNET_USDC, VALID_DURING, edited } from '../sui-token-fixtures.ts';

export { COIN_A, COIN_B, GAS_COIN, RECIPIENT, TESTNET_USDC, USER_ADDRESS };

export const AMOUNT = 25_000_000n;
const sendOf = (bytes: Uint8Array): SuiTokenSend => {
  const r = suiTransaction(decodeSuiTransactionData(bytes), USER_ADDRESS, 'testnet');
  if (!r.ok || r.send !== 'token') throw new Error('the fixture is not a token send');
  return r.tokenSend;
};

/** The token send's bytes: two coins merged, the fee from GAS_COIN. */
export const TOKEN_TX = edited(() => undefined, { coins: [COIN_A, COIN_B] });
export const TOKEN_DIGEST = suiTransactionDigest(TOKEN_TX);
export const TOKEN_SEND: SuiTokenSend = sendOf(TOKEN_TX);

/** The same send with no gas coin: the fee from the user's SUI address balance (a testnet ValidDuring expiration). */
export const BALANCE_TX = edited(
  (d) => {
    (d.V1 as { expiration: unknown }).expiration = VALID_DURING();
  },
  { coins: [COIN_A, COIN_B], payment: [] },
);
export const BALANCE_SEND: SuiTokenSend = sendOf(BALANCE_TX);

/** The run's gas: 1,000,000 computation + 2,500,000 storage − 1,500,000 rebate = 2,000,000 MIST (budget 5,000,000). */
export const TOKEN_GAS = { computationCost: 1_000_000n, storageCost: 2_500_000n, storageRebate: 1_500_000n, nonRefundableStorageFee: 15_000n };
export const TOKEN_FEE = 2_000_000n;
export const NEW_TOKEN_COIN = `0x${'ce'.repeat(32)}`;
const FRAMEWORK = `0x${'0'.repeat(63)}2`;
export const COIN_OF_T = `${FRAMEWORK}::coin::Coin<${TESTNET_USDC}>`;
const COIN_OF_SUI = `${FRAMEWORK}::coin::Coin<${FRAMEWORK}::sui::SUI>`;

const S = GrpcTypes.ChangedObject_OutputObjectState;
const I = GrpcTypes.ChangedObject_InputObjectState;
const Op = GrpcTypes.ChangedObject_IdOperation;
export const addressOwner = (address: string) => ({ kind: GrpcTypes.Owner_OwnerKind.ADDRESS, address });

type Executed = NonNullable<NonNullable<Parameters<typeof GrpcTypes.SimulateTransactionResponse.create>[0]>['transaction']>;
type Effects = NonNullable<Executed['effects']>;
export type Changed = NonNullable<Effects['changedObjects']>[number];
export type TokenExecuted = Omit<Executed, 'effects' | 'balanceChanges'> & { effects: Omit<Effects, 'changedObjects'> & { changedObjects: Changed[] }; balanceChanges: NonNullable<Executed['balanceChanges']> };

export const gasCoinKept = (): Changed => ({
  objectId: GAS_COIN.objectId,
  inputState: I.EXISTS,
  inputVersion: 5n,
  inputDigest: GAS_COIN.digest,
  inputOwner: addressOwner(USER_ADDRESS),
  outputState: S.OBJECT_WRITE,
  outputVersion: 30n,
  outputDigest: '7aT9q5ugC3fC5yJ8u5gKDHSn8nnGQyQ1oX2vYH8b2vUa',
  outputOwner: addressOwner(USER_ADDRESS),
  idOperation: Op.NONE,
  objectType: COIN_OF_SUI,
});
export const c0Written = (): Changed => ({
  objectId: COIN_A.objectId,
  inputState: I.EXISTS,
  inputVersion: BigInt(COIN_A.version),
  inputDigest: COIN_A.digest,
  inputOwner: addressOwner(USER_ADDRESS),
  outputState: S.OBJECT_WRITE,
  outputVersion: 30n,
  outputDigest: '5sTu2cJ1yBPJ1JmF7kG5i6Ndp1M8bHF9rP5Zx6TQ5YvH',
  outputOwner: addressOwner(USER_ADDRESS),
  idOperation: Op.NONE,
  objectType: COIN_OF_T,
});
export const c1Merged = (): Changed => ({
  objectId: COIN_B.objectId,
  inputState: I.EXISTS,
  inputVersion: BigInt(COIN_B.version),
  inputDigest: COIN_B.digest,
  inputOwner: addressOwner(USER_ADDRESS),
  outputState: S.DOES_NOT_EXIST,
  idOperation: Op.DELETED,
  objectType: COIN_OF_T,
});
export const newCoin = (): Changed => ({
  objectId: NEW_TOKEN_COIN,
  inputState: I.DOES_NOT_EXIST,
  outputState: S.OBJECT_WRITE,
  outputVersion: 30n,
  outputDigest: '4sTu2cJ1yBPJ1JmF7kG5i6Ndp1M8bHF9rP5Zx6TQ5YvH',
  outputOwner: addressOwner(RECIPIENT),
  idOperation: Op.CREATED,
  objectType: COIN_OF_T,
});
/** An address balance's own bookkeeping object (the fee from the SUI address balance). */
export const accumulator = (): Changed => ({
  objectId: `0x${'ac'.repeat(32)}`,
  inputState: I.DOES_NOT_EXIST,
  outputState: S.ACCUMULATOR_WRITE,
  idOperation: Op.NONE,
  accumulatorWrite: { address: USER_ADDRESS, accumulatorType: `${FRAMEWORK}::balance::Balance<${FRAMEWORK}::sui::SUI>`, operation: GrpcTypes.AccumulatorWrite_AccumulatorOperation.SPLIT, integerValue: TOKEN_FEE, integerTuple: [] },
});

/** The executed token send that is exactly the send (`digest`: the bytes' own). */
export function tokenExecuted(digest = TOKEN_DIGEST): TokenExecuted {
  return {
    digest,
    effects: {
      status: { success: true },
      epoch: 1315n,
      gasUsed: TOKEN_GAS,
      changedObjects: [gasCoinKept(), c0Written(), c1Merged(), newCoin()],
    },
    balanceChanges: [
      { address: USER_ADDRESS, coinType: TESTNET_USDC, amount: String(-AMOUNT) },
      { address: RECIPIENT, coinType: TESTNET_USDC, amount: String(AMOUNT) },
      { address: USER_ADDRESS, coinType: '0x2::sui::SUI', amount: String(-TOKEN_FEE) },
    ],
  };
}

/** SimulateTransaction's answer message, by the official encoder. */
export const tokenAnswer = (t: TokenExecuted = tokenExecuted()): Uint8Array => GrpcTypes.SimulateTransactionResponse.toBinary(GrpcTypes.SimulateTransactionResponse.create({ transaction: t as Executed }));

/** A run as the agreement gives it, read from an executed transaction by the real reader. */
export function runOf(t: TokenExecuted = tokenExecuted()): Extract<SuiTestRun, { kind: 'run' }> {
  const sim = parseSimulation(tokenAnswer(t));
  if (!sim.ok) throw new Error('not a run');
  return { kind: 'run', epoch: sim.epoch, gas: sim.gas, balanceChanges: sim.balanceChanges, changed: sim.changed };
}

/** GetObject's answer: an object at `id` (by the official encoder). */
export const objectAnswer = (id: string, objectType = COIN_OF_T): Uint8Array => GrpcTypes.GetObjectResponse.toBinary(GrpcTypes.GetObjectResponse.create({ object: { objectId: id, objectType } }));
