// Instant sign-in step 2 (D992) through the whole vault: this browser's saved copy. A full sign-in that finished
// writes the short forms of the wallet's addresses into the vault's record store; the next full sign-in of the same
// identity from this browser shows them with the card (and in the window while it stays), marked "Still loading",
// from the sign-in's `chain` step until the key replaces them. What is held here:
// - written only after `done`, only with the env's instant sign-in switch on, only by an app that keeps the wallet on
//   the device, and never a full address, a path or a `sub`;
// - shown only to the same identity, only shortened, never to the partner's page in any message;
// - forgotten at a sign-out (here, in another tab, or said by the API); kept when the session merely ran out or a
//   newer sign-in replaced it;
// - a wrong, old, garbled or planted entry costs at most a wrong short line until the key, then it is replaced;
// - storage that fails or is absent changes nothing of the sign-in.
// Every test here checks an ordering or a guard: never retried.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { type FollowNotice, ckdAppId, ckdKeyHash, decryptCkd, decryptRelayValue, deriveWalletAddresses, extractPrk, followSlot, identityKey, identityKeyHex, isFollowNotice, newAppKey, shortWalletAddress } from '@hana-id/core';
import type { RelayPayload } from '@hana-id/core';
import { FINGERPRINT_CHAINS, type FingerprintChain, walletFingerprint } from '@hana-id/core/wallet-fingerprint';
import type { HanaEnv } from '../../src/hana-env.ts';
import { EARLY_MARKS } from '../../src/vault/early-signin.ts';
import {
  ASK_AGAIN_MAX_AGE_MS,
  type AskAgainRecord,
  DERIVATION_VERSION,
  type RecordStore,
  type RecordV1,
  type SavedLinesRecord,
  askAgainKey,
  openRecordStore,
  parseAskAgain,
  recordKey,
  rootPinKey,
  savedLinesKey,
  savedLinesPrefix,
} from '../../src/vault/record.ts';
import { SAVED_COPY_MAX_AGE_MS, SAVED_COPY_MAX_IDENTITIES, type SavedCopyBinding, openSavedCopy, parseSavedLines, sealSavedCopy } from '../../src/vault/saved-lines.ts';
import { CARD_COPY_MARK, CARD_FAILED_MS, CARD_TEXT } from '../../src/vault/signin-card.ts';
import { COPY_WARNING_MAX_AGE_MS } from '../../src/vault/copy-warning.ts';
import { ASK_AGAIN_CLOCK_LEEWAY_MS, RECORD_GONE_EXPIRY_MARGIN_MS, SIGNED_OUT_ASK_COUNTER, type VaultOptions } from '../../src/vault/vault.ts';
import { APP_ID, Browser, EMAIL_ENV, type EmailIssuer, type Google, HOUR, type LoginRun, PARTNER, RPC_FALLBACK, SCOPE, SUB, type Tab, type TabOptions, apiError, emailIssuer, enableEmail, google, makeConfig, mpcAnswer, persisted, popupHello, readyTab, sleepReal, tokenClaims, waitLauncher } from './harness.ts';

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
const G = { provider: 'google', sub: SUB };
const SUB2 = '220000000000000000002';
const G2 = { provider: 'google', sub: SUB2 };
const pathOf = (r: { provider: string; sub: string }) => `${SCOPE}#${r.provider}#${r.sub}#0`;
const PATH = pathOf(G);
const hex = (r: { provider: string; sub: string }) => Buffer.from(identityKey(SCOPE, r.provider, r.sub)).toString('hex');
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const salt = (c: FingerprintChain) => new Uint8Array(32).fill(FINGERPRINT_CHAINS.indexOf(c) + 31);
const EARLY_REPORTS = ['/v1/wallets/fingerprints/confirm', '/v1/wallets/fingerprints/withdraw', '/v1/wallets/early-addresses/discarded', '/v1/wallets/fingerprints/unverified'];

function walletOf(path: string): Record<FingerprintChain, string> {
  const key = newAppKey();
  const a = deriveWalletAddresses(extractPrk(decryptCkd(mpcAnswer(key.publicKey.AppPublicKeyPV.pk1, path), key.a, ckdAppId(ENV2.signer, path), ENV2.ckdNetworkKey)));
  return { stellar: a.stellar, evm: a.evm, near: a.near };
}
const OWN = walletOf(PATH);
const OWN2 = walletOf(pathOf(G2));
const WRONG = walletOf(`${SCOPE}#google#someone-else#0`);
const shorts = (a: Record<FingerprintChain, string>) => FINGERPRINT_CHAINS.map((c) => shortWalletAddress(c, a[c]));
const lines = (a: Record<FingerprintChain, string>) => FINGERPRINT_CHAINS.map((chain) => ({ chain, short: shortWalletAddress(chain, a[chain]) }));
/** Every whole address and its shortened form: none may reach the partner's page from the saved copy. */
const traces = (a: Record<FingerprintChain, string>) => [a.stellar, a.evm, a.near, a.evm.toLowerCase(), ...shorts(a)];

/** GET /v1/app with the env's instant sign-in switch on (the app's own early-addresses setting off), and with both. */
const ENV_ONLY = Object.freeze({ instantSignin: true });
const BOTH = Object.freeze({ instantSignin: true, earlyAddresses: true });

/**
 * A browser whose chain knows this user as a returning wallet (`fresh`: never opened). The API's lookup knows no
 * record unless `recorded` (then both providers and the API hold confirmed records of those addresses): with none, any
 * line a card shows before the key is the saved copy's. Every early request is recorded in `sent`.
 */
function world(o: { app?: Record<string, unknown>; fresh?: true; recorded?: Record<FingerprintChain, string>; state?: 'on_chain' | 'confirmed' } = {}) {
  const b = new Browser();
  enableEmail(b.backend, issuer);
  if (!o.fresh) for (const r of [G, G2]) b.backend.opened.add(hex(r));
  b.backend.app = { ...b.backend.app, ...(o.app ?? ENV_ONLY) };
  const sent: { path: string; body: Record<string, unknown> }[] = [];
  const recorded = o.recorded;
  if (recorded) {
    const view = { generation: 1, entries: FINGERPRINT_CHAINS.map((chain) => ({ chain, entry: Array.from(walletFingerprint({ signer: ENV2.signer, path: PATH, generation: 1, derivationVersion: 1, chain, address: recorded[chain], salt: salt(chain) })) })) };
    for (const endpoint of [ENV2.rpc, RPC_FALLBACK]) b.backend.viewLies.set(endpoint, (method) => (method === 'get_wallet_fingerprints' ? view : undefined));
  }
  b.backend.overrides.set('/v1/wallets/lookup', (call) => {
    sent.push({ path: call.path, body: call.body as Record<string, unknown> });
    if (!recorded) return Promise.resolve(json(200, { known: false, requestId: 'rq' }));
    return Promise.resolve(
      json(200, { known: true, path: PATH, generation: 1, memberPinRule: false, entries: FINGERPRINT_CHAINS.map((chain) => ({ chain, address: recorded[chain], salt: Buffer.from(salt(chain)).toString('hex'), state: o.state ?? 'confirmed' })), requestId: 'rq' }),
    );
  });
  for (const route of EARLY_REPORTS) {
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
  /** What the early part told about the saved copy, in order: `lines:<chains>` and `end:<how>`. */
  saved: string[];
  marks: string[];
  works: Promise<unknown>[];
}

async function tab(b: Browser, o: Pick<TabOptions, 'config' | 'sdk'> & { more?: Partial<VaultOptions> } = {}): Promise<Run> {
  const saved: string[] = [];
  const marks: string[] = [];
  const works: Promise<unknown>[] = [];
  const { more, ...rest } = o;
  const t = await readyTab(b, {
    googleJwk: g.jwk,
    env: ENV2,
    sdk: SDK,
    ...rest,
    options: {
      ...more,
      popupWatch: { pollMs: 5, graceMs: 20 },
      earlyObserver: {
        onSavedLines: (l) => void saved.push(`lines:${l.map((x) => x.chain).join(',')}`),
        onSavedEnd: (how) => void saved.push(`end:${how}`),
      },
      earlyMark: (n) => void marks.push(n),
      earlyTrack: (w) => void works.push(w),
    },
  });
  tabs.push(t);
  return { t, saved, marks, works };
}

/** Waits until every piece of background work handed to `works` has settled and no more starts (no fixed wait). */
async function idle(r: Run): Promise<void> {
  for (;;) {
    const n = r.works.length;
    await Promise.allSettled(r.works);
    await new Promise((res) => setTimeout(res, 0));
    if (r.works.length === n) return;
  }
}

/** A Google sign-in (the follow-up channel's kind), as `sub`. */
async function startLogin(t: Tab, sub = SUB): Promise<{ run: LoginRun; pending: ReturnType<Tab['request']> }> {
  const pending = t.request('hana_login', { method: 'google' });
  const run = await popupHello(t);
  const token = await g.token(tokenClaims(run.params, { sub }, t.browser.timers.now));
  await t.browser.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: token, accessToken: 'ya29.test' } as RelayPayload);
  return { run, pending };
}

/** A whole sign-in, with everything it starts in the background settled (the saved copy's write among it). */
async function signIn(r: Run, sub = SUB): Promise<Record<string, string>> {
  const { pending } = await startLogin(r.t, sub);
  const reply = await pending;
  expect(reply.error).toBeUndefined();
  await persisted(r.t);
  await idle(r);
  return (reply.result as { addresses: Record<string, string> }).addresses;
}

/** /v1/login held until `release()`, as a real derivation's seconds would. */
function hold(b: Browser): () => void {
  let open!: () => void;
  const gate = new Promise<undefined>((res) => (open = () => res(undefined)));
  b.backend.overrides.set('/v1/login', () => gate);
  return open;
}

/** The window's `leave` (slot 2, read without taking it), then its `left`: the card shows. */
async function leaves(t: Tab, run: LoginRun): Promise<void> {
  const { id } = followSlot(run.params.followKey as Uint8Array, 2);
  await t.waitUntil(() => t.browser.backend.relay.has(id), 'the leave notice');
  t.dispatch({ data: { v: 1, t: 'hana:auth-progress', stage: 'left' }, origin: ENV2.authOrigin, source: run.popup });
  await waitLauncher(t, CARD_TEXT.loading);
}

/** The window's notices, in slot order, up to and including the vault's last word. */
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

const cardLines = (t: Tab) => (t.launcher.card?.lines ?? []).map((l) => `${l.chain} ${l.short} ${l.mark ?? ''}`.trim());
const loadingLines = (a: Record<FingerprintChain, string>) => FINGERPRINT_CHAINS.map((c) => `${c} ${shortWalletAddress(c, a[c])} ${CARD_TEXT.stillLoading}`);
/** D997: the lines as they are when each offers the copy; and the whole addresses the card on show holds for copying. */
const copyLines = (a: Record<FingerprintChain, string>) => FINGERPRINT_CHAINS.map((c) => `${c} ${shortWalletAddress(c, a[c])} ${CARD_TEXT.copy}`);
const offeredCopy = (t: Tab): Record<string, string> => Object.fromEntries((t.launcher.card?.lines ?? []).flatMap((l) => (l.copy ? [[l.chain, l.copy.text]] : [])));
const readyLines = (t: Tab, from = 0) =>
  t.launcher.cards
    .slice(from)
    .find((c) => c.state === 'ready')
    ?.lines?.map((l) => `${l.chain} ${l.short} ${l.mark ?? ''}`.trim());
const stagesFrom = (t: Tab, from: number): string[] =>
  t.portMessages
    .slice(from)
    .filter((m) => (m as { event?: string }).event === 'loginProgress')
    .map((m) => (m as { data: { stage: string } }).data.stage);
/** The port's messages from `from` up to this sign-in's `done`, with what was posted to the partner's window: as text. */
function pageSaw(t: Tab, from: number): string {
  const later = t.portMessages.slice(from);
  const i = later.findIndex((m) => (m as { event?: string; data?: { stage?: string } }).event === 'loginProgress' && (m as { data: { stage?: string } }).data.stage === 'done');
  return JSON.stringify(i < 0 ? later : later.slice(0, i));
}
const launcherEvents = (t: Tab) => JSON.stringify(t.portMessages.filter((m) => ['ui', 'launcherKind'].includes((m as { event?: string }).event ?? '')));

const bindingOf = (r: { provider: string; sub: string }, over: Partial<SavedCopyBinding> = {}): SavedCopyBinding => ({ signer: ENV2.signer, appId: APP_ID, scopeId: SCOPE, identityKey: identityKeyHex(SCOPE, r.provider, r.sub), parentOrigin: PARTNER, derivationVersion: DERIVATION_VERSION, ckdKeyHash: ckdKeyHash(ENV2.ckdNetworkKey), ...over });
const keyOf = (r: { provider: string; sub: string }, app = APP_ID) => savedLinesKey(ENV2.signer, app, SCOPE, identityKeyHex(SCOPE, r.provider, r.sub));
const MINE = savedLinesPrefix(ENV2.signer, APP_ID, SCOPE);
const store = (b: Browser) => openRecordStore(b.idb);
const toHexOf = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const savedKeys = async (b: Browser, prefix = 'own|') => (await (await store(b)).list(prefix)).map((e) => e.key).sort();
/** The stored copy of `r`, opened as the vault would open it for that identity (null: none, or it doesn't open). */
const copyOf = async (b: Browser, r = G) => openSavedCopy(r.sub, bindingOf(r), await (await store(b)).get(keyOf(r)), b.timers.now);
/** Plants an entry for `r` as someone with the browser profile could: correctly sealed, saying `addresses`. */
async function plant(b: Browser, addresses: Record<FingerprintChain, string>, o: { who?: { provider: string; sub: string }; path?: string; at?: number } = {}): Promise<void> {
  const who = o.who ?? G;
  const record = await sealSavedCopy(who.sub, bindingOf(who), { path: o.path ?? pathOf(who), addresses }, o.at ?? b.timers.now);
  await (await store(b)).put(keyOf(who), record as SavedLinesRecord);
}

describe('never retried (D992): the copy is written when a full sign-in is done', { retry: 0 }, () => {
  it('nothing before `done`; then one entry: the short forms, sealed, and no address, path or sub anywhere in the store', async () => {
    const { b } = world();
    const r = await tab(b);
    const release = hold(b);
    const { run, pending } = await startLogin(r.t);
    await leaves(r.t, run);
    // The key is not here yet: nothing is saved, nothing was there to show.
    expect(await savedKeys(b)).toEqual([]);
    expect(r.saved).toEqual([]);
    expect(r.t.launcher.card).toEqual({ state: 'loading', heading: CARD_TEXT.loading });
    release();
    expect((await pending).error).toBeUndefined();
    await persisted(r.t);
    await idle(r);
    expect(await savedKeys(b)).toEqual([keyOf(G)]);
    const copy = (await copyOf(b))!;
    expect(copy.lines).toEqual(lines(OWN));
    expect(copy.forPath(PATH)).toBe(true);
    for (const c of FINGERPRINT_CHAINS) expect(copy.matches(c, OWN[c])).toBe(true);
    // Everything under the saved copies' keys, keys included, as text and as hex: no whole address, no path, no sub.
    const all = await (await store(b)).list('own|');
    const text = all
      .map(({ key, value }) => {
        const v = value as SavedLinesRecord;
        return [key, String(v.savedAtMs), ...[v.salt, v.iv, v.ct].flatMap((bytes) => [Buffer.from(bytes).toString('latin1'), Buffer.from(bytes).toString('hex')])].join('\n');
      })
      .join('\n');
    for (const secret of [OWN.stellar, OWN.evm, OWN.evm.toLowerCase(), OWN.evm.slice(2).toLowerCase(), OWN.near, PATH, SUB, ...shorts(OWN)]) expect(text).not.toContain(secret);
    expect(Object.keys(all[0]!.value as object).sort()).toEqual(['ct', 'iv', 'salt', 'savedAtMs', 't', 'v']);
  });

  it('a first sign-in (the wallet is created) writes one too, for the second', async () => {
    const { b } = world({ fresh: true });
    const r = await tab(b);
    await signIn(r);
    expect((await copyOf(b))!.lines).toEqual(lines(OWN));
  });

  it('a sign-in that fails writes nothing, and leaves an earlier entry as it was', async () => {
    const { b } = world();
    const r = await tab(b);
    b.backend.overrides.set('/v1/login', () => Promise.resolve(apiError(500, 'unavailable')));
    const { pending } = await startLogin(r.t);
    expect((await pending).error).toBeDefined();
    await idle(r);
    expect(await savedKeys(b)).toEqual([]);
    b.backend.overrides.delete('/v1/login');
    await signIn(r);
    const before = await (await store(b)).get(keyOf(G));
    b.backend.overrides.set('/v1/login', () => Promise.resolve(apiError(500, 'unavailable')));
    const again = await startLogin(r.t);
    expect((await again.pending).error).toBeDefined();
    await idle(r);
    expect(await (await store(b)).get(keyOf(G))).toEqual(before);
  });

  it('a sign-in refused for a wallet check that failed (the page was sent another wallet’s addresses) writes nothing', async () => {
    const { b } = world({ app: BOTH, recorded: WRONG });
    const r = await tab(b);
    await r.t.request('hana_unconfirmedAddresses', { mode: 'read-only' });
    const release = hold(b);
    const { pending } = await startLogin(r.t);
    await r.t.waitUntil(() => r.t.events.some((e) => e.event === 'unconfirmedAddresses'), 'the page’s early addresses');
    release();
    expect((await pending).error).toMatchObject({ code: 'wallet_check_failed' });
    await idle(r);
    expect(await savedKeys(b)).toEqual([]);
  });

  it('the env’s instant sign-in switch off: nothing is written, and an entry already there is not read', async () => {
    const { b, sent } = world({ app: {} });
    const r = await tab(b);
    await signIn(r);
    expect(await savedKeys(b)).toEqual([]);
    // An entry from when the switch was on: with the switch off it shows nothing and is left alone.
    await plant(b, OWN);
    const release = hold(b);
    const { run, pending } = await startLogin(r.t);
    await leaves(r.t, run);
    await sleepReal(30);
    expect(r.t.launcher.card).toEqual({ state: 'loading', heading: CARD_TEXT.loading });
    release();
    expect((await pending).error).toBeUndefined();
    await idle(r);
    expect(r.t.launcher.cards.every((c) => !c.lines)).toBe(true);
    // No mark of instant sign-in's. (Sign-in step 4's own marks, `hana-match:*`, are another feature's: D995.)
    expect([r.saved, r.marks.filter((m) => !m.startsWith('hana-match:')), sent]).toEqual([[], [], []]);
    expect(await savedKeys(b)).toEqual([keyOf(G)]);
  });

  it('an app that keeps nothing on the device (`persistence: none`): nothing written, nothing read, the sign-in as today', async () => {
    const { b } = world();
    const r = await tab(b, { config: makeConfig({ settings: { persistence: 'none' } }) });
    expect(await signIn(r)).toMatchObject({ evm: OWN.evm });
    expect(await signIn(r)).toMatchObject({ evm: OWN.evm });
    expect(await savedKeys(b, '')).toEqual([]);
    expect(r.saved).toEqual([]);
    expect(r.marks).not.toContain(EARLY_MARKS.savedRead);
  });

  it('storage that cannot be opened (Safari’s blocked third-party storage, private mode): the sign-in as today, twice, with no line and no error', async () => {
    const { b } = world();
    b.storeFails = true;
    const r = await tab(b);
    expect(await signIn(r)).toMatchObject({ evm: OWN.evm });
    const release = hold(b);
    const { run, pending } = await startLogin(r.t);
    await leaves(r.t, run);
    await sleepReal(30);
    expect(r.t.launcher.card).toEqual({ state: 'loading', heading: CARD_TEXT.loading });
    release();
    expect((await pending).error).toBeUndefined();
    await idle(r);
    expect(r.saved).toEqual([]);
    expect(r.t.launcher.cards.every((c) => !c.lines)).toBe(true);
    // A sign-out with no storage answers as today.
    expect((await r.t.request('hana_logout')).result).toBeNull();
  });

  it('storage that fails only for the saved copy (its read, its write, its delete): never the sign-in’s or the sign-out’s problem', async () => {
    const { b } = world();
    const real = b.openStore;
    b.openStore = async () => {
      const s = await real();
      const broken = (key: string) => key.startsWith('own|');
      return {
        ...s,
        get: (key) => (broken(key) ? Promise.reject(new Error('blocked')) : s.get(key)),
        put: (key, v) => (broken(key) ? Promise.reject(new Error('quota')) : s.put(key, v)),
        list: () => Promise.reject(new Error('blocked')),
        deleteAll: () => Promise.reject(new Error('blocked')),
      };
    };
    const r = await tab(b);
    expect(await signIn(r)).toMatchObject({ evm: OWN.evm });
    expect(await signIn(r)).toMatchObject({ evm: OWN.evm });
    expect(r.saved).toEqual([]);
    expect((await r.t.request('hana_logout')).result).toBeNull();
    expect(((await r.t.request('hana_status')).result as { status: string }).status).toBe('logged_out');
  });
});

describe('never retried (D992): the next full sign-in shows the copy with the card', { retry: 0 }, () => {
  it('the same identity: its shortened lines, “Still loading”, at the chain step with the key still seconds away; then the key’s own, ready; nothing of it reaches the page', async () => {
    const { b, sent } = world();
    const r = await tab(b);
    await signIn(r);
    const from = r.t.portMessages.length;
    const cardsBefore = r.t.launcher.cards.length;
    const posted = r.t.parent.posted.length;
    r.marks.length = 0;
    const release = hold(b);
    const { run, pending } = await startLogin(r.t);
    await leaves(r.t, run);
    await r.t.waitUntil(() => (r.t.launcher.card?.lines?.length ?? 0) === 3, 'the card’s lines');
    expect(cardLines(r.t)).toEqual(loadingLines(OWN));
    expect(r.t.launcher.card?.heading).toBe(CARD_TEXT.loading);
    expect(r.saved).toEqual(['lines:stellar,evm,near']);
    // The on-chain check had nothing to show (the API knows no record): the lines are the saved copy's alone.
    expect(sent.map((s) => s.path)).toEqual(['/v1/wallets/lookup', '/v1/wallets/lookup']);
    expect(r.marks).toEqual(expect.arrayContaining([EARLY_MARKS.start, EARLY_MARKS.savedRead, EARLY_MARKS.savedLines]));
    expect(r.marks.indexOf(EARLY_MARKS.savedRead)).toBeLessThan(r.marks.indexOf(EARLY_MARKS.savedLines));
    // The page: the fixed words only; no stage for the copy, no address or part of one in any message before `done`.
    expect(stagesFrom(r.t, from)).not.toContain('done');
    expect(stagesFrom(r.t, from).filter((s) => s.startsWith('wallet_'))).toEqual([]);
    for (const a of traces(OWN)) {
      expect(pageSaw(r.t, from)).not.toContain(a);
      expect(JSON.stringify(r.t.parent.posted.slice(posted))).not.toContain(a);
      expect(launcherEvents(r.t)).not.toContain(a);
    }
    expect(r.t.events.some((e) => e.event === 'unconfirmedAddresses' || e.event === 'unconfirmedAddressesEnd')).toBe(false);
    expect(r.t.launcher.label).toBe(CARD_TEXT.loading);
    release();
    const reply = await pending;
    expect((reply.result as { addresses: unknown }).addresses).toMatchObject(OWN);
    expect(r.saved).toEqual(['lines:stellar,evm,near', 'end:key']);
    expect(readyLines(r.t, cardsBefore)).toEqual(FINGERPRINT_CHAINS.map((c) => `${c} ${shortWalletAddress(c, OWN[c])}`));
    await idle(r);
    // Nothing was reported to the API about it, and the entry is there for the next time (written again).
    expect(sent.filter((s) => EARLY_REPORTS.includes(s.path))).toEqual([]);
    expect((await copyOf(b))!.lines).toEqual(lines(OWN));
    for (const a of traces(OWN)) expect(launcherEvents(r.t)).not.toContain(a);
  });

  it('the window while it stays: the copy’s lines in its one early notice, then the key’s own', async () => {
    const { b } = world();
    const r = await tab(b);
    await signIn(r);
    const release = hold(b);
    const { run, pending } = await startLogin(r.t);
    await r.t.waitUntil(() => r.saved.length === 1, 'the saved lines');
    await sleepReal(30);
    release();
    expect((await pending).error).toBeUndefined();
    expect(await notices(r.t, run)).toEqual([{ t: 'leave', banners: [] }, { t: 'early_found', lines: lines(OWN) }, { t: 'early_confirmed', lines: lines(OWN) }, expect.objectContaining({ t: 'done' })]);
    // The window never left: the card drew nothing.
    expect(r.t.launcher.cards).toEqual([]);
  });

  it('the early close switched off (GET /v1/app `earlyClose: false`): no `leave`; the window, which stays, gets the copy’s lines, then the key’s own; no card; the copy is written again', async () => {
    const { b, sent } = world({ app: { ...ENV_ONLY, earlyClose: false } });
    const r = await tab(b);
    await signIn(r);
    const first = (await (await store(b)).get(keyOf(G))) as SavedLinesRecord;
    b.timers.advance(1_000);
    const release = hold(b);
    const { run, pending } = await startLogin(r.t);
    await r.t.waitUntil(() => r.saved.length === 1, 'the saved lines');
    await sleepReal(30);
    release();
    const reply = await pending;
    expect((reply.result as { addresses: unknown }).addresses).toMatchObject(OWN);
    expect(await notices(r.t, run)).toEqual([{ t: 'early_found', lines: lines(OWN) }, { t: 'early_confirmed', lines: lines(OWN) }, expect.objectContaining({ t: 'done' })]);
    expect(r.saved).toEqual(['lines:stellar,evm,near', 'end:key']);
    expect(r.t.launcher.cards).toEqual([]);
    await idle(r);
    expect(sent.filter((x) => EARLY_REPORTS.includes(x.path))).toEqual([]);
    expect(((await (await store(b)).get(keyOf(G))) as SavedLinesRecord).savedAtMs).toBeGreaterThan(first.savedAtMs);
  });

  it('a session that merely ran out keeps the copy: the sign-in after it shows the lines', async () => {
    const { b } = world();
    const r = await tab(b);
    await signIn(r);
    b.timers.advance(12 * HOUR);
    await r.t.waitEvent('sessionExpired');
    await r.t.waitUntil(() => true, 'the record’s delete');
    expect(await savedKeys(b)).toEqual([keyOf(G)]);
    const release = hold(b);
    const { run, pending } = await startLogin(r.t);
    await leaves(r.t, run);
    await r.t.waitUntil(() => (r.t.launcher.card?.lines?.length ?? 0) === 3, 'the card’s lines');
    expect(cardLines(r.t)).toEqual(loadingLines(OWN));
    release();
    expect((await pending).error).toBeUndefined();
  });

  it('another tab of the same browser (a reload, a new visit): the copy is the browser’s, not the tab’s', async () => {
    const { b } = world();
    const one = await tab(b);
    await signIn(one);
    // The session's own record goes (as when it ran out); the page is loaded again.
    await (await store(b)).delete(recordKey(ENV2.signer, APP_ID, SCOPE, 0));
    one.t.close();
    const r = await tab(b);
    expect(((await r.t.request('hana_status')).result as { status: string }).status).toBe('logged_out');
    const release = hold(b);
    const { run, pending } = await startLogin(r.t);
    await leaves(r.t, run);
    await r.t.waitUntil(() => (r.t.launcher.card?.lines?.length ?? 0) === 3, 'the card’s lines');
    expect(cardLines(r.t)).toEqual(loadingLines(OWN));
    release();
    expect((await pending).error).toBeUndefined();
  });

  it('another identity on the same browser sees nothing of the first; each then has its own entry and its own lines', async () => {
    const { b } = world();
    const r = await tab(b);
    await signIn(r);
    const cardsBefore = r.t.launcher.cards.length;
    const release = hold(b);
    const { run, pending } = await startLogin(r.t, SUB2);
    await leaves(r.t, run);
    await sleepReal(40);
    // The second person: words only. Not one of the first person's short forms is drawn.
    expect(r.t.launcher.card).toEqual({ state: 'loading', heading: CARD_TEXT.loading });
    expect(r.saved).toEqual([]);
    release();
    const reply = await pending;
    expect((reply.result as { addresses: unknown }).addresses).toMatchObject(OWN2);
    await persisted(r.t);
    await idle(r);
    expect(JSON.stringify(r.t.launcher.cards.slice(cardsBefore))).not.toContain(shortWalletAddress('evm', OWN.evm));
    expect(r.t.launcher.cards.slice(cardsBefore).every((c) => !c.lines)).toBe(true);
    expect(await savedKeys(b)).toEqual([keyOf(G), keyOf(G2)].sort());
    // The first person's entry does not open for the second (even moved under the second's key).
    const first = await (await store(b)).get(keyOf(G));
    expect(await openSavedCopy(SUB2, bindingOf(G2), first, b.timers.now)).toBeNull();
    // Each signs in again: each sees their own.
    for (const [sub, own] of [
      [SUB2, OWN2],
      [SUB, OWN],
    ] as const) {
      const open = hold(b);
      const again = await startLogin(r.t, sub);
      await leaves(r.t, again.run);
      await r.t.waitUntil(() => (r.t.launcher.card?.lines?.length ?? 0) === 3, 'the card’s lines');
      expect(cardLines(r.t)).toEqual(loadingLines(own));
      open();
      expect((await again.pending).error).toBeUndefined();
      await persisted(r.t);
      await idle(r);
    }
  });

  it('the first person’s entry moved under the second person’s key shows nothing and is deleted', async () => {
    const { b } = world();
    const r = await tab(b);
    await signIn(r);
    const s = await store(b);
    await s.put(keyOf(G2), (await s.get(keyOf(G))) as SavedLinesRecord);
    const release = hold(b);
    const { run, pending } = await startLogin(r.t, SUB2);
    await leaves(r.t, run);
    await r.t.waitUntil(() => r.marks.filter((m) => m === EARLY_MARKS.start).length === 2, 'the second sign-in’s early part');
    await sleepReal(40);
    expect(r.t.launcher.card).toEqual({ state: 'loading', heading: CARD_TEXT.loading });
    expect(await s.get(keyOf(G2))).toBeUndefined();
    release();
    expect((await pending).error).toBeUndefined();
    expect(r.saved).toEqual([]);
  });

  it('with the on-chain check’s lines too (records confirmed): one set of lines, the page’s early addresses as today, the confirmation as today', async () => {
    const { b, sent } = world({ app: BOTH, recorded: OWN });
    const r = await tab(b);
    await r.t.request('hana_unconfirmedAddresses', { mode: 'read-only' });
    await signIn(r);
    const cardsBefore = r.t.launcher.cards.length;
    const eventsBefore = r.t.events.length;
    const release = hold(b);
    const { run, pending } = await startLogin(r.t);
    await leaves(r.t, run);
    await r.t.waitUntil(() => r.t.events.slice(eventsBefore).some((e) => e.event === 'unconfirmedAddresses'), 'the page’s early addresses');
    // D997: the copy and the check agree on every chain, so each line offers the copy in place of "Still loading".
    await r.t.waitUntil(() => Object.keys(offeredCopy(r.t)).length === 3, 'the copy controls');
    expect(cardLines(r.t)).toEqual(copyLines(OWN));
    release();
    expect((await pending).error).toBeUndefined();
    await idle(r);
    expect(r.t.events.slice(eventsBefore).filter((e) => e.event === 'unconfirmedAddressesEnd').map((e) => (e.data as { outcome: string }).outcome)).toEqual(['confirmed']);
    expect(readyLines(r.t, cardsBefore)).toEqual(FINGERPRINT_CHAINS.map((c) => `${c} ${shortWalletAddress(c, OWN[c])}`));
    expect(sent.filter((s) => EARLY_REPORTS.includes(s.path))).toEqual([]);
    expect(await savedKeys(b)).toEqual([keyOf(G)]);
  });
});

// ---- D997: full and copyable only where both sources agree, through the whole vault ----
//
// The early part's rule and every end of it are held hook by hook in early-saved.test.ts, the card's in
// signin-card.test.ts. Here the pieces together: the real vault, its launcher, the login and the reports. Not here:
// the key arriving on another path (the sign-in's own chain read would have to change between its two steps; held in
// early-saved.test.ts, and `login()` stops on it through the same `earlyStop` branch as the mismatch below).
describe('never retried (D997): the card offers a whole address for copying only where the saved copy and the on-chain check agree', { retry: 0 }, () => {
  const discards = (sent: { path: string; body: Record<string, unknown> }[]) => sent.filter((x) => x.path === '/v1/wallets/early-addresses/discarded').map((x) => [x.body.chains, x.body.reason]);
  const withdrawals = (sent: { path: string; body: Record<string, unknown> }[]) => sent.filter((x) => x.path === '/v1/wallets/fingerprints/withdraw').map((x) => x.body.chain);
  /** The copy warnings drawn (the fake view records every redraw: one notice may be drawn more than once). */
  const warned = (t: Tab, from: number) => t.launcher.cards.slice(from).filter((c) => c.state === 'copy-warning');
  /** /v1/login held until `release(answer?)`: no answer lets the real one through. */
  const held = (b: Browser): ((answer?: Response) => void) => {
    let open!: (r?: Response) => void;
    const gate = new Promise<Response | undefined>((res) => (open = res));
    b.backend.overrides.set('/v1/login', () => gate);
    return open;
  };
  /**
   * A returning wallet whose saved copy and confirmed on-chain records both say `addresses`, at the moment the card
   * (the window has left, the key is held back) offers the copy on every line. The app sends its page nothing.
   */
  async function offering(addresses: Record<FingerprintChain, string> = OWN, more?: Partial<VaultOptions>) {
    const { b, sent } = world({ recorded: addresses });
    await store(b);
    const r = await tab(b, more ? { more } : {});
    await plant(b, addresses);
    const from = r.t.portMessages.length;
    const posted = r.t.parent.posted.length;
    const cards = r.t.launcher.cards.length;
    const release = held(b);
    const { run, pending } = await startLogin(r.t);
    await leaves(r.t, run);
    await r.t.waitUntil(() => Object.keys(offeredCopy(r.t)).length === 3, 'the copy controls');
    return { b, sent, r, from, posted, cards, release, run, pending };
  }

  it('both agree: each line says “Copy” and holds the whole address for a tap; the page is told nothing of it; the key equal: its own lines, ready, and nothing reported', async () => {
    const o = await offering();
    const { r } = o;
    expect(cardLines(r.t)).toEqual(copyLines(OWN));
    expect(offeredCopy(r.t)).toEqual(OWN);
    expect(r.t.launcher.label).toBe(CARD_TEXT.loading);
    expect(r.marks).toContain(EARLY_MARKS.agreed);
    expect(r.marks).toContain(CARD_COPY_MARK);
    // A tap on the Ethereum-style line (the launcher's trusted click, dom.test.ts): that line says "Copied".
    r.t.launcher.card!.lines!.find((l) => l.chain === 'evm')!.copy!.onCopied();
    expect(cardLines(r.t)).toEqual(copyLines(OWN).map((l) => (l.startsWith('evm ') ? l.replace(CARD_TEXT.copy, CARD_TEXT.copied) : l)));
    // Nothing of it reaches the partner's page: no address, short or whole, and not the words of the control.
    for (const a of [...traces(OWN), CARD_TEXT.copy, CARD_TEXT.copied]) {
      expect(pageSaw(r.t, o.from)).not.toContain(a);
      expect(JSON.stringify(r.t.parent.posted.slice(o.posted))).not.toContain(a);
      expect(launcherEvents(r.t)).not.toContain(a);
    }
    o.release();
    const reply = await o.pending;
    expect(reply.error).toBeUndefined();
    expect((reply.result as { addresses: unknown }).addresses).toMatchObject(OWN);
    await persisted(r.t);
    await idle(r);
    expect(readyLines(r.t, o.cards)).toEqual(FINGERPRINT_CHAINS.map((c) => `${c} ${shortWalletAddress(c, OWN[c])}`));
    // The key's own lines carry no copy, and no warning was ever shown: the key confirmed what was offered.
    expect(r.t.launcher.cards.slice(o.cards).filter((c) => c.state === 'ready').flatMap((c) => c.lines ?? []).some((l) => l.copy)).toBe(false);
    expect(warned(r.t, o.cards)).toEqual([]);
    expect(o.sent.filter((x) => EARLY_REPORTS.includes(x.path))).toEqual([]);
  });

  it('the copy alone (no on-chain record), or a record only `on_chain`: short lines and “Still loading”, no copy', async () => {
    for (const w of [world(), world({ recorded: OWN, state: 'on_chain' })]) {
      const { b } = w;
      await store(b);
      const r = await tab(b);
      await plant(b, OWN);
      const release = held(b);
      const { run, pending } = await startLogin(r.t);
      await leaves(r.t, run);
      await r.t.waitUntil(() => (r.t.launcher.card?.lines?.length ?? 0) === 3, 'the card’s lines');
      await r.t.waitUntil(() => r.marks.includes(EARLY_MARKS.lookedUp), 'the lookup');
      await sleepReal(30);
      expect(cardLines(r.t)).toEqual(loadingLines(OWN));
      expect(offeredCopy(r.t)).toEqual({});
      expect(JSON.stringify(r.t.launcher.cards)).not.toContain(OWN.evm);
      expect(r.marks).not.toContain(EARLY_MARKS.agreed);
      release();
      expect((await pending).error).toBeUndefined();
      await idle(r);
    }
  });

  it('the key contradicts an address that was offered (the copy and the record were both another wallet’s): the sign-in is stopped, the card and `login()`’s error say not to use a copied address, the record is withdrawn and staff are told', async () => {
    const o = await offering(WRONG);
    const { r } = o;
    expect(offeredCopy(r.t)).toEqual(WRONG);
    o.release();
    const reply = await o.pending;
    expect(reply.error).toMatchObject({ code: 'wallet_check_failed' });
    expect((reply.error as { message: string }).message).toBe(`${CARD_TEXT.stopped}. ${CARD_TEXT.stoppedLine} ${CARD_TEXT.stoppedCopyLine}`);
    await waitLauncher(r.t, CARD_TEXT.stopped);
    // The frame's card says it; the label the page is told is the same fixed words as for any safety stop.
    expect(r.t.launcher.card).toEqual({ state: 'stopped', heading: CARD_TEXT.stoppedAfterCopy, button: CARD_TEXT.stoppedButton });
    await idle(r);
    expect(withdrawals(o.sent).sort()).toEqual([...FINGERPRINT_CHAINS].sort());
    expect(discards(o.sent)).toEqual([[['stellar', 'evm', 'near'], 'copy_mismatch']]);
    // No whole address is held any more, the wrong entry is gone, and nothing was written in its place.
    expect(JSON.stringify(r.t.launcher.card)).not.toContain(WRONG.evm);
    expect(await savedKeys(o.b)).toEqual([]);
    expect(((await r.t.request('hana_status')).result as { status: string }).status).toBe('logged_out');
  });

  it('the sign-in fails before its key: “Sign-in didn’t finish. Don’t use an address you copied just now.” with the button; the page is told the usual words; staff are told (`copy_other`)', async () => {
    const o = await offering();
    const { r } = o;
    o.release(apiError(500, 'internal'));
    expect((await o.pending).error).toBeDefined();
    await waitLauncher(r.t, CARD_TEXT.failedLabel);
    expect(r.t.launcher.card).toEqual({ state: 'failed', heading: CARD_TEXT.failedAfterCopy, button: CARD_TEXT.stoppedButton });
    await idle(r);
    expect(discards(o.sent)).toEqual([[['stellar', 'evm', 'near'], 'copy_other']]);
    expect(withdrawals(o.sent)).toEqual([]);
    // The right copy stays (the key never contradicted it).
    expect(await savedKeys(o.b)).toEqual([keyOf(G)]);
  });

  it('the user copied and went to another tab; the sign-in fails there: the warning is still on the card when they come back, however long that takes, until they tap it', async () => {
    const o = await offering();
    const { r } = o;
    r.t.setVisibility('hidden');
    o.release(apiError(500, 'internal'));
    expect((await o.pending).error).toBeDefined();
    await waitLauncher(r.t, CARD_TEXT.failedLabel);
    const warning = { state: 'failed', heading: CARD_TEXT.failedAfterCopy, button: CARD_TEXT.stoppedButton };
    expect(r.t.launcher.card).toEqual(warning);
    // Hidden: a browser slows the timers to one a second or less; then the page is frozen for hours and its timers fire late.
    for (let k = 0; k < 2 * (CARD_FAILED_MS / 1000); k++) o.b.timers.advance(1_000);
    o.b.timers.advance(6 * 3_600_000);
    r.t.setVisibility('visible');
    for (let k = 0; k < 2 * (CARD_FAILED_MS / 1000); k++) o.b.timers.advance(1_000);
    await sleepReal(20);
    expect(r.t.launcher.card).toEqual(warning);
    expect(r.t.launcher.clickable).toBe(true);
  });

  it('a failure with no copy on offer keeps its 30 s, counted only while the tab is on show (the vault’s own visibility)', async () => {
    const { b } = world({ recorded: OWN });
    await store(b);
    const r = await tab(b);
    // No saved copy in this browser: lines from the on-chain check at most, and no copy control.
    const release = held(b);
    const { run, pending } = await startLogin(r.t);
    await leaves(r.t, run);
    r.t.setVisibility('hidden');
    release(apiError(500, 'internal'));
    expect((await pending).error).toBeDefined();
    await waitLauncher(r.t, CARD_TEXT.failedLabel);
    expect(r.t.launcher.card).toEqual({ state: 'failed', heading: CARD_TEXT.failed });
    for (let k = 0; k < 3 * (CARD_FAILED_MS / 1000); k++) b.timers.advance(1_000);
    await sleepReal(20);
    expect(r.t.launcher.card).toEqual({ state: 'failed', heading: CARD_TEXT.failed });
    r.t.setVisibility('visible');
    for (let k = 0; k < CARD_FAILED_MS / 1000; k++) b.timers.advance(1_000);
    await sleepReal(20);
    expect(r.t.launcher.card).toEqual({ state: 'failed', heading: CARD_TEXT.failed });
    b.timers.advance(1_000);
    await waitLauncher(r.t, null);
  });

  it('the app cancels while the copy is on offer: no failure card; the notice “If you copied an address just now, don’t use it.” until it is tapped; nothing reported (the user’s own act)', async () => {
    const o = await offering();
    const { r } = o;
    await r.t.request('hana_cancelLogin');
    o.release();
    expect((await o.pending).error).toMatchObject({ code: 'login_cancelled' });
    await waitLauncher(r.t, CARD_TEXT.stoppedCopyLine);
    expect(r.t.launcher.card).toEqual({ state: 'copy-warning', heading: CARD_TEXT.stoppedCopyLine });
    expect(r.t.launcher.history).not.toContain(CARD_TEXT.failedLabel);
    await idle(r);
    expect(discards(o.sent)).toEqual([]);
    // No clock takes it away (a second at a time, as a page on show runs its timers; then a long jump).
    for (let k = 0; k < 2 * (CARD_FAILED_MS / 1000); k++) o.b.timers.advance(1_000);
    o.b.timers.advance(6 * 3_600_000);
    await sleepReal(20);
    expect(r.t.launcher.card).toEqual({ state: 'copy-warning', heading: CARD_TEXT.stoppedCopyLine });
    // The user's tap dismisses it and opens nothing.
    const opened = r.t.opened.length;
    r.t.launcher.click();
    await waitLauncher(r.t, null);
    expect(r.t.opened).toHaveLength(opened);
  });

  it('a sign-out while the copy is on offer: the same notice, once; nothing reported', async () => {
    const o = await offering();
    const { r } = o;
    expect((await r.t.request('hana_logout')).result).toBeNull();
    o.release();
    expect((await o.pending).error).toMatchObject({ code: 'login_cancelled' });
    await waitLauncher(r.t, CARD_TEXT.stoppedCopyLine);
    expect(r.t.launcher.card).toEqual({ state: 'copy-warning', heading: CARD_TEXT.stoppedCopyLine });
    expect(new Set(warned(r.t, o.cards).map((c) => c.heading))).toEqual(new Set([CARD_TEXT.stoppedCopyLine]));
    await idle(r);
    expect(discards(o.sent)).toEqual([]);
    // It stays whatever the page does next and however long it takes, until it is tapped.
    for (let k = 0; k < 2 * (CARD_FAILED_MS / 1000); k++) o.b.timers.advance(1_000);
    await sleepReal(20);
    expect(r.t.launcher.label).toBe(CARD_TEXT.stoppedCopyLine);
    r.t.launcher.click();
    await waitLauncher(r.t, null);
  });

  // ---- the warning is owed across reloads (copy-warning.ts; PR 286's re-check) ----
  //
  // The card's warning lived in the vault document only: a reload after a refused `login()`, a closed tab or a
  // destroyed frame lost it. Now the vault's store holds the debt from the moment a copy control is drawn until the
  // key confirms every offered address or the user taps the warning, and the next vault that starts here for the app
  // shows the notice. The store's own rules are held in copy-warning.test.ts, the card's calls in signin-card.test.ts.
  const NOTICE = { state: 'copy-warning', heading: CARD_TEXT.stoppedCopyLine };
  const owedKeys = (b: Browser) => savedKeys(b, 'copy|');
  /** The vault's document goes away (as at a reload or a closed tab) and the frame loads again in the same browser. */
  const reload = async (o: { b: Browser; r: Run }, more?: Partial<VaultOptions>): Promise<Run> => {
    o.r.t.pageHide();
    o.r.t.close();
    return laterTab(o.b, more);
  };
  /** A start that owes nothing: after its storage work, and time for a free lock to be had, the launcher never showed. */
  const showsNothing = async (n: Run) => {
    await idle(n);
    await sleepReal(40);
    expect(n.t.launcher.label).toBeNull();
    expect(n.t.launcher.cards).toEqual([]);
    expect(n.t.events.filter((e) => e.event === 'ui')).toEqual([]);
  };

  it('the debt is written when the copy controls are drawn: one entry, a time and nothing else: no address (whole or short), no path, no sub, no chain', async () => {
    const o = await offering();
    await idle(o.r);
    const all = await (await store(o.b)).list('copy|');
    expect(all).toHaveLength(1);
    expect(all[0]!.key).toMatch(new RegExp(`^copy\\|[^|]+\\|${APP_ID}\\|${SCOPE}\\|[0-9a-f]{32}$`, 'u'));
    expect(all[0]!.key.startsWith(`copy|${ENV2.signer}|${APP_ID}|${SCOPE}|`)).toBe(true);
    expect(all[0]!.value).toEqual({ v: 1, t: 'copy-warning', sinceMs: Math.floor(o.b.timers.now) });
    const text = JSON.stringify(all);
    for (const secret of [...traces(OWN), PATH, SUB, hex(G), 'stellar', 'evm', 'near', PARTNER]) expect(text).not.toContain(secret);
    o.release();
    expect((await o.pending).error).toBeUndefined();
    await idle(o.r);
  });

  it('a stopped sign-in, then the page reloads: the notice at the next start, after `ready`, until it is tapped; the tap settles it; a later reload shows nothing', async () => {
    const o = await offering(WRONG);
    o.release();
    expect((await o.pending).error).toMatchObject({ code: 'wallet_check_failed' });
    await waitLauncher(o.r.t, CARD_TEXT.stopped);
    await idle(o.r);
    expect(await owedKeys(o.b)).toHaveLength(1);
    const n = await reload(o);
    await waitLauncher(n.t, CARD_TEXT.stoppedCopyLine);
    expect(n.t.launcher.card).toEqual(NOTICE);
    expect(n.t.launcher.clickable).toBe(true);
    // The page hears the launcher only after `ready`, and only the notice's fixed words: no address, no chain.
    const names = n.t.events.map((e) => e.event);
    expect(names.indexOf('ready')).toBeGreaterThanOrEqual(0);
    expect(names.indexOf('ready')).toBeLessThan(names.indexOf('ui'));
    expect(n.t.events.filter((e) => e.event === 'ui').map((e) => e.data)).toEqual([{ launcher: 'show', label: CARD_TEXT.stoppedCopyLine }]);
    for (const a of traces(WRONG)) expect(JSON.stringify(n.t.portMessages)).not.toContain(a);
    // No clock takes it away, on show or hidden.
    for (let k = 0; k < 2 * (CARD_FAILED_MS / 1000); k++) o.b.timers.advance(1_000);
    n.t.setVisibility('hidden');
    o.b.timers.advance(6 * 3_600_000);
    n.t.setVisibility('visible');
    await sleepReal(20);
    expect(n.t.launcher.card).toEqual(NOTICE);
    expect(await owedKeys(o.b)).toHaveLength(1);
    // The tap dismisses it, opens nothing, and nothing is owed any more.
    const opened = n.t.opened.length;
    n.t.launcher.click();
    await waitLauncher(n.t, null);
    expect(n.t.opened).toHaveLength(opened);
    await idle(n);
    expect(await owedKeys(o.b)).toEqual([]);
    await showsNothing(await reload({ b: o.b, r: n }));
  });

  it('a failed sign-in, then a reload with the warning untapped: the notice; reloaded again untapped: the notice again', async () => {
    const o = await offering();
    o.release(apiError(500, 'internal'));
    expect((await o.pending).error).toBeDefined();
    await waitLauncher(o.r.t, CARD_TEXT.failedLabel);
    await idle(o.r);
    const n = await reload(o);
    await waitLauncher(n.t, CARD_TEXT.stoppedCopyLine);
    expect(n.t.launcher.card).toEqual(NOTICE);
    const again = await reload({ b: o.b, r: n });
    await waitLauncher(again.t, CARD_TEXT.stoppedCopyLine);
    expect(await owedKeys(o.b)).toHaveLength(1);
  });

  it('the tab is closed in the middle of the sign-in, the copy on offer: the next start shows the notice (before: only counted)', async () => {
    const o = await offering();
    await idle(o.r);
    // The closed tab's `login()` is never answered (the harness rejects its wait).
    void o.pending.catch(() => undefined);
    const n = await reload(o);
    await waitLauncher(n.t, CARD_TEXT.stoppedCopyLine);
    expect(n.t.launcher.card).toEqual(NOTICE);
    // The closed tab's report is still the counted one.
    await n.t.waitUntil(() => discards(o.sent).length > 0, 'the closed tab’s report');
    expect(discards(o.sent)).toEqual([[['stellar', 'evm', 'near'], 'copy_page_closed']]);
  });

  it('the key confirmed what was offered, then a reload: no notice, and nothing is owed', async () => {
    const o = await offering();
    await idle(o.r);
    expect(await owedKeys(o.b)).toHaveLength(1);
    o.release();
    expect((await o.pending).error).toBeUndefined();
    await persisted(o.r.t);
    await idle(o.r);
    expect(await owedKeys(o.b)).toEqual([]);
    const n = await reload(o);
    await idle(n);
    await sleepReal(40);
    expect(warned(n.t, 0)).toEqual([]);
    expect(n.t.launcher.history).not.toContain(CARD_TEXT.stoppedCopyLine);
  });

  it.each([
    ['the stop card (“Sign in again”)', WRONG, undefined, CARD_TEXT.stopped],
    ['the failure card', OWN, apiError(500, 'internal'), CARD_TEXT.failedLabel],
  ] as const)('the warning tapped on %s, then a reload: no notice', async (_what, addresses, answer, label) => {
    const o = await offering(addresses);
    o.release(answer ? answer.clone() : undefined);
    expect((await o.pending).error).toBeDefined();
    await waitLauncher(o.r.t, label);
    await idle(o.r);
    expect(await owedKeys(o.b)).toHaveLength(1);
    o.r.t.launcher.click();
    await o.r.t.waitUntil(() => o.r.t.launcher.label !== label, 'the card tapped away');
    await idle(o.r);
    expect(await owedKeys(o.b)).toEqual([]);
    const n = await reload(o);
    await idle(n);
    await sleepReal(40);
    expect(warned(n.t, 0)).toEqual([]);
  });

  it('the notice tapped in the same document (a cancel), then a reload: no notice', async () => {
    const o = await offering();
    await o.r.t.request('hana_cancelLogin');
    o.release();
    expect((await o.pending).error).toMatchObject({ code: 'login_cancelled' });
    await waitLauncher(o.r.t, CARD_TEXT.stoppedCopyLine);
    await idle(o.r);
    expect(await owedKeys(o.b)).toHaveLength(1);
    o.r.t.launcher.click();
    await waitLauncher(o.r.t, null);
    await idle(o.r);
    expect(await owedKeys(o.b)).toEqual([]);
    await showsNothing(await reload(o));
  });

  it('a sign-out does not settle it (the warning is about the clipboard, not the session): the saved copies are forgotten, the debt is not; the next start shows the notice', async () => {
    const o = await offering();
    o.release(apiError(500, 'internal'));
    expect((await o.pending).error).toBeDefined();
    await waitLauncher(o.r.t, CARD_TEXT.failedLabel);
    expect((await o.r.t.request('hana_logout')).result).toBeNull();
    await waitLauncher(o.r.t, CARD_TEXT.stoppedCopyLine);
    await idle(o.r);
    expect(await savedKeys(o.b)).toEqual([]);
    expect(await owedKeys(o.b)).toHaveLength(1);
    const n = await reload(o);
    await waitLauncher(n.t, CARD_TEXT.stoppedCopyLine);
    // A sign-out in the new document does not take the notice away either.
    expect((await n.t.request('hana_logout')).result).toBeNull();
    await idle(n);
    expect(n.t.launcher.card).toEqual(NOTICE);
    expect(await owedKeys(o.b)).toHaveLength(1);
  });

  it(`the age limit: an entry older than ${COPY_WARNING_MAX_AGE_MS / 3_600_000} h is dropped unseen and deleted at the next start; a younger one is shown`, async () => {
    for (const [age, shown] of [
      [COPY_WARNING_MAX_AGE_MS - 60_000, true],
      [COPY_WARNING_MAX_AGE_MS + 60_000, false],
    ] as const) {
      const o = await offering();
      o.release(apiError(500, 'internal'));
      expect((await o.pending).error).toBeDefined();
      await idle(o.r);
      const [key] = await owedKeys(o.b);
      o.r.t.pageHide();
      o.r.t.close();
      await (await store(o.b)).put(key!, { v: 1, t: 'copy-warning', sinceMs: Math.floor(o.b.timers.now) - age });
      const n = await laterTab(o.b);
      if (shown) {
        await waitLauncher(n.t, CARD_TEXT.stoppedCopyLine);
        expect(await owedKeys(o.b)).toEqual([key]);
      } else {
        await showsNothing(n);
        expect(await owedKeys(o.b)).toEqual([]);
      }
    }
  });

  it('another app’s vault in this browser shows nothing and leaves the entry; this app’s next start still shows the notice', async () => {
    const o = await offering();
    o.release(apiError(500, 'internal'));
    expect((await o.pending).error).toBeDefined();
    await idle(o.r);
    const keys = await owedKeys(o.b);
    o.r.t.pageHide();
    o.r.t.close();
    const other = await tab(o.b, { config: makeConfig({ appId: 'app_other', serverTimeMs: o.b.timers.now }) });
    await showsNothing(other);
    expect(await owedKeys(o.b)).toEqual(keys);
    other.t.close();
    const n = await laterTab(o.b);
    await waitLauncher(n.t, CARD_TEXT.stoppedCopyLine);
  });

  it('a second tab that starts while the first tab’s sign-in is still running shows nothing; the key confirms there: still nothing', async () => {
    const o = await offering();
    await idle(o.r);
    const second = await laterTab(o.b);
    await showsNothing(second);
    expect(await owedKeys(o.b)).toHaveLength(1);
    o.release();
    expect((await o.pending).error).toBeUndefined();
    await persisted(o.r.t);
    await idle(o.r);
    await sleepReal(40);
    expect(await owedKeys(o.b)).toEqual([]);
    expect(warned(second.t, 0)).toEqual([]);
    expect(second.t.launcher.history).not.toContain(CARD_TEXT.stoppedCopyLine);
  });

  it('a second tab that starts during the first tab’s sign-in: when that sign-in fails, both warn; a tap in the second settles the debt and leaves the first tab’s card', async () => {
    const o = await offering();
    await idle(o.r);
    const second = await laterTab(o.b);
    await showsNothing(second);
    o.release(apiError(500, 'internal'));
    expect((await o.pending).error).toBeDefined();
    await waitLauncher(o.r.t, CARD_TEXT.failedLabel);
    await waitLauncher(second.t, CARD_TEXT.stoppedCopyLine);
    expect(second.t.launcher.card).toEqual(NOTICE);
    second.t.launcher.click();
    await waitLauncher(second.t, null);
    await idle(second);
    expect(await owedKeys(o.b)).toEqual([]);
    expect(o.r.t.launcher.card).toEqual({ state: 'failed', heading: CARD_TEXT.failedAfterCopy, button: CARD_TEXT.stoppedButton });
  });

  it('a second tab that starts during the first tab’s sign-in, and the first tab is then closed: the second shows the notice', async () => {
    const o = await offering();
    await idle(o.r);
    const second = await laterTab(o.b);
    await showsNothing(second);
    void o.pending.catch(() => undefined);
    o.r.t.pageHide();
    o.r.t.close();
    await waitLauncher(second.t, CARD_TEXT.stoppedCopyLine);
    expect(second.t.launcher.card).toEqual(NOTICE);
  });

  it('a second tab that starts while the first shows its warning untapped: the notice there too (the clipboard is the device’s)', async () => {
    const o = await offering(WRONG);
    o.release();
    expect((await o.pending).error).toMatchObject({ code: 'wallet_check_failed' });
    await waitLauncher(o.r.t, CARD_TEXT.stopped);
    await idle(o.r);
    const second = await laterTab(o.b);
    await waitLauncher(second.t, CARD_TEXT.stoppedCopyLine);
    expect(o.r.t.launcher.card).toEqual({ state: 'stopped', heading: CARD_TEXT.stoppedAfterCopy, button: CARD_TEXT.stoppedButton });
  });

  it('a store that refuses the entry: the sign-in, the copy and the card’s own warning are as before; a reload then shows nothing (the behaviour before this entry existed)', async () => {
    const refusing = (b: Browser) => async (): Promise<RecordStore> => {
      const s = await openRecordStore(b.idb);
      return { ...s, put: (key, record) => (key.startsWith('copy|') ? Promise.reject(new Error('quota')) : s.put(key, record)) };
    };
    const { b, sent } = world({ recorded: OWN });
    await store(b);
    const r = await tab(b, { more: { openStore: refusing(b) } });
    await plant(b, OWN);
    const release = held(b);
    const { run, pending } = await startLogin(r.t);
    await leaves(r.t, run);
    await r.t.waitUntil(() => Object.keys(offeredCopy(r.t)).length === 3, 'the copy controls');
    release(apiError(500, 'internal'));
    expect((await pending).error).toBeDefined();
    await waitLauncher(r.t, CARD_TEXT.failedLabel);
    expect(r.t.launcher.card).toEqual({ state: 'failed', heading: CARD_TEXT.failedAfterCopy, button: CARD_TEXT.stoppedButton });
    await idle(r);
    expect(discards(sent)).toEqual([[['stellar', 'evm', 'near'], 'copy_other']]);
    expect(await owedKeys(b)).toEqual([]);
    await showsNothing(await reload({ b, r }));
  });

  it('a browser whose storage is blocked at the next start: nothing is shown and the vault starts as it does without storage', async () => {
    const o = await offering();
    o.release(apiError(500, 'internal'));
    expect((await o.pending).error).toBeDefined();
    await idle(o.r);
    o.r.t.pageHide();
    o.r.t.close();
    o.b.storeFails = true;
    const n = await laterTab(o.b);
    await idle(n);
    await sleepReal(40);
    expect(warned(n.t, 0)).toEqual([]);
    expect(n.t.events.find((e) => e.event === 'ready')!.data).toMatchObject({ warning: 'storage_unavailable' });
  });

  it.each(['0.0.0', '0.3.1', '0.5.3', '0.6.0'])('a page on SDK %s: a sign-in whose card offered the copy sends the page exactly the messages of one that offered none (names and order), and resolves the same', async (sdk) => {
    const { b } = world({ recorded: OWN });
    const r = await tab(b, { sdk });
    const told = async (): Promise<{ names: string[]; addresses: unknown; offered: boolean }> => {
      const from = r.t.portMessages.length;
      const cards = r.t.launcher.cards.length;
      const release = hold(b);
      const { run, pending } = await startLogin(r.t);
      await leaves(r.t, run);
      await r.t.waitUntil(() => (r.t.launcher.card?.lines?.length ?? 0) === 3, 'the card’s lines');
      await sleepReal(40);
      release();
      const reply = await pending;
      expect(reply.error).toBeUndefined();
      await persisted(r.t);
      await idle(r);
      const names = r.t.portMessages.slice(from).map((m) => {
        const x = m as { event?: string; data?: { stage?: string; label?: unknown }; id?: string };
        if (x.event === 'loginProgress') return `progress:${x.data?.stage}`;
        if (x.event === 'ui') return `ui:${String(x.data?.label)}`;
        return x.event ?? 'reply';
      });
      return { names, addresses: (reply.result as { addresses: unknown }).addresses, offered: r.t.launcher.cards.slice(cards).some((c) => (c.lines ?? []).some((l) => l.copy)) };
    };
    // The first sign-in has no saved copy yet (the check's lines alone: no copy); it writes one; the second offers it.
    const without = await told();
    expect(without.offered).toBe(false);
    const withCopy = await told();
    expect(withCopy.offered).toBe(true);
    expect(withCopy.addresses).toEqual(without.addresses);
    // The card's words and the sign-in's stages each in their own order (when the card first shows against the stages
    // is the window's own timing, the same with and without a copy).
    const stages = (names: string[]) => names.filter((n) => n.startsWith('progress:') || n === 'reply' || n.startsWith('unconfirmed'));
    const words = (names: string[]) => names.filter((n) => n.startsWith('ui:') && n !== 'ui:');
    expect(stages(withCopy.names)).toEqual(stages(without.names));
    expect(words(withCopy.names)).toEqual(words(without.names));
    expect(words(withCopy.names)).toEqual([`ui:${CARD_TEXT.loading}`, `ui:${CARD_TEXT.ready}`]);
    for (const w of [CARD_TEXT.copy, CARD_TEXT.copied, CARD_TEXT.stoppedCopyLine, OWN.evm]) expect(JSON.stringify(r.t.portMessages.filter((m) => (m as { event?: string }).event === 'ui'))).not.toContain(w);
  });
});

describe('never retried (D992): released SDKs see nothing new', { retry: 0 }, () => {
  it.each(['0.0.0', '0.3.1', '0.5.3', '0.6.0'])('a page on SDK %s: a sign-in with a saved copy sends the page exactly the messages of one without (names and order), and resolves the same', async (sdk) => {
    const { b } = world();
    const r = await tab(b, { sdk });
    /** The names of what the port carried for one sign-in: events (a stage by its name) and the reply. */
    const told = async (): Promise<{ names: string[]; addresses: unknown }> => {
      const from = r.t.portMessages.length;
      const release = hold(b);
      const { run, pending } = await startLogin(r.t);
      const { id } = followSlot(run.params.followKey as Uint8Array, 2);
      await r.t.waitUntil(() => b.backend.relay.has(id), 'the leave notice');
      r.t.dispatch({ data: { v: 1, t: 'hana:auth-progress', stage: 'left' }, origin: ENV2.authOrigin, source: run.popup });
      await sleepReal(40);
      release();
      const reply = await pending;
      expect(reply.error).toBeUndefined();
      await persisted(r.t);
      await idle(r);
      const names = r.t.portMessages.slice(from).map((m) => {
        const x = m as { event?: string; data?: { stage?: string; label?: unknown }; id?: string };
        if (x.event === 'loginProgress') return `progress:${x.data?.stage}`;
        if (x.event === 'ui') return `ui:${String(x.data?.label)}`;
        return x.event ?? 'reply';
      });
      return { names, addresses: (reply.result as { addresses: unknown }).addresses };
    };
    // Without a copy (the first sign-in writes one), then with it.
    const without = await told();
    expect(r.saved).toEqual([]);
    const withCopy = await told();
    expect(r.saved).toEqual(['lines:stellar,evm,near', 'end:key']);
    expect(withCopy.addresses).toEqual(without.addresses);
    // The first sign-in ends an empty state and the second replaces a session: only what a newer sign-in always adds
    // (the old session's end) may differ, never anything about the copy.
    // (The ready card hides by a timer after the reply, `ui` with an empty label: it falls on either side of the cut.)
    const core = (names: string[]) => names.filter((n) => n.startsWith('progress:') || (n.startsWith('ui:') && n !== 'ui:') || n === 'reply' || n.startsWith('unconfirmed'));
    expect(core(withCopy.names)).toEqual(core(without.names));
    expect(withCopy.names.filter((n) => n.startsWith('unconfirmed') || n.startsWith('progress:wallet_'))).toEqual([]);
  });
});

describe('never retried (D992): a wrong entry costs a wrong short line until the key, and nothing else', { retry: 0 }, () => {
  it('a planted entry (another wallet’s short forms, correctly sealed): shown shortened and “Still loading”; the key replaces it; the sign-in finishes with the key’s addresses; no report, no mark, the page told nothing', async () => {
    const { b, sent } = world();
    await store(b);
    const r = await tab(b);
    await plant(b, WRONG);
    const from = r.t.portMessages.length;
    const release = hold(b);
    const { run, pending } = await startLogin(r.t);
    await leaves(r.t, run);
    await r.t.waitUntil(() => (r.t.launcher.card?.lines?.length ?? 0) === 3, 'the card’s lines');
    expect(cardLines(r.t)).toEqual(loadingLines(WRONG));
    // Never a whole address in the card, never anything of it to the page.
    expect(JSON.stringify(r.t.launcher.cards)).not.toContain(WRONG.evm);
    for (const a of traces(WRONG)) {
      expect(pageSaw(r.t, from)).not.toContain(a);
      expect(JSON.stringify(r.t.parent.posted)).not.toContain(a);
      expect(launcherEvents(r.t)).not.toContain(a);
    }
    release();
    const reply = await pending;
    expect(reply.error).toBeUndefined();
    expect((reply.result as { addresses: unknown }).addresses).toMatchObject(OWN);
    expect(r.saved).toEqual(['lines:stellar,evm,near', 'end:key']);
    expect(readyLines(r.t)).toEqual(FINGERPRINT_CHAINS.map((c) => `${c} ${shortWalletAddress(c, OWN[c])}`));
    // Nothing the card ever marked ready was the planted wallet's.
    for (const c of r.t.launcher.cards.filter((x) => x.state === 'ready')) expect(JSON.stringify(c)).not.toContain(shortWalletAddress('evm', WRONG.evm));
    await persisted(r.t);
    await idle(r);
    // Replaced quietly: the stored entry is now the key's; no staff alert, no withdrawal, no mismatch mark, and the
    // next sign-in on this page still runs its early check (decision 7).
    const copy = (await copyOf(b))!;
    for (const c of FINGERPRINT_CHAINS) expect(copy.matches(c, OWN[c])).toBe(true);
    expect(sent.filter((s) => EARLY_REPORTS.includes(s.path))).toEqual([]);
    expect(await savedKeys(b, 'early|')).toEqual([]);
    const lookups = sent.filter((s) => s.path === '/v1/wallets/lookup').length;
    const open = hold(b);
    const again = await startLogin(r.t);
    await leaves(r.t, again.run);
    await r.t.waitUntil(() => (r.t.launcher.card?.lines?.length ?? 0) === 3, 'the card’s lines');
    expect(cardLines(r.t)).toEqual(loadingLines(OWN));
    open();
    expect((await again.pending).error).toBeUndefined();
    expect(sent.filter((s) => s.path === '/v1/wallets/lookup').length).toBe(lookups + 1);
  });

  it('a planted entry the on-chain check contradicts comes down before the key: the check’s own lines stay', async () => {
    const { b, sent } = world({ recorded: OWN });
    const r = await tab(b);
    await plant(b, { ...OWN, evm: WRONG.evm });
    const release = hold(b);
    const { run, pending } = await startLogin(r.t);
    await leaves(r.t, run);
    await r.t.waitUntil(() => r.saved.includes('end:gone'), 'the copy’s lines taken down');
    // The entry is deleted at once (not at the sign-in's end).
    expect(await savedKeys(b)).toEqual([]);
    await r.t.waitUntil(() => (r.t.launcher.card?.lines?.length ?? 0) === 2, 'the check’s lines');
    // The chain the two disagreed on shows nothing until the key says which was right.
    expect(cardLines(r.t)).toEqual([`stellar ${shortWalletAddress('stellar', OWN.stellar)} ${CARD_TEXT.stillLoading}`, `near ${shortWalletAddress('near', OWN.near)} ${CARD_TEXT.stillLoading}`]);
    release();
    expect((await pending).error).toBeUndefined();
    await persisted(r.t);
    await idle(r);
    expect(r.saved).toEqual(['lines:stellar,evm,near', 'end:gone']);
    expect(sent.filter((s) => EARLY_REPORTS.includes(s.path))).toEqual([]);
    expect((await copyOf(b))!.matches('evm', OWN.evm)).toBe(true);
  });

  it('an entry for a wallet the sign-in reads as never opened: nothing shown (“Creating your wallet…”), the entry deleted', async () => {
    const { b } = world({ fresh: true });
    const r = await tab(b);
    await plant(b, WRONG);
    const release = hold(b);
    const { run, pending } = await startLogin(r.t);
    // (The label the page is told is the same fixed words for a first sign-in; the card's heading differs.)
    await leaves(r.t, run);
    await r.t.waitUntil(() => r.marks.includes(EARLY_MARKS.savedRead), 'the read');
    await sleepReal(30);
    expect(r.t.launcher.card).toEqual({ state: 'creating', heading: CARD_TEXT.creating });
    expect(await savedKeys(b)).toEqual([]);
    release();
    expect((await pending).error).toBeUndefined();
    expect(r.saved).toEqual([]);
    expect(r.t.launcher.cards.every((c) => !c.lines)).toBe(true);
  });

  it.each([
    ['garbled bytes', async (b: Browser) => void (await (await store(b)).put(keyOf(G), { v: 1, t: 'saved-lines', savedAtMs: b.timers.now, salt: new Uint8Array(16), iv: new Uint8Array(12), ct: new Uint8Array(64).fill(7) }))],
    ['a value of another shape', async (b: Browser) => void (await (await store(b)).put(keyOf(G), { hello: 'world' } as never))],
    ['an entry older than 90 days', async (b: Browser) => plant(b, OWN, { at: b.timers.now - SAVED_COPY_MAX_AGE_MS - 1 })],
    ['an entry dated in the future', async (b: Browser) => plant(b, OWN, { at: b.timers.now + HOUR })],
    ['an entry sealed for another partner site', async (b: Browser) => void (await (await store(b)).put(keyOf(G), (await sealSavedCopy(SUB, bindingOf(G, { parentOrigin: 'https://other.test' }), { path: PATH, addresses: OWN }, b.timers.now)) as SavedLinesRecord))],
    ['an entry sealed for another app', async (b: Browser) => void (await (await store(b)).put(keyOf(G), (await sealSavedCopy(SUB, bindingOf(G, { appId: 'app_other' }), { path: PATH, addresses: OWN }, b.timers.now)) as SavedLinesRecord))],
  ])('%s: no line, the entry deleted at its read, the sign-in as today, a good entry written at its end', async (_what, put) => {
    const { b } = world();
    const r = await tab(b);
    await put(b);
    const release = hold(b);
    const { run, pending } = await startLogin(r.t);
    await leaves(r.t, run);
    await r.t.waitUntil(() => r.marks.includes(EARLY_MARKS.start), 'the early part');
    await sleepReal(40);
    expect(r.t.launcher.card).toEqual({ state: 'loading', heading: CARD_TEXT.loading });
    expect(await savedKeys(b)).toEqual([]);
    release();
    expect((await pending).error).toBeUndefined();
    await persisted(r.t);
    await idle(r);
    expect(r.saved).toEqual([]);
    expect(r.marks).not.toContain(EARLY_MARKS.savedRead);
    expect((await copyOf(b))!.lines).toEqual(lines(OWN));
  });

  it('an entry for another path of the same identity (it has linked or unlinked since): nothing shown; rewritten for today’s path at the end', async () => {
    const { b } = world();
    const r = await tab(b);
    await plant(b, WRONG, { path: `${SCOPE}#email#e-root#0` });
    const release = hold(b);
    const { run, pending } = await startLogin(r.t);
    await leaves(r.t, run);
    await r.t.waitUntil(() => r.marks.includes(EARLY_MARKS.savedRead), 'the read');
    await sleepReal(30);
    expect(r.t.launcher.card).toEqual({ state: 'loading', heading: CARD_TEXT.loading });
    release();
    expect((await pending).error).toBeUndefined();
    await persisted(r.t);
    await idle(r);
    expect(r.saved).toEqual([]);
    const copy = (await copyOf(b))!;
    expect(copy.forPath(PATH)).toBe(true);
    expect(copy.matches('evm', OWN.evm)).toBe(true);
  });

  it('this page’s early checks stopped (an earlier mismatch): no saved line either; the copy is still written', async () => {
    const { b } = world({ recorded: { ...OWN, evm: WRONG.evm } });
    const r = await tab(b);
    await signIn(r);
    expect(await savedKeys(b)).toEqual([keyOf(G)]);
    const cardsBefore = r.t.launcher.cards.length;
    const release = hold(b);
    const { run, pending } = await startLogin(r.t);
    await leaves(r.t, run);
    await sleepReal(40);
    expect(r.t.launcher.card).toEqual({ state: 'loading', heading: CARD_TEXT.loading });
    release();
    expect((await pending).error).toBeUndefined();
    await persisted(r.t);
    await idle(r);
    expect(r.t.launcher.cards.slice(cardsBefore).every((c) => !c.lines)).toBe(true);
    expect((await copyOf(b))!.lines).toEqual(lines(OWN));
  });
});

describe('never retried (D992): what forgets the copies, and what keeps them', { retry: 0 }, () => {
  /** A browser with this app's copies of two identities, another app's entry, and a root pin: only the first go. */
  async function signedInTwice() {
    const { b } = world();
    const r = await tab(b);
    await signIn(r, SUB2);
    await signIn(r);
    const s = await store(b);
    const other = savedLinesKey(ENV2.signer, 'app_other', SCOPE, identityKeyHex(SCOPE, 'google', SUB));
    await s.put(other, (await sealSavedCopy(SUB, bindingOf(G, { appId: 'app_other' }), { path: PATH, addresses: OWN }, b.timers.now)) as SavedLinesRecord);
    const pin = rootPinKey(ENV2.signer, APP_ID, SCOPE, 'a'.repeat(64));
    await s.put(pin, { v: 1, t: 'root-pin', root: 'b'.repeat(64) });
    expect(await savedKeys(b, MINE)).toEqual([keyOf(G), keyOf(G2)].sort());
    return { b, r, other, pin };
  }

  it('a sign-out forgets every copy of this app in this browser before it answers; another app’s entry and the pins stay; the next sign-in shows words only', async () => {
    const { b, r, other, pin } = await signedInTwice();
    expect((await r.t.request('hana_logout')).result).toBeNull();
    expect(await savedKeys(b, MINE)).toEqual([]);
    expect(await savedKeys(b)).toEqual([other]);
    expect(await (await store(b)).get(pin)).toBeDefined();
    const cardsBefore = r.t.launcher.cards.length;
    const release = hold(b);
    const { run, pending } = await startLogin(r.t);
    await leaves(r.t, run);
    await sleepReal(40);
    expect(r.t.launcher.card).toEqual({ state: 'loading', heading: CARD_TEXT.loading });
    release();
    expect((await pending).error).toBeUndefined();
    expect(r.t.launcher.cards.slice(cardsBefore).every((c) => !c.lines)).toBe(true);
  });

  it('a sign-out while a sign-in’s copy is still being written: nothing is left behind', async () => {
    const { b } = world();
    const r = await tab(b);
    const { pending } = await startLogin(r.t);
    expect((await pending).error).toBeUndefined();
    // No wait for the background write: the sign-out comes straight after `done`.
    expect((await r.t.request('hana_logout')).result).toBeNull();
    await idle(r);
    expect(await savedKeys(b)).toEqual([]);
  });

  it('a sign-out in another tab of this app forgets them here too', async () => {
    const { b, r, other } = await signedInTwice();
    const c = b.bus.channel(`hana-vault:${APP_ID}`);
    c.postMessage({ v: 1, t: 'logout' });
    c.close();
    await r.t.waitUntil(() => r.t.events.some((e) => e.event === 'disconnect'), 'this tab’s session ended');
    for (let i = 0; i < 200 && (await savedKeys(b, MINE)).length > 0; i++) await sleepReal(5);
    expect(await savedKeys(b)).toEqual([other]);
  });

  it('the API says this device was signed out (Passport Home’s “Sign out this device”): the page’s next load forgets them', async () => {
    const { b, r, other } = await signedInTwice();
    await r.t.waitUntil(() => b.backend.shares.size > 0, 'the share made');
    for (const share of b.backend.shares.values()) share.revoked = true;
    const next = await tab(b);
    expect(((await next.t.ready()) as { status: string }).status).toBe('logged_out');
    for (let i = 0; i < 200 && (await savedKeys(b, MINE)).length > 0; i++) await sleepReal(5);
    expect(await savedKeys(b)).toEqual([other]);
  });

  it('kept: a session that ran out, a share the API calls expired, a newer sign-in replacing the session, a page reload', async () => {
    // Ran out here.
    const one = await signedInTwice();
    one.b.timers.advance(12 * HOUR);
    await one.r.t.waitEvent('sessionExpired');
    await sleepReal(30);
    expect(await savedKeys(one.b, MINE)).toEqual([keyOf(G), keyOf(G2)].sort());
    // The API refuses the unlock of the next load as expired (not revoked).
    const two = await signedInTwice();
    await two.r.t.waitUntil(() => two.b.backend.shares.size > 0, 'the share made');
    two.b.backend.overrides.set('/v1/vault/unlock', () => Promise.resolve(apiError(410, 'share_expired')));
    const next = await tab(two.b);
    expect(((await next.t.ready()) as { status: string }).status).toBe('logged_out');
    await sleepReal(30);
    expect(await savedKeys(two.b, MINE)).toEqual([keyOf(G), keyOf(G2)].sort());
    // A newer sign-in (another identity) replaced the session twice already in `signedInTwice`: both entries are there.
  });
});

// PR 277's review (2026-12-09): a session that ran out before this browser next spoke to the API never heard a "Sign
// out this device" from Passport Home. Before its record is discarded the API is asked once (a signed revoke with a
// counter no share can be at: it changes nothing and the refusal names the share's state), and the copies go only on
// the exact answer `410 share_revoked`.
const RECORD_ID = recordKey(ENV2.signer, APP_ID, SCOPE, 0);
const ASK_KEY = askAgainKey(RECORD_ID);
const asks = (b: Browser) => b.backend.calls.filter((c) => c.path === '/v1/vault/revoke');
const askCounters = (b: Browser) => asks(b).map((c) => (c.body as { counter: number }).counter);
/** The "ask again" entry in this browser's store (D996), parsed; null when there is none. */
const askEntry = async (b: Browser): Promise<AskAgainRecord | null> => parseAskAgain(await (await store(b)).get(ASK_KEY));
/**
 * Two identities signed in; the session's end passes (for the API too). The stay-signed-in record is then put back
 * as it was: what a browser that was shut before the end leaves behind for its next start. `asked: false`: and the
 * tab that was open asked nothing (no "ask again" entry is left by it), as a browser that was shut would not have.
 */
async function ranOutUnseen(o: { empty?: true; asked?: false } = {}) {
  const { b } = world();
  const r = await tab(b);
  await signIn(r, SUB2);
  await signIn(r);
  await r.t.waitUntil(() => [...b.backend.shares.values()].some((x) => !x.revoked), 'the share made');
  await idle(r);
  const s = await store(b);
  const other = savedLinesKey(ENV2.signer, 'app_other', SCOPE, identityKeyHex(SCOPE, 'google', SUB));
  await s.put(other, (await sealSavedCopy(SUB, bindingOf(G, { appId: 'app_other' }), { path: PATH, addresses: OWN }, b.timers.now)) as SavedLinesRecord);
  const record = (await s.get(RECORD_ID)) as RecordV1;
  expect(record.expiresAtMs).toBeGreaterThan(b.timers.now);
  b.timers.advance(13 * HOUR);
  await r.t.waitEvent('sessionExpired');
  await idle(r);
  expect(await s.get(RECORD_ID)).toBeUndefined();
  await s.put(RECORD_ID, record);
  if (o.asked === false) await s.delete(ASK_KEY);
  if (o.empty) await s.deleteAll(MINE);
  return { b, other, record, before: asks(b).length, live: [...b.backend.shares.values()].find((x) => !x.revoked)! };
}
/** The next page load (its config's server time is the API's now): logged out, and every piece of its background work done. */
const laterTab = (b: Browser, more?: Partial<VaultOptions>) => tab(b, { config: makeConfig({ serverTimeMs: b.timers.now }), ...(more ? { more } : {}) });
async function nextLoad(b: Browser, more?: Partial<VaultOptions>): Promise<Run> {
  const next = await laterTab(b, more);
  expect(((await next.t.ready()) as { status: string }).status).toBe('logged_out');
  await idle(next);
  return next;
}

describe('never retried (D992): a session that ran out asks once whether its device was signed out', { retry: 0 }, () => {

  it('signed out from Passport Home, then the session ran out unseen: the next load forgets this app’s copies (and only this app’s); nothing was unlocked', async () => {
    expect(SIGNED_OUT_ASK_COUNTER).toBe(Number.MAX_SAFE_INTEGER);
    const { b, other, before, live } = await ranOutUnseen();
    live.revoked = true;
    const counter = live.counter;
    await nextLoad(b);
    expect(askCounters(b).slice(before)).toEqual([SIGNED_OUT_ASK_COUNTER]);
    expect(b.backend.calls.filter((c) => c.path === '/v1/vault/unlock').length).toBe(0);
    expect(await savedKeys(b)).toEqual([other]);
    expect(live.counter).toBe(counter);
    expect(await (await store(b)).get(recordKey(ENV2.signer, APP_ID, SCOPE, 0))).toBeUndefined();
  });

  it('a plain expiry keeps them: the API calls the share expired, or still counts it live (a device clock ahead); the question changes nothing', async () => {
    // Ran out for the API too: the share is untouched (not revoked, its counter where it was). (This fake refuses the
    // question as a wrong counter; the real API names the expiry first, `410 share_expired`, pinned in
    // apps/api/test/vault.test.ts and answered below.)
    const one = await ranOutUnseen();
    const counter = one.live.counter;
    await nextLoad(one.b);
    expect(askCounters(one.b).slice(one.before)).toEqual([SIGNED_OUT_ASK_COUNTER]);
    expect(one.live.revoked).toBe(false);
    expect(one.live.counter).toBe(counter);
    expect(await savedKeys(one.b, MINE)).toEqual([keyOf(G), keyOf(G2)].sort());
    // Still live for the API (this device's clock ran ahead): refused as a wrong counter.
    const two = await ranOutUnseen();
    two.b.backend.overrides.set('/v1/vault/revoke', () => Promise.resolve(apiError(409, 'bad_counter', { expected: 2 })));
    await nextLoad(two.b);
    expect(asks(two.b).length).toBe(two.before + 1);
    expect(await savedKeys(two.b, MINE)).toEqual([keyOf(G), keyOf(G2)].sort());
    // The real API's answer for a share that ran out and was never revoked.
    const three = await ranOutUnseen();
    three.b.backend.overrides.set('/v1/vault/revoke', () => Promise.resolve(apiError(410, 'share_expired')));
    await nextLoad(three.b);
    expect(asks(three.b).length).toBe(three.before + 1);
    expect(await savedKeys(three.b, MINE)).toEqual([keyOf(G), keyOf(G2)].sort());
  });

  it('a share the API no longer knows (pruned 24 hours after it was made) keeps them: unknown says nothing about a sign-out', async () => {
    const { b, before } = await ranOutUnseen();
    b.backend.shares.clear();
    await nextLoad(b);
    expect(asks(b).length).toBe(before + 1);
    expect(await savedKeys(b, MINE)).toEqual([keyOf(G), keyOf(G2)].sort());
  });

  it('no answer keeps them: the API is down, the network fails, an answer that is not the exact one; asked once in that page load', async () => {
    for (const answer of [
      () => Promise.resolve(apiError(503, 'config_unavailable')),
      () => Promise.reject(new TypeError('network')),
      () => Promise.resolve(apiError(429, 'rate_limited')),
      () => Promise.resolve(apiError(401, 'invalid_signature')),
      () => Promise.resolve(apiError(410, 'session_ended', { reason: 'share_expired' })),
      () => Promise.resolve(json(200, { revoked: true, requestId: 'rq' })),
    ]) {
      const { b, before } = await ranOutUnseen();
      for (const share of b.backend.shares.values()) share.revoked = true;
      b.backend.overrides.set('/v1/vault/revoke', answer);
      const next = await nextLoad(b);
      expect(asks(b).length).toBe(before + 1);
      expect(await savedKeys(b, MINE)).toEqual([keyOf(G), keyOf(G2)].sort());
      // The record is gone either way, and nothing asks again in this page (a later page load does: D996, below).
      b.timers.advance(HOUR);
      await idle(next);
      expect(asks(b).length).toBe(before + 1);
      expect(await (await store(b)).get(RECORD_ID)).toBeUndefined();
    }
  });

  it('nothing is asked when this browser holds no copy of this app, or when the record is another page’s or another derivation’s', async () => {
    const none = await ranOutUnseen({ empty: true });
    for (const share of none.b.backend.shares.values()) share.revoked = true;
    await nextLoad(none.b);
    expect(asks(none.b).length).toBe(none.before);
    expect(await savedKeys(none.b)).toEqual([none.other]);
    // A record that is not this app's own (another derivation): discarded as before, no question, and nothing kept
    // to ask with later.
    const odd = await ranOutUnseen({ asked: false });
    const s = await store(odd.b);
    const id = recordKey(ENV2.signer, APP_ID, SCOPE, 0);
    await s.put(id, { ...((await s.get(id)) as RecordV1), derivationVersion: 99 });
    await nextLoad(odd.b);
    expect(asks(odd.b).length).toBe(odd.before);
    expect(await s.get(ASK_KEY)).toBeUndefined();
    expect(await savedKeys(odd.b, MINE)).toEqual([keyOf(G), keyOf(G2)].sort());
  });

  it('the page was open when it ran out: asked from there (its own timer), never awaited; revoked forgets, expired keeps', async () => {
    for (const revoked of [true, false]) {
      const { b } = world();
      const r = await tab(b);
      await signIn(r, SUB2);
      await signIn(r);
      await r.t.waitUntil(() => [...b.backend.shares.values()].some((x) => !x.revoked), 'the share made');
      await idle(r);
      // Passport Home's sign-out never reaches this page: its status reads get no answer.
      b.backend.overrides.set('/v1/vault/share-status', () => Promise.resolve(apiError(503, 'share_status_unavailable')));
      b.backend.overrides.set('/v1/app', () => Promise.resolve(apiError(503, 'config_unavailable')));
      if (revoked) for (const share of b.backend.shares.values()) share.revoked = true;
      const before = asks(b).length;
      b.timers.advance(13 * HOUR);
      await r.t.waitEvent('sessionExpired');
      await idle(r);
      expect(askCounters(b).slice(before)).toEqual([SIGNED_OUT_ASK_COUNTER]);
      expect(await savedKeys(b, MINE)).toEqual(revoked ? [] : [keyOf(G), keyOf(G2)].sort());
    }
  });

  it('a copy saved by a sign-in that finished while the question was out is not forgotten by its late answer', async () => {
    const { b, before } = await ranOutUnseen();
    for (const share of b.backend.shares.values()) share.revoked = true;
    let answer!: () => void;
    const held = new Promise<void>((res) => (answer = res));
    b.backend.overrides.set('/v1/vault/revoke', async () => {
      await held;
      return apiError(410, 'share_revoked');
    });
    const next = await laterTab(b);
    expect(((await next.t.ready()) as { status: string }).status).toBe('logged_out');
    await next.t.waitUntil(() => asks(b).length === before + 1, 'the question sent');
    // A whole sign-in and its copy's write, with the question still unanswered.
    const { pending } = await startLogin(next.t);
    expect((await pending).error).toBeUndefined();
    await persisted(next.t);
    for (let i = 0; i < 400 && !(await savedKeys(b, MINE)).includes(keyOf(G)); i++) await sleepReal(5);
    await (await store(b)).delete(keyOf(G2));
    answer();
    await idle(next);
    expect(asks(b).length).toBe(before + 1);
    expect(await savedKeys(b, MINE)).toContain(keyOf(G));
    // The answer was final all the same: nothing is left to ask with (D996).
    expect(await (await store(b)).get(ASK_KEY)).toBeUndefined();
  });
});

// D996: the record that is discarded when a session ran out alone held the key that signs the question, so a question
// without a final answer could never be put again. What the question needs is kept in an "ask again" entry, written
// before the record goes, and the question is put again at each later page load until the answer is final (revoked,
// or unknown), this browser holds no copy of the app, or the entry is 90 days old.
describe('never retried (D996): the question is asked again until its answer is final', { retry: 0 }, () => {
  const down = () => Promise.resolve(apiError(503, 'config_unavailable'));
  const both = [keyOf(G), keyOf(G2)].sort();
  /** A store that notes each write and delete of the record and the entry, in the order they were done (each when it completed). */
  function watched(b: Browser, log: string[], o: { failEntry?: true } = {}): Partial<VaultOptions> {
    const name = (key: string) => (key === RECORD_ID ? 'record' : key === ASK_KEY ? 'entry' : null);
    return {
      openStore: async (): Promise<RecordStore> => {
        const real = await openRecordStore(b.idb);
        return {
          ...real,
          put: async (key, value) => {
            if (o.failEntry && key === ASK_KEY) {
              log.push('put entry');
              throw new Error('quota');
            }
            await real.put(key, value);
            if (name(key)) log.push(`put ${name(key)}`);
          },
          delete: async (key) => {
            await real.delete(key);
            if (name(key)) log.push(`delete ${name(key)}`);
          },
          deleteIf: async (key, match) => {
            const done = await real.deleteIf(key, match);
            if (done && name(key)) log.push(`delete ${name(key)}`);
            return done;
          },
        };
      },
    };
  }

  it('the entry is written before the record goes, and holds only what the question needs: the non-extractable key pair, the share id, the page, the time', async () => {
    expect(ASK_AGAIN_MAX_AGE_MS).toBe(SAVED_COPY_MAX_AGE_MS);
    const { b, record, before } = await ranOutUnseen({ asked: false });
    // The question is never answered.
    b.backend.overrides.set('/v1/vault/revoke', () => new Promise<Response>(() => undefined));
    const log: string[] = [];
    const next = await laterTab(b, watched(b, log));
    expect(((await next.t.ready()) as { status: string }).status).toBe('logged_out');
    await next.t.waitUntil(() => asks(b).length === before + 1, 'the question sent');
    expect(log).toEqual(['put entry', 'delete record']);
    const s = await store(b);
    expect(await s.get(RECORD_ID)).toBeUndefined();
    const raw = (await s.get(ASK_KEY)) as Record<string, unknown>;
    expect(Object.keys(raw).sort()).toEqual(['parentOrigin', 'sessionKeyPair', 'shareId', 'sinceMs', 't', 'v']);
    const entry = (await askEntry(b))!;
    expect(entry).toMatchObject({ v: 1, t: 'ask-again', parentOrigin: PARTNER, sinceMs: Math.floor(b.timers.now) });
    expect([...entry.shareId]).toEqual([...record.shareId]);
    expect(entry.sessionKeyPair.privateKey.extractable).toBe(false);
    expect(entry.sessionKeyPair.privateKey.usages).toEqual(['sign']);
    await expect(crypto.subtle.exportKey('pkcs8', entry.sessionKeyPair.privateKey)).rejects.toThrow();
    // The key pair is the session's own (its public half is the record's session key); nothing else of the record.
    expect([...new Uint8Array(await crypto.subtle.exportKey('raw', entry.sessionKeyPair.publicKey))]).toEqual([...record.sessionPk]);
    for (const part of [PATH, SUB, OWN.evm, OWN.stellar, OWN.near, ...shorts(OWN)]) expect(JSON.stringify({ ...raw, shareId: [...entry.shareId] })).not.toContain(part);
  });

  for (const [what, answer] of [
    ['the API down', down],
    ['the network failing', () => Promise.reject(new TypeError('network'))],
    ['limited', () => Promise.resolve(apiError(429, 'rate_limited'))],
    ['an answer that names no state', () => Promise.resolve(apiError(401, 'invalid_signature'))],
  ] as const) {
    it(`no answer at first (${what}): the entry stays, the next load asks again, and "revoked" then forgets this app’s copies and the entry`, async () => {
      const { b, other, before, live } = await ranOutUnseen({ asked: false });
      live.revoked = true;
      b.backend.overrides.set('/v1/vault/revoke', answer);
      await nextLoad(b);
      expect(askCounters(b).slice(before)).toEqual([SIGNED_OUT_ASK_COUNTER]);
      expect(await savedKeys(b, MINE)).toEqual(both);
      expect(await askEntry(b)).not.toBeNull();
      expect(await (await store(b)).get(RECORD_ID)).toBeUndefined();
      // Still no answer at the next load: asked again, once, and kept.
      await nextLoad(b);
      expect(askCounters(b).slice(before)).toEqual([SIGNED_OUT_ASK_COUNTER, SIGNED_OUT_ASK_COUNTER]);
      expect(await askEntry(b)).not.toBeNull();
      // The API answers, a day later, after its cron has pruned the share's row: revoked, from its record (D996).
      b.backend.overrides.delete('/v1/vault/revoke');
      b.timers.advance(24 * HOUR);
      b.backend.pruneShare(live);
      await nextLoad(b);
      expect(asks(b).length).toBe(before + 3);
      expect(await savedKeys(b)).toEqual([other]);
      expect(await (await store(b)).get(ASK_KEY)).toBeUndefined();
      // Nothing is left to ask with: the load after that asks nothing.
      await nextLoad(b);
      expect(asks(b).length).toBe(before + 3);
      expect(b.backend.calls.filter((c) => c.path === '/v1/vault/unlock').length).toBe(0);
    });
  }

  it('"unknown" is final (the row pruned, never revoked): the copies stay, the entry goes, nothing asks again', async () => {
    const { b, before, live } = await ranOutUnseen({ asked: false });
    b.backend.overrides.set('/v1/vault/revoke', down);
    await nextLoad(b);
    expect(await askEntry(b)).not.toBeNull();
    b.backend.overrides.delete('/v1/vault/revoke');
    b.backend.pruneShare(live);
    await nextLoad(b);
    expect(asks(b).length).toBe(before + 2);
    expect(await savedKeys(b, MINE)).toEqual(both);
    expect(await (await store(b)).get(ASK_KEY)).toBeUndefined();
    await nextLoad(b);
    expect(asks(b).length).toBe(before + 2);
  });

  it('"expired" and "still live" are not final (the row is there and can still be revoked): asked again at the next load; revoked then forgets', async () => {
    for (const answer of [() => Promise.resolve(apiError(410, 'share_expired')), () => Promise.resolve(apiError(409, 'bad_counter', { expected: 2 })), () => Promise.resolve(apiError(410, 'session_ended', { reason: 'share_expired' }))]) {
      const { b, before, live } = await ranOutUnseen({ asked: false });
      b.backend.overrides.set('/v1/vault/revoke', answer);
      await nextLoad(b);
      await nextLoad(b);
      expect(asks(b).length).toBe(before + 2);
      expect(await askEntry(b)).not.toBeNull();
      expect(await savedKeys(b, MINE)).toEqual(both);
      // Every device of the account is signed out (a change of its sign-in methods) before the row is pruned.
      b.backend.overrides.delete('/v1/vault/revoke');
      live.revoked = true;
      await nextLoad(b);
      expect(asks(b).length).toBe(before + 3);
      expect(await savedKeys(b, MINE)).toEqual([]);
      expect(await (await store(b)).get(ASK_KEY)).toBeUndefined();
    }
  });

  // The page was open when the session ran out. `asleep`: the key had left memory at the idle limit, so the session
  // ended as a dormant one (its own route); otherwise the app's idle limit is as long as its session, and the key
  // was in memory to the end.
  for (const asleep of [true, false]) {
    it(`the page was open when the session ran out (${asleep ? 'its key out of memory' : 'its key in memory'}) and got no answer: the entry is written there, before the record goes, and a later load asks`, async () => {
      const { b } = world();
      const log: string[] = [];
      const r = await tab(b, { more: watched(b, log), ...(asleep ? {} : { config: makeConfig({ settings: { sessionTtlMs: HOUR, idleTtlMs: HOUR } }) }) });
      await signIn(r, SUB2);
      await signIn(r);
      await r.t.waitUntil(() => [...b.backend.shares.values()].some((x) => !x.revoked), 'the share made');
      await idle(r);
      const live = [...b.backend.shares.values()].find((x) => !x.revoked)!;
      b.backend.overrides.set('/v1/vault/share-status', () => Promise.resolve(apiError(503, 'share_status_unavailable')));
      b.backend.overrides.set('/v1/app', () => Promise.resolve(apiError(503, 'config_unavailable')));
      b.backend.overrides.set('/v1/vault/revoke', down);
      live.revoked = true;
      const before = asks(b).length;
      log.length = 0;
      if (asleep) {
        // The idle limit first (the key leaves memory, the session stays), then the session's end.
        b.timers.advance(2 * HOUR);
        expect(((await r.t.request('hana_status')).result as { status: string }).status).toBe('logged_in');
        b.timers.advance(11 * HOUR);
      } else {
        b.timers.advance(HOUR);
      }
      await r.t.waitEvent('sessionExpired');
      await idle(r);
      await r.t.waitUntil(() => log.includes('delete record'), 'the record deleted');
      expect(asks(b).length).toBe(before + 1);
      expect(log.filter((l) => l === 'put entry' || l === 'delete record')).toEqual(['put entry', 'delete record']);
      expect(await (await store(b)).get(RECORD_ID)).toBeUndefined();
      expect([...(await askEntry(b))!.shareId]).toEqual([...live.shareId]);
      expect(await savedKeys(b, MINE)).toEqual(both);
      for (const route of ['/v1/vault/share-status', '/v1/app', '/v1/vault/revoke']) b.backend.overrides.delete(route);
      await nextLoad(b);
      expect(asks(b).length).toBe(before + 2);
      expect(await savedKeys(b, MINE)).toEqual([]);
      expect(await (await store(b)).get(ASK_KEY)).toBeUndefined();
    });
  }

  it('90 days is a deletion limit: an entry that old, or dated ahead of the clock, is deleted unasked, whichever app’s; one a moment younger is asked', async () => {
    const { b, before, live } = await ranOutUnseen({ asked: false });
    live.revoked = true;
    b.backend.overrides.set('/v1/vault/revoke', down);
    await nextLoad(b);
    const s = await store(b);
    const entry = (await askEntry(b))!;
    const elsewhere = askAgainKey(recordKey(ENV2.signer, 'app_other', SCOPE, 0));
    const fresh = askAgainKey(recordKey(ENV2.signer, 'app_third', SCOPE, 0));
    b.backend.overrides.delete('/v1/vault/revoke');
    const now = b.timers.now;
    for (const [sinceMs, kept] of [
      [now - ASK_AGAIN_MAX_AGE_MS, false],
      [now + ASK_AGAIN_CLOCK_LEEWAY_MS + 1_000, false],
    ] as const) {
      await s.put(ASK_KEY, { ...entry, sinceMs });
      await s.put(elsewhere, { ...entry, sinceMs });
      await s.put(fresh, { ...entry, sinceMs: now - HOUR });
      const asked = asks(b).length;
      await nextLoad(b);
      expect(asks(b).length).toBe(asked);
      expect((await s.get(ASK_KEY)) !== undefined).toBe(kept);
      expect(await s.get(elsewhere)).toBeUndefined();
      // Another app's entry that is still in time is neither deleted nor asked from here.
      expect(await s.get(fresh)).toBeDefined();
      expect(await savedKeys(b, MINE)).toEqual(both);
    }
    // A moment inside the limit: asked, and the answer acted on (the copies are that session's: saved before it ran out).
    for (const who of [G, G2]) await plant(b, OWN, { who, at: now - ASK_AGAIN_MAX_AGE_MS + 30_000 });
    await s.put(ASK_KEY, { ...entry, sinceMs: now - ASK_AGAIN_MAX_AGE_MS + 60_000 });
    await nextLoad(b);
    expect(asks(b).length).toBe(before + 2);
    expect(await savedKeys(b, MINE)).toEqual([]);
  });

  it('an entry that is not one is deleted unasked: an extra field, an extractable key, a wrong share id, another type', async () => {
    const { b, live } = await ranOutUnseen({ asked: false });
    live.revoked = true;
    b.backend.overrides.set('/v1/vault/revoke', down);
    await nextLoad(b);
    const s = await store(b);
    const entry = (await askEntry(b))!;
    b.backend.overrides.delete('/v1/vault/revoke');
    const extractable = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
    for (const bad of [
      { ...entry, addresses: OWN },
      { ...entry, sessionKeyPair: extractable },
      { ...entry, shareId: new Uint8Array(15) },
      { ...entry, t: 'saved-lines' },
      { ...entry, v: 2 },
      { ...entry, parentOrigin: '' },
      { ...entry, sinceMs: -1 },
      'ask',
    ]) {
      expect(parseAskAgain(bad)).toBeNull();
      await s.put(ASK_KEY, bad as unknown as AskAgainRecord);
      const asked = asks(b).length;
      await nextLoad(b);
      expect(asks(b).length).toBe(asked);
      expect(await s.get(ASK_KEY)).toBeUndefined();
      expect(await savedKeys(b, MINE)).toEqual(both);
    }
    expect(parseAskAgain(entry)).toEqual(entry);
  });

  it('dropped with the saved copies: no copy of this app left means nothing to ask; a sign-out here forgets the entry too', async () => {
    const one = await ranOutUnseen({ asked: false });
    one.live.revoked = true;
    one.b.backend.overrides.set('/v1/vault/revoke', down);
    await nextLoad(one.b);
    expect(await askEntry(one.b)).not.toBeNull();
    one.b.backend.overrides.delete('/v1/vault/revoke');
    await (await store(one.b)).deleteAll(MINE);
    const asked = asks(one.b).length;
    await nextLoad(one.b);
    expect(asks(one.b).length).toBe(asked);
    expect(await (await store(one.b)).get(ASK_KEY)).toBeUndefined();
    expect(await savedKeys(one.b)).toEqual([one.other]);
    // A sign-in, then a sign-out, in a later page: the copies and the entry go together.
    const two = await ranOutUnseen({ asked: false });
    two.b.backend.overrides.set('/v1/vault/revoke', down);
    const next = await nextLoad(two.b);
    expect(await askEntry(two.b)).not.toBeNull();
    two.b.backend.overrides.delete('/v1/vault/revoke');
    await signIn(next);
    expect(await askEntry(two.b)).not.toBeNull();
    expect((await next.t.request('hana_logout')).error).toBeUndefined();
    await idle(next);
    expect(await savedKeys(two.b, MINE)).toEqual([]);
    expect(await (await store(two.b)).get(ASK_KEY)).toBeUndefined();
  });

  it('an entry written on another partner page is left alone: not asked from here, not deleted', async () => {
    const { b, live } = await ranOutUnseen({ asked: false });
    live.revoked = true;
    b.backend.overrides.set('/v1/vault/revoke', down);
    await nextLoad(b);
    const s = await store(b);
    const entry = (await askEntry(b))!;
    b.backend.overrides.delete('/v1/vault/revoke');
    await s.put(ASK_KEY, { ...entry, parentOrigin: 'https://elsewhere.example' });
    const asked = asks(b).length;
    await nextLoad(b);
    expect(asks(b).length).toBe(asked);
    expect((await askEntry(b))!.parentOrigin).toBe('https://elsewhere.example');
    expect(await savedKeys(b, MINE)).toEqual(both);
  });

  it('the entry could not be written (storage refused it): the question is still asked now, and its answer acted on', async () => {
    const { b, before, live } = await ranOutUnseen({ asked: false });
    live.revoked = true;
    const log: string[] = [];
    await nextLoad(b, watched(b, log, { failEntry: true }));
    expect(log.slice(0, 2)).toEqual(['put entry', 'delete record']);
    expect(asks(b).length).toBe(before + 1);
    expect(await savedKeys(b, MINE)).toEqual([]);
    expect(await (await store(b)).get(ASK_KEY)).toBeUndefined();
  });

  it('a late "revoked" forgets only the copies saved before the session ran out: a later sign-in’s copy stays, in whichever tab and load it was saved', async () => {
    const { b, before, live } = await ranOutUnseen({ asked: false });
    b.backend.overrides.set('/v1/vault/revoke', down);
    const next = await nextLoad(b);
    const entry = (await askEntry(b))!;
    expect(await savedKeys(b, MINE)).toEqual(both);
    // The person signs in again here (a new session, a new copy of their own), and the older device is signed out.
    b.timers.advance(1000);
    await signIn(next);
    await idle(next);
    const mine = (await (await store(b)).get(keyOf(G))) as SavedLinesRecord;
    expect(mine.savedAtMs).toBeGreaterThan(entry.sinceMs);
    expect(((await (await store(b)).get(keyOf(G2))) as SavedLinesRecord).savedAtMs).toBeLessThan(entry.sinceMs);
    live.revoked = true;
    b.backend.overrides.delete('/v1/vault/revoke');
    // A later page load (signed in, by the newer session) puts the old question again and is told "revoked".
    const later = await laterTab(b);
    expect(((await later.t.ready()) as { status: string }).status).toBe('logged_in');
    await idle(later);
    expect(asks(b).length).toBe(before + 2);
    expect(toHexOf(Uint8Array.from((asks(b).at(-1)!.body as { shareId: number[] }).shareId))).toBe(toHexOf(entry.shareId));
    // The other identity's copy, saved before the session ran out, is forgotten; the newer sign-in's is the very one it wrote.
    expect(await savedKeys(b, MINE)).toEqual([keyOf(G)]);
    expect(await (await store(b)).get(keyOf(G))).toEqual(mine);
    expect(await copyOf(b)).not.toBeNull();
    expect(await (await store(b)).get(ASK_KEY)).toBeUndefined();
  });

  // On this route the session on chain is still live (a record past its own end takes the "ran out" route instead),
  // so a kept key would still be good for something: with a counter that stays wrong the share is live too; with
  // "expired" the key could still end the chain session and withdraw the wallet's early-address record. So the key
  // is dropped with the record, as before D996, whatever the refusal (PR 281's re-check, the coordinator's choice).
  it('a page load’s unlock refused ("expired", a counter that stays wrong, a bad signature, a share the API does not know): the record and its key go, no entry is written and nothing is asked', async () => {
    for (const refusal of [
      () => Promise.resolve(apiError(410, 'share_expired')),
      () => Promise.resolve(apiError(409, 'bad_counter', { expected: 5 })),
      () => Promise.resolve(apiError(401, 'invalid_signature')),
      () => Promise.resolve(apiError(404, 'unknown_share')),
    ]) {
      const { b } = world();
      const r = await tab(b);
      await signIn(r);
      await r.t.waitUntil(() => [...b.backend.shares.values()].some((x) => !x.revoked), 'the share made');
      await idle(r);
      const live = [...b.backend.shares.values()].find((x) => !x.revoked)!;
      const before = asks(b).length;
      b.backend.overrides.set('/v1/vault/unlock', refusal);
      const next = await nextLoad(b);
      expect(((await next.t.ready()) as { status: string }).status).toBe('logged_out');
      expect(await (await store(b)).get(RECORD_ID)).toBeUndefined();
      expect(await (await store(b)).get(ASK_KEY)).toBeUndefined();
      expect(await savedKeys(b, 'ask|')).toEqual([]);
      expect(asks(b).length).toBe(before);
      expect(await savedKeys(b, MINE)).toEqual([keyOf(G)]);
      // The price: a sign-out of that device afterwards is not heard by this browser (nothing is left to ask with).
      b.backend.overrides.delete('/v1/vault/unlock');
      live.revoked = true;
      await nextLoad(b);
      expect(asks(b).length).toBe(before);
      expect(await savedKeys(b, MINE)).toEqual([keyOf(G)]);
    }
  });

  it('a newer session that runs out takes the entry’s place: one entry per browser and app, the newest', async () => {
    const { b } = await ranOutUnseen({ asked: false });
    b.backend.overrides.set('/v1/vault/revoke', down);
    const next = await nextLoad(b);
    const first = (await askEntry(b))!;
    await signIn(next);
    const second = [...b.backend.shares.values()].find((x) => !x.revoked && toHexOf(x.shareId) !== toHexOf(first.shareId))!;
    b.backend.overrides.set('/v1/vault/share-status', () => Promise.resolve(apiError(503, 'share_status_unavailable')));
    b.backend.overrides.set('/v1/app', () => Promise.resolve(apiError(503, 'config_unavailable')));
    b.timers.advance(13 * HOUR);
    await next.t.waitEvent('sessionExpired');
    await idle(next);
    const entry = (await askEntry(b))!;
    expect(toHexOf(entry.shareId)).toBe(toHexOf(second.shareId));
    expect(entry.sinceMs).toBeGreaterThan(first.sinceMs);
    expect((await (await store(b)).list('ask|')).map((e) => e.key)).toEqual([ASK_KEY]);
  });
});

// PR 277's review: a sign-out in another tab whose broadcast this tab never heard (it was frozen). This tab finds the
// stay-signed-in record gone at its next use and ends (D949); the copies are forgotten here too.
describe('never retried (D992): a sign-out in another tab that this tab never heard', { retry: 0 }, () => {
  /** A tab that sends on the app's channel but hears nothing on it. */
  async function deafTab(b: Browser): Promise<Run> {
    const works: Promise<unknown>[] = [];
    const t = await readyTab(b, {
      googleJwk: g.jwk,
      env: ENV2,
      sdk: SDK,
      options: {
        popupWatch: { pollMs: 5, graceMs: 20 },
        earlyTrack: (w) => void works.push(w),
        channel: (name: string) => {
          const c = b.bus.channel(name);
          return { postMessage: (m: unknown) => c.postMessage(m), onMessage: () => undefined, close: () => c.close() };
        },
      },
    });
    tabs.push(t);
    return { t, saved: [], marks: [], works };
  }

  it('the record is gone before its time: the session ends at its next use and this app’s copies are forgotten (again); another app’s stay', async () => {
    const { b } = world();
    const a = await deafTab(b);
    await signIn(a);
    const s = await store(b);
    const other = savedLinesKey(ENV2.signer, 'app_other', SCOPE, identityKeyHex(SCOPE, 'google', SUB));
    await s.put(other, (await sealSavedCopy(SUB, bindingOf(G, { appId: 'app_other' }), { path: PATH, addresses: OWN }, b.timers.now)) as SavedLinesRecord);
    const second = await tab(b);
    expect(((await second.t.ready()) as { status: string }).status).toBe('logged_in');
    expect((await second.t.request('hana_logout')).result).toBeNull();
    expect(await savedKeys(b, MINE)).toEqual([]);
    // That tab's own forgetting failed (storage), or a copy landed after it: one is there again.
    await plant(b, OWN);
    await plant(b, OWN, { who: G2 });
    expect(((await a.t.request('hana_status')).result as { status: string }).status).toBe('logged_in');
    const r = await a.t.request('stellar_signMessage', { message: 'hello' });
    expect(r.error).toMatchObject({ code: 4900 });
    await idle(a);
    for (let i = 0; i < 200 && (await savedKeys(b, MINE)).length > 0; i++) await sleepReal(5);
    expect(await savedKeys(b)).toEqual([other]);
  });

  it('a newer sign-in’s record in its place: this tab ends signed out and the copies stay (the newer sign-in’s is among them)', async () => {
    const { b } = world();
    const a = await deafTab(b);
    await signIn(a);
    const second = await tab(b);
    await signIn(second, SUB2);
    const r = await a.t.request('stellar_signMessage', { message: 'hello' });
    expect(r.error).toMatchObject({ code: 4900, data: { reason: 'signed_out' } });
    await idle(a);
    await sleepReal(30);
    expect(await savedKeys(b, MINE)).toEqual([keyOf(G), keyOf(G2)].sort());
  });

  // The record is gone at (or just before) this session's own end: another tab's expiry timer deleted it. A plain
  // expiry keeps the copies. The check is reached by a request that runs it before anything looks at the session's
  // time (`hana_identityToken`), with this tab's own timers not yet run (the device clock is set, not advanced): the
  // tab ends by this check (`disconnect`), never by its own expiry (`sessionExpired`).
  for (const [what, offsetMs, forgets] of [
    ['just past the end', 1, false],
    ['at the end', 0, false],
    ['half a minute before the end (a tab slightly behind the one that expired)', -30_000, false],
    [`${RECORD_GONE_EXPIRY_MARGIN_MS / 1000 - 1} s before the end`, -(RECORD_GONE_EXPIRY_MARGIN_MS - 1_000), false],
    [`${RECORD_GONE_EXPIRY_MARGIN_MS / 1000 + 1} s before the end: taken for a missed sign-out`, -(RECORD_GONE_EXPIRY_MARGIN_MS + 1_000), true],
  ] as const) {
    it(`the record gone ${what}: the tab ends by this check and the copies are ${forgets ? 'forgotten' : 'kept'}`, async () => {
      expect(RECORD_GONE_EXPIRY_MARGIN_MS).toBe(60_000);
      const { b } = world();
      const a = await deafTab(b);
      await signIn(a);
      const { expiresAtMs } = (await a.t.request('hana_status')).result as { expiresAtMs: number };
      // The device clock only: none of this tab's timers runs (it was frozen), so its own expiry has not happened.
      b.timers.now += expiresAtMs + offsetMs - b.timers.now;
      await (await store(b)).delete(recordKey(ENV2.signer, APP_ID, SCOPE, 0));
      await a.t.request('hana_identityToken', {});
      await a.t.waitUntil(() => a.t.events.some((e) => e.event === 'disconnect'), 'the session ended by the check');
      expect(a.t.events.some((e) => e.event === 'sessionExpired')).toBe(false);
      await idle(a);
      await sleepReal(30);
      expect(await savedKeys(b, MINE)).toEqual(forgets ? [] : [keyOf(G)]);
    });
  }
});

describe('never retried (D992): the 90 days are a deletion limit, kept whenever the vault runs on the site', { retry: 0 }, () => {
  it('a page load sweeps entries past 90 days, of any app, in the background; with instant sign-in off too; fresh ones and everything else stay', async () => {
    for (const app of [ENV_ONLY, { instantSignin: false }, {}]) {
      const { b } = world({ app });
      const s = await store(b);
      const old = b.timers.now - SAVED_COPY_MAX_AGE_MS - 1;
      const otherOld = savedLinesKey(ENV2.signer, 'app_other', SCOPE, identityKeyHex(SCOPE, 'google', SUB));
      const otherFresh = savedLinesKey(ENV2.signer, 'app_other', SCOPE, identityKeyHex(SCOPE, 'google', SUB2));
      await s.put(keyOf(G), (await sealSavedCopy(SUB, bindingOf(G), { path: PATH, addresses: OWN }, old)) as SavedLinesRecord);
      await s.put(keyOf(G2), (await sealSavedCopy(SUB2, bindingOf(G2), { path: pathOf(G2), addresses: OWN }, b.timers.now - 24 * HOUR)) as SavedLinesRecord);
      await s.put(otherOld, (await sealSavedCopy(SUB, bindingOf(G, { appId: 'app_other' }), { path: PATH, addresses: OWN }, old)) as SavedLinesRecord);
      await s.put(otherFresh, (await sealSavedCopy(SUB2, bindingOf(G2, { appId: 'app_other' }), { path: pathOf(G2), addresses: OWN }, b.timers.now)) as SavedLinesRecord);
      const pin = rootPinKey(ENV2.signer, APP_ID, SCOPE, 'a'.repeat(64));
      await s.put(pin, { v: 1, t: 'root-pin', root: 'b'.repeat(64) });
      const r = await tab(b);
      await idle(r);
      expect(await savedKeys(b)).toEqual([keyOf(G2), otherFresh].sort());
      expect(await s.get(pin)).toBeDefined();
      // No request was made for it, and nothing reached the page.
      expect(b.backend.calls.filter((c) => c.path.startsWith('/v1/vault/')).length).toBe(0);
    }
  });

  it('the sweep never holds the page’s start: a store whose listing never answers still gets `ready`', async () => {
    const { b } = world();
    const open = b.openStore;
    b.openStore = async () => {
      const real = await open();
      return { ...real, list: () => new Promise<never>(() => undefined) };
    };
    const r = await tab(b);
    expect(((await r.t.ready()) as { status: string }).status).toBe('logged_out');
  });
});

describe('never retried (D992): the housekeeping through the vault', { retry: 0 }, () => {
  it(`at most ${SAVED_COPY_MAX_IDENTITIES} identities: the sixth person’s sign-in pushes out the one who signed in longest ago`, async () => {
    const { b } = world();
    const r = await tab(b);
    const subs = Array.from({ length: SAVED_COPY_MAX_IDENTITIES + 1 }, (_, i) => `33000000000000000000${i}`);
    for (const sub of subs) {
      b.backend.opened.add(hex({ provider: 'google', sub }));
      await signIn(r, sub);
      b.timers.now += 1_000;
    }
    expect(await savedKeys(b)).toEqual(subs.slice(1).map((sub) => keyOf({ provider: 'google', sub })).sort());
    for (const { value } of await (await store(b)).list('own|')) expect(parseSavedLines(value)).not.toBeNull();
  });

  it('an expired entry of another identity is swept at the next write', async () => {
    const { b } = world();
    const r = await tab(b);
    await plant(b, OWN2, { who: G2, at: b.timers.now - SAVED_COPY_MAX_AGE_MS - 1 });
    await signIn(r);
    expect(await savedKeys(b)).toEqual([keyOf(G)]);
  });
});
