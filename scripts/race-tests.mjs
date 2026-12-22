// Which vitest tests look like race tests, read from their source, for `pnpm verify`'s one retry (scripts/verify.mjs).
// A race test checks what happens when requests arrive at the same moment (a limit that racing can't pass, a token
// relayed once, a lock that lets one through): one that passes on its second try has seen the race lost once, a
// regression, not flakiness. Such a test sets `{ retry: 0 }` (on itself or its describe) and is then never retried.
//
// This is the backstop for one that doesn't: its pass on the retry doesn't count, and its failure is one no resume may
// go past, as if it had set it. Nothing has to be listed or labelled for a test that only looks like one: it just has
// no retry to lean on. The look: a title (with its describes') about concurrency, or a body that waits on calls at once:
// `Promise.all`/`allSettled`/`race` over `Array.from`/`.map`, over two calls of the same function side by side, or over
// two or more names the test set from calls it had already started. A race test the patterns miss still needs its
// `{ retry: 0 }` by hand (as apps/api/test-anvil/halts.test.ts 9c has). No dependencies beyond Node's standard library.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Test titles (with their describes' titles) about concurrency. */
export const RACE_TITLE = /concurren|interleav|\brac(?:e|es|ing)\b|simultaneous|at the same time|\bparallel\b|atomic/iu;

const BLOCK = /^(\s*)(describe|it|test)((?:\.\w+(?:\([^)]*\))?)*)\(\s*(['"`])((?:\\.|(?!\4).)*)\4/u;
/** A block whose title starts on the next line (`it(` then `'title',`). */
const BLOCK_OPEN = /^(\s*)(describe|it|test)((?:\.\w+(?:\([^)]*\))?)*)\(\s*$/u;

/** The vitest tests of a file's text, by indentation (each block ends at the first `})` at its own indentation). */
export function testsOf(file, text) {
  const lines = text.split('\n');
  const out = [];
  const stack = [];
  for (let i = 0; i < lines.length; i++) {
    while (stack.length && i > stack.at(-1).end) stack.pop();
    let m = BLOCK.exec(lines[i]);
    // The header: up to the line that opens the test's function (its options may be on a line of their own).
    let headEnd = i;
    if (!m && BLOCK_OPEN.test(lines[i]) && i + 1 < lines.length) {
      m = BLOCK.exec(`${BLOCK_OPEN.exec(lines[i])[0]}${lines[i + 1].trim()}`);
      headEnd = i + 1;
    }
    if (!m) continue;
    while (headEnd < i + 4 && headEnd + 1 < lines.length && !/=>|function\b/u.test(lines[headEnd])) headEnd++;
    const indent = m[1];
    let end = headEnd + 1;
    while (end < lines.length && !lines[end].startsWith(`${indent}})`) && !lines[end].startsWith(`${indent})`)) end++;
    const noRetry = lines.slice(i, headEnd + 1).some((l) => /\bretry: 0\b/u.test(l));
    if (m[2] === 'describe') {
      stack.push({ indent: indent.length, end, title: m[5], noRetry });
      continue;
    }
    out.push({
      file,
      line: i + 1,
      title: m[5],
      path: [...stack.map((d) => d.title), m[5]].join(' > '),
      body: lines.slice(headEnd + 1, end).join('\n'),
      noRetry: noRetry || stack.some((d) => d.noRetry),
    });
  }
  return out;
}

/** The text between the bracket at `open` and its match. */
function inside(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if ('([{'.includes(text[i])) depth++;
    else if (')]}'.includes(text[i]) && --depth === 0) return text.slice(open + 1, i);
  }
  return text.slice(open + 1);
}

function topLevel(list) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of list) {
    if ('([{'.includes(ch)) depth++;
    if (')]}'.includes(ch)) depth--;
    if (ch === ',' && depth === 0) (out.push(cur), (cur = ''));
    else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

/** The names a test body sets from a call it doesn't wait for (`const p = send(…)`, `p = send(…)`): promises already
 * started, which a later `Promise.all([p, q])` or `Promise.race([p, …])` then has running at once. */
function startedCalls(body) {
  const out = new Set();
  for (const m of body.matchAll(/(?:\b(?:const|let|var)\s+|^\s*|[;{]\s*)([A-Za-z_$][\w$]*)\s*(?::\s*[^=;\n{}()]+?)?=\s*(?!await\b)(?:void\s+)?[A-Za-z_$][\w$.!?]*\s*(?:<[^>]*>)?\(/gmu)) {
    out.add(m[1]);
  }
  return out;
}

/** Whether a test body waits on calls at once: `Promise.all`/`allSettled`/`race` over a generated list, over two calls
 * of the same function side by side, or over two or more names it set from calls already started. */
export function sendsCopiesAtOnce(body) {
  let started = null;
  for (const m of body.matchAll(/Promise\.(?:all|allSettled|race)\(/gu)) {
    const arg = inside(body, m.index + m[0].length - 1).trim();
    if (/Array\.from\(|\.map\(|new Array\(|Array\(\d|\.fill\(/u.test(arg)) return true;
    if (arg.startsWith('[')) {
      const items = topLevel(inside(arg, 0)).map((e) => e.trim());
      const callees = items.map((e) => /^(?:await\s+)?([\w.$]+)\s*(?:<[^>]*>)?\(/u.exec(e)?.[1]).filter(Boolean);
      if (new Set(callees).size < callees.length) return true;
      started ??= startedCalls(body);
      const names = items.filter((e) => /^[A-Za-z_$][\w$]*$/u.test(e) && started.has(e));
      if (new Set(names).size >= 2) return true;
    }
  }
  return false;
}

/** Whether a test (testsOf) looks like a race test, by its titles or its body. */
export const looksLikeRace = (t) => RACE_TITLE.test(t.path) || sendsCopiesAtOnce(t.body);

/** A title as written, its escaped quotes and backslashes read. */
const literal = (s) => s.replace(/\\(['"`\\])/gu, '$1');

/** A title as written, as a pattern for what vitest calls the test: a `${…}`, an `it.each` placeholder (`%s`, `$name`) or
 * an escape other than a quote's stands for any text. */
function titlePattern(path) {
  const any = /\$\{[^}]*\}|%[sdifjoO#$%]|\$[A-Za-z_][\w.]*|\\(?:u\{[^}]*\}|u[\da-f]{4}|x[\da-f]{2}|[^'"`\\])/giu;
  const exact = (s) => literal(s).replace(/[.*+?^${}()|[\]\\/]/gu, '\\$&');
  let out = '';
  let at = 0;
  for (const m of path.matchAll(any)) {
    out += `${exact(path.slice(at, m.index))}[\\s\\S]*`;
    at = m.index + m[0].length;
  }
  return new RegExp(`^${out}${exact(path.slice(at))}$`, 'u');
}

/** Whether the text has a test testsOf didn't read (`tests`: what it read), as an `it.each([` whose table goes on over
 * the next lines. */
function unreadTests(text, tests) {
  const read = new Set(tests.map((t) => t.line));
  return text.split('\n').some((l, i) => /^\s*(?:it|test)(?:\.\w+|<|\()/u.test(l) && !read.has(i + 1));
}

/**
 * Whether a test that ran looks like a race test: `file` from the repo root, `name` as vitest gives it (its describes'
 * titles and its own, ` > ` between). When its source can't be read, it counts as one. The whole file's text is judged in
 * its place when no title in the file fits the name, or only one with a placeholder does while the file has a test
 * testsOf can't read, which may be the one that ran.
 *
 * @param {string} file
 * @param {string} name
 * @param {{ root: string, read?: (path: string) => string }} o
 * @returns {boolean}
 */
export function raceThatRan(file, name, { root, read = (path) => readFileSync(path, 'utf8') }) {
  if (RACE_TITLE.test(name)) return true;
  let text;
  try {
    text = read(join(root, file));
  } catch {
    return true;
  }
  const tests = testsOf(file, text);
  const fits = tests.filter((t) => titlePattern(t.path).test(name));
  if (fits.some(looksLikeRace)) return true;
  if (fits.some((t) => literal(t.path) === name)) return false;
  return (fits.length === 0 || unreadTests(text, tests)) && sendsCopiesAtOnce(text);
}
