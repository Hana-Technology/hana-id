// What the Sui test run lets the window show (D1112 point 8: silent unless something is wrong): nothing on a run that is
// exactly the card; the red line with a SUI row on anything else; the amber lines for would fail and disagree; nothing
// when unavailable. Only lines the window already words.
import { describe, expect, it } from 'vitest';
import { NO_PREVIEW } from '../../src/evm-preview/view.ts';
import { agreeSuiRuns } from '../../src/sui-preview/agree.ts';
import { parseSimulation } from '../../src/sui-preview/messages.ts';
import type { SuiTestRun } from '../../src/sui-preview/types.ts';
import { notAsShown, suiRunFee, suiTestRunView } from '../../src/sui-preview/view.ts';
import { BUDGET, FEE, GAS_COIN, MIST, NEW_COIN, RECIPIENT, SEND, USER_ADDRESS, okExecuted, simulateAnswer } from './fixtures.ts';

type Exec = ReturnType<typeof okExecuted>;
const runOf = (f: (t: Exec) => void = () => undefined): Extract<SuiTestRun, { kind: 'run' }> => {
  const t = okExecuted();
  f(t);
  const s = parseSimulation(simulateAnswer(t));
  const r = agreeSuiRuns({ kind: 'read', checkpoint: 1n, simulation: s }, { kind: 'read', checkpoint: 1n, simulation: s }, false);
  if (r.kind !== 'run') throw new Error(`expected a run, got ${r.kind}`);
  return r;
};
const SUI = '0x2::sui::SUI';
const red = (units: bigint | null, direction: 'out' | 'in' = 'out') => ({
  basis: 'estimate',
  complete: false,
  rows: units === null ? [] : [{ basis: 'estimate', complete: false, direction, chain: 'sui', token: { kind: 'native', symbol: 'SUI', decimals: 9 }, units }],
  permissions: [],
  lines: [{ level: 'danger', code: 'more_leaving' }],
});

describe('a run that is exactly the card: nothing', () => {
  it('the sender −amount −fee, the recipient +amount, the gas coin kept, a new coin to the recipient', () => {
    const r = runOf();
    expect(suiRunFee(r)).toBe(FEE);
    expect(notAsShown(SEND, r)).toBe(false);
    expect(suiTestRunView(SEND, r)).toBe(NO_PREVIEW);
  });

  it('a second gas coin merged away (deleted), and a fee of exactly the budget, are still the card', () => {
    const second = `0x${'12'.repeat(32)}`;
    const send = { ...SEND, gasCoins: [...SEND.gasCoins, { objectId: second, version: 9n, digest: GAS_COIN.digest }] };
    const r = runOf((t) => t.effects!.changedObjects.push({ objectId: second, inputState: 2, inputOwner: { kind: 1, address: USER_ADDRESS }, outputState: 1, idOperation: 3 }));
    expect(notAsShown(send, r)).toBe(false);
    const atBudget = runOf((t) => {
      t.effects!.gasUsed = { computationCost: BigInt(BUDGET), storageCost: 0n, storageRebate: 0n };
      t.balanceChanges[0] = { ...t.balanceChanges[0], amount: String(-(MIST + BigInt(BUDGET))) };
    });
    expect(notAsShown(SEND, atBudget)).toBe(false);
  });

  it('objects that were not the sender’s (an address balance’s field, the recipient’s new coin) are not counted', () => {
    const r = runOf((t) => t.effects!.changedObjects.push({ objectId: '0xacc1', inputOwner: { kind: 2, address: `0x${'0'.repeat(61)}acc` }, outputOwner: { kind: 2, address: `0x${'0'.repeat(61)}acc` }, accumulatorWrite: { address: USER_ADDRESS, operation: 2 } }));
    expect(notAsShown(SEND, r)).toBe(false);
  });
});

describe('anything else: the red "more leaving" line with the SUI row (the fee apart)', () => {
  it('the sender loses more than amount + fee', () => {
    const r = runOf((t) => (t.balanceChanges[0] = { ...t.balanceChanges[0], amount: String(-(MIST + FEE + 7n)) }));
    expect(suiTestRunView(SEND, r)).toEqual(red(MIST + 7n));
  });

  it('a fee past the "Max fee" shown', () => {
    const r = runOf((t) => {
      t.effects!.gasUsed = { computationCost: BigInt(BUDGET) + 1n, storageCost: 0n, storageRebate: 0n };
      t.balanceChanges[0] = { ...t.balanceChanges[0], amount: String(-(MIST + BigInt(BUDGET) + 1n)) };
    });
    expect(suiTestRunView(SEND, r)).toEqual(red(MIST));
  });

  it('the recipient gains other than the amount, or someone else gains', () => {
    expect(notAsShown(SEND, runOf((t) => (t.balanceChanges[1] = { ...t.balanceChanges[1], amount: String(MIST - 1n) })))).toBe(true);
    expect(notAsShown(SEND, runOf((t) => (t.balanceChanges[1] = { ...t.balanceChanges[1], address: `0x${'77'.repeat(32)}` })))).toBe(true);
    expect(notAsShown(SEND, runOf((t) => t.balanceChanges.push({ address: `0x${'77'.repeat(32)}`, coinType: SUI, amount: '1' })))).toBe(true);
  });

  it('another coin moves, or SUI is named as another type', () => {
    const usdc = '0xa1ec7fc00a6f40db9693ad1415d0c193ad3906494428cf252621037bd7117e29::usdc::USDC';
    expect(notAsShown(SEND, runOf((t) => t.balanceChanges.push({ address: USER_ADDRESS, coinType: usdc, amount: '-5' })))).toBe(true);
    expect(notAsShown(SEND, runOf((t) => (t.balanceChanges[0] = { ...t.balanceChanges[0], coinType: usdc })))).toBe(true);
    // Not a SUI row of its own either way: the row is SUI's change only, here none beyond the amount.
    expect(suiTestRunView(SEND, runOf((t) => t.balanceChanges.push({ address: USER_ADDRESS, coinType: usdc, amount: '-5' })))).toEqual(red(MIST));
  });

  it('another object of the sender changes hands, or a gas coin goes to someone else', () => {
    const nft = `0x${'ee'.repeat(32)}`;
    expect(notAsShown(SEND, runOf((t) => t.effects!.changedObjects.push({ objectId: nft, inputOwner: { kind: 1, address: USER_ADDRESS }, outputOwner: { kind: 1, address: RECIPIENT } })))).toBe(true);
    expect(notAsShown(SEND, runOf((t) => t.effects!.changedObjects.push({ objectId: nft, inputOwner: { kind: 1, address: USER_ADDRESS }, outputOwner: { kind: 1, address: USER_ADDRESS } })))).toBe(true);
    expect(notAsShown(SEND, runOf((t) => (t.effects!.changedObjects[0] = { ...t.effects!.changedObjects[0], outputOwner: { kind: 1, address: RECIPIENT } })))).toBe(true);
    expect(notAsShown(SEND, runOf((t) => (t.effects!.changedObjects[0] = { ...t.effects!.changedObjects[0], outputOwner: { kind: 3 } })))).toBe(true);
    // Gone without being deleted (wrapped into another object) is not "merged".
    expect(notAsShown(SEND, runOf((t) => (t.effects!.changedObjects[0] = { ...t.effects!.changedObjects[0], outputOwner: undefined, outputState: 1, idOperation: 1 })))).toBe(true);
    expect(suiTestRunView(SEND, runOf((t) => t.effects!.changedObjects.push({ objectId: nft, inputOwner: { kind: 1, address: USER_ADDRESS }, outputOwner: { kind: 1, address: RECIPIENT } })))).toEqual(red(MIST));
  });

  it('less leaving is not the card either: red, the row "in" when the sender ends up with more', () => {
    const r = runOf((t) => (t.balanceChanges[0] = { ...t.balanceChanges[0], amount: String(-FEE + 3n) }));
    expect(suiTestRunView(SEND, r)).toEqual(red(3n, 'in'));
    expect(suiTestRunView(SEND, runOf((t) => (t.balanceChanges[0] = { ...t.balanceChanges[0], amount: String(-FEE) })))).toEqual(red(null));
  });

  it('a send to the new coin’s id is not confused with the sender', () => {
    expect(notAsShown({ ...SEND, to: NEW_COIN }, runOf())).toBe(true);
  });
});

describe('the other results', () => {
  it('would fail: amber, the funds wording only for funds', () => {
    expect(suiTestRunView(SEND, { kind: 'would_fail', why: 'funds' }).lines).toEqual([{ level: 'warning', code: 'would_fail_funds' }]);
    expect(suiTestRunView(SEND, { kind: 'would_fail', why: 'other', err: 'rejected' }).lines).toEqual([{ level: 'warning', code: 'would_fail' }]);
  });
  it('disagree: amber, no estimate', () => {
    expect(suiTestRunView(SEND, { kind: 'disagree' })).toEqual({ basis: 'estimate', complete: false, rows: [], permissions: [], lines: [{ level: 'warning', code: 'disagree' }] });
  });
  it('unavailable: nothing', () => {
    for (const why of ['timeout', 'network', 'chain', 'stale', 'malformed', 'refused', 'unsupported', 'too_large'] as const) expect(suiTestRunView(SEND, { kind: 'unavailable', why })).toBe(NO_PREVIEW);
  });
});
