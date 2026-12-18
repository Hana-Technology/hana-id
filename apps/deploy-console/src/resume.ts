// Resume after a deploy that ended without a word (its record has no end and its process is gone: a crash, a closed
// terminal, a lost connection). The console offers Resume only when the run's own record says where to go on from,
// and only on the same build; otherwise it says why, and what to do in the terminal. It never restores a database.
//
//   - Where: the first Worker or check step (deploy:env's order, from the run's own --from) that has no recorded pass
//     or skip: the step that started without an end, or the next one after the last that ended. From that step,
//     inclusive: a Worker deployed again with the same build changes nothing. Never a later step.
//   - Refused: a run that stopped in the database leg (a database may be partly changed: the page shows what the
//     record says and the restore commands to copy), before the plan was confirmed or before the Workers (nothing to
//     resume: Deploy again), a step that ended "fail" (it may be a strict stop, which is finished in a terminal), a
//     record that can't be read whole, or options the page doesn't run (--only, --skip-verify-check).
//   - Same build: HEAD is the run's commit and the tree is clean, and deploy:env is given that commit and tree to
//     expect (it refuses any other before a step runs).
//   - Really dead: the record is the env's newest deploy record, its process is gone (runs.ts: a reused pid only makes
//     a dead run look alive, never the reverse), and no other live console holds the env's lock.
import { join } from 'node:path';
import { type GitRun, SELECTABLE } from '@hana-id/scripts/lib/deploy-env.ts';
import { type DbEntry, databasesOf, restoreLine } from '@hana-id/scripts/lib/deploy-prepare.ts';
import { type RecordedEvent, RUN_ID_RE, RUN_LOG, listRuns, readRunEvents, readTail, runsDir } from '@hana-id/scripts/lib/run-record.ts';
import { secretsDir } from '@hana-id/scripts/lib/secrets.ts';
import { gitIn } from '@hana-id/scripts/verify-stamp.mjs';
import { repoRoot } from '@hana-id/env';
import { LOCK_FILE, type NextActions, type RecoveryLine, lockHeld, nextActions } from './deploy.ts';
import { consoleManifest } from './envs.ts';
import { type RunView, processAlive, readRuns } from './runs.ts';

/** Where a lost deploy goes on from, or why it doesn't. */
export type LostPoint =
  | { from: string }
  | { refuse: 'databases' | 'before-confirm' | 'before-workers' | 'unreadable' | 'options' }
  | { refuse: 'finished'; tagged: boolean };

/** The lines the page shows for each refusal (and the one under Resume). Short, plain, shortest first. */
export const LOST_TEXT = {
  resumable: 'The last deploy stopped without finishing.',
  databases: "The last deploy stopped during the database changes, so it can't be resumed here. In your terminal:",
  'before-confirm': 'The last deploy stopped before it was confirmed. Nothing changed: deploy again.',
  'before-workers': 'The last deploy stopped before any Worker was deployed: deploy again.',
  unreadable: "The last deploy stopped without finishing, and its record can't say where. Deploy again, or finish in your terminal.",
  options: 'The last run used options this page does not run: finish it in your terminal.',
  finished: 'Every step of the last deploy had finished.',
  untagged: 'Every step of the last deploy had finished. Run the checks again to make its tag.',
  moved: 'The checkout moved since that run: deploy again.',
  locked: 'Another deploy console holds this env: wait for it.',
} as const;

const isLeg = (e: RecordedEvent, type: 'leg-started' | 'leg-ended', leg: string): boolean => e.type === type && e.leg === leg;

/**
 * Where a lost deploy:all or deploy:env goes on from, from its own events (`read`: as readRunEvents gave them), or
 * why not; null when the record is no deploy that changes Workers (deploy:prepare; a deploy:migrate that applied
 * nothing). A deploy:migrate that started an apply is a database stop.
 */
export function lostPoint(read: { events: readonly RecordedEvent[]; bad: number; truncated: boolean }): LostPoint | null {
  const { events } = read;
  const start = events[0];
  if (!start || start.type !== 'run-started' || read.bad > 0 || read.truncated) return { refuse: 'unreadable' };
  if (events.slice(1).some((e) => e.type === 'run-started' || e.type === 'run-ended')) return { refuse: 'unreadable' };
  if (start.command === 'deploy:migrate') return events.some((e) => e.type === 'step-started' && e.kind === 'apply') ? { refuse: 'databases' } : null;
  if (start.command !== 'deploy:all' && start.command !== 'deploy:env') return null;

  let from: string = SELECTABLE[0]!;
  if (start.command === 'deploy:all') {
    const ended = new Map<string, string>();
    for (const e of events) if (e.type === 'leg-ended') ended.set(e.leg, e.verdict);
    // A leg that ended other than "pass" ends the run with a record of it: without that end, the record is odd.
    if ([...ended.values()].some((v) => v !== 'pass')) return { refuse: 'unreadable' };
    if (events.some((e) => isLeg(e, 'leg-started', 'migrate')) && ended.get('migrate') !== 'pass') return { refuse: 'databases' };
    if (!events.some((e) => isLeg(e, 'leg-started', 'workers'))) return { refuse: ended.get('confirm') === 'pass' ? 'before-workers' : 'before-confirm' };
    if (ended.get('confirm') !== 'pass' || ended.has('workers')) return { refuse: 'unreadable' };
  } else {
    for (const f of start.flags) {
      if (f === '--strict' || f === '--yes') continue;
      const m = /^--from (\S+)$/u.exec(f);
      if (!m) return { refuse: 'options' };
      if (!SELECTABLE.includes(m[1]!)) return { refuse: 'unreadable' };
      from = m[1]!;
    }
  }

  // Each step: started (no end yet), or its verdict. A step skipped by the plan has only its end.
  const state = new Map<string, 'open' | 'pass' | 'fail' | 'skip'>();
  for (const e of events) {
    if (e.type === 'step-started') {
      if (state.has(e.step)) return { refuse: 'unreadable' };
      state.set(e.step, 'open');
    } else if (e.type === 'step-ended') {
      const prev = state.get(e.step);
      if (prev === undefined ? e.verdict !== 'skip' : prev !== 'open') return { refuse: 'unreadable' };
      state.set(e.step, e.verdict);
    }
  }
  // A step that failed without the run's end: it may be a strict stop (finished in a terminal), so never resumed here.
  if ([...state.values()].includes('fail')) return { refuse: 'unreadable' };
  if ([...state.values()].filter((s) => s === 'open').length > 1) return { refuse: 'unreadable' };
  const first = SELECTABLE.slice(SELECTABLE.indexOf(from)).find((s) => state.get(s) !== 'pass' && state.get(s) !== 'skip');
  if (!first) return { refuse: 'finished', tagged: events.some((e) => e.type === 'tag' && e.tag !== null) };
  return { from: first };
}

/** A time as Time Travel and Neon take it: RFC 3339 in UTC, to the second (rounded down: still before). */
const second = (at: string): string => `${new Date(Date.parse(at)).toISOString().slice(0, 19)}Z`;

const label = (d: DbEntry): string => (d.db ? `${d.title} (${d.db})` : d.title);

/**
 * What a run that stopped in the database leg changed, as its record says, and the commands to copy (the console runs
 * none of them). deploy:migrate's record has a step per database; deploy:all's has only the leg (by design), so its
 * run log (`runLog`: the lines the run printed, redacted) names the databases it started and finished. The bookmarks
 * are never in either (the log's are redacted), so the restore is by the time just before the run's database leg.
 */
export function databaseRecovery(env: string, events: readonly RecordedEvent[], o: { runLog: string | null; dbs: readonly DbEntry[] | null }): RecoveryLine[] {
  const start = events[0];
  const migrate = start?.type === 'run-started' && start.command === 'deploy:migrate';
  const at = migrate ? events.find((e) => e.type === 'step-started' && e.kind === 'apply')?.at : events.find((e) => isLeg(e, 'leg-started', 'migrate'))?.at;
  const dbs = o.dbs ?? [];
  let done: DbEntry[] = [];
  let partly: DbEntry | null = null;
  let known = o.dbs !== null;
  if (migrate) {
    for (const d of dbs) {
      const ended = events.find((e) => e.type === 'step-ended' && e.step === `apply-${d.key}`);
      const began = events.some((e) => e.type === 'step-started' && e.step === `apply-${d.key}`);
      if (ended && ended.type === 'step-ended' && ended.verdict === 'pass') done.push(d);
      else if (began) partly = d;
    }
  } else if (o.runLog !== null && /^════ \d\. the database changes /mu.test(o.runLog)) {
    const lines = o.runLog.split('\n');
    const byLabel = new Map(dbs.map((d) => [label(d), d]));
    const startedL = lines.flatMap((l) => /^── apply: (.+)$/u.exec(l)?.[1] ?? []);
    const doneL = new Set(lines.flatMap((l) => /^ {3}done: (.+)$/u.exec(l)?.[1] ?? []));
    if (startedL.some((l) => !byLabel.has(l))) known = false;
    done = startedL.filter((l) => doneL.has(l)).flatMap((l) => byLabel.get(l) ?? []);
    const open = startedL.filter((l) => !doneL.has(l));
    if (open.length > 1) known = false;
    partly = open.length === 1 ? (byLabel.get(open[0]!) ?? null) : null;
  } else known = false;

  const out: RecoveryLine[] = [];
  if (known) {
    out.push({ text: `Finished: ${done.length ? done.map(label).join(', ') : 'none'}.` });
    if (partly) out.push({ text: `May be partly changed: ${label(partly)}.` });
  } else out.push({ text: 'Which databases it changed is not in its record: see the terminal that ran it.' });
  const changed = known ? [...done, ...(partly ? [partly] : [])] : dbs;
  if (changed.length && at) {
    const t = second(at);
    out.push({ text: `To undo, after reading docs/operations.md "Restoring a D1 database (Time Travel)". The record keeps no bookmarks: use the ones the terminal printed ("<db>: bookmark …"), or the time before the change, ${t}:` });
    for (const d of changed) {
      if (!d.db || !d.dir) continue;
      out.push({ text: `${label(d)}: the bookmark of that time, then the restore`, cmd: `corepack pnpm --dir ${d.dir} exec wrangler d1 time-travel info ${d.db} --timestamp=${t}` });
      out.push({ cmd: restoreLine({ dir: d.dir, db: d.db, bookmark: '<bookmark>' }) });
    }
    if (changed.some((d) => d.key === 'ledger')) out.push({ text: `Usage ledger: restore the Neon branch to ${t} (point-in-time restore; docs/operations.md "Usage ledger").` });
  } else if (changed.length || !at) out.push({ text: 'See docs/operations.md "Restoring a D1 database (Time Travel)".' });
  out.push({ text: 'What is still waiting (reads only):', cmd: `corepack pnpm deploy:prepare ${env}` });
  return out;
}

/** What the page and the controller need to know besides the record: read once per call. */
export interface LostChecks {
  /** The record is the env's newest deploy record. */
  newest: boolean;
  /** HEAD and its tree now, and whether `git status` is empty (null: unreadable). */
  head: string | null;
  tree: string | null;
  clean: boolean | null;
  /** Another live console holds the env's lock. */
  locked: boolean;
}

/** What the buttons offer after a lost deploy (`latest.status === 'lost'`). */
export function lostActions(env: string, latest: RunView, read: { events: readonly RecordedEvent[]; bad: number; truncated: boolean }, c: LostChecks, o: { runLog: () => string | null; dbs: () => readonly DbEntry[] | null }): NextActions {
  const base = nextActions(latest);
  if (latest.status !== 'lost' || !c.newest) return base;
  const point = lostPoint(read);
  if (!point) return base;
  const say = (line: string, recovery: RecoveryLine[] = []): NextActions => ({ ...base, resume: null, lost: { line, recovery } });
  if ('refuse' in point) {
    if (point.refuse === 'databases') return say(LOST_TEXT.databases, databaseRecovery(env, read.events, { runLog: o.runLog(), dbs: o.dbs() }));
    if (point.refuse === 'finished') return say(point.tagged ? LOST_TEXT.finished : LOST_TEXT.untagged);
    return say(LOST_TEXT[point.refuse]);
  }
  if (c.locked) return say(LOST_TEXT.locked);
  const head = latest.head;
  if (!head || !/^[0-9a-f]{40}$/u.test(head)) return say(LOST_TEXT.unreadable);
  if (c.head !== head || !c.tree || c.clean !== true) return say(LOST_TEXT.moved);
  return { ...base, resume: point.from, lost: { line: LOST_TEXT.resumable, recovery: [] }, expect: { head, tree: c.tree } };
}

export interface EnvNextDeps {
  root?: string;
  git?: GitRun;
  alive?: (pid: number) => boolean;
  now?: () => number;
  /** This console's pid (its own lock is not another's). */
  pid?: number;
}

const gitOne = (git: GitRun, args: string[]): string | null => {
  const r = git(args);
  return r.status === 0 ? r.stdout.trim() : null;
};

/** Reads a lost run's run log (its printed lines, redacted), at most its last 1 MiB, never through a link. */
function readRunLog(env: string, id: string, root?: string): string | null {
  if (!RUN_ID_RE.test(id)) return null;
  try {
    return readTail(join(runsDir(env, root), id, RUN_LOG), 1024 * 1024);
  } catch {
    return null;
  }
}

/**
 * What the env's latest deploy offers (Resume, the checks, the lost run's line): `nextActions` of the record, and for
 * a lost one `lostActions` with the checks above. Git is read only for a lost run.
 */
export function envNext(env: string, deps: EnvNextDeps = {}): NextActions {
  const alive = deps.alive ?? processAlive;
  const runs = readRuns(env, { tags: [], ...(deps.root ? { root: deps.root } : {}), alive });
  const latest = runs.latest;
  if (!latest || latest.status !== 'lost') return nextActions(latest);
  const files = listRuns(env, { ...(deps.root ? { root: deps.root } : {}), limit: 100 });
  const newestDeploy = files.find((f) => /-deploy-/u.test(f.id));
  const file = files.find((f) => f.id === latest.id);
  let read: ReturnType<typeof readRunEvents>;
  try {
    if (!file) throw new Error('gone');
    read = readRunEvents(file.file);
  } catch {
    read = { events: [], bad: 1, truncated: false };
  }
  const git = deps.git ?? gitIn(repoRoot);
  const status = gitOne(git, ['status', '--porcelain=v1', '--untracked-files=normal']);
  const checks: LostChecks = {
    newest: newestDeploy?.id === latest.id,
    head: gitOne(git, ['rev-parse', '--verify', 'HEAD']),
    tree: gitOne(git, ['rev-parse', '--verify', 'HEAD^{tree}']),
    clean: status === null ? null : status === '',
    locked: lockHeld(join(secretsDir(env, deps.root), LOCK_FILE), deps.pid ?? process.pid, alive, deps.now ?? Date.now),
  };
  return lostActions(env, latest, read, checks, {
    runLog: () => readRunLog(env, latest.id, deps.root),
    dbs: () => {
      const m = consoleManifest(env);
      return 'm' in m ? databasesOf(m.m) : null;
    },
  });
}

/** The page's copy: without the commit the controller binds the resume to. */
export function publicNext(n: NextActions): NextActions {
  const { expect: _, ...rest } = n;
  return rest;
}
