// D1049 (simpler approvals, piece 3): `approvalWindow.rejectMainOnRed`, the manifest switch that makes "Reject" the
// main button on a window with a red box ("Approve anyway" the second): optional, off when absent or false, a strict
// object with a boolean.
// D1056 (piece 7): `approvalWindow.queueLine`, the line for queued requests, the same way: optional, off when absent or
// false, independent of the other switches; the block still needs one key.
// D1070 (the Tech Lead, 2026-12-15): `simplerConsent` and `queueLine` on for sandbox-dev only; `rejectMainOnRed` stays
// off in every checked-in manifest, sandbox-dev included, until piece 6 (D1049).
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { approvalWindowProblems, manifestPath, manifestSchema } from './index.ts';

/** sandbox-dev's manifest without its `approvalWindow` block (D1070 turned it on there), as the base for the cases. */
const sandbox = (): Record<string, unknown> => {
  const { approvalWindow: _w, ...rest } = JSON.parse(readFileSync(manifestPath('sandbox-dev'), 'utf8')) as Record<string, unknown>;
  return rest;
};
type Switch = 'rejectMainOnRed' | 'simplerConsent' | 'queueLine' | 'reviewedPrograms';
/** D1070: the switch is on in sandbox-dev's checked-in manifest and in no other. */
function onOnlyInSandboxDev(key: Switch): void {
  const dir = new URL('../../../envs/', import.meta.url);
  const files = readdirSync(dir).filter((x) => x.endsWith('.json'));
  expect(files).toContain('sandbox-dev.json');
  for (const f of files) {
    const m = JSON.parse(readFileSync(new URL(f, dir), 'utf8')) as { approvalWindow?: Partial<Record<Switch, unknown>> };
    if (f === 'sandbox-dev.json') expect(m.approvalWindow?.[key], f).toBe(true);
    else expect(m.approvalWindow?.[key], f).not.toBe(true);
  }
  expect(manifestSchema.parse(JSON.parse(readFileSync(manifestPath('sandbox-dev'), 'utf8'))).approvalWindow?.[key]).toBe(true);
}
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

  it('no checked-in manifest turns it on (sandbox-dev included: off until piece 6, D1049 as kept by D1070)', () => {
    const dir = new URL('../../../envs/', import.meta.url);
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
      const m = JSON.parse(readFileSync(new URL(f, dir), 'utf8')) as { approvalWindow?: { rejectMainOnRed?: unknown } };
      expect(m.approvalWindow?.rejectMainOnRed, f).not.toBe(true);
    }
  });
});

// D1058 (simpler approvals, piece 5): `approvalWindow.simplerConsent`, the manifest switch for the shorter
// automatic-approvals window ("More details"): optional, independent of `rejectMainOnRed`, off in every env at merge (on for sandbox-dev since D1070).
describe('approvalWindow.simplerConsent (D1058)', () => {
  it('is optional; each switch alone or both, true or false; `{}`, unknown keys and non-booleans refused', () => {
    for (const simplerConsent of [true, false]) {
      expect(messages({ ...sandbox(), approvalWindow: { simplerConsent } })).toEqual([]);
      expect(manifestSchema.parse({ ...sandbox(), approvalWindow: { simplerConsent } }).approvalWindow).toEqual({ simplerConsent });
      for (const rejectMainOnRed of [true, false]) {
        expect(manifestSchema.parse({ ...sandbox(), approvalWindow: { rejectMainOnRed, simplerConsent } }).approvalWindow).toEqual({ rejectMainOnRed, simplerConsent });
      }
    }
    expect(messages({ ...sandbox(), approvalWindow: {} })).toContain('approvalWindow names at least one switch (rejectMainOnRed, simplerConsent, queueLine, reviewedPrograms, earlyLayout, logos)');
    for (const bad of [{ simplerConsent: 'yes' }, { simplerConsent: 1 }, { simplerConsent: null }, { simplerConsent: true, extra: 1 }, { simpleConsent: true }, { rejectMainOnRed: true, simplerConsent: 'on' }]) {
      expect(messages({ ...sandbox(), approvalWindow: bad }).length, JSON.stringify(bad)).toBeGreaterThan(0);
    }
  });

  it('on in sandbox-dev only (D1070); no other checked-in manifest turns it on', () => {
    onOnlyInSandboxDev('simplerConsent');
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

  it('on in sandbox-dev only (D1070); no other checked-in manifest turns it on', () => {
    onOnlyInSandboxDev('queueLine');
  });
});

// D1078 (simpler approvals piece 6, piece C): `approvalWindow.reviewedPrograms`, Journear's reviewed program calls in
// the approval window: optional, independent of the others, off in every env at merge (sandbox-dev included).
describe('approvalWindow.reviewedPrograms (D1078)', () => {
  it('is optional, a boolean, alone or beside the other switches', () => {
    for (const reviewedPrograms of [true, false]) {
      expect(messages({ ...sandbox(), approvalWindow: { reviewedPrograms } })).toEqual([]);
      expect(manifestSchema.parse({ ...sandbox(), approvalWindow: { reviewedPrograms } }).approvalWindow).toEqual({ reviewedPrograms });
      expect(manifestSchema.parse({ ...sandbox(), approvalWindow: { rejectMainOnRed: true, simplerConsent: true, queueLine: true, reviewedPrograms } }).approvalWindow).toEqual({ rejectMainOnRed: true, simplerConsent: true, queueLine: true, reviewedPrograms });
    }
    for (const bad of [{ reviewedPrograms: 'yes' }, { reviewedPrograms: 1 }, { reviewedPrograms: null }, { reviewedPrograms: true, extra: 1 }, { reviewedProgram: true }]) {
      expect(messages({ ...sandbox(), approvalWindow: bad }).length, JSON.stringify(bad)).toBeGreaterThan(0);
    }
  });

  it('no checked-in manifest turns it on (sandbox-dev included: off at merge, D1078)', () => {
    const dir = new URL('../../../envs/', import.meta.url);
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
      const m = JSON.parse(readFileSync(new URL(f, dir), 'utf8')) as { approvalWindow?: { reviewedPrograms?: unknown } };
      expect(m.approvalWindow?.reviewedPrograms, f).not.toBe(true);
    }
  });
});

// D1245: `approvalWindow.earlyLayout`, the window's layout while the wallet loads: off in every env at merge. It goes
// live only after Sodax's testing period, so sandbox-dev's manifest must not have it on.
describe('approvalWindow.earlyLayout (D1245)', () => {
  it('is optional, a boolean, alone or beside the other switches', () => {
    for (const earlyLayout of [true, false]) {
      expect(messages({ ...sandbox(), approvalWindow: { earlyLayout } })).toEqual([]);
      expect(manifestSchema.parse({ ...sandbox(), approvalWindow: { earlyLayout } }).approvalWindow).toEqual({ earlyLayout });
      expect(manifestSchema.parse({ ...sandbox(), approvalWindow: { simplerConsent: true, queueLine: true, earlyLayout } }).approvalWindow).toEqual({ simplerConsent: true, queueLine: true, earlyLayout });
    }
    for (const bad of [{ earlyLayout: 'yes' }, { earlyLayout: 1 }, { earlyLayout: null }, { earlyLayout: true, extra: 1 }, { earlyLayouts: true }]) {
      expect(messages({ ...sandbox(), approvalWindow: bad }).length, JSON.stringify(bad)).toBeGreaterThan(0);
    }
  });

  it('no checked-in manifest turns it on (sandbox-dev included, until Sodax’s testing period is over)', () => {
    const dir = new URL('../../../envs/', import.meta.url);
    const files = readdirSync(dir).filter((x) => x.endsWith('.json'));
    expect(files).toContain('sandbox-dev.json');
    for (const f of files) {
      const m = JSON.parse(readFileSync(new URL(f, dir), 'utf8')) as { approvalWindow?: { earlyLayout?: unknown } };
      expect(m.approvalWindow?.earlyLayout, f).not.toBe(true);
    }
  });
});

// D1244: `approvalWindow.logos`, the coin and network logos and what came with them: off in every env. It goes live only
// after Sodax's testing period, so sandbox-dev's manifest must not have it on.
describe('approvalWindow.logos (D1244)', () => {
  it('is optional, a boolean, alone or beside the other switches', () => {
    for (const logos of [true, false]) {
      expect(messages({ ...sandbox(), approvalWindow: { logos } })).toEqual([]);
      expect(manifestSchema.parse({ ...sandbox(), approvalWindow: { logos } }).approvalWindow).toEqual({ logos });
      expect(manifestSchema.parse({ ...sandbox(), approvalWindow: { simplerConsent: true, queueLine: true, logos } }).approvalWindow).toEqual({ simplerConsent: true, queueLine: true, logos });
    }
    for (const bad of [{ logos: 'yes' }, { logos: 1 }, { logos: null }, { logos: true, extra: 1 }, { logo: true }]) {
      expect(messages({ ...sandbox(), approvalWindow: bad }).length, JSON.stringify(bad)).toBeGreaterThan(0);
    }
  });

  it('no checked-in manifest turns it on (sandbox-dev included, until Sodax’s testing period is over)', () => {
    const dir = new URL('../../../envs/', import.meta.url);
    const files = readdirSync(dir).filter((x) => x.endsWith('.json'));
    expect(files).toContain('sandbox-dev.json');
    for (const f of files) {
      const m = JSON.parse(readFileSync(new URL(f, dir), 'utf8')) as { approvalWindow?: { logos?: unknown } };
      expect(m.approvalWindow?.logos, f).not.toBe(true);
    }
  });
});

// Security review of PR 412: the schema itself, not only the checked-in manifests, keeps the switches to testnet dev
// envs (`local*`, `sandbox*`), as other dev-only switches are kept.
describe('approvalWindow outside a testnet dev env', () => {
  const keys = ['rejectMainOnRed', 'simplerConsent', 'queueLine', 'reviewedPrograms', 'earlyLayout', 'logos'] as const;
  const message = (k: string, name: string, network: string) => `approvalWindow.${k} is for a testnet dev env (local*, sandbox*) only: turning it on for ${name} on ${network} needs its own decision first`;

  it('each switch on is refused on mainnet and on a non-dev testnet env, with one message each', () => {
    for (const k of keys) {
      expect(approvalWindowProblems({ name: 'prod', network: 'mainnet', approvalWindow: { [k]: true } })).toEqual([message(k, 'prod', 'mainnet')]);
      expect(approvalWindowProblems({ name: 'sandbox-dev', network: 'mainnet', approvalWindow: { [k]: true } })).toEqual([message(k, 'sandbox-dev', 'mainnet')]);
      expect(approvalWindowProblems({ name: 'staging', network: 'testnet', approvalWindow: { [k]: true } })).toEqual([message(k, 'staging', 'testnet')]);
    }
    expect(approvalWindowProblems({ name: 'prod', network: 'mainnet', approvalWindow: { rejectMainOnRed: true, simplerConsent: true, queueLine: true, reviewedPrograms: true, earlyLayout: true, logos: true } })).toHaveLength(6);
  });

  it('through the schema: a non-dev name with a switch on is refused; the same manifest renamed sandbox-* or local-* passes', () => {
    const base = sandbox();
    for (const k of keys) {
      expect(messages({ ...base, name: 'staging', approvalWindow: { [k]: true } })).toContain(message(k, 'staging', 'testnet'));
      expect(messages({ ...base, name: 'sandbox-other', approvalWindow: { [k]: true } }).filter((x) => x.startsWith('approvalWindow'))).toEqual([]);
    }
  });

  it('allowed: a testnet dev env with any switch, and false or absent anywhere', () => {
    for (const name of ['sandbox-dev', 'local-e2e']) expect(approvalWindowProblems({ name, network: 'testnet', approvalWindow: { rejectMainOnRed: true, simplerConsent: true, queueLine: true, reviewedPrograms: true, earlyLayout: true, logos: true } })).toEqual([]);
    expect(approvalWindowProblems({ name: 'prod', network: 'mainnet', approvalWindow: { rejectMainOnRed: false, simplerConsent: false, queueLine: false } })).toEqual([]);
    expect(approvalWindowProblems({ name: 'prod', network: 'mainnet' })).toEqual([]);
  });
});
