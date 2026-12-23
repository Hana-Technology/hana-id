// The run record (D1086): redaction, the events as written, the folders' and files' modes, reading them back.
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { CONTRACT_COMMANDS, createRecorder, isReleaseCommand, RELEASE_COMMANDS, EVENT_TEXT_MAX, isContractCommand, RUN_COMMANDS, runEvents, runGroup, KEEP_RUNS, listRuns, newRunId, pruneRuns, readRunEvents, readTail, redact, resolveLogDir, RUN_ID_RE, runLogDir, runsDir, safeOnEvent, sanitizeEvent, stepLogPath, type RunEvent } from '../lib/run-record.ts';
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
/** Short or plain shapes the first version missed (PR 441's review, M2). */
const SHORT_PW = `hunter2-${alnum(5)}`;
const SHORT_TOK = `${alnum(9)}1a`;
const HEX32 = randomBytes(16).toString('hex');
const HEX48 = randomBytes(24).toString('hex');
const BASIC = Buffer.from(`admin:${alnum(10)}`).toString('base64');
const GH_TOKEN = ['ghp', alnum(36)].join('_');
const SEED12 = 'abandon ability able about above absent absorb abstract absurd abuse access accident';
const ANT_KEY = ['sk', 'ant', 'api03', alnum(40)].join('-');
const SK_KEY = ['sk', `${alnum(30)}x1`].join('-');
const SLACK = ['xoxb', '1234567890', alnum(20)].join('-');
const GLPAT = ['glpat', alnum(20)].join('-');
const AKIA = `AKIA${'ABCDEFGHIJKLMNOP'.split('').sort(() => 0).join('')}`;
/** 34 letters, no digit, mixed case: a token all the same. */
const LETTERS = Array.from({ length: 34 }, (_, i) => (i % 2 ? 'abcdefghijklmnopqrstuvwxyz'[(i * 7) % 26] : 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[(i * 11) % 26])).join('');
/** Lowercase letters and digits between dashes, as a path would be: but changing all the time, as a token does. */
const DASHED = ['k3j4h5g6f7d8', 'q1w2e3r4t5y6', 'z9x8c7v6b5n4'].join('-');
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
    // PR 441's review, M2: each shape it found missed.
    ['a JSON-quoted password', `{"password": "${SHORT_PW}"}`, SHORT_PW],
    ['a JSON-quoted Cloudflare token', `{"CLOUDFLARE_API_TOKEN": "${SHORT_TOK}"}`, SHORT_TOK],
    ['32 hex after X-Auth-Key', `X-Auth-Key: ${HEX32}`, HEX32],
    ['32 hex named a key', `key: ${HEX32}.`, HEX32],
    ['48 hex alone', `got ${HEX48}`, HEX48],
    ['a --token flag', `ran wrangler --token ${SHORT_TOK} deploy`, SHORT_TOK],
    ['a --password flag', `psql --password ${SHORT_PW}`, SHORT_PW],
    ['an --api-key= flag', `--api-key=${SHORT_TOK}`, SHORT_TOK],
    ['Authorization: Basic', `Authorization: Basic ${BASIC}`, BASIC],
    ['Authorization: Bearer, short', `authorization: Bearer ${SHORT_TOK}`, SHORT_TOK],
    ['a JSON authorization header', `{"Authorization":"token ${SHORT_TOK}"}`, SHORT_TOK],
    ['a token as a URL user', `fetch https://${GH_TOKEN}@github.com/org/repo.git failed`, GH_TOKEN],
    ['a user and password in a URL', `https://x-access-token:${SHORT_PW}@github.com/org/repo`, SHORT_PW],
    ['user:pass@host without a scheme', `connect admin:${SHORT_PW}@db.internal.example failed`, SHORT_PW],
    ['a 12-word seed phrase', `seed: ${SEED12}`, SEED12],
    ['a 12-word seed phrase alone', `restored from ${SEED12} ok`, SEED12.split(' ').slice(2, 10).join(' ')],
    ['a 24-word seed phrase', `${SEED12} ${SEED12}`, SEED12],
    ['a Neon password outside a URL', `the password is ${NEON_PW} here`, NEON_PW],
    ['a GitHub token by its prefix', `pushed with ${GH_TOKEN}`, GH_TOKEN],
    ['a lowercase-and-dash token', `answered ${DASHED}`, DASHED],
    // PR 441's follow-up, 1.
    ['the review\'s lowercase-and-dash token', 'answered lower-token-abc123def456-ghi789jkl012-mno345pqr678 ok', 'abc123def456-ghi789jkl012'],
    ['an Anthropic key', `ANTHROPIC said ${ANT_KEY}`, ANT_KEY],
    ['an sk- key', `with ${SK_KEY} set`, SK_KEY],
    ['a Slack bot token', `posted with ${SLACK} ok`, SLACK],
    ['a GitLab token', `pushed with ${GLPAT}`, GLPAT],
    ['an AWS access key id', `aws configured ${AKIA}`, AKIA],
    ['ADMIN_PASS=', `ADMIN_PASS=${SHORT_PW}`, SHORT_PW],
    ['pass: value', `pass: ${SHORT_PW}`, SHORT_PW],
    ['pw=value', `pw=${SHORT_PW} and more`, SHORT_PW],
    ['passwd: value', `passwd: ${SHORT_PW}`, SHORT_PW],
    ['secret=value', `secret=${SHORT_PW}`, SHORT_PW],
    ['credential: value', `credential: ${SHORT_PW}`, SHORT_PW],
    ['DB_PWD in JSON', `{"DB_PWD":"${SHORT_PW}"}`, SHORT_PW],
    ['a JSON MY_CRED', `{ "MY_CRED" : "${SHORT_PW}" }`, SHORT_PW],
    ['a Key: header', `X-Api-Key: ${SHORT_TOK}`, SHORT_TOK],
    ['a 32+-letter token with no digits', `token-ish ${LETTERS} here`, LETTERS],
    ['a capitalised seed phrase', `seed ${SEED12.replace(/\b\w/gu, (c) => c.toUpperCase())}`, 'Absent Absorb Abstract'],
    ['a comma-separated seed phrase', `words: ${SEED12.split(' ').join(', ')}`, 'absorb, abstract'],
    ['a seed phrase on its own', SEED12, 'abstract absurd'],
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
      'packages/core/src/base64url-helpers/secp256k1-signer.ts',
      'node_modules/.pnpm/esbuild-darwin-arm64/node_modules/x86-tools',
      'the pieces run different commits: api c8ff3d79263e, auth pages 732c8273cdac',
      'git@github.com:Hana-Technology/hana-id.git',
      // PR 441's follow-up, 2: sentences, env names and account ids stay readable.
      'this run left out its check of every piece and the tag was not made, so nothing more is deployed from it today',
      'the pieces run different commits and the admin worker could not be read through wrangler on this machine today',
      'upload it with corepack pnpm env-secrets sandbox-dev --worker api --secret EVM_RELAY_KEYS --yes',
      'CLOUDFLARE_ACCOUNT_ID names f0b1e2c42c3e5bd63992958a19d4abca, not the manifest\'s cloudflare.accountId',
      'packages/env/src/deployConfirmations/DeployConfirmationsOf.ts',
      'apps/api/src/vault/IDENTITY_SIGNING_KEY_STANDBY-notes',
      '----------------------------------------------------------------',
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

  it('a restore point: a D1 bookmark only in its exact format, whole; the ledger with nothing but its key', () => {
    const bm = '000026e0-0000000c-0000513b-6f2179c430d0b34503a5f651e5fbb254';
    expect(sanitizeEvent({ type: 'restore-point', key: 'api', db: 'hana-id-sandbox-dev', bookmark: bm, extra: CF_TOKEN })).toEqual({ type: 'restore-point', key: 'api', db: 'hana-id-sandbox-dev', bookmark: bm });
    expect(sanitizeEvent({ type: 'restore-point', key: 'ledger' })).toEqual({ type: 'restore-point', key: 'ledger' });
    for (const bad of [`${bm} x`, bm.toUpperCase(), CF_TOKEN, bm.slice(0, -1), `${bm}0`, '../x', '']) {
      expect(sanitizeEvent({ type: 'restore-point', key: 'api', db: 'hana-id-sandbox-dev', bookmark: bad }), bad).toBeNull();
    }
    expect(sanitizeEvent({ type: 'restore-point', key: 'api', db: '../x', bookmark: bm })).toBeNull();
    expect(sanitizeEvent({ type: 'restore-point', key: 'api', db: 'hana-id-sandbox-dev' })).toBeNull();
    expect(sanitizeEvent({ type: 'restore-point', key: 'ledger', db: 'x', bookmark: bm })).toBeNull();
    expect(sanitizeEvent({ type: 'restore-point', key: '../x', db: 'hana-id-sandbox-dev', bookmark: bm })).toBeNull();
  });

  it("run-ended's strict stop: the Worker and the reason, redacted and cut; dropped when either is missing", () => {
    const e = sanitizeEvent({ type: 'run-ended', verdict: 'fail', exit: 1, failedAt: 'api', stop: { worker: 'hana-id-api-sandbox-dev', reason: `a gradual rollout ${CF_TOKEN} ${'y'.repeat(2000)}`, extra: 'x' } });
    const stop = (e as { stop: { worker: string; reason: string } }).stop;
    expect(Object.keys(stop).sort()).toEqual(['reason', 'worker']);
    expect(stop.worker).toBe('hana-id-api-sandbox-dev');
    expect(stop.reason).not.toContain(CF_TOKEN);
    expect(stop.reason.length).toBeLessThanOrEqual(EVENT_TEXT_MAX);
    expect(sanitizeEvent({ type: 'run-ended', verdict: 'fail', exit: 1, stop: { worker: 'w' } })).not.toHaveProperty('stop');
    expect(sanitizeEvent({ type: 'run-ended', verdict: 'fail', exit: 1, stop: 'x' })).not.toHaveProperty('stop');
  });
});

describe('createRecorder: what is written, where, with which modes', () => {
  const started: RunEvent = { type: 'run-started', command: 'deploy:all', env: 'sandbox-dev', head: 'c8ff3d79263eba24ea8dbc9bda3382f6966fff92', flags: ['--confirm'] };

  it('writes nothing before run-started; then events as JSON lines (0600) and run.log in the run folder (0700)', () => {
    const root = testTempDir('rr-');
    const rec = createRecorder('deploy:all', { root, now: () => Date.UTC(2026, 11, 16, 14, 2, 12), pid: 4242, random: () => '3f2a1b' });
    rec.log('deploy:all sandbox-dev');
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
    // The run's logs go to a temp folder instead (removed here: nothing is left in the shared temp directory).
    rmSync(rec.logDir(), { recursive: true, force: true });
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

describe('a record that cannot be written never stops a run (PR 441\'s review, M1)', () => {
  const started: RunEvent = { type: 'run-started', command: 'deploy:env', env: 'sandbox-dev', head: null, flags: [] };
  const gone: string[] = [];
  const cleanup = () => {
    for (const d of gone.splice(0)) rmSync(d, { recursive: true, force: true });
  };

  it('a file where runs/ should be: one warning, no throw, logDir a private temp folder', () => {
    const root = testTempDir('rr-');
    mkdirSync(join(root, '.secrets', 'sandbox-dev'), { recursive: true, mode: 0o700 });
    writeFileSync(runsDir('sandbox-dev', root), 'x');
    const warned: string[] = [];
    const rec = createRecorder('deploy:env', { root, warn: (l) => warned.push(l) });
    try {
      expect(() => rec.onEvent(started)).not.toThrow();
      rec.onEvent({ type: 'leg-started', leg: 'install' });
      rec.log('a line');
      const d = rec.logDir();
      gone.push(d);
      expect(d.startsWith(tmpdir())).toBe(true);
      expect(statSync(d).mode & 0o777).toBe(0o700);
      expect(rec.logDir()).toBe(d);
      expect(rec.id()).toBeNull();
      expect(warned).toEqual([expect.stringContaining(`this run's logs are in ${d}`)]);
      expect(readFileSync(runsDir('sandbox-dev', root), 'utf8')).toBe('x');
    } finally {
      cleanup();
    }
  });

  it('logDir before any run-started: a temp folder, said', () => {
    const warned: string[] = [];
    const rec = createRecorder('deploy:env', { root: testTempDir('rr-'), warn: (l) => warned.push(l) });
    const d = rec.logDir();
    gone.push(d);
    try {
      expect(d.startsWith(tmpdir())).toBe(true);
      expect(warned[0]).toContain('not open');
    } finally {
      cleanup();
    }
  });

  it('resolveLogDir: the folder, or a temp one when it throws', () => {
    expect(resolveLogDir('sandbox-dev', () => '/x')).toBe('/x');
    const warned: string[] = [];
    const d = resolveLogDir('sandbox-dev', () => {
      throw new Error('EACCES');
    }, (l) => warned.push(l));
    gone.push(d);
    try {
      expect(d.startsWith(tmpdir())).toBe(true);
      expect(warned[0]).toContain('(EACCES)');
    } finally {
      cleanup();
    }
  });

  it('safeOnEvent: a hook that throws is said once and never throws', () => {
    const warned: string[] = [];
    let n = 0;
    const f = safeOnEvent(() => {
      n++;
      throw new Error(`broke with ${NEAR_KEY}`);
    }, (l) => warned.push(l));
    expect(() => f(started)).not.toThrow();
    expect(() => f(started)).not.toThrow();
    expect(n).toBe(2);
    expect(warned).toHaveLength(1);
    expect(warned[0]).not.toContain(NEAR_KEY);
    expect(safeOnEvent(undefined)).toBeTypeOf('function');
  });
});

describe('the temp log folder at the run\'s end (PR 441\'s follow-up, 4)', () => {
  const started: RunEvent = { type: 'run-started', command: 'deploy:env', env: 'sandbox-dev', head: null, flags: [] };
  const broken = () => {
    const root = testTempDir('rr-');
    mkdirSync(join(root, '.secrets', 'sandbox-dev'), { recursive: true, mode: 0o700 });
    writeFileSync(runsDir('sandbox-dev', root), 'x');
    const warned: string[] = [];
    const rec = createRecorder('deploy:env', { root, warn: (l) => warned.push(l) });
    rec.onEvent(started);
    return { rec, warned, dir: rec.logDir() };
  };

  it('a run that passed: the temp folder is removed, and said', () => {
    const { rec, warned, dir } = broken();
    writeFileSync(join(dir, '01-install.log'), 'raw output');
    rec.finish(0);
    expect(existsSync(dir)).toBe(false);
    expect(warned.at(-1)).toContain('is removed');
  });

  it('a run that did not pass: the temp folder is kept, and named', () => {
    const { rec, warned, dir } = broken();
    try {
      rec.finish(1);
      expect(existsSync(dir)).toBe(true);
      expect(warned.at(-1)).toContain(`kept in ${dir}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a run with its own folder under runs/: finish removes nothing', () => {
    const root = testTempDir('rr-');
    const rec = createRecorder('deploy:env', { root, warn: () => undefined });
    rec.onEvent(started);
    rec.finish(0);
    expect(existsSync(rec.logDir())).toBe(true);
  });
});

describe('links are never followed (PR 441\'s review, L8)', () => {
  const started: RunEvent = { type: 'run-started', command: 'deploy:env', env: 'sandbox-dev', head: null, flags: [] };

  it('a runs/ that is a link: refused (nothing written through it), the run goes on', () => {
    const root = testTempDir('rr-');
    const elsewhere = testTempDir('rr-elsewhere-');
    mkdirSync(join(root, '.secrets', 'sandbox-dev'), { recursive: true, mode: 0o700 });
    symlinkSync(elsewhere, runsDir('sandbox-dev', root));
    const warned: string[] = [];
    const rec = createRecorder('deploy:env', { root, warn: (l) => warned.push(l) });
    rec.onEvent(started);
    const d = rec.logDir();
    try {
      expect(warned[0]).toContain('is a link: refused');
      expect(readdirSync(elsewhere)).toEqual([]);
      expect(() => listRuns('sandbox-dev', { root })).toThrow(/a link/u);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  it('a record file or run.log that is a link: not appended to', () => {
    const root = testTempDir('rr-');
    const target = join(testTempDir('rr-target-'), 'victim');
    writeFileSync(target, 'untouched');
    const id = newRunId('deploy:env', Date.UTC(2026, 11, 16), () => 'cccccc');
    const dir = runLogDir('sandbox-dev', id, root);
    symlinkSync(target, join(runsDir('sandbox-dev', root), `${id}.jsonl`));
    symlinkSync(target, join(dir, 'run.log'));
    const warned: string[] = [];
    const rec = createRecorder('deploy:env', { root, now: () => Date.UTC(2026, 11, 16), random: () => 'cccccc', warn: (l) => warned.push(l) });
    rec.onEvent(started);
    rec.log('a line');
    expect(readFileSync(target, 'utf8')).toBe('untouched');
    expect(warned).toHaveLength(1);
  });

  it('reading: a linked record, step log or run folder is refused', () => {
    const root = testTempDir('rr-');
    const target = join(testTempDir('rr-target-'), 'secret.txt');
    writeFileSync(target, 'a\nb\n');
    const id = newRunId('deploy:env', Date.UTC(2026, 11, 16), () => 'dddddd');
    const dir = runLogDir('sandbox-dev', id, root);
    symlinkSync(target, join(dir, '01-install.log'));
    expect(() => readTail(stepLogPath('sandbox-dev', id, '01-install.log', root), 100)).toThrow();
    symlinkSync(target, join(runsDir('sandbox-dev', root), `${id}.jsonl`));
    expect(listRuns('sandbox-dev', { root })).toEqual([]);
    expect(() => readRunEvents(join(runsDir('sandbox-dev', root), `${id}.jsonl`))).toThrow();
    const other = newRunId('deploy:env', Date.UTC(2026, 11, 17), () => 'eeeeee');
    symlinkSync(dir, join(runsDir('sandbox-dev', root), other));
    expect(() => stepLogPath('sandbox-dev', other, '01-install.log', root)).toThrow(/a link/u);
  });
});

describe('pruning: the latest runs kept (PR 441\'s review, L3)', () => {
  it(`keeps the newest ${KEEP_RUNS} runs (records and folders) and the current one; leaves links and other names alone`, () => {
    const root = testTempDir('rr-');
    const dir = runsDir('sandbox-dev', root);
    const ids = Array.from({ length: KEEP_RUNS + 4 }, (_, i) => newRunId('deploy:all', Date.UTC(2026, 11, 1, 0, i), () => 'abcdef'));
    for (const id of ids) {
      runLogDir('sandbox-dev', id, root);
      writeFileSync(join(dir, id, '01-install.log'), 'x');
      writeFileSync(join(dir, `${id}.jsonl`), '{}\n');
    }
    const outside = testTempDir('rr-outside-');
    writeFileSync(join(outside, 'keep.txt'), 'mine');
    const linked = newRunId('deploy:env', Date.UTC(2026, 10, 1), () => 'ffffff');
    symlinkSync(outside, join(dir, linked));
    mkdirSync(join(dir, 'notes'));
    // The current run started first by the clock but is never removed.
    const current = ids[0]!;
    const removed = pruneRuns('sandbox-dev', current, { root });
    const left = readdirSync(dir);
    expect(removed).toEqual([...ids.slice(1, 4)].reverse());
    for (const id of ids.slice(1, 4)) {
      expect(left).not.toContain(id);
      expect(left).not.toContain(`${id}.jsonl`);
    }
    for (const id of [current, ...ids.slice(4)]) expect(left).toContain(`${id}.jsonl`);
    expect(lstatSync(join(dir, linked)).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(outside, 'keep.txt'), 'utf8')).toBe('mine');
    expect(existsSync(join(dir, 'notes'))).toBe(true);
  });

  it('a new run prunes when it starts', () => {
    const root = testTempDir('rr-');
    const old = Array.from({ length: 3 }, (_, i) => newRunId('deploy:env', Date.UTC(2026, 11, 1, 0, i), () => 'abcdef'));
    for (const id of old) runLogDir('sandbox-dev', id, root);
    const rec = createRecorder('deploy:env', { root, keep: 2, now: () => Date.UTC(2026, 11, 16), random: () => 'aaaaaa', warn: () => undefined });
    rec.onEvent({ type: 'run-started', command: 'deploy:env', env: 'sandbox-dev', head: null, flags: [] });
    expect(readdirSync(runsDir('sandbox-dev', root)).sort()).toEqual([old[2], rec.id(), `${rec.id()}.jsonl`].sort());
  });
});

describe('readTail from the start of a line (PR 441\'s review, M2)', () => {
  it('drops the partial first line of the window, keeps a window that starts a line', () => {
    const root = testTempDir('rr-');
    const f = join(root, 'x.log');
    writeFileSync(f, 'aaaa\nbbbb\ncccc\n');
    expect(readTail(f, 7)).toBe('cccc\n');
    expect(readTail(f, 10)).toBe('bbbb\ncccc\n');
    expect(readTail(f, 100)).toBe('aaaa\nbbbb\ncccc\n');
    expect(readTail(f, 3)).toBe('');
  });
});

describe('the records of deploy:prepare, deploy:migrate and the contract steps (D1093)', () => {
  const HASH = 'HFWuVq9Jb27GXgW22ZAFgtTHRNeWjkyreBv3VcsxapE';

  it('every command has a run id of its own, and each is a contract step, a release check or a deploy', () => {
    for (const c of RUN_COMMANDS) {
      const id = newRunId(c, Date.UTC(2026, 11, 16), () => 'abcdef');
      expect(id).toMatch(RUN_ID_RE);
      expect(id).toContain(c.replace(':', '-'));
      expect(runGroup(c)).toBe(isContractCommand(c) ? 'contract' : isReleaseCommand(c) ? 'release' : c === 'deploy:prepare' || c === 'deploy:migrate' ? 'deploy-step' : 'deploy');
      // The id's command part (what pruning reads) is in the same group.
      expect(runGroup(id.slice(17))).toBe(runGroup(c));
    }
    expect([...CONTRACT_COMMANDS]).toEqual(['contract:prepare', 'contract:propose', 'contract:approve', 'contract:execute', 'contract:verify']);
    expect(RUN_ID_RE.test('20261216T000000Z-contract-sign-abcdef')).toBe(false);
    // The release steps (the deploy console's COOP check, SDK tag and tarballs) are their own group: their runs never
    // push out a deploy's.
    expect([...RELEASE_COMMANDS]).toEqual(['coop-canary', 'sdk-tag', 'sdk-tarballs']);
    for (const c of RELEASE_COMMANDS) expect(runGroup(c)).toBe('release');
    expect(RUN_ID_RE.test('20261216T000000Z-coop-canaryx-abcdef')).toBe(false);
    expect(RUN_ID_RE.test('20261216T000000Z-sdk-tagx-abcdef')).toBe(false);
    expect(RUN_ID_RE.test('20261216T000000Z-sdk-tarballs-abcdef')).toBe(true);
  });

  it('the upgrade event: a code hash, the proposal, the member, the layout, and nothing else', () => {
    expect(sanitizeEvent({ type: 'upgrade', codeHash: HASH, proposal: 12, member: 'hana-council-a.testnet', layout: 6, key: NEAR_KEY, tx: 'x' })).toEqual({ type: 'upgrade', codeHash: HASH, proposal: 12, member: 'hana-council-a.testnet', layout: 6 });
    expect(sanitizeEvent({ type: 'upgrade', codeHash: HASH, proposal: -1, member: `a ${NEAR_KEY}`, layout: 1.5 })).toEqual({ type: 'upgrade', codeHash: HASH });
    expect(sanitizeEvent({ type: 'upgrade', codeHash: NEAR_KEY })).toBeNull();
    expect(sanitizeEvent({ type: 'upgrade', codeHash: `0x${'ab'.repeat(32)}` })).toBeNull();
    expect(sanitizeEvent({ type: 'upgrade' })).toBeNull();
    for (const kind of ['read', 'apply', 'build', 'send'] as const) expect(sanitizeEvent({ type: 'step-ended', step: 'apply-api', kind, verdict: 'pass', ms: 1 })).toMatchObject({ kind });
    expect(sanitizeEvent({ type: 'step-ended', step: 'send', kind: 'sign', verdict: 'pass', ms: 1 })).toBeNull();
  });

  it('folder: false writes the events only (0600), no run folder and no run.log, and keeps nothing logged', () => {
    const root = testTempDir('rr-');
    const rec = createRecorder('contract:approve', { root, folder: false, now: () => Date.UTC(2026, 11, 16, 14, 2, 12), pid: 7, random: () => 'abc123' });
    rec.log(`before ${NEAR_KEY}`);
    rec.onEvent({ type: 'run-started', command: 'contract:approve', env: 'sandbox-dev', head: null, flags: [] });
    rec.onEvent({ type: 'upgrade', codeHash: HASH, proposal: 3, member: 'hana-council-b.testnet' });
    rec.log('after');
    const dir = runsDir('sandbox-dev', root);
    expect(readdirSync(dir)).toEqual(['20261216T140212Z-contract-approve-abc123.jsonl']);
    expect(statSync(join(dir, readdirSync(dir)[0]!)).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(readRunEvents(join(dir, readdirSync(dir)[0]!)).events.map((e) => e.type)).toEqual(['run-started', 'upgrade']);
  });

  it('folder: false, a folder that cannot be used: one warning, no temp folder, no throw', () => {
    const root = testTempDir('rr-');
    writeFileSync(join(root, '.secrets'), 'not a folder');
    const warned: string[] = [];
    const rec = createRecorder('deploy:migrate', { root, folder: false, warn: (l) => warned.push(l) });
    expect(() => rec.onEvent({ type: 'run-started', command: 'deploy:migrate', env: 'sandbox-dev', head: null, flags: [] })).not.toThrow();
    rec.onEvent({ type: 'run-ended', verdict: 'pass', exit: 0 });
    expect(warned).toHaveLength(1);
    expect(warned[0]).toMatch(/could not use \.secrets\/sandbox-dev\/runs .*the run goes on without its record$/u);
    // fallbackLogDir's warning names the temp folder it made: none was made.
    expect(warned[0]).not.toMatch(/logs are in/u);
    expect(rec.id()).toBeNull();
  });

  it('pruning counts each group on its own: a day of deploys never removes the last upgrade\'s steps', () => {
    const root = testTempDir('rr-');
    const dir = runsDir('sandbox-dev', root);
    const contract = [newRunId('contract:prepare', Date.UTC(2026, 10, 1), () => 'aaaaaa'), newRunId('contract:propose', Date.UTC(2026, 10, 2), () => 'aaaaaa')];
    const deploys = Array.from({ length: 5 }, (_, i) => newRunId(i % 2 ? 'deploy:env' : 'deploy:all', Date.UTC(2026, 11, 1, i), () => 'bbbbbb'));
    runLogDir('sandbox-dev', deploys[0]!, root);
    for (const id of [...contract, ...deploys]) writeFileSync(join(dir, `${id}.jsonl`), '{}\n');
    expect(pruneRuns('sandbox-dev', deploys[4]!, { root, keep: 2 })).toEqual([deploys[2], deploys[1], deploys[0]]);
    for (const id of contract) expect(existsSync(join(dir, `${id}.jsonl`))).toBe(true);
    const next = newRunId('contract:approve', Date.UTC(2026, 11, 2), () => 'cccccc');
    writeFileSync(join(dir, `${next}.jsonl`), '{}\n');
    expect(pruneRuns('sandbox-dev', next, { root, keep: 2 })).toEqual([contract[0]]);
    expect(existsSync(join(dir, `${deploys[4]}.jsonl`))).toBe(true);
  });

  it('pruning: step-by-step prepares and migrates never push out the full deploys (each keeps its own count)', () => {
    const root = testTempDir('rr-');
    const dir = runsDir('sandbox-dev', root);
    const full = Array.from({ length: 3 }, (_, i) => newRunId(i % 2 ? 'deploy:env' : 'deploy:all', Date.UTC(2026, 10, 1, i), () => 'aaaaaa'));
    const stepwise = Array.from({ length: 6 }, (_, i) => newRunId(i % 2 ? 'deploy:migrate' : 'deploy:prepare', Date.UTC(2026, 11, 1, i), () => 'bbbbbb'));
    runLogDir('sandbox-dev', full[0]!, root);
    for (const id of [...full, ...stepwise]) writeFileSync(join(dir, `${id}.jsonl`), '{}\n');
    // Six newer prepares and migrates with keep 3: three of them go, every full deploy stays.
    expect(pruneRuns('sandbox-dev', stepwise[5]!, { root, keep: 3 })).toEqual([stepwise[2], stepwise[1], stepwise[0]]);
    for (const id of full) expect(existsSync(join(dir, `${id}.jsonl`))).toBe(true);
    // A full deploy counts only the full deploys.
    const next = newRunId('deploy:all', Date.UTC(2026, 11, 2), () => 'cccccc');
    writeFileSync(join(dir, `${next}.jsonl`), '{}\n');
    expect(pruneRuns('sandbox-dev', next, { root, keep: 3 })).toEqual([full[0]]);
    expect(existsSync(join(dir, full[0]!))).toBe(false);
    for (const id of stepwise.slice(3)) expect(existsSync(join(dir, `${id}.jsonl`))).toBe(true);
  });

  it('safeOnEvent: an async hook that rejects is caught and said once, never an unhandled rejection', async () => {
    const warned: string[] = [];
    const unhandled: unknown[] = [];
    const onUnhandled = (r: unknown): void => void unhandled.push(r);
    process.on('unhandledRejection', onUnhandled);
    try {
      // Typed to return nothing, as a hook may be written: an async function still returns a promise.
      const hook = (async () => {
        throw new Error(`async broken ${NEAR_KEY}`);
      }) as unknown as (e: RunEvent) => void;
      const on = safeOnEvent(hook, (l) => warned.push(l));
      expect(() => on({ type: 'waiting', for: 'env-name' })).not.toThrow();
      expect(() => on({ type: 'waiting', for: 'env-name' })).not.toThrow();
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).toEqual([]);
      expect(warned).toHaveLength(1);
      expect(warned[0]).toContain('async broken');
      expect(warned[0]).not.toContain(NEAR_KEY.split(':')[1]);
      // A hook whose promise resolves says nothing.
      const fine: string[] = [];
      const ok = safeOnEvent((async () => undefined) as unknown as (e: RunEvent) => void, (l) => fine.push(l));
      ok({ type: 'waiting', for: 'env-name' });
      await new Promise((r) => setTimeout(r, 5));
      expect(fine).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('runEvents: nothing before start, one end, steps timed, a hook that throws said once and never thrown', () => {
    const got: RunEvent[] = [];
    let t = 1000;
    const ev = runEvents((e) => got.push(e), () => t);
    ev.emit({ type: 'waiting', for: 'env-name' });
    ev.end({ verdict: 'pass', exit: 0 });
    expect(got).toEqual([]);
    ev.start({ type: 'run-started', command: 'deploy:migrate', env: 'sandbox-dev', head: null, flags: [] });
    ev.start({ type: 'run-started', command: 'deploy:migrate', env: 'other', head: null, flags: [] });
    const done = ev.step('apply-api', 'apply', 'apply: api D1');
    t += 250;
    done('pass', '1 applied');
    done('fail');
    ev.emit({ type: 'run-started', command: 'deploy:all', env: 'x', head: null, flags: [] });
    expect(ev.ended()).toBe(false);
    ev.end({ verdict: 'pass', exit: 0 });
    ev.end({ verdict: 'fail', exit: 1 });
    ev.emit({ type: 'waiting', for: 'env-name' });
    expect(ev.ended()).toBe(true);
    expect(got).toEqual([
      { type: 'run-started', command: 'deploy:migrate', env: 'sandbox-dev', head: null, flags: [] },
      { type: 'step-started', step: 'apply-api', kind: 'apply', title: 'apply: api D1' },
      { type: 'step-ended', step: 'apply-api', kind: 'apply', verdict: 'pass', ms: 250, why: '1 applied' },
      { type: 'run-ended', verdict: 'pass', exit: 0 },
    ]);
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const bad = runEvents(() => {
        throw new Error('broken');
      });
      expect(() => {
        bad.start({ type: 'run-started', command: 'contract:verify', env: 'sandbox-dev', head: null, flags: [] });
        bad.step('chain', 'read', 'x')('pass');
        bad.end({ verdict: 'pass', exit: 0 });
      }).not.toThrow();
      expect(write).toHaveBeenCalledTimes(1);
    } finally {
      write.mockRestore();
    }
  });
});

describe('redact: the word list and the time it takes (PR 441\'s follow-up, 2 and 3)', () => {
  it('ships the BIP-39 English word list exactly (2,048 words, the published SHA-256)', () => {
    const file = join(import.meta.dirname, '..', 'lib', 'bip39-english.txt');
    const text = readFileSync(file, 'utf8');
    expect(createHash('sha256').update(text).digest('hex')).toBe('2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda');
    expect(text.trim().split('\n')).toHaveLength(2048);
  });

  it('a sentence of 12 or more ordinary words is kept; only listed words in a row are cut', () => {
    const sentence = 'this run left out its check of every piece and the tag was not made';
    expect(redact(sentence)).toBe(sentence);
    // Eleven listed words: not a seed phrase.
    const eleven = SEED12.split(' ').slice(0, 11).join(' ');
    expect(redact(eleven)).toBe(eleven);
    // A phrase broken by a word not on the list is two short runs.
    const broken = `${SEED12.split(' ').slice(0, 6).join(' ')} of ${SEED12.split(' ').slice(6).join(' ')}`;
    expect(redact(broken)).toBe(broken);
    expect(redact(`seed: ${SEED12} (old)`)).toBe('seed: [redacted] (words) (old)');
  });

  // CPU time, not the clock: on a busy machine a call that needs 1 ms can take over 100 ms to come back, waiting for its
  // turn. A line takes about 2 ms at most; a pattern that rescans the line from every character, 2,000 or more (the
  // control below). The limit is far from both.
  const CPU_LIMIT_MS = 500;
  const cpuMs = (fn: () => void): number => {
    const from = process.cpuUsage();
    fn();
    const { user, system } = process.cpuUsage(from);
    return (user + system) / 1000;
  };

  it('the CPU limit catches a slow pattern: one whose time grows with the square of the length is over it at 64 KiB', { retry: 0, timeout: 60_000 }, () => {
    // Slow on purpose, over 5 s on a GitHub runner (vitest's own limit for a test): hence the longer one.
    const line = 'x'.repeat(66_000);
    expect(cpuMs(() => line.replace(/x+token/gu, ''))).toBeGreaterThan(CPU_LIMIT_MS);
  });

  it.each([
    ['ab-ab-…', 'ab-'.repeat(22_000)],
    ['a-a-…', 'a-'.repeat(33_000)],
    ['words', 'abandon '.repeat(8_200)],
    ['key=key=…', 'key='.repeat(16_500)],
    ['x://x://…', 'a://'.repeat(16_500)],
    ['u:p@…', 'u:pp@'.repeat(13_200)],
    ['--k --k', '--key '.repeat(11_000)],
    ['basic', 'basic '.repeat(11_000)],
    ['password is password is …', 'password is '.repeat(5_500)],
    ['key "key "…', 'key "'.repeat(13_200)],
    ['token: "… with no quote', `token: "${'a '.repeat(33_000)}`],
    ['1. abandon 2. …', '1. abandon '.repeat(6_000)],
    ['abandon - abandon …', 'abandon - '.repeat(6_600)],
    ['pass pass pass …', 'pass '.repeat(13_200)],
    ['password: a password: a …', 'password: a '.repeat(5_500)],
    ['xxxx…token', `${'x'.repeat(66_000)}token: a`],
  ])('a 64 KiB adversarial line (%s) redacts in time that does not grow with the square of its length', { retry: 0 }, (_what, line) => {
    expect(line.length).toBeGreaterThan(64 * 1024 - 1024);
    let out = '';
    expect(cpuMs(() => (out = redact(line)))).toBeLessThan(CPU_LIMIT_MS);
    // At most twice the cap: a value of 1 to 9 characters becomes the 10 of `[redacted]`.
    expect(out.length).toBeLessThanOrEqual(2 * 4100);
  });

  it('a line over 4,000 characters is cut at a space, with a mark', () => {
    const out = redact(`${'word '.repeat(1000)}tail`);
    expect(out.endsWith(' … (line cut)')).toBe(true);
    expect(out).not.toContain('tail');
    expect(out.length).toBeLessThanOrEqual(4000 + 20);
  });
});

describe('redact, round 3 (PR 443\'s review)', () => {
  const pad = (n: number) => 'note '.repeat(Math.ceil(n / 5)).slice(0, n);

  it('1. the 4,000-character cut drops a seed phrase or a secret pair it splits', () => {
    const seed = redact(`${pad(3930)} ${SEED12} and more after it`);
    expect(seed.endsWith(' … (line cut)')).toBe(true);
    for (const w of SEED12.split(' ')) expect(seed).not.toMatch(new RegExp(`\\b${w}\\b`, 'u'));
    const pair = redact(`${pad(3985)} password: "my secret pass phrase that runs on past the cut"`);
    expect(pair).not.toContain('my secret');
    expect(pair).not.toContain('password: "my');
    expect(pair.endsWith(' … (line cut)')).toBe(true);
  });

  it('2. a quoted secret value is cut to its closing quote, or to the end of the line, however long', () => {
    const long = `${'word '.repeat(120)}${SHORT_PW}`;
    expect(redact(`password: "correct horse battery`)).toBe('password: [redacted]');
    expect(redact(`{"client_secret": "${long}", "kind": "x"}`)).toBe('{"client_secret": [redacted], "kind": "x"}');
    expect(redact(`{"client_secret": "${long}`)).not.toContain(SHORT_PW);
  });

  it.each([
    ['password hunter2', `password ${SHORT_PW} ok`, SHORT_PW],
    ['the password is …', `the password is ${SHORT_PW}`, SHORT_PW],
    ['the token was …', `the token was ${SHORT_TOK}.`, SHORT_TOK],
    ['a seed phrase split by dashes', SEED12.split(' ').join(' - '), 'absurd'],
    ['a numbered seed phrase', SEED12.split(' ').map((w, i) => `${i + 1}. ${w}`).join(' '), 'absurd'],
  ])('3. cuts %s', (_what, line, secret) => {
    expect(redact(line)).not.toContain(secret);
  });

  it('4. free text stays readable: step ids and status words before a colon, plain words after a secret-looking name', () => {
    const keep = [
      'FAILED at console-auth: wrangler deploy failed (exit 1)',
      'check passed: every piece of sandbox-dev runs 6576104a9541',
      'upload it with corepack pnpm env-secrets sandbox-dev --worker api',
      'auth pages 732c8273cdac, auth worker 732c8273cdac',
      'Success! Uploaded secret ADMIN_PASS',
      'gen-console-auth: wrote the file',
    ];
    for (const l of keep) expect(redact(l)).toBe(l);
    // A real password is often plain words: after PASS, PWD, SECRET, TOKEN or CRED names, after `=` and in quotes,
    // ordinary words are cut (the coordinator's check on PR 443).
    expect(redact('password: sunshine')).toBe('password: [redacted]');
    expect(redact('PASSWORD: correct horse battery staple')).toBe('PASSWORD: [redacted]');
    expect(redact('db_pass: monkey, user: app')).toBe('db_pass: [redacted], user: app');
    expect(redact('db_pass: monkey')).toBe('db_pass: [redacted]');
    // No exemption after PASS, PWD, SECRET, TOKEN or CRED names: grammar words, env names and placeholders are cut too.
    expect(redact('token: the Access token is missing from the request')).toBe('token: [redacted]');
    expect(redact('the token expired, so the page asked again')).toBe('the token [redacted], so the page asked again');
    expect(redact('the password is <password>')).toBe('the password is [redacted]');
    expect(redact('client_secret: sandbox-dev')).toBe('client_secret: [redacted]');
    // After KEY and AUTH names they stay.
    for (const l of ['the relayer key is not set', 'key: <placeholder>', 'auth: sandbox-dev']) expect(redact(l)).toBe(l);
    expect(redact('the token was sunshine')).toBe('the token was [redacted]');
    expect(redact('client_secret sunshine')).toBe('client_secret [redacted]');
    expect(redact('key=sunshine')).toBe('key=[redacted]');
    expect(redact('key: "sunshine"')).toBe('key: [redacted]');
    // Next to them a real secret is still cut.
    const mixed = redact(`FAILED at console-auth: wrangler said token: ${SHORT_TOK} and password ${SHORT_PW}`);
    expect(mixed).toContain('FAILED at console-auth: wrangler said token: [redacted]');
    expect(mixed).not.toContain(SHORT_TOK);
    expect(mixed).not.toContain(SHORT_PW);
  });

  it('plain-words.txt: sorted, unique, lowercase words only, none of them BIP-39', () => {
    const words = readFileSync(join(import.meta.dirname, '..', 'lib', 'plain-words.txt'), 'utf8').trim().split('\n');
    const bip = new Set(readFileSync(join(import.meta.dirname, '..', 'lib', 'bip39-english.txt'), 'utf8').trim().split('\n'));
    expect([...words].sort()).toEqual(words);
    expect(new Set(words).size).toBe(words.length);
    expect(words.every((w) => /^[a-z]{2,14}$/u.test(w) && !bip.has(w))).toBe(true);
  });
});

describe("redact: the bare words pass and passes are verdicts, not secret names (PR 530's review, L4)", () => {
  const SIGNER = 'hana-id-signer-dev1.testnet';
  it.each([
    'REFUSED: contracts/hana-signer changed since sandbox-dev-2026-12-11 (1 file) and no contract:verify pass is noted for this env. Upgrade the contract first',
    `REFUSED: contracts/hana-signer unchanged since sandbox-dev-2026-12-17, but no contract:verify pass shows ${SIGNER} runs this source's build`,
    `${SIGNER} runs code 11111111111111111111111111111111, not the Gf8V8qkz the noted contract:verify pass checked`,
    'the last contract:verify pass on sandbox-dev (2026-12-14T09:00:00.000Z, a build made at 48a92ee0e0e0) was for other contract source than this checkout\'s',
    `  - nothing owed: corepack pnpm contract:verify sandbox-dev (it only reads, and notes the pass)`,
    `  Code:            PASS  ${SIGNER} runs HFWuVq9J, the build contract:prepare made at 48a92ee0e0e0`,
    'every step passes cleanly',
    'Pass one',
  ])('keeps %s', (line) => {
    expect(redact(line)).toBe(line);
  });
  it.each([
    ['passphrase x', 'passphrase hunter2x9', 'hunter2x9'],
    ['password x', 'password hunter2x9', 'hunter2x9'],
    ['db_pass x', 'db_pass hunter2x9', 'hunter2x9'],
    ['DB_PASS x', 'export DB_PASS hunter2x9', 'hunter2x9'],
    ['pass=x', 'pass=hunter2x9', 'hunter2x9'],
    ['pass: x', 'pass: hunter2x9', 'hunter2x9'],
    ['--pass x', 'login --pass hunter2x9', 'hunter2x9'],
    ['passwd x', 'passwd hunter2x9', 'hunter2x9'],
    ['the password is x', 'the password is hunter2x9', 'hunter2x9'],
  ])('still cuts %s', (_what, line, secret) => {
    expect(redact(line)).not.toContain(secret);
  });
});
