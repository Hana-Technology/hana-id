// The vitest tests written in a file, read from its text, for the checks that hold a list of tests to what exists
// (no-retry-races.test.ts, vitest-slow.test.ts).

export interface FoundTest {
  file: string;
  line: number;
  title: string;
  /** The test's title after its describes' titles. */
  path: string;
  body: string;
  /** `retry: 0` on the test or one of its describes. */
  noRetry: boolean;
}

const BLOCK = /^(\s*)(describe|it|test)((?:\.\w+(?:\([^)]*\))?)*)\(\s*(['"`])((?:\\.|(?!\4).)*)\4/u;
/** A block whose title starts on the next line (`it(` then `'title',`). */
const BLOCK_OPEN = /^(\s*)(describe|it|test)((?:\.\w+(?:\([^)]*\))?)*)\(\s*$/u;

/** The vitest tests of a file's text, by indentation (each block ends at the first `})` at its own indentation). */
export function testsOf(file: string, text: string): FoundTest[] {
  const lines = text.split('\n');
  const out: FoundTest[] = [];
  const stack: { indent: number; end: number; title: string; noRetry: boolean }[] = [];
  for (let i = 0; i < lines.length; i++) {
    while (stack.length && i > stack.at(-1)!.end) stack.pop();
    let m = BLOCK.exec(lines[i]!);
    // The header: up to the line that opens the test's function (its options may be on a line of their own).
    let headEnd = i;
    if (!m && BLOCK_OPEN.test(lines[i]!) && i + 1 < lines.length) {
      m = BLOCK.exec(`${BLOCK_OPEN.exec(lines[i]!)![0]}${lines[i + 1]!.trim()}`);
      headEnd = i + 1;
    }
    if (!m) continue;
    while (headEnd < i + 4 && headEnd + 1 < lines.length && !/=>|function\b/u.test(lines[headEnd]!)) headEnd++;
    const indent = m[1]!;
    let end = headEnd + 1;
    while (end < lines.length && !lines[end]!.startsWith(`${indent}})`) && !lines[end]!.startsWith(`${indent})`)) end++;
    const noRetry = lines.slice(i, headEnd + 1).some((l) => /\bretry: 0\b/u.test(l));
    if (m[2] === 'describe') {
      stack.push({ indent: indent.length, end, title: m[5]!, noRetry });
      continue;
    }
    out.push({
      file,
      line: i + 1,
      title: m[5]!,
      path: [...stack.map((d) => d.title), m[5]!].join(' > '),
      body: lines.slice(headEnd + 1, end).join('\n'),
      noRetry: noRetry || stack.some((d) => d.noRetry),
    });
  }
  return out;
}
