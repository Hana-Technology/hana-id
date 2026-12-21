// Every vitest suite runs under scripts/vitest-network.mjs: each `vitest` command of each package's scripts names a
// config with the guard. Read from the configs' source with comments removed, the brackets matched (so formatting
// doesn't matter): a Node pool's first setup file is NETWORK_GUARD; a workerd pool (cloudflareTest) has an
// `outboundService` at miniflare's top level AND on every entry of `workers:` (miniflare passes neither on), and
// NETWORK_TEARDOWN in `globalSetup`. And, since workerd's sockets (`cloudflare:sockets` connect, which `pg` uses) are
// not refused: every Postgres connection string in a workerd suite's config and tests names the loopback.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { repoRoot } from '@hana-id/env';
import { describe, expect, it } from 'vitest';
import { isLoopback } from '../vitest-network.mjs';

/** `src` without its comments; strings, template literals and regular expressions kept as they are. */
export function stripComments(src: string): string {
  let out = '';
  let i = 0;
  // Whether a `/` here starts a regular expression (after an operator or an opening bracket) rather than a division.
  const regexAllowed = () => /(^|[=(,:[!&|?{};+\-*%<>~^]|\breturn|\btypeof)\s*$/u.test(out.slice(-20));
  while (i < src.length) {
    const c = src[i]!;
    const next = src[i + 1];
    if (c === '/' && next === '/') {
      while (i < src.length && src[i] !== '\n') i++;
    } else if (c === '/' && next === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end === -1 ? src.length : end + 2;
    } else if (c === '"' || c === "'" || c === '`' || (c === '/' && regexAllowed())) {
      let j = i + 1;
      let inClass = false;
      while (j < src.length) {
        const d = src[j]!;
        if (d === '\\') j += 2;
        else if (c === '/' && d === '[') (inClass = true), j++;
        else if (c === '/' && d === ']') (inClass = false), j++;
        else if (d === c && !inClass) break;
        else if (c !== '`' && d === '\n') break;
        else j++;
      }
      out += src.slice(i, j + 1);
      i = j + 1;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** The bracketed text that opens at `open` (`{`, `[` or `(`), brackets inside strings ignored. Comments already gone. */
export function bracketed(src: string, open: number): string {
  const pairs: Record<string, string> = { '{': '}', '[': ']', '(': ')' };
  const stack: string[] = [];
  for (let i = open; i < src.length; i++) {
    const c = src[i]!;
    if (c === '"' || c === "'" || c === '`') {
      for (i++; i < src.length && src[i] !== c; i++) if (src[i] === '\\') i++;
    } else if (pairs[c]) stack.push(pairs[c]!);
    else if (c === stack.at(-1)) {
      stack.pop();
      if (stack.length === 0) return src.slice(open, i + 1);
    }
  }
  throw new Error(`unbalanced bracket at ${open}`);
}

/** The top-level entries of a bracketed object or array (its brackets included): split at depth-0 commas. */
export function entries(block: string): string[] {
  const body = block.slice(1, -1);
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c === '"' || c === "'" || c === '`') {
      for (i++; i < body.length && body[i] !== c; i++) if (body[i] === '\\') i++;
    } else if ('{[('.includes(c)) depth++;
    else if ('}])'.includes(c)) depth--;
    else if (c === ',' && depth === 0) (out.push(body.slice(start, i).trim()), (start = i + 1));
  }
  if (body.slice(start).trim()) out.push(body.slice(start).trim());
  return out.filter(Boolean);
}

/** The value of `key` among an object's top-level entries (null when absent; the key itself for a shorthand). */
export function valueOf(block: string, key: string): string | null {
  for (const e of entries(block)) {
    if (e === key) return key;
    const m = new RegExp(`^['"]?${key}['"]?\\s*:\\s*`, 'u').exec(e);
    if (m) return e.slice(m[0].length);
  }
  return null;
}

/** Each `vitest` command in a package script, with the config it names (`-c x`, `--config x`, `--config=x`) or null. */
export function vitestCommands(script: string): { config: string | null }[] {
  const out: { config: string | null }[] = [];
  for (const segment of script.split(/&&|\|\||;|\|/u)) {
    const words = segment.trim().split(/\s+/u);
    const at = words.findIndex((w) => w === 'vitest' || w.endsWith('/vitest') || w.endsWith('/vitest.mjs'));
    if (at === -1) continue;
    let config: string | null = null;
    const args = words.slice(at + 1);
    for (let k = 0; k < args.length; k++) {
      const a = args[k]!;
      if (a === '-c' || a === '--config') config = args[k + 1] ?? null;
      else if (a.startsWith('--config=')) config = a.slice('--config='.length);
    }
    out.push({ config });
  }
  return out;
}

const DEFAULT_CONFIGS = ['vitest.config.ts', 'vitest.config.mts', 'vitest.config.js', 'vitest.config.mjs', 'vite.config.ts', 'vite.config.mts', 'vite.config.js', 'vite.config.mjs'];

/** What's missing from a config's guard ([] when it has all of it). `src` is the config's source. */
export function guardProblems(src: string): string[] {
  const code = stripComments(src);
  const call = code.indexOf('cloudflareTest(');
  if (call === -1) return /setupFiles\s*:\s*\[\s*NETWORK_GUARD\s*[,\]]/u.test(code) ? [] : ['setupFiles does not start with NETWORK_GUARD'];
  const problems: string[] = [];
  const options = bracketed(code, call + 'cloudflareTest'.length);
  const mfAt = /miniflare\s*:\s*\{/u.exec(options);
  const miniflare = mfAt ? bracketed(options, mfAt.index + mfAt[0].length - 1) : null;
  if (!miniflare || !valueOf(miniflare, 'outboundService')) problems.push("miniflare's own Worker has no outboundService");
  const workers = miniflare ? valueOf(miniflare, 'workers') : null;
  if (workers !== null) {
    const list = workers.trim().startsWith('[') ? entries(bracketed(workers.trim(), 0)) : [];
    if (!workers.trim().startsWith('[')) problems.push('workers is not a literal array (its entries can\'t be checked)');
    list.forEach((w, n) => {
      if (!w.startsWith('{') || !valueOf(bracketed(w, 0), 'outboundService')) problems.push(`workers[${n}] has no outboundService`);
    });
  }
  if (!/globalSetup\s*:\s*\[[^\]]*\bNETWORK_TEARDOWN\b/u.test(code)) problems.push('globalSetup does not name NETWORK_TEARDOWN');
  return problems;
}

/**
 * guardProblems for a config file, following a config built on another one (`import base from './vitest.config.ts'`,
 * as the API's anvil lane is): a workerd base's Workers carry its outboundService into the derived config, whose own
 * `globalSetup` must still name NETWORK_TEARDOWN (a derived `globalSetup` replaces the base's).
 */
export function configProblems(file: string, src: string): string[] {
  const code = stripComments(src);
  const base = /import\s+\w+\s+from\s+['"](\.{1,2}\/[\w./-]*vite(?:st)?[\w.-]*\.config\.[mc]?[jt]s)['"]/u.exec(code);
  if (!base || code.includes('cloudflareTest(')) return guardProblems(src);
  const baseFile = join(dirname(file), base[1]!);
  const baseSrc = readFileSync(baseFile, 'utf8');
  const inherited = configProblems(baseFile, baseSrc).map((p) => `${relative(dirname(file), baseFile)}: ${p}`);
  if (!stripComments(baseSrc).includes('cloudflareTest(')) return [...inherited, ...(/setupFiles\s*:/u.test(code) ? guardProblems(src) : [])];
  const teardown = !/globalSetup\s*:/u.test(code) || /globalSetup\s*:\s*\[[^\]]*\bNETWORK_TEARDOWN\b/u.test(code) ? [] : ['globalSetup replaces the base\'s without NETWORK_TEARDOWN'];
  return [...inherited, ...teardown];
}

/** Every file under `dir` (recursively), skipping node_modules. */
function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((n) => {
    if (n === 'node_modules') return [];
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

/** The packages' vitest commands, each with its config path and source. */
function commands(): { where: string; file: string | null; src: string }[] {
  const out: { where: string; file: string | null; src: string }[] = [];
  const pkgs = walk(repoRoot).filter((p) => p.endsWith('/package.json') && !relative(repoRoot, p).startsWith('legacy/') && !p.includes('/.'));
  for (const pkg of pkgs) {
    const dir = dirname(pkg);
    const scripts = (JSON.parse(readFileSync(pkg, 'utf8')) as { scripts?: Record<string, string> }).scripts ?? {};
    for (const [name, script] of Object.entries(scripts)) {
      for (const c of vitestCommands(script)) {
        const file = c.config ? join(dir, c.config) : (DEFAULT_CONFIGS.map((f) => join(dir, f)).find((f) => existsSync(f)) ?? null);
        out.push({ where: `${relative(repoRoot, dir) || '.'} ${name}`, file, src: file && existsSync(file) ? readFileSync(file, 'utf8') : '' });
      }
    }
  }
  return out;
}

describe('the parser', () => {
  it('finds the config however the command names it', () => {
    expect(vitestCommands('vitest run')).toEqual([{ config: null }]);
    expect(vitestCommands('tsx x.ts && vitest run -c a.ts && vitest --run --config b.ts; vitest --config=c.ts run && vitest -c d.ts run')).toEqual([
      { config: 'a.ts' },
      { config: 'b.ts' },
      { config: 'c.ts' },
      { config: 'd.ts' },
    ]);
    expect(vitestCommands('pnpm --filter @hana-id/web gen:envs && ../node_modules/.bin/vitest run')).toEqual([{ config: null }]);
    expect(vitestCommands('tsc --noEmit')).toEqual([]);
  });

  it('a guard only in a comment is no guard; formatting is no excuse', () => {
    expect(guardProblems("// setupFiles: [NETWORK_GUARD]\nexport default defineConfig({ test: {} });")).toEqual(['setupFiles does not start with NETWORK_GUARD']);
    expect(guardProblems("/* setupFiles: [NETWORK_GUARD] */ defineConfig({ test: { setupFiles: ['./x.ts'] } })")).toEqual(['setupFiles does not start with NETWORK_GUARD']);
    expect(guardProblems("defineConfig({ test: { setupFiles: [\n  NETWORK_GUARD,\n  './x.ts'] } })")).toEqual([]);
    const ok = "cloudflareTest({ miniflare: { outboundService: refuseOutbound, workers: [{ name: 'a', outboundService: refuseOutbound }, { name: 'b', outboundService: x }] } }); test: { globalSetup: [NETWORK_TEARDOWN] }";
    expect(guardProblems(ok)).toEqual([]);
    expect(guardProblems(ok.replace(", outboundService: x", ''))).toEqual(['workers[1] has no outboundService']);
    expect(guardProblems("cloudflareTest({ miniflare: { workers: [{ name: 'a', outboundService: o }] } }); globalSetup: [NETWORK_TEARDOWN]")).toEqual(["miniflare's own Worker has no outboundService"]);
    expect(guardProblems("cloudflareTest({ miniflare: { outboundService: o, workers: [{ name: 'a', bindings: { outboundService: 'nested' } }] } }); globalSetup: [NETWORK_TEARDOWN]")).toEqual(['workers[0] has no outboundService']);
    expect(guardProblems("cloudflareTest({ miniflare: { outboundService: o /* , workers: [] */ } }); // globalSetup: [NETWORK_TEARDOWN]")).toEqual(['globalSetup does not name NETWORK_TEARDOWN']);
    expect(guardProblems("cloudflareTest({ miniflare: { outboundService: o, workers: LIST } }); globalSetup: [NETWORK_TEARDOWN]")).toEqual(["workers is not a literal array (its entries can't be checked)"]);
    expect(configProblems(join(repoRoot, 'apps/api/vitest.anvil.config.ts'), "import unit from './vitest.config.ts'; defineConfig({ test: { globalSetup: ['./g.ts'] } })")).toEqual(["globalSetup replaces the base's without NETWORK_TEARDOWN"]);
    expect(configProblems(join(repoRoot, 'apps/api/vitest.anvil.config.ts'), "import unit from './vitest.config.ts'; defineConfig({ test: { globalSetup: [NETWORK_TEARDOWN, './g.ts'] } })")).toEqual([]);
    expect(stripComments("const u = 'https://x.test//y'; // gone\nconst r = /a\\/\\/b/u; /* gone */")).toBe("const u = 'https://x.test//y'; \nconst r = /a\\/\\/b/u; ");
  });
});

describe('every vitest suite runs under the network guard', () => {
  it('each vitest command of each package runs a config with the guard', () => {
    const all = commands();
    const missing = all.flatMap((c) => (c.file === null ? [`${c.where}: no config`] : configProblems(c.file, c.src).map((p) => `${c.where} (${relative(repoRoot, c.file!)}): ${p}`)));
    expect(missing).toEqual([]);
    expect(all.length).toBeGreaterThan(30);
    expect(all.filter((c) => c.src.includes('cloudflareTest(')).length).toBeGreaterThanOrEqual(8);
  });

  it("a workerd suite's Postgres connection strings all name the loopback (its sockets aren't refused)", () => {
    const found: string[] = [];
    const bad: string[] = [];
    for (const c of commands().filter((x) => x.file && x.src.includes('cloudflareTest('))) {
      const dir = dirname(c.file!);
      // The suite's own files: its config, and every directory its include globs start in.
      const roots = [...stripComments(c.src).matchAll(/['"`]((?:test|src)[\w-]*)\/\*\*/gu)].map((m) => join(dir, m[1]!));
      for (const f of [c.file!, ...new Set(roots.flatMap(walk))]) {
        if (!/\.(ts|js|mjs|json|jsonc)$/u.test(f)) continue;
        for (const m of readFileSync(f, 'utf8').matchAll(/postgres(?:ql)?:\/\/[^'"`\s]*/gu)) {
          const url = m[0].replace(/\$\{[^}]*\}/gu, 'x');
          let host: string;
          try {
            host = new URL(url).hostname;
          } catch {
            host = url;
          }
          found.push(`${relative(repoRoot, f)}: ${host}`);
          if (!isLoopback(host)) bad.push(`${relative(repoRoot, f)}: ${url}`);
        }
      }
    }
    expect(bad).toEqual([]);
    expect(found.length).toBeGreaterThan(3);
  });
});
