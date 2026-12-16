// The size check (Solana and Sui design, part 5): each entry is bundled as an app's bundler would bundle it (esbuild,
// minified, ES2022, for the browser, code splitting on), and the bundles are read from esbuild's own metafile.
//
// 1. Size. The main entry (`@hana-id/sodax`, EVM and Stellar) must not grow past its measured baseline plus a small
//    margin: an app that uses Sodax only on EVM or Stellar must not pay for the Solana and Sui work. Measured as the
//    add-on's own code, with @hana-id/web and @hana-id/core left out (an app has those anyway, and they change on their
//    own), so a change to web or core never trips this. Every entry's numbers are recorded here and in
//    docs/sodax-sdk-integration.md section 6, and held only loosely (a quarter either way) so the docs stay near.
// 2. Libraries. The whole graph is bundled (web, core and their libraries in), and no entry may carry a Solana or Sui
//    library: @solana/* (web3.js, spl-token, the wallet adapters), @mysten/*, @sodax/wallet-sdk-core or anything else
//    of @sodax at run time (@sodax/types is types only), or @wallet-standard/*. The one exception is the app's own
//    @mysten/sui in `@hana-id/sodax/sui`: only by import(), on first use, never in the entry's first chunk.
//
// Raising the baseline is a choice: re-measure (the numbers print when the test fails), say why in the PR, and update
// the docs' numbers in the same branch.
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { type BuildOptions, type Metafile, build } from 'esbuild';
import { describe, expect, it } from 'vitest';

const PKG_DIR = fileURLToPath(new URL('..', import.meta.url));

/** The main entry's own code, measured 2026-12-17 on origin/next @ 44ea9863e with esbuild 0.28.2 (bytes). */
const MAIN_BASELINE = { minified: 9_947, gzip: 3_723 } as const;
/** The margin over the baseline before the check fails: 5 %, about 500 bytes minified. */
const MARGIN = 0.05;

/** Recorded, not capped (same measurement): each entry's own code, and the whole bundle with web and core in. */
const MEASURED = {
  index: { own: { minified: 9_947, gzip: 3_723 }, full: { minified: 35_645, gzip: 11_901 } },
  solana: { own: { minified: 13_898, gzip: 5_202 }, full: { minified: 90_735, gzip: 33_919 } },
  sui: { own: { minified: 12_795, gzip: 4_804 }, full: { minified: 88_845, gzip: 31_743 } },
} as const;

type Entry = keyof typeof MEASURED;
const ENTRIES = Object.keys(MEASURED) as Entry[];

/** The libraries no entry may carry (the package name of a bundled node_modules file). */
const FORBIDDEN = /^(?:@solana\/|@mysten\/|@sodax\/|@wallet-standard\/|bs58$|@coral-xyz\/)/u;
/** The libraries each entry does carry, through @hana-id/core (its codecs and hashes). A new one shows up here. */
const LIBRARIES: Record<Entry, string[]> = {
  index: ['@noble/hashes'],
  solana: ['@noble/curves', '@noble/hashes', '@scure/base'],
  sui: ['@noble/curves', '@noble/hashes', '@scure/base'],
};

const BASE: BuildOptions = {
  absWorkingDir: PKG_DIR,
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  splitting: true,
  outdir: 'out',
  metafile: true,
  logLevel: 'silent',
};

interface Bundle {
  /** The entry's first chunk and every chunk it imports statically: what loads with the entry. */
  readonly first: { minified: number; gzip: number; inputs: string[] };
  /** Inputs only in chunks reached by import(). */
  readonly lazy: string[];
  /** Specifiers left out of the bundle, with how the first part imports them. */
  readonly externals: { path: string; kind: string }[];
}

async function bundle(options: BuildOptions): Promise<Bundle> {
  const result = await build({ ...BASE, ...options });
  const meta: Metafile | undefined = result.metafile;
  if (!meta) throw new Error('esbuild gave no metafile');
  const outputs = meta.outputs;
  const entryOut = Object.keys(outputs).find((o) => outputs[o]?.entryPoint !== undefined);
  if (!entryOut) throw new Error('no entry chunk');
  const firstChunks = new Set<string>();
  const walk = (o: string): void => {
    if (firstChunks.has(o)) return;
    firstChunks.add(o);
    for (const i of outputs[o]?.imports ?? []) if (!i.external && i.kind === 'import-statement') walk(i.path);
  };
  walk(entryOut);
  const bytes = (o: string): Uint8Array => {
    const file = result.outputFiles?.find((f) => f.path.endsWith(`/${o}`) || f.path === o);
    if (!file) throw new Error(`no output ${o}`);
    return file.contents;
  };
  const inputsOf = (o: string): string[] => Object.keys(outputs[o]?.inputs ?? {});
  const first = [...firstChunks];
  const firstInputs = new Set(first.flatMap(inputsOf));
  const lazy = Object.keys(outputs)
    .filter((o) => !firstChunks.has(o) && !o.endsWith('.map'))
    .flatMap(inputsOf)
    .filter((i) => !firstInputs.has(i));
  const all = first.map(bytes);
  const joined = Buffer.concat(all.map((b) => Buffer.from(b)));
  return {
    first: { minified: joined.length, gzip: gzipSync(joined).length, inputs: [...firstInputs] },
    lazy: [...new Set(lazy)],
    externals: first.flatMap((o) => (outputs[o]?.imports ?? []).filter((i) => i.external).map((i) => ({ path: i.path, kind: i.kind }))),
  };
}

/** The package a bundled input belongs to (`@noble/curves`), or undefined for the workspace's own source. */
const packageOf = (input: string): string | undefined => /.*node_modules\/((?:@[^/]+\/)?[^/]+)\//u.exec(input)?.[1];
const packages = (inputs: readonly string[]): string[] => [...new Set(inputs.map(packageOf).filter((p): p is string => p !== undefined))].sort();

/** The app's own @mysten/sui stays out of every bundle here, as an app's bundler would resolve it to the app's copy. */
const PEER = ['@mysten/sui', '@mysten/sui/*'];

const own = (entry: Entry): Promise<Bundle> => bundle({ entryPoints: [`src/${entry}.ts`], external: ['@hana-id/*', ...PEER] });
const full = (entry: Entry): Promise<Bundle> => bundle({ entryPoints: [`src/${entry}.ts`], external: PEER });

describe('bundle size', { timeout: 60_000, retry: 0 }, () => {
  it(`the main entry's own code stays within ${MARGIN * 100} % of its baseline (${MAIN_BASELINE.minified} B minified, ${MAIN_BASELINE.gzip} B gzip)`, async () => {
    const { first } = await own('index');
    const report = `measured ${first.minified} B minified, ${first.gzip} B gzip; baseline ${MAIN_BASELINE.minified} / ${MAIN_BASELINE.gzip}`;
    expect(first.minified, report).toBeLessThanOrEqual(Math.floor(MAIN_BASELINE.minified * (1 + MARGIN)));
    expect(first.gzip, report).toBeLessThanOrEqual(Math.floor(MAIN_BASELINE.gzip * (1 + MARGIN)));
    // A shrink well below the baseline means the baseline is stale: measure again and lower it.
    expect(first.minified, report).toBeGreaterThanOrEqual(Math.floor(MAIN_BASELINE.minified * (1 - 4 * MARGIN)));
  });

  it('the main entry is the add-on’s EVM and Stellar modules and nothing else of it', async () => {
    const { first, lazy } = await own('index');
    expect(first.inputs.sort()).toEqual(['src/evm.ts', 'src/http.ts', 'src/index.ts', 'src/stellar.ts']);
    expect(lazy).toEqual([]);
  });

  it.each(ENTRIES)('%s: the numbers recorded here are still close, within a quarter (if not, measure again and update the docs)', async (entry) => {
    const [o, f] = await Promise.all([own(entry), full(entry)]);
    const now = { own: { minified: o.first.minified, gzip: o.first.gzip }, full: { minified: f.first.minified, gzip: f.first.gzip } };
    // Loosely (a quarter either way): the main entry's tight cap is the test above; this one keeps the recorded
    // numbers, and the docs that quote them, from drifting far. The full bundle also moves with web and core.
    for (const part of ['own', 'full'] as const) {
      for (const k of ['minified', 'gzip'] as const) {
        const label = `${entry} ${part} ${k}: measured ${now[part][k]}, recorded ${MEASURED[entry][part][k]}`;
        expect(now[part][k], label).toBeGreaterThan(MEASURED[entry][part][k] * 0.75);
        expect(now[part][k], label).toBeLessThan(MEASURED[entry][part][k] * 1.25);
      }
    }
  });
});

describe('chain libraries in the bundles', { timeout: 60_000, retry: 0 }, () => {
  it.each(ENTRIES)('%s carries no Solana or Sui library, only core’s own', async (entry) => {
    const { first, lazy } = await full(entry);
    const all = packages([...first.inputs, ...lazy]);
    expect(all.filter((p) => FORBIDDEN.test(p))).toEqual([]);
    expect(all).toEqual(LIBRARIES[entry]);
    // The workspace's own packages are bundled from source (so the check reaches into them).
    expect(first.inputs.some((i) => i.startsWith('../web/src/'))).toBe(true);
    expect(first.inputs.some((i) => i.startsWith('../core/src/'))).toBe(true);
  });

  it('the main and Solana entries name @mysten/sui nowhere, not even by import()', async () => {
    for (const entry of ['index', 'solana'] as const) expect((await full(entry)).externals, entry).toEqual([]);
  });

  it('the Sui entry names the app’s @mysten/sui by import() only, the two modules it uses', async () => {
    const { externals } = await full('sui');
    expect(externals.map((e) => `${e.kind} ${e.path}`).sort()).toEqual(['dynamic-import @mysten/sui/grpc', 'dynamic-import @mysten/sui/transactions']);
  });

  it('with @mysten/sui bundled too (an app that bundles its own copy), it loads only on first use: never in the Sui entry’s first chunk', async () => {
    const { first, lazy } = await bundle({ entryPoints: ['src/sui.ts'] });
    expect(packages(first.inputs).filter((p) => FORBIDDEN.test(p))).toEqual([]);
    expect(packages(first.inputs)).toEqual(LIBRARIES.sui);
    const lazyPackages = packages(lazy);
    expect(lazyPackages).toContain('@mysten/sui');
    // Only @mysten/sui and what it brings: no Solana library, no other part of Sodax.
    expect(lazyPackages.filter((p) => /^(?:@solana\/|@sodax\/|@wallet-standard\/)/u.test(p))).toEqual([]);
  });

  it('the check sees a chain library when one is imported (self-check)', async () => {
    const imports = "import { PublicKey } from '@solana/web3.js'; import { Transaction } from '@mysten/sui/transactions'; console.log(PublicKey, Transaction);";
    const { first } = await bundle({ stdin: { contents: imports, resolveDir: PKG_DIR, sourcefile: 'leak.ts', loader: 'ts' } });
    const found = packages(first.inputs).filter((p) => FORBIDDEN.test(p));
    expect(found).toContain('@solana/web3.js');
    expect(found).toContain('@mysten/sui');
  });
});
