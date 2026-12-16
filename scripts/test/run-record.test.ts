// The run record (D1086): redaction, the events as written, the folders' and files' modes, reading them back.
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createRecorder, EVENT_TEXT_MAX, listRuns, newRunId, readRunEvents, readTail, redact, RUN_ID_RE, runLogDir, runsDir, sanitizeEvent, stepLogPath, type RunEvent } from '../lib/run-record.ts';
import { testTempDir } from './temp.ts';

// Made-up secrets of each shape, made at run time so no fake is written in this file (.gitleaks.toml): none is real.
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
/** `n` random letters and digits. */
const alnum = (n: number) => [...randomBytes(n)].map((b) => ALNUM[b % ALNUM.length]).join('');
const NEAR_KEY = `ed25519:${'4Jx9kq2W8vHn3TbP7rLs5YcM1dGf6ZaE'.repeat(3)}`;
const EVM_KEY = `0x${'a1b2c3d4'.repeat(8)}`;
const NEON_PW = `npg_${alnum(12)}`;
const NEON = `postgresql://hana_owner:${NEON_PW}@ep-quiet-sun-123456.eu-central-1.aws.neon.tech/hana?sslmode=require`;
/** A letter and a digit at the end, so it always has both (as a real token does). */
const CF_TOKEN = `${alnum(38)}q7`;
const JWT = [JSON.stringify({ alg: 'RS256', kid: '1' }), JSON.stringify({ sub: alnum(10) })].map((p) => Buffer.from(p).toString('base64url')).concat(randomBytes(32).toString('base64url')).join('.');
const PEM = '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----';
/** Each as it would appear in a line; the parts that must never be written. */
const SECRETS = [NEAR_KEY, EVM_KEY, NEON, CF_TOKEN, JWT, PEM, 'https://admin:hunter2-Secret@example.com/x'];
const MUST_NOT_APPEAR = [NEAR_KEY, EVM_KEY, NEON_PW, CF_TOKEN, JWT, 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC', 'hunter2-Secret'];

describe('redact', () => {
  it.each([
    ['a NEAR key', `key ${NEAR_KEY} used`, NEAR_KEY],
    ['an EVM key', `relayer ${EVM_KEY}`, EVM_KEY],
    ['a Neon URL (and its password)', `could not reach ${NEON}`, NEON_PW],
    ['a Cloudflare token', `CLOUDFLARE_API_TOKEN set to ${CF_TOKEN}`, CF_TOKEN],
    ['a bare token', `answered ${CF_TOKEN}.`, CF_TOKEN],
    ['a JWT', `id_token ${JWT}`, JWT],
    ['a PEM key', `the file holds ${PEM}`, 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC'],
    ['a password in a URL', 'fetch https://admin:hunter2-Secret@example.com/x failed', 'hunter2-Secret'],
    ['a bearer token', 'Authorization: Bearer abcDEF123456ghiJKL', 'abcDEF123456ghiJKL'],
    ['a key=value secret', 'api_key=short1Value password: p4ss', 'short1Value'],
    ['64 hex', `seed ${'ab12'.repeat(16)}`, 'ab12'.repeat(16)],
  ])('cuts %s', (_what, line, secret) => {
    const out = redact(line);
    expect(out).not.toContain(secret);
    expect(out).toContain('[redacted]');
  });

  it('keeps what the reasons need: commits, tags, code hashes, public keys, UUIDs, paths, commands', () => {
    const keep = [
      'api runs 732c8273a1b2 (c8ff3d79263eba24ea8dbc9bda3382f6966fff92), not this checkout',
      'tag sandbox-dev-2026-12-15c on 732c8273',
      'hana-signer.sandbox-dev.testnet runs code Gf8V8qkzZf5ahN3xBwqTbqGBk3VpuWqz4jUvxdmKsBM1',
      'Current Version ID: 0f3c1b2a-4d5e-4f60-8a7b-9c0d1e2f3a4b',
      '(.secrets/sandbox-dev/runs/20261216T140212Z-deploy-all-3f2a1b/05-api.log)',
      'corepack pnpm deploy:env sandbox-dev --from pages --skip-verify-check',
      'OPTIONS https://api.sandbox-dev.example/v1/login-relay answered 404, not 204',
      'hana-id-sandbox-dev lacks 2 migration(s) of this checkout: 0050_deploy_all.sql, 0051_more_things.sql',
    ];
    for (const l of keep) expect(redact(l)).toBe(l);
  });
});

describe('sanitizeEvent', () => {
  it('keeps only the fields an event has, redacts and cuts its strings', () => {
    const e = sanitizeEvent({ type: 'step-ended', step: 'api', kind: 'deploy', verdict: 'fail', ms: 1234.4, why: `wrangler said ${CF_TOKEN} ${'x'.repeat(2000)}`, log: '05-api.log', output: 'the whole output', env: { CLOUDFLARE_API_TOKEN: CF_TOKEN } });
    expect(e).toMatchObject({ type: 'step-ended', step: 'api', kind: 'deploy', verdict: 'fail', ms: 1234, log: '05-api.log' });
    expect(Object.keys(e!).sort()).toEqual(['kind', 'log', 'ms', 'step', 'type', 'verdict', 'why']);
    const why = (e as { why: string }).why;
    expect(why).not.toContain(CF_TOKEN);
    expect(why.length).toBeLessThanOrEqual(EVENT_TEXT_MAX);
  });

  it('refuses an event that is not one, and ids that are not ids', () => {
    expect(sanitizeEvent({ type: 'output', text: 'x' })).toBeNull();
    expect(sanitizeEvent({ type: 'run-started', command: 'rm -rf', env: 'sandbox-dev', head: null, flags: [] })).toBeNull();
    expect(sanitizeEvent({ type: 'run-started', command: 'deploy:all', env: '../x', head: null, flags: [] })).toBeNull();
    expect(sanitizeEvent({ type: 'step-ended', step: '../../x', kind: 'deploy', verdict: 'pass', ms: 1 })).toBeNull();
    // A log name that isn't NN-<step>.log is dropped (the console builds a path from it).
    expect(sanitizeEvent({ type: 'step-ended', step: 'api', kind: 'deploy', verdict: 'pass', ms: 1, log: '../../.env' })).not.toHaveProperty('log');
  });
});

describe('createRecorder: what is written, where, with which modes', () => {
  const started: RunEvent = { type: 'run-started', command: 'deploy:all', env: 'sandbox-dev', head: 'c8ff3d79263eba24ea8dbc9bda3382f6966fff92', flags: ['--confirm'] };

  it('writes nothing before run-started; then events as JSON lines (0600) and run.log in the run folder (0700)', () => {
    const root = testTempDir('rr-');
    const rec = createRecorder('deploy:all', { root, now: () => Date.UTC(2026, 11, 16, 14, 2, 12), pid: 4242, random: () => '3f2a1b' });
    rec.log('deploy:all sandbox-dev');
    expect(() => rec.logDir()).toThrow(/not open/u);
    expect(listRuns('sandbox-dev', { root })).toEqual([]);
    rec.onEvent(started);
    rec.onEvent({ type: 'leg-started', leg: 'install' });
    rec.log(`a line with ${NEAR_KEY}`);
    expect(rec.id()).toBe('20261216T140212Z-deploy-all-3f2a1b');
    const dir = runsDir('sandbox-dev', root);
    const file = join(dir, `${rec.id()}.jsonl`);
    const lines = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(lines).toEqual([
      { ...started, at: '2026-12-16T14:02:12.000Z', pid: 4242 },
      { type: 'leg-started', leg: 'install', at: '2026-12-16T14:02:12.000Z' },
    ]);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(join(root, '.secrets', 'sandbox-dev')).mode & 0o777).toBe(0o700);
    const logDir = rec.logDir();
    expect(logDir).toBe(join(dir, rec.id()!));
    expect(statSync(logDir).mode & 0o777).toBe(0o700);
    const runLog = readFileSync(join(logDir, 'run.log'), 'utf8');
    expect(runLog).toBe('deploy:all sandbox-dev\na line with ed25519:[redacted]\n');
    expect(statSync(join(logDir, 'run.log')).mode & 0o777).toBe(0o600);
  });

  it('never writes a secret, whatever the events carry', () => {
    const root = testTempDir('rr-');
    const rec = createRecorder('deploy:env', { root, random: () => 'abcdef' });
    rec.onEvent({ type: 'run-started', command: 'deploy:env', env: 'sandbox-dev', head: null, flags: [`--skip-verify-check ${CF_TOKEN}`] });
    for (const s of SECRETS) {
      rec.onEvent({ type: 'step-ended', step: 'api', kind: 'deploy', verdict: 'fail', ms: 1, why: `refused: ${s}` });
      rec.onEvent({ type: 'run-ended', verdict: 'fail', exit: 1, failedAt: 'api', why: s, resume: `corepack pnpm deploy:env sandbox-dev --from api # ${s}` });
      rec.log(`said ${s}`);
    }
    const all = readFileSync(join(runsDir('sandbox-dev', root), `${rec.id()}.jsonl`), 'utf8') + readFileSync(join(rec.logDir(), 'run.log'), 'utf8');
    for (const s of MUST_NOT_APPEAR) expect(all).not.toContain(s);
  });

  it('a write that fails is said once, and the run goes on', () => {
    const root = testTempDir('rr-');
    // A file where the .secrets folder should be: nothing can be made under it.
    writeFileSync(join(root, '.secrets'), 'not a folder');
    const warned: string[] = [];
    const rec = createRecorder('deploy:all', { root, warn: (l) => warned.push(l) });
    expect(() => rec.onEvent(started)).not.toThrow();
    rec.onEvent({ type: 'leg-started', leg: 'install' });
    rec.log('x');
    expect(warned).toHaveLength(1);
    expect(warned[0]).toMatch(/the run goes on without its record/u);
  });
});

describe('reading records back (the deploy console)', () => {
  it('lists only run ids, newest first; reads events and skips lines that are not events', () => {
    const root = testTempDir('rr-');
    const dir = runsDir('sandbox-dev', root);
    mkdirSync(dir, { recursive: true });
    const older = newRunId('deploy:env', Date.UTC(2026, 11, 15, 10, 0, 0), () => '000001');
    const newer = newRunId('deploy:all', Date.UTC(2026, 11, 16, 10, 0, 0), () => '000002');
    for (const id of [older, newer]) expect(id).toMatch(RUN_ID_RE);
    writeFileSync(join(dir, `${older}.jsonl`), `${JSON.stringify({ type: 'run-started', command: 'deploy:env', env: 'sandbox-dev', head: null, flags: [], at: '2026-12-15T10:00:00.000Z', pid: 7 })}\nnot json\n${JSON.stringify({ type: 'bogus', at: '2026-12-15T10:00:01.000Z' })}\n`);
    writeFileSync(join(dir, `${newer}.jsonl`), '');
    writeFileSync(join(dir, 'notes.jsonl'), '');
    writeFileSync(join(dir, 'deploy-prepare.json'), '{}');
    expect(listRuns('sandbox-dev', { root }).map((r) => r.id)).toEqual([newer, older]);
    const r = readRunEvents(join(dir, `${older}.jsonl`));
    expect(r.events).toEqual([{ type: 'run-started', command: 'deploy:env', env: 'sandbox-dev', head: null, flags: [], at: '2026-12-15T10:00:00.000Z', pid: 7 }]);
    expect(r.bad).toBe(2);
  });

  it('a step log path is built only from a run id and a step log name', () => {
    const root = testTempDir('rr-');
    const id = newRunId('deploy:all', Date.UTC(2026, 11, 16), () => 'aaaaaa');
    expect(stepLogPath('sandbox-dev', id, '05-api.log', root)).toBe(join(runsDir('sandbox-dev', root), id, '05-api.log'));
    expect(() => stepLogPath('sandbox-dev', '../x', '05-api.log', root)).toThrow();
    expect(() => stepLogPath('sandbox-dev', id, '../../.env', root)).toThrow();
    expect(() => stepLogPath('../x', id, '05-api.log', root)).toThrow();
  });

  it('runLogDir makes the folder 0700; readTail reads the end of a file', () => {
    const root = testTempDir('rr-');
    const id = newRunId('deploy:env', Date.UTC(2026, 11, 16), () => 'bbbbbb');
    const d = runLogDir('sandbox-dev', id, root);
    expect(statSync(d).mode & 0o777).toBe(0o700);
    writeFileSync(join(d, '01-install.log'), 'a\nb\nc\n');
    expect(readTail(join(d, '01-install.log'), 4)).toBe('b\nc\n');
  });
});
