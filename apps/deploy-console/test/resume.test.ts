// Resume after a deploy that ended without a word (./src/resume.ts): where it goes on from, from the run's own events;
// what is refused and why (the databases, before the confirmation, an odd or unreadable record, other options, a
// moved checkout, another console's lock); the database steps to copy; the real records on disk; and the controller
// running the server's own step on the run's commit.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DeployEnvDeps, GitRun } from '@hana-id/scripts/lib/deploy-env.ts';
import type { DbEntry } from '@hana-id/scripts/lib/deploy-prepare.ts';
import { type RecordedEvent, type RunEvent, createRecorder } from '@hana-id/scripts/lib/run-record.ts';
import { SELECTABLE, UNSEEN_NOTE, planSteps } from '@hana-id/scripts/lib/deploy-env.ts';
import { consoleManifest } from '../src/envs.ts';
import { describe, expect, it } from 'vitest';
import { renderDeploy, renderHistory } from '../public/render.js';
import { LOCK_FILE, type NextActions, deployController } from '../src/deploy.ts';
import { LOST_TEXT, type LostChecks, RECOVERY_TEXT, databaseRecovery, envNext, lostActions, lostPoint, publicNext } from '../src/resume.ts';
import { type RunView, history, readRuns, runView } from '../src/runs.ts';
import { tempDir } from './temp.ts';

const ENV = 'sandbox-dev';
const HEAD = 'c8ff3d79263eba24ea8dbc9bda3382f6966fff92';
const TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const T0 = Date.parse('2026-12-18T03:07:50.250Z');
const DEAD = 4_000_001;
const BM = '000026e0-0000000c-0000513b-6f2179c430d0b34503a5f651e5fbb254';

function rec(events: RunEvent[]): RecordedEvent[] {
  return events.map((e, i) => ({ ...e, at: new Date(T0 + i * 1000).toISOString(), ...(e.type === 'run-started' ? { pid: DEAD } : {}) }));
}
const read = (events: RunEvent[], o: { bad?: number; truncated?: boolean } = {}) => ({ events: rec(events), bad: o.bad ?? 0, truncated: o.truncated ?? false });
type Kind = 'prep' | 'gen' | 'preflight' | 'deploy' | 'check';
const begin = (id: string, kind: Kind): RunEvent => ({ type: 'step-started', step: id, kind, title: `t ${id}` });
const end = (id: string, kind: Kind, verdict: 'pass' | 'fail' | 'skip' = 'pass'): RunEvent => ({ type: 'step-ended', step: id, kind, verdict, ms: 1000 });
const step = (id: string, kind: Kind): RunEvent[] => [begin(id, kind), end(id, kind)];
const all = (flags: string[] = ['console']): RunEvent => ({ type: 'run-started', command: 'deploy:all', env: ENV, head: HEAD, flags });
const leg = (l: 'install' | 'prepare' | 'confirm' | 'migrate' | 'workers', v?: 'pass' | 'fail'): RunEvent => (v ? { type: 'leg-ended', leg: l, verdict: v } : { type: 'leg-started', leg: l });
const confirmed: RunEvent[] = [all(), leg('install'), leg('install', 'pass'), leg('prepare'), leg('prepare', 'pass'), leg('confirm'), { type: 'waiting', for: 'confirm' }, leg('confirm', 'pass')];
const toWorkers: RunEvent[] = [...confirmed, leg('migrate'), leg('migrate', 'pass'), leg('workers'), ...step('install', 'prep'), ...step('gen-api', 'gen'), ...step('tree-clean', 'preflight'), ...step('rollback-point', 'preflight')];
const DEPLOYS = ['files', 'api', 'pages', 'email-issuer', 'admin', 'console', 'console-auth', 'demo', 'stamps', 'watchdog'];

describe('lostPoint: where a lost deploy goes on from', () => {
  it('lost mid-Worker: from the Worker that started without an end (inclusive)', () => {
    expect(lostPoint(read([...toWorkers, ...step('files', 'deploy'), ...step('api', 'deploy'), ...step('relay-route', 'preflight'), ...step('pages', 'deploy'), ...step('email-issuer', 'deploy'), ...step('admin', 'deploy'), begin('console', 'deploy')]))).toEqual({ from: 'console' });
  });
  it('lost between steps: from the next step, never a later one', () => {
    expect(lostPoint(read([...toWorkers, ...step('files', 'deploy'), ...step('api', 'deploy')]))).toEqual({ from: 'pages' });
    // In the relay route's read (no step of its own to resume from): the pages, which run it again.
    expect(lostPoint(read([...toWorkers, ...step('files', 'deploy'), ...step('api', 'deploy'), begin('relay-route', 'preflight')]))).toEqual({ from: 'pages' });
    // In deploy:env's ready steps, or as the Workers leg began: from the first Worker.
    expect(lostPoint(read([...confirmed, leg('migrate'), leg('migrate', 'pass'), leg('workers'), begin('gen-api', 'gen')]))).toEqual({ from: 'files' });
    expect(lostPoint(read([...confirmed, leg('workers')]))).toEqual({ from: 'files' });
    // Every Worker out, in the checks: from the check not finished.
    const workers = DEPLOYS.flatMap((d) => step(d, 'deploy'));
    expect(lostPoint(read([...toWorkers, ...workers, ...step('check', 'check'), begin('check-watchdog', 'check')]))).toEqual({ from: 'check-watchdog' });
  });
  it('a step the plan skipped counts as done; one with no record does not', () => {
    const ev = [...toWorkers, ...step('files', 'deploy'), ...step('api', 'deploy'), ...step('pages', 'deploy'), end('email-issuer', 'deploy', 'skip'), ...step('admin', 'deploy'), ...step('console', 'deploy')];
    expect(lostPoint(read(ev))).toEqual({ from: 'console-auth' });
  });
  it('a lost resume (deploy:env --strict --from): from its own --from on', () => {
    const env: RunEvent = { type: 'run-started', command: 'deploy:env', env: ENV, head: HEAD, flags: ['--yes', '--from pages', '--strict'] };
    const skipped = ['files', 'api'].map((d) => end(d, 'deploy', 'skip'));
    expect(lostPoint(read([env, ...step('install', 'prep'), ...skipped]))).toEqual({ from: 'pages' });
    expect(lostPoint(read([env, ...skipped, ...step('pages', 'deploy'), begin('email-issuer', 'deploy')]))).toEqual({ from: 'email-issuer' });
    // A terminal deploy:env without --from: from the first Worker it had not finished.
    expect(lostPoint(read([{ ...env, flags: [] }, ...step('files', 'deploy')]))).toEqual({ from: 'api' });
  });
  it('refused: lost in the databases (a migration apply started, or the leg not ended)', () => {
    expect(lostPoint(read([...confirmed, leg('migrate')]))).toEqual({ refuse: 'databases' });
    const migrate: RunEvent = { type: 'run-started', command: 'deploy:migrate', env: ENV, head: HEAD, flags: ['--yes'] };
    expect(lostPoint(read([migrate, { type: 'step-started', step: 'apply-api', kind: 'apply', title: 'apply: api D1' }]))).toEqual({ refuse: 'databases' });
    // A deploy:migrate that applied nothing, a deploy:prepare: nothing to resume, nothing said.
    expect(lostPoint(read([migrate, { type: 'step-started', step: 'restore-api', kind: 'read', title: 'restore point' }]))).toBeNull();
    expect(lostPoint(read([{ ...migrate, command: 'deploy:prepare' }]))).toBeNull();
  });
  it('refused: lost before the plan was confirmed, or before the Workers', () => {
    expect(lostPoint(read([all(), leg('install'), leg('install', 'pass'), leg('prepare')]))).toEqual({ refuse: 'before-confirm' });
    expect(lostPoint(read([all(), leg('install'), leg('install', 'pass'), leg('prepare'), leg('prepare', 'pass'), leg('confirm'), { type: 'waiting', for: 'confirm' }]))).toEqual({ refuse: 'before-confirm' });
    expect(lostPoint(read([...confirmed, leg('migrate'), leg('migrate', 'pass')]))).toEqual({ refuse: 'before-workers' });
    expect(lostPoint(read(confirmed))).toEqual({ refuse: 'before-workers' });
  });
  it('refused: an unparseable or odd record', () => {
    const fine = [...toWorkers, ...step('files', 'deploy')];
    expect(lostPoint(read(fine, { bad: 1 }))).toEqual({ refuse: 'unreadable' });
    expect(lostPoint(read(fine, { truncated: true }))).toEqual({ refuse: 'unreadable' });
    expect(lostPoint({ events: [], bad: 0, truncated: false })).toEqual({ refuse: 'unreadable' });
    expect(lostPoint(read(toWorkers.slice(1)))).toEqual({ refuse: 'unreadable' });
    // A step that failed without the run's end: it may be a strict stop, finished in a terminal.
    expect(lostPoint(read([...fine, begin('api', 'deploy'), end('api', 'deploy', 'fail')]))).toEqual({ refuse: 'unreadable' });
    // Two steps open, a step started twice, an end without its start, a leg that failed, the Workers leg ended.
    expect(lostPoint(read([...fine, begin('api', 'deploy'), begin('pages', 'deploy')]))).toEqual({ refuse: 'unreadable' });
    expect(lostPoint(read([...fine, begin('files', 'deploy')]))).toEqual({ refuse: 'unreadable' });
    expect(lostPoint(read([...fine, end('api', 'deploy')]))).toEqual({ refuse: 'unreadable' });
    expect(lostPoint(read([...confirmed, leg('migrate'), leg('migrate', 'fail'), leg('workers')]))).toEqual({ refuse: 'unreadable' });
    expect(lostPoint(read([...fine, leg('workers', 'pass')]))).toEqual({ refuse: 'unreadable' });
    // Workers without a confirmed plan; a run that ended (not lost).
    expect(lostPoint(read([all(), leg('install'), leg('install', 'pass'), leg('workers')]))).toEqual({ refuse: 'unreadable' });
    expect(lostPoint(read([...fine, { type: 'run-ended', verdict: 'fail', exit: 1 }]))).toEqual({ refuse: 'unreadable' });
  });
  it('refused: options the page does not run', () => {
    const env: RunEvent = { type: 'run-started', command: 'deploy:env', env: ENV, head: HEAD, flags: ['--only check,check-watchdog'] };
    expect(lostPoint(read([env]))).toEqual({ refuse: 'options' });
    expect(lostPoint(read([{ ...env, flags: ['--from pages', '--skip-verify-check'] }]))).toEqual({ refuse: 'options' });
    expect(lostPoint(read([{ ...env, flags: ['--from install'] }]))).toEqual({ refuse: 'unreadable' });
    // The console's own "Run the checks again": run them again.
    expect(lostPoint(read([{ ...env, flags: ['--yes', '--only check,check-watchdog,check-near-reviewed', '--strict'] }]))).toEqual({ refuse: 'checks' });
  });
  it('refused: a start without its pid (dead or alive can\'t be told)', () => {
    const events = rec(midWorker).map((e) => (e.type === 'run-started' ? (({ pid: _p, ...rest }) => rest)(e) : e)) as RecordedEvent[];
    expect(lostPoint({ events, bad: 0, truncated: false })).toEqual({ refuse: 'unreadable' });
  });
  it('a Worker that passed with its output unread (UNSEEN_NOTE) counts as not passed', () => {
    const unseen: RunEvent = { type: 'step-ended', step: 'api', kind: 'deploy', verdict: 'pass', ms: 1, why: UNSEEN_NOTE };
    expect(lostPoint(read([...toWorkers, ...step('files', 'deploy'), begin('api', 'deploy'), unseen, ...step('pages', 'deploy')]))).toEqual({ from: 'api' });
  });
  it('two database rounds (two confirmations): the last round counts', () => {
    const round2: RunEvent[] = [...confirmed, leg('migrate'), leg('migrate', 'pass'), leg('confirm'), { type: 'waiting', for: 'confirm' }, leg('confirm', 'pass')];
    expect(lostPoint(read([...round2, leg('migrate')]))).toEqual({ refuse: 'databases' });
    expect(lostPoint(read([...round2, leg('migrate'), leg('migrate', 'pass'), leg('workers'), ...step('files', 'deploy')]))).toEqual({ from: 'api' });
    expect(lostPoint(read([...round2, leg('migrate'), leg('migrate', 'pass')]))).toEqual({ refuse: 'before-workers' });
    // Round 2's confirmation not given yet: before the Workers (round 1's databases are done; Deploy again re-plans).
    expect(lostPoint(read([...confirmed, leg('migrate'), leg('migrate', 'pass'), leg('confirm')]))).toEqual({ refuse: 'before-workers' });
  });
  it("the plan's order of Worker and check steps is SELECTABLE's (the resume point relies on it)", () => {
    const got = consoleManifest(ENV);
    if (!('m' in got)) throw new Error(got.why);
    expect(planSteps(got.m, { treeClean: () => true }).map((x) => x.id).filter((id) => SELECTABLE.includes(id))).toEqual([...SELECTABLE]);
    expect(planSteps(got.m, { treeClean: () => true, strict: true }).map((x) => x.id).filter((id) => SELECTABLE.includes(id))).toEqual([...SELECTABLE]);
  });
  it('every step had finished: nothing to resume (the checks make a missing tag)', () => {
    const done = [...toWorkers, ...DEPLOYS.flatMap((d) => step(d, 'deploy')), ...['check', 'check-watchdog', 'check-near-reviewed'].flatMap((c) => step(c, 'check'))];
    expect(lostPoint(read(done))).toEqual({ refuse: 'finished', tagged: false });
    expect(lostPoint(read([...done, { type: 'tag', tag: 'sandbox-dev-2026-12-18', pushed: true }]))).toEqual({ refuse: 'finished', tagged: true });
  });
});

const view = (events: RunEvent[], alive = false): RunView => runView('20261218T030750Z-deploy-all-534e77', rec(events), { now: T0 + 999_000, alive: () => alive })!;
const OK: LostChecks = { newest: true, head: HEAD, tree: TREE, clean: true, locked: false };
const DBS: DbEntry[] = [
  { key: 'ledger', title: 'usage ledger (Neon)', db: null, dir: null, pending: [] },
  { key: 'api', title: 'api D1', db: 'hana-id-sandbox-dev', dir: 'apps/api', pending: [] },
  { key: 'issuer', title: 'issuer D1', db: 'hana-id-email-issuer-sandbox-dev', dir: 'apps/email-issuer', pending: [] },
];
const io = { runLog: () => null, dbs: () => DBS };
const midWorker = [...toWorkers, ...step('files', 'deploy'), ...step('api', 'deploy'), begin('pages', 'deploy')];

describe('lostActions: the buttons after a lost deploy', () => {
  const act = (events: RunEvent[], c: Partial<LostChecks> = {}, alive = false) => lostActions(ENV, view(events, alive), read(events), { ...OK, ...c }, io);
  it('lost mid-Worker, same build: Resume from that step, bound to the run\'s commit and tree', () => {
    expect(act(midWorker)).toEqual({ resume: 'pages', checks: true, lost: { line: LOST_TEXT.resumable, recovery: [] }, expect: { head: HEAD, tree: TREE } });
    // The page never gets the commit binding.
    expect(publicNext(act(midWorker))).toEqual({ resume: 'pages', checks: true, lost: { line: LOST_TEXT.resumable, recovery: [] } });
  });
  it('the checkout moved or is dirty (or unreadable): no Resume, "deploy again"', () => {
    for (const c of [{ head: 'f'.repeat(40) }, { head: null }, { clean: false }, { clean: null }, { tree: null }] as Partial<LostChecks>[]) {
      expect(act(midWorker, c), JSON.stringify(c)).toEqual({ resume: null, checks: true, lost: { line: LOST_TEXT.moved, recovery: [] } });
    }
    // A record that names no commit.
    const noHead = midWorker.map((e) => (e.type === 'run-started' ? { ...e, head: null } : e));
    expect(act(noHead).lost?.line).toBe(LOST_TEXT.unreadable);
  });
  it('a live process: the run is running, not lost: nothing offered', () => {
    expect(act(midWorker, {}, true)).toEqual({ resume: null, checks: false });
  });
  it('not the newest deploy record: no Resume, a line; a database stop still shows its steps', () => {
    expect(act(midWorker, { newest: false })).toEqual({ resume: null, checks: true, lost: { line: LOST_TEXT.newer, recovery: [] } });
    const db = act([...confirmed, leg('migrate')], { newest: false });
    expect(db.lost?.line).toBe(LOST_TEXT.databases);
    expect(db.lost?.recovery.length).toBeGreaterThan(2);
  });
  it('another live console holds the lock: no Resume', () => {
    expect(act(midWorker, { locked: true })).toEqual({ resume: null, checks: true, lost: { line: LOST_TEXT.locked, recovery: [] } });
  });
  it('refusals carry their line; the databases also what to do in the terminal', () => {
    expect(act([...confirmed, leg('migrate')]).lost?.line).toBe(LOST_TEXT.databases);
    expect(act([...confirmed, leg('migrate')]).lost?.recovery.at(-1)).toEqual({ text: RECOVERY_TEXT.waiting, cmd: `corepack pnpm deploy:prepare ${ENV}` });
    expect(act([...confirmed.slice(0, 5)]).lost?.line).toBe(LOST_TEXT['before-confirm']);
    expect(act([...confirmed, leg('migrate'), leg('migrate', 'pass')]).lost?.line).toBe(LOST_TEXT['before-workers']);
    expect(act([...midWorker, end('pages', 'deploy', 'fail')]).lost?.line).toBe(LOST_TEXT.unreadable);
    // Refusals don't depend on the checkout: a moved one still gets the database steps.
    expect(act([...confirmed, leg('migrate')], { head: null }).lost?.line).toBe(LOST_TEXT.databases);
    for (const n of [act([...confirmed, leg('migrate')]), act(confirmed)]) expect(n.resume).toBeNull();
  });
});

describe('databaseRecovery: what a stop in the databases leaves, and the commands to copy', () => {
  const RESTORE_API = `corepack pnpm --dir apps/api exec wrangler d1 time-travel restore hana-id-sandbox-dev --bookmark=${BM}`;
  const WAITING = { text: RECOVERY_TEXT.waiting, cmd: `corepack pnpm deploy:prepare ${ENV}` };
  const SECTION = '════ 3. the database changes (deploy:migrate sandbox-dev) ════';
  const ledgerDoneApiOpen = [SECTION, '── restore point: api D1 (hana-id-sandbox-dev)', '   hana-id-sandbox-dev: bookmark [redacted]', '', '── apply: usage ledger (Neon)', '$ corepack pnpm …', '   done: usage ledger (Neon)', '', '── apply: api D1 (hana-id-sandbox-dev)', '$ corepack pnpm --dir apps/api exec wrangler d1 migrations apply hana-id-sandbox-dev --remote'].join('\n');
  it("deploy:all with its restore points: the exact restore of each D1 it changed, the ledger's own time", () => {
    const events = rec([...confirmed, leg('migrate'), { type: 'restore-point', key: 'api', db: 'hana-id-sandbox-dev', bookmark: BM }, { type: 'restore-point', key: 'ledger' }]);
    // The ledger's recorded time, 5 s earlier (as the fallback is).
    const ledgerAt = new Date(Date.parse(events.at(-1)!.at) - 5_000).toISOString().slice(0, 19) + 'Z';
    expect(databaseRecovery(ENV, events, { runLog: ledgerDoneApiOpen, dbs: DBS })).toEqual([
      { text: RECOVERY_TEXT.ps },
      { text: 'Finished: usage ledger (Neon).' },
      { text: 'May be partly changed: api D1 (hana-id-sandbox-dev).' },
      { text: 'To undo, read docs/operations.md "Restoring a D1 database (Time Travel)" first. Then:' },
      { text: `Usage ledger: restore the Neon branch to ${ledgerAt} (point-in-time restore; docs/operations.md "Usage ledger").` },
      { text: 'api D1 (hana-id-sandbox-dev): its restore point', cmd: RESTORE_API },
      WAITING,
    ]);
  });
  it('a record from before the restore points: by the time 5 s before the leg, with the BOOKMARK placeholder', () => {
    const events = rec([...confirmed, leg('migrate')]);
    const t = new Date(Date.parse(events.at(-1)!.at) - 5_000).toISOString().slice(0, 19) + 'Z';
    const r = databaseRecovery(ENV, events, { runLog: ledgerDoneApiOpen, dbs: DBS });
    expect(r).toContainEqual({ text: `api D1 (hana-id-sandbox-dev): no restore point in the record. The bookmark of ${t}, then the restore (the terminal that ran it printed a closer one):`, cmd: `corepack pnpm --dir apps/api exec wrangler d1 time-travel info hana-id-sandbox-dev --timestamp=${t}` });
    expect(r).toContainEqual({ cmd: 'corepack pnpm --dir apps/api exec wrangler d1 time-travel restore hana-id-sandbox-dev --bookmark=BOOKMARK' });
    expect(r).toContainEqual({ text: `Usage ledger: restore the Neon branch to ${t} (point-in-time restore; docs/operations.md "Usage ledger").` });
    expect(JSON.stringify(r)).not.toMatch(/<bookmark>|<[a-z]+>/u);
  });
  it('a database name that is not a D1 name gets no command, only the doc pointer', () => {
    const odd: DbEntry[] = [{ key: 'api', title: 'api D1', db: 'x; rm -rf ~', dir: 'apps/api', pending: [] }];
    const r = databaseRecovery(ENV, rec([...confirmed, leg('migrate')]), { runLog: `${SECTION}\n── apply: api D1 (x; rm -rf ~)`, dbs: odd });
    expect(r.filter((l) => l.cmd).map((l) => l.cmd)).toEqual([`corepack pnpm deploy:prepare ${ENV}`]);
    expect(r).toContainEqual({ text: `api D1 (x; rm -rf ~): ${RECOVERY_TEXT.doc}` });
  });
  it('deploy:all before any apply: nothing changed, no restore', () => {
    const r = databaseRecovery(ENV, rec([...confirmed, leg('migrate')]), { runLog: `${SECTION}\n── restore point: api D1 (hana-id-sandbox-dev)`, dbs: DBS });
    expect(r).toEqual([{ text: RECOVERY_TEXT.ps }, { text: 'Finished: none.' }, WAITING]);
  });
  it('two rounds: only the last round\'s database section and restore points count', () => {
    const events = rec([...confirmed, leg('migrate'), { type: 'restore-point', key: 'api', db: 'hana-id-sandbox-dev', bookmark: BM }, leg('migrate', 'pass'), leg('confirm'), leg('confirm', 'pass'), leg('migrate'), { type: 'restore-point', key: 'issuer', db: 'hana-id-email-issuer-sandbox-dev', bookmark: BM.replace('000026e0', '000026e1') }]);
    const log = [SECTION, '── apply: api D1 (hana-id-sandbox-dev)', '   done: api D1 (hana-id-sandbox-dev)', 'The database changes are done.', SECTION, '── apply: issuer D1 (hana-id-email-issuer-sandbox-dev)'].join('\n');
    const r = databaseRecovery(ENV, events, { runLog: log, dbs: DBS });
    expect(r.slice(1, 3)).toEqual([{ text: 'Finished: none.' }, { text: 'May be partly changed: issuer D1 (hana-id-email-issuer-sandbox-dev).' }]);
    expect(r.filter((l) => l.cmd?.includes('restore')).map((l) => l.cmd)).toEqual([`corepack pnpm --dir apps/email-issuer exec wrangler d1 time-travel restore hana-id-email-issuer-sandbox-dev --bookmark=${BM.replace('000026e0', '000026e1')}`]);
  });
  it("can't tell which databases changed: no restore commands, the doc pointer, the restore points as text", () => {
    const events = rec([...confirmed, leg('migrate'), { type: 'restore-point', key: 'api', db: 'hana-id-sandbox-dev', bookmark: BM }]);
    for (const runLog of [null, `${SECTION}\n── apply: someone else's D1`, `${SECTION}\n── apply: api D1 (hana-id-sandbox-dev)\n── apply: usage ledger (Neon)`]) {
      const r = databaseRecovery(ENV, events, { runLog, dbs: DBS });
      expect(r).toEqual([{ text: RECOVERY_TEXT.ps }, { text: RECOVERY_TEXT.unknown }, { text: RECOVERY_TEXT.only }, { text: `Its restore points: hana-id-sandbox-dev ${BM}.` }, WAITING]);
    }
    // No manifest either: the doc pointer stays.
    expect(databaseRecovery(ENV, rec([...confirmed, leg('migrate')]), { runLog: ledgerDoneApiOpen, dbs: null })).toEqual([{ text: RECOVERY_TEXT.ps }, { text: RECOVERY_TEXT.unknown }, { text: RECOVERY_TEXT.only }, { text: RECOVERY_TEXT.doc }, WAITING]);
  });
  it("deploy:migrate: its own apply steps and restore points", () => {
    const m = rec([
      { type: 'run-started', command: 'deploy:migrate', env: ENV, head: HEAD, flags: ['--yes'] },
      { type: 'restore-point', key: 'api', db: 'hana-id-sandbox-dev', bookmark: BM },
      { type: 'step-started', step: 'apply-api', kind: 'apply', title: 'apply: api D1' },
      { type: 'step-ended', step: 'apply-api', kind: 'apply', verdict: 'pass', ms: 1 },
      { type: 'step-started', step: 'apply-issuer', kind: 'apply', title: 'apply: issuer D1' },
    ]);
    const r = databaseRecovery(ENV, m, { runLog: null, dbs: DBS });
    expect(r.slice(1, 3)).toEqual([{ text: 'Finished: api D1 (hana-id-sandbox-dev).' }, { text: 'May be partly changed: issuer D1 (hana-id-email-issuer-sandbox-dev).' }]);
    expect(r).toContainEqual({ text: 'api D1 (hana-id-sandbox-dev): its restore point', cmd: RESTORE_API });
    expect(r.find((l) => l.cmd?.includes('info hana-id-email-issuer-sandbox-dev'))?.cmd).toContain('--timestamp=');
    expect(JSON.stringify(r)).not.toContain('usage ledger');
  });
});

/** A git that answers HEAD, its tree and status. */
const git = (o: { head?: string; status?: string } = {}): GitRun => (args) => {
  if (args.join(' ') === 'rev-parse --verify HEAD') return { status: 0, stdout: `${o.head ?? HEAD}\n` };
  if (args.join(' ') === 'rev-parse --verify HEAD^{tree}') return { status: 0, stdout: `${TREE}\n` };
  if (args[0] === 'status') return { status: 0, stdout: o.status ?? '' };
  return { status: 1, stdout: '' };
};

/** Writes a record as a run does, never finished (its process "died"). */
function lostRecord(root: string, events: RunEvent[], o: { command?: 'deploy:all' | 'deploy:env' | 'deploy:prepare'; pid?: number; at?: number; log?: string[]; finish?: number } = {}): string {
  let t = o.at ?? T0;
  const r = createRecorder(o.command ?? 'deploy:all', { root, now: () => (t += 1000), pid: o.pid ?? DEAD, warn: () => undefined });
  for (const e of events) r.onEvent(e);
  for (const l of o.log ?? []) r.log(l);
  if (o.finish !== undefined) r.finish(o.finish);
  return r.id()!;
}
const isDead = (pid: number) => pid !== DEAD;

describe('envNext: the real records on disk', () => {
  it('a lost deploy:all mid-Worker: Resume from it, and the page copy has no commit binding', () => {
    const root = tempDir();
    lostRecord(root, midWorker);
    const n = envNext(ENV, { root, git: git(), alive: isDead });
    expect(n).toMatchObject({ resume: 'pages', expect: { head: HEAD, tree: TREE }, lost: { line: LOST_TEXT.resumable } });
    expect(envNext(ENV, { root, git: git({ head: 'a'.repeat(40) }), alive: isDead })).toMatchObject({ resume: null, lost: { line: LOST_TEXT.moved } });
    expect(envNext(ENV, { root, git: git({ status: ' M apps/api/src/x.ts\n' }), alive: isDead })).toMatchObject({ resume: null, lost: { line: LOST_TEXT.moved } });
    // Its process alive (or its pid reused by another): running, nothing offered.
    expect(envNext(ENV, { root, git: git(), alive: () => true })).toEqual({ resume: null, checks: false });
  });
  it('a live console holding the lock: no Resume; its own lock or a dead holder\'s: Resume', () => {
    const root = tempDir();
    lostRecord(root, midWorker);
    mkdirSync(join(root, '.secrets', ENV), { recursive: true });
    writeFileSync(join(root, '.secrets', ENV, LOCK_FILE), '777 abcdefgh12\n');
    expect(envNext(ENV, { root, git: git(), alive: (p) => p === 777, pid: 1 })).toMatchObject({ resume: null, lost: { line: LOST_TEXT.locked } });
    expect(envNext(ENV, { root, git: git(), alive: (p) => p === 777, pid: 777 })).toMatchObject({ resume: 'pages' });
    expect(envNext(ENV, { root, git: git(), alive: (p) => p !== DEAD && p !== 777, pid: 1 })).toMatchObject({ resume: 'pages' });
  });
  it('not the newest deploy record (a prepare ran after it): no Resume', () => {
    const root = tempDir();
    lostRecord(root, midWorker);
    lostRecord(root, [{ type: 'run-started', command: 'deploy:prepare', env: ENV, head: HEAD, flags: [] }, { type: 'run-ended', verdict: 'pass', exit: 0 }], { command: 'deploy:prepare', at: T0 + 60_000, pid: 5, finish: 0 });
    expect(readRuns(ENV, { root, tags: [], alive: isDead }).latest?.status).toBe('lost');
    expect(envNext(ENV, { root, git: git(), alive: isDead })).toEqual({ resume: null, checks: true, lost: { line: LOST_TEXT.newer, recovery: [] } });
  });
  it('lost in the databases, then the deploy:prepare it suggests: the steps stay on the page', () => {
    const root = tempDir();
    lostRecord(root, [...confirmed, leg('migrate'), { type: 'restore-point', key: 'api', db: 'hana-id-sandbox-dev', bookmark: BM }]);
    lostRecord(root, [{ type: 'run-started', command: 'deploy:prepare', env: ENV, head: HEAD, flags: [] }, { type: 'run-ended', verdict: 'pass', exit: 0 }], { command: 'deploy:prepare', at: T0 + 60_000, pid: 5, finish: 0 });
    const n = envNext(ENV, { root, git: git(), alive: isDead });
    expect(n.lost?.line).toBe(LOST_TEXT.databases);
    expect(JSON.stringify(n.lost?.recovery)).toContain(BM);
  });
  it('an unparseable record: refused', () => {
    const root = tempDir();
    const id = lostRecord(root, midWorker);
    writeFileSync(join(root, '.secrets', ENV, 'runs', `${id}.jsonl`), '{"not an event"\n', { flag: 'a' });
    expect(envNext(ENV, { root, git: git(), alive: isDead })).toMatchObject({ resume: null, lost: { line: LOST_TEXT.unreadable } });
  });
  it('lost in the databases: the run log names what it finished, never a secret', () => {
    const root = tempDir();
    const secret = ['cf', 'Q1w2E3r4T5y6U7i8O9p0A1s2D3f4G5h6J7k8L9z0'].join('_');
    lostRecord(root, [...confirmed, leg('migrate')], { log: ['════ 3. the database changes (deploy:migrate sandbox-dev) ════', `CLOUDFLARE_API_TOKEN=${secret}`, '── apply: api D1 (hana-id-sandbox-dev)'] });
    const n = envNext(ENV, { root, git: git(), alive: isDead });
    expect(n.resume).toBeNull();
    expect(n.lost?.line).toBe(LOST_TEXT.databases);
    expect(n.lost?.recovery).toContainEqual({ text: 'May be partly changed: api D1 (hana-id-sandbox-dev).' });
    expect(JSON.stringify(n)).not.toContain(secret);
  });
});

describe('the controller: a lost run\'s resume runs the server\'s step on the run\'s commit', () => {
  it('deploy:env --strict --from <its step>, with expect; another step from the page is refused', async () => {
    const calls: { argv: readonly string[]; deps: DeployEnvDeps }[] = [];
    const next: NextActions = { resume: 'pages', checks: true, lost: { line: LOST_TEXT.resumable, recovery: [] }, expect: { head: HEAD, tree: TREE } };
    const c = deployController({
      envs: () => [ENV],
      runningElsewhere: () => false,
      next: () => next,
      lockDir: () => tempDir(),
      echo: () => undefined,
      recorder: () => ({ onEvent: () => undefined, log: () => undefined, logDir: () => '/nowhere', id: () => null, finish: () => undefined }) as never,
      deployEnv: async (argv, deps) => (calls.push({ argv, deps: deps! }), 0),
    });
    for (const from of ['files', 'console', 'check']) expect(c.start({ env: ENV, kind: 'resume', from }, c.state(ENV).token)).toEqual({ ok: false, status: 409, why: 'that step is not one to resume from now: reload the page' });
    expect(c.start({ env: ENV, kind: 'resume', from: 'pages', expect: { head: 'f'.repeat(40), tree: 'f'.repeat(40) } }, c.state(ENV).token)).toMatchObject({ ok: true });
    await c.idle();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.argv).toEqual([ENV, '--strict', '--from', 'pages']);
    expect(calls[0]!.deps.expect).toEqual({ head: HEAD, tree: TREE });
    expect(c.state(ENV).run).toMatchObject({ kind: 'resume', from: 'pages', exit: 0 });
  });
});

describe('the page', () => {
  const state = (next: object) => ({ token: 'a', run: null, busy: null, elsewhere: false, next });
  it('Resume after a lost run: the button as always, one line under it', () => {
    const html = renderDeploy(state({ resume: 'pages', checks: true, lost: { line: LOST_TEXT.resumable, recovery: [] } }));
    expect(html).toContain('data-kind="resume" data-from="pages">Resume from pages</button>');
    expect(html).toContain('<div class="sub lost"><p>The last deploy stopped without finishing.</p></div>');
  });
  it('no Resume: the refusal, and for the databases the steps with their commands to copy', () => {
    const html = renderDeploy(state({ resume: null, checks: true, lost: { line: LOST_TEXT.databases, recovery: [{ text: 'Finished: none.' }, { text: 'What is still waiting (reads only):', cmd: 'corepack pnpm deploy:prepare sandbox-dev' }] } }));
    expect(html).not.toContain('data-kind="resume"');
    expect(html).toContain(`<div class="jp-alert jp-alert-warning lost"><p>${LOST_TEXT.databases.replace("'", '&#39;')}</p><ul class="recovery"><li>Finished: none.</li><li>What is still waiting (reads only):<div class="cmd"><code>corepack pnpm deploy:prepare sandbox-dev</code>`);
    const evil = '<img src=x onerror=alert(1)>';
    const bad = renderDeploy(state({ resume: null, checks: false, lost: { line: evil, recovery: [{ text: evil, cmd: evil }] } }));
    expect(bad).not.toContain('<img');
  });
  it('History: a lost run resumed by the next run (a deploy:env --from on the same commit) says so', () => {
    const root = tempDir();
    lostRecord(root, midWorker);
    lostRecord(root, [{ type: 'run-started', command: 'deploy:env', env: ENV, head: HEAD, flags: ['--from pages', '--strict'] }, { type: 'run-ended', verdict: 'pass', exit: 0 }], { command: 'deploy:env', at: T0 + 120_000, pid: 6, finish: 0 });
    const runs = readRuns(ENV, { root, tags: [], alive: isDead });
    const lost = runs.history.find((h) => h.run?.status === 'lost')!;
    expect(lost.run?.resumedBy).toMatchObject({ status: 'pass' });
    expect(renderHistory(runs)).toContain('resumed by the run of');
    // Another commit, or a run without --from, is no resume of it.
    const lostView = view(midWorker);
    const after = (o: Partial<RunView>): RunView => ({ ...lostView, id: '20261218T031000Z-deploy-env-aaaaaa', command: 'deploy:env', status: 'pass', flags: ['--from pages'], ...o });
    const resumed = (o: Partial<RunView>) => history([lostView, after(o)], []).find((h) => h.run?.id === lostView.id)!.run?.resumedBy;
    expect(resumed({})).toMatchObject({ id: '20261218T031000Z-deploy-env-aaaaaa' });
    expect(resumed({ head: 'a'.repeat(40) })).toBeUndefined();
    expect(resumed({ flags: ['--strict'] })).toBeUndefined();
    expect(resumed({ command: 'deploy:all' })).toBeUndefined();
  });
});
