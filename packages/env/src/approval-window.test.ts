// D1049 (simpler approvals, piece 3): `approvalWindow.rejectMainOnRed`, the manifest switch that makes "Reject" the
// main button on a window with a red box ("Approve anyway" the second): optional, off when absent or false, a strict
// object with a boolean; no checked-in manifest turns it on (it stays off in every env, sandbox-dev included, until
// piece 6 has reviewed that env's pilot partners' programs and tokens, D1007; the Tech Lead's decision of 2026-12-14).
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
