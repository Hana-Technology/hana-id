// The Sui test run's test answers, written with `@mysten/sui`'s own generated gRPC types (a dev dependency only, never
// in the wallet), so the hand-written reader is checked against the official encoder byte for byte. A plain send of
// 1.5 SUI from the first Sui vector's address, paid from one gas coin; a run that is exactly the card unless a test
// changes it. Scripted transports only: nothing here touches a network.
import { GrpcTypes } from '@mysten/sui/grpc';
import { decodeSuiTransactionData, suiPlainSend, suiTransactionDigest, SUI_TESTNET_CHAIN_IDENTIFIER, type SuiPlainSend } from '../../src/sui/codec.ts';
import { GRPC, GrpcStatusError, type SuiGrpcTransport } from '../../src/sui-preview/grpc-web.ts';
import { SUI_GET_OBJECT_METHOD, SUI_SERVICE_INFO_METHOD, SUI_SIMULATE_METHOD } from '../../src/sui-preview/messages.ts';
import type { SuiTestRunRequest } from '../../src/sui-preview/types.ts';
import { BUDGET, GAS_COIN, PLAIN_BYTES, RECIPIENT, USER_ADDRESS } from '../sui-fixtures.ts';

export { BUDGET, GAS_COIN, RECIPIENT, USER_ADDRESS };
export const TX = PLAIN_BYTES();
export const DIGEST = suiTransactionDigest(TX);
export const MIST = 1_500_000_000n;
const checked = suiPlainSend(decodeSuiTransactionData(TX), USER_ADDRESS, 'testnet');
if (!checked.ok) throw new Error('the fixture is not a plain send');
export const SEND: SuiPlainSend = checked.send;
export const REQUEST: SuiTestRunRequest = { send: SEND, txBytes: TX };

/** The run's gas: 1,000,000 computation + 2,000,000 storage − 978,120 rebate = 2,021,880 MIST, under the 5,000,000 budget. */
export const GAS = { computationCost: 1_000_000n, storageCost: 2_000_000n, storageRebate: 978_120n, nonRefundableStorageFee: 9_880n };
export const FEE = GAS.computationCost + GAS.storageCost - GAS.storageRebate;
export const SUI = '0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI';
export const NEW_COIN = `0x${'cd'.repeat(32)}`;

const addressOwner = (address: string) => ({ kind: GrpcTypes.Owner_OwnerKind.ADDRESS, address });

type Executed = NonNullable<Parameters<typeof GrpcTypes.SimulateTransactionResponse.create>[0]>['transaction'];

/** The executed transaction of a plain send that is exactly the card. */
type E = NonNullable<Executed>;
type Effects = NonNullable<E['effects']>;
/** An executed transaction whose effects, changed objects and balance changes are there (the tests change them). */
export type OkExecuted = Omit<E, 'effects' | 'balanceChanges'> & { effects: Omit<Effects, 'changedObjects'> & { changedObjects: NonNullable<Effects['changedObjects']> }; balanceChanges: NonNullable<E['balanceChanges']> };

export function okExecuted(): OkExecuted {
  return {
    digest: DIGEST,
    effects: {
      status: { success: true },
      epoch: 1315n,
      gasUsed: GAS,
      changedObjects: [
        {
          objectId: GAS_COIN.objectId,
          inputState: GrpcTypes.ChangedObject_InputObjectState.EXISTS,
          inputVersion: 5n,
          inputDigest: GAS_COIN.digest,
          inputOwner: addressOwner(USER_ADDRESS),
          outputState: GrpcTypes.ChangedObject_OutputObjectState.OBJECT_WRITE,
          outputVersion: 6n,
          outputDigest: '7aT9q5ugC3fC5yJ8u5gKDHSn8nnGQyQ1oX2vYH8b2vUa',
          outputOwner: addressOwner(USER_ADDRESS),
          idOperation: GrpcTypes.ChangedObject_IdOperation.NONE,
          objectType: '0x0000000000000000000000000000000000000000000000000000000000000002::coin::Coin<0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI>',
        },
        {
          objectId: NEW_COIN,
          inputState: GrpcTypes.ChangedObject_InputObjectState.DOES_NOT_EXIST,
          outputState: GrpcTypes.ChangedObject_OutputObjectState.OBJECT_WRITE,
          outputVersion: 6n,
          outputDigest: '4sTu2cJ1yBPJ1JmF7kG5i6Ndp1M8bHF9rP5Zx6TQ5YvH',
          outputOwner: addressOwner(RECIPIENT),
          idOperation: GrpcTypes.ChangedObject_IdOperation.CREATED,
          objectType: '0x0000000000000000000000000000000000000000000000000000000000000002::coin::Coin<0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI>',
        },
      ],
    },
    balanceChanges: [
      { address: USER_ADDRESS, coinType: SUI, amount: String(-(MIST + FEE)) },
      { address: RECIPIENT, coinType: SUI, amount: String(MIST) },
    ],
  };
}

/** SimulateTransaction's answer message, by the official encoder. */
export const simulateAnswer = (t: NonNullable<Executed> = okExecuted()): Uint8Array => GrpcTypes.SimulateTransactionResponse.toBinary(GrpcTypes.SimulateTransactionResponse.create({ transaction: t }));

/** A failed run: an execution error of `kind` at `command`. */
export const failAnswer = (kind: number, command = 0n): Uint8Array =>
  simulateAnswer({ digest: DIGEST, effects: { status: { success: false, error: { kind, command, description: 'fails' } }, epoch: 1315n, gasUsed: GAS, changedObjects: okExecuted().effects!.changedObjects }, balanceChanges: [] });

/** GetServiceInfo's answer message, by the official encoder. */
export const infoAnswer = (o: { chainId?: string; checkpoint?: bigint } = {}): Uint8Array =>
  GrpcTypes.GetServiceInfoResponse.toBinary(GrpcTypes.GetServiceInfoResponse.create({ chainId: o.chainId ?? SUI_TESTNET_CHAIN_IDENTIFIER, chain: 'testnet', epoch: 1315n, checkpointHeight: o.checkpoint ?? 300_000_000n, server: 'sui-node/1.86.1' }));

/** GetObject's answer when no object is at the address (a wallet address): the gRPC status NOT_FOUND. */
export const notFound = () => new GrpcStatusError(GRPC.NOT_FOUND, 'Object 0x… not found');

/** One scripted answer: message bytes, or an error the transport throws. */
export type Answer = Uint8Array | Error;
/** A node's refusal of a stale coin, in Sui's own words (ObjectVersionUnavailableForConsumption). */
export const rejected = () => new GrpcStatusError(GRPC.INVALID_ARGUMENT, `Transaction needs to be rebuilt because object ${GAS_COIN.objectId} version 5 (${GAS_COIN.digest}) is unavailable for consumption, current version: 6`);

/**
 * A transport that answers each method from its own queue (the last answer repeats); records every call, with whether
 * another call to it was still out (calls to one provider must never overlap).
 */
export function scripted(name: string, answers: { info?: Answer[]; simulate?: Answer[]; object?: Answer[] } = {}) {
  const calls: { method: string; body: Uint8Array; overlapped: boolean }[] = [];
  let out = 0;
  const queues: Record<string, Answer[]> = {
    [SUI_SERVICE_INFO_METHOD]: [...(answers.info ?? [infoAnswer()])],
    [SUI_SIMULATE_METHOD]: [...(answers.simulate ?? [simulateAnswer()])],
    // GetObject (a token send's recipient): by default no object there, as a node says it (NOT_FOUND).
    [SUI_GET_OBJECT_METHOD]: [...(answers.object ?? [notFound()])],
  };
  const t: SuiGrpcTransport & { calls: typeof calls } = {
    name,
    calls,
    async unary(method, body, signal) {
      calls.push({ method, body, overlapped: out > 0 });
      out++;
      try {
        await Promise.resolve();
        if (signal.aborted) throw new Error('aborted');
        const q = queues[method];
        if (!q || q.length === 0) throw new Error(`no answer for ${method}`);
        const a = (q.length > 1 ? q.shift() : q[0]) as Answer;
        if (a instanceof Error) throw a;
        return a;
      } finally {
        out--;
      }
    },
  };
  return t;
}
