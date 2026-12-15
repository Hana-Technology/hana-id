// auth/export-path.ts: the path a page derives a key from (the export window, Passport Home). D1045: a Google or email
// backup of a wallet made with a passkey gets the passkey's own path only where the page asks for it (`passkeyRoot`,
// the export window in a build with passkeys on), and only once both NEAR providers name that same root. Passport Home
// does not ask, so it refuses such a backup exactly as before.
import { identityKeyHex } from '@hana-id/core';
import { describe, expect, it, vi } from 'vitest';
import { ExportPathError, exportPath } from '../../src/auth/export-path.ts';
import type { NearReader } from '../../src/auth/near-rpc.ts';

const SIGNER = 'signer.testnet';
const SCOPE = 's1';
const G = { provider: 'google' as const, sub: '1098765432' };
const PK_SUB = 'ab'.repeat(32);
const PK = { provider: 'passkey', sub: PK_SUB };

type View = (provider: string, sub: string) => Record<string, unknown> | undefined;
const own = (p: string, s: string) => ({ key: identityKeyHex(SCOPE, p, s), status: 'own', opened: true, account_epoch: 0 });
const memberOf =
  (root: { provider: string; sub: string }, status: 'member' | 'pending' = 'member'): View =>
  (p, s) =>
    p === 'google' ? { key: identityKeyHex(SCOPE, p, s), status, opened: false, root, effective_at_ms: 5, account_epoch: 1 } : undefined;

/** A reader whose first provider answers `first` and whose second answers `second` (null: no second provider). */
function reader(first: View, second: View | null | 'down' = first): { near: NearReader; calls: string[] } {
  const calls: string[] = [];
  const views = (name: string, v: View) => async (method: string, args: unknown) => {
    const a = args as { provider: string; sub: string };
    calls.push(`${name}:${method}:${a.provider}`);
    return v(a.provider, a.sub) ?? own(a.provider, a.sub);
  };
  const primary = views('primary', first);
  const down = async () => {
    throw new Error('unreachable');
  };
  const near: NearReader = {
    getSession: vi.fn(),
    txOutcome: vi.fn(),
    view: (_signer, method, args) => primary(method, args),
    independent: () => (second === null ? null : { primary, second: second === 'down' ? down : views('second', second) }),
  };
  return { near, calls };
}

const failure = async (p: Promise<unknown>): Promise<ExportPathError> => {
  try {
    await p;
  } catch (e) {
    if (e instanceof ExportPathError) return e;
    throw e;
  }
  throw new Error('expected a refusal');
};

describe('exportPath', () => {
  it('an identity on its own: its own path, on one provider’s word (only the MPC can answer for it)', async () => {
    for (const passkeyRoot of [undefined, false, true]) {
      const { near, calls } = reader(() => undefined);
      expect(await exportPath({ near, signer: SIGNER, scopeId: SCOPE, who: G, keyIndex: 0, ...(passkeyRoot === undefined ? {} : { passkeyRoot }) })).toEqual({ path: `${SCOPE}#google#${G.sub}#0`, linked: false });
      expect(calls).toEqual(['primary:get_identity:google']);
    }
  });

  it('a backup of a passkey’s wallet, where the page asks: the passkey’s own path, after both providers answered for the backup and for the passkey', async () => {
    const { near, calls } = reader(memberOf(PK));
    expect(await exportPath({ near, signer: SIGNER, scopeId: SCOPE, who: G, keyIndex: 0, passkeyRoot: true })).toEqual({ path: `${SCOPE}#passkey#${PK_SUB}#0`, linked: true });
    for (const c of ['primary:get_identity:google', 'second:get_identity:google', 'primary:get_identity:passkey', 'second:get_identity:passkey']) expect(calls).toContain(c);
  });

  it('where the page does not ask (Passport Home): refused as before, `root_unsupported`, with no second-provider read', async () => {
    for (const passkeyRoot of [undefined, false]) {
      const { near, calls } = reader(memberOf(PK));
      const e = await failure(exportPath({ near, signer: SIGNER, scopeId: SCOPE, who: G, keyIndex: 0, ...(passkeyRoot === undefined ? {} : { passkeyRoot }) }));
      expect(e.code).toBe('login_method_unavailable');
      expect(e.reason).toBe('root_unsupported');
      expect(calls).toEqual(['primary:get_identity:google']);
    }
  });

  it('the second provider disagrees (own, or another passkey): path_disputed', async () => {
    for (const second of [(() => undefined) as View, memberOf({ provider: 'passkey', sub: 'cd'.repeat(32) })]) {
      const e = await failure(exportPath({ near: reader(memberOf(PK), second).near, signer: SIGNER, scopeId: SCOPE, who: G, keyIndex: 0, passkeyRoot: true }));
      expect(e.code).toBe('api_unavailable');
      expect(e.reason).toBe('path_disputed');
    }
  });

  it('a provider says the passkey is not an account root: path_disputed', async () => {
    const liar: View = (p, s) => (p === 'passkey' ? { key: identityKeyHex(SCOPE, p, s), status: 'member', opened: true, root: { provider: 'email', sub: 'e1.x' }, effective_at_ms: 1, account_epoch: 1 } : memberOf(PK)(p, s));
    const e = await failure(exportPath({ near: reader(memberOf(PK), liar).near, signer: SIGNER, scopeId: SCOPE, who: G, keyIndex: 0, passkeyRoot: true }));
    expect(e.reason).toBe('path_disputed');
  });

  it('no second provider, or one that doesn’t answer: path_unconfirmed, never the backup’s own path', async () => {
    for (const second of [null, 'down'] as const) {
      const e = await failure(exportPath({ near: reader(memberOf(PK), second).near, signer: SIGNER, scopeId: SCOPE, who: G, keyIndex: 0, passkeyRoot: true }));
      expect(e.code).toBe('api_unavailable');
      expect(e.reason).toBe('path_unconfirmed');
    }
  });

  it('a provider that fails once (a 429) is asked again after a pause, on its own: the path is confirmed', async () => {
    const r = reader(memberOf(PK));
    const second = r.near.independent(SIGNER)!.second;
    let failures = 1;
    const flaky = async (method: string, args: unknown) => {
      if (failures-- > 0) throw new Error('NEAR RPC HTTP 429');
      return second(method, args);
    };
    const near: NearReader = { ...r.near, independent: () => ({ primary: r.near.independent(SIGNER)!.primary, second: flaky }) };
    const out = await exportPath({ near, signer: SIGNER, scopeId: SCOPE, who: G, keyIndex: 0, passkeyRoot: true });
    expect(out.linked).toBe(true);
    // One failure, its retry, then the root's own read on that provider.
    expect(failures).toBe(-2);
  });

  it('a waiting backup: link_pending', async () => {
    const e = await failure(exportPath({ near: reader(memberOf(PK, 'pending')).near, signer: SIGNER, scopeId: SCOPE, who: G, keyIndex: 0, passkeyRoot: true }));
    expect(e.code).toBe('link_pending');
    expect(e.reason).toBe('link_pending');
  });

  it('a passkey root whose sub is not 64 lowercase hex characters: refused, with the option too', async () => {
    const e = await failure(exportPath({ near: reader(memberOf({ provider: 'passkey', sub: 'AB'.repeat(32) })).near, signer: SIGNER, scopeId: SCOPE, who: G, keyIndex: 0, passkeyRoot: true }));
    expect(e.reason).toBe('root_unsupported');
  });

  it('a Google or email root is as before, with or without the option', async () => {
    const E = { provider: 'email', sub: 'e1.x' };
    for (const passkeyRoot of [false, true]) {
      expect(await exportPath({ near: reader(memberOf(E)).near, signer: SIGNER, scopeId: SCOPE, who: G, keyIndex: 2, passkeyRoot })).toEqual({ path: `${SCOPE}#email#e1.x#2`, linked: true });
    }
  });
});
