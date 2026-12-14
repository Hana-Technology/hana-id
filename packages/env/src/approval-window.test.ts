// D1049 (simpler approvals, piece 3): `approvalWindow.rejectMainOnRed`, the manifest switch that makes "Reject" the
// main button on a window with a red box ("Approve anyway" the second): optional, off when absent or false, a strict
// object with a boolean; no checked-in manifest turns it on (it stays off in every env, sandbox-dev included, until
// piece 6 has reviewed that env's pilot partners' programs and tokens, D1007; the Tech Lead's decision of 2026-12-14).
// D1056 (piece 7): `approvalWindow.queueLine`, the line for queued requests, the same way: optional, off when absent or
// false, independent of the other switches; the block still needs one key; off in every checked-in manifest.
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { manifestPath, manifestSchema } from './index.ts';

const sandbox = (): Record<string, unknown> => JSON.parse(readFileSync(manifestPath('sandbox-dev'), 'utf8')) as Record<string, unknown>;
const messages = (m: unknown): string[] => {
  const r = manifestSchema.safeParse(m);
  return r.success ? [] : r.error.issues.map((i) => i.message);
};

describe('approvalWindow.rejectMainOnRed (D1049)', () => {
  it('is optional and off when absent; a strict object with a boolean', () => {
    expect(manifestSchema.parse(sandbox()).approvalWindow).toBeUndefined();
    for (const rejectMainOnRed of [true, false]) {
      expect(messages({ ...sandbox(), approvalWindow: { rejectMainOnRed } })).toEqual([]);
      expect(manifestSchema.parse({ ...sandbox(), approvalWindow: { rejectMainOnRed } }).approvalWindow).toEqual({ rejectMainOnRed });
    }
    for (const bad of [{}, { rejectMainOnRed: 'yes' }, { rejectMainOnRed: 1 }, { rejectMainOnRed: true, extra: 1 }, { enabled: true }, true, 'on', null]) {
      expect(messages({ ...sandbox(), approvalWindow: bad }).length, JSON.stringify(bad)).toBeGreaterThan(0);
    }
  });

  it('no checked-in manifest turns it on (sandbox-dev included)', () => {
    const dir = new URL('../../../envs/', import.meta.url);
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
      const m = JSON.parse(readFileSync(new URL(f, dir), 'utf8')) as { approvalWindow?: { rejectMainOnRed?: unknown } };
      expect(m.approvalWindow?.rejectMainOnRed, f).not.toBe(true);
    }
  });
});

// D1058 (simpler approvals, piece 5): `approvalWindow.simplerConsent`, the manifest switch for the shorter
// automatic-approvals window ("More details"): optional, independent of `rejectMainOnRed`, off in every env at merge.
describe('approvalWindow.simplerConsent (D1058)', () => {
  it('is optional; each switch alone or both, true or false; `{}`, unknown keys and non-booleans refused', () => {
    for (const simplerConsent of [true, false]) {
      expect(messages({ ...sandbox(), approvalWindow: { simplerConsent } })).toEqual([]);
      expect(manifestSchema.parse({ ...sandbox(), approvalWindow: { simplerConsent } }).approvalWindow).toEqual({ simplerConsent });
      for (const rejectMainOnRed of [true, false]) {
        expect(manifestSchema.parse({ ...sandbox(), approvalWindow: { rejectMainOnRed, simplerConsent } }).approvalWindow).toEqual({ rejectMainOnRed, simplerConsent });
      }
    }
    expect(messages({ ...sandbox(), approvalWindow: {} })).toContain('approvalWindow names at least one switch (rejectMainOnRed, simplerConsent, queueLine)');
    for (const bad of [{ simplerConsent: 'yes' }, { simplerConsent: 1 }, { simplerConsent: null }, { simplerConsent: true, extra: 1 }, { simpleConsent: true }, { rejectMainOnRed: true, simplerConsent: 'on' }]) {
      expect(messages({ ...sandbox(), approvalWindow: bad }).length, JSON.stringify(bad)).toBeGreaterThan(0);
    }
  });

  it('no checked-in manifest turns it on (sandbox-dev included: on only after the Tech Lead has seen the screenshots)', () => {
    const dir = new URL('../../../envs/', import.meta.url);
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
      const m = JSON.parse(readFileSync(new URL(f, dir), 'utf8')) as { approvalWindow?: { simplerConsent?: unknown } };
      expect(m.approvalWindow?.simplerConsent, f).not.toBe(true);
    }
  });
});

describe('approvalWindow.queueLine (D1056)', () => {
  it('is optional, a boolean, alone or beside the other switches', () => {
    for (const queueLine of [true, false]) {
      expect(messages({ ...sandbox(), approvalWindow: { queueLine } })).toEqual([]);
      expect(manifestSchema.parse({ ...sandbox(), approvalWindow: { queueLine } }).approvalWindow).toEqual({ queueLine });
      for (const rejectMainOnRed of [true, false]) {
        expect(manifestSchema.parse({ ...sandbox(), approvalWindow: { rejectMainOnRed, queueLine } }).approvalWindow).toEqual({ rejectMainOnRed, queueLine });
      }
      expect(manifestSchema.parse({ ...sandbox(), approvalWindow: { simplerConsent: true, queueLine } }).approvalWindow).toEqual({ simplerConsent: true, queueLine });
    }
    for (const bad of [{}, { queueLine: 'yes' }, { queueLine: 1 }, { queueLine: null }, { queueLine: true, extra: 1 }, { queueLine: true, rejectMainOnRed: 'no' }]) {
      expect(messages({ ...sandbox(), approvalWindow: bad }).length, JSON.stringify(bad)).toBeGreaterThan(0);
    }
  });

  it('no checked-in manifest turns it on (sandbox-dev included)', () => {
    const dir = new URL('../../../envs/', import.meta.url);
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
      const m = JSON.parse(readFileSync(new URL(f, dir), 'utf8')) as { approvalWindow?: { queueLine?: unknown } };
      expect(m.approvalWindow?.queueLine, f).not.toBe(true);
    }
  });
});
