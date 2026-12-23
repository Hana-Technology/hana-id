// The approval window's layout while the wallet loads (D1245), the vault's side, with the build's `earlyLayout` on:
// - a waiting window is told who is asking (hana:approve-app), just before the wait, and nothing of a request;
// - Cancel in it, or closing it before it was sent a request, ends the requests already here for it, or refuses the
//   next one that needs the user and comes without a new click, once, until 8 s after the wallet is ready;
// - a new click ends that; an automatically approved request is never touched; a window closing itself is no Cancel.
// Switched off, every message and outcome is as before (the last describe; approval-wait.test.ts runs without it).
import { type ApprovalSubject, identityKey, parseWindowMessage, utf8 } from '@hana-id/core';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { AFTER_CANCEL_MS, APPROVE_LABEL, Approvals } from '../../src/vault/approvals.ts';
import { Launcher } from '../../src/vault/launcher.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { Browser, EMAIL_ENV, ENV, type EmailIssuer, FakeLauncherView, FakeWindow, type Google, PARTNER, SCOPE, SUB, type Tab, TestTimers, answer, apiError, emailIssuer, enableEmail, google, partnerApproval, persisted, popupHello, readyTab, sleepReal, tokenClaims, waitLauncher } from './harness.ts';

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

const ON: HanaEnv = Object.freeze({ ...EMAIL_ENV, earlyLayout: true as const });

/** A page whose wallet is loading: POST /v1/login is held until `ready` (or `fail`). */
async function loading(env: HanaEnv = ON) {
  const b = new Browser();
  enableEmail(b.backend, issuer);
  b.backend.opened.add(Buffer.from(identityKey(SCOPE, 'google', SUB)).toString('hex'));
  let open!: (r: Response | undefined) => void;
  const gate = new Promise<Response | undefined>((r) => (open = r));
  let seen!: () => void;
  const asked = new Promise<void>((r) => (seen = r));
  b.backend.overrides.set('/v1/login', () => {
    seen();
    return gate;
  });
  const t = await readyTab(b, { googleJwk: g.jwk, env, sdk: '0.10.2', options: { popupWatch: { pollMs: 5, graceMs: 20 } } });
  tabs.push(t);
  const pending = t.request('hana_login', { method: 'google' });
  pending.catch(() => undefined);
  const run = await popupHello(t);
  const token = await g.token(tokenClaims(run.params, {}, b.timers.now));
  await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: token, accessToken: 'ya29.test' } as never);
  await asked;
  return {
    t,
    pending,
    ready: async () => {
      open(undefined);
      expect((await pending).error).toBeUndefined();
    },
    fail: async () => {
      open(apiError(500, 'internal'));
      expect((await pending).error).toBeDefined();
    },
  };
}

const kinds = (w: FakeWindow) => w.posted.map((p) => (p.message.t === 'hana:approve-wait' ? `wait:${p.message.state as string}` : (p.message.t as string)));
const say = (t: Tab, w: FakeWindow, m: 'hana:approve-cancel' | 'hana:approve-bye' | 'hana:approve-hello', origin: string = ENV.authOrigin) => t.dispatch({ data: { v: 1, t: m }, origin, source: w });
/** Cancel as the window does it: the word, the bye, then it closes. */
const cancel = async (t: Tab, w: FakeWindow) => {
  say(t, w, 'hana:approve-cancel');
  say(t, w, 'hana:approve-bye');
  w.closed = true;
};
const windowSeen = (t: Tab) => t.events.filter((e) => e.event === 'approvalWindow').map((e) => (e.data as { open: boolean }).open);
/** Closed by its own X, and seen by the vault's poll (it reports the window gone). */
const closeByHand = async (t: Tab, w: FakeWindow) => {
  w.closed = true;
  while (windowSeen(t).at(-1) !== false) await sleepReal(2);
};
const message = (t: Tab, text = 'after', flagged = false) => t.request('stellar_signMessage', { message: text }, flagged ? { popupOpened: true } : undefined);
/** The vault has the request queued to be asked (or answered it, and the test then fails on its answer). */
const asked = async (t: Tab, reply: Promise<unknown>) => {
  let done = false;
  void reply.then(() => (done = true));
  const queue = (t.vault as unknown as { approvals: { pending: number } }).approvals;
  while (!done && queue.pending === 0) await sleepReal(2);
};
const refused = { code: 4001, data: { reason: 'rejected' } };

describe('who is asking, told to a waiting window', { retry: 0 }, () => {
  it('hana:approve-app comes right before the wait, to the auth origin: the app’s name, site and badge, and nothing of a request or an account', async () => {
    const { t, ready } = await loading();
    const w = partnerApproval(t);
    expect(kinds(w)).toEqual(['hana:approve-app', 'wait:loading']);
    const { message: m, targetOrigin } = w.posted[0]!;
    expect(targetOrigin).toBe(ENV.authOrigin);
    expect(m).toMatchObject({ v: 1, appName: expect.any(String) as string, parentOrigin: PARTNER, testApp: true });
    expect(Object.keys(m).filter((k) => !['v', 't', 'appName', 'parentOrigin', 'testApp', 'mainnetDemo', 'logoUrl', 'frame'].includes(k))).toEqual([]);
    // The page takes it: its own validator.
    expect(parseWindowMessage(m, ['hana:approve-app'])).not.toBeNull();
    // It says exactly what the request's own header will.
    await ready();
    const sign = message(t, 'x', true);
    const r = await w.next('hana:approve-request');
    for (const k of ['appName', 'parentOrigin', 'testApp', 'logoUrl', 'frame', 'mainnetDemo']) expect(m[k], k).toEqual(r[k]);
    answer(t, w, r, true);
    expect((await sign).error).toBeUndefined();
  });

  it('a waiting window that reloads is told both again', async () => {
    const { t, ready } = await loading();
    const w = partnerApproval(t);
    say(t, w, 'hana:approve-hello');
    expect(kinds(w)).toEqual(['hana:approve-app', 'wait:loading', 'hana:approve-app', 'wait:loading']);
    await ready();
  });

  it('a window that doesn’t wait (signed in) is never told', async () => {
    const { t, ready } = await loading();
    await ready();
    const sign = message(t, 'now', true);
    const w = partnerApproval(t);
    answer(t, w, await w.next('hana:approve-request'), true);
    expect((await sign).error).toBeUndefined();
    expect(kinds(w)).not.toContain('hana:approve-app');
  });
});

describe('after Cancel, or closing the waiting window', { retry: 0 }, () => {
  for (const [how, end] of [['Cancel', cancel], ['closed by hand', closeByHand]] as const) {
    it(`${how} while loading: the request that follows by itself is refused once (4001, rejected), with no window and no button; the one after is asked`, async () => {
      const { t, ready } = await loading();
      const w = partnerApproval(t);
      await end(t, w);
      await ready();
      const told = w.posted.length;
      expect((await message(t)).error).toMatchObject(refused);
      expect(t.launcher.history).not.toContain(APPROVE_LABEL);
      expect(w.posted).toHaveLength(told);
      const next = message(t, 'the next one');
      await waitLauncher(t, APPROVE_LABEL);
      await t.request('hana_logout');
      await next;
    });

    it(`${how} once the wallet is ready, before the request: the same`, async () => {
      const { t, ready } = await loading();
      const w = partnerApproval(t);
      await ready();
      await end(t, w);
      expect((await message(t)).error).toMatchObject(refused);
      expect(t.launcher.history).not.toContain(APPROVE_LABEL);
    });
  }

  for (const when of ['just before', 'just after'] as const) {
    it(`closed ${when} the wallet is ready, before the vault’s poll saw it: the same`, async () => {
      const { t, ready } = await loading();
      const w = partnerApproval(t);
      if (when === 'just before') w.closed = true;
      await ready();
      w.closed = true;
      expect((await message(t)).error).toMatchObject(refused);
    });
  }

  it('ends AFTER_CANCEL_MS after the wallet is ready, however long before that Cancel was pressed', async () => {
    const { t, ready } = await loading();
    await cancel(t, partnerApproval(t));
    t.browser.timers.advance(60_000);
    await ready();
    t.browser.timers.advance(AFTER_CANCEL_MS);
    const sign = message(t);
    await waitLauncher(t, APPROVE_LABEL);
    await t.request('hana_logout');
    await sign;
  });

  it('and holds until then', async () => {
    const { t, ready } = await loading();
    await cancel(t, partnerApproval(t));
    await ready();
    t.browser.timers.advance(AFTER_CANCEL_MS - 1);
    expect((await message(t)).error).toMatchObject(refused);
  });

  it('a new click (a flagged request and its window) is asked, not refused; nor is the next', async () => {
    const { t, ready } = await loading();
    await cancel(t, partnerApproval(t));
    await ready();
    const sign = message(t, 'pressed again', true);
    const w2 = partnerApproval(t);
    answer(t, w2, await w2.next('hana:approve-request'), true);
    expect((await sign).error).toBeUndefined();
  });

  it('a new click right after closing by hand, before the poll saw the first window gone: asked too', async () => {
    const { t, ready } = await loading();
    const w = partnerApproval(t);
    await ready();
    w.closed = true;
    const sign = message(t, 'pressed again', true);
    const w2 = partnerApproval(t);
    answer(t, w2, await w2.next('hana:approve-request'), true);
    expect((await sign).error).toBeUndefined();
  });

  it('a new click while still loading opens a window that waits, and the request that follows shows in it', async () => {
    const { t, ready } = await loading();
    await cancel(t, partnerApproval(t));
    const w2 = partnerApproval(t);
    expect(kinds(w2)).toEqual(['hana:approve-app', 'wait:loading']);
    await ready();
    const sign = message(t, 'in the second window', true);
    answer(t, w2, await w2.next('hana:approve-request'), true);
    expect((await sign).error).toBeUndefined();
  });

  for (const when of ['while still loading', 'once the wallet is ready'] as const) {
    it(`a new click that only opens a window (prepareApproval), ${when}: its hello alone ends the refusal, and the request that follows by itself shows in it`, async () => {
      const { t, ready } = await loading();
      await cancel(t, partnerApproval(t));
      if (when === 'once the wallet is ready') await ready();
      const w2 = partnerApproval(t);
      if (when === 'while still loading') await ready();
      const sign = message(t, 'in the second window');
      answer(t, w2, await w2.next('hana:approve-request'), true);
      expect((await sign).error).toBeUndefined();
    });
  }

  it('a request sent to the window while Cancel was on its way is refused by that Cancel, and so is the next one that comes by itself; the one after is asked', async () => {
    const { t, ready } = await loading();
    const w = partnerApproval(t);
    await ready();
    const sign = message(t, 'crossing', true);
    await w.next('hana:approve-request');
    await cancel(t, w);
    expect((await sign).error).toMatchObject(refused);
    expect((await message(t, 'by itself')).error).toMatchObject(refused);
    expect(t.launcher.history).not.toContain(APPROVE_LABEL);
    const next = message(t, 'later');
    await waitLauncher(t, APPROVE_LABEL);
    await t.request('hana_logout');
    await next;
  });

  it('a flagged request is a new click by itself: asked with no window’s hello yet (the card’s button after the wait for one)', async () => {
    const { t, ready } = await loading();
    await cancel(t, partnerApproval(t));
    await ready();
    const sign = message(t, 'pressed again', true);
    await asked(t, sign);
    const w2 = partnerApproval(t);
    answer(t, w2, await w2.next('hana:approve-request'), true);
    expect((await sign).error).toBeUndefined();
  });

  it('two requests of one load: Cancel ends both', async () => {
    const { t, ready } = await loading();
    const w = partnerApproval(t);
    await ready();
    const one = message(t, 'one', true);
    const two = message(t, 'two');
    await w.next('hana:approve-request');
    await sleepReal(20);
    await cancel(t, w);
    expect((await one).error).toMatchObject(refused);
    expect((await two).error).toMatchObject(refused);
    expect(t.launcher.history).not.toContain(APPROVE_LABEL);
  });

  for (const [how, end] of [['Cancel', cancel], ['closed by hand', closeByHand]] as const) {
    it(`${how} with two requests still in the vault’s own checks: both are refused when they come to be asked`, async () => {
      const { t, ready } = await loading();
      const w = partnerApproval(t);
      await ready();
      await persisted(t);
      // The minute's check that this device is still signed in, held: the requests wait in it.
      let open!: () => void;
      const gate = new Promise<void>((r) => (open = r));
      let reads = 0;
      const hold = async () => {
        reads += 1;
        await gate;
        return undefined;
      };
      t.browser.backend.overrides.set('/v1/vault/share-status', hold);
      t.browser.backend.overrides.set('/v1/app', hold);
      t.browser.timers.advance(61_000);
      const one = message(t, 'one', true);
      const two = message(t, 'two');
      const { arrivals } = (t.vault as unknown as { approvals: { arrivals: Set<unknown> } }).approvals;
      while (reads === 0 || arrivals.size < 2) await sleepReal(2);
      await end(t, w);
      open();
      expect((await one).error).toMatchObject(refused);
      expect((await two).error).toMatchObject(refused);
      expect(t.launcher.history).not.toContain(APPROVE_LABEL);
      while (arrivals.size > 0) await sleepReal(2);
    });
  }

  it('the requests already here at the Cancel are all refused, and only the next new one after them, in any order', async () => {
    const timers = new TestTimers();
    const parent = new FakeWindow('partner');
    const approvals = new Approvals({
      authOrigin: ENV.authOrigin,
      parentWindow: parent,
      appName: 'Partner',
      parentOrigin: PARTNER,
      open: () => null,
      launcher: new Launcher(new FakeLauncherView(), () => undefined, timers),
      timers,
      now: () => timers.now,
      onStop: () => undefined,
      signinWait: () => 'loading',
      earlyLayout: true,
    });
    const subject = (text: string): ApprovalSubject => ({ kind: 'personal_sign', chain: 'evm', address: '0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD', context: {}, bytes: utf8(text) });
    const ask = (text: string, a: ReturnType<Approvals['arrive']>) => approvals.requestApproval(subject(text), undefined, undefined, undefined, undefined, a);
    const from = (w: FakeWindow, m: string) => approvals.handleMessage({ data: { v: 1, t: m }, origin: ENV.authOrigin, source: w, ports: [] });
    const w = new FakeWindow(`${ENV.authOrigin}/approve`, 'p', '', parent);
    from(w, 'hana:approve-hello');
    approvals.signinChanged('done');
    const here = [approvals.arrive(), approvals.arrive(), approvals.arrive()];
    from(w, 'hana:approve-cancel');
    from(w, 'hana:approve-bye');
    expect(await ask('here 1', here[0]!)).toBe('rejected');
    expect(await ask('here 2', here[1]!)).toBe('rejected');
    expect(await ask('the next new one', approvals.arrive())).toBe('rejected');
    // Still one of those the person cancelled, though its checks took longest.
    expect(await ask('here 3', here[2]!)).toBe('rejected');
    const after = ask('the one after', approvals.arrive());
    expect(approvals.pending).toBe(1);
    approvals.cancelAll();
    expect(await after).toBe('cancelled');
    timers.dispose();
  });

  it('after a refused flagged request, the next click’s window is not told to close', async () => {
    const { t, ready } = await loading();
    const w = partnerApproval(t);
    await ready();
    const sign = message(t, 'crossing', true);
    await w.next('hana:approve-request');
    await cancel(t, w);
    await sign;
    // prepareApproval() in a new click: its window says hello before any request.
    const w2 = partnerApproval(t);
    expect(kinds(w2)).toEqual([]);
    expect(w2.closed).toBe(false);
  });

  it('a window that closes itself after its adopt timeout (a bye with no Cancel) refuses nothing', async () => {
    const { t, ready } = await loading();
    const w = partnerApproval(t);
    await ready();
    say(t, w, 'hana:approve-bye');
    const sign = message(t);
    await waitLauncher(t, APPROVE_LABEL);
    await t.request('hana_logout');
    await sign;
  });

  it('a window closed with its request on show is as before: window_closed, and nothing after it is refused', async () => {
    const { t, ready } = await loading();
    const w = partnerApproval(t);
    await ready();
    const sign = message(t, 'on show', true);
    await w.next('hana:approve-request');
    await closeByHand(t, w);
    expect((await sign).error).toMatchObject({ code: 4001, data: { reason: 'window_closed' } });
    const next = message(t, 'the next one');
    await waitLauncher(t, APPROVE_LABEL);
    await t.request('hana_logout');
    await next;
  });

  it('only the window in use can cancel, and only from the auth origin', async () => {
    const { t, ready } = await loading();
    const w = partnerApproval(t);
    say(t, new FakeWindow('', '', '', t.parent), 'hana:approve-cancel');
    say(t, w, 'hana:approve-cancel', 'https://evil.example');
    await ready();
    const sign = message(t, 'still asked', true);
    answer(t, w, await w.next('hana:approve-request'), true);
    expect((await sign).error).toBeUndefined();
  });

  it('the sign-in failing or a sign-out forgets it', async () => {
    const { t, fail } = await loading();
    const w = partnerApproval(t);
    await cancel(t, w);
    await fail();
    t.browser.backend.overrides.delete('/v1/login');
    const again = t.request('hana_login', { method: 'google' });
    const run = await popupHello(t);
    const token = await g.token(tokenClaims(run.params, {}, t.browser.timers.now));
    await t.browser.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: token, accessToken: 'ya29.test' } as never);
    expect((await again).error).toBeUndefined();
    const sign = message(t, 'a new sign-in');
    await waitLauncher(t, APPROVE_LABEL);
    await t.request('hana_logout');
    await sign;
  });
});

describe('switched off: as before', { retry: 0 }, () => {
  it('no hana:approve-app; a waiting window cancelled or closed leaves the next request to the card’s button', async () => {
    for (const end of [cancel, closeByHand]) {
      const { t, ready } = await loading(EMAIL_ENV);
      const w = partnerApproval(t);
      expect(kinds(w)).toEqual(['wait:loading']);
      await end(t, w);
      await ready();
      const sign = message(t);
      await waitLauncher(t, APPROVE_LABEL);
      await t.request('hana_logout');
      await sign;
    }
  });

  it('hana:approve-cancel means nothing: the window keeps its request', async () => {
    const { t, ready } = await loading(EMAIL_ENV);
    const w = partnerApproval(t);
    await ready();
    const sign = message(t, 'x', true);
    const m = await w.next('hana:approve-request');
    say(t, w, 'hana:approve-cancel');
    answer(t, w, m, true);
    expect((await sign).error).toBeUndefined();
  });
});
