#!/usr/bin/env node
// Secret-scan self-test (security sweep OPER-2): proves .gitleaks.toml catches each of this repo's own secret shapes, and
// stays quiet on the public look-alikes the repo does contain. Every secret here is a FAKE generated at run time from
// the CSPRNG and thrown away; none is ever committed (that would be the leak the rules exist to stop) or printed (the
// scan runs with --redact and only rule ids are shown).
//
//   node scripts/secret-scan-selftest.mjs [path to gitleaks]     (default: `gitleaks` on PATH)
//
// It scans the way the pre-commit hook does: every case's folder and the look-alikes' are staged in a throwaway git
// repository and scanned with `gitleaks git --staged` (one gitleaks process, D953: before, once a case, 40 processes a
// run took the test past its limit on a busy machine); each finding is the case's whose folder holds the file. Not
// `gitleaks dir` (as before D982 piece 8): a directory scan skips a file whose first bytes look like an executable or an
// archive (`MZ`, `BZh`, `%PDF`, `Cr24`, ...), so a random base64 key file starting with `MZ` (1 in 4096) went uncaught
// there and the test failed by chance. The hook's and CI's git scans read the staged or committed text and catch it;
// the cases below include such a file on purpose. The repository's git runs with no global or system config (no
// excludes, no diff settings of the machine's), and every file is staged with `--force`.
//
// No dependencies beyond Node's standard library, so the CI `secrets` job runs it with the same pinned gitleaks binary
// and config as the full-history scan. Exit 0 when every case is caught and the negatives pass, 1 otherwise.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// SECRET_SCAN_CONFIG: another config to test (scripts/test/secret-scan.test.ts proves the default rules alone fail).
const config = process.env.SECRET_SCAN_CONFIG ?? join(repo, '.gitleaks.toml');
const gitleaks = process.argv[2] ?? 'gitleaks';

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function base58(bytes) {
  let n = BigInt(`0x${Buffer.from(bytes).toString('hex') || '0'}`);
  let out = '';
  while (n > 0n) {
    out = B58[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = `1${out}`;
  }
  return out;
}

/** A fake NEAR ed25519 secret key as KeyPair.toString() writes it (64 bytes: seed ‖ public key). */
const secretKey = () => `ed25519:${base58(randomBytes(64))}`;
/** A fake ed25519 public key (32 bytes): public, must not be flagged. */
const publicKey = () => `ed25519:${base58(randomBytes(32))}`;
/** A fake VAULT_KEK as scripts/lib/vault-kek.ts writes it. */
const kek = (id) => `${id}:${randomBytes(32).toString('base64')}`;
/** A fake P-256 private JWK as scripts/lib/identity-key.ts writes it (random coordinates: only the shape matters). */
const privateJwk = () => JSON.stringify({ kty: 'EC', crv: 'P-256', x: randomBytes(32).toString('base64url'), y: randomBytes(32).toString('base64url'), d: randomBytes(32).toString('base64url') });
/** A fake RSA-2048 private JWK as scripts/lib/email-issuer.ts writes it (random members: only the shape matters). */
const rsaPrivateJwk = () =>
  JSON.stringify({ kty: 'RSA', n: randomBytes(256).toString('base64url'), e: 'AQAB', d: randomBytes(256).toString('base64url'), p: randomBytes(128).toString('base64url'), q: randomBytes(128).toString('base64url'), dp: randomBytes(128).toString('base64url'), dq: randomBytes(128).toString('base64url'), qi: randomBytes(128).toString('base64url') });
/** A fake public JWKS entry (no `d`): public, must not be flagged. */
const publicJwk = () => JSON.stringify({ kty: 'EC', crv: 'P-256', x: randomBytes(32).toString('base64url'), y: randomBytes(32).toString('base64url'), kid: randomBytes(32).toString('base64url'), use: 'sig', alg: 'ES256' });
/** A fake Neon API key (`napi_` + 64 letters and digits; only the shape matters). */
const neonApiKey = () => `napi_${base58(randomBytes(48)).slice(0, 64)}`;
/**
 * A random 64-hex token the generic rule must catch. The rule (rightly) skips a value under its 3.5-bit entropy floor or
 * containing one of its stop words (`feed`, `dead`, ...): about 0.3% of random hex does, which made this case flaky. So a
 * value is redrawn until it has no run of three hex letters and at least 3.6 bits a character. Only the fake is chosen; the rule is unchanged.
 */
function hexToken() {
  for (;;) {
    const v = randomBytes(32).toString('hex');
    const counts = {};
    for (const c of v) counts[c] = (counts[c] ?? 0) + 1;
    const bits = -Object.values(counts).reduce((sum, n) => sum + (n / v.length) * Math.log2(n / v.length), 0);
    if (!/[a-f]{3}/u.test(v) && bits >= 3.6) return v;
  }
}
const keyFile = (account) => `${JSON.stringify({ account_id: account, public_key: publicKey(), private_key: secretKey() }, null, 2)}\n`;

/** Each case: files to write, and the rule ids gitleaks must report for them (at least these). */
const CASES = [
  { name: 'ed25519 secret key as a TS constant', files: { 'src/config.ts': `export const RELAYER = "${secretKey()}";\n` }, expect: ['near-ed25519-secret-key'] },
  { name: 'relayer pool keys pasted into an innocent file', files: { 'backup/pool.json': `${JSON.stringify([secretKey(), secretKey()], null, 2)}\n` }, expect: ['near-ed25519-secret-key'] },
  { name: 'a 64-hex token beside accessAud in a manifest (only the AUD line is waived)', files: { 'envs/aud.json': `{\n  "admin": {\n    "accessAud": "${randomBytes(32).toString('hex')}",\n    "apiToken": "${hexToken()}"\n  }\n}\n` }, expect: ['generic-api-key'] },
  { name: 'relayer-keys.json outside .secrets', files: { 'notes/relayer-keys.json': `${JSON.stringify([secretKey()], null, 2)}\n` }, expect: ['hana-secret-file', 'near-ed25519-secret-key'] },
  { name: 'home-relayer-keys.json', files: { 'home-relayer-keys.json': `${JSON.stringify([secretKey()])}\n` }, expect: ['hana-secret-file', 'near-ed25519-secret-key'] },
  { name: 'owner-relayer-keys.json', files: { 'owner-relayer-keys.json': `${JSON.stringify([secretKey()])}\n` }, expect: ['hana-secret-file', 'near-ed25519-secret-key'] },
  { name: 'keys-updater.json', files: { 'keys-updater.json': keyFile('hana-id-signer-dev1.testnet') }, expect: ['hana-secret-file', 'near-ed25519-secret-key'] },
  {
    name: '.dev.vars as gen-wrangler --dev-vars writes it',
    files: {
      'apps/api/.dev.vars': `RELAYER_KEYS=${JSON.stringify([secretKey(), secretKey()])}\nOWNER_RELAYER_KEYS=${JSON.stringify([secretKey()])}\nKEYS_UPDATER_KEY=${secretKey()}\nVAULT_KEK=${kek(1)}\n`,
    },
    expect: ['hana-secret-file', 'hana-worker-secret-assignment', 'near-ed25519-secret-key', 'hana-vault-kek'],
  },
  { name: '.dev.vars lines pasted into a doc', files: { 'docs/notes.md': `Set these:\n\nVAULT_KEK=${kek(7)}\nWATCHDOG_STATUS_TOKEN=${randomBytes(32).toString('base64url')}\n` }, expect: ['hana-worker-secret-assignment', 'hana-vault-kek'] },
  { name: 'vault-kek file copied out of .secrets', files: { 'copy/vault-kek': kek(1), 'copy/vault-kek.previous': kek(2) }, expect: ['hana-secret-file', 'hana-vault-kek'] },
  { name: 'KEK value in an innocent file', files: { 'kek-backup.txt': `${kek(3)}\n` }, expect: ['hana-vault-kek'] },
  { name: 'council key file (force-added .secrets)', files: { '.secrets/sandbox-dev/council/hana-id-council-a-dev1.testnet.json': keyFile('hana-id-council-a-dev1.testnet') }, expect: ['hana-secret-file', 'near-ed25519-secret-key'] },
  { name: 'council key file copied elsewhere', files: { 'council-member.json': keyFile('hana-id-council-b-dev1.testnet') }, expect: ['near-ed25519-secret-key'] },
  { name: 'identity signing key file copied out of .secrets', files: { 'backup/identity-signing-key.json': `${privateJwk()}\n`, 'backup/identity-signing-key-standby.json': `${privateJwk()}\n` }, expect: ['hana-secret-file', 'hana-private-jwk'] },
  { name: 'identity sub key file', files: { 'copy/identity-sub-key': `${randomBytes(32).toString('base64')}\n` }, expect: ['hana-secret-file'] },
  { name: 'email sharing key files (D438, D439)', files: { 'copy/identity-seal-key': `1:${randomBytes(32).toString('base64')}\n`, 'copy/email-consent-key': `${randomBytes(32).toString('base64')}\n` }, expect: ['hana-secret-file'] },
  { name: 'private JWK pasted into an innocent file', files: { 'src/key.ts': `export const KEY = ${privateJwk()};\n` }, expect: ['hana-private-jwk'] },
  {
    name: 'identity secrets as gen-wrangler --dev-vars writes them, pasted into a doc',
    files: { 'docs/dev.md': `IDENTITY_SIGNING_KEY='${privateJwk()}'\nIDENTITY_SUB_KEY='${randomBytes(32).toString('base64')}'\n` },
    expect: ['hana-worker-secret-assignment', 'hana-private-jwk'],
  },
  {
    name: 'email sharing secrets as gen-wrangler --dev-vars writes them, pasted into a doc',
    files: { 'docs/share.md': `EMAIL_CONSENT_KEY='${randomBytes(32).toString('base64')}'\n` },
    expect: ['hana-worker-secret-assignment'],
  },
  {
    name: 'EVM relayer key (EVM_RELAY_KEYS) as gen-wrangler --dev-vars writes it, pasted into a doc',
    files: { 'docs/evm.md': `EVM_RELAY_KEYS='${JSON.stringify([`0x${randomBytes(32).toString('hex')}`])}'\n` },
    expect: ['hana-worker-secret-assignment'],
  },
  { name: 'EVM relayer key file copied out of .secrets', files: { 'copy/evm-relay-keys.json': `${JSON.stringify([`0x${randomBytes(32).toString('hex')}`])}\n` }, expect: ['hana-secret-file'] },
  { name: 'uid key file copied out of .secrets', files: { 'copy/user-id-key': `${randomBytes(32).toString('base64')}\n` }, expect: ['hana-secret-file'] },
  // A key file whose base64 happens to start like an executable or an archive (1 in 4096 starts `MZ`): a directory scan
  // skips it as binary; the hook's git scan must not.
  { name: 'uid key file that starts like an executable (MZ)', files: { 'copy/user-id-key': `MZ${randomBytes(32).toString('base64').slice(2)}\n` }, expect: ['hana-secret-file'] },
  { name: 'Cloudflare token file that starts like an archive (BZh)', files: { 'copy/cloudflare-access-token': `BZh${randomBytes(30).toString('base64url').slice(3)}\n` }, expect: ['hana-secret-file'] },
  { name: 'USER_ID_KEY line pasted into a doc', files: { 'docs/usage.md': `USER_ID_KEY=${randomBytes(32).toString('base64')}\n` }, expect: ['hana-worker-secret-assignment'] },
  {
    name: 'ledger role URL file copied out of .secrets',
    files: { 'backup/neon-usage-writer.url': `postgresql://usage_writer:${randomBytes(32).toString('base64url')}@ep-x-${randomBytes(4).toString('hex')}.ap-southeast-2.aws.neon.tech/neondb?sslmode=require\n` },
    expect: ['hana-secret-file', 'hana-postgres-url'],
  },
  { name: 'Neon API key file copied out of .secrets', files: { 'copy/neon-api-key': `${neonApiKey()}\n` }, expect: ['hana-secret-file', 'hana-neon-api-key'] },
  { name: 'Cloudflare Access token file copied out of .secrets', files: { 'copy/cloudflare-access-token': `${randomBytes(30).toString('base64url')}\n` }, expect: ['hana-secret-file'] },
  { name: 'Cloudflare Hyperdrive token file copied out of .secrets', files: { 'copy/cloudflare-hyperdrive-token': `${randomBytes(30).toString('base64url')}\n` }, expect: ['hana-secret-file'] },
  { name: 'Neon API key pasted into an innocent file', files: { 'notes/neon.sh': `curl -H "Authorization: Bearer ${neonApiKey()}" https://console.neon.tech/api/v2/projects\n` }, expect: ['hana-neon-api-key'] },
  // 10 distinct characters (random order): log2(10) ≈ 3.3 bits each, over the rule's 3.0 floor.
  { name: 'Postgres URL with a short (10-character) password', files: { 'notes/short.txt': 'postgres://app:' + shortPassword(10) + '@db.example.net/app\n' }, expect: ['hana-postgres-url'] },
  { name: 'Postgres URL with a password in an innocent file', files: { 'notes/db.txt': `psql "postgresql://neondb_owner:${randomBytes(18).toString('base64url')}@ep-y.ap-southeast-2.aws.neon.tech/neondb"\n` }, expect: ['hana-postgres-url'] },
  { name: 'email issuer signing key file copied out of .secrets', files: { 'backup/email-issuer-signing-key.json': `${rsaPrivateJwk()}\n`, 'backup/email-issuer-signing-key-standby.json': `${rsaPrivateJwk()}\n` }, expect: ['hana-secret-file', 'hana-private-jwk'] },
  { name: 'email issuer HMAC key files', files: { 'copy/email-sub-key': `${randomBytes(32).toString('base64')}\n`, 'copy/email-code-key': `${randomBytes(32).toString('base64')}\n`, 'copy/email-rl-key': `${randomBytes(32).toString('base64')}\n` }, expect: ['hana-secret-file'] },
  {
    name: 'email issuer secrets as gen-wrangler --dev-vars writes them, pasted into a doc',
    files: { 'docs/email-dev.md': `ISSUER_SIGNING_KEY='${rsaPrivateJwk()}'\nEMAIL_SUB_KEY='${randomBytes(32).toString('base64')}'\nEMAIL_RL_KEY='${randomBytes(32).toString('base64')}'\n` },
    expect: ['hana-worker-secret-assignment', 'hana-private-jwk'],
  },
  { name: 'RSA private JWK pasted into an innocent file', files: { 'src/rsa.ts': `export const KEY = ${rsaPrivateJwk()};\n` }, expect: ['hana-private-jwk'] },
  { name: 'EC private JWK as a JS object literal (unquoted d)', files: { 'src/ec.ts': `export const KEY = { kty: 'EC', crv: 'P-256', d: '${randomBytes(32).toString('base64url')}' };\n` }, expect: ['hana-private-jwk'] },
  { name: 'RSA private JWK as a JS object literal (unquoted d, backticks)', files: { 'src/rsa2.ts': `export const KEY = { kty: 'RSA', d: \`${randomBytes(256).toString('base64url')}\` };\n` }, expect: ['hana-private-jwk'] },
  // A SendGrid key's shape (SG.<22>.<43>), random at run time: the issuer's and the admin Worker's key files (D401).
  { name: 'SendGrid key files copied out of .secrets', files: { 'copy/admin-sendgrid-key': `${sendgridKey()}\n`, 'copy/email-issuer-sendgrid-key': `${sendgridKey()}\n` }, expect: ['hana-secret-file', 'sendgrid-api-token'] },
  { name: 'admin EMAIL_API_KEY line pasted into a doc', files: { 'docs/admin.md': `EMAIL_API_KEY=${sendgridKey()}\n` }, expect: ['hana-worker-secret-assignment', 'sendgrid-api-token'] },
  { name: 'watchdog secrets file', files: { '.secrets/sandbox-dev/watchdog-secrets.json': `{"WATCHDOG_STATUS_TOKEN":"${randomBytes(32).toString('base64url')}"}\n` }, expect: ['hana-secret-file'] },
];

/** A random value of a SendGrid API key's shape: `SG.` + 22 + `.` + 43 base64url characters. */
function sendgridKey() {
  return `SG.${randomBytes(17).toString('base64url').slice(0, 22)}.${randomBytes(33).toString('base64url').slice(0, 43)}`;
}

/** `n` distinct letters and digits in a random order (a short password whose entropy is log2(n) bits a character). */
function shortPassword(n) {
  const pool = [...'ABCDEFGHJKMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = randomBytes(1)[0] % (i + 1);
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, n).join('');
}

/** Public look-alikes the repo legitimately contains: none may be flagged by any rule. */
const NEGATIVE = {
  'src/keys.ts': `export const RELAYER_PUBLIC_KEY = "${publicKey()}";\nexport const CKD = "bls12381g2:${base58(randomBytes(96))}";\nexport const PK = "pk_test_${base58(randomBytes(24))}";\n`,
  'docs/ops.md': "VAULT_KEK=1:<base64 of 32 bytes>\nRELAYER_KEYS='[\"ed25519:…\"]'\nKEYS_UPDATER_KEY=$(jq -r .private_key .secrets/<env>/keys-updater.json)\n",
  'test/fixture.ts': `const placeholder = "1:${'A'.repeat(43)}=";\n`,
  'scripts/vault-kek.ts': '// vault-kek.ts <env> <init | put | rotate>\n',
  'envs/x.json': `{ "watchdogs": ["${publicKey()}"], "identityToken": { "publicKeys": [${publicJwk()}] } }\n`,
  'envs/aud.json': `{\n  "admin": {\n    "accessAud": "${randomBytes(32).toString('hex')}",\n    "staffEmails": []\n  }\n}\n`,
  'docs/jwks.md': `IDENTITY_SIGNING_KEY=<a P-256 private JWK>\nIDENTITY_SUB_KEY=<base64 of 32 bytes>\n`,
  'docs/usage.md': 'postgresql://usage_writer:<password>@<host>/neondb?sslmode=require\nUSER_ID_KEY=<base64 of 32 bytes>\npostgresql://usage_writer:unused@usage-db.test.invalid:5432/usage\nAuthorization: Bearer napi_<key>; napi_…\n',
};

/** git and gitleaks (which runs git) without the machine's global or system git config. */
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };

function git(dir, args) {
  const res = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', env: gitEnv });
  if (res.error) throw new Error(`could not run git: ${res.error.message}`);
  if (res.status !== 0) throw new Error(`git ${args[0]} exited ${res.status}: ${(res.stderr || '').slice(0, 500)}`);
  return res.stdout;
}

/**
 * Every finding in `dir` (its rule id and its file, absolute), from one `gitleaks git --staged` run over a throwaway
 * repository made of `dir` (as the pre-commit hook scans); the report is written beside `dir`, not in it.
 */
function scan(dir) {
  const report = `${dir}.report.json`;
  try {
    git(dir, ['init', '-q']);
    git(dir, ['add', '--force', '--all']);
    const staged = git(dir, ['diff', '--cached', '--name-only', '-z']).split('\0').filter(Boolean).length;
    if (staged !== FILE_COUNT) throw new Error(`staged ${staged} files, not ${FILE_COUNT}`);
    const res = spawnSync(gitleaks, ['git', dir, '--staged', '--config', config, '--no-banner', '--redact', '--exit-code', '0', '--report-format', 'json', '--report-path', report, '--log-level', 'error'], { encoding: 'utf8', env: gitEnv });
    if (res.error) throw new Error(`could not run ${gitleaks}: ${res.error.message}`);
    if (res.status !== 0) throw new Error(`gitleaks exited ${res.status}: ${(res.stderr || '').slice(0, 500)}`);
    return JSON.parse(readFileSync(report, 'utf8')).map((f) => ({ rule: f.RuleID, file: join(dir, f.File) }));
  } finally {
    rmSync(report, { force: true });
  }
}

function writeAll(dir, files) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content, { mode: 0o600 });
  }
}

/** How many files the scan must see (every case's and the look-alikes'): a file git didn't stage fails the run. */
const FILE_COUNT = CASES.reduce((n, c) => n + Object.keys(c.files).length, 0) + Object.keys(NEGATIVE).length;

const root = mkdtempSync(join(tmpdir(), 'hana-gitleaks-selftest-'));
let failed = 0;
try {
  CASES.forEach((c, i) => writeAll(join(root, `case${i}`), c.files));
  const neg = join(root, 'negative');
  writeAll(neg, NEGATIVE);
  const findings = scan(root);
  /** The rule ids of the findings in one folder of the scan. */
  const rulesIn = (dir) => findings.filter((f) => f.file.startsWith(`${dir}${sep}`)).map((f) => f.rule);
  // Every finding belongs to a folder the scan was given (a file elsewhere would mean the paths aren't what we think).
  const folders = [...CASES.map((_, i) => join(root, `case${i}`)), neg];
  const stray = findings.filter((f) => !folders.some((d) => f.file.startsWith(`${d}${sep}`)));
  if (stray.length) throw new Error(`findings outside every case's folder: ${stray.map((f) => f.rule).join(', ')}`);
  CASES.forEach((c, i) => {
    const found = new Set(rulesIn(join(root, `case${i}`)));
    const missing = c.expect.filter((id) => !found.has(id));
    if (missing.length) {
      failed++;
      console.log(`FAIL  ${c.name}: not caught by ${missing.join(', ')} (found: ${[...found].join(', ') || 'nothing'})`);
    } else console.log(`ok    ${c.name}: ${[...found].sort().join(', ')}`);
  });
  const flagged = rulesIn(neg);
  if (flagged.length) {
    failed++;
    console.log(`FAIL  public look-alikes flagged: ${flagged.join(', ')}`);
  } else console.log('ok    public look-alikes (public keys, placeholders, pk_test_, BLS keys) pass');
} finally {
  rmSync(root, { recursive: true, force: true });
}
if (failed) {
  console.log(`${failed} gitleaks self-test case(s) failed: .gitleaks.toml misses a secret shape (or flags a public one).`);
  process.exitCode = 1;
}
