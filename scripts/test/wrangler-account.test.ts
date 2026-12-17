// The real runners of the scripts that shell out to wrangler for the API's Cloudflare account (2026-12-09): each gives
// the child process CLOUDFLARE_ACCOUNT_ID from the manifest's `cloudflare.accountId`, refuses a shell naming another
// account, and adds nothing when the manifest names none. spawnSync is replaced: no test runs pnpm or wrangler.
import { type Manifest, loadEnv } from '@hana-id/env';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface Spawned {
  cmd: string;
  argv: string[];
  env: NodeJS.ProcessEnv | undefined;
}
const spawned: Spawned[] = [];
let answer = { status: 0, stdout: '', stderr: '' };

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawnSync: (cmd: string, argv: readonly string[], opts?: { env?: NodeJS.ProcessEnv }) => {
      spawned.push({ cmd, argv: [...argv], env: opts?.env });
      return { ...answer, pid: 1, output: [], signal: null };
    },
  };
});

const { defaultVaultKekDeps } = await import('../lib/vault-kek.ts');
const { defaultEmailIssuerDeps } = await import('../lib/email-issuer.ts');
const { defaultIdentityKeyDeps } = await import('../lib/identity-key.ts');
const { defaultPending } = await import('../lib/instant-signin-check.ts');
const { defaultEnvSecretsDeps } = await import('../lib/env-secrets.ts');
const { defaultUsageSetupDeps } = await import('../lib/usage-setup.ts');
const { apiSecretNames } = await import('../lib/deploy-check.ts');
const { d1Execute } = await import('../lib/d1.ts');
const { defaultListSecrets, requireWorkerOnAccount, safeTail, workerNotFound } = await import('../lib/cloudflare-account.ts');

const ACCOUNT = 'f0b1e2c42c3e5bd63992958a19d4abca';
const OTHER = 'ffffffffffffffffffffffffffffffff';
const sandbox = loadEnv('sandbox-dev');
const { accountId: _a, ...noAccountCloudflare } = sandbox.cloudflare;
const bare = { ...sandbox, cloudflare: noAccountCloudflare } as Manifest;

beforeEach(() => {
  spawned.length = 0;
  answer = { status: 0, stdout: '', stderr: '' };
  vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', '');
});
afterEach(() => vi.unstubAllEnvs());

const accountOf = (s: Spawned) => s.env?.CLOUDFLARE_ACCOUNT_ID;

describe("each wrangler runner names the manifest's account", () => {
  it('vault-kek, email-issuer and identity-key secret uploads run on the account their command worked out first', () => {
    const named = { CLOUDFLARE_ACCOUNT_ID: ACCOUNT };
    defaultVaultKekDeps().putSecret(sandbox, 'VAULT_KEK', 'v', named);
    defaultEmailIssuerDeps().putSecret(sandbox, 'EMAIL_SUB_KEY', 'v', named);
    const id = defaultIdentityKeyDeps();
    id.putSecret(sandbox, 'IDENTITY_SUB_KEY', 'v', named);
    id.putIssuerSecret!(sandbox, 'IDENTITY_SEAL_KEY', 'v', named);
    id.putSecretsBulk!(sandbox, { IDENTITY_AWS_ACCESS_KEY_ID: 'v', IDENTITY_AWS_SECRET_ACCESS_KEY: 'v' }, named);
    id.deleteSecret!(sandbox, 'IDENTITY_SIGNING_KEY_STANDBY', named);
    expect(spawned).toHaveLength(6);
    for (const s of spawned) {
      expect(s.argv.slice(0, 3)).toEqual(['exec', 'wrangler', 'secret']);
      expect(accountOf(s)).toBe(ACCOUNT);
    }
  });

  it("check-instant-signin --d1's migrations list", () => {
    answer = { status: 0, stdout: '✅ No migrations to apply!', stderr: '' };
    expect(defaultPending(sandbox)).toEqual([]);
    expect(spawned[0]!.argv).toContain('migrations');
    expect(accountOf(spawned[0]!)).toBe(ACCOUNT);
  });

  it('env-secrets and usage-setup pass on what they are given', () => {
    defaultEnvSecretsDeps().spawn(['exec', 'wrangler', 'secret', 'put', 'X'], { cwd: '/tmp', input: 'v', env: { CLOUDFLARE_ACCOUNT_ID: ACCOUNT } });
    defaultUsageSetupDeps(() => Promise.reject(new Error('no db')), () => ({}) as never).wrangler(['secret', 'put', 'USER_ID_KEY'], 'v', { CLOUDFLARE_ACCOUNT_ID: ACCOUNT });
    expect(spawned.map(accountOf)).toEqual([ACCOUNT, ACCOUNT]);
  });

  it("deploy-check's pnpm runner (the API's secret names) and the admin CLI's d1Execute --remote", () => {
    answer = { status: 0, stdout: '[{"name":"VAULT_KEK","type":"secret_text"}]', stderr: '' };
    expect(apiSecretNames(sandbox, undefined, {}, () => true)).toEqual(['VAULT_KEK']);
    answer = { status: 0, stdout: '[{"results":[{"n":1}],"success":true}]', stderr: '' };
    expect(d1Execute(sandbox, 'SELECT 1 AS n', { remote: true }, { env: {}, requireConfig: () => undefined })).toEqual([{ n: 1 }]);
    expect(d1Execute(sandbox, 'SELECT 1 AS n', { remote: false }, { env: {}, requireConfig: () => undefined })).toEqual([{ n: 1 }]);
    // The local run adds no account: wrangler inherits the shell's (stubbed empty here), its log settings pinned (PR 528).
    expect(spawned.map(accountOf)).toEqual([ACCOUNT, ACCOUNT, '']);
    expect(spawned[0]!.env?.WRANGLER_SEND_METRICS).toBe('false');
  });

  it("the Worker-on-its-account check's default runner: names only, on the account given, its status and (on a failure) what wrangler said", () => {
    answer = { status: 0, stdout: '[{"name":"VAULT_KEK","type":"secret_text"}]', stderr: '' };
    expect(defaultListSecrets('hana-id-api-sandbox-dev', '/tmp', { CLOUDFLARE_ACCOUNT_ID: ACCOUNT })).toEqual({ status: 0, output: '' });
    answer = { status: 1, stdout: '', stderr: 'This Worker does not exist on your account' };
    expect(defaultListSecrets('hana-id-api-sandbox-dev', '/tmp', { CLOUDFLARE_ACCOUNT_ID: ACCOUNT })).toEqual({ status: 1, output: '\nThis Worker does not exist on your account' });
    expect(spawned[0]!.argv).toEqual(['exec', 'wrangler', 'secret', 'list', '--name', 'hana-id-api-sandbox-dev', '--format', 'json']);
    expect(spawned.map(accountOf)).toEqual([ACCOUNT, ACCOUNT]);
  });

  it('a manifest without cloudflare.accountId: nothing added (the shell or the login decides, as before)', () => {
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', OTHER);
    defaultVaultKekDeps().putSecret(bare, 'VAULT_KEK', 'v', {});
    defaultIdentityKeyDeps().putSecret(bare, 'IDENTITY_SUB_KEY', 'v', {});
    defaultPending(bare);
    expect(spawned.map(accountOf)).toEqual([OTHER, OTHER, OTHER]);
  });

  it('a shell CLOUDFLARE_ACCOUNT_ID naming another account: refused, nothing run (the upload commands refuse it up front: their own tests)', () => {
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', OTHER);
    expect(() => defaultPending(sandbox)).toThrow(/names another Cloudflare account/u);
    expect(spawned).toEqual([]);
  });
});

// PR 273's re-check: "no Worker on this account" only when wrangler says so; anything else is "couldn't check".
describe("the Worker-on-its-account check's reasons", () => {
  const W = 'hana-id-api-sandbox-dev';
  // wrangler 4.172.1's words for a Worker the account doesn't have (`secret list`), as it prints them: in colour.
  const NOT_FOUND = `\u001b[31m✘ \u001b[41;31m[\u001b[41;97mERROR\u001b[41;31m]\u001b[0m \u001b[1mWorker "${W}" not found.\u001b[0m\n\n  If this is a new Worker, run \`wrangler deploy\` first to create it.\n  Otherwise, check that the Worker name is correct and you're logged into the right account.\n`;
  const check = (output: string, newWorker = false) => () =>
    requireWorkerOnAccount({ worker: W, cwd: '/tmp', account: { CLOUDFLARE_ACCOUNT_ID: ACCOUNT }, field: 'envs/sandbox-dev.json cloudflare.accountId', newWorker, list: () => ({ status: 1, output }) });
  const messageOf = (f: () => void): string => {
    try {
      f();
    } catch (e) {
      return (e as Error).message;
    }
    return '';
  };

  it('recognises wrangler\'s "not found", in colour or plain, with an env, and not for another Worker', () => {
    expect(workerNotFound(NOT_FOUND, W)).toBe(true);
    expect(workerNotFound(`✘ [ERROR] Worker "${W}" (env: production) not found.`, W)).toBe(true);
    expect(workerNotFound(`worker  "${W}"\nnot found`, W)).toBe(true);
    expect(workerNotFound('✘ [ERROR] Worker "hana-id-issuer-sandbox-dev" not found.', W)).toBe(false);
    expect(workerNotFound(`Worker "${W}x" not found.`, W)).toBe(false);
    expect(workerNotFound('✘ [ERROR] Not logged in.', W)).toBe(false);
  });

  it('"not found": a probably wrong id; check it first (wrangler whoami), --new-worker only for a Worker not deployed there yet', () => {
    const msg = messageOf(check(NOT_FOUND));
    expect(msg).toContain(`no Worker ${W} on account ${ACCOUNT}: wrong envs/sandbox-dev.json cloudflare.accountId?`);
    expect(msg).toMatch(/First check the id: `wrangler whoami` lists your accounts\. Only if the Worker really isn't deployed there yet .* --new-worker/u);
    expect(msg).toContain(`Worker "${W}" not found.`);
    expect(msg).not.toContain('\u001b');
    expect(check(NOT_FOUND, true)).not.toThrow();
  });

  it('any other failure: "couldn\'t check (login or network?)", wrangler\'s last lines, no --new-worker', () => {
    const msg = messageOf(check('\u001b[31m✘ [ERROR]\u001b[0m A request to the Cloudflare API (/accounts/x/workers/scripts/y/secrets) failed.\n  fetch failed\n'));
    expect(msg).toContain(`couldn't check that Worker ${W} is on account ${ACCOUNT} (login or network, or an account id this login can't open: check it with \`wrangler whoami\`)`);
    expect(msg).toContain('fetch failed');
    expect(msg).toContain('Nothing was written or uploaded.');
    expect(msg).not.toContain('new-worker');
    expect(messageOf(check(''))).toMatch(/couldn't check .*\(exit 1\)\. Nothing was written or uploaded\.$/u);
  });

  it("an account id this login can't open (a mistyped id, or an account it isn't a member of): \"couldn't check\", pointing at wrangler whoami, no --new-worker", () => {
    // wrangler's answer then is Cloudflare's authentication error, not "not found".
    const msg = messageOf(check('✘ [ERROR] A request to the Cloudflare API (/accounts/x/workers/scripts/y/secrets) failed.\n  Authentication error [code: 10000]\n'));
    expect(msg).toContain("an account id this login can't open: check it with `wrangler whoami`");
    expect(msg).toContain('Authentication error [code: 10000]');
    expect(msg).not.toContain('new-worker');
  });

  it('shows nothing that could be a credential: header, bearer or token lines are left out, long opaque runs cut', () => {
    // A token's shape, made at run time (no secret-like literal in the repo).
    const token = 'aB3'.repeat(16);
    const output = [
      'Authorization: Bearer x',
      `CLOUDFLARE_API_TOKEN=${token}`,
      'cookie: session=1',
      `Invalid request ${token} for this account`,
      'password: hunter2',
      '✘ [ERROR] Authentication error [code: 10000]',
    ].join('\n');
    const msg = messageOf(check(output));
    expect(msg).not.toContain(token);
    expect(msg).not.toMatch(/bearer|cookie|hunter2|API_TOKEN/iu);
    expect(msg).toContain('Invalid request … for this account');
    expect(msg).toContain('Authentication error [code: 10000]');
    expect(safeTail('a\nb\nc\nd\ne\nf')).toEqual(['c', 'd', 'e', 'f']);
    expect(safeTail(`x${'y'.repeat(300)}`.replace(/y/gu, 'y '))[0]!.length).toBeLessThanOrEqual(200);
  });
});
