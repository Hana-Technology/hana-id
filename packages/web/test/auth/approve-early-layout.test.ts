// @vitest-environment happy-dom
// /approve while the wallet loads, with the build's `earlyLayout` on (D1245; src/auth/early-layout.ts): the window's
// normal layout before its request (who is asking, grey bars, Cancel, a picture of Approve with a spinner), filled in
// when the request arrives; one spoken status; the Approve guard unchanged and counted from the request; presses that
// began before the content, or in its first half second; Reject where Cancel was; and with the switch off, the window
// byte for byte as before.
import { type ApprovalDigestInput, approvalDigest, evmTxSigningPayload, newRequestId, parseEvmTxRequest, utf8 } from '@hana-id/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ADOPT_TIMEOUT_MS, ANNOUNCE_ID, TEST_APP_BADGE, WAIT_TEXT, startApprovePage } from '../../src/auth/approve-page.ts';
import { GUARD_DELAY_MS, KEYBOARD_DWELL_MS } from '../../src/auth/approve-guard.ts';
import { EARLY_TEXT, NEW_CONTENT_MS } from '../../src/auth/early-layout.ts';
import { GUARD_HINT_TEXT } from '../../src/auth/guard-hint.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { ENV, EVIL, FakeWindow, PARTNER, type RemoteWindow, asWindow, remoteWindow, resetDom } from './helpers.ts';

const FRAME = `hana-vault-${'c'.repeat(32)}`;
const FILES = 'https://files.hana.test';
const LOGO = `${FILES}/logos/app_abc/${'0d'.repeat(32)}.png`;
const EVM = '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23';
const TX = { chainId: '0xaa36a7', nonce: '0x1', gas: '0x5208', maxFeePerGas: '0x2', maxPriorityFeePerGas: '0x1', to: EVM, value: '0xde0b6b3a7640000', data: '0x' };
const TEXT = 'Confirm my quote: 25 USDC for about 98 XLM.';
const ON: HanaEnv = Object.freeze({ ...ENV, filesOrigin: FILES, earlyLayout: true as const });
const OFF: HanaEnv = Object.freeze({ ...ENV, filesOrigin: FILES });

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
const app = (over: Record<string, unknown> = {}) => ({ v: 1, t: 'hana:approve-app', appName: 'Example Swap', parentOrigin: PARTNER, testApp: true, logoUrl: LOGO, ...over });
const wait = (state: 'loading' | 'slow' | 'done') => send({ v: 1, t: 'hana:approve-wait', state });
type Req = Record<string, unknown> & { id: string };
const base = (over: Record<string, unknown>): Req => ({ v: 1, t: 'hana:approve-request', id: newRequestId(), appName: 'Example Swap', parentOrigin: PARTNER, address: EVM, chain: 'evm', position: 1, queued: 1, testApp: true, logoUrl: LOGO, ...over });
const message = (over: Record<string, unknown> = {}): Req => base({ kind: 'personal_sign', bytes: utf8(TEXT), context: {}, ...over });
const transaction = (over: Record<string, unknown> = {}): Req => base({ kind: 'evm_tx', bytes: evmTxSigningPayload(parseEvmTxRequest(TX)), context: { chainId: 11155111 }, ...over });
const digest = (r: Req) => approvalDigest({ id: r.id, kind: r.kind, chain: r.chain, address: r.address, parentOrigin: r.parentOrigin, context: r.context, bytes: r.bytes } as unknown as ApprovalDigestInput);

const posted = () => vault.postMessage.mock.calls.map((c) => c[0] as Record<string, unknown>).filter((m) => m.t !== 'hana:approve-hello' && m.t !== 'hana:approve-takes');
const results = () => posted().filter((m) => m.t === 'hana:approve-result');
const $ = <E extends Element = HTMLElement>(q: string) => document.querySelector<E>(q);
const approve = () => $<HTMLButtonElement>('button.primary');
const left = () => $<HTMLButtonElement>('.actions.decide button.secondary');
const picture = () => $('.actions.decide > span.jp-btn-primary');
const spoken = () => document.getElementById(ANNOUNCE_ID)?.textContent ?? '';
const press = (b: Element | null, pointerType = 'mouse', over: Record<string, unknown> = {}) => win.dispatch('pointerdown', { pointerType, pointerId: 1, isPrimary: true, buttons: 1, target: b, ...over });
const lift = (over: Record<string, unknown> = {}) => win.dispatch('pointerup', { pointerId: 1, ...over });
const release = (b: Element | null) => {
  lift();
  return b?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
};
const click = (b: Element | null, pointerType = 'mouse') => {
  press(b, pointerType);
  return release(b);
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

describe('the layout while the wallet loads', () => {
  it('who is asking as a request says it; "Your account" with a bar; Cancel; a spinner in Approve; "Almost ready…"', () => {
    send(app());
    wait('loading');
    expect(page.state).toBe('signin-wait');
    const early = $('header.app')!.outerHTML;
    expect($('header.app .app-name')?.textContent).toBe('From Example Swap');
    expect($('header.app .origin')?.textContent).toBe(PARTNER);
    expect($<HTMLImageElement>('header.app img.app-logo')?.getAttribute('src')).toBe(LOGO);
    expect($('.test-app-badge')?.textContent).toContain(TEST_APP_BADGE.text);
    expect($('.early-request dt')?.textContent).toBe('Your account');
    expect($('.early-request dd')?.textContent).toBe('');
    expect(document.querySelectorAll('.early-bar').length).toBeGreaterThan(4);
    expect(left()?.textContent).toBe('Cancel');
    expect(picture()?.textContent).toBe('Approve');
    expect(picture()?.querySelector('.spin')).not.toBeNull();
    expect($('.guard-hint')?.textContent).toBe(WAIT_TEXT.loading);
    expect(posted()).toEqual([{ v: 1, t: 'hana:approve-waiting' }]);
    // The request's own header is the same one, so its height can't change.
    send(message());
    const strip = (html: string) => html.replace(/<span class="sr-only">[^<]*<\/span>/gu, '');
    expect(strip($('header.app')!.outerHTML)).toBe(strip(early));
  });

  it('no address, amount, fee or network: the only words are who is asking, "Your account", the buttons and the wait', () => {
    send({ v: 1, t: 'hana:approve-app', appName: 'Example Swap', parentOrigin: PARTNER });
    wait('loading');
    for (const el of document.querySelectorAll('.sizer')) el.remove();
    expect($('#app')!.textContent!.replace(/\s+/gu, '')).toBe(`EFromExampleSwap${PARTNER}YouraccountCancelApprove${WAIT_TEXT.loading}`.replace(/\s+/gu, ''));
  });

  it('Approve is a picture: not a button, hidden from screen readers, and mouse, touch and keys do nothing on it', () => {
    send(app());
    wait('loading');
    expect(document.querySelectorAll('button')).toHaveLength(1);
    expect(picture()?.getAttribute('aria-hidden')).toBe('true');
    expect(picture()?.hasAttribute('tabindex')).toBe(false);
    vi.advanceTimersByTime(GUARD_DELAY_MS * 5);
    move();
    for (const type of ['mouse', 'touch', 'pen']) {
      press(picture(), type);
      release(picture());
    }
    win.dispatch('keydown', { key: 'Tab' });
    win.dispatch('keydown', { key: 'Enter' });
    expect(page.guard.armed()).toBe(false);
    expect(results()).toEqual([]);
    expect(win.closed).toBe(false);
  });

  it('slow: only the line changes; every element stays the one it was', () => {
    send(app());
    wait('loading');
    const before = [left(), picture(), $('header.app'), $('.early-request')];
    wait('slow');
    expect($('.guard-hint')?.textContent).toBe(WAIT_TEXT.slow);
    expect([left(), picture(), $('header.app'), $('.early-request')]).toEqual(before);
    expect(left()).toBe(before[0]);
    expect(spoken()).toBe(WAIT_TEXT.slow);
  });

  it('a vault that doesn’t say who is asking: the same layout with a grey header', () => {
    wait('loading');
    expect($('header.app.early-head')?.getAttribute('aria-hidden')).toBe('true');
    expect($('header.app')?.textContent).toBe('');
    expect(left()?.textContent).toBe('Cancel');
    send(message());
    expect($('header.app .app-name')?.textContent).toBe('From Example Swap');
  });

  it('a name that would pass for something else is shown as a request’s header shows it', () => {
    send(app({ appName: EVM }));
    wait('loading');
    expect($('header.app .app-name')?.textContent).toBe('From Unnamed app');
  });

  it('only the authenticated vault can say who is asking or start the wait', () => {
    send(app(), EVIL);
    send(app(), ENV.vaultOrigin, remoteWindow());
    send({ v: 1, t: 'hana:approve-wait', state: 'loading' }, EVIL);
    expect(page.state).toBe('connecting');
    wait('loading');
    expect($('header.app')?.textContent).toBe('');
  });

  it('done: the layout stays while the app gets its request ready; with none in the adopt timeout it closes itself, which is no Cancel', () => {
    send(app());
    wait('loading');
    vi.advanceTimersByTime(60_000);
    wait('done');
    vi.advanceTimersByTime(ADOPT_TIMEOUT_MS - 1);
    expect(left()?.textContent).toBe('Cancel');
    expect(win.closed).toBe(false);
    vi.advanceTimersByTime(1);
    expect(win.closed).toBe(true);
    expect(posted().map((m) => m.t)).toEqual(['hana:approve-waiting', 'hana:approve-bye']);
  });

  it('Cancel: says so to the vault, then bye, and closes; it needs no wait of its own', () => {
    send(app());
    wait('loading');
    click(left());
    expect(posted().map((m) => m.t)).toEqual(['hana:approve-waiting', 'hana:approve-cancel', 'hana:approve-bye']);
    expect(win.closed).toBe(true);
  });

  it('Cancel by a script (no gesture) does nothing', () => {
    page.stop();
    start();
    page.stop();
    page = startApprovePage({ win, env: ON, isGesture: () => false });
    wait('loading');
    click(left());
    expect(win.closed).toBe(false);
  });

  it('the vault’s close still closes it (the sign-in failed, a sign-out, an automatic approval), answering nothing', () => {
    send(app());
    wait('loading');
    send({ v: 1, t: 'hana:approve-close' });
    expect(win.closed).toBe(true);
    expect(posted().map((m) => m.t)).toEqual(['hana:approve-waiting']);
  });
});

describe('the request fills it in', () => {
  const kinds = { message, transaction } as const;
  for (const kind of ['message', 'transaction'] as const) {
    it(`a ${kind}: the guard starts when the request is drawn; the spinner stays its first second; the answer binds what is on screen`, () => {
      send(app());
      wait('loading');
      // Long over the guard's delay on the waiting layout, with a mouse move: worth nothing.
      vi.advanceTimersByTime(GUARD_DELAY_MS * 20);
      move();
      wait('done');
      const r = kinds[kind]();
      send(r);
      expect(page.state).toBe('request');
      expect($('.early-request')).toBeNull();
      expect($('.own-account')).not.toBeNull();
      expect(approve()?.disabled).toBe(true);
      expect(approve()?.textContent).toBe('Approve');
      expect(approve()?.querySelector('.spin')).not.toBeNull();
      expect($('#guard-hint')?.textContent).toBe(GUARD_HINT_TEXT.wait);
      vi.advanceTimersByTime(GUARD_DELAY_MS - 1);
      move();
      expect(approve()?.disabled).toBe(true);
      release(approve());
      expect(results()).toEqual([]);
      expect(approve()?.querySelector('.spin')).not.toBeNull();
      vi.advanceTimersByTime(1);
      expect(approve()?.querySelector('.spin')).toBeNull();
      expect(approve()?.disabled).toBe(true);
      move();
      expect(approve()?.disabled).toBe(false);
      click(approve());
      expect(results()).toEqual([{ v: 1, t: 'hana:approve-result', id: r.id, approved: true, digest: digest(r) }]);
    });

    for (const type of ['mouse', 'touch', 'pen'] as const) {
      it(`a ${kind}: impatient ${type} presses that run on from the picture of Approve never approve it; after a pause it is approved as usual`, () => {
        send(app());
        wait('loading');
        const impatient = (n: number) => {
          for (let i = 0; i < n; i++) {
            vi.advanceTimersByTime(200);
            if (type === 'mouse') move();
            click(approve() ?? picture(), type);
          }
        };
        impatient(5);
        wait('done');
        const r = kinds[kind]();
        send(r);
        impatient(50);
        expect(approve()?.disabled).toBe(true);
        expect(results()).toEqual([]);
        expect($('#guard-hint')?.textContent).toBe(GUARD_HINT_TEXT.wait);
        // The pause: one full second from the last press, not less.
        vi.advanceTimersByTime(GUARD_DELAY_MS - 1);
        move();
        expect(approve()?.disabled).toBe(true);
        vi.advanceTimersByTime(1);
        move();
        expect(approve()?.disabled).toBe(false);
        // Once on, presses no longer turn it off.
        press($('header.app'), type);
        expect(approve()?.disabled).toBe(false);
        click(approve(), type);
        expect(results()).toEqual([{ v: 1, t: 'hana:approve-result', id: r.id, approved: true, digest: digest(r) }]);
      });
    }

    it(`a ${kind}: apart from the button row's place, the screen is the one a window that never waited shows`, () => {
      const r = kinds[kind]();
      send(app());
      wait('loading');
      send(r);
      vi.advanceTimersByTime(GUARD_DELAY_MS);
      const waited = $('#app')!.innerHTML;
      page.stop();
      start(OFF);
      send(r);
      vi.advanceTimersByTime(GUARD_DELAY_MS);
      expect(waited).toBe($('#app')!.innerHTML.replace('<section class="panel approve">', '<section class="panel approve waited">'));
    });
  }

  it('a request in the red form (its own switch): Reject and “Approve anyway” in the same two places, letters and no coin logo; nothing of it before', () => {
    page.stop();
    start(Object.freeze({ ...ON, rejectMainOnRed: true as const }));
    send(app());
    wait('loading');
    expect($('[data-form]')).toBeNull();
    expect($('.tok, .net-plate, img:not(.app-logo)')).toBeNull();
    const noLimit = { ...TX, chainId: '0x2105', to: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', value: '0x0', data: `0x095ea7b3${EVM.slice(2).toLowerCase().padStart(64, '0')}${'f'.repeat(64)}` };
    send(transaction({ bytes: evmTxSigningPayload(parseEvmTxRequest(noLimit)), context: { chainId: 8453 } }));
    expect($('.danger-box')).not.toBeNull();
    expect($('.actions.decide')?.getAttribute('data-form')).toBe('red');
    expect([...$('.actions.decide')!.children].map((b) => b.textContent)).toEqual(['Reject', 'Approve anyway']);
    expect($('.tok > img')).toBeNull();
    expect($('#app > section.waited')?.lastElementChild?.className).toBe('decide-group');
    vi.advanceTimersByTime(GUARD_DELAY_MS);
    move();
    expect(approve()?.disabled).toBe(false);
    expect(approve()?.textContent).toBe('Approve anyway');
  });

  it('one spoken status: the wait once, then the request’s title', () => {
    send(app());
    wait('loading');
    expect(spoken()).toBe(WAIT_TEXT.loading);
    expect($('.guard-hint')?.getAttribute('aria-hidden')).toBe('true');
    expect(document.querySelectorAll('[role="status"], [aria-live]')).toHaveLength(1);
    send(message());
    expect(spoken()).toMatch(/^Sign /u);
    expect(spoken()).not.toContain(WAIT_TEXT.loading);
  });

  it('the buttons are the window’s last block, before and after, and on the next request too', () => {
    const last = () => $('#app > section.waited')?.lastElementChild;
    send(app());
    wait('loading');
    expect(last()?.className).toBe('decide-group');
    send(message({ autoApprove: { label: 'Swaps', active: true } }));
    expect(last()?.className).toBe('decide-group');
    expect($('.auto-approve')).not.toBeNull();
    send(transaction());
    expect(last()?.className).toBe('decide-group');
    // Only the request that filled the layout in has the spinner.
    expect(approve()?.querySelector('.spin')).toBeNull();
  });

  it('a request it can’t read keeps the line’s space under Reject, and has no Approve and no spinner', () => {
    send(app());
    wait('loading');
    const kept = [...document.querySelectorAll('.guard-hint-box .sizer')].map((e) => e.textContent);
    send(transaction({ bytes: new Uint8Array([1, 2, 3]) }));
    expect(approve()).toBeNull();
    expect($('.spin')).toBeNull();
    expect(left()?.textContent).toBe('Reject');
    expect([...document.querySelectorAll('.decide-group > .guard-hint-box .sizer')].map((e) => e.textContent)).toEqual(kept);
  });

  it('Reject is where Cancel was and counts at once, also for a press that began on Cancel', () => {
    send(app());
    wait('loading');
    press(left());
    const r = message();
    send(r);
    expect(left()?.textContent).toBe('Reject');
    release(left());
    expect(results()).toMatchObject([{ id: r.id, approved: false }]);
  });

  it('a press on anything new counts only if it began half a second after the content arrived', () => {
    send(app());
    wait('loading');
    const toggle = () => $('details.request-details > summary')!;
    const taken = (b: Element) => {
      let seen = false;
      const on = () => (seen = true);
      b.addEventListener('click', on);
      release(b);
      b.removeEventListener('click', on);
      return seen;
    };
    // Begun before the request arrived, released on it.
    press(null);
    send(transaction());
    expect(taken(toggle())).toBe(false);
    vi.advanceTimersByTime(NEW_CONTENT_MS - 1);
    press(toggle());
    // However late it is released.
    vi.advanceTimersByTime(5_000);
    expect(taken(toggle())).toBe(false);
    press(toggle());
    expect(taken(toggle())).toBe(true);
    // A click with no press of its own (a screen reader's) counts.
    expect(taken(toggle())).toBe(true);
  });

  it('a focus on Cancel moves to Reject, never to Approve; no other focus is given', () => {
    send(app());
    wait('loading');
    left()!.focus();
    send(message());
    expect(document.activeElement).toBe(left());
    page.stop();
    start();
    wait('loading');
    send(message());
    expect(document.activeElement).toBe(document.body);
  });

  it('a person who reads first approves by touch with two taps: the first turns it on, the second approves', () => {
    send(app());
    wait('loading');
    const r = message();
    send(r);
    vi.advanceTimersByTime(GUARD_DELAY_MS);
    click($('.own-account'), 'touch');
    expect(approve()?.disabled).toBe(false);
    expect(results()).toEqual([]);
    click(approve(), 'touch');
    expect(results()).toMatchObject([{ id: r.id, approved: true }]);
  });

  it('keys pressed on and on, or held down, never turn it on; nor on the request after it', () => {
    send(app());
    wait('loading');
    send(message());
    for (const request of [1, 2]) {
      for (let i = 0; i < 30; i++) {
        vi.advanceTimersByTime(200);
        win.dispatch('keydown', { key: i % 2 ? 'Tab' : 'Enter' });
      }
      expect(approve()?.disabled, `request ${request}, pressed`).toBe(true);
      for (let i = 0; i < 60; i++) {
        vi.advanceTimersByTime(50);
        win.dispatch('keydown', { key: 'Tab', repeat: true });
      }
      win.dispatch('keydown', { key: 'Tab' });
      expect(approve()?.disabled, `request ${request}, held`).toBe(true);
      if (request === 1) send(transaction());
    }
    expect(results().some((m) => m.approved === true)).toBe(false);
  });

  describe('something still held', () => {
    /** A window that waited, with `down` pressed before its request came and still held. */
    const holding = (type: string) => {
      send(app());
      wait('loading');
      press(picture(), type);
      send(transaction());
    };
    const slide = (type: string, over: Record<string, unknown> = {}) => win.dispatch('pointermove', { pointerType: type, pointerId: 1, buttons: 1, movementX: 3, movementY: 1, ...over });
    /** Approve is off, and stays off until one full second from now with nothing pressed. */
    const needsASecond = () => {
      expect(approve()?.disabled).toBe(true);
      vi.advanceTimersByTime(GUARD_DELAY_MS - 1);
      move();
      expect(approve()?.disabled).toBe(true);
      vi.advanceTimersByTime(1);
      move();
      expect(approve()?.disabled).toBe(false);
    };

    for (const type of ['touch', 'pen', 'mouse']) {
      it(`${type}: held on the picture and moving, however long, never turns Approve on; nor do a lift and one more press`, () => {
        holding(type);
        for (let i = 0; i < 50; i++) {
          vi.advanceTimersByTime(100);
          slide(type);
        }
        expect(approve()?.disabled).toBe(true);
        release(approve());
        click(approve(), type);
        expect(results()).toEqual([]);
        needsASecond();
        click(approve(), type);
        expect(results()).toMatchObject([{ approved: true }]);
      });
    }

    it('nothing else turns it on meanwhile: a second finger, the mouse, Tab', () => {
      holding('touch');
      vi.advanceTimersByTime(GUARD_DELAY_MS * 3);
      move();
      press(approve(), 'touch', { pointerId: 2, isPrimary: false });
      lift({ pointerId: 2 });
      vi.advanceTimersByTime(GUARD_DELAY_MS * 3);
      win.dispatch('keydown', { key: 'Tab' });
      vi.advanceTimersByTime(GUARD_DELAY_MS * 3);
      move();
      expect(approve()?.disabled).toBe(true);
      lift();
      needsASecond();
    });

    it('Enter or Space held: the same, until it is let go', () => {
      for (const key of ['Enter', ' ']) {
        page.stop();
        start();
        send(app());
        wait('loading');
        win.dispatch('keydown', { key });
        send(transaction());
        vi.advanceTimersByTime(GUARD_DELAY_MS * 3);
        move();
        expect(approve()?.disabled).toBe(true);
        win.dispatch('keyup', { key });
        needsASecond();
      }
    });

    it.each([
      ['the pointer is cancelled (the page scrolls)', () => win.dispatch('pointercancel', { pointerId: 1 })],
      ['only the pressed element hears the lift, after the request replaced it', (pic: Element) => pic.dispatchEvent(Object.assign(new Event('pointerup'), { pointerId: 1 }))],
      ['the window loses focus and gets it back', () => { win.dispatch('blur'); win.dispatch('focus'); }],
      ['the mouse comes back with no button down', () => slide('mouse', { buttons: 0 })],
    ])('nobody gets stuck: %s', (_, end) => {
      send(app());
      wait('loading');
      const pic = picture()!;
      press(pic);
      send(transaction());
      vi.advanceTimersByTime(GUARD_DELAY_MS * 3);
      slide('mouse');
      expect(approve()?.disabled).toBe(true);
      end(pic);
      needsASecond();
    });

    it('nobody gets stuck: a lift nothing heard ends at the next tap, a key’s with the Meta key', () => {
      holding('touch');
      vi.advanceTimersByTime(GUARD_DELAY_MS * 3);
      click($('.own-account'), 'touch');
      needsASecond();
      page.stop();
      start();
      send(app());
      wait('loading');
      send(transaction());
      win.dispatch('keydown', { key: 'Meta' });
      win.dispatch('keydown', { key: 'Enter' });
      win.dispatch('keyup', { key: 'Meta' });
      needsASecond();
    });

    it('a window that didn’t wait: today’s guard exactly, a held press and its moves included', () => {
      for (const env of [OFF, ON]) {
        page.stop();
        start(env);
        send(transaction());
        press($('header.app'), 'touch');
        vi.advanceTimersByTime(GUARD_DELAY_MS);
        slide('touch');
        expect(approve()?.disabled).toBe(false);
      }
    });
  });

  it('a press while the window isn’t in front turns nothing on', () => {
    send(app());
    wait('loading');
    send(message());
    win.dispatch('blur');
    press(approve(), 'touch');
    vi.advanceTimersByTime(GUARD_DELAY_MS * 3);
    press(approve(), 'touch');
    expect(page.guard.armed()).toBe(false);
  });

  it('the keyboard rule is unchanged: Tab after the second, then a moment on Approve, then Enter', () => {
    send(app());
    wait('loading');
    win.dispatch('keydown', { key: 'Tab' });
    send(message());
    const enter = () => {
      win.dispatch('keydown', { key: 'Enter' });
      approve()!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
    };
    vi.advanceTimersByTime(GUARD_DELAY_MS);
    win.dispatch('keydown', { key: 'Tab' });
    approve()!.focus();
    enter();
    expect(results()).toEqual([]);
    vi.advanceTimersByTime(KEYBOARD_DWELL_MS);
    enter();
    expect(results()).toMatchObject([{ approved: true }]);
  });
});

describe('switched off: the window byte for byte as before', () => {
  it('hana:approve-app is dropped, the wait is its words alone with nothing to press, and the request comes as it did', () => {
    page.stop();
    start(OFF);
    const blank = $('#app')!.innerHTML;
    send(app());
    expect($('#app')!.innerHTML).toBe(blank);
    wait('loading');
    expect($('#app')!.innerHTML).toBe(`<section class="panel" aria-busy="true" role="status"><h1>${WAIT_TEXT.loading}</h1></section>`);
    expect(spoken()).toBe('');
    wait('slow');
    expect($('#app')!.innerHTML).toBe(`<section class="panel" aria-busy="true" role="status"><h1>${WAIT_TEXT.slow}</h1></section>`);
    const r = message();
    send(r);
    const after = $('#app')!.innerHTML;
    expect(after).not.toContain('waited');
    expect(after).not.toContain('spin');
    expect(spoken()).toBe('');
    expect(posted()).toEqual([{ v: 1, t: 'hana:approve-waiting' }, { v: 1, t: 'hana:approve-waiting' }]);
    page.stop();
    start(OFF);
    send(r);
    expect($('#app')!.innerHTML).toBe(after);
  });

  for (const env of ['off', 'on, a window that didn’t wait'] as const) {
    it(`today’s guard exactly (${env}): presses don’t start its second again`, () => {
      page.stop();
      start(env === 'off' ? OFF : ON);
      if (env === 'off') wait('loading');
      const r = message();
      send(r);
      for (let i = 0; i < 5; i++) {
        vi.advanceTimersByTime(200);
        press(approve(), 'touch');
      }
      expect(approve()?.disabled).toBe(false);
      click(approve(), 'touch');
      expect(results()).toMatchObject([{ id: r.id, approved: true }]);
    });
  }

  it('a press in the first half second still opens the details', () => {
    page.stop();
    start(OFF);
    wait('loading');
    press(null);
    send(transaction());
    let seen = false;
    const s = $('details.request-details > summary')!;
    s.addEventListener('click', () => (seen = true));
    release(s);
    expect(seen).toBe(true);
  });
});

it('the words', () => {
  expect(EARLY_TEXT).toEqual({ cancel: 'Cancel', reject: 'Reject', approve: 'Approve', account: 'Your account' });
  expect(WAIT_TEXT).toEqual({ loading: 'Almost ready…', slow: 'Taking a bit longer…' });
});
