// Instant sign-in joined (D982 pieces 4a + 4b), through the whole vault: the real early check (early-signin.ts, fed by
// fake providers and a fake API) drives the display (early-addresses.ts) through its observer. What the sign-in window
// is sent through the follow-up channel, what an opted-in page gets on the port, and what an app or SDK that didn't
// opt in gets: nothing new at all. Every test here checks an ordering or a guard: never retried.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { type FollowNotice, isTimings, ckdAppId, decryptCkd, decryptRelayValue, deriveWalletAddresses, extractPrk, followSlot, identityKey, isFollowNotice, newAppKey, shortWalletAddress } from '@hana-id/core';
import type { RelayPayload } from '@hana-id/core';
import { FINGERPRINT_CHAINS, type FingerprintChain, walletFingerprint } from '@hana-id/core/wallet-fingerprint';
import type { HanaEnv } from '../../src/hana-env.ts';
import { EARLY_MARKS, type EarlyOutcome, type EarlyResult } from '../../src/vault/early-signin.ts';
import { EARLY_REVOKE_RETRY_MS, EARLY_REVOKE_WAIT_MS, LOGIN_PENDING_MS, type PopupWatch } from '../../src/vault/login.ts';
import { EARLY_HOLE_WAIT_MS } from '../../src/vault/early-addresses.ts';
import { CARD_TEXT } from '../../src/vault/signin-card.ts';
import { Browser, EMAIL_ENV, type ApiCall, apiError, type EmailIssuer, type Google, type LoginRun, RPC_FALLBACK, SCOPE, SUB, type Tab, emailIssuer, enableEmail, google, isRelayCall, mpcAnswer, persisted, popupHello, readyTab, sleepReal, tokenClaims, waitLauncher } from './harness.ts';

// Every wallet key the vault takes from its CKD answer (to check it is zeroed before the refusal waits on anything).
const prks = vi.hoisted(() => [] as Uint8Array[]);
vi.mock('@hana-id/core/derivation', async (importOriginal) => {
  const m = await importOriginal<typeof import('@hana-id/core/derivation')>();
  return {
    ...m,
    extractPrk: (s: Uint8Array) => {
      const k = m.extractPrk(s);
      prks.push(k);
      return k;
    },
  };
});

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
const ENV2: HanaEnv = Object.freeze({ ...EMAIL_ENV, rpcFallback: RPC_FALLBACK });
const PATH = `${SCOPE}#google#${SUB}#0`;
const G = { provider: 'google', sub: SUB };
const hex = (r: { provider: string; sub: string }) => Buffer.from(identityKey(SCOPE, r.provider, r.sub)).toString('hex');
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const salt = (c: FingerprintChain) => new Uint8Array(32).fill(FINGERPRINT_CHAINS.indexOf(c) + 21);
const saltHex = (c: FingerprintChain) => Buffer.from(salt(c)).toString('hex');
const EARLY_ROUTES = ['/v1/wallets/lookup', '/v1/wallets/fingerprints/confirm', '/v1/wallets/fingerprints/withdraw', '/v1/wallets/early-addresses/discarded'];

function walletOf(path: string): Record<FingerprintChain, string> {
  const key = newAppKey();
  const a = deriveWalletAddresses(extractPrk(decryptCkd(mpcAnswer(key.publicKey.AppPublicKeyPV.pk1, path), key.a, ckdAppId(ENV2.signer, path), ENV2.ckdNetworkKey)));
  return { stellar: a.stellar, evm: a.evm, near: a.near };
}
const OWN = walletOf(PATH);
const OTHER = walletOf(`${SCOPE}#google#someone-else#0`);

/** GET /v1/app with the env's switch and the app's setting on; the env's switch alone. */
const BOTH = Object.freeze({ instantSignin: true, earlyAddresses: true });
const ENV_ONLY = Object.freeze({ instantSignin: true });

/**
 * A browser whose chain and API know this user: a returning wallet with records of `recorded` (`state`), or with
 * `fresh`, a first sign-in (never opened). `app` is what GET /v1/app adds. Every early request is recorded in `sent`.
 */
function world(o: { app?: Record<string, unknown>; recorded?: Record<FingerprintChain, string>; state?: 'on_chain' | 'confirmed'; states?: Partial<Record<FingerprintChain, 'on_chain' | 'confirmed'>>; fresh?: true } = {}) {
  const b = new Browser();
  enableEmail(b.backend, issuer);
  if (!o.fresh) b.backend.opened.add(hex(G));
  if (o.app) b.backend.app = { ...b.backend.app, ...o.app };
  const recorded = o.recorded ?? OWN;
  const view = { generation: 1, entries: FINGERPRINT_CHAINS.map((chain) => ({ chain, entry: Array.from(walletFingerprint({ signer: ENV2.signer, path: PATH, generation: 1, derivationVersion: 1, chain, address: recorded[chain], salt: salt(chain) })) })) };
  for (const endpoint of [ENV2.rpc, RPC_FALLBACK]) b.backend.viewLies.set(endpoint, (method) => (method === 'get_wallet_fingerprints' ? view : undefined));
  const sent: { path: string; body: Record<string, unknown> }[] = [];
  b.backend.overrides.set('/v1/wallets/lookup', (call) => {
    sent.push({ path: call.path, body: call.body as Record<string, unknown> });
    return Promise.resolve(json(200, { known: true, path: PATH, generation: 1, memberPinRule: false, entries: FINGERPRINT_CHAINS.map((chain) => ({ chain, address: recorded[chain], salt: saltHex(chain), state: o.states?.[chain] ?? o.state ?? 'confirmed' })), requestId: 'rq' }));
  });
  for (const route of EARLY_ROUTES.slice(1)) {
    b.backend.overrides.set(route, (call) => {
      sent.push({ path: call.path, body: call.body as Record<string, unknown> });
      const body = call.body as Record<string, unknown>;
      return Promise.resolve(json(200, route.endsWith('confirm') ? { confirmed: Object.keys(body.addresses as object) } : { reported: true }));
    });
  }
  return { b, sent };
}

interface Run {
  t: Tab;
  results: EarlyResult[];
  outcomes: EarlyOutcome[];
  /** The early part's background work (`earlyTrack`), for `idle`. */
  works: Promise<unknown>[];
}

/**
 * Waits until every piece of the early part's background work handed to `works` has settled and no more starts: an
 * idle barrier, so a "nothing more was sent" check doesn't rest on a fixed wait (as early-login's).
 */
async function idle(works: Promise<unknown>[]): Promise<void> {
  for (;;) {
    const n = works.length;
    await Promise.allSettled(works);
    await new Promise((r) => setTimeout(r, 0));
    if (works.length === n) return;
  }
}

/**
 * The tab (SDK `sdk`, the page asking for unconfirmed addresses when `ask`). The fake sign-in is faster than any real
 * one: /v1/login is held until the early check has ended (its `checked` mark) and what it began by then has settled
 * (the release, which reads the page's marks first, then the display's lines and the page's addresses), as a real
 * derivation's seconds would; with the check off nothing is held. `until`: held until that too (a test pinning more).
 * No real-time wait: a fixed 30 ms let the key in first on a loaded machine.
 */
async function tab(b: Browser, o: { sdk?: string; ask?: boolean; popupWatch?: Partial<PopupWatch>; until?: () => Promise<void>; fakePerf?: boolean } = {}): Promise<Run> {
  const results: EarlyResult[] = [];
  const outcomes: EarlyOutcome[] = [];
  const works: Promise<unknown>[] = [];
  let checked!: () => void;
  const done = new Promise<void>((r) => (checked = r));
  let started = false;
  b.backend.overrides.set('/v1/login', async () => {
    if (started) {
      await done;
      // The release is tracked from the chain step (before this request); once it has settled the window's lines are
      // drawn (synchronously, in onResult), and the next macrotask runs the page's step (its setting read, microtasks).
      await Promise.allSettled(works.slice());
      await new Promise((r) => setTimeout(r, 0));
      await o.until?.();
    }
    return undefined;
  });
  const t = await readyTab(b, {
    googleJwk: g.jwk,
    env: ENV2,
    sdk: o.sdk ?? SDK,
    ...(o.fakePerf ? { fakePerf: true } : {}),
    options: {
      ...(o.popupWatch ? { popupWatch: o.popupWatch } : {}),
      earlyObserver: { onResult: (r) => void results.push(r), onOutcome: (x) => void outcomes.push(x) },
      earlyMark: (n) => {
        if (n === EARLY_MARKS.start) started = true;
        if (n === EARLY_MARKS.checked) checked();
      },
      earlyTrack: (w) => void works.push(w),
    },
  });
  tabs.push(t);
  if (o.ask) await t.request('hana_unconfirmedAddresses', { mode: 'read-only' });
  return { t, results, outcomes, works };
}

/** A Google sign-in of an app with email (it has the follow-up channel), the access token beside the ID token. */
async function startLogin(t: Tab): Promise<{ run: LoginRun; pending: ReturnType<Tab['request']> }> {
  const pending = t.request('hana_login', { method: 'google' });
  const run = await popupHello(t);
  const token = await g.token(tokenClaims(run.params, {}, t.browser.timers.now));
  await t.browser.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: token, accessToken: 'ya29.test' } as RelayPayload);
  return { run, pending };
}

/** The window's notices, in slot order, up to and including the vault's last word (`done` or `stop`). */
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

const names = (t: Tab): string[] => t.events.map((e) => (e.event === 'loginProgress' ? `progress:${(e.data as { stage: string }).stage}` : e.event)).filter((e) => e !== 'ready' && e !== 'connected');
const pageEvents = (t: Tab) => t.events.filter((e) => e.event === 'unconfirmedAddresses' || e.event === 'unconfirmedAddressesEnd');
const ends = (t: Tab) => t.events.filter((e) => e.event === 'unconfirmedAddressesEnd').map((e) => (e.data as { outcome: string }).outcome);
const lines = (a: Partial<Record<FingerprintChain, string>>) => FINGERPRINT_CHAINS.filter((c) => a[c]).map((chain) => ({ chain, short: shortWalletAddress(chain, a[chain]!) }));

/** Every whole address and its shortened form: none may reach a page that isn't owed it. */
const traces = (a: Record<FingerprintChain, string>) => [a.stellar, a.evm, a.near, a.evm.toLowerCase(), shortWalletAddress('stellar', a.stellar), shortWalletAddress('evm', a.evm), shortWalletAddress('near', a.near)];
/** The port messages before `loginProgress: done`, as text. */
function beforeDone(t: Tab): string {
  const i = t.portMessages.findIndex((m) => (m as { event?: string; data?: { stage?: string } }).event === 'loginProgress' && (m as { data: { stage?: string } }).data.stage === 'done');
  return JSON.stringify(i < 0 ? t.portMessages : t.portMessages.slice(0, i));
}

describe('never retried (D985): every layer on, the window and the page', { retry: 0 }, () => {
  it('a returning wallet: the window’s lines, then the page’s addresses (the early part’s attempt), then confirmed just before done', async () => {
    const { b, sent } = world({ app: BOTH });
    const { t, results, outcomes } = await tab(b, { ask: true });
    expect(t.replies.at(-1)?.result).toEqual({ enabled: true });
    const { run, pending } = await startLogin(t);
    const reply = await pending;
    expect((reply.result as { addresses: unknown }).addresses).toMatchObject(OWN);
    const n = names(t);
    // The stage after `chain`, the page's addresses before the key's answer, their end just before `done`.
    expect(n.indexOf('progress:chain')).toBeLessThan(n.indexOf('progress:wallet_found'));
    expect(n.indexOf('progress:wallet_found')).toBeLessThan(n.indexOf('unconfirmedAddresses'));
    expect(n.indexOf('unconfirmedAddressesEnd')).toBe(n.indexOf('progress:done') - 1);
    expect(n.filter((e) => e === 'unconfirmedAddresses')).toHaveLength(1);
    expect(n).not.toContain('progress:wallet_new');
    const [start, end] = pageEvents(t).map((e) => e.data as Record<string, unknown>);
    expect(start).toEqual({ attempt: results[0]!.attempt, addresses: OWN });
    expect(end).toEqual({ attempt: results[0]!.attempt, outcome: 'confirmed' });
    expect(outcomes).toMatchObject([{ kind: 'confirmed', pageEnd: 'confirmed' }]);
    const ns = await notices(t, run);
    expect(ns.map((x) => x.t)).toEqual(['leave', 'early_found', 'early_confirmed', 'done']);
    expect((ns[1] as { lines: unknown }).lines).toEqual(lines(OWN));
    expect((ns[2] as { lines: unknown }).lines).toEqual(lines(OWN));
    // Never a whole address to the window.
    for (const a of Object.values(OWN)) expect(JSON.stringify(ns)).not.toContain(a);
    expect(sent.map((s) => s.path)).toEqual(['/v1/wallets/lookup']);
    await persisted(t);
  });

  it('a first sign-in: “Creating your wallet” stays to the last word (no plain wait); wallet_new; the page gets nothing', async () => {
    const { b } = world({ app: BOTH, fresh: true });
    const { t, results, outcomes } = await tab(b, { ask: true });
    const { run, pending } = await startLogin(t);
    await pending;
    expect(results.map((r) => r.kind)).toEqual(['new']);
    expect(outcomes.map((o) => o.kind)).toEqual(['void']);
    expect(pageEvents(t)).toEqual([]);
    expect(names(t)).toContain('progress:wallet_new');
    expect((await notices(t, run)).map((x) => x.t)).toEqual(['leave', 'early_new', 'done']);
    await persisted(t);
  });

  it('records the key hasn’t confirmed yet (`on_chain`): the window’s “still loading” only; the page gets nothing', async () => {
    const { b } = world({ app: BOTH, state: 'on_chain' });
    const { t } = await tab(b, { ask: true });
    const { run, pending } = await startLogin(t);
    await pending;
    expect(pageEvents(t)).toEqual([]);
    expect(await notices(t, run)).toEqual([{ t: 'leave', banners: [] }, { t: 'early_found', lines: [] }, expect.objectContaining({ t: 'done' })]);
    await persisted(t);
  });
});

describe('never retried (D985): any page layer off, the page gets nothing; the window still shows', { retry: 0 }, () => {
  /** The port's events of one sign-in, each with its data's keys (the values differ between runs). */
  const shape = (t: Tab) => t.events.filter((e) => e.event !== 'ready' && e.event !== 'connected').map((e) => [e.event, e.event === 'loginProgress' ? (e.data as { stage: string }).stage : Object.keys((e.data ?? {}) as object).sort().join(',')]);

  it.each([
    ['the page didn’t ask', { app: BOTH, ask: false }],
    ['the env’s switch alone (the app’s setting off)', { app: ENV_ONLY, ask: true }],
    ['the app’s setting not exactly true', { app: { instantSignin: true, earlyAddresses: 'true' }, ask: true }],
    ['the SDK older than 0.6.0', { app: BOTH, ask: true, sdk: '0.5.3' }],
  ] as const)('%s: no unconfirmedAddresses, no part of an address before done; the window shows its lines', async (_n, o) => {
    const { b } = world({ app: o.app });
    const { t, outcomes } = await tab(b, { ask: o.ask, ...('sdk' in o ? { sdk: o.sdk } : {}) });
    if (o.ask) expect(t.replies.at(-1)?.result).toEqual({ enabled: false });
    const { run, pending } = await startLogin(t);
    await pending;
    expect(pageEvents(t)).toEqual([]);
    for (const a of traces(OWN)) expect(beforeDone(t)).not.toContain(a);
    expect(outcomes).toMatchObject([{ kind: 'confirmed', pageEnd: null }]);
    expect((await notices(t, run)).map((x) => x.t)).toEqual(['leave', 'early_found', 'early_confirmed', 'done']);
    // An SDK that predates the stages never hears them.
    if ('sdk' in o) expect(names(t).filter((e) => e.startsWith('progress:wallet_'))).toEqual([]);
    else expect(names(t)).toContain('progress:wallet_found');
    await persisted(t);
  });

  it('the API silent about instant sign-in (no `instantSignin: true`): not one extra request, port message or window notice', async () => {
    const plain = async (app: Record<string, unknown>) => {
      const { b, sent } = world({ app });
      // Pinned, not left to the machine's speed: the path meant here is "the window leaves" (`leave`, then `done`).
      // Two races decide it otherwise, both seen under load: the banners wait (1.5 s, warped to 1 ms by the test
      // timers) ending before the banners read answers, or the key arriving first (`leaveClosed`); either gives the
      // slot `early_discard`. So the banners wait is a manual one (60 s), and POST /v1/login is answered only once the
      // vault has written slot 2. And the relay's long-poll outlasts the window's answer, so every form makes the same
      // number of relay reads (the fake's 30 ms could end first and add an empty GET).
      b.backend.relayPollMs = 5_000;
      const { t, results } = await tab(b, { ask: true, popupWatch: { leaveBannersWaitMs: 60_000 } });
      const tabLogin = b.backend.overrides.get('/v1/login')!;
      let leaveSlot: string | null = null;
      b.backend.overrides.set('/v1/login', async (call) => {
        const until = Date.now() + 4_000;
        while (!(leaveSlot !== null && b.backend.relayWrites.includes(leaveSlot)) && Date.now() < until) await sleepReal(2);
        return tabLogin(call);
      });
      const { run, pending } = await startLogin(t);
      leaveSlot = followSlot(run.params.followKey as Uint8Array, 2).id;
      const reply = await pending;
      await persisted(t);
      await t.waitUntil(() => b.backend.count('/v1/wallets/record') === 1 && b.backend.count('/v1/vault/shares') === 1, 'the record and the share');
      return {
        reply: Object.keys(reply.result as object).sort(),
        enabled: t.replies.find((r) => (r.result as { enabled?: unknown } | undefined)?.enabled !== undefined)?.result,
        shape: shape(t),
        notices: (await notices(t, run)).map((x) => x.t),
        api: b.backend.calls.map((c) => `${c.method} ${c.path}`).sort(),
        fingerprintReads: b.backend.rpcCalls.filter((c) => c.params.method_name === 'get_wallet_fingerprints').length,
        early: [sent.length, results.length],
      };
    };
    const runs = [];
    for (const app of [{}, { earlyAddresses: true }, { instantSignin: 'true', earlyAddresses: true }, { instantSignin: false }]) runs.push(await plain(app));
    for (const r of runs) {
      expect(r.enabled).toEqual({ enabled: false });
      expect(r.notices).toEqual(['leave', 'done']);
      expect(r.fingerprintReads).toBe(0);
      expect(r.early).toEqual([0, 0]);
      expect(r.api.filter((p) => EARLY_ROUTES.some((e) => p.endsWith(e)))).toEqual([]);
      expect(r.shape.map(([e, d]) => `${e}:${d}`).filter((x) => x.includes('wallet_') || x.startsWith('unconfirmed'))).toEqual([]);
    }
    for (const r of runs.slice(1)) expect(r).toEqual(runs[0]);
  });

  it('the app switched off after the page asked: re-read before the send (env and app together), nothing sent', async () => {
    const { b } = world({ app: BOTH });
    const { t } = await tab(b, { ask: true });
    b.backend.app = { ...b.backend.app, instantSignin: undefined };
    t.browser.timers.advance(10_001);
    const { pending } = await startLogin(t);
    await pending;
    expect(pageEvents(t)).toEqual([]);
    for (const a of traces(OWN)) expect(beforeDone(t)).not.toContain(a);
    await persisted(t);
  });
});

describe('never retried (D985): the opt-in’s answer (`hana_unconfirmedAddresses`): the env’s switch and the app’s setting, fresh', { retry: 0 }, () => {
  /** A ready tab whose GET /v1/app says `app`; the vault's monotonic clock the test's when `fakePerf`. */
  async function optTab(app: Record<string, unknown>, o: { sdk?: string; fakePerf?: boolean } = {}): Promise<Tab> {
    const { b } = world({ app });
    const t = await readyTab(b, { googleJwk: g.jwk, env: ENV2, sdk: o.sdk ?? SDK, ...(o.fakePerf ? { fakePerf: true } : {}) });
    tabs.push(t);
    await t.waitUntil(() => b.backend.count('/v1/app') >= 1, 'the first read');
    await sleepReal(20);
    return t;
  }
  const ask = async (t: Tab) => (await t.request('hana_unconfirmedAddresses', { mode: 'read-only' })).result;

  it('enabled only with both switches exactly true and an SDK of 0.6.0 or later', async () => {
    for (const [app, sdk, enabled] of [
      [BOTH, SDK, true],
      [ENV_ONLY, SDK, false],
      [{ earlyAddresses: true }, SDK, false],
      [{ instantSignin: 'true', earlyAddresses: true }, SDK, false],
      [{ instantSignin: true, earlyAddresses: 1 }, SDK, false],
      [BOTH, '0.5.3', false],
    ] as const) {
      expect(await ask(await optTab(app, { sdk }))).toEqual({ enabled });
    }
  });

  it('an SDK too old says no at once, without reading the app’s setting', async () => {
    const t = await optTab(BOTH, { sdk: '0.5.3' });
    const before = t.browser.backend.count('/v1/app');
    t.browser.timers.advance(10_001);
    for (let i = 0; i < 3; i++) expect(await ask(t)).toEqual({ enabled: false });
    expect(t.browser.backend.count('/v1/app')).toBe(before);
  });

  it('a malformed opt-in is dropped, and doesn’t count as asking', async () => {
    const { b } = world({ app: BOTH });
    const { t } = await tab(b);
    t.port.postMessage({ v: 1, id: 'bad', method: 'hana_unconfirmedAddresses', params: { mode: 'full' } });
    await sleepReal(50);
    expect(t.replies.find((r) => r.id === 'bad')).toBeUndefined();
    const { pending } = await startLogin(t);
    await pending;
    expect(pageEvents(t)).toEqual([]);
    await persisted(t);
  });

  it('a page that keeps asking can’t make reads back to back: a fresh answer (yes or no) is kept for its 10 s', async () => {
    for (const app of [ENV_ONLY, BOTH]) {
      const t = await optTab(app, { fakePerf: true });
      const first = await ask(t);
      expect(first).toEqual({ enabled: app === BOTH });
      const reads = t.browser.backend.count('/v1/app');
      for (let i = 0; i < 5; i++) expect(await ask(t)).toEqual(first);
      expect(t.browser.backend.count('/v1/app')).toBe(reads);
      t.browser.timers.advance(10_001);
      await ask(t);
      expect(t.browser.backend.count('/v1/app')).toBe(reads + 1);
    }
  });

  it('failed reads: one re-read per 2 s at most, however often the page asks', async () => {
    const t = await optTab(BOTH, { fakePerf: true });
    t.browser.timers.advance(10_001);
    t.browser.backend.overrides.set('/v1/app', () => new Response('{}', { status: 503 }));
    const reads = t.browser.backend.count('/v1/app');
    for (let i = 0; i < 5; i++) expect(await ask(t)).toEqual({ enabled: false });
    expect(t.browser.backend.count('/v1/app')).toBe(reads + 1);
    t.browser.timers.advance(2_001);
    await ask(t);
    expect(t.browser.backend.count('/v1/app')).toBe(reads + 2);
  });

  it('answers out of order: an older read’s yes never overwrites a newer read’s no', async () => {
    const { b } = world({ app: ENV_ONLY });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let calls = 0;
    b.backend.overrides.set('/v1/app', async () => {
      calls += 1;
      if (calls !== 1) return undefined;
      await gate;
      b.backend.app = { ...b.backend.app, ...BOTH };
      return undefined;
    });
    const t = await readyTab(b, { googleJwk: g.jwk, env: ENV2, sdk: SDK });
    tabs.push(t);
    await t.waitUntil(() => calls >= 1, 'the first read');
    expect(await ask(t)).toEqual({ enabled: false });
    release();
    await t.waitUntil(() => b.backend.app.earlyAddresses === true, 'the older answer');
    await sleepReal(20);
    expect(await ask(t)).toEqual({ enabled: false });
  });

  it('the device clock set back: the monotonic clock still ages the answer, so it is read again before the send', async () => {
    const t2 = await optTab(BOTH, { fakePerf: true });
    expect(await ask(t2)).toEqual({ enabled: true });
    t2.browser.backend.app = { ...t2.browser.backend.app, earlyAddresses: false };
    t2.browser.timers.now -= 60_000;
    t2.browser.timers.perf += 10_001;
    expect(await ask(t2)).toEqual({ enabled: false });
  });

  it.each([
    ['503', () => new Response('{}', { status: 503 })],
    // The app lost its Google client while the page was open: the sign-in under way keeps the answer it started from.
    ['409 no_google_client', () => apiError(409, 'no_google_client')],
  ])('a failed re-read (%s) before the send counts as off: nothing sent', async (_, answer) => {
    const { b } = world({ app: BOTH });
    const { t } = await tab(b, { ask: true });
    t.browser.timers.advance(10_001);
    t.browser.backend.overrides.set('/v1/app', answer);
    const { pending } = await startLogin(t);
    await pending;
    expect(pageEvents(t)).toEqual([]);
    await persisted(t);
  });
});

describe('never retried: the settings read for the release starts when the token reaches the vault', { retry: 0 }, () => {
  /** The token for `run`, written to the relay (the sign-in's answer reaching the vault). */
  async function sendToken(t: Tab, run: LoginRun): Promise<void> {
    const token = await g.token(tokenClaims(run.params, {}, t.browser.timers.now));
    await t.browser.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: token, accessToken: 'ya29.test' } as RelayPayload);
  }
  /** The API's paths from call `from` up to (not including) the sign-in's /v1/login: everything the release could wait on. */
  function beforeLogin(t: Tab, from: number): string[] {
    const paths = t.browser.backend.calls.slice(from).map((c) => c.path);
    const at = paths.indexOf('/v1/login');
    return at < 0 ? paths : paths.slice(0, at);
  }
  /** Holds the sign-in's key (/v1/login's answer, through `tab`'s `until`) until `go`: a slow read then isn't lost to it. */
  function keyGate(): { wait: () => Promise<void>; go: () => void } {
    let go!: () => void;
    const gate = new Promise<void>((r) => (go = r));
    return { wait: () => gate, go };
  }
  /** GET /v1/app reads since call `from`. */
  const appReads = (b: Browser, from: number) => b.backend.calls.slice(from).filter((c) => c.path === '/v1/app').length;
  /**
   * Holds the next `n` GET /v1/app reads until released (each answered then from the backend's state at that moment,
   * or with `res`); later reads go through.
   */
  function holdAppReads(b: Browser, n = 1): { release(i: number, res?: Response): void } {
    const held: ((r: Response | undefined) => void)[] = [];
    let seen = 0;
    b.backend.overrides.set('/v1/app', () => {
      seen += 1;
      if (seen > n) return undefined;
      return new Promise<Response | undefined>((r) => held.push(r));
    });
    return { release: (i, res) => held[i]!(res) };
  }
  /** The early read is on its way and the sign-in has reached its chain step (/v1/login sent): the release is waiting. */
  async function atRelease(t: Tab, b: Browser, from: number): Promise<void> {
    await t.waitUntil(() => appReads(b, from) >= 1, 'the early read');
    await t.waitUntil(() => b.backend.calls.slice(from).some((c) => c.path === '/v1/login'), 'the chain step');
    await sleepReal(50);
  }
  /** Moves both of the vault's clocks without firing a timer (the sign-in's own timeouts stay where they were). */
  function age(t: Tab, ms: number): void {
    t.browser.timers.now += ms;
    t.browser.timers.perf += ms;
  }

  it('the user took a while at Google: the read starts with the token, before the lookup, and the release takes its answer with no read of its own', async () => {
    const { b } = world({ app: BOTH });
    const { t } = await tab(b, { ask: true, fakePerf: true });
    const pending = t.request('hana_login', { method: 'google' });
    const run = await popupHello(t);
    // The answer in hand is now 6 s old: still fresh, but less than EARLY_PRIME_LEFT_MS left.
    age(t, 6_000);
    const from = b.backend.calls.length;
    await sendToken(t, run);
    await pending;
    const paths = beforeLogin(t, from);
    expect(paths.filter((p) => p === '/v1/app')).toHaveLength(1);
    expect(paths.indexOf('/v1/app')).toBeLessThan(paths.indexOf('/v1/wallets/lookup'));
    // And none after it: the release (which may come after /v1/login left) read nothing of its own.
    expect(b.backend.calls.slice(from).filter((c) => c.path === '/v1/app')).toHaveLength(1);
    expect(pageEvents(t).map((e) => e.event)).toEqual(['unconfirmedAddresses', 'unconfirmedAddressesEnd']);
    expect(ends(t)).toEqual(['confirmed']);
    await persisted(t);
  });

  it('the early read, once answered, is the saved answer: the next sign-in, 10 s later, still re-reads at its start', async () => {
    const { b } = world({ app: BOTH });
    const { t } = await tab(b, { ask: true, fakePerf: true });
    const first = t.request('hana_login', { method: 'google' });
    const run = await popupHello(t);
    age(t, 6_000);
    await sendToken(t, run);
    await first;
    await persisted(t);
    age(t, 10_001);
    const from = b.backend.calls.length;
    const second = t.request('hana_login', { method: 'google' });
    second.catch(() => undefined);
    await popupHello(t);
    expect(b.backend.calls.slice(from).filter((c) => c.path === '/v1/app')).toHaveLength(1);
  });

  it('the early read in flight when a second sign-in starts: that sign-in reads nothing of its own beside it, and a third, 60 s later, still re-reads at its start', async () => {
    const { b } = world({ app: BOTH });
    const { t } = await tab(b, { ask: true, fakePerf: true });
    const first = t.request('hana_login', { method: 'google' });
    first.catch(() => undefined);
    const run = await popupHello(t);
    age(t, 10_001);
    const hold = holdAppReads(b, 2);
    const base = b.backend.count('/v1/app');
    await sendToken(t, run);
    await t.waitUntil(() => b.backend.count('/v1/app') === base + 1, 'the early read');
    const second = t.request('hana_login', { method: 'google' });
    second.catch(() => undefined);
    await popupHello(t);
    await sleepReal(30);
    // The second sign-in's start finds the early read on its way: no re-read beside it.
    expect(b.backend.count('/v1/app')).toBe(base + 1);
    hold.release(0);
    await sleepReal(30);
    b.backend.overrides.delete('/v1/app');
    await t.request('hana_cancelLogin');
    await sleepReal(30);
    age(t, 60_000);
    const from = b.backend.calls.length;
    const third = t.request('hana_login', { method: 'google' });
    third.catch(() => undefined);
    await popupHello(t);
    await sleepReal(30);
    expect(b.backend.calls.slice(from).filter((c) => c.path === '/v1/app')).toHaveLength(1);
  });

  it('the early read still on its way at the release, then fresh and on: sent once it lands, with that one read', async () => {
    const { b } = world({ app: BOTH });
    const key = keyGate();
    const { t } = await tab(b, { ask: true, fakePerf: true, until: key.wait });
    const pending = t.request('hana_login', { method: 'google' });
    const run = await popupHello(t);
    // Stale by the token: the release has to wait for the early read.
    age(t, 10_001);
    const hold = holdAppReads(b);
    const from = b.backend.calls.length;
    await sendToken(t, run);
    await atRelease(t, b, from);
    expect(pageEvents(t)).toEqual([]);
    hold.release(0);
    await t.waitUntil(() => pageEvents(t).length >= 1, 'the addresses');
    expect(appReads(b, from)).toBe(1);
    key.go();
    await pending;
    expect(pageEvents(t).map((e) => e.event)).toEqual(['unconfirmedAddresses', 'unconfirmedAddressesEnd']);
    await persisted(t);
  });

  it('the early read on its way at the release lands with early addresses off: nothing sent, no second read', async () => {
    const { b } = world({ app: BOTH });
    const key = keyGate();
    const { t } = await tab(b, { ask: true, fakePerf: true, until: key.wait });
    const pending = t.request('hana_login', { method: 'google' });
    const run = await popupHello(t);
    age(t, 10_001);
    const hold = holdAppReads(b);
    const from = b.backend.calls.length;
    await sendToken(t, run);
    await atRelease(t, b, from);
    b.backend.app = { ...b.backend.app, earlyAddresses: false };
    hold.release(0);
    await sleepReal(50);
    key.go();
    await pending;
    expect(pageEvents(t)).toEqual([]);
    for (const a of traces(OWN)) expect(beforeDone(t)).not.toContain(a);
    expect(appReads(b, from)).toBe(1);
    await persisted(t);
  });

  it('the early read on its way at the release fails: nothing sent (it counts as the re-read, so none follows at once)', async () => {
    const { b } = world({ app: BOTH });
    const key = keyGate();
    const { t } = await tab(b, { ask: true, fakePerf: true, until: key.wait });
    const pending = t.request('hana_login', { method: 'google' });
    const run = await popupHello(t);
    age(t, 10_001);
    const hold = holdAppReads(b);
    const from = b.backend.calls.length;
    await sendToken(t, run);
    await atRelease(t, b, from);
    hold.release(0, new Response('{}', { status: 503 }));
    await sleepReal(50);
    key.go();
    await pending;
    expect(pageEvents(t)).toEqual([]);
    for (const a of traces(OWN)) expect(beforeDone(t)).not.toContain(a);
    expect(appReads(b, from)).toBe(1);
    await persisted(t);
  });

  it('the early read lands after the clocks moved 10 s: 10 s old at the send, so read again first', async () => {
    const { b } = world({ app: BOTH });
    const key = keyGate();
    const { t } = await tab(b, { ask: true, fakePerf: true, until: key.wait });
    const pending = t.request('hana_login', { method: 'google' });
    const run = await popupHello(t);
    age(t, 10_001);
    const hold = holdAppReads(b);
    const from = b.backend.calls.length;
    await sendToken(t, run);
    await atRelease(t, b, from);
    age(t, 10_001);
    hold.release(0);
    await t.waitUntil(() => pageEvents(t).length >= 1, 'the addresses');
    expect(appReads(b, from)).toBe(2);
    key.go();
    await pending;
    await persisted(t);
  });

  it('the sign-in’s own answer has the page’s switch off: nothing is read at the token', async () => {
    const { b } = world({ app: ENV_ONLY });
    const { t } = await tab(b, { ask: true, fakePerf: true });
    const pending = t.request('hana_login', { method: 'google' });
    const run = await popupHello(t);
    age(t, 6_000);
    const from = b.backend.calls.length;
    await sendToken(t, run);
    await pending;
    expect(appReads(b, from)).toBe(0);
    expect(pageEvents(t)).toEqual([]);
    await persisted(t);
  });

  it('a sign-in’s own re-read on its way when the token arrives: no early read beside it; the release waits for it', async () => {
    const { b } = world({ app: BOTH });
    const key = keyGate();
    const { t } = await tab(b, { ask: true, fakePerf: true, until: key.wait });
    // Stale at the start: the sign-in re-reads (held here) and the token arrives while it is on its way.
    age(t, 10_001);
    const hold = holdAppReads(b);
    const from = b.backend.calls.length;
    const pending = t.request('hana_login', { method: 'google' });
    const run = await popupHello(t);
    await t.waitUntil(() => appReads(b, from) === 1, 'the start re-read');
    await sendToken(t, run);
    await atRelease(t, b, from);
    expect(appReads(b, from)).toBe(1);
    hold.release(0);
    await t.waitUntil(() => pageEvents(t).length >= 1, 'the addresses');
    expect(appReads(b, from)).toBe(1);
    key.go();
    await pending;
    await persisted(t);
  });

  it('an early read that lands after a newer read was saved is not saved: the next sign-in, 10 s later, still re-reads at its start', async () => {
    const { b } = world({ app: BOTH });
    const { t } = await tab(b, { ask: true, fakePerf: true });
    const first = t.request('hana_login', { method: 'google' });
    const run = await popupHello(t);
    age(t, 6_000);
    const hold = holdAppReads(b);
    const from = b.backend.calls.length;
    await sendToken(t, run);
    await t.waitUntil(() => appReads(b, from) === 1, 'the early read');
    // A newer read (the policy's) sent and answered while the early one is held.
    await t.vault['refreshPolicy']();
    expect(appReads(b, from)).toBe(2);
    hold.release(0);
    await first;
    await persisted(t);
    age(t, 10_001);
    const from2 = b.backend.calls.length;
    const third = t.request('hana_login', { method: 'google' });
    third.catch(() => undefined);
    await popupHello(t);
    await sleepReal(30);
    expect(appReads(b, from2)).toBe(1);
  });

  it('an answer that stays fresh past the release: no read at all, and the addresses go at once', async () => {
    const { b } = world({ app: BOTH });
    const { t } = await tab(b, { ask: true, fakePerf: true });
    const pending = t.request('hana_login', { method: 'google' });
    const run = await popupHello(t);
    const from = b.backend.calls.length;
    await sendToken(t, run);
    await pending;
    expect(b.backend.calls.slice(from).filter((c) => c.path === '/v1/app')).toEqual([]);
    expect(pageEvents(t).map((e) => e.event)).toEqual(['unconfirmedAddresses', 'unconfirmedAddressesEnd']);
    await persisted(t);
  });

  it('a page that never asked: nothing is read early', async () => {
    const { b } = world({ app: BOTH });
    const { t } = await tab(b, { fakePerf: true });
    const pending = t.request('hana_login', { method: 'google' });
    const run = await popupHello(t);
    age(t, 6_000);
    const from = b.backend.calls.length;
    await sendToken(t, run);
    await pending;
    expect(beforeLogin(t, from)).not.toContain('/v1/app');
    expect(pageEvents(t)).toEqual([]);
    await persisted(t);
  });

  it('the early read is 10 s old or more at the release: read again before the send, as before', async () => {
    const { b } = world({ app: BOTH });
    const { t } = await tab(b, { ask: true, fakePerf: true });
    // The lookup answers only once the test lets it, after the early read has landed and aged.
    let letLookup!: () => void;
    const lookupGate = new Promise<void>((r) => (letLookup = r));
    const lookup = b.backend.overrides.get('/v1/wallets/lookup')!;
    b.backend.overrides.set('/v1/wallets/lookup', async (call) => {
      await lookupGate;
      return lookup(call);
    });
    const pending = t.request('hana_login', { method: 'google' });
    const run = await popupHello(t);
    age(t, 6_000);
    const from = b.backend.calls.length;
    const reads = b.backend.count('/v1/app');
    await sendToken(t, run);
    await t.waitUntil(() => b.backend.count('/v1/wallets/lookup') === 1, 'the lookup');
    expect(b.backend.count('/v1/app')).toBe(reads + 1);
    await sleepReal(20);
    age(t, 10_001);
    letLookup();
    // The sign-in's /v1/login has left by now (it doesn't wait for the lookup): the reads up to the send are counted.
    await t.waitUntil(() => pageEvents(t).length >= 1, 'the addresses');
    expect(b.backend.calls.slice(from).filter((c) => c.path === '/v1/app')).toHaveLength(2);
    await pending;
    expect(pageEvents(t).map((e) => e.event)).toEqual(['unconfirmedAddresses', 'unconfirmedAddressesEnd']);
    await persisted(t);
  });

  it('the early read says the app turned early addresses off: nothing sent, and no second read', async () => {
    const { b } = world({ app: BOTH });
    const { t } = await tab(b, { ask: true, fakePerf: true });
    const pending = t.request('hana_login', { method: 'google' });
    const run = await popupHello(t);
    age(t, 6_000);
    b.backend.app = { ...b.backend.app, earlyAddresses: false };
    const from = b.backend.calls.length;
    await sendToken(t, run);
    await pending;
    expect(beforeLogin(t, from).filter((p) => p === '/v1/app')).toHaveLength(1);
    expect(pageEvents(t)).toEqual([]);
    for (const a of traces(OWN)) expect(beforeDone(t)).not.toContain(a);
    await persisted(t);
  });

  it('every read failing (the early one and the release’s own): nothing sent', async () => {
    const { b } = world({ app: BOTH });
    const { t } = await tab(b, { ask: true, fakePerf: true });
    const pending = t.request('hana_login', { method: 'google' });
    const run = await popupHello(t);
    // The answer in hand is stale by the token, so only a read could make it fresh.
    age(t, 10_001);
    b.backend.overrides.set('/v1/app', () => new Response('{}', { status: 503 }));
    const from = b.backend.calls.length;
    await sendToken(t, run);
    await pending;
    expect(beforeLogin(t, from).filter((p) => p === '/v1/app').length).toBeGreaterThanOrEqual(1);
    expect(pageEvents(t)).toEqual([]);
    for (const a of traces(OWN)) expect(beforeDone(t)).not.toContain(a);
    await persisted(t);
  });
});

describe('never retried: the lookup’s timings (pk_test_ apps)', { retry: 0 }, () => {
  const LOOKUP_SERVER = { totalMs: 400, phases: { app: 10, ipLimit: 2, tokenCheck: 30, budgets: 120, standing: 200, rowsRead: 25, record: 12, checks: 40, path: 210, rows: 30 } };

  it('the round trip and the API’s phases, grouped, in the reply’s timings; numbers only', async () => {
    const { b } = world({ app: BOTH });
    const lookup = b.backend.overrides.get('/v1/wallets/lookup')!;
    b.backend.overrides.set('/v1/wallets/lookup', async (call) => {
      const res = (await lookup(call)) as Response;
      return json(200, { ...((await res.json()) as object), timings: LOOKUP_SERVER });
    });
    const { t } = await tab(b, { ask: true });
    const { pending } = await startLogin(t);
    const out = await pending;
    const timings = (out.result as { timings: Record<string, number> }).timings;
    expect(timings).toMatchObject({
      lookupServer: 400,
      lookupServerGate: 10,
      lookupServerLimits: 2,
      lookupServerToken: 30,
      lookupServerBudgets: 120,
      lookupServerChain: 200,
      lookupServerReads: 25,
      lookupServerInsert: 12,
    });
    expect(timings.lookupRtt).toBeGreaterThanOrEqual(0);
    expect(isTimings(timings)).toBe(true);
    for (const a of traces(OWN)) expect(JSON.stringify(timings)).not.toContain(a);
    await persisted(t);
  });

  it('an API that sends none (a pk_live_ app’s wallet answer): the round trip alone', async () => {
    const { b } = world({ app: BOTH });
    const { t } = await tab(b, { ask: true });
    const { pending } = await startLogin(t);
    const out = await pending;
    const timings = (out.result as { timings: Record<string, number> }).timings;
    expect(timings.lookupRtt).toBeGreaterThanOrEqual(0);
    expect(Object.keys(timings).filter((k) => k.startsWith('lookupServer'))).toEqual([]);
    await persisted(t);
  });
});

describe('never retried (D985): a mismatch, a failure, a newer sign-in', { retry: 0 }, () => {
  it('records of another wallet the page was sent: the sign-in stops (`wallet_check_failed`); discard before the error; the window drops the lines at once, then shows the stop', async () => {
    const { b, sent } = world({ app: BOTH, recorded: OTHER });
    const { t, outcomes } = await tab(b, { ask: true });
    const { run, pending } = await startLogin(t);
    const reply = await pending;
    expect((reply.error as { code: string }).code).toBe('wallet_check_failed');
    expect(outcomes).toMatchObject([{ kind: 'mismatch', refuse: true, pageEnd: 'discard' }]);
    expect(pageEvents(t).map((e) => e.event)).toEqual(['unconfirmedAddresses', 'unconfirmedAddressesEnd']);
    expect(ends(t)).toEqual(['discard']);
    const replyAt = t.portMessages.findIndex((m) => (m as { id?: string }).id === reply.id);
    const endAt = t.portMessages.findIndex((m) => (m as { event?: string }).event === 'unconfirmedAddressesEnd');
    expect(endAt).toBeGreaterThanOrEqual(0);
    expect(endAt).toBeLessThan(replyAt);
    const ns = await notices(t, run);
    expect(ns.map((x) => x.t)).toEqual(['leave', 'early_found', 'early_discard', 'stop']);
    expect(ns.at(-1)).toMatchObject({ t: 'stop', code: 'wallet_check_failed' });
    expect(names(t)).not.toContain('progress:done');
    // The reports went first: the withdrawal (key's own address) and the discard.
    expect(sent.map((s) => s.path).sort()).toEqual(['/v1/wallets/early-addresses/discarded', '/v1/wallets/fingerprints/withdraw', '/v1/wallets/fingerprints/withdraw', '/v1/wallets/fingerprints/withdraw', '/v1/wallets/lookup']);
  });

  it('records of another wallet only the window showed: the sign-in finishes; the key’s own lines replace them', async () => {
    const { b } = world({ app: ENV_ONLY, recorded: OTHER });
    const { t } = await tab(b, { ask: true });
    const { run, pending } = await startLogin(t);
    const reply = await pending;
    expect((reply.result as { addresses: unknown }).addresses).toMatchObject(OWN);
    expect(pageEvents(t)).toEqual([]);
    const ns = await notices(t, run);
    expect(ns.map((x) => x.t)).toEqual(['leave', 'early_found', 'early_confirmed', 'done']);
    expect((ns[1] as { lines: unknown }).lines).toEqual(lines(OTHER));
    expect((ns[2] as { lines: unknown }).lines).toEqual(lines(OWN));
    await persisted(t);
  });

  it('a sign-in that fails after the page had them: discard before the error, exactly once', async () => {
    const { b } = world({ app: BOTH });
    const { t } = await tab(b, { ask: true });
    t.browser.backend.overrides.set('/v1/login', async () => {
      await t.waitUntil(() => t.events.some((e) => e.event === 'unconfirmedAddresses'), 'the page’s addresses');
      return json(502, { error: 'derive_failed', code: 'derive_failed', requestId: 'rq' });
    });
    const { run, pending } = await startLogin(t);
    const reply = await pending;
    expect(reply.error).toBeDefined();
    expect(ends(t)).toEqual(['discard']);
    const replyAt = t.portMessages.findIndex((m) => (m as { id?: string }).id === reply.id);
    const endAt = t.portMessages.findIndex((m) => (m as { event?: string }).event === 'unconfirmedAddressesEnd');
    expect(endAt).toBeLessThan(replyAt);
    const ns = await notices(t, run);
    expect(ns.at(-1)?.t).toBe('stop');
  });

  it('a newer sign-in: the first one’s addresses are discarded before anything of the new one', async () => {
    const { b } = world({ app: BOTH });
    const { t } = await tab(b, { ask: true });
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
    expect(ends(t)).toEqual(['discard']);
    release();
    expect((await first.pending).error).toBeDefined();
    await t.request('hana_cancelLogin');
    await second;
    expect(ends(t)).toEqual(['discard']);
  }, 20_000);

  it('“Continue signing in” with the window blocked (offerContinue’s abort): no early request, nothing to the page, no end needed', async () => {
    const { b, sent } = world({ app: BOTH });
    const { t, results, outcomes, works } = await tab(b, { ask: true });
    // The first sign-in's transaction was replayed first: session_consumed, and the vault offers "Continue signing in".
    b.backend.overrides.set('/v1/login', (call) => {
      b.backend.createSession(call.body as Record<string, unknown>, true);
      return Promise.resolve(apiError(422, 'contract_rejected', { reason: 'session_key_in_use', nearTx: null }));
    });
    const { pending } = await startLogin(t);
    expect((await pending).error?.code).toBe('session_consumed');
    await t.waitUntil(() => t.launcher.label === 'Continue signing in', 'the launcher');
    // The first sign-in's early work (its reports to the API) settled before the count: a fixed 50 ms let one land
    // after it on a loaded machine.
    await idle(works);
    const before = { sent: sent.length, results: results.length, outcomes: outcomes.length, page: pageEvents(t).length, events: t.events.length, lookups: b.backend.count('/v1/wallets/lookup'), opened: t.opened.length };
    t.blockPopups = true;
    t.launcher.click();
    await t.waitUntil(() => t.launcher.label === 'Continue signing in', 'offered again');
    // A moment for anything that should not happen (a negative window: it can only miss, never fail by chance), then
    // whatever early work began settled.
    await sleepReal(50);
    await idle(works);
    expect(t.opened.length).toBe(before.opened);
    expect({ sent: sent.length, results: results.length, outcomes: outcomes.length, page: pageEvents(t).length, lookups: b.backend.count('/v1/wallets/lookup') }).toEqual({ sent: before.sent, results: before.results, outcomes: before.outcomes, page: before.page, lookups: before.lookups });
    // An end is owed only for addresses that were sent: every one sent so far has had its one end.
    const starts = t.events.filter((e) => e.event === 'unconfirmedAddresses').length;
    expect(ends(t)).toHaveLength(starts);
  });

  /** A sign-in past the point the page got addresses, its /v1/login held until `release`. */
  async function stuckAfterSend() {
    const { b } = world({ app: BOTH });
    const { t, outcomes } = await tab(b, { ask: true });
    let release!: () => void;
    const held = new Promise<undefined>((r) => (release = () => r(undefined)));
    const { run, pending } = await startLogin(t);
    pending.catch(() => undefined);
    b.backend.overrides.set('/v1/login', () => held);
    await t.waitUntil(() => t.events.some((e) => e.event === 'unconfirmedAddresses'), 'the addresses');
    return { b, t, run, pending, outcomes, release };
  }

  // Each `end` gives back the request it started (or nothing): the test settles it before it ends. A cancel or a
  // sign-out answers only after its own work, which a loaded machine can leave unfinished at the test's last line; the
  // harness then fails the run with "The tab closed (its test ended) still waiting for reply to …" (as early-login's).
  type Stuck = Awaited<ReturnType<typeof stuckAfterSend>>;
  for (const [name, end, code] of [
    ['the user cancels', (s: Stuck): Promise<unknown> | void => s.t.request('hana_cancelLogin'), 'login_cancelled'],
    ['a logout', (s: Stuck): Promise<unknown> | void => s.t.request('hana_logout'), 'login_cancelled'],
    ['the time limit', (s: Stuck): Promise<unknown> | void => s.b.timers.advance(LOGIN_PENDING_MS), 'login_timeout'],
    ['the vault’s page going away (pagehide)', (s: Stuck): Promise<unknown> | void => s.t.pageHide(), null],
  ] as const) {
    it(`${name} after the page had them: exactly one discard; the window back to the plain wait`, async () => {
      const s = await stuckAfterSend();
      const started = end(s);
      await s.t.waitUntil(() => ends(s.t).length > 0, 'the end');
      expect(ends(s.t)).toEqual(['discard']);
      expect(s.outcomes.map((o) => o.kind)).toEqual(['void']);
      if (code === null) {
        // The sign-in itself isn't ended by pagehide: cancel it to settle the reply.
        await s.t.request('hana_cancelLogin');
      }
      s.release();
      const reply = await s.pending;
      expect(reply.error?.code).toBe(code ?? 'login_cancelled');
      // Nothing more after it, whatever else ends.
      s.t.pageHide();
      await s.t.request('hana_cancelLogin');
      // The request that ended it has its answer before the test ends (see above).
      await started;
      await sleepReal(30);
      expect(ends(s.t)).toEqual(['discard']);
      const ns = await notices(s.t, s.run);
      expect(ns[1]?.t).toBe('early_found');
      expect(ns.slice(2, -1).map((x) => x.t)).toEqual(['early_discard']);
    });
  }
});

describe('never retried (D985): the refusal bounded, the window never left behind a lost notice (D982 piece 8)', { retry: 0 }, () => {
  /** A Google sign-in like `startLogin`, with `beforeToken` run once the window's channel is known (before the token). */
  async function startWith(t: Tab, beforeToken: (run: LoginRun) => void): Promise<{ run: LoginRun; pending: ReturnType<Tab['request']> }> {
    const pending = t.request('hana_login', { method: 'google' });
    const run = await popupHello(t);
    beforeToken(run);
    const token = await g.token(tokenClaims(run.params, {}, t.browser.timers.now));
    await t.browser.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: token, accessToken: 'ya29.test' } as RelayPayload);
    return { run, pending };
  }

  it('a revocation that never settles: the key zeroed before any wait; the failure and the stop within EARLY_REVOKE_WAIT_MS; the request aborted; one background retry, bounded too', async () => {
    const { b, sent } = world({ app: BOTH, recorded: OTHER });
    const { t } = await tab(b, { ask: true });
    const revokes: ApiCall[] = [];
    b.backend.overrides.set('/v1/sessions/revoke', (call) => {
      revokes.push(call);
      return new Promise<undefined>(() => undefined); // never settles, even when aborted
    });
    // The key, checked when the first report reaches the API (the refusal's first wait) and at the revocation.
    const zeroedAt: boolean[] = [];
    const from = prks.length;
    const isZero = () => prks.length > from && prks.slice(from).every((k) => k.every((x) => x === 0));
    const withdraw = b.backend.overrides.get('/v1/wallets/fingerprints/withdraw')!;
    b.backend.overrides.set('/v1/wallets/fingerprints/withdraw', (call) => {
      zeroedAt.push(isZero());
      return withdraw(call);
    });
    const { run, pending } = await startLogin(t);
    let answered = false;
    void pending.then(() => (answered = true));
    await t.waitUntil(() => revokes.length === 1, 'the revocation');
    zeroedAt.push(isZero());
    expect(zeroedAt.length).toBeGreaterThan(1);
    expect(zeroedAt.every(Boolean)).toBe(true);
    // Held by the revocation alone: no answer, no stop yet.
    await sleepReal(50);
    expect(answered).toBe(false);
    expect(revokes[0]!.signal?.aborted).toBe(false);
    b.timers.advance(EARLY_REVOKE_WAIT_MS);
    const reply = await pending;
    expect((reply.error as { code: string }).code).toBe('wallet_check_failed');
    expect(revokes[0]!.signal?.aborted).toBe(true);
    const ns = await notices(t, run);
    expect(ns.map((x) => x.t)).toEqual(['leave', 'early_found', 'early_discard', 'stop']);
    expect(ns.at(-1)).toMatchObject({ t: 'stop', code: 'wallet_check_failed' });
    // The background retry (EARLY_REVOKE_RETRY_MS later; the test clock runs it at once): once, bounded as well.
    expect(EARLY_REVOKE_RETRY_MS).toBeLessThan(EARLY_REVOKE_WAIT_MS);
    await t.waitUntil(() => revokes.length === 2, 'the background retry');
    b.timers.advance(EARLY_REVOKE_WAIT_MS);
    expect(revokes[1]!.signal?.aborted).toBe(true);
    b.timers.advance(10 * EARLY_REVOKE_WAIT_MS);
    await sleepReal(50);
    expect(revokes).toHaveLength(2);
    expect(sent.filter((s) => s.path === '/v1/wallets/fingerprints/withdraw').length).toBeGreaterThan(0);
  });

  for (const [name, app, recorded, last] of [
    ['a sign-in that finishes', BOTH, OWN, 'done'],
    ['a refused sign-in', BOTH, OTHER, 'stop'],
  ] as const) {
    it(`${name}: early_found’s three tries all fail; its slot is written again (early_discard), so the window reaches the ${last}; shownInWindow false`, async () => {
      const { b, sent } = world({ app, recorded });
      // The key comes after early_found's third failed try, as a real derivation's seconds would let it: a key first
      // ends the tries (a fixed 30 ms hold left that to the machine's speed).
      let thirdFailed!: () => void;
      const third = new Promise<void>((r) => (thirdFailed = r));
      const { t } = await tab(b, { ask: true, until: () => third });
      let found: string | null = null;
      let failed = 0;
      b.backend.overrides.set('/v1/login-relay', (call) => {
        if (found && isRelayCall(call, found, 'POST') && failed < 3) {
          failed += 1;
          if (failed === 3) thirdFailed();
          return Promise.resolve(apiError(503, 'unavailable'));
        }
        return undefined;
      });
      const { run, pending } = await startWith(t, (r) => void (found = followSlot(r.params.followKey as Uint8Array, 4).id));
      const reply = await pending;
      if (last === 'done') expect((reply.result as { addresses: unknown }).addresses).toMatchObject(OWN);
      else expect((reply.error as { code: string }).code).toBe('wallet_check_failed');
      expect(failed).toBe(3);
      const ns = await notices(t, run);
      expect(ns[1]).toEqual({ t: 'early_discard' });
      expect(ns.at(-1)?.t).toBe(last);
      if (last === 'stop') {
        expect(ns.at(-1)).toMatchObject({ code: 'wallet_check_failed' });
        expect(sent.filter((s) => s.path === '/v1/wallets/fingerprints/withdraw').map((s) => s.body.shownInWindow)).toEqual([false, false, false]);
      }
    });
  }

  it('a lost early_found whose rewrite hangs too: the sign-in’s answer never waits on it; the rewrite tried once, after EARLY_HOLE_WAIT_MS', async () => {
    const { b } = world({ app: BOTH });
    const { t } = await tab(b, { ask: true });
    let found: string | null = null;
    let writes = 0;
    b.backend.overrides.set('/v1/login-relay', (call) => {
      if (found && isRelayCall(call, found, 'POST')) {
        writes += 1;
        return new Promise<undefined>(() => undefined); // hangs: neither the write nor its rewrite ever lands
      }
      return undefined;
    });
    const { pending } = await startWith(t, (r) => void (found = followSlot(r.params.followKey as Uint8Array, 4).id));
    // The sign-in's answer doesn't wait for the window's slots.
    expect((await pending).result).toBeDefined();
    expect(writes).toBe(1);
    b.timers.advance(EARLY_HOLE_WAIT_MS);
    await t.waitUntil(() => writes === 2, 'the rewrite');
    b.timers.advance(EARLY_HOLE_WAIT_MS);
    await sleepReal(30);
    expect(writes).toBe(2);
  });
});

// Quiet sign-in piece 3 (D1009) removed D990 step 1b, the card's shortened lines. The tests that held the lines (each
// chain's shortened address with "Still loading", then the key's own, "Creating your wallet…") were deleted with that
// code; what is held here instead is that no line, and nothing of an address, reaches the card or the page from the
// early check, for an old SDK's one-line card and a new SDK's quiet one, and what a mismatch does now.
describe('never retried (D1009 piece 3): the card after the window has left draws no address, whatever the early check found', { retry: 0 }, () => {
  const QUIET = '0.7.0';
  /** The window's `leave` (slot 2, read without taking it), then its `left`: the wallet is loading with no window. */
  async function leaves(t: Tab, run: LoginRun, quiet = false): Promise<void> {
    const { id } = followSlot(run.params.followKey as Uint8Array, 2);
    await t.waitUntil(() => t.browser.backend.relay.has(id), 'the leave notice');
    t.dispatch({ data: { v: 1, t: 'hana:auth-progress', stage: 'left' }, origin: ENV2.authOrigin, source: run.popup });
    if (!quiet) await waitLauncher(t, CARD_TEXT.loading);
  }
  /** /v1/login held until `release()` (replacing tab()'s own hold): the window leaves first. */
  function hold(b: Browser): () => void {
    let open!: () => void;
    const gate = new Promise<undefined>((r) => (open = () => r(undefined)));
    b.backend.overrides.set('/v1/login', () => gate);
    return open;
  }
  /** Every `ui` and `launcherKind` event the page got, as text: fixed words only, never an address or a part of one. */
  const launcherEvents = (t: Tab) => JSON.stringify(t.portMessages.filter((m) => ['ui', 'launcherKind'].includes((m as { event?: string }).event ?? '')));
  /** Every card drawn so far is a state, a heading and at most a button. */
  const wordsOnly = (t: Tab) => t.launcher.cards.every((c) => Object.keys(c).every((k) => ['state', 'heading', 'button'].includes(k)));

  for (const [label, states] of [
    ['three confirmed records', {}],
    ['two (the third’s record not confirmed yet)', { near: 'on_chain' }],
    ['one', { stellar: 'on_chain', near: 'on_chain' }],
  ] as const) {
    it(`an old SDK, ${label}: the one line “Loading your wallet…” and nothing else, before the key and after; it just hides`, async () => {
      const { b } = world({ app: ENV_ONLY, states });
      const { t, results, outcomes } = await tab(b);
      const release = hold(b);
      const { run, pending } = await startLogin(t);
      await leaves(t, run);
      await t.waitUntil(() => results.length === 1, 'the check’s result');
      await sleepReal(20);
      expect(t.launcher.card).toEqual({ state: 'loading', heading: CARD_TEXT.loading });
      for (const a of traces(OWN)) expect(beforeDone(t) + JSON.stringify(t.parent.posted)).not.toContain(a);
      release();
      expect((await pending).error).toBeUndefined();
      expect(outcomes).toMatchObject([{ kind: 'confirmed' }]);
      await waitLauncher(t, null);
      expect(t.launcher.cards).toEqual([{ state: 'loading', heading: CARD_TEXT.loading }]);
      expect(wordsOnly(t)).toBe(true);
      for (const a of traces(OWN)) expect(launcherEvents(t) + JSON.stringify(t.launcher.cards)).not.toContain(a);
    });
  }

  it('a new SDK, three confirmed records: nothing is drawn and the page hears no launcher event at all', async () => {
    const { b } = world({ app: ENV_ONLY });
    const { t, results, outcomes } = await tab(b, { sdk: QUIET });
    const release = hold(b);
    const { run, pending } = await startLogin(t);
    await leaves(t, run, true);
    await t.waitUntil(() => results.length === 1, 'the check’s result');
    await sleepReal(20);
    expect(t.launcher.label).toBeNull();
    release();
    expect((await pending).error).toBeUndefined();
    expect(outcomes).toMatchObject([{ kind: 'confirmed' }]);
    expect(t.launcher.cards).toEqual([]);
    expect(launcherEvents(t)).toBe('[]');
  });

  it('the env’s switch off (the API silent): the one line, and not one extra request', async () => {
    const { b, sent } = world({});
    const { t } = await tab(b);
    const release = hold(b);
    const { run, pending } = await startLogin(t);
    await leaves(t, run);
    release();
    expect((await pending).error).toBeUndefined();
    expect(wordsOnly(t)).toBe(true);
    expect(sent).toEqual([]);
  });

  it('a first sign-in: the same one line (“Creating your wallet…” is gone)', async () => {
    const { b } = world({ app: ENV_ONLY, fresh: true });
    const { t } = await tab(b);
    const release = hold(b);
    const { run, pending } = await startLogin(t);
    await leaves(t, run);
    expect(t.launcher.card).toEqual({ state: 'loading', heading: CARD_TEXT.loading });
    release();
    expect((await pending).error).toBeUndefined();
    expect(t.launcher.cards).toEqual([{ state: 'loading', heading: CARD_TEXT.loading }]);
  });

  for (const sdk of [SDK, QUIET]) {
    it(`SDK ${sdk}: a record that differs from the key, nothing sent to the page: the sign-in finishes (only a page that was sent addresses is stopped); the withdrawals still fire, each saying not sent`, async () => {
      const { b, sent } = world({ app: ENV_ONLY, recorded: OTHER });
      const { t, results, outcomes } = await tab(b, { sdk });
      const release = hold(b);
      const { run, pending } = await startLogin(t);
      await leaves(t, run, sdk === QUIET);
      // The check's result is let through before the key (else the comparison is the late one, with no outcome told).
      await t.waitUntil(() => results.length === 1, 'the check’s result');
      release();
      const reply = await pending;
      expect((reply.result as { addresses: unknown }).addresses).toMatchObject(OWN);
      expect(outcomes).toMatchObject([{ kind: 'mismatch', refuse: false }]);
      await t.waitUntil(() => sent.filter((x) => x.path === '/v1/wallets/fingerprints/withdraw').length === 3, 'the withdrawals');
      expect(sent.filter((x) => x.path === '/v1/wallets/fingerprints/withdraw').map((x) => x.body.sentToPage)).toEqual([false, false, false]);
      expect(sent.some((x) => x.path === '/v1/wallets/early-addresses/discarded')).toBe(false);
      expect(wordsOnly(t)).toBe(true);
      for (const a of [...traces(OWN), ...traces(OTHER)]) expect(launcherEvents(t) + JSON.stringify(t.launcher.cards)).not.toContain(a);
    });

    it(`SDK ${sdk}: the page was sent a differing address (every layer on): the sign-in stops; the card says “Sign-in stopped.” with “Sign in again”; login() has the full words`, async () => {
      const { b, sent } = world({ app: BOTH, recorded: OTHER });
      const { t } = await tab(b, { ask: true, sdk });
      const release = hold(b);
      const { run, pending } = await startLogin(t);
      await leaves(t, run, sdk === QUIET);
      await t.waitUntil(() => pageEvents(t).length === 1, 'the page’s addresses');
      release();
      const reply = await pending;
      expect(reply.error).toMatchObject({ code: 'wallet_check_failed', message: 'Sign-in stopped. We stopped it to keep your wallet safe. No money was moved.' });
      await waitLauncher(t, 'Sign-in stopped');
      expect(t.launcher.card).toEqual({ state: 'stopped', heading: 'Sign-in stopped.', button: 'Sign in again' });
      expect(t.launcher.clickable).toBe(true);
      // The withdrawals fire here too, each saying it was sent; and the discard report.
      expect(sent.filter((x) => x.path === '/v1/wallets/fingerprints/withdraw').map((x) => x.body.sentToPage)).toEqual([true, true, true]);
      expect(sent.filter((x) => x.path === '/v1/wallets/early-addresses/discarded').map((x) => x.body.reason)).toEqual(['mismatch']);
      expect(t.opened).toHaveLength(0);
      t.launcher.click();
      expect(t.opened).toHaveLength(1);
    });
  }

  it('`shownInWindow` is the window’s alone: a sign-in whose window stayed and got the lines says shown; one whose window had gone before the check answered says not shown, card or no card', async () => {
    // The window stays (it never leaves before the key): its early notice carried the lines. The key comes once that
    // notice has landed in the window's slot (what `shownInWindow` counts), as a real derivation's seconds would let it.
    const stay = world({ app: ENV_ONLY, recorded: OTHER });
    let found: string | null = null;
    const s = await tab(stay.b, { until: () => s.t.waitUntil(() => found !== null && stay.b.backend.relay.has(found), 'the early notice in the window') });
    const first = await startLogin(s.t);
    found = followSlot(first.run.params.followKey as Uint8Array, 4).id;
    expect((await first.pending).error).toBeUndefined();
    expect(s.t.launcher.cards).toEqual([]);
    await s.t.waitUntil(() => stay.sent.filter((x) => x.path === '/v1/wallets/fingerprints/withdraw').length === 3, 'the withdrawals');
    const shownStayed = stay.sent.filter((x) => x.path === '/v1/wallets/fingerprints/withdraw').map((x) => x.body.shownInWindow);
    // The window left before the lookup answered: nothing of the check was ever on a screen (the card draws no line).
    const gone = world({ app: ENV_ONLY, recorded: OTHER });
    let answer!: () => void;
    const lookedUp = new Promise<void>((r) => (answer = r));
    const lookup = gone.b.backend.overrides.get('/v1/wallets/lookup')!;
    gone.b.backend.overrides.set('/v1/wallets/lookup', async (call) => (await lookedUp, lookup(call)));
    const g2 = await tab(gone.b);
    const release = hold(gone.b);
    const second = await startLogin(g2.t);
    await leaves(g2.t, second.run);
    answer();
    await g2.t.waitUntil(() => g2.results.length === 1, 'the check’s result');
    await sleepReal(20);
    expect(g2.t.launcher.card).toEqual({ state: 'loading', heading: CARD_TEXT.loading });
    release();
    expect((await second.pending).error).toBeUndefined();
    await g2.t.waitUntil(() => gone.sent.filter((x) => x.path === '/v1/wallets/fingerprints/withdraw').length === 3, 'the withdrawals');
    expect(gone.sent.filter((x) => x.path === '/v1/wallets/fingerprints/withdraw').map((x) => x.body.shownInWindow)).toEqual([false, false, false]);
    expect(shownStayed).toEqual([true, true, true]);
  });
});
