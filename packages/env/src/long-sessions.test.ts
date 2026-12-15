// D1008: `longSessions.enabled`, the manifest switch for sessions of up to 7 days: optional, off when absent, refused
// by the schema on any network but testnet, and by the generators on a testnet env that is not local*/sandbox*
// (D1074). Of the checked-in manifests exactly sandbox-dev turns it on (D1074, 2026-12-15: its API of that build is
// deployed and its contract is layout v7, with v6's 7-day cap: docs/operations.md "Longer sessions").
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { longSessionsDevEnvProblem, longSessionsProblem, manifestPath, manifestSchema } from './index.ts';

const sandbox = (): Record<string, unknown> => JSON.parse(readFileSync(manifestPath('sandbox-dev'), 'utf8')) as Record<string, unknown>;
const messages = (m: unknown): string[] => {
  const r = manifestSchema.safeParse(m);
  return r.success ? [] : r.error.issues.map((i) => i.message);
};

describe('longSessions.enabled (D1008)', () => {
  it('is optional and off when absent; a strict object with a boolean', () => {
    const { longSessions: _on, ...without } = sandbox();
    expect(manifestSchema.parse(without).longSessions).toBeUndefined();
    for (const enabled of [true, false]) expect(messages({ ...sandbox(), longSessions: { enabled } })).toEqual([]);
    for (const bad of [{ enabled: 'yes' }, { enabled: 1 }, {}, { enabled: true, extra: 1 }, true, 'on']) expect(messages({ ...sandbox(), longSessions: bad }).length, JSON.stringify(bad)).toBeGreaterThan(0);
  });

  it('is refused on any network but testnet, naming the decision it needs', () => {
    expect(longSessionsProblem({ network: 'testnet', longSessions: { enabled: true } })).toBeNull();
    expect(longSessionsProblem({ network: 'mainnet', longSessions: { enabled: false } })).toBeNull();
    expect(longSessionsProblem({ network: 'mainnet' })).toBeNull();
    expect(longSessionsProblem({ network: 'mainnet', longSessions: { enabled: true } })).toMatch(/testnet only \(D1008\).*its own decision/u);
    // Today the schema takes no network but testnet at all, so a mainnet manifest is refused before this rule is
    // reached; the rule is in the schema's own checks for the day the network list grows.
    expect(messages({ ...sandbox(), network: 'mainnet', longSessions: { enabled: true } }).length).toBeGreaterThan(0);
  });

  it('D1074: outside local* and sandbox* envs it is refused by the generators (longSessionsDevEnvProblem), naming the decision it needs', () => {
    for (const name of ['local', 'local-e2e', 'sandbox-dev', 'sandbox-x']) expect(longSessionsDevEnvProblem({ name, longSessions: { enabled: true } }), name).toBeNull();
    for (const name of ['staging', 'prod-testnet', 'testnet-sandbox', 'dev']) {
      expect(longSessionsDevEnvProblem({ name, longSessions: { enabled: true } }), name).toMatch(/local\*\/sandbox\* envs only \(D1074\).*its own decision/u);
      expect(longSessionsDevEnvProblem({ name, longSessions: { enabled: false } }), name).toBeNull();
      expect(longSessionsDevEnvProblem({ name }), name).toBeNull();
    }
  });

  it('D1074: of the checked-in manifests exactly sandbox-dev turns it on', () => {
    const dir = new URL('../../../envs/', import.meta.url);
    const on = readdirSync(dir)
      .filter((x) => x.endsWith('.json'))
      .filter((f) => (JSON.parse(readFileSync(new URL(f, dir), 'utf8')) as { longSessions?: { enabled?: boolean } }).longSessions?.enabled === true);
    expect(on).toEqual(['sandbox-dev.json']);
    expect(manifestSchema.parse(sandbox()).longSessions).toEqual({ enabled: true });
  });
});
