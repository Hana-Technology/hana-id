// Manifest `evm.preview` (D976 phase 2): the approval window's EVM transaction preview switch, its schema and rules.
// Off by default; of the checked-in manifests exactly sandbox-dev has the block (D1076, decision D3: on for sandbox-dev
// after phase 4). Every other case adds it to a copy in memory.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { evmPreviewDevEnvProblem, evmPreviewOrigins, evmPreviewPageChains, evmPreviewPinProblems, evmPreviewProblems, loadEnv, manifestPath, manifestSchema, PREVIEW_TEST_EVM_CHAIN_IDS, repoRoot, SPONSOR_TEST_EVM_CHAIN_IDS, type EvmPreview } from './index.ts';

const raw = (): Record<string, unknown> => JSON.parse(readFileSync(manifestPath('sandbox-dev'), 'utf8')) as Record<string, unknown>;
const withPreview = (preview: unknown, base: Record<string, unknown> = raw()) => ({ ...base, evm: { preview } });
const messages = (m: unknown): string[] => {
  const r = manifestSchema.safeParse(m);
  return r.success ? [] : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
};
/** The two providers the design names for each chain (two companies each). */
const BLOCK: EvmPreview = {
  chains: {
    '84532': { rpc: 'https://sepolia.base.org', rpcFallback: 'https://base-sepolia-rpc.publicnode.com' },
    '11155111': { rpc: 'https://ethereum-sepolia-rpc.publicnode.com', rpcFallback: 'https://sepolia.drpc.org' },
  },
};
const chain = (rpc: string, rpcFallback: string, id = '84532'): EvmPreview => ({ chains: { [id]: { rpc, rpcFallback } } });
const problems = (preview: EvmPreview, name = 'sandbox-dev', network = 'testnet') => evmPreviewProblems({ name, network, evm: { preview } }).map((p) => p.message);

describe('evm.preview: the switch, off when absent (D976 phase 2)', () => {
  it('D1076: of the checked-in manifests exactly sandbox-dev has it, with the design’s two providers per chain; off in every other env', () => {
    const names = readdirSync(join(repoRoot, 'envs')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
    expect(names.length).toBeGreaterThan(0);
    expect(names.filter((n) => loadEnv(n).evm?.preview !== undefined)).toEqual(['sandbox-dev']);
    for (const n of names.filter((x) => x !== 'sandbox-dev')) expect(JSON.stringify(JSON.parse(readFileSync(manifestPath(n), 'utf8'))), n).not.toContain('"preview"');
    expect(loadEnv('sandbox-dev').evm?.preview).toEqual(BLOCK);
    expect(evmPreviewProblems(loadEnv('sandbox-dev'))).toEqual([]);
    expect(evmPreviewDevEnvProblem(loadEnv('sandbox-dev'))).toBeNull();
    expect(evmPreviewOrigins(undefined)).toEqual([]);
  });

  it('D1076: outside local* and sandbox* envs it is refused by the schema, and again by the generators and deploy:env (evmPreviewDevEnvProblem), naming the decision it needs', () => {
    for (const name of ['local', 'local-e2e-preview', 'sandbox-dev', 'sandbox-x']) expect(evmPreviewDevEnvProblem({ name, evm: { preview: BLOCK } }), name).toBeNull();
    for (const name of ['staging', 'prod-testnet', 'testnet-sandbox', 'dev']) {
      expect(evmPreviewDevEnvProblem({ name, evm: { preview: BLOCK } }), name).toBe(`envs/${name}.json: evm.preview is for local*/sandbox* envs only (D1076): switching the EVM transaction preview on for ${name} needs its own decision first`);
      expect(evmPreviewDevEnvProblem({ name }), name).toBeNull();
      expect(evmPreviewDevEnvProblem({ name, evm: {} }), name).toBeNull();
    }
    // The schema refuses it too (as approvalWindow's switches, D1070), testnet or not.
    for (const name of ['staging', 'prod-testnet']) expect(problems(BLOCK, name), name).toEqual([`evm.preview is for a testnet dev env (local*, sandbox*) only (D1076): switching the EVM transaction preview on for ${name} needs its own decision first`]);
    for (const name of ['local-e2e', 'sandbox-x']) expect(problems(BLOCK, name), name).toEqual([]);
    expect(problems(BLOCK, 'staging', 'mainnet')).toEqual(['evm.preview is testnet only (network mainnet)']);
  });

  it('D1076: every chain the block names needs a Permit2 pin, a lowercase keccak-256 (evmPreviewPinProblems)', () => {
    const pins = { 11155111: `0x${'a'.repeat(64)}`, 84532: `0x${'b'.repeat(64)}` };
    const m = (preview?: EvmPreview, name = 'sandbox-dev', network = 'testnet') => ({ name, network, ...(preview ? { evm: { preview } } : {}) });
    expect(evmPreviewPinProblems(m(BLOCK), pins, [])).toEqual([]);
    expect(evmPreviewPinProblems(m(), {}, [])).toEqual([]);
    expect(evmPreviewPinProblems(m(chain('https://a.example', 'https://b.example.net')), { 84532: pins[84532] }, [])).toEqual([]);
    const missing = (id: number) => `envs/sandbox-dev.json evm.preview.chains.${id}: no Permit2 code hash is pinned for chain ${id} (PERMIT2_CODE_HASHES, docs/operations.md "Permit2 code hash pins"): pin it in a reviewed change before the preview is switched on for that chain`;
    expect(evmPreviewPinProblems(m(BLOCK), {}, [])).toEqual([missing(84532), missing(11155111)]);
    expect(evmPreviewPinProblems(m(BLOCK), { 84532: pins[84532] }, [])).toEqual([missing(11155111)]);
    for (const bad of ['', '0x', `0x${'A'.repeat(64)}`, `0x${'a'.repeat(63)}`, `${'a'.repeat(64)}`, `0x${'g'.repeat(64)}`]) {
      expect(evmPreviewPinProblems(m(BLOCK), { ...pins, 84532: bad }, []), bad).toEqual(['envs/sandbox-dev.json evm.preview.chains.84532: the Permit2 pin for chain 84532 is not a keccak-256 in lowercase hex (PERMIT2_CODE_HASHES)']);
    }
    // Defence in depth (review of PR 423): off testnet, or outside local*/sandbox*, refused first whatever the pins say.
    expect(evmPreviewPinProblems(m(BLOCK, 'sandbox-dev', 'mainnet'), pins, [])).toEqual(['envs/sandbox-dev.json: evm.preview is testnet only (network mainnet): nothing is checked against the Permit2 pins until that is fixed']);
    expect(evmPreviewPinProblems(m(BLOCK, 'staging'), pins, [])).toEqual(['envs/staging.json: evm.preview is for local*/sandbox* envs only (D1076): switching the EVM transaction preview on for staging needs its own decision first']);
    expect(evmPreviewPinProblems(m(BLOCK, 'staging', 'mainnet'), {}, [])).toHaveLength(1);
    expect(evmPreviewPinProblems(m(BLOCK, 'local-e2e-preview'), pins, [])).toEqual([]);
    // A pin awaiting the Tech Lead's re-derive is refused as if there were none.
    expect(evmPreviewPinProblems(m(BLOCK), pins, [84532])).toEqual([`envs/sandbox-dev.json evm.preview.chains.84532: the Permit2 pin for chain 84532 awaits the Tech Lead's re-derive (PERMIT2_PINS_AWAITING_TECH_LEAD, docs/operations.md "Permit2 code hash pins"): the preview can't be switched on for that chain until then`]);
    expect(evmPreviewPinProblems(m(BLOCK), pins, [421614])).toEqual([]);
    expect(evmPreviewPinProblems(m(BLOCK), {}, [84532])).toEqual([missing(84532), missing(11155111)]);
    expect(evmPreviewPinProblems(m(undefined, 'staging', 'mainnet'), {}, [])).toEqual([]);
    // An inherited key is no pin.
    expect(evmPreviewPinProblems(m(chain('https://a.example', 'https://b.example.net')), Object.create({ 84532: pins[84532] }) as Record<number, string>, [])).toEqual([missing(84532)]);
  });

  it('accepts the block with two providers per chain, from two companies, and keeps it as written', () => {
    expect(messages(withPreview(BLOCK))).toEqual([]);
    expect(manifestSchema.parse(withPreview(BLOCK)).evm?.preview).toEqual(BLOCK);
    expect(messages(withPreview(chain('https://sepolia.base.org', 'https://base-sepolia-rpc.publicnode.com')))).toEqual([]);
    // Beside a sponsorship block, each optional.
    expect(manifestSchema.safeParse({ ...raw(), evm: {} }).success).toBe(true);
  });

  it('the chains are exactly the engine’s (Sepolia and Base Sepolia), all of them EVM test chains', () => {
    expect(PREVIEW_TEST_EVM_CHAIN_IDS).toEqual([11155111, 84532]);
    for (const id of PREVIEW_TEST_EVM_CHAIN_IDS) expect(SPONSOR_TEST_EVM_CHAIN_IDS).toContain(id);
    expect(problems(chain('https://a.example', 'https://b.example.net', '8453'))).toEqual(['evm.preview.chains: 8453 is not a chain the preview covers (11155111, 84532)']);
    expect(problems(chain('https://a.example', 'https://b.example.net', '421614'))).toEqual(['evm.preview.chains: 421614 is not a chain the preview covers (11155111, 84532)']);
    expect(problems(chain('https://a.example', 'https://b.example.net', '31337'), 'local-dev')).toEqual(['evm.preview.chains: 31337 is not a chain the preview covers (11155111, 84532)']);
    expect(problems({ chains: {} })).toEqual(['evm.preview.chains has 1 to 2 chains']);
  });

  it('the staff mainnet demo’s Base (8453) and Sonic (146) mainnet, with their real providers: refused in every env, and refused at build and deploy whatever the pins say', () => {
    const demo = { '8453': ['https://mainnet.base.org', 'https://base-rpc.publicnode.com'], '146': ['https://rpc.soniclabs.com', 'https://sonic-rpc.publicnode.com'] } as const;
    const m = (preview: EvmPreview, network = 'testnet') => ({ name: 'sandbox-dev', network, evm: { preview } });
    for (const [id, [rpc, fb]] of Object.entries(demo)) {
      expect(PREVIEW_TEST_EVM_CHAIN_IDS).not.toContain(Number(id));
      expect(problems(chain(rpc, fb, id))).toEqual([`evm.preview.chains: ${id} is not a chain the preview covers (11155111, 84532)`]);
      expect(problems(chain(rpc, fb, id), 'local-dev')).toEqual([`evm.preview.chains: ${id} is not a chain the preview covers (11155111, 84532)`]);
      // With its pin awaiting the Tech Lead (core's list): refused at build and deploy.
      const pin = `0x${'ab'.repeat(32)}`;
      expect(evmPreviewPinProblems(m(chain(rpc, fb, id)), { [id]: pin }, [Number(id)])).toEqual([`envs/sandbox-dev.json evm.preview.chains.${id}: the Permit2 pin for chain ${id} awaits the Tech Lead's re-derive (PERMIT2_PINS_AWAITING_TECH_LEAD, docs/operations.md "Permit2 code hash pins"): the preview can't be switched on for that chain until then`]);
      // On a mainnet env: refused before the pins are looked at.
      expect(evmPreviewPinProblems(m(chain(rpc, fb, id), 'mainnet'), { [id]: pin }, [])).toEqual([`envs/sandbox-dev.json: evm.preview is testnet only (network mainnet): nothing is checked against the Permit2 pins until that is fixed`]);
    }
  });

  it('Sonic testnet (14601), a candidate the probe may try, is refused with its two keyless providers; no checked-in manifest names it', () => {
    expect(PREVIEW_TEST_EVM_CHAIN_IDS).not.toContain(14601);
    expect(problems(chain('https://rpc.testnet.soniclabs.com', 'https://sonic-testnet-v2.drpc.org', '14601'))).toEqual(['evm.preview.chains: 14601 is not a chain the preview covers (11155111, 84532)']);
    expect(problems({ chains: { ...BLOCK.chains, '14601': { rpc: 'https://rpc.testnet.soniclabs.com', rpcFallback: 'https://sonic-testnet-v2.drpc.org' } } })).toContain('evm.preview.chains has 1 to 2 chains');
    const dir = join(repoRoot, 'envs');
    const names = readdirSync(dir).filter((f) => f.endsWith('.json'));
    expect(names.length).toBeGreaterThan(0);
    for (const f of names) {
      const m = JSON.parse(readFileSync(join(dir, f), 'utf8')) as { evm?: { preview?: { chains?: Record<string, unknown> } } };
      expect(Object.keys(m.evm?.preview?.chains ?? {}), f).not.toContain('14601');
    }
  });

  it('testnet only', () => {
    expect(problems(BLOCK, 'sandbox-dev', 'mainnet')).toEqual(['evm.preview is testnet only (network mainnet)']);
  });

  it('refuses endpoints that aren’t plain public https URLs: credentials, a path, a query, a fragment, http, an IP, loopback outside local*', () => {
    const fb = 'https://b.example.net';
    for (const [rpc, why] of [
      ['https://user:pw@a.example', 'credentials'],
      ['https://a.example/v2/KEY', 'path'],
      ['https://a.example?key=1', 'query'],
      ['https://a.example#x', 'fragment'],
      ['http://a.example', 'https'],
      ['https://203.0.113.7', 'IP address'],
      ['http://127.0.0.1:8545', 'loopback'],
      ['not a url', 'URL'],
    ] as const) {
      const got = problems(chain(rpc, fb));
      expect(got.length, rpc).toBe(1);
      expect(got[0], rpc).toContain(why);
      expect(messages(withPreview(chain(rpc, fb))).length, rpc).toBeGreaterThan(0);
    }
  });

  it('two different providers: never the same origin, and outside local* envs not the same registrable domain', () => {
    expect(problems(chain('https://a.example', 'https://a.example'))).toEqual(['evm.preview.chains.84532.rpcFallback must be another endpoint (origin) than rpc: the window asks both and compares their answers']);
    expect(problems(chain('https://rpc.example.com', 'https://rpc2.example.com'))[0]).toContain('another provider (registrable domain)');
    // A local* env (the e2e stack's style) may use one host on two ports.
    expect(problems(chain('http://127.0.0.1:4500', 'http://127.0.0.1:4501'), 'local-e2e')).toEqual([]);
    expect(problems(chain('http://127.0.0.1:4500', 'http://127.0.0.1:4500'), 'local-e2e')[0]).toContain('another endpoint (origin)');
  });

  it('the block’s shape is strict: both endpoints required, no other key, no forbidden key anywhere', () => {
    expect(messages(withPreview({ chains: { '84532': { rpc: 'https://a.example' } } })).length).toBeGreaterThan(0);
    expect(messages(withPreview({ ...BLOCK, enabled: true })).length).toBeGreaterThan(0);
    expect(messages(withPreview({ chains: { '84532': { rpc: 'https://a.example', rpcFallback: 'https://b.example.net', key: 'x' } } })).length).toBeGreaterThan(0);
    expect(messages(withPreview({ chains: { '084532': { rpc: 'https://a.example', rpcFallback: 'https://b.example.net' } } })).length).toBeGreaterThan(0);
    const proto = JSON.parse('{"chains":{"__proto__":{"rpc":"https://a.example","rpcFallback":"https://b.example.net"}}}') as unknown;
    expect(messages(withPreview(proto)).join('\n')).toContain('forbidden key __proto__');
    expect(messages({ ...raw(), evm: { preview: BLOCK, other: {} } }).length).toBeGreaterThan(0);
  });

  it('the pages’ table and the CSP’s origins: as written, by chain; every origin once, sorted', () => {
    expect(evmPreviewPageChains(BLOCK)).toEqual({ '84532': BLOCK.chains['84532'], '11155111': BLOCK.chains['11155111'] });
    expect(Object.keys(evmPreviewPageChains(BLOCK))).toEqual(['84532', '11155111']);
    expect(evmPreviewOrigins(BLOCK)).toEqual(['https://base-sepolia-rpc.publicnode.com', 'https://ethereum-sepolia-rpc.publicnode.com', 'https://sepolia.base.org', 'https://sepolia.drpc.org']);
    expect(evmPreviewOrigins({ chains: { '84532': { rpc: 'https://a.example', rpcFallback: 'https://b.example.net' }, '11155111': { rpc: 'https://b.example.net', rpcFallback: 'https://a.example' } } })).toEqual(['https://a.example', 'https://b.example.net']);
  });
});
