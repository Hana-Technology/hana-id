// The record of a `pnpm verify --full` pass that `pnpm deploy:env` asks for (scripts/verify-stamp.mjs, D958): where it
// lives (git's own folder, shared by worktrees), when verify writes it (a --full pass, clean before and after, HEAD
// unmoved), and when deploy:env takes it (this tree, at most 7 days old). In temporary git repositories only.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { repoRoot } from '@hana-id/env';
import { describe, expect, it } from 'vitest';
import { STAMP_FOLDER, STAMP_MAX_AGE_MS, checkoutState, gitIn, readStamp, stampFile, stampProblem, stampRefusal, writeStamp } from '../verify-stamp.mjs';
import { testTempDir } from './temp.ts';

const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

function repo(): string {
  const dir = testTempDir('stamp-');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'core.hooksPath', '/dev/null');
  writeFileSync(join(dir, 'a.txt'), 'a\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'one');
  return dir;
}

describe('verify-stamp: the checkout and the file', () => {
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
    const wt = join(testTempDir('stamp-wt-'), 'wt');
    git(dir, 'worktree', 'add', '-q', '--detach', wt);
    const main = checkoutState(gitIn(dir), dir)!;
    const other = checkoutState(gitIn(wt), wt)!;
    expect(other.tree).toBe(main.tree);
    writeStamp(other.dir, { commit: other.head, tree: other.tree, finishedAt: '2026-12-03T10:00:00.000Z', ms: 1 });
    expect(realpathSync(other.dir)).toBe(realpathSync(main.dir));
    expect(readStamp(main.dir, main.tree)?.commit).toBe(other.head);
  });

  it('is never part of the working tree', () => {
    const dir = repo();
    const s = checkoutState(gitIn(dir), dir)!;
    writeStamp(s.dir, { commit: s.head, tree: s.tree, finishedAt: '2026-12-03T10:00:00.000Z', ms: 1 });
    expect(existsSync(stampFile(s.dir, s.tree))).toBe(true);
    expect(checkoutState(gitIn(dir), dir)!.clean).toBe(true);
  });

  it('outside a git checkout: null', () => {
    const dir = testTempDir('nogit-');
    expect(checkoutState(gitIn(dir), dir)).toBeNull();
  });

  it('reads back only what verify writes', () => {
    const dir = testTempDir('stamps-');
    const tree = 'a'.repeat(40);
    expect(readStamp(dir, tree)).toBeNull();
    writeStamp(dir, { commit: 'b'.repeat(40), tree, finishedAt: '2026-12-03T10:00:00.000Z', ms: 5, skipped: [] });
    expect(readStamp(dir, tree)).toEqual({ commit: 'b'.repeat(40), tree, finishedAt: '2026-12-03T10:00:00.000Z', ms: 5, skipped: [] });
    writeFileSync(stampFile(dir, tree), JSON.stringify({ kind: 'verify --full', commit: 'x', tree, finishedAt: 'now' }));
    expect(readStamp(dir, tree)).toBeNull();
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
});

describe('verify.mjs records a --full pass', () => {
  interface VerifyModule {
    recordFullPass(o: { mode: string; ok: boolean; before: unknown; after: unknown; ms: number; skipped?: string[]; now?: Date; write?: (dir: string, s: object) => string }): string | null;
  }
  const load = async () => (await import(pathToFileURL(join(repoRoot, 'scripts', 'verify.mjs')).href)) as VerifyModule;

  it('writes the stamp after a clean --full pass and says where; says why not otherwise; nothing for other tiers', async () => {
    const { recordFullPass } = await load();
    const dir = repo();
    const s = checkoutState(gitIn(dir), dir)!;
    const line = recordFullPass({ mode: 'full', ok: true, before: s, after: s, ms: 1000, now: new Date('2026-12-03T10:00:00Z') });
    expect(line).toBe(`verify: full pass recorded for deploy:env (tree ${s.tree.slice(0, 12)}, commit ${s.head.slice(0, 12)}): ${stampFile(s.dir, s.tree)}`);
    expect(JSON.parse(readFileSync(stampFile(s.dir, s.tree), 'utf8'))).toEqual({ kind: 'verify --full', commit: s.head, tree: s.tree, finishedAt: '2026-12-03T10:00:00.000Z', ms: 1000, skipped: [] });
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
    expect(src).toContain("after: p.mode === 'full' ? checkoutState(gitIn(ROOT), ROOT) : null");
  });

  it('a stamp folder that can\'t be made is reported, not thrown', async () => {
    const { recordFullPass } = await load();
    const dir = testTempDir('ro-');
    writeFileSync(join(dir, 'blocker'), 'x');
    const s = { head: 'a'.repeat(40), tree: 'b'.repeat(40), clean: true, dir: join(dir, 'blocker', STAMP_FOLDER) };
    expect(recordFullPass({ mode: 'full', ok: true, before: s, after: s, ms: 1 })).toMatch(/^verify: could not record the full pass for deploy:env: /u);
  });
});
