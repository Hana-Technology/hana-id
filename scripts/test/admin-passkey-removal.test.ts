// `admin <env> passkey:removal:show` (scripts/lib/admin-passkey-removal.ts): read only, from both NEAR providers,
// which must agree; what it prints for no removal, a waiting one, one in force, a contract before v7 and a passkey
// with no account; and that it never calls anything but views.
import { describe, expect, it } from 'vitest';
import { type RemovalShowDeps, USAGE, type View, describe as describeRead, passkeyRemovalShow, when } from '../lib/admin-passkey-removal.ts';

const M = { name: 'sandbox-test', signer: 'signer.test.near' };
const SCOPE = 's5';
const KEY = '37'.repeat(32);
const IK = '15'.repeat(32);
const GOOGLE = 'df'.repeat(32);
const EMAIL = 'e0'.repeat(32);
const NOW = Date.UTC(2026, 11, 10, 9, 0);
const DUE = Date.UTC(2026, 11, 17, 14, 5);

interface Chain {
  v7?: boolean;
  account?: unknown;
  retirement?: unknown;
  calls: { method: string; args: Record<string, unknown> }[];
}

const members = [
  { key: GOOGLE, provider: 'google', effective_at_ms: 1, active: true, auto: false },
  { key: EMAIL, provider: 'email', effective_at_ms: 1, active: false, auto: false },
];
const waiting = { requested_by: GOOGLE, requested_at_ms: DUE - 7 * 86_400_000, effective_at_ms: DUE, in_force: false, in_force_at_ms: null, recorded: false };

function chain(o: Omit<Chain, 'calls'> = {}): Chain & { view: View } {
  const c: Chain = { calls: [], ...o };
  const view: View = async (method, args) => {
    c.calls.push({ method, args });
    if (method === 'get_config') return c.v7 === false ? { paused: false } : { paused: false, retire_delay_ms: 604_800_000 };
    if (method === 'get_identity') return { key: IK, status: 'own', opened: true, root: null, effective_at_ms: null, account_epoch: 4 };
    if (method === 'get_account') return c.account === undefined ? { root: { provider: 'passkey', sub: KEY }, members, epoch: 4, unlinked: [], retirement: c.retirement ?? null } : c.account;
    throw new Error(`unexpected call ${method}`);
  };
  return Object.assign(c, { view });
}

async function run(a: Chain & { view: View }, b: (Chain & { view: View }) | null = a, args: { scope?: string; key?: string } = { scope: SCOPE, key: KEY }) {
  const lines: string[] = [];
  const deps: RemovalShowDeps = { views: { primary: a.view, second: b ? b.view : null }, now: () => NOW, log: (l) => void lines.push(l) };
  const ok = await passkeyRemovalShow(M, args.scope, args.key, deps);
  return { ok, out: lines.join('\n') };
}

describe('admin passkey:removal:show', () => {
  it('reads three views from each provider, for the passkey as (scope, "passkey", key id), and nothing else', async () => {
    const a = chain();
    const b = chain();
    const r = await run(a, b);
    expect(r.ok).toBe(true);
    for (const c of [a, b]) {
      expect(c.calls.map((x) => x.method).sort()).toEqual(['get_account', 'get_config', 'get_identity']);
      expect(c.calls.find((x) => x.method === 'get_account')!.args).toEqual({ scope_id: SCOPE, provider: 'passkey', sub: KEY });
    }
    expect(r.out).toContain('Read only: nothing is sent or changed.');
    expect(r.out).toContain(`identity key (as the chain computes it): ${IK}`);
    expect(r.out).toContain('backup sign-ins: google (active), email (waiting)');
    expect(r.out).toContain('removal: none. No removal is waiting or in force for this passkey.');
    expect(r.out).toContain('Both NEAR providers agree.');
  });

  it('a waiting removal: when it takes force, when and by which kind of sign-in it was asked, and that only the user can stop it', async () => {
    const r = await run(chain({ retirement: waiting }));
    expect(r.out).toContain('asked: 2026-12-10 14:05 UTC, by a Google sign-in');
    expect(r.out).toContain('removal: WAITING. It takes force on 2026-12-17 14:05 UTC (in about 7 day(s)).');
    expect(r.out).toContain('choose "Keep this passkey". Staff can\'t stop it.');
    // Asked by the passkey itself, by an email sign-in, by one that has left since.
    expect((await run(chain({ retirement: { ...waiting, requested_by: IK } }))).out).toContain('by the passkey itself');
    expect((await run(chain({ retirement: { ...waiting, requested_by: EMAIL } }))).out).toContain('by an email sign-in');
    expect((await run(chain({ retirement: { ...waiting, requested_by: 'aa'.repeat(32) } }))).out).toContain('by a sign-in that is no longer in this wallet');
    // Never a sub or an address: the only keys printed are the identity key and none of the members'.
    expect(r.out).not.toContain(GOOGLE);
    expect(r.out).not.toContain(EMAIL);
    expect(when(DUE)).toBe('2026-12-17 14:05 UTC');
  });

  it('a removal in force: since when, and whether it is final', async () => {
    const inForce = { ...waiting, in_force: true, in_force_at_ms: DUE };
    const open = await run(chain({ retirement: inForce }));
    expect(open.out).toContain('removal: IN FORCE since 2026-12-17 14:05 UTC. This passkey no longer opens the wallet.');
    expect(open.out).toContain('not recorded on chain yet');
    const final = await run(chain({ retirement: { ...inForce, recorded: true } }));
    expect(final.out).toContain('It is recorded on chain: final. Nobody, staff included, can undo it.');
  });

  it('a contract before layout v7, a passkey with no account, and a wallet whose first sign-in is not this passkey', async () => {
    expect((await run(chain({ v7: false }))).out).toContain('before layout v7');
    expect((await run(chain({ account: null }))).out).toContain('The chain has no account rooted at this passkey in this scope');
    expect((await run(chain({ account: { root: { provider: 'google', sub: '1' }, members: [], epoch: 1, unlinked: [] } }))).out).toContain('only a wallet\'s first sign-in, a passkey, can be removed');
  });

  it('the two providers differ: nothing is shown as fact; one provider only: shown, marked not confirmed', async () => {
    const differ = await run(chain({ retirement: waiting }), chain());
    expect(differ.ok).toBe(false);
    expect(differ.out).toContain('NOT CONFIRMED: the two NEAR providers give different answers');
    expect(differ.out).not.toContain('WAITING');
    const one = await run(chain({ retirement: waiting }), null);
    expect(one.ok).toBe(false);
    expect(one.out).toContain('WAITING');
    expect(one.out).toContain('NOT CONFIRMED: this env names one NEAR provider only');
  });

  it('refuses a missing or malformed scope or key, and an answer in an unknown shape, before or without printing dates', async () => {
    for (const args of [{}, { scope: SCOPE }, { key: KEY }, { scope: 'S!', key: KEY }, { scope: SCOPE, key: 'abc' }, { scope: SCOPE, key: 'AB'.repeat(32) }]) await expect(run(chain(), undefined, args)).rejects.toThrow(USAGE);
    await expect(run(chain({ retirement: { requested_by: 'x' } }))).rejects.toThrow('a shape this command does not know');
    await expect(run(chain({ account: { root: 'x' } }))).rejects.toThrow('a shape this command does not know');
    expect(describeRead({ identityKey: IK, account: null, retireDelayMs: null }, NOW)).toHaveLength(2);
  });
});
