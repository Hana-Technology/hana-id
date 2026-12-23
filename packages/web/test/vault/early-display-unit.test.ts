// Instant sign-in, the display on its own (src/vault/early-addresses.ts EarlyDisplay, driven by the early part's
// observer; src/vault/login.ts FollowChannel.noticeIfRoom): every hook called by the test, so each ordering is exact.
// The display maps the early part's result and fails closed, reports a page send before making it, compares the key's
// own addresses itself, shows nothing once the key or the outcome is in, and a slow read of the app's setting never
// holds anything back.
import { describe, expect, it, vi } from 'vitest';
import { ApiError, FOLLOW_SLOTS, type FollowNotice, decryptRelayValue, followSlot, isFollowNotice, shortWalletAddress, toHex } from '@hana-id/core';
import { deriveWalletAddresses } from '@hana-id/core/derivation';
import { EARLY_VERDICT_WAIT_MS, EarlyDisplay, type EarlyPagePort, type EarlyStage, type EarlyWindow, shownResult } from '../../src/vault/early-addresses.ts';
import type { EarlyAddress, EarlyOutcome, EarlyResult, EarlySentControl } from '../../src/vault/early-signin.ts';
import { EARLY_NOTICE_TRIES, FollowChannel } from '../../src/vault/login.ts';
import type { VaultApi } from '../../src/vault/api.ts';
import type { Timers } from '../../src/vault/runtime.ts';

type Chain = 'stellar' | 'evm' | 'near';
const CHAINS: readonly Chain[] = ['stellar', 'evm', 'near'];
const keyOf = (seed: number): Record<Chain, string> => {
  const a = deriveWalletAddresses(new Uint8Array(32).fill(seed));
  return { stellar: a.stellar, evm: a.evm, near: a.near };
};
const OWN = keyOf(1);
const OTHER = keyOf(2);
const ATTEMPT = toHex(new Uint8Array(16).fill(0xab));

/** An address as the early part makes it (early-signin.ts frozenAddress): frozen, not a string. */
function addr(chain: Chain, address: string, o: { displayable?: boolean; recordState?: 'confirmed' | 'on_chain' } = {}): EarlyAddress {
  const json = Object.freeze({ chain, verifiedByKey: false as const, recordState: o.recordState ?? 'confirmed' });
  return Object.freeze({ chain, verifiedByKey: false as const, recordState: o.recordState ?? 'confirmed', displayable: o.displayable ?? true, unverifiedAddress: address, toString: () => '[early address, not verified]', toJSON: () => json });
}
const found = (a: Record<Chain, string>, o: { page?: boolean; chains?: readonly Chain[]; each?: Partial<Record<Chain, { displayable?: boolean; recordState?: 'confirmed' | 'on_chain' }>> } = {}): EarlyResult =>
  Object.freeze({ kind: 'found' as const, attempt: ATTEMPT, page: o.page ?? true, addresses: Object.freeze((o.chains ?? CHAINS).map((c) => addr(c, a[c], o.each?.[c]))) });
const fresh: EarlyResult = Object.freeze({ kind: 'new' as const, attempt: ATTEMPT, page: true });

const tick = async (n = 5): Promise<void> => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};
/** Real time, for the relay value's encryption (WebCrypto settles outside the microtask queue). */
const settle = (ms = 30): Promise<void> => new Promise((r) => setTimeout(r, ms));

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

/** Timers the test moves by hand. */
function handTimers(): Timers & { fire(): void; pending(): number } {
  const due = new Map<number, () => void>();
  let n = 0;
  return {
    setTimeout: (fn) => {
      n += 1;
      due.set(n, fn);
      return n;
    },
    clearTimeout: (h) => void due.delete(h as number),
    fire() {
      const all = [...due.values()];
      due.clear();
      for (const f of all) f();
    },
    pending: () => due.size,
  };
}

/** One display, its window, its page and a control that records what it was told, all in one log (order checked). */
function rig(o: { allowed?: () => Promise<boolean>; noWindow?: boolean; control?: Partial<EarlySentControl> } = {}) {
  const log: string[] = [];
  const page: EarlyPagePort = {
    allowed: o.allowed ?? (async () => true),
    send: (attempt, addresses) => void log.push(`page:send:${attempt === ATTEMPT ? 'attempt' : attempt}:${Object.keys(addresses).join(',')}`),
    end: (attempt, outcome) => void log.push(`page:end:${attempt === ATTEMPT ? 'attempt' : attempt}:${outcome}`),
  };
  const notices: FollowNotice[] = [];
  const window: EarlyWindow = {
    noticeIfRoom: (n) => {
      notices.push(n);
      log.push(`window:${n.t}`);
      return { landed: Promise.resolve(true), refill: async () => true };
    },
  };
  const control: EarlySentControl = {
    sentToPage: o.control?.sentToPage ?? ((chains) => void log.push(`control:sentToPage:${chains.join(',')}`)),
    shownInWindow: o.control?.shownInWindow ?? (() => void log.push('control:shownInWindow')),
  };
  const stages: EarlyStage[] = [];
  const timers = handTimers();
  const display = new EarlyDisplay(page, timers, (s) => void stages.push(s));
  const observer = display.observer();
  return {
    display,
    log,
    notices,
    stages,
    timers,
    chain: (linked = false) => display.atChain(o.noWindow ? null : window, { linked }),
    result: (r: EarlyResult) => observer.onResult!(r, control),
    outcome: (x: EarlyOutcome) => observer.onOutcome!(x),
  };
}
const pageLog = (r: ReturnType<typeof rig>) => r.log.filter((l) => l.startsWith('page:'));
const confirmed = (pageEnd: 'confirmed' | 'discard' | null = 'confirmed'): EarlyOutcome => ({ kind: 'confirmed', attempt: ATTEMPT, chains: CHAINS, pageEnd });
const voided = (pageEnd: 'confirmed' | 'discard' | null = 'discard'): EarlyOutcome => ({ kind: 'void', attempt: ATTEMPT, pageEnd });
const refusing: EarlyOutcome = { kind: 'mismatch', attempt: ATTEMPT, chains: ['evm'], refuse: true, reported: Promise.resolve(), pageEnd: 'discard' };

describe('the result, mapped and failing closed (join items 2, 3)', { retry: 0 }, () => {
  it('unverifiedAddress → the display’s address; window gets windowAddresses, the page sendableAddresses', () => {
    const r = shownResult(found(OWN, { each: { near: { displayable: false }, stellar: { recordState: 'on_chain' } } }));
    expect(r).toEqual({ kind: 'found', attempt: ATTEMPT, window: [{ chain: 'evm', address: OWN.evm }], page: [{ chain: 'evm', address: OWN.evm }] });
    // The app's own setting off: the window's lines only.
    expect(shownResult(found(OWN, { page: false }))).toMatchObject({ page: [] });
    expect(shownResult(fresh)).toEqual({ kind: 'new', attempt: ATTEMPT });
  });

  it.each([
    ['a malformed address', () => found({ ...OWN, evm: OWN.evm.toLowerCase() })],
    ['a non-address', () => found({ ...OWN, near: 'x' })],
    ['an unknown chain', () => ({ ...found(OWN), addresses: [{ ...addr('evm', OWN.evm), chain: 'btc' }] }) as unknown as EarlyResult],
    ['a chain twice', () => ({ ...found(OWN), addresses: [addr('evm', OWN.evm), addr('evm', OWN.evm)] }) as unknown as EarlyResult],
    ['an attempt that isn’t 32 hex', () => ({ ...found(OWN), attempt: 'short' }) as EarlyResult],
    ['an unknown kind', () => ({ kind: 'maybe', attempt: ATTEMPT, page: true }) as unknown as EarlyResult],
    ['no addresses field', () => ({ kind: 'found', attempt: ATTEMPT, page: true }) as unknown as EarlyResult],
  ])('%s: nothing at all (no stage, no window line, no report, no send)', async (_n, make) => {
    const r = rig();
    r.chain();
    r.result(make());
    await tick();
    expect([r.log, r.stages]).toEqual([[], []]);
  });

  it('no page send with the page layers off (allowed() false), even for sendable addresses; the window still shows', async () => {
    const r = rig({ allowed: async () => false });
    r.chain();
    r.result(found(OWN));
    await tick();
    expect(r.log).toEqual(['window:early_found', 'control:shownInWindow']);
  });

  it('no page send for an app without the setting (page: false), even with allowed() true', async () => {
    const r = rig();
    r.chain();
    r.result(found(OWN, { page: false }));
    await tick();
    expect(r.log).toEqual(['window:early_found', 'control:shownInWindow']);
    expect(r.notices[0]).toEqual({ t: 'early_found', lines: CHAINS.map((c) => ({ chain: c, short: shortWalletAddress(c, OWN[c]) })) });
  });

  it('the stage: wallet_found or wallet_new, once, at the release (never for nothing)', async () => {
    const a = rig();
    a.chain();
    a.result(found(OWN));
    await tick();
    const b = rig();
    b.chain();
    b.result(fresh);
    await tick();
    expect([a.stages, b.stages]).toEqual([['wallet_found'], ['wallet_new']]);
  });
});

describe('the report before the send (join item 4)', { retry: 0 }, () => {
  it('sentToPage(chains) comes before page.send, the chains sent and nothing else; shownInWindow when lines went', async () => {
    const r = rig();
    r.chain();
    r.result(found(OWN, { each: { near: { displayable: false } } }));
    await tick();
    expect(r.log).toEqual(['window:early_found', 'control:shownInWindow', 'control:sentToPage:stellar,evm', 'page:send:attempt:stellar,evm']);
  });

  it('a report that throws: nothing sent (an unreported send is impossible)', async () => {
    const r = rig({
      control: {
        sentToPage: () => {
          throw new Error('x');
        },
      },
    });
    r.chain();
    r.result(found(OWN));
    await tick();
    expect(pageLog(r)).toEqual([]);
  });

  it('no window lines: no shownInWindow (a found wallet with nothing displayable, or no window)', async () => {
    const a = rig();
    a.chain();
    a.result(found(OWN, { each: { stellar: { displayable: false }, evm: { displayable: false }, near: { displayable: false } } }));
    await tick();
    expect(a.log).toEqual(['window:early_found']);
    const b = rig({ noWindow: true });
    b.chain();
    b.result(found(OWN));
    await tick();
    expect(b.log).toEqual(['control:sentToPage:stellar,evm,near', 'page:send:attempt:stellar,evm,near']);
  });

  it('the page’s attempt is the early part’s (one id per sign-in)', async () => {
    const r = rig();
    r.chain();
    r.result(found(OWN));
    await tick();
    r.display.keyArrived(OWN);
    r.display.settled(confirmed());
    r.outcome(confirmed());
    r.display.close('success', OWN);
    expect(pageLog(r)).toEqual(['page:send:attempt:stellar,evm,near', 'page:end:attempt:confirmed']);
  });
});

describe('the key compared by the display itself (join item 7, H1)', { retry: 0 }, () => {
  async function sentThenKey(shown: Record<Chain, string>, key: Record<Chain, string>) {
    const r = rig();
    r.chain();
    r.result(found(shown));
    await tick();
    r.display.keyArrived(key);
    return r;
  }

  it('confirmed (page end confirmed) whose key differs from what the page was sent: discard', async () => {
    const r = await sentThenKey(OTHER, OWN);
    r.display.settled(confirmed());
    r.outcome(confirmed());
    expect(pageLog(r)).toEqual(['page:send:attempt:stellar,evm,near', 'page:end:attempt:discard']);
    r.display.close('success', OWN);
    expect(pageLog(r)).toHaveLength(2);
  });

  it.each([
    ['other session addresses', OTHER],
    ['one chain different', { ...OWN, evm: OTHER.evm }],
    ['no addresses given', undefined],
    ['the EVM address in lower case', { ...OWN, evm: OWN.evm.toLowerCase() }],
  ] as const)('close(success) with %s after confirmed: discard', async (_n, at) => {
    const r = await sentThenKey(OWN, OWN);
    r.display.settled(confirmed());
    r.outcome(confirmed());
    r.display.close('success', at);
    expect(pageLog(r).at(-1)).toBe('page:end:attempt:discard');
  });

  it('confirmed only at close(success) with the same session addresses, never before', async () => {
    const r = await sentThenKey(OWN, OWN);
    r.display.settled(confirmed());
    r.outcome(confirmed());
    expect(pageLog(r)).toEqual(['page:send:attempt:stellar,evm,near']);
    r.display.close('success', OWN);
    expect(pageLog(r)).toEqual(['page:send:attempt:stellar,evm,near', 'page:end:attempt:confirmed']);
  });

  it('a held outcome puts the key’s own lines in the window (never the record’s)', async () => {
    const r = rig({ allowed: async () => false });
    r.chain();
    r.result(found(OTHER, { chains: ['evm'] }));
    await tick();
    r.display.keyArrived(OWN);
    r.display.settled({ kind: 'mismatch', attempt: ATTEMPT, chains: ['evm'], refuse: false, reported: Promise.resolve(), pageEnd: null });
    expect(r.notices[1]).toEqual({ t: 'early_confirmed', lines: [{ chain: 'evm', short: shortWalletAddress('evm', OWN.evm) }] });
  });

  it('a malformed key: the window back to the plain wait; the page discards', async () => {
    const r = await sentThenKey(OWN, { ...OWN, evm: 'nope' });
    r.display.settled(confirmed());
    r.outcome(confirmed());
    expect(r.notices.map((n) => n.t)).toEqual(['early_found', 'early_discard']);
    expect(pageLog(r).at(-1)).toBe('page:end:attempt:discard');
  });
});

describe('refusal, void, a first sign-in (join items 6, 8, 9)', { retry: 0 }, () => {
  it('a refusing mismatch: discard to the page and the window at once (the wrong lines go before the stop, which can be seconds away)', async () => {
    const r = rig();
    r.chain();
    r.result(found(OTHER));
    await tick();
    r.display.keyArrived(OWN);
    r.outcome(refusing);
    r.display.settled(refusing);
    expect(pageLog(r)).toEqual(['page:send:attempt:stellar,evm,near', 'page:end:attempt:discard']);
    expect(r.notices.map((n) => n.t)).toEqual(['early_found', 'early_discard']);
    // Exactly once: the last word's wait and the close add nothing.
    await r.display.beforeLastWord();
    r.display.close('failure');
    expect(r.notices.map((n) => n.t)).toEqual(['early_found', 'early_discard']);
    expect(pageLog(r)).toHaveLength(2);
  });

  it.each(['a moved path at the key', 'a check still running', 'a failure before the key'])('void (%s): discard to the page and the window', async (why) => {
    const r = rig();
    r.chain();
    r.result(found(OWN));
    await tick();
    if (why !== 'a failure before the key') r.display.keyArrived(OWN);
    r.outcome(voided());
    r.display.settled(voided());
    expect(pageLog(r).at(-1)).toBe('page:end:attempt:discard');
    expect(r.notices.map((n) => n.t)).toEqual(['early_found', 'early_discard']);
  });

  it('a first sign-in: void at the key keeps “Creating your wallet” to the last word (no early_discard)', async () => {
    const r = rig();
    r.chain();
    r.result(fresh);
    await tick();
    r.display.keyArrived(OWN);
    r.outcome(voided(null));
    r.display.settled(voided(null));
    let done = false;
    void r.display.beforeLastWord().then(() => (done = true));
    await tick();
    expect(done).toBe(true);
    expect(r.notices.map((n) => n.t)).toEqual(['early_new']);
    expect(pageLog(r)).toEqual([]);
  });

  it('a first sign-in that fails before its key: back to the plain wait', async () => {
    const r = rig();
    r.chain();
    r.result(fresh);
    await tick();
    r.outcome(voided(null));
    expect(r.notices.map((n) => n.t)).toEqual(['early_new', 'early_discard']);
  });
});

describe('nothing is sent once the key or the outcome is in; a slow read holds nothing back (join item 5)', { retry: 0 }, () => {
  it('a slow allowed() that says yes after the key arrived: no report, no send', async () => {
    const slow = deferred<boolean>();
    const r = rig({ allowed: () => slow.promise });
    r.chain();
    r.result(found(OWN));
    await tick();
    r.display.keyArrived(OWN);
    slow.resolve(true);
    await tick();
    expect(r.log.filter((l) => l.includes('sentToPage') || l.startsWith('page:'))).toEqual([]);
  });

  it('a slow allowed() that never answers: the held outcome’s window lines at once; the last word waits for no timer', async () => {
    const r = rig({ allowed: () => new Promise<boolean>(() => undefined) });
    r.chain();
    r.result(found(OWN));
    await tick();
    r.display.keyArrived(OWN);
    r.display.settled(confirmed(null));
    let done = false;
    void r.display.beforeLastWord().then(() => (done = true));
    await tick(10);
    expect(done).toBe(true);
    expect(r.notices.map((n) => n.t)).toEqual(['early_found', 'early_confirmed']);
    expect(pageLog(r)).toEqual([]);
  });

  it('no verdict at all: the last word waits at most EARLY_VERDICT_WAIT_MS, then the plain wait', async () => {
    const r = rig();
    r.chain();
    r.result(found(OWN));
    await tick();
    let done = false;
    void r.display.beforeLastWord().then(() => (done = true));
    await tick();
    expect(done).toBe(false);
    expect(EARLY_VERDICT_WAIT_MS).toBe(2_000);
    r.timers.fire();
    await tick();
    expect(done).toBe(true);
    expect(r.notices.map((n) => n.t)).toEqual(['early_found', 'early_discard']);
  });

  it('a result after the key, the outcome or the end: dropped (nothing anywhere, no stage)', async () => {
    for (const before of ['key', 'outcome', 'close'] as const) {
      const r = rig();
      r.chain();
      if (before === 'key') r.display.keyArrived(OWN);
      if (before === 'outcome') r.outcome(voided(null));
      if (before === 'close') r.display.close('failure');
      r.result(found(OWN));
      await tick();
      expect([r.log, r.stages]).toEqual([[], []]);
    }
  });

  it('close() while allowed() is still reading: nothing sent after it', async () => {
    const slow = deferred<boolean>();
    const r = rig({ allowed: () => slow.promise });
    r.chain();
    r.result(found(OWN));
    await tick();
    r.display.close('failure');
    slow.resolve(true);
    await tick();
    expect(pageLog(r)).toEqual([]);
  });

  it('a result before the chain step waits for it', async () => {
    const r = rig();
    r.result(found(OWN));
    await tick();
    expect(r.log).toEqual([]);
    r.chain();
    await tick();
    expect(r.log[0]).toBe('window:early_found');
  });
});

describe('exactly one end (join item 11)', { retry: 0 }, () => {
  it('void, then close(failure), then another outcome: one discard', async () => {
    const r = rig();
    r.chain();
    r.result(found(OWN));
    await tick();
    r.outcome(voided());
    r.display.close('failure');
    r.outcome(confirmed());
    r.display.close('success', OWN);
    expect(pageLog(r)).toEqual(['page:send:attempt:stellar,evm,near', 'page:end:attempt:discard']);
  });
});

describe('a link attached (L1)', { retry: 0 }, () => {
  it('atChain with a link: the display closes; a result never shows anywhere', async () => {
    const r = rig();
    r.result(found(OWN));
    await tick();
    r.chain(true);
    await tick();
    r.display.keyArrived(OWN);
    r.display.settled(confirmed());
    r.outcome(confirmed());
    r.display.close('success', OWN);
    expect([r.log, r.stages]).toEqual([[], []]);
  });
});

/** A VaultApi that records relay writes and answers them from `answer`. */
function relayApi(answer: (call: number) => Promise<void>): { api: VaultApi; writes: string[] } {
  const writes: string[] = [];
  const api = {
    relayWrite: async (id: string) => {
      writes.push(id);
      await answer(writes.length);
    },
  } as unknown as VaultApi;
  return { api, writes };
}

const instantTimers: Timers = { setTimeout: (fn) => void queueMicrotask(fn), clearTimeout: () => undefined };
const keys = () => ({ relay: crypto.getRandomValues(new Uint8Array(32)), follow: crypto.getRandomValues(new Uint8Array(32)) });

describe('early notice writes are tried again, within bounds (M2)', { retry: 0 }, () => {
  it.each([
    ['a network error', () => new TypeError('fetch failed')],
    ['a 503', () => new ApiError(503, 'unavailable', 'x', null, null)],
    ['a 429', () => new ApiError(429, 'rate_limited', 'x', null, null)],
  ])('%s: tried again, up to EARLY_NOTICE_TRIES, then it lands', async (_name, err) => {
    const { api, writes } = relayApi(async (n) => {
      if (n < EARLY_NOTICE_TRIES) throw err();
    });
    const k = keys();
    const ch = new FollowChannel(api, instantTimers, k.relay, k.follow);
    expect(ch.noticeIfRoom({ t: 'early_new' }, 1)).not.toBeNull();
    await vi.waitFor(() => expect(writes).toHaveLength(EARLY_NOTICE_TRIES));
    await settle();
    expect(writes).toHaveLength(EARLY_NOTICE_TRIES);
    expect(new Set(writes)).toEqual(new Set([followSlot(k.follow, 2).id]));
  });

  it('never more than EARLY_NOTICE_TRIES', async () => {
    const { api, writes } = relayApi(async () => {
      throw new ApiError(500, 'internal', 'x', null, null);
    });
    const k = keys();
    const ch = new FollowChannel(api, instantTimers, k.relay, k.follow);
    ch.noticeIfRoom({ t: 'early_new' }, 1);
    await vi.waitFor(() => expect(writes).toHaveLength(EARLY_NOTICE_TRIES));
    await settle(60);
    expect(writes).toHaveLength(EARLY_NOTICE_TRIES);
    expect(EARLY_NOTICE_TRIES).toBe(3);
  });

  it.each([
    ['409 (an earlier try landed)', 409],
    ['403', 403],
    ['400', 400],
  ])('%s: not tried again', async (_name, status) => {
    const { api, writes } = relayApi(async () => {
      throw new ApiError(status, 'x', 'x', null, null);
    });
    const k = keys();
    const ch = new FollowChannel(api, instantTimers, k.relay, k.follow);
    ch.noticeIfRoom({ t: 'early_new' }, 1);
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    await settle();
    expect(writes).toHaveLength(1);
  });

  it('the channel closing stops the tries', async () => {
    const { api, writes } = relayApi(async () => {
      throw new ApiError(503, 'x', 'x', null, null);
    });
    const k = keys();
    const ch = new FollowChannel(api, { setTimeout: () => 0, clearTimeout: () => undefined }, k.relay, k.follow);
    ch.noticeIfRoom({ t: 'early_new' }, 1);
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    ch.close();
    await settle();
    expect(writes).toHaveLength(1);
  });

  it('the value written is the notice itself, under the slot’s own id', async () => {
    let value: unknown = null;
    const k = keys();
    const api = { relayWrite: async (_id: string, v: unknown) => void (value = v) } as unknown as VaultApi;
    const ch = new FollowChannel(api, instantTimers, Uint8Array.from(k.relay), k.follow);
    ch.noticeIfRoom({ t: 'early_discard' }, 1);
    await vi.waitFor(() => expect(value).not.toBeNull());
    const { id } = followSlot(k.follow, 2);
    expect(await decryptRelayValue(k.relay, id, value as never, isFollowNotice)).toEqual({ t: 'early_discard' });
  });
});

describe('an early write’s outcome and its rewrite (D982 piece 8)', { retry: 0 }, () => {
  it('landed: true once written; false after EARLY_NOTICE_TRIES failures; the rewrite goes to the same slot', async () => {
    let fail = EARLY_NOTICE_TRIES;
    const { api, writes } = relayApi(async () => {
      if (fail-- > 0) throw new ApiError(503, 'unavailable', 'x', null, null);
    });
    const k = keys();
    const ch = new FollowChannel(api, instantTimers, k.relay, k.follow);
    const w = ch.noticeIfRoom({ t: 'early_found', lines: [] }, 4)!;
    expect(await w.landed).toBe(false);
    expect(await w.refill({ t: 'early_discard' })).toBe(true);
    expect(writes).toEqual(Array(EARLY_NOTICE_TRIES + 1).fill(followSlot(k.follow, 2).id));
    expect(await ch.noticeIfRoom({ t: 'early_discard' }, 1)!.landed).toBe(true);
    expect(writes.at(-1)).toBe(followSlot(k.follow, 4).id);
  });

  it('a 409 (the slot already holds a value: an earlier try, or the first write) counts as landed; any other refusal doesn’t', async () => {
    for (const [status, ok] of [[409, true], [403, false], [400, false]] as const) {
      const { api } = relayApi(async () => {
        throw new ApiError(status, 'x', 'x', null, null);
      });
      const k = keys();
      const ch = new FollowChannel(api, instantTimers, k.relay, k.follow);
      const w = ch.noticeIfRoom({ t: 'early_new' }, 1)!;
      expect(await w.landed).toBe(ok);
      expect(await w.refill({ t: 'early_discard' })).toBe(ok);
    }
  });

  it('a first write that gets its 409 after the rewrite began is not landed (the slot holds the rewrite); it stops trying', async () => {
    const first = deferred<void>();
    let call = 0;
    const { api, writes } = relayApi(async () => {
      call += 1;
      if (call === 1) {
        await first.promise; // the first write hangs past the wait
        throw new ApiError(409, 'relay_used', 'x', null, null);
      }
    });
    const k = keys();
    const ch = new FollowChannel(api, instantTimers, k.relay, k.follow);
    const w = ch.noticeIfRoom({ t: 'early_found', lines: [] }, 4)!;
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    expect(await w.refill({ t: 'early_discard' })).toBe(true);
    first.resolve();
    expect(await w.landed).toBe(false);
    await settle();
    expect(writes).toEqual([followSlot(k.follow, 2).id, followSlot(k.follow, 2).id]);
  });

  it('a first write that fails, then is superseded, tries no more', async () => {
    const gate = deferred<void>();
    let call = 0;
    const { api, writes } = relayApi(async () => {
      call += 1;
      if (call === 1) {
        await gate.promise;
        throw new ApiError(503, 'unavailable', 'x', null, null);
      }
    });
    const k = keys();
    const ch = new FollowChannel(api, instantTimers, k.relay, k.follow);
    const w = ch.noticeIfRoom({ t: 'early_found', lines: [] }, 4)!;
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    expect(await w.refill({ t: 'early_discard' })).toBe(true);
    gate.resolve();
    expect(await w.landed).toBe(false);
    await settle();
    expect(writes).toHaveLength(2);
  });

  it('the display: a hung early_found superseded by fillHoles never reports shownInWindow, even when its 409 comes', async () => {
    const log: string[] = [];
    const first = deferred<void>();
    let call = 0;
    const { api } = relayApi(async () => {
      call += 1;
      if (call === 1) {
        await first.promise;
        throw new ApiError(409, 'relay_used', 'x', null, null);
      }
    });
    const k = keys();
    const ch = new FollowChannel(api, instantTimers, k.relay, k.follow);
    const timers = handTimers();
    const display = new EarlyDisplay(null, timers, () => undefined);
    display.atChain(ch, { linked: false });
    display.observer().onResult!(found(OWN), { sentToPage: () => undefined, shownInWindow: () => void log.push('shownInWindow') });
    await vi.waitFor(() => expect(call).toBe(1));
    const filling = display.fillHoles();
    timers.fire(); // EARLY_HOLE_WAIT_MS passes: the slot is rewritten
    await vi.waitFor(() => expect(call).toBe(2));
    first.resolve();
    await filling;
    await settle();
    expect(log).toEqual([]);
  });

  it('a closed channel: nothing written, false', async () => {
    const { api, writes } = relayApi(async () => undefined);
    const k = keys();
    const ch = new FollowChannel(api, instantTimers, k.relay, k.follow);
    const w = ch.noticeIfRoom({ t: 'early_new' }, 1)!;
    ch.close();
    expect(await w.landed).toBe(false);
    expect(await w.refill({ t: 'early_discard' })).toBe(false);
    expect(writes).toEqual([]);
  });
});

describe('the display reports `shownInWindow` only once the lines landed (D982 piece 8)', { retry: 0 }, () => {
  it.each([
    ['landed', true],
    ['every try failed', false],
  ] as const)('%s', async (_name, ok) => {
    const log: string[] = [];
    const display = new EarlyDisplay(null, handTimers(), () => undefined);
    const observer = display.observer();
    display.atChain({ noticeIfRoom: () => ({ landed: Promise.resolve(ok), refill: async () => true }) }, { linked: false });
    observer.onResult!(found(OWN), { sentToPage: () => undefined, shownInWindow: () => void log.push('shownInWindow') });
    await tick();
    expect(log).toEqual(ok ? ['shownInWindow'] : []);
  });

  it('fillHoles: a write that didn’t land is rewritten as early_discard in its slot; one that landed is left alone', async () => {
    const refills: string[] = [];
    const display = new EarlyDisplay(null, handTimers(), () => undefined);
    const observer = display.observer();
    let k = 0;
    display.atChain(
      {
        noticeIfRoom: (n) => {
          const me = `${k++}:${n.t}`;
          return {
            landed: Promise.resolve(!me.startsWith('0:')),
            refill: async (m) => {
              refills.push(`${me}->${m.t}`);
              return true;
            },
          };
        },
      },
      { linked: false },
    );
    observer.onResult!(found(OWN), { sentToPage: () => undefined, shownInWindow: () => undefined });
    observer.onOutcome!(refusing);
    await display.fillHoles();
    expect(refills).toEqual(['0:early_found->early_discard']);
  });
});

describe('the slots kept for what must follow (with earlier screens)', { retry: 0 }, () => {
  /** A channel whose first `before` notices went to screens (member_link, email_consent, …). */
  async function after(before: number): Promise<FollowChannel> {
    const { api } = relayApi(async () => undefined);
    const k = keys();
    const ch = new FollowChannel(api, instantTimers, k.relay, k.follow);
    for (let i = 0; i < before; i++) await ch.notice({ t: 'use_email', reason: 'unavailable' });
    return ch;
  }

  it.each([0, 1, 2])('%i earlier screens: early_found, its verdict, the last word and one more still fit', async (before) => {
    const ch = await after(before);
    expect(ch.noticeIfRoom({ t: 'early_found', lines: [] }, 4)).not.toBeNull();
    expect(ch.noticeIfRoom({ t: 'early_discard' }, 3)).not.toBeNull();
    // The last word and the afterword's one notice: slots still within FOLLOW_SLOTS.
    expect((await ch.notice({ t: 'done', banners: [] })) + 2).toBeLessThanOrEqual(FOLLOW_SLOTS);
  });

  it('3 earlier screens (a member_link, then an email_consent and its retry): no early_found, the last word keeps its slots', async () => {
    const ch = await after(3);
    expect(ch.noticeIfRoom({ t: 'early_found', lines: [] }, 4)).toBeNull();
    expect((await ch.notice({ t: 'done', banners: [] })) + 2).toBeLessThanOrEqual(FOLLOW_SLOTS);
  });

  it('early_found taken with exactly 4 slots left: the verdict (3) fits, a second early_found (4) would not', async () => {
    const ch = await after(2);
    expect(ch.noticeIfRoom({ t: 'early_found', lines: [] }, 4)).not.toBeNull();
    expect(ch.noticeIfRoom({ t: 'early_found', lines: [] }, 4)).toBeNull();
    expect(ch.noticeIfRoom({ t: 'early_confirmed', lines: [{ chain: 'evm', short: shortWalletAddress('evm', OWN.evm) }] }, 3)).not.toBeNull();
    expect(ch.noticeIfRoom({ t: 'early_discard' }, 3)).toBeNull();
  });
});

describe('the follow-up channel’s room for a screen and what must follow it (passkey piece 6-5b)', () => {
  it('`hasRoom(n)` is true only while n notice slots are free; a closed channel has none', async () => {
    const { api } = relayApi(async () => undefined);
    const k = keys();
    const ch = new FollowChannel(api, instantTimers, k.relay, k.follow);
    // Six notice slots (2, 4, … 12). A backup's removal notice needs three (itself, `leave`, the last word); with
    // "Keep this passkey" four (its outcome too).
    const room: [boolean, boolean][] = [];
    for (let sent = 0; sent <= 6; sent++) {
      room.push([ch.hasRoom(3), ch.hasRoom(4)]);
      ch.noticeIfRoom({ t: 'early_new' }, 1);
    }
    expect(room).toEqual([
      [true, true],
      [true, true],
      [true, true],
      [true, false],
      [false, false],
      [false, false],
      [false, false],
    ]);
    const open = new FollowChannel(api, instantTimers, k.relay, k.follow);
    expect(open.hasRoom(1)).toBe(true);
    open.close();
    expect(open.hasRoom(1)).toBe(false);
    await settle();
  });
});

describe('the answer reaching the vault starts the page’s settings read (`prime`)', { retry: 0 }, () => {
  const port = (log: string[], prime?: () => void): EarlyPagePort => ({
    allowed: async () => true,
    ...(prime ? { prime } : {}),
    send: () => void log.push('send'),
    end: () => void log.push('end'),
  });

  it('asks the page to prime while anything may still be shown; never after the key, the outcome or the end', () => {
    for (const after of ['none', 'key', 'outcome', 'close'] as const) {
      const log: string[] = [];
      const display = new EarlyDisplay(
        port(log, () => void log.push('prime')),
        handTimers(),
      );
      if (after === 'key') display.keyArrived(deriveWalletAddresses(new Uint8Array(32).fill(7)));
      if (after === 'outcome') display.observer().onOutcome!(voided());
      if (after === 'close') display.close('failure');
      display.answerReached();
      expect(log.filter((l) => l === 'prime'), after).toEqual(after === 'none' ? ['prime'] : []);
    }
  });

  it('a page port without `prime`, a prime that throws, or no page at all: nothing breaks', () => {
    expect(() => new EarlyDisplay(port([]), handTimers()).answerReached()).not.toThrow();
    expect(() =>
      new EarlyDisplay(
        port([], () => {
          throw new Error('boom');
        }),
        handTimers(),
      ).answerReached(),
    ).not.toThrow();
    expect(() => new EarlyDisplay(null, handTimers()).answerReached()).not.toThrow();
  });
});

describe('the kept slots of the follow-up channel', () => {
  const stop = { t: 'stop', code: 'x' } as const;
  it('every plain notice used: the one question about an added sign-in still fits, and the last word after it; never a second question', async () => {
    const { api, writes } = relayApi(async () => undefined);
    const k = keys();
    const ch = new FollowChannel(api, instantTimers, k.relay, k.follow);
    for (let slot = 2; slot <= 10; slot += 2) expect(await ch.notice(stop)).toBe(slot);
    expect([ch.hasRoom(1), ch.hasRoom(2), ch.hasQuestionRoom()]).toEqual([true, false, true]);
    expect(await ch.notice({ t: 'google_before' }, true)).toBe(12);
    expect([ch.hasRoom(1), ch.hasQuestionRoom()]).toEqual([false, false]);
    expect(await ch.notice(stop)).toBe(14);
    expect(writes).toHaveLength(7);
    ch.close();
    expect(ch.hasQuestionRoom()).toBe(false);
  });
});
