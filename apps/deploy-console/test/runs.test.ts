// A run record as the page shows it (D1086): legs, Workers, where it stopped, the resume command, lost runs, history.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEPLOY_STEPS } from '@hana-id/scripts/lib/deploy-env.ts';
import { type RecordedEvent, type RunCommand, type RunEvent, createRecorder, runsDir } from '@hana-id/scripts/lib/run-record.ts';
import { describe, expect, it } from 'vitest';
import type { DeployTag } from '../src/git.ts';
import { type UpgradeView, history, latestDeploy, logTail, readRuns, runView, upgrades } from '../src/runs.ts';
import { renderHistory, renderRun } from '../public/render.js';
import { tempDir } from './temp.ts';

const HEAD = 'c8ff3d79263eba24ea8dbc9bda3382f6966fff92';
const T0 = Date.parse('2026-12-16T06:00:00Z');

/** Events as written, one second apart; run-started carries pid 42. */
function rec(events: RunEvent[]): RecordedEvent[] {
  return events.map((e, i) => ({ ...e, at: new Date(T0 + i * 1000).toISOString(), ...(e.type === 'run-started' ? { pid: 42 } : {}) }));
}
const step = (id: string, kind: 'prep' | 'gen' | 'preflight' | 'deploy' | 'check', verdict: 'pass' | 'fail' | 'skip' = 'pass', why?: string): RunEvent[] =>
  verdict === 'skip' ? [{ type: 'step-ended', step: id, kind, verdict, ms: 0, why: why ?? 'skipped' }] : [{ type: 'step-started', step: id, kind, title: `t ${id}` }, { type: 'step-ended', step: id, kind, verdict, ms: 2000, log: `01-${id}.log`, ...(why ? { why } : {}) }];
const started: RunEvent = { type: 'run-started', command: 'deploy:all', env: 'sandbox-dev', head: HEAD, flags: ['--confirm'] };
const toWorkers: RunEvent[] = [
  started,
  { type: 'leg-started', leg: 'install' },
  { type: 'leg-ended', leg: 'install', verdict: 'pass' },
  { type: 'leg-started', leg: 'confirm' },
  { type: 'leg-ended', leg: 'confirm', verdict: 'pass' },
  { type: 'leg-started', leg: 'migrate' },
  { type: 'leg-ended', leg: 'migrate', verdict: 'pass' },
  { type: 'leg-started', leg: 'workers' },
  ...step('install', 'prep'),
  ...step('gen-api', 'gen'),
  ...step('rollback-point', 'preflight'),
];
const alive = () => true;
const dead = () => false;
const legsOf = (v: ReturnType<typeof runView>) => Object.fromEntries(v!.legs.map((l) => [l.key, l.state]));

describe('runView', () => {
  it('a deploy:all in the Workers: done legs, the Workers leg now with a count, the deploying Worker now', () => {
    const ev = rec([...toWorkers, ...step('files', 'deploy'), ...step('api', 'deploy'), { type: 'step-started', step: 'pages', kind: 'deploy', title: 'deploy pages' }]);
    const v = runView('id', ev, { now: T0 + 60_000, alive })!;
    expect(v.status).toBe('running');
    expect(legsOf(v)).toEqual({ install: 'done', prepare: 'skip', confirm: 'done', migrate: 'done', ready: 'done', workers: 'now', checks: 'todo', tag: 'todo' });
    expect(v.legs.find((l) => l.key === 'workers')!.note).toBe(`2 of ${DEPLOY_STEPS.length}`);
    expect(v.current).toMatchObject({ id: 'pages', state: 'now' });
    expect(v.workers.map((w) => w.state).slice(0, 4)).toEqual(['done', 'done', 'now', 'todo']);
    expect(v.durationMs).toBe(60_000);
  });

  it('waiting for the code in the terminal', () => {
    const v = runView('id', rec([{ ...started, flags: [] }, { type: 'leg-started', leg: 'install' }, { type: 'leg-ended', leg: 'install', verdict: 'pass' }, { type: 'leg-started', leg: 'prepare' }, { type: 'leg-ended', leg: 'prepare', verdict: 'pass' }, { type: 'leg-started', leg: 'confirm' }, { type: 'waiting', for: 'confirm' }]), { now: T0 + 10_000, alive })!;
    expect(v.waiting).toBe('confirm');
    expect(legsOf(v)).toMatchObject({ install: 'done', prepare: 'done', confirm: 'now', migrate: 'todo', workers: 'todo' });
  });

  it('a pass: every leg done, the tag named', () => {
    const ev = rec([...toWorkers, ...DEPLOY_STEPS.flatMap((s) => step(s, 'deploy')), ...step('check', 'check'), ...step('check-watchdog', 'check'), ...step('check-near-reviewed', 'check'), { type: 'tag', tag: 'sandbox-dev-2026-12-16b', pushed: true }, { type: 'run-ended', verdict: 'pass', exit: 0, deployed: [...DEPLOY_STEPS], partly: null, rollback: '732c8273cdac' }]);
    const v = runView('id', ev, { now: T0 + 999_000, alive: dead })!;
    expect(v.status).toBe('pass');
    expect(legsOf(v)).toEqual({ install: 'done', prepare: 'skip', confirm: 'done', migrate: 'done', ready: 'done', workers: 'done', checks: 'done', tag: 'done' });
    expect(v.legs.find((l) => l.key === 'tag')!.note).toBe('sandbox-dev-2026-12-16b');
    expect(v.current).toBeNull();
  });

  it('a failed deploy: the leg and the Worker fail; the end says what stopped, what went out and the resume command', () => {
    const ev = rec([...toWorkers, ...step('files', 'deploy'), ...step('api', 'deploy', 'fail', 'exit 1'), { type: 'run-ended', verdict: 'fail', exit: 1, failedAt: 'api', why: 'exit 1', resume: 'corepack pnpm deploy:env sandbox-dev --from api', deployed: ['files'], partly: 'api', rollback: '732c8273cdac' }]);
    const v = runView('id', ev, { now: T0 + 999_000, alive: dead })!;
    expect(v.status).toBe('fail');
    expect(legsOf(v)).toMatchObject({ ready: 'done', workers: 'fail', checks: 'skip', tag: 'skip' });
    expect(v.workers.slice(0, 3).map((w) => w.state)).toEqual(['done', 'fail', 'skip']);
    expect(v).toMatchObject({ failedAt: 'api', why: 'exit 1', resume: 'corepack pnpm deploy:env sandbox-dev --from api', deployed: ['files'], partly: 'api', rollback: '732c8273cdac' });
    expect(v.steps.find((s) => s.id === 'api')!.log).toBe('01-api.log');
  });

  it('a run whose process is gone without an end is lost; its running step failed', () => {
    const ev = rec([...toWorkers, { type: 'step-started', step: 'files', kind: 'deploy', title: 'deploy files' }]);
    const v = runView('id', ev, { now: T0 + 999_000, alive: dead })!;
    expect(v.status).toBe('lost');
    expect(v.steps.find((s) => s.id === 'files')!.state).toBe('fail');
    expect(legsOf(v).workers).toBe('fail');
    // Its time is up to its last event, not until now.
    expect(v.durationMs).toBe((ev.length - 1) * 1000);
  });

  it('code printed: the confirm leg is skipped with a note; refused: nothing past it', () => {
    const printed = runView('id', rec([{ ...started, flags: [] }, { type: 'leg-started', leg: 'install' }, { type: 'leg-ended', leg: 'install', verdict: 'pass' }, { type: 'leg-started', leg: 'prepare' }, { type: 'leg-ended', leg: 'prepare', verdict: 'pass' }, { type: 'leg-started', leg: 'confirm' }, { type: 'leg-ended', leg: 'confirm', verdict: 'skip' }, { type: 'run-ended', verdict: 'code-printed', exit: 3 }]), { now: T0, alive: dead })!;
    expect(printed.status).toBe('code-printed');
    expect(printed.legs.find((l) => l.key === 'confirm')).toEqual({ key: 'confirm', label: 'Confirm', state: 'skip', note: 'code printed' });
    expect(legsOf(printed)).toMatchObject({ migrate: 'todo', workers: 'skip' });
    const refused = runView('id', rec([started, { type: 'run-ended', verdict: 'refused', exit: 1, why: 'the tree has uncommitted changes' }]), { now: T0, alive: dead })!;
    expect(refused.status).toBe('refused');
    expect(refused.why).toBe('the tree has uncommitted changes');
  });

  it('a deploy:env alone: its four legs only', () => {
    const ev = rec([{ type: 'run-started', command: 'deploy:env', env: 'sandbox-dev', head: HEAD, flags: ['--from pages'] }, ...step('install', 'prep'), ...step('files', 'deploy', 'skip', 'before --from pages'), ...step('api', 'deploy', 'skip', 'before --from pages'), ...step('pages', 'deploy')]);
    const v = runView('id', ev, { now: T0 + 5000, alive })!;
    expect(v.legs.map((l) => l.key)).toEqual(['ready', 'workers', 'checks', 'tag']);
    expect(v.legs.find((l) => l.key === 'workers')!.note).toBe(`1 of ${DEPLOY_STEPS.length - 2}`);
  });

  it('is null for a record that does not start with run-started', () => {
    expect(runView('id', rec([{ type: 'leg-started', leg: 'install' }]), { now: T0, alive })).toBeNull();
    expect(runView('id', [], { now: T0, alive })).toBeNull();
  });
});

const tag = (name: string, at: string, prs = 3): DeployTag => ({ name, commit: HEAD, at, subject: `x: ${prs} pull requests merged`, prs, decisions: [] });

describe('history', () => {
  it('runs and tags newest first; a run that made a tag is one row with it', () => {
    const a = runView('a', rec([...toWorkers, { type: 'tag', tag: 'sandbox-dev-2026-12-16', pushed: true }, { type: 'run-ended', verdict: 'pass', exit: 0 }]), { now: T0, alive: dead })!;
    const rows = history([a], [tag('sandbox-dev-2026-12-16', '2026-12-16T06:05:00Z'), tag('sandbox-dev-2026-12-15', '2026-12-15T06:00:00Z'), tag('sandbox-dev-2026-12-17', '2026-12-17T06:00:00Z')]);
    expect(rows.map((r) => [r.run?.id ?? null, r.tag?.name ?? null])).toEqual([
      [null, 'sandbox-dev-2026-12-17'],
      ['a', 'sandbox-dev-2026-12-16'],
      [null, 'sandbox-dev-2026-12-15'],
    ]);
  });
});

describe('readRuns and logTail: from the run records on disk', () => {
  it('reads what the CLI recorder wrote; the newest is latest; nothing else in .secrets/<env> is read', () => {
    const root = tempDir();
    // Other files of the env's .secrets: never read by these functions.
    mkdirSync(join(root, '.secrets', 'sandbox-dev'), { recursive: true, mode: 0o700 });
    // A made-up password, built here so no fake is written in this file (.gitleaks.toml).
    const pw = ['npg', 'SECRETvalue1'].join('_');
    writeFileSync(join(root, '.secrets', 'sandbox-dev', 'neon.json'), JSON.stringify({ url: `postgresql://u:${pw}@h/x` }), { mode: 0o600 });
    let t = T0;
    const r1 = createRecorder('deploy:env', { root, now: () => (t += 1000), pid: 1, random: () => 'aaaaaa' });
    r1.onEvent({ type: 'run-started', command: 'deploy:env', env: 'sandbox-dev', head: HEAD, flags: [] });
    r1.onEvent({ type: 'run-ended', verdict: 'refused', exit: 1, why: 'dirty' });
    t += 60_000;
    const r2 = createRecorder('deploy:all', { root, now: () => (t += 1000), pid: 2, random: () => 'bbbbbb' });
    r2.onEvent(started);
    r2.onEvent({ type: 'leg-started', leg: 'install' });
    writeFileSync(join(r2.logDir(), '01-install.log'), `\u001b[32mok\u001b[0m\nusing ed25519:${'5'.repeat(60)}\r\n`, { mode: 0o600 });
    const v = readRuns('sandbox-dev', { root, tags: [], alive: (pid) => pid === 2, now: () => t });
    expect(v.latest?.id).toBe(r2.id());
    expect(v.latest?.status).toBe('running');
    expect(v.history.map((h) => h.run?.status)).toEqual(['running', 'refused']);
    expect(JSON.stringify(v)).not.toContain(pw);
    // The log's end: plain text (colours and carriage returns out), keys redacted.
    expect(logTail('sandbox-dev', r2.id()!, '01-install.log', { root })).toEqual(['ok', 'using ed25519:[redacted]', '']);
    expect(() => logTail('sandbox-dev', r2.id()!, '../../neon.json', { root })).toThrow();
    expect(() => logTail('sandbox-dev', '../sandbox-dev', 'neon.json', { root })).toThrow();
  });

  it('the log\'s end starts at a line: a line cut by the 64 KiB window is dropped (PR 441\'s review, M2)', () => {
    const root = tempDir();
    const id = '20261216T060000Z-deploy-env-aaaaaa';
    const dir = join(runsDir('sandbox-dev', root), id);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    // A line whose start falls before the window: its tail alone (a short password) would not look like a secret.
    const cut = `password=${'p'.repeat(60)}TAILx9`;
    const end = 'last line\n';
    const window = 64 * 1024;
    // The rest after the cut line is 20 bytes short of the window, so the window starts inside the cut line.
    const restBody = 'x'.repeat(window - 20 - 1 - end.length);
    writeFileSync(join(dir, '01-install.log'), `${cut}\n${restBody}\n${end}`, { mode: 0o600 });
    const lines = logTail('sandbox-dev', id, '01-install.log', { root, lines: 5000 });
    expect(lines.join('\n')).not.toContain('TAILx9');
    expect(lines.at(-2)).toBe('last line');
  });

  it('a 64 KiB adversarial line comes back in under 100 ms (PR 441\'s follow-up, 3)', { retry: 0 }, () => {
    const root = tempDir();
    const id = '20261216T060000Z-deploy-env-bbbbbb';
    const dir = join(runsDir('sandbox-dev', root), id);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, '02-api.log'), `${'ab-'.repeat(21_800)}\n`, { mode: 0o600 });
    const t0 = performance.now();
    const lines = logTail('sandbox-dev', id, '02-api.log', { root });
    expect(performance.now() - t0).toBeLessThan(100);
    expect(lines.every((l) => l.length <= 400)).toBe(true);
  });

  it('an env without records: nothing, no error', () => {
    expect(readRuns('sandbox-dev', { root: tempDir(), tags: [] })).toEqual({ latest: null, running: [], upgrades: [], history: [], unreadable: 0 });
  });

  it('a record that is not one is counted, not shown', () => {
    const root = tempDir();
    const dir = runsDir('sandbox-dev', root);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '20261216T060000Z-deploy-all-cccccc.jsonl'), 'garbage\n');
    expect(readRuns('sandbox-dev', { root, tags: [] })).toMatchObject({ latest: null, unreadable: 1 });
  });
});

// ---- deploy:prepare, deploy:migrate and the contract upgrade (D1093) ----

const CODE = 'HFWuVq9Jb27GXgW22ZAFgtTHRNeWjkyreBv3VcsxapE';
const OTHER_CODE = '2Vv9ihzaKq1fWbP3isJgTtZJy8cJjUEg2PkVc7rUCKB3';
const A = 'hana-council-a.testnet';
const B = 'hana-council-b.testnet';
const C = 'hana-council-c.testnet';
const s = (id: string, kind: 'read' | 'apply' | 'check' | 'build' | 'send', verdict: 'pass' | 'fail' = 'pass', why?: string): RunEvent[] => [{ type: 'step-started', step: id, kind, title: id }, { type: 'step-ended', step: id, kind, verdict, ms: 1000, ...(why ? { why } : {}) }];
const migrateStart: RunEvent = { type: 'run-started', command: 'deploy:migrate', env: 'sandbox-dev', head: HEAD, flags: [] };

describe('runView: deploy:migrate and deploy:prepare', () => {
  const reads = ['waiting-ledger', 'waiting-api'].flatMap((x) => s(x, 'read'));
  it('a migrate waiting for the env name: the reads done, the question now, the rest to do; no Workers', () => {
    const v = runView('id', rec([migrateStart, ...reads, { type: 'waiting', for: 'env-name' }]), { now: T0 + 9000, alive })!;
    expect(v.status).toBe('running');
    expect(v.waiting).toBe('env-name');
    expect(legsOf(v)).toEqual({ waiting: 'done', confirm: 'now', snapshot: 'todo', restore: 'todo', apply: 'todo', compare: 'todo' });
    expect(v.legs.find((l) => l.key === 'waiting')!.note).toBe('2 of 2');
    expect(v.workers).toEqual([]);
    expect(v.upgrade).toBeNull();
  });

  it('a migrate that stopped part-way: the apply leg fails, what changed and what may be partly changed', () => {
    const ev = rec([migrateStart, ...reads, { type: 'waiting', for: 'env-name' }, ...s('ledger-snapshot', 'read'), ...s('restore-api', 'read'), ...s('apply-ledger', 'apply'), ...s('apply-api', 'apply', 'fail', 'wrangler d1 migrations apply failed (exit 1)'), { type: 'run-ended', verdict: 'fail', exit: 1, failedAt: 'apply-api', why: 'wrangler d1 migrations apply failed (exit 1)', deployed: ['apply-ledger'], partly: 'apply-api' }]);
    const v = runView('id', ev, { now: T0, alive: dead })!;
    expect(v.status).toBe('fail');
    expect(legsOf(v)).toEqual({ waiting: 'done', confirm: 'done', snapshot: 'done', restore: 'done', apply: 'fail', compare: 'skip' });
    expect(v.legs.find((l) => l.key === 'apply')!.note).toBe('1 of 2');
    expect(v).toMatchObject({ failedAt: 'apply-api', deployed: ['apply-ledger'], partly: 'apply-api' });
  });

  it('a migrate that threw or was killed during an apply: that database is maybe partly changed, never "no database changed"', () => {
    const upTo = [migrateStart, ...reads, ...s('ledger-snapshot', 'read'), ...s('restore-api', 'read'), ...s('apply-ledger', 'apply'), { type: 'step-started', step: 'apply-api', kind: 'apply', title: 'apply: api' } as RunEvent];
    // Killed (no end): the open apply is the one maybe partly changed.
    const lost = runView('id', rec(upTo), { now: T0, alive: dead })!;
    expect(lost).toMatchObject({ status: 'lost', deployed: ['apply-ledger'], partly: 'apply-api' });
    // An error end from an older record without partly: the same.
    const errored = runView('id', rec([...upTo, { type: 'run-ended', verdict: 'error', exit: 1, why: 'spawn wrangler ENOENT' }]), { now: T0, alive: dead })!;
    expect(errored).toMatchObject({ status: 'error', partly: 'apply-api' });
    // The end's own word wins: partly null when the apply command never started.
    const before = runView('id', rec([...upTo, { type: 'step-ended', step: 'apply-api', kind: 'apply', verdict: 'fail', ms: 5, why: 'x' }, { type: 'run-ended', verdict: 'error', exit: 1, why: 'x', failedAt: 'apply-api', deployed: ['apply-ledger'], partly: null }]), { now: T0, alive: dead })!;
    expect(before.partly).toBeNull();
    const html = renderRun(JSON.parse(JSON.stringify({ latest: lost, upgrades: [], history: [], unreadable: 0 })));
    expect(html).toContain('api maybe partly');
    const killedFirst = runView('id', rec([migrateStart, ...reads, ...s('ledger-snapshot', 'read'), { type: 'step-started', step: 'apply-ledger', kind: 'apply', title: 'apply: ledger' } as RunEvent]), { now: T0, alive: dead })!;
    expect(renderRun(JSON.parse(JSON.stringify({ latest: killedFirst, upgrades: [], history: [], unreadable: 0 })))).toContain('No database; ledger maybe partly');
  });

  it('a migrate with --yes and only a D1 without the ledger snapshot: the skipped legs say so', () => {
    const ev = rec([{ ...migrateStart, flags: ['--yes'] }, ...s('waiting-issuer', 'read'), ...s('restore-issuer', 'read'), ...s('apply-issuer', 'apply'), { type: 'run-ended', verdict: 'pass', exit: 0, deployed: ['apply-issuer'], partly: null }]);
    expect(legsOf(runView('id', ev, { now: T0, alive: dead }))).toEqual({ waiting: 'done', confirm: 'skip', snapshot: 'skip', restore: 'done', apply: 'done', compare: 'skip' });
  });

  it('a migrate stopped at the question: the confirm leg failed', () => {
    const v = runView('id', rec([migrateStart, ...reads, { type: 'waiting', for: 'env-name' }, { type: 'run-ended', verdict: 'stopped', exit: 1, why: 'the answer was not the env name' }]), { now: T0, alive: dead })!;
    expect(v.legs.find((l) => l.key === 'confirm')).toEqual({ key: 'confirm', label: 'Confirm', state: 'fail', note: 'stopped' });
  });

  it('a prepare: its reads as legs, the end', () => {
    const ev = rec([{ ...migrateStart, command: 'deploy:prepare' }, ...s('app-names', 'read'), ...['ledger', 'api', 'issuer'].flatMap((k) => s(`waiting-${k}`, 'read')), ...s('secrets', 'read'), { type: 'run-ended', verdict: 'pass', exit: 0 }]);
    const v = runView('id', ev, { now: T0, alive: dead })!;
    expect(legsOf(v)).toEqual({ 'app-names': 'done', waiting: 'done', secrets: 'done', restore: 'skip', snapshot: 'skip' });
  });
});

/** A contract step's run: its record's events, at `minute` past T0. */
function contractRun(id: string, command: 'contract:prepare' | 'contract:propose' | 'contract:approve' | 'contract:execute' | 'contract:verify', minute: number, o: { code?: string | null; proposal?: number; member?: string; verdict?: 'pass' | 'fail' | 'refused' | 'stopped'; running?: boolean; waiting?: boolean } = {}) {
  const code = o.code === undefined ? CODE : o.code;
  const steps = command === 'contract:prepare' ? [...s('build', 'build'), ...s('chain', 'read')] : command === 'contract:verify' ? [...s('chain', 'read'), ...s('code', 'check')] : [...s('check', 'read'), { type: 'waiting', for: 'env-name' } as RunEvent, ...(o.waiting ? [] : [...s('check-again', 'read'), ...s('send', 'send', o.verdict === 'fail' ? 'fail' : 'pass')])];
  const events: RunEvent[] = [
    { type: 'run-started', command, env: 'sandbox-dev', head: null, flags: [] },
    ...(code ? [{ type: 'upgrade', codeHash: code, layout: 6, ...(o.proposal !== undefined ? { proposal: o.proposal } : {}), ...(o.member ? { member: o.member } : {}) } as RunEvent] : []),
    ...(o.verdict === 'refused' ? [] : steps),
    ...(o.running ? [] : [{ type: 'run-ended', verdict: o.verdict ?? 'pass', exit: (o.verdict ?? 'pass') === 'pass' ? 0 : 1, ...(o.verdict && o.verdict !== 'pass' ? { why: `it ${o.verdict}` } : {}) } as RunEvent]),
  ];
  const at = T0 + minute * 60_000;
  const recorded = events.map((e, i) => ({ ...e, at: new Date(at + i * 1000).toISOString(), ...(e.type === 'run-started' ? { pid: o.running ? 77 : 42 } : {}) })) as RecordedEvent[];
  return runView(id, recorded, { now: at + 60_000, alive: (pid) => pid === 77 })!;
}
const legsOfUpgrade = (u: UpgradeView) => u.legs.map((l) => `${l.label}:${l.state}${l.note ? `(${l.note})` : ''}`);

describe('runView: a contract step', () => {
  it('a signing step: check, confirm, check again, send; its upgrade from its events', () => {
    const v = contractRun('a1', 'contract:approve', 0, { proposal: 4, member: A });
    expect(legsOf(v)).toEqual({ check: 'done', confirm: 'done', 'check-again': 'done', send: 'done' });
    expect(v.upgrade).toEqual({ codeHash: CODE, proposal: 4, member: A, layout: 6 });
  });
  it('waiting at its question, live', () => {
    const v = contractRun('a1', 'contract:approve', 0, { proposal: 4, member: A, running: true, waiting: true });
    expect(v.status).toBe('running');
    expect(v.waiting).toBe('env-name');
    expect(legsOf(v)).toEqual({ check: 'done', confirm: 'now', 'check-again': 'todo', send: 'todo' });
  });
  it('refused before the record was read: no build known', () => {
    const v = contractRun('p1', 'contract:propose', 0, { code: null, verdict: 'refused' });
    expect(v.upgrade).toEqual({ codeHash: null, proposal: null, member: null, layout: null });
    expect(legsOf(v)).toEqual({ check: 'skip', confirm: 'skip', 'check-again': 'skip', send: 'skip' });
  });
});

describe('upgrades: one upgrade\'s steps together, linked by the proposal and the build (D1093)', () => {
  it('prepare, propose, two approvals, execute, verify: one upgrade, every leg done, by whom', () => {
    const ups = upgrades([
      contractRun('v', 'contract:verify', 26 * 60),
      contractRun('p', 'contract:prepare', 0),
      contractRun('pr', 'contract:propose', 5, { proposal: 7, member: A }),
      contractRun('a1', 'contract:approve', 6, { proposal: 7, member: A }),
      contractRun('a2', 'contract:approve', 24 * 60, { proposal: 7, member: B }),
      contractRun('e', 'contract:execute', 25 * 60),
    ]);
    expect(ups).toHaveLength(1);
    expect(ups[0]).toMatchObject({ key: `proposal:7:${CODE}`, codeHash: CODE, proposal: 7, layout: 6, status: 'pass', running: false, startedAt: new Date(T0).toISOString() });
    expect(ups[0]!.steps.map((x) => x.id)).toEqual(['p', 'pr', 'a1', 'a2', 'e', 'v']);
    expect(legsOfUpgrade(ups[0]!)).toEqual(['Prepare:done', 'Propose:done(#7)', `Approve:done(${A})`, `Approve:done(${B})`, 'Execute:done', 'Verify:done']);
  });

  it('another person\'s steps on their machine: an approval here alone links by its proposal; the steps not run here are skipped', () => {
    const ups = upgrades([contractRun('a2', 'contract:approve', 0, { proposal: 7, member: B })]);
    expect(legsOfUpgrade(ups[0]!)).toEqual(['Prepare:skip(not run here)', 'Propose:skip(not run here)', `Approve:done(${B})`, 'Execute:todo', 'Verify:todo']);
  });

  it('two proposals of the same build are two upgrades; the second\'s prepare is not the first\'s', () => {
    const ups = upgrades([
      contractRun('p', 'contract:prepare', 0),
      contractRun('pr1', 'contract:propose', 1, { proposal: 7, member: A }),
      contractRun('pr2', 'contract:propose', 8 * 24 * 60, { proposal: 9, member: A }),
      contractRun('a', 'contract:approve', 8 * 24 * 60 + 1, { proposal: 9, member: B }),
    ]);
    expect(ups.map((u) => [u.key, u.steps.map((x) => x.id)])).toEqual([
      [`proposal:9:${CODE}`, ['pr2', 'a']],
      [`proposal:7:${CODE}`, ['p', 'pr1']],
    ]);
  });

  it('the review\'s case: a mistyped --proposal (refused: it names no proposal) never takes execute and verify away from #7', () => {
    const ups = upgrades([
      contractRun('p', 'contract:prepare', 0),
      contractRun('pr', 'contract:propose', 1, { proposal: 7, member: A }),
      contractRun('a1', 'contract:approve', 2, { proposal: 7, member: A }),
      // contract:approve names the proposal only once the chain shows it is this build's: a typo's run names none.
      contractRun('typo', 'contract:approve', 3, { member: B, verdict: 'refused' }),
      contractRun('a2', 'contract:approve', 4, { proposal: 7, member: B }),
      contractRun('e', 'contract:execute', 30),
      contractRun('v', 'contract:verify', 31),
    ]);
    expect(ups).toHaveLength(1);
    expect(ups[0]).toMatchObject({ proposal: 7, status: 'pass' });
    expect(ups[0]!.steps.map((x) => x.id)).toEqual(['p', 'pr', 'a1', 'typo', 'a2', 'e', 'v']);
    expect(legsOfUpgrade(ups[0]!)).toEqual(['Prepare:done', 'Propose:done(#7)', `Approve:done(${A})`, `Approve:done(${B})`, 'Execute:done', 'Verify:done']);
  });

  it('a proposal id used again for another build (a new council starts at #0) is another upgrade, with its own build and approvals', () => {
    const ups = upgrades([
      contractRun('pA', 'contract:prepare', 0),
      contractRun('prA', 'contract:propose', 1, { proposal: 3, member: A }),
      contractRun('aA', 'contract:approve', 2, { proposal: 3, member: A }),
      contractRun('pB', 'contract:prepare', 60, { code: OTHER_CODE }),
      contractRun('prB', 'contract:propose', 61, { code: OTHER_CODE, proposal: 3, member: B }),
      contractRun('aB', 'contract:approve', 62, { code: OTHER_CODE, proposal: 3, member: C }),
    ]);
    expect(ups.map((u) => [u.key, u.codeHash, u.proposal, u.steps.map((x) => x.id)])).toEqual([
      [`proposal:3:${OTHER_CODE}`, OTHER_CODE, 3, ['pB', 'prB', 'aB']],
      [`proposal:3:${CODE}`, CODE, 3, ['pA', 'prA', 'aA']],
    ]);
    expect(legsOfUpgrade(ups[0]!)).toEqual(['Prepare:done', 'Propose:done(#3)', `Approve:done(${C})`, 'Execute:todo', 'Verify:todo']);
  });

  it('another build is another upgrade; a step refused before it read the record is one of its own', () => {
    const ups = upgrades([contractRun('p', 'contract:prepare', 0), contractRun('q', 'contract:prepare', 10, { code: OTHER_CODE }), contractRun('x', 'contract:propose', 20, { code: null, verdict: 'refused' })]);
    expect(ups.map((u) => [u.codeHash, u.steps.map((x) => x.id)])).toEqual([
      [null, ['x']],
      [OTHER_CODE, ['q']],
      [CODE, ['p']],
    ]);
    expect(ups[0]!.status).toBe('refused');
  });

  it('a refused or failed approval stays to do (nothing was sent) or failed; a running step makes the upgrade running', () => {
    const ups = upgrades([
      contractRun('p', 'contract:prepare', 0),
      contractRun('pr', 'contract:propose', 1, { proposal: 3, member: A }),
      contractRun('a1', 'contract:approve', 2, { proposal: 3, member: A }),
      contractRun('a2', 'contract:approve', 3, { proposal: 3, member: A, verdict: 'refused' }),
    ]);
    expect(legsOfUpgrade(ups[0]!)).toEqual(['Prepare:done', 'Propose:done(#3)', `Approve:done(${A})`, `Approve:todo(${A}, refused)`, 'Execute:todo', 'Verify:todo']);
    const live = upgrades([contractRun('p', 'contract:prepare', 0), contractRun('pr', 'contract:propose', 1, { proposal: 3, member: A, running: true, waiting: true })]);
    expect(live[0]).toMatchObject({ running: true, status: 'running', waiting: 'env-name' });
    expect(legsOfUpgrade(live[0]!)[1]).toBe('Propose:now');
  });
});

describe('latestDeploy: a read-only prepare never hides a deploy that stopped (the review, 5)', () => {
  const run = (id: string, command: RunCommand, end: RunEvent | null, o: { live?: boolean } = {}) =>
    runView(id, rec([{ type: 'run-started', command, env: 'sandbox-dev', head: HEAD, flags: [] }, ...(end ? [end] : [])]), { now: T0, alive: () => o.live === true })!;
  const failed = run('all', 'deploy:all', { type: 'run-ended', verdict: 'fail', exit: 1, failedAt: 'deploy-api', why: 'x', resume: 'corepack pnpm deploy:env sandbox-dev --from api' });
  const prepared = run('prep', 'deploy:prepare', { type: 'run-ended', verdict: 'pass', exit: 0 });
  it('after a failed deploy:all, a finished prepare leaves its "What stopped" and resume command up', () => {
    expect(latestDeploy([prepared, failed])?.id).toBe('all');
    expect(latestDeploy([prepared, run('p0', 'deploy:prepare', { type: 'run-ended', verdict: 'refused', exit: 1 }), failed])?.id).toBe('all');
    // Killed or thrown: the same.
    expect(latestDeploy([prepared, run('l', 'deploy:migrate', null)])?.id).toBe('l');
    expect(latestDeploy([prepared, run('e', 'deploy:env', { type: 'run-ended', verdict: 'error', exit: 1 })])?.id).toBe('e');
    const page = renderRun(JSON.parse(JSON.stringify({ latest: latestDeploy([prepared, failed]), upgrades: [], history: [], unreadable: 0 })));
    expect(page).toContain('What stopped');
    expect(page).toContain('deploy:env sandbox-dev --from api');
  });
  it('a running prepare shows; after a deploy that passed, or was refused or stopped, the prepare is the latest; the newest otherwise', () => {
    expect(latestDeploy([run('live', 'deploy:prepare', null, { live: true }), failed])?.id).toBe('live');
    expect(latestDeploy([prepared, run('ok', 'deploy:all', { type: 'run-ended', verdict: 'pass', exit: 0 })])?.id).toBe('prep');
    expect(latestDeploy([prepared, run('no', 'deploy:migrate', { type: 'run-ended', verdict: 'stopped', exit: 1 })])?.id).toBe('prep');
    expect(latestDeploy([prepared])?.id).toBe('prep');
    expect(latestDeploy([run('m', 'deploy:migrate', { type: 'run-ended', verdict: 'pass', exit: 0 }), failed])?.id).toBe('m');
    expect(latestDeploy([])).toBeNull();
  });
  it('a prepare that failed itself (failed, errored, ended without a word) shows: the newer failure, never hidden', () => {
    for (const end of [{ type: 'run-ended', verdict: 'fail', exit: 1, failedAt: 'secrets', why: 'secret list failed' } as RunEvent, { type: 'run-ended', verdict: 'error', exit: 1 } as RunEvent, null]) {
      const bad = run('bad', 'deploy:prepare', end);
      expect(latestDeploy([bad, prepared, failed])?.id).toBe('bad');
    }
  });
});

describe('readRuns: deploys and contract steps from the records on disk (D1093)', () => {
  it('latest is the newest deploy, a contract step never; the upgrade is one history row with its legs', () => {
    const root = tempDir();
    let t = T0;
    const write = (command: RunCommand, events: RunEvent[], random: string) => {
      const r = createRecorder(command, { root, folder: command !== 'deploy:all', now: () => (t += 1000), pid: 42, random: () => random });
      for (const e of events) r.onEvent(e);
      return r.id();
    };
    write('deploy:all', [started, { type: 'run-ended', verdict: 'pass', exit: 0 }], 'aaaaaa');
    t += 60_000;
    write('deploy:migrate', [migrateStart, ...s('waiting-api', 'read'), ...s('apply-api', 'apply'), { type: 'run-ended', verdict: 'pass', exit: 0, deployed: ['apply-api'], partly: null }], 'bbbbbb');
    t += 60_000;
    write('contract:prepare', [{ type: 'run-started', command: 'contract:prepare', env: 'sandbox-dev', head: HEAD, flags: [] }, { type: 'upgrade', codeHash: CODE, layout: 6 }, ...s('build', 'build'), ...s('chain', 'read'), { type: 'run-ended', verdict: 'pass', exit: 0 }], 'cccccc');
    t += 60_000;
    write('contract:propose', [{ type: 'run-started', command: 'contract:propose', env: 'sandbox-dev', head: null, flags: [] }, { type: 'upgrade', codeHash: CODE, proposal: 12, member: A }, ...s('send', 'send'), { type: 'run-ended', verdict: 'pass', exit: 0 }], 'dddddd');
    const v = readRuns('sandbox-dev', { root, tags: [], alive: () => false, now: () => t });
    expect(v.latest?.command).toBe('deploy:migrate');
    expect(v.upgrades).toHaveLength(1);
    expect(v.upgrades[0]).toMatchObject({ key: `proposal:12:${CODE}`, proposal: 12, codeHash: CODE });
    expect(v.history.map((h) => (h.upgrade ? `upgrade ${h.upgrade.key}` : h.run!.command))).toEqual([`upgrade proposal:12:${CODE}`, 'deploy:migrate', 'deploy:all']);
    expect(v.history[0]!.upgrade!.legs.map((l) => l.state)).toEqual(['done', 'done', 'todo', 'todo', 'todo']);
    // The page, as /api/runs gives it (JSON) to the Deploy and History views.
    const page = JSON.parse(JSON.stringify(v));
    const deploy = renderRun(page);
    expect(deploy).toContain('Database changes applied');
    expect(deploy).toContain('Upgrade #12');
    expect(deploy).toContain('Propose</span><small>#12</small>');
    const hist = renderHistory(page);
    expect(hist).toContain('contract upgrade #12');
    expect(hist).toContain('deploy:migrate');
    expect(hist).toContain('deploy:all');
  });
});
