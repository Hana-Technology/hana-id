// Manifest `solana` (D1095, Solana phase 1): the switch for the Solana row, its schema and rules. Off in every
// checked-in manifest until the Tech Lead approves the wording; every case here adds it to a copy in memory.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadEnv, manifestPath, manifestSchema, repoRoot, solanaDevEnvProblem, solanaEndpoints, solanaOrigins, solanaPreviewOrigins, solanaPreviewUrlProblem, solanaProblems, type SolanaBlock } from './index.ts';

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
    expect(problems(TWO, 'sandbox-dev', 'mainnet')).toEqual(['solana is testnet only (network mainnet)']);
    expect(problems(TWO, 'staging')).toEqual(['solana is for a testnet dev env (local*, sandbox*) only: switching Solana on for staging needs its own decision first']);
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

// Row 7.24 of docs/mainnet-readiness.md, written now (D1104 point 6): no env outside local*/sandbox* may have the block
// today, so these rules wait for the day one does; they must already hold then.
describe('solana: two providers from two companies outside local*/sandbox* envs (row 7.24)', () => {
  const RULE = 'solana.rpcFallback is required outside local*/sandbox* envs: two providers from two companies must vouch that a transaction is on devnet, never one (docs/mainnet-readiness.md row 7.24)';

  it('one provider alone is refused there, on any network', () => {
    expect(problems(ONE, 'staging')).toContain(RULE);
    expect(problems(ONE, 'production', 'mainnet')).toContain(RULE);
    expect(messages({ ...raw(), name: 'staging', solana: ONE }).join('\n')).toContain(RULE);
  });

  it('two of one company are refused there too; two companies pass this rule', () => {
    expect(problems({ ...ONE, rpcFallback: 'https://other.solana.com' }, 'staging')).toContain('solana.rpcFallback must be another provider (registrable domain) than rpc outside local* envs (both are https://solana.com)');
    expect(problems(TWO, 'staging')).not.toContain(RULE);
    expect(problems(TWO, 'staging').some((m) => m.includes('registrable'))).toBe(false);
  });

  it('local* and sandbox* envs may still use one (testnet only, D1099 point 3)', () => {
    expect(problems(ONE, 'sandbox-dev')).toEqual([]);
    expect(problems({ network: 'devnet', rpc: 'http://127.0.0.1:8899' }, 'local-e2e')).toEqual([]);
  });
});

describe('solana.preview: the test run’s two providers', () => {
  const PREVIEW = { rpc: 'https://api.devnet.solana.com', rpcFallback: 'https://solana-devnet.api.onfinality.io/public' };
  const withPreview = (preview: unknown, base: SolanaBlock = ONE): SolanaBlock => ({ ...base, preview }) as SolanaBlock;

  it('sandbox-dev parses with the Solana Foundation and OnFinality; absent is fine', () => {
    expect(messages({ ...raw(), solana: withPreview(PREVIEW) })).toEqual([]);
    expect(problems(withPreview(PREVIEW))).toEqual([]);
    expect(messages({ ...raw(), solana: ONE })).toEqual([]);
  });

  it('both endpoints are required, and nothing else', () => {
    expect(messages({ ...raw(), solana: withPreview({ rpc: PREVIEW.rpc }) }).join('\n')).toMatch(/solana\.preview\.rpcFallback/u);
    expect(messages({ ...raw(), solana: withPreview({ rpcFallback: PREVIEW.rpcFallback }) }).join('\n')).toMatch(/solana\.preview\.rpc/u);
    expect(messages({ ...raw(), solana: withPreview({ ...PREVIEW, key: 'x' }) }).join('\n')).toMatch(/solana\.preview/u);
  });

  it('two origins always, and outside local* two companies', () => {
    expect(problems(withPreview({ rpc: PREVIEW.rpc, rpcFallback: PREVIEW.rpc }))).toEqual(['solana.preview.rpcFallback must be another endpoint (origin) than rpc: the window asks both and compares their answers']);
    expect(problems(withPreview({ rpc: PREVIEW.rpc, rpcFallback: 'https://rpc.solana.com' }))).toEqual(['solana.preview.rpcFallback must be another provider (registrable domain) than rpc outside local* envs (both are https://solana.com): two companies must agree']);
    expect(problems(withPreview({ rpc: 'http://127.0.0.1:8899', rpcFallback: 'http://127.0.0.1:8900/public' }, { network: 'devnet', rpc: 'http://127.0.0.1:8899' }), 'local-e2e')).toEqual([]);
  });

  it.each([
    ['https://solana-devnet.api.onfinality.io/public', null],
    ['https://example.org/solana/devnet', null],
    ['https://api.devnet.solana.com', null],
    ['https://api.devnet.solana.com/', null],
    ['http://example.org/public', /https/u],
    ['https://user:pw@example.org/public', /credentials/u],
    ['https://example.org/public?api-key=x', /query/u],
    ['https://example.org/public#x', /query or fragment/u],
    ['https://example.org/v2/abcdefghijklmnopqrstuvwxyz012345', /short plain segments/u],
    ['https://example.org/Public', /short plain segments/u],
    ['https://example.org/k3y9x2m4', /short plain segments/u],
    ['https://example.org/abcdefghijklm', /short plain segments/u],
    ['https://example.org/public-', /short plain segments/u],
    ['https://example.org/pub--lic', /short plain segments/u],
    ['https://example.org/-public', /short plain segments/u],
    ['https://example.org/a/b/c', /short plain segments/u],
    ['https://example.org/public/', /short plain segments/u],
    ['https://example.org//public', /short plain segments/u],
    ['https://example.org/x/../public', /short plain segments/u],
    ['https://example.org/p%75blic', /short plain segments/u],
    ['https://127.0.0.1/public', /loopback|IP/u],
    ['https://localhost/public', /loopback|DNS/u],
    ['https://printer.local/public', /link-local/u],
  ])('an endpoint %s', (url, why) => {
    const problem = solanaPreviewUrlProblem(url, false);
    if (why === null) expect(problem).toBeNull();
    else expect(problem).toMatch(why);
  });

  it('its URLs are checked in the schema, each in its own field', () => {
    expect(problems(withPreview({ ...PREVIEW, rpc: 'https://example.org/v2/abcdefghijklmnopqrstuvwxyz012345' }))[0]).toMatch(/^solana\.preview\.rpc must have no path beyond/u);
    expect(problems(withPreview({ ...PREVIEW, rpcFallback: 'https://localhost' }))[0]).toMatch(/^solana\.preview\.rpcFallback /u);
  });

  it('its origins go to the window’s CSP only, sorted, each once; never to the vault’s', () => {
    const block = withPreview(PREVIEW);
    expect(solanaPreviewOrigins(block)).toEqual(['https://api.devnet.solana.com', 'https://solana-devnet.api.onfinality.io']);
    expect(solanaPreviewOrigins(ONE)).toEqual([]);
    expect(solanaPreviewOrigins(undefined)).toEqual([]);
    expect(solanaOrigins(withPreview({ rpc: 'https://z.example.org', rpcFallback: 'https://a.example.net' }))).toEqual(['https://api.devnet.solana.com']);
    expect(solanaEndpoints(block)).toEqual(['https://api.devnet.solana.com']);
  });
});
