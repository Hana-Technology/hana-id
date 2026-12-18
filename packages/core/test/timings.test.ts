// pk_test_ timings (src/timings.ts): the stage lists, `other`, and the shapes the port, the relay slot and the API carry.
import { describe, expect, it } from 'vitest';
import { parsePortEvent, parsePortReply } from '../src/protocol.ts';
import { RELAY_TIMINGS_MAX_KEYS, decryptRelayPayload, encryptRelayPayload, isRelayPayload } from '../src/relay.ts';
import { relayIdFor } from '../src/layouts.ts';
import {
  LOGIN_TIMING_DETAILS,
  LOGIN_TIMING_IF_ROOM,
  LOGIN_TIMING_LOOKUP,
  LOGIN_TIMING_NOT_PASSKEY,
  LOGIN_TIMING_PASSKEY_ONLY,
  LOGIN_TIMING_STAGES,
  TIMINGS_MAX_KEYS,
  UNLOCK_TIMING_DETAILS,
  UNLOCK_TIMING_STAGES,
  isServerTimings,
  isTimings,
  stageSum,
  timingGroupIfRoom,
  timingIfRoom,
  withOther,
} from '../src/timings.ts';

describe('stage lists', () => {
  it('are distinct names that fit the port record, with stages and details apart', () => {
    // A login record is one kind: a passkey sign-in's (never Google's, the callback's or the email step's names), or
    // any other (never the passkey's two). Each kind fits on its own.
    const passkeyOnly = LOGIN_TIMING_PASSKEY_ONLY as readonly string[];
    const loginEvery = [...LOGIN_TIMING_STAGES, ...LOGIN_TIMING_DETAILS] as string[];
    expect(new Set(loginEvery).size).toBe(loginEvery.length);
    for (const k of [...passkeyOnly, ...LOGIN_TIMING_NOT_PASSKEY]) expect(loginEvery).toContain(k);
    for (const k of passkeyOnly) expect(LOGIN_TIMING_NOT_PASSKEY).not.toContain(k);
    for (const [stages, details] of [
      [LOGIN_TIMING_STAGES.filter((k) => !passkeyOnly.includes(k)), LOGIN_TIMING_DETAILS],
      [LOGIN_TIMING_STAGES.filter((k) => !LOGIN_TIMING_NOT_PASSKEY.includes(k)), LOGIN_TIMING_DETAILS.filter((k) => !LOGIN_TIMING_NOT_PASSKEY.includes(k))],
      [UNLOCK_TIMING_STAGES, UNLOCK_TIMING_DETAILS],
    ] as const) {
      const every = [...stages, ...details];
      expect(new Set(every).size).toBe(every.length);
      // The details added only while there is room (`timingIfRoom`) are on top of the ones that always fit.
      const all = every.filter((k) => !(LOGIN_TIMING_IF_ROOM as readonly string[]).includes(k));
      // `other` and `overrun` are the page's; everything else (plus those two) fits one port record.
      expect(all).not.toContain('other');
      expect(all.length + 2).toBeLessThanOrEqual(TIMINGS_MAX_KEYS);
      expect(isTimings(Object.fromEntries(all.map((k) => [k, 1])))).toBe(true);
    }
  });

  it('`loading` (D1009) is added only while the record has room: a full record is left as it is, so a released SDK never refuses it', () => {
    expect(LOGIN_TIMING_IF_ROOM).toEqual(['loading', 'early', 'earlyLead']);
    expect(LOGIN_TIMING_DETAILS).toContain('loading');
    expect(LOGIN_TIMING_DETAILS).toContain('early');
    expect(timingIfRoom({ chain: 5 }, 'loading', 7)).toEqual({ chain: 5, loading: 7 });
    const names = Array.from({ length: TIMINGS_MAX_KEYS }, (_, i) => String.fromCharCode(97 + (i % 26)).repeat(1 + Math.floor(i / 26)));
    const almost = Object.fromEntries(names.slice(1).map((k) => [k, 1]));
    const full = Object.fromEntries(names.map((k) => [k, 1]));
    expect(Object.keys(timingIfRoom(almost, 'loading', 7))).toHaveLength(TIMINGS_MAX_KEYS);
    expect(isTimings(timingIfRoom(almost, 'loading', 7))).toBe(true);
    expect(timingIfRoom(full, 'loading', 7)).toBe(full);
    expect(isTimings(timingIfRoom(full, 'loading', 7))).toBe(true);
    // Already there: replaced, not counted twice.
    expect(timingIfRoom({ ...almost, loading: 1 }, 'loading', 7).loading).toBe(7);
    // D1088's `early` likewise: added with room, never past the limit.
    expect(timingIfRoom({ chain: 5 }, 'early', 3)).toEqual({ chain: 5, early: 3 });
    expect(timingIfRoom(full, 'early', 3)).toBe(full);
    // D1152's `earlyLead` likewise.
    expect(LOGIN_TIMING_DETAILS).toContain('earlyLead');
    expect(timingIfRoom({ chain: 5 }, 'earlyLead', 4)).toEqual({ chain: 5, earlyLead: 4 });
    expect(timingIfRoom(full, 'earlyLead', 4)).toBe(full);
  });
});

describe('the lookup’s group (LOGIN_TIMING_LOOKUP)', () => {
  const group = { lookupRtt: 500, lookupServer: 400, lookupServerGate: 10, lookupServerLimits: 1, lookupServerToken: 30, lookupServerBudgets: 120, lookupServerChain: 200, lookupServerReads: 20, lookupServerInsert: 10 };
  const filler = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [String.fromCharCode(97 + (i % 26)).repeat(1 + Math.floor(i / 26)), 1]));

  it('letters-only names of its own, none a stage or another detail', () => {
    const every = new Set<string>([...LOGIN_TIMING_STAGES, ...LOGIN_TIMING_DETAILS, ...UNLOCK_TIMING_STAGES, ...UNLOCK_TIMING_DETAILS, 'other', 'overrun']);
    expect(new Set(LOGIN_TIMING_LOOKUP).size).toBe(LOGIN_TIMING_LOOKUP.length);
    for (const k of LOGIN_TIMING_LOOKUP) {
      expect(every.has(k), k).toBe(false);
      expect(k.startsWith('lookup')).toBe(true);
    }
    expect(isTimings(group)).toBe(true);
    expect(Object.keys(group).sort()).toEqual([...LOGIN_TIMING_LOOKUP].sort());
  });

  it('added whole while the record has room for all of it, else not at all (never past the port’s limit)', () => {
    const n = LOGIN_TIMING_LOOKUP.length;
    const roomy = filler(TIMINGS_MAX_KEYS - n);
    expect(timingGroupIfRoom(roomy, group)).toEqual({ ...roomy, ...group });
    expect(isTimings(timingGroupIfRoom(roomy, group))).toBe(true);
    // One short of room for the whole group: none of it.
    const tight = filler(TIMINGS_MAX_KEYS - n + 1);
    expect(timingGroupIfRoom(tight, group)).toBe(tight);
    const full = filler(TIMINGS_MAX_KEYS);
    expect(timingGroupIfRoom(full, group)).toBe(full);
    // Only the round trip (an API that sent no timings) needs one place.
    expect(timingGroupIfRoom(filler(TIMINGS_MAX_KEYS - 1), { lookupRtt: 5 })).toHaveProperty('lookupRtt', 5);
    // Entries already there are replaced, not counted twice.
    const has = { ...filler(TIMINGS_MAX_KEYS - 1), lookupRtt: 1 };
    expect(timingGroupIfRoom(has, { lookupRtt: 7 }).lookupRtt).toBe(7);
  });

  it('takes only the group’s own names and real durations', () => {
    expect(timingGroupIfRoom({ chain: 1 }, { lookupRtt: 3, early: 9 } as never)).toEqual({ chain: 1, lookupRtt: 3 });
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY]) expect(timingGroupIfRoom({ chain: 1 }, { lookupRtt: bad })).toEqual({ chain: 1 });
    const r = { chain: 1 };
    expect(timingGroupIfRoom(r, {})).toBe(r);
  });
});

describe('withOther', () => {
  it('adds the rest of the total as `other`, so the stages and `other` sum to it', () => {
    const t = { app: 10, google: 4000, chain: 6000, scopeCheck: 500 };
    const all = withOther(t, LOGIN_TIMING_STAGES, 12_000);
    expect(all).toEqual({ ...t, other: 1990 });
    // scopeCheck is a detail: not summed.
    expect(stageSum(all, [...LOGIN_TIMING_STAGES, 'other'])).toBe(12_000);
  });

  it('reports stages past the total as `overrun` with `other` 0', () => {
    const all = withOther({ app: 30, chain: 80 }, LOGIN_TIMING_STAGES, 100);
    expect(all).toMatchObject({ other: 0, overrun: 10 });
    expect(stageSum(all, [...LOGIN_TIMING_STAGES, 'other']) - all.overrun!).toBe(100);
  });
});

describe('shapes', () => {
  it('isTimings: letters-only names, finite ms ≥ 0, at most TIMINGS_MAX_KEYS', () => {
    expect(isTimings({ a: 0, bB: 1.5 })).toBe(true);
    for (const bad of [null, [], { a: -1 }, { a: Number.NaN }, { a: Number.POSITIVE_INFINITY }, { a: '1' }, { 'a-b': 1 }, { a1: 1 }, { ['x'.repeat(33)]: 1 }]) expect(isTimings(bad)).toBe(false);
    expect(isTimings(Object.fromEntries(Array.from({ length: TIMINGS_MAX_KEYS + 1 }, (_, i) => [String.fromCharCode(97 + (i % 26)).repeat(1 + Math.floor(i / 26)), 1])))).toBe(false);
  });

  it('isServerTimings: exactly {totalMs, phases}', () => {
    expect(isServerTimings({ totalMs: 5, phases: { app: 1 } })).toBe(true);
    for (const bad of [{ totalMs: 5 }, { totalMs: -1, phases: {} }, { totalMs: 5, phases: { app: -1 } }, { totalMs: 5, phases: {}, extra: 1 }, null]) expect(isServerTimings(bad)).toBe(false);
  });

  it('the port takes timings on hana_login and on ready, and refuses malformed ones', () => {
    const addresses = { stellar: 'GC5LBUI3SHIZ55L7MJW5YPX5NXFV2TUGG4PMU4HJPO5H4C7LFRU6S5KV', evm: '0x52908400098527886E0F7030069857D2E4169EE7' };
    const login = { addresses, expiresAtMs: 5, persistence: 'session', timings: { chain: 1, vault: 2 } };
    expect(parsePortReply({ v: 1, id: '1', result: login }, 'hana_login')).not.toBeNull();
    expect(parsePortReply({ v: 1, id: '1', result: { ...login, timings: { chain: -1 } } }, 'hana_login')).toBeNull();
    expect(parsePortEvent({ v: 1, event: 'ready', data: { status: 'logged_out', persistence: 'session', timings: { store: 1 } } })).not.toBeNull();
    expect(parsePortEvent({ v: 1, event: 'ready', data: { status: 'logged_out', persistence: 'session', timings: { 'st-ore': 1 } } })).toBeNull();
  });

  it('the relay slot takes the popup’s timings beside the token or error, within its own key limit', async () => {
    expect(isRelayPayload({ idToken: 'a.b.c', timings: { authCheck: 1 } })).toBe(true);
    expect(isRelayPayload({ error: 'access_denied', timings: { authCheck: 1 } })).toBe(true);
    expect(isRelayPayload({ timings: { authCheck: 1 } })).toBe(false);
    expect(isRelayPayload({ idToken: 'a.b.c', timings: { authCheck: -1 } })).toBe(false);
    expect(isRelayPayload({ idToken: 'a.b.c', timings: Object.fromEntries(Array.from({ length: RELAY_TIMINGS_MAX_KEYS + 1 }, (_, i) => [`k${'x'.repeat(i)}`.replace(/\d/gu, ''), 1])) })).toBe(false);
    const key = crypto.getRandomValues(new Uint8Array(32));
    const relayId = relayIdFor(crypto.getRandomValues(new Uint8Array(32)));
    const payload = { idToken: 'a.b.c', timings: { authCheck: 12, callbackPrep: 1 } };
    expect(await decryptRelayPayload(key, relayId, await encryptRelayPayload(key, relayId, payload))).toEqual(payload);
  });
});
