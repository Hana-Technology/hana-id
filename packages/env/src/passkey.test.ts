// passkey-spec.md piece 6, P5-a: the manifest's `passkey` block, the switch that writes the API's `PASSKEYS = "on"` and
// the pages' `HanaEnv.passkey`: optional, off when absent, its passkey domain exactly the auth origin's host, refused
// on any network but testnet; no checked-in manifest turns it on (sandbox-dev's keeps it off).
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { manifestPath, manifestSchema, passkeyProblems } from './index.ts';

const sandbox = (): Record<string, unknown> => JSON.parse(readFileSync(manifestPath('sandbox-dev'), 'utf8')) as Record<string, unknown>;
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
    delete one.rpcFallbackOperator;
    expect(messages({ ...one, passkey: { rpId: authHost() } })).toContain('passkey needs rpcFallback: the vault checks each passkey on two NEAR providers and refuses it with one');
    expect(messages({ ...sandbox(), passkey: { rpId: authHost() } })).toEqual([]);
    expect(passkeyProblems({ network: 'testnet', authOrigin: 'https://auth.example', passkey: { rpId: 'auth.example' } })).toEqual(['passkey needs rpcFallback: the vault checks each passkey on two NEAR providers and refuses it with one']);
  });

  it('no checked-in manifest turns it on', () => {
    const dir = new URL('../../../envs/', import.meta.url);
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) expect((JSON.parse(readFileSync(new URL(f, dir), 'utf8')) as { passkey?: unknown }).passkey, f).toBeUndefined();
  });
});
