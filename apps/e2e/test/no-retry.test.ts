// `pnpm verify` runs Playwright with one retry for a failing test (D985), but never for the timing-dependent security
// checks (playwright.config.ts): a pass on the second try there is a regression. Their spec files set their own retries
// to 0 at the top, or put the test in a `test.describe` that does. This keeps every test that looks like one in such a
// scope: by its title, or by what its body checks (the Approve guard's line, Approve or Show key disabled, the guarded
// key reveal, a double click, a busy refusal). A backstop, not the definition: a new check of that kind goes in such a
// scope by hand too.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const TESTS = join(import.meta.dirname, '..', 'tests');
const NO_RETRY = 'test.describe.configure({ retries: 0 });';

/** The spec files never retried as a whole, and why. */
const NO_RETRY_SPECS: Record<string, string> = {
  'approval.spec.ts': 'the Approve guard, the scripted double-click, the opacity-0 launcher and overlay, the follow-up in the same popup',
  'approval-summary.spec.ts': 'the guard still holding after the details open',
  'approval-preview.spec.ts': 'the Approve guard restarted when the preview lands, the re-check at Approve after 10 s, the 8 s limit',
  'approval-window-ui.spec.ts': 'the Approve guard and its line',
  'approve-in-click.spec.ts': 'the reused approval window, fake requests posted to it',
  'consent-fold.spec.ts': 'the Allow guard through the fold’s opening and closing, no button under the pointer (D1058)',
  'email-only.spec.ts': 'the guarded key reveal',
  'export.spec.ts': 'the guarded key reveal (Show key off until the tick)',
  'home-export.spec.ts': 'the guarded key reveal, the key erased on leaving and after its time',
  'home-shell.spec.ts': "the move flow's guarded Continue",
  'mainnet-demo.spec.ts': 'the guarded key reveal',
};

/** Test titles that name a timing- or ordering-dependent security check. */
const SECURITY_TITLE = new RegExp(
  [
    String.raw`\bguard(?:ed)?\b`,
    'double-click',
    'opacity-0',
    'reuse the one approval window',
    'same open popup',
    'fake requests',
    String.raw`\bbusy\b`,
    'before the API answers',
    'a millisecond before',
    'signed again',
    'one activation',
    'immediate reload',
    'other tabs out',
    'wipes every tab',
    'while an approval window is open',
    'within about',
    'needs a person',
    'after Sign out',
    'stale page or a second tab',
    'time limit has passed',
  ].join('|'),
  'u',
);

/** Lines of a test body that check a timing- or ordering-dependent security property. */
const SECURITY_BODY: [string, RegExp][] = [
  ["the Approve guard's line", /guard-hint/u],
  ['Approve or Show key disabled', /toBeDisabled\(\)/u],
  ['the guarded key reveal', /guardedClick\([^)]*'Show key'/u],
  ['a double click', /\.dblclick\(|clickCount/u],
  ['a busy refusal', /\bbusy\b/u],
];
const DISABLED_WHAT = /Approve|approveBtn|Show key/u;

interface SpecTest {
  file: string;
  line: number;
  title: string;
  body: string;
  noRetry: boolean;
}

/** A spec file's tests (blocks by indentation: each ends at the first `})` at its own), and whether each is in a scope
 * with retries 0 (`bothLogos`, tests/fixtures.ts, is a test run twice) (the file's top level, or a `test.describe` whose own body sets it). */
function specTests(file: string, text: string): SpecTest[] {
  const lines = text.split('\n');
  const fileLevel = lines.includes(NO_RETRY);
  const out: SpecTest[] = [];
  const scopes: { end: number; noRetry: boolean }[] = [];
  for (let i = 0; i < lines.length; i++) {
    while (scopes.length && i > scopes.at(-1)!.end) scopes.pop();
    const m = /^(\s*)(?:test|bothLogos)(\.describe)?(?:\.(?:only|fixme|fail|slow|serial|parallel))?\(\s*(['"`])((?:\\.|(?!\3).)*)\3/u.exec(lines[i]!);
    if (!m) continue;
    const indent = m[1]!;
    let end = i + 1;
    while (end < lines.length && !lines[end]!.startsWith(`${indent}})`)) end++;
    if (m[2]) {
      scopes.push({ end, noRetry: lines.slice(i + 1, end).some((l) => l === `${indent}  ${NO_RETRY}`) });
      continue;
    }
    out.push({ file, line: i + 1, title: m[4]!, body: lines.slice(i + 1, end).join('\n'), noRetry: fileLevel || scopes.some((s) => s.noRetry) });
  }
  return out;
}

/** Why a test looks like a timing-dependent security check, or null. */
function why(t: SpecTest): string | null {
  if (SECURITY_TITLE.test(t.title)) return 'its title';
  for (const [what, re] of SECURITY_BODY) {
    const hit = t.body.split('\n').some((l) => re.test(l) && (what !== 'Approve or Show key disabled' || DISABLED_WHAT.test(l)));
    if (hit) return what;
  }
  return null;
}

const specs = readdirSync(TESTS).filter((f) => f.endsWith('.spec.ts')).sort();
const all = specs.flatMap((f) => specTests(f, readFileSync(join(TESTS, f), 'utf8')));

describe('Playwright retries (D985)', () => {
  it('the whole-file ones set their retries to 0, at the top level', () => {
    for (const file of Object.keys(NO_RETRY_SPECS)) {
      const text = readFileSync(join(TESTS, file), 'utf8');
      expect(text.split('\n').filter((l) => l === NO_RETRY), file).toHaveLength(1);
    }
  });

  it('every test that looks like a timing-dependent security check is never retried', () => {
    const outside = all.filter((t) => !t.noRetry && why(t)).map((t) => `${t.file}:${t.line} (${why(t)}): ${t.title}`);
    expect(outside).toEqual([]);
  });

  it('the patterns find the known ones (so the check above checks something)', () => {
    const known: [string, string][] = [
      ['approval-window-ui.spec.ts', 'the To row is one line at 390 px'],
      ['export.spec.ts', 'export completes for ${chain}'],
      ['home-export.spec.ts', 'every screen of an opened wallet'],
      ['evm-sponsor.spec.ts', 'a second action while the first is still going through'],
      ['evm-disconnect-reload.spec.ts', 'wagmi disconnect while an approval window is open in another tab'],
      ['partner-labels.spec.ts', 'not served a millisecond before its time'],
      ['stamps.spec.ts', 'the Signature stamp’s second step'],
      ['support-pages.spec.ts', 'unlock: a locked address'],
    ];
    for (const [file, start] of known) {
      const t = all.find((x) => x.file === file && x.title.startsWith(start));
      expect(t, `${file}: ${start}`).toBeDefined();
      expect([why(t!) !== null, t!.noRetry], `${file}: ${start}`).toEqual([true, true]);
    }
    expect(all.length).toBeGreaterThan(300);
  });

  it('a describe of its own keeps only its tests from the retry', () => {
    const found = specTests(
      'x.spec.ts',
      [
        "test('retried', async () => {",
        '});',
        "test.describe('never retried (D985)', () => {",
        `  ${NO_RETRY}`,
        "  test('not retried', async () => {",
        '  });',
        '});',
        "test('retried again', async () => {",
        '});',
      ].join('\n'),
    );
    expect(found.map((t) => [t.title, t.noRetry])).toEqual([
      ['retried', false],
      ['not retried', true],
      ['retried again', false],
    ]);
  });
});
