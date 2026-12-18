// D982 piece 4a: one sign-in's early part (vault/early-signin.ts) on its own: the one rule at the `chain` step, what a
// caller (piece 4b) is handed, and what follows the key: confirm, withdraw, discard, with their signed bodies checked
// against core's verifiers. Fail-closed checks: never retried.
import { describe, expect, it } from 'vitest';
import { ApiError, type WalletAddresses, deriveWalletAddresses } from '@hana-id/core';
import {
  FINGERPRINT_CHAINS,
  type FingerprintMessageContext,
  verifyEarlyAddressesDiscarded,
  verifyWalletConfirm,
  verifyWalletLookup,
  verifyWalletUnverified,
  verifyWalletWithdraw,
} from '@hana-id/core/wallet-fingerprint';
import type { EarlyApi } from '../../src/vault/api.ts';
import { EARLY_LOOKUP_TIMEOUT_MS } from '../../src/vault/early-check.ts';
import {
  EARLY_BACKGROUND_TIMEOUT_MS,
  EARLY_CONFIRM_RETRY_MS,
  EARLY_CONFIRM_TRIES,
  EARLY_MARKS,
  EARLY_REPORT_WAIT_MS,
  type EarlyMarkStore,
  type EarlyObserver,
  type EarlyOutcome,
  EarlyPage,
  type EarlyResult,
  type EarlySentControl,
  type EarlyStartInput,
  discardReasonOf,
  earlyStop,
  sendableAddresses,
  signedLookup,
  startEarlySignin,
  windowAddresses,
} from '../../src/vault/early-signin.ts';
import { LOOKUP_SERVER_GROUPS, lookupDetail } from '../../src/vault/login.ts';
import type { EarlyLookupAnswer } from '../../src/vault/early-wire.ts';
import type { Timers } from '../../src/vault/runtime.ts';
import { ADDR, ME, OTHER, ROOT, SCOPE, SIGNER, World, keyOf, lookupAnswer, pathOf, provider, wireOf } from './early-fixtures.ts';

const ENV_NAME = 'sandbox-test';
const APP_ID = 'app-1';
const TOKEN = 'header.payload.signature';
const NOW = 1_800_000_000_000;
/** Waits (up to 3 s) until `check` holds: background requests sign with WebCrypto first, so their time varies under load. */
async function soon(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (!check() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5));
}

type Call = { route: 'lookup' | 'confirm' | 'withdraw' | 'discarded' | 'unverified'; body: Record<string, unknown> };

async function world(o: { world?: World; markThrows?: boolean; deferNever?: boolean; pageAllowed?: boolean; fresh?: boolean; answer?: EarlyLookupAnswer; state?: 'on_chain' | 'confirmed'; observer?: EarlyObserver; page?: EarlyPage; member?: boolean; pin?: string | null; memberPinRule?: boolean; api?: Partial<EarlyApi>; timers?: Timers; noViews?: boolean } = {}) {
  const keyPair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify'])) as CryptoKeyPair;
  const publicKey = new Uint8Array(await crypto.subtle.exportKey('raw', keyPair.publicKey));
  const w = o.world ?? new World();
  const path = o.member ? pathOf(ROOT) : pathOf(ME);
  if (o.member) w.member(ME, ROOT);
  if (o.fresh) w.own(ME, false);
  else if (!o.world) w.record(path);
  const p = provider(w);
  const s = provider(w);
  const calls: Call[] = [];
  const answer = o.answer ?? lookupAnswer(path, { state: o.state ?? 'confirmed', memberPinRule: o.memberPinRule ?? false });
  const api: EarlyApi = {
    earlyLookup: async (body) => {
      calls.push({ route: 'lookup', body: body as unknown as Record<string, unknown> });
      return wireOf(answer);
    },
    earlyConfirm: async (body) => {
      calls.push({ route: 'confirm', body: body as unknown as Record<string, unknown> });
      return { confirmed: Object.keys(body.addresses) };
    },
    earlyWithdraw: async (body) => {
      calls.push({ route: 'withdraw', body: body as unknown as Record<string, unknown> });
      return { reported: true };
    },
    earlyDiscarded: async (body) => {
      calls.push({ route: 'discarded', body: body as unknown as Record<string, unknown> });
      return { reported: true };
    },
    earlyUnverified: async (body) => {
      calls.push({ route: 'unverified', body: body as unknown as Record<string, unknown> });
      return { reported: true };
    },
    ...o.api,
  };
  const marks: string[] = [];
  const page = o.page ?? new EarlyPage();
  const ctl = new AbortController();
  const salt = new Uint8Array(32).fill(5);
  const input: EarlyStartInput = {
    envName: ENV_NAME,
    signer: SIGNER,
    appId: APP_ID,
    scopeId: SCOPE,
    self: ME,
    token: TOKEN,
    session: { publicKey, expiresAtMs: NOW + 3_600_000, salt, maxUses: 2 },
    sign: async (m) => new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, keyPair.privateKey, m)),
    now: () => NOW,
    views: o.noViews ? null : { primary: p.read, second: s.read },
    pinnedRoot: async () => (o.pin === undefined ? null : o.pin),
    signal: ctl.signal,
    page: o.pageAllowed ?? true,
  };
  // Every piece of background work, as the module starts it: `idle()` waits until all have settled and no more start
  // (an idle barrier, so a "nothing was sent" check doesn't rest on a fixed wait). `deferNever`: deferred work is kept,
  // never run.
  const works: Promise<unknown>[] = [];
  const deferred: (() => void)[] = [];
  const idle = async () => {
    for (;;) {
      const n = works.length;
      await Promise.allSettled(works);
      await new Promise((r) => setTimeout(r, 0));
      if (works.length === n) return;
    }
  };
  const e = startEarlySignin(input, {
    api,
    page,
    ...(o.observer ? { observer: o.observer } : {}),
    defer: o.deferNever ? (fn) => void deferred.push(fn) : (fn) => void setTimeout(fn, 0),
    mark: (n) => {
      marks.push(n);
      if (o.markThrows) throw new Error('a broken mark');
    },
    track: (w) => void works.push(w),
    ...(o.timers ? { timers: o.timers } : {}),
  })!;
  const ctx = (issuedAtMs: unknown): FingerprintMessageContext => ({ env: ENV_NAME, signer: SIGNER, appId: APP_ID, scopeId: SCOPE, sessionPublicKey: publicKey, issuedAtMs: issuedAtMs as number });
  return { e, calls, marks, page, path, publicKey, salt, ctl, ctx, p, s, idle, deferred };
}

/** An observer that records what it is handed, and sends what `send` names to the "page". */
function watcher(send: { page?: readonly string[]; window?: boolean } = {}) {
  const results: EarlyResult[] = [];
  const outcomes: EarlyOutcome[] = [];
  const observer: EarlyObserver = {
    onResult(r: EarlyResult, c: EarlySentControl) {
      results.push(r);
      if (send.page) c.sentToPage(send.page as never);
      if (send.window) c.shownInWindow();
    },
    onOutcome(o: EarlyOutcome) {
      outcomes.push(o);
    },
  };
  return { observer, results, outcomes };
}

const derived = (a: { stellar: string; evm: string; near: string }) => a as WalletAddresses;
const sig = (b: Record<string, unknown>) => Uint8Array.from(b.signature as number[]);

describe('one sign-in’s early part', { retry: 0 }, () => {
  it('sends the lookup with the sign-in’s own session parameters, signed by the session key; a mark per moment, none naming anything', async () => {
    const v = watcher();
    const t = await world({ observer: v.observer });
    await t.e.check;
    const lookup = t.calls.find((c) => c.route === 'lookup')!.body;
    expect(Object.keys(lookup).sort()).toEqual(['expiresAtMs', 'issuedAtMs', 'jwt', 'keyIndex', 'maxUses', 'salt', 'sessionPublicKey', 'signature']);
    expect(lookup).toMatchObject({ jwt: TOKEN, sessionPublicKey: Array.from(t.publicKey), expiresAtMs: NOW + 3_600_000, salt: Array.from(t.salt), keyIndex: 0, maxUses: 2, issuedAtMs: NOW });
    expect(verifyWalletLookup(t.ctx(lookup.issuedAtMs), TOKEN, sig(lookup))).toBe(true);
    expect(verifyWalletLookup(t.ctx(lookup.issuedAtMs), `${TOKEN}x`, sig(lookup))).toBe(false);
    t.e.atChain({ path: t.path, linked: false, sameIdentity: true });
    await t.idle();
    t.e.settle({ path: t.path, pathMoved: false, addresses: derived(ADDR) });
    expect(t.marks).toEqual([EARLY_MARKS.start, EARLY_MARKS.lookedUp, EARLY_MARKS.checked, EARLY_MARKS.released, EARLY_MARKS.settled]);
  });

  it('the salt is a copy: zeroing the sign-in’s own after start changes nothing sent', async () => {
    const t = await world();
    t.salt.fill(0);
    await t.e.check;
    expect(t.calls[0]!.body.salt).toEqual(new Array(32).fill(5));
  });

  it('the one rule: a result is handed over only at `chain`, for the same path, no link, the same identity', async () => {
    for (const [o, shown] of [
      [{ linked: false, sameIdentity: true }, true],
      [{ linked: true, sameIdentity: true }, false],
      [{ linked: false, sameIdentity: false }, false],
      [{ linked: false, sameIdentity: true, path: pathOf(ROOT) }, false],
    ] as const) {
      const v = watcher();
      const t = await world({ observer: v.observer });
      await t.e.check;
      await t.idle();
      expect(v.results).toEqual([]);
      t.e.atChain({ path: 'path' in o ? o.path : t.path, linked: o.linked, sameIdentity: o.sameIdentity });
      await t.idle();
      expect(v.results.length).toBe(shown ? 1 : 0);
    }
  });

  it('a result that arrives after `chain` is handed over then; not after the key arrived', async () => {
    let answer: ((v: Record<string, unknown>) => void) | null = null;
    const held = () => new Promise<Record<string, unknown>>((r) => (answer = r));
    const v = watcher();
    const t = await world({ observer: v.observer, api: { earlyLookup: held } });
    t.e.atChain({ path: t.path, linked: false, sameIdentity: true });
    // The lookup is asked and held: nothing can be handed over before it answers.
    await soon(() => answer !== null);
    expect(v.results).toEqual([]);
    answer!(wireOf(lookupAnswer(t.path)));
    answer = null;
    await t.e.check;
    await t.idle();
    expect(v.results.length).toBe(1);

    const v2 = watcher();
    const late = await world({ observer: v2.observer, api: { earlyLookup: held } });
    late.e.atChain({ path: late.path, linked: false, sameIdentity: true });
    // The key arrives before the check ends: nothing is handed over, the outcome is void, no request follows.
    await soon(() => answer !== null);
    const out = late.e.settle({ path: late.path, pathMoved: false, addresses: derived(ADDR) });
    expect(out.kind).toBe('void');
    answer!(wireOf(lookupAnswer(late.path)));
    await late.e.check;
    await late.idle();
    expect(v2.results).toEqual([]);
    expect(v2.outcomes).toEqual([]);
  });

  it('what 4b is handed: frozen objects, not verified by the key, no address in their string or JSON form', async () => {
    const v = watcher();
    const t = await world({ observer: v.observer, state: 'on_chain' });
    await t.e.check;
    t.e.atChain({ path: t.path, linked: false, sameIdentity: true });
    await t.idle();
    const r = v.results[0]!;
    expect(r.kind).toBe('found');
    if (r.kind !== 'found') return;
    expect(r.attempt).toMatch(/^[0-9a-f]{32}$/u);
    expect(Object.isFrozen(r) && Object.isFrozen(r.addresses)).toBe(true);
    for (const a of r.addresses) {
      expect(Object.isFrozen(a)).toBe(true);
      expect(a.verifiedByKey).toBe(false);
      expect(a.recordState).toBe('on_chain');
      expect(a.unverifiedAddress).toBe(ADDR[a.chain]);
      expect(String(a)).not.toContain(ADDR[a.chain]);
      expect(JSON.stringify(a)).not.toContain(ADDR[a.chain]);
      expect(JSON.stringify(a)).not.toContain(ADDR[a.chain].toLowerCase());
    }
    // `on_chain` records are never sendable (decision 11, D988 call 3).
    expect(sendableAddresses(r)).toEqual([]);
  });

  it('"new" for a first-ever sign-in (no lookup awaited, no address); nothing to compare after the key', async () => {
    const v = watcher();
    const t = await world({ observer: v.observer, fresh: true });
    await t.e.check;
    t.e.atChain({ path: t.path, linked: false, sameIdentity: true });
    await t.idle();
    expect(v.results).toEqual([{ kind: 'new', attempt: expect.stringMatching(/^[0-9a-f]{32}$/u), page: true }]);
    expect(sendableAddresses(v.results[0]!)).toEqual([]);
    expect(t.e.settle({ path: t.path, pathMoved: false, addresses: derived(ADDR) }).kind).toBe('void');
    await t.idle();
    expect(t.calls.filter((c) => c.route !== 'lookup')).toEqual([]);
  });

  it('a page that stopped after a mismatch starts nothing', async () => {
    const page = new EarlyPage();
    page.stopped = true;
    let looked = 0;
    const e = startEarlySignin({} as EarlyStartInput, {
      api: { earlyLookup: async () => (looked++, {}) } as unknown as EarlyApi,
      page,
      defer: () => undefined,
    });
    expect(e).toBeNull();
    expect(looked).toBe(0);
  });
});

describe('when the key arrives', { retry: 0 }, () => {
  async function released(o: Parameters<typeof world>[0] = {}, send: Parameters<typeof watcher>[0] = {}) {
    const v = watcher(send);
    const t = await world({ ...o, observer: v.observer });
    await t.e.check;
    t.e.atChain({ path: t.path, linked: false, sameIdentity: true });
    await t.idle();
    return { ...t, v };
  }

  it('equal on every chain: `confirmed`; a confirm, signed, for the chains whose record was only `on_chain`', async () => {
    const t = await released({ state: 'on_chain' });
    const out = t.e.settle({ path: t.path, pathMoved: false, addresses: derived(ADDR) });
    expect(out).toMatchObject({ kind: 'confirmed', chains: [...FINGERPRINT_CHAINS], pageEnd: null });
    // Held until the sign-in is really done (its last steps can still fail), then told once.
    expect(t.v.outcomes).toEqual([]);
    t.e.done();
    t.e.done();
    expect(t.v.outcomes).toEqual([out]);
    await soon(() => t.calls.some((c) => c.route === 'confirm'));
    const confirm = t.calls.find((c) => c.route === 'confirm')!.body;
    expect(Object.keys(confirm).sort()).toEqual(['addresses', 'issuedAtMs', 'sessionPublicKey', 'signature']);
    expect(confirm.addresses).toEqual({ stellar: ADDR.stellar, evm: ADDR.evm, near: ADDR.near });
    const list = FINGERPRINT_CHAINS.map((chain) => ({ chain, address: ADDR[chain] }));
    expect(verifyWalletConfirm(t.ctx(confirm.issuedAtMs), list, sig(confirm))).toBe(true);
    expect(t.page.stopped).toBe(false);
  });

  it('equal on every chain, every record already `confirmed`: no confirm sent', async () => {
    const t = await released({ state: 'confirmed' });
    expect(t.e.settle({ path: t.path, pathMoved: false, addresses: derived(ADDR) }).kind).toBe('confirmed');
    await t.idle();
    expect(t.calls.map((c) => c.route)).toEqual(['lookup']);
  });

  it('a mismatch with nothing sent: the sign-in goes on (no refusal); the withdrawal names the key’s own address; the page stops; this browser marks the chain', async () => {
    const stored = new Set<string>();
    const store: EarlyMarkStore = { has: async (k) => stored.has(k), add: async (k) => void stored.add(k) };
    const page = new EarlyPage(store);
    const t = await released({ page });
    const key = { ...ADDR, evm: OTHER.evm };
    const out = t.e.settle({ path: t.path, pathMoved: false, addresses: derived(key) });
    expect(out).toMatchObject({ kind: 'mismatch', chains: ['evm'], refuse: false });
    await soon(() => t.calls.some((c) => c.route === 'withdraw'));
    await t.idle();
    const withdraw = t.calls.filter((c) => c.route === 'withdraw');
    expect(withdraw.length).toBe(1);
    const w = withdraw[0]!.body;
    expect(Object.keys(w).sort()).toEqual(['address', 'chain', 'issuedAtMs', 'sentToPage', 'sessionPublicKey', 'shownInWindow', 'signature']);
    expect(w).toMatchObject({ chain: 'evm', address: OTHER.evm, sentToPage: false, shownInWindow: false });
    expect(verifyWalletWithdraw(t.ctx(w.issuedAtMs), { chain: 'evm', address: OTHER.evm, sentToPage: false, shownInWindow: false }, sig(w))).toBe(true);
    expect(t.calls.some((c) => c.route === 'discarded' || c.route === 'confirm')).toBe(false);
    expect(t.page.stopped).toBe(true);
    expect(stored).toEqual(new Set([EarlyPage.keyOf(t.path, 1, 'evm')]));
    // The mark key names neither the path nor an address.
    expect([...stored][0]).not.toContain(SCOPE);
    expect(await page.marked(t.path, 1, 'evm')).toBe(true);
    expect(await page.marked(t.path, 1, 'near')).toBe(false);
    // A raised generation (new records after the withdrawal) is not marked (L4).
    expect(await page.marked(t.path, 2, 'evm')).toBe(false);
    // The next sign-in on this page starts nothing.
    expect(startEarlySignin({} as EarlyStartInput, { api: {} as EarlyApi, page, defer: () => undefined })).toBeNull();
  });

  it('a mismatch after confirmed addresses reached the page: `refuse`; the withdrawal and the discard report, awaited through `reported`', async () => {
    const t = await released({}, { page: ['stellar', 'evm', 'near'], window: true });
    const key = { ...ADDR, near: OTHER.near };
    const out = t.e.settle({ path: t.path, pathMoved: false, addresses: derived(key) });
    expect(out).toMatchObject({ kind: 'mismatch', chains: ['near'], refuse: true });
    if (out.kind !== 'mismatch') return;
    await out.reported;
    const w = t.calls.find((c) => c.route === 'withdraw')!.body;
    expect(w).toMatchObject({ chain: 'near', address: OTHER.near, sentToPage: true, shownInWindow: true });
    const d = t.calls.find((c) => c.route === 'discarded')!.body;
    expect(Object.keys(d).sort()).toEqual(['chains', 'issuedAtMs', 'reason', 'sessionPublicKey', 'signature']);
    expect(d).toMatchObject({ chains: ['stellar', 'evm', 'near'], reason: 'mismatch' });
    expect(verifyEarlyAddressesDiscarded(t.ctx(d.issuedAtMs), { chains: ['stellar', 'evm', 'near'], reason: 'mismatch' }, sig(d))).toBe(true);
  });

  it('`reported` ends at EARLY_REPORT_WAIT_MS when the API doesn’t answer', async () => {
    const fired: number[] = [];
    let fire!: () => void;
    const timers: Timers = {
      setTimeout: (fn, ms) => {
        if (ms === EARLY_REPORT_WAIT_MS) {
          fired.push(ms);
          fire = fn;
        }
        return 1;
      },
      clearTimeout: () => undefined,
    };
    const never = () => new Promise<Record<string, unknown>>(() => undefined);
    const t = await released({ timers, api: { earlyWithdraw: never, earlyDiscarded: never } }, { page: ['evm'] });
    const out = t.e.settle({ path: t.path, pathMoved: false, addresses: derived({ ...ADDR, evm: OTHER.evm }) });
    expect(out.kind === 'mismatch' && out.refuse).toBe(true);
    expect(fired).toEqual([EARLY_REPORT_WAIT_MS]);
    // Every report hangs: only the timer can end `reported`.
    let done = false;
    if (out.kind === 'mismatch') void out.reported.then(() => (done = true));
    await Promise.resolve();
    expect(done).toBe(false);
    fire();
    if (out.kind === 'mismatch') await out.reported;
    expect(done).toBe(true);
  });

  it('only `confirmed`, displayable chains count as sent; `on_chain` ones named by the caller are ignored', async () => {
    const t = await released({ state: 'on_chain' }, { page: ['evm'] });
    const out = t.e.settle({ path: t.path, pathMoved: false, addresses: derived({ ...ADDR, evm: OTHER.evm }) });
    expect(out).toMatchObject({ kind: 'mismatch', refuse: false });
  });

  it('the path moved (or ended elsewhere): nothing compared, no withdrawal; a `path_moved` report only if a page had addresses', async () => {
    for (const [o, send, reports] of [
      [{ path: pathOf(ROOT), pathMoved: false }, [], []],
      [{ path: pathOf(ME), pathMoved: true }, [], []],
      [{ path: pathOf(ME), pathMoved: true }, ['evm'], ['discarded']],
    ] as const) {
      const t = await released({}, { page: send });
      const out = t.e.settle({ ...o, addresses: derived({ ...ADDR, evm: OTHER.evm }) });
      expect(out.kind).toBe('void');
      await soon(() => t.calls.length > reports.length);
      await t.idle();
      expect(t.calls.filter((c) => c.route !== 'lookup').map((c) => c.route)).toEqual(reports);
      if (reports.length) expect(t.calls.at(-1)!.body).toMatchObject({ reason: 'path_moved', chains: ['evm'] });
      expect(t.page.stopped).toBe(false);
    }
  });

  it('a mark hook that throws changes nothing (L3)', async () => {
    const v = watcher({ page: ['evm'] });
    const t = await world({ observer: v.observer, markThrows: true });
    await t.e.check;
    t.e.atChain({ path: t.path, linked: false, sameIdentity: true });
    await t.idle();
    expect(v.results).toHaveLength(1);
    const out = t.e.settle({ path: t.path, pathMoved: false, addresses: derived(ADDR) });
    expect(out).toMatchObject({ kind: 'confirmed', pageEnd: 'confirmed' });
    t.e.done();
    expect(v.outcomes).toEqual([out]);
    expect(t.marks).toEqual([EARLY_MARKS.start, EARLY_MARKS.lookedUp, EARLY_MARKS.checked, EARLY_MARKS.released, EARLY_MARKS.settled]);
  });

  it('a derived address not in canonical form differs for its chain but is never withdrawn (L2)', async () => {
    const t = await released();
    const out = t.e.settle({ path: t.path, pathMoved: false, addresses: derived({ ...ADDR, evm: ADDR.evm.toLowerCase() }) });
    expect(out).toMatchObject({ kind: 'mismatch', chains: ['evm'], refuse: false });
    await t.idle();
    expect(t.calls.map((c) => c.route)).toEqual(['lookup']);
  });

  it('per chain: a non-canonical address on one chain doesn’t hide a real mismatch on another (L2)', async () => {
    const t = await released({}, { page: ['stellar', 'evm', 'near'] });
    const out = t.e.settle({ path: t.path, pathMoved: false, addresses: derived({ ...ADDR, evm: ADDR.evm.toLowerCase(), near: OTHER.near }) });
    expect(out).toMatchObject({ kind: 'mismatch', chains: ['evm', 'near'], refuse: true, pageEnd: 'discard' });
    if (out.kind === 'mismatch') await out.reported;
    await t.idle();
    // The withdrawal for near only (the real difference), naming the key's address; none for the non-canonical evm.
    expect(t.calls.filter((c) => c.route === 'withdraw').map((c) => [c.body.chain, c.body.address])).toEqual([['near', OTHER.near]]);
    expect(t.calls.filter((c) => c.route === 'discarded').map((c) => c.body.reason)).toEqual(['mismatch']);
  });

  it('M2: a mismatch only on a chain the page was never sent doesn’t refuse; the withdrawal for it; the sent chains end `confirmed` at done', async () => {
    // stellar and evm confirmed and sent; near only on_chain (never sendable) and wrong.
    const w = new World();
    w.record(pathOf(ME), { ...ADDR, near: OTHER.near });
    const answer = lookupAnswer(pathOf(ME), { addresses: { ...ADDR, near: OTHER.near } });
    answer.entries[2]!.state = 'on_chain';
    const t = await released({ answer, world: w }, { page: ['stellar', 'evm', 'near'], window: true });
    const r = t.v.results[0]!;
    expect(sendableAddresses(r).map((a) => a.chain)).toEqual(['stellar', 'evm']);
    const out = t.e.settle({ path: t.path, pathMoved: false, addresses: derived(ADDR) });
    expect(out).toMatchObject({ kind: 'mismatch', chains: ['near'], refuse: false, pageEnd: 'confirmed' });
    expect(t.v.outcomes).toEqual([]);
    t.e.done();
    expect(t.v.outcomes).toEqual([out]);
    await t.idle();
    expect(t.calls.filter((c) => c.route === 'withdraw').map((c) => c.body)).toMatchObject([{ chain: 'near', address: ADDR.near, sentToPage: false, shownInWindow: true }]);
    expect(t.calls.some((c) => c.route === 'discarded' || c.route === 'confirm')).toBe(false);
    expect(t.page.stopped).toBe(true);
  });

  // Quiet sign-in piece 3 (D1009; docs/quiet-signin-spec.md 5.4): with the copy before the key gone (D997), what stops
  // a sign-in at the key is the `sentChains` test alone.
  it('D1009: `earlyStop` stops a sign-in only for a refusing mismatch: a key that contradicts an address the page was sent', async () => {
    const sent = await released({}, { page: ['evm'], window: true });
    const refusing = sent.e.settle({ path: sent.path, pathMoved: false, addresses: derived({ ...ADDR, evm: OTHER.evm }) });
    expect(refusing).toMatchObject({ kind: 'mismatch', refuse: true, pageEnd: 'discard' });
    expect(refusing).not.toHaveProperty('copyOffered');
    const stop = earlyStop(refusing);
    expect(Object.keys(stop ?? {})).toEqual(['reported']);
    await stop!.reported;
    // The window showed the lines and the page was never sent this chain: no stop, and the withdrawal still fires.
    const shown = await released({}, { window: true });
    const quiet = shown.e.settle({ path: shown.path, pathMoved: false, addresses: derived({ ...ADDR, evm: OTHER.evm }) });
    expect(quiet).toMatchObject({ kind: 'mismatch', refuse: false, pageEnd: null });
    expect(earlyStop(quiet)).toBeNull();
    await soon(() => shown.calls.some((c) => c.route === 'withdraw'));
    expect(shown.calls.filter((c) => c.route === 'withdraw').map((c) => c.body)).toMatchObject([{ chain: 'evm', sentToPage: false, shownInWindow: true }]);
    expect(shown.calls.some((c) => c.route === 'discarded')).toBe(false);
    // Nothing else stops one: a confirmation, a moved path (sent or not), nothing at all.
    const ok = await released({}, { page: ['evm'] });
    expect(earlyStop(ok.e.settle({ path: ok.path, pathMoved: false, addresses: derived(ADDR) }))).toBeNull();
    for (const page of [['evm'], []] as const) {
      const moved = await released({}, { page: [...page], window: true });
      const out = moved.e.settle({ path: moved.path, pathMoved: true, addresses: derived(ADDR) });
      expect(out).toEqual({ kind: 'void', attempt: moved.e.attempt, pageEnd: page.length > 0 ? 'discard' : null });
      expect(earlyStop(out)).toBeNull();
      await moved.idle();
      // A moved path is reported only when the page had addresses; never under a `copy_` reason.
      expect(moved.calls.filter((c) => c.route === 'discarded').map((c) => c.body.reason)).toEqual(page.length > 0 ? ['path_moved'] : []);
    }
    expect(earlyStop(null)).toBeNull();
  });

  it('D1009: the early part has no saved copy and no copy control left: its observer hears a result and an outcome, nothing else', async () => {
    const heard: string[] = [];
    const observer = new Proxy({} as EarlyObserver, { get: (_t, name) => (typeof name === 'string' ? (...args: unknown[]) => void heard.push(`${name}:${args.length}`) : undefined) });
    const t = await world({ observer });
    await t.e.check;
    t.e.atChain({ path: t.path, linked: false, sameIdentity: true });
    await t.idle();
    t.e.settle({ path: t.path, pathMoved: false, addresses: derived(ADDR) });
    t.e.done();
    expect(heard).toEqual(['onResult:2', 'onOutcome:1']);
    expect(Object.values(EARLY_MARKS).sort()).toEqual(['hana-early:checked', 'hana-early:looked-up', 'hana-early:released', 'hana-early:settled', 'hana-early:start']);
  });

  it('a moved path after addresses were sent: `void` (discard) told at once, not held for `done` (N1)', async () => {
    const t = await released({}, { page: ['evm'] });
    const out = t.e.settle({ path: t.path, pathMoved: true, addresses: derived(ADDR) });
    expect(out).toMatchObject({ kind: 'void', pageEnd: 'discard' });
    expect(t.v.outcomes).toEqual([out]);
    t.e.done();
    t.e.fail({ code: 'api_unavailable' });
    expect(t.v.outcomes).toHaveLength(1);
    await t.idle();
    expect(t.calls.filter((c) => c.route === 'discarded').map((c) => c.body.reason)).toEqual(['path_moved']);
  });

  it('a failure after the key (the vault’s last steps): `void` instead of the held `confirmed`; the report with the reason', async () => {
    const t = await released({}, { page: ['evm'] });
    expect(t.e.settle({ path: t.path, pathMoved: false, addresses: derived(ADDR) }).kind).toBe('confirmed');
    t.e.fail({ code: 'api_unavailable' });
    t.e.done();
    expect(t.v.outcomes).toMatchObject([{ kind: 'void', pageEnd: 'discard' }]);
    await t.idle();
    expect(t.calls.filter((c) => c.route === 'discarded').map((c) => c.body.reason)).toEqual(['other']);
  });

  it('the sign-in failing after addresses reached the page: the page told (void); a discard report with the reason, none for the user’s own cancel or with nothing sent', async () => {
    for (const [err, reason] of [
      [{ code: 'pairing_failed' }, 'pairing_failed'],
      [{ code: 'api_unavailable', data: { reason: 'identity_unchecked' } }, 'identity_unchecked'],
      [{ code: 'login_timeout' }, 'timeout'],
      [new Error('x'), 'other'],
      // The user's own action (a cancel, the window closed, a newer sign-in, a logout): no staff alert (the spec).
      [{ code: 'login_cancelled' }, null],
      [{ code: 'login_cancelled', data: { reason: 'popup_closed' } }, null],
      [{ code: 'popup_blocked' }, null],
    ] as const) {
      expect(discardReasonOf(err)).toBe(reason);
      const t = await released({}, { page: ['evm'] });
      t.e.fail(err);
      expect(t.v.outcomes.map((o) => o.kind)).toEqual(['void']);
      if (reason) await soon(() => t.calls.some((c) => c.route === 'discarded'));
      await t.idle();
      const d = t.calls.filter((c) => c.route === 'discarded');
      expect(d.map((c) => c.body.reason)).toEqual(reason ? [reason] : []);
      if (reason) expect(verifyEarlyAddressesDiscarded(t.ctx(d[0]!.body.issuedAtMs), { chains: ['evm'], reason }, sig(d[0]!.body))).toBe(true);
    }
    const quiet = await released();
    quiet.e.fail({ code: 'pairing_failed' });
    await quiet.idle();
    expect(quiet.calls.map((c) => c.route)).toEqual(['lookup']);
  });

  it('settle and fail act once; sentToPage after the key arrived is ignored', async () => {
    let control!: EarlySentControl;
    const t = await world({ observer: { onResult: (_r, c) => (control = c) } });
    await t.e.check;
    t.e.atChain({ path: t.path, linked: false, sameIdentity: true });
    await t.idle();
    t.e.settle({ path: t.path, pathMoved: false, addresses: derived(ADDR) });
    control.sentToPage(['evm']);
    t.e.fail({ code: 'pairing_failed' });
    expect(t.e.settle({ path: t.path, pathMoved: false, addresses: derived({ ...ADDR, evm: OTHER.evm }) }).kind).toBe('void');
    await t.idle();
    expect(t.calls.map((c) => c.route)).toEqual(['lookup']);
  });

  it('every request failing (refusals, network) is swallowed', async () => {
    const boom = async () => {
      throw new Error('503');
    };
    const t = await released({ state: 'on_chain', api: { earlyConfirm: boom, earlyWithdraw: boom, earlyDiscarded: boom } }, { page: [] });
    expect(t.e.settle({ path: t.path, pathMoved: false, addresses: derived(ADDR) }).kind).toBe('confirmed');
    const t2 = await released({ api: { earlyWithdraw: boom, earlyDiscarded: boom } }, { page: ['evm'] });
    const out = t2.e.settle({ path: t2.path, pathMoved: false, addresses: derived({ ...ADDR, evm: OTHER.evm }) });
    if (out.kind === 'mismatch') await expect(out.reported).resolves.toBeUndefined();
    await t2.idle();
  });

  it('an observer that throws changes nothing', async () => {
    const t = await world({
      state: 'on_chain',
      observer: {
        onResult: () => {
          throw new Error('display');
        },
        onOutcome: () => {
          throw new Error('display');
        },
      },
    });
    await t.e.check;
    t.e.atChain({ path: t.path, linked: false, sameIdentity: true });
    await t.idle();
    expect(t.e.settle({ path: t.path, pathMoved: false, addresses: derived(ADDR) }).kind).toBe('confirmed');
    await soon(() => t.calls.length === 2);
    expect(t.calls.map((c) => c.route)).toEqual(['lookup', 'confirm']);
  });
});

describe('the "unverified record" report (the alerts piece)', { retry: 0 }, () => {
  it('a served record both providers contradict: one report in the background, chains only (no address, salt, path or token), signed by the session key', async () => {
    const t = await world({ answer: lookupAnswer(pathOf(ME), { addresses: { ...ADDR, evm: OTHER.evm } }) });
    const r = await t.e.check;
    expect(r.kind === 'found' && r.chains.map((c) => c.chain)).toEqual(['stellar', 'near']);
    await t.idle();
    const sent = t.calls.filter((c) => c.route === 'unverified');
    expect(sent).toHaveLength(1);
    const body = sent[0]!.body;
    expect(Object.keys(body).sort()).toEqual(['chains', 'issuedAtMs', 'sessionPublicKey', 'signature']);
    expect(body).toMatchObject({ chains: ['evm'], issuedAtMs: NOW, sessionPublicKey: Array.from(t.publicKey) });
    expect(verifyWalletUnverified(t.ctx(body.issuedAtMs), ['evm'], sig(body))).toBe(true);
    expect(verifyWalletUnverified(t.ctx(body.issuedAtMs), ['stellar', 'evm'], sig(body))).toBe(false);
    const text = JSON.stringify(body);
    for (const secret of [OTHER.evm, ADDR.evm, t.path, TOKEN, ME.sub]) expect(text).not.toContain(secret);
    // The sign-in goes on as before: the key's comparison and the confirm are unchanged.
    t.e.atChain({ path: t.path, linked: false, sameIdentity: true });
    await t.idle();
    expect(t.e.settle({ path: t.path, pathMoved: false, addresses: derived(ADDR) }).kind).toBe('confirmed');
    await t.idle();
    expect(t.calls.filter((c) => c.route === 'unverified')).toHaveLength(1);
  });

  it('nothing when every record passes; a refused report is swallowed', async () => {
    const ok = await world();
    await ok.e.check;
    await ok.idle();
    expect(ok.calls.filter((c) => c.route === 'unverified')).toEqual([]);
    const answer = lookupAnswer(pathOf(ME), { addresses: { ...ADDR, evm: OTHER.evm } });
    const failing = await world({ answer, api: { earlyUnverified: async () => Promise.reject(new Error('503')) } });
    expect((await failing.e.check).kind).toBe('found');
    await failing.idle();
  });
});

describe('what may be shown', { retry: 0 }, () => {
  async function shown(o: Parameters<typeof world>[0]) {
    const v = watcher();
    const t = await world({ ...o, observer: v.observer });
    await t.e.check;
    t.e.atChain({ path: t.path, linked: false, sameIdentity: true });
    await t.idle();
    return v.results[0]!;
  }

  it('a chain this browser marked is not displayable; the others are', async () => {
    const page = new EarlyPage();
    page.mark(pathOf(ME), 1, 'evm');
    const r = await shown({ page });
    expect(r.kind === 'found' && r.addresses.map((a) => [a.chain, a.displayable])).toEqual([
      ['stellar', true],
      ['evm', false],
      ['near', true],
    ]);
    expect(sendableAddresses(r).map((a) => a.chain)).toEqual(['stellar', 'near']);
  });

  it('a mark store that fails or doesn’t answer counts as marked', async () => {
    const failing = new EarlyPage({ has: async () => Promise.reject(new Error('blocked')), add: async () => undefined });
    expect(await failing.marked(pathOf(ME), 1, 'evm')).toBe(true);
    let fire!: () => void;
    const timers: Timers = { setTimeout: (fn) => ((fire = fn), 1), clearTimeout: () => undefined };
    const stuck = new EarlyPage({ has: () => new Promise(() => undefined), add: async () => undefined }, timers);
    const p = stuck.marked(pathOf(ME), 1, 'evm');
    fire();
    expect(await p).toBe(true);
  });

  it('decision 16: a member whose pin doesn’t name the root, with the rule on, gets nothing displayable; with the rule off, or the pin naming it, all', async () => {
    for (const [rule, pin, ok] of [
      [true, null, false],
      [true, keyOf(ME), false],
      [true, keyOf(ROOT), true],
      [false, null, true],
    ] as const) {
      const r = await shown({ member: true, memberPinRule: rule, pin });
      expect(r.kind === 'found' && r.addresses.every((a) => a.displayable === ok)).toBe(true);
    }
  });
});

describe('the env switch alone: window lines only (D988 point 1)', { retry: 0 }, () => {
  it('a result with `page: false`: nothing sendable, the window’s lines still there; a page send is ignored, the window counted', async () => {
    const v = watcher({ page: ['stellar', 'evm', 'near'], window: true });
    const t = await world({ pageAllowed: false, observer: v.observer });
    await t.e.check;
    t.e.atChain({ path: t.path, linked: false, sameIdentity: true });
    await t.idle();
    const r = v.results[0]!;
    expect(r.page).toBe(false);
    expect(sendableAddresses(r)).toEqual([]);
    expect(windowAddresses(r).map((a) => a.chain)).toEqual([...FINGERPRINT_CHAINS]);
    // A mismatch: nothing counts as sent to the page, so no refusal and no discard report; the window was shown.
    const out = t.e.settle({ path: t.path, pathMoved: false, addresses: derived({ ...ADDR, evm: OTHER.evm }) });
    expect(out).toMatchObject({ kind: 'mismatch', refuse: false });
    await soon(() => t.calls.some((c) => c.route === 'withdraw'));
    await t.idle();
    expect(t.calls.find((c) => c.route === 'withdraw')!.body).toMatchObject({ sentToPage: false, shownInWindow: true });
    expect(t.calls.some((c) => c.route === 'discarded')).toBe(false);
  });

  it('`on_chain` records: no window lines either (D988 call 3)', async () => {
    const v = watcher({ window: true });
    const t = await world({ state: 'on_chain', observer: v.observer });
    await t.e.check;
    t.e.atChain({ path: t.path, linked: false, sameIdentity: true });
    await t.idle();
    expect(windowAddresses(v.results[0]!)).toEqual([]);
    const out = t.e.settle({ path: t.path, pathMoved: false, addresses: derived({ ...ADDR, evm: OTHER.evm }) });
    expect(out.kind).toBe('mismatch');
    await soon(() => t.calls.some((c) => c.route === 'withdraw'));
    expect(t.calls.find((c) => c.route === 'withdraw')!.body).toMatchObject({ shownInWindow: false });
  });
});

describe('every exit ends the early part exactly once', { retry: 0 }, () => {
  async function sentAll(o: Parameters<typeof world>[0] = {}) {
    const v = watcher({ page: ['stellar', 'evm', 'near'], window: true });
    const t = await world({ ...o, observer: v.observer });
    await t.e.check;
    t.e.atChain({ path: t.path, linked: false, sameIdentity: true });
    await t.idle();
    return { ...t, v };
  }

  it('the page going away: the discard report starts at once (no timer), reason `page_closed`; nothing after it', async () => {
    const t = await sentAll();
    t.e.unload();
    expect(t.v.outcomes.map((o) => o.kind)).toEqual(['void']);
    await soon(() => t.calls.some((c) => c.route === 'discarded'));
    const d = t.calls.find((c) => c.route === 'discarded')!.body;
    expect(d).toMatchObject({ reason: 'page_closed', chains: ['stellar', 'evm', 'near'] });
    expect(verifyEarlyAddressesDiscarded(t.ctx(d.issuedAtMs), { chains: ['stellar', 'evm', 'near'], reason: 'page_closed' }, sig(d))).toBe(true);
    t.e.fail({ code: 'login_cancelled' });
    t.e.unload();
    expect(t.e.settle({ path: t.path, pathMoved: false, addresses: derived({ ...ADDR, evm: OTHER.evm }) }).kind).toBe('void');
    await t.idle();
    expect(t.v.outcomes).toHaveLength(1);
    expect(t.calls.map((c) => c.route)).toEqual(['lookup', 'discarded']);
  });

  it('unload does not wait for a timer: with timers that never run, unload still reports; fail would not', async () => {
    for (const [how, reports] of [
      ['unload', 1],
      ['fail', 0],
    ] as const) {
      const v = watcher({ page: ['evm'] });
      const t = await world({ observer: v.observer, deferNever: true });
      await t.e.check;
      t.e.atChain({ path: t.path, linked: false, sameIdentity: true });
      await t.idle();
      if (how === 'unload') t.e.unload();
      else t.e.fail({ code: 'login_timeout' });
      // `fail` hands its report to the timer (kept here, never run); `unload` sends it itself.
      expect(t.deferred).toHaveLength(how === 'fail' ? 1 : 0);
      if (how === 'unload') await t.idle();
      expect(t.calls.filter((c) => c.route === 'discarded')).toHaveLength(reports);
    }
  });

  it('a failure first, then the key or another failure: one outcome, one report', async () => {
    const t = await sentAll();
    t.e.fail({ code: 'login_timeout' });
    t.e.fail({ code: 'pairing_failed' });
    t.e.unload();
    t.e.settle({ path: t.path, pathMoved: false, addresses: derived(ADDR) });
    await soon(() => t.calls.some((c) => c.route === 'discarded'));
    await t.idle();
    expect(t.v.outcomes.map((o) => o.kind)).toEqual(['void']);
    expect(t.calls.filter((c) => c.route === 'discarded').map((c) => c.body.reason)).toEqual(['timeout']);
  });

  it('only the window shown (nothing sent to the page): a failure tells 4b (void) but reports nothing to the API', async () => {
    const v = watcher({ window: true });
    const t = await world({ pageAllowed: false, observer: v.observer });
    await t.e.check;
    t.e.atChain({ path: t.path, linked: false, sameIdentity: true });
    await t.idle();
    t.e.unload();
    await t.idle();
    expect(v.outcomes.map((o) => o.kind)).toEqual(['void']);
    expect(t.calls.map((c) => c.route)).toEqual(['lookup']);
  });

  it('ended before anything was let through: no outcome, no report', async () => {
    const v = watcher();
    const t = await world({ observer: v.observer });
    t.e.fail({ code: 'login_cancelled' });
    await t.e.check;
    t.e.atChain({ path: t.path, linked: false, sameIdentity: true });
    await t.idle();
    expect([v.results, v.outcomes]).toEqual([[], []]);
  });
});

describe('the record write’s plan (piece 4c, `writePlan`)', { retry: 0 }, () => {
  async function chained(o: Parameters<typeof world>[0] = {}, at: { linked?: boolean; sameIdentity?: boolean } = {}) {
    const t = await world(o);
    await t.e.check;
    t.e.atChain({ path: t.path, linked: at.linked ?? false, sameIdentity: at.sameIdentity ?? true });
    await t.idle();
    return t;
  }

  it('nothing before the key; after an equal comparison: the path, and the chains found on chain with the key’s address skipped', async () => {
    const t = await chained();
    expect(t.e.writePlan()).toBeNull();
    t.e.settle({ path: t.path, pathMoved: false, addresses: derived(ADDR) });
    expect(t.e.writePlan()).toEqual({ path: t.path, skip: ['stellar', 'evm', 'near'] });
    // Nothing in it is an address.
    expect(JSON.stringify(t.e.writePlan())).not.toContain(ADDR.evm);
  });

  it('a first-ever sign-in (`new`) or a check that found nothing: every chain may be written', async () => {
    for (const o of [{ fresh: true }, { answer: lookupAnswer(pathOf(ME), { addresses: {} }) }] as const) {
      const t = await chained(o);
      t.e.settle({ path: t.path, pathMoved: false, addresses: derived(ADDR) });
      expect(t.e.writePlan()).toEqual({ path: t.path, skip: [] });
    }
  });

  it('none: a link attached or another identity at `chain`, a moved path, another path, a mismatch, a failure after the key', async () => {
    const linked = await chained({}, { linked: true });
    linked.e.settle({ path: linked.path, pathMoved: false, addresses: derived(ADDR) });
    expect(linked.e.writePlan()).toBeNull();
    const other = await chained({}, { sameIdentity: false });
    other.e.settle({ path: other.path, pathMoved: false, addresses: derived(ADDR) });
    expect(other.e.writePlan()).toBeNull();
    const moved = await chained();
    moved.e.settle({ path: moved.path, pathMoved: true, addresses: derived(ADDR) });
    expect(moved.e.writePlan()).toBeNull();
    const elsewhere = await chained();
    elsewhere.e.settle({ path: pathOf(ROOT), pathMoved: false, addresses: derived(ADDR) });
    expect(elsewhere.e.writePlan()).toBeNull();
    const mismatch = await chained();
    mismatch.e.settle({ path: mismatch.path, pathMoved: false, addresses: derived({ ...ADDR, evm: OTHER.evm }) });
    expect(mismatch.e.writePlan()).toBeNull();
    const failed = await chained();
    failed.e.settle({ path: failed.path, pathMoved: false, addresses: derived(ADDR) });
    failed.e.fail({ code: 'api_unavailable' });
    expect(failed.e.writePlan()).toBeNull();
  });

  it('no second provider in the env (`views` null): no plan, whatever else held', async () => {
    const t = await chained({ noViews: true, fresh: true });
    t.e.settle({ path: t.path, pathMoved: false, addresses: derived(ADDR) });
    expect(t.e.writePlan()).toBeNull();
  });

  it('a member signing in with no link attached at this sign-in: the plan is the root’s path (the session’s own)', async () => {
    const t = await chained({ member: true, fresh: true });
    expect(t.path).toBe(pathOf(ROOT));
    t.e.settle({ path: t.path, pathMoved: false, addresses: derived(ADDR) });
    expect(t.e.writePlan()).toEqual({ path: pathOf(ROOT), skip: [] });
  });

  it('the writing sign-in confirms only records it found on chain before it (never one it writes)', async () => {
    const t = await chained({ answer: lookupAnswer(pathOf(ME), { state: 'on_chain', addresses: { stellar: ADDR.stellar } }) });
    t.e.settle({ path: t.path, pathMoved: false, addresses: derived(ADDR) });
    expect(t.e.writePlan()).toEqual({ path: t.path, skip: ['stellar'] });
    t.e.done();
    await t.idle();
    // The confirm names only the record found on chain before this sign-in (another session wrote it); evm and near,
    // which this sign-in may write, are never in it.
    const confirms = t.calls.filter((c) => c.route === 'confirm');
    expect(confirms.map((c) => Object.keys(c.body.addresses as object))).toEqual([['stellar']]);
  });
});

describe('step 0: the confirm, decoupled from the display (2026-12-09)', { retry: 0 }, () => {
  /** A lookup the test answers by hand; `signal` is the one the request was given. */
  function heldLookup() {
    const h: { answer: ((v: Record<string, unknown>) => void) | null; signal: AbortSignal | null; fn: EarlyApi['earlyLookup'] } = {
      answer: null,
      signal: null,
      fn: (_body, signal) =>
        new Promise<Record<string, unknown>>((r) => {
          h.answer = r;
          h.signal = signal ?? null;
        }),
    };
    return h;
  }
  /** Real timers, except the confirm's wait between tries, which runs at once (its length recorded). */
  function quickRetries() {
    const waits: number[] = [];
    const timers: Timers = {
      setTimeout: (fn, ms) => {
        if (ms === EARLY_CONFIRM_RETRY_MS) {
          waits.push(ms);
          return setTimeout(fn, 0);
        }
        return setTimeout(fn, ms);
      },
      clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    };
    return { timers, waits };
  }
  const confirms = (t: { calls: Call[] }) => t.calls.filter((c) => c.route === 'confirm');

  it('the lookup answers after the key (nothing was shown): the confirm is sent then, for every `on_chain` record equal to the key’s address, signed', async () => {
    const l = heldLookup();
    const v = watcher();
    const t = await world({ observer: v.observer, state: 'on_chain', api: { earlyLookup: l.fn } });
    t.e.atChain({ path: t.path, linked: false, sameIdentity: true });
    await soon(() => l.answer !== null);
    expect(t.e.settle({ path: t.path, pathMoved: false, addresses: derived(ADDR) }).kind).toBe('void');
    t.e.done();
    // (No idle barrier here: the held lookup is part of the tracked work.)
    await new Promise((r) => setTimeout(r, 50));
    expect(confirms(t)).toEqual([]);
    // Answered long after the old 1 s limit would have aborted it: the request was never aborted.
    expect(l.signal!.aborted).toBe(false);
    l.answer!(wireOf(lookupAnswer(t.path, { state: 'on_chain' })));
    await soon(() => confirms(t).length === 1);
    await t.idle();
    const c = confirms(t)[0]!.body;
    expect(c.addresses).toEqual({ stellar: ADDR.stellar, evm: ADDR.evm, near: ADDR.near });
    expect(verifyWalletConfirm(t.ctx(c.issuedAtMs), FINGERPRINT_CHAINS.map((chain) => ({ chain, address: ADDR[chain] })), sig(c))).toBe(true);
    // Nothing was ever handed to the display.
    expect([v.results, v.outcomes]).toEqual([[], []]);
    expect(confirms(t)).toHaveLength(1);
  });

  it('a provider down (the check has no result): the lookup is not aborted with the check, and the confirm is still sent', async () => {
    const l = heldLookup();
    const t = await world({ state: 'on_chain', api: { earlyLookup: l.fn } });
    t.p.down = true;
    t.s.down = true;
    await soon(() => l.answer !== null);
    expect((await t.e.check).kind).toBe('none');
    expect(l.signal!.aborted).toBe(false);
    l.answer!(wireOf(lookupAnswer(t.path, { state: 'on_chain' })));
    t.e.atChain({ path: t.path, linked: false, sameIdentity: true });
    t.e.settle({ path: t.path, pathMoved: false, addresses: derived(ADDR) });
    await soon(() => confirms(t).length === 1);
    expect(Object.keys(confirms(t)[0]!.body.addresses as object)).toEqual([...FINGERPRINT_CHAINS]);
  });

  it('a provider that hangs (the check still running at the key): the confirm comes from the lookup alone', async () => {
    const t = await world({ state: 'on_chain' });
    t.s.hang = true;
    t.e.atChain({ path: t.path, linked: false, sameIdentity: true });
    await soon(() => t.calls.some((c) => c.route === 'lookup'));
    await new Promise((r) => setTimeout(r, 10));
    expect(t.e.settle({ path: t.path, pathMoved: false, addresses: derived(ADDR) }).kind).toBe('void');
    await soon(() => confirms(t).length === 1);
    expect(confirms(t)).toHaveLength(1);
  });

  it('only `on_chain` records are named; all already `confirmed`: none sent', async () => {
    const answer = lookupAnswer(pathOf(ME), { state: 'confirmed' });
    answer.entries[1]!.state = 'on_chain';
    const t = await world({ answer });
    t.e.atChain({ path: t.path, linked: false, sameIdentity: true });
    await t.idle();
    t.e.settle({ path: t.path, pathMoved: false, addresses: derived(ADDR) });
    await soon(() => confirms(t).length === 1);
    expect(confirms(t).map((c) => Object.keys(c.body.addresses as object))).toEqual([['evm']]);
  });

  it('never sent: a link, another identity, no `chain` step, a moved path, another path, a lookup naming another path or unknown, an address that differs (any served one), a stopped page, a failure first', async () => {
    type Case = { name: string; o?: Parameters<typeof world>[0]; at?: { linked?: boolean; sameIdentity?: boolean; path?: string } | null; key?: Partial<{ path: string; pathMoved: boolean; addresses: { stellar: string; evm: string; near: string } }>; before?: (t: Awaited<ReturnType<typeof world>>) => void };
    const cases: Case[] = [
      { name: 'link', at: { linked: true } },
      { name: 'another identity', at: { sameIdentity: false } },
      { name: 'no chain step', at: null },
      { name: 'path moved', key: { pathMoved: true } },
      { name: 'ended on another path', key: { path: pathOf(ROOT) } },
      { name: 'lookup names another path', o: { answer: lookupAnswer(pathOf(ROOT), { state: 'on_chain' }) } },
      { name: 'lookup unknown', o: { answer: { known: false } } },
      { name: 'one address differs', key: { addresses: { ...ADDR, near: OTHER.near } } },
      { name: 'a served confirmed record differs', o: { answer: (() => { const a = lookupAnswer(pathOf(ME), { state: 'on_chain', addresses: { ...ADDR, near: OTHER.near } }); a.entries[2]!.state = 'confirmed'; return a; })() } },
      { name: 'non-canonical key address', key: { addresses: { ...ADDR, evm: ADDR.evm.toLowerCase() } } },
      { name: 'page stopped', before: (t) => (t.page.stopped = true) },
      { name: 'failed first', before: (t) => t.e.fail({ code: 'api_unavailable' }) },
    ];
    for (const c of cases) {
      const t = await world({ state: 'on_chain', ...c.o });
      await t.e.check;
      if (c.at !== null) t.e.atChain({ path: c.at?.path ?? t.path, linked: c.at?.linked ?? false, sameIdentity: c.at?.sameIdentity ?? true });
      await t.idle();
      c.before?.(t);
      t.e.settle({ path: t.path, pathMoved: false, addresses: derived(ADDR), ...c.key } as never);
      t.e.done();
      await t.idle();
      expect(confirms(t).length, c.name).toBe(0);
    }
  });

  it('never sent after a mismatch on this page found when the late check ends (the page’s “stopped” flag)', async () => {
    // A late check that disagrees stops the page; a lookup answer that equals the key on the other chains changes nothing.
    const w = new World();
    w.record(pathOf(ME), { ...ADDR, evm: OTHER.evm });
    const l = heldLookup();
    const t = await world({ world: w, api: { earlyLookup: l.fn } });
    t.e.atChain({ path: t.path, linked: false, sameIdentity: true });
    await soon(() => l.answer !== null);
    t.e.settle({ path: t.path, pathMoved: false, addresses: derived(ADDR) });
    l.answer!(wireOf(lookupAnswer(t.path, { state: 'on_chain', addresses: { ...ADDR, evm: OTHER.evm } })));
    await t.e.check;
    await t.idle();
    expect(t.page.stopped).toBe(true);
    expect(confirms(t)).toEqual([]);
  });

  it('the writer’s own chains: told before a late lookup answer, they are never confirmed; told before the try, they are dropped from it', async () => {
    const l = heldLookup();
    const t = await world({ state: 'on_chain', api: { earlyLookup: l.fn } });
    t.e.atChain({ path: t.path, linked: false, sameIdentity: true });
    await soon(() => l.answer !== null);
    t.e.settle({ path: t.path, pathMoved: false, addresses: derived(ADDR) });
    t.e.done();
    t.e.writingChains(['evm', 'near']);
    l.answer!(wireOf(lookupAnswer(t.path, { state: 'on_chain' })));
    await soon(() => confirms(t).length === 1);
    await t.idle();
    expect(confirms(t).map((c) => Object.keys(c.body.addresses as object))).toEqual([['stellar']]);
    // Every chain written by this sign-in: nothing at all.
    const l2 = heldLookup();
    const t2 = await world({ state: 'on_chain', api: { earlyLookup: l2.fn } });
    t2.e.atChain({ path: t2.path, linked: false, sameIdentity: true });
    await soon(() => l2.answer !== null);
    t2.e.settle({ path: t2.path, pathMoved: false, addresses: derived(ADDR) });
    t2.e.writingChains([...FINGERPRINT_CHAINS]);
    l2.answer!(wireOf(lookupAnswer(t2.path, { state: 'on_chain' })));
    await t2.e.check;
    await t2.idle();
    expect(confirms(t2)).toEqual([]);
  });

  it(`up to ${EARLY_CONFIRM_TRIES} tries on a network or server failure, ${EARLY_CONFIRM_RETRY_MS} ms apart, each freshly signed; a refusal (4xx, a 200) is final`, async () => {
    for (const [name, answers, sent] of [
      ['network twice, then ok', [new TypeError('fetch failed'), new TypeError('fetch failed'), { confirmed: ['stellar', 'evm', 'near'] }], 3],
      ['5xx every time', [new ApiError(503, 'session_not_visible', 'x', null, null), new ApiError(502, 'near_unavailable', 'x', null, null), new ApiError(503, 'fingerprints_unavailable', 'x', null, null), { confirmed: [] }], 3],
      ['429', [new ApiError(429, 'rate_limited', 'x', null, null)], 1],
      ['401', [new ApiError(401, 'invalid_signature', 'x', null, null)], 1],
      ['a refusal (200, nothing confirmed)', [{ confirmed: [] }], 1],
      ['a malformed 200', [{ nope: 1 }], 1],
    ] as const) {
      const q = quickRetries();
      let n = 0;
      const earlyConfirm: EarlyApi['earlyConfirm'] = async () => {
        const a = answers[Math.min(n, answers.length - 1)];
        n += 1;
        if (a instanceof Error) throw a;
        return a as Record<string, unknown>;
      };
      const t = await world({ state: 'on_chain', timers: q.timers, api: { earlyConfirm } });
      await t.e.check;
      t.e.atChain({ path: t.path, linked: false, sameIdentity: true });
      await t.idle();
      t.e.settle({ path: t.path, pathMoved: false, addresses: derived(ADDR) });
      await soon(() => n >= sent);
      await t.idle();
      expect(n, name).toBe(sent);
      expect(q.waits, name).toEqual(new Array(sent - 1).fill(EARLY_CONFIRM_RETRY_MS));
    }
  });

  it('a try that never answers counts as failed at EARLY_BACKGROUND_TIMEOUT_MS, and the next try goes', async () => {
    // The lookup's limit has the same length: every such timer is kept by hand, and the latest (the try's) fired.
    const kept: (() => void)[] = [];
    const timers: Timers = {
      setTimeout: (fn, ms) => {
        if (ms === EARLY_BACKGROUND_TIMEOUT_MS) {
          kept.push(fn);
          return 99;
        }
        if (ms === EARLY_CONFIRM_RETRY_MS) return setTimeout(fn, 0);
        return setTimeout(fn, ms);
      },
      clearTimeout: (h) => (h === 99 ? undefined : clearTimeout(h as ReturnType<typeof setTimeout>)),
    };
    let n = 0;
    const t = await world({
      state: 'on_chain',
      timers,
      api: {
        earlyConfirm: () => {
          n += 1;
          return n === 1 ? new Promise(() => undefined) : Promise.resolve({ confirmed: ['stellar', 'evm', 'near'] });
        },
      },
    });
    await t.e.check;
    t.e.atChain({ path: t.path, linked: false, sameIdentity: true });
    await t.idle();
    t.e.settle({ path: t.path, pathMoved: false, addresses: derived(ADDR) });
    await soon(() => n === 1);
    await new Promise((r) => setTimeout(r, 20));
    expect(n).toBe(1);
    kept.at(-1)!();
    await soon(() => n === 2);
    expect(n).toBe(2);
  });

  it('the lookup ends only with the sign-in (its failure, its signal, the page going away) or at EARLY_LOOKUP_TIMEOUT_MS; an aborted one sets no mark', async () => {
    for (const end of ['fail', 'signal', 'unload', 'timer'] as const) {
      const l = heldLookup();
      let fireTimer: (() => void) | null = null;
      const timers: Timers = {
        setTimeout: (fn, ms) => {
          if (ms === EARLY_LOOKUP_TIMEOUT_MS && fireTimer === null) {
            fireTimer = fn;
            return 77;
          }
          return setTimeout(fn, ms);
        },
        clearTimeout: (h) => (h === 77 ? undefined : clearTimeout(h as ReturnType<typeof setTimeout>)),
      };
      const t = await world({ state: 'on_chain', timers, api: { earlyLookup: l.fn } });
      await soon(() => l.answer !== null);
      expect(l.signal!.aborted).toBe(false);
      if (end === 'fail') t.e.fail({ code: 'login_cancelled' });
      else if (end === 'signal') t.ctl.abort();
      else if (end === 'unload') t.e.unload();
      else (fireTimer as unknown as () => void)();
      expect(l.signal!.aborted, end).toBe(true);
      l.answer!(wireOf(lookupAnswer(t.path, { state: 'on_chain' })));
      await t.idle();
      expect(t.marks).not.toContain(EARLY_MARKS.lookedUp);
    }
  });

  it('a failure of the sign-in between two tries: no further try', async () => {
    const q = quickRetries();
    let n = 0;
    let t!: Awaited<ReturnType<typeof world>>;
    const earlyConfirm: EarlyApi['earlyConfirm'] = async () => {
      n += 1;
      // The sign-in fails while the first try is out (before `done`): its retry is not made.
      t.e.fail({ code: 'api_unavailable' });
      throw new TypeError('fetch failed');
    };
    t = await world({ state: 'on_chain', timers: q.timers, api: { earlyConfirm } });
    await t.e.check;
    t.e.atChain({ path: t.path, linked: false, sameIdentity: true });
    await t.idle();
    t.e.settle({ path: t.path, pathMoved: false, addresses: derived(ADDR) });
    await soon(() => n >= 1);
    await t.idle();
    expect(n).toBe(1);
  });

  it('after the sign-in was done, a stray `fail` stops neither the lookup nor its confirm', async () => {
    const l = heldLookup();
    const t = await world({ state: 'on_chain', api: { earlyLookup: l.fn } });
    t.e.atChain({ path: t.path, linked: false, sameIdentity: true });
    await soon(() => l.answer !== null);
    t.e.settle({ path: t.path, pathMoved: false, addresses: derived(ADDR) });
    t.e.done();
    t.e.fail({ code: 'api_unavailable' });
    expect(l.signal!.aborted).toBe(false);
    l.answer!(wireOf(lookupAnswer(t.path, { state: 'on_chain' })));
    await soon(() => confirms(t).length === 1);
    expect(confirms(t)).toHaveLength(1);
  });

  it('`hana-early:looked-up` marks the lookup’s answer (its round trip from `start`), whenever it comes, a failed one too', async () => {
    const l = heldLookup();
    const t = await world({ api: { earlyLookup: l.fn } });
    await soon(() => l.answer !== null);
    expect(t.marks).toEqual([EARLY_MARKS.start]);
    l.answer!({ error: 'x' });
    await t.e.check;
    expect(t.marks.slice(0, 2)).toEqual([EARLY_MARKS.start, EARLY_MARKS.lookedUp]);
  });
});

describe('step 0: a check that ends after the key (2026-12-09)', { retry: 0 }, () => {
  async function lateCheck(o: { record: Partial<Record<'stellar' | 'evm' | 'near', string>>; key: { stellar: string; evm: string; near: string }; pathMoved?: boolean; state?: 'on_chain' | 'confirmed' }) {
    const w = new World();
    w.record(pathOf(ME), o.record);
    let answer: ((v: Record<string, unknown>) => void) | null = null;
    const v = watcher({ window: true });
    const stored = new Set<string>();
    const page = new EarlyPage({ has: async (k) => stored.has(k), add: async (k) => void stored.add(k) });
    const t = await world({ world: w, page, observer: v.observer, api: { earlyLookup: () => new Promise((r) => (answer = r)) } });
    t.e.atChain({ path: t.path, linked: false, sameIdentity: true });
    await soon(() => answer !== null);
    expect(t.e.settle({ path: t.path, pathMoved: o.pathMoved ?? false, addresses: derived(o.key) }).kind).toBe('void');
    t.e.done();
    answer!(wireOf(lookupAnswer(t.path, { state: o.state ?? 'confirmed', addresses: o.record })));
    await t.e.check;
    await t.idle();
    return { ...t, v, stored };
  }

  it('it disagrees with the key: the record withdrawn (the key’s address, nothing sent or shown), the page stopped, the chain marked; nothing told to the display; the sign-in untouched', async () => {
    const t = await lateCheck({ record: { ...ADDR, evm: OTHER.evm }, key: derived(ADDR) });
    const w = t.calls.filter((c) => c.route === 'withdraw');
    expect(w.map((c) => c.body)).toMatchObject([{ chain: 'evm', address: ADDR.evm, sentToPage: false, shownInWindow: false }]);
    expect(verifyWalletWithdraw(t.ctx(w[0]!.body.issuedAtMs), { chain: 'evm', address: ADDR.evm, sentToPage: false, shownInWindow: false }, sig(w[0]!.body))).toBe(true);
    expect(t.page.stopped).toBe(true);
    expect(t.stored).toEqual(new Set([EarlyPage.keyOf(t.path, 1, 'evm')]));
    expect([t.v.results, t.v.outcomes]).toEqual([[], []]);
    expect(t.calls.some((c) => c.route === 'confirm' || c.route === 'discarded')).toBe(false);
  });

  it('it agrees: nothing withdrawn, the page goes on; `on_chain` records are confirmed', async () => {
    const t = await lateCheck({ record: ADDR, key: derived(ADDR), state: 'on_chain' });
    expect(t.calls.filter((c) => c.route === 'withdraw')).toEqual([]);
    expect(t.page.stopped).toBe(false);
    await soon(() => t.calls.some((c) => c.route === 'confirm'));
    expect(t.calls.filter((c) => c.route === 'confirm')).toHaveLength(1);
  });

  it('a moved path: nothing compared, nothing withdrawn, the page goes on', async () => {
    const t = await lateCheck({ record: { ...ADDR, evm: OTHER.evm }, key: derived(ADDR), pathMoved: true });
    // (The held lookup is not in `calls`.)
    expect(t.calls.map((c) => c.route)).toEqual([]);
    expect(t.page.stopped).toBe(false);
  });

  it('a non-canonical key address differs but is never withdrawn (L2)', async () => {
    const t = await lateCheck({ record: ADDR, key: derived({ ...ADDR, evm: ADDR.evm.toLowerCase() }) });
    expect(t.calls.filter((c) => c.route === 'withdraw')).toEqual([]);
    expect(t.page.stopped).toBe(true);
  });

  it('the sign-in failed before the check ended: nothing compared, nothing sent', async () => {
    const w = new World();
    w.record(pathOf(ME), { ...ADDR, evm: OTHER.evm });
    let answer: ((v: Record<string, unknown>) => void) | null = null;
    const t = await world({ world: w, api: { earlyLookup: () => new Promise((r) => (answer = r)) } });
    t.e.atChain({ path: t.path, linked: false, sameIdentity: true });
    await soon(() => answer !== null);
    t.e.settle({ path: t.path, pathMoved: false, addresses: derived(ADDR) });
    t.e.fail({ code: 'api_unavailable' });
    answer!(wireOf(lookupAnswer(t.path, { addresses: { ...ADDR, evm: OTHER.evm } })));
    await t.e.check;
    await t.idle();
    expect(t.calls.map((c) => c.route)).toEqual([]);
    expect(t.page.stopped).toBe(false);
  });
});

describe('the lookup’s own timings (pk_test_ diagnostics)', () => {
  const SERVER = { totalMs: 300, phases: { app: 9, ipLimit: 1, tokenCheck: 80, budgets: 90, standing: 100, rowsRead: 15, record: 8, checks: 85 } };
  /** One signed lookup whose request takes `ms` on a hand clock, answered `body`; signing takes 1000 ms (not counted). */
  async function timed(body: Record<string, unknown> | Error, ms = 250) {
    let clock = 0;
    return signedLookup(
      {
        ctx: { env: 'local', signer: SIGNER, appId: 'app', scopeId: SCOPE, sessionPublicKey: new Uint8Array(32) },
        token: 'a.b.c',
        session: { publicKey: Array(32).fill(1), expiresAtMs: 1, salt: Array(16).fill(2), maxUses: 3 },
        sign: async () => {
          clock += 1_000;
          return new Uint8Array(64);
        },
        now: () => 1_000,
        perfNow: () => clock,
        api: {
          earlyLookup: async () => {
            clock += ms;
            if (body instanceof Error) throw body;
            return body;
          },
        },
      },
      new AbortController().signal,
    );
  }

  it('the request’s round trip alone, and the API’s timings when well formed', async () => {
    const a = await timed({ ...wireOf(lookupAnswer(pathOf(ME))), timings: SERVER });
    expect(a?.known).toBe(true);
    expect(a?.timing).toEqual({ rttMs: 250, server: SERVER });
    expect(lookupDetail(a?.timing)).toEqual({
      lookupRtt: 250,
      lookupServer: 300,
      lookupServerGate: 9,
      lookupServerLimits: 1,
      lookupServerToken: 80,
      lookupServerBudgets: 90,
      lookupServerChain: 100,
      lookupServerReads: 15,
      lookupServerInsert: 8,
    });
    // Every group names phases the API's lookup records (apps/api fingerprints/lookup.ts).
    expect(Object.keys(LOOKUP_SERVER_GROUPS)).toHaveLength(7);
  });

  it('a malformed or absent server part is dropped (the round trip stays); a "no" and a failed request have none', async () => {
    for (const bad of [undefined, { totalMs: -1, phases: {} }, { totalMs: 1, phases: { 'a-b': 1 } }, 'x']) {
      const a = await timed({ ...wireOf(lookupAnswer(pathOf(ME))), ...(bad === undefined ? {} : { timings: bad }) });
      expect(a?.timing).toEqual({ rttMs: 250, server: null });
      expect(lookupDetail(a?.timing)).toEqual({ lookupRtt: 250 });
    }
    // A "no" is never timed, not even its round trip, whatever the API sent.
    for (const extra of [{}, { timings: SERVER }]) {
      const no = await timed({ known: false, ...extra });
      expect(no).toEqual({ known: false });
      expect(lookupDetail(no?.timing)).toEqual({});
    }
    expect(await timed(new Error('down'))).toBeNull();
    expect(await timed({ known: 'maybe' })).toBeNull();
    expect(lookupDetail(null)).toEqual({});
  });
});
