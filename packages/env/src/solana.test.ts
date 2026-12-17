// Manifest `solana` (D1095, Solana phase 1): the switch for the Solana row, its schema and rules. Off in every
// checked-in manifest until the Tech Lead approves the wording; every case here adds it to a copy in memory.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadEnv, manifestPath, manifestSchema, repoRoot, solanaDevEnvProblem, solanaEndpoints, solanaMainnetEndpoints, solanaOrigins, solanaPreviewOrigins, solanaPreviewUrlProblem, solanaProblems, type SolanaBlock } from './index.ts';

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

// M2b (D1164, D1137): the optional `mainnet` sub-block. Off in every checked-in manifest; every case here adds it to a copy.
describe('solana.mainnet: two mainnet providers, never one', () => {
  const MAINNET = {
    rpc: 'https://solana-rpc.publicnode.com',
    rpcFallback: 'https://solana-mainnet.gateway.tatum.io',
    preview: { rpc: 'https://solana-rpc.publicnode.com', rpcFallback: 'https://solana-mainnet.gateway.tatum.io' },
  };
  const withMainnet = (mainnet: unknown, base: SolanaBlock = ONE): SolanaBlock => ({ ...base, mainnet }) as SolanaBlock;

  it('no checked-in manifest has it', () => {
    const names = readdirSync(join(repoRoot, 'envs')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
    for (const n of names) expect(JSON.stringify(JSON.parse(readFileSync(manifestPath(n), 'utf8'))), n).not.toContain('"mainnet":{');
  });

  it('the plan’s example parses in sandbox-dev; loopback pairs parse in local-e2e', () => {
    expect(messages({ ...raw(), solana: withMainnet(MAINNET, TWO) })).toEqual([]);
    expect(messages({ ...raw(), solana: withMainnet({ rpc: MAINNET.rpc, rpcFallback: MAINNET.rpcFallback }) })).toEqual([]);
    const local: SolanaBlock = { network: 'devnet', rpc: 'http://127.0.0.1:8899' };
    expect(problems(withMainnet({ rpc: 'http://127.0.0.1:8901', rpcFallback: 'http://127.0.0.1:8902', preview: { rpc: 'http://127.0.0.1:8903', rpcFallback: 'http://127.0.0.1:8904/public' } }, local), 'local-e2e')).toEqual([]);
  });

  it('D1137 point 3: with mainnet present, one devnet provider is still enough in a dev env', () => {
    const block = withMainnet(MAINNET);
    expect(block.rpcFallback).toBeUndefined();
    expect(problems(block, 'sandbox-dev')).toEqual([]);
    expect(messages({ ...raw(), solana: block })).toEqual([]);
  });

  it('refused outside a testnet local*/sandbox* env, and on a mainnet manifest', () => {
    const block = withMainnet(MAINNET, TWO);
    expect(problems(block, 'staging')).toContain('solana is for a testnet dev env (local*, sandbox*) only: switching Solana on for staging needs its own decision first');
    expect(problems(block, 'production', 'mainnet')).toContain('solana is testnet only (network mainnet)');
    expect(problems(block, 'sandbox-dev', 'mainnet')).toContain('solana is testnet only (network mainnet)');
    expect(messages({ ...raw(), name: 'staging', solana: block }).join('\n')).toMatch(/solana is for a testnet dev env/u);
    // A mainnet manifest doesn't parse at all today (network is testnet only); the block's own rule waits behind it.
    expect(messages({ ...raw(), network: 'mainnet', solana: block }).length).toBeGreaterThan(0);
    expect(solanaDevEnvProblem({ name: 'staging', network: 'testnet', solana: block })).toMatch(/local\*\/sandbox\* envs only/u);
    expect(solanaDevEnvProblem({ name: 'sandbox-dev', network: 'mainnet', solana: block })).toMatch(/testnet only/u);
  });

  it('only inside the block: refused loudly at the top level, refused without the block’s own fields', () => {
    expect(messages({ ...raw(), mainnet: MAINNET })).toEqual(['mainnet: mainnet is not a top-level manifest key: the mainnet providers go in solana.mainnet and sui.mainnet (envs/README.md)']);
    expect(messages({ ...raw(), mainnet: {} })).toHaveLength(1);
    expect(messages({ ...raw(), mainnet: null })).toHaveLength(1);
    expect(messages({ ...raw(), solana: { mainnet: MAINNET } }).join('\n')).toMatch(/solana\.(network|rpc)/u);
  });

  it('both endpoints are required, and nothing else (one-provider shapes and unknown keys refused)', () => {
    expect(messages({ ...raw(), solana: withMainnet({ rpc: MAINNET.rpc }) }).join('\n')).toMatch(/solana\.mainnet\.rpcFallback/u);
    expect(messages({ ...raw(), solana: withMainnet({ rpcFallback: MAINNET.rpcFallback }) }).join('\n')).toMatch(/solana\.mainnet\.rpc/u);
    expect(messages({ ...raw(), solana: withMainnet({ ...MAINNET, network: 'mainnet-beta' }) }).join('\n')).toMatch(/solana\.mainnet/u);
    expect(messages({ ...raw(), solana: withMainnet({ ...MAINNET, genesisHash: 'x' }) }).join('\n')).toMatch(/solana\.mainnet/u);
    expect(messages({ ...raw(), solana: withMainnet({ ...MAINNET, preview: { rpc: MAINNET.rpc } }) }).join('\n')).toMatch(/solana\.mainnet\.preview\.rpcFallback/u);
    expect(messages({ ...raw(), solana: withMainnet({ ...MAINNET, preview: { ...MAINNET.preview, key: 'x' } }) }).join('\n')).toMatch(/solana\.mainnet\.preview/u);
  });

  it('the same origin twice, or (outside local*) one company twice, is refused', () => {
    expect(problems(withMainnet({ rpc: MAINNET.rpc, rpcFallback: MAINNET.rpc }))).toEqual(['solana.mainnet.rpcFallback must be another endpoint (origin) than rpc: the vault asks both and compares their answers']);
    expect(problems(withMainnet({ rpc: MAINNET.rpc, rpcFallback: 'https://other.publicnode.com' }))).toEqual(['solana.mainnet.rpcFallback must be another provider (registrable domain) than rpc outside local* envs (both are https://publicnode.com): two companies must agree']);
    expect(problems(withMainnet({ ...MAINNET, preview: { rpc: MAINNET.rpc, rpcFallback: MAINNET.rpc } }))).toEqual(['solana.mainnet.preview.rpcFallback must be another endpoint (origin) than rpc: the window asks both and compares their answers']);
    expect(problems(withMainnet({ ...MAINNET, preview: { rpc: MAINNET.rpc, rpcFallback: 'https://x.publicnode.com/public' } }))).toEqual(['solana.mainnet.preview.rpcFallback must be another provider (registrable domain) than rpc outside local* envs (both are https://publicnode.com): two companies must agree']);
    expect(problems(withMainnet({ rpc: 'http://127.0.0.1:8901', rpcFallback: 'http://127.0.0.1:8901' }, { network: 'devnet', rpc: 'http://127.0.0.1:8899' }), 'local-e2e')).toEqual(['solana.mainnet.rpcFallback must be another endpoint (origin) than rpc: the vault asks both and compares their answers']);
  });

  it('a mainnet endpoint on an origin the block’s devnet endpoints use is refused (one host, two networks)', () => {
    const PREVIEW = { rpc: 'https://api.devnet.solana.com', rpcFallback: 'https://solana-devnet.api.onfinality.io/public' };
    expect(problems(withMainnet({ rpc: ONE.rpc, rpcFallback: MAINNET.rpcFallback }))).toEqual(["solana.mainnet.rpc must not be on a host the block's devnet endpoints use (api.devnet.solana.com, on any port): one host can't be asked to be two networks"]);
    expect(problems(withMainnet({ rpc: MAINNET.rpc, rpcFallback: TWO.rpcFallback }, TWO))).toEqual(["solana.mainnet.rpcFallback must not be on a host the block's devnet endpoints use (solana-devnet.gateway.tatum.io, on any port): one host can't be asked to be two networks"]);
    expect(problems(withMainnet({ rpc: MAINNET.rpc, rpcFallback: 'https://solana-devnet.api.onfinality.io' }, { ...ONE, preview: PREVIEW }))).toEqual(["solana.mainnet.rpcFallback must not be on a host the block's devnet endpoints use (solana-devnet.api.onfinality.io, on any port): one host can't be asked to be two networks"]);
    expect(problems(withMainnet({ ...MAINNET, preview: { rpc: MAINNET.rpc, rpcFallback: 'https://solana-devnet.gateway.tatum.io/public' } }, TWO))).toEqual(["solana.mainnet.preview.rpcFallback must not be on a host the block's devnet endpoints use (solana-devnet.gateway.tatum.io, on any port): one host can't be asked to be two networks"]);
    // The mainnet test run may use the vault's mainnet pair (the plan's example does).
    expect(problems(withMainnet(MAINNET, TWO))).toEqual([]);
  });

  it('L1: another port, or another scheme, on a test-network host is the same host', () => {
    expect(problems(withMainnet({ rpc: 'https://api.devnet.solana.com:8443', rpcFallback: MAINNET.rpcFallback }))).toEqual(["solana.mainnet.rpc must not be on a host the block's devnet endpoints use (api.devnet.solana.com, on any port): one host can't be asked to be two networks"]);
    expect(problems(withMainnet({ ...MAINNET, preview: { rpc: 'https://api.devnet.solana.com:444', rpcFallback: MAINNET.rpcFallback } }))[0]).toMatch(/^solana\.mainnet\.preview\.rpc must not be on a host/u);
  });

  it('M1: a pair under a shared hosting suffix (PSL private section) is refused outside local*: two tenants are not two companies', () => {
    const shared = (s: string) => `solana.mainnet.rpcFallback is under the shared hosting suffix ${s}: two tenants there are not two companies; name each provider's own domain`;
    expect(problems(withMainnet({ rpc: MAINNET.rpc, rpcFallback: 'https://rpc.workers.dev' }))).toEqual([shared('workers.dev')]);
    expect(problems(withMainnet({ rpc: 'https://a.workers.dev', rpcFallback: 'https://b.workers.dev' }))).toEqual([`solana.mainnet.rpc is under the shared hosting suffix workers.dev: two tenants there are not two companies; name each provider's own domain`, shared('workers.dev')]);
    expect(problems(withMainnet({ rpc: MAINNET.rpc, rpcFallback: 'https://x.vercel.app' }))).toEqual([shared('vercel.app')]);
    expect(problems(withMainnet({ ...MAINNET, preview: { rpc: MAINNET.rpc, rpcFallback: 'https://x.github.io' } }))).toEqual([`solana.mainnet.preview.rpcFallback is under the shared hosting suffix github.io: two tenants there are not two companies; name each provider's own domain`]);
    // ICANN domains pass; the test-network rules are unchanged (no such check there).
    expect(problems(withMainnet(MAINNET))).toEqual([]);
    expect(problems({ ...ONE, preview: { rpc: 'https://a.workers.dev', rpcFallback: 'https://b.workers.dev' } })).toEqual([]);
  });

  it.each([
    ['http://solana-rpc.publicnode.com', /https/u],
    ['https://user:pw@solana-rpc.publicnode.com', /credentials/u],
    ['https://solana-rpc.publicnode.com/abc123', /no path/u],
    ['https://solana-rpc.publicnode.com/?api-key=x', /query/u],
    ['https://solana-rpc.publicnode.com/#k', /query|fragment/u],
    ['https://127.0.0.1', /loopback|IP/u],
    ['https://localhost', /loopback|DNS/u],
  ])('an unusable vault endpoint %s', (url, why) => {
    expect(problems(withMainnet({ rpc: url, rpcFallback: MAINNET.rpcFallback })).join('\n')).toMatch(why);
    expect(problems(withMainnet({ rpc: MAINNET.rpc, rpcFallback: url })).join('\n')).toMatch(why);
    expect(problems(withMainnet({ rpc: url, rpcFallback: MAINNET.rpcFallback }))[0]).toMatch(/^solana\.mainnet\.rpc /u);
  });

  it.each([
    ['http://example.org/public', /https/u],
    ['https://example.org/v2/abcdefghijklmnopqrstuvwxyz012345', /short plain segments/u],
    ['https://example.org/public?api-key=x', /query/u],
    ['https://user:pw@example.org/public', /credentials/u],
  ])('an unusable test-run endpoint %s', (url, why) => {
    expect(problems(withMainnet({ ...MAINNET, preview: { rpc: MAINNET.rpc, rpcFallback: url } }))[0]).toMatch(/^solana\.mainnet\.preview\.rpcFallback /u);
    expect(problems(withMainnet({ ...MAINNET, preview: { rpc: url, rpcFallback: MAINNET.rpcFallback } })).join('\n')).toMatch(why);
  });

  it('http and loopback only in local* envs', () => {
    expect(problems(withMainnet({ rpc: 'http://127.0.0.1:8901', rpcFallback: 'http://127.0.0.1:8902' })).join('\n')).toMatch(/https|loopback/u);
  });

  it('the vault’s CSP gets the mainnet pair; the window’s gets mainnet.preview; both sorted, each once', () => {
    const block = withMainnet(MAINNET, TWO);
    expect(solanaMainnetEndpoints(block)).toEqual([MAINNET.rpc, MAINNET.rpcFallback]);
    expect(solanaMainnetEndpoints(TWO)).toEqual([]);
    expect(solanaEndpoints(block)).toEqual(solanaEndpoints(TWO));
    expect(solanaOrigins(block)).toEqual(['https://api.devnet.solana.com', 'https://solana-devnet.gateway.tatum.io', 'https://solana-mainnet.gateway.tatum.io', 'https://solana-rpc.publicnode.com']);
    expect(solanaPreviewOrigins(block)).toEqual(['https://solana-mainnet.gateway.tatum.io', 'https://solana-rpc.publicnode.com']);
    const both = withMainnet(MAINNET, { ...TWO, preview: { rpc: 'https://api.devnet.solana.com', rpcFallback: 'https://solana-devnet.api.onfinality.io/public' } });
    expect(solanaPreviewOrigins(both)).toEqual(['https://api.devnet.solana.com', 'https://solana-devnet.api.onfinality.io', 'https://solana-mainnet.gateway.tatum.io', 'https://solana-rpc.publicnode.com']);
    expect(solanaPreviewOrigins(withMainnet({ rpc: MAINNET.rpc, rpcFallback: MAINNET.rpcFallback }, TWO))).toEqual([]);
  });

  it('without the sub-block every list is what it was', () => {
    expect(solanaOrigins(TWO)).toEqual(['https://api.devnet.solana.com', 'https://solana-devnet.gateway.tatum.io']);
    expect(solanaOrigins(ONE)).toEqual(['https://api.devnet.solana.com']);
    expect(solanaPreviewOrigins(TWO)).toEqual([]);
  });
});
