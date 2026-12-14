// Manifest `near` block (D740, D797): the hackathon demo contracts' accounts.
import { readFileSync } from 'node:fs';
import { isPublishableKey, isTestPublishableKey } from '@hana-id/core';
import { describe, expect, it } from 'vitest';
import { TEST_PUBLISHABLE_KEY_RE, loadEnv, manifestPath, manifestSchema } from './index.ts';

const raw = (): Record<string, unknown> => JSON.parse(readFileSync(manifestPath('sandbox-dev'), 'utf8')) as Record<string, unknown>;
const issues = (m: Record<string, unknown>) => manifestSchema.safeParse(m).error?.issues.map((i) => `${i.path.join('.')}: ${i.message}`) ?? [];
const withBook = (demoGuestbook: unknown, base: Record<string, unknown> = raw()) => ({ ...base, near: { demoGuestbook } });
type Near = { demoGuestbook?: string; demoStamps?: string; relay: { account: string; receivers: string[] } };
/** sandbox-dev's near block with demoStamps set to `demoStamps` (and, unless `listed` is false, in the receivers). */
const withStamps = (demoStamps: unknown, listed = true) => {
  const m = raw();
  const near = m.near as Near;
  const receivers = listed ? [near.demoGuestbook!, demoStamps as string] : [near.demoGuestbook!];
  return { ...m, near: { ...near, demoStamps, relay: { ...near.relay, receivers } } };
};

describe('manifestSchema: near.demoGuestbook (D740)', () => {
  it('sandbox-dev names its guestbook after its other accounts', () => {
    const env = loadEnv('sandbox-dev');
    expect(env.near?.demoGuestbook).toBe('hana-id-guestbook-dev1.testnet');
    expect(env.signer).toBe('hana-id-signer-dev1.testnet');
  });

  it('is optional, and so is the block', () => {
    const { near: _, ...rest } = raw();
    expect(manifestSchema.parse(rest).near).toBeUndefined();
    expect(manifestSchema.parse({ ...rest, near: {} }).near).toEqual({});
  });

  it('accepts a top-level or sub-account ending in .testnet', () => {
    for (const ok of ['guestbook.testnet', 'hana-id-guestbook-dev2.testnet', 'book.hana-id.testnet']) expect(issues(withBook(ok)), ok).toEqual([]);
  });

  it('refuses an account that is not .testnet on testnet: implicit, .near, other suffixes', () => {
    for (const bad of ['a'.repeat(64), 'guestbook.near', 'guestbook.testnet.near', 'testnet', 'guestbook.sputnikv2']) {
      expect(issues(withBook(bad)), bad).toEqual([`near.demoGuestbook: near.demoGuestbook ${bad} must be a .testnet account on testnet`]);
    }
  });

  it('refuses an invalid account id', () => {
    for (const bad of ['Guestbook.testnet', 'guest book.testnet', '', 'x', 7, null]) expect(manifestSchema.safeParse(withBook(bad)).success, String(bad)).toBe(false);
  });

  it('refuses unknown keys in the block', () => {
    expect(manifestSchema.safeParse({ ...raw(), near: { demoGuestbook: 'guestbook.testnet', relayer: 'x.testnet' } }).success).toBe(false);
  });

  it('must be its own account: never the signer, relayer, owner, MPC or a governance account', () => {
    const m = raw();
    const council = m.council as { factory: string; dao: string; members: string[] };
    const watchdog = m.watchdog as { account: string };
    const taken: [string, string][] = [
      ['signer', m.signer as string],
      ['relayer', m.relayer as string],
      ['owner', m.owner as string],
      ['council.factory', council.factory],
      ['council.dao', council.dao],
      ['a council member', council.members[1]!],
      ['a watchdog', (m.watchdogs as string[])[0]!],
      ['watchdog.account', watchdog.account],
    ];
    for (const [role, account] of taken) {
      expect(issues(withBook(account)), role).toContain(`near.demoGuestbook: near.demoGuestbook must be its own account, not ${role} (${account}): deploy-guestbook deploys code to it`);
    }
    // The MPC is v1.signer-prod.testnet on sandbox-dev (a .testnet sub-account): the suffix rule alone would let it through.
    expect(issues(withBook(m.mpc))).toEqual([`near.demoGuestbook: near.demoGuestbook must be its own account, not mpc (${String(m.mpc)}): deploy-guestbook deploys code to it`]);
  });
});

describe('manifestSchema: near.demoStamps (D797)', () => {
  it('sandbox-dev names its stamps contract after its other accounts and relays to it', () => {
    const env = loadEnv('sandbox-dev');
    expect(env.near?.demoStamps).toBe('hana-id-stamps-dev1.testnet');
    expect(env.near?.relay?.receivers).toContain('hana-id-stamps-dev1.testnet');
    expect(env.near?.relay?.receivers).toContain(env.near?.demoGuestbook);
  });

  it('is optional (and its site key goes with it, D958)', () => {
    const m = raw();
    const { demoStamps: _, demoStampsPublishableKey: _key, ...near } = m.near as Near & { demoStampsPublishableKey?: string };
    expect(issues({ ...m, near })).toEqual([]);
  });

  it('accepts a top-level or sub-account ending in .testnet that the relay lists', () => {
    for (const ok of ['stamps.testnet', 'hana-id-stamps-dev2.testnet', 'stamps.hana-id.testnet']) expect(issues(withStamps(ok)), ok).toEqual([]);
  });

  it('must be one of near.relay.receivers, and needs the relay', () => {
    expect(issues(withStamps('stamps.testnet', false))).toEqual(['near.demoStamps: near.demoStamps stamps.testnet must be one of near.relay.receivers: its stamps are relayed meta transactions']);
    const m = raw();
    const { relay: _, ...near } = m.near as Near;
    expect(issues({ ...m, near: { ...near, demoStamps: 'stamps.testnet' } })).toEqual(['near.demoStamps: near.demoStamps stamps.testnet must be one of near.relay.receivers: its stamps are relayed meta transactions']);
  });

  it('refuses an account that is not .testnet on testnet', () => {
    for (const bad of ['a'.repeat(64), 'stamps.near', 'stamps.testnet.near', 'testnet']) {
      expect(issues(withStamps(bad)), bad).toContain(`near.demoStamps: near.demoStamps ${bad} must be a .testnet account on testnet`);
    }
  });

  it('refuses an invalid account id', () => {
    for (const bad of ['Stamps.testnet', 'st amps.testnet', '', 7, null]) expect(manifestSchema.safeParse(withStamps(bad)).success, String(bad)).toBe(false);
  });

  it('must be its own account: never the guestbook, the relay account, the signer or another named account', () => {
    const m = raw();
    const near = m.near as Near;
    expect(issues(withStamps(near.demoGuestbook))).toContain(`near.demoStamps: near.demoStamps must be its own account, not near.demoGuestbook (${near.demoGuestbook}): deploy-stamps deploys code to it`);
    for (const [role, account] of [
      ['signer', m.signer as string],
      ['relayer', m.relayer as string],
      ['owner', m.owner as string],
      ['mpc', m.mpc as string],
      ['a watchdog', (m.watchdogs as string[])[0]!],
    ] as const) {
      expect(issues(withStamps(account)), role).toContain(`near.demoStamps: near.demoStamps must be its own account, not ${role} (${account}): deploy-stamps deploys code to it`);
    }
    // The relay account may not be the stamps contract (its keys pay for every relay).
    expect(issues({ ...m, near: { ...near, demoStamps: near.relay.account, relay: { ...near.relay, receivers: [near.demoGuestbook!] } } }).join(' ')).toContain('near.relay.account must be its own account, not the near.demoStamps');
  });
});

describe('manifestSchema: near.demoStampsPublishableKey (D958)', () => {
  const withKey = (key: unknown, stamps = true) => {
    const m = raw();
    const { demoStamps, ...near } = m.near as Near & { demoStampsPublishableKey?: string };
    return { ...m, near: { ...near, ...(stamps ? { demoStamps } : {}), demoStampsPublishableKey: key } };
  };

  it('sandbox-dev names the stamps site\'s public test key (Stamp Trail, docs/operations.md "Hosted stamps demo")', () => {
    expect(loadEnv('sandbox-dev').near?.demoStampsPublishableKey).toBe('pk_test_Krd4BctwkZYeHB2yTqnV3HgAGX6huXXWZ');
  });

  it('is optional', () => {
    const m = raw();
    const { demoStampsPublishableKey: _, ...near } = m.near as Near & { demoStampsPublishableKey?: string };
    expect(issues({ ...m, near })).toEqual([]);
  });

  it('takes a pk_test_ key only: never pk_live_, never another shape', () => {
    expect(issues(withKey('pk_test_LDdtACFeHCNnfAE7rjZJchv7C88kHEPu7'))).toEqual([]);
    for (const bad of [`pk_live_${'1'.repeat(32)}`, `sk_test_${'1'.repeat(32)}`, 'pk_test_short', 'pk_test_0OIl0OIl0OIl0OIl0OIl', '', 42]) {
      expect(issues(withKey(bad)).join('\n')).toMatch(/demoStampsPublishableKey/u);
    }
  });

  it('needs near.demoStamps', () => {
    expect(issues(withKey('pk_test_LDdtACFeHCNnfAE7rjZJchv7C88kHEPu7', false))).toContain(
      "near.demoStampsPublishableKey: near.demoStampsPublishableKey needs near.demoStamps: it is the stamps site's key, and there is no stamps site without the contract",
    );
  });

  // Core is imported at the top, with the file: a dynamic import here loaded all of core inside the test's own 5 s,
  // which a loaded machine (the full check, every package at once) went past once.
  it('has the shape of core\'s isPublishableKey, pk_test_ only', () => {
    for (const k of ['pk_test_LDdtACFeHCNnfAE7rjZJchv7C88kHEPu7', `pk_live_${'1'.repeat(32)}`, 'pk_test_abc', `pk_test_${'a'.repeat(64)}`, `pk_test_${'a'.repeat(65)}`, 'pk_test_0000000000000000']) {
      expect(TEST_PUBLISHABLE_KEY_RE.test(k), k).toBe(isPublishableKey(k) && isTestPublishableKey(k));
    }
  });
});
