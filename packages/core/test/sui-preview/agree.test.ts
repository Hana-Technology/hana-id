// The Sui test run's agreement rule (the Sui phase 2 plan's 2.3): every row, as a pure function.
import { describe, expect, it } from 'vitest';
import { SUI_FUNDS_ERROR_KINDS, SUI_MAX_CHECKPOINT_GAP, agreeSuiRuns, suiFailWhy } from '../../src/sui-preview/agree.ts';
import { parseSimulation, type SuiSimulation } from '../../src/sui-preview/messages.ts';
import type { SuiProviderRead } from '../../src/sui-preview/types.ts';
import { okExecuted, simulateAnswer } from './fixtures.ts';

const OK = parseSimulation(simulateAnswer());
const read = (simulation: SuiSimulation = OK, checkpoint = 1000n): SuiProviderRead => ({ kind: 'read', checkpoint, simulation });
const fails = (err: string): SuiSimulation => ({ ok: false, err });
const changed = (f: (t: ReturnType<typeof okExecuted>) => void): SuiSimulation => {
  const t = okExecuted();
  f(t);
  return parseSimulation(simulateAnswer(t));
};

describe('agreeSuiRuns', () => {
  it('either unavailable: unavailable, with its reason (one answer alone is never shown)', () => {
    for (const why of ['timeout', 'network', 'refused', 'malformed', 'chain', 'unsupported', 'too_large'] as const) {
      expect(agreeSuiRuns({ kind: 'unavailable', why }, read(), false)).toEqual({ kind: 'unavailable', why });
      expect(agreeSuiRuns(read(), { kind: 'unavailable', why }, true)).toEqual({ kind: 'unavailable', why });
    }
  });

  it('checkpoints more than 60 apart: unavailable (stale); 60 is fine, either way round', () => {
    expect(SUI_MAX_CHECKPOINT_GAP).toBe(60n);
    expect(agreeSuiRuns(read(OK, 1000n), read(OK, 1061n), false)).toEqual({ kind: 'unavailable', why: 'stale' });
    expect(agreeSuiRuns(read(OK, 1061n), read(OK, 1000n), false)).toEqual({ kind: 'unavailable', why: 'stale' });
    expect(agreeSuiRuns(read(OK, 1000n), read(OK, 1060n), false).kind).toBe('run');
  });

  it('one fails, the other succeeds: one retry, then disagree', () => {
    expect(agreeSuiRuns(read(fails('rejected')), read(), false)).toEqual({ kind: 'retry' });
    expect(agreeSuiRuns(read(), read(fails('effects:8:0')), false)).toEqual({ kind: 'retry' });
    expect(agreeSuiRuns(read(fails('rejected')), read(), true)).toEqual({ kind: 'disagree' });
  });

  it('both fail: would fail; for funds only when both name the same funds error', () => {
    expect(agreeSuiRuns(read(fails('effects:8:0')), read(fails('effects:8:0')), false)).toEqual({ kind: 'would_fail', why: 'funds', err: 'effects:8:0' });
    expect(agreeSuiRuns(read(fails('effects:41:-')), read(fails('effects:41:-')), false)).toEqual({ kind: 'would_fail', why: 'funds', err: 'effects:41:-' });
    expect(agreeSuiRuns(read(fails('effects:8:0')), read(fails('effects:8:1')), false)).toEqual({ kind: 'would_fail', why: 'other' });
    expect(agreeSuiRuns(read(fails('effects:8:0')), read(fails('rejected')), false)).toEqual({ kind: 'would_fail', why: 'other' });
    expect(agreeSuiRuns(read(fails('rejected')), read(fails('rejected')), true)).toEqual({ kind: 'would_fail', why: 'other', err: 'rejected' });
    expect(agreeSuiRuns(read(fails('effects:1:0')), read(fails('effects:1:0')), false)).toEqual({ kind: 'would_fail', why: 'other', err: 'effects:1:0' });
  });

  it('the funds kinds are INSUFFICIENT_COIN_BALANCE and INSUFFICIENT_FUNDS_FOR_WITHDRAW only', () => {
    expect(SUI_FUNDS_ERROR_KINDS).toEqual([8, 41]);
    expect(suiFailWhy('effects:8:0')).toBe('funds');
    expect(suiFailWhy('effects:1:0')).toBe('other');
    expect(suiFailWhy('rejected')).toBe('other');
    expect(suiFailWhy('effects:80:0')).toBe('other');
  });

  it('both succeed alike: the run (the order of the lists carries no meaning)', () => {
    const reversed = changed((t) => {
      t.balanceChanges = [...t.balanceChanges].reverse();
      t.effects!.changedObjects = [...t.effects!.changedObjects].reverse();
    });
    const r = agreeSuiRuns(read(), read(reversed), false);
    expect(r.kind).toBe('run');
    if (r.kind === 'run' && OK.ok) {
      expect(r.epoch).toBe(1315n);
      expect(r.balanceChanges).toEqual(OK.balanceChanges);
    }
    // One gives the digest and the other doesn't: still the run.
    expect(agreeSuiRuns(read(), read(changed((t) => delete t.digest)), false).kind).toBe('run');
  });

  it.each([
    ['another epoch', (t: ReturnType<typeof okExecuted>) => (t.effects!.epoch = 1316n)],
    ['other gas used', (t: ReturnType<typeof okExecuted>) => (t.effects!.gasUsed = { ...t.effects!.gasUsed, computationCost: 1n })],
    ['another balance change', (t: ReturnType<typeof okExecuted>) => (t.balanceChanges[1] = { ...t.balanceChanges[1], amount: '1' })],
    ['one balance change more', (t: ReturnType<typeof okExecuted>) => t.balanceChanges.push({ address: `0x${'99'.repeat(32)}`, coinType: '0x2::sui::SUI', amount: '0' })],
    ['another changed object', (t: ReturnType<typeof okExecuted>) => (t.effects!.changedObjects[1] = { ...t.effects!.changedObjects[1], outputVersion: 7n })],
    ['another digest', (t: ReturnType<typeof okExecuted>) => (t.digest = 'other')],
  ])('both succeed but with %s: one retry, then disagree', (_n, f) => {
    const other = changed(f);
    expect(agreeSuiRuns(read(), read(other), false)).toEqual({ kind: 'retry' });
    expect(agreeSuiRuns(read(), read(other), true)).toEqual({ kind: 'disagree' });
  });
});
