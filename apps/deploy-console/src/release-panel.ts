// The Release panel: read only. What it shows, and where from:
//   - how far origin/next is ahead of origin/develop (git rev-list --count, this checkout's refs: nothing is fetched);
//   - the PRs held out of the release: the open PRs with the GitHub `hold` label (one `gh pr list`);
//   - the newest release branch (origin/release/<YYYY-MM-DD>), its PR's number (`gh pr list --head <branch>`, only a
//     PR from a branch of this repository, never a fork's) and that PR's state (`gh pr view <n> --json
//     state,headRefOid,baseRefName,mergeable`), checked against the fetched branch's commit;
//   - the recorded `verify --full` pass for origin/next's tree and the release PR head's tree (the stamp deploy:env
//     reads, ../../../scripts/verify-stamp.mjs), with what it skipped, retried or failed earlier;
//   - when this checkout last fetched (FETCH_HEAD's time). The console never fetches.
//
// Rules: git runs only read commands; gh runs with a fixed argv (no shell), host and repository pinned with
// `--repo github.com/Hana-Technology/hana-id`, and not at all while GH_HOST, GH_REPO or GH_ENTERPRISE_TOKEN (or
// GITHUB_ENTERPRISE_TOKEN) is set: the --repo pin already overrides GH_HOST and GH_REPO, but a set one means the shell
// is aimed elsewhere, and an enterprise token would be sent to an enterprise host. Nothing is written: no file, no ref,
// no GitHub change. No Merge button.
import { execFile } from 'node:child_process';
import { statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import type { GitRun } from '@hana-id/scripts/lib/deploy-env.ts';
import { STAMP_FOLDER, readStamp, stampProblem } from '@hana-id/scripts/verify-stamp.mjs';
import { commitsAhead } from './git.ts';
import { GITHUB_REPO } from './sdk-release.ts';

/** The repository every gh read names, host included. */
export const GH_REPO_ARG = `github.com/${GITHUB_REPO}`;
/** The only owner a release PR's head may belong to (a fork's PR from a branch of the same name is not ours). */
export const REPO_OWNER = GITHUB_REPO.split('/')[0]!;
/** The env names that would send gh to another host or repository: gh is not run while any is set. */
export const GH_REFUSED_ENV = ['GH_HOST', 'GH_REPO', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN'] as const;
/** The label that holds a PR out of the release. */
export const HOLD_LABEL = 'hold';
/** The most held PRs listed; the rest are counted. */
export const HELD_MAX = 10;
/** The most held PRs read (so the count past HELD_MAX is right). */
export const HELD_READ = 100;
/** The longest PR title shown. */
export const TITLE_MAX = 120;
/** How long one gh read may take. */
export const GH_TIMEOUT_MS = 20_000;

const NEXT_REF = 'refs/remotes/origin/next';
const DEVELOP_REF = 'refs/remotes/origin/develop';
const RELEASE_REF_PREFIX = 'refs/remotes/origin/release/';
const HEX40 = /^[0-9a-f]{40}$/u;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/gu;

/** Why gh may not run with this env, or null. */
export function ghEnvProblem(env: NodeJS.ProcessEnv): string | null {
  const set = GH_REFUSED_ENV.filter((k) => env[k] !== undefined);
  return set.length ? `GitHub not read: ${set.join(', ')} ${set.length > 1 ? 'are' : 'is'} set. Unset ${set.length > 1 ? 'them' : 'it'}.` : null;
}

/** gh's argv for the held PRs. */
export const heldArgv = (): string[] => ['pr', 'list', '--repo', GH_REPO_ARG, '--label', HOLD_LABEL, '--state', 'open', '--json', 'number,title', '--limit', String(HELD_READ)];

/** A release branch's name (release/<YYYY-MM-DD>, a real date), or null for anything else. */
export function releaseBranch(name: unknown): string | null {
  if (typeof name !== 'string') return null;
  const m = /^release\/(\d{4})-(\d{2})-(\d{2})$/u.exec(name);
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === name.slice('release/'.length) ? name : null;
}

/** gh's argv to find the PR of a release branch (any state). Throws on anything but a release branch. */
export function releasePrListArgv(branch: string): string[] {
  if (releaseBranch(branch) === null) throw new Error('not a release branch');
  return ['pr', 'list', '--repo', GH_REPO_ARG, '--head', branch, '--state', 'all', '--json', 'number,headRefName,isCrossRepository,headRepositoryOwner', '--limit', '100'];
}

/** A PR number: a positive safe integer, or null. */
export function prNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null;
}

/** gh's argv for a PR's state. Throws on anything but a PR number. */
export function prViewArgv(n: number): string[] {
  if (prNumber(n) === null) throw new Error('not a PR number');
  return ['pr', 'view', String(n), '--repo', GH_REPO_ARG, '--json', 'state,headRefOid,baseRefName,mergeable'];
}

/**
 * The release branch's PR number from `gh pr list --head`'s JSON: the newest PR whose head is exactly that branch of
 * this repository. A fork's PR (cross-repository, or another head owner) is skipped: anyone can open one from a branch
 * of the same name.
 */
export function releasePrNumber(json: string, branch: string): number | null {
  if (releaseBranch(branch) === null) return null;
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch {
    return null;
  }
  if (!Array.isArray(v)) return null;
  let best: number | null = null;
  for (const p of v) {
    if (!p || typeof p !== 'object' || (p as { headRefName?: unknown }).headRefName !== branch) continue;
    if ((p as { isCrossRepository?: unknown }).isCrossRepository !== false) continue;
    const owner = (p as { headRepositoryOwner?: { login?: unknown } | null }).headRepositoryOwner?.login;
    if (typeof owner !== 'string' || owner.toLowerCase() !== REPO_OWNER.toLowerCase()) continue;
    const n = prNumber((p as { number?: unknown }).number);
    if (n !== null && (best === null || n > best)) best = n;
  }
  return best;
}

/** A line of text from GitHub, made safe to show: no control or direction characters, at most `max`. */
export const cleanText = (v: unknown, max = TITLE_MAX): string => {
  // By code point, so a character outside the BMP (an emoji) is never cut in half.
  const cps = Array.from(String(v ?? '').replace(CONTROL, '').trim());
  return cps.length > max ? `${cps.slice(0, max - 1).join('')}…` : cps.join('');
};

export interface HeldPrs {
  prs: { number: number; title: string }[];
  /** How many more there are beyond HELD_MAX. */
  more: number;
}

/** The held PRs from `gh pr list --json number,title`: numbers checked, titles cleaned, at most HELD_MAX listed. */
export function parseHeld(json: string): HeldPrs | null {
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch {
    return null;
  }
  if (!Array.isArray(v)) return null;
  const all: { number: number; title: string }[] = [];
  for (const p of v) {
    const n = prNumber((p as { number?: unknown } | null)?.number);
    if (n !== null) all.push({ number: n, title: cleanText((p as { title?: unknown }).title) });
  }
  all.sort((a, b) => a.number - b.number);
  return { prs: all.slice(0, HELD_MAX), more: Math.max(0, all.length - HELD_MAX) };
}

const STATES = ['OPEN', 'CLOSED', 'MERGED'] as const;
const MERGEABLE = ['MERGEABLE', 'CONFLICTING', 'UNKNOWN'] as const;

export interface PrState {
  number: number;
  state: (typeof STATES)[number];
  head: string;
  base: string;
  mergeable: (typeof MERGEABLE)[number];
  /** Whether its base is develop (a release PR's must be). */
  intoDevelop: boolean;
}

/** `gh pr view --json state,headRefOid,baseRefName,mergeable`'s answer, checked field by field, or null. */
export function parsePrState(json: string, n: number): PrState | null {
  let v: Record<string, unknown>;
  try {
    v = JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!v || typeof v !== 'object' || prNumber(n) === null) return null;
  const { state, headRefOid, baseRefName, mergeable } = v;
  if (!(STATES as readonly unknown[]).includes(state) || typeof headRefOid !== 'string' || !HEX40.test(headRefOid) || typeof baseRefName !== 'string') return null;
  return {
    number: n,
    state: state as PrState['state'],
    head: headRefOid,
    base: cleanText(baseRefName, 100),
    mergeable: (MERGEABLE as readonly unknown[]).includes(mergeable) ? (mergeable as PrState['mergeable']) : 'UNKNOWN',
    intoDevelop: baseRefName === 'develop',
  };
}

export type GhExec = (file: string, args: string[], o: { env: NodeJS.ProcessEnv; timeout: number; maxBuffer: number; shell: false; windowsHide: true }) => Promise<{ code: number; stdout: string }>;

const realExec: GhExec = (file, args, o) =>
  new Promise((done) => {
    execFile(file, args, { ...o, encoding: 'utf8' }, (err, stdout) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : 1) : 0;
      done({ code, stdout: String(stdout ?? '') });
    });
  });

export type GhRun = (args: string[]) => Promise<{ code: number; stdout: string }>;

/**
 * A gh runner: refuses (throws, gh not started) while GH_REFUSED_ENV has a value; else runs `gh <args>` with no shell,
 * no prompts, no pager, no colour and a time limit.
 */
export function ghRunner(o: { env?: NodeJS.ProcessEnv; exec?: GhExec } = {}): GhRun {
  return async (args) => {
    const base = o.env ?? process.env;
    const problem = ghEnvProblem(base);
    if (problem) throw new Error(problem);
    const env: NodeJS.ProcessEnv = { ...base, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_PAGER: 'cat', NO_COLOR: '1', CLICOLOR: '0' };
    return (o.exec ?? realExec)('gh', [...args], { env, timeout: GH_TIMEOUT_MS, maxBuffer: 1024 * 1024, shell: false, windowsHide: true });
  };
}

const one = (git: GitRun, args: string[]): string | null => {
  const r = git(args);
  return r.status === 0 ? r.stdout.trim() : null;
};

/** The newest release branch on origin (as last fetched), or null. */
export function newestReleaseBranch(git: GitRun): string | null {
  const out = one(git, ['for-each-ref', '--format=%(refname)', RELEASE_REF_PREFIX]);
  if (!out) return null;
  const names = out
    .split('\n')
    .map((r) => (r.startsWith(RELEASE_REF_PREFIX) ? releaseBranch(`release/${r.slice(RELEASE_REF_PREFIX.length)}`) : null))
    .filter((b): b is string => b !== null)
    .sort();
  return names.at(-1) ?? null;
}

export interface StampView {
  tree: string;
  /** pass: a full pass that counts; old: older than its limit; future: dated ahead of now; none: no record. */
  status: 'pass' | 'old' | 'future' | 'none';
  finishedAt: string | null;
  /** How many verify runs it was assembled from (1: one run). */
  runs: number;
  /** What the run skipped, the tests that passed only on a retry, the earlier runs' failures (as deploy:env lists them). */
  skipped: string[];
  flaky: string[];
  earlierFailures: string[];
  /** The real sizes of the three lists (each list above is cut to STAMP_LIST_MAX). */
  skippedCount: number;
  flakyCount: number;
  earlierFailuresCount: number;
}
/** The most of each list shown. */
export const STAMP_LIST_MAX = 5;
const FUTURE_SLACK_MS = 5 * 60_000;

/** The recorded full pass for a commit's tree, or null when the commit isn't here. Reads one file at most. */
export function stampFor(git: GitRun, commit: string, o: { cwd: string; now: number }): StampView | null {
  if (!HEX40.test(commit)) return null;
  const tree = one(git, ['rev-parse', '--verify', '--quiet', `${commit}^{tree}`]);
  const common = one(git, ['rev-parse', '--git-common-dir']);
  if (!tree || !HEX40.test(tree) || !common) return null;
  const dir = join(isAbsolute(common) ? common : resolve(o.cwd, common), STAMP_FOLDER);
  const stamp = readStamp(dir, tree);
  if (!stamp) return { tree, status: 'none', finishedAt: null, runs: 0, skipped: [], flaky: [], earlierFailures: [], skippedCount: 0, flakyCount: 0, earlierFailuresCount: 0 };
  const status = Date.parse(stamp.finishedAt) - o.now > FUTURE_SLACK_MS ? 'future' : stampProblem(stamp, { tree, now: o.now }) === null ? 'pass' : 'old';
  const list = (l: string[]) => l.slice(0, STAMP_LIST_MAX).map((x) => cleanText(x, 200));
  return { tree, status, finishedAt: stamp.finishedAt, runs: stamp.runs, skipped: list(stamp.skipped), flaky: list(stamp.flaky), earlierFailures: list(stamp.earlierFailures), skippedCount: stamp.skipped.length, flakyCount: stamp.flaky.length, earlierFailuresCount: stamp.earlierFailures.length };
}

/** When this checkout last fetched (FETCH_HEAD's time, ISO), or null. Reads the file's time only. */
export function lastFetched(git: GitRun, cwd: string): string | null {
  const p = one(git, ['rev-parse', '--git-path', 'FETCH_HEAD']);
  if (!p) return null;
  try {
    return statSync(isAbsolute(p) ? p : resolve(cwd, p)).mtime.toISOString();
  } catch {
    return null;
  }
}

export interface ReleasePanel {
  readAt: string;
  /** When the refs below were last fetched. */
  fetchedAt: string | null;
  next: { commit: string | null; ahead: number | null; stamp: StampView | null };
  /** The held PRs, or why they couldn't be read. */
  held: HeldPrs | { error: string };
  /** The newest release branch and its PR, or null when there is none. */
  release: {
    branch: string;
    /** The fetched origin/release/<date> commit. */
    local: string | null;
    pr: PrState | null;
    /** Whether GitHub's head is the fetched commit (null: no PR read). */
    headMatches: boolean | null;
    stamp: StampView | null;
    error?: string;
  } | null;
}

export interface PanelDeps {
  git: GitRun;
  gh: GhRun;
  cwd: string;
  now?: () => number;
}

/** What a gh failure shows: the env refusal as written, anything else as one fixed line (never gh's own text). */
export const ghError = (e: unknown): string => {
  const m = (e as Error)?.message ?? '';
  return m.startsWith('GitHub not read:') ? m : "Couldn't read GitHub.";
};

/** Reads the panel. Every read is a git read command, a stamp file, or one of the three fixed gh reads. */
export async function readReleasePanel(d: PanelDeps): Promise<ReleasePanel> {
  const now = (d.now ?? Date.now)();
  const nextCommit = one(d.git, ['rev-parse', '--verify', '--quiet', `${NEXT_REF}^{commit}`]);
  const next = {
    commit: nextCommit && HEX40.test(nextCommit) ? nextCommit : null,
    ahead: commitsAhead(d.git, DEVELOP_REF, NEXT_REF),
    stamp: nextCommit && HEX40.test(nextCommit) ? stampFor(d.git, nextCommit, { cwd: d.cwd, now }) : null,
  };

  let held: ReleasePanel['held'];
  try {
    const r = await d.gh(heldArgv());
    held = (r.code === 0 && parseHeld(r.stdout)) || { error: "Couldn't read GitHub." };
  } catch (e) {
    held = { error: ghError(e) };
  }

  const branch = newestReleaseBranch(d.git);
  let release: ReleasePanel['release'] = null;
  if (branch) {
    const local = one(d.git, ['rev-parse', '--verify', '--quiet', `${RELEASE_REF_PREFIX}${branch.slice('release/'.length)}^{commit}`]);
    release = { branch, local: local && HEX40.test(local) ? local : null, pr: null, headMatches: null, stamp: null };
    try {
      const list = await d.gh(releasePrListArgv(branch));
      const n = list.code === 0 ? releasePrNumber(list.stdout, branch) : null;
      if (list.code !== 0) release.error = "Couldn't read GitHub.";
      else if (n === null) release.error = 'No PR for this branch.';
      else {
        const view = await d.gh(prViewArgv(n));
        const pr = view.code === 0 ? parsePrState(view.stdout, n) : null;
        if (!pr) release.error = "Couldn't read GitHub.";
        else {
          release.pr = pr;
          release.headMatches = release.local === pr.head;
          // A PR not into develop is not a release PR: no pass shown for it.
          if (pr.intoDevelop) release.stamp = stampFor(d.git, pr.head, { cwd: d.cwd, now });
        }
      }
    } catch (e) {
      release.error = ghError(e);
    }
  }
  return { readAt: new Date(now).toISOString(), fetchedAt: lastFetched(d.git, d.cwd), next, held, release };
}
