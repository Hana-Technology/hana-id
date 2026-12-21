// Every wrangler child the scripts spawn gets wrangler's log settings pinned (PR 528's security review, M2):
// WRANGLER_LOG_SANITIZE=false in the shell would make wrangler copy each request body, a `secret put`'s value
// included, to its log file. The commands that send a secret's value also write no log file (WRANGLER_WRITE_LOGS).
// spawnSync is replaced here so nothing runs; the runners that use spawn run a real `node -e` that reports its env.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => [] as { cmd: string; env: NodeJS.ProcessEnv | undefined }[]);
vi.mock('node:child_process', async (actual) => {
  const real = await actual<typeof import('node:child_process')>();
  return {
    ...real,
    spawnSync: (cmd: string, _args: readonly string[], opts: { env?: NodeJS.ProcessEnv } = {}) => {
      calls.push({ cmd, env: opts.env });
      return { status: 0, signal: null, stdout: '[]', stderr: '', output: [], pid: 0 };
    },
  };
});

// The spawners check the .env files of the app folder they run wrangler in: this checkout's are never read (dotenv-fs.ts).
vi.mock('node:fs', async (importOriginal) => (await import('./dotenv-fs.ts')).dotEnvFs(importOriginal));

const { shownDotEnv, wranglerChildEnv, wranglerSecretEnv } = await import('@hana-id/env/wrangler-env');
const { repoRoot } = await import('@hana-id/env');
const { wranglerEnv } = await import('@hana-id/env/local-build');
const { requireMigrations } = await import('../../packages/env/src/require-migrations.ts');
const { defaultEnvSecretsDeps, defaultSecretNames } = await import('../lib/env-secrets.ts');
const { defaultEmailIssuerDeps } = await import('../lib/email-issuer.ts');
const { defaultVaultKekDeps } = await import('../lib/vault-kek.ts');
const { defaultIdentityKeyDeps } = await import('../lib/identity-key.ts');
const { defaultUsageSetupDeps } = await import('../lib/usage-setup.ts');
const { defaultListSecrets } = await import('../lib/cloudflare-account.ts');
const { defaultPnpm, defaultWrangler } = await import('../lib/deploy-check.ts');
const { defaultPending } = await import('../lib/instant-signin-check.ts');
const { defaultIssuerD1Deps } = await import('../lib/d1.ts');
const { defaultD1MoveDeps } = await import('../lib/d1-move.ts');
const { spawnRunner, terminalRunner } = await import('../lib/deploy-env.ts');
const { spawnCapture } = await import('../lib/deploy-prepare.ts');

// A manifest with only what the spawners read.
const M = {
  name: 'sandbox-x',
  cloudflare: { workerName: 'hana-id-api-x', d1Name: 'hana-id-x' },
  emailIssuer: { cloudflare: { workerName: 'hana-id-issuer-x' } },
} as unknown as Parameters<ReturnType<typeof defaultVaultKekDeps>['putSecret']>[0];

const last = () => calls.at(-1)!.env!;

// The folder the spawners are pointed at, empty: they list it for wrangler's .env files (wranglerChildEnv). Not the
// shared tmpdir() itself, which can hold hundreds of thousands of entries (a second or more to list, past the 5 s test
// timeout under load) and any process's `.env`.
const empty = mkdtempSync(join(tmpdir(), 'wrangler-child-env-cwd-'));
// Removed when the worker exits, not in afterAll: spawnRunner opens its log (`never.log` here) with a write stream
// that may open after the last test ends, and a folder removed under it is an uncaught ENOENT.
process.once('exit', () => rmSync(empty, { recursive: true, force: true }));

beforeEach(() => {
  calls.length = 0;
  vi.stubEnv('WRANGLER_LOG_SANITIZE', 'false');
  vi.stubEnv('WRANGLER_WRITE_LOGS', 'true');
});
afterEach(() => vi.unstubAllEnvs());

describe('the helper', () => {
  it('pins WRANGLER_LOG_SANITIZE over the base and the command own; the secret form also turns the log file off', () => {
    expect(wranglerChildEnv({ WRANGLER_LOG_SANITIZE: 'false', A: '1' }, { WRANGLER_LOG_SANITIZE: 'false', B: '2' })).toEqual({ WRANGLER_LOG_SANITIZE: 'true', A: '1', B: '2' });
    expect(wranglerSecretEnv({ WRANGLER_WRITE_LOGS: 'true' }, { C: '3' })).toEqual({ WRANGLER_WRITE_LOGS: 'false', WRANGLER_LOG_SANITIZE: 'true', C: '3' });
    expect(wranglerEnv({ WRANGLER_LOG_SANITIZE: 'false', CLOUDFLARE_ENV: 'x' })).toEqual({ WRANGLER_LOG_SANITIZE: 'true' });
  });
});

describe('the secret uploaders: no log file, sanitized logs', () => {
  const secret = (env: NodeJS.ProcessEnv) => {
    expect(env.WRANGLER_LOG_SANITIZE).toBe('true');
    expect(env.WRANGLER_WRITE_LOGS).toBe('false');
  };
  it('env-secrets (secret put)', () => {
    defaultEnvSecretsDeps().spawn(['exec', 'wrangler', 'secret', 'put', 'X'], { cwd: empty, input: 'v', env: { CLOUDFLARE_ACCOUNT_ID: 'a' } });
    secret(last());
    expect(last().CLOUDFLARE_ACCOUNT_ID).toBe('a');
  });
  it('email-issuer (secret put)', () => {
    defaultEmailIssuerDeps().putSecret(M, 'ISSUER_SIGNING_KEY' as never, 'v', {});
    secret(last());
  });
  it('vault-kek (secret put)', () => {
    defaultVaultKekDeps().putSecret(M, 'VAULT_KEK' as never, 'v', {});
    secret(last());
  });
  it('identity-key (secret put, the issuer secret put, secret bulk)', () => {
    const d = defaultIdentityKeyDeps();
    d.putSecret(M, 'IDENTITY_SIGNING_KEY' as never, 'v', {});
    secret(last());
    d.putIssuerSecret!(M, 'IDENTITY_SIGNING_KEY' as never, 'v', {});
    secret(last());
    d.putSecretsBulk!(M, { A: 'v' } as never, {});
    secret(last());
  });
  it('usage-setup (every wrangler call: a Hyperdrive connection string or a secret)', () => {
    const d = defaultUsageSetupDeps((() => undefined) as never, (() => undefined) as never);
    d.wrangler(['secret', 'put', 'X'], 'v');
    secret(last());
    d.wrangler(['hyperdrive', 'list'], undefined, { CLOUDFLARE_ACCOUNT_ID: 'a' });
    secret(last());
  });
});

describe('the other wrangler children: sanitized logs', () => {
  const pinned = (env: NodeJS.ProcessEnv) => expect(env.WRANGLER_LOG_SANITIZE).toBe('true');
  it('env-secrets (secret list)', () => {
    defaultSecretNames('w', empty, {});
    pinned(last());
  });
  it('cloudflare-account (secret list)', () => {
    defaultListSecrets('w', empty, {});
    pinned(last());
  });
  it('deploy-check (wrangler reads, pnpm reads)', () => {
    defaultWrangler('api', ['whoami'], {});
    pinned(last());
    defaultPnpm(empty, ['exec', 'wrangler', 'whoami']);
    pinned(last());
  });
  it('instant-signin-check (migrations list)', () => {
    defaultPending(M as never);
    pinned(last());
  });
  it('d1 (the issuer database, private)', () => {
    defaultIssuerD1Deps().wrangler(['d1', 'list']);
    pinned(last());
    expect(last().WRANGLER_WRITE_LOGS).toBe('false');
  });
  it('d1-move', () => {
    defaultD1MoveDeps().wrangler(['d1', 'list'], {});
    pinned(last());
  });
  it('require-migrations', () => {
    requireMigrations({ configPath: join(empty, 'wrangler.json'), config: { d1_databases: [{ binding: 'DB', database_name: 'db' }] }, binding: 'DB', required: '0001_x.sql', exists: () => true, env: { WRANGLER_LOG_SANITIZE: 'false' } });
    pinned(last());
  });
});

describe('the deploy runners (real spawn)', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'wrangler-child-env-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const report = (file: string) => ({ argv: [process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(file)}, String(process.env.WRANGLER_LOG_SANITIZE))`], env: {} });
  const env = { PATH: process.env.PATH, WRANGLER_LOG_SANITIZE: 'false' };

  it('deploy-env spawnRunner', async () => {
    const f = join(dir, 'a');
    await spawnRunner(report(f), join(dir, 'log'), { env, stdin: 'ignore', quiet: true });
    expect(readFileSync(f, 'utf8')).toBe('true');
  });
  it('deploy-env terminalRunner', async () => {
    const f = join(dir, 'b');
    await terminalRunner(report(f), join(dir, 'log2'), { env, useScript: false, stdio: 'ignore' });
    expect(readFileSync(f, 'utf8')).toBe('true');
  });
  it('deploy-prepare spawnCapture', async () => {
    const f = join(dir, 'c');
    await spawnCapture(report(f), { show: false }, { env });
    expect(readFileSync(f, 'utf8')).toBe('true');
  });
});

// D1159 (the Tech Lead's option A, 2026-12-17): wrangler's settings that send its API calls, or the login and its
// token, elsewhere. Listed by hand, so dropping one from WRANGLER_ENDPOINT_REFUSED fails a case.
const ENDPOINTS = ['CLOUDFLARE_API_BASE_URL', 'CF_API_BASE_URL', 'WRANGLER_TOKEN_URL', 'WRANGLER_AUTH_DOMAIN', 'WRANGLER_AUTH_URL', 'WRANGLER_API_ENVIRONMENT', 'CLOUDFLARE_COMPLIANCE_REGION'] as const;
const VALUE = 'https://u:endpoint-secret-42@elsewhere.example';
const refusal = (name: string, where: string) => `${name} is set (${where}): it sends wrangler's API calls or login elsewhere; unset it and run again.`;
/** The message `f` throws (or its promise rejects with); fails the test when it doesn't. */
async function thrown(f: () => unknown): Promise<string> {
  try {
    await f();
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error('expected a refusal');
}

describe("wrangler's endpoint settings: every wrangler child refuses them (D1159)", () => {
  it('the list is exactly these seven', async () => {
    const { WRANGLER_ENDPOINT_REFUSED } = await import('@hana-id/env/wrangler-env');
    expect([...WRANGLER_ENDPOINT_REFUSED].sort()).toEqual([...ENDPOINTS].sort());
  });

  it.each(ENDPOINTS)('%s in the base, the command own or a .env file in its folder: refused by name, never shown', async (name) => {
    for (const f of [() => wranglerChildEnv({ [name]: VALUE }), () => wranglerChildEnv({}, { [name]: VALUE }), () => wranglerSecretEnv({ [name]: VALUE }), () => wranglerChildEnv({ [name]: '' })]) {
      const message = await thrown(f);
      expect(message).toBe(refusal(name, 'in the shell'));
      expect(message).not.toContain('endpoint-secret-42');
    }
    const dir = mkdtempSync(join(tmpdir(), 'wrangler-endpoint-'));
    try {
      writeFileSync(join(dir, '.env.local'), `OTHER=1\nexport ${name} = ${VALUE}\n`);
      const message = await thrown(() => wranglerSecretEnv({ PATH: '/bin' }, {}, dir));
      // Named by the file, never its absolute path (outside the repo: its name alone; inside: repo-relative).
      expect(message).toBe(refusal(name, 'in .env.local'));
      expect(message).not.toContain(dir);
      expect(message).not.toContain('endpoint-secret-42');
      // A file wrangler doesn't load (no --env is ever passed) is no refusal.
      rmSync(join(dir, '.env.local'));
      writeFileSync(join(dir, '.env.example'), `${name}=${VALUE}\n`);
      writeFileSync(join(dir, '.env.production'), `${name}=${VALUE}\n`);
      expect(wranglerChildEnv({}, {}, dir)).toEqual({ WRANGLER_LOG_SANITIZE: 'true' });
      // Without the folder, the file isn't read (the entry points scan the app folders themselves).
      expect(wranglerChildEnv({ PATH: '/bin' })).toEqual({ PATH: '/bin', WRANGLER_LOG_SANITIZE: 'true' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a .env or .env.local that can't be read (no permission, a folder, a broken link) is refused; one setting other names is fine", () => {
    const dir = mkdtempSync(join(tmpdir(), 'wrangler-endpoint-'));
    const unreadable = (file: string) => `${file} can't be read, so it can't be checked for wrangler's endpoint settings: make it a readable file, or remove it, and run again.`;
    try {
      writeFileSync(join(dir, '.env'), 'CLOUDFLARE_API_TOKEN=t\n# WRANGLER_AUTH_URL=commented\n');
      expect(wranglerChildEnv({}, {}, dir)).toEqual({ WRANGLER_LOG_SANITIZE: 'true' });
      chmodSync(join(dir, '.env'), 0o000);
      expect(() => wranglerChildEnv({}, {}, dir)).toThrow(unreadable('.env'));
      chmodSync(join(dir, '.env'), 0o600);
      mkdirSync(join(dir, '.env.local'));
      expect(() => wranglerChildEnv({}, {}, dir)).toThrow(unreadable('.env.local'));
      rmSync(join(dir, '.env.local'), { recursive: true });
      symlinkSync(join(dir, 'nowhere'), join(dir, '.env.local'));
      expect(() => wranglerChildEnv({}, {}, dir)).toThrow(unreadable('.env.local'));
      // A file inside the repo is named repo-relative.
      expect(shownDotEnv(join(repoRoot, 'apps', 'api', '.env'))).toBe('apps/api/.env');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // Each spawner, with a different name in the shell: refused before anything is spawned.
  const spawners: [string, () => unknown][] = [
    ['env-secrets (secret put)', () => defaultEnvSecretsDeps().spawn(['exec', 'wrangler', 'secret', 'put', 'X'], { cwd: empty, input: 'v', env: {} })],
    ['email-issuer (secret put)', () => defaultEmailIssuerDeps().putSecret(M, 'ISSUER_SIGNING_KEY' as never, 'v', {})],
    ['vault-kek (secret put)', () => defaultVaultKekDeps().putSecret(M, 'VAULT_KEK' as never, 'v', {})],
    ['identity-key (secret put)', () => defaultIdentityKeyDeps().putSecret(M, 'IDENTITY_SIGNING_KEY' as never, 'v', {})],
    ['identity-key (secret bulk)', () => defaultIdentityKeyDeps().putSecretsBulk!(M, { A: 'v' } as never, {})],
    ['usage-setup (wrangler)', () => defaultUsageSetupDeps((() => undefined) as never, (() => undefined) as never).wrangler(['secret', 'put', 'X'], 'v')],
    ['env-secrets (secret list)', () => defaultSecretNames('w', empty, {})],
    ['cloudflare-account (secret list)', () => defaultListSecrets('w', empty, {})],
    ['deploy-check (wrangler)', () => defaultWrangler('api', ['whoami'], {})],
    ['deploy-check (pnpm)', () => defaultPnpm(empty, ['exec', 'wrangler', 'whoami'])],
    ['instant-signin-check', () => defaultPending(M as never)],
    ['d1 (issuer database)', () => defaultIssuerD1Deps().wrangler(['d1', 'list'])],
    ['d1-move', () => defaultD1MoveDeps().wrangler(['d1', 'list'], {})],
    ['require-migrations', () => requireMigrations({ configPath: join(empty, 'wrangler.json'), config: { d1_databases: [{ binding: 'DB', database_name: 'db' }] }, binding: 'DB', required: '0001_x.sql', exists: () => true, env: { WRANGLER_AUTH_URL: VALUE } })],
    ['wranglerEnv (the stamped deploy)', () => wranglerEnv({ WRANGLER_AUTH_URL: VALUE })],
    ['deploy-env spawnRunner', () => spawnRunner({ argv: [process.execPath, '-e', ''], env: {} }, join(empty, 'never.log'), { env: { WRANGLER_AUTH_URL: VALUE }, stdin: 'ignore', quiet: true })],
    ['deploy-env terminalRunner', () => terminalRunner({ argv: [process.execPath, '-e', ''], env: {} }, join(empty, 'never.log'), { env: { WRANGLER_AUTH_URL: VALUE }, useScript: false, stdio: 'ignore' })],
    ['deploy-prepare spawnCapture', () => spawnCapture({ argv: [process.execPath, '-e', ''], env: {} }, { show: false }, { env: { WRANGLER_AUTH_URL: VALUE } })],
  ];
  it.each(spawners.map(([what, f], i) => [what, f, ENDPOINTS[i % ENDPOINTS.length]!] as const))('%s', async (_what, f, name) => {
    vi.stubEnv(name, VALUE);
    const message = await thrown(f);
    expect(message).toMatch(/is set \(in the shell\): it sends wrangler's API calls or login elsewhere/u);
    expect(message).not.toContain('endpoint-secret-42');
    expect(calls).toEqual([]);
  });
});
