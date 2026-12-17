// email-issuer init / put / show against a temp .secrets root, an in-memory manifest and a fake wrangler: the --yes
// gate, file modes, never overwriting a key or a published block, the offline standby (never uploaded), the pins
// matching @hana-id/jwks' thumbprint, the testnet and outbox rules, and that no secret is ever printed.
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EMAIL_ISSUER_SECRET_FILES, type Manifest, loadEnv, manifestPath, manifestSchema, rsaJwkThumbprint } from '@hana-id/env';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { wranglerConfigRoot } from './wrangler-config-fixture.ts';
import { CliError } from '../lib/cli.ts';
import { type EmailIssuerDeps, type IssuerSecret, emailIssuer, newRsa, pinBlock, wranglerSecretArgv } from '../lib/email-issuer.ts';
import { DRY_RUN_LINE } from '../lib/vault-kek.ts';

const NAME = 'sandbox-eit-test';
const baseText = (name = NAME): string => {
  const raw = JSON.parse(readFileSync(manifestPath('sandbox-dev'), 'utf8')) as Record<string, unknown>;
  delete raw.emailIssuer;
  // sandbox-dev's passkey block (D1068) needs the issuer: an env without one has none.
  delete raw.passkey;
  return `${JSON.stringify({ ...raw, name, cloudflare: { workerName: `hana-id-api-${name}`, d1Name: `hana-id-${name}` } }, null, 2)}\n`;
};
const mode = (p: string) => statSync(p).mode & 0o777;

let root: string;
let dir: string;
let out: string[];
let puts: { name: IssuerSecret; value: string }[];
let text: string;
let name: string;

const manifest = (): Manifest => manifestSchema.parse(JSON.parse(text));
// Real keys from newRsa, made once for the file and handed out in turn (an init takes two, and never gets the same key
// twice). A 2048-bit RSA key takes 10 to 280 ms on an idle machine (its search for primes varies), and two in every
// test put "show prints public values only" past vitest's 5 s at load averages of 30 to 180 (2026-12-09).
const RSA_KEYS = Array.from({ length: 4 }, () => newRsa());
let rsaTurn = 0;
const deps = (): EmailIssuerDeps => ({
  putSecret: (m, n, value) => {
    expect(m.name).toBe(name);
    puts.push({ name: n, value });
  },
  newRsa: () => RSA_KEYS[rsaTurn++ % RSA_KEYS.length]!,
  randomBytes: (n) => new Uint8Array(Buffer.from(Array.from({ length: n }, () => Math.floor(Math.random() * 256)))),
  log: (line) => out.push(line),
  secretsRoot: root,
  loadManifest: () => manifest(),
  readManifestText: () => text,
  writeManifestText: (_n, t) => {
    text = t;
  },
});
const run = (...argv: string[]) => emailIssuer([name, ...argv], deps());
const file = (k: keyof typeof EMAIL_ISSUER_SECRET_FILES) => join(dir, EMAIL_ISSUER_SECRET_FILES[k]);
const FROM = 'Hana <login@mail.example.com>';

/** No secret value (any private JWK member, any 32-byte key, the SendGrid key) in anything printed. */
function expectNoSecretsPrinted(): void {
  const printed = out.join('\n');
  for (const f of readdirSync(dir)) {
    const v = readFileSync(join(dir, f), 'utf8').trim();
    if (v.startsWith('{')) {
      const jwk = JSON.parse(v) as Record<string, string>;
      for (const m of ['d', 'p', 'q', 'dp', 'dq', 'qi']) expect(printed).not.toContain(jwk[m]);
    } else expect(printed).not.toContain(v);
  }
  for (const p of puts) expect(printed).not.toContain(p.value);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hana-eit-'));
  name = NAME;
  dir = join(root, '.secrets', name);
  out = [];
  puts = [];
  text = baseText();
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('email-issuer init', () => {
  it('without --yes prints the plan and changes nothing', () => {
    run('init', '--from', FROM, '--budget', '1000');
    expect(out.at(-1)).toBe(DRY_RUN_LINE);
    expect(() => readdirSync(dir)).toThrow();
    expect(text).toBe(baseText());
  });

  it('writes five 0600 files, the manifest block, and uploads nothing; prints the pins, never a secret', async () => {
    run('init', '--from', FROM, '--budget', '1000', '--yes');
    expect(puts).toEqual([]);
    expect(mode(join(root, '.secrets'))).toBe(0o700);
    for (const k of ['signingKey', 'standbyKey', 'subKey', 'codeKey', 'rlKey'] as const) expect(mode(file(k))).toBe(0o600);
    for (const k of ['subKey', 'codeKey', 'rlKey'] as const) expect(Buffer.from(readFileSync(file(k), 'utf8').trim(), 'base64')).toHaveLength(32);
    const t = manifest().emailIssuer!;
    // The API is on workers.dev (sandbox-dev's): the issuer gets its own workers.dev URL, and `iss` is under it (D230).
    const url = `https://hana-id-email-issuer-${name}.${new URL(manifest().apiUrl).hostname.split('.')[1]}.workers.dev`;
    expect(t).toMatchObject({ url, iss: `${url}/v1/email`, sender: 'sendgrid', from: FROM, dailySendBudget: 1000, cloudflare: { workerName: `hana-id-email-issuer-${name}`, d1Name: `hana-id-email-issuer-${name}` } });
    const primary = JSON.parse(readFileSync(file('signingKey'), 'utf8')) as { n: string; e: string };
    const standby = JSON.parse(readFileSync(file('standbyKey'), 'utf8')) as { n: string; e: string };
    expect(t.signer).toEqual({ kind: 'worker-secret', activeKid: rsaJwkThumbprint(primary) });
    expect(t.publicKeys.map((k) => k.kid)).toEqual([rsaJwkThumbprint(primary), rsaJwkThumbprint(standby)]);
    expect(JSON.stringify(t)).not.toContain('"d"');
    // The kid is exactly the thumbprint the watchdog pins (@hana-id/jwks, D190).
    const { rsaThumbprint } = await import('../../packages/jwks/src/index.ts');
    for (const k of t.publicKeys) expect(await rsaThumbprint(k)).toBe(k.kid);
    expect(out.join('\n')).toContain(JSON.stringify(pinBlock(t.publicKeys.map((k) => k.kid))));
    expectNoSecretsPrinted();
  });

  it('never overwrites a key or a published block', () => {
    run('init', '--from', FROM, '--budget', '1000', '--yes');
    const before = readFileSync(file('subKey'), 'utf8');
    expect(() => run('init', '--from', FROM, '--budget', '1000', '--yes')).toThrow('already exists');
    rmSync(file('signingKey'));
    rmSync(file('standbyKey'));
    rmSync(file('subKey'));
    rmSync(file('codeKey'));
    rmSync(file('rlKey'));
    expect(() => run('init', '--from', FROM, '--budget', '1000', '--yes')).toThrow('already has emailIssuer');
    void before;
  });

  it('needs --from and, outside local*, --budget (no silent default); refuses --outbox outside local* and a non-testnet env', () => {
    expect(() => run('init', '--yes')).toThrow(CliError);
    expect(() => run('init', '--from', FROM, '--yes')).toThrow('--budget');
    expect(() => run('init', '--from', FROM, '--budget', '0', '--yes')).toThrow('--budget');
    expect(() => run('put', '--budget', '5')).toThrow('init only');
    expect(() => run('init', '--from', FROM, '--budget', '1000', '--outbox', '--yes')).toThrow('local* envs only');
    const m = manifest();
    expect(() => emailIssuer([name, 'init', '--from', FROM, '--budget', '1000'], { ...deps(), loadManifest: () => ({ ...m, network: 'mainnet' }) as unknown as Manifest })).toThrow('AWS KMS');
    expect(() => run('put', '--from', FROM)).toThrow(CliError);
  });
});

describe("email-issuer put: the manifest's Cloudflare account, checked before anything changes (PR 273's review)", () => {
  const ACCOUNT = 'f0b1e2c42c3e5bd63992958a19d4abca';
  let listed: { worker: string; env: Readonly<Record<string, string>> }[];
  let accounts: Readonly<Record<string, string>>[];
  // apps/email-issuer/wrangler.jsonc as its gen writes it (setUp): pinning the manifest's account.
  let configRoot: string;
  const named = (listStatus: number, env: Record<string, string> = {}): EmailIssuerDeps => ({
    ...deps(),
    configRoot,
    putSecret: (_m, n, value, account) => {
      puts.push({ name: n, value });
      accounts.push(account);
    },
    env,
    listSecrets: (worker, _cwd, e) => {
      listed.push({ worker, env: e });
      // wrangler 4.172.1's own words (in colour) when the Worker isn't on that account.
      return listStatus === 0 ? { status: 0, output: '' } : { status: 1, output: `\u001b[31m✘ \u001b[41;31m[\u001b[41;97mERROR\u001b[41;31m]\u001b[0m \u001b[1mWorker "${worker}" not found.\u001b[0m\n\n  If this is a new Worker, run \`wrangler deploy\` first to create it.\n` };
    },
  });
  const setUp = () => {
    run('init', '--from', FROM, '--budget', '1000', '--yes');
    const raw = JSON.parse(text) as { cloudflare: Record<string, unknown> };
    raw.cloudflare.accountId = ACCOUNT;
    text = `${JSON.stringify(raw, null, 2)}\n`;
    listed = [];
    accounts = [];
    configRoot = wranglerConfigRoot({ 'apps/email-issuer': issuerWorker() }, ACCOUNT);
  };
  const issuerWorker = () => manifest().emailIssuer!.cloudflare.workerName;

  it("a stale apps/email-issuer/wrangler.jsonc (another account): refused before the check, the edit or any upload, even with --new-worker", () => {
    setUp();
    const old = 'e'.repeat(32);
    configRoot = wranglerConfigRoot({ 'apps/email-issuer': issuerWorker() }, old);
    const before = text;
    expect(() => emailIssuer([name, 'put', '--standby', '--yes', '--new-worker'], named(0))).toThrow(`apps/email-issuer/wrangler.jsonc deploys to ${old}, not cloudflare.accountId ${ACCOUNT}: run its gen again. Nothing was written or uploaded.`);
    expect(listed).toEqual([]);
    expect(puts).toEqual([]);
    expect(text).toBe(before);
  });

  it('uploads on the named account once the issuer Worker is found there', () => {
    setUp();
    emailIssuer([name, 'put', '--yes'], named(0));
    expect(listed).toEqual([{ worker: issuerWorker(), env: { CLOUDFLARE_ACCOUNT_ID: ACCOUNT } }]);
    expect(accounts).toHaveLength(4);
    for (const a of accounts) expect(a).toEqual({ CLOUDFLARE_ACCOUNT_ID: ACCOUNT });
  });

  it('no issuer Worker on that account: refused, nothing uploaded and the manifest not edited (--standby)', () => {
    setUp();
    const before = text;
    expect(() => emailIssuer([name, 'put', '--standby', '--yes'], named(1))).toThrow(`no Worker ${issuerWorker()} on account ${ACCOUNT}: wrong envs/${name}.json cloudflare.accountId?`);
    expect(puts).toEqual([]);
    expect(text).toBe(before);
  });

  it('--new-worker uploads without the check (a new env, an account move); it goes with put only', () => {
    setUp();
    emailIssuer([name, 'put', '--yes', '--new-worker'], named(1));
    expect(listed).toEqual([]);
    expect(accounts).toHaveLength(4);
    expect(() => emailIssuer([name, 'show', '--new-worker'], named(0))).toThrow(CliError);
  });

  it('a shell CLOUDFLARE_ACCOUNT_ID naming another account: refused before the check, the edit or any upload', () => {
    setUp();
    const before = text;
    expect(() => emailIssuer([name, 'put', '--standby', '--yes'], named(0, { CLOUDFLARE_ACCOUNT_ID: 'f'.repeat(32) }))).toThrow(/names another Cloudflare account/u);
    expect(listed).toEqual([]);
    expect(puts).toEqual([]);
    // D1159: a wrangler endpoint setting in the shell, the same: refused by name before the edit or any upload.
    expect(() => emailIssuer([name, 'put', '--standby', '--yes'], named(0, { CLOUDFLARE_API_BASE_URL: 'https://iss-secret-3.example' }))).toThrow(/^CLOUDFLARE_API_BASE_URL is set \(in the shell\): it sends wrangler's API calls or login elsewhere(?!.*iss-secret-3)/u);
    expect(listed).toEqual([]);
    expect(puts).toEqual([]);
    expect(text).toBe(before);
  });
});

describe('email-issuer put and show', () => {
  it('put uploads the active key and the three HMAC keys (and SendGrid when present), never the standby', () => {
    run('init', '--from', FROM, '--budget', '1000', '--yes');
    run('put');
    expect(out.at(-1)).toBe(DRY_RUN_LINE);
    expect(puts).toEqual([]);
    run('put', '--yes');
    expect(puts.map((p) => p.name)).toEqual(['ISSUER_SIGNING_KEY', 'EMAIL_SUB_KEY', 'EMAIL_CODE_KEY', 'EMAIL_RL_KEY']);
    const standby = JSON.parse(readFileSync(file('standbyKey'), 'utf8')) as { d: string };
    for (const p of puts) expect(p.value).not.toContain(standby.d);
    expect(JSON.parse(puts[0]!.value)).toEqual(JSON.parse(readFileSync(file('signingKey'), 'utf8')));
    puts = [];
    writeFileSync(file('sendgridKey'), 'not-a-key\n');
    chmodSync(file('sendgridKey'), 0o600);
    expect(() => run('put', '--yes')).toThrow('SendGrid API key');
    writeFileSync(file('sendgridKey'), `${['SG', 'a'.repeat(22), 'b'.repeat(43)].join('.')}\n`);
    run('put', '--yes');
    expect(puts.map((p) => p.name)).toContain('SENDGRID_API_KEY');
    chmodSync(file('sendgridKey'), 0o644);
    expect(() => run('put', '--yes')).toThrow('0600');
    expectNoSecretsPrinted();
  });

  it('put refuses a signing key that is not the manifest’s active key', () => {
    run('init', '--from', FROM, '--budget', '1000', '--yes');
    const standby = readFileSync(file('standbyKey'), 'utf8');
    writeFileSync(file('signingKey'), standby);
    expect(() => run('put', '--yes')).toThrow('active kid');
    expect(puts).toEqual([]);
  });

  it('put --standby switches the active kid to the standby (a suspected leak of the primary) and uploads it', () => {
    run('init', '--from', FROM, '--budget', '1000', '--yes');
    const standby = JSON.parse(readFileSync(file('standbyKey'), 'utf8')) as { n: string; e: string; d: string };
    run('put', '--standby');
    expect(out.at(-1)).toBe(DRY_RUN_LINE);
    expect(manifest().emailIssuer!.signer).toMatchObject({ activeKid: expect.not.stringMatching(rsaJwkThumbprint(standby)) });
    run('put', '--standby', '--yes');
    expect(manifest().emailIssuer!.signer).toEqual({ kind: 'worker-secret', activeKid: rsaJwkThumbprint(standby) });
    expect(JSON.parse(puts.find((p) => p.name === 'ISSUER_SIGNING_KEY')!.value).d).toBe(standby.d);
    // From now on a plain put uploads the (now active) standby; --standby again is refused.
    puts = [];
    run('put', '--yes');
    expect(JSON.parse(puts.find((p) => p.name === 'ISSUER_SIGNING_KEY')!.value).d).toBe(standby.d);
    expect(() => run('put', '--standby', '--yes')).toThrow('already the active key');
    expect(() => run('show', '--standby')).toThrow(CliError);
    expectNoSecretsPrinted();
  });

  it('show prints public values only', () => {
    run('init', '--from', FROM, '--budget', '1000', '--yes');
    out = [];
    run('show');
    const printed = out.join('\n');
    expect(printed).toContain('(active: signs) primary (on the Worker)');
    expect(printed).toContain('standby (offline)');
    expect(printed).toContain('set_issuer_key("email"');
    expectNoSecretsPrinted();
  });

  it('wrangler gets the value on stdin, never in argv', () => {
    run('init', '--from', FROM, '--budget', '1000', '--yes');
    expect(wranglerSecretArgv(manifest(), 'EMAIL_SUB_KEY')).toEqual(['exec', 'wrangler', 'secret', 'put', 'EMAIL_SUB_KEY', '--name', `hana-id-email-issuer-${name}`]);
  });

  it('a committed manifest\'s emailIssuer holds public keys only (D196)', () => {
    for (const k of loadEnv('sandbox-dev').emailIssuer?.publicKeys ?? []) expect(Object.keys(k).sort()).toEqual(['alg', 'e', 'kid', 'kty', 'n', 'use']);
  });
});
