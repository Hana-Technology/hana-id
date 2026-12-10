// D1008: `longSessions.enabled`, the manifest switch for sessions of up to 7 days: optional, off when absent, refused
// on any network but testnet; no checked-in manifest turns it on (an env turns it on only after its API of that build
// is deployed and its contract is layout v6: docs/operations.md "Longer sessions").
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { longSessionsProblem, manifestPath, manifestSchema } from './index.ts';

const sandbox = (): Record<string, unknown> => JSON.parse(readFileSync(manifestPath('sandbox-dev'), 'utf8')) as Record<string, unknown>;
const messages = (m: unknown): string[] => {
  const r = manifestSchema.safeParse(m);
  return r.success ? [] : r.error.issues.map((i) => i.message);
};

describe('longSessions.enabled (D1008)', () => {
  it('is optional and off when absent; a strict object with a boolean', () => {
    expect(manifestSchema.parse(sandbox()).longSessions).toBeUndefined();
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

  it('no checked-in manifest turns it on', () => {
    const dir = new URL('../../../envs/', import.meta.url);
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) expect((JSON.parse(readFileSync(new URL(f, dir), 'utf8')) as { longSessions?: { enabled?: boolean } }).longSessions?.enabled, f).not.toBe(true);
  });
});
