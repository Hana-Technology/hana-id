// Finds the places in the auth pages' source that open a page by a bare path ("/login") instead of its full address
// (page-window.ts `ownPage` says why that matters). Read from the syntax tree, so a path is followed to where it is
// written: through a constant of any name (this file's or an imported one's), a local variable, a property of a constant
// object, `a ? b : c`, `a ?? b`, `+` and `${}`.
//
// What counts as opening a page: `location.assign(…)`, `location.replace(…)`, `location = …`, `location.href = …`
// (through any window, or a variable holding a location) and `open(…)` of any window. Not followed: a function's
// parameter and what a function returns. FakeWindow's `location.assign` refuses a bare path as the page tests run.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import ts from 'typescript';

/** The start of a value's text; `whole` when that is all of it. */
interface Lead {
  text: string;
  whole: boolean;
}
const UNKNOWN: Lead = { text: '', whole: false };

/** A path, a query or a fragment, not an address: nothing names the origin (`//host` leaves out its scheme). */
const PATH_START = /^(?:\/|\.{1,2}\/|\?|#)/u;
const SCHEME = /^[a-z][a-z\d+.-]*:/iu;
/** The same in a script kept as text (load-watch.ts), which the syntax tree sees as one string. */
const IN_TEXT = /(?:\blocation\.(?:assign|replace)\(|\blocation(?:\.href)?\s*=(?!=)|\.open\()\s*(?:[`'"]\/|`\$\{[A-Z_]*PATH\})[^\n]*/gu;

const unwrap = (e: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isSatisfiesExpression(e) ? unwrap(e.expression) : e;

/** The name after the last dot, `x['name']` included. */
function memberName(e: ts.Expression): string | null {
  if (ts.isPropertyAccessExpression(e)) return e.name.text;
  if (ts.isElementAccessExpression(e) && ts.isStringLiteralLike(e.argumentExpression)) return e.argumentExpression.text;
  return null;
}

/** What holds a declaration: a `const` reaches its block, a parameter its function. */
function scopeOf(n: ts.Node): ts.Node {
  let p: ts.Node = n.parent;
  while (!(ts.isSourceFile(p) || ts.isBlock(p) || ts.isModuleBlock(p) || ts.isCaseBlock(p) || ts.isFunctionLike(p) || ts.isForStatement(p) || ts.isForInStatement(p) || ts.isForOfStatement(p) || ts.isCatchClause(p))) p = p.parent;
  return p;
}

/** Every bare path the `.ts` files under `dir` (its subfolders too) open, as `file:line: code`. */
export function barePaths(dir: string): string[] {
  const files = new Map<string, { source: ts.SourceFile; named: Map<string, ts.Identifier[]> }>();
  const load = (path: string) => {
    let f = files.get(path);
    if (!f) {
      const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
      const named = new Map<string, ts.Identifier[]>();
      const walk = (n: ts.Node): void => {
        if (ts.isIdentifier(n)) {
          const same = named.get(n.text);
          if (same) same.push(n);
          else named.set(n.text, [n]);
        }
        ts.forEachChild(n, walk);
      };
      walk(source);
      files.set(path, (f = { source, named }));
    }
    return f;
  };

  /** Every value the name can hold where it is used; empty when that isn't known (a parameter, another package's). */
  function valuesOf(id: ts.Identifier): ts.Expression[] {
    const path = id.getSourceFile().fileName;
    const uses = load(path).named.get(id.text) ?? [];
    let best: { node: ts.Node; scope: ts.Node } | null = null;
    for (const u of uses) {
      const p = u.parent;
      if (!((ts.isImportSpecifier(p) || ts.isVariableDeclaration(p) || ts.isParameter(p) || ts.isBindingElement(p)) && p.name === u)) continue;
      const scope = scopeOf(p);
      if (id.pos < scope.pos || id.end > scope.end) continue;
      if (!best || scope.pos > best.scope.pos || (scope.pos === best.scope.pos && scope.end < best.scope.end)) best = { node: p, scope };
    }
    if (best && ts.isImportSpecifier(best.node)) return imported(path, best.node);
    if (!best || !ts.isVariableDeclaration(best.node)) return [];
    const { scope } = best;
    const assigned = uses.flatMap((u) => (ts.isBinaryExpression(u.parent) && u.parent.left === u && u.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && u.pos >= scope.pos && u.end <= scope.end ? [u.parent.right] : []));
    return [...(best.node.initializer ? [best.node.initializer] : []), ...assigned];
  }
  function imported(from: string, spec: ts.ImportSpecifier): ts.Expression[] {
    const module = spec.parent.parent.parent.moduleSpecifier;
    if (!ts.isStringLiteral(module) || !module.text.startsWith('.')) return [];
    const path = join(dirname(from), module.text.replace(/\.js$/u, '.ts'));
    if (!path.endsWith('.ts') || !existsSync(path)) return [];
    const name = (spec.propertyName ?? spec.name).text;
    return (load(path).named.get(name) ?? []).flatMap((u) => (ts.isVariableDeclaration(u.parent) && u.parent.name === u && ts.isSourceFile(scopeOf(u.parent)) && u.parent.initializer ? [u.parent.initializer] : []));
  }

  /** The ways a value's text can start. `seen`: the names being followed, so a loop ends. */
  function leads(expr: ts.Expression, seen: readonly ts.Expression[] = []): Lead[] {
    const e = unwrap(expr);
    if (seen.includes(e)) return [UNKNOWN];
    const next = [...seen, e];
    const any = (values: ts.Expression[]): Lead[] => (values.length ? values.flatMap((v) => leads(v, next)) : [UNKNOWN]);
    const joined = (parts: (string | ts.Expression)[]): Lead[] => {
      let out: Lead[] = [{ text: '', whole: true }];
      for (const part of parts) {
        if (!out.some((l) => l.whole)) break;
        const more = typeof part === 'string' ? [{ text: part, whole: true }] : leads(part, next);
        out = out.flatMap((l) => (l.whole ? more.map((m) => ({ text: l.text + m.text, whole: m.whole })) : [l]));
      }
      return out;
    };
    if (ts.isStringLiteralLike(e)) return [{ text: e.text, whole: true }];
    if (ts.isTemplateExpression(e)) return joined([e.head.text, ...e.templateSpans.flatMap((s) => [s.expression, s.literal.text])]);
    if (ts.isConditionalExpression(e)) return any([e.whenTrue, e.whenFalse]);
    if (ts.isBinaryExpression(e)) {
      const op = e.operatorToken.kind;
      if (op === ts.SyntaxKind.PlusToken) return joined([e.left, e.right]);
      if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) return any([e.left, e.right]);
      if (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.CommaToken) return any([e.right]);
      return [UNKNOWN];
    }
    if (ts.isIdentifier(e)) return any(valuesOf(e));
    const name = memberName(e);
    if (name !== null && (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) && ts.isIdentifier(e.expression)) {
      const props = valuesOf(e.expression).map(unwrap).flatMap((o) => (ts.isObjectLiteralExpression(o) ? [...o.properties] : []));
      return any(props.flatMap((p) => (ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === name ? [p.initializer] : [])));
    }
    return [UNKNOWN];
  }

  function isLocation(expr: ts.Expression, seen: readonly ts.Expression[] = []): boolean {
    const e = unwrap(expr);
    if (memberName(e) === 'location') return true;
    if (!ts.isIdentifier(e) || seen.includes(e)) return false;
    return e.text === 'location' || valuesOf(e).some((v) => isLocation(v, [...seen, e]));
  }

  /** The address a node opens, and whether it is a location (`open` is other objects' method too). */
  function opened(n: ts.Node): { to: ts.Expression; location: boolean } | null {
    if (ts.isCallExpression(n) && n.arguments[0]) {
      const callee = unwrap(n.expression);
      const name = ts.isIdentifier(callee) ? callee.text : memberName(callee);
      if (name === 'open') return { to: n.arguments[0], location: false };
      const on = ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee) ? callee.expression : null;
      return on && (name === 'assign' || name === 'replace') && isLocation(on) ? { to: n.arguments[0], location: true } : null;
    }
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const left = unwrap(n.left);
      const whole = memberName(left) === 'location' || (ts.isIdentifier(left) && left.text === 'location');
      const href = memberName(left) === 'href' && (ts.isPropertyAccessExpression(left) || ts.isElementAccessExpression(left)) && isLocation(left.expression);
      return whole || href ? { to: n.right, location: true } : null;
    }
    return null;
  }

  const found = new Map<string, string>();
  const sources = (readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts')).sort();
  for (const f of sources) {
    const path = join(dir, f);
    const { source } = load(path);
    const report = (pos: number, code: string) => {
      const at = `${relative(dir, path)}:${source.getLineAndCharacterOfPosition(pos).line + 1}`;
      if (!found.has(at)) found.set(at, `${at}: ${code.split('\n')[0]!.trim()}`);
    };
    const walk = (n: ts.Node): void => {
      const o = opened(n);
      if (o && leads(o.to).some((l) => PATH_START.test(l.text) || (o.location && l.whole && !SCHEME.test(l.text)))) report(n.getStart(), n.getText());
      ts.forEachChild(n, walk);
    };
    walk(source);
    for (const m of source.text.matchAll(IN_TEXT)) report(m.index, m[0]);
  }
  return [...found.values()];
}
