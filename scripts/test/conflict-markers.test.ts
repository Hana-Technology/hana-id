// Unresolved merge conflicts in tracked files (scripts/conflict-markers.mjs, verify's `conflicts` step): the line rules,
// then the command against real git repositories in a temp dir (a merge that stopped on a conflict, a clean one, an
// untracked file, a binary one). The markers are built here at run time, so this file has none of its own.
import { spawnSync } from 'node:child_process';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { repoRoot } from '@hana-id/env';
import { describe, expect, it } from 'vitest';
import { testTempDir } from './temp.ts';

const SCRIPT = join(repoRoot, 'scripts', 'conflict-markers.mjs');
const script = (await import(pathToFileURL(SCRIPT).href)) as { conflictLines(text: string): number[]; findConflicts(repo: string): string[]; PRINT_MAX: number };
const START = '<'.repeat(7);
const MIDDLE = '='.repeat(7);
const BASE = '|'.repeat(7);
const END = '>'.repeat(7);

describe('the line rules', () => {
  it('a conflict as git writes it: its start, middle and end lines', () => {
    const text = ['# Title', `${START} HEAD`, 'ours', MIDDLE, 'theirs', `${END} origin/next`, 'after'].join('\n');
    expect(script.conflictLines(text)).toEqual([2, 4, 6]);
  });

  it('the diff3 style: the base marker too; CRLF line ends', () => {
    const text = [`${START} HEAD`, 'ours', `${BASE} merged common ancestors`, 'base', MIDDLE, 'theirs', `${END} branch`].join('\r\n');
    expect(script.conflictLines(text)).toEqual([1, 3, 5, 7]);
  });

  it('a bare start or end marker counts; a stray end without its start does too', () => {
    expect(script.conflictLines([START, 'x', MIDDLE, 'y', END].join('\n'))).toEqual([1, 3, 5]);
    expect(script.conflictLines(['text', `${END} theirs`].join('\n'))).toEqual([2]);
  });

  it('ordinary text passes: a Markdown heading underline, markers inside a line or longer than seven, a quoted one', () => {
    const text = ['Heading', MIDDLE, '', `a ${START} b`, `${START}${'<'} not one`, `\`${END} quoted\``, `${MIDDLE}=`, 'x =======', `  ${START} indented`].join('\n');
    expect(script.conflictLines(text)).toEqual([]);
  });

  it('a middle marker after the end is a heading again', () => {
    const text = [`${START} a`, 'x', MIDDLE, 'y', `${END} b`, 'Heading', MIDDLE].join('\n');
    expect(script.conflictLines(text)).toEqual([1, 3, 5]);
  });
});

// Each test spawns git and node several times: a second or two of work, a good deal more on a loaded machine, so
// these get 30 s rather than vitest's 5 (2026-12-10: ci-changes' git tests timed out at 5 s under load).
describe('the command, against real repositories', { timeout: 30_000 }, () => {
  const git = (cwd: string, ...args: string[]) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } });
    return r;
  };
  const run = (repo: string) => spawnSync(process.execPath, [SCRIPT, repo], { encoding: 'utf8' });

  function repoWith(files: Record<string, string | Buffer>): string {
    const dir = testTempDir('conflicts-');
    expect(git(dir, 'init', '-q').status).toBe(0);
    for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
    expect(git(dir, 'add', '.').status).toBe(0);
    expect(git(dir, 'commit', '-qm', 'one').status).toBe(0);
    return dir;
  }

  it('a merge stopped on a conflict: exit 1, each marker line named; resolved and committed: exit 0', () => {
    const dir = repoWith({ 'notes.md': 'Title\n=====\n\nline\n' });
    git(dir, 'checkout', '-qb', 'other');
    writeFileSync(join(dir, 'notes.md'), 'Title\n=====\n\ntheirs\n');
    git(dir, 'commit', '-qam', 'theirs');
    git(dir, 'checkout', '-q', 'main');
    writeFileSync(join(dir, 'notes.md'), 'Title\n=====\n\nours\n');
    git(dir, 'commit', '-qam', 'ours');
    expect(git(dir, 'merge', 'other').status).not.toBe(0);
    const res = run(dir);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('Merge conflict markers in tracked files (3)');
    expect(res.stderr).toMatch(/notes\.md:4\n {2}notes\.md:6\n {2}notes\.md:8/u);
    // Resolved: the heading's underline stays and passes.
    writeFileSync(join(dir, 'notes.md'), 'Title\n=====\n\nours and theirs\n');
    git(dir, 'commit', '-qam', 'merged');
    const clean = run(dir);
    expect([clean.status, clean.stdout.trim()]).toEqual([0, 'No merge conflict markers in tracked files.']);
  });

  it('a marker committed by mistake fails too; an untracked file, a binary file and a deleted one are not read', () => {
    const dir = repoWith({ 'a.ts': `const x = 1;\n${START} HEAD\n`, 'b.bin': Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(`\n${START} HEAD\n`)]), 'gone.md': 'x\n' });
    writeFileSync(join(dir, 'untracked.md'), `${START} HEAD\n${MIDDLE}\n${END} x\n`);
    unlinkSync(join(dir, 'gone.md'));
    expect(script.findConflicts(dir)).toEqual(['a.ts:2']);
    expect(run(dir).status).toBe(1);
  });

  it('at most PRINT_MAX lines are printed, with the count of the rest', () => {
    const many = Array.from({ length: script.PRINT_MAX + 5 }, () => `${END} x`).join('\n');
    const dir = repoWith({ 'many.txt': many });
    const res = run(dir);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain(`(${script.PRINT_MAX + 5})`);
    expect(res.stderr).toContain('… and 5 more');
    expect(res.stderr.split('\n').filter((l) => l.startsWith('  many.txt:'))).toHaveLength(script.PRINT_MAX);
  });

  it('not a git repository: exit 2', () => {
    expect(run(testTempDir('not-git-')).status).toBe(2);
  });

  it('this checkout has none (what verify runs)', () => {
    expect(script.findConflicts(repoRoot)).toEqual([]);
    expect(readFileSync(SCRIPT, 'utf8')).not.toContain(`\n${START}`);
  });
});
