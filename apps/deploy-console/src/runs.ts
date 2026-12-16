// A run record (scripts/lib/run-record.ts) as the page shows it: its legs (deploy:all's install, plan, confirm and
// databases, then deploy:env's ready, Workers, checks and tag), each Worker, where it is now or where it stopped, the
// command it printed to go on; and the history: run records and deploy tags, newest first.
import { CHECK_STEPS, DEPLOY_STEPS, plainText } from '@hana-id/scripts/lib/deploy-env.ts';
import { type RecordedEvent, type RunCommand, type RunVerdict, listRuns, readRunEvents, readTail, redact, stepLogPath } from '@hana-id/scripts/lib/run-record.ts';
import type { DeployTag } from './git.ts';

export type PartState = 'done' | 'now' | 'todo' | 'fail' | 'skip';

export interface LegView {
  key: string;
  label: string;
  state: PartState;
  /** e.g. "6 of 10", or why it failed. */
  note?: string;
}

export interface StepView {
  id: string;
  title: string;
  kind: string;
  state: PartState;
  ms?: number;
  why?: string;
  log?: string;
}

export type RunStatus = RunVerdict | 'running' | 'lost';

export interface RunView {
  id: string;
  command: RunCommand;
  env: string;
  head: string | null;
  flags: string[];
  startedAt: string;
  endedAt: string | null;
  durationMs: number;
  status: RunStatus;
  waiting: 'confirm' | 'env-name' | null;
  legs: LegView[];
  /** The Workers, in deploy order. */
  workers: StepView[];
  /** Every step seen, in order. */
  steps: StepView[];
  current: StepView | null;
  failedAt: string | null;
  why: string | null;
  resume: string | null;
  deployed: string[];
  partly: string | null;
  rollback: string | null;
  tag: { name: string | null; pushed: boolean; why?: string } | null;
}

const LABELS: Record<string, string> = { install: 'Install', prepare: 'Plan', confirm: 'Confirm', migrate: 'Databases', ready: 'Ready', workers: 'Workers', checks: 'Checks', tag: 'Tag' };
const DEPLOY_IDS: readonly string[] = DEPLOY_STEPS;
const CHECK_IDS: readonly string[] = CHECK_STEPS;

/** Whether the process that wrote a record still runs (signal 0: no signal is sent). */
export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** The view of one run from its events. `alive`: whether its process still runs (a record without an end then is lost). */
export function runView(id: string, events: readonly RecordedEvent[], o: { now: number; alive: (pid: number) => boolean }): RunView | null {
  const start = events[0];
  if (!start || start.type !== 'run-started') return null;
  const end = [...events].reverse().find((e): e is Extract<RecordedEvent, { type: 'run-ended' }> => e.type === 'run-ended') ?? null;
  const live = !end && start.pid !== undefined && o.alive(start.pid);
  const status: RunStatus = end ? end.verdict : live ? 'running' : 'lost';
  const startedMs = Date.parse(start.at);
  const lastMs = Date.parse(events[events.length - 1]!.at);

  // Steps, in the order seen.
  const steps = new Map<string, StepView>();
  for (const e of events) {
    if (e.type === 'step-started') steps.set(e.step, { id: e.step, title: e.title, kind: e.kind, state: 'now' });
    if (e.type === 'step-ended') {
      const prev = steps.get(e.step);
      steps.set(e.step, { id: e.step, title: prev?.title ?? e.step, kind: e.kind, state: e.verdict === 'pass' ? 'done' : e.verdict === 'fail' ? 'fail' : 'skip', ms: e.ms, ...(e.why ? { why: e.why } : {}), ...(e.log ? { log: e.log } : {}) });
    }
  }
  // A step still "now" in a run that is over (ended, or its process gone) did not finish.
  if (!live) for (const s of steps.values()) if (s.state === 'now') s.state = 'fail';
  const all = [...steps.values()];
  const current = live ? (all.find((s) => s.state === 'now') ?? null) : null;

  // deploy:all's own legs.
  const legs: LegView[] = [];
  if (start.command === 'deploy:all') {
    const seen = new Map<string, PartState>();
    const notes = new Map<string, string>();
    for (const e of events) {
      if (e.type === 'leg-started') seen.set(e.leg, 'now');
      if (e.type === 'leg-ended') {
        seen.set(e.leg, e.verdict === 'pass' ? 'done' : e.verdict === 'fail' ? 'fail' : 'skip');
        if (e.why) notes.set(e.leg, e.why);
      }
    }
    const order = ['install', 'prepare', 'confirm', 'migrate'];
    const lastSeen = Math.max(...order.map((k, i) => (seen.has(k) ? i : -1)), seen.has('workers') ? order.length : -1);
    order.forEach((k, i) => {
      let state = seen.get(k) ?? (i < lastSeen ? 'skip' : 'todo');
      if (state === 'now' && !live) state = 'fail';
      // A --confirm run doesn't prepare again; the plan was read on the run that printed the code.
      if (k === 'prepare' && !seen.has(k) && start.flags.includes('--confirm')) state = 'skip';
      if (k === 'migrate' && state === 'skip') notes.set(k, 'none waiting');
      if (k === 'confirm' && end?.verdict === 'code-printed') notes.set(k, 'code printed');
      legs.push({ key: k, label: LABELS[k]!, state, ...(notes.has(k) ? { note: notes.get(k)! } : {}) });
    });
  }
  // deploy:env's legs, from its steps (inside deploy:all's workers leg).
  const workersStarted = start.command === 'deploy:env' || events.some((e) => e.type === 'leg-started' && e.leg === 'workers');
  const tagE = [...events].reverse().find((e): e is Extract<RecordedEvent, { type: 'tag' }> => e.type === 'tag') ?? null;
  const isReady = (s: StepView) => s.kind === 'prep' || s.kind === 'gen' || s.kind === 'preflight';
  const isDeploy = (s: StepView) => s.kind === 'deploy';
  const isCheck = (s: StepView) => s.kind === 'check';
  /** A group of deploy:env's steps: failed, running, done (a later group began, or all expected steps ended), or not reached. */
  const groupState = (pred: (s: StepView) => boolean, later: boolean, expected: readonly string[] | null): PartState => {
    if (!workersStarted) return end || !live ? 'skip' : 'todo';
    const ss = all.filter(pred);
    if (ss.some((s) => s.state === 'fail')) return 'fail';
    if (ss.some((s) => s.state === 'now')) return 'now';
    if (status === 'pass' || later) return ss.length || status === 'pass' ? 'done' : 'skip';
    if (expected && ss.length && expected.every((id) => ss.some((s) => s.id === id))) return 'done';
    if (live) return ss.length ? 'now' : 'todo';
    return ss.length ? 'fail' : 'skip';
  };
  const workers: StepView[] = DEPLOY_IDS.map((id) => steps.get(id) ?? { id, title: `deploy ${id}`, kind: 'deploy', state: live ? 'todo' : 'skip' });
  const deploySeen = all.some(isDeploy);
  const checkSeen = all.some(isCheck);
  legs.push({ key: 'ready', label: LABELS.ready!, state: groupState(isReady, deploySeen || checkSeen, null) });
  const out = workers.filter((w) => w.state === 'done').length;
  // The Workers this run deploys: every one but those its plan skipped (no such piece, --only, --from).
  const planned = workers.filter((w) => !(steps.has(w.id) && w.state === 'skip')).length;
  legs.push({ key: 'workers', label: LABELS.workers!, state: groupState(isDeploy, checkSeen, null), ...(deploySeen ? { note: `${out} of ${planned}` } : {}) });
  legs.push({ key: 'checks', label: LABELS.checks!, state: groupState(isCheck, tagE !== null, CHECK_IDS) });
  legs.push({ key: 'tag', label: LABELS.tag!, state: tagE ? (tagE.tag ? 'done' : 'fail') : end || !live ? 'skip' : 'todo', ...(tagE?.tag ? { note: tagE.tag } : {}) });

  const waitingE = live ? [...events].reverse().find((e) => e.type === 'waiting' || e.type === 'leg-started' || e.type === 'step-started') : undefined;
  return {
    id,
    command: start.command,
    env: start.env,
    head: start.head,
    flags: start.flags,
    startedAt: start.at,
    endedAt: end?.at ?? null,
    durationMs: Math.max(0, (end ? Date.parse(end.at) : live ? o.now : lastMs) - startedMs),
    status,
    waiting: waitingE?.type === 'waiting' ? waitingE.for : null,
    legs,
    workers,
    steps: all,
    current,
    failedAt: end?.failedAt ?? null,
    why: end?.why ?? null,
    resume: end?.resume ?? null,
    deployed: end?.deployed ?? all.filter((s) => s.kind === 'deploy' && s.state === 'done').map((s) => s.id),
    partly: end?.partly ?? null,
    rollback: end?.rollback ?? null,
    tag: tagE ? { name: tagE.tag, pushed: tagE.pushed, ...(tagE.why ? { why: tagE.why } : {}) } : null,
  };
}

export interface HistoryRow {
  at: string;
  run: Pick<RunView, 'id' | 'command' | 'status' | 'durationMs' | 'failedAt' | 'head'> | null;
  tag: DeployTag | null;
}

/** Runs and tags, newest first; a run that made a tag is one row with it. */
export function history(runs: readonly RunView[], tags: readonly DeployTag[], limit = 30): HistoryRow[] {
  const byName = new Map(tags.map((t) => [t.name, t]));
  const used = new Set<string>();
  const rows: HistoryRow[] = runs.map((r) => {
    const t = r.tag?.name ? (byName.get(r.tag.name) ?? null) : null;
    if (t) used.add(t.name);
    return { at: r.startedAt, run: { id: r.id, command: r.command, status: r.status, durationMs: r.durationMs, failedAt: r.failedAt, head: r.head }, tag: t };
  });
  for (const t of tags) if (!used.has(t.name)) rows.push({ at: t.at, run: null, tag: t });
  return rows.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, limit);
}

export interface RunsView {
  /** The newest run: in progress, or the last one. */
  latest: RunView | null;
  history: HistoryRow[];
  /** Records that could not be read. */
  unreadable: number;
}

export interface RunsDeps {
  root?: string;
  now?: () => number;
  alive?: (pid: number) => boolean;
  tags: DeployTag[];
}

/** The env's run records and tags as the page shows them. */
export function readRuns(env: string, deps: RunsDeps): RunsView {
  const now = (deps.now ?? Date.now)();
  const views: RunView[] = [];
  let unreadable = 0;
  for (const f of listRuns(env, { ...(deps.root ? { root: deps.root } : {}), limit: 40 })) {
    try {
      const v = runView(f.id, readRunEvents(f.file).events, { now, alive: deps.alive ?? processAlive });
      if (v) views.push(v);
      else unreadable++;
    } catch {
      unreadable++;
    }
  }
  return { latest: views[0] ?? null, history: history(views, deps.tags), unreadable };
}

/** The end of a step's log, as plain text, each line redacted: at most `lines` lines from the last 64 KiB. */
export function logTail(env: string, id: string, log: string, o: { root?: string; lines?: number } = {}): string[] {
  const text = plainText(readTail(stepLogPath(env, id, log, o.root), 64 * 1024));
  // redact looks at a line's first 4,000 characters only (cut at a space, marked), and runs in linear time: a 64 KiB
  // line of anything comes back in milliseconds (PR 441's follow-up, 3). The page shows 400 of them.
  return text
    .split('\n')
    .slice(-(o.lines ?? 80))
    .map((l) => redact(l).slice(0, 400));
}
