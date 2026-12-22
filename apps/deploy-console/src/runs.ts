// A run record (scripts/lib/run-record.ts) as the page shows it: its legs (deploy:all's install, plan, confirm and
// databases, then deploy:env's ready, Workers, checks and tag; deploy:prepare's and deploy:migrate's reads and database
// changes; a contract step's checks, question and send), each Worker, where it is now or where it stopped, the command
// it printed to go on; the contract upgrades, each one's steps linked by its build and the council's proposal (D1093);
// and the history: run records, upgrades and deploy tags, newest first.
import { CHECK_STEPS, DEPLOY_STEPS, plainText } from '@hana-id/scripts/lib/deploy-env.ts';
import { type RecordedEvent, type RunCommand, type RunVerdict, isContractCommand, isReleaseCommand, KEEP_RUNS, listRuns, RUN_GROUPS, readRunEvents, readTail, redact, stepLogPath } from '@hana-id/scripts/lib/run-record.ts';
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

/** The contract upgrade a contract step worked on: its upgrade events, merged (the latest value of each). */
export interface UpgradeInfo {
  codeHash: string | null;
  proposal: number | null;
  member: string | null;
  layout: number | null;
}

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
  /** A step stopped before its upload because wrangler would have asked (deploy:env --strict): finished in a terminal. */
  stop: { worker: string; reason: string } | null;
  /** A contract step's upgrade (D1093); null for the deploy commands. */
  upgrade: UpgradeInfo | null;
}

const LABELS: Record<string, string> = { install: 'Install', prepare: 'Plan', confirm: 'Confirm', migrate: 'Databases', ready: 'Ready', workers: 'Workers', checks: 'Checks', tag: 'Tag' };
const DEPLOY_IDS: readonly string[] = DEPLOY_STEPS;
const CHECK_IDS: readonly string[] = CHECK_STEPS;

/** A leg of a command that is not deploy:all or deploy:env: the steps it covers, or the question (`confirm`). */
interface LegPlan {
  key: string;
  label: string;
  of?: (s: StepView) => boolean;
  confirm?: true;
}
const id = (x: string) => (s: StepView) => s.id === x;
const prefix = (x: string) => (s: StepView) => s.id.startsWith(x);
const SIGNING_LEGS: LegPlan[] = [
  { key: 'check', label: 'Check', of: id('check') },
  { key: 'confirm', label: 'Confirm', confirm: true },
  { key: 'check-again', label: 'Check again', of: id('check-again') },
  { key: 'send', label: 'Send', of: id('send') },
];
/** The legs of deploy:prepare, deploy:migrate and the contract steps (D1093), in the order they run. */
export const LEG_PLANS: Readonly<Partial<Record<RunCommand, readonly LegPlan[]>>> = {
  'deploy:prepare': [
    { key: 'app-names', label: 'App names', of: id('app-names') },
    { key: 'waiting', label: 'Waiting changes', of: prefix('waiting-') },
    { key: 'secrets', label: 'Secrets', of: id('secrets') },
    { key: 'restore', label: 'Restore points', of: prefix('restore-') },
    { key: 'snapshot', label: 'Ledger snapshot', of: id('ledger-snapshot') },
  ],
  'deploy:migrate': [
    { key: 'waiting', label: 'Still waiting', of: prefix('waiting-') },
    { key: 'confirm', label: 'Confirm', confirm: true },
    { key: 'snapshot', label: 'Ledger snapshot', of: id('ledger-snapshot') },
    { key: 'restore', label: 'Restore points', of: prefix('restore-') },
    { key: 'apply', label: 'Apply', of: prefix('apply-') },
    { key: 'compare', label: 'Ledger check', of: id('ledger-compare') },
  ],
  'contract:prepare': [
    { key: 'build', label: 'Build', of: id('build') },
    { key: 'chain', label: 'Chain', of: id('chain') },
  ],
  'contract:propose': SIGNING_LEGS,
  'contract:approve': SIGNING_LEGS,
  'contract:execute': SIGNING_LEGS,
  'contract:verify': [
    { key: 'chain', label: 'Chain', of: id('chain') },
    { key: 'checks', label: 'Checks', of: (s) => s.kind === 'check' },
  ],
};

/** The legs of a planned command from its steps: a leg with no step is skipped once a later one ran, else to do (or skipped when the run is over). */
function plannedLegs(plan: readonly LegPlan[], steps: readonly StepView[], o: { live: boolean; waited: boolean; end: RunVerdict | null }): LegView[] {
  const active = plan.map((l) => (l.confirm ? o.waited : steps.some(l.of!)));
  const lastActive = active.lastIndexOf(true);
  return plan.map((l, i): LegView => {
    const base = { key: l.key, label: l.label };
    if (l.confirm) {
      if (!o.waited) return { ...base, state: i < lastActive || !o.live ? 'skip' : 'todo' };
      if (i < lastActive) return { ...base, state: 'done' };
      if (o.live) return { ...base, state: 'now' };
      return o.end === 'stopped' ? { ...base, state: 'fail', note: 'stopped' } : { ...base, state: 'skip' };
    }
    const ss = steps.filter(l.of!);
    if (!ss.length) return { ...base, state: i < lastActive || !o.live ? 'skip' : 'todo' };
    const done = ss.filter((s) => s.state === 'done').length;
    const note = ss.length > 1 ? `${done} of ${ss.length}` : undefined;
    const state: PartState = ss.some((s) => s.state === 'fail') ? 'fail' : ss.some((s) => s.state === 'now') ? 'now' : ss.every((s) => s.state === 'skip') ? 'skip' : 'done';
    return { ...base, state, ...(note ? { note } : {}) };
  });
}

/** A contract step's upgrade events, merged: each field's latest value. */
function upgradeOf(events: readonly RecordedEvent[]): UpgradeInfo | null {
  let u: UpgradeInfo | null = null;
  for (const e of events) {
    if (e.type !== 'upgrade') continue;
    u ??= { codeHash: null, proposal: null, member: null, layout: null };
    u.codeHash = e.codeHash;
    if (e.proposal !== undefined) u.proposal = e.proposal;
    if (e.member !== undefined) u.member = e.member;
    if (e.layout !== undefined) u.layout = e.layout;
  }
  return u;
}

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
  // A step still "now" in a run that is over (ended, or its process gone) did not finish. An apply among them (the run
  // threw or was killed during it) may have partly changed its database.
  let openApply: string | null = null;
  if (!live)
    for (const s of steps.values())
      if (s.state === 'now') {
        s.state = 'fail';
        if (s.kind === 'apply') openApply ??= s.id;
      }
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
  const plan = LEG_PLANS[start.command];
  const waited = events.some((e) => e.type === 'waiting');
  if (plan) legs.push(...plannedLegs(plan, all, { live, waited, end: end?.verdict ?? null }));
  const deployRun = start.command === 'deploy:all' || start.command === 'deploy:env';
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
  const workers: StepView[] = deployRun ? DEPLOY_IDS.map((id) => steps.get(id) ?? { id, title: `deploy ${id}`, kind: 'deploy', state: live ? 'todo' : 'skip' }) : [];
  if (deployRun) {
    const deploySeen = all.some(isDeploy);
    const checkSeen = all.some(isCheck);
    legs.push({ key: 'ready', label: LABELS.ready!, state: groupState(isReady, deploySeen || checkSeen, null) });
    const out = workers.filter((w) => w.state === 'done').length;
    // The Workers this run deploys: every one but those its plan skipped (no such piece, --only, --from).
    const planned = workers.filter((w) => !(steps.has(w.id) && w.state === 'skip')).length;
    legs.push({ key: 'workers', label: LABELS.workers!, state: groupState(isDeploy, checkSeen, null), ...(deploySeen ? { note: `${out} of ${planned}` } : {}) });
    legs.push({ key: 'checks', label: LABELS.checks!, state: groupState(isCheck, tagE !== null, CHECK_IDS) });
    legs.push({ key: 'tag', label: LABELS.tag!, state: tagE ? (tagE.tag ? 'done' : 'fail') : end || !live ? 'skip' : 'todo', ...(tagE?.tag ? { note: tagE.tag } : {}) });
  }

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
    deployed: end?.deployed ?? all.filter((s) => (s.kind === 'deploy' || s.kind === 'apply') && s.state === 'done').map((s) => s.id),
    partly: end?.partly ?? openApply,
    rollback: end?.rollback ?? null,
    tag: tagE ? { name: tagE.tag, pushed: tagE.pushed, ...(tagE.why ? { why: tagE.why } : {}) } : null,
    stop: end?.stop ?? null,
    upgrade: isContractCommand(start.command) ? (upgradeOf(events) ?? { codeHash: null, proposal: null, member: null, layout: null }) : null,
  };
}

// ---- the contract upgrades (D1093) ----

/** One contract step's run, as an upgrade lists it. */
export interface UpgradeStepView {
  id: string;
  command: RunCommand;
  status: RunStatus;
  startedAt: string;
  durationMs: number;
  member: string | null;
  why: string | null;
  waiting: RunView['waiting'];
  current: StepView | null;
  legs: LegView[];
}

/**
 * One contract upgrade: the steps run on this machine for one build, linked by the council's proposal (a step that
 * names the proposal: contract:approve's --proposal, the id contract:propose made) and, for the steps that don't
 * know it (prepare, execute, verify), by the build's code hash. The chain view (Contract) shows every vote; another
 * person's steps are on their own machine.
 */
export interface UpgradeView {
  key: string;
  codeHash: string | null;
  proposal: number | null;
  layout: number | null;
  startedAt: string;
  /** When its newest step started. */
  lastAt: string;
  /** The newest step's status, or running when one runs. */
  status: RunStatus;
  running: boolean;
  /** The running step's question in the terminal. */
  waiting: RunView['waiting'];
  /** Prepare, propose, each approval, execute, verify. */
  legs: LegView[];
  /** Oldest first. */
  steps: UpgradeStepView[];
}

const UPGRADE_LEGS = [
  ['contract:prepare', 'Prepare'],
  ['contract:propose', 'Propose'],
  ['contract:approve', 'Approve'],
  ['contract:execute', 'Execute'],
  ['contract:verify', 'Verify'],
] as const;

/** A step run's state as an upgrade's leg: passed is done; refused or stopped sent nothing, so it is still to do. */
function stepLegState(s: RunStatus): { state: PartState; note?: string } {
  if (s === 'pass') return { state: 'done' };
  if (s === 'running') return { state: 'now' };
  if (s === 'refused' || s === 'stopped') return { state: 'todo', note: s };
  return { state: 'fail', note: s === 'lost' ? 'ended without a word' : s };
}

function upgradeLegsOf(steps: readonly UpgradeStepView[], proposal: number | null): LegView[] {
  const legs: LegView[] = [];
  const lastIndex = (cmd: string) => UPGRADE_LEGS.findIndex(([c]) => c === cmd);
  const reached = Math.max(-1, ...steps.map((s) => lastIndex(s.command)));
  UPGRADE_LEGS.forEach(([cmd, label], i) => {
    const runs = steps.filter((s) => s.command === cmd);
    const notHere = (): LegView => ({ key: cmd, label, state: i < reached ? 'skip' : 'todo', ...(i < reached ? { note: 'not run here' } : {}) });
    if (cmd === 'contract:approve') {
      const passed = runs.filter((r) => r.status === 'pass');
      passed.forEach((r, n) => legs.push({ key: `${cmd}-${n + 1}`, label, state: 'done', ...(r.member ? { note: r.member } : {}) }));
      const last = runs.at(-1);
      if (last && last.status !== 'pass') {
        const st = stepLegState(last.status);
        const note = [last.member, st.note].filter(Boolean).join(', ');
        legs.push({ key: `${cmd}-${passed.length + 1}`, label, state: st.state, ...(note ? { note } : {}) });
      }
      if (!runs.length) legs.push(notHere());
      return;
    }
    const last = runs.at(-1);
    if (!last) return void legs.push(notHere());
    const st = stepLegState(last.status);
    const note = cmd === 'contract:propose' && proposal !== null && last.status === 'pass' ? `#${proposal}` : st.note;
    legs.push({ key: cmd, label, state: st.state, ...(note ? { note } : {}) });
  });
  return legs;
}

/** The contract steps' runs as upgrades, newest activity first (D1093). */
export function upgrades(runs: readonly RunView[]): UpgradeView[] {
  type Group = { key: string; codeHash: string | null; proposal: number | null; runs: RunView[] };
  const groups: Group[] = [];
  /** By proposal and build: a proposal id joins a group only with the same code hash (a new council restarts at #0). */
  const byProposal = new Map<string, Group>();
  const current = new Map<string, Group>();
  const sorted = runs.filter((r) => r.upgrade).sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt) || (a.id < b.id ? -1 : 1));
  for (const r of sorted) {
    const u = r.upgrade!;
    // A step refused before it read contract:prepare's record knows no build: it is an upgrade of its own.
    if (!u.codeHash) {
      groups.push({ key: `run:${r.id}`, codeHash: null, proposal: null, runs: [r] });
      continue;
    }
    let g: Group | undefined;
    if (u.proposal !== null) {
      const pk = `${u.proposal}:${u.codeHash}`;
      g = byProposal.get(pk);
      if (!g) {
        const c = current.get(u.codeHash);
        // The build's steps so far (prepare) are this proposal's, unless they already belong to another proposal.
        g = c && c.proposal === null ? c : { key: '', codeHash: u.codeHash, proposal: null, runs: [] };
        if (!g.runs.length) groups.push(g);
        g.proposal = u.proposal;
        g.key = `proposal:${pk}`;
        byProposal.set(pk, g);
      }
    } else {
      g = current.get(u.codeHash);
      if (!g) {
        g = { key: `build:${u.codeHash}:${r.id}`, codeHash: u.codeHash, proposal: null, runs: [] };
        groups.push(g);
      }
    }
    g.runs.push(r);
    current.set(u.codeHash, g);
  }
  return groups
    .map((g): UpgradeView => {
      const steps: UpgradeStepView[] = g.runs.map((r) => ({ id: r.id, command: r.command, status: r.status, startedAt: r.startedAt, durationMs: r.durationMs, member: r.upgrade?.member ?? null, why: r.why, waiting: r.waiting, current: r.current, legs: r.legs }));
      const newest = g.runs.at(-1)!;
      const running = g.runs.find((r) => r.status === 'running') ?? null;
      const layout = [...g.runs].reverse().find((r) => r.upgrade?.layout !== null && r.upgrade?.layout !== undefined)?.upgrade?.layout ?? null;
      return {
        key: g.key,
        codeHash: g.codeHash,
        proposal: g.proposal,
        layout,
        startedAt: g.runs[0]!.startedAt,
        lastAt: newest.startedAt,
        status: running ? 'running' : newest.status,
        running: running !== null,
        waiting: running?.waiting ?? null,
        legs: upgradeLegsOf(steps, g.proposal),
        steps,
      };
    })
    .sort((a, b) => Date.parse(b.lastAt) - Date.parse(a.lastAt));
}

export interface HistoryRow {
  at: string;
  /** `resumedBy`: the run that went on from where this one stopped (resumedBy). */
  run: (Pick<RunView, 'id' | 'command' | 'status' | 'durationMs' | 'failedAt' | 'head'> & { resumedBy?: { id: string; at: string; status: RunStatus } }) | null;
  tag: DeployTag | null;
  /** A contract upgrade's steps, as one row (at its newest step: D1093). */
  upgrade?: Pick<UpgradeView, 'key' | 'codeHash' | 'proposal' | 'status' | 'startedAt' | 'lastAt' | 'legs'> | null;
}

/**
 * The run that resumed a deploy that failed or ended without a word: the next deploy run after it is a deploy:env
 * with `--from` on the same commit (the console's Resume, or the terminal's resume command). Else null.
 */
export function resumedBy(runs: readonly RunView[], r: RunView): RunView | null {
  if (!['fail', 'lost'].includes(r.status) || (r.command !== 'deploy:all' && r.command !== 'deploy:env') || !r.head) return null;
  const next = runs.filter((x) => x.id !== r.id && Date.parse(x.startedAt) >= Date.parse(r.startedAt) && x.id > r.id).sort((a, b) => (a.id < b.id ? -1 : 1))[0];
  return next && next.command === 'deploy:env' && next.head === r.head && next.flags.some((f) => f.startsWith('--from ')) ? next : null;
}

/** Runs, upgrades and tags, newest first; a run that made a tag is one row with it, an upgrade's steps one row. */
export function history(runs: readonly RunView[], tags: readonly DeployTag[], limit = 30, ups: readonly UpgradeView[] = []): HistoryRow[] {
  const byName = new Map(tags.map((t) => [t.name, t]));
  const used = new Set<string>();
  const rows: HistoryRow[] = runs.map((r) => {
    const t = r.tag?.name ? (byName.get(r.tag.name) ?? null) : null;
    if (t) used.add(t.name);
    const by = resumedBy(runs, r);
    return { at: r.startedAt, run: { id: r.id, command: r.command, status: r.status, durationMs: r.durationMs, failedAt: r.failedAt, head: r.head, ...(by ? { resumedBy: { id: by.id, at: by.startedAt, status: by.status } } : {}) }, tag: t };
  });
  for (const t of tags) if (!used.has(t.name)) rows.push({ at: t.at, run: null, tag: t });
  for (const u of ups) rows.push({ at: u.lastAt, run: null, tag: null, upgrade: { key: u.key, codeHash: u.codeHash, proposal: u.proposal, status: u.status, startedAt: u.startedAt, lastAt: u.lastAt, legs: u.legs } });
  return rows.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, limit);
}

export interface RunsView {
  /** The newest deploy run (deploy:all, deploy:env, deploy:prepare, deploy:migrate): in progress, or the last one (latestDeploy). */
  latest: RunView | null;
  /**
   * Every deploy run still in progress (its record has no end and its process is alive), newest first: a newer run
   * that ended (a deploy:migrate or deploy:prepare in another terminal) can be `latest` while an older one still runs.
   */
  running: RunView[];
  /** The contract upgrades run on this machine, newest activity first (at most 10). */
  upgrades: UpgradeView[];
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

/** How many records readRuns reads: every kept run of every group (so a day of COOP checks hides no deploy), plus one starting per group. */
export const RUNS_READ = (KEEP_RUNS + 1) * RUN_GROUPS.length;

/** The env's run records and tags as the page shows them. */
export function readRuns(env: string, deps: RunsDeps): RunsView {
  const { views, unreadable } = readViews(env, deps);
  const deploys = views.filter((v) => !isContractCommand(v.command) && !isReleaseCommand(v.command));
  const ups = upgrades(views.filter((v) => isContractCommand(v.command)));
  // The release steps show in the history only: never a deploy's latest, its Resume or its checks.
  const checks = views.filter((v) => isReleaseCommand(v.command));
  return { latest: latestDeploy(deploys), running: deploys.filter((v) => v.status === 'running'), upgrades: ups.slice(0, 10), history: history([...deploys, ...checks], deps.tags, 30, ups), unreadable };
}

/** The env's newest deploy:all or deploy:env run (the ones that deploy and check every piece), or null. */
export function latestFullDeploy(env: string, deps: Omit<RunsDeps, 'tags'>): RunView | null {
  return readViews(env, { ...deps, tags: [] }).views.find((v) => v.command === 'deploy:all' || v.command === 'deploy:env') ?? null;
}

/** The env's kept run records, newest first, as views. */
function readViews(env: string, deps: RunsDeps): { views: RunView[]; unreadable: number } {
  const now = (deps.now ?? Date.now)();
  const views: RunView[] = [];
  let unreadable = 0;
  // The kept runs: KEEP_RUNS of each group (run-record.ts), and the one starting in each.
  for (const f of listRuns(env, { ...(deps.root ? { root: deps.root } : {}), limit: RUNS_READ })) {
    try {
      const v = runView(f.id, readRunEvents(f.file).events, { now, alive: deps.alive ?? processAlive });
      if (v) views.push(v);
      else unreadable++;
    } catch {
      unreadable++;
    }
  }
  return { views, unreadable };
}

/** The statuses whose run shows "What stopped" and how to go on. */
const STOPPED_BADLY: readonly RunStatus[] = ['fail', 'error', 'lost'];

/**
 * The deploy the page shows (newest first in `deploys`): the newest, except that a deploy:prepare that finished well
 * (it only reads) never hides a deploy that stopped badly before it: that one's "What stopped" and resume command stay
 * up. A prepare that failed itself shows: it is the newer failure.
 */
export function latestDeploy(deploys: readonly RunView[]): RunView | null {
  const first = deploys[0] ?? null;
  // A prepare that runs, or stopped badly itself, is the newer news: it shows.
  if (!first || first.command !== 'deploy:prepare' || first.status === 'running' || STOPPED_BADLY.includes(first.status)) return first;
  const changing = deploys.find((v) => v.command !== 'deploy:prepare');
  return changing && STOPPED_BADLY.includes(changing.status) ? changing : first;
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
