// `pnpm verify` gives a failing vitest test one retry (D985, scripts/vitest-retry.mjs), but never a race test: one that
// checks what happens when requests arrive at the same moment (a limit that racing can't pass, a token relayed once, a
// lock that lets one through). Such a test that passes on its second try has seen the race lost once: a regression,
// not flakiness. Every test that looks like one must set `{ retry: 0 }` (on itself or its describe), or be listed below
// with why it isn't one. The look: a title (with its describes') about concurrency, or a body that sends copies of
// one call at once (`Promise.all` over `Array.from`/`.map`, or two calls of the same function side by side).
//
// This is a backstop, not the definition: a race test the patterns miss still gets `{ retry: 0 }` by hand (as
// apps/api/test-anvil/halts.test.ts 9c has). Playwright's own list is apps/e2e/test/no-retry.test.ts.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { repoRoot } from '@hana-id/env';

/** Test titles (with their describes' titles) about concurrency. */
export const RACE_TITLE = /concurren|interleav|\brac(?:e|es|ing)\b|simultaneous|at the same time|in parallel|atomic/iu;

/** The flagged tests that are not race tests, by "<file> > <start of the title>", and why. */
const NOT_RACES: Record<string, string> = {
  'apps/admin/test/email.test.ts > message keys: one per purpose': 'messages built side by side; each key is checked on its own',
  'apps/admin/test/status.test.ts > concurrent cold requests share one read': 'read sharing: how many reads, not a security property',
  'apps/api/test/app-cache.test.ts > holds at most': 'fills a cache to its size; no two requests compete',
  'apps/api/test/cron.test.ts > treats an execution someone else beat it to': 'the race is played in order by a stub; how a lost race is reported',
  'apps/api/test/governance-gate.test.ts > concurrent misses share one get_issuer read': 'read sharing: how many reads, not a security property',
  'apps/api/test/governance-status.test.ts > serves one snapshot per isolate': 'a cache’s reads, not a security property',
  'apps/api/test/home-apps.test.ts > a failing chain read stops the reads': 'apps seeded side by side; the checks run in order',
  'apps/api/test/home-identity.test.ts > no token, sub, header or Home key in the logs': 'requests side by side only to gather their logs; the check is the logs’ text',
  'apps/api/test/migration-0027.test.ts > a copy that differs in any way aborts': 'rows built side by side; the migration runs once',
  'apps/api/test/origin-confirm.test.ts > one notice per confirmation with the contacts': 'hashes computed side by side; the checks run in order',
  'apps/api/test/platform-limits.test.ts > L2: an organisation switched off leaves': 'organisations seeded side by side; the admissions run in order',
  'apps/api/test/relayer.test.ts > waits for outcomes outside the critical section': 'that a slow transaction doesn’t hold others up: speed, not a security property',
  'apps/api/test/relayer.test.ts > splits the dispatch time into queue': 'timings reported per stage, not a security property',
  'apps/api/test/relayer.test.ts > spreads sessions over the keys': 'a pure function over many inputs',
  'apps/api/test/relayer.test.ts > routes by a keyed hash': 'a pure function over many inputs',
  'apps/api/test/rpc-retention.test.ts > deletes guarded changes closed more than 60 months ago': 'rows seeded side by side; the retention job runs once',
  'apps/api/test/rpc-retention.test.ts > lists apps deleted 30 days ago or more': 'rows seeded side by side; the listing runs in order',
  'apps/api/test/session-use.test.ts > does not hold requests for other counters': 'that one counter doesn’t hold up another: speed, not a security property',
  'apps/api/test/usage.test.ts > with USAGE_DB at a refusing server': 'every endpoint asked side by side; each answer is checked on its own',
  'apps/api/test/usage.test.ts > one event per post-gate outcome': 'every endpoint asked side by side; each answer is checked on its own',
  'apps/api/test/vault.test.ts > retries a missing or unspent session for 2 s': 'two different requests side by side, each checked on its own',
  'apps/console/test/confirmations.test.ts > any member reads it': 'members seeded side by side; the reads run in order',
  'apps/console/test/retention.test.ts > deletes owner grants applied or cancelled': 'rows seeded side by side; the retention job runs once',
  'apps/email-issuer/test/review.test.ts > 100 code mails a day per registrable domain': 'apps seeded side by side; the caps are checked in order',
  'apps/email-issuer/test/review.test.ts > one /24 gets at most 20%': 'apps seeded side by side; the caps are checked in order',
  'apps/email-issuer/test/review.test.ts > a ticketed start skips the domain cap': 'apps seeded side by side; the caps are checked in order',
  'apps/email-issuer/test/review.test.ts > a drained mailbox still gives its owner 3 codes': 'apps seeded side by side; the caps are checked in order',
  'apps/email-issuer/test/review.test.ts > a ticket revoked after its challenge started': 'apps seeded side by side; the caps are checked in order',
  'packages/email/test/vectors.test.ts > every input of one person gives one sub': 'a pure function over many inputs',
  'packages/web/test/auth/home-page.test.ts > Show more reads the next page': 'pages built side by side; one Show more',
  'packages/web/test/gen-envs.test.ts > writes through a temp file renamed over the target': 'the build tool’s own file writes, not the product',
  'packages/web/test/near-call.test.ts > ${who}: the slow second provider': 'that the two reads overlap: speed, not a security property (path-check’s fail-closed test is retry 0)',
  'packages/web/test/path-check.test.ts > every read (the view and the root': 'that the reads overlap: speed, not a security property',
  'packages/web/test/client/evm-sponsor.test.ts > wallet_getCapabilities: atomic': '"atomic" is EIP-5792’s capability name, not a race',
  'packages/web/test/client/evm-sponsor.test.ts > several calls before ready share one wait': 'call sharing: how many waits, not a security property',
  'packages/web/test/vault/linking.test.ts > hana.account() calls within ACCOUNT_CACHE_MS': 'read sharing: how many reads, not a security property',
  'scripts/test/anvil.test.ts > anvils started at once': 'the test tooling’s own nodes, not the product',
  'scripts/test/verify.test.ts > unit tests: the API': '"UNIT_CONCURRENCY" is verify’s own setting, not a race',
};

/** The text between the bracket at `open` and its match. */
function inside(text: string, open: number): string {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if ('([{'.includes(text[i]!)) depth++;
    else if (')]}'.includes(text[i]!) && --depth === 0) return text.slice(open + 1, i);
  }
  return text.slice(open + 1);
}

function topLevel(list: string): string[] {
  const out: string[] = [];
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

/** Whether a test body sends copies of one call at once: `Promise.all` over a generated list, or two calls of the same
 * function side by side. */
export function sendsCopiesAtOnce(body: string): boolean {
  for (const m of body.matchAll(/Promise\.all(?:Settled)?\(/gu)) {
    const arg = inside(body, m.index + m[0].length - 1).trim();
    if (/Array\.from\(|\.map\(|new Array\(|Array\(\d|\.fill\(/u.test(arg)) return true;
    if (arg.startsWith('[')) {
      const callees = topLevel(inside(arg, 0)).map((e) => /^\s*(?:await\s+)?([\w.$]+)\s*(?:<[^>]*>)?\(/u.exec(e)?.[1]).filter(Boolean);
      if (new Set(callees).size < callees.length) return true;
    }
  }
  return false;
}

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

/** The vitest tests of a file's text, by indentation (each block ends at the first `})` at its own indentation). */
export function testsOf(file: string, text: string): FoundTest[] {
  const lines = text.split('\n');
  const out: FoundTest[] = [];
  const stack: { indent: number; end: number; title: string; noRetry: boolean }[] = [];
  for (let i = 0; i < lines.length; i++) {
    while (stack.length && i > stack.at(-1)!.end) stack.pop();
    const m = BLOCK.exec(lines[i]!);
    if (!m) continue;
    const indent = m[1]!;
    let end = i + 1;
    while (end < lines.length && !lines[end]!.startsWith(`${indent}})`)) end++;
    const noRetry = /\bretry: 0\b/u.test(lines[i]!);
    if (m[2] === 'describe') {
      stack.push({ indent: indent.length, end, title: m[5]!, noRetry });
      continue;
    }
    out.push({
      file,
      line: i + 1,
      title: m[5]!,
      path: [...stack.map((d) => d.title), m[5]!].join(' > '),
      body: lines.slice(i + 1, end).join('\n'),
      noRetry: noRetry || stack.some((d) => d.noRetry),
    });
  }
  return out;
}

const looksLikeRace = (t: FoundTest) => RACE_TITLE.test(t.path) || sendsCopiesAtOnce(t.body);
/** Whether a NOT_RACES entry names the test: its file, and the start of its title. */
const names = (key: string, t: FoundTest) => key.startsWith(`${t.file} > `) && t.title.startsWith(key.slice(t.file.length + 3));
const allowedWhy = (t: FoundTest) => Object.entries(NOT_RACES).find(([k]) => names(k, t))?.[1];

/** Where the tests are. Named as paths so verify runs this suite for a change in any of them (verify.mjs scanReads). */
const TEST_ROOTS = ['apps/', 'packages/', 'examples/', 'scripts/'];
/** This file, whose own titles talk about race tests. */
const SELF = 'scripts/test/no-retry-races.test.ts';
// Tracked files and new ones not yet added (a new test is checked before its first commit); not ignored ones.
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: repoRoot, encoding: 'utf8' })
  .split('\n')
  .filter((f) => f !== SELF && /\.test\.[cm]?[jt]sx?$/u.test(f) && TEST_ROOTS.some((r) => f.startsWith(r)) && existsSync(join(repoRoot, f)));
const all = files.flatMap((f) => testsOf(f, readFileSync(join(repoRoot, f), 'utf8')));
const flagged = all.filter(looksLikeRace);

describe('vitest race tests are never retried (D985)', () => {
  it('every test that looks like a race test sets retry 0, or is listed with why it is not one', () => {
    const missing = flagged.filter((t) => !t.noRetry && !allowedWhy(t)).map((t) => `${t.file}:${t.line} ${t.title}`);
    expect(missing).toEqual([]);
  });

  it('each listed test still exists, still looks like one, and doesn’t also set retry 0', () => {
    const stale = Object.keys(NOT_RACES).filter((k) => !flagged.some((t) => !t.noRetry && names(k, t)));
    expect(stale).toEqual([]);
  });

  it('finds the known race tests (so the checks above check something), each set to retry 0', () => {
    const known = [
      ['apps/api/test/owner-actions.test.ts', 'relays concurrent copies of one owner token only once'],
      ['apps/api/test/evm-relayer.test.ts', 'N concurrent sends get N consecutive nonces'],
      ['apps/api/test/rate-limiter-budget.test.ts', 'concurrent spends timed either side of it'],
      ['apps/api/test/console-kill-limits.test.ts', 'suspensions: 18 of the hour’s 20 used, five at once'],
      ['apps/email-issuer/test/support-links.test.ts', 'two presses at once'],
      ['packages/web/test/vault/identity.test.ts', 'tabs of one session share the token'],
    ];
    for (const [file, start] of known) {
      const t = flagged.find((x) => x.file === file && x.title.startsWith(start!));
      expect(t, `${file} > ${start}`).toBeDefined();
      expect(t!.noRetry, `${file} > ${start}`).toBe(true);
    }
    expect(all.length).toBeGreaterThan(5_000);
  });

  it('the patterns', () => {
    expect(sendsCopiesAtOnce('await Promise.all(Array.from({ length: 4 }, () => send()))')).toBe(true);
    expect(sendsCopiesAtOnce('const [a, b] = await Promise.all([press(t), press(t)]);')).toBe(true);
    expect(sendsCopiesAtOnce('await Promise.all(ids.map((id) => cancel(id)))')).toBe(true);
    expect(sendsCopiesAtOnce('await Promise.all([seedApp(), seedOrg()])')).toBe(false);
    expect(sendsCopiesAtOnce('await press(t); await press(t);')).toBe(false);
    const found = testsOf('x.test.ts', [
      "describe('limits', { retry: 0 }, () => {",
      "  it('two at once', async () => {",
      '    await Promise.all([a(), a()]);',
      '  });',
      '});',
      "it('alone', { retry: 0 }, () => {",
      '});',
      "it('plain', () => {",
      '});',
    ].join('\n'));
    expect(found.map((t) => [t.path, t.noRetry, looksLikeRace(t)])).toEqual([
      ['limits > two at once', true, true],
      ['alone', true, false],
      ['plain', false, false],
    ]);
  });
});
