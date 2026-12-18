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
import { CHECK_STEPS, type GitRun, SELECTABLE, UNSEEN_NOTE } from '@hana-id/scripts/lib/deploy-env.ts';
import { type DbEntry, databasesOf, dbLabel, restoreLine } from '@hana-id/scripts/lib/deploy-prepare.ts';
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
  | { refuse: 'databases' | 'before-confirm' | 'before-workers' | 'unreadable' | 'options' | 'checks' }
  | { refuse: 'finished'; tagged: boolean };

/** The lines the page shows for each refusal (and the one under Resume). Short, plain, shortest first. */
export const LOST_TEXT = {
  resumable: 'The last deploy stopped without finishing.',
  databases: "The last deploy stopped during the database changes, so it can't be resumed here. In your terminal:",
  'before-confirm': 'The last deploy stopped before it was confirmed. Nothing changed: deploy again.',
  'before-workers': 'The last deploy stopped before any Worker was deployed: deploy again.',
  unreadable: "The last deploy stopped without finishing, and its record can't say where. Deploy again, or finish in your terminal.",
  options: 'The last run used options this page does not run: finish it in your terminal.',
  checks: 'The last checks stopped without finishing: run them again.',
  finished: 'Every step of the last deploy had finished.',
  untagged: 'Every step of the last deploy had finished. Run the checks again to make its tag.',
  moved: 'The checkout moved since that run: deploy again.',
  locked: 'Another deploy console holds this env: wait for it.',
  newer: 'Another run came after it: deploy again.',
} as const;

/** The database steps' fixed lines (./resume.ts databaseRecovery). */
export const RECOVERY_TEXT = {
  ps: 'First make sure no wrangler from that run is still running (`ps`).',
  unknown: 'Which databases it changed is not in its record: see the terminal that ran it.',
  only: 'Restore only a database that run changed, after reading docs/operations.md "Restoring a D1 database (Time Travel)".',
  doc: 'See docs/operations.md "Restoring a D1 database (Time Travel)".',
  waiting: 'What is still waiting (reads only):',
} as const;

/** The last start of `leg`, and whether a "pass" end came after it: null when it never started. */
function lastLeg(events: readonly RecordedEvent[], leg: string): { at: string; passed: boolean; ended: boolean } | null {
  let i = -1;
  events.forEach((e, n) => {
    if (e.type === 'leg-started' && e.leg === leg) i = n;
  });
  if (i < 0) return null;
  const end = events.slice(i + 1).find((e) => e.type === 'leg-ended' && e.leg === leg);
  return { at: events[i]!.at, passed: end?.type === 'leg-ended' && end.verdict === 'pass', ended: end !== undefined };
}

/** A step that passed although its output was not read (deploy-env.ts UNSEEN_NOTE): it may not have deployed. */
const unseen = (why: string | undefined): boolean => why !== undefined && why.startsWith(UNSEEN_NOTE.slice(0, 36));

/**
 * Where a lost deploy:all or deploy:env goes on from, from its own events (`read`: as readRunEvents gave them), or
 * why not; null when the record is no deploy that changes Workers (deploy:prepare; a deploy:migrate that applied
 * nothing). A deploy:migrate that started an apply is a database stop.
 */
export function lostPoint(read: { events: readonly RecordedEvent[]; bad: number; truncated: boolean }): LostPoint | null {
  const { events } = read;
  const start = events[0];
  // A start without its pid can't be told dead from alive: never resumed.
  if (!start || start.type !== 'run-started' || start.pid === undefined || read.bad > 0 || read.truncated) return { refuse: 'unreadable' };
  if (events.slice(1).some((e) => e.type === 'run-started' || e.type === 'run-ended')) return { refuse: 'unreadable' };
  if (start.command === 'deploy:migrate') return events.some((e) => e.type === 'step-started' && e.kind === 'apply') ? { refuse: 'databases' } : null;
  if (start.command !== 'deploy:all' && start.command !== 'deploy:env') return null;

  let from: string = SELECTABLE[0]!;
  if (start.command === 'deploy:all') {
    // A leg that ended other than "pass" ends the run with a record of it: without that end, the record is odd.
    if (events.some((e) => e.type === 'leg-ended' && e.verdict !== 'pass')) return { refuse: 'unreadable' };
    // The last round's legs (an env with two confirmations runs confirm and migrate twice): its database leg not
    // ended is a database stop, whatever an earlier round did.
    const migrate = lastLeg(events, 'migrate');
    if (migrate && !migrate.passed) return { refuse: 'databases' };
    const workers = lastLeg(events, 'workers');
    const confirm = lastLeg(events, 'confirm');
    // "Nothing changed" only when no database leg ran (a second confirmation comes after the first round's).
    if (!workers) return { refuse: confirm?.passed || migrate ? 'before-workers' : 'before-confirm' };
    if (!confirm?.passed || workers.ended) return { refuse: 'unreadable' };
  } else {
    const only = start.flags.find((f) => f.startsWith('--only '));
    if (only === `--only ${CHECK_STEPS.join(',')}` && start.flags.every((f) => f === only || f === '--strict' || f === '--yes')) return { refuse: 'checks' };
    for (const f of start.flags) {
      if (f === '--strict' || f === '--yes') continue;
      const m = /^--from (\S+)$/u.exec(f);
      if (!m) return { refuse: 'options' };
      if (!SELECTABLE.includes(m[1]!)) return { refuse: 'unreadable' };
      from = m[1]!;
    }
  }

  // Each step: started (no end yet), or its verdict. A step skipped by the plan has only its end. A pass whose output
  // was not read counts as not passed.
  const state = new Map<string, 'open' | 'pass' | 'fail' | 'skip' | 'unseen'>();
  for (const e of events) {
    if (e.type === 'step-started') {
      if (state.has(e.step)) return { refuse: 'unreadable' };
      state.set(e.step, 'open');
    } else if (e.type === 'step-ended') {
      const prev = state.get(e.step);
      if (prev === undefined ? e.verdict !== 'skip' : prev !== 'open') return { refuse: 'unreadable' };
      state.set(e.step, e.verdict === 'pass' && unseen(e.why) ? 'unseen' : e.verdict);
    }
  }
  // A step that failed without the run's end: it may be a strict stop (finished in a terminal), so never resumed here.
  if ([...state.values()].includes('fail')) return { refuse: 'unreadable' };
  if ([...state.values()].filter((v) => v === 'open').length > 1) return { refuse: 'unreadable' };
  const first = SELECTABLE.slice(SELECTABLE.indexOf(from)).find((s) => state.get(s) !== 'pass' && state.get(s) !== 'skip');
  if (!first) return { refuse: 'finished', tagged: events.some((e) => e.type === 'tag' && e.tag !== null) };
  return { from: first };
}

/** A time as Time Travel and Neon take it: RFC 3339 in UTC, to the second, `backMs` earlier. */
const second = (at: string, backMs = 0): string => `${new Date(Date.parse(at) - backMs).toISOString().slice(0, 19)}Z`;
/** How far before the database leg's start a restore by time goes, when no restore point was recorded. */
export const TIME_MARGIN_MS = 5_000;
/** The placeholder for a bookmark the person reads (never `<…>`: a shell reads that as a redirect). */
export const BOOKMARK_PLACEHOLDER = 'BOOKMARK';

/**
 * What a run that stopped in the database leg changed, as its record says, and the commands to copy (the console runs
 * none of them). deploy:migrate's record has a step per database; deploy:all's has only the leg (by design), so its
 * run log (`runLog`: the lines the run printed, redacted; its last database section) names the databases it started
 * and finished. Both have the restore points deploy:migrate took (`restore-point` events: each D1's bookmark, the
 * ledger's time); a record from before them gets the time just before the database leg, less TIME_MARGIN_MS.
 */
export function databaseRecovery(env: string, events: readonly RecordedEvent[], o: { runLog: string | null; dbs: readonly DbEntry[] | null }): RecoveryLine[] {
  const start = events[0];
  const migrate = start?.type === 'run-started' && start.command === 'deploy:migrate';
  // deploy:all: the last round's database leg only.
  const leg = migrate ? null : lastLeg(events, 'migrate');
  const from = leg ? events.findIndex((e) => e.at === leg.at && e.type === 'leg-started' && e.leg === 'migrate') : 0;
  const mine = events.slice(Math.max(0, from));
  const at = migrate ? mine.find((e) => e.type === 'step-started' && e.kind === 'apply')?.at : leg?.at;
  const points = new Map<string, Extract<RecordedEvent, { type: 'restore-point' }>>();
  for (const e of mine) if (e.type === 'restore-point') points.set(e.key, e);
  const dbs = o.dbs ?? [];
  let done: DbEntry[] = [];
  let partly: DbEntry | null = null;
  let known = o.dbs !== null;
  if (migrate) {
    for (const d of dbs) {
      const ended = mine.find((e) => e.type === 'step-ended' && e.step === `apply-${d.key}`);
      const began = mine.some((e) => e.type === 'step-started' && e.step === `apply-${d.key}`);
      if (ended?.type === 'step-ended' && ended.verdict === 'pass') done.push(d);
      else if (began) partly = d;
    }
  } else {
    const header = /^════ \d\. the database changes /u;
    const all = (o.runLog ?? '').split('\n');
    const last = all.findLastIndex((l) => header.test(l));
    if (last < 0) known = false;
    else {
      const lines = all.slice(last);
      const byLabel = new Map(dbs.map((d) => [dbLabel(d), d]));
      const startedL = lines.flatMap((l) => /^── apply: (.+)$/u.exec(l)?.[1] ?? []);
      const doneL = new Set(lines.flatMap((l) => /^ {3}done: (.+)$/u.exec(l)?.[1] ?? []));
      const open = startedL.filter((l) => !doneL.has(l));
      if (startedL.some((l) => !byLabel.has(l)) || open.length > 1) known = false;
      done = startedL.filter((l) => doneL.has(l)).flatMap((l) => byLabel.get(l) ?? []);
      partly = open.length === 1 ? (byLabel.get(open[0]!) ?? null) : null;
    }
  }

  const out: RecoveryLine[] = [{ text: RECOVERY_TEXT.ps }];
  const changed = [...done, ...(partly ? [partly] : [])];
  if (!known) {
    out.push({ text: RECOVERY_TEXT.unknown }, { text: RECOVERY_TEXT.only });
    const d1 = [...points.values()].filter((p) => p.bookmark);
    if (d1.length) out.push({ text: `Its restore points: ${d1.map((p) => `${p.db} ${p.bookmark}`).join(', ')}.` });
  } else {
    out.push({ text: `Finished: ${done.length ? done.map(dbLabel).join(', ') : 'none'}.` });
    if (partly) out.push({ text: `May be partly changed: ${dbLabel(partly)}.` });
    if (changed.length) out.push({ text: `To undo, read docs/operations.md "Restoring a D1 database (Time Travel)" first. Then:` });
    for (const d of changed) {
      const p = points.get(d.key);
      if (d.key === 'ledger') {
        const t = p ? second(p.at) : at ? second(at, TIME_MARGIN_MS) : null;
        out.push({ text: t ? `Usage ledger: restore the Neon branch to ${t} (point-in-time restore; docs/operations.md "Usage ledger").` : 'Usage ledger: restore the Neon branch to the time before the run (point-in-time restore; docs/operations.md "Usage ledger").' });
      } else if (d.db && d.dir && p?.bookmark && p.db === d.db) {
        out.push({ text: `${dbLabel(d)}: its restore point`, cmd: restoreLine({ dir: d.dir, db: d.db, bookmark: p.bookmark }) });
      } else if (d.db && d.dir && at) {
        // A record from before the restore points: the bookmark of a time just before the leg (the terminal that
        // ran it printed the exact one, "<db>: bookmark …").
        const t = second(at, TIME_MARGIN_MS);
        out.push({ text: `${dbLabel(d)}: no restore point in the record. The bookmark of ${t}, then the restore (the terminal that ran it printed a closer one):`, cmd: `corepack pnpm --dir ${d.dir} exec wrangler d1 time-travel info ${d.db} --timestamp=${t}` });
        out.push({ cmd: restoreLine({ dir: d.dir, db: d.db, bookmark: BOOKMARK_PLACEHOLDER }) });
      } else out.push({ text: `${dbLabel(d)}: ${RECOVERY_TEXT.doc}` });
    }
  }
  if (o.dbs === null) out.push({ text: RECOVERY_TEXT.doc });
  out.push({ text: RECOVERY_TEXT.waiting, cmd: `corepack pnpm deploy:prepare ${env}` });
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
  if (latest.status !== 'lost') return base;
  const point = lostPoint(read);
  if (!point) return base;
  const say = (line: string, recovery: RecoveryLine[] = []): NextActions => ({ ...base, resume: null, lost: { line, recovery } });
  if ('refuse' in point) {
    if (point.refuse === 'databases') return say(LOST_TEXT.databases, databaseRecovery(env, read.events, { runLog: o.runLog(), dbs: o.dbs() }));
    if (point.refuse === 'finished') return say(point.tagged ? LOST_TEXT.finished : LOST_TEXT.untagged);
    return say(LOST_TEXT[point.refuse]);
  }
  // Resume only the env's newest deploy record (a newer run, even a read-only deploy:prepare, may have changed things).
  if (!c.newest) return say(LOST_TEXT.newer);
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
