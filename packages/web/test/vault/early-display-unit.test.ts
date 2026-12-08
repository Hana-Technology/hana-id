// Instant sign-in, the display on its own (src/vault/early-addresses.ts EarlyDisplay, src/vault/login.ts
// FollowChannel.noticeIfRoom): every promise of the seam held by the test, so each ordering is exact. The display
// compares the key's own addresses itself (never the source's label alone), shows nothing once the key or the verdict
// is in, and a slow read of the app's setting never holds anything back.
import { describe, expect, it, vi } from 'vitest';
import { ApiError, FOLLOW_SLOTS, type FollowNotice, decryptRelayValue, followSlot, isFollowNotice, shortWalletAddress } from '@hana-id/core';
import { deriveWalletAddresses } from '@hana-id/core/derivation';
import { EARLY_VERDICT_WAIT_MS, type EarlyChainAddress, EarlyDisplay, type EarlyPage, type EarlyResult, type EarlyVerdict, type EarlyWindow, earlyMilestones } from '../../src/vault/early-addresses.ts';
import { EARLY_NOTICE_TRIES, FollowChannel } from '../../src/vault/login.ts';
import type { VaultApi } from '../../src/vault/api.ts';
import type { Timers } from '../../src/vault/runtime.ts';

const keyOf = (seed: number): { stellar: string; evm: string; near: string } => {
  const a = deriveWalletAddresses(new Uint8Array(32).fill(seed));
  return { stellar: a.stellar, evm: a.evm, near: a.near };
};
const OWN = keyOf(1);
const OTHER = keyOf(2);
const listOf = (a: { stellar: string; evm: string; near: string }): EarlyChainAddress[] => (['stellar', 'evm', 'near'] as const).map((chain) => ({ chain, address: a[chain] }));
const found = (a: { stellar: string; evm: string; near: string }, chains: readonly ('stellar' | 'evm' | 'near')[] = ['stellar', 'evm', 'near']): EarlyResult => ({
  kind: 'found',
  addresses: chains.map((chain) => ({ chain, address: a[chain] })),
});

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

/** Real time, for the relay value's encryption (WebCrypto settles outside the microtask queue). */
const settle = (ms = 30): Promise<void> => new Promise((r) => setTimeout(r, ms));
const tick = async (n = 5): Promise<void> => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

/** One display with every seam promise in the test's hands. */
function rig(o: { allowed?: () => Promise<boolean> } = {}) {
  const result = deferred<EarlyResult | null>();
  const verdict = deferred<EarlyVerdict>();
  const shown: unknown[] = [];
  const milestones = earlyMilestones();
  const page: EarlyPage & { log: unknown[] } = {
    log: [],
    allowed: o.allowed ?? (async () => true),
    send(attempt, addresses) {
      this.log.push(['send', attempt, addresses]);
    },
    end(attempt, outcome) {
      this.log.push(['end', attempt, outcome]);
    },
  };
  const notices: FollowNotice[] = [];
  const window: EarlyWindow = {
    noticeIfRoom: (n) => {
      notices.push(n);
      return true;
    },
  };
  const timers = handTimers();
  const display = new EarlyDisplay({ result: result.promise, verdict: verdict.promise, shown: (w) => shown.push(w) }, milestones, page, timers);
  return { display, result, verdict, milestones, page, window, notices, shown, timers };
}

const pageLog = (r: ReturnType<typeof rig>) => r.page.log.map((e) => (e as unknown[])[0] === 'send' ? 'send' : `end:${(e as unknown[])[2] as string}`);

describe('the display checks the key itself (H1)', { retry: 0 }, () => {
  it('a verdict labelled confirmed whose key differs from what the page was sent: discard, and the window back to the plain wait', async () => {
    const r = rig();
    r.display.atChain(r.window, { linked: false });
    r.result.resolve(found(OTHER));
    await tick();
    expect(pageLog(r)).toEqual(['send']);
    r.milestones.keyArrived({ path: 'p', addresses: OWN });
    // The source claims a match, with the shown addresses as "the key's".
    r.verdict.resolve({ outcome: 'confirmed', addresses: listOf(OTHER) });
    await tick();
    expect(pageLog(r)).toEqual(['send', 'end:discard']);
    expect(r.notices.map((n) => n.t)).toEqual(['early_found', 'early_discard']);
    r.display.close('success', OWN);
    expect(pageLog(r)).toEqual(['send', 'end:discard']);
  });

  it('a verdict labelled confirmed, the key matching: confirmed only at close(success) with the same session addresses', async () => {
    const r = rig();
    r.display.atChain(r.window, { linked: false });
    r.result.resolve(found(OWN));
    await tick();
    r.milestones.keyArrived({ path: 'p', addresses: OWN });
    r.verdict.resolve({ outcome: 'confirmed', addresses: listOf(OWN) });
    await tick();
    expect(pageLog(r)).toEqual(['send']);
    expect(r.notices.map((n) => n.t)).toEqual(['early_found', 'early_confirmed']);
    r.display.close('success', OWN);
    expect(pageLog(r)).toEqual(['send', 'end:confirmed']);
  });

  it.each([
    ['other session addresses', OTHER],
    ['one chain different', { ...OWN, evm: OTHER.evm }],
    ['no addresses given', undefined],
    ['the EVM address in lower case', { ...OWN, evm: OWN.evm.toLowerCase() }],
  ] as const)('close(success) with %s after a confirmed verdict: discard', async (_name, at) => {
    const r = rig();
    r.display.atChain(r.window, { linked: false });
    r.result.resolve(found(OWN));
    await tick();
    r.milestones.keyArrived({ path: 'p', addresses: OWN });
    r.verdict.resolve({ outcome: 'confirmed', addresses: listOf(OWN) });
    await tick();
    r.display.close('success', at);
    expect(pageLog(r)).toEqual(['send', 'end:discard']);
  });

  it('the key’s own lines go to the window (not the verdict’s addresses) when only the window had them', async () => {
    const r = rig({ allowed: async () => false });
    r.display.atChain(r.window, { linked: false });
    r.result.resolve(found(OTHER, ['evm']));
    await tick();
    r.milestones.keyArrived({ path: 'p', addresses: OWN });
    // A verdict carrying neither the record nor the key: ignored for the lines.
    r.verdict.resolve({ outcome: 'mismatch', addresses: [{ chain: 'evm', address: keyOf(3).evm }] });
    await tick();
    expect(r.page.log).toEqual([]);
    expect(r.notices[1]).toEqual({ t: 'early_confirmed', lines: [{ chain: 'evm', short: shortWalletAddress('evm', OWN.evm) }] });
  });

  it('a verdict before the key (out of contract): discard', async () => {
    const r = rig();
    r.display.atChain(r.window, { linked: false });
    r.result.resolve(found(OWN));
    await tick();
    r.verdict.resolve({ outcome: 'confirmed', addresses: listOf(OWN) });
    await tick();
    expect(pageLog(r)).toEqual(['send', 'end:discard']);
    expect(r.notices.map((n) => n.t)).toEqual(['early_found', 'early_discard']);
  });

  it('a malformed key: discard', async () => {
    const r = rig();
    r.display.atChain(r.window, { linked: false });
    r.result.resolve(found(OWN));
    await tick();
    r.milestones.keyArrived({ path: 'p', addresses: { ...OWN, evm: 'not an address' } });
    r.verdict.resolve({ outcome: 'confirmed', addresses: listOf(OWN) });
    await tick();
    expect(pageLog(r)).toEqual(['send', 'end:discard']);
  });
});

describe('nothing is sent once the key or the verdict is in; a slow read holds nothing back (M1)', { retry: 0 }, () => {
  it('a slow allowed() that says yes after the key arrived: nothing sent to the page', async () => {
    const slow = deferred<boolean>();
    const r = rig({ allowed: () => slow.promise });
    r.display.atChain(r.window, { linked: false });
    r.result.resolve(found(OWN));
    await tick();
    r.milestones.keyArrived({ path: 'p', addresses: OWN });
    await tick();
    slow.resolve(true);
    await tick();
    expect(r.page.log).toEqual([]);
    expect(r.shown).toEqual([{ sentToPage: false, shownInWindow: true }]);
  });

  it('a slow allowed() that says yes after a discarding verdict: nothing sent, the window back to the plain wait at once', async () => {
    const slow = deferred<boolean>();
    const r = rig({ allowed: () => slow.promise });
    r.display.atChain(r.window, { linked: false });
    r.result.resolve(found(OWN));
    await tick();
    r.verdict.resolve({ outcome: 'discard' });
    await tick();
    expect(r.notices.map((n) => n.t)).toEqual(['early_found', 'early_discard']);
    slow.resolve(true);
    await tick();
    expect(r.page.log).toEqual([]);
  });

  it('a slow allowed() that never answers: the confirmed verdict is handled at once; the last word waits for no timer and sends no discard', async () => {
    const r = rig({ allowed: () => new Promise<boolean>(() => undefined) });
    r.display.atChain(r.window, { linked: false });
    r.result.resolve(found(OWN));
    await tick();
    r.milestones.keyArrived({ path: 'p', addresses: OWN });
    r.verdict.resolve({ outcome: 'confirmed', addresses: listOf(OWN) });
    await tick();
    let done = false;
    void r.display.beforeLastWord().then(() => (done = true));
    await tick(10);
    expect(done).toBe(true);
    expect(r.notices.map((n) => n.t)).toEqual(['early_found', 'early_confirmed']);
    expect(r.page.log).toEqual([]);
    r.display.close('success', OWN);
    expect(r.page.log).toEqual([]);
  });

  it('no verdict at all: the last word waits at most EARLY_VERDICT_WAIT_MS, then the plain wait', async () => {
    const r = rig();
    r.display.atChain(r.window, { linked: false });
    r.result.resolve(found(OWN));
    await tick();
    let done = false;
    void r.display.beforeLastWord().then(() => (done = true));
    await tick();
    expect(done).toBe(false);
    expect(r.timers.pending()).toBe(1);
    expect(EARLY_VERDICT_WAIT_MS).toBe(2_000);
    r.timers.fire();
    await tick();
    expect(done).toBe(true);
    expect(r.notices.map((n) => n.t)).toEqual(['early_found', 'early_discard']);
  });

  it('a result that settles after the key: dropped (nothing to the window or the page)', async () => {
    const r = rig();
    r.display.atChain(r.window, { linked: false });
    r.milestones.keyArrived({ path: 'p', addresses: OWN });
    await tick();
    r.result.resolve(found(OWN));
    await tick();
    expect(r.notices).toEqual([]);
    expect(r.page.log).toEqual([]);
  });

  it('a result that settles after the display closed: dropped', async () => {
    const r = rig();
    r.display.atChain(r.window, { linked: false });
    r.display.close('failure');
    r.result.resolve(found(OWN));
    await tick();
    expect(r.notices).toEqual([]);
    expect(r.page.log).toEqual([]);
  });

  it('close() while allowed() is still reading: nothing sent after it', async () => {
    const slow = deferred<boolean>();
    const r = rig({ allowed: () => slow.promise });
    r.display.atChain(r.window, { linked: false });
    r.result.resolve(found(OWN));
    await tick();
    r.display.close('failure');
    slow.resolve(true);
    await tick();
    expect(r.page.log).toEqual([]);
  });
});

describe('a link attached (L1)', { retry: 0 }, () => {
  it('atChain with a link: the display closes; a result never shows anywhere', async () => {
    const r = rig();
    r.result.resolve(found(OWN));
    await tick();
    r.display.atChain(r.window, { linked: true });
    await tick();
    r.milestones.keyArrived({ path: 'p', addresses: OWN });
    r.verdict.resolve({ outcome: 'confirmed', addresses: listOf(OWN) });
    await tick();
    r.display.close('success', OWN);
    expect(r.notices).toEqual([]);
    expect(r.page.log).toEqual([]);
    expect(r.shown).toEqual([]);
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
    expect(ch.noticeIfRoom({ t: 'early_new' }, 1)).toBe(true);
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
    expect(ch.noticeIfRoom({ t: 'early_found', lines: [] }, 4)).toBe(true);
    expect(ch.noticeIfRoom({ t: 'early_discard' }, 3)).toBe(true);
    // The last word and the afterword's one notice: slots still within FOLLOW_SLOTS.
    expect((await ch.notice({ t: 'done', banners: [] })) + 2).toBeLessThanOrEqual(FOLLOW_SLOTS);
  });

  it('3 earlier screens (a member_link, then an email_consent and its retry): no early_found, the last word keeps its slots', async () => {
    const ch = await after(3);
    expect(ch.noticeIfRoom({ t: 'early_found', lines: [] }, 4)).toBe(false);
    expect((await ch.notice({ t: 'done', banners: [] })) + 2).toBeLessThanOrEqual(FOLLOW_SLOTS);
  });

  it('early_found taken with exactly 4 slots left: the verdict (3) fits, a second early_found (4) would not', async () => {
    const ch = await after(2);
    expect(ch.noticeIfRoom({ t: 'early_found', lines: [] }, 4)).toBe(true);
    expect(ch.noticeIfRoom({ t: 'early_found', lines: [] }, 4)).toBe(false);
    expect(ch.noticeIfRoom({ t: 'early_confirmed', lines: [{ chain: 'evm', short: shortWalletAddress('evm', OWN.evm) }] }, 3)).toBe(true);
    expect(ch.noticeIfRoom({ t: 'early_discard' }, 3)).toBe(false);
  });
});
