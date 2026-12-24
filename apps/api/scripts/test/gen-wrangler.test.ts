import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KeyPair } from '@near-js/crypto';
import { loadEnv, manifestSchema, parseRemovalAlarm, REMOVAL_ALARM_TESTNET, repoRoot } from '@hana-id/env';
import { PERMIT2_CODE_HASHES, PERMIT2_PINS_AWAITING_TECH_LEAD } from '@hana-id/core/evm-preview/permit2-pins';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { nearRelayVar, parseNearRelayConfig } from '../../src/near/relay-config.ts';
import { parseRelayerKeys } from '../../src/relayer-config.ts';
import { IDENTITY_PER_ROOT_MINUTE, IDENTITY_PER_SESSION_MINUTE } from '../../src/identity/limits.ts';
import { SHARE_PER_MINUTE, STATUS_PER_IP_MINUTE, STATUS_PER_SHARE_MINUTE, VAULT_PER_IP_MINUTE } from '../../src/vault/limits.ts';
import { PLATFORM_IP_PERIOD_S, PLATFORM_IP_REQUESTS, PLATFORM_IP_REVOKES } from '../../src/platform/ip-limit.ts';
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { IDENTITY_SECRET_FILES, identityIssuerFor, p256Thumbprint, type Manifest } from '@hana-id/env';
import { CUSTOM_DOMAIN, customDomainManifest } from '../../../../packages/env/src/custom-domain.fixture.ts';
import {
  LOCAL_D1_ID,
  LOCAL_USAGE_CONNECTION_STRING,
  TEST_MANIFEST,
  devVarsContent,
  durableObjectsConfig,
  emailVars,
  existingD1Id,
  existingUsageHyperdriveId,
  identityDevVarsLines,
  identityVars,
  main,
  testWranglerConfig,
  writeDevVars,
  writeWranglerConfig,
  wranglerConfig,
  issuerBindingOf,
} from '../gen-wrangler.ts';

/**
 * dotenv 16.3.1 `parse`, exactly as bundled in wrangler 4.x (wrangler-dist/cli.js, used by tryLoadDotDevDotVars to
 * read .dev.vars). Copied so the test checks the generated file against the parser wrangler really uses.
 */
function dotenvParse(src: string): Record<string, string> {
  const LINE = /(?:^|^)\s*(?:export\s+)?([\w.-]+)(?:\s*=\s*?|:\s+?)(\s*'(?:\\'|[^'])*'|\s*"(?:\\"|[^"])*"|\s*`(?:\\`|[^`])*`|[^#\r\n]+)?\s*(?:#.*)?(?:$|$)/gmu;
  const obj: Record<string, string> = {};
  const lines = src.replace(/\r\n?/gmu, '\n');
  let match: RegExpExecArray | null;
  while ((match = LINE.exec(lines)) != null) {
    let value = (match[2] ?? '').trim();
    const maybeQuote = value[0];
    value = value.replace(/^(['"`])([\s\S]*)\1$/gmu, '$2');
    if (maybeQuote === '"') value = value.replace(/\\n/gu, '\n').replace(/\\r/gu, '\r');
    obj[match[1]!] = value;
  }
  return obj;
}

const dirs: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'hana-gen-wrangler-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const relayerKeys = [KeyPair.fromRandom('ed25519').toString(), KeyPair.fromRandom('ed25519').toString()];
const ownerRelayerKeys = [KeyPair.fromRandom('ed25519').toString()];
const updaterKey = KeyPair.fromRandom('ed25519').toString();
// sandbox-dev without its identity token block: these tests move apiUrl and list exact vars; the identity vars
// have their own tests. Also without its emailIssuer block, which the live manifest may or may not carry: the exact-vars
// tests assume none, and the email login tests add their own fixture block.
// And without its dashboard blocks (sandbox-dev has them since M4): the exact-vars tests are for an env that runs the API
// only; the batch C tests add a fixture set, and "sandbox-dev's own" cases below read the real manifest.
// Without its passkey block too (sandbox-dev's since D1068), which needs the emailIssuer block dropped here; the
// passkey cases add their own and read sandbox-dev's own.
// And without its longSessions switch (on in sandbox-dev since D1074): the exact-vars tests are for an env without it.
// And without its EVM preview (on in sandbox-dev since D1076): its page configs need the Permit2 pins, which the CLI
// passes (`cli`); the cases that run `main` on the real manifest pass them too.
const { identityToken: _identity, emailIssuer: _emailIssuer, console: _console, files: _files, admin: _admin, usage: _usage, email: _email, ownerGrantDelayMs: _ownerGrant, passkey: _passkey, longSessions: _longSessions, evm: _evm, ...manifest } =
  loadEnv('sandbox-dev');

/** `main`'s manifest for the cases that aren't about the usage ledger: sandbox-dev without its `usage` block (gen refuses to drop a ledger silently, D924). */
const noUsage = (): Manifest => manifest as Manifest;

function seedSecrets(root: string, env = manifest.name): void {
  const dir = join(root, '.secrets', env);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'relayer-keys.json'), JSON.stringify(relayerKeys), { mode: 0o600 });
  writeFileSync(join(dir, 'owner-relayer-keys.json'), JSON.stringify(ownerRelayerKeys), { mode: 0o600 });
  writeFileSync(join(dir, 'keys-updater.json'), JSON.stringify({ account_id: 'x.testnet', public_key: 'ed25519:abc', private_key: updaterKey }), { mode: 0o600 });
}

describe('.dev.vars', () => {
  it('round-trips RELAYER_KEYS, OWNER_RELAYER_KEYS and KEYS_UPDATER_KEY through wrangler’s dotenv parser', () => {
    const parsed = dotenvParse(devVarsContent({ relayerKeys, ownerRelayerKeys, keysUpdaterKey: updaterKey }));
    expect(parseRelayerKeys(parsed.RELAYER_KEYS)).toEqual(relayerKeys);
    expect(parseRelayerKeys(parsed.OWNER_RELAYER_KEYS, 'OWNER_RELAYER_KEYS')).toEqual(ownerRelayerKeys);
    expect(parsed.KEYS_UPDATER_KEY).toBe(updaterKey);
    expect(Object.keys(parsed).sort()).toEqual(['KEYS_UPDATER_KEY', 'OWNER_RELAYER_KEYS', 'RELAYER_KEYS']);
  });

  it('round-trips NEAR_RELAY_KEYS (the NEAR relay, D734) and refuses a malformed one', () => {
    const parsed = dotenvParse(devVarsContent({ nearRelayKeys: relayerKeys }));
    expect(parseRelayerKeys(parsed.NEAR_RELAY_KEYS, 'NEAR_RELAY_KEYS')).toEqual(relayerKeys);
    expect(() => devVarsContent({ nearRelayKeys: [] })).toThrow();
  });

  it('rejects malformed secrets instead of writing them', () => {
    expect(() => devVarsContent({ relayerKeys: ["ed25519:a'b"] })).toThrow();
    expect(() => devVarsContent({ relayerKeys: 'ed25519:abc' })).toThrow();
    expect(() => devVarsContent({ ownerRelayerKeys: ["ed25519:a'b"] })).toThrow();
    expect(() => devVarsContent({ ownerRelayerKeys: [] })).toThrow();
    expect(() => devVarsContent({ ownerRelayerKeys: { keys: relayerKeys } })).toThrow();
    expect(() => devVarsContent({ keysUpdaterKey: 'secp256k1:abc' })).toThrow();
  });

  it('writes .dev.vars with mode 0600 from .secrets/<env>/', () => {
    const root = tmp();
    const out = tmp();
    seedSecrets(root);
    const { path, count } = writeDevVars(manifest.name, root, out);
    expect(count).toBe(3);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const parsed = dotenvParse(readFileSync(path, 'utf8'));
    expect(parseRelayerKeys(parsed.RELAYER_KEYS)).toEqual(relayerKeys);
    expect(parseRelayerKeys(parsed.OWNER_RELAYER_KEYS, 'OWNER_RELAYER_KEYS')).toEqual(ownerRelayerKeys);
    expect(parsed.KEYS_UPDATER_KEY).toBe(updaterKey);
  });

  it('refuses secret files group or others can read, and never quotes a key in a parse error (OPER-5)', () => {
    const root = tmp();
    seedSecrets(root);
    const file = join(root, '.secrets', manifest.name, 'relayer-keys.json');
    chmodSync(file, 0o644);
    expect(() => writeDevVars(manifest.name, root, tmp())).toThrow(/mode 644; secret files must be 0600/u);
    // A trailing comma: Node's own SyntaxError would quote the text around it (the end of a key).
    writeFileSync(file, `${JSON.stringify(relayerKeys).slice(0, -1)},]`, { mode: 0o600 });
    chmodSync(file, 0o600);
    let message = '';
    try {
      writeDevVars(manifest.name, root, tmp());
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/relayer-keys\.json is not valid JSON/u);
    for (const k of relayerKeys) expect(message).not.toContain(k.slice(-10));
  });

  it('replaces an existing world-readable .dev.vars with a fresh 0600 file (never writes secrets into it)', () => {
    const root = tmp();
    const out = tmp();
    seedSecrets(root);
    const path = join(out, '.dev.vars');
    writeFileSync(path, 'OLD=1\n', { mode: 0o644 });
    chmodSync(path, 0o644);
    const before = statSync(path).ino;
    writeDevVars(manifest.name, root, out);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(path).ino).not.toBe(before);
    expect(readFileSync(path, 'utf8')).not.toContain('OLD=1');
  });
});

describe('generated configs are never committed', () => {
  const GENERATED = ['wrangler.jsonc', 'wrangler.vault.jsonc', 'wrangler.auth.jsonc', 'wrangler.vitest.jsonc'].map((f) => `apps/api/${f}`);

  it('every generated wrangler config is gitignored and untracked', () => {
    const git = (args: string[]) => spawnSync('git', args, { cwd: repoRoot, encoding: 'utf8' });
    if (git(['rev-parse', '--git-dir']).status !== 0) return; // not a checkout (e.g. an exported tree)
    for (const path of GENERATED) expect(git(['check-ignore', '-q', '--no-index', path]).status, path).toBe(0);
    expect(git(['ls-files', '--', ...GENERATED]).stdout.trim()).toBe('');
  });

  it('the tests’ config comes from the same generator, for a fixed manifest with no real account or D1 id', () => {
    expect(manifestSchema.parse(TEST_MANIFEST)).toEqual(TEST_MANIFEST);
    const test = testWranglerConfig() as Record<string, unknown> & { d1_databases: { database_id: string }[]; vars: Record<string, string> };
    const real = wranglerConfig(manifest, '11111111-2222-4333-8444-555555555555') as Record<string, unknown>;
    // Everything but the env's names, vars and D1 database is the same as any env gets; the Durable Objects are those of
    // an env with evm.sponsor (the EVM relayer bound, D851), so its tests run the object.
    for (const key of Object.keys(real).filter((k) => !['name', 'account_id', 'vars', 'd1_databases', 'durable_objects', 'migrations'].includes(k))) expect(test[key], key).toEqual(real[key]);
    // The real env's account (sandbox-dev names it since 2026-12-09); the tests' config none.
    expect(real.account_id).toBe(manifest.cloudflare.accountId);
    expect(test).not.toHaveProperty('account_id');
    const withRelayer = durableObjectsConfig(true);
    expect(test.durable_objects).toEqual(withRelayer.durable_objects);
    expect(test.migrations).toEqual(withRelayer.migrations);
    expect(real.durable_objects).toEqual(durableObjectsConfig(false).durable_objects);
    expect(real.migrations).toEqual(durableObjectsConfig(false).migrations);
    expect(test.d1_databases[0]!.database_id).toBe(LOCAL_D1_ID);
    expect(test.vars).not.toHaveProperty('DO_LOCATION_HINT');
    expect(JSON.stringify(test)).not.toMatch(/\.testnet|workers\.dev/u);
  });
});

describe('wrangler.jsonc', () => {
  it('takes vars from the manifest and never contains a secret key', () => {
    const dir = tmp();
    const { path } = writeWranglerConfig(manifest, undefined, dir);
    const text = readFileSync(path, 'utf8');
    const config = JSON.parse(text.slice(text.indexOf('\n') + 1)) as { vars: Record<string, string>; d1_databases: { database_name: string; database_id: string }[] };
    expect(config.vars).toEqual({
      NEAR_RPC: manifest.rpc,
      ...(manifest.rpcFallback ? { NEAR_RPC_FALLBACK: manifest.rpcFallback } : {}),
      ...(manifest.rpcFallbackSpares ? { NEAR_RPC_FALLBACK_SPARES: JSON.stringify(manifest.rpcFallbackSpares) } : {}),
      NEAR_RPC_FALLBACKS: JSON.stringify(manifest.apiRpcFallbacks),
      SHARED_GOOGLE_CLIENTS: JSON.stringify(manifest.sharedGoogleClientIds),
      SIGNER_ACCOUNT: manifest.signer,
      RELAYER_ACCOUNT: manifest.relayer,
      ENV_NAME: manifest.name,
      MPC_ACCOUNT: manifest.mpc,
      VAULT_ORIGIN: manifest.vaultOrigin,
      AUTH_ORIGIN: manifest.authOrigin,
      API_URL: manifest.apiUrl,
      BLS_PRECHECK: '0',
      ...(manifest.cloudflare.durableObjectLocation ? { DO_LOCATION_HINT: manifest.cloudflare.durableObjectLocation } : {}),
      APP_CHANGE_DELAY_MS: String(manifest.appChangeDelayMs),
      OWNER_ORIGIN_ADDS: 'instant',
      NETWORK: 'testnet',
      REFUSED_ORIGINS: JSON.stringify([new URL(manifest.apiUrl).origin, manifest.vaultOrigin, manifest.authOrigin].sort()),
      // D1060: always written.
      REMOVAL_ALARM: JSON.stringify(manifest.removalAlarm),
      ...(manifest.near?.relay ? { NEAR_RELAY: nearRelayVar(manifest.near.relay) } : {}),
    });
    expect(config.d1_databases[0]).toMatchObject({ database_name: manifest.cloudflare.d1Name, database_id: LOCAL_D1_ID });
    expect(text).not.toMatch(/ed25519:/u);
    expect(text).not.toMatch(/RELAYER_KEYS|KEYS_UPDATER_KEY/u);
    expect(text).not.toMatch(/OWNER_RELAYER_KEYS/u);
    expect(text).not.toMatch(/VAULT_KEK/u);
    expect(text).not.toMatch(/NEAR_RELAY_KEYS/u);
    // The claim allow-list can't be turned off (D271): the retired flag is never written.
    expect(text).not.toMatch(/REJECT_PII_ON_SESSIONS/u);
  });

  it('writes NEAR_RELAY from near.relay only, which the API parses back to the same settings (D733)', () => {
    const { near: _n, ...noNear } = manifest;
    expect((wranglerConfig(manifestSchema.parse(noNear), LOCAL_D1_ID) as { vars: Record<string, string> }).vars).not.toHaveProperty('NEAR_RELAY');
    const relay = { account: 'relay.example.testnet', receivers: ['book.example.testnet'], maxGasTgas: 30, dailyBudgetNear: 2.5, perSenderPerDay: 7, perAppPerDay: 70, lowBalanceNear: 1, activationYocto: '0' };
    const vars = (wranglerConfig(manifestSchema.parse({ ...noNear, near: { relay } }), LOCAL_D1_ID) as { vars: Record<string, string> }).vars;
    expect(JSON.parse(vars.NEAR_RELAY!)).toEqual(relay);
    expect(parseNearRelayConfig(vars.NEAR_RELAY)).toMatchObject({ account: relay.account, receivers: relay.receivers, perSenderPerDay: 7, perAppPerDay: 70, dailyBudgetYocto: 25n * 10n ** 23n });
  });

  it('keeps Workers Logs for the Worker’s own lines but turns off invocation logs, which carry request URLs and so relay ids (APIV-3)', () => {
    expect((wranglerConfig(manifest, LOCAL_D1_ID) as { observability: unknown }).observability).toEqual({ enabled: true, logs: { invocation_logs: false } });
  });

  it('passes rpcFallbackSpares as NEAR_RPC_FALLBACK_SPARES (a JSON array, in order) only when the manifest sets them', () => {
    const vars = (m: unknown) => (wranglerConfig(manifestSchema.parse(m), LOCAL_D1_ID) as { vars: Record<string, string> }).vars;
    expect(JSON.parse(vars(manifest).NEAR_RPC_FALLBACK_SPARES!)).toEqual(['https://api.zan.top/near-testnet']);
    expect(JSON.parse(vars({ ...manifest, rpcFallbackSpares: ['https://rpc.b.example', 'https://rpc.a.example'] }).NEAR_RPC_FALLBACK_SPARES!)).toEqual(['https://rpc.b.example', 'https://rpc.a.example']);
    const { rpcFallbackSpares: _, ...none } = manifest;
    expect(vars(none)).not.toHaveProperty('NEAR_RPC_FALLBACK_SPARES');
  });

  it('passes rpcFallback as NEAR_RPC_FALLBACK only when the manifest sets it', () => {
    const { rpcFallback: _, rpcFallbackSpares: _spares, ...noFallback } = manifest;
    expect((wranglerConfig(manifestSchema.parse(noFallback), LOCAL_D1_ID) as { vars: Record<string, string> }).vars).not.toHaveProperty('NEAR_RPC_FALLBACK');
    const withFallback = manifestSchema.parse({ ...manifest, rpcFallback: 'https://rpc.fallback.example' });
    expect((wranglerConfig(withFallback, LOCAL_D1_ID) as { vars: Record<string, string> }).vars.NEAR_RPC_FALLBACK).toBe('https://rpc.fallback.example');
  });

  it('writes HOME_DERIVES_PER_DAY only when the manifest sets it, 0 included', () => {
    const vars = (m: unknown) => (wranglerConfig(manifestSchema.parse(m), LOCAL_D1_ID) as { vars: Record<string, string> }).vars;
    expect(vars(manifest).HOME_DERIVES_PER_DAY).toBeUndefined();
    expect(vars({ ...manifest, homeDerivesPerDay: 0 }).HOME_DERIVES_PER_DAY).toBe('0');
    expect(vars({ ...manifest, homeDerivesPerDay: 42 }).HOME_DERIVES_PER_DAY).toBe('42');
    expect(() => vars({ ...manifest, homeDerivesPerDay: -1 })).toThrow();
    expect(() => vars({ ...manifest, homeDerivesPerDay: 1.5 })).toThrow();
  });

  it('always writes REMOVAL_ALARM (D1060): the manifest’s levels, else the network’s defaults; the API reads them back as written', () => {
    const vars = (m: unknown) => (wranglerConfig(manifestSchema.parse(m), LOCAL_D1_ID) as { vars: Record<string, string> }).vars;
    const { removalAlarm: _, ...none } = manifest as Record<string, unknown>;
    expect(JSON.parse(vars(none).REMOVAL_ALARM!)).toEqual(REMOVAL_ALARM_TESTNET);
    const own = { requests: { warn: { day: 7 }, alarm: { hour: 9, week: 40 } }, disputedCancels: { warn: 1, alarm: 2 } };
    expect(JSON.parse(vars({ ...none, removalAlarm: own }).REMOVAL_ALARM!)).toEqual(own);
    expect(parseRemovalAlarm(vars({ ...none, removalAlarm: own }).REMOVAL_ALARM)).toEqual(own);
    expect(() => vars({ ...none, removalAlarm: { ...own, disputedCancels: { warn: 2, alarm: 2 } } })).toThrow();
    expect(() => vars({ ...none, removalAlarm: { ...own, requests: { warn: {}, alarm: { hour: 9 } } } })).toThrow();
    // sandbox-dev sets testnet's levels itself.
    expect(JSON.parse((wranglerConfig(loadEnv('sandbox-dev'), LOCAL_D1_ID) as { vars: Record<string, string> }).vars.REMOVAL_ALARM!)).toEqual(REMOVAL_ALARM_TESTNET);
  });

  it('writes NEON_PLAN only when the manifest sets usage.neonPlan (D872): sandbox-dev’s config gains exactly that var', () => {
    const real = loadEnv('sandbox-dev');
    const sandbox = wranglerConfig(real, LOCAL_D1_ID) as { vars: Record<string, string> };
    expect(sandbox.vars.NEON_PLAN).toBe('{"computeHoursPerMonth":100,"computeUnits":0.25}');
    // The same manifest without the setting: everything else identical, no NEON_PLAN (a default env is unchanged).
    const without = wranglerConfig({ ...real, usage: { ...real.usage!, neonPlan: undefined } } as Manifest, LOCAL_D1_ID) as { vars: Record<string, string> };
    expect(without.vars.NEON_PLAN).toBeUndefined();
    const { NEON_PLAN: _plan, ...rest } = sandbox.vars;
    expect(rest).toEqual(without.vars);
    expect({ ...sandbox, vars: rest }).toEqual(without);
    expect((wranglerConfig(manifestSchema.parse(manifest), LOCAL_D1_ID) as { vars: Record<string, string> }).vars.NEON_PLAN).toBeUndefined();
  });

  it('writes PARTNER_LABELS = "on" only when the manifest turns partner labels on (D894); sandbox-dev’s config has none', () => {
    const vars = (m: unknown) => (wranglerConfig(manifestSchema.parse(m), LOCAL_D1_ID) as { vars: Record<string, string> }).vars;
    expect(vars(manifest).PARTNER_LABELS).toBeUndefined();
    expect(vars({ ...manifest, partnerLabels: { enabled: false } }).PARTNER_LABELS).toBeUndefined();
    expect(vars({ ...manifest, partnerLabels: { enabled: true } }).PARTNER_LABELS).toBe('on');
    expect((wranglerConfig(loadEnv('sandbox-dev'), LOCAL_D1_ID) as { vars: Record<string, string> }).vars.PARTNER_LABELS).toBeUndefined();
  });

  it('writes LONG_SESSIONS = "on" only when the manifest turns longer sessions on (D1008); sandbox-dev’s config has it (D1074)', () => {
    const vars = (m: unknown) => (wranglerConfig(manifestSchema.parse(m), LOCAL_D1_ID) as { vars: Record<string, string> }).vars;
    expect(vars(manifest).LONG_SESSIONS).toBeUndefined();
    expect(vars({ ...manifest, longSessions: { enabled: false } }).LONG_SESSIONS).toBeUndefined();
    expect(vars({ ...manifest, longSessions: { enabled: true } }).LONG_SESSIONS).toBe('on');
    expect((wranglerConfig(loadEnv('sandbox-dev'), LOCAL_D1_ID) as { vars: Record<string, string> }).vars.LONG_SESSIONS).toBe('on');
  });

  it('writes ADD_GOOGLE_TO_EMAIL_ONLY = "on" only when the manifest turns it on; no env does', () => {
    const vars = (m: unknown) => (wranglerConfig(manifestSchema.parse(m), LOCAL_D1_ID) as { vars: Record<string, string> }).vars;
    expect(vars(manifest).ADD_GOOGLE_TO_EMAIL_ONLY).toBeUndefined();
    expect(vars({ ...manifest, addGoogleToEmailOnly: { enabled: false } }).ADD_GOOGLE_TO_EMAIL_ONLY).toBeUndefined();
    expect(vars({ ...manifest, addGoogleToEmailOnly: { enabled: true } }).ADD_GOOGLE_TO_EMAIL_ONLY).toBe('on');
    for (const f of readdirSync(join(repoRoot, 'envs')).filter((x) => x.endsWith('.json'))) expect(loadEnv(f.slice(0, -5)).addGoogleToEmailOnly?.enabled ?? false, f).toBe(false);
  });

  it('D1074: refuses longSessions on outside local*/sandbox* envs, and writes nothing then', () => {
    const gen = (name: string, enabled: boolean) => wranglerConfig({ ...manifest, name, longSessions: { enabled } } as Manifest, LOCAL_D1_ID) as { vars: Record<string, string> };
    for (const name of ['other-env', 'staging', 'prod-testnet']) {
      expect(() => gen(name, true), name).toThrow(/longSessions\.enabled is for local\*\/sandbox\* envs only \(D1074\)/u);
      expect(gen(name, false).vars.LONG_SESSIONS, name).toBeUndefined();
    }
    expect(gen('sandbox-x', true).vars.LONG_SESSIONS).toBe('on');
  });

  it('binds the email issuer in every env that has one, with or without a passkey block and the flag, and never without one', () => {
    // sandbox-dev without its passkey block (D1068 put one there; it is `on` below, and sandbox-dev's own last).
    const sandbox = loadEnv('sandbox-dev');
    const { passkey: _block, ...issuerRaw } = sandbox;
    const issuer = manifestSchema.parse(issuerRaw);
    expect(issuer.emailIssuer).toBeDefined();
    expect(issuer.passkey).toBeUndefined();
    const binding = [{ binding: 'EMAIL_ISSUER', service: issuer.emailIssuer!.cloudflare.workerName }];
    // The issuer's default entrypoint (no `entrypoint`), under the name the API reads, from the plain `gen <env>`:
    // without it no new wallet opens once the check before a new wallet decides.
    for (const opts of [{}, { issuerBinding: false }, { issuerBinding: true }]) expect((wranglerConfig(issuer, LOCAL_D1_ID, opts) as { services: unknown }).services).toEqual(binding);
    expect(issuerBindingOf(issuer)).toBe(true);
    // The passkey block changes nothing here beyond PASSKEYS.
    const on = manifestSchema.parse({ ...issuer, passkey: { rpId: new URL(issuer.authOrigin!).hostname } });
    expect(issuerBindingOf(on)).toBe(true);
    for (const opts of [{}, { issuerBinding: false }, { issuerBinding: true }]) expect((wranglerConfig(on, LOCAL_D1_ID, opts) as { services: unknown }).services).toEqual(binding);
    const { services: _s, vars: onVars, ...onRest } = wranglerConfig(on, LOCAL_D1_ID) as { services: unknown; vars: Record<string, string> };
    const { services: _t, vars: offVars, ...offRest } = wranglerConfig(issuer, LOCAL_D1_ID) as { services: unknown; vars: Record<string, string> };
    expect(onRest).toEqual(offRest);
    const { PASSKEYS: _p, ...onOther } = onVars;
    expect(onOther).toEqual(offVars);
    // An env without an issuer has nothing to bind: refused when asked, never written otherwise.
    expect(() => wranglerConfig(manifestSchema.parse(manifest), LOCAL_D1_ID, { issuerBinding: true })).toThrow('no emailIssuer block');
    expect(issuerBindingOf({ emailIssuer: undefined })).toBe(false);
    // sandbox-dev's own manifest has the block since D1068: its plain gen binds the issuer (switch-on step 8).
    expect(sandbox.passkey).toEqual(on.passkey);
    expect((wranglerConfig(sandbox, LOCAL_D1_ID) as { services: unknown }).services).toEqual(binding);
  });

  it('writes PASSKEYS = "on" only from the manifest’s `passkey` block (passkey-spec.md piece 6, P5-a; off since D972 until then)', () => {
    const vars = (m: unknown) => (wranglerConfig(manifestSchema.parse(m), LOCAL_D1_ID) as { vars: Record<string, string> }).vars;
    // No block: no var, whatever else is on.
    for (const m of [manifest, { ...manifest, partnerLabels: { enabled: true } }, { ...manifest, longSessions: { enabled: true } }]) expect(vars(m)).not.toHaveProperty('PASSKEYS');
    // sandbox-dev's manifest has the block since D1068: exactly "on", and nothing else changes against it without one.
    const sandbox = loadEnv('sandbox-dev');
    const rpId = new URL(sandbox.authOrigin!).hostname;
    expect(sandbox.passkey).toEqual({ rpId });
    const { passkey: _p, ...sandboxOff } = sandbox;
    const off = (wranglerConfig(manifestSchema.parse(sandboxOff), LOCAL_D1_ID) as { vars: Record<string, string> }).vars;
    expect(off).not.toHaveProperty('PASSKEYS');
    const on = (wranglerConfig(sandbox, LOCAL_D1_ID) as { vars: Record<string, string> }).vars;
    expect(on.PASSKEYS).toBe('on');
    const { PASSKEYS: _on, ...rest } = on;
    expect(rest).toEqual(off);
    // The generator names the variable once, behind the block.
    const source = readFileSync(new URL('../gen-wrangler.ts', import.meta.url), 'utf8');
    expect(source.match(/PASSKEYS/gu)).toHaveLength(1);
    expect(source).toContain("...(m.passkey ? { PASSKEYS: 'on' } : {})");
  });

  it('writes HANA_ORG_ID only when the manifest names Hana’s own org', () => {
    const vars = (m: unknown) => (wranglerConfig(manifestSchema.parse(m), LOCAL_D1_ID) as { vars: Record<string, string> }).vars;
    expect(vars(manifest).HANA_ORG_ID).toBeUndefined();
    expect(vars({ ...manifest, hanaOrgId: 'org_2Yh8sJq4Lm' }).HANA_ORG_ID).toBe('org_2Yh8sJq4Lm');
    expect(() => vars({ ...manifest, hanaOrgId: 'not-an-org' })).toThrow();
  });

  it('writes the manifest’s shared Google clients as SHARED_GOOGLE_CLIENTS, and no var when there is none (D1040)', () => {
    const vars = (m: unknown) => (wranglerConfig(manifestSchema.parse(m), LOCAL_D1_ID) as { vars: Record<string, string> }).vars;
    expect(JSON.parse(vars(manifest).SHARED_GOOGLE_CLIENTS!)).toEqual(manifest.sharedGoogleClientIds);
    expect(vars({ ...manifest, sharedGoogleClientIds: ['a.apps.googleusercontent.com', 'b.apps.googleusercontent.com'] }).SHARED_GOOGLE_CLIENTS).toBe(JSON.stringify(['a.apps.googleusercontent.com', 'b.apps.googleusercontent.com']));
    expect(vars({ ...manifest, sharedGoogleClientIds: [] })).not.toHaveProperty('SHARED_GOOGLE_CLIENTS');
  });

  it('writes the API’s failover list as NEAR_RPC_FALLBACKS: apiRpcFallbacks in order, else rpcFallback, else nothing (D435)', () => {
    const vars = (m: unknown) => (wranglerConfig(manifestSchema.parse(m), LOCAL_D1_ID) as { vars: Record<string, string> }).vars;
    const { apiRpcFallbacks: _a, rpcFallback: _f, rpcFallbackSpares: _s, ...neither } = manifest;
    expect(vars({ ...neither, apiRpcFallbacks: ['https://rpc.two.example', 'https://rpc.one.example'] }).NEAR_RPC_FALLBACKS).toBe(JSON.stringify(['https://rpc.two.example', 'https://rpc.one.example']));
    expect(vars({ ...neither, rpcFallback: 'https://rpc.fallback.example' }).NEAR_RPC_FALLBACKS).toBe(JSON.stringify(['https://rpc.fallback.example']));
    expect(vars(neither)).not.toHaveProperty('NEAR_RPC_FALLBACKS');
    // sandbox-dev's own: its rpcFallback (dRPC, D977) first, then ZAN and Intear (D1082); all testnet.
    expect(JSON.parse(vars(manifest).NEAR_RPC_FALLBACKS!)).toEqual(['https://near-testnet.drpc.org', 'https://api.zan.top/near-testnet', 'https://testnet-rpc.intea.rs']);
    expect(vars(manifest).NEAR_RPC_FALLBACK).toBe('https://near-testnet.drpc.org');
  });

  it('binds the LoginRelay Durable Object, created by a v2 migration after v1', () => {
    const config = wranglerConfig(manifest, LOCAL_D1_ID) as {
      durable_objects: { bindings: { name: string; class_name: string }[] };
      migrations: { tag: string; new_sqlite_classes: string[] }[];
    };
    expect(config.durable_objects.bindings).toEqual([
      { name: 'RELAYER_KEY', class_name: 'RelayerKey' },
      { name: 'RATE_LIMITER', class_name: 'RateLimiter' },
      { name: 'LOGIN_RELAY', class_name: 'LoginRelay' },
    ]);
    // Deployed migrations are append-only: v1 stays exactly as it was.
    expect(config.migrations).toEqual([
      { tag: 'v1', new_sqlite_classes: ['RelayerKey', 'RateLimiter'] },
      { tag: 'v2', new_sqlite_classes: ['LoginRelay'] },
    ]);
  });

  it('binds the vault’s per-IP and per-share, the identity token’s and the platform API’s Rate Limiting bindings, distinct namespaces (D95, D943)', () => {
    const config = wranglerConfig(manifest, LOCAL_D1_ID) as { ratelimits: { name: string; namespace_id: string; simple: { limit: number; period: number } }[] };
    expect(config.ratelimits).toEqual([
      { name: 'VAULT_IP_LIMIT', namespace_id: '95001', simple: { limit: 60, period: 60 } },
      { name: 'VAULT_SHARE_LIMIT', namespace_id: '95002', simple: { limit: 10, period: 60 } },
      // POST /v1/vault/share-status's own windows (D690).
      { name: 'VAULT_STATUS_IP_LIMIT', namespace_id: '95005', simple: { limit: 600, period: 60 } },
      { name: 'VAULT_STATUS_SHARE_LIMIT', namespace_id: '95006', simple: { limit: 30, period: 60 } },
      { name: 'IDENTITY_SESSION_LIMIT', namespace_id: '95003', simple: { limit: 10, period: 60 } },
      { name: 'IDENTITY_ROOT_LIMIT', namespace_id: '95004', simple: { limit: 30, period: 60 } },
      // D943: the platform API's flood brake (the zone rule's 100 per 10 s per IP) and the self-revoke's allowance.
      { name: 'PLATFORM_IP_LIMIT', namespace_id: '95007', simple: { limit: 100, period: 10 } },
      { name: 'PLATFORM_REVOKE_IP_LIMIT', namespace_id: '95008', simple: { limit: 20, period: 10 } },
    ]);
    expect(config.ratelimits.map((r) => r.simple.limit)).toEqual([VAULT_PER_IP_MINUTE, SHARE_PER_MINUTE, STATUS_PER_IP_MINUTE, STATUS_PER_SHARE_MINUTE, IDENTITY_PER_SESSION_MINUTE, IDENTITY_PER_ROOT_MINUTE, PLATFORM_IP_REQUESTS, PLATFORM_IP_REVOKES]);
    expect(PLATFORM_IP_PERIOD_S).toBe(10);
    // Every env's manifest in envs/ gets them as written (the tests' config is checked below).
    for (const name of readdirSync(join(repoRoot, 'envs')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -'.json'.length))) {
      const { usage: _u, ...m } = loadEnv(name);
      expect((wranglerConfig(m as Manifest, LOCAL_D1_ID) as { ratelimits: unknown }).ratelimits, name).toEqual(config.ratelimits);
    }
    expect(new Set(config.ratelimits.map((r) => r.namespace_id)).size).toBe(config.ratelimits.length);
    for (const r of config.ratelimits) {
      // Cloudflare's rules: a positive integer namespace id (a string), a period of 10 or 60 s.
      expect(r.namespace_id).toMatch(/^[1-9]\d*$/u);
      expect([10, 60]).toContain(r.simple.period);
    }
    // Same bindings in every env and in the tests' config (a namespace is account-wide; keys carry the env name).
    expect((testWranglerConfig() as { ratelimits: unknown }).ratelimits).toEqual(config.ratelimits);
    const written = readFileSync(writeWranglerConfig(manifest, undefined, tmp()).path, 'utf8');
    expect((JSON.parse(written.slice(written.indexOf('\n') + 1)) as { ratelimits: unknown }).ratelimits).toEqual(config.ratelimits);
  });

  it('has one cron trigger, every minute (D1077: the sessions floor every run; D1141: the JWKS sync each quarter hour, vault maintenance at :10, src/cron-schedule.ts)', () => {
    expect((wranglerConfig(manifest, LOCAL_D1_ID) as { triggers: unknown }).triggers).toEqual({ crons: ['* * * * *'] });
    // Still one trigger: the free plan's 5 per account are not touched.
    expect((wranglerConfig(manifest, LOCAL_D1_ID) as { triggers: { crons: unknown[] } }).triggers.crons).toHaveLength(1);
    expect((wranglerConfig(manifest, LOCAL_D1_ID) as { placement: unknown }).placement).toEqual({ region: 'aws:ap-east-1' });
  });

  it('refuses an env without vaultOrigin and authOrigin', () => {
    const { vaultOrigin: _v, authOrigin: _a, ...bare } = manifest;
    expect(() => wranglerConfig(bare, LOCAL_D1_ID)).toThrow(/needs vaultOrigin and authOrigin/u);
    expect(() => wranglerConfig({ ...manifest, authOrigin: undefined }, LOCAL_D1_ID)).toThrow(/needs vaultOrigin and authOrigin/u);
  });

  it('OWNER_ORIGIN_ADDS only for an env whose manifest says instant (absent, the API waits)', () => {
    const vars = (m: typeof manifest) => wranglerConfig(m, LOCAL_D1_ID).vars as Record<string, string>;
    expect(vars({ ...manifest, ownerOriginAdds: 'instant' }).OWNER_ORIGIN_ADDS).toBe('instant');
    for (const ownerOriginAdds of ['wait', undefined] as const) expect(vars({ ...manifest, ownerOriginAdds })).not.toHaveProperty('OWNER_ORIGIN_ADDS');
  });

  it('passes batch C’s delay, network and refused origins; FILES_ORIGIN only with the dashboard blocks', () => {
    const vars = (m: typeof manifest) => wranglerConfig(m, LOCAL_D1_ID).vars as Record<string, string>;
    expect(vars({ ...manifest, appChangeDelayMs: 86_400_000 }).APP_CHANGE_DELAY_MS).toBe('86400000');
    expect(vars(manifest)).not.toHaveProperty('FILES_ORIGIN');
    const host = (w: string) => `https://${w}.tingtc.workers.dev`;
    const full = manifestSchema.parse({
      ...manifest,
      console: { workerName: 'c', d1Name: 'c', origin: host('c'), authWorkerName: 'ca', authOrigin: host('ca') },
      files: { workerName: 'f', origin: host('f'), logosBucket: 'logos', statementsBucket: 'statements', exportsBucket: 'exports' },
      admin: { workerName: 'a', origin: host('a'), accessTeamDomain: 'hana.cloudflareaccess.com', accessAud: 'UNSET', staffEmails: ['s@example.com'] },
      usage: { neonRegion: 'aws-ap-southeast-2', writerHyperdrive: 'uw', adminHyperdrive: 'ua' },
      email: { from: 'no-reply@mail.example.com', securityAlias: 'security@example.com' },
      ownerGrantDelayMs: 60_000,
    });
    expect(vars(full).FILES_ORIGIN).toBe(host('f'));
    const refused = JSON.parse(vars(full).REFUSED_ORIGINS!) as string[];
    expect(refused).toEqual([new URL(manifest.apiUrl).origin, manifest.vaultOrigin, manifest.authOrigin, host('c'), host('ca'), host('f'), host('a')].sort());
    // sandbox-dev's own (M4): its files origin, and the seven Hana origins refused as partner origins.
    const real = loadEnv('sandbox-dev');
    expect(vars(real).FILES_ORIGIN).toBe(real.files!.origin);
    expect(JSON.parse(vars(real).REFUSED_ORIGINS!)).toEqual(
      [new URL(real.apiUrl).origin, real.vaultOrigin, real.authOrigin, real.console!.origin, real.console!.authOrigin, real.files!.origin, real.admin!.origin].sort(),
    );
  });

  it('sets DO_LOCATION_HINT only when the manifest names a Durable Object location', () => {
    const vars = (m: typeof manifest) => wranglerConfig(m, LOCAL_D1_ID).vars as Record<string, string>;
    expect(vars({ ...manifest, cloudflare: { ...manifest.cloudflare, durableObjectLocation: 'weur' } }).DO_LOCATION_HINT).toBe('weur');
    const { durableObjectLocation: _, ...cloudflare } = manifest.cloudflare;
    expect(vars({ ...manifest, cloudflare })).not.toHaveProperty('DO_LOCATION_HINT');
  });

  it('keeps an existing D1 id only for the same database', () => {
    const dir = tmp();
    const id = '11111111-2222-4333-8444-555555555555';
    writeWranglerConfig(manifest, id, dir);
    const path = join(dir, 'wrangler.jsonc');
    expect(existingD1Id(path, manifest.cloudflare.d1Name)).toBe(id);
    // Regenerating for the same env keeps it.
    expect(writeWranglerConfig(manifest, undefined, dir).d1Id).toBe(id);
    // Another env (other database name) must not inherit it.
    const other = { ...manifest, name: 'other-env', cloudflare: { ...manifest.cloudflare, d1Name: 'hana-id-other-env' } };
    expect(existingD1Id(path, other.cloudflare.d1Name)).toBeNull();
    expect(writeWranglerConfig(other, undefined, dir).d1Id).toBe(LOCAL_D1_ID);
  });

  it('the plain `gen <env>` of an env with an email issuer writes the issuer binding and says so, with or without a passkey block', () => {
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void logs.push(a.join(' ')));
    const dir = tmp();
    // sandbox-dev's own manifest has the block since D1068 (`on`); `off` is it without the block.
    const on = loadEnv('sandbox-dev');
    expect(on.passkey).toEqual({ rpId: new URL(on.authOrigin!).hostname });
    const { passkey: _block, ...offRaw } = on;
    const sandbox = manifestSchema.parse(offRaw);
    const read = () => JSON.parse(readFileSync(join(dir, 'wrangler.jsonc'), 'utf8').replace(/^\/\/.*\n/u, '')) as { services?: unknown };
    main([sandbox.name, '--usage-hyperdrive-id', 'off'], { dir, loadManifest: () => sandbox, permit2Pins: PERMIT2_CODE_HASHES, permit2Awaiting: PERMIT2_PINS_AWAITING_TECH_LEAD });
    expect(read().services).toEqual([{ binding: 'EMAIL_ISSUER', service: sandbox.emailIssuer!.cloudflare.workerName }]);
    expect(logs.join('\n')).toMatch(/email issuer binding/u);
    main([sandbox.name, '--usage-hyperdrive-id', 'off'], { dir, loadManifest: () => on, permit2Pins: PERMIT2_CODE_HASHES, permit2Awaiting: PERMIT2_PINS_AWAITING_TECH_LEAD });
    expect(read().services).toEqual([{ binding: 'EMAIL_ISSUER', service: sandbox.emailIssuer!.cloudflare.workerName }]);
    expect(logs.join('\n')).toContain(`email issuer binding: EMAIL_ISSUER → ${sandbox.emailIssuer!.cloudflare.workerName} (the check before a new wallet, passkey removal notices)`);
    // The line never reads as one deploy:env stops on (": off", "placeholder").
    expect(logs.filter((l) => l.startsWith('email issuer binding')).join('\n')).not.toMatch(/: off|placeholder/u);
  });

  it('--usage-hyperdrive-id binds USAGE_DB (batch C4); kept on regeneration for the same Worker and database only; `off` drops it', () => {
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void logs.push(a.join(' ')));
    const dir = tmp();
    const id = '0123456789abcdef0123456789abcdef';
    const read = () => JSON.parse(readFileSync(join(dir, 'wrangler.jsonc'), 'utf8').replace(/^\/\/.*\n/u, '')) as { hyperdrive?: unknown };
    main([manifest.name], { dir, loadManifest: noUsage });
    expect(read()).not.toHaveProperty('hyperdrive');
    expect(logs.join('\n')).toMatch(/usage capture: off/u);
    main([manifest.name, '--usage-hyperdrive-id', id], { dir, loadManifest: noUsage });
    expect(read().hyperdrive).toEqual([{ binding: 'USAGE_DB', id, localConnectionString: LOCAL_USAGE_CONNECTION_STRING }]);
    expect(logs.join('\n')).toMatch(new RegExp(`usage capture: on \\(USAGE_DB → Hyperdrive ${id}\\)`, 'u'));
    // Regenerating without the flag keeps it; another env's config never inherits it.
    main([manifest.name], { dir, loadManifest: noUsage });
    expect(read().hyperdrive).toEqual([{ binding: 'USAGE_DB', id, localConnectionString: LOCAL_USAGE_CONNECTION_STRING }]);
    const other = { ...manifest, name: 'other-env', cloudflare: { ...manifest.cloudflare, workerName: 'hana-id-api-other', d1Name: 'hana-id-other-env' } };
    expect(existingUsageHyperdriveId(join(dir, 'wrangler.jsonc'), other)).toBeNull();
    expect(writeWranglerConfig(other, undefined, dir).usageHyperdriveId).toBeNull();
    main([manifest.name, '--usage-hyperdrive-id', id], { dir, loadManifest: noUsage });
    main([manifest.name, '--usage-hyperdrive-id', 'off'], { dir, loadManifest: noUsage });
    expect(read()).not.toHaveProperty('hyperdrive');
    for (const bad of [[], ['nope'], ['0123456789ABCDEF0123456789ABCDEF'], ['--dev-vars']]) {
      expect(() => main([manifest.name, '--usage-hyperdrive-id', ...bad], { dir, loadManifest: noUsage }), JSON.stringify(bad)).toThrow(/--usage-hyperdrive-id needs/u);
    }
    expect(() => wranglerConfig(manifest, LOCAL_D1_ID, { usageHyperdriveId: 'x' })).toThrow(/32 lowercase hex/u);
    // wrangler dev: an unroutable placeholder (RFC 6761 .invalid), never a real ledger or credential.
    expect(new URL(LOCAL_USAGE_CONNECTION_STRING).hostname).toMatch(/\.invalid$/u);
  });

  it('an env with a usage ledger keeps USAGE_DB through a --d1-name rehearsal and back, and gen refuses to drop it silently (D924)', () => {
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void logs.push(a.join(' ')));
    const real = loadEnv('sandbox-dev');
    expect(real.usage).toBeDefined();
    const dir = tmp();
    const envId = '11111111-1111-4111-8111-111111111111';
    const scratchId = '22222222-2222-4222-8222-222222222222';
    const hd = 'abcdef0123456789abcdef0123456789';
    const read = () => JSON.parse(readFileSync(join(dir, 'wrangler.jsonc'), 'utf8').replace(/^\/\/.*\n/u, '')) as { hyperdrive?: { id: string }[]; d1_databases: { database_name: string; database_id: string }[] };
    const opts = { dir, loadManifest: () => real, permit2Pins: PERMIT2_CODE_HASHES, permit2Awaiting: PERMIT2_PINS_AWAITING_TECH_LEAD };
    // A fresh folder: no id known, so gen refuses (nothing written) unless given the id or `off`.
    expect(() => main(['sandbox-dev', '--d1-id', envId], opts)).toThrow(/has a usage ledger .*pass --usage-hyperdrive-id <writer id>: the id of the config named hana-id-usage-writer-sandbox-dev \(never hana-id-usage-admin-sandbox-dev\) in `corepack pnpm --dir apps\/api exec wrangler hyperdrive list` \(read-only\), or --usage-hyperdrive-id off.*Nothing written/u);
    for (const f of ['wrangler.jsonc', 'wrangler.vault.jsonc', 'wrangler.auth.jsonc']) expect(existsSync(join(dir, f)), f).toBe(false);
    main(['sandbox-dev', '--d1-id', envId, '--usage-hyperdrive-id', hd], opts);
    expect(read().hyperdrive?.[0]?.id).toBe(hd);
    // The runbook's rehearsal: onto the scratch database, then back onto the env's own (docs/operations.md "Ledger rebuild" step 1 b and f).
    main(['sandbox-dev', '--d1-name', 'hana-id-sandbox-dev-rehearsal-0027', '--d1-id', scratchId], opts);
    expect(read().d1_databases[0]).toMatchObject({ database_name: 'hana-id-sandbox-dev-rehearsal-0027', database_id: scratchId });
    expect(read().hyperdrive?.[0]?.id).toBe(hd);
    main(['sandbox-dev', '--d1-id', envId], opts);
    expect(read().d1_databases[0]).toMatchObject({ database_name: 'hana-id-sandbox-dev', database_id: envId });
    expect(read().hyperdrive?.[0]?.id).toBe(hd);
    expect(logs.filter((l) => l.startsWith('usage capture:'))).toEqual(Array(3).fill(`usage capture: on (USAGE_DB → Hyperdrive ${hd})`));
    // `off` is still a choice, said out loud; after it, the next plain gen refuses again.
    main(['sandbox-dev', '--usage-hyperdrive-id', 'off'], opts);
    expect(read()).not.toHaveProperty('hyperdrive');
    expect(() => main(['sandbox-dev'], opts)).toThrow(/has a usage ledger/u);
    // Another Worker's config never lends its id, rehearsal or not.
    const other = { ...real, cloudflare: { ...real.cloudflare, workerName: 'hana-id-api-other' } };
    main(['sandbox-dev', '--d1-id', envId, '--usage-hyperdrive-id', hd], opts);
    expect(existingUsageHyperdriveId(join(dir, 'wrangler.jsonc'), other)).toBeNull();
  });

  it('writes only the secrets that exist (no owner pool yet: no OWNER_RELAYER_KEYS line)', () => {
    const root = tmp();
    const out = tmp();
    const dir = join(root, '.secrets', manifest.name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'relayer-keys.json'), JSON.stringify(relayerKeys), { mode: 0o600 });
    const { path, count } = writeDevVars(manifest.name, root, out);
    expect(count).toBe(1);
    expect(Object.keys(dotenvParse(readFileSync(path, 'utf8')))).toEqual(['RELAYER_KEYS']);
  });

  it('main writes nothing when the page configs refuse the env (they are built first)', () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const dir = tmp();
    // workers.dev page origins outside dev envs: the schema accepts them, the page Workers don't.
    const refused = manifestSchema.parse({
      ...manifest,
      approvalWindow: undefined, // sandbox-dev's dev-only switches (D1070), refused under a non-dev name
      name: 'prod-test',
      apiUrl: 'https://api.hana.example',
      vaultOrigin: 'https://v.acct1.workers.dev',
      authOrigin: 'https://a.acct2.workers.dev',
    });
    expect(() => main(['prod-test'], { dir, loadManifest: () => refused })).toThrow(/workers\.dev hostnames are for local\*\/sandbox\* envs only/u);
    for (const file of ['wrangler.jsonc', 'wrangler.vault.jsonc', 'wrangler.auth.jsonc', '.dev.vars']) expect(existsSync(join(dir, file)), file).toBe(false);
  });

  it('--d1-name points the D1 binding at a rehearsal database only, and needs its --d1-id', () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const dir = tmp();
    const id = '11111111-2222-4333-8444-555555555555';
    main([manifest.name, '--d1-name', 'hana-id-sandbox-dev-rehearsal-0006', '--d1-id', id], { dir, loadManifest: noUsage });
    const config = JSON.parse(readFileSync(join(dir, 'wrangler.jsonc'), 'utf8').replace(/^\/\/.*\n/u, '')) as { d1_databases: { database_name: string; database_id: string; migrations_dir: string }[] };
    expect(config.d1_databases).toEqual([{ binding: 'DB', database_name: 'hana-id-sandbox-dev-rehearsal-0006', database_id: id, migrations_dir: 'migrations' }]);
    expect(() => main([manifest.name, '--d1-name', 'hana-id-sandbox-dev', '--d1-id', id], { dir, loadManifest: noUsage })).toThrow(/rehearsal/u);
    expect(() => main([manifest.name, '--d1-name', 'x-rehearsal'], { dir, loadManifest: noUsage })).toThrow(/needs --d1-id/u);
  });

  it('main writes the API and page Worker configs and .dev.vars, and never prints secret values', () => {
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void logs.push(a.join(' ')));
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void logs.push(a.join(' ')));
    const root = tmp();
    const dir = tmp();
    seedSecrets(root);
    main([manifest.name, '--dev-vars'], { root, dir, loadManifest: noUsage });
    // The API config, its usage-capture line, the two page configs, .dev.vars.
    expect(logs).toHaveLength(5);
    expect(logs.join('\n')).not.toMatch(/ed25519:|[1-9A-HJ-NP-Za-km-z]{40,}/u);
    expect(statSync(join(dir, '.dev.vars')).mode & 0o777).toBe(0o600);
    for (const file of ['wrangler.jsonc', 'wrangler.vault.jsonc', 'wrangler.auth.jsonc']) {
      expect(readFileSync(join(dir, file), 'utf8')).not.toMatch(/ed25519:|RELAYER_KEYS|VAULT_KEK/u);
    }
  });
});

describe('the identity token', () => {
  /** A throwaway P-256 key: its private JWK (as identity-key.ts writes it) and its JWKS entry. */
  function p256() {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = privateKey.export({ format: 'jwk' }) as { kty: 'EC'; crv: 'P-256'; x: string; y: string; d: string };
    const kid = p256Thumbprint(jwk);
    return { priv: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d }, pub: { kty: 'EC' as const, crv: 'P-256' as const, x: jwk.x, y: jwk.y, kid, use: 'sig' as const, alg: 'ES256' as const } };
  }
  const active = p256();
  const standby = p256();
  const subKey = randomBytes(32).toString('base64');
  const withIdentity = (): Manifest =>
    manifestSchema.parse({
      ...manifest,
      // The watchdog pins every published identity key (D211).
      ...(manifest.watchdog ? { watchdog: { ...manifest.watchdog, pinnedIdentityKeys: [active.pub.kid, standby.pub.kid] } } : {}),
      identityToken: { iss: identityIssuerFor(manifest.apiUrl), signer: { kind: 'worker-secret', activeKid: active.pub.kid }, publicKeys: [active.pub, standby.pub] },
    });

  it('vars: the issuer, the public keys only and the active kid; none without the block', () => {
    const vars = (wranglerConfig(withIdentity(), LOCAL_D1_ID) as { vars: Record<string, string> }).vars;
    expect(vars.IDENTITY_ISS).toBe(`${manifest.apiUrl}/v1/identity`);
    expect(JSON.parse(vars.IDENTITY_PUBLIC_KEYS!)).toEqual([active.pub, standby.pub]);
    expect(vars.IDENTITY_ACTIVE_KID).toBe(active.pub.kid);
    expect(vars.IDENTITY_SIGNER).toBe('worker-secret');
    expect(vars.IDENTITY_KMS_KEY_ARN).toBeUndefined();
    expect(vars.IDENTITY_PUBLIC_KEYS).not.toContain('"d"');
    const bare = manifest; // already without identityToken (top of file)
    expect(identityVars(bare as Manifest)).toEqual({});
    expect(Object.keys((wranglerConfig(bare as Manifest, LOCAL_D1_ID) as { vars: Record<string, string> }).vars).filter((k) => k.startsWith('IDENTITY_'))).toEqual([]);
  });

  const kmsArn = (region: string, n: number) => `arn:aws:kms:${region}:111122223333:key/${String(n).padStart(8, '0')}-1111-4222-8333-444455556666`;
  const withKms = (): Manifest =>
    manifestSchema.parse({
      ...withIdentity(),
      identityToken: {
        ...withIdentity().identityToken,
        signer: {
          kind: 'aws-kms',
          credentials: { kind: 'worker-secret', iamUser: 'hana-identity-signer' },
          keys: { active: { kid: active.pub.kid, arn: kmsArn('ap-east-1', 1) }, standby: { kid: standby.pub.kid, arn: kmsArn('ap-southeast-1', 2) } },
        },
      },
    });

  it('vars for the AWS KMS signer (D215): the kind, the active kid and only the active key’s ARN; no credentials', () => {
    const vars = (wranglerConfig(withKms(), LOCAL_D1_ID) as { vars: Record<string, string> }).vars;
    expect(Object.fromEntries(Object.entries(vars).filter(([k]) => k.startsWith('IDENTITY_')))).toEqual({
      IDENTITY_ISS: `${manifest.apiUrl}/v1/identity`,
      IDENTITY_PUBLIC_KEYS: JSON.stringify([active.pub, standby.pub]),
      IDENTITY_SIGNER: 'aws-kms',
      IDENTITY_ACTIVE_KID: active.pub.kid,
      IDENTITY_KMS_KEY_ARN: kmsArn('ap-east-1', 1),
    });
    expect(JSON.stringify(vars)).not.toContain(kmsArn('ap-southeast-1', 2));
  });

  it('.dev.vars for a KMS env: the sub key only; a leftover private signing key file is refused', () => {
    expect(dotenvParse(devVarsContent({ identity: identityDevVarsLines(withKms(), { subKey: subKey }) }))).toMatchObject({ IDENTITY_SUB_KEY: subKey });
    expect(() => identityDevVarsLines(withKms(), { signingKey: active.priv })).toThrow(/signs with AWS KMS/u);
  });

  it('.dev.vars: the active signing key and the sub key, round-tripped through wrangler’s parser; never the standby', () => {
    const parsed = dotenvParse(devVarsContent({ identity: identityDevVarsLines(withIdentity(), { signingKey: active.priv, subKey: `${subKey}\n` }) }));
    expect(JSON.parse(parsed.IDENTITY_SIGNING_KEY!)).toEqual(active.priv);
    expect(parsed.IDENTITY_SIGNING_KEY_STANDBY).toBeUndefined();
    expect(parsed.IDENTITY_SUB_KEY).toBe(subKey);
  });

  it('refuses signing keys the manifest doesn’t publish, or none with the active kid', () => {
    const other = p256();
    expect(() => identityDevVarsLines(withIdentity(), { signingKey: other.priv })).toThrow(/doesn't match/u);
    // The standby is published but not the active key: refused as the signing key.
    expect(() => identityDevVarsLines(withIdentity(), { signingKey: standby.priv })).toThrow(/active kid/u);
    const bare = manifest; // already without identityToken (top of file)
    expect(() => identityDevVarsLines(bare as Manifest, { signingKey: active.priv })).toThrow(/no identityToken/u);
    expect(() => identityDevVarsLines(withIdentity(), { signingKey: { ...active.priv, d: undefined } })).toThrow(/private JWK/u);
    expect(() => identityDevVarsLines(withIdentity(), { subKey: 'c2hvcnQ=' })).toThrow(/32 bytes/u);
  });

  it('writeDevVars reads the identity files from .secrets/<env>/ (0600 enforced) and counts them', () => {
    const root = tmp();
    const out = tmp();
    seedSecrets(root);
    const dir = join(root, '.secrets', manifest.name);
    writeFileSync(join(dir, IDENTITY_SECRET_FILES.signingKey), JSON.stringify(active.priv), { mode: 0o600 });
    writeFileSync(join(dir, IDENTITY_SECRET_FILES.standbyKey), JSON.stringify(standby.priv), { mode: 0o600 });
    writeFileSync(join(dir, IDENTITY_SECRET_FILES.subKey), subKey, { mode: 0o600 });
    const { path, count } = writeDevVars(manifest.name, root, out, withIdentity());
    expect(count).toBe(5);
    const parsed = dotenvParse(readFileSync(path, 'utf8'));
    expect(parsed.IDENTITY_SUB_KEY).toBe(subKey);
    expect(parsed.IDENTITY_SIGNING_KEY_STANDBY).toBeUndefined();
    chmodSync(join(dir, IDENTITY_SECRET_FILES.subKey), 0o644);
    expect(() => writeDevVars(manifest.name, root, tmp(), withIdentity())).toThrow(/mode 644/u);
  });

  it('.dev.vars: email sharing’s IDENTITY_SEAL_KEY and EMAIL_CONSENT_KEY when their files exist (D438, D439), checked', () => {
    const seal = `1:${randomBytes(32).toString('base64')}`;
    const consent = randomBytes(32).toString('base64');
    const parsed = dotenvParse(devVarsContent({ identity: identityDevVarsLines(withIdentity(), { sealKey: `${seal}\n`, consentKey: `${consent}\n` }) }));
    expect([parsed.IDENTITY_SEAL_KEY, parsed.EMAIL_CONSENT_KEY]).toEqual([seal, consent]);
    expect(() => identityDevVarsLines(withIdentity(), { sealKey: consent })).toThrow(/identity-seal-key must be <id>:<base64 of 32 bytes>/u);
    expect(() => identityDevVarsLines(withIdentity(), { sealKey: `0:${consent}` })).toThrow(/identity-seal-key/u);
    expect(() => identityDevVarsLines(withIdentity(), { consentKey: 'c2hvcnQ=' })).toThrow(/email-consent-key must be base64 of 32 bytes/u);
    // From the files: counted, 0600 enforced; absent files add nothing.
    const root = tmp();
    seedSecrets(root);
    const dir = join(root, '.secrets', manifest.name);
    const before = writeDevVars(manifest.name, root, tmp(), withIdentity());
    expect(dotenvParse(readFileSync(before.path, 'utf8')).IDENTITY_SEAL_KEY).toBeUndefined();
    writeFileSync(join(dir, IDENTITY_SECRET_FILES.sealKey), `${seal}\n`, { mode: 0o600 });
    writeFileSync(join(dir, IDENTITY_SECRET_FILES.emailConsentKey), `${consent}\n`, { mode: 0o600 });
    const after = writeDevVars(manifest.name, root, tmp(), withIdentity());
    expect(after.count).toBe(before.count + 2);
    expect(dotenvParse(readFileSync(after.path, 'utf8'))).toMatchObject({ IDENTITY_SEAL_KEY: seal, EMAIL_CONSENT_KEY: consent });
    chmodSync(join(dir, IDENTITY_SECRET_FILES.sealKey), 0o644);
    expect(() => writeDevVars(manifest.name, root, tmp(), withIdentity())).toThrow(/mode 644/u);
  });
});

describe('email login', () => {
  it('vars: the email issuer’s iss and public keys (no secret); none without the block', () => {
    const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048, publicExponent: 65537 });
    const jwk = publicKey.export({ format: 'jwk' }) as { n: string; e: string };
    const kid = createHash('sha256').update(`{"e":"${jwk.e}","kty":"RSA","n":"${jwk.n}"}`).digest('base64url');
    const key = { kty: 'RSA' as const, n: jwk.n, e: jwk.e, kid, use: 'sig' as const, alg: 'RS256' as const };
    const url = `https://hana-id-email-issuer-sandbox-dev.${new URL(manifest.apiUrl).hostname.split('.')[1]}.workers.dev`;
    const m = manifestSchema.parse({
      ...manifest,
      emailIssuer: {
        url,
        iss: `${url}/v1/email`,
        cloudflare: { workerName: 'hana-id-email-issuer-sandbox-dev', d1Name: 'hana-id-email-issuer-sandbox-dev' },
        signer: { kind: 'worker-secret', activeKid: kid },
        publicKeys: [key],
        from: 'Hana <login@mail.example.com>',
        sender: 'sendgrid',
        dailySendBudget: 100,
      },
    });
    const vars = (wranglerConfig(m, LOCAL_D1_ID) as { vars: Record<string, string> }).vars;
    expect(vars.EMAIL_ISS).toBe(`${url}/v1/email`);
    expect(JSON.parse(vars.EMAIL_PUBLIC_KEYS!)).toEqual([key]);
    // The vault page's connect-src names the issuer (the vault calls google-match, batch 8b).
    expect(vars.EMAIL_ISSUER_URL).toBe(url);
    expect(emailVars(manifest as Manifest)).toEqual({});
  });
});

describe('a dev env on custom domains in another account (D404)', () => {
  afterEach(() => void vi.unstubAllEnvs());

  it('the API Worker gets a Custom Domain route on apiUrl, no workers.dev URL, and the manifest account', () => {
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', '');
    const m = customDomainManifest();
    const config = wranglerConfig(m, LOCAL_D1_ID);
    expect(config).toMatchObject({
      name: m.cloudflare.workerName,
      account_id: CUSTOM_DOMAIN.accountId,
      workers_dev: false,
      preview_urls: false,
      routes: [{ pattern: 'api.id-dev.hanawallet.io', custom_domain: true }],
    });
    expect((config.vars as Record<string, string>).API_URL).toBe(CUSTOM_DOMAIN.apiUrl);
    expect((config.vars as Record<string, string>).EMAIL_ISSUER_URL).toBe(CUSTOM_DOMAIN.emailIssuerUrl);
    expect((config.vars as Record<string, string>).IDENTITY_ISS).toBe(`${CUSTOM_DOMAIN.apiUrl}/v1/identity`);
  });

  it("a workers.dev apiUrl adds no placement; sandbox-dev's config pins its account (named in the manifest since 2026-12-09)", () => {
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', '');
    const config = wranglerConfig(loadEnv('sandbox-dev'), LOCAL_D1_ID);
    for (const k of ['routes', 'workers_dev', 'preview_urls']) expect(config).not.toHaveProperty(k);
    expect(config.account_id).toBe('f0b1e2c42c3e5bd63992958a19d4abca');
    // Without cloudflare.accountId in the manifest: no account, as before.
    const { accountId: _a, ...cloudflare } = loadEnv('sandbox-dev').cloudflare;
    expect(wranglerConfig({ ...loadEnv('sandbox-dev'), cloudflare }, LOCAL_D1_ID)).not.toHaveProperty('account_id');
  });

  it('refuses a CLOUDFLARE_ACCOUNT_ID in the shell that names another account', () => {
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'ffffffffffffffffffffffffffffffff');
    expect(() => wranglerConfig(customDomainManifest(), LOCAL_D1_ID)).toThrow(/^(?!.*f{32})CLOUDFLARE_ACCOUNT_ID in your shell names another Cloudflare account than cloudflare\.accountId \(/u);
  });

  it('refuses an apiUrl with a path on a Custom Domain (a Custom Domain is a whole hostname)', () => {
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', '');
    expect(() => wranglerConfig({ ...customDomainManifest(), apiUrl: 'https://api.id-dev.hanawallet.io/hana' }, LOCAL_D1_ID)).toThrow(/bare origin/u);
  });

  it("the tests' config stays local: no route for the placeholder apiUrl", () => {
    for (const k of ['routes', 'workers_dev', 'preview_urls', 'account_id']) expect(testWranglerConfig()).not.toHaveProperty(k);
  });

  it('D935: the rate limiter’s clamp is never lifted outside the tests: no generated config or .dev.vars sets LIMITER_TRUST_CALLER_CLOCK, and no manifest is named sandbox-test (the only env name it is honoured with)', () => {
    const names = readdirSync(join(repoRoot, 'envs')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -'.json'.length));
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      const m = loadEnv(name);
      expect(m.name, name).not.toBe('sandbox-test');
      const cfg = JSON.stringify(wranglerConfig(m, LOCAL_D1_ID));
      expect(cfg, name).not.toContain('LIMITER_TRUST_CALLER_CLOCK');
    }
    expect(JSON.stringify(testWranglerConfig())).not.toContain('LIMITER_TRUST_CALLER_CLOCK');
    expect(devVarsContent({})).not.toContain('LIMITER_TRUST_CALLER_CLOCK');
  });
});
