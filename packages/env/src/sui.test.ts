// Manifest `sui` (D1095, Sui phase 1): the switch for the Sui row, its schema and rules. Off in every checked-in
// manifest until the Tech Lead approves the wording; every case here adds it to a copy in memory.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadEnv, manifestPath, manifestSchema, repoRoot, suiDevEnvProblem, suiEndpoints, suiGraphqlUrlProblem, suiOrigins, suiProblems, type SuiBlock } from './index.ts';

const raw = (): Record<string, unknown> => JSON.parse(readFileSync(manifestPath('sandbox-dev'), 'utf8')) as Record<string, unknown>;
const messages = (m: unknown): string[] => {
  const r = manifestSchema.safeParse(m);
  return r.success ? [] : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
};
const ONE: SuiBlock = { network: 'testnet', graphql: 'https://graphql.testnet.sui.io/graphql' };
const TWO: SuiBlock = { ...ONE, graphqlFallback: 'https://sui-testnet.example.org/graphql' };
const problems = (sui: SuiBlock, name = 'sandbox-dev', network = 'testnet') => suiProblems({ name, network, sui }).map((p) => p.message);

describe('sui: the switch, off when absent', () => {
  it('no checked-in manifest has it', () => {
    const names = readdirSync(join(repoRoot, 'envs')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
    expect(names.length).toBeGreaterThan(0);
    for (const n of names) {
      expect(loadEnv(n).sui, n).toBeUndefined();
      expect(JSON.stringify(JSON.parse(readFileSync(manifestPath(n), 'utf8'))), n).not.toContain('"sui"');
    }
  });

  it('sandbox-dev parses with one provider or two, and beside Solana', () => {
    expect(messages({ ...raw(), sui: ONE })).toEqual([]);
    expect(messages({ ...raw(), sui: TWO })).toEqual([]);
    expect(messages({ ...raw(), sui: ONE, solana: { network: 'devnet', rpc: 'https://api.devnet.solana.com' } })).toEqual([]);
  });

  it('a local env may use a loopback provider; two of one company are fine there', () => {
    expect(problems({ network: 'testnet', graphql: 'http://127.0.0.1:9125/graphql' }, 'local-e2e')).toEqual([]);
    expect(problems({ network: 'testnet', graphql: 'http://127.0.0.1:9125/graphql', graphqlFallback: 'http://127.0.0.1:9126/graphql' }, 'local-e2e')).toEqual([]);
  });
});

describe('sui: refused', () => {
  it('outside testnet, and outside local*/sandbox* envs', () => {
    expect(problems(ONE, 'sandbox-dev', 'mainnet')).toEqual(['sui is testnet only (network mainnet)']);
    expect(problems(ONE, 'staging')).toEqual(['sui is for a testnet dev env (local*, sandbox*) only: switching Sui on for staging needs its own decision first']);
    expect(suiDevEnvProblem({ name: 'staging', network: 'testnet', sui: ONE })).toMatch(/local\*\/sandbox\* envs only/u);
    expect(suiDevEnvProblem({ name: 'sandbox-dev', network: 'mainnet', sui: ONE })).toMatch(/testnet only/u);
    expect(suiDevEnvProblem({ name: 'sandbox-dev', network: 'testnet', sui: ONE })).toBeNull();
    expect(suiDevEnvProblem({ name: 'staging', network: 'testnet' })).toBeNull();
  });

  it('a network other than testnet, an unknown key, a missing endpoint', () => {
    for (const network of ['mainnet', 'devnet', 'localnet']) expect(messages({ ...raw(), sui: { ...ONE, network } }).join('\n')).toMatch(/sui\.network/u);
    expect(messages({ ...raw(), sui: { ...ONE, chainIdentifier: 'x' } }).join('\n')).toMatch(/sui/u);
    expect(messages({ ...raw(), sui: { ...ONE, rpc: 'https://fullnode.testnet.sui.io' } }).join('\n')).toMatch(/sui/u);
    expect(messages({ ...raw(), sui: { network: 'testnet' } }).join('\n')).toMatch(/sui\.graphql/u);
  });

  it.each([
    ['http://graphql.testnet.sui.io/graphql', /https/u],
    ['https://user:pw@graphql.testnet.sui.io/graphql', /credentials/u],
    ['https://graphql.testnet.sui.io', /path \/graphql/u],
    ['https://graphql.testnet.sui.io/', /path \/graphql/u],
    ['https://graphql.testnet.sui.io/graphql/', /path \/graphql/u],
    ['https://graphql.testnet.sui.io/v1/graphql', /path \/graphql/u],
    ['https://graphql.testnet.sui.io/graphql?api-key=x', /path \/graphql|query/u],
    ['https://graphql.testnet.sui.io/graphql#x', /path \/graphql|fragment/u],
    ['https://127.0.0.1/graphql', /loopback|IP/u],
    ['https://localhost/graphql', /loopback|DNS/u],
  ])('an unusable endpoint %s', (graphql, why) => {
    expect(problems({ network: 'testnet', graphql }).join('\n')).toMatch(why);
    expect(problems({ ...ONE, graphqlFallback: graphql }).join('\n')).toMatch(why);
  });

  it('the URL rule alone', () => {
    expect(suiGraphqlUrlProblem('https://graphql.testnet.sui.io/graphql', false)).toBeNull();
    expect(suiGraphqlUrlProblem('not a url', false)).toBe('is not a URL');
    expect(suiGraphqlUrlProblem('https://graphql.testnet.sui.io/GRAPHQL', false)).toMatch(/path/u);
  });

  it('a second endpoint of the same origin, or (outside local*) the same company', () => {
    expect(problems({ ...ONE, graphqlFallback: 'https://graphql.testnet.sui.io/graphql' })).toEqual(['sui.graphqlFallback must be another endpoint (origin) than graphql: the vault asks both and compares their answers']);
    expect(problems({ ...ONE, graphqlFallback: 'https://other.sui.io/graphql' })).toEqual(['sui.graphqlFallback must be another provider (registrable domain) than graphql outside local* envs (both are https://sui.io)']);
  });
});

describe('sui: what the generators read', () => {
  it('the endpoints in order, and the CSP origins sorted, each once', () => {
    expect(suiEndpoints(ONE)).toEqual(['https://graphql.testnet.sui.io/graphql']);
    expect(suiEndpoints(TWO)).toEqual(['https://graphql.testnet.sui.io/graphql', 'https://sui-testnet.example.org/graphql']);
    expect(suiOrigins(undefined)).toEqual([]);
    expect(suiOrigins(TWO)).toEqual(['https://graphql.testnet.sui.io', 'https://sui-testnet.example.org']);
  });
});
