// The record of a `pnpm verify --full` pass that `pnpm deploy:env` asks for (scripts/verify-stamp.mjs, D958): where it
// lives (git's own folder, shared by worktrees), when verify writes it (a --full pass, clean before and after, HEAD
// unmoved), and when deploy:env takes it (this tree, at most 7 days old). And the steps' passes kept for
// `verify --full --resume` (D985): what is carried over, every rule that stops a pass from being carried, and what an
// assembled pass records. In temporary git repositories only: one built per file and copied for each test, each copy
// (and any worktree made from it) removed after every try, so a retry starts clean; git never looks above this file's
// temp folder (GIT_CEILING_DIRECTORIES) and a hook's GIT_DIR and the like are removed (git-env.ts), so nothing here can
// reach the clone the tests run in.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { repoRoot } from '@hana-id/env';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  NEVER_CARRIED,
  PARTS_MAX_AGE_MS,
  PARTS_VERSION,
  STAMP_FOLDER,
  STAMP_MAX_AGE_MS,
  assembled,
  carryOver,
  checkoutState,
  failureLines,
  failuresRefusal,
  gitIn,
  newParts,
  partsFile,
  readParts,
  readStamp,
  stampFile,
  stampProblem,
  stampRefusal,
  writeParts,
  writeStamp,
  type Failure,
  type Parts,
} from '../verify-stamp.mjs';
import { GIT_REPO_ENV, scrubGitRepoEnv, withoutGitRepoEnv } from './git-env.ts';
import { testTempDir, testTempRoot } from './temp.ts';

const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

// Each git process costs ~20 ms on an idle machine but can take a few hundred ms under `pnpm verify`'s load, so the
// tests that run git get 60 s (vitest's 5 s timed out the worktree test on both its tries: 2026-12-04, -07 and -11).
const GIT_TIMEOUT = 60_000;

withoutGitRepoEnv();
let template = '';
beforeAll(() => {
  vi.stubEnv('GIT_CEILING_DIRECTORIES', realpathSync(testTempRoot()));
  template = testTempDir('template-');
  git(template, 'init', '-q', '-b', 'main');
  git(template, 'config', 'core.hooksPath', '/dev/null');
  writeFileSync(join(template, 'a.txt'), 'a\n');
  git(template, 'add', '.');
  git(template, 'commit', '-q', '-m', 'one');
}, GIT_TIMEOUT);
afterAll(() => {
  vi.unstubAllEnvs();
});

/** Folders made by the test now running, removed after each try (its retry included) however it ended. */
const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const scratch = (prefix: string): string => {
  const dir = testTempDir(prefix);
  made.push(dir);
  return dir;
};

/** A git repository with one commit (a.txt): a copy of the file's template, no git process needed. */
function repo(): string {
  const dir = scratch('stamp-');
  cpSync(template, dir, { recursive: true });
  return dir;
}

describe('verify-stamp: the checkout and the file', { timeout: GIT_TIMEOUT }, () => {
  it('reads HEAD, its tree, whether the tree is clean, and the folder inside git\'s common dir', () => {
    const dir = repo();
    const s = checkoutState(gitIn(dir), dir)!;
    expect(s.head).toBe(git(dir, 'rev-parse', 'HEAD'));
    expect(s.tree).toBe(git(dir, 'rev-parse', 'HEAD^{tree}'));
    expect(s.clean).toBe(true);
    expect(s.dir).toBe(join(dir, '.git', STAMP_FOLDER));
    writeFileSync(join(dir, 'new.txt'), 'untracked counts\n');
    expect(checkoutState(gitIn(dir), dir)!.clean).toBe(false);
  });

  it('a worktree shares the clone\'s folder, so a pass there counts for the main checkout at the same tree', () => {
    const dir = repo();
    const wt = join(scratch('stamp-wt-'), 'wt');
    git(dir, 'worktree', 'add', '-q', '--detach', wt);
    const main = checkoutState(gitIn(dir), dir)!;
    const other = checkoutState(gitIn(wt), wt)!;
    expect(other.tree).toBe(main.tree);
    writeStamp(other.dir, { commit: other.head, tree: other.tree, finishedAt: '2026-12-03T10:00:00.000Z', ms: 1 });
    expect(realpathSync(other.dir)).toBe(realpathSync(main.dir));
    expect(readStamp(main.dir, main.tree)?.commit).toBe(other.head);
  });

  it('a GIT_DIR or GIT_WORK_TREE from a git hook (pre-push runs verify) is removed: git uses the test\'s own repository', () => {
    const dir = repo();
    const bogus = { GIT_DIR: join(scratch('bogus-'), 'not-a-repo.git'), GIT_WORK_TREE: join(scratch('bogus-'), 'tree') };
    const before = Object.fromEntries(GIT_REPO_ENV.map((k) => [k, process.env[k]]));
    Object.assign(process.env, bogus);
    try {
      // Left in place, they send git elsewhere: the test's repository isn't read.
      expect(checkoutState(gitIn(dir), dir)).toBeNull();
      const restore = scrubGitRepoEnv();
      for (const k of GIT_REPO_ENV) expect(process.env[k], k).toBeUndefined();
      const s = checkoutState(gitIn(dir), dir)!;
      expect(s.dir).toBe(join(dir, '.git', STAMP_FOLDER));
      expect(s.head).toBe(git(dir, 'rev-parse', 'HEAD'));
      restore();
      expect([process.env.GIT_DIR, process.env.GIT_WORK_TREE]).toEqual([bogus.GIT_DIR, bogus.GIT_WORK_TREE]);
    } finally {
      for (const k of GIT_REPO_ENV) delete process.env[k];
      for (const [k, v] of Object.entries(before)) if (v !== undefined) process.env[k] = v;
    }
  });

  it('is never part of the working tree', () => {
    const dir = repo();
    const s = checkoutState(gitIn(dir), dir)!;
    writeStamp(s.dir, { commit: s.head, tree: s.tree, finishedAt: '2026-12-03T10:00:00.000Z', ms: 1 });
    expect(existsSync(stampFile(s.dir, s.tree))).toBe(true);
    expect(checkoutState(gitIn(dir), dir)!.clean).toBe(true);
  });

  it('outside a git checkout: null', () => {
    const dir = scratch('nogit-');
    expect(checkoutState(gitIn(dir), dir)).toBeNull();
  });

  it('reads back only what verify writes', () => {
    const dir = testTempDir('stamps-');
    const tree = 'a'.repeat(40);
    expect(readStamp(dir, tree)).toBeNull();
    writeStamp(dir, { commit: 'b'.repeat(40), tree, finishedAt: '2026-12-03T10:00:00.000Z', ms: 5, skipped: [] });
    expect(readStamp(dir, tree)).toEqual({ commit: 'b'.repeat(40), tree, finishedAt: '2026-12-03T10:00:00.000Z', ms: 5, skipped: [], runs: 1, oldestPassAt: '2026-12-03T10:00:00.000Z', flaky: [], earlierFailures: [] });
    writeFileSync(stampFile(dir, tree), JSON.stringify({ kind: 'verify --full', commit: 'x', tree, finishedAt: 'now' }));
    expect(readStamp(dir, tree)).toBeNull();
    // D985's fields, written and read back; a stamp written before them reads as one run, as old as it finished.
    writeStamp(dir, { commit: 'b'.repeat(40), tree, finishedAt: '2026-12-03T10:00:00.000Z', ms: 5, runs: 3, oldestPassAt: '2026-12-03T07:00:00.000Z', flaky: ['Playwright (webkit): x.spec.ts:1 › y'], earlierFailures: ['unit tests: a > b'] });
    expect(readStamp(dir, tree)).toMatchObject({ runs: 3, oldestPassAt: '2026-12-03T07:00:00.000Z', flaky: ['Playwright (webkit): x.spec.ts:1 › y'], earlierFailures: ['unit tests: a > b'] });
    const old = { kind: 'verify --full', commit: 'b'.repeat(40), tree, finishedAt: '2026-12-03T10:00:00.000Z', ms: 5, skipped: [] };
    writeFileSync(stampFile(dir, tree), JSON.stringify(old));
    expect(readStamp(dir, tree)).toMatchObject({ runs: 1, oldestPassAt: old.finishedAt, flaky: [], earlierFailures: [] });
    // A bad count of runs or oldest part: not a record verify wrote.
    for (const bad of [{ runs: 0 }, { runs: 1.5 }, { runs: '2' }, { oldestPassAt: 'yesterday' }, { oldestPassAt: 5 }]) {
      writeFileSync(stampFile(dir, tree), JSON.stringify({ ...old, ...bad }));
      expect(readStamp(dir, tree), JSON.stringify(bad)).toBeNull();
    }
    writeFileSync(stampFile(dir, tree), 'not json');
    expect(readStamp(dir, tree)).toBeNull();
    expect(() => stampFile(dir, '../x')).toThrow(/not a tree hash/u);
  });
});

describe('verify-stamp: when a pass is recorded and when it counts', () => {
  const clean = { head: 'a'.repeat(40), tree: 'b'.repeat(40), clean: true, dir: '/x' };

  it('records a --full pass on a clean, unmoved tree only', () => {
    expect(stampRefusal({ mode: 'full', ok: true, before: clean, after: clean })).toBeNull();
    expect(stampRefusal({ mode: 'default', ok: true, before: clean, after: clean })).toBe('not a --full run');
    expect(stampRefusal({ mode: 'full', ok: false, before: clean, after: clean })).toBe('the run failed');
    expect(stampRefusal({ mode: 'full', ok: true, before: { ...clean, clean: false }, after: clean })).toMatch(/when the run started/u);
    expect(stampRefusal({ mode: 'full', ok: true, before: clean, after: { ...clean, clean: false } })).toMatch(/when the run ended/u);
    expect(stampRefusal({ mode: 'full', ok: true, before: clean, after: { ...clean, head: 'c'.repeat(40) } })).toBe('HEAD moved during the run');
    expect(stampRefusal({ mode: 'full', ok: true, before: null, after: clean })).toBe('not a git checkout');
  });

  it('counts for the same tree, up to 7 days', () => {
    const now = Date.parse('2026-12-03T10:00:00Z');
    const stamp = { commit: 'a'.repeat(40), tree: 'b'.repeat(40), finishedAt: '2026-12-03T09:00:00.000Z', ms: 1, skipped: [] };
    expect(stampProblem(stamp, { tree: stamp.tree, now })).toBeNull();
    expect(stampProblem(null, { tree: stamp.tree, now })).toMatch(/^no record that `pnpm verify --full` passed on this tree \(bbbbbbbbbbbb\)/u);
    expect(stampProblem(stamp, { tree: 'c'.repeat(40), now })).toMatch(/is for tree bbbbbbbbbbbb, not this one/u);
    expect(stampProblem({ ...stamp, finishedAt: new Date(now - STAMP_MAX_AGE_MS - 1).toISOString() }, { tree: stamp.tree, now })).toMatch(/older than 7 days/u);
    expect(stampProblem({ ...stamp, finishedAt: '2026-12-04T10:00:00.000Z' }, { tree: stamp.tree, now })).toMatch(/in the future/u);
  });

  it('an assembled pass (D985) is as old as its oldest part, however recent its last', () => {
    const now = Date.parse('2026-12-10T10:00:00Z');
    const stamp = { commit: 'a'.repeat(40), tree: 'b'.repeat(40), finishedAt: '2026-12-10T09:00:00.000Z', ms: 1, skipped: [], runs: 2, oldestPassAt: '2026-12-10T05:00:00.000Z', flaky: [] };
    expect(stampProblem(stamp, { tree: stamp.tree, now })).toBeNull();
    expect(stampProblem({ ...stamp, oldestPassAt: new Date(now - STAMP_MAX_AGE_MS - 1).toISOString() }, { tree: stamp.tree, now })).toMatch(/older than 7 days/u);
    // An oldest part after the end can't make it younger.
    expect(stampProblem({ ...stamp, finishedAt: new Date(now - STAMP_MAX_AGE_MS - 1).toISOString(), oldestPassAt: '2026-12-10T09:30:00.000Z' }, { tree: stamp.tree, now })).toMatch(/older than 7 days/u);
  });
});

describe('verify-stamp: the steps\' passes kept for --resume (D985)', () => {
  const tree = 'b'.repeat(40);
  const base = { tree, commit: 'a'.repeat(40), checkout: '/repo', tools: 'tools-1', settings: 'settings-1', settingNames: ['HOME', 'NEAR_SANDBOX_BIN_PATH'] };
  const now = Date.parse('2026-12-08T12:00:00Z');
  const at = (hoursAgo: number) => new Date(now - hoursAgo * 3_600_000).toISOString();
  const part = (fingerprint: string, hoursAgo = 1, run = 'run-1', flaky: string[] = []) => ({ fingerprint, startedAt: at(hoursAgo + 0.1), finishedAt: at(hoursAgo), run, flaky });
  const record = (steps: Parts['steps'], o: Partial<Parts> = {}): Parts => ({ ...newParts(base), steps, ...o });
  const steps = [
    { id: 'install', fingerprint: 'f-install' },
    { id: 'typecheck', fingerprint: 'f-typecheck' },
    { id: 'unit', fingerprint: 'f-unit' },
    { id: 'e2e', fingerprint: 'f-e2e' },
  ];
  const carry = (parts: Parts | null, o: Partial<{ tree: string; commit: string; checkout: string; tools: string; settings: string; settingNames: string[]; steps: typeof steps; now: number }> = {}) =>
    carryOver(parts, { tree, commit: base.commit, checkout: base.checkout, tools: base.tools, settings: base.settings, settingNames: base.settingNames, steps, now, ...o });
  const failure = (o: Partial<Failure> = {}): Failure => ({ step: 'unit', title: 'unit tests', run: 'run-1', tests: ['apps/api/test/a.test.ts > b'], log: '/tmp/v/unit.log', evidence: null, refuses: null, ...o });

  it('carries a step\'s pass for the same commit and tree, checkout, tools, settings and commands, up to 6 hours old', () => {
    const r = carry(record({ typecheck: part('f-typecheck'), unit: part('f-unit', 5.9) }));
    expect(r.refused).toBeNull();
    expect([...r.carried.keys()]).toEqual(['typecheck', 'unit']);
    expect(r.dropped).toEqual([]);
    expect(PARTS_MAX_AGE_MS).toBe(6 * 3_600_000);
  });

  it('carries nothing without a record, or for another tree, commit, checkout, tools or settings', () => {
    const full = record({ typecheck: part('f-typecheck') });
    expect(carry(null).refused).toMatch(/no earlier --full run/u);
    expect(carry({ ...full, tree: 'c'.repeat(40) }).refused).toMatch(/for tree cccccccccccc, not this one/u);
    // Another commit with the same tree (an amend that changed only the message, a merge): its history differs.
    expect(carry(full, { commit: 'd'.repeat(40) }).refused).toBe('the passes are for commit aaaaaaaaaaaa, not this one (dddddddddddd)');
    expect(carry(full, { checkout: '/other-worktree' }).refused).toMatch(/another checkout \(\/repo\)/u);
    expect(carry(full, { tools: 'tools-2' }).refused).toMatch(/^the tools changed since/u);
    // The environment: the names added or removed are said; a changed value only that one changed (values aren't kept).
    expect(carry(full, { settings: 's2', settingNames: ['HOME', 'NEAR_SANDBOX_BIN_PATH', 'RUSTC_WRAPPER'] }).refused).toBe('the environment changed since (set now: RUSTC_WRAPPER), or a file one of them names (verify.mjs FINGERPRINT_FILES)');
    expect(carry(full, { settings: 's2', settingNames: ['HOME'] }).refused).toMatch(/\(unset now: NEAR_SANDBOX_BIN_PATH\)/u);
    expect(carry(full, { settings: 's2' }).refused).toMatch(/a value changed \(the names are the same; values are never kept/u);
    for (const o of [{ tree: 'c'.repeat(40) }, { commit: 'd'.repeat(40) }, { checkout: '/x' }, { tools: 'x' }, { settings: 'x' }]) expect(carry(full, o).carried.size).toBe(0);
  });

  it('carries nothing when an earlier failure may have been a never-retried test; other failures go on', () => {
    const passed = { typecheck: part('f-typecheck') };
    const ok = carry(record(passed, { failures: [failure()] }));
    expect([ok.refused, [...ok.carried.keys()]]).toEqual([null, ['typecheck']]);
    for (const refuses of ['a never-retried test failed (apps/api/test/a.test.ts > races)', 'its failed tests could not all be named, so a never-retried one may be among them']) {
      const r = carry(record(passed, { failures: [failure(), failure({ step: 'e2e', title: 'Playwright (chromium)', refuses })] }));
      expect(r.refused).toBe(`an earlier run left a failure no resume may pass over: Playwright (chromium): ${refuses}; that needs one run of \`corepack pnpm verify --full\` that passes every step by itself`);
      expect(r.carried.size).toBe(0);
    }
    expect(failuresRefusal([failure()])).toBeNull();
    expect(failureLines([failure(), failure({ title: 'gitleaks', tests: [], log: '/tmp/v/secrets.log' })])).toEqual(['unit tests: apps/api/test/a.test.ts > b', 'gitleaks: (no test named; log /tmp/v/secrets.log)']);
  });

  it('drops a step whose commands changed, a pass over 6 hours old or from the future, and always reruns the lockfile, the secrets scan and the advisories', () => {
    const r = carry(record({ install: part('f-install'), typecheck: part('f-typecheck-old'), unit: part('f-unit', 6.01), e2e: { ...part('f-e2e'), finishedAt: new Date(now + 10 * 60_000).toISOString() } }));
    expect(r.carried.size).toBe(0);
    expect(r.dropped).toEqual([
      { id: 'install', why: 'always runs again' },
      { id: 'typecheck', why: 'its commands changed' },
      { id: 'unit', why: expect.stringMatching(/older than 6 hours/u) },
      { id: 'e2e', why: expect.stringMatching(/in the future/u) },
    ]);
    expect(NEVER_CARRIED).toEqual(['install', 'secrets', 'audit']);
    const always = carry(record({ secrets: part('f-secrets'), audit: part('f-audit') }), { steps: [{ id: 'secrets', fingerprint: 'f-secrets' }, { id: 'audit', fingerprint: 'f-audit' }] });
    expect([always.carried.size, always.dropped.map((d) => d.why)]).toEqual([0, ['always runs again', 'always runs again']]);
  });

  it('a step this run doesn\'t run is not carried, and a step without a pass just runs', () => {
    const r = carry(record({ typecheck: part('f-typecheck'), gone: part('f-gone') }), { steps: steps.filter((x) => x.id !== 'typecheck') });
    expect(r.carried.size).toBe(0);
    expect(r.dropped).toEqual([]);
  });

  it('writes the record whole or not at all: a temporary file in the same folder renamed over it, none left behind', () => {
    const dir = testTempDir('parts-');
    const rec = record({ typecheck: part('f-typecheck') });
    writeParts(dir, rec);
    writeParts(dir, { ...rec, failures: [failure()] });
    expect(readdirSync(dir)).toEqual([`parts-${tree}.json`]);
    expect(readParts(dir, tree)!.failures).toEqual([failure()]);
    // The rename fails (a folder where the record goes): the write throws, the temporary file is gone.
    rmSync(partsFile(dir, tree));
    mkdirSync(join(partsFile(dir, tree), 'x'), { recursive: true });
    expect(() => writeParts(dir, rec)).toThrow();
    expect(readdirSync(dir)).toEqual([`parts-${tree}.json`]);
  });

  it('reads back only a record of this format, for this tree; a malformed step is left out, a malformed failure refuses', () => {
    const dir = testTempDir('parts-');
    expect(readParts(dir, tree)).toBeNull();
    const rec = record({ typecheck: part('f-typecheck', 1, 'run-1', ['a > b']) }, { failures: [failure()] });
    expect(writeParts(dir, rec)).toBe(partsFile(dir, tree));
    expect(readParts(dir, tree)).toEqual(rec);
    expect(PARTS_VERSION).toBe(2);
    writeFileSync(partsFile(dir, tree), JSON.stringify({ ...rec, failures: [failure(), { step: 1 }] }));
    expect(readParts(dir, tree)!.failures[1]).toMatchObject({ refuses: 'an earlier failure could not be read' });
    for (const bad of [{ version: PARTS_VERSION + 1 }, { version: 1 }, { kind: 'other' }, { tree: 'c'.repeat(40) }, { commit: 'x' }, { tools: 1 }, { settings: undefined }, { checkout: null }, { steps: null }, { failures: undefined }]) {
      writeFileSync(partsFile(dir, tree), JSON.stringify({ ...rec, ...bad }));
      expect(readParts(dir, tree), JSON.stringify(bad)).toBeNull();
    }
    writeFileSync(partsFile(dir, tree), JSON.stringify({ ...rec, steps: { typecheck: rec.steps.typecheck, unit: { fingerprint: 'f', startedAt: 'x', finishedAt: at(1), run: 'r' }, e2e: { fingerprint: 1 } } }));
    expect(Object.keys(readParts(dir, tree)!.steps)).toEqual(['typecheck']);
    writeFileSync(partsFile(dir, tree), 'not json');
    expect(readParts(dir, tree)).toBeNull();
    expect(() => partsFile(dir, '../x')).toThrow(/not a tree hash/u);
  });

  it('an assembled pass: its runs, its oldest part, every flaky test; refused when a part grew past 6 hours', () => {
    const parts = [
      { run: 'r1', startedAt: at(5), finishedAt: at(4.9), flaky: ['unit: a > b'] },
      { run: 'r1', startedAt: at(4.9), finishedAt: at(4.5) },
      { run: 'r2', startedAt: at(1), finishedAt: at(0.5), flaky: ['e2e: c'] },
    ];
    expect(assembled(parts, { now })).toEqual({ runs: 2, oldestPassAt: at(5), flaky: ['unit: a > b', 'e2e: c'], problem: null });
    expect(assembled([{ run: 'r1', startedAt: at(1), finishedAt: at(0.5) }], { now }).runs).toBe(1);
    expect(assembled([...parts, { run: 'r0', startedAt: at(7), finishedAt: at(6.5) }], { now }).problem).toMatch(/became older than 6 hours/u);
  });
});

describe('verify.mjs records a --full pass', { timeout: GIT_TIMEOUT }, () => {
  interface VerifyModule {
    recordFullPass(o: {
      mode: string;
      ok: boolean;
      before: unknown;
      after: unknown;
      ms: number;
      skipped?: string[];
      parts?: { run: string; startedAt: string; finishedAt: string; flaky?: string[] }[];
      expectedParts?: number | null;
      earlierFailures?: Failure[];
      runId?: string | null;
      now?: Date;
      write?: (dir: string, s: object) => string;
    }): string | null;
  }
  const load = async () => (await import(pathToFileURL(join(repoRoot, 'scripts', 'verify.mjs')).href)) as VerifyModule;

  it('writes the stamp after a clean --full pass and says where; says why not otherwise; nothing for other tiers', async () => {
    const { recordFullPass } = await load();
    const dir = repo();
    const s = checkoutState(gitIn(dir), dir)!;
    const line = recordFullPass({ mode: 'full', ok: true, before: s, after: s, ms: 1000, now: new Date('2026-12-03T10:00:00Z') });
    expect(line).toBe(`verify: full pass recorded for deploy:env (tree ${s.tree.slice(0, 12)}, commit ${s.head.slice(0, 12)}): ${stampFile(s.dir, s.tree)}`);
    expect(JSON.parse(readFileSync(stampFile(s.dir, s.tree), 'utf8'))).toEqual({ kind: 'verify --full', commit: s.head, tree: s.tree, finishedAt: '2026-12-03T10:00:00.000Z', ms: 1000, skipped: [], runs: 1, oldestPassAt: '2026-12-03T10:00:00.000Z', flaky: [], earlierFailures: [] });
    expect(recordFullPass({ mode: 'full', ok: true, before: { ...s, clean: false }, after: s, ms: 1 })).toBe('verify: no full pass recorded for deploy:env: the tree had uncommitted or untracked changes when the run started');
    expect(recordFullPass({ mode: 'default', ok: true, before: s, after: s, ms: 1 })).toBeNull();
    expect(recordFullPass({ mode: 'full', ok: true, before: s, after: s, ms: 1, write: () => { throw new Error('read-only'); } })).toBe('verify: could not record the full pass for deploy:env: read-only');
  });

  it('keeps the steps the run skipped, and reads them back', async () => {
    const { recordFullPass } = await load();
    const dir = repo();
    const s = checkoutState(gitIn(dir), dir)!;
    const skipped = ['EVM delegate (forge fmt, test + artifacts check): Foundry not installed (no `forge` on PATH)', 'anvil lane (EVM sponsorship on a local node): anvil not installed'];
    recordFullPass({ mode: 'full', ok: true, before: s, after: s, ms: 1, skipped, now: new Date('2026-12-03T10:00:00Z') });
    expect(readStamp(s.dir, s.tree)?.skipped).toEqual(skipped);
  });

  it('a plain `pnpm verify` (or --quick) run writes no record, whatever it is handed', async () => {
    const { recordFullPass } = await load();
    const dir = repo();
    const s = checkoutState(gitIn(dir), dir)!;
    const writes: unknown[] = [];
    for (const mode of ['default', 'quick']) expect(recordFullPass({ mode, ok: true, before: s, after: s, ms: 1, write: (...a) => (writes.push(a), 'x') })).toBeNull();
    for (const mode of ['default', 'quick']) expect(recordFullPass({ mode, ok: true, before: s, after: s, ms: 1 })).toBeNull();
    expect(writes).toEqual([]);
    expect(existsSync(s.dir)).toBe(false);
    // And verify.mjs reads the checkout for the record only in --full.
    const src = readFileSync(join(repoRoot, 'scripts', 'verify.mjs'), 'utf8');
    expect(src).toContain("after: p.mode === 'full' ? state() : null");
    expect(src).toContain('{ state = () => checkoutState(gitIn(ROOT), ROOT), tools = () => toolFingerprint() } = {}');
  });

  it('a pass assembled from several runs (--resume, D985) says so, keeps its oldest part and its flaky tests', async () => {
    const { recordFullPass } = await load();
    const dir = repo();
    const s = checkoutState(gitIn(dir), dir)!;
    const now = new Date('2026-12-08T12:00:00Z');
    const parts = [
      { run: 'r1', startedAt: '2026-12-08T08:00:00.000Z', finishedAt: '2026-12-08T08:30:00.000Z', flaky: ['unit tests: a.test.ts > b'] },
      { run: 'r2', startedAt: '2026-12-08T11:00:00.000Z', finishedAt: '2026-12-08T11:50:00.000Z' },
    ];
    const line = recordFullPass({ mode: 'full', ok: true, before: s, after: s, ms: 1000, parts, expectedParts: 2, now });
    expect(line).toBe(`verify: full pass recorded for deploy:env (tree ${s.tree.slice(0, 12)}, commit ${s.head.slice(0, 12)}, assembled from 2 runs, the oldest part from 2026-12-08T08:00:00.000Z; 1 test(s) passed only on a retry, listed in the record): ${stampFile(s.dir, s.tree)}`);
    expect(readStamp(s.dir, s.tree)).toMatchObject({ runs: 2, oldestPassAt: '2026-12-08T08:00:00.000Z', finishedAt: now.toISOString(), flaky: ['unit tests: a.test.ts > b'] });
  });

  it('an assembled pass keeps what failed in its earlier runs; one that refuses a resume refuses the record too', async () => {
    const { recordFullPass } = await load();
    const dir = repo();
    const s = checkoutState(gitIn(dir), dir)!;
    const now = new Date('2026-12-08T12:00:00Z');
    const parts = [{ run: 'r1', startedAt: '2026-12-08T08:00:00.000Z', finishedAt: '2026-12-08T08:30:00.000Z' }, { run: 'r2', startedAt: '2026-12-08T11:00:00.000Z', finishedAt: '2026-12-08T11:50:00.000Z' }];
    const earlier: Failure = { step: 'e2e', title: 'Playwright (chromium)', run: 'r1', tests: ['demo-gas-free.spec.ts:118 › x [chromium]'], log: '/t/e2e.log', evidence: '/t/e2e.log.evidence', refuses: null };
    const line = recordFullPass({ mode: 'full', ok: true, before: s, after: s, ms: 1, parts, expectedParts: 2, earlierFailures: [earlier], now });
    expect(line).toMatch(/assembled from 2 runs, the oldest part from 2026-12-08T08:00:00.000Z; 1 failure\(s\) of the earlier runs, passed on resume, listed in the record\): /u);
    expect(readStamp(s.dir, s.tree)?.earlierFailures).toEqual(['Playwright (chromium): demo-gas-free.spec.ts:118 › x [chromium]']);
    const refusing = { ...earlier, refuses: 'a never-retried test failed (approval.spec.ts:1 › y)' };
    expect(recordFullPass({ mode: 'full', ok: true, before: s, after: s, ms: 1, parts, expectedParts: 2, earlierFailures: [refusing], runId: 'r2', now })).toBe(
      'verify: no full pass recorded for deploy:env: an earlier run left a failure no resume may pass over: Playwright (chromium): a never-retried test failed (approval.spec.ts:1 › y); that needs one run of `corepack pnpm verify --full` that passes every step by itself',
    );
    // One run that passed every step by itself is what that failure asks for: recorded, the failure listed.
    const alone = parts.map((p) => ({ ...p, run: 'r3' }));
    expect(recordFullPass({ mode: 'full', ok: true, before: s, after: s, ms: 1, parts: alone, expectedParts: 2, earlierFailures: [refusing], runId: 'r3', now })).toMatch(
      /^verify: full pass recorded for deploy:env \(tree \w{12}, commit \w{12}; 1 failure\(s\) of the earlier runs, then this run passed every step, listed in the record\): /u,
    );
    expect(readStamp(s.dir, s.tree)).toMatchObject({ runs: 1, earlierFailures: ['Playwright (chromium): demo-gas-free.spec.ts:118 › x [chromium]'] });
  });

  it('no record when a step has no pass, or a carried part grew past 6 hours by the end (D985)', async () => {
    const { recordFullPass } = await load();
    const dir = repo();
    const s = checkoutState(gitIn(dir), dir)!;
    const now = new Date('2026-12-08T12:00:00Z');
    const fresh = { run: 'r2', startedAt: '2026-12-08T11:00:00.000Z', finishedAt: '2026-12-08T11:50:00.000Z' };
    expect(recordFullPass({ mode: 'full', ok: true, before: s, after: s, ms: 1, parts: [fresh], expectedParts: 2, now })).toBe('verify: no full pass recorded for deploy:env: 1 of the 2 steps that run have a pass');
    const stale = { run: 'r1', startedAt: '2026-12-08T05:00:00.000Z', finishedAt: '2026-12-08T05:59:00.000Z' };
    expect(recordFullPass({ mode: 'full', ok: true, before: s, after: s, ms: 1, parts: [stale, fresh], expectedParts: 2, now })).toMatch(/^verify: no full pass recorded for deploy:env: a carried pass \(2026-12-08T05:59:00.000Z\) became older than 6 hours/u);
    expect(existsSync(stampFile(s.dir, s.tree))).toBe(false);
    // The run's own rules come first: an assembled pass on a tree that changed is refused as one run is.
    expect(recordFullPass({ mode: 'full', ok: true, before: s, after: { ...s, clean: false }, ms: 1, parts: [fresh], expectedParts: 1, now })).toMatch(/when the run ended/u);
  });

  it('a stamp folder that can\'t be made is reported, not thrown', async () => {
    const { recordFullPass } = await load();
    const dir = testTempDir('ro-');
    writeFileSync(join(dir, 'blocker'), 'x');
    const s = { head: 'a'.repeat(40), tree: 'b'.repeat(40), clean: true, dir: join(dir, 'blocker', STAMP_FOLDER) };
    expect(recordFullPass({ mode: 'full', ok: true, before: s, after: s, ms: 1 })).toMatch(/^verify: could not record the full pass for deploy:env: /u);
  });
});
