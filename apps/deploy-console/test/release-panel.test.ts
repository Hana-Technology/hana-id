// The Release panel (src/release-panel.ts, public/render.js renderReleasePanel): read only. gh refused while
// GH_HOST, GH_REPO or GH_ENTERPRISE_TOKEN is set, its argv fixed with the repository pinned, the release PR's number
// found only for a real release branch, every value escaped, and nothing written. gh and git are stubs: no network.
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { GitRun } from '@hana-id/scripts/lib/deploy-env.ts';
import { STAMP_FOLDER } from '@hana-id/scripts/verify-stamp.mjs';
import { esc, renderReleasePanel } from '../public/render.js';
import { consoleData } from '../src/data.ts';
import {
  GH_REFUSED_ENV,
  GH_TIMEOUT_MS,
  HELD_MAX,
  TITLE_MAX,
  type GhExec,
  type GhRun,
  cleanText,
  ghEnvProblem,
  ghRunner,
  heldArgv,
  newestReleaseBranch,
  parseHeld,
  parsePrState,
  prViewArgv,
  readReleasePanel,
  releaseBranch,
  releasePrListArgv,
  releasePrNumber,
} from '../src/release-panel.ts';
import { tempDir } from './temp.ts';

const REPO = 'Hana-Technology/hana-id';
const EVIL = '<img src=x onerror=alert(1)>"\'&';
const NEXT = '1'.repeat(40);
const HEAD = '2'.repeat(40);
const NEXT_TREE = '3'.repeat(40);
const HEAD_TREE = '4'.repeat(40);

describe('gh: env refusals', () => {
  it.each(['GH_HOST', 'GH_REPO', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN'])('%s set (even empty): gh is not started', async (k) => {
    expect(GH_REFUSED_ENV).toContain(k);
    for (const v of ['example.com', '']) {
      let started = 0;
      const exec: GhExec = async () => {
        started++;
        return { code: 0, stdout: '[]' };
      };
      expect(ghEnvProblem({ PATH: '/bin', [k]: v })).toContain(k);
      await expect(ghRunner({ env: { PATH: '/bin', [k]: v }, exec })(heldArgv())).rejects.toThrow(k);
      expect(started).toBe(0);
    }
  });
  it('names every one set', () => {
    expect(ghEnvProblem({ GH_HOST: 'x', GH_REPO: 'a/b' })).toBe('GitHub not read: GH_HOST, GH_REPO are set. Unset and restart the console.');
    expect(ghEnvProblem({ GH_TOKEN: 't', PATH: '/bin' })).toBeNull();
  });
  it('a refusal shows on the panel, and nothing is asked of GitHub', async () => {
    const calls: string[][] = [];
    const exec: GhExec = async (_f, a) => {
      calls.push(a);
      return { code: 0, stdout: '[]' };
    };
    const git = stubGit({ release: 'refs/remotes/origin/release/2026-12-18' });
    const p = await readReleasePanel({ git, gh: ghRunner({ env: { GH_REPO: 'evil/repo' }, exec }), cwd: '/nowhere', now: () => 0 });
    expect(calls).toEqual([]);
    expect(p.held).toEqual({ error: expect.stringContaining('GH_REPO') });
    expect(p.release?.error).toContain('GH_REPO');
  });
});

describe('gh: fixed argv', () => {
  it('the three reads, the repository pinned', () => {
    expect(heldArgv()).toEqual(['pr', 'list', '--repo', REPO, '--label', 'hold', '--state', 'open', '--json', 'number,title']);
    expect(releasePrListArgv('release/2026-12-18')).toEqual(['pr', 'list', '--repo', REPO, '--head', 'release/2026-12-18', '--state', 'all', '--json', 'number,headRefName', '--limit', '10']);
    expect(prViewArgv(563)).toEqual(['pr', 'view', '563', '--repo', REPO, '--json', 'state,headRefOid,baseRefName,mergeable']);
  });
  it('refuses to build an argv from anything but a release branch or a PR number', () => {
    for (const b of ['main', 'release/2026-13-01', '--repo=evil/x', 'release/2026-12-18;rm -rf /']) expect(() => releasePrListArgv(b)).toThrow();
    for (const n of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1, '563' as unknown as number]) expect(() => prViewArgv(n)).toThrow();
  });
  it('runs gh itself with no shell, a time limit, no prompts and the env it was given', async () => {
    const seen: { file: string; args: string[]; o: Parameters<GhExec>[2] }[] = [];
    const exec: GhExec = async (file, args, o) => {
      seen.push({ file, args, o });
      return { code: 0, stdout: '[]' };
    };
    await ghRunner({ env: { PATH: '/usr/bin', GH_TOKEN: 'tok' }, exec })(heldArgv());
    expect(seen).toHaveLength(1);
    expect(seen[0]!.file).toBe('gh');
    expect(seen[0]!.args).toEqual(heldArgv());
    expect(seen[0]!.o.shell).toBe(false);
    expect(seen[0]!.o.timeout).toBe(GH_TIMEOUT_MS);
    expect(seen[0]!.o.env).toMatchObject({ PATH: '/usr/bin', GH_TOKEN: 'tok', GH_PROMPT_DISABLED: '1', NO_COLOR: '1' });
  });
  it('the panel asks gh for exactly these, in this order', async () => {
    const { gh, calls } = stubGh();
    await readReleasePanel({ git: stubGit({ release: 'refs/remotes/origin/release/2026-12-18' }), gh, cwd: '/nowhere', now: () => 0 });
    expect(calls).toEqual([heldArgv(), releasePrListArgv('release/2026-12-18'), prViewArgv(563)]);
    for (const a of calls) expect(a[a.indexOf('--repo') + 1]).toBe(REPO);
  });
});

describe('the release PR number', () => {
  it('a release branch is release/<a real date>, nothing else', () => {
    expect(releaseBranch('release/2026-12-18')).toBe('release/2026-12-18');
    for (const b of [
      'release/2026-02-30',
      'release/2026-12-18 ',
      ' release/2026-12-18',
      'release/2026-12-18\n',
      'release/2026-12-18/x',
      'release/2026-12-1',
      'release/２０２６-12-18',
      'release/2026-12-18;rm -rf ~',
      'release/$(id)',
      'release/2026-12-18`id`',
      '-release/2026-12-18',
      'refs/heads/release/2026-12-18',
      'release/../develop',
      'release/2026-12-18\u202e',
      '',
      null,
      563,
    ])
      expect(releaseBranch(b)).toBeNull();
  });
  it("takes the newest PR whose head is exactly the branch; another head's or a bad number is ignored", () => {
    const list = JSON.stringify([
      { number: 600, headRefName: 'release/2026-12-18x' },
      { number: 601, headRefName: 'evil:release/2026-12-18' },
      { number: 560, headRefName: 'release/2026-12-18' },
      { number: 563, headRefName: 'release/2026-12-18' },
      { number: '999', headRefName: 'release/2026-12-18' },
      { number: 1e300, headRefName: 'release/2026-12-18' },
      { number: -4, headRefName: 'release/2026-12-18' },
      null,
    ]);
    expect(releasePrNumber(list, 'release/2026-12-18')).toBe(563);
    expect(releasePrNumber('[]', 'release/2026-12-18')).toBeNull();
    expect(releasePrNumber('not json', 'release/2026-12-18')).toBeNull();
    expect(releasePrNumber('{"number":5}', 'release/2026-12-18')).toBeNull();
    // A hostile branch name never gets a number, even if GitHub's answer names it.
    expect(releasePrNumber(JSON.stringify([{ number: 7, headRefName: 'x;rm' }]), 'x;rm')).toBeNull();
  });
  it('only origin/release/<date> refs count, the newest by date', () => {
    const refs = ['refs/remotes/origin/release/2026-12-01', 'refs/remotes/origin/release/2026-12-18', 'refs/remotes/origin/release/2099-99-99', 'refs/remotes/origin/release/2027-01-01;evil', 'refs/remotes/origin/release/x/2028-01-01', 'refs/remotes/other/release/2028-01-01'].join('\n');
    expect(newestReleaseBranch(stubGit({ release: refs }))).toBe('release/2026-12-18');
    expect(newestReleaseBranch(stubGit({ release: '' }))).toBeNull();
  });
  it("the PR view is checked field by field", () => {
    const ok = { state: 'OPEN', headRefOid: HEAD, baseRefName: 'develop', mergeable: 'MERGEABLE' };
    expect(parsePrState(JSON.stringify(ok), 563)).toEqual({ number: 563, state: 'OPEN', head: HEAD, base: 'develop', mergeable: 'MERGEABLE' });
    expect(parsePrState(JSON.stringify({ ...ok, mergeable: 'WHATEVER' }), 563)?.mergeable).toBe('UNKNOWN');
    for (const bad of [{ ...ok, state: 'DRAFT' }, { ...ok, headRefOid: 'zz' }, { ...ok, baseRefName: 5 }]) expect(parsePrState(JSON.stringify(bad), 563)).toBeNull();
    expect(parsePrState('nope', 563)).toBeNull();
  });
});

describe('held PRs', () => {
  it('numbers checked, titles cleaned and cut, the list capped', () => {
    const many = Array.from({ length: HELD_MAX + 3 }, (_, i) => ({ number: 100 + i, title: `t${i}` }));
    const h = parseHeld(JSON.stringify([...many, { number: 'x', title: 'bad' }, { number: 50, title: `a\u0000b\u202ec\n${'x'.repeat(500)}` }]))!;
    expect(h.prs).toHaveLength(HELD_MAX);
    expect(h.more).toBe(4);
    expect(h.prs[0]!.number).toBe(50);
    expect(h.prs[0]!.title.startsWith('abc')).toBe(true);
    expect(h.prs[0]!.title.length).toBe(TITLE_MAX);
    expect(parseHeld('{}')).toBeNull();
    expect(cleanText(EVIL)).toBe(EVIL);
  });
});

describe('the page: every value escaped', () => {
  it('hostile titles, branch, base and errors never open markup', () => {
    const html = renderReleasePanel({
      readAt: 'x',
      next: { commit: EVIL, ahead: 3, stamp: { tree: EVIL, status: 'pass', finishedAt: EVIL } },
      held: { prs: [{ number: EVIL, title: EVIL }], more: 2 },
      release: { branch: EVIL, pr: { number: EVIL, state: EVIL, head: EVIL, base: EVIL, mergeable: EVIL }, stamp: null },
    });
    expect(html).not.toContain('<img');
    expect(html).not.toContain(EVIL);
    expect(html).toContain(esc(EVIL));
    expect(html).not.toMatch(/<button|<form|data-act/u);
    for (const err of [{ error: EVIL }, { next: {}, held: { error: EVIL }, release: { branch: 'release/2026-12-18', pr: null, stamp: null, error: EVIL } }]) {
      const h = renderReleasePanel(err);
      expect(h).not.toContain('<img');
      expect(h).toContain(esc(EVIL));
    }
  });
  it('says it plainly', () => {
    const html = renderReleasePanel({
      next: { commit: NEXT, ahead: 1, stamp: { tree: NEXT_TREE, status: 'old', finishedAt: null } },
      held: { prs: [], more: 0 },
      release: { branch: 'release/2026-12-18', pr: { number: 563, state: 'OPEN', head: HEAD, base: 'develop', mergeable: 'CONFLICTING' }, stamp: { tree: HEAD_TREE, status: 'none', finishedAt: null } },
    });
    expect(html).toContain('next is 1 commit ahead of develop.');
    expect(html).toContain('Full check too old');
    expect(html).toContain('Held: none.');
    expect(html).toContain('Release PR #563');
    expect(html).toContain('has conflicts');
    expect(html).toContain('No full check yet.');
    expect(html).toContain('add the <code>hold</code> label');
  });
});

describe('nothing written', () => {
  it('git runs read commands only; gh only the three reads; the stamp folder is unchanged', async () => {
    const common = tempDir();
    const stamps = join(common, STAMP_FOLDER);
    mkdirSync(stamps);
    const now = Date.parse('2026-12-18T10:00:00Z');
    writeFileSync(join(stamps, `full-${HEAD_TREE}.json`), JSON.stringify({ kind: 'verify --full', commit: HEAD, tree: HEAD_TREE, finishedAt: '2026-12-18T09:00:00Z', ms: 1 }));
    const before = snapshot(common);
    const gitCalls: string[][] = [];
    const git = stubGit({ release: 'refs/remotes/origin/release/2026-12-18', common, calls: gitCalls });
    const { gh, calls } = stubGh();
    const p = await readReleasePanel({ git, gh, cwd: common, now: () => now });
    expect(p.next).toEqual({ commit: NEXT, ahead: 7, stamp: { tree: NEXT_TREE, status: 'none', finishedAt: null } });
    expect(p.release).toEqual({ branch: 'release/2026-12-18', pr: { number: 563, state: 'OPEN', head: HEAD, base: 'develop', mergeable: 'MERGEABLE' }, stamp: { tree: HEAD_TREE, status: 'pass', finishedAt: '2026-12-18T09:00:00Z' } });
    expect(p.held).toEqual({ prs: [{ number: 547, title: EVIL }], more: 0 });
    expect(new Set(gitCalls.map((a) => a[0]))).toEqual(new Set(['rev-parse', 'rev-list', 'for-each-ref']));
    for (const a of gitCalls) expect(a.join(' ')).not.toMatch(/--write|fetch|push|update-ref|tag |branch |checkout|reset|config/u);
    for (const a of calls) expect(['list', 'view']).toContain(a[1]);
    expect(snapshot(common)).toEqual(before);
  });
  it('the console reads the panel through its data, with no POST route', async () => {
    const { gh, calls } = stubGh();
    const data = consoleData({ git: stubGit({ release: '' }), gh });
    const p = (await data.release!()) as { release: unknown };
    expect(p.release).toBeNull();
    expect(calls).toEqual([heldArgv()]);
    const { ACTION_PATHS } = await import('../src/server.ts');
    expect((ACTION_PATHS as readonly string[]).some((x) => x.includes('merge') || x === '/api/release')).toBe(false);
  });
});

/** A stub git answering the panel's reads; records each argv. */
function stubGit(o: { release: string; common?: string; calls?: string[][] }): GitRun {
  return (args) => {
    o.calls?.push(args);
    const k = args.join(' ');
    if (k === 'rev-parse --verify --quiet refs/remotes/origin/next^{commit}') return { status: 0, stdout: `${NEXT}\n` };
    if (k === 'rev-list --count refs/remotes/origin/develop..refs/remotes/origin/next') return { status: 0, stdout: '7\n' };
    if (k === 'for-each-ref --format=%(refname) refs/remotes/origin/release/') return { status: 0, stdout: o.release };
    if (k === `rev-parse --verify --quiet ${NEXT}^{tree}`) return { status: 0, stdout: NEXT_TREE };
    if (k === `rev-parse --verify --quiet ${HEAD}^{tree}`) return { status: 0, stdout: HEAD_TREE };
    if (k === 'rev-parse --git-common-dir') return o.common ? { status: 0, stdout: o.common } : { status: 1, stdout: '' };
    return { status: 1, stdout: '' };
  };
}

/** A stub gh: the held list, the release branch's PRs and PR 563's view; records each argv. */
function stubGh(): { gh: GhRun; calls: string[][] } {
  const calls: string[][] = [];
  const gh: GhRun = async (args) => {
    calls.push(args);
    if (args[1] === 'list' && args.includes('--label')) return { code: 0, stdout: JSON.stringify([{ number: 547, title: EVIL }]) };
    if (args[1] === 'list') return { code: 0, stdout: JSON.stringify([{ number: 563, headRefName: 'release/2026-12-18' }]) };
    if (args[1] === 'view') return { code: 0, stdout: JSON.stringify({ state: 'OPEN', headRefOid: HEAD, baseRefName: 'develop', mergeable: 'MERGEABLE' }) };
    return { code: 1, stdout: '' };
  };
  return { gh, calls };
}

/** Every file under `dir` with its contents and mtime. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const f = join(d, e.name);
      if (e.isDirectory()) walk(f);
      else out[f] = `${statSync(f).mtimeMs}:${readFileSync(f, 'utf8')}`;
    }
  };
  walk(dir);
  return out;
}
