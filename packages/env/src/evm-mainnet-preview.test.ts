// Manifest `evm.mainnet.preview`: the approval window's EVM transaction preview on the staff mainnet demo's mainnets
// (Base and Sonic mainnet). Off when absent; sandbox-dev's manifest alone has it, after the Tech Lead's re-derive of each
// chain's Permit2 pin: Base alone, or Base and Sonic (Sonic's switch), so Sonic can be turned off in the manifest alone. The other cases put a block in a copy in memory.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BASE_MAINNET_PAIR, MAINNET_PREVIEW_STATES, SONIC_MAINNET_PAIR, SONIC_OFF, SONIC_ON, inMainnetPreviewState, mainnetPreviewStateOf } from './mainnet-preview.fixture.ts';
import { type EvmPreview, evmMainnetPreviewPinProblems, evmMainnetPreviewProblems, evmPreviewOrigins, evmPreviewPageChains, loadEnv, manifestPath, manifestSchema, PREVIEW_MAINNET_DEMO_EVM_CHAIN_IDS, PREVIEW_TEST_EVM_CHAIN_IDS, repoRoot } from './index.ts';

const raw = (name = 'sandbox-dev'): Record<string, unknown> => JSON.parse(readFileSync(manifestPath(name), 'utf8')) as Record<string, unknown>;
/** The design's two providers on Base mainnet (Coinbase, PublicNode). */
const BASE: EvmPreview = { chains: { '8453': { rpc: 'https://mainnet.base.org', rpcFallback: 'https://base-rpc.publicnode.com' } } };
const chain = (rpc: string, rpcFallback: string, id = '8453'): EvmPreview => ({ chains: { [id]: { rpc, rpcFallback } } });
/** A manifest with `mainnet.preview` added to its own `evm` block (sandbox-dev's has `preview`). */
const withMainnet = (preview: unknown, base: Record<string, unknown> = raw()) => ({ ...base, evm: { ...((base.evm as Record<string, unknown> | undefined) ?? {}), mainnet: { preview } } });
const messages = (m: unknown): string[] => {
  const r = manifestSchema.safeParse(m);
  return r.success ? [] : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
};
const problems = (preview: EvmPreview, name = 'sandbox-dev', network = 'testnet', testPreview?: EvmPreview) => evmMainnetPreviewProblems({ name, network, evm: { mainnet: { preview }, ...(testPreview ? { preview: testPreview } : {}) } }).map((p) => p.message);
const PIN = `0x${'ab'.repeat(32)}`;

describe('evm.mainnet.preview: the staff mainnet demo’s preview, off when absent', () => {
  it('sandbox-dev alone has an `evm.mainnet` block: Base alone, or Base and Sonic (the Sonic switch), exactly the reviewed providers; no other manifest names 8453 or 146 under `evm`', () => {
    const names = readdirSync(join(repoRoot, 'envs')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
    expect(names).toContain('sandbox-dev');
    for (const n of names) {
      const m = loadEnv(n);
      expect(evmMainnetPreviewProblems(m), n).toEqual([]);
      if (n === 'sandbox-dev') continue;
      expect(m.evm?.mainnet, n).toBeUndefined();
      expect(evmMainnetPreviewPinProblems(m, {}, []), n).toEqual([]);
      const evm = JSON.stringify((raw(n).evm as unknown) ?? {});
      expect(evm, n).not.toContain('"mainnet"');
      for (const id of ['"8453"', '"146"']) expect(evm, `${n} ${id}`).not.toContain(id);
    }
    expect(MAINNET_PREVIEW_STATES).toContain(mainnetPreviewStateOf(loadEnv('sandbox-dev')));
  });

  it('the two states are the reviewed ones, and nothing else passes for either: another URL, a chain more, one less, a key more', () => {
    expect(SONIC_OFF.chains).toEqual({ '8453': { rpc: 'https://mainnet.base.org', rpcFallback: 'https://base-rpc.publicnode.com' } });
    expect(SONIC_ON.chains).toEqual({
      '146': { rpc: 'https://rpc.soniclabs.com', rpcFallback: 'https://sonic-rpc.publicnode.com' },
      '8453': { rpc: 'https://mainnet.base.org', rpcFallback: 'https://base-rpc.publicnode.com' },
    });
    const of = (mainnet: unknown) => () => mainnetPreviewStateOf({ evm: { mainnet } } as never);
    for (const s of MAINNET_PREVIEW_STATES) expect(of({ preview: { chains: Object.fromEntries(Object.entries(s.chains).reverse()) } })(), s.name).toBe(s);
    for (const [why, mainnet] of [
      ['absent', undefined],
      ['Sonic alone', { preview: { chains: { '146': SONIC_MAINNET_PAIR } } }],
      ['no chain', { preview: { chains: {} } }],
      ['a third chain', { preview: { chains: { ...SONIC_ON.chains, '1': BASE_MAINNET_PAIR } } }],
      ['another Sonic provider', { preview: { chains: { ...SONIC_ON.chains, '146': { ...SONIC_MAINNET_PAIR, rpcFallback: 'https://sonic.example' } } } }],
      ['Base’s two swapped', { preview: { chains: { '8453': { rpc: BASE_MAINNET_PAIR.rpcFallback, rpcFallback: BASE_MAINNET_PAIR.rpc } } } }],
      ['a key more', { preview: { chains: SONIC_OFF.chains }, sponsor: {} }],
    ] as const) expect(of(mainnet), why).toThrow(/in neither reviewed state/u);
  });

  it.each(MAINNET_PREVIEW_STATES)('sandbox-dev with $name: valid; its pins refused when missing or awaiting the Tech Lead’s re-derive, passing with each pinned and re-derived', (s) => {
    const dev = manifestSchema.parse(inMainnetPreviewState(raw(), s));
    expect(evmMainnetPreviewProblems(dev)).toEqual([]);
    expect(dev.evm?.mainnet).toEqual({ preview: { chains: s.chains } });
    const pinned = { 146: PIN, 8453: PIN };
    expect(evmMainnetPreviewPinProblems(dev, {}, [])).toEqual(s.ids.map((id) => `envs/sandbox-dev.json evm.mainnet.preview.chains.${id}: no Permit2 code hash is pinned for chain ${id} (PERMIT2_CODE_HASHES, docs/operations.md "Permit2 code hash pins"): pin it in a reviewed change before the preview is switched on for that chain`));
    expect(evmMainnetPreviewPinProblems(dev, pinned, [8453, 146])).toEqual(s.ids.map((id) => `envs/sandbox-dev.json evm.mainnet.preview.chains.${id}: the Permit2 pin for chain ${id} awaits the Tech Lead's re-derive (PERMIT2_PINS_AWAITING_TECH_LEAD, docs/operations.md "Permit2 code hash pins"): the preview can't be switched on for that chain until then`));
    expect(evmMainnetPreviewPinProblems(dev, pinned, [146])).toHaveLength(s.sonic ? 1 : 0);
    expect(evmMainnetPreviewPinProblems(dev, pinned, [])).toEqual([]);
  });

  it('the chains are the engine’s mainnet-demo table’s (Base and Sonic mainnet), never a test network', () => {
    expect(PREVIEW_MAINNET_DEMO_EVM_CHAIN_IDS).toEqual([8453, 146]);
    expect(Object.isFrozen(PREVIEW_MAINNET_DEMO_EVM_CHAIN_IDS)).toBe(true);
    for (const id of PREVIEW_MAINNET_DEMO_EVM_CHAIN_IDS) expect(PREVIEW_TEST_EVM_CHAIN_IDS).not.toContain(id);
  });

  it('accepted in a testnet local* or sandbox* env, for Base mainnet with two companies, and kept as written', () => {
    expect(messages(withMainnet(BASE))).toEqual([]);
    expect(manifestSchema.parse(withMainnet(BASE)).evm?.mainnet?.preview).toEqual(BASE);
    expect(problems(BASE)).toEqual([]);
    for (const name of ['sandbox-x', 'local', 'local-e2e-preview']) expect(problems(BASE, name), name).toEqual([]);
    // The pages' table and the CSP's origins, as for `evm.preview`.
    expect(evmPreviewPageChains(BASE)).toEqual({ '8453': { rpc: 'https://mainnet.base.org', rpcFallback: 'https://base-rpc.publicnode.com' } });
    expect(evmPreviewOrigins(BASE)).toEqual(['https://base-rpc.publicnode.com', 'https://mainnet.base.org']);
  });

  it('refused outside a testnet dev env (the demo runs only there)', () => {
    for (const name of ['staging', 'prod-testnet', 'testnet-sandbox', 'dev']) expect(problems(BASE, name), name).toEqual([`evm.mainnet.preview is the staff mainnet demo's, for a testnet dev env (local*, sandbox*) only: ${name} is not one`]);
    expect(problems(BASE, 'sandbox-dev', 'mainnet')).toEqual([`evm.mainnet.preview is the staff mainnet demo's, for a testnet env only (network mainnet)`]);
    // Through the schema, on a copy of a checked-in non-dev manifest.
    const names = readdirSync(join(repoRoot, 'envs')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).filter((n) => !/^(local|sandbox)/u.test(n));
    for (const n of names) expect(messages(withMainnet(BASE, raw(n))).some((x) => x.startsWith('evm.mainnet.preview: evm.mainnet.preview is the staff mainnet demo')), n).toBe(true);
  });

  it('only the table’s chains: Arbitrum and Ethereum mainnet and every test network refused', () => {
    for (const id of ['42161', '1', '84532', '11155111', '421614', '14601']) {
      expect(problems(chain('https://a.example', 'https://b.example.net', id)), id).toEqual([`evm.mainnet.preview.chains: ${id} is not one of the staff mainnet demo's chains the preview covers (8453, 146)`]);
    }
    expect(problems({ chains: {} })).toEqual(['evm.mainnet.preview.chains has 1 to 2 chains']);
  });

  it('Sonic mainnet (146): the list names it (the one Sonic switch), so the schema takes a block for it, alone or with Base', () => {
    expect(PREVIEW_MAINNET_DEMO_EVM_CHAIN_IDS).toEqual([8453, 146]);
    const sonic = { rpc: 'https://rpc.soniclabs.com', rpcFallback: 'https://sonic-rpc.publicnode.com' };
    expect(problems({ chains: { '146': sonic } })).toEqual([]);
    expect(problems({ chains: { '8453': BASE.chains['8453']!, '146': sonic } })).toEqual([]);
    // The same rules as Base's: two companies, public keyless URLs, a testnet dev env only.
    expect(problems({ chains: { '146': { rpc: 'https://rpc.soniclabs.com', rpcFallback: 'https://other.soniclabs.com' } } })).toEqual(['evm.mainnet.preview.chains.146.rpcFallback must be another provider (registrable domain) than rpc outside local* envs (both are https://soniclabs.com): two companies must agree']);
    expect(problems({ chains: { '146': sonic } }, 'staging')).toEqual(["evm.mainnet.preview is the staff mainnet demo's, for a testnet dev env (local*, sandbox*) only: staging is not one"]);
    expect(problems({ chains: { '146': sonic } }, 'sandbox-dev', 'mainnet')).toEqual(["evm.mainnet.preview is the staff mainnet demo's, for a testnet env only (network mainnet)"]);
    // The pin check: while 146's pin awaits the Tech Lead (a list passed here), the build, `gen api` and deploy refuse the block.
    expect(evmMainnetPreviewPinProblems({ name: 'sandbox-dev', network: 'testnet', evm: { mainnet: { preview: { chains: { '146': sonic } } } } }, { 146: PIN }, [421614, 8453, 146])).toEqual([
      'envs/sandbox-dev.json evm.mainnet.preview.chains.146: the Permit2 pin for chain 146 awaits the Tech Lead\'s re-derive (PERMIT2_PINS_AWAITING_TECH_LEAD, docs/operations.md "Permit2 code hash pins"): the preview can\'t be switched on for that chain until then',
    ]);
    expect(evmMainnetPreviewPinProblems({ name: 'sandbox-dev', network: 'testnet', evm: { mainnet: { preview: { chains: { '146': sonic } } } } }, { 146: PIN }, [])).toEqual([]);
  });

  it('two companies: never the same origin, and outside local* envs not the same registrable domain', () => {
    expect(problems(chain('https://mainnet.base.org', 'https://mainnet.base.org'))).toEqual(['evm.mainnet.preview.chains.8453.rpcFallback must be another endpoint (origin) than rpc: the window asks both and compares their answers']);
    expect(problems(chain('https://mainnet.base.org', 'https://developer.base.org'))).toEqual(['evm.mainnet.preview.chains.8453.rpcFallback must be another provider (registrable domain) than rpc outside local* envs (both are https://base.org): two companies must agree']);
    expect(problems(chain('https://a.base.org', 'https://b.base.org'), 'local')).toEqual([]);
  });

  it('public keyless URLs only: credentials, a path (a key in it), a query, http, an IP, loopback outside local* refused', () => {
    for (const bad of ['https://user:pw@mainnet.base.org', 'https://base-mainnet.g.alchemy.com/v2/KEY', 'https://mainnet.base.org/?key=1', 'http://mainnet.base.org', 'https://1.2.3.4', 'https://127.0.0.1:8545', 'https://mainnet.base.org#x']) {
      const p = problems(chain(bad, 'https://base-rpc.publicnode.com'));
      expect(p.length, bad).toBe(1);
      expect(p[0], bad).toMatch(/^evm\.mainnet\.preview\.chains\.8453\.rpc /u);
    }
  });

  it('outside local* envs no mainnet endpoint at an origin `evm.preview` uses for a test network', () => {
    const test: EvmPreview = { chains: { '84532': { rpc: 'https://base-rpc.publicnode.com', rpcFallback: 'https://sepolia.base.org' } } };
    expect(problems(BASE, 'sandbox-dev', 'testnet', test)).toEqual(['evm.mainnet.preview.chains.8453.rpcFallback is also a test network provider in evm.preview: a mainnet endpoint must be an origin of its own']);
  });

  it('the shape is strict: both endpoints required, no other key in the block or in `evm.mainnet`, no forbidden key', () => {
    expect(messages(withMainnet({ chains: { '8453': { rpc: 'https://mainnet.base.org' } } })).length).toBeGreaterThan(0);
    expect(messages(withMainnet({ chains: { '8453': { ...BASE.chains['8453'], key: 'x' } } })).length).toBeGreaterThan(0);
    expect(messages({ ...raw(), evm: { mainnet: { preview: BASE, sponsor: {} } } }).length).toBeGreaterThan(0);
    expect(messages({ ...raw(), evm: JSON.parse('{"mainnet":{"__proto__":{"x":1},"preview":{"chains":{}}}}') as unknown }).some((x) => x.includes('forbidden key __proto__'))).toBe(true);
  });
});

describe('evm.mainnet.preview’s Permit2 pins (build and deploy: evmMainnetPreviewPinProblems)', () => {
  const m = (name = 'sandbox-dev', network = 'testnet') => ({ name, network, evm: { mainnet: { preview: BASE } } });

  it('while Base mainnet’s pin awaits the Tech Lead, the block is refused whatever else is right', () => {
    expect(evmMainnetPreviewPinProblems(m(), { 8453: PIN }, [421614, 8453, 146])).toEqual([
      `envs/sandbox-dev.json evm.mainnet.preview.chains.8453: the Permit2 pin for chain 8453 awaits the Tech Lead's re-derive (PERMIT2_PINS_AWAITING_TECH_LEAD, docs/operations.md "Permit2 code hash pins"): the preview can't be switched on for that chain until then`,
    ]);
  });

  it('no pin, or one not a lowercase keccak-256: refused; pinned and not awaiting: fine', () => {
    expect(evmMainnetPreviewPinProblems(m(), {}, [])).toEqual([`envs/sandbox-dev.json evm.mainnet.preview.chains.8453: no Permit2 code hash is pinned for chain 8453 (PERMIT2_CODE_HASHES, docs/operations.md "Permit2 code hash pins"): pin it in a reviewed change before the preview is switched on for that chain`]);
    expect(evmMainnetPreviewPinProblems(m(), { 8453: PIN.toUpperCase().replace('0X', '0x') }, [])).toEqual([`envs/sandbox-dev.json evm.mainnet.preview.chains.8453: the Permit2 pin for chain 8453 is not a keccak-256 in lowercase hex (PERMIT2_CODE_HASHES)`]);
    // An inherited key is no pin.
    expect(evmMainnetPreviewPinProblems(m(), Object.create({ 8453: PIN }) as Record<number, string>, [])).toHaveLength(1);
    expect(evmMainnetPreviewPinProblems(m(), { 8453: PIN }, [])).toEqual([]);
  });

  it('outside a testnet dev env: refused first, whatever the pins say (a manifest that skipped the schema)', () => {
    expect(evmMainnetPreviewPinProblems(m('staging'), { 8453: PIN }, [])).toEqual([`envs/staging.json: evm.mainnet.preview is the staff mainnet demo's, for local*/sandbox* envs only: staging is not one`]);
    expect(evmMainnetPreviewPinProblems(m('sandbox-dev', 'mainnet'), { 8453: PIN }, [])).toEqual([`envs/sandbox-dev.json: evm.mainnet.preview is for a testnet env only (network mainnet): nothing is checked against the Permit2 pins until that is fixed`]);
  });
});
