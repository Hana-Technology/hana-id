// passkey-spec.md piece 6, P5-a: the manifest's `passkey` block, the switch that writes the API's `PASSKEYS = "on"` and
// the pages' `HanaEnv.passkey`: optional, off when absent, its passkey domain exactly the auth origin's host, refused
// on any network but testnet, never without an email issuer (D1062); of the checked-in manifests only sandbox-dev's turns
// it on (D1068), with its auth origin's host.
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { manifestPath, manifestSchema, passkeyEmailIssuerProblem, passkeyProblems } from './index.ts';

/** sandbox-dev's manifest without its passkey block (D1068), the base each case adds its own block to. */
const sandbox = (): Record<string, unknown> => {
  const m = JSON.parse(readFileSync(manifestPath('sandbox-dev'), 'utf8')) as Record<string, unknown>;
  delete m.passkey;
  return m;
};
const messages = (m: unknown): string[] => {
  const r = manifestSchema.safeParse(m);
  return r.success ? [] : r.error.issues.map((i) => i.message);
};
const authHost = (): string => new URL(sandbox().authOrigin as string).hostname;

describe('passkey (P5-a)', () => {
  it('is optional and off when absent; a strict object with the passkey domain', () => {
    expect(manifestSchema.parse(sandbox()).passkey).toBeUndefined();
    expect(messages({ ...sandbox(), passkey: { rpId: authHost() } })).toEqual([]);
    expect(manifestSchema.parse({ ...sandbox(), passkey: { rpId: authHost() } }).passkey).toEqual({ rpId: authHost() });
    for (const bad of [{}, { rpId: '' }, { rpId: 5 }, { rpId: authHost(), extra: 1 }, { enabled: true }, true, 'on']) {
      expect(messages({ ...sandbox(), passkey: bad }).length, JSON.stringify(bad)).toBeGreaterThan(0);
    }
  });

  it('the passkey domain is the auth origin’s exact host: never a parent name, another host, or a port or scheme', () => {
    const host = authHost();
    const parent = host.split('.').slice(1).join('.');
    for (const rpId of [parent, `x.${host}`, host.toUpperCase(), `${host}:443`, `https://${host}`, 'localhost', 'hanawallet.io']) {
      expect(messages({ ...sandbox(), passkey: { rpId } }), rpId).toEqual([expect.stringMatching(/passkey\.rpId must be the auth origin’s exact host/u)]);
    }
    // No auth origin: refused (there is no passkey domain without one).
    const noAuth = sandbox();
    delete noAuth.authOrigin;
    delete noAuth.vaultOrigin;
    expect(passkeyProblems({ network: 'testnet', rpcFallback: 'https://rpc2.example', passkey: { rpId: host } })).toEqual(['passkey needs authOrigin: the passkey domain is the auth origin’s host']);
    expect(messages({ ...noAuth, passkey: { rpId: host } })).toContain('passkey needs authOrigin: the passkey domain is the auth origin’s host');
  });

  it('is refused on any network but testnet', () => {
    const authOrigin = 'https://auth.example';
    const rpcFallback = 'https://rpc2.example';
    expect(passkeyProblems({ network: 'testnet', authOrigin, rpcFallback, passkey: { rpId: 'auth.example' } })).toEqual([]);
    expect(passkeyProblems({ network: 'mainnet', authOrigin })).toEqual([]);
    expect(passkeyProblems({ network: 'mainnet', authOrigin, rpcFallback, passkey: { rpId: 'auth.example' } })).toEqual([expect.stringMatching(/testnet only.*production's passkey domain/u)]);
    // Today the schema takes no network but testnet at all, so a mainnet manifest is refused before this rule is
    // reached; the rule is in the schema's own checks for the day the network list grows.
    expect(messages({ ...sandbox(), network: 'mainnet', passkey: { rpId: authHost() } }).length).toBeGreaterThan(0);
  });

  it('needs a second NEAR provider (piece 6-1: the vault refuses every passkey with one)', () => {
    const one = sandbox();
    delete one.rpcFallback;
    delete one.rpcFallbackSpares;
    delete one.rpcFallbackOperator;
    expect(messages({ ...one, passkey: { rpId: authHost() } })).toContain('passkey needs rpcFallback: the vault checks each passkey on two NEAR providers and refuses it with one');
    expect(messages({ ...sandbox(), passkey: { rpId: authHost() } })).toEqual([]);
    expect(passkeyProblems({ network: 'testnet', authOrigin: 'https://auth.example', passkey: { rpId: 'auth.example' } })).toEqual(['passkey needs rpcFallback: the vault checks each passkey on two NEAR providers and refuses it with one']);
  });

  it('needs emailIssuer (D1062): a backup of a passkey wallet needs the issuer as the channel for its notice', () => {
    const NEEDS = 'passkey needs emailIssuer: a backup of a passkey wallet is refused without a channel for its notice, and the email issuer is that channel (D1062)';
    // sandbox-dev has an email issuer: the block is taken.
    expect(sandbox().emailIssuer).toBeDefined();
    expect(messages({ ...sandbox(), passkey: { rpId: authHost() } })).toEqual([]);
    // Without one: refused, with exactly this message.
    const noIssuer = sandbox();
    delete noIssuer.emailIssuer;
    expect(messages(noIssuer)).toEqual([]);
    expect(messages({ ...noIssuer, passkey: { rpId: authHost() } })).toEqual([NEEDS]);
    expect(manifestSchema.safeParse({ ...noIssuer, passkey: { rpId: authHost() } }).error?.issues.map((i) => i.path)).toEqual([['passkey']]);
    // The rule alone.
    expect(passkeyEmailIssuerProblem({})).toBeNull();
    expect(passkeyEmailIssuerProblem({ emailIssuer: {} })).toBeNull();
    expect(passkeyEmailIssuerProblem({ passkey: { rpId: 'auth.example' }, emailIssuer: {} })).toBeNull();
    expect(passkeyEmailIssuerProblem({ passkey: { rpId: 'auth.example' } })).toBe(NEEDS);
  });

  it('every checked-in manifest still validates', () => {
    const dir = new URL('../../../envs/', import.meta.url);
    const files = readdirSync(dir).filter((x) => x.endsWith('.json'));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) expect(messages(JSON.parse(readFileSync(new URL(f, dir), 'utf8'))), f).toEqual([]);
  });

  it('of the checked-in manifests only sandbox-dev turns it on (D1068), with exactly its auth origin’s host', () => {
    const dir = new URL('../../../envs/', import.meta.url);
    const on: string[] = [];
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
      const m = JSON.parse(readFileSync(new URL(f, dir), 'utf8')) as { passkey?: unknown };
      if (m.passkey !== undefined) on.push(f);
    }
    expect(on).toEqual(['sandbox-dev.json']);
    const m = JSON.parse(readFileSync(manifestPath('sandbox-dev'), 'utf8')) as { passkey?: unknown; authOrigin: string };
    expect(m.passkey).toEqual({ rpId: 'hana-id-auth-sandbox-dev.tingtc.workers.dev' });
    expect(new URL(m.authOrigin).hostname).toBe('hana-id-auth-sandbox-dev.tingtc.workers.dev');
  });

  it('sandbox-dev pins Passport Home’s passkey exit client beside the two it had (D1068 point 2: pinned before it goes on chain)', () => {
    const m = JSON.parse(readFileSync(manifestPath('sandbox-dev'), 'utf8')) as { watchdog: { pinnedExitClients: [string, string][] } };
    expect(m.watchdog.pinnedExitClients.map(([p, a]) => `${p}/${a}`)).toEqual(['google/875896396522-n0ekvvusgt889or6gi6og211qvjii0pc.apps.googleusercontent.com', 'email/hana-home', 'passkey/hana-home']);
  });
});
