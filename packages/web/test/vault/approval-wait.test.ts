// Quiet sign-in piece 2 (D1009, docs/quiet-signin-spec.md section 4), the vault's side: an approval window the partner
// page opened while a sign-in is LOADING the wallet is adopted and told to wait (hana:approve-wait). Each rule:
// - only while the pending sign-in's `chain` step has begun; otherwise the hello is handled as before;
// - the wait message carries only its state; no request reaches the window before the session exists and the SDK asks;
// - the window's hana:approve-waiting is relayed as `approvalWaiting`, only to an SDK that knows it;
// - `slow` at the card's slow threshold, `done` when the sign-in succeeds, hana:approve-close when it fails or is
//   replaced or cancelled (the card says "Sign-in didn't finish");
// - nothing is signed without the key and the user's Approve; a signing request without a session is still 4100;
// - a second tab (no sign-in of its own) is unchanged.
import { type FollowNotice, decryptRelayValue, followSlot, identityKey, isFollowNotice } from '@hana-id/core';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { HanaEnv } from '../../src/hana-env.ts';
import type { PopupWatch } from '../../src/vault/login.ts';
import { CARD_SLOW_MS, CARD_TEXT } from '../../src/vault/signin-card.ts';
import { Browser, EMAIL_ENV, ENV, type EmailIssuer, FakeWindow, type Google, type LoginRun, SCOPE, SUB, type Tab, answer, apiError, emailIssuer, enableEmail, google, partnerApproval, popupHello, readyTab, sleepReal, tokenClaims, waitLauncher } from './harness.ts';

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

function browser(): Browser {
  const b = new Browser();
  enableEmail(b.backend, issuer);
  b.backend.opened.add(hex(G));
  return b;
}

async function tab(b: Browser, sdk = '0.6.0', env: HanaEnv = EMAIL_ENV, watch: Partial<PopupWatch> = {}): Promise<Tab> {
  const t = await readyTab(b, { googleJwk: g.jwk, env, sdk, options: { popupWatch: { pollMs: 5, graceMs: 20, ...watch } } });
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

async function start(t: Tab): Promise<{ run: LoginRun; pending: ReturnType<Tab['request']> }> {
  const pending = t.request('hana_login', { method: 'google' });
  pending.catch(() => undefined);
  const run = await popupHello(t);
  const token = await g.token(tokenClaims(run.params, {}, t.browser.timers.now));
  await t.browser.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: token, accessToken: 'ya29.test' } as never);
  return { run, pending };
}

async function notice(t: Tab, run: LoginRun, n: number): Promise<FollowNotice> {
  const { id } = followSlot(run.params.followKey as Uint8Array, n);
  return decryptRelayValue(run.params.relayKey as Uint8Array, id, await t.browser.backend.takeRelay(id), isFollowNotice);
}

const signal = (t: Tab, run: LoginRun, stage: 'left' | 'relayed') => t.dispatch({ data: { v: 1, t: 'hana:auth-progress', stage }, origin: ENV.authOrigin, source: run.popup });
const waits = (w: FakeWindow): string[] => w.posted.filter((p) => p.message.t === 'hana:approve-wait').map((p) => p.message.state as string);
const closes = (w: FakeWindow) => w.posted.filter((p) => p.message.t === 'hana:approve-close');
const requests = (w: FakeWindow) => w.posted.filter((p) => p.message.t === 'hana:approve-request' || p.message.t === 'hana:consent-request');
const ackEvents = (t: Tab) => t.events.filter((e) => e.event === 'approvalWaiting');
async function until(done: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!done()) {
    if (Date.now() > end) throw new Error('timed out');
    await sleepReal(5);
  }
}
const sayWaiting = (t: Tab, w: unknown) => t.dispatch({ data: { v: 1, t: 'hana:approve-waiting' }, origin: ENV.authOrigin, source: w });

/** A sign-in whose window has left and whose wallet is loading (POST /v1/login held). */
/** The same for a page whose SDK is quiet (piece 3: 0.7.0 or later): the wallet loads with no card at all. */
async function loadingQuiet() {
  const b = browser();
  const hold = holdLogin(b);
  const t = await tab(b, '0.7.0');
  const { run, pending } = await start(t);
  await hold.seen;
  expect((await notice(t, run, 2)).t).toBe('leave');
  signal(t, run, 'left');
  await sleepReal(20);
  expect(t.launcher.label).toBeNull();
  return { b, t, run, pending, hold };
}

async function loading(sdk = '0.6.0') {
  const b = browser();
  const hold = holdLogin(b);
  const t = await tab(b, sdk);
  const { run, pending } = await start(t);
  await hold.seen;
  expect((await notice(t, run, 2)).t).toBe('leave');
  signal(t, run, 'left');
  await waitLauncher(t, CARD_TEXT.loading);
  return { b, t, run, pending, hold };
}

describe('an approval window opened while the wallet loads waits for the sign-in (quiet sign-in piece 2, D1009)', { retry: 0 }, () => {
  it('is adopted and told to wait: one hana:approve-wait {state: loading} to the auth origin, nothing of a request, no launcher button', async () => {
    const { t, pending, hold } = await loading();
    const w = partnerApproval(t);
    expect(waits(w)).toEqual(['loading']);
    expect(w.posted).toHaveLength(1);
    expect(w.posted[0]!.targetOrigin).toBe(ENV.authOrigin);
    expect(Object.keys(w.posted[0]!.message).sort()).toEqual(['state', 't', 'v']);
    expect(closes(w)).toHaveLength(0);
    expect(w.closed).toBe(false);
    // The card is as it was: the window says the words.
    expect(t.launcher.label).toBe(CARD_TEXT.loading);
    hold.release();
    await pending;
  });

  it('the window’s hana:approve-waiting is relayed to the SDK as approvalWaiting, once per word, only from that window', async () => {
    const { t, pending, hold } = await loading();
    const w = partnerApproval(t);
    expect(ackEvents(t)).toHaveLength(0);
    // Another window (not the adopted one), and the right window from the wrong origin: nothing.
    sayWaiting(t, new FakeWindow('', '', '', t.parent));
    t.dispatch({ data: { v: 1, t: 'hana:approve-waiting' }, origin: 'https://evil.example', source: w });
    expect(ackEvents(t)).toHaveLength(0);
    await sleepReal(20);
    expect(ackEvents(t)).toHaveLength(0);
    sayWaiting(t, w);
    await until(() => ackEvents(t).length > 0);
    expect(ackEvents(t)).toEqual([{ event: 'approvalWaiting', data: null }]);
    hold.release();
    await pending;
    // After the wait is over the word means nothing.
    sayWaiting(t, w);
    await sleepReal(20);
    expect(ackEvents(t)).toHaveLength(1);
  });

  it('an SDK older than the wait is not sent approvalWaiting (the window still waits)', async () => {
    const { t, pending, hold } = await loading('0.5.0');
    const w = partnerApproval(t);
    expect(waits(w)).toEqual(['loading']);
    sayWaiting(t, w);
    await sleepReal(20);
    expect(ackEvents(t)).toHaveLength(0);
    hold.release();
    await pending;
  });

  it('the sign-in succeeds: the window is told {state: done}, stays open, and takes the request the SDK then sends; Approve signs', async () => {
    const { t, pending, hold } = await loading();
    const w = partnerApproval(t);
    hold.release();
    const reply = await pending;
    expect(reply.error).toBeUndefined();
    expect(waits(w)).toEqual(['loading', 'done']);
    expect(requests(w)).toHaveLength(0);
    expect(w.closed).toBe(false);
    const sign = t.request('stellar_signMessage', { message: 'after the wait' }, { popupOpened: true });
    const m = await w.next('hana:approve-request');
    expect(m).toMatchObject({ kind: 'stellar_message', position: 1, queued: 1 });
    // No button of the card's for it: the window has it.
    expect(t.launcher.history).not.toContain('Review in Journear Passport');
    answer(t, w, m, true);
    expect((await sign).error).toBeUndefined();
  });

  it('nothing is signed without Approve: the request shown after the wait, rejected, is 4001', async () => {
    const { t, pending, hold } = await loading();
    const w = partnerApproval(t);
    hold.release();
    await pending;
    const sign = t.request('stellar_signMessage', { message: 'no' }, { popupOpened: true });
    answer(t, w, await w.next('hana:approve-request'), false);
    expect((await sign).error?.code).toBe(4001);
  });

  it('a signing request sent while the wallet loads is refused 4100 as before, and nothing reaches the waiting window', async () => {
    const { t, pending, hold } = await loading();
    const w = partnerApproval(t);
    const sign = await t.request('stellar_signMessage', { message: 'too early' }, { popupOpened: true });
    expect(sign.error?.code).toBe(4100);
    expect(requests(w)).toHaveLength(0);
    expect(closes(w)).toHaveLength(0);
    expect(waits(w)).toEqual(['loading']);
    hold.release();
    await pending;
    expect(waits(w)).toEqual(['loading', 'done']);
  });

  it('the slow threshold: the window is told {state: slow}; a window that arrives after it is told slow at once', async () => {
    const { t, pending, hold } = await loading();
    const w = partnerApproval(t);
    t.browser.timers.advance(CARD_SLOW_MS);
    await waitLauncher(t, CARD_TEXT.slow);
    expect(waits(w)).toEqual(['loading', 'slow']);
    // The first window goes (the person closed it); a later click opens another.
    t.dispatch({ data: { v: 1, t: 'hana:approve-bye' }, origin: ENV.authOrigin, source: w });
    const w2 = partnerApproval(t);
    expect(waits(w2)).toEqual(['slow']);
    hold.release();
    await pending;
    expect(waits(w2)).toEqual(['slow', 'done']);
    expect(waits(w)).toEqual(['loading', 'slow']);
  });

  it('the sign-in fails (decision 2): the window is told to close and closed, the card says “Sign-in didn’t finish”', async () => {
    const { t, pending, hold } = await loading();
    const w = partnerApproval(t);
    hold.release(apiError(500, 'internal'));
    expect((await pending).error).toBeDefined();
    expect(closes(w)).toHaveLength(1);
    expect(w.closed).toBe(true);
    expect(waits(w)).toEqual(['loading']);
    expect(requests(w)).toHaveLength(0);
    await waitLauncher(t, CARD_TEXT.failedLabel);
    expect(t.launcher.card).toMatchObject({ state: 'failed', heading: CARD_TEXT.failed });
  });

  describe('with the quiet card (piece 3: an SDK 0.7.0 or later), pieces 2 and 3 together', () => {
    it('a waiting window says the words and the card stays hidden; at the slow threshold both say it; the wallet arriving ends both', async () => {
      const { t, pending, hold } = await loadingQuiet();
      const w = partnerApproval(t);
      expect(waits(w)).toEqual(['loading']);
      // The window alone speaks: a waiting window is no nudge to the card.
      await sleepReal(20);
      expect(t.launcher.label).toBeNull();
      t.browser.timers.advance(CARD_SLOW_MS);
      await waitLauncher(t, CARD_TEXT.slow);
      expect(waits(w)).toEqual(['loading', 'slow']);
      hold.release();
      expect((await pending).error).toBeUndefined();
      expect(waits(w)).toEqual(['loading', 'slow', 'done']);
      await waitLauncher(t, null);
    });

    it('a call waiting with no window nudges the card: "Almost ready…" is the first thing the quiet card shows; a window opened after it still waits', async () => {
      const { t, pending, hold } = await loadingQuiet();
      expect((await t.request('hana_signinNudge')).result).toEqual({ loading: true });
      await waitLauncher(t, CARD_TEXT.almostReady);
      const w = partnerApproval(t);
      expect(waits(w)).toEqual(['loading']);
      expect(t.launcher.label).toBe(CARD_TEXT.almostReady);
      hold.release();
      expect((await pending).error).toBeUndefined();
      expect(waits(w)).toEqual(['loading', 'done']);
      await waitLauncher(t, null);
    });

    it('the sign-in fails: the window closes and the quiet card comes up with "Sign-in didn’t finish." and its button', async () => {
      const { t, pending, hold } = await loadingQuiet();
      const w = partnerApproval(t);
      hold.release(apiError(500, 'internal'));
      expect((await pending).error).toBeDefined();
      expect(w.closed).toBe(true);
      expect(waits(w)).toEqual(['loading']);
      await waitLauncher(t, CARD_TEXT.failedLabel);
      expect(t.launcher.card).toMatchObject({ state: 'failed', heading: CARD_TEXT.failed });
    });
  });

  it('cancelled (hana_cancelLogin): the window closes', async () => {
    const { t, pending, hold } = await loading();
    const w = partnerApproval(t);
    await t.request('hana_cancelLogin');
    // At the cancel itself, while the sign-in's last request is still out.
    expect(w.closed).toBe(true);
    expect(closes(w).length).toBeGreaterThan(0);
    hold.release();
    expect((await pending).error?.code).toBe('login_cancelled');
  });

  it('a sign-out: the window closes', async () => {
    const { t, pending, hold } = await loading();
    const w = partnerApproval(t);
    const out = t.request('hana_logout');
    await until(() => w.closed);
    hold.release();
    await out;
    expect((await pending).error?.code).toBe('login_cancelled');
  });

  it('replaced by a newer sign-in: the window that waited for the old one closes; the new sign-in’s end tells it nothing', async () => {
    const { t, pending, hold } = await loading();
    const w = partnerApproval(t);
    const second = t.request('hana_login', { method: 'google' });
    second.catch(() => undefined);
    await until(() => w.closed);
    expect(closes(w).length).toBeGreaterThan(0);
    hold.release();
    expect((await pending).error?.code).toBe('login_cancelled');
    const told = w.posted.length;
    await t.request('hana_cancelLogin');
    await second;
    expect(w.posted).toHaveLength(told);
  });

  it('one window at a time: a second partner-opened window during the wait is told to close; the first keeps waiting', async () => {
    const { t, pending, hold } = await loading();
    const w = partnerApproval(t);
    const w2 = partnerApproval(t);
    expect(closes(w2)).toHaveLength(1);
    expect(waits(w2)).toEqual([]);
    // Long after the reuse window of an idle popup: the waiting one is still the one in use.
    t.browser.timers.advance(16_000);
    const w3 = partnerApproval(t);
    expect(closes(w3)).toHaveLength(1);
    expect(w.closed).toBe(false);
    hold.release();
    await pending;
    expect(waits(w)).toContain('done');
  });

  it('a waiting window that reloads (says hello again) is told again', async () => {
    const { t, pending, hold } = await loading();
    const w = partnerApproval(t);
    t.dispatch({ data: { v: 1, t: 'hana:approve-hello' }, origin: ENV.authOrigin, source: w });
    expect(waits(w)).toEqual(['loading', 'loading']);
    hold.release();
    await pending;
  });

  it('a window whose opener is not the partner page is never adopted, loading or not', async () => {
    const { t, pending, hold } = await loading();
    const foreign = new FakeWindow('', '', '', {});
    t.dispatch({ data: { v: 1, t: 'hana:approve-hello' }, origin: ENV.authOrigin, source: foreign });
    expect(foreign.posted).toHaveLength(0);
    hold.release();
    await pending;
  });

  it('the waiting window closed by the person: forgotten; the sign-in goes on and a later request uses the card’s button', async () => {
    const { t, pending, hold } = await loading();
    const w = partnerApproval(t);
    w.closed = true;
    t.browser.timers.advance(600);
    hold.release();
    expect((await pending).error).toBeUndefined();
    expect(waits(w)).toEqual(['loading']);
    const sign = t.request('stellar_signMessage', { message: 'later' });
    await waitLauncher(t, 'Review in Journear Passport');
    await t.request('hana_logout');
    await sign;
  });
});

describe('not loading: the hello is handled as before', { retry: 0 }, () => {
  it('no sign-in running (signed out, or another tab is the one loading): adopted as before, no wait message, no approvalWaiting', async () => {
    const b = browser();
    const hold = holdLogin(b);
    const loadingTab = await tab(b);
    const { run, pending } = await start(loadingTab);
    await hold.seen;
    await notice(loadingTab, run, 2);
    // The second tab of the same browser has no sign-in of its own.
    const other = await tab(b);
    const w = partnerApproval(other);
    expect(w.posted).toHaveLength(0);
    sayWaiting(other, w);
    await sleepReal(20);
    expect(ackEvents(other)).toHaveLength(0);
    expect((await other.request('stellar_signMessage', { message: 'x' })).error?.code).toBe(4100);
    hold.release();
    await pending;
  });

  it('the sign-in window is still in use (before the chain step): no wait message', async () => {
    const b = browser();
    const t = await tab(b);
    const pending = t.request('hana_login', { method: 'google' });
    pending.catch(() => undefined);
    await popupHello(t);
    const w = partnerApproval(t);
    expect(waits(w)).toEqual([]);
    await t.request('hana_cancelLogin');
    await pending;
  });

  it('a sign-in started over a live session (a page speaking the port itself): no window waits for it; the live session’s request is drawn with that session’s own account, as before', async () => {
    const b = browser();
    const t = await tab(b);
    const first = await start(t);
    const a = ((await first.pending).result as { addresses: { stellar: string } }).addresses;
    // The SDK's login() resolves at once when signed in; a hana_login on the port starts a second sign-in all the same.
    const hold = holdLogin(b);
    const second = await start(t);
    await hold.seen;
    expect(t.events.filter((e) => e.event === 'loginProgress' && (e.data as { stage: string }).stage === 'chain').length).toBeGreaterThan(1);
    const w = partnerApproval(t);
    expect(waits(w)).toEqual([]);
    sayWaiting(t, w);
    await sleepReal(20);
    expect(ackEvents(t)).toHaveLength(0);
    // The session that is live signs, and its window says whose account it is.
    const sign = t.request('stellar_signMessage', { message: 'still the first wallet' }, { popupOpened: true });
    const m = await w.next('hana:approve-request');
    expect(m.address).toBe(a.stellar);
    answer(t, w, m, false);
    expect((await sign).error?.code).toBe(4001);
    expect(waits(w)).toEqual([]);
    hold.release();
    await second.pending;
    expect(waits(w)).toEqual([]);
  });

  it('signed in: a partner-opened window with a flagged request gets the request and no wait message', async () => {
    const b = browser();
    const t = await tab(b);
    const { pending } = await start(t);
    expect((await pending).error).toBeUndefined();
    const sign = t.request('stellar_signMessage', { message: 'now' }, { popupOpened: true });
    const w = partnerApproval(t);
    const m = await w.next('hana:approve-request');
    expect(waits(w)).toEqual([]);
    answer(t, w, m, true);
    expect((await sign).error).toBeUndefined();
    await sleepReal(0);
  });
});
