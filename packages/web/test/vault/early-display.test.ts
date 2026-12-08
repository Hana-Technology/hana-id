// Instant sign-in, what the vault shows early (src/vault/early-addresses.ts): the sign-in window's shortened lines
// through the follow-up channel, and an opted-in page's `unconfirmedAddresses` and its one end, built against a fake
// of the early check (the seam: EarlyAddressSource). The fake answers as the real check must: a result only once the
// sign-in reached its chain step with no link, and a verdict from the key's own addresses.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  type FollowNotice,
  ckdAppId,
  decryptCkd,
  decryptRelayValue,
  followSlot,
  isFollowNotice,
  newAppKey,
  shortWalletAddress,
} from '@hana-id/core';
import type { RelayPayload } from '@hana-id/core';
import { deriveWalletAddresses, extractPrk } from '@hana-id/core/derivation';
import type { EarlyAddressSource, EarlyChainAddress, EarlyResult, EarlyShown, EarlySigninMilestones, EarlySourceFactory, EarlyVerdict } from '../../src/vault/early-addresses.ts';
import { Browser, EMAIL_ENV, ENV, type EmailIssuer, type Google, type LoginRun, SCOPE, SUB, type Tab, emailIssuer, enableEmail, google, mpcAnswer, persisted, popupHello, readyTab, sleepReal, tokenClaims } from './harness.ts';

let g: Google;
let issuer: EmailIssuer;
const tabs: Tab[] = [];
beforeAll(async () => {
  [g, issuer] = await Promise.all([google(), emailIssuer()]);
});
afterEach(() => {
  for (const t of tabs.splice(0)) {
    t.close();
    t.browser.timers.dispose();
  }
});

const SDK = '0.6.0';
const OWN_PATH = `${SCOPE}#google#${SUB}#0`;
const OTHER_PATH = `${SCOPE}#google#999999999999999999999#0`;

function addressesOf(path: string): { stellar: string; evm: string; near: string } {
  const key = newAppKey();
  const a = deriveWalletAddresses(extractPrk(decryptCkd(mpcAnswer(key.publicKey.AppPublicKeyPV.pk1, path), key.a, ckdAppId(ENV.signer, path), ENV.ckdNetworkKey)));
  return { stellar: a.stellar, evm: a.evm, near: a.near };
}
const OWN = addressesOf(OWN_PATH);
const OTHER = addressesOf(OTHER_PATH);
const listOf = (a: { stellar: string; evm: string; near: string }, chains: readonly ('stellar' | 'evm' | 'near')[] = ['stellar', 'evm', 'near']): EarlyChainAddress[] => chains.map((chain) => ({ chain, address: a[chain] }));

interface Made {
  signin: EarlySigninMilestones;
  shown: EarlyShown[];
}

/**
 * The seam's fake: at the chain step (no link), `result(path)`; when the key arrives, `confirmed` if its addresses are
 * the shown ones on the same path, `mismatch` if not, `discard` for another path; or `verdict` when given.
 */
function fakeSource(o: { result: (path: string) => EarlyResult | null; verdict?: (key: { path: string; addresses: Record<string, string> }) => EarlyVerdict | 'never' }): { factory: EarlySourceFactory; made: Made[] } {
  const made: Made[] = [];
  const factory: EarlySourceFactory = (signin) => {
    const entry: Made = { signin, shown: [] };
    made.push(entry);
    let checkedPath: string | null = null;
    const result: Promise<EarlyResult | null> = signin.chain.then(({ path, linked }) => {
      if (linked) return null;
      checkedPath = path;
      return o.result(path);
    });
    const verdict = new Promise<EarlyVerdict>((resolve) => {
      void Promise.all([result, signin.key]).then(([r, key]) => {
        if (!r) return;
        const own = o.verdict?.(key);
        if (own === 'never') return;
        if (own) return resolve(own);
        if (key.path !== checkedPath) return resolve({ outcome: 'discard' });
        const shown = r.kind === 'found' ? r.addresses : [];
        const keyList = shown.map((a) => ({ chain: a.chain, address: key.addresses[a.chain] as string }));
        resolve({ outcome: shown.every((a, i) => a.address === keyList[i]?.address) ? 'confirmed' : 'mismatch', addresses: keyList });
      });
    });
    const source: EarlyAddressSource = { result, verdict, shown: (w) => entry.shown.push(w) };
    return source;
  };
  return { factory, made };
}

const foundOwn = (chains?: readonly ('stellar' | 'evm' | 'near')[]) => (): EarlyResult => ({ kind: 'found', addresses: listOf(OWN, chains) });

async function tab(o: { factory?: EarlySourceFactory; sdk?: string; early?: unknown; ask?: boolean; fakePerf?: boolean } = {}): Promise<Tab> {
  const b = new Browser();
  enableEmail(b.backend, issuer);
  if (o.early !== undefined) b.backend.app = { ...b.backend.app, earlyAddresses: o.early };
  const t = await readyTab(b, { googleJwk: g.jwk, env: EMAIL_ENV, sdk: o.sdk ?? SDK, ...(o.fakePerf ? { fakePerf: true } : {}), ...(o.factory ? { options: { earlySource: o.factory } } : {}) });
  tabs.push(t);
  if (o.ask) await t.request('hana_unconfirmedAddresses', { mode: 'read-only' });
  return t;
}

/** A Google sign-in of an app with email (it has the follow-up channel), the access token beside the ID token. */
async function startLogin(t: Tab): Promise<{ run: LoginRun; pending: ReturnType<Tab['request']> }> {
  const pending = t.request('hana_login', { method: 'google' });
  const run = await popupHello(t);
  const token = await g.token(tokenClaims(run.params, {}, t.browser.timers.now));
  await t.browser.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: token, accessToken: 'ya29.test' } as RelayPayload);
  return { run, pending };
}

/** The window's notices, in slot order (2, 4, …), up to and including the vault's last word (`done` or `stop`). */
async function notices(t: Tab, run: LoginRun): Promise<FollowNotice[]> {
  const out: FollowNotice[] = [];
  for (let slot = 2; slot <= 12; slot += 2) {
    const n = followSlot(run.params.followKey as Uint8Array, slot);
    const notice = await decryptRelayValue(run.params.relayKey as Uint8Array, n.id, await t.browser.backend.takeRelay(n.id), isFollowNotice);
    out.push(notice);
    if (notice.t === 'done' || notice.t === 'stop') return out;
  }
  return out;
}

/** The port's events of the sign-in, by name, in order. */
const eventNames = (t: Tab): string[] => t.events.map((e) => e.event).filter((e) => e !== 'ready' && e !== 'connected');

/** Every whole address and its shortened form: none may reach a page that isn't owed it. */
function traces(a: { stellar: string; evm: string; near: string }): string[] {
  return [a.stellar, a.evm, a.near, a.evm.toLowerCase(), shortWalletAddress('stellar', a.stellar), shortWalletAddress('evm', a.evm), shortWalletAddress('near', a.near)];
}

/** The port messages before `loginProgress: done`, as text. */
function beforeDone(t: Tab): string {
  const i = t.portMessages.findIndex((m) => (m as { event?: string; data?: { stage?: string } }).event === 'loginProgress' && (m as { data: { stage?: string } }).data.stage === 'done');
  return JSON.stringify(i < 0 ? t.portMessages : t.portMessages.slice(0, i));
}

describe('every layer on: the window and the page', { retry: 0 }, () => {
  it('the page gets the addresses once, then confirmed just before done; the window gets shortened lines, then confirmed', async () => {
    const src = fakeSource({ result: foundOwn() });
    const t = await tab({ factory: src.factory, early: true, ask: true });
    expect(t.replies.at(-1)?.result).toEqual({ enabled: true });
    const { run, pending } = await startLogin(t);
    const reply = await pending;
    expect((reply.result as { addresses: unknown }).addresses).toEqual(OWN);
    const names = eventNames(t);
    const at = (e: string) => names.indexOf(e);
    expect(names.filter((e) => e === 'unconfirmedAddresses')).toHaveLength(1);
    expect(names.filter((e) => e === 'unconfirmedAddressesEnd')).toHaveLength(1);
    const doneAt = t.events.findIndex((e) => e.event === 'loginProgress' && (e.data as { stage: string }).stage === 'done');
    expect(at('unconfirmedAddresses')).toBeLessThan(at('unconfirmedAddressesEnd'));
    expect(t.events.findIndex((e) => e.event === 'unconfirmedAddressesEnd')).toBe(doneAt - 1);
    expect(at('unconfirmedAddressesEnd')).toBeLessThan(at('accountsChanged'));
    const start = t.events.find((e) => e.event === 'unconfirmedAddresses')!.data as { attempt: string; addresses: unknown };
    const end = t.events.find((e) => e.event === 'unconfirmedAddressesEnd')!.data as { attempt: string; outcome: string };
    expect(start.addresses).toEqual(OWN);
    expect(start.attempt).toMatch(/^[0-9a-f]{32}$/u);
    expect(end).toEqual({ attempt: start.attempt, outcome: 'confirmed' });
    // The chain step came first.
    const chainAt = t.events.findIndex((e) => e.event === 'loginProgress' && (e.data as { stage: string }).stage === 'chain');
    expect(chainAt).toBeLessThan(t.events.findIndex((e) => e.event === 'unconfirmedAddresses'));

    const ns = await notices(t, run);
    expect(ns.map((n) => n.t)).toEqual(['early_found', 'early_confirmed', 'done']);
    const lines = (ns[0] as { lines: unknown }).lines;
    expect(lines).toEqual([
      { chain: 'stellar', short: shortWalletAddress('stellar', OWN.stellar) },
      { chain: 'evm', short: shortWalletAddress('evm', OWN.evm) },
      { chain: 'near', short: shortWalletAddress('near', OWN.near) },
    ]);
    expect((ns[1] as { lines: unknown }).lines).toEqual(lines);
    // Never a whole address to the window.
    for (const a of [OWN.stellar, OWN.evm, OWN.near]) expect(JSON.stringify(ns)).not.toContain(a);
    expect(src.made[0]!.shown).toEqual([{ sentToPage: true, shownInWindow: true }]);
    await persisted(t);
  });

  it('a first sign-in: the window says so; the page gets nothing', async () => {
    const src = fakeSource({ result: () => ({ kind: 'new' }), verdict: () => ({ outcome: 'confirmed', addresses: [] }) });
    const t = await tab({ factory: src.factory, early: true, ask: true });
    const { run, pending } = await startLogin(t);
    await pending;
    expect(eventNames(t)).not.toContain('unconfirmedAddresses');
    expect(eventNames(t)).not.toContain('unconfirmedAddressesEnd');
    expect((await notices(t, run)).map((n) => n.t)).toEqual(['early_new', 'done']);
    expect(src.made[0]!.shown).toEqual([{ sentToPage: false, shownInWindow: true }]);
    await persisted(t);
  });

  it('a found wallet with no record to show yet: "Loading your wallet" only; the page gets nothing', async () => {
    const src = fakeSource({ result: () => ({ kind: 'found', addresses: [] }) });
    const t = await tab({ factory: src.factory, early: true, ask: true });
    const { run, pending } = await startLogin(t);
    await pending;
    expect(eventNames(t)).not.toContain('unconfirmedAddresses');
    const ns = await notices(t, run);
    expect(ns).toEqual([{ t: 'early_found', lines: [] }, expect.objectContaining({ t: 'done' })]);
    await persisted(t);
  });

  it('only the chains the check passed are sent', async () => {
    const src = fakeSource({ result: foundOwn(['evm']) });
    const t = await tab({ factory: src.factory, early: true, ask: true });
    const { run, pending } = await startLogin(t);
    await pending;
    expect(t.events.find((e) => e.event === 'unconfirmedAddresses')!.data).toEqual({ attempt: expect.any(String), addresses: { evm: OWN.evm } });
    const ns = await notices(t, run);
    expect((ns[0] as { lines: unknown }).lines).toEqual([{ chain: 'evm', short: shortWalletAddress('evm', OWN.evm) }]);
    await persisted(t);
  });
});

describe('any layer off: the page gets nothing, and every port message is as without instant sign-in', { retry: 0 }, () => {
  /** The port's events of one plain sign-in, each with its data's keys (the values differ between runs). */
  const shape = (t: Tab) => t.events.filter((e) => e.event !== 'ready' && e.event !== 'connected').map((e) => [e.event, e.event === 'loginProgress' ? (e.data as { stage: string }).stage : Object.keys((e.data ?? {}) as object).sort().join(',')]);

  async function plainRun(o: Parameters<typeof tab>[0]): Promise<{ t: Tab; run: LoginRun; reply: unknown }> {
    const t = await tab(o);
    const { run, pending } = await startLogin(t);
    const reply = await pending;
    await persisted(t);
    return { t, run, reply };
  }

  it('no early check at all (the environment switch off, or no source): the window and the port are exactly as before', async () => {
    const base = await plainRun({ early: true, ask: true });
    expect(eventNames(base.t)).not.toContain('unconfirmedAddresses');
    expect((await notices(base.t, base.run)).map((n) => n.t)).toEqual(['done']);
    // The opt-in itself says no without an early check… but only the app's setting decides it: see below.
    for (const a of traces(OWN)) expect(beforeDone(base.t)).not.toContain(a);
  });

  it.each([
    ['the page didn’t ask', { early: true, ask: false }],
    ['the app’s setting is off', { early: false, ask: true }],
    ['the app’s setting is missing', { ask: true }],
    ['the app’s setting isn’t exactly true', { early: 'true', ask: true }],
    ['the SDK is older than 0.6.0', { early: true, ask: true, sdk: '0.5.3' }],
  ] as const)('%s: no unconfirmedAddresses, no part of an address before done; the window still shows its shortened lines', async (_name, o) => {
    const src = fakeSource({ result: foundOwn() });
    const off = await plainRun({ ...o, factory: src.factory });
    const base = await plainRun({ ...o });
    expect(eventNames(off.t)).not.toContain('unconfirmedAddresses');
    expect(eventNames(off.t)).not.toContain('unconfirmedAddressesEnd');
    expect(shape(off.t)).toEqual(shape(base.t));
    const result = (r: unknown) => (r as { result: { addresses: unknown } }).result;
    expect(Object.keys(result(off.reply)).sort()).toEqual(Object.keys(result(base.reply)).sort());
    expect(result(off.reply).addresses).toEqual(result(base.reply).addresses);
    for (const a of traces(OWN)) expect(beforeDone(off.t)).not.toContain(a);
    expect((await notices(off.t, off.run)).map((n) => n.t)).toEqual(['early_found', 'early_confirmed', 'done']);
    expect(src.made[0]!.shown).toEqual([{ sentToPage: false, shownInWindow: true }]);
  });

  it('the opt-in answers enabled: false unless the vault has an early check, the SDK is new enough and the app’s setting is on', async () => {
    const factory = fakeSource({ result: foundOwn() }).factory;
    for (const [o, enabled] of [
      [{ early: true, factory }, true],
      [{ early: false, factory }, false],
      [{ factory }, false],
      [{ early: true, sdk: '0.5.3', factory }, false],
      [{ early: true }, false],
    ] as const) {
      const t = await tab(o);
      const r = await t.request('hana_unconfirmedAddresses', { mode: 'read-only' });
      expect(r.result).toEqual({ enabled });
    }
  });

  it('no early check in the vault: the opt-in says no at once, without reading the app’s setting', async () => {
    const t = await tab({ early: true });
    await t.waitUntil(() => t.browser.backend.count('/v1/app') >= 1, 'the first read');
    await sleepReal(20);
    const before = t.browser.backend.count('/v1/app');
    t.browser.timers.advance(10_001);
    for (let i = 0; i < 3; i++) expect((await t.request('hana_unconfirmedAddresses', { mode: 'read-only' })).result).toEqual({ enabled: false });
    expect(t.browser.backend.count('/v1/app')).toBe(before);
  });

  it('a malformed opt-in is dropped, and doesn’t count as asking', async () => {
    const src = fakeSource({ result: foundOwn() });
    const t = await tab({ factory: src.factory, early: true });
    t.port.postMessage({ v: 1, id: 'bad', method: 'hana_unconfirmedAddresses', params: { mode: 'full' } });
    await sleepReal(50);
    expect(t.replies.find((r) => r.id === 'bad')).toBeUndefined();
    const { pending } = await startLogin(t);
    await pending;
    expect(eventNames(t)).not.toContain('unconfirmedAddresses');
    await persisted(t);
  });

  it('the app switched off after the page asked: re-read before the send, nothing sent', async () => {
    const src = fakeSource({ result: foundOwn() });
    const t = await tab({ factory: src.factory, early: true, ask: true });
    t.browser.backend.app = { ...t.browser.backend.app, earlyAddresses: false };
    // The last read is older than 10 s: the vault reads again before the send.
    t.browser.timers.advance(10_001);
    const { pending } = await startLogin(t);
    await pending;
    expect(eventNames(t)).not.toContain('unconfirmedAddresses');
    expect(src.made[0]!.shown).toEqual([{ sentToPage: false, shownInWindow: true }]);
    await persisted(t);
  });

  it('a page that keeps asking can’t make reads back to back: a fresh answer (yes or no) is kept for its 10 s', async () => {
    const factory = fakeSource({ result: foundOwn() }).factory;
    for (const early of [false, true]) {
      const t = await tab({ factory, early, fakePerf: true });
      await t.waitUntil(() => t.browser.backend.count('/v1/app') >= 1, 'the first read');
      await sleepReal(20);
      const first = await t.request('hana_unconfirmedAddresses', { mode: 'read-only' });
      expect(first.result).toEqual({ enabled: early });
      const reads = t.browser.backend.count('/v1/app');
      for (let i = 0; i < 5; i++) expect((await t.request('hana_unconfirmedAddresses', { mode: 'read-only' })).result).toEqual({ enabled: early });
      expect(t.browser.backend.count('/v1/app')).toBe(reads);
      // Past the 10 s: one read again.
      t.browser.timers.advance(10_001);
      await t.request('hana_unconfirmedAddresses', { mode: 'read-only' });
      expect(t.browser.backend.count('/v1/app')).toBe(reads + 1);
    }
  });

  it('failed reads: one re-read per 2 s at most, however often the page asks', async () => {
    const factory = fakeSource({ result: foundOwn() }).factory;
    const t = await tab({ factory, early: true, fakePerf: true });
    await t.waitUntil(() => t.browser.backend.count('/v1/app') >= 1, 'the first read');
    await sleepReal(20);
    t.browser.timers.advance(10_001);
    t.browser.backend.overrides.set('/v1/app', () => new Response('{}', { status: 503 }));
    const reads = t.browser.backend.count('/v1/app');
    for (let i = 0; i < 5; i++) expect((await t.request('hana_unconfirmedAddresses', { mode: 'read-only' })).result).toEqual({ enabled: false });
    expect(t.browser.backend.count('/v1/app')).toBe(reads + 1);
    t.browser.timers.advance(2_001);
    await t.request('hana_unconfirmedAddresses', { mode: 'read-only' });
    expect(t.browser.backend.count('/v1/app')).toBe(reads + 2);
  });

  it('answers out of order: an older read’s yes never overwrites a newer read’s no', async () => {
    const factory = fakeSource({ result: foundOwn() }).factory;
    const b = new Browser();
    enableEmail(b.backend, issuer);
    b.backend.app = { ...b.backend.app, earlyAddresses: false };
    // The first read (the vault's own, at ready) is held, and answers yes when it finally does.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let calls = 0;
    b.backend.overrides.set('/v1/app', async () => {
      calls += 1;
      if (calls !== 1) return undefined;
      await gate;
      b.backend.app = { ...b.backend.app, earlyAddresses: true };
      return undefined;
    });
    const t = await readyTab(b, { googleJwk: g.jwk, env: EMAIL_ENV, sdk: SDK, options: { earlySource: factory } });
    tabs.push(t);
    await t.waitUntil(() => calls >= 1, 'the first read');
    // A newer read, sent after it, says no.
    expect((await t.request('hana_unconfirmedAddresses', { mode: 'read-only' })).result).toEqual({ enabled: false });
    release();
    await t.waitUntil(() => b.backend.app.earlyAddresses === true, 'the older answer');
    await sleepReal(20);
    // Still no: the older yes was dropped (and the fresh no is kept, without another read).
    expect((await t.request('hana_unconfirmedAddresses', { mode: 'read-only' })).result).toEqual({ enabled: false });
    const { pending } = await startLogin(t);
    await pending;
    expect(eventNames(t)).not.toContain('unconfirmedAddresses');
    await persisted(t);
  });

  it('the device clock set back: the monotonic clock still ages the answer (the two-clock rule), so it is read again before the send', async () => {
    const src = fakeSource({ result: foundOwn() });
    const t = await tab({ factory: src.factory, early: true, ask: true, fakePerf: true });
    t.browser.backend.app = { ...t.browser.backend.app, earlyAddresses: false };
    t.browser.timers.now -= 60_000;
    t.browser.timers.perf += 10_001;
    const { pending } = await startLogin(t);
    await pending;
    expect(eventNames(t)).not.toContain('unconfirmedAddresses');
    await persisted(t);
  });

  it('a failed re-read counts as off', async () => {
    const src = fakeSource({ result: foundOwn() });
    const t = await tab({ factory: src.factory, early: true, ask: true });
    t.browser.timers.advance(10_001);
    t.browser.backend.overrides.set('/v1/app', () => new Response('{}', { status: 503 }));
    const { pending } = await startLogin(t);
    await pending;
    expect(eventNames(t)).not.toContain('unconfirmedAddresses');
    await persisted(t);
  });
});

describe('a mismatch, a discard, a failure', { retry: 0 }, () => {
  it('a mismatch after the page had them: discard at once, the window back to the plain wait; one end only', async () => {
    const src = fakeSource({ result: () => ({ kind: 'found', addresses: listOf(OTHER) }) });
    const t = await tab({ factory: src.factory, early: true, ask: true });
    const { run, pending } = await startLogin(t);
    await pending;
    const ends = t.events.filter((e) => e.event === 'unconfirmedAddressesEnd');
    expect(ends.map((e) => (e.data as { outcome: string }).outcome)).toEqual(['discard']);
    const names = eventNames(t);
    expect(names.indexOf('unconfirmedAddressesEnd')).toBeLessThan(t.events.findIndex((e) => e.event === 'loginProgress' && (e.data as { stage: string }).stage === 'done') - 1);
    expect((await notices(t, run)).map((n) => n.t)).toEqual(['early_found', 'early_discard', 'done']);
    expect(src.made[0]!.shown).toEqual([{ sentToPage: true, shownInWindow: true }]);
    await persisted(t);
  });

  it('a mismatch only the window showed: the key’s own addresses replace them, shortened; the sign-in finishes', async () => {
    const src = fakeSource({ result: () => ({ kind: 'found', addresses: listOf(OTHER) }) });
    const t = await tab({ factory: src.factory, early: true, ask: false });
    const { run, pending } = await startLogin(t);
    const reply = await pending;
    expect((reply.result as { addresses: unknown }).addresses).toEqual(OWN);
    expect(eventNames(t)).not.toContain('unconfirmedAddresses');
    const ns = await notices(t, run);
    expect(ns.map((n) => n.t)).toEqual(['early_found', 'early_confirmed', 'done']);
    expect((ns[1] as { lines: { short: string }[] }).lines.map((l) => l.short)).toEqual([shortWalletAddress('stellar', OWN.stellar), shortWalletAddress('evm', OWN.evm), shortWalletAddress('near', OWN.near)]);
    expect(src.made[0]!.shown).toEqual([{ sentToPage: false, shownInWindow: true }]);
    await persisted(t);
  });

  it('a discard verdict: discard to the page, the plain wait in the window', async () => {
    const src = fakeSource({ result: foundOwn(), verdict: () => ({ outcome: 'discard' }) });
    const t = await tab({ factory: src.factory, early: true, ask: true });
    const { run, pending } = await startLogin(t);
    await pending;
    expect(t.events.filter((e) => e.event === 'unconfirmedAddressesEnd').map((e) => (e.data as { outcome: string }).outcome)).toEqual(['discard']);
    expect((await notices(t, run)).map((n) => n.t)).toEqual(['early_found', 'early_discard', 'done']);
    await persisted(t);
  });

  it('no verdict in time: the window goes back to the plain wait before the last word; the page hears discard', async () => {
    const src = fakeSource({ result: foundOwn(), verdict: () => 'never' });
    const t = await tab({ factory: src.factory, early: true, ask: true });
    const { run, pending } = await startLogin(t);
    await pending;
    expect(t.events.filter((e) => e.event === 'unconfirmedAddressesEnd').map((e) => (e.data as { outcome: string }).outcome)).toEqual(['discard']);
    expect((await notices(t, run)).map((n) => n.t)).toEqual(['early_found', 'early_discard', 'done']);
    await persisted(t);
  });

  it('a sign-in that fails after the page had them: discard before the error, exactly once', async () => {
    const src = fakeSource({ result: foundOwn() });
    const t = await tab({ factory: src.factory, early: true, ask: true });
    // The chain step answers only once the page has the addresses, and then fails: the sign-in stops after them.
    t.browser.backend.overrides.set('/v1/login', async () => {
      await t.waitUntil(() => t.events.some((e) => e.event === 'unconfirmedAddresses'), 'the page’s addresses');
      return new Response(JSON.stringify({ error: 'derive_failed', code: 'derive_failed', requestId: 'rq' }), { status: 502, headers: { 'content-type': 'application/json' } });
    });
    const { run, pending } = await startLogin(t);
    const reply = await pending;
    expect(reply.error).toBeDefined();
    expect(t.events.filter((e) => e.event === 'unconfirmedAddresses')).toHaveLength(1);
    const ends = t.events.filter((e) => e.event === 'unconfirmedAddressesEnd');
    expect(ends.map((e) => (e.data as { outcome: string }).outcome)).toEqual(['discard']);
    const replyAt = t.portMessages.findIndex((m) => (m as { id?: string }).id === reply.id);
    const endAt = t.portMessages.findIndex((m) => (m as { event?: string }).event === 'unconfirmedAddressesEnd');
    expect(endAt).toBeGreaterThanOrEqual(0);
    expect(endAt).toBeLessThan(replyAt);
    const ns = await notices(t, run);
    // The stop itself ends the window's early wait.
    expect(ns.map((n) => n.t)).toEqual(['early_found', 'stop']);
  });

  it('a source that says confirmed for addresses the key didn’t give: the page hears discard, never confirmed', async () => {
    // The record shown is another wallet's; the source claims a match anyway.
    const src = fakeSource({ result: () => ({ kind: 'found', addresses: listOf(OTHER) }), verdict: () => ({ outcome: 'confirmed', addresses: listOf(OTHER) }) });
    const t = await tab({ factory: src.factory, early: true, ask: true });
    const { run, pending } = await startLogin(t);
    const reply = await pending;
    expect((reply.result as { addresses: unknown }).addresses).toEqual(OWN);
    expect(t.events.filter((e) => e.event === 'unconfirmedAddressesEnd').map((e) => (e.data as { outcome: string }).outcome)).toEqual(['discard']);
    expect((await notices(t, run)).map((n) => n.t)).toEqual(['early_found', 'early_discard', 'done']);
    await persisted(t);
  });

  it('a slow read of the app’s setting at the send: nothing reaches the page after the key, no 2 s wait, no discard after a confirmed verdict', async () => {
    const src = fakeSource({ result: foundOwn() });
    const t = await tab({ factory: src.factory, early: true, ask: true });
    // The answer is older than 10 s: the send reads it again, and that read hangs until the sign-in is over.
    t.browser.timers.advance(10_001);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    t.browser.backend.overrides.set('/v1/app', async () => {
      await gate;
      return undefined;
    });
    const { run, pending } = await startLogin(t);
    const reply = await pending;
    expect((reply.result as { addresses: unknown }).addresses).toEqual(OWN);
    // The window: the key's own lines (the verdict handled at once), not a discard after the 2 s cap.
    expect((await notices(t, run)).map((n) => n.t)).toEqual(['early_found', 'early_confirmed', 'done']);
    release();
    await sleepReal(50);
    expect(eventNames(t)).not.toContain('unconfirmedAddresses');
    expect(eventNames(t)).not.toContain('unconfirmedAddressesEnd');
    expect(src.made[0]!.shown).toEqual([{ sentToPage: false, shownInWindow: true }]);
    for (const a of traces(OWN)) expect(JSON.stringify(t.portMessages.filter((m) => (m as { event?: string }).event === 'unconfirmedAddresses'))).not.toContain(a);
    await persisted(t);
  });

  it('a newer sign-in: the first one’s addresses are discarded before anything of the new one', async () => {
    const src = fakeSource({ result: foundOwn() });
    const t = await tab({ factory: src.factory, early: true, ask: true });
    // Hold the key until the page has the first sign-in's addresses.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    t.browser.backend.overrides.set('/v1/login', async () => {
      await gate;
      return undefined;
    });
    const first = await startLogin(t);
    await t.waitUntil(() => t.events.some((e) => e.event === 'unconfirmedAddresses'), 'the first sign-in’s addresses');
    const second = t.request('hana_login', { method: 'google' });
    await t.waitUntil(() => t.events.some((e) => e.event === 'unconfirmedAddressesEnd'), 'the first sign-in’s end');
    expect((t.events.find((e) => e.event === 'unconfirmedAddressesEnd')!.data as { outcome: string }).outcome).toBe('discard');
    release();
    const firstReply = await first.pending;
    expect(firstReply.error).toBeDefined();
    await t.request('hana_cancelLogin');
    await second;
    expect(t.events.filter((e) => e.event === 'unconfirmedAddressesEnd')).toHaveLength(1);
  }, 20_000);
});
