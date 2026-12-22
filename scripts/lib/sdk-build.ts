// The published build of one SDK package (@hana-id/core, web, react, sodax): `tsc -p tsconfig.build.json` into its
// outDir (ESM and .d.ts, no source maps), then two fixes to what tsc wrote:
//   - the JavaScript loses its comments (publishedJs): the sources carry internal notes (who checked what, and when)
//     that stay in this repository. Licence notices and the annotations bundlers read stay. A source map would carry
//     the sources again, so there is none; the JavaScript is not minified.
//   - relative `.ts`/`.tsx` specifiers in the .d.ts files become `.js`. tsc rewrites them in the JavaScript
//     (`rewriteRelativeImportExtensions`) but leaves the declarations as written, which older TypeScript versions and
//     some tools don't resolve.
// The .d.ts files keep their JSDoc, which partners read in their editor. docs/operations.md "Releasing the SDK packages".
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isAbsolute, join, relative, resolve } from 'node:path';
import ts from 'typescript';

const JS_EXT: Readonly<Record<string, string>> = { ts: 'js', tsx: 'js', mts: 'mjs', cts: 'cjs' };

/** Relative `./x.ts` / `../x.tsx` module specifiers in a declaration file, as their emitted `.js` names. */
export function rewriteDtsSpecifiers(text: string): string {
  return text.replace(
    /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])(\.\.?\/[^'"\n]*?)\.(ts|tsx|mts|cts)\2/gu,
    (match: string, lead: string, quote: string, path: string, ext: string) => {
      // `./x.d.ts` names a declaration file, not a source: leave it.
      if (path.endsWith('.d')) return match;
      return `${lead}${quote}${path}.${JS_EXT[ext]}${quote}`;
    },
  );
}

/**
 * Comments the published JavaScript keeps: licence notices (a line that starts with one) and annotations a bundler
 * reads (the whole comment is one). A comment that only mentions either goes.
 */
const KEPT_COMMENTS: readonly RegExp[] = [
  /^\/\*!/u,
  /^(?:\/\*+|\/\/|[ \t]*\*)?[ \t]*(?:@license\b|@preserve\b|SPDX-License-Identifier:|Copyright (?:\(c\)|©) \d{4}\b)/mu,
  /^(?:\/\*+|\/\/)\s*[@#]__[A-Z_]+__\s*(?:\*\/)?$/u,
  /^\/\*\s*@vite-ignore\s*\*\/$/u,
  /^\/\*\s*(?:webpack|turbopack|rspack)[A-Z]\w*\s*:/u,
];

/** What ends a line in JavaScript, and so can end a statement: also inside a block comment. */
const LINE_BREAK = /[\n\r\u2028\u2029]/u;

interface Scan {
  /** Every token's text, in order, after a line break when one comes before it (`return` and `++` read those). */
  readonly tokens: readonly string[];
  readonly comments: readonly ts.CommentRange[];
}

/** A JavaScript (or TypeScript) file's tokens and comments, from its syntax tree (so a string, template or regex is never misread). */
function scan(text: string, kind = ts.ScriptKind.JS): Scan {
  const file = ts.createSourceFile('file', text, ts.ScriptTarget.Latest, false, kind);
  const tokens: string[] = [];
  const comments = new Map<number, ts.CommentRange>();
  const visit = (node: ts.Node): void => {
    if (ts.isJSDoc(node)) return;
    const children = node.getChildren(file);
    if (children.length > 0) {
      children.forEach(visit);
      return;
    }
    if (node.kind === ts.SyntaxKind.SyntaxList) return;
    const start = node.getStart(file);
    // Before the first token and the end of the file a line break means nothing.
    const broken = tokens.length > 0 && node.kind !== ts.SyntaxKind.EndOfFileToken && LINE_BREAK.test(text.slice(node.pos, start));
    tokens.push(`${broken ? '\n' : ''}${text.slice(start, node.end)}`);
    for (const c of [...(ts.getTrailingCommentRanges(text, node.pos) ?? []), ...(ts.getLeadingCommentRanges(text, node.pos) ?? [])]) comments.set(c.pos, c);
  };
  visit(file);
  return { tokens, comments: [...comments.values()].sort((a, b) => a.pos - b.pos) };
}

/** Every comment in a declaration file: its text and where it starts. */
export const declarationComments = (text: string): readonly { readonly pos: number; readonly text: string }[] => scan(text, ts.ScriptKind.TS).comments.map((c) => ({ pos: c.pos, text: text.slice(c.pos, c.end) }));

const sameTokens = (a: Scan, b: Scan): boolean => a.tokens.length === b.tokens.length && a.tokens.every((t, i) => t === b.tokens[i]);

/** Whether two JavaScript texts are the same code: the same tokens with line breaks before the same ones. */
export const sameCode = (a: string, b: string): boolean => sameTokens(scan(a), scan(b));

/**
 * One emitted JavaScript file as it is published: without its comments, except KEPT_COMMENTS'. A comment alone on its
 * lines goes with them. Throws if the code itself would change (sameCode).
 */
export function publishedJs(text: string): string {
  const before = scan(text);
  let out = '';
  let at = 0;
  for (const c of before.comments) {
    const comment = text.slice(c.pos, c.end);
    if (KEPT_COMMENTS.some((re) => re.test(comment))) continue;
    let lineStart = c.pos;
    while (lineStart > 0 && !LINE_BREAK.test(text.charAt(lineStart - 1))) lineStart -= 1;
    let lineEnd = c.end;
    while (lineEnd < text.length && !LINE_BREAK.test(text.charAt(lineEnd))) lineEnd += 1;
    const alone = lineStart >= at && text.slice(lineStart, c.pos).trim() === '' && text.slice(c.end, lineEnd).trim() === '';
    if (alone) {
      out += text.slice(at, lineStart);
      at = Math.min(lineEnd + (text.startsWith('\r\n', lineEnd) ? 2 : 1), text.length);
      continue;
    }
    out += text.slice(at, c.pos);
    at = c.end;
    if (at === lineEnd) out = out.replace(/[ \t]+$/u, '');
    // A comment separates the tokens around it, and one that spans lines also ends the line.
    else if (LINE_BREAK.test(comment)) out += '\n';
    else if (/[\s([{]$/u.test(out)) while (text[at] === ' ') at += 1;
    else out += ' ';
  }
  out += text.slice(at);
  if (!sameTokens(before, scan(out))) throw new Error('Taking the comments out changed the code');
  return out;
}

/** Runs `tsc` from `pkgDir`'s own typescript install. Throws with tsc's output on failure. */
function tsc(pkgDir: string, args: readonly string[]): string {
  const bin = createRequire(join(pkgDir, 'package.json')).resolve('typescript/bin/tsc');
  const r = spawnSync(process.execPath, [bin, ...args], { cwd: pkgDir, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`tsc ${args.join(' ')} failed in ${pkgDir}:\n${r.stdout}${r.stderr}`);
  return r.stdout;
}

/** The build's outDir (absolute), refused unless it is a strict subdirectory of the package. */
export function outDirOf(pkgDir: string, config = 'tsconfig.build.json'): string {
  const shown = JSON.parse(tsc(pkgDir, ['--showConfig', '-p', config])) as { compilerOptions?: { outDir?: string } };
  const outDir = shown.compilerOptions?.outDir;
  if (!outDir) throw new Error(`${config} in ${pkgDir} sets no outDir`);
  const abs = resolve(pkgDir, outDir);
  const rel = relative(pkgDir, abs);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) throw new Error(`outDir ${abs} is not inside ${pkgDir}`);
  return abs;
}

/** Cleans the outDir, compiles, and fixes the JavaScript and the declarations (top of the file). Returns the emitted files, relative to the package. */
export function buildPackage(pkgDir: string, config = 'tsconfig.build.json'): string[] {
  const outDir = outDirOf(pkgDir, config);
  rmSync(outDir, { recursive: true, force: true });
  const emitted = tsc(pkgDir, ['-p', config, '--listEmittedFiles'])
    .split('\n')
    .filter((l) => l.startsWith('TSFILE: '))
    .map((l) => l.slice('TSFILE: '.length).trim());
  for (const file of emitted) {
    const fix = file.endsWith('.d.ts') ? rewriteDtsSpecifiers : file.endsWith('.js') ? publishedJs : null;
    if (!fix) throw new Error(`${config} in ${pkgDir} emitted ${relative(pkgDir, file)}: only .js and .d.ts are published`);
    const text = readFileSync(file, 'utf8');
    const fixed = fix(text);
    if (fixed !== text) writeFileSync(file, fixed);
  }
  return emitted.map((f) => relative(pkgDir, f)).sort();
}
