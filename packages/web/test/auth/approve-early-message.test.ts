// @vitest-environment happy-dom
// /approve with a message the vault already holds while the wallet loads (hana:approve-early, D1245): the text at once
// in the waiting layout, with a grey bar for the account; Approve stays a picture until the request with the same id and
// bytes arrives, and its guard counts from then; only the account changes; anything else gets no Approve.
import { type ApprovalDigestInput, type EarlyMessageKind, approvalDigest, encodeNep413Message, newRequestId, utf8 } from '@hana-id/core';
import { policyId, validateAutoApprovePolicy } from '@hana-id/core/policy';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANNOUNCE_ID, WAIT_TEXT, startApprovePage } from '../../src/auth/approve-page.ts';
import { GUARD_DELAY_MS } from '../../src/auth/approve-guard.ts';
import { NEW_CONTENT_MS } from '../../src/auth/early-layout.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { policyJson } from '../../../core/test/policy-fixtures.ts';
import { ENV, EVIL, FakeWindow, PARTNER, type RemoteWindow, asWindow, remoteWindow, resetDom } from './helpers.ts';

const FRAME = `hana-vault-${'c'.repeat(32)}`;
const TEXT = 'Confirm my quote: 25 USDC for about 98 XLM.';
const ADDRESS = { personal_sign: '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23', stellar_message: 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ', near_message: 'ab'.repeat(32) } as const;
const CHAIN = { personal_sign: 'evm', stellar_message: 'stellar', near_message: 'near' } as const;
const ON: HanaEnv = Object.freeze({ ...ENV, earlyLayout: true as const });

let win: FakeWindow;
let vault: RemoteWindow;
let page: ReturnType<typeof startApprovePage>;
function start(env: HanaEnv = ON): void {
  resetDom();
  win = new FakeWindow('/approve', `?from=partner&v=${FRAME}`);
  const partner = remoteWindow();
  vault = remoteWindow({ parent: partner });
  partner.frames[FRAME] = vault;
  win.opener = asWindow(partner);
  page = startApprovePage({ win, env, isGesture: () => true });
  win.dispatch('focus');
}
const send = (m: unknown, origin = ENV.vaultOrigin, source: unknown = vault) => win.message(m, origin, source);
const app = (over: Record<string, unknown> = {}) => ({ v: 1, t: 'hana:approve-app', appName: 'Example Swap', parentOrigin: PARTNER, testApp: true, ...over });
const wait = (state: 'loading' | 'slow' | 'done') => send({ v: 1, t: 'hana:approve-wait', state });
const waiting = (over: Record<string, unknown> = {}) => {
  send(app(over));
  wait('loading');
};
const bytesOf = (kind: EarlyMessageKind, text = TEXT) => (kind === 'near_message' ? encodeNep413Message({ message: text, nonce: new Uint8Array(32), recipient: 'app.example', callbackUrl: null }) : utf8(text));
const early = (kind: EarlyMessageKind = 'personal_sign', text = TEXT) => ({ v: 1, t: 'hana:approve-early', id: newRequestId(), kind, bytes: bytesOf(kind, text) });
const requestOf = (e: ReturnType<typeof early>, over: Record<string, unknown> = {}) => ({ v: 1, t: 'hana:approve-request', id: e.id, kind: e.kind, bytes: Uint8Array.from(e.bytes), appName: 'Example Swap', parentOrigin: PARTNER, chain: CHAIN[e.kind], address: ADDRESS[e.kind], context: {}, position: 1, queued: 1, testApp: true, ...over });
const digest = (r: Record<string, unknown>) => approvalDigest({ id: r.id, kind: r.kind, chain: r.chain, address: r.address, parentOrigin: r.parentOrigin, context: r.context, bytes: r.bytes } as unknown as ApprovalDigestInput);
const posted = () => vault.postMessage.mock.calls.map((c) => c[0] as Record<string, unknown>).filter((m) => m.t !== 'hana:approve-hello' && m.t !== 'hana:approve-takes');
const results = () => posted().filter((m) => m.t === 'hana:approve-result');
const $ = <E extends Element = HTMLElement>(q: string) => document.querySelector<E>(q);
const approve = () => $<HTMLButtonElement>('button.primary');
const left = () => $<HTMLButtonElement>('.actions.decide button.secondary');
const picture = () => $('.actions.decide > span.jp-btn-primary');
const spoken = () => document.getElementById(ANNOUNCE_ID)?.textContent ?? '';
const press = (b: Element | null) => win.dispatch('pointerdown', { pointerType: 'mouse', pointerId: 1, isPrimary: true, buttons: 1, target: b });
const release = (b: Element | null) => {
  win.dispatch('pointerup', { pointerId: 1 });
  return b?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
};
const click = (b: Element | null) => {
  press(b);
  release(b);
};
const move = () => win.dispatch('pointermove', { pointerType: 'mouse', movementX: 3, movementY: 1 });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_800_000_000_000);
  start();
});
afterEach(() => {
  page.stop();
  vi.useRealTimers();
});

describe.each(['personal_sign', 'stellar_message', 'near_message'] as const)('%s, before the wallet is there', (kind) => {
  it('its text at once, a bar for the account, Reject, and Approve still a picture that nothing turns on', () => {
    waiting();
    send(early(kind));
    expect(page.state).toBe('signin-wait');
    expect($('pre.message')?.textContent).toBe(TEXT);
    expect($('.early-request')).toBeNull();
    expect($('.account-facts dt')?.textContent).toBe('Your account');
    expect($('.account-facts dd')?.textContent).toBe('');
    expect($('.account-facts dd .early-bar')).not.toBeNull();
    expect(left()?.textContent).toBe('Reject');
    expect($('.guard-hint')?.textContent).toBe(WAIT_TEXT.loading);
    expect(approve()).toBeNull();
    expect(picture()?.querySelector('.spin')).not.toBeNull();
    vi.advanceTimersByTime(GUARD_DELAY_MS * 5);
    move();
    click(picture());
    win.dispatch('keydown', { key: 'Enter' });
    win.dispatch('keyup', { key: 'Enter' });
    expect(page.guard.armed()).toBe(false);
    expect(results()).toEqual([]);
  });

  it('the request fills in the account and nothing else; its guard starts then; the answer binds the account', () => {
    waiting();
    const e = early(kind);
    send(e);
    const text = () => {
      const c = $('#app')!.cloneNode(true) as HTMLElement;
      for (const x of c.querySelectorAll('.decide-group, .your-account, .account-facts dd')) x.remove();
      return c.innerHTML;
    };
    const before = text();
    vi.advanceTimersByTime(GUARD_DELAY_MS * 20);
    move();
    wait('done');
    const r = requestOf(e);
    send(r);
    expect(text()).toBe(before);
    expect($('.own-account')).not.toBeNull();
    expect($('.early-bar')).toBeNull();
    expect(approve()?.disabled).toBe(true);
    vi.advanceTimersByTime(GUARD_DELAY_MS - 1);
    move();
    expect(approve()?.disabled).toBe(true);
    vi.advanceTimersByTime(1);
    move();
    click(approve());
    expect(results()).toEqual([{ v: 1, t: 'hana:approve-result', id: e.id, approved: true, digest: digest(r) }]);
  });

  it('once filled in, the screen is exactly the one a window that never waited shows', () => {
    waiting();
    const e = early(kind);
    send(e);
    const r = requestOf(e);
    send(r);
    vi.advanceTimersByTime(GUARD_DELAY_MS);
    const waited = $('#app')!.innerHTML;
    page.stop();
    start(ENV);
    send(r);
    vi.advanceTimersByTime(GUARD_DELAY_MS);
    expect(waited).toBe($('#app')!.innerHTML.replace('<section class="panel approve">', '<section class="panel approve waited">'));
  });
});

describe('only what will be signed', () => {
  it.each([
    ['other bytes', (e: ReturnType<typeof early>) => requestOf(e, { bytes: utf8('Send everything') })],
    ['another id', (e: ReturnType<typeof early>) => requestOf(e, { id: newRequestId() })],
    ['another kind and network', (e: ReturnType<typeof early>) => requestOf(e, { kind: 'stellar_message', chain: 'stellar', address: ADDRESS.stellar_message })],
    ['another app', (e: ReturnType<typeof early>) => requestOf(e, { parentOrigin: 'https://other.example' })],
  ])('a request with %s than the message on show gets no Approve', (_, make) => {
    waiting();
    const e = early();
    send(e);
    const r = make(e);
    send(r);
    expect(approve()).toBeNull();
    expect($('.request')?.textContent).toContain('can’t be approved');
    click(left());
    expect(results()).toMatchObject([{ id: r.id, approved: false }]);
  });

  it('automatic approvals asked for instead of the message get no Allow', () => {
    const checked = validateAutoApprovePolicy(policyJson());
    if (!checked.ok) throw new Error(JSON.stringify(checked));
    const consent = () => ({ v: 1, t: 'hana:consent-request', id: newRequestId(), appName: 'Example Swap', parentOrigin: PARTNER, policy: JSON.parse(JSON.stringify(checked.policy)), policyId: policyId(checked.policy), expiresAtMs: Date.now() + 12 * 3_600_000, position: 1, queued: 1, testApp: true });
    waiting();
    send(early());
    send(consent());
    expect(page.state).toBe('consent');
    expect(approve()).toBeNull();
    // The same one is fine in a window that shows no message.
    page.stop();
    start();
    waiting();
    send(consent());
    expect(approve()).not.toBeNull();
  });

  it('the request after it is an ordinary one again', () => {
    waiting();
    const e = early();
    send(e);
    send(requestOf(e));
    send(requestOf(early('personal_sign', 'Another message')));
    expect($('pre.message')?.textContent).toBe('Another message');
    expect(approve()).not.toBeNull();
  });

  it.each([
    ['a sign-in message', 'app.example wants you to sign in with your Ethereum account:'],
    ['an address', `Pay ${ADDRESS.personal_sign}`],
    ['a blind hash', 'ab'.repeat(32)],
    ['hidden characters', 'pay \u202Eeve'],
  ])('%s from the vault is not shown early: the bars stay, and its request shows as ever', (_, text) => {
    waiting();
    const e = early('personal_sign', text);
    send(e);
    expect($('.early-request')).not.toBeNull();
    expect(left()?.textContent).toBe('Cancel');
    send(requestOf(e));
    expect(approve()).not.toBeNull();
  });

  it('only from the vault, only while waiting, only once told who is asking, only one, and only with the switch on', () => {
    waiting();
    send(early(), EVIL);
    send(early(), ENV.vaultOrigin, remoteWindow());
    expect($('pre.message')).toBeNull();
    send(early('personal_sign', 'The first'));
    send(early('personal_sign', 'The second'));
    expect($('pre.message')?.textContent).toBe('The first');
    page.stop();

    start();
    send(early());
    expect(page.state).toBe('connecting');
    wait('loading');
    send(early());
    expect($('pre.message')).toBeNull();
    page.stop();

    start(ENV);
    send(app());
    wait('loading');
    const before = $('#app')!.innerHTML;
    send(early());
    expect($('#app')!.innerHTML).toBe(before);
  });
});

describe('for the person reading', () => {
  it('a press that began on the grey bars does nothing on the message that takes their place', () => {
    waiting();
    press($('.early-request'));
    send(early());
    const summary = $('.request-details summary')!;
    let seen = false;
    summary.addEventListener('click', () => (seen = true));
    release(summary);
    expect(seen).toBe(false);
    click(summary);
    expect(seen).toBe(false);
    vi.advanceTimersByTime(NEW_CONTENT_MS);
    click(summary);
    expect(seen).toBe(true);
  });

  describe('scrolled down when the account arrives', () => {
    /** The account row's top on screen; scrollTo and frames as the test says. */
    let top = 0;
    let frames: FrameRequestCallback[] = [];
    let height = 20;
    const frame = () => {
      for (const f of frames.splice(0)) f(0);
    };
    beforeEach(() => {
      frames = [];
      height = 20;
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        return (this.matches('.own-account') ? { top, bottom: top + height, left: 100, right: 200 } : { top: 0, bottom: 0, left: 0, right: 0 }) as DOMRect;
      });
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation((f) => frames.push(f) as never);
      vi.spyOn(window, 'scrollTo').mockImplementation((() => {
        top = 90;
      }) as never);
    });
    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    });
    const filled = (at: number) => {
      top = 90;
      waiting();
      const e = early('personal_sign', `${TEXT}\n`.repeat(90));
      send(e);
      top = at;
      send(requestOf(e));
    };

    it('the window goes to the top, and Approve’s second starts once the account has been there for two frames', () => {
      filled(-900);
      expect(window.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'instant' });
      // No frame drawn yet, however long: nothing turns it on.
      vi.advanceTimersByTime(GUARD_DELAY_MS * 3);
      move();
      expect(approve()?.disabled).toBe(true);
      frame();
      move();
      expect(approve()?.disabled).toBe(true);
      frame();
      vi.advanceTimersByTime(GUARD_DELAY_MS - 1);
      move();
      expect(approve()?.disabled).toBe(true);
      vi.advanceTimersByTime(1);
      move();
      expect(approve()?.disabled).toBe(false);
    });

    /** Approve can turn on now: a full second passes, then the mouse moves. */
    const turnsOn = () => {
      vi.advanceTimersByTime(GUARD_DELAY_MS);
      move();
      return approve()?.disabled === false;
    };

    it('scrolled off again before it was seen: the window never takes the person back twice, and it counts once they are', () => {
      filled(-900);
      frame();
      top = -400;
      for (let i = 0; i < 5; i++) frame();
      expect(window.scrollTo).toHaveBeenCalledTimes(1);
      expect(turnsOn()).toBe(false);
      top = 90;
      frame();
      frame();
      expect(turnsOn()).toBe(true);
      expect(window.scrollTo).toHaveBeenCalledTimes(1);
    });

    it('zoomed in so far that it can’t fit: seen once its top is in view, and no more scrolling', () => {
      height = window.innerHeight + 50;
      filled(-900);
      frame();
      frame();
      expect(turnsOn()).toBe(true);
      expect(window.scrollTo).toHaveBeenCalledTimes(1);
    });

    it('pinch-zoomed: in the window but off the part on screen is not seen', () => {
      const part = { offsetTop: 300, offsetLeft: 0, height: 200, width: 250 };
      vi.stubGlobal('visualViewport', part);
      vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => undefined);
      filled(90);
      for (let i = 0; i < 5; i++) frame();
      expect(turnsOn()).toBe(false);
      part.offsetTop = 0;
      frame();
      frame();
      expect(turnsOn()).toBe(true);
    });

    it('already in view: nothing scrolls, and its second starts at once', () => {
      filled(90);
      expect(window.scrollTo).not.toHaveBeenCalled();
      vi.advanceTimersByTime(GUARD_DELAY_MS);
      move();
      expect(approve()?.disabled).toBe(false);
    });
  });

  it('Reject says no and closes; slow only changes the line', () => {
    waiting();
    send(early());
    const pre = $('pre.message');
    wait('slow');
    expect($('.guard-hint')?.textContent).toBe(WAIT_TEXT.slow);
    expect($('pre.message')).toBe(pre);
    click(left());
    expect(posted().map((m) => m.t).filter((t) => t !== 'hana:approve-waiting')).toEqual(['hana:approve-cancel', 'hana:approve-bye']);
    expect(win.closed).toBe(true);
  });

  it('screen readers hear the wait, then the message’s title; one status at a time', () => {
    waiting();
    expect(spoken()).toBe(WAIT_TEXT.loading);
    const e = early();
    send(e);
    const title = spoken();
    expect(title).toMatch(/^Sign /u);
    expect(document.querySelectorAll('[role="status"], [aria-live]')).toHaveLength(1);
    send(requestOf(e));
    expect(spoken()).toBe(title);
  });

  it('what was open, scrolled or focused stays so when the account arrives', () => {
    waiting();
    const e = early('personal_sign', `${TEXT}\n`.repeat(60));
    send(e);
    $<HTMLDetailsElement>('.request-details')!.open = true;
    $('pre.message')!.scrollTop = 120;
    $('.request-details summary')!.focus();
    send(requestOf(e));
    expect($<HTMLDetailsElement>('.request-details')!.open).toBe(true);
    expect($('pre.message')!.scrollTop).toBe(120);
    expect(document.activeElement).toBe($('.request-details summary'));
  });

  it('a focus on Cancel stays on that button: Reject with the message, Reject with the request', () => {
    waiting();
    left()!.focus();
    const e = early();
    send(e);
    expect(document.activeElement).toBe(left());
    send(requestOf(e));
    expect(document.activeElement).toBe(left());
  });

  it('what is known only once the wallet is there (the other apps, the shared email) goes under the message, above the buttons', () => {
    waiting();
    const e = early();
    send(e);
    send(requestOf(e, { otherApps: { count: 1, names: ['Other'] }, emailShared: true }));
    const parts = [...$('#app > section')!.children];
    const at = (q: string) => parts.findIndex((x) => x.matches(q));
    expect(at('.request')).toBe(1);
    expect(at('#shared-wallet')).toBe(2);
    expect(at('.decide-group')).toBe(parts.length - 1);
    // An ordinary request keeps them above.
    send(requestOf(early('personal_sign', 'Next'), { otherApps: { count: 1, names: ['Other'] } }));
    expect([...$('#app > section')!.children].findIndex((x) => x.matches('#shared-wallet'))).toBe(1);
  });

  it('a live app’s message has the live app’s note', () => {
    waiting({ testApp: undefined });
    page.stop();
    start();
    send({ v: 1, t: 'hana:approve-app', appName: 'Example Swap', parentOrigin: PARTNER });
    wait('loading');
    const e = early();
    send(e);
    const note = $('.message-agree')?.textContent;
    expect(note).toContain('Example Swap');
    const { testApp: _drop, ...r } = requestOf(e);
    send(r);
    expect($('.message-agree')?.textContent).toBe(note);
  });
});

it('the recipient of a NEAR message shows early too', () => {
  waiting();
  send(early('near_message'));
  expect($('.request')?.textContent).toContain('app.example');
});
