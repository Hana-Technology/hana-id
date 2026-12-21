// Manifest `sui` (D1095, Sui phase 1): the switch for the Sui row, its schema and rules. Off in every checked-in
// manifest until the Tech Lead approves the wording; every case here adds it to a copy in memory.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadEnv, manifestPath, manifestSchema, repoRoot, suiDevEnvProblem, suiEndpoints, suiGraphqlUrlProblem, suiMainnetEndpoints, suiOrigins, suiPreviewOrigins, suiPreviewUrlProblem, suiProblems, type SuiBlock } from './index.ts';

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

describe('sui.preview: the test run’s two gRPC providers (Sui phase 2, D1112)', () => {
  const PREVIEW = { grpc: 'https://fullnode.testnet.sui.io', grpcFallback: 'https://testnet.sui.rpcpool.com' };
  const withPreview = (preview: unknown, base: SuiBlock = ONE): SuiBlock => ({ ...base, preview }) as SuiBlock;

  it('sandbox-dev parses with Mysten and Triton One, or Suiscan as the spare; absent is fine', () => {
    expect(messages({ ...raw(), sui: withPreview(PREVIEW) })).toEqual([]);
    expect(messages({ ...raw(), sui: withPreview({ grpc: PREVIEW.grpc, grpcFallback: 'https://rpc-testnet.suiscan.xyz' }) })).toEqual([]);
    expect(problems(withPreview(PREVIEW))).toEqual([]);
    expect(messages({ ...raw(), sui: ONE })).toEqual([]);
  });

  it('both endpoints are required, and nothing else', () => {
    expect(messages({ ...raw(), sui: withPreview({ grpc: PREVIEW.grpc }) }).join('\n')).toMatch(/sui\.preview\.grpcFallback/u);
    expect(messages({ ...raw(), sui: withPreview({ grpcFallback: PREVIEW.grpcFallback }) }).join('\n')).toMatch(/sui\.preview\.grpc/u);
    expect(messages({ ...raw(), sui: withPreview({ ...PREVIEW, key: 'x' }) }).join('\n')).toMatch(/sui\.preview/u);
  });

  it('two origins always, and outside local* two companies', () => {
    expect(problems(withPreview({ grpc: PREVIEW.grpc, grpcFallback: PREVIEW.grpc }))).toEqual(['sui.preview.grpcFallback must be another endpoint (origin) than grpc: the window asks both and compares their answers']);
    expect(problems(withPreview({ grpc: PREVIEW.grpc, grpcFallback: 'https://rpc.testnet.sui.io' }))).toEqual(['sui.preview.grpcFallback must be another provider (registrable domain) than grpc outside local* envs (both are https://sui.io): two companies must agree']);
    expect(problems(withPreview({ grpc: 'http://127.0.0.1:9000', grpcFallback: 'http://127.0.0.1:9001' }, { network: 'testnet', graphql: 'http://127.0.0.1:9125/graphql' }), 'local-e2e')).toEqual([]);
  });

  it.each([
    ['https://fullnode.testnet.sui.io', null],
    ['https://testnet.sui.rpcpool.com/', null],
    ['http://fullnode.testnet.sui.io', /https/u],
    ['https://fullnode.testnet.sui.io/sui.rpc.v2.LedgerService', /no path/u],
    ['https://fullnode.testnet.sui.io/graphql', /no path/u],
    ['https://u:p@fullnode.testnet.sui.io', /credentials/u],
    ['https://fullnode.testnet.sui.io?key=x', /query/u],
    ['https://fullnode.testnet.sui.io#x', /query or fragment/u],
    ['https://34.49.79.168', /IP/u],
    ['https://localhost', /loopback|DNS/u],
    ['https://node.local', /link-local/u],
  ])('an endpoint %s', (url, why) => {
    const problem = suiPreviewUrlProblem(url, false);
    if (why === null) expect(problem).toBeNull();
    else expect(problem).toMatch(why);
  });

  it('its URLs are checked in the schema, each in its own field', () => {
    expect(problems(withPreview({ ...PREVIEW, grpc: 'https://fullnode.testnet.sui.io/v2' }))[0]).toMatch(/^sui\.preview\.grpc must have no path/u);
    expect(problems(withPreview({ ...PREVIEW, grpcFallback: 'https://localhost' }))[0]).toMatch(/^sui\.preview\.grpcFallback /u);
  });

  it('the block’s own rules still hold with it (testnet dev envs only)', () => {
    expect(problems(withPreview(PREVIEW), 'staging')).toEqual(['sui is for a testnet dev env (local*, sandbox*) only: switching Sui on for staging needs its own decision first']);
    expect(suiDevEnvProblem({ name: 'staging', network: 'testnet', sui: withPreview(PREVIEW) })).toMatch(/local\*\/sandbox\* envs only/u);
  });

  it('its origins go to the window’s CSP only, sorted, each once; never to the vault’s', () => {
    const block = withPreview(PREVIEW);
    expect(suiPreviewOrigins(block)).toEqual(['https://fullnode.testnet.sui.io', 'https://testnet.sui.rpcpool.com']);
    expect(suiPreviewOrigins(ONE)).toEqual([]);
    expect(suiPreviewOrigins(undefined)).toEqual([]);
    expect(suiOrigins(block)).toEqual(['https://graphql.testnet.sui.io']);
    expect(suiEndpoints(block)).toEqual(['https://graphql.testnet.sui.io/graphql']);
  });
});

// M2b (D1164, D1137): the optional `mainnet` sub-block. Off in every checked-in manifest; every case here adds it to a copy.
describe('sui.mainnet: two mainnet gRPC providers, never one', () => {
  const MAINNET = {
    grpc: 'https://fullnode.mainnet.sui.io',
    grpcFallback: 'https://rpc-mainnet.suiscan.xyz',
    preview: { grpc: 'https://fullnode.mainnet.sui.io', grpcFallback: 'https://rpc-mainnet.suiscan.xyz' },
  };
  const PREVIEW = { grpc: 'https://fullnode.testnet.sui.io', grpcFallback: 'https://testnet.sui.rpcpool.com' };
  const withMainnet = (mainnet: unknown, base: SuiBlock = ONE): SuiBlock => ({ ...base, mainnet }) as SuiBlock;

  it('no checked-in manifest has it', () => {
    const names = readdirSync(join(repoRoot, 'envs')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
    for (const n of names) expect(JSON.stringify((JSON.parse(readFileSync(manifestPath(n), 'utf8')) as { sui?: unknown }).sui ?? {}), n).not.toContain('"mainnet":{');
  });

  it('the plan’s example parses in sandbox-dev; loopback pairs parse in local-e2e', () => {
    expect(messages({ ...raw(), sui: withMainnet(MAINNET, TWO) })).toEqual([]);
    expect(messages({ ...raw(), sui: withMainnet({ grpc: MAINNET.grpc, grpcFallback: MAINNET.grpcFallback }) })).toEqual([]);
    const local: SuiBlock = { network: 'testnet', graphql: 'http://127.0.0.1:9125/graphql' };
    expect(problems(withMainnet({ grpc: 'http://127.0.0.1:9201', grpcFallback: 'http://127.0.0.1:9202', preview: { grpc: 'http://127.0.0.1:9203', grpcFallback: 'http://127.0.0.1:9204' } }, local), 'local-e2e')).toEqual([]);
  });

  it('D1137 point 3: with mainnet present, one testnet provider is still enough in a dev env', () => {
    const block = withMainnet(MAINNET);
    expect(block.graphqlFallback).toBeUndefined();
    expect(problems(block, 'sandbox-dev')).toEqual([]);
    expect(messages({ ...raw(), sui: block })).toEqual([]);
  });

  it('refused outside a testnet local*/sandbox* env, and on a mainnet manifest', () => {
    const block = withMainnet(MAINNET, TWO);
    expect(problems(block, 'staging')).toContain('sui is for a testnet dev env (local*, sandbox*) only: switching Sui on for staging needs its own decision first');
    expect(problems(block, 'production', 'mainnet')).toContain('sui is testnet only (network mainnet)');
    expect(messages({ ...raw(), name: 'staging', sui: block }).join('\n')).toMatch(/sui is for a testnet dev env/u);
    expect(messages({ ...raw(), network: 'mainnet', sui: block }).length).toBeGreaterThan(0);
    expect(suiDevEnvProblem({ name: 'staging', network: 'testnet', sui: block })).toMatch(/local\*\/sandbox\* envs only/u);
    expect(suiDevEnvProblem({ name: 'sandbox-dev', network: 'mainnet', sui: block })).toMatch(/testnet only/u);
  });

  it('only inside the block: refused loudly at the top level, refused without the block’s own fields', () => {
    expect(messages({ ...raw(), mainnet: MAINNET })).toEqual(['mainnet: mainnet is not a top-level manifest key: the mainnet providers go in solana.mainnet and sui.mainnet (envs/README.md)']);
    expect(messages({ ...raw(), mainnet: {} })).toHaveLength(1);
    expect(messages({ ...raw(), mainnet: null })).toHaveLength(1);
    expect(messages({ ...raw(), sui: { mainnet: MAINNET } }).join('\n')).toMatch(/sui\.(network|graphql)/u);
  });

  it('both endpoints are required, and nothing else (one-provider shapes and unknown keys refused)', () => {
    expect(messages({ ...raw(), sui: withMainnet({ grpc: MAINNET.grpc }) }).join('\n')).toMatch(/sui\.mainnet\.grpcFallback/u);
    expect(messages({ ...raw(), sui: withMainnet({ grpcFallback: MAINNET.grpcFallback }) }).join('\n')).toMatch(/sui\.mainnet\.grpc/u);
    expect(messages({ ...raw(), sui: withMainnet({ ...MAINNET, graphql: 'https://graphql.mainnet.sui.io/graphql' }) }).join('\n')).toMatch(/sui\.mainnet/u);
    expect(messages({ ...raw(), sui: withMainnet({ ...MAINNET, chainIdentifier: 'x' }) }).join('\n')).toMatch(/sui\.mainnet/u);
    expect(messages({ ...raw(), sui: withMainnet({ ...MAINNET, preview: { grpc: MAINNET.grpc } }) }).join('\n')).toMatch(/sui\.mainnet\.preview\.grpcFallback/u);
    expect(messages({ ...raw(), sui: withMainnet({ ...MAINNET, preview: { ...MAINNET.preview, key: 'x' } }) }).join('\n')).toMatch(/sui\.mainnet\.preview/u);
  });

  it('the same origin twice, or (outside local*) one company twice, is refused', () => {
    expect(problems(withMainnet({ grpc: MAINNET.grpc, grpcFallback: MAINNET.grpc }))).toEqual(['sui.mainnet.grpcFallback must be another endpoint (origin) than grpc: the vault asks both and compares their answers']);
    expect(problems(withMainnet({ grpc: MAINNET.grpc, grpcFallback: 'https://rpc.mainnet.sui.io' }))).toEqual(['sui.mainnet.grpcFallback must be another provider (registrable domain) than grpc outside local* envs (both are https://sui.io): two companies must agree']);
    expect(problems(withMainnet({ ...MAINNET, preview: { grpc: MAINNET.grpc, grpcFallback: MAINNET.grpc } }))).toEqual(['sui.mainnet.preview.grpcFallback must be another endpoint (origin) than grpc: the window asks both and compares their answers']);
    expect(problems(withMainnet({ ...MAINNET, preview: { grpc: 'https://a.suiscan.xyz', grpcFallback: MAINNET.grpcFallback } }))).toEqual(['sui.mainnet.preview.grpcFallback must be another provider (registrable domain) than grpc outside local* envs (both are https://suiscan.xyz): two companies must agree']);
  });

  it('a mainnet endpoint on an origin the block’s testnet endpoints use is refused (one host, two networks)', () => {
    expect(problems(withMainnet({ grpc: 'https://graphql.testnet.sui.io', grpcFallback: MAINNET.grpcFallback }))).toEqual(["sui.mainnet.grpc must not be on a host the block's testnet endpoints use (graphql.testnet.sui.io, on any port): one host can't be asked to be two networks"]);
    expect(problems(withMainnet({ grpc: MAINNET.grpc, grpcFallback: 'https://sui-testnet.example.org' }, TWO))).toEqual(["sui.mainnet.grpcFallback must not be on a host the block's testnet endpoints use (sui-testnet.example.org, on any port): one host can't be asked to be two networks"]);
    expect(problems(withMainnet({ grpc: MAINNET.grpc, grpcFallback: PREVIEW.grpcFallback }, { ...ONE, preview: PREVIEW }))).toEqual(["sui.mainnet.grpcFallback must not be on a host the block's testnet endpoints use (testnet.sui.rpcpool.com, on any port): one host can't be asked to be two networks"]);
    expect(problems(withMainnet({ ...MAINNET, preview: { grpc: PREVIEW.grpc, grpcFallback: MAINNET.grpcFallback } }, { ...ONE, preview: PREVIEW }))).toEqual(["sui.mainnet.preview.grpc must not be on a host the block's testnet endpoints use (fullnode.testnet.sui.io, on any port): one host can't be asked to be two networks"]);
    expect(problems(withMainnet(MAINNET, { ...TWO, preview: PREVIEW }))).toEqual([]);
  });

  it('L1: another port, or another scheme, on a test-network host is the same host', () => {
    expect(problems(withMainnet({ grpc: 'https://graphql.testnet.sui.io:8443', grpcFallback: MAINNET.grpcFallback }))).toEqual(["sui.mainnet.grpc must not be on a host the block's testnet endpoints use (graphql.testnet.sui.io, on any port): one host can't be asked to be two networks"]);
    expect(problems(withMainnet({ ...MAINNET, preview: { grpc: 'https://graphql.testnet.sui.io:444', grpcFallback: MAINNET.grpcFallback } }))[0]).toMatch(/^sui\.mainnet\.preview\.grpc must not be on a host/u);
  });

  it('M1: a pair under a shared hosting suffix (PSL private section) is refused outside local*: two tenants are not two companies', () => {
    const shared = (s: string) => `sui.mainnet.grpcFallback is under the shared hosting suffix ${s}: two tenants there are not two companies; name each provider's own domain`;
    expect(problems(withMainnet({ grpc: MAINNET.grpc, grpcFallback: 'https://rpc.workers.dev' }))).toEqual([shared('workers.dev')]);
    expect(problems(withMainnet({ grpc: 'https://a.workers.dev', grpcFallback: 'https://b.workers.dev' }))).toEqual([`sui.mainnet.grpc is under the shared hosting suffix workers.dev: two tenants there are not two companies; name each provider's own domain`, shared('workers.dev')]);
    expect(problems(withMainnet({ grpc: MAINNET.grpc, grpcFallback: 'https://x.vercel.app' }))).toEqual([shared('vercel.app')]);
    expect(problems(withMainnet({ ...MAINNET, preview: { grpc: MAINNET.grpc, grpcFallback: 'https://x.github.io' } }))).toEqual([`sui.mainnet.preview.grpcFallback is under the shared hosting suffix github.io: two tenants there are not two companies; name each provider's own domain`]);
    // ICANN domains pass; the test-network rules are unchanged (no such check there).
    expect(problems(withMainnet(MAINNET))).toEqual([]);
    expect(problems({ ...ONE, preview: { grpc: 'https://a.workers.dev', grpcFallback: 'https://b.workers.dev' } })).toEqual([]);
  });

  it.each([
    ['http://fullnode.mainnet.sui.io', /https/u],
    ['https://fullnode.mainnet.sui.io/sui.rpc.v2.LedgerService', /no path/u],
    ['https://graphql.mainnet.sui.io/graphql', /no path/u],
    ['https://u:p@fullnode.mainnet.sui.io', /credentials/u],
    ['https://fullnode.mainnet.sui.io?key=x', /query/u],
    ['https://34.49.79.168', /IP/u],
    ['https://localhost', /loopback|DNS/u],
  ])('an unusable endpoint %s, in the vault pair and the test run', (url, why) => {
    expect(problems(withMainnet({ grpc: url, grpcFallback: MAINNET.grpcFallback })).join('\n')).toMatch(why);
    expect(problems(withMainnet({ grpc: MAINNET.grpc, grpcFallback: url }))[0]).toMatch(/^sui\.mainnet\.grpcFallback /u);
    expect(problems(withMainnet({ ...MAINNET, preview: { grpc: url, grpcFallback: MAINNET.grpcFallback } }))[0]).toMatch(/^sui\.mainnet\.preview\.grpc /u);
  });

  it('http and loopback only in local* envs', () => {
    expect(problems(withMainnet({ grpc: 'http://127.0.0.1:9201', grpcFallback: 'http://127.0.0.1:9202' })).join('\n')).toMatch(/https|loopback/u);
  });

  it('the vault’s CSP gets the mainnet pair; the window’s gets mainnet.preview; both sorted, each once', () => {
    const block = withMainnet(MAINNET, TWO);
    expect(suiMainnetEndpoints(block)).toEqual([MAINNET.grpc, MAINNET.grpcFallback]);
    expect(suiMainnetEndpoints(TWO)).toEqual([]);
    expect(suiEndpoints(block)).toEqual(suiEndpoints(TWO));
    expect(suiOrigins(block)).toEqual(['https://fullnode.mainnet.sui.io', 'https://graphql.testnet.sui.io', 'https://rpc-mainnet.suiscan.xyz', 'https://sui-testnet.example.org']);
    expect(suiPreviewOrigins(block)).toEqual(['https://fullnode.mainnet.sui.io', 'https://rpc-mainnet.suiscan.xyz']);
    expect(suiPreviewOrigins(withMainnet(MAINNET, { ...TWO, preview: PREVIEW }))).toEqual(['https://fullnode.mainnet.sui.io', 'https://fullnode.testnet.sui.io', 'https://rpc-mainnet.suiscan.xyz', 'https://testnet.sui.rpcpool.com']);
    expect(suiPreviewOrigins(withMainnet({ grpc: MAINNET.grpc, grpcFallback: MAINNET.grpcFallback }, TWO))).toEqual([]);
  });

  it('without the sub-block every list is what it was', () => {
    expect(suiOrigins(TWO)).toEqual(['https://graphql.testnet.sui.io', 'https://sui-testnet.example.org']);
    expect(suiOrigins(ONE)).toEqual(['https://graphql.testnet.sui.io']);
    expect(suiPreviewOrigins(TWO)).toEqual([]);
  });
});
