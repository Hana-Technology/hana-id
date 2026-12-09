// D990, instant sign-in step 1: the sign-in window leaves at the sign-in's `chain` step (the vault's `leave` notice),
// Journear's card in the partner's page shows the loading wallet, and the key is derived in the background. Each rule:
// - the `leave` notice is written at the chain step, before the key, with no link attached, no `at_login` email sheet,
//   and the follow-up channel open; otherwise the window stays and behaves as before;
// - before the notice a closed window still cancels; after it a closed window is never a cancel;
// - the card: "Loading your wallet…" ("Creating your wallet…" for a first sign-in), the slow words after 20 s, "Your
//   wallet is ready" then hidden; a failure after the window left: "Sign-in didn't finish. Tap to try again.";
// - nothing opens a window without a click: only the card's own click opens a fresh sign-in window;
// - the label the page is told is fixed words.
import { type FollowNotice, decryptRelayValue, encryptRelayPayload, followSlot, identityKey, isFollowNotice } from '@hana-id/core';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { HanaEnv } from '../../src/hana-env.ts';
import { CARD_READY_MS, CARD_SLOW_MS, CARD_TEXT } from '../../src/vault/signin-card.ts';
import { Browser, EMAIL_ENV, ENV, type EmailIssuer, type Google, type LoginRun, SCOPE, START_MS, SUB, type Tab, apiError, emailIssuer, enableEmail, google, popupHello, readyTab, sleepReal, tokenClaims, waitLauncher } from './harness.ts';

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

async function tab(b: Browser, env: HanaEnv = EMAIL_ENV): Promise<Tab> {
  const t = await readyTab(b, { googleJwk: g.jwk, env, sdk: '0.6.0', options: { popupWatch: { pollMs: 5, graceMs: 20 } } });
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
    const t = await tab(b);
    const { run, pending } = await start(t);
    expect((await pending).error).toBeUndefined();
    const leave = await notice(t, run, 2);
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

describe('the card', () => {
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

  it('a returning wallet: “Loading your wallet…”, no click action; then “Your wallet is ready”, then hidden', async () => {
    const { t, pending, hold } = await leftAndHeld();
    expect(t.launcher.card).toEqual({ state: 'loading', heading: CARD_TEXT.loading });
    expect(t.launcher.clickable).toBe(false);
    expect(t.events.filter((e) => e.event === 'launcherKind').at(-1)?.data).toEqual({ clickable: false });
    hold.release();
    expect((await pending).error).toBeUndefined();
    expect(t.launcher.history).toContain(CARD_TEXT.ready);
    expect(t.launcher.cards.at(-1)).toEqual({ state: 'ready', heading: CARD_TEXT.ready });
    // CARD_READY_MS later it hides.
    expect(CARD_READY_MS).toBe(3_000);
    await waitLauncher(t, null);
  });

  it('a first sign-in: the card says “Creating your wallet…”; the page is told the same fixed words as for a returning one', async () => {
    const { t, pending, hold } = await leftAndHeld({ fresh: true });
    expect(t.launcher.card).toEqual({ state: 'creating', heading: CARD_TEXT.creating });
    expect(uiLabels(t).at(-1)).toBe(CARD_TEXT.loading);
    hold.release();
    expect((await pending).error).toBeUndefined();
  });

  it('slow: 20 s after the window left, “Still loading your wallet. This is taking longer than usual.”', async () => {
    const { t, pending, hold } = await leftAndHeld();
    expect(CARD_SLOW_MS).toBe(20_000);
    t.browser.timers.advance(CARD_SLOW_MS - 1);
    await sleepReal(10);
    expect(t.launcher.label).toBe(CARD_TEXT.loading);
    t.browser.timers.advance(1);
    await waitLauncher(t, CARD_TEXT.slow);
    hold.release();
    expect((await pending).error).toBeUndefined();
    expect(t.launcher.history).toContain(CARD_TEXT.ready);
  });

  it('a failure after the window left: login() rejects as before; the card says so and opens a fresh sign-in window only in its own click', async () => {
    const { b, t, pending, hold } = await leftAndHeld();
    hold.release(apiError(500, 'internal'));
    const reply = await pending;
    expect(reply.error).toBeDefined();
    await waitLauncher(t, CARD_TEXT.failed);
    expect(t.launcher.card).toEqual({ state: 'failed', heading: CARD_TEXT.failed });
    expect(t.launcher.clickable).toBe(true);
    // Nothing opened by itself, however long it waits.
    t.browser.timers.advance(CARD_SLOW_MS * 3);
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
    const allowed = new Set<string>([CARD_TEXT.loading, CARD_TEXT.ready, '']);
    for (const l of uiLabels(t)) expect(allowed.has(l)).toBe(true);
  });
});
