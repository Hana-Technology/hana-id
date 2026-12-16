// Where an env landed: every piece's build, through deploy-check's own reads (checkTargets, observe, judge), against
// this checkout's HEAD, origin/develop and the env's last deploy tag. Public reads over HTTPS only; the admin's and the
// watchdog's builds and the databases need wrangler and come from ./wrangler-read.ts, on a button.
import type { Manifest } from '@hana-id/env';
import { type Observed, checkTargets, judge, observe } from '@hana-id/scripts/lib/deploy-check.ts';
import type { GitRun } from '@hana-id/scripts/lib/deploy-env.ts';
import { redact } from '@hana-id/scripts/lib/run-record.ts';
import { commitsAhead, type DeployTag, deployTags, here, resolveCommit } from './git.ts';

export interface Piece {
  name: string;
  group: string;
  url: string;
  /** The build id it runs (12 hex, `-dirty` when deployed from a changed tree), or null. */
  build: string | null;
  /** Why no build id was read (deploy-check's own phrase), or null. */
  problem: string | null;
  /** Whether its commit is HEAD's, origin/develop's, the last deploy tag's. */
  is: { head: boolean; develop: boolean; tag: boolean };
}

export type LandedState = 'same' | 'mixed' | 'unread';

export interface Landed {
  env: string;
  readAt: string;
  here: { head: string | null; branch: string | null; dirty: boolean };
  develop: string | null;
  lastTag: Pick<DeployTag, 'name' | 'commit' | 'at'> | null;
  pieces: Piece[];
  /** Pieces read through wrangler only (on the button). */
  viaWrangler: string[];
  /** same: every piece read and on one commit; mixed: on several; unread: a piece can't be read. */
  state: LandedState;
  /** The one commit (12 hex) every piece runs, when state is same. */
  commit: string | null;
  /** Commits on origin/develop that are not live (when the live commit is known here), or null. */
  developAhead: number | null;
  /** deploy-check's failure lines for what was read (judge, compared with each other only). */
  failures: string[];
}

export interface LandedDeps {
  fetch?: typeof fetch;
  git: GitRun;
  now?: () => number;
}

const starts = (full: string | null | undefined, short: string | null): boolean => !!full && !!short && full.startsWith(short);

/** Reads where the env landed (public reads only). */
export async function readLanded(m: Manifest, deps: LandedDeps): Promise<Landed> {
  const all = checkTargets(m);
  const http = all.filter((t) => t.kind !== 'wrangler');
  const observed: Observed[] = await Promise.all(http.map((t) => observe(t, deps.fetch ?? fetch)));
  const h = here(deps.git);
  const tag = deployTags(deps.git, m.name, 1)[0] ?? null;
  const pieces: Piece[] = observed.map((o, i) => {
    const commit = o.build?.commit ?? null;
    return {
      name: o.name,
      group: http[i]!.group,
      url: o.url,
      build: o.build?.id ?? null,
      problem: o.problem ? redact(o.problem) : null,
      is: { head: starts(h.head, commit), develop: starts(h.develop, commit), tag: starts(tag?.commit, commit) },
    };
  });
  const { failures } = judge(observed, null);
  const commits = new Set(observed.filter((o) => o.build).map((o) => o.build!.commit));
  const state: LandedState = observed.some((o) => o.problem) ? 'unread' : commits.size === 1 ? 'same' : 'mixed';
  const commit = state === 'same' ? [...commits][0]! : null;
  let developAhead: number | null = null;
  if (commit && h.develop) {
    const full = resolveCommit(deps.git, commit);
    developAhead = full ? commitsAhead(deps.git, full, h.develop) : null;
  }
  return {
    env: m.name,
    readAt: new Date((deps.now ?? Date.now)()).toISOString(),
    here: { head: h.head, branch: h.branch, dirty: h.dirty },
    develop: h.develop,
    lastTag: tag ? { name: tag.name, commit: tag.commit, at: tag.at } : null,
    pieces,
    viaWrangler: all.filter((t) => t.kind === 'wrangler').map((t) => t.name),
    state,
    commit,
    developAhead,
    failures: failures.map(redact),
  };
}
