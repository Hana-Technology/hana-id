// The package's three entry points: `@hana-id/sodax` (EVM and Stellar, unchanged), `@hana-id/sodax/solana` and
// `@hana-id/sodax/sui`. An app pays only for the entries it imports, so each entry's module graph is pinned here, read
// with TypeScript's own parser: static, dynamic and type-only imports, relative and bare.
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, expectTypeOf, it } from 'vitest';
import * as solana from '../src/solana.ts';
import type { SodaxSolanaNetwork } from '../src/solana.ts';
import * as sui from '../src/sui.ts';
import type { SodaxSuiNetwork } from '../src/sui.ts';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const PKG = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  exports: Record<string, string>;
  publishConfig: { exports: Record<string, unknown> };
  dependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
  devDependencies: Record<string, string>;
};

type Kind = 'static' | 'dynamic' | 'type';
interface Edge {
  specifier: string;
  kind: Kind;
}

/** Every module specifier `file` (in src/) names, with how it is imported. */
function edgesOf(file: string): Edge[] {
  const text = readFileSync(SRC + file, 'utf8');
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const edges: Edge[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const typeOnly = clause !== undefined && (clause.isTypeOnly || (clause.name === undefined && clause.namedBindings !== undefined && ts.isNamedImports(clause.namedBindings) && clause.namedBindings.elements.length > 0 && clause.namedBindings.elements.every((e) => e.isTypeOnly)));
      edges.push({ specifier: node.moduleSpecifier.text, kind: typeOnly ? 'type' : 'static' });
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      edges.push({ specifier: node.moduleSpecifier.text, kind: node.isTypeOnly ? 'type' : 'static' });
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [arg] = node.arguments;
      if (!arg || !ts.isStringLiteral(arg)) throw new Error(`${file}: an import() of a computed specifier`);
      edges.push({ specifier: arg.text, kind: 'dynamic' });
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      edges.push({ specifier: node.argument.literal.text, kind: 'type' });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return edges;
}

const FILES = readdirSync(SRC).filter((f) => f.endsWith('.ts')).sort();
const EDGES = new Map(FILES.map((f) => [f, edgesOf(f)]));

/** The src/ files reachable from `entry` (itself included), and the bare specifiers they name, by kind. */
function graph(entry: string): { files: string[]; bare: Map<string, Set<Kind>> } {
  const files = new Set<string>();
  const bare = new Map<string, Set<Kind>>();
  const walk = (file: string): void => {
    if (files.has(file)) return;
    const edges = EDGES.get(file);
    if (!edges) throw new Error(`${file} is not in src/`);
    files.add(file);
    for (const { specifier, kind } of edges) {
      if (specifier.startsWith('./')) walk(specifier.slice(2));
      else if (specifier.startsWith('.')) throw new Error(`${file} imports ${specifier}, outside src/`);
      else bare.set(specifier, (bare.get(specifier) ?? new Set()).add(kind));
    }
  };
  walk(entry);
  return { files: [...files].sort(), bare };
}

const CHAIN_LIBRARY = /^@(?:mysten|solana|wallet-standard)\//u;

describe('the package manifest', () => {
  it('has three entry points, in the workspace and when packed', () => {
    expect(PKG.exports).toEqual({ '.': './src/index.ts', './solana': './src/solana.ts', './sui': './src/sui.ts' });
    expect(PKG.publishConfig.exports).toEqual({
      '.': { types: './dist/index.d.ts', import: './dist/index.js' },
      './solana': { types: './dist/solana.d.ts', import: './dist/solana.js' },
      './sui': { types: './dist/sui.d.ts', import: './dist/sui.js' },
      './package.json': './package.json',
    });
    for (const target of Object.values(PKG.exports)) expect(FILES).toContain(target.slice('./src/'.length));
  });

  it('takes @mysten/sui as an optional peer only, tested at the version Sodax’s kit uses', () => {
    expect(PKG.peerDependencies['@mysten/sui']).toBe('^2.23.2');
    expect(PKG.peerDependenciesMeta?.['@mysten/sui']).toEqual({ optional: true });
    expect(PKG.devDependencies['@mysten/sui']).toBe('2.23.2');
    expect(PKG.dependencies['@mysten/sui']).toBeUndefined();
    // @sodax/types stays a required peer; nothing else is one.
    expect(Object.keys(PKG.peerDependencies).sort()).toEqual(['@mysten/sui', '@sodax/types']);
    expect(Object.keys(PKG.peerDependenciesMeta ?? {})).toEqual(['@mysten/sui']);
  });

  it('has no Solana, Sui or Wallet Standard library as a run-time dependency', () => {
    expect(Object.keys(PKG.dependencies).sort()).toEqual(['@hana-id/core', '@hana-id/web']);
  });
});

describe('the main entry (@hana-id/sodax)', () => {
  it('is unchanged: the EVM and Stellar modules only', () => {
    const { files, bare } = graph('index.ts');
    expect(files).toEqual(['evm.ts', 'http.ts', 'index.ts', 'stellar.ts']);
    expect([...bare.keys()].sort()).toEqual(['@hana-id/core', '@hana-id/web', '@sodax/types']);
    expect([...(bare.get('@sodax/types') ?? [])]).toEqual(['type']);
  });

  it('reaches neither chain entry, nor the Wallet Standard helper, nor any chain library', () => {
    const { files, bare } = graph('index.ts');
    for (const f of ['solana.ts', 'solana-provider.ts', 'sui.ts', 'sui-peer.ts', 'sui-provider.ts', 'sui-sign.ts', 'sui-wallet.ts', 'wallet-standard.ts']) expect(files).not.toContain(f);
    expect([...bare.keys()].filter((s) => CHAIN_LIBRARY.test(s))).toEqual([]);
  });
});

describe('the Solana entry (@hana-id/sodax/solana)', () => {
  it('reaches no Sui module and no chain library', () => {
    const { files, bare } = graph('solana.ts');
    expect(files.filter((f) => f.startsWith('sui'))).toEqual([]);
    expect([...bare.keys()].filter((s) => CHAIN_LIBRARY.test(s))).toEqual([]);
    expect([...bare.keys()].every((s) => ['@hana-id/core', '@hana-id/web', '@sodax/types'].includes(s))).toBe(true);
  });

  it('is its own modules, the Wallet Standard helper and the HTTP helper, nothing else', () => {
    expect(graph('solana.ts').files).toEqual(['http.ts', 'solana-provider.ts', 'solana-sign.ts', 'solana-wallet.ts', 'solana.ts', 'wallet-standard.ts']);
  });

  it('takes @sodax/types for types only', () => {
    expect([...(graph('solana.ts').bare.get('@sodax/types') ?? [])]).toEqual(['type']);
  });

  it('exports the networks, their Wallet Standard chain ids (frozen), registerSodaxSolanaWallet and createSodaxSolanaProvider', () => {
    expect(Object.keys(solana).sort()).toEqual(['SODAX_DEPOSIT_NEEDS_RAW_MODE', 'SODAX_DEPOSIT_NOT_ON_DEVNET', 'SODAX_SOLANA_CHAINS', 'SOLANA_CONFIRM_POLL_MS', 'SOLANA_CONFIRM_TIMEOUT_MS', 'createSodaxSolanaProvider', 'registerSodaxSolanaWallet']);
    expect(solana.registerSodaxSolanaWallet).toBeTypeOf('function');
    expect(solana.createSodaxSolanaProvider).toBeTypeOf('function');
    expect([solana.SOLANA_CONFIRM_POLL_MS, solana.SOLANA_CONFIRM_TIMEOUT_MS]).toEqual([2_000, 60_000]);
    expect(solana.SODAX_SOLANA_CHAINS).toEqual({ devnet: 'solana:devnet', mainnet: 'solana:mainnet' });
    expect(Object.isFrozen(solana.SODAX_SOLANA_CHAINS)).toBe(true);
    expectTypeOf<SodaxSolanaNetwork>().toEqualTypeOf<'devnet' | 'mainnet'>();
    expectTypeOf(solana.SODAX_SOLANA_CHAINS.devnet).toEqualTypeOf<'solana:devnet'>();
    expectTypeOf(solana.SODAX_SOLANA_CHAINS.mainnet).toEqualTypeOf<'solana:mainnet'>();
  });
});

describe('the Sui entry (@hana-id/sodax/sui)', () => {
  it('reaches no Solana module and imports @mysten/sui nowhere at load', () => {
    const { files, bare } = graph('sui.ts');
    expect(files).not.toContain('solana.ts');
    for (const [specifier, kinds] of bare) if (specifier.startsWith('@mysten/')) expect([...kinds].filter((k) => k === 'static')).toEqual([]);
  });

  it('is its own modules, the Wallet Standard helper and the @mysten/sui loader, nothing else', () => {
    expect(graph('sui.ts').files).toEqual(['http.ts', 'sui-peer.ts', 'sui-provider.ts', 'sui-sign.ts', 'sui-wallet.ts', 'sui.ts', 'wallet-standard.ts']);
  });

  it('takes @sodax/types for types only', () => {
    expect([...(graph('sui.ts').bare.get('@sodax/types') ?? [])]).toEqual(['type']);
  });

  it('keeps @mysten/sui out of its public types: the modules it takes types from never reach sui-peer.ts', () => {
    // sui.ts names sui-peer.ts only for the loader it passes in (a value, never in a declaration it exports).
    expect((EDGES.get('sui.ts') ?? []).filter((e) => e.specifier === './sui-peer.ts')).toEqual([{ specifier: './sui-peer.ts', kind: 'static' }]);
    const text = readFileSync(SRC + 'sui.ts', 'utf8');
    expect(text).toMatch(/^import \{ loadMystenSui \} from '\.\/sui-peer\.ts';$/mu);
    expect(text).not.toMatch(/export[^;]*from '\.\/sui-peer\.ts'/u);
    for (const f of ['sui-sign.ts', 'sui-wallet.ts', 'sui-provider.ts', 'wallet-standard.ts', 'http.ts']) {
      expect(graph(f).files, f).not.toContain('sui-peer.ts');
      expect([...graph(f).bare.keys()].filter((s) => s.startsWith('@mysten/')), f).toEqual([]);
    }
  });

  it('exports the networks, their Wallet Standard chain ids (frozen), registerSodaxSuiWallet and createSodaxSuiProvider', () => {
    expect(Object.keys(sui).sort()).toEqual(['SODAX_SUI_CHAINS', 'createSodaxSuiProvider', 'registerSodaxSuiWallet']);
    expect(sui.registerSodaxSuiWallet).toBeTypeOf('function');
    expect(sui.createSodaxSuiProvider).toBeTypeOf('function');
    expect(sui.SODAX_SUI_CHAINS).toEqual({ testnet: 'sui:testnet', mainnet: 'sui:mainnet' });
    expect(Object.isFrozen(sui.SODAX_SUI_CHAINS)).toBe(true);
    expectTypeOf<SodaxSuiNetwork>().toEqualTypeOf<'testnet' | 'mainnet'>();
    expectTypeOf(sui.SODAX_SUI_CHAINS.testnet).toEqualTypeOf<'sui:testnet'>();
    expectTypeOf(sui.SODAX_SUI_CHAINS.mainnet).toEqualTypeOf<'sui:mainnet'>();
  });
});

describe('chain libraries across src/', () => {
  it('only sui-peer.ts names @mysten/sui, and only in import() or a type', () => {
    const naming = FILES.filter((f) => EDGES.get(f)?.some((e) => e.specifier.startsWith('@mysten/')));
    expect(naming).toEqual(['sui-peer.ts']);
    const edges = (EDGES.get('sui-peer.ts') ?? []).filter((e) => e.specifier.startsWith('@mysten/'));
    expect(edges.filter((e) => e.kind === 'dynamic').map((e) => e.specifier).sort()).toEqual(['@mysten/sui/grpc', '@mysten/sui/transactions']);
    expect(edges.filter((e) => e.kind === 'static')).toEqual([]);
  });

  it('no file names a Solana or Wallet Standard library (the Solana side is core’s codec; the standard is two events)', () => {
    const named = FILES.flatMap((f) => (EDGES.get(f) ?? []).filter((e) => /^@(?:solana|wallet-standard)\//u.test(e.specifier)).map((e) => `${f}: ${e.specifier}`));
    expect(named).toEqual([]);
  });

  it('sui-peer.ts is reachable from neither the main nor the Solana entry', () => {
    expect(graph('index.ts').files).not.toContain('sui-peer.ts');
    expect(graph('solana.ts').files).not.toContain('sui-peer.ts');
  });

  it('the walker sees every kind of import (self-check)', () => {
    const kinds = new Set([...EDGES.values()].flat().map((e) => e.kind));
    expect([...kinds].sort()).toEqual(['dynamic', 'static', 'type']);
  });
});
