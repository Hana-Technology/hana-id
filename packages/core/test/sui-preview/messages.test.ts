// The Sui test run's two gRPC messages: the requests are the official encoder's bytes, and the answers (written by the
// official encoder) read back exactly; anything out of shape is SuiAnswerError, never a guessed value.
import { GrpcTypes } from '@mysten/sui/grpc';
import { describe, expect, it } from 'vitest';
import { SUI_SIMULATE_READ_MASK, SuiAnswerError, canonicalSuiAddress, parseServiceInfo, parseSimulation, serviceInfoRequest, simulateRequest, suiCoinTypeIsSui } from '../../src/sui-preview/messages.ts';
import { ProtobufError } from '../../src/sui-preview/protobuf.ts';
import { DIGEST, FEE, GAS, GAS_COIN, MIST, NEW_COIN, RECIPIENT, TX, USER_ADDRESS, failAnswer, infoAnswer, okExecuted, simulateAnswer } from './fixtures.ts';

const encodeSim = (t: Parameters<typeof GrpcTypes.SimulateTransactionResponse.create>[0]) => GrpcTypes.SimulateTransactionResponse.toBinary(GrpcTypes.SimulateTransactionResponse.create(t));

describe('the requests, byte for byte against @mysten/sui', () => {
  it('SimulateTransaction: the bytes, the read mask, checks ENABLED and do_gas_selection false, as its own client sends them', () => {
    const official = GrpcTypes.SimulateTransactionRequest.toBinary({
      transaction: { bcs: { value: TX }, signatures: [] } as never,
      readMask: { paths: [...SUI_SIMULATE_READ_MASK] },
      checks: GrpcTypes.SimulateTransactionRequest_TransactionChecks.ENABLED,
      doGasSelection: false,
    });
    expect([...simulateRequest(TX)]).toEqual([...official]);
    // And it reads back as that: nothing else in it.
    const back = GrpcTypes.SimulateTransactionRequest.fromBinary(simulateRequest(TX));
    expect(back.transaction?.bcs?.value).toEqual(TX);
    expect(back.transaction?.bcs?.name).toBeUndefined();
    expect(back.readMask?.paths).toEqual([...SUI_SIMULATE_READ_MASK]);
    expect(back.checks).toBe(GrpcTypes.SimulateTransactionRequest_TransactionChecks.ENABLED);
    expect(back.doGasSelection).toBe(false);
  });

  it('the read mask asks for exactly what the run compares, and no signature goes out', () => {
    expect(SUI_SIMULATE_READ_MASK).toEqual(['transaction.digest', 'transaction.effects.status', 'transaction.effects.epoch', 'transaction.effects.gas_used', 'transaction.effects.changed_objects', 'transaction.balance_changes']);
    // The transaction carries its BCS bytes and nothing else (a signature has no field in this request at all).
    const tx = GrpcTypes.SimulateTransactionRequest.fromBinary(simulateRequest(TX)).transaction ?? {};
    expect(Object.entries(tx).filter(([, v]) => v !== undefined && !(Array.isArray(v) && v.length === 0)).map(([k]) => k)).toEqual(['bcs']);
  });

  it('GetServiceInfo: the empty message', () => {
    expect([...serviceInfoRequest()]).toEqual([...GrpcTypes.GetServiceInfoRequest.toBinary({})]);
  });
});

describe('GetServiceInfo’s answer', () => {
  it('reads the chain identifier, checkpoint, epoch and server', () => {
    expect(parseServiceInfo(infoAnswer({ checkpoint: 2n ** 60n }))).toEqual({ chainId: '69WiPg3DAQiwdxfncX6wYQ2siKwAe6L9BZthQea3JNMD', checkpoint: 2n ** 60n, epoch: 1315n, server: 'sui-node/1.86.1' });
  });
  it('without a chain identifier or checkpoint is out of shape', () => {
    expect(() => parseServiceInfo(GrpcTypes.GetServiceInfoResponse.toBinary({ chainId: 'x' }))).toThrow(SuiAnswerError);
    expect(() => parseServiceInfo(GrpcTypes.GetServiceInfoResponse.toBinary({ checkpointHeight: 1n }))).toThrow(SuiAnswerError);
    expect(() => parseServiceInfo(Uint8Array.of(0x0b))).toThrow(SuiAnswerError);
  });
});

describe('SimulateTransaction’s answer', () => {
  it('a success: epoch, digest, gas, every balance change and changed object, exactly', () => {
    const s = parseSimulation(simulateAnswer());
    if (!s.ok) throw new Error('expected a success');
    expect(s.epoch).toBe(1315n);
    expect(s.digest).toBe(DIGEST);
    expect(s.gas).toEqual({ computation: GAS.computationCost, storage: GAS.storageCost, rebate: GAS.storageRebate, nonRefundable: GAS.nonRefundableStorageFee });
    expect(s.balanceChanges).toEqual([
      { address: USER_ADDRESS, coinType: '0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI', amount: -(MIST + FEE) },
      { address: RECIPIENT, coinType: '0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI', amount: MIST },
    ]);
    expect(s.changed.map((c) => [c.objectId, c.inputOwner, c.outputOwner, c.idOperation])).toEqual([
      [GAS_COIN.objectId, { kind: 1, address: USER_ADDRESS }, { kind: 1, address: USER_ADDRESS }, 1],
      [NEW_COIN, null, { kind: 1, address: RECIPIENT }, 2],
    ]);
    expect(s.changed[0]!.inputVersion).toBe(5n);
    expect(s.changed[0]!.accumulatorWrite).toBeNull();
  });

  it('numbers past 2^53 are exact', () => {
    const t = okExecuted();
    t.effects!.gasUsed = { computationCost: 2n ** 60n + 1n, storageCost: 0n, storageRebate: 0n };
    t.balanceChanges = [{ address: USER_ADDRESS, coinType: '0x2::sui::SUI', amount: '-18446744073709551617' }];
    const s = parseSimulation(simulateAnswer(t));
    if (!s.ok) throw new Error('expected a success');
    expect(s.gas.computation).toBe(2n ** 60n + 1n);
    expect(s.gas.nonRefundable).toBe(0n);
    expect(s.balanceChanges[0]!.amount).toBe(-(2n ** 64n) - 1n);
  });

  it('short addresses are made canonical; an accumulator write is kept whole', () => {
    const t = okExecuted();
    t.balanceChanges = [{ address: '0xAB', coinType: '0x2::sui::SUI', amount: '1' }];
    t.effects!.changedObjects = [{ objectId: '0xacc', accumulatorWrite: { address: USER_ADDRESS, operation: 2, integerValue: 5n } }];
    const s = parseSimulation(simulateAnswer(t));
    if (!s.ok) throw new Error('expected a success');
    expect(s.balanceChanges[0]!.address).toBe(`0x${'0'.repeat(62)}ab`);
    expect(s.changed[0]!.objectId).toBe(`0x${'0'.repeat(61)}acc`);
    expect(s.changed[0]!.accumulatorWrite).toMatch(/^[0-9a-f]+$/u);
  });

  it('a failure in execution: its kind and command', () => {
    expect(parseSimulation(failAnswer(8, 0n))).toEqual({ ok: false, err: 'effects:8:0' });
    expect(parseSimulation(encodeSim({ transaction: { effects: { status: { success: false } } } }))).toEqual({ ok: false, err: 'effects:0:-' });
  });

  it.each([
    ['no transaction', encodeSim({})],
    ['no effects', encodeSim({ transaction: { digest: DIGEST } })],
    ['no status', encodeSim({ transaction: { effects: { epoch: 1n } } })],
    ['a status without success', encodeSim({ transaction: { effects: { status: {} } } })],
    ['a success with an error', encodeSim({ transaction: { ...okExecuted(), effects: { ...okExecuted().effects, status: { success: true, error: { kind: 1 } } } } })],
    ['a success without its epoch', encodeSim({ transaction: { ...okExecuted(), effects: { ...okExecuted().effects, epoch: undefined } } })],
    ['a success without gas used', encodeSim({ transaction: { ...okExecuted(), effects: { ...okExecuted().effects, gasUsed: undefined } } })],
    ['gas used without its rebate', encodeSim({ transaction: { ...okExecuted(), effects: { ...okExecuted().effects, gasUsed: { computationCost: 1n, storageCost: 1n } } } })],
    ['a success without balance changes', encodeSim({ transaction: { ...okExecuted(), balanceChanges: [] } })],
    ['a success without changed objects', encodeSim({ transaction: { ...okExecuted(), effects: { ...okExecuted().effects, changedObjects: [] } } })],
    ['an amount that is not a whole number', encodeSim({ transaction: { ...okExecuted(), balanceChanges: [{ address: USER_ADDRESS, coinType: '0x2::sui::SUI', amount: '1.5' }] } })],
    ['an amount with a leading zero', encodeSim({ transaction: { ...okExecuted(), balanceChanges: [{ address: USER_ADDRESS, coinType: '0x2::sui::SUI', amount: '01' }] } })],
    ['a balance change without an address', encodeSim({ transaction: { ...okExecuted(), balanceChanges: [{ coinType: '0x2::sui::SUI', amount: '1' }] } })],
    ['a balance change to a non-address', encodeSim({ transaction: { ...okExecuted(), balanceChanges: [{ address: 'alice', coinType: '0x2::sui::SUI', amount: '1' }] } })],
    ['a balance change without a coin type', encodeSim({ transaction: { ...okExecuted(), balanceChanges: [{ address: USER_ADDRESS, amount: '1' }] } })],
    ['a changed object without an id', encodeSim({ transaction: { ...okExecuted(), effects: { ...okExecuted().effects, changedObjects: [{ inputState: 2 }] } } })],
    ['an address owner without its address', encodeSim({ transaction: { ...okExecuted(), effects: { ...okExecuted().effects, changedObjects: [{ objectId: '0x1', inputOwner: { kind: 1 } }] } } })],
    ['an owner without a kind', encodeSim({ transaction: { ...okExecuted(), effects: { ...okExecuted().effects, changedObjects: [{ objectId: '0x1', inputOwner: { address: USER_ADDRESS } }] } } })],
  ])('%s is out of shape', (_n, bytes) => {
    expect(() => parseSimulation(bytes)).toThrow(SuiAnswerError);
  });

  it('a field repeated where it must be singular, truncated bytes and unknown wire types are out of shape; unknown fields are skipped', () => {
    const good = simulateAnswer();
    expect(() => parseSimulation(Uint8Array.from([...good, ...good]))).toThrow(SuiAnswerError);
    expect(() => parseSimulation(good.subarray(0, good.length - 3))).toThrow(SuiAnswerError);
    expect(() => parseSimulation(Uint8Array.from([...good, 0x1b]))).toThrow(SuiAnswerError);
    // Field 2 (command_outputs) and 3 (suggested_gas_price), not asked for, are skipped.
    const extra = Uint8Array.from([...good, ...GrpcTypes.SimulateTransactionResponse.toBinary(GrpcTypes.SimulateTransactionResponse.create({ commandOutputs: [{}], suggestedGasPrice: 1000n }))]);
    expect(parseSimulation(extra).ok).toBe(true);
    // The reader's own errors come out as SuiAnswerError (one type for "out of shape").
    expect(() => parseSimulation(Uint8Array.of(0x0b))).toThrow(SuiAnswerError);
    expect(() => parseSimulation(Uint8Array.of(0x0b))).not.toThrow(ProtobufError);
  });
});

describe('addresses and coin types', () => {
  it('canonical addresses', () => {
    expect(canonicalSuiAddress('0x2')).toBe(`0x${'0'.repeat(63)}2`);
    expect(canonicalSuiAddress(USER_ADDRESS.toUpperCase().replace('0X', '0x'))).toBe(USER_ADDRESS);
    for (const bad of ['2', '0x', `0x${'1'.repeat(65)}`, '0xg', ' 0x1']) expect(canonicalSuiAddress(bad), bad).toBeNull();
  });
  it('SUI is 0x2::sui::SUI, short or long; nothing else is', () => {
    expect(suiCoinTypeIsSui('0x2::sui::SUI')).toBe(true);
    expect(suiCoinTypeIsSui(`0x${'0'.repeat(63)}2::sui::SUI`)).toBe(true);
    for (const t of ['0x3::sui::SUI', '0x2::sui::sui', '0x2::coin::SUI', '0x2::sui::SUI ', `0x${'0'.repeat(62)}02::sui::SUIX`, 'SUI']) expect(suiCoinTypeIsSui(t), t).toBe(false);
  });
});
