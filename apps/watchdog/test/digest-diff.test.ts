import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import type { ChainSnapshot } from '../src/chain.ts';
import { DEFAULT_RETIRE_DELAY_MS, diffChain, stable, type StoredSnapshot } from '../src/diff.ts';
import { maybeSendDigest } from '../src/digest.ts';
import { Store } from '../src/store.ts';
import { iso } from '../src/time.ts';
import { alertsOf, baseConfig, baseGovernance, councilPolicy, HOUR, initialized, MIN, NO_GRACE, OWNER, RecordingNotifier, T0 } from './helpers.ts';

const DAO_CODE = 'DAOcode1111111111111111111111111111111111111';
const SIGNER_CODE = 'SignerCode11111111111111111111111111111111111';
const snap = (over: { config?: Partial<ChainSnapshot['config']>; governance?: Partial<ChainSnapshot['governance']>; owner?: ChainSnapshot['owner']; passkey?: ChainSnapshot['passkey']; passkeyProblem?: ChainSnapshot['passkeyProblem']; signerCodeHash?: string } = {}): ChainSnapshot => ({
  keyChanges: [],
  issuer: null,
  issuerKeys: null,
  email: { issuer: null, issuerKeys: null, selfIssued: null, hasSelfIssuedView: true },
  linkStats: null,
  linkStatsProblem: null,
  passkey: over.passkey ?? null,
  passkeyProblem: over.passkeyProblem ?? null,
  config: { ...baseConfig(), ...over.config },
  governance: { ...baseGovernance(), ...over.governance },
  owner: over.owner !== undefined ? over.owner : { account_id: OWNER, code_hash: DAO_CODE, policy: councilPolicy() },
  signerCodeHash: over.signerCodeHash ?? SIGNER_CODE,
});
const stored = (s: ChainSnapshot): StoredSnapshot => ({ at: T0, config: s.config, governance: s.governance, keyChanges: [], owner: s.owner, signerCodeHash: s.signerCodeHash ?? undefined });
const none = { paused: false, deletedUpdaterKeys: [] };

describe('diffChain', () => {
  it('finds nothing when nothing changed, whatever the key order', () => {
    const s = snap();
    const reordered = JSON.parse(JSON.stringify(stored(s)), (_k, v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).reverse()) : v)) as StoredSnapshot;
    expect(diffChain(reordered, s, T0, none)).toEqual({ critical: [], warning: [], matured: [] });
    expect(stable({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe('{"a":[2,{"c":2,"d":1}],"b":1}');
  });

  it('treats a shared-client addition maturing as scheduled as info', () => {
    const prev = snap({ config: { pending_shared_clients: [{ provider: 'google', aud: 's1', effective_at_ms: T0 }] } });
    const cur = snap({ config: { shared_clients: [['google', 's1']], pending_shared_clients: [] } });
    expect(diffChain(stored(prev), cur, T0 + MIN, none)).toMatchObject({ warning: [], matured: [{ field: 'shared_clients' }] });
  });

  it('treats an exit client maturing as scheduled as info, and a change of the exit lists as critical (D468)', () => {
    const prev = snap({ config: { exit_clients: [], pending_exit_clients: [{ provider: 'google', aud: 'exit', effective_at_ms: T0 }] } });
    const cur = snap({ config: { exit_clients: [['google', 'exit']], pending_exit_clients: [] } });
    expect(diffChain(stored(prev), cur, T0 + MIN, none)).toMatchObject({ critical: [], matured: [{ field: 'exit_clients' }] });
    // A pending addition appearing, an in-force removal and a matured-without-its-pending change are critical.
    const fresh = snap({ config: { exit_clients: [], pending_exit_clients: [] } });
    const proposed = snap({ config: { exit_clients: [], pending_exit_clients: [{ provider: 'google', aud: 'evil', effective_at_ms: T0 + HOUR }] } });
    expect(diffChain(stored(fresh), proposed, T0, none).critical.map((c) => c.field)).toEqual(['pending_exit_clients']);
    const inForce = snap({ config: { exit_clients: [['google', 'exit']], pending_exit_clients: [] } });
    const removed = snap({ config: { exit_clients: [], pending_exit_clients: [] } });
    expect(diffChain(stored(inForce), removed, T0, none).critical.map((c) => c.field)).toEqual(['exit_clients']);
  });

  it('reads a pre-v4 contract or snapshot as no exit fields: no alert, that run is the baseline', () => {
    const v3 = snap();
    const v4 = snap({ config: { exit_clients: [['google', 'exit']], pending_exit_clients: [] } });
    expect(diffChain(stored(v3), v3, T0, none)).toEqual({ critical: [], warning: [], matured: [] });
    // A snapshot from before the watchdog knew the fields: its first v4 read is the baseline.
    expect(diffChain(stored(v3), v4, T0, none).critical.map((c) => c.field)).not.toContain('exit_clients');
    expect(diffChain(stored(v4), v4, T0, none)).toEqual({ critical: [], warning: [], matured: [] });
    // A first run on a pre-v4 contract is quiet; a first run on v4 alerts an exit client still pending.
    expect(diffChain(null, v3, T0, none).critical).toEqual([]);
    const pendingFirst = snap({ config: { exit_clients: [], pending_exit_clients: [{ provider: 'google', aud: 'exit', effective_at_ms: T0 + HOUR }] } });
    expect(diffChain(null, pendingFirst, T0, none).critical.map((c) => c.field)).toEqual(['pending_exit_clients']);
  });

  it('alerts on an addition that appears without having been pending', () => {
    const cur = snap({ config: { console_audiences: [['google', 'console.apps'], ['google', 'evil.apps']] } });
    expect(diffChain(stored(snap()), cur, T0, none).critical.map((c) => c.field)).toEqual(['console_audiences']);
  });

  it('skips only its own pause and updater-key deletions', () => {
    const prev = stored(snap());
    const cur = snap({ config: { paused: true }, governance: { updater_keys: [] } });
    const self = { paused: true, deletedUpdaterKeys: [...baseGovernance().updater_keys] };
    expect(diffChain(prev, cur, T0, self).critical).toEqual([]);
    // One more key gone than it deleted: alerted.
    expect(diffChain(prev, cur, T0, { paused: true, deletedUpdaterKeys: [baseGovernance().updater_keys[0]!] }).critical.map((c) => c.field)).toEqual(['updater_keys']);
  });

  it("alerts critical on any change of the owner DAO's policy or code (a ChangePolicy, AddMember or RemoveMember)", () => {
    const prev = stored(snap());
    const owner = (policy: unknown, code_hash = DAO_CODE) => snap({ owner: { account_id: OWNER, code_hash, policy } });
    const p = councilPolicy() as { roles: { kind: { Group: string[] } }[]; default_vote_policy: object };
    // A fourth member, a 1-of-n threshold, an Everyone role, new DAO code: each is critical.
    const added = { ...p, roles: [{ ...p.roles[0], kind: { Group: ['a.test.near', 'b.test.near', 'c.test.near', 'x.test.near'] } }] };
    const oneOf = { ...p, default_vote_policy: { weight_kind: 'RoleWeight', quorum: '0', threshold: [1, 3] } };
    const everyone = { ...p, roles: [...p.roles, { name: 'all', kind: 'Everyone', permissions: ['*:AddProposal'], vote_policy: {} }] };
    for (const policy of [added, oneOf, everyone]) {
      const d = diffChain(prev, owner(policy), T0, none);
      expect(d.critical).toEqual([{ field: 'owner_policy', before: councilPolicy(), after: policy }]);
    }
    expect(diffChain(prev, owner(councilPolicy(), 'OtherCode111111111111111111111111111111111111'), T0, none).critical.map((c) => c.field)).toEqual(['owner_code_hash']);
    // The same policy with its keys in another order is no change.
    const reordered = JSON.parse(JSON.stringify(councilPolicy()), (_k, v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).reverse()) : v)) as unknown;
    expect(diffChain(prev, owner(reordered), T0, none).critical).toEqual([]);
    // A snapshot stored before the watchdog read the owner: no alert, this run becomes the baseline.
    const { owner: _o, ...older } = prev;
    expect(diffChain(older, owner(oneOf), T0, none).critical).toEqual([]);
    // First run: whatever the owner is now is the baseline.
    expect(diffChain(null, owner(oneOf), T0, none).critical).toEqual([]);
  });

  it('alerts critical on an unpause between two runs and on a raised session floor', () => {
    // Paused and unpaused between two runs: `paused` is false both times, unpaused_at_ms moved.
    expect(diffChain(stored(snap()), snap({ config: { unpaused_at_ms: T0 - MIN, changes_unlock_floor_ms: T0 + HOUR } }), T0, none).critical.map((c) => c.field)).toEqual(['unpaused_at_ms']);
    expect(diffChain(stored(snap()), snap({ config: { sessions_valid_from_ms: T0 - MIN } }), T0, none).critical.map((c) => c.field)).toEqual(['sessions_valid_from_ms']);
  });

  it('alerts critical on any change of pending_updater_keys; absent (an older contract or snapshot) reads as none', () => {
    const key = 'ed25519:Pend1111111111111111111111111111111111111111';
    expect(diffChain(stored(snap({ governance: { pending_updater_keys: [] } })), snap({ governance: { pending_updater_keys: [key] } }), T0, none).critical).toEqual([{ field: 'pending_updater_keys', before: [], after: [key] }]);
    expect(fieldsOf(diffChain(stored(snap({ governance: { pending_updater_keys: [key] } })), snap({ governance: { pending_updater_keys: [] } }), T0, none).critical)).toEqual(['pending_updater_keys']);
    expect(diffChain(stored(snap()), snap({ governance: { pending_updater_keys: [] } }), T0, none).critical).toEqual([]);
    expect(fieldsOf(diffChain(stored(snap()), snap({ governance: { pending_updater_keys: [key] } }), T0, none).critical)).toEqual(['pending_updater_keys']);
    // First run: a key still pending is alerted.
    expect(fieldsOf(diffChain(null, snap({ governance: { pending_updater_keys: [key] } }), T0, none).critical)).toEqual(['pending_updater_keys']);
  });

  it("alerts critical on new signer code although state_version and pending_upgrade didn't move", () => {
    // An upgrade proposed and executed between two runs (or a full-access key's DeployContract): the same state_version,
    // no pending_upgrade before or after, only the code differs.
    const NEW_CODE = 'FU7KVxU2111111111111111111111111111111111111';
    const before = snap({ governance: { state_version: 7, pending_upgrade: null } });
    const after = snap({ governance: { state_version: 7, pending_upgrade: null }, signerCodeHash: NEW_CODE });
    expect(diffChain(stored(before), after, T0, none).critical).toEqual([{ field: 'code_hash', before: SIGNER_CODE, after: NEW_CODE }]);
    // The same code: nothing.
    expect(diffChain(stored(before), snap({ governance: { state_version: 7, pending_upgrade: null } }), T0, none).critical).toEqual([]);
    // A snapshot stored before the watchdog read the code hash: no alert, this run is the baseline.
    const { signerCodeHash: _c, ...older } = stored(before);
    expect(diffChain(older, after, T0, none).critical).toEqual([]);
    // First run: whatever code runs now is the baseline.
    expect(diffChain(null, after, T0, none).critical).toEqual([]);
  });

  it('alerts critical on fields only an upgrade can change', () => {
    const cur = snap({ config: { mpc: 'other.near', ckd_domain_id: 3 }, governance: { state_version: 3 } });
    expect(diffChain(stored(snap()), cur, T0, none).critical.map((c) => c.field)).toEqual(['mpc', 'ckd_domain_id', 'state_version']);
  });
});

const DAY = 24 * HOUR;
const fieldsOf = (changes: { field: string }[]) => changes.map((c) => c.field);
/** A v7 contract as `migrate` leaves it (no passkey address, the removal wait 7 days), with `over` on top. */
const v7 = (over: { config?: Partial<ChainSnapshot['config']>; passkey?: ChainSnapshot['passkey'] } = {}) =>
  snap({
    config: { exit_clients: [], pending_exit_clients: [], retire_delay_ms: DEFAULT_RETIRE_DELAY_MS, pending_retire_delay: null, ...over.config },
    governance: { state_version: 7 },
    passkey: over.passkey ?? { origins: [], pending_origins: [] },
  });
/** A v5 contract: no get_passkey_config, no removal wait. */
const v5 = () => snap({ config: { exit_clients: [], pending_exit_clients: [] }, governance: { state_version: 5 } });
/** What this watchdog stores: the passkey addresses it read and the v7 mark (a bare `stored` is an older watchdog's). */
const storedWithPasskey = (s: ChainSnapshot): StoredSnapshot => ({ ...stored(s), passkey: s.passkey, v7Fields: true });
const PAIR: [string, string] = ['auth.journear.test', 'https://auth.journear.test'];
const EVIL: [string, string] = ['evil.test', 'https://evil.test'];

describe('diffChain: the passkey removal wait (contract v7, D1013)', () => {
  it('a decrease scheduled (set_retire_delay_ms lower, as proposal #22 on sandbox-dev) is critical', () => {
    const cur = v7({ config: { pending_retire_delay: { change_delay_ms: 10 * MIN, effective_at_ms: T0 + 72 * HOUR } } });
    const d = diffChain(storedWithPasskey(v7()), cur, T0, none);
    expect(d.critical).toEqual([{ field: 'pending_retire_delay', before: null, after: { change_delay_ms: 10 * MIN, effective_at_ms: T0 + 72 * HOUR } }]);
    expect(d.warning).toEqual([]);
  });

  it('a change in force at once (an increase, or a decrease without its pending step) is critical', () => {
    expect(fieldsOf(diffChain(storedWithPasskey(v7()), v7({ config: { retire_delay_ms: 14 * DAY } }), T0, none).critical)).toEqual(['retire_delay_ms']);
    expect(fieldsOf(diffChain(storedWithPasskey(v7()), v7({ config: { retire_delay_ms: 10 * MIN } }), T0, none).critical)).toEqual(['retire_delay_ms']);
    // A scheduled decrease cancelled (an increase back to the value in force clears it): critical too.
    const pending = v7({ config: { pending_retire_delay: { change_delay_ms: 10 * MIN, effective_at_ms: T0 + HOUR } } });
    expect(fieldsOf(diffChain(storedWithPasskey(pending), v7(), T0, none).critical)).toEqual(['pending_retire_delay']);
  });

  it('a scheduled decrease coming into force as scheduled is info; another value at its time is critical', () => {
    const prev = storedWithPasskey(v7({ config: { pending_retire_delay: { change_delay_ms: 10 * MIN, effective_at_ms: T0 } } }));
    const d = diffChain(prev, v7({ config: { retire_delay_ms: 10 * MIN } }), T0 + MIN, none);
    expect(d).toEqual({ critical: [], warning: [], matured: [{ field: 'retire_delay_ms', before: DEFAULT_RETIRE_DELAY_MS, after: 10 * MIN }] });
    expect(fieldsOf(diffChain(prev, v7({ config: { retire_delay_ms: MIN } }), T0 + MIN, none).critical)).toEqual(['retire_delay_ms', 'pending_retire_delay']);
    // Not yet due: the value moving early is critical.
    expect(fieldsOf(diffChain(prev, v7({ config: { retire_delay_ms: 10 * MIN } }), T0 - MIN, none).critical)).toEqual(['retire_delay_ms', 'pending_retire_delay']);
  });

  it('a v5 snapshot judged against a v7 run: the migration defaults raise nothing, a change made since is critical', () => {
    const before = stored(v5());
    expect(fieldsOf(diffChain(before, v7(), T0, none).critical)).toEqual(['state_version']);
    const lowered = v7({ config: { pending_retire_delay: { change_delay_ms: 10 * MIN, effective_at_ms: T0 + HOUR } } });
    expect(fieldsOf(diffChain(before, lowered, T0, none).critical)).toEqual(['pending_retire_delay', 'state_version']);
    // A decrease that was scheduled and came into force between the two runs: the wait in force differs from 7 days.
    expect(fieldsOf(diffChain(before, v7({ config: { retire_delay_ms: 10 * MIN } }), T0, none).critical)).toEqual(['retire_delay_ms', 'state_version']);
    // Pre-v7 both times: nothing.
    expect(diffChain(before, v5(), T0, none)).toEqual({ critical: [], warning: [], matured: [] });
    // A v7 snapshot without the fields (not something the watchdog stores: get_config is kept whole): the defaults.
    const { retire_delay_ms: _r, pending_retire_delay: _p, ...config } = v7().config;
    expect(fieldsOf(diffChain({ ...storedWithPasskey(v7()), config }, lowered, T0, none).critical)).toEqual(['pending_retire_delay']);
  });

  it("an older watchdog's v7 snapshot (no v7Fields mark) stands for 7 days: a change made before this build pages, never only as matured", () => {
    // sandbox-dev: the old build stored get_config whole after the v5 -> v7 upgrade, with proposal #22's decrease in it.
    const due = T0 + 10 * MIN;
    const oldPending = stored(v7({ config: { pending_retire_delay: { change_delay_ms: 10 * MIN, effective_at_ms: due } } }));
    const stillPending = v7({ config: { pending_retire_delay: { change_delay_ms: 10 * MIN, effective_at_ms: due } } });
    expect(diffChain(oldPending, stillPending, T0, none).critical).toEqual([{ field: 'pending_retire_delay', before: null, after: { change_delay_ms: 10 * MIN, effective_at_ms: due } }]);
    // Came into force before the new build's first run: critical, not config_matured.
    const inForce = v7({ config: { retire_delay_ms: 10 * MIN } });
    const d = diffChain(oldPending, inForce, due + MIN, none);
    expect(d.critical).toEqual([{ field: 'retire_delay_ms', before: DEFAULT_RETIRE_DELAY_MS, after: 10 * MIN }]);
    expect(d.matured).toEqual([]);
    expect(fieldsOf(diffChain(stored(inForce), inForce, due + MIN, none).critical)).toEqual(['retire_delay_ms']);
    // The defaults in an old snapshot raise nothing; once this build stored the mark, its values are the baseline.
    expect(diffChain(stored(v7()), v7(), T0, none).critical).toEqual([]);
    expect(diffChain(storedWithPasskey(inForce), inForce, due + MIN, none)).toEqual({ critical: [], warning: [], matured: [] });
  });

  it('a first run alerts a decrease already scheduled, and nothing else of the new fields', () => {
    expect(diffChain(null, v7(), T0, none).critical).toEqual([]);
    expect(diffChain(null, v5(), T0, none).critical).toEqual([]);
    const lowered = v7({ config: { pending_retire_delay: { change_delay_ms: 10 * MIN, effective_at_ms: T0 + HOUR } } });
    expect(fieldsOf(diffChain(null, lowered, T0, none).critical)).toEqual(['pending_retire_delay']);
  });
});

describe('diffChain: the passkey addresses (get_passkey_config, contract v6, D998)', () => {
  const pending = (pair: [string, string], effective_at_ms: number) => ({ rp_id: pair[0], origin: pair[1], effective_at_ms });

  it('an addition proposed (pending) and a removal (immediate) are critical; nothing changed is quiet', () => {
    const empty = storedWithPasskey(v7());
    const proposed = v7({ passkey: { origins: [], pending_origins: [pending(EVIL, T0 + 72 * HOUR)] } });
    expect(diffChain(empty, proposed, T0, none).critical).toEqual([{ field: 'pending_passkey_origins', before: [], after: [pending(EVIL, T0 + 72 * HOUR)] }]);
    const inForce = v7({ passkey: { origins: [PAIR], pending_origins: [] } });
    expect(diffChain(storedWithPasskey(inForce), v7(), T0, none).critical).toEqual([{ field: 'passkey_origins', before: [PAIR], after: [] }]);
    expect(fieldsOf(diffChain(empty, inForce, T0, none).critical)).toEqual(['passkey_origins']); // in force without having waited
    expect(diffChain(storedWithPasskey(inForce), inForce, T0, none)).toEqual({ critical: [], warning: [], matured: [] });
  });

  it('an addition coming into force as scheduled is info; one with another change beside it is critical', () => {
    const prev = storedWithPasskey(v7({ passkey: { origins: [], pending_origins: [pending(PAIR, T0)] } }));
    const matured = v7({ passkey: { origins: [PAIR], pending_origins: [] } });
    expect(diffChain(prev, matured, T0 + MIN, none)).toEqual({ critical: [], warning: [], matured: [{ field: 'passkey_origins', before: [], after: [PAIR] }] });
    const plusEvil = v7({ passkey: { origins: [PAIR, EVIL], pending_origins: [] } });
    expect(fieldsOf(diffChain(prev, plusEvil, T0 + MIN, none).critical)).toEqual(['passkey_origins', 'pending_passkey_origins']);
  });

  it('a v5 snapshot (no view) judged against a v7 run: no addresses is quiet, an address since is critical', () => {
    const before = stored(v5());
    expect(fieldsOf(diffChain(before, v7(), T0, none).critical)).toEqual(['state_version']);
    const proposed = v7({ passkey: { origins: [], pending_origins: [pending(EVIL, T0 + HOUR)] } });
    expect(fieldsOf(diffChain(before, proposed, T0, none).critical)).toEqual(['state_version', 'pending_passkey_origins']);
    // A snapshot of this watchdog on a pre-v6 contract stores the view as null: the same rule.
    expect(fieldsOf(diffChain(storedWithPasskey(v5()), proposed, T0, none).critical)).toEqual(['state_version', 'pending_passkey_origins']);
    expect(diffChain(storedWithPasskey(v5()), v5(), T0, none)).toEqual({ critical: [], warning: [], matured: [] });
    // An older watchdog's snapshot on a v6+ contract (sandbox-dev after the v7 upgrade) stands for no addresses: an
    // address set or pending before this build pages critical, never only as matured.
    expect(diffChain(stored(v7()), v7(), T0, none).critical).toEqual([]);
    expect(fieldsOf(diffChain(stored(v7()), v7({ passkey: { origins: [PAIR], pending_origins: [] } }), T0, none).critical)).toEqual(['passkey_origins']);
    expect(fieldsOf(diffChain(stored(v7()), proposed, T0, none).critical)).toEqual(['pending_passkey_origins']);
    const d = diffChain(stored(v7()), v7({ passkey: { origins: [EVIL], pending_origins: [] } }), T0 + 2 * HOUR, none);
    expect(fieldsOf(d.critical)).toEqual(['passkey_origins']);
    expect(d.matured).toEqual([]);
  });

  it('a read that could not be judged is not diffed: no alert from it, whatever it shows', () => {
    const inForce = storedWithPasskey(v7({ passkey: { origins: [PAIR], pending_origins: [] } }));
    for (const problem of ['malformed', 'read_failed', 'missing'] as const) {
      const cur = snap({ config: v7().config, governance: { state_version: 7 }, passkeyProblem: problem });
      expect(diffChain(inForce, cur, T0, none), problem).toEqual({ critical: [], warning: [], matured: [] });
    }
  });

  it('a first run alerts an addition still pending, not the addresses in force', () => {
    expect(diffChain(null, v7({ passkey: { origins: [PAIR], pending_origins: [] } }), T0, none).critical).toEqual([]);
    expect(fieldsOf(diffChain(null, v7({ passkey: { origins: [PAIR], pending_origins: [pending(EVIL, T0 + HOUR)] } }), T0, none).critical)).toEqual(['pending_passkey_origins']);
  });
});

describe('the watchdog run on v7 fields', () => {
  it('pages a lowered removal wait and a pending passkey address as governance_change, and stores what it read', async () => {
    const w = await initialized({
      before: (x) => {
        x.chain.config = { ...x.chain.config, retire_delay_ms: DEFAULT_RETIRE_DELAY_MS, pending_retire_delay: null };
        x.chain.governance = { ...x.chain.governance, state_version: 7 };
        x.chain.passkey = { origins: [PAIR], pending_origins: [] };
      },
    });
    expect(await alertsOf(w.store, 'governance_change')).toEqual([]);
    w.chain.config.pending_retire_delay = { change_delay_ms: 10 * MIN, effective_at_ms: w.clock.t + 72 * HOUR };
    w.chain.passkey = { origins: [PAIR], pending_origins: [{ rp_id: EVIL[0], origin: EVIL[1], effective_at_ms: w.clock.t + 72 * HOUR }] };
    await w.run();
    const [g] = await alertsOf(w.store, 'governance_change');
    expect(g).toMatchObject({ severity: 'critical' });
    expect(fieldsOf(g!.details.changes as { field: string }[])).toEqual(['pending_retire_delay', 'pending_passkey_origins']);
    expect(await w.store.getMeta<StoredSnapshot>('snapshot')).toMatchObject({ passkey: w.chain.passkey, config: { pending_retire_delay: { change_delay_ms: 10 * MIN } } });
    // The next run with nothing new is quiet.
    await w.run();
    expect(await alertsOf(w.store, 'governance_change')).toHaveLength(1);
  });

  it("pages, at the new build's first run, a removal wait lowered under an older watchdog build", async () => {
    const w = await initialized({
      before: (x) => {
        x.chain.config = { ...x.chain.config, retire_delay_ms: 10 * MIN, pending_retire_delay: null };
        x.chain.governance = { ...x.chain.governance, state_version: 7 };
        x.chain.passkey = { origins: [], pending_origins: [] };
      },
    });
    // The first run stored this build's snapshot: rewrite it as the older build stored it (no mark, no passkey).
    const { v7Fields: _m, passkey: _p, ...older } = (await w.store.getMeta<StoredSnapshot>('snapshot'))!;
    await w.store.setMeta('snapshot', older);
    await w.run();
    const [g] = await alertsOf(w.store, 'governance_change');
    expect(g!.details.changes).toEqual([{ field: 'retire_delay_ms', before: DEFAULT_RETIRE_DELAY_MS, after: 10 * MIN }]);
    await w.run();
    expect(await alertsOf(w.store, 'governance_change')).toHaveLength(1);
  });

  it('raises passkey_config_unavailable on a read it cannot judge, keeps the last good read, and judges the next good one against it', async () => {
    const w = await initialized({
      before: (x) => {
        x.chain.governance = { ...x.chain.governance, state_version: 7 };
        x.chain.passkey = { origins: [PAIR], pending_origins: [] };
      },
    });
    w.chain.passkeyProblem = 'read_failed';
    w.chain.passkey = { origins: [PAIR, EVIL], pending_origins: [] };
    const r = await w.run();
    const [a] = await alertsOf(w.store, 'passkey_config_unavailable');
    expect(a).toMatchObject({ severity: 'critical', key: 'passkey_config_unavailable:read_failed', details: { reason: 'read_failed', state_version: 7 } });
    expect(r.checks.find((c) => c.id === 'governance_diff')).toMatchObject({ outcome: 'error' });
    expect(await alertsOf(w.store, 'governance_change')).toEqual([]);
    expect((await w.store.getMeta<StoredSnapshot>('snapshot'))!.passkey).toEqual({ origins: [PAIR], pending_origins: [] });
    // The next good read: the change made meanwhile is critical, and the condition resolves.
    w.chain.passkeyProblem = null;
    await w.run();
    const [g] = await alertsOf(w.store, 'governance_change');
    expect(g!.details.changes).toEqual([{ field: 'passkey_origins', before: [PAIR], after: [PAIR, EVIL] }]);
    expect((await alertsOf(w.store, 'passkey_config_unavailable'))[0]?.resolved_at).not.toBeNull();
  });
});

describe('daily digest', () => {
  it('is sent once a day after the digest hour, with the alerts and actions since the last one', async () => {
    const w = await initialized();
    w.chain.propose('Add', 'ghost', NO_GRACE);
    await w.run();
    const n = new RecordingNotifier();
    const store = new Store(env.DB);
    const nextDay = T0 + 24 * HOUR;
    expect(await maybeSendDigest(store, n, nextDay - 13 * HOUR, 0, 'sandbox-test')).toBe('not_due'); // same day as T0's digest
    expect(await maybeSendDigest(store, n, nextDay, 13, 'sandbox-test')).toBe('not_due'); // 12:00 < 13:00
    expect(await maybeSendDigest(store, n, nextDay, 12, 'sandbox-test')).toBe('sent');
    expect(n.digests).toHaveLength(1);
    expect(n.digests[0]?.subject).toBe(`[Journear Passport sandbox-test] Watchdog daily digest ${iso(nextDay).slice(0, 10)}`);
    expect(n.digests[0]?.text).toMatch(/^Journear Passport watchdog, env sandbox-test: /u);
    expect(n.digests[0]?.text).toContain('[critical] Forged issuer key ghost');
    expect(n.digests[0]?.text).toContain('cancel_issuer_key_change {"id":10}: ok tx tx1');
    expect(n.digests[0]?.text).toMatch(/Unacknowledged critical alerts: 1 /u);
    expect(await maybeSendDigest(store, n, nextDay + HOUR, 12, 'sandbox-test')).toBe('not_due');
  });

  it('retries on the next run when the send fails, and skips without email credentials', async () => {
    const store = new Store(env.DB);
    const n = new RecordingNotifier();
    n.failing.add('digest');
    expect(await maybeSendDigest(store, n, T0, 0, 'e')).toBe('failed');
    n.failing.clear();
    expect(await maybeSendDigest(store, n, T0 + 5 * MIN, 0, 'e')).toBe('sent');
    const off = new RecordingNotifier();
    (off.digest as { configured: boolean }).configured = false;
    await env.DB.prepare('DELETE FROM meta').run();
    expect(await maybeSendDigest(store, off, T0, 0, 'e')).toBe('not_configured');
  });
});

describe('iso', () => {
  it('never throws on an out-of-range time', () => {
    expect(iso(T0)).toBe('2026-10-29T12:00:00.000Z');
    expect(iso(Number.MAX_SAFE_INTEGER)).toBe(`${Number.MAX_SAFE_INTEGER} ms`);
  });
});
