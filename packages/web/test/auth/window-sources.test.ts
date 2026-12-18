// @vitest-environment happy-dom
// M2f: the approval window's Solana and Sui test-run sources are chosen by the request's network. Devnet (Solana) and
// testnet (Sui) are as before: the manifest's `preview` pair, built once per window. Mainnet comes only from the
// manifest's `mainnet.preview` pair, built only when a mainnet request first asks, and told `mainnet`, so each
// provider must prove it is on mainnet (core source.ts; its own tests cover the proof). A mainnet request without that
// pair, or any other network name, has no source: fail closed. Only the test networks reach a window today (core
// approval.ts), which the last tests pin. The core source constructors are wrapped (still real) to see what each is
// told; nothing here touches a network.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { newRequestId } from '@hana-id/core';
import type { SolanaTestRun, SolanaTestRunSource } from '@hana-id/core/solana-preview';
import type { SuiTestRun, SuiTestRunSource } from '@hana-id/core/sui-preview';
import { base58 } from '@scure/base';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startApprovePage } from '../../src/auth/approve-page.ts';
import { solanaWindowSource, solanaWindowSources } from '../../src/auth/preview/solana-test-run.ts';
import { suiWindowSource, suiWindowSources } from '../../src/auth/preview/sui-test-run.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { suiSend } from '../sui-bytes.ts';
import { ENV, FakeWindow, PARTNER, type RemoteWindow, asWindow, remoteWindow, resetDom } from './helpers.ts';

const seen = vi.hoisted(() => ({ solana: [] as { network: unknown; names: string[] }[], sui: [] as { network: unknown; names: string[] }[] }));
vi.mock('@hana-id/core/solana-preview', async (importOriginal) => {
  const real = await importOriginal<typeof import('@hana-id/core/solana-preview')>();
  return {
    ...real,
    solanaTestRunSource: (o: Parameters<typeof real.solanaTestRunSource>[0]) => {
      seen.solana.push({ network: o.network, names: o.endpoints.map((e) => e.name) });
      return real.solanaTestRunSource(o);
    },
  };
});
vi.mock('@hana-id/core/sui-preview', async (importOriginal) => {
  const real = await importOriginal<typeof import('@hana-id/core/sui-preview')>();
  return {
    ...real,
    suiTestRunSource: (o: Parameters<typeof real.suiTestRunSource>[0]) => {
      seen.sui.push({ network: o.network, names: o.endpoints.map((e) => e.name) });
      return real.suiTestRunSource(o);
    },
  };
});

const SOL_DEV = Object.freeze({ rpc: 'https://solana-dev-a.example', rpcFallback: 'https://solana-dev-b.example.net' });
const SOL_MAIN = Object.freeze({ rpc: 'https://solana-main-a.example', rpcFallback: 'https://solana-main-b.example.net' });
const SUI_TEST = Object.freeze({ grpc: 'https://sui-test-a.example', grpcFallback: 'https://sui-test-b.example.net' });
const SUI_MAIN = Object.freeze({ grpc: 'https://sui-main-a.example', grpcFallback: 'https://sui-main-b.example.net' });
const OTHER_NAMES = ['mainnet-beta', 'Mainnet', 'MAINNET', ' mainnet', 'testnet', 'devnet ', 'localnet', '', '__proto__', 'constructor'];

beforeEach(() => {
  seen.solana.length = 0;
  seen.sui.length = 0;
});

describe('Solana: the source for a network', () => {
  it('devnet by default, from `solanaPreview`, told devnet: unchanged', () => {
    expect(solanaWindowSource({ solanaPreview: SOL_DEV, solanaMainnetPreview: SOL_MAIN }, vi.fn())?.name).toBe(`agree(${SOL_DEV.rpc}, ${SOL_DEV.rpcFallback})`);
    expect(seen.solana).toEqual([{ network: 'devnet', names: [SOL_DEV.rpc, SOL_DEV.rpcFallback] }]);
  });

  it('mainnet from `solanaMainnetPreview` only, told mainnet', () => {
    expect(solanaWindowSource({ solanaPreview: SOL_DEV, solanaMainnetPreview: SOL_MAIN }, vi.fn(), 'mainnet')?.name).toBe(`agree(${SOL_MAIN.rpc}, ${SOL_MAIN.rpcFallback})`);
    expect(seen.solana).toEqual([{ network: 'mainnet', names: [SOL_MAIN.rpc, SOL_MAIN.rpcFallback] }]);
  });

  it('mainnet without the mainnet pair: none, and the devnet pair is never used for it', () => {
    expect(solanaWindowSource({ solanaPreview: SOL_DEV }, vi.fn(), 'mainnet')).toBeNull();
    expect(seen.solana).toEqual([]);
  });

  it.each(OTHER_NAMES)('another network name (%j): none', (name) => {
    expect(solanaWindowSource({ solanaPreview: SOL_DEV, solanaMainnetPreview: SOL_MAIN }, vi.fn(), name as 'mainnet')).toBeNull();
    expect(solanaWindowSources({ solanaPreview: SOL_DEV, solanaMainnetPreview: SOL_MAIN }, vi.fn()).forNetwork(name)).toBeNull();
    expect(seen.solana.map((s) => s.network)).toEqual(['devnet']);
  });

  it('a mainnet URL the transport refuses: none', () => {
    expect(solanaWindowSource({ solanaMainnetPreview: { rpc: 'http://a.example', rpcFallback: SOL_MAIN.rpcFallback } }, vi.fn(), 'mainnet')).toBeNull();
  });
});

describe('Solana: one window’s sources', () => {
  it('devnet’s at once; mainnet’s only when first asked, then the same one', () => {
    const sources = solanaWindowSources({ solanaPreview: SOL_DEV, solanaMainnetPreview: SOL_MAIN }, vi.fn());
    expect(seen.solana.map((s) => s.network)).toEqual(['devnet']);
    const dev = sources.forNetwork('devnet');
    expect(sources.forNetwork('devnet')).toBe(dev);
    const main = sources.forNetwork('mainnet');
    expect(main?.name).toBe(`agree(${SOL_MAIN.rpc}, ${SOL_MAIN.rpcFallback})`);
    expect(sources.forNetwork('mainnet')).toBe(main);
    expect(main).not.toBe(dev);
    expect(seen.solana.map((s) => s.network)).toEqual(['devnet', 'mainnet']);
  });

  it('no mainnet pair: a mainnet request has none (fail closed), asked any number of times', () => {
    const sources = solanaWindowSources({ solanaPreview: SOL_DEV }, vi.fn(), { mainnet: fakeSolana() });
    expect(sources.forNetwork('mainnet')).toBeNull();
    expect(sources.forNetwork('mainnet')).toBeNull();
    expect(sources.forNetwork('devnet')).not.toBeNull();
  });

  it('only a mainnet pair: devnet has none', () => {
    const sources = solanaWindowSources({ solanaMainnetPreview: SOL_MAIN }, vi.fn());
    expect(sources.forNetwork('devnet')).toBeNull();
    expect(sources.forNetwork('mainnet')).not.toBeNull();
  });

  it('given sources stand in only where the build has that network’s pair', () => {
    const dev = fakeSolana();
    const main = fakeSolana();
    const sources = solanaWindowSources({ solanaPreview: SOL_DEV, solanaMainnetPreview: SOL_MAIN }, vi.fn(), { devnet: dev, mainnet: main });
    expect(sources.forNetwork('devnet')).toBe(dev);
    expect(sources.forNetwork('mainnet')).toBe(main);
    expect(seen.solana).toEqual([]);
    expect(solanaWindowSources({}, vi.fn(), { devnet: dev, mainnet: main }).forNetwork('devnet')).toBeNull();
  });
});

// D1173: the staff mainnet demo's test run may rest on one provider (PublicNode): built only in a demo build (a dev
// env on testnet, the build's own constants), refused (none) in any other build, a given source included. Hostile
// cases are marked H.
describe('Solana mainnet on one provider: a demo build only (D1173)', () => {
  const ONE = Object.freeze({ rpc: 'https://solana-main-a.example' });
  const DEMO = { devEnv: true, network: 'testnet' as const };

  it('a test app’s request in a demo build: one source on the one provider, told mainnet and oneProvider', () => {
    const src = solanaWindowSource({ ...DEMO, solanaMainnetPreview: ONE }, vi.fn(), 'mainnet', { testApp: true });
    expect(src?.name).toBe(`one(${ONE.rpc})`);
    expect(seen.solana).toEqual([{ network: 'mainnet', names: [ONE.rpc] }]);
    const sources = solanaWindowSources({ ...DEMO, solanaPreview: SOL_DEV, solanaMainnetPreview: ONE }, vi.fn());
    expect(sources.forNetwork('mainnet', { testApp: true })?.name).toBe(`one(${ONE.rpc})`);
  });

  it('H a live app’s window in sandbox-dev (no test-app mark): no one-provider source, a given one included; a test app’s later request still gets it', () => {
    const env = { ...DEMO, solanaPreview: SOL_DEV, solanaMainnetPreview: ONE };
    for (const o of [undefined, {}, { testApp: false }, { testApp: 'true' as never }]) {
      expect(solanaWindowSource(env, vi.fn(), 'mainnet', o)).toBeNull();
      expect(solanaWindowSources(env, vi.fn()).forNetwork('mainnet', o)).toBeNull();
      expect(solanaWindowSources(env, vi.fn(), { mainnet: fakeSolana() }).forNetwork('mainnet', o)).toBeNull();
    }
    expect(seen.solana.every((x) => x.network === 'devnet')).toBe(true);
    // The refusal is per request, not memoised for the window; and a live request after it is refused again.
    const sources = solanaWindowSources(env, vi.fn());
    expect(sources.forNetwork('mainnet')).toBeNull();
    const main = sources.forNetwork('mainnet', { testApp: true });
    expect(main?.name).toBe(`one(${ONE.rpc})`);
    expect(sources.forNetwork('mainnet', { testApp: false })).toBeNull();
    expect(sources.forNetwork('mainnet', { testApp: true })).toBe(main);
  });

  it('the window passes each request’s own test-app mark (the vault’s pk_test_ check) to the Solana sources', () => {
    const page = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../src/auth/approve-page.ts'), 'utf8');
    expect(page).toContain('solanaSources?.forNetwork(decoded.network, { testApp: msg.testApp === true })');
    expect(page.match(/solanaSources\?\.forNetwork\(/gu)).toHaveLength(1);
  });

  it('H a two-provider pair needs no test-app mark (the pair rule is unchanged)', () => {
    expect(solanaWindowSources({ ...DEMO, solanaMainnetPreview: SOL_MAIN }, vi.fn()).forNetwork('mainnet')?.name).toBe(`agree(${SOL_MAIN.rpc}, ${SOL_MAIN.rpcFallback})`);
  });

  it.each<[string, Record<string, unknown>]>([
    ['no build marks', {}],
    ['a production build (devEnv false)', { devEnv: false, network: 'testnet' }],
    ['a mainnet build', { devEnv: true, network: 'mainnet' }],
    ['devEnv a truthy string', { devEnv: 'true', network: 'testnet' }],
    ['network missing', { devEnv: true }],
  ])('H %s: one provider builds no source (fail closed), a given one included', (_, marks) => {
    const env = { ...marks, solanaPreview: SOL_DEV, solanaMainnetPreview: ONE } as never;
    expect(solanaWindowSource(env, vi.fn(), 'mainnet', { testApp: true })).toBeNull();
    expect(solanaWindowSources(env, vi.fn()).forNetwork('mainnet', { testApp: true })).toBeNull();
    expect(solanaWindowSources(env, vi.fn(), { mainnet: fakeSolana() }).forNetwork('mainnet', { testApp: true })).toBeNull();
    expect(seen.solana.every((x) => x.network === 'devnet')).toBe(true);
  });

  it('H devnet never runs on one provider, even in a demo build (its pair is the manifest’s rule)', () => {
    const env = { ...DEMO, solanaPreview: { rpc: SOL_DEV.rpc } } as never;
    expect(solanaWindowSource(env, vi.fn())).toBeNull();
    expect(solanaWindowSources(env, vi.fn(), { devnet: fakeSolana() }).forNetwork('devnet')).toBeNull();
  });

  it('H the one provider’s URL the transport refuses (plain http, credentials): none', () => {
    for (const rpc of ['http://a.example', 'https://u:p@a.example']) expect(solanaWindowSource({ ...DEMO, solanaMainnetPreview: { rpc } }, vi.fn(), 'mainnet', { testApp: true }), rpc).toBeNull();
  });

  it('H a second that isn’t a string: none, in any build and for any request, a given source included', () => {
    for (const marks of [DEMO, {}, { devEnv: false, network: 'testnet' }]) {
      const env = { ...marks, solanaMainnetPreview: { rpc: ONE.rpc, rpcFallback: null } } as never;
      for (const o of [{ testApp: true }, {}]) {
        expect(solanaWindowSource(env, vi.fn(), 'mainnet', o)).toBeNull();
        expect(solanaWindowSources(env, vi.fn(), { mainnet: fakeSolana() }).forNetwork('mainnet', o)).toBeNull();
      }
    }
  });

  it('two in any build: the pair as before (the demo marks change nothing)', () => {
    for (const marks of [{}, DEMO, { devEnv: false, network: 'testnet' as const }]) expect(solanaWindowSource({ ...marks, solanaMainnetPreview: SOL_MAIN }, vi.fn(), 'mainnet')?.name).toBe(`agree(${SOL_MAIN.rpc}, ${SOL_MAIN.rpcFallback})`);
  });
});

describe('Sui: the source for a network', () => {
  it('testnet by default, from `suiPreview`, told testnet: unchanged', () => {
    expect(suiWindowSource({ suiPreview: SUI_TEST, suiMainnetPreview: SUI_MAIN }, vi.fn())?.name).toBe(`agree(${SUI_TEST.grpc}, ${SUI_TEST.grpcFallback})`);
    expect(seen.sui).toEqual([{ network: 'testnet', names: [SUI_TEST.grpc, SUI_TEST.grpcFallback] }]);
  });

  it('mainnet from `suiMainnetPreview` only, told mainnet', () => {
    expect(suiWindowSource({ suiPreview: SUI_TEST, suiMainnetPreview: SUI_MAIN }, vi.fn(), 'mainnet')?.name).toBe(`agree(${SUI_MAIN.grpc}, ${SUI_MAIN.grpcFallback})`);
    expect(seen.sui).toEqual([{ network: 'mainnet', names: [SUI_MAIN.grpc, SUI_MAIN.grpcFallback] }]);
  });

  it('mainnet without the mainnet pair: none, and the testnet pair is never used for it', () => {
    expect(suiWindowSource({ suiPreview: SUI_TEST }, vi.fn(), 'mainnet')).toBeNull();
    expect(seen.sui).toEqual([]);
  });

  it.each(OTHER_NAMES.map((n) => (n === 'testnet' ? 'devnet' : n)))('another network name (%j): none', (name) => {
    expect(suiWindowSource({ suiPreview: SUI_TEST, suiMainnetPreview: SUI_MAIN }, vi.fn(), name as 'mainnet')).toBeNull();
    expect(suiWindowSources({ suiPreview: SUI_TEST, suiMainnetPreview: SUI_MAIN }, vi.fn()).forNetwork(name)).toBeNull();
    expect(seen.sui.map((s) => s.network)).toEqual(['testnet']);
  });

  it('a mainnet URL the transport refuses: none', () => {
    expect(suiWindowSource({ suiMainnetPreview: { grpc: 'http://a.example', grpcFallback: SUI_MAIN.grpcFallback } }, vi.fn(), 'mainnet')).toBeNull();
  });
});

describe('Sui: one window’s sources', () => {
  it('testnet’s at once; mainnet’s only when first asked, then the same one', () => {
    const sources = suiWindowSources({ suiPreview: SUI_TEST, suiMainnetPreview: SUI_MAIN }, vi.fn());
    expect(seen.sui.map((s) => s.network)).toEqual(['testnet']);
    const test = sources.forNetwork('testnet');
    const main = sources.forNetwork('mainnet');
    expect(main?.name).toBe(`agree(${SUI_MAIN.grpc}, ${SUI_MAIN.grpcFallback})`);
    expect(sources.forNetwork('mainnet')).toBe(main);
    expect(main).not.toBe(test);
    expect(seen.sui.map((s) => s.network)).toEqual(['testnet', 'mainnet']);
  });

  it('no mainnet pair: a mainnet request has none (fail closed)', () => {
    const sources = suiWindowSources({ suiPreview: SUI_TEST }, vi.fn(), { mainnet: fakeSui() });
    expect(sources.forNetwork('mainnet')).toBeNull();
    expect(sources.forNetwork('testnet')).not.toBeNull();
  });

  it('given sources stand in only where the build has that network’s pair', () => {
    const test = fakeSui();
    const main = fakeSui();
    const sources = suiWindowSources({ suiPreview: SUI_TEST, suiMainnetPreview: SUI_MAIN }, vi.fn(), { testnet: test, mainnet: main });
    expect(sources.forNetwork('testnet')).toBe(test);
    expect(sources.forNetwork('mainnet')).toBe(main);
    expect(suiWindowSources({}, vi.fn(), { testnet: test, mainnet: main }).forNetwork('mainnet')).toBeNull();
  });
});

// The window itself: a test-network request runs on its own network's source, and the mainnet source is never built
// or asked; a request naming mainnet is refused before any source (core approval.ts), so nothing runs or is fetched.
const NEVER = new Promise<never>(() => undefined);
function fakeSolana(): SolanaTestRunSource & { runs: number } {
  const s = { name: 'fake', runs: 0, run: () => (s.runs++, NEVER as Promise<SolanaTestRun>), recheck: () => NEVER, tokenCheck: () => NEVER };
  return s as unknown as SolanaTestRunSource & { runs: number };
}
function fakeSui(): SuiTestRunSource & { runs: number } {
  const s = { name: 'fake', runs: 0, run: () => (s.runs++, NEVER as Promise<SuiTestRun>), recheck: () => NEVER, tokenCheck: () => NEVER };
  return s as unknown as SuiTestRunSource & { runs: number };
}

const SOL_ME = new Uint8Array(32).fill(5);
const u64 = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
};
const SOL_BYTES = Uint8Array.from([1, 0, 1, 3, ...SOL_ME, ...new Uint8Array(32).fill(6), ...new Uint8Array(32), ...new Uint8Array(32).fill(7), 1, 2, 2, 0, 1, 12, 2, 0, 0, 0, ...u64(500_000_000n)]);
const SUI_ME = `0x${'05'.repeat(32)}`;
const ALL: HanaEnv = Object.freeze({
  ...ENV,
  solana: Object.freeze({ network: 'devnet' as const, rpc: 'https://api.devnet.solana.com' }),
  sui: Object.freeze({ network: 'testnet' as const, graphql: 'https://graphql.testnet.sui.io/graphql' }),
  solanaPreview: SOL_DEV,
  solanaMainnetPreview: SOL_MAIN,
  suiPreview: SUI_TEST,
  suiMainnetPreview: SUI_MAIN,
});
const request = (chain: 'solana' | 'sui', context: Record<string, string>) => ({
  v: 1,
  t: 'hana:approve-request',
  id: newRequestId(),
  appName: 'Demo',
  parentOrigin: PARTNER,
  kind: chain === 'solana' ? 'solana_tx' : 'sui_tx',
  chain,
  address: chain === 'solana' ? base58.encode(SOL_ME) : SUI_ME,
  bytes: chain === 'solana' ? SOL_BYTES : suiSend(SUI_ME, { mist: 500_000_000n }),
  context,
  position: 1,
  queued: 1,
});

let win: FakeWindow;
let vault: RemoteWindow;
let page: ReturnType<typeof startApprovePage> | undefined;
let fetches: string[];
function open(given: { solanaTestRun?: SolanaTestRunSource; solanaMainnetTestRun?: SolanaTestRunSource; suiTestRun?: SuiTestRunSource; suiMainnetTestRun?: SuiTestRunSource }): void {
  win = new FakeWindow('/approve');
  vault = remoteWindow();
  win.opener = asWindow(vault);
  const f = vi.fn(async (url: string) => {
    fetches.push(url);
    return new Response('{}', { status: 500 });
  });
  page = startApprovePage({ win, env: ALL, isGesture: () => true, fetch: f, ...given });
  win.dispatch('focus');
}

describe('the window picks by the request’s network', () => {
  beforeEach(() => {
    resetDom();
    fetches = [];
    vi.useFakeTimers();
  });
  afterEach(() => {
    page?.stop();
    page = undefined;
    vi.useRealTimers();
  });

  it('a devnet Solana send runs on devnet’s source; mainnet’s is never built or asked', async () => {
    const dev = fakeSolana();
    open({ solanaTestRun: dev });
    win.message(request('solana', { solanaNetwork: 'devnet' }), ENV.vaultOrigin, vault);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(dev.runs).toBe(1);
    expect(seen.solana.filter((s) => s.network === 'mainnet')).toEqual([]);
    expect(fetches.filter((u) => u.includes('-main-'))).toEqual([]);
  });

  it('a testnet Sui send runs on testnet’s source; mainnet’s is never built or asked', async () => {
    const test = fakeSui();
    open({ suiTestRun: test });
    win.message(request('sui', { suiNetwork: 'testnet' }), ENV.vaultOrigin, vault);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(test.runs).toBe(1);
    expect(seen.sui.filter((s) => s.network === 'mainnet')).toEqual([]);
    expect(fetches.filter((u) => u.includes('-main-'))).toEqual([]);
  });

  it('M3d: a Solana mainnet send runs on mainnet’s source, built when it first asks; devnet’s is never asked', async () => {
    const sources = { solanaTestRun: fakeSolana(), solanaMainnetTestRun: fakeSolana() };
    open(sources);
    win.message(request('solana', { solanaNetwork: 'mainnet' }), ENV.vaultOrigin, vault);
    await vi.advanceTimersByTimeAsync(1_000);
    expect([sources.solanaTestRun.runs, sources.solanaMainnetTestRun.runs]).toEqual([0, 1]);
    expect(seen.solana.filter((s) => s.network === 'devnet')).toEqual([]);
  });

  it('M3e: a Sui mainnet send runs on mainnet’s source, built when it first asks; testnet’s is never asked', async () => {
    const sources = { suiTestRun: fakeSui(), suiMainnetTestRun: fakeSui() };
    open(sources);
    win.message(request('sui', { suiNetwork: 'mainnet' }), ENV.vaultOrigin, vault);
    await vi.advanceTimersByTimeAsync(1_000);
    expect([sources.suiTestRun.runs, sources.suiMainnetTestRun.runs]).toEqual([0, 1]);
    expect(seen.sui.filter((s) => s.network === 'testnet')).toEqual([]);
  });

  it.each([
    ['solana', { solanaNetwork: 'mainnet-beta' }],
    ['sui', { suiNetwork: 'Mainnet' }],
    ['sui', { suiNetwork: 'mainnet-beta' }],
  ] as const)('a %s request naming %j today: refused before any source (no network of that name)', async (chain, context) => {
    const sources = { solanaTestRun: fakeSolana(), solanaMainnetTestRun: fakeSolana(), suiTestRun: fakeSui(), suiMainnetTestRun: fakeSui() };
    open(sources);
    win.message(request(chain, context), ENV.vaultOrigin, vault);
    await vi.advanceTimersByTimeAsync(1_000);
    expect([sources.solanaTestRun.runs, sources.solanaMainnetTestRun.runs, sources.suiTestRun.runs, sources.suiMainnetTestRun.runs]).toEqual([0, 0, 0, 0]);
    expect(fetches).toEqual([]);
    expect(document.querySelector('button.primary, .actions.decide button[data-action="approve"]')).toBeNull();
  });
});
