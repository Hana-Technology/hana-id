// Instant sign-in step 2 (D992), the early part and the display on their own (src/vault/early-signin.ts, the saved
// copy as a second source; src/vault/early-addresses.ts, where its lines go). Every hook is called by the test, so each
// ordering is exact. The rules held here: nothing from the copy before the `chain` step; nothing with a link, another
// identity, another path or a wallet never opened; the on-chain check must agree or the lines come down; the key
// replaces them, equal or not, with no report; and nothing of the copy ever reaches the partner's page or a stage.
// Fail-closed checks: never retried.
import { describe, expect, it } from 'vitest';
import { type EarlyLine, type FollowNotice, type WalletAddresses, shortWalletAddress, toHex } from '@hana-id/core';
import type { EarlyApi } from '../../src/vault/api.ts';
import { type EarlyCardPort, EarlyDisplay, type EarlyPagePort, type EarlyStage, type EarlyWindow } from '../../src/vault/early-addresses.ts';
import {
  EARLY_MARKS,
  EARLY_SAVED_READ_MS,
  type EarlyAddress,
  type EarlyObserver,
  type EarlyOutcome,
  EarlyPage,
  type EarlyResult,
  type EarlySavedCopy,
  type EarlySentControl,
  type EarlyStartInput,
  sendableAddresses,
  startEarlySignin,
  windowAddresses,
} from '../../src/vault/early-signin.ts';
import type { EarlyLookupAnswer } from '../../src/vault/early-wire.ts';
import type { Timers } from '../../src/vault/runtime.ts';
import { ADDR, ME, OTHER, ROOT, SCOPE, SIGNER, World, lookupAnswer, pathOf, provider, wireOf } from './early-fixtures.ts';

type Chain = 'stellar' | 'evm' | 'near';
const CHAINS: readonly Chain[] = ['stellar', 'evm', 'near'];
const NOW = 1_800_000_000_000;
const PATH = pathOf(ME);
const linesOf = (a: Record<Chain, string>, chains: readonly Chain[] = CHAINS): EarlyLine[] => chains.map((chain) => ({ chain, short: shortWalletAddress(chain, a[chain]) }));

/** A saved copy as saved-lines.ts opens one: lines, the path it was written for, exact comparisons. No address field. */
function copyOf(a: Record<Chain, string>, o: { path?: string; chains?: readonly Chain[] } = {}): EarlySavedCopy {
  const chains = o.chains ?? CHAINS;
  return Object.freeze({
    lines: Object.freeze(linesOf(a, chains)),
    forPath: (p: string) => p === (o.path ?? PATH),
    matches: (chain: Chain, address: string) => chains.includes(chain) && a[chain] === address,
  });
}

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void } {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Timers the test moves by hand. */
function handTimers(): Timers & { fire(): void } {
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
  };
}

type Call = { route: string; body: Record<string, unknown> };

/** One sign-in's early part with a saved copy source; the log records every hook in order. */
async function world(
  o: {
    copy?: EarlySavedCopy | null | Promise<EarlySavedCopy | null>;
    noSource?: boolean;
    world?: World;
    fresh?: boolean;
    member?: boolean;
    state?: 'on_chain' | 'confirmed';
    answer?: EarlyLookupAnswer;
    lookup?: Promise<unknown>;
    /** The lookup, or the read of the saved copy, rejects with this. */
    lookupFails?: string;
    failing?: string;
    recorded?: Partial<Record<Chain, string>>;
    send?: boolean;
    throws?: boolean;
    timers?: Timers;
    page?: EarlyPage;
  } = {},
) {
  const keyPair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify'])) as CryptoKeyPair;
  const publicKey = new Uint8Array(await crypto.subtle.exportKey('raw', keyPair.publicKey));
  const w = o.world ?? new World();
  const path = o.member ? pathOf(ROOT) : PATH;
  if (o.member) w.member(ME, ROOT);
  if (o.fresh) w.own(ME, false);
  else if (!o.world) w.record(path, o.recorded ?? ADDR);
  const p = provider(w);
  const s = provider(w);
  const calls: Call[] = [];
  const answer = o.answer ?? lookupAnswer(path, { state: o.state ?? 'confirmed', addresses: o.recorded ?? ADDR });
  const note = <T>(route: string, body: unknown, reply: T): T => {
    calls.push({ route, body: body as Record<string, unknown> });
    return reply;
  };
  const api: EarlyApi = {
    earlyLookup: async (body) => {
      if (o.lookupFails) throw new Error(o.lookupFails);
      return note('lookup', body, o.lookup ? ((await o.lookup) as Record<string, unknown>) : wireOf(answer));
    },
    earlyConfirm: async (body) => note('confirm', body, { confirmed: Object.keys(body.addresses) }),
    earlyWithdraw: async (body) => note('withdraw', body, { reported: true }),
    earlyDiscarded: async (body) => note('discarded', body, { reported: true }),
    earlyUnverified: async (body) => note('unverified', body, { reported: true }),
  };
  const log: string[] = [];
  const results: EarlyResult[] = [];
  const outcomes: EarlyOutcome[] = [];
  const saved: (readonly EarlyLine[])[] = [];
  const observer: EarlyObserver = {
    onResult(r, c: EarlySentControl) {
      results.push(r);
      log.push(`result:${r.kind}`);
      if (o.send) {
        c.sentToPage(sendableAddresses(r).map((a) => a.chain));
        if (windowAddresses(r).length) c.shownInWindow();
      }
    },
    onOutcome(x) {
      outcomes.push(x);
      log.push(`outcome:${x.kind}`);
    },
    onSavedLines(lines) {
      saved.push(lines);
      log.push(`saved:${lines.map((l) => l.chain).join(',')}`);
      if (o.throws) throw new Error('a broken display');
    },
    onSavedEnd(how) {
      log.push(`savedEnd:${how}`);
      if (o.throws) throw new Error('a broken display');
    },
  };
  const marks: string[] = [];
  const page = o.page ?? new EarlyPage();
  const ctl = new AbortController();
  let reads = 0;
  let drops = 0;
  const input: EarlyStartInput = {
    envName: 'sandbox-test',
    signer: SIGNER,
    appId: 'app-1',
    scopeId: SCOPE,
    self: ME,
    token: 'header.payload.signature',
    session: { publicKey, expiresAtMs: NOW + 3_600_000, salt: new Uint8Array(32).fill(5), maxUses: 2 },
    sign: async (m) => new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, keyPair.privateKey, m)),
    now: () => NOW,
    views: { primary: p.read, second: s.read },
    pinnedRoot: async () => null,
    signal: ctl.signal,
    page: true,
    ...(o.noSource
      ? {}
      : {
          saved: {
            read: () => {
              reads += 1;
              if (o.failing) return Promise.reject(new Error(o.failing));
              return Promise.resolve(o.copy === undefined ? copyOf(ADDR) : o.copy);
            },
            drop: () => {
              drops += 1;
              log.push('drop');
            },
          },
        }),
  };
  const works: Promise<unknown>[] = [];
  const idle = async () => {
    for (;;) {
      const n = works.length;
      await Promise.allSettled(works);
      await new Promise((r) => setTimeout(r, 0));
      if (works.length === n) return;
    }
  };
  const e = startEarlySignin(input, { api, page, observer, defer: (fn) => void setTimeout(fn, 0), mark: (n) => void marks.push(n), track: (x) => void works.push(x), ...(o.timers ? { timers: o.timers } : {}) })!;
  return { e, log, results, outcomes, saved, calls, marks, page, path, idle, reads: () => reads, drops: () => drops };
}

const derived = (a: Record<Chain, string>) => a as unknown as WalletAddresses;
const chain = (o: { path?: string; linked?: boolean; sameIdentity?: boolean; fresh?: boolean } = {}) => ({ path: o.path ?? PATH, linked: o.linked ?? false, sameIdentity: o.sameIdentity ?? true, ...(o.fresh !== undefined ? { fresh: o.fresh } : {}) });
const reports = (t: { calls: Call[] }) => t.calls.filter((c) => c.route !== 'lookup').map((c) => c.route);

describe('the saved copy under the one rule', { retry: 0 }, () => {
  it('nothing before the chain step, however early the read answered; then its lines, with a mark for the read and one for the release', async () => {
    const t = await world({ lookup: new Promise(() => undefined) });
    await new Promise((r) => setTimeout(r, 20));
    expect(t.reads()).toBe(1);
    expect(t.log).toEqual([]);
    expect(t.marks).toEqual([EARLY_MARKS.start, EARLY_MARKS.savedRead]);
    t.e.atChain(chain());
    await new Promise((r) => setTimeout(r, 20));
    // The lookup has not answered: the lines are there all the same, and nothing of the check.
    expect(t.log).toEqual(['saved:stellar,evm,near']);
    expect(t.saved[0]).toEqual(linesOf(ADDR));
    expect(t.marks).toEqual([EARLY_MARKS.start, EARLY_MARKS.savedRead, EARLY_MARKS.savedLines]);
    expect(t.results).toEqual([]);
    // No mark names anything.
    for (const m of t.marks) expect(m).toMatch(/^hana-early:[a-z-]+$/u);
    t.e.fail(new Error('over'));
  });

  it.each([
    ['a link attached', { linked: true }],
    ['another identity than the token’s', { sameIdentity: false }],
  ])('%s: never shown, and the entry is left alone', async (_what, at) => {
    const t = await world();
    t.e.atChain(chain(at));
    await t.idle();
    t.e.settle({ path: PATH, pathMoved: false, addresses: derived(ADDR) });
    expect(t.log).toEqual([]);
    expect(t.drops()).toBe(0);
    expect(t.marks).not.toContain(EARLY_MARKS.savedLines);
  });

  it('a copy written for another path (linked or unlinked since): nothing shown, nothing deleted (the sign-in’s end rewrites it)', async () => {
    const t = await world({ copy: copyOf(ADDR, { path: pathOf(ROOT) }), lookup: new Promise(() => undefined) });
    t.e.atChain(chain());
    await new Promise((r) => setTimeout(r, 20));
    expect(t.log).toEqual([]);
    expect(t.drops()).toBe(0);
    t.e.fail(new Error('over'));
  });

  it('a wallet the sign-in itself read as never opened: no saved line, and the entry is deleted (a copy only exists after a sign-in that opened it)', async () => {
    const t = await world({ fresh: true });
    t.e.atChain(chain({ fresh: true }));
    await t.idle();
    expect(t.log).toEqual(['drop', 'result:new']);
    expect(t.saved).toEqual([]);
  });

  it('no copy, no source, a read that fails: exactly as without step 2', async () => {
    // Made one at a time: a rejection made ahead of its use would be reported as unhandled.
    for (const make of [() => ({ copy: null }), () => ({ noSource: true }), () => ({ failing: 'blocked' })]) {
      const t = await world(make());
      t.e.atChain(chain());
      await t.idle();
      expect(t.log).toEqual(['result:found']);
      expect(t.marks).toEqual([EARLY_MARKS.start, EARLY_MARKS.lookedUp, EARLY_MARKS.checked, EARLY_MARKS.released]);
      const outcome = t.e.settle({ path: PATH, pathMoved: false, addresses: derived(ADDR) });
      expect(outcome.kind).toBe('confirmed');
      expect(t.log).toEqual(['result:found']);
    }
  });

  it('a read still unanswered EARLY_SAVED_READ_MS after the chain step counts as no copy, even when it answers later', async () => {
    const timers = handTimers();
    const slow = deferred<EarlySavedCopy | null>();
    const t = await world({ copy: slow.promise, timers, lookup: new Promise(() => undefined) });
    expect(EARLY_SAVED_READ_MS).toBe(1_000);
    t.e.atChain(chain());
    await new Promise((r) => setTimeout(r, 10));
    expect(t.log).toEqual([]);
    timers.fire();
    await new Promise((r) => setTimeout(r, 10));
    slow.resolve(copyOf(ADDR));
    await new Promise((r) => setTimeout(r, 10));
    expect(t.log).toEqual([]);
    expect(t.marks).not.toContain(EARLY_MARKS.savedLines);
    t.e.fail(new Error('over'));
  });

  it('nothing bounds the read before the chain step: one that took long and answered by then is shown', async () => {
    const timers = handTimers();
    const slow = deferred<EarlySavedCopy | null>();
    const t = await world({ copy: slow.promise, timers, lookup: new Promise(() => undefined) });
    // However long the sign-in takes to reach its chain step, no timer of the read runs out meanwhile.
    timers.fire();
    await new Promise((r) => setTimeout(r, 10));
    slow.resolve(copyOf(ADDR));
    await new Promise((r) => setTimeout(r, 10));
    expect(t.log).toEqual([]);
    t.e.atChain(chain());
    await new Promise((r) => setTimeout(r, 10));
    expect(t.log).toEqual(['saved:stellar,evm,near']);
    t.e.fail(new Error('over'));
  });

  it('a read that answers after the chain step, within EARLY_SAVED_READ_MS, is shown then', async () => {
    const timers = handTimers();
    const slow = deferred<EarlySavedCopy | null>();
    const t = await world({ copy: slow.promise, timers, lookup: new Promise(() => undefined) });
    timers.fire();
    t.e.atChain(chain());
    await new Promise((r) => setTimeout(r, 10));
    expect(t.log).toEqual([]);
    slow.resolve(copyOf(ADDR));
    await new Promise((r) => setTimeout(r, 10));
    expect(t.log).toEqual(['saved:stellar,evm,near']);
    // The bound's timer was cleared with the answer: firing what is left takes nothing down.
    timers.fire();
    await new Promise((r) => setTimeout(r, 10));
    expect(t.log).toEqual(['saved:stellar,evm,near']);
    t.e.fail(new Error('over'));
  });

  it('a read that answers only after the key arrived shows nothing', async () => {
    const late = deferred<EarlySavedCopy | null>();
    const t = await world({ copy: late.promise, lookup: new Promise(() => undefined) });
    t.e.atChain(chain());
    t.e.settle({ path: PATH, pathMoved: false, addresses: derived(ADDR) });
    late.resolve(copyOf(ADDR));
    await new Promise((r) => setTimeout(r, 20));
    expect(t.log).toEqual([]);
  });

  it('a display that throws never touches the sign-in', async () => {
    const t = await world({ throws: true, lookup: new Promise(() => undefined) });
    t.e.atChain(chain());
    await new Promise((r) => setTimeout(r, 20));
    expect(t.e.settle({ path: PATH, pathMoved: false, addresses: derived(ADDR) }).kind).toBe('void');
    expect(t.log).toEqual(['saved:stellar,evm,near', 'savedEnd:key']);
  });
});

describe('the on-chain check against the copy', { retry: 0 }, () => {
  it('the copy is let through first, even when the check ended before the chain step; a check that agrees changes nothing', async () => {
    const t = await world({ send: true });
    await t.e.check;
    t.e.atChain(chain());
    await t.idle();
    expect(t.log).toEqual(['saved:stellar,evm,near', 'result:found']);
    const r = t.results[0] as Extract<EarlyResult, { kind: 'found' }>;
    expect(sendableAddresses(r).map((a) => a.chain)).toEqual(CHAINS);
    expect(t.drops()).toBe(0);
    // The key agrees with both: the lines end with the key, the check's outcome is today's, the copy is kept.
    const outcome = t.e.settle({ path: PATH, pathMoved: false, addresses: derived(ADDR) });
    expect(outcome).toMatchObject({ kind: 'confirmed', pageEnd: 'confirmed' });
    expect(t.log).toEqual(['saved:stellar,evm,near', 'result:found', 'savedEnd:key']);
    t.e.done();
    await t.idle();
    expect(t.log).toEqual(['saved:stellar,evm,near', 'result:found', 'savedEnd:key', 'outcome:confirmed']);
    expect(t.drops()).toBe(0);
    expect(reports(t)).toEqual([]);
  });

  it('a chain that differs: the copy’s lines come down before the check’s result shows, the entry is deleted, and that chain is neither shown nor sent from the check', async () => {
    // The copy says another EVM address than the record both providers hold.
    const t = await world({ copy: copyOf({ ...ADDR, evm: OTHER.evm }), send: true });
    t.e.atChain(chain());
    await t.idle();
    expect(t.log).toEqual(['saved:stellar,evm,near', 'drop', 'savedEnd:gone', 'result:found']);
    const r = t.results[0] as Extract<EarlyResult, { kind: 'found' }>;
    const evm = r.addresses.find((a) => a.chain === 'evm') as EarlyAddress;
    expect(evm.displayable).toBe(false);
    expect(windowAddresses(r).map((a) => a.chain)).toEqual(['stellar', 'near']);
    expect(sendableAddresses(r).map((a) => a.chain)).toEqual(['stellar', 'near']);
    // The key says the on-chain record was right (the copy was wrong): confirmed as today, no report about the copy.
    const outcome = t.e.settle({ path: PATH, pathMoved: false, addresses: derived(ADDR) });
    expect(outcome).toMatchObject({ kind: 'confirmed' });
    t.e.done();
    await t.idle();
    expect(reports(t)).toEqual([]);
    expect(t.page.stopped).toBe(false);
    expect(t.log.filter((l) => l.startsWith('savedEnd'))).toEqual(['savedEnd:gone']);
  });

  it('a chain that differs, and the key says the on-chain record was the wrong one: today’s handling (withdrawn, this page stopped), never a refusal, since nothing of it reached the page', async () => {
    const t = await world({ recorded: { ...ADDR, evm: OTHER.evm }, send: true });
    t.e.atChain(chain());
    await t.idle();
    expect(t.log).toEqual(['saved:stellar,evm,near', 'drop', 'savedEnd:gone', 'result:found']);
    const outcome = t.e.settle({ path: PATH, pathMoved: false, addresses: derived(ADDR) });
    expect(outcome).toMatchObject({ kind: 'mismatch', chains: ['evm'], refuse: false });
    t.e.done();
    await t.idle();
    expect(reports(t)).toEqual(['withdraw']);
    expect(t.calls.find((c) => c.route === 'withdraw')!.body).toMatchObject({ chain: 'evm', address: ADDR.evm, sentToPage: false });
    expect(t.page.stopped).toBe(true);
  });

  it('both providers call the wallet never opened while a copy shows: the lines come down and the entry is deleted', async () => {
    const t = await world({ fresh: true });
    // The sign-in's own read said "opened" (it differs from the two providers').
    t.e.atChain(chain());
    await t.idle();
    expect(t.log).toEqual(['saved:stellar,evm,near', 'drop', 'savedEnd:gone', 'result:new']);
  });

  it('the check finds another path than the copy’s (a member now): the lines come down, the entry is deleted, nothing of the check shows', async () => {
    const t = await world({ member: true });
    t.e.atChain(chain());
    await t.idle();
    expect(t.log).toEqual(['saved:stellar,evm,near', 'drop', 'savedEnd:gone']);
    expect(t.results).toEqual([]);
  });

  it('a check with no result (the lookup knows no record, fails or never answers) says nothing about the copy: the lines stay to the key', async () => {
    for (const make of [() => ({ answer: { known: false } as EarlyLookupAnswer }), () => ({ lookupFails: 'down' })]) {
      const t = await world(make());
      t.e.atChain(chain());
      await t.idle();
      expect(t.log).toEqual(['saved:stellar,evm,near']);
      t.e.settle({ path: PATH, pathMoved: false, addresses: derived(ADDR) });
      expect(t.log).toEqual(['saved:stellar,evm,near', 'savedEnd:key']);
      expect(t.drops()).toBe(0);
    }
  });

  it('only records on chain (a second sign-in): nothing of the check may show, the copy’s lines do, and the confirm goes out as today', async () => {
    const t = await world({ state: 'on_chain', send: true });
    t.e.atChain(chain());
    await t.idle();
    expect(t.log).toEqual(['saved:stellar,evm,near', 'result:found']);
    expect(windowAddresses(t.results[0]!)).toEqual([]);
    t.e.settle({ path: PATH, pathMoved: false, addresses: derived(ADDR) });
    t.e.done();
    await t.idle();
    expect(reports(t)).toEqual(['confirm']);
  });

  it('a copy with fewer chains is compared only where it has a line', async () => {
    const t = await world({ copy: copyOf(ADDR, { chains: ['stellar'] }) });
    t.e.atChain(chain());
    await t.idle();
    expect(t.log).toEqual(['saved:stellar', 'result:found']);
    expect(windowAddresses(t.results[0]!).map((a) => a.chain)).toEqual(CHAINS);
  });
});

describe('the key against the copy', { retry: 0 }, () => {
  it('the key disagrees on the same path (a planted or damaged entry, a derivation change): the entry is deleted, the lines end with the key, the sign-in carries on, and nothing is reported', async () => {
    const t = await world({ copy: copyOf(OTHER), answer: { known: false } });
    t.e.atChain(chain());
    await t.idle();
    expect(t.saved[0]).toEqual(linesOf(OTHER));
    const outcome = t.e.settle({ path: PATH, pathMoved: false, addresses: derived(ADDR) });
    expect(outcome).toEqual({ kind: 'void', attempt: t.e.attempt, pageEnd: null });
    expect(t.log).toEqual(['saved:stellar,evm,near', 'drop', 'savedEnd:key']);
    t.e.done();
    await t.idle();
    // No staff alert, no withdrawal, no mark on this browser, and this page's early checks go on (decision 7).
    expect(reports(t)).toEqual([]);
    expect(t.page.stopped).toBe(false);
    expect(await t.page.marked(PATH, 1, 'evm')).toBe(false);
    // The record write is still planned: a wrong copy changes nothing else of the sign-in.
    expect(t.log).toEqual(['saved:stellar,evm,near', 'drop', 'savedEnd:key']);
  });

  it('one chain of three differs: still a disagreement (every line is compared)', async () => {
    const t = await world({ copy: copyOf({ ...ADDR, near: OTHER.near }), answer: { known: false } });
    t.e.atChain(chain());
    await t.idle();
    t.e.settle({ path: PATH, pathMoved: false, addresses: derived(ADDR) });
    expect(t.log).toEqual(['saved:stellar,evm,near', 'drop', 'savedEnd:key']);
  });

  it('the path moved while the key was being made: hidden, never compared, nothing deleted', async () => {
    for (const o of [
      { path: PATH, pathMoved: true },
      { path: pathOf(ROOT), pathMoved: false },
    ]) {
      const t = await world({ copy: copyOf(OTHER), answer: { known: false } });
      t.e.atChain(chain());
      await t.idle();
      t.e.settle({ ...o, addresses: derived(ADDR) });
      expect(t.log).toEqual(['saved:stellar,evm,near', 'savedEnd:gone']);
      expect(t.drops()).toBe(0);
    }
  });

  it('a sign-in refused for a mismatch the page was sent: the saved lines come down too', async () => {
    // The copy and the on-chain record agree with each other, and the key with neither.
    const t = await world({ copy: copyOf(OTHER), recorded: OTHER, send: true });
    t.e.atChain(chain());
    await t.idle();
    expect(t.log).toEqual(['saved:stellar,evm,near', 'result:found']);
    const outcome = t.e.settle({ path: PATH, pathMoved: false, addresses: derived(ADDR) });
    expect(outcome).toMatchObject({ kind: 'mismatch', refuse: true });
    expect(t.log).toEqual(['saved:stellar,evm,near', 'result:found', 'drop', 'savedEnd:gone', 'outcome:mismatch']);
  });

  it.each([
    ['fails', (t: Awaited<ReturnType<typeof world>>) => t.e.fail(new Error('boom'))],
    ['is cancelled', (t: Awaited<ReturnType<typeof world>>) => t.e.fail({ code: 'login_cancelled' })],
    ['loses its page', (t: Awaited<ReturnType<typeof world>>) => t.e.unload()],
  ])('a sign-in that %s before its key: the lines come down once; the entry stays as it was', async (_what, end) => {
    const t = await world({ answer: { known: false } });
    t.e.atChain(chain());
    await t.idle();
    end(t);
    end(t);
    expect(t.log).toEqual(['saved:stellar,evm,near', 'savedEnd:gone']);
    expect(t.drops()).toBe(0);
  });

  it('a failure after the key: the saved lines’ end was told at the key, and is not told again', async () => {
    const t = await world({ answer: { known: false } });
    t.e.atChain(chain());
    await t.idle();
    t.e.settle({ path: PATH, pathMoved: false, addresses: derived(ADDR) });
    t.e.fail(new Error('the vault’s last steps'));
    expect(t.log).toEqual(['saved:stellar,evm,near', 'savedEnd:key']);
  });
});

// ---- the display ----

const ATTEMPT = toHex(new Uint8Array(16).fill(0xab));
function addr(c: Chain, address: string, o: { displayable?: boolean; recordState?: 'confirmed' | 'on_chain' } = {}): EarlyAddress {
  const json = Object.freeze({ chain: c, verifiedByKey: false as const, recordState: o.recordState ?? 'confirmed' });
  return Object.freeze({ chain: c, verifiedByKey: false as const, recordState: o.recordState ?? 'confirmed', displayable: o.displayable ?? true, unverifiedAddress: address, toString: () => '[early address, not verified]', toJSON: () => json });
}
const found = (a: Record<Chain, string>, o: { page?: boolean; each?: Partial<Record<Chain, { displayable?: boolean; recordState?: 'confirmed' | 'on_chain' }>> } = {}): EarlyResult =>
  Object.freeze({ kind: 'found' as const, attempt: ATTEMPT, page: o.page ?? true, addresses: Object.freeze(CHAINS.map((c) => addr(c, a[c], o.each?.[c]))) });
const fresh: EarlyResult = Object.freeze({ kind: 'new' as const, attempt: ATTEMPT, page: true });
const confirmed: EarlyOutcome = { kind: 'confirmed', attempt: ATTEMPT, chains: CHAINS, pageEnd: 'confirmed' };
const voided = (pageEnd: 'discard' | null = null): EarlyOutcome => ({ kind: 'void', attempt: ATTEMPT, pageEnd });
const refusing: EarlyOutcome = { kind: 'mismatch', attempt: ATTEMPT, chains: ['evm'], refuse: true, reported: Promise.resolve(), pageEnd: 'discard' };
const tick = async (n = 6): Promise<void> => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};

/** One display with its card, window and page; everything they are given, in one log. */
function rig(o: { noWindow?: boolean; noCard?: boolean; landed?: Promise<boolean> } = {}) {
  const log: string[] = [];
  const page: EarlyPagePort = {
    allowed: async () => true,
    send: (_attempt, addresses) => void log.push(`page:send:${Object.keys(addresses).join(',')}`),
    end: (_attempt, outcome) => void log.push(`page:end:${outcome}`),
  };
  const notices: FollowNotice[] = [];
  const window: EarlyWindow = {
    noticeIfRoom: (n) => {
      notices.push(n);
      log.push(`window:${n.t}`);
      return { landed: o.landed ?? Promise.resolve(true), refill: async () => true };
    },
  };
  const cards: ({ lines: readonly EarlyLine[]; ready: boolean } | null)[] = [];
  const card: EarlyCardPort = {
    lines: (u) => {
      cards.push(u);
      log.push(u ? `card:${u.ready ? 'ready' : 'loading'}:${u.lines.map((l) => l.chain).join(',')}` : 'card:none');
    },
  };
  const control: EarlySentControl = { sentToPage: (chains) => void log.push(`control:sentToPage:${chains.join(',')}`), shownInWindow: () => void log.push('control:shownInWindow') };
  const stages: EarlyStage[] = [];
  const timers = handTimers();
  const display = new EarlyDisplay(page, timers, (s) => void stages.push(s), o.noCard ? null : card);
  const observer = display.observer();
  return {
    display,
    log,
    notices,
    cards,
    stages,
    chain: (linked = false) => display.atChain(o.noWindow ? null : window, { linked }),
    saved: (lines: readonly EarlyLine[]) => observer.onSavedLines!(lines),
    savedEnd: (how: 'key' | 'gone') => observer.onSavedEnd!(how),
    result: (r: EarlyResult) => observer.onResult!(r, control),
    outcome: (x: EarlyOutcome) => observer.onOutcome!(x),
  };
}

describe('the display: where the saved lines go', { retry: 0 }, () => {
  it('to the card and, while it stays, the window: shortened lines; no stage, nothing to the page, nothing reported as the check’s', async () => {
    const r = rig();
    r.chain();
    r.saved(linesOf(ADDR));
    await tick();
    expect(r.log).toEqual(['card:loading:stellar,evm,near', 'window:early_found']);
    expect(r.cards[0]).toEqual({ lines: linesOf(ADDR), ready: false });
    expect(r.notices[0]).toEqual({ t: 'early_found', lines: linesOf(ADDR) });
    expect(r.stages).toEqual([]);
    // The card drew them: still nothing told as the check's lines.
    r.display.cardDrawn();
    expect(r.log.filter((l) => l.startsWith('control:') || l.startsWith('page:'))).toEqual([]);
  });

  it('lines that came before the chain step wait for it; with a link they never show', async () => {
    const r = rig();
    r.saved(linesOf(ADDR));
    await tick();
    expect(r.log).toEqual([]);
    r.chain();
    expect(r.log).toEqual(['card:loading:stellar,evm,near', 'window:early_found']);
    const linked = rig();
    linked.saved(linesOf(ADDR));
    linked.chain(true);
    await tick();
    expect(linked.log).toEqual([]);
  });

  it('a window that has left gets nothing; the card alone shows them', async () => {
    const r = rig();
    r.chain();
    r.display.windowGone();
    r.saved(linesOf(ADDR));
    expect(r.log).toEqual(['card:loading:stellar,evm,near']);
  });

  it.each([
    ['a whole address where a short form belongs', [{ chain: 'evm', short: ADDR.evm }]],
    ['an unknown chain', [{ chain: 'btc', short: '0x3623…fE72' }]],
    ['a chain twice', [linesOf(ADDR)[0], linesOf(ADDR)[0]]],
    ['an extra field', [{ ...linesOf(ADDR)[0], address: ADDR.stellar }]],
    ['no line', []],
  ])('lines that are not exactly short forms (%s) show nothing', async (_what, lines) => {
    const r = rig();
    r.chain();
    r.saved(lines as unknown as EarlyLine[]);
    await tick();
    expect(r.log).toEqual([]);
  });

  it('after the key, an outcome or the end, saved lines are too late: dropped', async () => {
    for (const before of [(r: ReturnType<typeof rig>) => r.display.keyArrived(ADDR), (r: ReturnType<typeof rig>) => r.outcome(voided()), (r: ReturnType<typeof rig>) => r.display.close('failure')]) {
      const r = rig();
      r.chain();
      before(r);
      r.saved(linesOf(ADDR));
      await tick();
      expect(r.log.filter((l) => l.startsWith('card:loading') || l === 'window:early_found')).toEqual([]);
    }
  });

  it('only the first set of saved lines counts (one per sign-in)', async () => {
    const r = rig();
    r.chain();
    r.saved(linesOf(ADDR));
    r.saved(linesOf(OTHER));
    expect(r.cards).toEqual([{ lines: linesOf(ADDR), ready: false }]);
  });
});

describe('the display: the check’s result beside the saved lines', { retry: 0 }, () => {
  it('a check that agrees: the stage and the page’s addresses as today; no second window notice; the lines reported as the check’s only now', async () => {
    const r = rig();
    r.chain();
    r.saved(linesOf(ADDR));
    r.display.cardDrawn();
    await tick();
    expect(r.log).toEqual(['card:loading:stellar,evm,near', 'window:early_found']);
    r.result(found(ADDR));
    await tick();
    expect(r.stages).toEqual(['wallet_found']);
    expect(r.log).toEqual(['card:loading:stellar,evm,near', 'window:early_found', 'card:loading:stellar,evm,near', 'control:shownInWindow', 'control:sentToPage:stellar,evm,near', 'page:send:stellar,evm,near']);
    expect(r.notices.length).toBe(1);
  });

  it('records only on chain (a second sign-in): the saved lines stay, the stage is sent, nothing goes to the page and nothing is reported as the check’s', async () => {
    const r = rig();
    r.chain();
    r.saved(linesOf(ADDR));
    r.display.cardDrawn();
    const each = { stellar: { recordState: 'on_chain' as const }, evm: { recordState: 'on_chain' as const }, near: { recordState: 'on_chain' as const } };
    r.result(found(ADDR, { each }));
    await tick();
    expect(r.stages).toEqual(['wallet_found']);
    expect(r.log).toEqual(['card:loading:stellar,evm,near', 'window:early_found', 'card:loading:stellar,evm,near']);
  });

  it('the copy disagreed (gone before the result): the card keeps only what the check still shows, and the window goes back to the plain wait', async () => {
    const r = rig();
    r.chain();
    r.saved(linesOf({ ...ADDR, evm: OTHER.evm }));
    await tick();
    r.savedEnd('gone');
    expect(r.log).toEqual(['card:loading:stellar,evm,near', 'window:early_found', 'window:early_discard', 'card:none']);
    // The check's result, without the chain that differed.
    r.result(found(ADDR, { each: { evm: { displayable: false } } }));
    await tick();
    expect(r.cards.at(-1)).toEqual({ lines: linesOf(ADDR, ['stellar', 'near']), ready: false });
    expect(r.log.filter((l) => l.startsWith('page:send'))).toEqual(['page:send:stellar,near']);
    // One early notice only: the window was told to discard and gets no second set of lines.
    expect(r.notices.map((n) => n.t)).toEqual(['early_found', 'early_discard']);
    // At the key the card's remaining lines become the key's own; the window stays at the plain wait.
    r.display.keyArrived(ADDR);
    r.display.settled(confirmed);
    expect(r.cards.at(-1)).toEqual({ lines: linesOf(ADDR, ['stellar', 'near']), ready: true });
    expect(r.notices.map((n) => n.t)).toEqual(['early_found', 'early_discard']);
  });

  it('gone with nothing else to show: the card back to words; a first-sign-in result after it shows “Creating” nowhere in a window already told to discard', async () => {
    const r = rig();
    r.chain();
    r.saved(linesOf(ADDR));
    r.savedEnd('gone');
    r.result(fresh);
    await tick();
    expect(r.log).toEqual(['card:loading:stellar,evm,near', 'window:early_found', 'window:early_discard', 'card:none']);
    expect(r.stages).toEqual(['wallet_new']);
  });
});

describe('the display: the key replaces the saved lines', { retry: 0 }, () => {
  it('the key’s own shortened lines, in the card and the window, whether the copy was right or wrong; never before the key', async () => {
    for (const copy of [ADDR, OTHER]) {
      const r = rig();
      r.chain();
      r.saved(linesOf(copy));
      await tick();
      r.display.keyArrived(ADDR);
      r.savedEnd('key');
      // Nothing changes until the sign-in tells the display it settled.
      expect(r.log).toEqual(['card:loading:stellar,evm,near', 'window:early_found']);
      r.display.settled(voided());
      expect(r.log).toEqual(['card:loading:stellar,evm,near', 'window:early_found', 'card:ready:stellar,evm,near', 'window:early_confirmed']);
      expect(r.cards.at(-1)).toEqual({ lines: linesOf(ADDR), ready: true });
      expect(r.notices.at(-1)).toEqual({ t: 'early_confirmed', lines: linesOf(ADDR) });
      await r.display.beforeLastWord();
      r.display.close('success', ADDR);
      // Nothing was ever sent to the page, so nothing ends there.
      expect(r.log.filter((l) => l.startsWith('page:') || l.startsWith('control:'))).toEqual([]);
    }
  });

  it('with the check’s lines held too: one set of the key’s own lines, the page’s end as today', async () => {
    const r = rig();
    r.chain();
    r.saved(linesOf(ADDR, ['stellar']));
    r.result(found(ADDR));
    await tick();
    r.display.keyArrived(ADDR);
    r.savedEnd('key');
    r.display.settled(confirmed);
    expect(r.cards.at(-1)).toEqual({ lines: linesOf(ADDR), ready: true });
    // The window's notice had the saved line only: its verdict names that chain only.
    expect(r.notices.at(-1)).toEqual({ t: 'early_confirmed', lines: linesOf(ADDR, ['stellar']) });
    r.outcome(confirmed);
    r.display.close('success', ADDR);
    expect(r.log.filter((l) => l.startsWith('page:'))).toEqual(['page:send:stellar,evm,near', 'page:end:confirmed']);
  });

  it('gone at the key (a moved path): everything comes down, the window back to the plain wait', async () => {
    const r = rig();
    r.chain();
    r.saved(linesOf(ADDR));
    await tick();
    r.display.keyArrived(ADDR);
    r.savedEnd('gone');
    r.display.settled(voided());
    expect(r.log).toEqual(['card:loading:stellar,evm,near', 'window:early_found', 'window:early_discard', 'card:none']);
  });

  it('a sign-in refused at the key: the saved lines never become “ready”', async () => {
    const r = rig();
    r.chain();
    r.saved(linesOf(OTHER));
    r.result(found(OTHER));
    await tick();
    r.display.keyArrived(ADDR);
    r.savedEnd('gone');
    r.outcome(refusing);
    r.display.settled(refusing);
    expect(r.cards.at(-1)).toBeNull();
    expect(r.cards.some((c) => c?.ready)).toBe(false);
    expect(r.notices.at(-1)).toEqual({ t: 'early_discard' });
    expect(r.log.filter((l) => l.startsWith('page:'))).toEqual(['page:send:stellar,evm,near', 'page:end:discard']);
  });

  it('a key that is not canonical: nothing is drawn as the key’s; the lines come down', async () => {
    const r = rig();
    r.chain();
    r.saved(linesOf(ADDR));
    await tick();
    r.display.keyArrived({ ...ADDR, evm: ADDR.evm.toLowerCase() });
    r.savedEnd('key');
    r.display.settled(voided());
    expect(r.cards.at(-1)).toBeNull();
    expect(r.notices.at(-1)).toEqual({ t: 'early_discard' });
  });

  it('the sign-in ends before its key (gone): card and window at once', async () => {
    const r = rig();
    r.chain();
    r.saved(linesOf(ADDR));
    await tick();
    r.savedEnd('gone');
    r.display.close('failure');
    expect(r.log).toEqual(['card:loading:stellar,evm,near', 'window:early_found', 'window:early_discard', 'card:none']);
  });

  it('no verdict for a window that has saved lines: the last word still waits for none once the key settled', async () => {
    const r = rig({ noCard: true });
    r.chain();
    r.saved(linesOf(ADDR));
    await tick();
    r.display.keyArrived(ADDR);
    r.savedEnd('key');
    r.display.settled(null);
    await r.display.beforeLastWord();
    expect(r.notices.map((n) => n.t)).toEqual(['early_found', 'early_confirmed']);
  });

  it('a window notice that never landed is not counted as shown, and a later check’s lines are told only once they are on screen', async () => {
    const r = rig({ landed: Promise.resolve(false) });
    r.chain();
    r.saved(linesOf(ADDR));
    r.result(found(ADDR, { page: false }));
    await tick();
    expect(r.log.filter((l) => l.startsWith('control:'))).toEqual([]);
    r.display.cardDrawn();
    r.display.cardDrawn();
    expect(r.log.filter((l) => l.startsWith('control:'))).toEqual(['control:shownInWindow']);
  });
});
