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
const { defaultListSecrets } = await import('../lib/cloudflare-account.ts');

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
    expect(spawned.map(accountOf)).toEqual([ACCOUNT, ACCOUNT, undefined]);
    expect(spawned[0]!.env?.WRANGLER_SEND_METRICS).toBe('false');
  });

  it("the Worker-on-its-account check's default runner: names only, on the account given, its exit status", () => {
    answer = { status: 0, stdout: '[]', stderr: '' };
    expect(defaultListSecrets('hana-id-api-sandbox-dev', '/tmp', { CLOUDFLARE_ACCOUNT_ID: ACCOUNT })).toBe(0);
    answer = { status: 1, stdout: '', stderr: 'This Worker does not exist on your account' };
    expect(defaultListSecrets('hana-id-api-sandbox-dev', '/tmp', { CLOUDFLARE_ACCOUNT_ID: ACCOUNT })).toBe(1);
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
