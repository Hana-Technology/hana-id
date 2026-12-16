// Manifest `solana` (D1095, Solana phase 1): the switch for the Solana row, its schema and rules. Off in every
// checked-in manifest until the Tech Lead approves the wording; every case here adds it to a copy in memory.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadEnv, manifestPath, manifestSchema, repoRoot, solanaDevEnvProblem, solanaEndpoints, solanaOrigins, solanaProblems, type SolanaBlock } from './index.ts';

const raw = (): Record<string, unknown> => JSON.parse(readFileSync(manifestPath('sandbox-dev'), 'utf8')) as Record<string, unknown>;
const messages = (m: unknown): string[] => {
  const r = manifestSchema.safeParse(m);
  return r.success ? [] : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
};
const ONE: SolanaBlock = { network: 'devnet', rpc: 'https://api.devnet.solana.com' };
const TWO: SolanaBlock = { network: 'devnet', rpc: 'https://api.devnet.solana.com', rpcFallback: 'https://solana-devnet.gateway.tatum.io' };
const problems = (solana: SolanaBlock, name = 'sandbox-dev', network = 'testnet') => solanaProblems({ name, network, solana }).map((p) => p.message);

describe('solana: the switch, off when absent', () => {
  it('no checked-in manifest has it', () => {
    const names = readdirSync(join(repoRoot, 'envs')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
    expect(names.length).toBeGreaterThan(0);
    for (const n of names) {
      expect(loadEnv(n).solana, n).toBeUndefined();
      expect(JSON.stringify(JSON.parse(readFileSync(manifestPath(n), 'utf8'))), n).not.toContain('"solana"');
    }
  });

  it('sandbox-dev parses with one provider or two', () => {
    expect(messages({ ...raw(), solana: ONE })).toEqual([]);
    expect(messages({ ...raw(), solana: TWO })).toEqual([]);
  });

  it('a local env may use a loopback provider; two of one company are fine there', () => {
    expect(problems({ network: 'devnet', rpc: 'http://127.0.0.1:8899' }, 'local-e2e')).toEqual([]);
    expect(problems({ network: 'devnet', rpc: 'http://127.0.0.1:8899', rpcFallback: 'http://127.0.0.1:8900' }, 'local-e2e')).toEqual([]);
  });
});

describe('solana: refused', () => {
  it('outside testnet, and outside local*/sandbox* envs', () => {
    expect(problems(ONE, 'sandbox-dev', 'mainnet')).toEqual(['solana is testnet only (network mainnet)']);
    expect(problems(ONE, 'staging')).toEqual(['solana is for a testnet dev env (local*, sandbox*) only: switching Solana on for staging needs its own decision first']);
    expect(solanaDevEnvProblem({ name: 'staging', network: 'testnet', solana: ONE })).toMatch(/local\*\/sandbox\* envs only/u);
    expect(solanaDevEnvProblem({ name: 'sandbox-dev', network: 'mainnet', solana: ONE })).toMatch(/testnet only/u);
    expect(solanaDevEnvProblem({ name: 'sandbox-dev', network: 'testnet', solana: ONE })).toBeNull();
    expect(solanaDevEnvProblem({ name: 'staging', network: 'testnet' })).toBeNull();
  });

  it('a network other than devnet, an unknown key, a missing rpc', () => {
    expect(messages({ ...raw(), solana: { ...ONE, network: 'mainnet-beta' } }).join('\n')).toMatch(/solana\.network/u);
    expect(messages({ ...raw(), solana: { ...ONE, network: 'testnet' } }).join('\n')).toMatch(/solana\.network/u);
    expect(messages({ ...raw(), solana: { ...ONE, genesisHash: 'x' } }).join('\n')).toMatch(/solana/u);
    expect(messages({ ...raw(), solana: { network: 'devnet' } }).join('\n')).toMatch(/solana\.rpc/u);
  });

  it.each([
    ['http://api.devnet.solana.com', /https/u],
    ['https://user:pw@api.devnet.solana.com', /credentials/u],
    ['https://solana-devnet.api.onfinality.io/public', /no path/u],
    ['https://api.devnet.solana.com/?api-key=x', /query/u],
    ['https://127.0.0.1', /loopback|IP/u],
    ['https://localhost', /loopback|DNS/u],
  ])('an unusable endpoint %s', (rpc, why) => {
    expect(problems({ network: 'devnet', rpc }).join('\n')).toMatch(why);
    expect(problems({ ...ONE, rpcFallback: rpc }).join('\n')).toMatch(why);
  });

  it('a second endpoint of the same origin, or (outside local*) the same company', () => {
    expect(problems({ ...ONE, rpcFallback: 'https://api.devnet.solana.com' })).toEqual(['solana.rpcFallback must be another endpoint (origin) than rpc: the vault asks both and compares their answers']);
    expect(problems({ ...ONE, rpcFallback: 'https://other.solana.com' })).toEqual(['solana.rpcFallback must be another provider (registrable domain) than rpc outside local* envs (both are https://solana.com)']);
  });
});

describe('solana: what the generators read', () => {
  it('the endpoints in order, and the CSP origins sorted, each once', () => {
    expect(solanaEndpoints(ONE)).toEqual(['https://api.devnet.solana.com']);
    expect(solanaEndpoints(TWO)).toEqual(['https://api.devnet.solana.com', 'https://solana-devnet.gateway.tatum.io']);
    expect(solanaOrigins(undefined)).toEqual([]);
    expect(solanaOrigins({ ...TWO, rpc: 'https://z.example.org', rpcFallback: 'https://a.example.net' })).toEqual(['https://a.example.net', 'https://z.example.org']);
  });
});
