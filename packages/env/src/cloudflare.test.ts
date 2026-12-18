import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CUSTOM_DOMAIN, customDomainManifest, customDomainRaw } from './custom-domain.fixture.ts';
import { accountIdEnv, accountIdFields, customDomainPlacement, loadEnv, manifestPath, manifestSchema, siteOf } from './index.ts';
import { watchdogAccountProblems } from './schema.ts';

const messages = (m: unknown) => manifestSchema.safeParse(m).error?.issues.map((i) => `${i.path.join('.')}: ${i.message}`) ?? [];
const ID = '0123456789abcdef0123456789abcdef';
const OTHER = 'ffffffffffffffffffffffffffffffff';
/** The message `f` throws; fails the test when it returns. */
function refusal(f: () => unknown): string {
  try {
    f();
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error('expected a refusal');
}

describe('accountIdFields (D404)', () => {
  it("pins the manifest's account, and nothing without one", () => {
    expect(accountIdFields(ID, 'cloudflare.accountId', {})).toEqual({ account_id: ID });
    expect(accountIdFields(undefined, 'cloudflare.accountId', {})).toEqual({});
    expect(accountIdFields(undefined, 'cloudflare.accountId', { CLOUDFLARE_ACCOUNT_ID: OTHER })).toEqual({});
    expect(accountIdFields(ID, 'cloudflare.accountId', { CLOUDFLARE_ACCOUNT_ID: ID })).toEqual({ account_id: ID });
  });

  it('refuses a CLOUDFLARE_ACCOUNT_ID naming another account, or a malformed one', () => {
    expect(() => accountIdFields(ID, 'cloudflare.accountId', { CLOUDFLARE_ACCOUNT_ID: OTHER })).toThrow(
      `CLOUDFLARE_ACCOUNT_ID in your shell names another Cloudflare account than cloudflare.accountId (${ID}). The scripts name the manifest's account themselves: unset CLOUDFLARE_ACCOUNT_ID (or set it to ${ID}) and run this again.`,
    );
    expect(() => accountIdFields(undefined, 'x', { CLOUDFLARE_ACCOUNT_ID: 'nope' })).toThrow(/not a Cloudflare account id/u);
    expect(() => accountIdFields('UNSET', 'watchdog.cloudflare.accountId', {})).toThrow(/not a Cloudflare account id/u);
  });
});

describe('accountIdEnv: the account a wrangler child process acts on', () => {
  it("names the manifest's account, and nothing (as before) without one", () => {
    expect(accountIdEnv(ID, 'envs/x.json cloudflare.accountId', {})).toEqual({ CLOUDFLARE_ACCOUNT_ID: ID });
    expect(accountIdEnv(ID, 'envs/x.json cloudflare.accountId', { CLOUDFLARE_ACCOUNT_ID: ID })).toEqual({ CLOUDFLARE_ACCOUNT_ID: ID });
    expect(accountIdEnv(ID, 'envs/x.json cloudflare.accountId', { CLOUDFLARE_ACCOUNT_ID: ` ${ID}\n` })).toEqual({ CLOUDFLARE_ACCOUNT_ID: ID });
    // No account in the manifest: nothing is set and nothing checked, whatever the shell holds.
    expect(accountIdEnv(undefined, 'x', {})).toEqual({});
    expect(accountIdEnv(undefined, 'x', { CLOUDFLARE_ACCOUNT_ID: OTHER })).toEqual({});
    expect(accountIdEnv(undefined, 'x', { CLOUDFLARE_ACCOUNT_ID: 'not an id' })).toEqual({});
  });

  it('refuses, in plain words, a CLOUDFLARE_ACCOUNT_ID in the shell naming another account (never overrides it either way)', () => {
    expect(() => accountIdEnv(ID, 'envs/x.json cloudflare.accountId', { CLOUDFLARE_ACCOUNT_ID: OTHER })).toThrow(
      `CLOUDFLARE_ACCOUNT_ID in your shell names another Cloudflare account than envs/x.json cloudflare.accountId (${ID}). The scripts name the manifest's account themselves: unset CLOUDFLARE_ACCOUNT_ID (or set it to ${ID}) and run this again.`,
    );
    // The shell's value is never printed (the deploy scripts name such variables only).
    let message = '';
    try {
      accountIdEnv(ID, 'x', { CLOUDFLARE_ACCOUNT_ID: 'nope-not-printed' });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/^CLOUDFLARE_ACCOUNT_ID in your shell names another Cloudflare account than x \(0123/u);
    expect(message).not.toContain('nope-not-printed');
    expect(() => accountIdEnv('UNSET', 'watchdog.cloudflare.accountId', {})).toThrow(/not a Cloudflare account id/u);
  });

  it('an empty CLOUDFLARE_ACCOUNT_ID counts as unset', () => {
    expect(accountIdEnv(ID, 'x', { CLOUDFLARE_ACCOUNT_ID: '' })).toEqual({ CLOUDFLARE_ACCOUNT_ID: ID });
  });
});

describe("CF_ACCOUNT_ID, wrangler's old name for the account (PR 528's security review, L1)", () => {
  it('accountIdFields refuses one naming another account, or a malformed one, as CLOUDFLARE_ACCOUNT_ID', () => {
    expect(accountIdFields(ID, 'cloudflare.accountId', { CF_ACCOUNT_ID: ID })).toEqual({ account_id: ID });
    expect(() => accountIdFields(ID, 'cloudflare.accountId', { CF_ACCOUNT_ID: OTHER })).toThrow(`CF_ACCOUNT_ID in your shell names another Cloudflare account than cloudflare.accountId (${ID})`);
    expect(() => accountIdFields(undefined, 'cloudflare.accountId', { CF_ACCOUNT_ID: 'nope' })).toThrow('CF_ACCOUNT_ID is not a Cloudflare account id');
    expect(() => accountIdFields(ID, 'cloudflare.accountId', { CLOUDFLARE_ACCOUNT_ID: ID, CF_ACCOUNT_ID: OTHER })).toThrow('CF_ACCOUNT_ID in your shell names another Cloudflare account');
  });
  it("accountIdEnv refuses one naming another account, without printing the shell's value", () => {
    expect(accountIdEnv(ID, 'cloudflare.accountId', { CF_ACCOUNT_ID: ID })).toEqual({ CLOUDFLARE_ACCOUNT_ID: ID });
    expect(() => accountIdEnv(ID, 'cloudflare.accountId', { CF_ACCOUNT_ID: OTHER })).toThrow(`CF_ACCOUNT_ID in your shell names another Cloudflare account than cloudflare.accountId (${ID})`);
    const message = refusal(() => accountIdEnv(ID, 'cloudflare.accountId', { CF_ACCOUNT_ID: OTHER }));
    expect(message).toContain('CF_ACCOUNT_ID');
    expect(message).not.toContain(OTHER);
    expect(accountIdEnv(undefined, 'cloudflare.accountId', { CF_ACCOUNT_ID: OTHER })).toEqual({});
  });
});

describe("an account-id variable naming another account: named, its value never printed (PR 528's review)", () => {
  // A value unlike the manifest's id in every character, so no part of it can appear by chance.
  const SHELL = 'fedcba9876543210fedcba9876543210';
  for (const name of ['CLOUDFLARE_ACCOUNT_ID', 'CF_ACCOUNT_ID'] as const) {
    for (const [fn, call] of [
      ['accountIdFields', (env: Record<string, string>) => accountIdFields(ID, 'envs/x.json cloudflare.accountId', env)],
      ['accountIdEnv', (env: Record<string, string>) => accountIdEnv(ID, 'envs/x.json cloudflare.accountId', env)],
    ] as const) {
      it(`${fn} refuses ${name} by name, without its value`, () => {
        const message = refusal(() => call({ [name]: SHELL }));
        expect(message).toBe(`${name} in your shell names another Cloudflare account than envs/x.json cloudflare.accountId (${ID}). The scripts name the manifest's account themselves: unset ${name} (or set it to ${ID}) and run this again.`);
        expect(message).not.toContain(SHELL);
        expect(message).not.toContain(SHELL.slice(0, 8));
      });
    }
  }
});

describe('sandbox-dev names its main Cloudflare account (2026-12-09, D989)', () => {
  it("records cloudflare.accountId, the watchdog's account unchanged and marked as shared (D125)", () => {
    const m = loadEnv('sandbox-dev');
    expect(m.cloudflare.accountId).toBe('f0b1e2c42c3e5bd63992958a19d4abca');
    expect(m.watchdog?.cloudflare.accountId).toBe('f0b1e2c42c3e5bd63992958a19d4abca');
    expect(m.watchdog?.cloudflare.sameAccountAsApi).toBe(true);
  });

  it('the watchdog may share the API account only when the manifest says so, and only on testnet (D86, D125)', () => {
    const raw = customDomainRaw() as { cloudflare: Record<string, unknown>; watchdog: { cloudflare: Record<string, unknown> } };
    const wd = (c: Record<string, unknown>) => ({ ...raw, watchdog: { ...raw.watchdog, cloudflare: { ...raw.watchdog.cloudflare, ...c } } });
    expect(messages(wd({ accountId: CUSTOM_DOMAIN.accountId, sameAccountAsApi: true }))).toEqual([]);
    expect(messages(wd({ accountId: CUSTOM_DOMAIN.accountId })).join()).toContain("watchdog.cloudflare.accountId must be the watchdog's own account");
    // The flag with two different ids says something untrue.
    expect(messages(wd({ sameAccountAsApi: true })).join()).toContain("sameAccountAsApi says the watchdog shares the API's account, but its accountId is not cloudflare.accountId");
    // Without cloudflare.accountId there is nothing to compare: allowed, as before.
    const { accountId: _a, ...noMain } = raw.cloudflare;
    expect(messages({ ...wd({ sameAccountAsApi: true }), cloudflare: noMain })).toEqual([]);
    expect(messages(wd({ sameAccountAsApi: false })).join()).toContain('sameAccountAsApi');
    // A mainnet manifest is refused before the refinements run today (the network is testnet-only): the rule itself,
    // directly. The local*/sandbox* rule is the watchdog gen's (apps/watchdog/scripts/test/gen-wrangler.test.ts).
    expect(messages({ ...wd({ accountId: CUSTOM_DOMAIN.accountId, sameAccountAsApi: true }), network: 'mainnet' }).join()).toContain("network: Invalid enum value. Expected 'testnet'");
    const id = CUSTOM_DOMAIN.accountId;
    expect(watchdogAccountProblems('mainnet', id, { accountId: id, sameAccountAsApi: true })).toEqual([
      { field: 'sameAccountAsApi', message: 'watchdog.cloudflare.sameAccountAsApi is refused outside testnet: the watchdog runs on its own Cloudflare account (D86)' },
    ]);
    expect(watchdogAccountProblems('mainnet', id, { accountId: id }).map((p) => p.field)).toEqual(['accountId']);
    expect(watchdogAccountProblems('testnet', id, { accountId: id, sameAccountAsApi: true })).toEqual([]);
  });

  it('no committed manifest other than sandbox-dev sets watchdog.cloudflare.sameAccountAsApi', () => {
    const dir = dirname(manifestPath('sandbox-dev'));
    const setting = readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .filter((f) => (JSON.parse(readFileSync(join(dir, f), 'utf8')) as { watchdog?: { cloudflare?: { sameAccountAsApi?: unknown } } }).watchdog?.cloudflare?.sameAccountAsApi !== undefined);
    expect(setting).toEqual(['sandbox-dev.json']);
  });
});

describe('customDomainPlacement', () => {
  it('routes the whole hostname as a Custom Domain, with no workers.dev or preview URL', () => {
    expect(customDomainPlacement('apiUrl', 'https://api.id-dev.hanawallet.io')).toEqual({
      workers_dev: false,
      preview_urls: false,
      routes: [{ pattern: 'api.id-dev.hanawallet.io', custom_domain: true }],
    });
    expect(customDomainPlacement('apiUrl', 'https://api.id-dev.hanawallet.io/').routes[0]!.pattern).toBe('api.id-dev.hanawallet.io');
  });

  it('refuses what a Custom Domain cannot be', () => {
    expect(() => customDomainPlacement('f', 'http://api.example.com')).toThrow(/https/u);
    expect(() => customDomainPlacement('f', 'https://api.example.com:8443')).toThrow(/port/u);
    expect(() => customDomainPlacement('f', 'https://api.example.com/v1')).toThrow(/bare origin/u);
    expect(() => customDomainPlacement('f', 'https://api.example.com/?x=1')).toThrow(/bare origin/u);
    expect(() => customDomainPlacement('f', 'https://a.b.workers.dev')).toThrow(/workers.dev/u);
    expect(() => customDomainPlacement('f', 'https://localhost')).toThrow(/loopback/u);
    expect(() => customDomainPlacement('f', 'not a url')).toThrow(/not a URL/u);
  });
});

describe('manifest: a dev env on custom domains of one registrable domain (D404)', () => {
  it('parses: api, vault, auth and the email issuer under id-dev.hanawallet.io, the account pinned', () => {
    const m = customDomainManifest();
    expect(m.cloudflare.accountId).toBe(CUSTOM_DOMAIN.accountId);
    // One site: allowed in a dev env only (the vault shares a site with the pages and the API there).
    expect(new Set([m.apiUrl, m.vaultOrigin!, m.authOrigin!].map(siteOf))).toEqual(new Set(['https://hanawallet.io']));
  });

  it('the same layout is refused outside local*/sandbox* envs: production keeps the vault on its own site (D38)', () => {
    const issues = messages({ ...customDomainRaw(), name: 'staging' });
    expect(issues.join('\n')).toMatch(/authOrigin: vaultOrigin and authOrigin must be different sites outside local\*\/sandbox\* envs/u);
    expect(issues.join('\n')).toMatch(/vaultOrigin: vaultOrigin must be a different site from apiUrl/u);
  });

  it('cloudflare.accountId is 32 lowercase hex and never the watchdog account (D86)', () => {
    const raw = customDomainRaw() as { cloudflare: Record<string, unknown>; watchdog: { cloudflare: Record<string, unknown> } };
    expect(messages({ ...raw, cloudflare: { ...raw.cloudflare, accountId: 'ABC' } }).join()).toContain('32 lowercase hex');
    const same = { ...raw, watchdog: { ...raw.watchdog, cloudflare: { ...raw.watchdog.cloudflare, accountId: CUSTOM_DOMAIN.accountId } } };
    expect(messages(same).join()).toContain("watchdog.cloudflare.accountId must be the watchdog's own account");
  });

  it("the email issuer's iss follows its own custom-domain URL", () => {
    const raw = customDomainRaw() as { emailIssuer: Record<string, unknown> };
    const stale = { ...raw, emailIssuer: { ...raw.emailIssuer, iss: 'https://hana-id-email-issuer-sandbox-dev.tingtc.workers.dev/v1/email' } };
    expect(messages(stale).join()).toContain(`emailIssuer.iss must be ${CUSTOM_DOMAIN.emailIssuerUrl}/v1/email`);
  });
});
