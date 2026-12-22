// The functions the runner hands to the browser, compiled as a live run compiles them. Vitest and Playwright's own test
// runner compile without esbuild's keepNames, so neither the unit tests nor test:runner-e2e could see what tsx does to
// them: in the first live run (2026-12-22) the watcher threw "__name is not defined" in every approval window.
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromium } from '@playwright/test';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import * as inPage from '../in-page.ts';

const PACKAGE = fileURLToPath(new URL('../../', import.meta.url));
const RUNNER = join(PACKAGE, 'runner');

/** `tsx runner/test/tsx-child.ts <mode>`: the binary, the folder and the tsconfig `smoke:live` has. */
async function tsxChild(mode: 'sources' | 'browser'): Promise<Record<string, unknown>> {
  const { stdout } = await promisify(execFile)(join(PACKAGE, 'node_modules/.bin/tsx'), ['runner/test/tsx-child.ts', mode], { cwd: PACKAGE });
  return JSON.parse(stdout) as Record<string, unknown>;
}

/** The names each function uses that neither it nor a browser declares, by the TypeScript checker (DOM lib, no Node). */
function outsideNames(sources: Record<string, string>): Record<string, string[]> {
  const files = new Map(Object.entries(sources).map(([name, src]) => [`/${name}.js`, `export default (${src});`]));
  const options: ts.CompilerOptions = { allowJs: true, checkJs: true, noEmit: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, lib: ['lib.es2023.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'], types: [] };
  const host = ts.createCompilerHost(options);
  const { getSourceFile, fileExists, readFile } = host;
  host.getSourceFile = (f, v) => (files.has(f) ? ts.createSourceFile(f, files.get(f)!, v) : getSourceFile.call(host, f, v));
  host.fileExists = (f) => files.has(f) || fileExists.call(host, f);
  host.readFile = (f) => files.get(f) ?? readFile.call(host, f);
  const program = ts.createProgram([...files.keys()], options, host);
  return Object.fromEntries(
    [...files.keys()].map((f) => {
      const file = program.getSourceFile(f)!;
      expect(program.getSyntacticDiagnostics(file)).toEqual([]);
      // Every "cannot find name" code, whatever the hint after it ("do you need Node's types?", "did you mean …?").
      const found = program.getSemanticDiagnostics(file).filter((d) => /^Cannot find name|^No value exists in scope/u.test(ts.flattenDiagnosticMessageText(d.messageText, ' ')));
      return [f.slice(1, -3), [...new Set(found.map((d) => file.text.slice(d.start!, d.start! + d.length!)))]];
    }),
  );
}

/** Playwright's calls that send a function into the page. */
const SENDS = new Set(['addInitScript', 'evaluate', 'evaluateAll', 'evaluateHandle', 'waitForFunction', '$eval', '$$eval']);

/** The file `inPage` is imported from in `file` (`import * as inPage from '…'`), or null. */
function inPageSource(path: string, file: ts.SourceFile): string | null {
  for (const n of file.statements) {
    if (!ts.isImportDeclaration(n) || !ts.isStringLiteral(n.moduleSpecifier)) continue;
    const named = n.importClause?.namedBindings;
    if (named && ts.isNamespaceImport(named) && named.name.text === 'inPage') return resolve(dirname(path), n.moduleSpecifier.text);
  }
  return null;
}

/** Each such call in `source` whose function is not `inPage.<name>`, `inPage` being runner/in-page.ts, as `file:line`. */
function sentFromElsewhere(name: string, source: string): string[] {
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.ES2022, true);
  const ours = inPageSource(join(RUNNER, name), file) === join(RUNNER, 'in-page.ts');
  const found: string[] = [];
  const visit = (n: ts.Node): void => {
    // Another `inPage` inside the file (a variable, a parameter) would hide the import.
    if ((ts.isVariableDeclaration(n) || ts.isParameter(n)) && n.name.getText() === 'inPage') found.push(`${name}:${file.getLineAndCharacterOfPosition(n.getStart()).line + 1}`);
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && SENDS.has(n.expression.name.text)) {
      const arg = n.arguments[n.expression.name.text.startsWith('$') ? 1 : 0];
      if (!(ours && arg && ts.isPropertyAccessExpression(arg) && arg.expression.getText() === 'inPage')) found.push(`${name}:${file.getLineAndCharacterOfPosition(n.getStart()).line + 1}`);
    }
    ts.forEachChild(n, visit);
  };
  visit(file);
  return found;
}

describe('what the runner hands to the browser, compiled by tsx as in a live run', () => {
  it('uses nothing from outside its own body: no __name, no import, no module constant', async () => {
    const { namedInside, ...sources } = (await tsxChild('sources')) as Record<string, string>;
    expect(Object.keys(sources).sort()).toEqual(Object.keys(inPage).sort());
    expect(outsideNames(sources)).toEqual(Object.fromEntries(Object.keys(sources).map((n) => [n, []])));
    for (const src of Object.values(sources)) expect(src).not.toContain('__name');
    // The same path and the same check catch the first live run's mistake, and any other outside name.
    expect(outsideNames({ namedInside: namedInside!, constant: '() => LIMIT + process.pid' })).toEqual({ namedInside: ['__name'], constant: ['LIMIT', 'process'] });
  }, 60_000);

  it('comes from in-page.ts alone, so the check above sees all of it', () => {
    const files = readdirSync(RUNNER, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts') && !/(?:^|\/)(?:test|e2e)\//u.test(f));
    expect(files).toEqual(expect.arrayContaining(['run.ts', 'checks/preview.ts', 'signin/signin.ts']));
    expect(files.flatMap((f) => sentFromElsewhere(relative(RUNNER, join(RUNNER, f)), readFileSync(join(RUNNER, f), 'utf8')))).toEqual([]);
    const calls = "page.evaluate(() => 1);\npage.$eval('a', fn);\nc.addInitScript(inPage.watchPreview);";
    expect(sentFromElsewhere('checks/x.ts', `import * as inPage from '../in-page.ts';\n${calls}`)).toEqual(['checks/x.ts:2', 'checks/x.ts:3']);
    // `inPage` from anywhere else, from nowhere, or hidden by a local one.
    expect(sentFromElsewhere('checks/x.ts', `import * as inPage from './in-page.ts';\n${calls}`)).toHaveLength(3);
    expect(sentFromElsewhere('x.ts', calls)).toHaveLength(3);
    expect(sentFromElsewhere('x.ts', "import * as inPage from './in-page.ts';\nconst f = (inPage) => page.evaluate(inPage.x);")).toEqual(['x.ts:2']);
  });

  it.skipIf(!existsSync(chromium.executablePath()))('works in real Chromium: the watcher records, a late card is waited for, a line and a quiet slot are told apart, a missing watcher is known', async () => {
    const out = await tsxChild('browser');
    expect(out.errors).toEqual([]);
    expect(out.card).toMatchObject({ watching: true, snap: { states: ['loading', 'result'], card: true, complete: true, rows: [{ dir: 'out', kind: 'native', label: 'row' }], text: 'nothing moved' } });
    expect(out.line).toMatchObject({ watching: true, snap: { states: ['none', 'not-tried'], card: false, alerts: [{ level: 'warning', code: 'not-tried' }] } });
    expect(out.quiet).toMatchObject({ watching: true, snap: { states: ['none'], card: false, alerts: [] } });
    // Not held to the 15 s limit when there is no watcher to wait on.
    expect(out.unwatched).toMatchObject({ watching: false, snap: { states: [] } });
    expect((out.unwatched as { ms: number }).ms).toBeLessThan(10_000);
    expect(out.results).toEqual(['signed']);
    // Only the approval window's origin is watched.
    expect(out.watchedElsewhere).toEqual({ started: false, states: [], blocked: [] });
  }, 90_000);
});
