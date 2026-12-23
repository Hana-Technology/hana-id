// `pnpm verify` gives a failing vitest test one retry (D985, scripts/vitest-retry.mjs), but a race test's pass on it
// never counts: that is the race lost once, a regression. Race tests set `{ retry: 0 }`; one that looks like a race
// test without it is caught when its retry would have saved it (scripts/race-tests.mjs, read by scripts/verify.mjs).
// So a new test that only looks like one needs no entry anywhere: it passes the first time, or it fails. These tests
// hold the known race tests to their `{ retry: 0 }`, and the look to what it must see. What a run does with it is in
// verify.test.ts. Playwright's own list is apps/e2e/test/no-retry.test.ts.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { repoRoot } from '@hana-id/env';
import { looksLikeRace, raceThatRan, sendsCopiesAtOnce, testsOf } from '../race-tests.mjs';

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

describe('vitest race tests are never saved by a retry (D985)', () => {
  it('the known race tests look like one and are set to retry 0', () => {
    const known = [
      ['apps/api/test/session-use.test.ts', 'holds a second request for the same counter'],
      ['packages/web/test/client/approval-window.test.ts', 'a second request while the window it opened is open'],
      ['packages/web/test/client/ethereum.test.ts', 'two at once: one sign-out'],
      ['apps/api/test/owner-actions.test.ts', 'relays concurrent copies of one owner token only once'],
      ['apps/api/test/evm-relayer.test.ts', 'N concurrent sends get N consecutive nonces'],
      ['apps/api/test/rate-limiter-budget.test.ts', 'concurrent spends timed either side of it'],
      ['apps/api/test/console-kill-limits.test.ts', 'suspensions: 18 of the hour’s 20 used, five at once'],
      ['apps/email-issuer/test/support-links.test.ts', 'two presses at once'],
      ['packages/web/test/vault/identity.test.ts', 'tabs of one session share the token'],
    ];
    // Race tests the look doesn't see: a loop that starts calls with `void` under a table of cases (here only the title
    // says it), or a list of started calls awaited by its name. Their `{ retry: 0 }` is all that keeps them.
    const source = (file: string) => readFileSync(join(repoRoot, file), 'utf8');
    expect(source('packages/web/test/vault/consents.test.ts')).toContain("describe('parallel requests and limits', { retry: 0 }, () => {\n  it.each([");
    expect(raceThatRan('packages/web/test/vault/consents.test.ts', 'parallel requests and limits > "none" mode: parallel covered requests can\'t pass perDayCount', { root: repoRoot })).toBe(true);
    for (const [file, start] of [['apps/api/test/evm-relayer.test.ts', 'caps: ${EVM_RELAYER_MAX_UNMINED} unmined'], ['packages/web/test/vault/persistence.test.ts', 'several requests that join one wake']] as const) {
      expect(all.find((x) => x.file === file && x.title.startsWith(start))?.noRetry, `${file} > ${start}`).toBe(true);
    }
    for (const [file, start] of known) {
      const t = flagged.find((x) => x.file === file && x.title.startsWith(start!));
      expect(t, `${file} > ${start}`).toBeDefined();
      expect(t!.noRetry, `${file} > ${start}`).toBe(true);
    }
    expect(all.length).toBeGreaterThan(5_000);
    expect(flagged.length).toBeGreaterThan(150);
  });

  it('every test in the repo that looks like one is known as one from its name when it runs, but for titles built at run time', () => {
    const plain = flagged.filter((t) => !/[$%\\]/u.test(t.path));
    expect(plain.length).toBeGreaterThan(100);
    const missed = plain.filter((t) => !raceThatRan(t.file, t.path, { root: repoRoot })).map((t) => `${t.file}:${t.line}`);
    expect(missed).toEqual([]);
  });

  it('a test that ran is judged by its own title and body; by the whole file when no title fits; as a race when its file can’t be read', () => {
    const text = [
      "describe('limits', () => {",
      "  it('two spends', async () => {",
      '    await Promise.all([spend(), spend()]);',
      '  });',
      "  it('one spend of ${MAX} by \\'a\\' (100%)', async () => {",
      '    await spend();',
      '  });',
      "  it.each(KINDS)('%s: both go', async () => {",
      '    await Promise.all(KINDS.map((k) => spend(k)));',
      '  });',
      '});',
    ].join('\n');
    const ran = (name: string, body = text) => raceThatRan('x.test.ts', name, { root: '/r', read: (path) => (path === '/r/x.test.ts' ? body : '') });
    expect(ran('limits > two spends')).toBe(true);
    expect(ran("limits > one spend of 40 by 'a' (100%)")).toBe(false);
    expect(ran('limits > evm: both go')).toBe(true);
    // Its title names it, whatever its body.
    expect(ran('limits > one spend, in parallel')).toBe(true);
    // No title fits (built at run time): the file holds a race, or none.
    expect(ran('limits > made at run time')).toBe(true);
    expect(ran('limits > made at run time', "it('x', () => {\n  spend();\n});")).toBe(false);
    // Only a placeholder title fits, and the file holds a test the parser can't read (its table over several lines),
    // which may be the one that ran: the whole file is judged. With every test read, the one that fits is.
    const loose = ["it('spend ${N}', async () => {", '  await spend();', '});'];
    const unread = ['it.each([', "  ['a', 1],", "])('spend %s', async () => {", '  await Promise.all([spend(), spend()]);', '});'];
    expect(ran('spend 5', loose.join('\n'))).toBe(false);
    expect(ran('spend 5', [...loose, ...unread].join('\n'))).toBe(true);
    expect(ran('spend five', ["it('spend five', async () => {", '  await spend();', '});', ...unread].join('\n'))).toBe(false);
    expect(raceThatRan('gone.test.ts', 'a', { root: '/no-such-folder' })).toBe(true);
  });

  it('the patterns', () => {
    expect(sendsCopiesAtOnce('await Promise.all(Array.from({ length: 4 }, () => send()))')).toBe(true);
    expect(sendsCopiesAtOnce('const [a, b] = await Promise.all([press(t), press(t)]);')).toBe(true);
    expect(sendsCopiesAtOnce('await Promise.all(ids.map((id) => cancel(id)))')).toBe(true);
    expect(sendsCopiesAtOnce('await Promise.all([seedApp(), seedOrg()])')).toBe(false);
    expect(sendsCopiesAtOnce('await press(t); await press(t);')).toBe(false);
    // Promises started first, then waited on together (or raced).
    expect(sendsCopiesAtOnce('const first = use(c);\nconst second = use(c);\nawait Promise.all([first, second]);')).toBe(true);
    expect(sendsCopiesAtOnce('const p = hana.sign(a);\nconst q = hana.sign(b);\nconst r = await Promise.race([p, q]);')).toBe(true);
    expect(sendsCopiesAtOnce('const a = await seedApp();\nconst b = await seedOrg();\nawait Promise.all([a, b]);')).toBe(false);
    expect(sendsCopiesAtOnce('const p = send();\nawait Promise.race([p, tick])')).toBe(false);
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
      'it(',
      "  'a title on the next line',",
      '  { retry: 0 },',
      '  async () => {',
      '    const a = go();',
      '    const b = go();',
      '    await Promise.all([a, b]);',
      '  },',
      ');',
    ].join('\n'));
    expect(found.map((t) => [t.path, t.noRetry, looksLikeRace(t)])).toEqual([
      ['limits > two at once', true, true],
      ['alone', true, false],
      ['plain', false, false],
      ['a title on the next line', true, true],
    ]);
  });
});
