// Manifest `evm.preview` (D976 phase 2): the approval window's EVM transaction preview switch, its schema and rules.
// Off by default: no manifest in envs/ has the block. Every case adds it to a copy in memory.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { evmPreviewOrigins, evmPreviewPageChains, evmPreviewProblems, loadEnv, manifestPath, manifestSchema, PREVIEW_TEST_EVM_CHAIN_IDS, repoRoot, SPONSOR_TEST_EVM_CHAIN_IDS, type EvmPreview } from './index.ts';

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
  it('no manifest in envs/ has it: the preview is off in every env', () => {
    const names = readdirSync(join(repoRoot, 'envs')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
    expect(names.length).toBeGreaterThan(0);
    for (const n of names) {
      expect(loadEnv(n).evm?.preview, n).toBeUndefined();
      expect(JSON.stringify(JSON.parse(readFileSync(manifestPath(n), 'utf8'))), n).not.toContain('"preview"');
    }
    expect(evmPreviewOrigins(undefined)).toEqual([]);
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
