// A run record as the page shows it (D1086): legs, Workers, where it stopped, the resume command, lost runs, history.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEPLOY_STEPS } from '@hana-id/scripts/lib/deploy-env.ts';
import { type RecordedEvent, type RunEvent, createRecorder, runsDir } from '@hana-id/scripts/lib/run-record.ts';
import { describe, expect, it } from 'vitest';
import type { DeployTag } from '../src/git.ts';
import { history, logTail, readRuns, runView } from '../src/runs.ts';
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
    expect(readRuns('sandbox-dev', { root: tempDir(), tags: [] })).toEqual({ latest: null, history: [], unreadable: 0 });
  });

  it('a record that is not one is counted, not shown', () => {
    const root = tempDir();
    const dir = runsDir('sandbox-dev', root);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '20261216T060000Z-deploy-all-cccccc.jsonl'), 'garbage\n');
    expect(readRuns('sandbox-dev', { root, tags: [] })).toMatchObject({ latest: null, unreadable: 1 });
  });
});
