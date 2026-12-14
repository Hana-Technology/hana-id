// D1051: `deployConfirmations`, how many confirmations `pnpm deploy:all <env>` asks for: `one` (the database changes
// and the Worker deploy together) or `two` (each on its own, D989's). Optional: absent, `one` on testnet and `two` on
// any other network; `one` is refused off testnet.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { deployConfirmationsOf, deployConfirmationsProblem, manifestPath, manifestSchema } from './index.ts';

const sandbox = (): Record<string, unknown> => JSON.parse(readFileSync(manifestPath('sandbox-dev'), 'utf8')) as Record<string, unknown>;
const messages = (m: unknown): string[] => {
  const r = manifestSchema.safeParse(m);
  return r.success ? [] : r.error.issues.map((i) => i.message);
};

describe('deployConfirmations (D1051)', () => {
  it('is optional; one or two, nothing else', () => {
    expect(manifestSchema.parse(sandbox()).deployConfirmations).toBeUndefined();
    for (const v of ['one', 'two']) expect(messages({ ...sandbox(), deployConfirmations: v })).toEqual([]);
    for (const bad of [1, 2, 'One', 'three', true, null, '']) expect(messages({ ...sandbox(), deployConfirmations: bad }).length, JSON.stringify(bad)).toBeGreaterThan(0);
  });

  it('absent: one on testnet, two on any other network; set: as set', () => {
    expect(deployConfirmationsOf({ network: 'testnet' })).toBe('one');
    expect(deployConfirmationsOf({ network: 'mainnet' })).toBe('two');
    expect(deployConfirmationsOf({ network: 'testnet', deployConfirmations: 'two' })).toBe('two');
    expect(deployConfirmationsOf({ network: 'mainnet', deployConfirmations: 'two' })).toBe('two');
    expect(deployConfirmationsOf(manifestSchema.parse(sandbox()))).toBe('one');
  });

  it('one is refused off testnet', () => {
    expect(deployConfirmationsProblem({ network: 'testnet', deployConfirmations: 'one' })).toBeNull();
    expect(deployConfirmationsProblem({ network: 'mainnet', deployConfirmations: 'two' })).toBeNull();
    expect(deployConfirmationsProblem({ network: 'mainnet' })).toBeNull();
    expect(deployConfirmationsProblem({ network: 'mainnet', deployConfirmations: 'one' })).toMatch(/testnet envs only \(D1051\)/u);
    // Today the schema takes no network but testnet, so such a manifest is refused before this rule is reached.
    expect(messages({ ...sandbox(), network: 'mainnet', deployConfirmations: 'one' }).length).toBeGreaterThan(0);
  });
});
