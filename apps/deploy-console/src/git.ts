// The git reads the console needs (all read-only, from this checkout's refs: nothing is fetched): HEAD, origin/develop,
// the env's deploy tags and their messages (the shared record of each deploy, D1051).
import { type GitRun, deployTagRe } from '@hana-id/scripts/lib/deploy-env.ts';

const one = (git: GitRun, args: string[]): string | null => {
  const r = git(args);
  return r.status === 0 ? r.stdout.trim() : null;
};

export interface Here {
  head: string | null;
  branch: string | null;
  dirty: boolean;
  develop: string | null;
}

/** This checkout: HEAD, its branch, whether it has changes, origin/develop as of the last fetch. */
export function here(git: GitRun): Here {
  const head = one(git, ['rev-parse', '--verify', 'HEAD']);
  const branch = one(git, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const status = one(git, ['status', '--porcelain=v1', '--untracked-files=normal']);
  const develop = one(git, ['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/develop^{commit}']);
  return { head, branch: branch && branch !== 'HEAD' ? branch : null, dirty: status === null ? false : status !== '', develop };
}

export interface DeployTag {
  name: string;
  /** The commit it names. */
  commit: string;
  /** When it was made (ISO). */
  at: string;
  /** Its message's first line, as deploy:env drafts it. */
  subject: string;
  /** How many pull requests its message counts, or null. */
  prs: number | null;
  /** The decisions its message names. */
  decisions: string[];
}

const SEP = '\x1f';
const END = '\x1e';

/** The env's deploy tags, newest first (by tag date), at most `limit`. */
export function deployTags(git: GitRun, env: string, limit = 30): DeployTag[] {
  const re = deployTagRe(env);
  const fmt = ['%(refname:short)', '%(objectname)', '%(*objectname)', '%(creatordate:iso-strict)', '%(contents:subject)', '%(contents:body)'].join('%1f') + '%1e';
  const out = one(git, ['for-each-ref', '--sort=-creatordate', `--format=${fmt}`, `refs/tags/${env}-*`]);
  if (!out) return [];
  const tags: DeployTag[] = [];
  for (const rec of out.split(END)) {
    const [name = '', obj = '', peeled = '', at = '', subject = '', body = ''] = rec.replace(/^\n/u, '').split(SEP);
    if (!re.test(name)) continue;
    const prs = /(\d+) pull requests? merged/u.exec(subject);
    const ds = /^Decisions: (.+)$/mu.exec(body);
    tags.push({
      name,
      commit: peeled || obj,
      at,
      subject: subject.slice(0, 300),
      prs: prs ? Number(prs[1]) : null,
      decisions: ds ? ds[1]!.split(/,\s*/u).filter((d) => /^D\d+$/u.test(d)).slice(0, 80) : [],
    });
    if (tags.length >= limit) break;
  }
  return tags;
}

/** The full commit a build id's 12 characters name here, or null (not fetched, or not one commit). */
export function resolveCommit(git: GitRun, short: string): string | null {
  if (!/^[0-9a-f]{7,40}$/u.test(short)) return null;
  const c = one(git, ['rev-parse', '--verify', '--quiet', `${short}^{commit}`]);
  return c && /^[0-9a-f]{40}$/u.test(c) ? c : null;
}

/** How many commits `to` has that `from` hasn't (git rev-list --count from..to), or null. */
export function commitsAhead(git: GitRun, from: string, to: string): number | null {
  const n = one(git, ['rev-list', '--count', `${from}..${to}`]);
  return n !== null && /^\d+$/u.test(n) ? Number(n) : null;
}
