// env-secrets against a temp root with .secrets/<env>/ and generated configs, and a mocked spawn: the inventory, a
// missing file listed (never invented), the --yes gate, the account checks, the argv/cwd/stdin of each upload, and
// that no value ever reaches the output.
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KeyPair } from '@near-js/crypto';
import { type Manifest, loadEnv, p256Thumbprint, rsaJwkThumbprint } from '@hana-id/env';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CliError } from '../lib/cli.ts';
import { DRY_RUN_LINE, type EnvSecretsDeps, configProblem, envSecrets, secretInventory, workerSecretNames, workerTargets } from '../lib/env-secrets.ts';
import { evmKeyAddress } from '../lib/evm-relay-keys.ts';
import { sponsorFixture } from '../../packages/env/src/evm-sponsor.fixture.ts';

const ACCOUNT = '0123456789abcdef0123456789abcdef';
const WATCHDOG_ACCOUNT = 'fedcba9876543210fedcba9876543210';

function rsa() {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, publicExponent: 65537 });
  const jwk = privateKey.export({ format: 'jwk' }) as Record<string, string>;
  return { jwk, kid: rsaJwkThumbprint({ n: jwk.n!, e: jwk.e! }) };
}
function p256() {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = privateKey.export({ format: 'jwk' }) as { kty: 'EC'; crv: 'P-256'; x: string; y: string; d: string };
  return { jwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d }, kid: p256Thumbprint(jwk) };
}

const issuerKey = rsa();
const identity = p256();
// sandbox-dev without its dashboard blocks (it has them since M4, D414): these tests are about an env without a dashboard.
const { console: _console, files: _files, admin: _admin, usage: _usage, email: _email, ownerGrantDelayMs: _ownerGrant, ...sandboxBare } = loadEnv('sandbox-dev');
const base = sandboxBare as Manifest;
/** sandbox-dev on a new main account, its watchdog on its own, with keys this test generates. */
const m: Manifest = {
  ...base,
  name: 'sandbox-mv',
  cloudflare: { ...base.cloudflare, accountId: ACCOUNT },
  watchdog: { ...base.watchdog!, cloudflare: { ...base.watchdog!.cloudflare, accountId: WATCHDOG_ACCOUNT } },
  identityToken: { ...base.identityToken!, signer: { kind: 'worker-secret', activeKid: identity.kid } },
  emailIssuer: { ...base.emailIssuer!, signer: { kind: 'worker-secret', activeKid: issuerKey.kid } },
} as Manifest;

let root: string;
let out: string[];
let spawned: { argv: string[]; cwd: string; input: string; env: Readonly<Record<string, string>> }[];
let namesEnv: Readonly<Record<string, string>>[] = [];
let failName: string | null;
let apiNames: string[] | Error = [];
const values: string[] = [];

const deps = (env: Record<string, string | undefined> = {}): EnvSecretsDeps => ({
  spawn: (argv, opts) => {
    spawned.push({ argv, ...opts });
    return { status: argv[4] === failName ? 1 : 0 };
  },
  log: (l) => out.push(l),
  secretNames: (_w, _c, env) => {
    namesEnv.push(env);
    if (apiNames instanceof Error) throw apiNames;
    return apiNames;
  },
  // Never the real wrangler: the Worker-on-its-account check sees what the names list would.
  listSecrets: (_w, _c, env) => {
    namesEnv.push(env);
    return apiNames instanceof Error ? { status: 1, output: apiNames.message } : { status: 0, output: '' };
  },
  root,
  loadManifest: (name) => {
    expect(name).toBe(m.name);
    return m;
  },
  env,
});
const run = (argv: string[], env?: Record<string, string | undefined>) => envSecrets([m.name, ...argv], deps(env));

const secret = (name: string, content: string, mode = 0o600) => {
  const p = join(root, '.secrets', m.name, name);
  writeFileSync(p, content, { mode });
  chmodSync(p, mode);
  values.push(content.trim());
  return p;
};
const b64 = () => randomBytes(32).toString('base64');
const ed = () => KeyPair.fromRandom('ed25519').toString();
const config = (dir: string, name: string, accountId?: string) => {
  mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, dir, 'wrangler.jsonc'), `// Generated\n${JSON.stringify({ name, ...(accountId ? { account_id: accountId } : {}) })}\n`);
};

/** Every source file sandbox-mv's API, issuer and watchdog need. */
function seedAll(): void {
  secret('relayer-keys.json', JSON.stringify([ed(), ed()]));
  secret('owner-relayer-keys.json', JSON.stringify([ed()]));
  const updater = ed();
  writeFileSync(join(root, '.secrets', m.name, 'keys-updater.json'), JSON.stringify({ account_id: m.signer, public_key: 'ed25519:x', private_key: updater }), { mode: 0o600 });
  values.push(updater);
  secret('vault-kek', `1:${b64()}`);
  secret('identity-signing-key.json', JSON.stringify(identity.jwk));
  values.push(identity.jwk.d);
  secret('identity-sub-key', b64());
  secret('user-id-key', b64());
  secret('email-issuer-signing-key.json', JSON.stringify(issuerKey.jwk));
  values.push(issuerKey.jwk.d!, issuerKey.jwk.p!);
  for (const f of ['email-sub-key', 'email-code-key', 'email-rl-key']) secret(f, `${b64()}\n`);
  secret('email-issuer-sendgrid-key', `SG.${'a'.repeat(22)}.${'b'.repeat(43)}`);
  const wd = {
    WATCHDOG_KEY: KeyPair.fromRandom('ed25519').toString(),
    WATCHDOG_STATUS_TOKEN: 't'.repeat(40),
    SENDGRID_API_KEY: `SG.${'c'.repeat(22)}.${'d'.repeat(43)}`,
    SLACK_WEBHOOK_URL: 'https://hooks.slack.com/services/T0/B0/xyz',
    NTFY_TOPIC_URL: 'https://ntfy.sh/abcdefghijklmnopqrst',
    HEARTBEAT_URL: 'https://hc-ping.com/uuid',
  };
  secret('watchdog-secrets.json', JSON.stringify(wd));
  values.push(...Object.values(wd));
  config('apps/api', m.cloudflare.workerName, ACCOUNT);
  config('apps/email-issuer', m.emailIssuer!.cloudflare.workerName, ACCOUNT);
  config('apps/watchdog', m.watchdog!.cloudflare.workerName, WATCHDOG_ACCOUNT);
}

const expectNoValuePrinted = () => {
  const text = out.join('\n');
  for (const v of values) expect(text).not.toContain(v);
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hana-env-secrets-'));
  mkdirSync(join(root, '.secrets', m.name), { recursive: true, mode: 0o700 });
  out = [];
  spawned = [];
  namesEnv = [];
  apiNames = [];
  failName = null;
  values.length = 0;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('env-secrets: the inventory', () => {
  it("lists each Worker's secrets and sources, the API's on its own account and the watchdog's on the watchdog's", () => {
    seedAll();
    run([]);
    const text = out.join('\n');
    expect(text).toContain(`Worker ${m.cloudflare.workerName} (apps/api; account ${ACCOUNT}):`);
    expect(text).toContain(`Worker ${m.watchdog!.cloudflare.workerName} (apps/watchdog; account ${WATCHDOG_ACCOUNT}):`);
    for (const line of [
      `RELAYER_KEYS <- .secrets/${m.name}/relayer-keys.json: ok`,
      `OWNER_RELAYER_KEYS <- .secrets/${m.name}/owner-relayer-keys.json: ok`,
      `KEYS_UPDATER_KEY <- .secrets/${m.name}/keys-updater.json (private_key): ok`,
      `VAULT_KEK <- .secrets/${m.name}/vault-kek: ok`,
      `IDENTITY_SIGNING_KEY <- .secrets/${m.name}/identity-signing-key.json: ok (active kid ${identity.kid}`,
      `IDENTITY_SUB_KEY <- .secrets/${m.name}/identity-sub-key: ok`,
      `USER_ID_KEY <- .secrets/${m.name}/user-id-key: ok`,
      `ISSUER_SIGNING_KEY <- .secrets/${m.name}/email-issuer-signing-key.json: ok (active kid ${issuerKey.kid})`,
      `EMAIL_SUB_KEY <- .secrets/${m.name}/email-sub-key: ok`,
      `EMAIL_CODE_KEY <- .secrets/${m.name}/email-code-key: ok`,
      `EMAIL_RL_KEY <- .secrets/${m.name}/email-rl-key: ok`,
      `SENDGRID_API_KEY <- .secrets/${m.name}/email-issuer-sendgrid-key: ok`,
      `WATCHDOG_KEY <- .secrets/${m.name}/watchdog-secrets.json (WATCHDOG_KEY): ok`,
      `NTFY_TOPIC_URL <- .secrets/${m.name}/watchdog-secrets.json (NTFY_TOPIC_URL): ok`,
      `NTFY_TOKEN <- .secrets/${m.name}/watchdog-secrets.json (NTFY_TOKEN): not set (optional)`,
    ]) {
      expect(text).toContain(line);
    }
    expect(text).not.toContain('VAULT_KEK_PREVIOUS');
    expect(out.at(-1)).toBe(DRY_RUN_LINE);
    expect(spawned).toEqual([]);
    expectNoValuePrinted();
  });

  it('lists a missing file as MISSING, never invents it, and a malformed or readable one as INVALID', () => {
    seedAll();
    rmSync(join(root, '.secrets', m.name, 'vault-kek'));
    secret('identity-sub-key', 'zz!!-bad-subkey-zz');
    secret('relayer-keys.json', JSON.stringify([ed()]), 0o644);
    run([]);
    const text = out.join('\n');
    expect(text).toContain(`VAULT_KEK <- .secrets/${m.name}/vault-kek: MISSING`);
    expect(text).toMatch(/IDENTITY_SUB_KEY <- .*: INVALID \(.*is not base64 of 32 bytes\)/u);
    expect(text).toMatch(/RELAYER_KEYS <- .*: INVALID \(.*must be 0600/u);
    expect(text).toContain('3 required secret(s) missing or invalid: api RELAYER_KEYS, api VAULT_KEK, api IDENTITY_SUB_KEY.');
    expectNoValuePrinted();
  });

  it('the identity key goes back into the slot identity-slots.json names; a key of another kid is refused', () => {
    seedAll();
    secret('identity-slots.json', JSON.stringify({ IDENTITY_SIGNING_KEY: null, IDENTITY_SIGNING_KEY_STANDBY: identity.kid }));
    expect(secretInventory(m, root, 'api').find((i) => i.name.startsWith('IDENTITY_SIGNING'))).toMatchObject({ name: 'IDENTITY_SIGNING_KEY_STANDBY', status: 'ok' });
    secret('identity-signing-key.json', JSON.stringify(p256().jwk));
    expect(secretInventory(m, root, 'api').find((i) => i.name.startsWith('IDENTITY_SIGNING'))).toMatchObject({ status: 'invalid', note: expect.stringContaining("doesn't have the manifest's active kid") });
  });

  it('refuses equal HMAC keys, a half-finished KEK rotation, and lists VAULT_KEK_PREVIOUS during one', () => {
    seedAll();
    const k = b64();
    for (const f of ['email-sub-key', 'email-code-key', 'email-rl-key']) secret(f, k);
    secret('vault-kek.previous', `2:${b64()}`);
    let inv = secretInventory(m, root);
    expect(inv.filter((i) => i.worker === 'issuer' && i.name.startsWith('EMAIL_')).map((i) => i.status)).toEqual(['invalid', 'invalid', 'invalid']);
    expect(inv.find((i) => i.name === 'VAULT_KEK_PREVIOUS')).toMatchObject({ status: 'ok', note: 'a rotation in progress' });
    secret('vault-kek.next', `3:${b64()}`);
    inv = secretInventory(m, root);
    expect(inv.find((i) => i.name === 'VAULT_KEK')).toMatchObject({ status: 'invalid', note: expect.stringContaining('a rotation stopped part way') });
  });

  it('a dashboard env adds the console and admin secrets; files has none', () => {
    const dash = { ...m, console: { workerName: 'c', d1Name: 'c', origin: 'https://c.example', authWorkerName: 'ca', authOrigin: 'https://ca.example' }, admin: { workerName: 'a' }, files: { workerName: 'f' }, watchdog: { ...m.watchdog!, url: 'https://w.example' } } as unknown as Manifest;
    expect(workerTargets(dash).map((t) => t.id)).toEqual(['api', 'issuer', 'console', 'admin', 'files', 'watchdog']);
    const names = secretInventory(dash, root).filter((i) => i.worker === 'console' || i.worker === 'admin').map((i) => `${i.worker} ${i.name}${i.required ? '' : '?'}`);
    expect(names).toEqual(['console CONSOLE_GOOGLE_CLIENT_SECRET', 'admin EMAIL_API_KEY', 'admin CANCEL_LINK_KEY', 'admin INVITE_LINK_KEY', 'admin WATCHDOG_STATUS_TOKEN', 'admin COINGECKO_API_KEY?']);
  });
});

describe('env-secrets --yes', () => {
  it('uploads every secret of each Worker from its app directory, the value on stdin only', () => {
    seedAll();
    run(['--worker', 'api', '--yes'], { CLOUDFLARE_ACCOUNT_ID: ACCOUNT });
    expect(spawned.map((s) => s.argv[4])).toEqual(['RELAYER_KEYS', 'OWNER_RELAYER_KEYS', 'KEYS_UPDATER_KEY', 'VAULT_KEK', 'IDENTITY_SIGNING_KEY', 'IDENTITY_SUB_KEY', 'USER_ID_KEY']);
    for (const s of spawned) {
      expect(s.argv).toEqual(['exec', 'wrangler', 'secret', 'put', s.argv[4], '--name', m.cloudflare.workerName]);
      expect(s.cwd).toBe(join(root, 'apps/api'));
      expect(s.input.length).toBeGreaterThan(0);
      // The value never in the argv.
      expect(s.argv.join(' ')).not.toContain(s.input);
    }
    expect(JSON.parse(spawned[0]!.input)).toHaveLength(2);
    expect(JSON.parse(spawned[4]!.input)).toEqual(identity.jwk);
    expect(out).toContain(`Set VAULT_KEK on Worker ${m.cloudflare.workerName}.`);
    expectNoValuePrinted();
  });

  it('uploads the issuer and the watchdog to their own Workers and accounts', () => {
    seedAll();
    run(['--worker', 'issuer', '--yes']);
    expect(spawned.map((s) => `${s.cwd.slice(root.length + 1)} ${s.argv[6]} ${s.argv[4]}`)).toEqual([
      `apps/email-issuer ${m.emailIssuer!.cloudflare.workerName} ISSUER_SIGNING_KEY`,
      `apps/email-issuer ${m.emailIssuer!.cloudflare.workerName} EMAIL_SUB_KEY`,
      `apps/email-issuer ${m.emailIssuer!.cloudflare.workerName} EMAIL_CODE_KEY`,
      `apps/email-issuer ${m.emailIssuer!.cloudflare.workerName} EMAIL_RL_KEY`,
      `apps/email-issuer ${m.emailIssuer!.cloudflare.workerName} SENDGRID_API_KEY`,
    ]);
    spawned = [];
    run(['--worker', 'watchdog', '--yes'], { CLOUDFLARE_ACCOUNT_ID: WATCHDOG_ACCOUNT });
    expect(spawned.map((s) => s.argv[4])).toEqual(['WATCHDOG_KEY', 'WATCHDOG_STATUS_TOKEN', 'SENDGRID_API_KEY', 'SLACK_WEBHOOK_URL', 'NTFY_TOPIC_URL', 'HEARTBEAT_URL']);
    expect(new Set(spawned.map((s) => s.cwd))).toEqual(new Set([join(root, 'apps/watchdog')]));
    expectNoValuePrinted();
  });

  it('refuses while a required secret is missing: nothing is uploaded', () => {
    seedAll();
    rmSync(join(root, '.secrets', m.name, 'keys-updater.json'));
    expect(() => run(['--yes'])).toThrow(/Refusing to upload while a required secret is missing/u);
    expect(spawned).toEqual([]);
  });

  it("refuses a config generated for another account or Worker, a missing one, and a shell account that isn't the manifest's", () => {
    seedAll();
    config('apps/api', m.cloudflare.workerName, 'ffffffffffffffffffffffffffffffff');
    expect(() => run(['--worker', 'api', '--yes'])).toThrow(/deploys to f+, not cloudflare.accountId 0123/u);
    config('apps/api', 'hana-id-api-other', ACCOUNT);
    expect(() => run(['--worker', 'api', '--yes'])).toThrow(/is for Worker hana-id-api-other/u);
    rmSync(join(root, 'apps/api/wrangler.jsonc'));
    expect(() => run(['--worker', 'api', '--yes'])).toThrow(/no apps\/api\/wrangler.jsonc: run its gen first/u);
    config('apps/api', m.cloudflare.workerName, ACCOUNT);
    // The watchdog's account in the shell while uploading the main account's Workers.
    expect(() => run(['--worker', 'api', '--yes'], { CLOUDFLARE_ACCOUNT_ID: WATCHDOG_ACCOUNT })).toThrow(/^(?!.*fedcba)CLOUDFLARE_ACCOUNT_ID in your shell names another Cloudflare account than cloudflare\.accountId \(0123/u);
    expect(spawned).toEqual([]);
    // D1159: a wrangler endpoint setting in the shell: refused by name before any upload.
    expect(() => run(['--worker', 'api', '--yes'], { CF_API_BASE_URL: 'https://sec-secret-4.example' })).toThrow(/^CF_API_BASE_URL is set \(in the shell\): it sends wrangler's API calls or login elsewhere(?!.*sec-secret-4)/u);
    expect(spawned).toEqual([]);
    expect(configProblem(workerTargets(m)[0]!, root)).toBeNull();
  });

  it('stops at the first failed upload, naming the secret but not its value', () => {
    seedAll();
    failName = 'KEYS_UPDATER_KEY';
    expect(() => run(['--worker', 'api', '--yes'])).toThrow(`wrangler secret put KEYS_UPDATER_KEY on ${m.cloudflare.workerName} failed (exit 1)`);
    expect(spawned.map((s) => s.argv[4])).toEqual(['RELAYER_KEYS', 'OWNER_RELAYER_KEYS', 'KEYS_UPDATER_KEY']);
    expectNoValuePrinted();
  });

  it('checks its arguments', () => {
    expect(() => envSecrets([], deps())).toThrow(CliError);
    expect(() => run(['--worker', 'pages'])).toThrow(/--worker must be one of/u);
    expect(() => run(['extra'])).toThrow(/Unexpected argument/u);
    expect(() => run(['--worker', 'console'])).toThrow(/has no console Worker/u);
  });
});

describe("env-secrets: the account each upload names (2026-12-09)", () => {
  it("every upload to a Worker on the API's account gets CLOUDFLARE_ACCOUNT_ID; the watchdog's its own (D86, PR 273's review)", () => {
    seedAll();
    run(['--yes']);
    const byWorker = new Map(spawned.map((x) => [x.argv[6], x.env]));
    expect(byWorker.get(m.cloudflare.workerName)).toEqual({ CLOUDFLARE_ACCOUNT_ID: ACCOUNT });
    expect(byWorker.get(m.emailIssuer!.cloudflare.workerName)).toEqual({ CLOUDFLARE_ACCOUNT_ID: ACCOUNT });
    expect(byWorker.get(m.watchdog!.cloudflare.workerName)).toEqual({ CLOUDFLARE_ACCOUNT_ID: WATCHDOG_ACCOUNT });
    for (const x of spawned.filter((y) => y.argv[6] !== m.watchdog!.cloudflare.workerName)) expect(x.env).toEqual({ CLOUDFLARE_ACCOUNT_ID: ACCOUNT });
  });

  it("the Worker-on-its-account check and the salt key's names-only check run on the API's account", () => {
    seedAll();
    secret('fingerprint-salt-key', b64());
    run(['--worker', 'api', '--yes']);
    expect(namesEnv).toEqual([{ CLOUDFLARE_ACCOUNT_ID: ACCOUNT }, { CLOUDFLARE_ACCOUNT_ID: ACCOUNT }]);
  });
});

describe("env-secrets: each Worker must be on its named account before anything is uploaded (PR 273's review)", () => {
  it("a Worker the named account doesn't have (a wrong accountId): refused before the first upload, to any Worker", () => {
    seedAll();
    let listed: string[] = [];
    const missing = (who: string) => ({
      ...deps(),
      listSecrets: (w: string, _c: string, e: Readonly<Record<string, string>>) => {
        listed.push(`${w} ${e.CLOUDFLARE_ACCOUNT_ID}`);
        // wrangler 4.172.1's own words when the Worker isn't on that account.
        return w === who ? { status: 1, output: `✘ [ERROR] Worker "${w}" not found.\n\nIf this is a new Worker, run \`wrangler deploy\` first to create it.\n` } : { status: 0, output: '' };
      },
    });
    const issuer = m.emailIssuer!.cloudflare.workerName;
    expect(() => envSecrets([m.name, '--yes'], missing(issuer))).toThrow(`no Worker ${issuer} on account ${ACCOUNT}: wrong envs/${m.name}.json cloudflare.accountId?`);
    expect(spawned).toEqual([]);
    expect(listed).toEqual([`${m.cloudflare.workerName} ${ACCOUNT}`, `${issuer} ${ACCOUNT}`]);
    // The watchdog's own account, its own field.
    const wd = m.watchdog!.cloudflare.workerName;
    expect(() => envSecrets([m.name, '--worker', 'watchdog', '--yes'], { ...missing(wd), env: { CLOUDFLARE_ACCOUNT_ID: WATCHDOG_ACCOUNT } })).toThrow(`no Worker ${wd} on account ${WATCHDOG_ACCOUNT}: wrong envs/${m.name}.json watchdog.cloudflare.accountId?`);
    expect(spawned).toEqual([]);
    // --new-worker: a new env or an account move, before the Workers' first deploy: no check, everything uploaded.
    listed = [];
    envSecrets([m.name, '--worker', 'issuer', '--yes', '--new-worker'], missing(issuer));
    expect(listed).toEqual([]);
    expect(spawned.length).toBeGreaterThan(0);
  });

  it("any other failure of the check (a login, the network): refused as \"couldn't check\", without --new-worker in the advice", () => {
    seedAll();
    const issuer = m.emailIssuer!.cloudflare.workerName;
    const failing = {
      ...deps(),
      listSecrets: (w: string) => (w === issuer ? { status: 1, output: '✘ [ERROR] A request to the Cloudflare API failed: fetch failed\n' } : { status: 0, output: '' }),
    };
    let msg = '';
    try {
      envSecrets([m.name, '--worker', 'issuer', '--yes'], failing);
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toContain(`couldn't check that Worker ${issuer} is on account ${ACCOUNT} (login or network, or an account id this login can't open: check it with \`wrangler whoami\`)`);
    expect(msg).toContain('fetch failed');
    expect(msg).not.toContain('new-worker');
    expect(spawned).toEqual([]);
  });

  it('a manifest without cloudflare.accountId: no check on its Workers, as before', () => {
    seedAll();
    const { accountId: _a, ...cloudflare } = m.cloudflare;
    const bare = { ...m, cloudflare } as Manifest;
    apiNames = new Error('would refuse');
    envSecrets([m.name, '--worker', 'issuer', '--yes'], { ...deps(), loadManifest: () => bare });
    expect(namesEnv).toEqual([]);
    expect(spawned.length).toBeGreaterThan(0);
  });

  it('a manifest without cloudflare.accountId: no upload names an account, as before', () => {
    seedAll();
    const { accountId: _a, ...cloudflare } = m.cloudflare;
    const bare = { ...m, cloudflare } as Manifest;
    envSecrets([m.name, '--worker', 'api', '--yes'], { ...deps(), loadManifest: () => bare });
    expect(spawned.length).toBeGreaterThan(0);
    for (const x of spawned) expect(x.env).toEqual({});
  });
});

describe("env-secrets: the watchdog's Slack webhook is optional (its alert channel is off without it)", () => {
  it('a watchdog file without SLACK_WEBHOOK_URL: listed as not set, the channel off, nothing blocked; the rest uploaded', () => {
    seedAll();
    const file = join(root, '.secrets', m.name, 'watchdog-secrets.json');
    const wd = JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>;
    delete wd.SLACK_WEBHOOK_URL;
    secret('watchdog-secrets.json', JSON.stringify(wd));
    run(['--worker', 'watchdog', '--yes'], { CLOUDFLARE_ACCOUNT_ID: WATCHDOG_ACCOUNT });
    expect(out.join('\n')).toContain(`  SLACK_WEBHOOK_URL <- .secrets/${m.name}/watchdog-secrets.json (SLACK_WEBHOOK_URL): not set (optional) (the Slack alert channel is off)`);
    expect(out.join('\n')).not.toMatch(/required secret\(s\) missing/u);
    expect(spawned.map((x) => x.argv[4])).toEqual(['WATCHDOG_KEY', 'WATCHDOG_STATUS_TOKEN', 'SENDGRID_API_KEY', 'NTFY_TOPIC_URL', 'HEARTBEAT_URL']);
  });

  it('a secret the watchdog needs (HEARTBEAT_URL) still blocks the upload', () => {
    seedAll();
    const file = join(root, '.secrets', m.name, 'watchdog-secrets.json');
    const wd = JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>;
    delete wd.HEARTBEAT_URL;
    secret('watchdog-secrets.json', JSON.stringify(wd));
    expect(() => run(['--worker', 'watchdog', '--yes'], { CLOUDFLARE_ACCOUNT_ID: WATCHDOG_ACCOUNT })).toThrow(/Refusing to upload while a required secret is missing/u);
    expect(spawned).toEqual([]);
  });

  it("the names-only table says what an unset webhook means, for deploy:prepare", () => {
    expect(workerSecretNames(loadEnv('sandbox-dev')).find((x) => x.name === 'SLACK_WEBHOOK_URL')).toEqual({ worker: 'watchdog', name: 'SLACK_WEBHOOK_URL', required: false, neededFor: 'the Slack alert channel', whenUnset: 'the Slack alert channel is off' });
    for (const n of ['WATCHDOG_KEY', 'WATCHDOG_STATUS_TOKEN', 'SENDGRID_API_KEY', 'NTFY_TOPIC_URL', 'HEARTBEAT_URL']) {
      expect(workerSecretNames(loadEnv('sandbox-dev')).find((x) => x.worker === 'watchdog' && x.name === n)?.required, n).toBe(true);
    }
  });
});

describe('env-secrets: instant sign-in’s salt key (D982)', () => {
  it('optional: listed as not set without its file and not uploaded; with it, uploaded to the API on stdin only', () => {
    seedAll();
    run([]);
    expect(out.join('\n')).toContain(`FINGERPRINT_SALT_KEY <- .secrets/${m.name}/fingerprint-salt-key: not set (optional)`);
    run(['--worker', 'api', '--yes'], { CLOUDFLARE_ACCOUNT_ID: ACCOUNT });
    expect(spawned.map((s) => s.argv[4])).not.toContain('FINGERPRINT_SALT_KEY');
    spawned = [];
    const key = b64();
    secret('fingerprint-salt-key', `${key}\n`);
    run(['--worker', 'api', '--secret', 'FINGERPRINT_SALT_KEY', '--yes'], { CLOUDFLARE_ACCOUNT_ID: ACCOUNT });
    expect(spawned.map((s) => [s.argv[4], s.argv[6], s.input])).toEqual([['FINGERPRINT_SALT_KEY', m.cloudflare.workerName, key]]);
    expectNoValuePrinted();
  });

  it('L5: never replaces a key the API has without --replace-salt-key; refused when it can’t tell; uploaded with the flag', () => {
    seedAll();
    const key = b64();
    secret('fingerprint-salt-key', `${key}\n`);
    apiNames = ['USER_ID_KEY', 'FINGERPRINT_SALT_KEY'];
    spawned = [];
    expect(() => run(['--worker', 'api', '--secret', 'FINGERPRINT_SALT_KEY', '--yes'], { CLOUDFLARE_ACCOUNT_ID: ACCOUNT })).toThrow(/Refusing to replace FINGERPRINT_SALT_KEY.*--replace-salt-key/u);
    expect(spawned).toEqual([]);
    // A run of every secret leaves it as it is and uploads the others.
    run(['--worker', 'api', '--yes'], { CLOUDFLARE_ACCOUNT_ID: ACCOUNT });
    expect(spawned.length).toBeGreaterThan(0);
    expect(spawned.map((x) => x.argv[4])).not.toContain('FINGERPRINT_SALT_KEY');
    expect(out.join('\n')).toContain('FINGERPRINT_SALT_KEY is set on');
    spawned = [];
    apiNames = new Error('no login');
    // The Worker check fails first ("couldn't check": not wrangler's "not found"); past it (--new-worker), the salt
    // check still can't tell and refuses.
    expect(() => run(['--worker', 'api', '--secret', 'FINGERPRINT_SALT_KEY', '--yes'], { CLOUDFLARE_ACCOUNT_ID: ACCOUNT })).toThrow(/couldn't check that Worker/u);
    expect(() => run(['--worker', 'api', '--secret', 'FINGERPRINT_SALT_KEY', '--yes', '--new-worker'], { CLOUDFLARE_ACCOUNT_ID: ACCOUNT })).toThrow(/could not tell/u);
    expect(spawned).toEqual([]);
    apiNames = ['FINGERPRINT_SALT_KEY'];
    run(['--worker', 'api', '--secret', 'FINGERPRINT_SALT_KEY', '--yes', '--replace-salt-key'], { CLOUDFLARE_ACCOUNT_ID: ACCOUNT });
    expect(spawned.map((x) => x.argv[4])).toEqual(['FINGERPRINT_SALT_KEY']);
    expectNoValuePrinted();
    apiNames = [];
  });

  it('a file that is not base64 of 32 bytes is listed as invalid', () => {
    seedAll();
    secret('fingerprint-salt-key', 'short\n');
    expect(secretInventory(m, root, 'api').find((i) => i.name === 'FINGERPRINT_SALT_KEY')).toMatchObject({ required: false, status: 'invalid' });
  });
});

describe('env-secrets: email sharing keys (D438, D439)', () => {
  it('optional: listed as not set without their files, nothing blocked, nothing uploaded for them', () => {
    seedAll();
    run([]);
    const text = out.join('\n');
    expect(text).toContain(`IDENTITY_SEAL_KEY <- .secrets/${m.name}/identity-seal-key: not set (optional)`);
    expect(text).toContain(`EMAIL_CONSENT_KEY <- .secrets/${m.name}/email-consent-key: not set (optional)`);
    expect(secretInventory(m, root, 'issuer').find((i) => i.name === 'IDENTITY_SEAL_KEY')).toMatchObject({ required: false, status: 'missing' });
    expect(text).not.toContain('required secret(s) missing');
    run(['--worker', 'api', '--yes'], { CLOUDFLARE_ACCOUNT_ID: ACCOUNT });
    expect(spawned.map((s) => s.argv[4])).not.toContain('IDENTITY_SEAL_KEY');
    expect(spawned.map((s) => s.argv[4])).not.toContain('EMAIL_CONSENT_KEY');
  });

  it('with their files: the API gets both, the issuer the seal key only, each on its own Worker, values on stdin only', () => {
    seedAll();
    const seal = `1:${b64()}`;
    const consent = b64();
    secret('identity-seal-key', `${seal}\n`);
    secret('email-consent-key', `${consent}\n`);
    run(['--worker', 'api', '--yes'], { CLOUDFLARE_ACCOUNT_ID: ACCOUNT });
    const api = spawned.filter((s) => ['IDENTITY_SEAL_KEY', 'EMAIL_CONSENT_KEY'].includes(s.argv[4]!));
    expect(api.map((s) => [s.argv[4], s.argv[6], s.cwd.slice(root.length + 1), s.input])).toEqual([
      ['IDENTITY_SEAL_KEY', m.cloudflare.workerName, 'apps/api', seal],
      ['EMAIL_CONSENT_KEY', m.cloudflare.workerName, 'apps/api', consent],
    ]);
    spawned = [];
    run(['--worker', 'issuer', '--yes']);
    const issuer = spawned.filter((s) => ['IDENTITY_SEAL_KEY', 'EMAIL_CONSENT_KEY'].includes(s.argv[4]!));
    expect(issuer.map((s) => [s.argv[4], s.argv[6], s.cwd.slice(root.length + 1), s.input])).toEqual([['IDENTITY_SEAL_KEY', m.emailIssuer!.cloudflare.workerName, 'apps/email-issuer', seal]]);
    for (const s of spawned) expect(s.argv.join(' ')).not.toContain(s.input);
    expectNoValuePrinted();
  });

  it('a malformed or readable file is listed INVALID (never uploaded), its value never printed', () => {
    seedAll();
    secret('identity-seal-key', `0:${b64()}`);
    secret('email-consent-key', b64(), 0o644);
    run([]);
    const text = out.join('\n');
    expect(text).toMatch(/IDENTITY_SEAL_KEY <- .*identity-seal-key: INVALID \(.*is not an IDENTITY_SEAL_KEY value/u);
    expect(text).toMatch(/EMAIL_CONSENT_KEY <- .*email-consent-key: INVALID \(.*must be 0600/u);
    run(['--worker', 'api', '--yes'], { CLOUDFLARE_ACCOUNT_ID: ACCOUNT });
    expect(spawned.map((s) => s.argv[4])).not.toContain('IDENTITY_SEAL_KEY');
    expectNoValuePrinted();
  });
});

describe('env-secrets: the EVM sponsorship relayer key (D834, D849)', () => {
  /** A derived test key (never a real one) and the manifest naming its address. */
  const key = createHash('sha256').update('hana-id env-secrets EVM relay test key').digest();
  const keyHex = `0x${key.toString('hex')}`;
  const withSponsor = (relayerAddress: string): Manifest => ({ ...m, evm: { sponsor: { ...sponsorFixture(), relayerAddress } } }) as Manifest;
  const runWith = (manifest: Manifest, argv: string[], env?: Record<string, string | undefined>) => envSecrets([m.name, ...argv], { ...deps(env), loadManifest: () => manifest });

  it('only with evm.sponsor: absent from the list otherwise, optional (not set) without its file', () => {
    seedAll();
    run([]);
    expect(out.join('\n')).not.toContain('EVM_RELAY_KEYS');
    out = [];
    runWith(withSponsor(evmKeyAddress(key)), []);
    expect(out.join('\n')).toContain(`EVM_RELAY_KEYS <- .secrets/${m.name}/evm-relay-keys.json: not set (optional)`);
    expect(out.join('\n')).not.toContain('required secret(s) missing');
  });

  it("with its file: uploaded to the API as the one-key JSON array gen writes, on stdin only; a key for another address is INVALID", () => {
    seedAll();
    secret('evm-relay-keys.json', JSON.stringify([keyHex], null, 2));
    values.push(key.toString('hex'));
    runWith(withSponsor(evmKeyAddress(key)), ['--worker', 'api', '--yes'], { CLOUDFLARE_ACCOUNT_ID: ACCOUNT });
    const put = spawned.filter((s) => s.argv[4] === 'EVM_RELAY_KEYS');
    expect(put.map((s) => [s.argv[6], s.cwd.slice(root.length + 1), s.input])).toEqual([[m.cloudflare.workerName, 'apps/api', JSON.stringify([keyHex])]]);
    expect(put[0]!.argv.join(' ')).not.toContain(keyHex);
    spawned = [];
    out = [];
    runWith(withSponsor(sponsorFixture().relayerAddress), []);
    expect(out.join('\n')).toMatch(/EVM_RELAY_KEYS <- .*evm-relay-keys\.json: INVALID \(.*the key's address is 0x\w+, not evm\.sponsor\.relayerAddress/u);
    runWith(withSponsor(sponsorFixture().relayerAddress), ['--worker', 'api', '--yes'], { CLOUDFLARE_ACCOUNT_ID: ACCOUNT });
    expect(spawned.map((s) => s.argv[4])).not.toContain('EVM_RELAY_KEYS');
    expectNoValuePrinted();
  });

  it('--secret EVM_RELAY_KEYS uploads that one secret alone, even with other required secrets missing, and refuses a missing or invalid file', () => {
    // Only the API's config and the EVM key: every other required secret is missing.
    config('apps/api', m.cloudflare.workerName, ACCOUNT);
    const mm = withSponsor(evmKeyAddress(key));
    expect(() => runWith(mm, ['--worker', 'api', '--secret', 'EVM_RELAY_KEYS', '--yes'], { CLOUDFLARE_ACCOUNT_ID: ACCOUNT })).toThrow(/Refusing to upload EVM_RELAY_KEYS: its file is missing or invalid/u);
    expect(spawned).toEqual([]);
    secret('evm-relay-keys.json', JSON.stringify([keyHex], null, 2));
    values.push(key.toString('hex'));
    out = [];
    runWith(mm, ['--worker', 'api', '--secret', 'EVM_RELAY_KEYS', '--yes'], { CLOUDFLARE_ACCOUNT_ID: ACCOUNT });
    expect(spawned.map((s) => [s.argv[4], s.input])).toEqual([['EVM_RELAY_KEYS', JSON.stringify([keyHex])]]);
    expect(out.join('\n')).not.toMatch(/RELAYER_KEYS <-|VAULT_KEK/u);
    expect(() => runWith(withSponsor(sponsorFixture().relayerAddress), ['--secret', 'EVM_RELAY_KEYS', '--yes'], { CLOUDFLARE_ACCOUNT_ID: ACCOUNT })).toThrow(/Refusing to upload EVM_RELAY_KEYS/u);
    expect(() => run(['--secret', 'EVM_RELAY_KEYS'])).toThrow(/EVM_RELAY_KEYS is not a secret of any Worker/u);
    expect(() => run(['--secret', 'evm relay'])).toThrow(CliError);
    expectNoValuePrinted();
  });
});

describe('env-secrets: the names-only table (D989)', () => {
  /** The inventory of an empty .secrets folder (nothing read), as worker:name:required. */
  const inventoryNames = (mm: Manifest) => {
    const empty = mkdtempSync(join(tmpdir(), 'hana-secret-names-'));
    try {
      return secretInventory(mm, empty).map((i) => `${i.worker}:${i.name}:${i.required}`);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  };
  const tableNames = (mm: Manifest) => workerSecretNames(mm).map((i) => `${i.worker}:${i.name}:${i.required}`);
  const sandbox = loadEnv('sandbox-dev');
  const variants: [string, Manifest][] = [
    ['sandbox-dev', sandbox],
    ['without its dashboard, ledger and email', base],
    ['the test env (watchdog on its own account)', m],
    ['a KMS identity signer and a KMS issuer', { ...m, identityToken: { ...m.identityToken!, signer: { kind: 'aws-kms', activeKid: 'k' } }, emailIssuer: { ...m.emailIssuer!, signer: { kind: 'aws-kms' }, sender: 'log' } } as unknown as Manifest],
    ['a pushover watchdog, no identity tokens', { ...m, identityToken: undefined, watchdog: { ...m.watchdog!, pager: 'pushover', url: 'https://w.example' } } as unknown as Manifest],
  ];

  it.each(variants)('lists exactly what the inventory lists for an empty .secrets folder: %s', (_name, mm) => {
    expect(tableNames(mm)).toEqual(inventoryNames(mm));
  });

  it('gives each optional secret what it is needed for, and the identity key its standby slot', () => {
    const t = workerSecretNames(sandbox);
    expect(t.filter((i) => !i.required && !i.neverOnWorker).every((i) => typeof i.neededFor === 'string' && i.neededFor.length > 0)).toBe(true);
    expect(t.find((i) => i.name === 'FINGERPRINT_SALT_KEY')).toEqual({ worker: 'api', name: 'FINGERPRINT_SALT_KEY', required: false, neededFor: 'instant sign-in' });
    expect(t.find((i) => i.name === 'IDENTITY_SIGNING_KEY')?.alsoAs).toBe('IDENTITY_SIGNING_KEY_STANDBY');
  });
});

