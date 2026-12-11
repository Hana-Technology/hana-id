// D990, instant sign-in step 1: the sign-in window leaves at the sign-in's `chain` step (the vault's `leave` notice),
// Journear's card in the partner's page shows the loading wallet, and the key is derived in the background. Each rule:
// - the `leave` notice is written at the chain step, before the key, with no link attached, no `at_login` email sheet,
//   and the follow-up channel open; otherwise the window stays and behaves as before;
// - before the notice a closed window still cancels; after it a closed window is never a cancel;
// - the card (quiet sign-in piece 3, D1009): for an old SDK the one line "Loading your wallet…", for a new SDK nothing;
//   "Almost ready…" on a nudge; "Taking a bit longer…" after 12 s; success just hides it; a failure after the window
//   left: "Sign-in didn't finish." with "Try again"; a stop: "Sign-in stopped." with "Sign in again";
// - nothing opens a window without a click: only the card's own click opens a fresh sign-in window;
// - the label the page is told is fixed words.
import { type FollowNotice, decryptRelayValue, encryptRelayPayload, followSlot, identityKey, isFollowNotice } from '@hana-id/core';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { HanaEnv } from '../../src/hana-env.ts';
import { LEAVE_BANNERS_WAIT_MS, LEAVE_TIMED_OUT_MARK, LEAVE_TIMER_LATE_MS, type PopupWatch, yieldTask } from '../../src/vault/login.ts';
import { POLICY_FRESH_MS, STATUS_READ_TIMEOUT_MS } from '../../src/vault/vault.ts';
import { CARD_FAILED_MS, CARD_MARKS, CARD_SLOW_MS, CARD_TEXT } from '../../src/vault/signin-card.ts';
import { Browser, EMAIL_ENV, ENV, type EmailIssuer, isRelayCall, type Google, type LoginRun, SCOPE, START_MS, SUB, type Tab, apiError, emailIssuer, enableEmail, google, partnerApproval, popupHello, readyTab, sleepReal, tokenClaims, waitLauncher } from './harness.ts';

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

const G = { provider: 'google', sub: SUB };
const hex = (r: { provider: string; sub: string }) => Buffer.from(identityKey(SCOPE, r.provider, r.sub)).toString('hex');

/** A browser with email login on; a returning wallet unless `fresh`. */
function browser(o: { fresh?: boolean; app?: Record<string, unknown> } = {}): Browser {
  const b = new Browser();
  enableEmail(b.backend, issuer);
  if (!o.fresh) b.backend.opened.add(hex(G));
  if (o.app) b.backend.app = { ...b.backend.app, ...o.app };
  return b;
}

/** The SDK the page names: an old one (the one-line card) unless a test says otherwise. */
const OLD_SDK = '0.6.0';
/** The first SDK the card is quiet for (the tests name it themselves: the packages' own version is not yet this). */
const NEW_SDK = '0.7.0';

async function tab(b: Browser, env: HanaEnv = EMAIL_ENV, watch: Partial<PopupWatch> = {}, sdk: string | null = OLD_SDK, marks?: string[]): Promise<Tab> {
  const t = await readyTab(b, { googleJwk: g.jwk, env, ...(sdk === null ? {} : { sdk }), options: { popupWatch: { pollMs: 5, graceMs: 20, ...watch }, ...(marks ? { earlyMark: (n: string) => void marks.push(n) } : {}) } });
  tabs.push(t);
  return t;
}

/** Holds POST /v1/login until `release(answer)`: undefined lets the fake API answer it as usual. */
function holdLogin(b: Browser): { release(answer?: Response): void; seen: Promise<void> } {
  let open!: (r: Response | undefined) => void;
  const gate = new Promise<Response | undefined>((r) => (open = r));
  let seen!: () => void;
  const was = new Promise<void>((r) => (seen = r));
  b.backend.overrides.set('/v1/login', () => {
    seen();
    return gate;
  });
  return { release: (answer) => open(answer), seen: was };
}

/** A Google sign-in of an app with email login (the follow-up channel), the access token beside the ID token. */
async function start(t: Tab, payload: Record<string, unknown> = {}): Promise<{ run: LoginRun; pending: ReturnType<Tab['request']> }> {
  const pending = t.request('hana_login', { method: 'google' });
  pending.catch(() => undefined);
  const run = await popupHello(t);
  const token = await g.token(tokenClaims(run.params, {}, t.browser.timers.now));
  await t.browser.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: token, accessToken: 'ya29.test', ...payload } as never);
  return { run, pending };
}

async function notice(t: Tab, run: LoginRun, n: number): Promise<FollowNotice> {
  const { id } = followSlot(run.params.followKey as Uint8Array, n);
  return decryptRelayValue(run.params.relayKey as Uint8Array, id, await t.browser.backend.takeRelay(id), isFollowNotice);
}

/** Whether a notice was ever written in slot `n` (without taking it). */
const written = (t: Tab, run: LoginRun, n: number): boolean => t.browser.backend.relay.has(followSlot(run.params.followKey as Uint8Array, n).id);

const signal = (t: Tab, run: LoginRun, stage: 'left' | 'relayed') => t.dispatch({ data: { v: 1, t: 'hana:auth-progress', stage }, origin: ENV.authOrigin, source: run.popup });
const stages = (t: Tab): string[] => t.events.filter((e) => e.event === 'loginProgress').map((e) => (e.data as { stage: string }).stage);
async function until(done: () => boolean): Promise<void> {
  const deadline = Date.now() + 4000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error('until: timed out');
    await sleepReal(5);
  }
}
const uiLabels = (t: Tab): string[] => t.events.filter((e) => e.event === 'ui').map((e) => (e.data as { label: string }).label);

describe('the leave notice', () => {
  it('is written at the chain step, before the key (the sign-in still waits on /v1/login), with no banners when there are none', async () => {
    const b = browser();
    const hold = holdLogin(b);
    const t = await tab(b);
    const { run, pending } = await start(t);
    await hold.seen;
    expect(await notice(t, run, 2)).toEqual({ t: 'leave', banners: [] });
    expect(stages(t)).toContain('chain');
    expect(stages(t)).not.toContain('done');
    hold.release();
    expect((await pending).error).toBeUndefined();
  });

  it('carries the wallet’s banners without any action (a pending link here); the actions come with the last word', async () => {
    const b = browser();
    const E = { provider: 'email', sub: `e1.${'P'.repeat(43)}` };
    b.backend.link(G, E, { active: false, effectiveAtMs: START_MS + 24 * 3_600_000 });
    // Held so the banners read answers first (a sign-in that has its key before then sends no leave: below).
    const hold = holdLogin(b);
    const t = await tab(b);
    const { run, pending } = await start(t);
    await hold.seen;
    const leave = await notice(t, run, 2);
    hold.release();
    expect((await pending).error).toBeUndefined();
    expect(leave).toEqual({ t: 'leave', banners: [{ provider: 'email', status: 'pending', effectiveAtMs: expect.any(Number), fresh: false }] });
    const done = (await notice(t, run, 4)) as Extract<FollowNotice, { t: 'done' }>;
    expect(done.banners[0]?.action?.kind).toBe('cancel');
  });

  // A sign-in that makes a link (its banner, "Google added to your wallet", is the window's to show): no leave, the
  // window stays to the last word. Held by linking.test.ts "case A, Google-hosted: links silently" (its slot 2 is
  // `done` with the fresh banner).

  it('an `at_login` email-sharing app (the sheet is shown in the window after the key): no leave', async () => {
    const b = browser({ app: { identityEmail: 'at_login' } });
    const t = await tab(b);
    const { run, pending } = await start(t);
    // The sign-in finishes (its sheet: no answer yet); the first notice the window gets is the last word, never a leave.
    await sleepReal(50);
    void pending;
    expect((await notice(t, run, 2)).t).toBe('done');
  });

  it('a sign-in without the follow-up channel (an env without an email issuer) never had a window to keep: nothing new', async () => {
    const b = new Browser();
    b.backend.opened.add(hex(G));
    const t = await tab(b, ENV);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    expect(run.params.followKey).toBeUndefined();
    const token = await g.token(tokenClaims(run.params, {}, t.browser.timers.now));
    await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: token });
    expect((await pending).error).toBeUndefined();
    expect(t.launcher.cards).toEqual([]);
  });

  it('a screen before the chain step (the email consent) is answered first; the leave comes only after it', async () => {
    const b = browser({ fresh: true });
    b.backend.googleMatch = () => apiError(400, 'google_account_mismatch');
    const t = await tab(b);
    const pending = t.request('hana_login', { method: 'google' });
    const run = await popupHello(t);
    const one = followSlot(run.params.followKey as Uint8Array, 1).id;
    b.backend.writeRelayRaw(one, await encryptRelayPayload(run.params.relayKey as Uint8Array, one, { accessToken: 'ya29.x' }));
    const token = await g.token(tokenClaims(run.params, {}, t.browser.timers.now));
    await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: token, access: 'follow' } as never);
    expect((await notice(t, run, 2)).t).toBe('email_consent');
    // Nothing more while the screen waits for its answer.
    await sleepReal(40);
    expect(written(t, run, 4)).toBe(false);
    const answer = followSlot(run.params.followKey as Uint8Array, 3).id;
    b.backend.writeRelayValue(answer, await encryptRelayPayload(run.params.relayKey as Uint8Array, answer, { error: 'email_cancelled' }));
    expect((await pending).error).toMatchObject({ code: 'login_cancelled' });
  });
});

describe('closing the window', () => {
  it('before the leave notice (a screen waiting for its answer): a cancel, as before', async () => {
    const b = browser({ fresh: true });
    b.backend.googleMatch = () => apiError(400, 'google_account_mismatch');
    const t = await tab(b);
    const pending = t.request('hana_login', { method: 'google' });
    const run = await popupHello(t);
    const one = followSlot(run.params.followKey as Uint8Array, 1).id;
    b.backend.writeRelayRaw(one, await encryptRelayPayload(run.params.relayKey as Uint8Array, one, { accessToken: 'ya29.x' }));
    const token = await g.token(tokenClaims(run.params, {}, t.browser.timers.now));
    await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: token, access: 'follow' } as never);
    expect((await notice(t, run, 2)).t).toBe('email_consent');
    run.popup.closed = true;
    expect((await pending).error).toMatchObject({ code: 'login_cancelled', data: { reason: 'popup_closed' } });
    // No card: the window never left after a leave notice.
    expect(t.launcher.cards).toEqual([]);
  });

  it('after the leave notice: never a cancel; the sign-in finishes, and the card shows the loading wallet meanwhile', async () => {
    const b = browser();
    const hold = holdLogin(b);
    const t = await tab(b);
    const { run, pending } = await start(t);
    await hold.seen;
    expect((await notice(t, run, 2)).t).toBe('leave');
    run.popup.closed = true;
    await waitLauncher(t, CARD_TEXT.loading);
    await sleepReal(60);
    hold.release();
    const reply = await pending;
    expect(reply.error).toBeUndefined();
    expect(stages(t)).toContain('done');
  });

  it('the window’s own `left` (it closed itself): the card shows at once; a `left` before the notice is ignored', async () => {
    const b = browser();
    const hold = holdLogin(b);
    const t = await tab(b);
    const pending = t.request('hana_login', { method: 'google' });
    const run = await popupHello(t);
    // Too early: the vault hasn't let it go.
    signal(t, run, 'left');
    const token = await g.token(tokenClaims(run.params, {}, t.browser.timers.now));
    await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: token, accessToken: 'ya29.test' } as never);
    await hold.seen;
    await sleepReal(30);
    expect(t.launcher.label).toBeNull();
    expect((await notice(t, run, 2)).t).toBe('leave');
    signal(t, run, 'left');
    // Acked, as every signal the vault takes.
    await run.popup.next('hana:auth-progress-ack', 0);
    await waitLauncher(t, CARD_TEXT.loading);
    run.popup.closed = true;
    hold.release();
    expect((await pending).error).toBeUndefined();
  });
});

describe('the card, an old SDK (the one line)', () => {
  async function leftAndHeld(o: { fresh?: boolean } = {}) {
    const b = browser(o);
    const hold = holdLogin(b);
    const t = await tab(b);
    const { run, pending } = await start(t);
    await hold.seen;
    expect((await notice(t, run, 2)).t).toBe('leave');
    signal(t, run, 'left');
    await waitLauncher(t, CARD_TEXT.loading);
    return { b, t, run, pending, hold };
  }

  it('a returning wallet: “Loading your wallet…”, no click action; then it just hides (no “ready” words)', async () => {
    const { t, pending, hold } = await leftAndHeld();
    expect(t.launcher.card).toEqual({ state: 'loading', heading: CARD_TEXT.loading });
    expect(t.launcher.clickable).toBe(false);
    expect(t.events.filter((e) => e.event === 'launcherKind').at(-1)?.data).toEqual({ clickable: false });
    hold.release();
    expect((await pending).error).toBeUndefined();
    await waitLauncher(t, null);
    expect(t.launcher.cards).toEqual([{ state: 'loading', heading: 'Loading your wallet…' }]);
    expect(uiLabels(t)).toEqual(['Loading your wallet…', '']);
  });

  it('a first sign-in: the same one line (“Creating your wallet…” is gone)', async () => {
    const { t, pending, hold } = await leftAndHeld({ fresh: true });
    expect(t.launcher.card).toEqual({ state: 'loading', heading: CARD_TEXT.loading });
    expect(uiLabels(t).at(-1)).toBe(CARD_TEXT.loading);
    hold.release();
    expect((await pending).error).toBeUndefined();
    expect(t.launcher.cards).toEqual([{ state: 'loading', heading: 'Loading your wallet…' }]);
  });

  it('slow: 12 s after the window left, “Taking a bit longer…”', async () => {
    const { t, pending, hold } = await leftAndHeld();
    expect(CARD_SLOW_MS).toBe(12_000);
    t.browser.timers.advance(CARD_SLOW_MS - 1);
    await sleepReal(10);
    expect(t.launcher.label).toBe(CARD_TEXT.loading);
    t.browser.timers.advance(1);
    await waitLauncher(t, 'Taking a bit longer…');
    expect(t.launcher.card).toEqual({ state: 'slow', heading: 'Taking a bit longer…' });
    hold.release();
    expect((await pending).error).toBeUndefined();
    await waitLauncher(t, null);
  });

  it('a failure after the window left: login() rejects as before; the card says so and opens a fresh sign-in window only in its own click', async () => {
    const { b, t, pending, hold } = await leftAndHeld();
    hold.release(apiError(500, 'internal'));
    const reply = await pending;
    expect(reply.error).toBeDefined();
    await waitLauncher(t, 'Try signing in again');
    expect(t.launcher.card).toEqual({ state: 'failed', heading: 'Sign-in didn’t finish.', button: 'Try again' });
    expect(t.launcher.clickable).toBe(true);
    // Nothing opened by itself while it shows.
    t.browser.timers.advance(CARD_FAILED_MS - 1);
    await sleepReal(20);
    expect(t.opened).toHaveLength(0);
    b.backend.overrides.delete('/v1/login');
    t.launcher.click();
    expect(t.opened).toHaveLength(1);
    expect(t.opened[0]!.url).toBe(`${EMAIL_ENV.authOrigin}/login?from=vault`);
    // The tap's card is gone; the fresh sign-in runs in the window it opened.
    await waitLauncher(t, null);
  });

  it('the app cancels (hana_cancelLogin) after the window left: no failure card, the card hides', async () => {
    const { t, pending, hold } = await leftAndHeld();
    await t.request('hana_cancelLogin');
    // The held /v1/login answers (a request in flight ignores the cancel); the sign-in ends cancelled all the same.
    hold.release();
    expect((await pending).error).toMatchObject({ code: 'login_cancelled' });
    await waitLauncher(t, null);
    expect(t.launcher.history).not.toContain(CARD_TEXT.failed);
    expect(t.opened).toHaveLength(0);
  });

  it('a newer sign-in replaces it: the old card goes', async () => {
    const { t, pending, hold } = await leftAndHeld();
    const next = t.request('hana_login', { popupBlocked: true });
    next.catch(() => undefined);
    await waitLauncher(t, 'Sign in with Journear Passport');
    hold.release();
    expect((await pending).error).toMatchObject({ code: 'login_cancelled' });
    expect(t.launcher.history).not.toContain(CARD_TEXT.failed);
  });

  it('the label the page is told is always fixed words', async () => {
    const { t, pending, hold } = await leftAndHeld();
    hold.release();
    await pending;
    const allowed = new Set<string>([CARD_TEXT.loading, '']);
    for (const l of uiLabels(t)) expect(allowed.has(l)).toBe(true);
  });
});

// Quiet sign-in piece 3 (D1009, docs/quiet-signin-spec.md section 5), through the whole vault: a page whose SDK names
// QUIET_SIGNIN_SDK_MIN or later sees nothing in a normal sign-in, and the card only when there is something to say.
describe('the card, a new SDK (quiet)', { retry: 0 }, () => {
  async function leftAndHeld(sdk: string | null = NEW_SDK, marks?: string[]) {
    const b = browser();
    const hold = holdLogin(b);
    const t = await tab(b, EMAIL_ENV, {}, sdk, marks);
    const { run, pending } = await start(t);
    await hold.seen;
    expect((await notice(t, run, 2)).t).toBe('leave');
    signal(t, run, 'left');
    await run.popup.next('hana:auth-progress-ack', 0);
    return { b, t, run, pending, hold };
  }
  const nudge = async (t: Tab) => (await t.request('hana_signinNudge')).result;
  const launcherEvents = (t: Tab) => t.events.filter((e) => e.event === 'ui' || e.event === 'launcherKind');

  it('a normal sign-in: nothing is drawn and the page hears no launcher event, from the window leaving to the wallet; the two marks are set', async () => {
    const marks: string[] = [];
    const { t, pending, hold } = await leftAndHeld(NEW_SDK, marks);
    await sleepReal(30);
    expect(t.launcher.label).toBeNull();
    hold.release();
    const reply = await pending;
    expect(reply.error).toBeUndefined();
    await sleepReal(20);
    expect(t.launcher.cards).toEqual([]);
    expect(t.launcher.history).toEqual([]);
    expect(launcherEvents(t)).toEqual([]);
    expect(marks.filter((m) => Object.values(CARD_MARKS).includes(m as never))).toEqual([CARD_MARKS.windowLeft, CARD_MARKS.walletReady]);
  });

  it('asked again while loading: “Almost ready…” for the frame and the page; it stays until the wallet arrives, then the card just hides', async () => {
    const { t, pending, hold } = await leftAndHeld();
    expect(t.launcher.label).toBeNull();
    expect(await nudge(t)).toEqual({ loading: true });
    await waitLauncher(t, 'Almost ready…');
    expect(t.launcher.card).toEqual({ state: 'almost-ready', heading: 'Almost ready…' });
    expect(t.launcher.clickable).toBe(false);
    t.browser.timers.advance(CARD_SLOW_MS - 1);
    await sleepReal(10);
    expect(t.launcher.label).toBe('Almost ready…');
    hold.release();
    expect((await pending).error).toBeUndefined();
    await waitLauncher(t, null);
    expect(t.launcher.cards).toEqual([{ state: 'almost-ready', heading: 'Almost ready…' }]);
    expect(uiLabels(t)).toEqual(['Almost ready…', '']);
  });

  it('a nudge before the window has left draws nothing, then or later (the vault still answers loading: true)', async () => {
    const b = browser();
    const hold = holdLogin(b);
    const t = await tab(b, EMAIL_ENV, {}, NEW_SDK);
    const { run, pending } = await start(t);
    await hold.seen;
    expect((await notice(t, run, 2)).t).toBe('leave');
    expect(await nudge(t)).toEqual({ loading: true });
    signal(t, run, 'left');
    await run.popup.next('hana:auth-progress-ack', 0);
    await sleepReal(20);
    expect(t.launcher.label).toBeNull();
    hold.release();
    expect((await pending).error).toBeUndefined();
    expect(t.launcher.cards).toEqual([]);
  });

  it('still loading 12 s after the window left: “Taking a bit longer…”, with no nudge; a nudge after it changes nothing; then it hides', async () => {
    const { t, pending, hold } = await leftAndHeld();
    t.browser.timers.advance(CARD_SLOW_MS - 1);
    await sleepReal(10);
    expect(t.launcher.label).toBeNull();
    t.browser.timers.advance(1);
    await waitLauncher(t, 'Taking a bit longer…');
    expect(t.launcher.card).toEqual({ state: 'slow', heading: 'Taking a bit longer…' });
    expect(await nudge(t)).toEqual({ loading: true });
    expect(t.launcher.label).toBe('Taking a bit longer…');
    hold.release();
    expect((await pending).error).toBeUndefined();
    await waitLauncher(t, null);
    expect(uiLabels(t)).toEqual(['Taking a bit longer…', '']);
  });

  it('a failure after the window left: “Sign-in didn’t finish.” with “Try again”, the first thing the card shows; the tap opens a fresh sign-in window', async () => {
    const { b, t, pending, hold } = await leftAndHeld();
    hold.release(apiError(500, 'internal'));
    expect((await pending).error).toBeDefined();
    await waitLauncher(t, 'Try signing in again');
    expect(t.launcher.card).toEqual({ state: 'failed', heading: 'Sign-in didn’t finish.', button: 'Try again' });
    expect(t.launcher.cards).toHaveLength(1);
    expect(t.opened).toHaveLength(0);
    b.backend.overrides.delete('/v1/login');
    t.launcher.click();
    expect(t.opened).toHaveLength(1);
    await waitLauncher(t, null);
  });

  it('passkey piece 6-5b: the contract cut the session off (409 session_cut_off) after the window left: “A sign-in was removed.” with “Nothing was moved.” and “Sign in again”; the tap opens a fresh sign-in with a new session key', async () => {
    const { b, t, pending, hold } = await leftAndHeld();
    hold.release(apiError(409, 'session_cut_off'));
    const error = (await pending).error!;
    // No new error code: the code this answer had before, and the reason the card reads.
    expect(error.code).toBe('api_unavailable');
    expect(error.message).toBe('A sign-in was removed. Nothing was moved.');
    expect(error.data).toMatchObject({ reason: 'sign_in_removed', api: '409 session_cut_off' });
    await waitLauncher(t, 'Sign in again');
    expect(t.launcher.card).toEqual({ state: 'removed', heading: 'A sign-in was removed.', note: 'Nothing was moved.', button: 'Sign in again' });
    expect(t.launcher.cards).toHaveLength(1);
    expect(uiLabels(t).at(-1)).toBe('Sign in again');
    // Nothing opens without the card's own click, and the cut-off key is not sent again.
    expect(t.opened).toHaveLength(0);
    expect(b.backend.count('/v1/login')).toBe(1);
    const first = (b.backend.calls.find((c) => c.path === '/v1/login')!.body as { sessionPublicKey: number[] }).sessionPublicKey;
    b.backend.overrides.delete('/v1/login');
    t.launcher.click();
    expect(t.opened).toHaveLength(1);
    await waitLauncher(t, null);
    const run = await popupHello(t, t.opened.at(-1)!);
    const token = await g.token(tokenClaims(run.params, {}, t.browser.timers.now));
    await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: token, accessToken: 'ya29.test' } as never);
    await until(() => b.backend.count('/v1/login') === 2);
    const second = (b.backend.calls.filter((c) => c.path === '/v1/login')[1]!.body as { sessionPublicKey: number[] }).sessionPublicKey;
    expect(second).not.toEqual(first);
  });

  it('passkey piece 6-5b: `404 unknown_session` with `sessionKeyInUse` is not read as a removal (a revoked session answers the same): the plain failure card', async () => {
    const { t, pending, hold } = await leftAndHeld();
    hold.release(apiError(404, 'unknown_session', { sessionKeyInUse: true }));
    expect(((await pending).error?.data as { reason?: unknown } | undefined)?.reason).not.toBe('sign_in_removed');
    await waitLauncher(t, 'Try signing in again');
    expect(t.launcher.card).toEqual({ state: 'failed', heading: 'Sign-in didn’t finish.', button: 'Try again' });
  });

  it('the app cancels after the window left: nothing is drawn at all', async () => {
    const { t, pending, hold } = await leftAndHeld();
    await t.request('hana_cancelLogin');
    hold.release();
    expect((await pending).error).toMatchObject({ code: 'login_cancelled' });
    await sleepReal(20);
    expect(t.launcher.cards).toEqual([]);
    expect(launcherEvents(t)).toEqual([]);
  });

  // The spec's comparison (5.4 "Tests"): released SDKs, the hello with no version, a pre-release and a version that is
  // not one keep the one line; the first quiet release and everything after it see nothing.
  for (const [sdk, quiet] of [
    [null, false],
    ['0.0.0', false],
    ['0.3.1', false],
    ['0.5.3', false],
    ['0.6.0', false],
    ['0.6.9', false],
    ['0.7.0-rc.1', false],
    ['7', false],
    ['latest', false],
    ['0.7.0', true],
    ['0.7.1', true],
    ['1.0.0', true],
  ] as const) {
    it(`a hello naming SDK ${sdk ?? '(none)'}: ${quiet ? 'nothing while the wallet loads' : 'the one line “Loading your wallet…”, with no address'}`, async () => {
      const { t, pending, hold } = await leftAndHeld(sdk);
      if (quiet) {
        await sleepReal(30);
        expect(t.launcher.label).toBeNull();
      } else {
        await waitLauncher(t, 'Loading your wallet…');
        expect(t.launcher.card).toEqual({ state: 'loading', heading: 'Loading your wallet…' });
      }
      hold.release();
      const reply = await pending;
      expect(reply.error).toBeUndefined();
      await waitLauncher(t, null);
      expect(t.launcher.cards).toEqual(quiet ? [] : [{ state: 'loading', heading: 'Loading your wallet…' }]);
      const a = (reply.result as { addresses: Record<string, string> }).addresses;
      for (const v of Object.values(a)) expect(JSON.stringify(t.launcher.cards) + uiLabels(t).join()).not.toContain(v.slice(0, 6));
    });
  }

  it('a page that lies about its version changes only its own card: every message but the launcher’s is the same, and so are the sign-in, the session and the addresses', async () => {
    const run = async (sdk: string) => {
      const { t, pending, hold } = await leftAndHeld(sdk);
      await sleepReal(20);
      hold.release();
      const reply = await pending;
      await waitLauncher(t, null);
      const others = t.events.filter((e) => e.event !== 'ui' && e.event !== 'launcherKind').map((e) => (e.event === 'loginProgress' ? `${e.event}:${(e.data as { stage: string }).stage}` : e.event));
      const result = reply.result as { addresses: Record<string, string>; persistence: string; timings?: Record<string, number> };
      return { others, addresses: result.addresses, persistence: result.persistence, keys: Object.keys(result).sort(), launcher: launcherEvents(t).length, statusKeys: Object.keys((await t.request('hana_status')).result as object).sort() };
    };
    const honest = await run(OLD_SDK);
    const lying = await run(NEW_SDK);
    expect(lying.others).toEqual(honest.others);
    expect(lying.addresses).toEqual(honest.addresses);
    expect(lying.persistence).toBe(honest.persistence);
    expect(lying.keys).toEqual(honest.keys);
    expect(lying.statusKeys).toEqual(honest.statusKeys);
    // The whole difference: the honest page was told the one line and its hiding; the lying one nothing.
    expect(honest.launcher).toBeGreaterThan(0);
    expect(lying.launcher).toBe(0);
  });

  it('the vault reads the version for the card and nothing else', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../../src/vault/vault.ts', import.meta.url), 'utf8');
    const uses = src.split('\n').filter((l) => /sdkQuietSignin/u.test(l) && !/^\s*(\/\/|\*|\/\*)/u.test(l));
    expect(uses.map((l) => l.trim())).toEqual(['private sdkQuietSignin = false;', 'this.sdkQuietSignin = sdkAtLeast(hello.sdk, QUIET_SIGNIN_SDK_MIN);', 'quiet: this.sdkQuietSignin,']);
  });

  it('pk_test_ timings: `loading` (the window leaving → the reply) only for a sign-in whose window left', async () => {
    const { pending, hold } = await leftAndHeld();
    hold.release();
    const left = (await pending).result as { timings?: Record<string, number> };
    expect(left.timings?.loading).toBeGreaterThanOrEqual(0);
    expect(left.timings!.loading!).toBeLessThanOrEqual(left.timings!.vault!);
    // The window stayed to the end (the sign-in was never held: no `left` came).
    const t = await tab(browser(), EMAIL_ENV, {}, NEW_SDK);
    const { pending: second } = await start(t);
    const stayed = (await second).result as { timings?: Record<string, number> };
    expect(stayed.timings).toBeDefined();
    expect(stayed.timings).not.toHaveProperty('loading');
  });
});

// Quiet sign-in piece 1 (D1009, docs/quiet-signin-spec.md section 3): the page asked to sign in again while a sign-in
// runs. The SDK joins the running sign-in and sends `hana_signinNudge`; the vault answers whether its sign-in is past
// the sign-in window and, where the card shows the loading wallet, the card says "Almost ready…". It never starts,
// ends or changes a sign-in.
describe('hana_signinNudge (quiet sign-in piece 1, D1009)', () => {
  async function held(o: { fresh?: boolean } = {}) {
    const b = browser(o);
    const hold = holdLogin(b);
    const t = await tab(b);
    const { run, pending } = await start(t);
    await hold.seen;
    expect((await notice(t, run, 2)).t).toBe('leave');
    return { b, t, run, pending, hold };
  }
  const nudge = async (t: Tab) => (await t.request('hana_signinNudge')).result;

  it('no sign-in running: {loading: false}, nothing drawn, nothing opened', async () => {
    const t = await tab(browser());
    expect(await nudge(t)).toEqual({ loading: false });
    expect(t.launcher.label).toBeNull();
    expect(t.opened).toHaveLength(0);
    expect(uiLabels(t)).toEqual([]);
  });

  it('the sign-in window is still in use (before the chain step): {loading: false}, no card; the sign-in is untouched', async () => {
    const b = browser();
    const t = await tab(b);
    const pending = t.request('hana_login', { method: 'google' });
    const run = await popupHello(t);
    expect(await nudge(t)).toEqual({ loading: false });
    expect(t.launcher.label).toBeNull();
    // The same sign-in goes on to its end.
    const token = await g.token(tokenClaims(run.params, {}, t.browser.timers.now));
    await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: token, accessToken: 'ya29.test' } as never);
    expect((await pending).error).toBeUndefined();
  });

  it('the wallet is loading (the window left): {loading: true}; the card and the page are told “Almost ready…”, no click action; the SAME sign-in finishes', async () => {
    const { t, run, pending, hold } = await held();
    signal(t, run, 'left');
    await waitLauncher(t, CARD_TEXT.loading);
    expect(await nudge(t)).toEqual({ loading: true });
    expect(t.launcher.label).toBe(CARD_TEXT.almostReady);
    expect(t.launcher.card).toEqual({ state: 'almost-ready', heading: CARD_TEXT.almostReady });
    expect(t.launcher.clickable).toBe(false);
    expect(uiLabels(t).at(-1)).toBe(CARD_TEXT.almostReady);
    // Asked again: the same answer, and the page is told nothing twice.
    const told = uiLabels(t).length;
    expect(await nudge(t)).toEqual({ loading: true });
    expect(uiLabels(t)).toHaveLength(told);
    // Nothing was opened, replaced or cancelled: the first hana_login is answered with the wallet.
    expect(t.opened).toHaveLength(0);
    hold.release();
    const reply = await pending;
    expect(reply.error).toBeUndefined();
    expect(stages(t).filter((x) => x === 'done')).toHaveLength(1);
    expect(t.launcher.history).not.toContain(CARD_TEXT.failed);
  });

  it('a first sign-in is told the same words', async () => {
    const { t, run, pending, hold } = await held({ fresh: true });
    signal(t, run, 'left');
    await waitLauncher(t, CARD_TEXT.loading);
    expect(await nudge(t)).toEqual({ loading: true });
    expect(t.launcher.card).toEqual({ state: 'almost-ready', heading: CARD_TEXT.almostReady });
    hold.release();
    expect((await pending).error).toBeUndefined();
  });

  it('the vault let the window go but the window has not said it left: {loading: true} already (a repeat click must not replace it), no card yet', async () => {
    const { t, run, pending, hold } = await held();
    expect(await nudge(t)).toEqual({ loading: true });
    expect(t.launcher.label).toBeNull();
    // The window then leaves: the loading card as usual (a nudge before it is not remembered).
    signal(t, run, 'left');
    await waitLauncher(t, CARD_TEXT.loading);
    hold.release();
    expect((await pending).error).toBeUndefined();
  });

  it('the slow words are not replaced by a nudge', async () => {
    const { t, run, pending, hold } = await held();
    signal(t, run, 'left');
    await waitLauncher(t, CARD_TEXT.loading);
    t.browser.timers.advance(CARD_SLOW_MS);
    await waitLauncher(t, CARD_TEXT.slow);
    expect(await nudge(t)).toEqual({ loading: true });
    expect(t.launcher.label).toBe(CARD_TEXT.slow);
    hold.release();
    expect((await pending).error).toBeUndefined();
  });

  it('once the sign-in ended (succeeded, failed or cancelled): {loading: false}, and the card is as that end left it', async () => {
    const ok = await held();
    signal(ok.t, ok.run, 'left');
    await waitLauncher(ok.t, CARD_TEXT.loading);
    ok.hold.release();
    expect((await ok.pending).error).toBeUndefined();
    expect(await nudge(ok.t)).toEqual({ loading: false });
    expect(ok.t.launcher.history).not.toContain(CARD_TEXT.almostReady);

    const bad = await held();
    signal(bad.t, bad.run, 'left');
    await waitLauncher(bad.t, CARD_TEXT.loading);
    bad.hold.release(apiError(500, 'internal'));
    expect((await bad.pending).error).toBeDefined();
    await waitLauncher(bad.t, CARD_TEXT.failedLabel);
    expect(await nudge(bad.t)).toEqual({ loading: false });
    expect(bad.t.launcher.label).toBe(CARD_TEXT.failedLabel);

    // Cancelled by the app while /v1/login is still in flight: the sign-in is over for the vault at once.
    const off = await held();
    signal(off.t, off.run, 'left');
    await waitLauncher(off.t, CARD_TEXT.loading);
    await off.t.request('hana_cancelLogin');
    expect(await nudge(off.t)).toEqual({ loading: false });
    off.hold.release();
    expect((await off.pending).error).toMatchObject({ code: 'login_cancelled' });
    expect(off.t.launcher.history).not.toContain(CARD_TEXT.almostReady);
  });

  // PR 313's review: an env without an email issuer has no follow-up channel, so the vault never writes `leave`; the
  // window closes itself right after it relayed the token. A repeat click between that close and `chain` reaching
  // the page asks the vault (rule 5): it must hear "past the window", or a good sign-in would be replaced.
  describe('an env without an email issuer (no follow-up channel, never a `leave`)', () => {
    async function noIssuer() {
      const b = new Browser();
      b.backend.opened.add(hex(G));
      const hold = holdLogin(b);
      const t = await tab(b, ENV);
      const pending = t.request('hana_login');
      pending.catch(() => undefined);
      const run = await popupHello(t);
      expect(run.params.followKey).toBeUndefined();
      const token = await g.token(tokenClaims(run.params, {}, t.browser.timers.now));
      const relay = () => b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: token });
      return { b, t, run, pending, hold, relay };
    }

    it('the window is still in use (no token yet): {loading: false}, even if it already said it relays', async () => {
      const { t, run, pending, hold, relay } = await noIssuer();
      expect(await nudge(t)).toEqual({ loading: false });
      signal(t, run, 'relayed');
      await run.popup.next('hana:auth-progress-ack', 0);
      expect(await nudge(t)).toEqual({ loading: false });
      await relay();
      hold.release();
      expect((await pending).error).toBeUndefined();
    });

    it('the token is in and the window closed itself: {loading: true} while the key is on its way; no card is drawn; the same sign-in finishes', async () => {
      const { t, run, pending, hold, relay } = await noIssuer();
      signal(t, run, 'relayed');
      await relay();
      run.popup.closed = true;
      await hold.seen;
      // Nothing asked yet: this sign-in has no card (the window was never let go by a `leave`).
      expect(t.launcher.label).toBeNull();
      expect(t.launcher.cards).toEqual([]);
      expect(await nudge(t)).toEqual({ loading: true });
      // PR 318/319's review of the merge: the nudge tells the card its window is gone, so it says "Almost ready…".
      await waitLauncher(t, CARD_TEXT.almostReady);
      expect(t.launcher.card).toEqual({ state: 'almost-ready', heading: CARD_TEXT.almostReady });
      expect(t.launcher.clickable).toBe(false);
      expect(t.opened).toHaveLength(0);
      hold.release();
      expect((await pending).error).toBeUndefined();
      expect(stages(t).filter((x) => x === 'done')).toHaveLength(1);
      await waitLauncher(t, null);
      expect(await nudge(t)).toEqual({ loading: false });
    });

    it('with no nudge and no waiting window, nothing is drawn while the wallet loads (as before)', async () => {
      const { t, run, pending, hold, relay } = await noIssuer();
      signal(t, run, 'relayed');
      await relay();
      run.popup.closed = true;
      await hold.seen;
      t.browser.timers.advance(CARD_SLOW_MS);
      await sleepReal(20);
      expect(t.launcher.label).toBeNull();
      expect(t.launcher.cards).toEqual([]);
      hold.release();
      expect((await pending).error).toBeUndefined();
    });

    it('after a nudge the slow threshold counts from the nudge: "Taking a bit longer…" on the card, and a waiting approval window is told slow', async () => {
      const { t, run, pending, hold, relay } = await noIssuer();
      signal(t, run, 'relayed');
      await relay();
      run.popup.closed = true;
      await hold.seen;
      expect(await nudge(t)).toEqual({ loading: true });
      await waitLauncher(t, CARD_TEXT.almostReady);
      const w = partnerApproval(t);
      const waits = () => w.posted.filter((p) => p.message.t === 'hana:approve-wait').map((p) => p.message.state);
      expect(waits()).toEqual(['loading']);
      t.browser.timers.advance(CARD_SLOW_MS - 1);
      await sleepReal(20);
      expect(t.launcher.label).toBe(CARD_TEXT.almostReady);
      t.browser.timers.advance(1);
      await waitLauncher(t, CARD_TEXT.slow);
      expect(waits()).toEqual(['loading', 'slow']);
      hold.release();
      expect((await pending).error).toBeUndefined();
      expect(waits()).toEqual(['loading', 'slow', 'done']);
      await waitLauncher(t, null);
    });

    it('a waiting approval window alone (no nudge) also tells the card its window is gone: the one-line card, slow reaches both', async () => {
      const { t, run, pending, hold, relay } = await noIssuer();
      signal(t, run, 'relayed');
      await relay();
      run.popup.closed = true;
      await hold.seen;
      await t.waitUntil(() => stages(t).includes('chain'), 'chain');
      const w = partnerApproval(t);
      const waits = () => w.posted.filter((p) => p.message.t === 'hana:approve-wait').map((p) => p.message.state);
      expect(waits()).toEqual(['loading']);
      await waitLauncher(t, CARD_TEXT.loading);
      t.browser.timers.advance(CARD_SLOW_MS);
      await waitLauncher(t, CARD_TEXT.slow);
      expect(waits()).toEqual(['loading', 'slow']);
      hold.release();
      expect((await pending).error).toBeUndefined();
    });

    it('after a nudge a failure draws its card: "Sign-in didn’t finish." with "Try again"', async () => {
      const { t, run, pending, hold, relay } = await noIssuer();
      signal(t, run, 'relayed');
      await relay();
      run.popup.closed = true;
      await hold.seen;
      expect(await nudge(t)).toEqual({ loading: true });
      await waitLauncher(t, CARD_TEXT.almostReady);
      hold.release(apiError(500, 'internal'));
      expect((await pending).error).toBeDefined();
      await waitLauncher(t, CARD_TEXT.failedLabel);
      expect(t.launcher.card).toEqual({ state: 'failed', heading: CARD_TEXT.failed, button: CARD_TEXT.failedButton });
      // One change of label per step: never the loading line between them.
      expect(uiLabels(t)).toEqual([CARD_TEXT.almostReady, CARD_TEXT.failedLabel]);
    });

    it('with no nudge a failure still draws no card (the window never left for the vault)', async () => {
      const { t, run, pending, hold, relay } = await noIssuer();
      signal(t, run, 'relayed');
      await relay();
      run.popup.closed = true;
      await hold.seen;
      hold.release(apiError(500, 'internal'));
      expect((await pending).error).toBeDefined();
      await sleepReal(30);
      expect(t.launcher.label).toBeNull();
    });

    it('the token is in but the user closed the window by hand before it said it relays: not "closed itself", {loading: false} is never turned true by the close alone', async () => {
      const { t, run, pending, hold, relay } = await noIssuer();
      await relay();
      await hold.seen;
      run.popup.closed = true;
      expect(await nudge(t)).toEqual({ loading: false });
      hold.release();
      await pending;
    });

    it('cancelled after the window closed itself: {loading: false}', async () => {
      const { t, run, pending, hold, relay } = await noIssuer();
      signal(t, run, 'relayed');
      await relay();
      await hold.seen;
      await t.request('hana_cancelLogin');
      expect(await nudge(t)).toEqual({ loading: false });
      hold.release();
      expect((await pending).error).toMatchObject({ code: 'login_cancelled' });
    });
  });

  it('the label the page is told stays fixed words, never an address', async () => {
    const { t, run, pending, hold } = await held();
    signal(t, run, 'left');
    await waitLauncher(t, CARD_TEXT.loading);
    await nudge(t);
    hold.release();
    const reply = await pending;
    const allowed = new Set<string>([CARD_TEXT.loading, CARD_TEXT.almostReady, '']);
    for (const l of uiLabels(t)) expect(allowed.has(l)).toBe(true);
    const a = (reply.result as { addresses: Record<string, string> }).addresses;
    for (const l of uiLabels(t)) for (const v of Object.values(a)) expect(l).not.toContain(v.slice(0, 6));
  });
});

// The review's orders, each forced without holding POST /v1/login: the order comes from the banners read (the only
// `get_account` a returning wallet's sign-in makes before its key), the API answering at once (or once a notice is in
// its slot), and the window's own signals.
describe('the order forced without holding /v1/login', () => {
  /** Holds every `get_account` read until `release`; `fail` fails the held ones and any later one. */
  function holdBanners(b: Browser, o: { failFirst?: number } = {}) {
    let open!: () => void;
    let shut!: (e: unknown) => void;
    const gate = new Promise<void>((r, j) => {
      open = r;
      shut = j;
    });
    gate.catch(() => undefined);
    let seen!: () => void;
    const was = new Promise<void>((r) => (seen = r));
    let n = 0;
    b.backend.rpcGate = (body) => {
      if (body.method !== 'query' || body.params.method_name !== 'get_account') return undefined;
      n += 1;
      seen();
      if (o.failFirst) return n <= o.failFirst ? Promise.reject(new TypeError('Failed to fetch')) : undefined;
      return gate;
    };
    return { release: () => open(), fail: () => shut(new TypeError('Failed to fetch')), seen: was, count: () => n };
  }

  /** The notices written so far, slot `from` on, in order (taken). */
  async function writtenNotices(t: Tab, run: LoginRun, from = 2): Promise<FollowNotice[]> {
    const out: FollowNotice[] = [];
    for (let n = from; n <= 12 && written(t, run, n); n += 2) out.push(await notice(t, run, n));
    return out;
  }

  /** A Google sign-in whose relay write happens after `setup(run)` (an override that needs `run`). */
  async function startWith(t: Tab, setup: (run: LoginRun) => void) {
    const pending = t.request('hana_login', { method: 'google' });
    pending.catch(() => undefined);
    const run = await popupHello(t);
    setup(run);
    const token = await g.token(tokenClaims(run.params, {}, t.browser.timers.now));
    await t.browser.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: token, accessToken: 'ya29.test' } as never);
    return { run, pending };
  }

  const noCard = (t: Tab) => expect(t.launcher.cards.filter((c) => ['loading', 'creating', 'failed', 'stopped', 'slow', 'ready'].includes(c.state))).toEqual([]);

  it('/v1/login fails at once (a rate limit) before the banners answer: the slot gets early_discard at once, the window reads on to the stop; no card', async () => {
    const b = browser();
    const banners = holdBanners(b);
    b.backend.overrides.set('/v1/login', () => apiError(400, 'token_expired'));
    // The banners wait is long (a manual timer): only the failure can settle the slot here.
    const t = await tab(b, EMAIL_ENV, { leaveBannersWaitMs: 60_000 });
    const { run, pending } = await start(t);
    await banners.seen;
    const reply = await pending;
    expect(reply.error).toBeDefined();
    // No 6 s hole wait: no time is advanced.
    await t.waitUntil(() => written(t, run, 2) && written(t, run, 4), 'slots 2 and 4');
    const got = await writtenNotices(t, run);
    expect(got[0]).toEqual({ t: 'early_discard' });
    expect(got.at(-1)).toMatchObject({ t: 'stop' });
    expect(got.some((n) => n.t === 'leave')).toBe(false);
    // The banners answering later write nothing more and draw nothing.
    banners.release();
    await sleepReal(30);
    expect(written(t, run, 2 + 2 * got.length)).toBe(false);
    noCard(t);
    expect(uiLabels(t)).toEqual([]);
  });

  it('the app cancels (hana_cancelLogin) before the banners answer: early_discard, then the stop; no card', async () => {
    const b = browser();
    const banners = holdBanners(b);
    const t = await tab(b, EMAIL_ENV, { leaveBannersWaitMs: 60_000 });
    // The API answers at once, after the cancel landed (the request is in flight when the app cancels).
    b.backend.overrides.set('/v1/login', async () => {
      await t.request('hana_cancelLogin');
      return undefined;
    });
    const { run, pending } = await start(t);
    expect((await pending).error).toMatchObject({ code: 'login_cancelled' });
    await t.waitUntil(() => written(t, run, 4), 'slot 4');
    const got = await writtenNotices(t, run);
    expect(got[0]).toEqual({ t: 'early_discard' });
    expect(got.at(-1)).toMatchObject({ t: 'stop', code: 'login_cancelled' });
    banners.release();
    await sleepReal(20);
    noCard(t);
  });

  it('a newer sign-in before the banners answer: the older one’s slot gets early_discard; no card for it', async () => {
    const b = browser();
    const banners = holdBanners(b);
    const t = await tab(b, EMAIL_ENV, { leaveBannersWaitMs: 60_000 });
    b.backend.overrides.set('/v1/login', async () => {
      b.backend.overrides.delete('/v1/login');
      t.request('hana_login', { popupBlocked: true }).catch(() => undefined);
      await waitLauncher(t, 'Sign in with Journear Passport');
      return undefined;
    });
    const { run, pending } = await start(t);
    expect((await pending).error).toMatchObject({ code: 'login_cancelled' });
    await t.waitUntil(() => written(t, run, 4), 'slot 4');
    expect((await writtenNotices(t, run))[0]).toEqual({ t: 'early_discard' });
    banners.release();
    await sleepReal(20);
    noCard(t);
    expect(t.launcher.label).toBe('Sign in with Journear Passport');
  });

  it('a failure after `leave` was written but before the window said it left: the failure card shows all the same', async () => {
    const b = browser();
    const t = await tab(b);
    const { run, pending } = await startWith(t, (run) => {
      // The API fails once the leave is in its slot (the window may be closing; its `left` never comes).
      b.backend.overrides.set('/v1/login', async () => {
        await t.waitUntil(() => written(t, run, 2), 'leave written');
        return apiError(500, 'internal');
      });
    });
    expect((await pending).error).toBeDefined();
    expect(await notice(t, run, 2)).toEqual({ t: 'leave', banners: [] });
    await waitLauncher(t, CARD_TEXT.failedLabel);
    expect(t.launcher.card).toEqual({ state: 'failed', heading: CARD_TEXT.failed, button: CARD_TEXT.failedButton });
    expect(t.launcher.clickable).toBe(true);
    // A `left` arriving now draws nothing over it.
    signal(t, run, 'left');
    await sleepReal(20);
    expect(t.launcher.label).toBe(CARD_TEXT.failedLabel);
    expect(t.opened).toHaveLength(0);
  });

  it('a `left` that arrives after the sign-in finished: no card at all (nothing “loading” after done)', async () => {
    const b = browser();
    const t = await tab(b);
    const { run, pending } = await startWith(t, (run) => {
      b.backend.overrides.set('/v1/login', async () => {
        await t.waitUntil(() => written(t, run, 2), 'leave written');
        return undefined;
      });
    });
    expect((await pending).error).toBeUndefined();
    expect(await notice(t, run, 2)).toEqual({ t: 'leave', banners: [] });
    signal(t, run, 'left');
    run.popup.closed = true;
    await sleepReal(40);
    noCard(t);
    expect(stages(t)).toContain('done');
  });

  it('the window closed between the token and the chain step (the user, after the token): the card shows once leave is written', async () => {
    const b = browser();
    // The banners wait outlasts the held read (a manual timer).
    const t = await tab(b, EMAIL_ENV, { leaveBannersWaitMs: 60_000 });
    let run!: LoginRun;
    let closed = false;
    b.backend.rpcGate = (body) => {
      if (body.method !== 'query' || body.params.method_name !== 'get_account' || closed) return undefined;
      // The user closes the window while the banners are read: the watch sees it before the vault lets it go.
      closed = true;
      run.popup.closed = true;
      return sleepReal(40);
    };
    const started = await startWith(t, (r) => {
      run = r;
      // Back on the callback with its opener: no browsing context switch (a closed handle is a real close).
      t.dispatch({ data: { v: 1, t: 'hana:auth-progress', stage: 'back' }, origin: ENV.authOrigin, source: r.popup });
      // The API answers once the card shows (the sign-in is still going when the window is let go).
      b.backend.overrides.set('/v1/login', async () => {
        await t.waitUntil(() => t.launcher.label === CARD_TEXT.loading, 'card loading');
        return undefined;
      });
    });
    // Never a cancel: the sign-in finished, the card showed the loading wallet, then the ready words.
    expect((await started.pending).error).toBeUndefined();
    expect(closed).toBe(true);
    expect(t.launcher.history).toContain(CARD_TEXT.loading);
    // A window that has left gets no last word.
    expect(written(t, run, 4)).toBe(false);
  });

  for (const how of ['fails', 'is slower than the limit'] as const) {
    // An ordering test (it holds the API's answer until slot 2 was tried): no retry, which would hide a real failure (D985).
    it(`the window closed before the chain step and the banners read ${how}: early_discard, yet the card shows (the window has left)`, { retry: 0 }, async () => {
      const b = browser();
      const t = await tab(b, EMAIL_ENV, { leaveBannersWaitMs: 60_000 });
      let run!: LoginRun;
      let closed = false;
      let failed = 0;
      b.backend.rpcGate = (body) => {
        if (body.method !== 'query' || body.params.method_name !== 'get_account') return undefined;
        // A failed read is made once more (D995 item 17), so "fails" fails both: the read and its one retry. With the
        // retry answered, `leave` is the product's answer, written or not by whether its write lands before the gone
        // window's channel closes: a slow run wrote it (2026-12-10, load average 73).
        if (closed) return how === 'fails' && failed === 1 ? ((failed += 1), Promise.reject(new TypeError('Failed to fetch'))) : undefined;
        closed = true;
        run.popup.closed = true;
        return (async () => {
          await sleepReal(40);
          if (how === 'fails') {
            failed += 1;
            throw new TypeError('Failed to fetch');
          }
          // Held past the limit, which the test ends by advancing the clock.
          t.browser.timers.advance(60_000);
          await sleepReal(40);
        })();
      };
      // Every write the vault tries in slot 2, as it sends it (the slot's state can't show a late `leave`:
      // `fillWriteHoles` fills an unfinished slot with `early_discard` at the channel's close). The API answers only
      // once one was tried: the sign-in's end closes the channel, and a notice not yet sent then never is.
      const tried: { iv: string; ct: string }[] = [];
      const started = await startWith(t, (r) => {
        run = r;
        const slot2 = followSlot(r.params.followKey as Uint8Array, 2).id;
        b.backend.overrides.set('/v1/login-relay', (call) => {
          if (isRelayCall(call, slot2, 'POST')) tried.push(call.body as { iv: string; ct: string });
          return undefined;
        });
        t.dispatch({ data: { v: 1, t: 'hana:auth-progress', stage: 'back' }, origin: ENV.authOrigin, source: r.popup });
        b.backend.overrides.set('/v1/login', async () => {
          await t.waitUntil(() => t.launcher.label === CARD_TEXT.loading && tried.length > 0, 'card loading, slot 2 tried');
          return undefined;
        });
      });
      expect((await started.pending).error).toBeUndefined();
      expect(closed).toBe(true);
      if (how === 'fails') expect(failed).toBe(2);
      expect(t.launcher.history).toContain(CARD_TEXT.loading);
      // No leave: every write tried in slot 2 is early_discard.
      const slot2 = followSlot(run.params.followKey as Uint8Array, 2).id;
      const notices = await Promise.all(tried.map((v) => decryptRelayValue(run.params.relayKey as Uint8Array, slot2, v, isFollowNotice)));
      expect(notices).toEqual(notices.map(() => ({ t: 'early_discard' })));
    });
  }

  it('a COOP-severed handle reading closed after the token: the card shows when its deadline passes after the release', async () => {
    const b = browser();
    const t = await tab(b, EMAIL_ENV, { earlyCloseDeadlineMs: 60_000, leaveBannersWaitMs: 120_000 });
    let run!: LoginRun;
    let closed = false;
    b.backend.rpcGate = (body) => {
      if (body.method !== 'query' || body.params.method_name !== 'get_account' || closed) return undefined;
      // Just after the trip to Google: the handle reads closed (it may be a COOP switch); the deadline starts.
      closed = true;
      run.popup.closed = true;
      return sleepReal(40);
    };
    const started = await startWith(t, (r) => {
      run = r;
      t.dispatch({ data: { v: 1, t: 'hana:auth-progress', stage: 'google' }, origin: ENV.authOrigin, source: r.popup });
      b.backend.overrides.set('/v1/login', async () => {
        await t.waitUntil(() => written(t, r, 2), 'leave written');
        expect(t.launcher.label).toBeNull();
        // The deadline passes while the key is on its way: the window is taken as gone (never a cancel).
        t.browser.timers.advance(60_000);
        await t.waitUntil(() => t.launcher.label === CARD_TEXT.loading, 'card loading');
        return undefined;
      });
    });
    expect((await started.pending).error).toBeUndefined();
    expect(t.launcher.history).toContain(CARD_TEXT.loading);
  });

  it('a banners read that fails once is made once more (D995 item 17): `leave` carries the second answer', async () => {
    const b = browser();
    const E = { provider: 'email', sub: `e1.${'P'.repeat(43)}` };
    b.backend.link(G, E, { active: false, effectiveAtMs: START_MS + 24 * 3_600_000 });
    const banners = holdBanners(b, { failFirst: 1 });
    const t = await tab(b, EMAIL_ENV, { leaveBannersWaitMs: 60_000 });
    const { run, pending } = await startWith(t, (run) => {
      b.backend.overrides.set('/v1/login', async () => {
        await t.waitUntil(() => written(t, run, 2), 'slot 2');
        return undefined;
      });
    });
    expect((await pending).error).toBeUndefined();
    const leave = (await notice(t, run, 2)) as Extract<FollowNotice, { t: 'leave' }>;
    expect(leave.t).toBe('leave');
    expect(leave.banners.map((x) => [x.provider, x.status])).toEqual([['email', 'pending']]);
    expect(banners.count()).toBeGreaterThanOrEqual(2);
  });

  it('a banners read that failed twice: early_discard, the window stays; its link banners come with the last word', async () => {
    const b = browser();
    const E = { provider: 'email', sub: `e1.${'P'.repeat(43)}` };
    b.backend.link(G, E, { active: false, effectiveAtMs: START_MS + 24 * 3_600_000 });
    holdBanners(b, { failFirst: 2 });
    const t = await tab(b, EMAIL_ENV, { leaveBannersWaitMs: 60_000 });
    const { run, pending } = await startWith(t, (run) => {
      // The API answers once slot 2 is settled: the read's failure, not the key, settled it.
      b.backend.overrides.set('/v1/login', async () => {
        await t.waitUntil(() => written(t, run, 2), 'slot 2');
        return undefined;
      });
    });
    expect((await pending).error).toBeUndefined();
    expect(await notice(t, run, 2)).toEqual({ t: 'early_discard' });
    await t.waitUntil(() => written(t, run, 4), 'slot 4');
    const rest = await writtenNotices(t, run, 4);
    const done = rest.find((n) => n.t === 'done') as Extract<FollowNotice, { t: 'done' }>;
    expect(done.banners.map((x) => [x.provider, x.status])).toEqual([['email', 'pending']]);
    noCard(t);
  });

  it(`a slow banners read: after ${LEAVE_BANNERS_WAIT_MS} ms early_discard, the window stays and reads on; no card`, async () => {
    expect(LEAVE_BANNERS_WAIT_MS).toBe(1_500);
    const b = browser();
    const banners = holdBanners(b);
    const t = await tab(b, EMAIL_ENV, { leaveBannersWaitMs: 10_000 });
    const { run, pending } = await startWith(t, (run) => {
      b.backend.overrides.set('/v1/login', async () => {
        // The read is still held when the wait ends.
        t.browser.timers.advance(10_000);
        await t.waitUntil(() => written(t, run, 2), 'slot 2');
        banners.release();
        return undefined;
      });
    });
    expect((await pending).error).toBeUndefined();
    expect(await notice(t, run, 2)).toEqual({ t: 'early_discard' });
    await t.waitUntil(() => written(t, run, 4), 'slot 4');
    expect((await writtenNotices(t, run, 4)).some((n) => n.t === 'done')).toBe(true);
    noCard(t);
  });

  // PR 277's review (2026-12-09): the wait's timer on a busy page, and a mark to count how often the wait runs out.
  /** A tab whose monotonic clock is the test's, recording the sign-in's marks. */
  async function markedTab(b: Browser, waitMs: number): Promise<{ t: Tab; marks: string[] }> {
    const marks: string[] = [];
    const t = await readyTab(b, { googleJwk: g.jwk, env: EMAIL_ENV, sdk: '0.6.0', fakePerf: true, options: { popupWatch: { pollMs: 5, graceMs: 20, leaveBannersWaitMs: waitMs }, earlyMark: (n: string) => void marks.push(n) } });
    tabs.push(t);
    return { t, marks };
  }

  it('the wait runs out on time: early_discard at once, and the mark that counts it', async () => {
    expect(LEAVE_TIMER_LATE_MS).toBe(100);
    const b = browser();
    const banners = holdBanners(b);
    const { t, marks } = await markedTab(b, 10_000);
    const { run, pending } = await startWith(t, (run) => {
      b.backend.overrides.set('/v1/login', async () => {
        // Exactly on time (the monotonic clock moved by the wait and no more): settled in the timer's own task.
        t.browser.timers.advance(10_000);
        expect(written(t, run, 2) || marks.includes(LEAVE_TIMED_OUT_MARK)).toBe(true);
        await t.waitUntil(() => written(t, run, 2), 'slot 2');
        banners.release();
        return undefined;
      });
    });
    expect((await pending).error).toBeUndefined();
    expect(await notice(t, run, 2)).toEqual({ t: 'early_discard' });
    expect(marks.filter((m) => m === LEAVE_TIMED_OUT_MARK)).toEqual([LEAVE_TIMED_OUT_MARK]);
    noCard(t);
  });

  it('the wait’s timer fires late (a busy page) with the banners’ answer already there: the answer wins, the window leaves, no timed-out mark', async () => {
    const b = browser();
    const banners = holdBanners(b);
    const { t, marks } = await markedTab(b, 10_000);
    // Every timer armed from the moment the wait's own timer fires: the extra task must not be one (a background page
    // holds even a 0 ms timer for a second or more).
    const armed: number[] = [];
    const { run, pending } = await startWith(t, (run) => {
      b.backend.overrides.set('/v1/login', async () => {
        // The page was busy: the monotonic clock is past the wait by more than LEAVE_TIMER_LATE_MS when the timer runs.
        t.browser.timers.perf += LEAVE_TIMER_LATE_MS;
        const real = t.browser.timers.setTimeout.bind(t.browser.timers);
        t.browser.timers.setTimeout = (fn, ms) => {
          armed.push(ms);
          return real(fn, ms);
        };
        t.browser.timers.advance(10_000);
        expect(armed.filter((ms) => ms <= 1)).toEqual([]);
        // Nothing settled in the timer's own task: one more task is yielded first.
        expect(written(t, run, 2)).toBe(false);
        expect(marks).not.toContain(LEAVE_TIMED_OUT_MARK);
        // The answer that was waiting behind the timer runs in that task.
        banners.release();
        await t.waitUntil(() => written(t, run, 2), 'slot 2');
        return undefined;
      });
    });
    expect((await pending).error).toBeUndefined();
    expect(await notice(t, run, 2)).toEqual({ t: 'leave', banners: [] });
    await new Promise((r) => setTimeout(r, 20));
    expect(marks).not.toContain(LEAVE_TIMED_OUT_MARK);
  });

  it('yieldTask: a message, not a timer; a 0 ms timer only where there is no MessageChannel', async () => {
    const armed: number[] = [];
    const timers = { setTimeout: (fn: () => void, ms: number) => (armed.push(ms), setTimeout(fn, ms)) };
    let ran = 0;
    yieldTask(() => void (ran += 1), timers);
    // Not in this task, nor in its microtasks: a task of its own.
    expect(ran).toBe(0);
    await Promise.resolve();
    expect(ran).toBe(0);
    await new Promise((r) => setTimeout(r, 20));
    expect(ran).toBe(1);
    expect(armed).toEqual([]);
    const had = globalThis.MessageChannel;
    try {
      (globalThis as { MessageChannel?: unknown }).MessageChannel = undefined;
      yieldTask(() => void (ran += 1), timers);
      expect(armed).toEqual([0]);
      await new Promise((r) => setTimeout(r, 20));
      expect(ran).toBe(2);
    } finally {
      globalThis.MessageChannel = had;
    }
  });

  it('the wait’s timer fires late and no answer is there after one more task: early_discard and the mark; the window never leaves without the answer', async () => {
    const b = browser();
    const banners = holdBanners(b);
    const { t, marks } = await markedTab(b, 10_000);
    const { run, pending } = await startWith(t, (run) => {
      b.backend.overrides.set('/v1/login', async () => {
        t.browser.timers.perf += LEAVE_TIMER_LATE_MS;
        t.browser.timers.advance(10_000);
        expect(written(t, run, 2)).toBe(false);
        await t.waitUntil(() => written(t, run, 2), 'slot 2');
        banners.release();
        return undefined;
      });
    });
    expect((await pending).error).toBeUndefined();
    expect(await notice(t, run, 2)).toEqual({ t: 'early_discard' });
    expect(marks.filter((m) => m === LEAVE_TIMED_OUT_MARK)).toEqual([LEAVE_TIMED_OUT_MARK]);
    noCard(t);
  });

  it('the window stays for a banner, then the user closes it: never a cancel; the card shows; no last word is written', async () => {
    const b = browser();
    const E = { provider: 'email', sub: `e1.${'P'.repeat(43)}` };
    b.backend.link(G, E, { active: false, effectiveAtMs: START_MS + 24 * 3_600_000 });
    const t = await tab(b);
    const { run, pending } = await startWith(t, (run) => {
      b.backend.overrides.set('/v1/login', async () => {
        await t.waitUntil(() => written(t, run, 2), 'leave written');
        // The window shows the banner (it reads on); the user closes it.
        run.popup.closed = true;
        await t.waitUntil(() => t.launcher.label === CARD_TEXT.loading, 'card loading');
        return undefined;
      });
    });
    expect((await pending).error).toBeUndefined();
    const leave = await notice(t, run, 2);
    expect(leave).toMatchObject({ t: 'leave', banners: [{ provider: 'email', status: 'pending' }] });
    await sleepReal(30);
    const rest = await writtenNotices(t, run, 4);
    expect(rest.some((n) => n.t === 'done')).toBe(false);
  });

  it('a lost leave write is refilled with early_discard before the channel closes (the window never waits on an empty slot)', async () => {
    const b = browser();
    const t = await tab(b);
    let leaveSlot = '';
    const { run, pending } = await startWith(t, (run) => {
      leaveSlot = followSlot(run.params.followKey as Uint8Array, 2).id;
      let refused = false;
      b.backend.overrides.set('/v1/login-relay', (call) => {
        // The leave's write is refused (not retried); its refill goes through.
        if (!refused && isRelayCall(call, leaveSlot, 'POST')) {
          refused = true;
          return apiError(400, 'bad_request');
        }
        return undefined;
      });
    });
    expect((await pending).error).toBeUndefined();
    await t.waitUntil(() => written(t, run, 2), 'slot 2 refilled');
    expect(await notice(t, run, 2)).toEqual({ t: 'early_discard' });
  });

  it('the card’s tap when the new window is blocked: “Continue signing in” is offered; nothing else opens', async () => {
    const b = browser();
    const t = await tab(b);
    const { run, pending } = await startWith(t, (run) => {
      b.backend.overrides.set('/v1/login', async () => {
        await t.waitUntil(() => written(t, run, 2), 'leave written');
        return apiError(500, 'internal');
      });
    });
    expect((await pending).error).toBeDefined();
    void run;
    await waitLauncher(t, CARD_TEXT.failedLabel);
    t.blockPopups = true;
    t.launcher.click();
    await waitLauncher(t, 'Continue signing in');
    expect(t.opened).toHaveLength(0);
    expect(t.launcher.clickable).toBe(true);
  });

  it('a sign-out takes the failure card away; so does a session starting', async () => {
    const b = browser();
    const t = await tab(b);
    const { run } = await startWith(t, (run) => {
      b.backend.overrides.set('/v1/login', async () => {
        await t.waitUntil(() => written(t, run, 2), 'leave written');
        return apiError(500, 'internal');
      });
    });
    void run;
    await waitLauncher(t, CARD_TEXT.failedLabel);
    await t.request('hana_logout');
    await waitLauncher(t, null);
    // Again, then a sign-in that succeeds (another window) takes it away.
    const second = await startWith(t, (run) => {
      b.backend.overrides.set('/v1/login', async () => {
        await t.waitUntil(() => written(t, run, 2), 'leave written');
        return apiError(500, 'internal');
      });
    });
    await second.pending;
    await waitLauncher(t, CARD_TEXT.failedLabel);
    b.backend.overrides.delete('/v1/login');
    const third = await start(t);
    expect((await third.pending).error).toBeUndefined();
    expect(t.launcher.label).not.toBe(CARD_TEXT.failedLabel);
  });
});

// D990, the Tech Lead's option A: the env's early-close switch. GET /v1/app's `earlyClose: false` (staff's
// `early-close:off`) keeps the window as before D990; a missing field (an older API, never set) is on.
describe('the early-close switch', () => {
  /** A close's grace the test's clock holds (over the harness's 5 s warp): it never runs out unless the test says so. */
  const HELD_GRACE_MS = 10_000;

  it('earlyClose: false: no leave, no banners read for it, the window gets the last word', async () => {
    const b = browser({ app: { earlyClose: false } });
    const t = await tab(b);
    const { run, pending } = await start(t);
    expect((await pending).error).toBeUndefined();
    // The first notice is the last word, as before D990.
    expect((await notice(t, run, 2)).t).toBe('done');
    // No read for a `leave`: the last word's and the vault's own after the sign-in, as before D990.
    await sleepReal(30);
    expect(b.backend.rpcCalls.filter((c) => c.method === 'query' && c.params.method_name === 'get_account')).toHaveLength(2);
    expect(t.launcher.cards).toEqual([]);
  });

  // The order is pinned, never left to the machine's speed: the harness runs a timer of up to 5 s on the next real tick,
  // so the window's real 1 s grace (and this file's 20 ms) was 1 ms here, and a relay read slower than that (a busy
  // machine, 2026-12-09) lost to it: login_cancelled. Here the grace is held by the test's clock, and the vault's read
  // of the written token is let through only once the watch has read `closed` and armed it. Never retried (D985): a
  // pass on a second try would be a written answer lost to the close once.
  it('earlyClose: false with a close after the token: no card (the window was never let go), the sign-in finishes as before', { retry: 0 }, async () => {
    const b = browser({ app: { earlyClose: false } });
    const t = await tab(b, EMAIL_ENV, { graceMs: HELD_GRACE_MS });
    let letRead!: () => void;
    const readHeld = new Promise<void>((r) => (letRead = r));
    b.backend.overrides.set('/v1/login-relay', async (c) => {
      if (c.method === 'GET') await readHeld;
      return undefined;
    });
    const pending = t.request('hana_login', { method: 'google' });
    const run = await popupHello(t);
    t.dispatch({ data: { v: 1, t: 'hana:auth-progress', stage: 'back' }, origin: ENV.authOrigin, source: run.popup });
    const token = await g.token(tokenClaims(run.params, {}, t.browser.timers.now));
    await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: token, accessToken: 'ya29.test' } as never);
    const grace = t.browser.timers.now + HELD_GRACE_MS;
    run.popup.closed = true;
    await t.waitUntil(() => t.browser.timers.dueAt().includes(grace), 'the grace');
    letRead();
    expect((await pending).error).toBeUndefined();
    expect(t.launcher.cards).toEqual([]);
    expect(t.browser.timers.dueAt()).not.toContain(grace);
  });

  // The review of PR 275: the switch reaches a page already open. A sign-in that starts from an answer 10 s old or
  // more re-reads GET /v1/app in the background; the chain step takes the newest answer the vault has.
  const appReads = (b: Browser) => b.backend.calls.filter((c) => c.method === 'GET' && c.path === '/v1/app').length;
  /** The vault's newest early-close answer (what the chain step reads), seen from outside. */
  const newestOn = (t: Tab) => (t.vault as unknown as { earlyCloseRead: { on: boolean } | null }).earlyCloseRead?.on;
  /** Waits (real time, bounded) until `ok`; the order a test pins, never a guess at the machine's speed. */
  const until = async (ok: () => boolean, what: string) => {
    const end = Date.now() + 4_000;
    while (!ok()) {
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      await sleepReal(2);
    }
  };
  /** A sign-in whose token is written only once `ready()`: the chain step comes after the token. */
  const startAfter = async (t: Tab, ready: () => Promise<void>) => {
    const pending = t.request('hana_login', { method: 'google' });
    pending.catch(() => undefined);
    const run = await popupHello(t);
    await ready();
    const token = await g.token(tokenClaims(run.params, {}, t.browser.timers.now));
    await t.browser.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: token, accessToken: 'ya29.test' } as never);
    return { run, pending };
  };

  it('on → off between page load and sign-in (an answer 10 s old): one re-read, and the window stays', async () => {
    const b = browser();
    const t = await tab(b);
    expect(appReads(b)).toBe(1);
    b.backend.app = { ...b.backend.app, earlyClose: false };
    b.timers.now += POLICY_FRESH_MS;
    const { run, pending } = await startAfter(t, () => until(() => newestOn(t) === false, 'the re-read'));
    expect((await pending).error).toBeUndefined();
    expect((await notice(t, run, 2)).t).toBe('done');
    expect(appReads(b)).toBe(2);
    expect(t.launcher.cards).toEqual([]);
  });

  it('off → on between page load and sign-in: the window leaves', async () => {
    const b = browser({ app: { earlyClose: false } });
    const t = await tab(b);
    const { earlyClose: _off, ...on } = b.backend.app;
    b.backend.app = on;
    b.timers.now += POLICY_FRESH_MS;
    const hold = holdLogin(b);
    const { run, pending } = await startAfter(t, () => until(() => newestOn(t) === true, 'the re-read'));
    await hold.seen;
    expect(await notice(t, run, 2)).toEqual({ t: 'leave', banners: [] });
    hold.release();
    expect((await pending).error).toBeUndefined();
    expect(appReads(b)).toBe(2);
  });

  it('an answer under 10 s old: no re-read (the page-load answer decides)', async () => {
    const b = browser();
    const t = await tab(b);
    b.backend.app = { ...b.backend.app, earlyClose: false };
    b.timers.now += POLICY_FRESH_MS - 1_000;
    const hold = holdLogin(b);
    const { run, pending } = await start(t);
    await hold.seen;
    expect(await notice(t, run, 2)).toEqual({ t: 'leave', banners: [] });
    hold.release();
    expect((await pending).error).toBeUndefined();
    expect(appReads(b)).toBe(1);
  });

  it('the re-read slow (never answering during the sign-in): the cached answer decides, and the sign-in never waits for it', async () => {
    const b = browser({ app: { earlyClose: false } });
    const t = await tab(b);
    let release!: () => void;
    const held = new Promise<undefined>((r) => (release = () => r(undefined)));
    b.backend.overrides.set('/v1/app', () => held);
    b.backend.app = { ...b.backend.app, earlyClose: true };
    b.timers.now += POLICY_FRESH_MS;
    const { run, pending } = await startAfter(t, () => until(() => appReads(b) === 2, 'the re-read sent'));
    // The sign-in ends while its re-read is still held: it ran on the page-load answer (off: the window stays).
    expect((await pending).error).toBeUndefined();
    expect((await notice(t, run, 2)).t).toBe('done');
    expect(newestOn(t)).toBe(false);
    release();
    await until(() => newestOn(t) === true, 'the late answer');
  });

  for (const [name, answer] of [
    ['503', () => apiError(503, 'config_unavailable')],
    ['429', () => apiError(429, 'rate_limited')],
  ] as const) {
    it(`the re-read failing (${name}): the cached answer decides (on: the window leaves), the sign-in as before`, async () => {
      const b = browser();
      const t = await tab(b);
      let failed = false;
      b.backend.overrides.set('/v1/app', () => ((failed = true), answer()));
      b.backend.app = { ...b.backend.app, earlyClose: false };
      b.timers.now += POLICY_FRESH_MS;
      const hold = holdLogin(b);
      const { run, pending } = await startAfter(t, () => until(() => failed, 'the failed re-read'));
      await hold.seen;
      expect(await notice(t, run, 2)).toEqual({ t: 'leave', banners: [] });
      hold.release();
      expect((await pending).error).toBeUndefined();
      expect(appReads(b)).toBe(2);
    });
  }

  /** The vault's saved GET /v1/app answer (what a sign-in's step 2 reads) and the newest settled one, from outside. */
  const saved = (t: Tab) => {
    const v = t.vault as unknown as { appConfigPromise: Promise<Record<string, unknown>> | null; appSettled: { p: Promise<Record<string, unknown>> } | null; policyCheck: Promise<void> | null; signinReRead: Promise<unknown> | null };
    return { p: v.appConfigPromise, settled: v.appSettled?.p ?? null, busy: v.policyCheck !== null || v.signinReRead !== null };
  };
  /** Signs out, then signs in again (the page's next sign-in), held at /v1/login until the test lets it go. */
  const again = async (t: Tab) => {
    await t.request('hana_logout');
    return start(t);
  };

  for (const [name, failWith] of [
    ['a 429', (b: Browser) => b.backend.overrides.set('/v1/app', () => apiError(429, 'rate_limited'))],
    ['a timeout (15 s)', (b: Browser) => b.backend.overrides.set('/v1/app', () => new Promise<undefined>(() => undefined))],
  ] as const) {
    it(`the re-read failing with ${name} keeps the saved answer: the next sign-in runs on it, with no read at its step 2`, async () => {
      const b = browser();
      const t = await tab(b);
      const first = saved(t).p;
      expect(first).not.toBeNull();
      failWith(b);
      b.timers.now += POLICY_FRESH_MS;
      const one = await startAfter(t, () => until(() => appReads(b) === 2, 'the re-read sent'));
      expect((await one.pending).error).toBeUndefined();
      if (name.startsWith('a timeout')) b.timers.advance(STATUS_READ_TIMEOUT_MS);
      await until(() => !saved(t).busy, 'the re-read settled');
      // Put back: the same answer as before the re-read, and the newest settled one.
      expect(saved(t).p).toBe(first);
      expect(saved(t).settled).toBe(first);
      // The next sign-in: its step 2 takes the saved answer (a fresh read would meet the failure again: a 429 is
      // final for it, a hang would stall it); only its own background re-read is a request.
      const two = await again(t);
      expect((await two.pending).error).toBeUndefined();
      expect(appReads(b)).toBe(3);
    });
  }

  // PR 275's second re-check: a sign-in started while the re-read still runs (a cancel and a click again) never waits
  // on it: it runs at once on the saved answer, whatever the re-read then does.
  for (const [name, end] of [
    ['hangs', null],
    ['then gets a 429', () => apiError(429, 'rate_limited')],
  ] as const) {
    it(`a sign-in started while the re-read ${name}: it runs at once on the saved answer, with no request at its step 2`, async () => {
      const b = browser();
      const t = await tab(b);
      const first = saved(t).p;
      let answer!: (r: Response) => void;
      const held = new Promise<Response>((r) => (answer = r));
      b.backend.overrides.set('/v1/app', () => held);
      b.timers.now += POLICY_FRESH_MS;
      // The first sign-in starts the re-read, then is cancelled (the person clicks again).
      const one = t.request('hana_login', { method: 'google' });
      one.catch(() => undefined);
      await popupHello(t);
      await until(() => appReads(b) === 2 && saved(t).busy, 'the re-read sent');
      expect(saved(t).p).toBe(first);
      await t.request('hana_cancelLogin');
      await one;
      const pendingOf = () => (t.vault as unknown as { pending: unknown }).pending;
      const was = pendingOf();
      const two = t.request('hana_login', { method: 'google' });
      two.catch(() => undefined);
      await until(() => pendingOf() !== was && pendingOf() !== null, 'the second sign-in');
      // The re-read ends now (a 429), or never: the second sign-in took the saved answer already.
      if (end) answer(end());
      const run = await popupHello(t);
      const token = await g.token(tokenClaims(run.params, {}, t.browser.timers.now));
      await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: token, accessToken: 'ya29.test' } as never);
      expect((await two).error).toBeUndefined();
      // No request at its step 2, and no second re-read while one runs.
      expect(appReads(b)).toBe(2);
      expect(saved(t).p).toBe(first);
    });
  }

  it('the re-read succeeding: the new answer is the saved one, and the next sign-in (within 10 s) runs on it with no read', async () => {
    const b = browser();
    const t = await tab(b);
    const first = saved(t).p;
    b.backend.app = { ...b.backend.app, earlyClose: false };
    b.timers.now += POLICY_FRESH_MS;
    const one = await startAfter(t, () => until(() => newestOn(t) === false, 'the re-read'));
    expect((await one.pending).error).toBeUndefined();
    await until(() => !saved(t).busy, 'the re-read settled');
    const now = saved(t).p;
    expect(now).not.toBe(first);
    expect(saved(t).settled).toBe(now);
    expect((await now!).earlyClose).toBe(false);
    const two = await again(t);
    expect((await two.pending).error).toBeUndefined();
    expect((await notice(t, two.run, 2)).t).toBe('done');
    expect(appReads(b)).toBe(2);
  });

  it('the sign-in keeps its step-2 answer for everything else: a re-read naming another signer changes only the early close', async () => {
    const b = browser();
    const t = await tab(b);
    // Read for the configuration, this answer would end the sign-in with config_mismatch.
    b.backend.app = { ...b.backend.app, earlyClose: false, signer: 'other-signer.testnet' };
    b.timers.now += POLICY_FRESH_MS;
    const { run, pending } = await startAfter(t, () => until(() => newestOn(t) === false, 'the re-read'));
    expect((await pending).error).toBeUndefined();
    expect((await notice(t, run, 2)).t).toBe('done');
  });

  for (const app of [{}, { earlyClose: true }, { earlyClose: 'false' }, { earlyClose: 0 }, { earlyClose: null }]) {
    it(`${JSON.stringify(app)}: on (only an exact false turns it off)`, async () => {
      const b = browser({ app });
      const hold = holdLogin(b);
      const t = await tab(b);
      const { run, pending } = await start(t);
      await hold.seen;
      expect(await notice(t, run, 2)).toEqual({ t: 'leave', banners: [] });
      hold.release();
      expect((await pending).error).toBeUndefined();
    });
  }
});
