// @vitest-environment happy-dom
// The approval window's announcer (simpler approvals piece 7's follow-up, "announce a replaced request"): when a request
// or consent screen replaces an earlier one in the same window, screen readers hear it, in the screen's own words only
// (who is asking, "Request 2 of 3", the title). One polite live region outside #app, made empty before any screen,
// screen readers only; nothing moves focus (never onto Approve or Allow), nothing is activated, the guard is as before,
// and the switch for piece 3's red form (D1049) changes none of it.
import { newRequestId } from '@hana-id/core';
import { policyId, validateAutoApprovePolicy } from '@hana-id/core/policy';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GUARD_DELAY_MS, KEYBOARD_DWELL_MS } from '../../src/auth/approve-guard.ts';
import { ANNOUNCE_ID, KEEP_OPEN_MS, announcementOf, startApprovePage } from '../../src/auth/approve-page.ts';
import { spokenText } from '../../src/auth/dom.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { policyJson } from '../../../core/test/policy-fixtures.ts';
import { ENV, FakeWindow, PARTNER, type RemoteWindow, asWindow, pageText, remoteWindow, resetDom } from './helpers.ts';
import { FIXTURES, type Req, coinSend, unknownProgram } from './reject-first-fixtures.ts';

/** A listed token permission with a limit: an amber box, no red one. */
const amber = () => FIXTURES.find((f) => f.name === 'EVM transaction: a listed token permission with a limit (amber)') ?? (() => {
  throw new Error('no amber fixture');
})();

const T0 = 1_800_000_000_000;
const ON: HanaEnv = Object.freeze({ ...ENV, rejectMainOnRed: true as const });
const OFF: HanaEnv = ENV;

const POLICY = validateAutoApprovePolicy(policyJson());
if (!POLICY.ok) throw new Error('fixture policy is invalid');
const consentRequest = (over: Record<string, unknown> = {}): Req => ({
  v: 1,
  t: 'hana:consent-request',
  id: newRequestId(),
  appName: 'Partner App',
  parentOrigin: PARTNER,
  policy: JSON.parse(JSON.stringify(POLICY.policy)) as Record<string, unknown>,
  policyId: policyId(POLICY.policy),
  expiresAtMs: T0 + 12 * 3_600_000,
  position: 1,
  queued: 1,
  ...over,
});

let win: FakeWindow;
let vault: RemoteWindow;
let page: ReturnType<typeof startApprovePage> | null = null;

function start(env: HanaEnv): void {
  page?.stop();
  win = new FakeWindow('/approve');
  vault = remoteWindow();
  win.opener = asWindow(vault);
  page = startApprovePage({ win, env, isGesture: () => true });
  win.dispatch('focus');
}
const send = (m: unknown) => win.message(m, ENV.vaultOrigin, vault);
const announcer = () => document.getElementById(ANNOUNCE_ID);
const said = () => announcer()?.textContent ?? '';
// The hook classes name the role in both forms (D1049): `primary` the approving button, `secondary` Reject.
const approveBtn = () => document.querySelector<HTMLButtonElement>('#app .actions.decide button.primary');
const rejectBtn = () => document.querySelector<HTMLButtonElement>('#app .actions.decide button.secondary');
const results = () => vault.postMessage.mock.calls.map((c) => c[0] as Record<string, unknown>).filter((m) => m.t === 'hana:approve-result' || m.t === 'hana:consent-result');
const arm = () => {
  vi.advanceTimersByTime(GUARD_DELAY_MS);
  win.dispatch('pointermove', { pointerType: 'mouse', movementX: 3, movementY: 1 });
};
const click = (b: Element | null | undefined) => {
  if (!b) return;
  win.dispatch('pointerdown', { pointerType: 'mouse' });
  b.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
};
const keyClick = (b: HTMLElement | null | undefined) => {
  if (!b) return;
  b.focus();
  vi.advanceTimersByTime(KEYBOARD_DWELL_MS);
  win.dispatch('keydown', { key: 'Enter' });
  b.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
};
/** Focus is on no control of the page (nothing was focused for the person). */
const focusOnNoControl = () => {
  const a = document.activeElement;
  expect(a === null || a === document.body).toBe(true);
};
/** Every focusable element on the page, by its own markup. */
const focusables = () => [...document.querySelectorAll('button, a[href], input, select, textarea, summary, [tabindex]')];

beforeEach(() => {
  resetDom();
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});
afterEach(() => {
  page?.stop();
  page = null;
  vi.useRealTimers();
});

describe('spokenText', () => {
  it('skips what screen readers don’t hear and collapses white space', () => {
    const p = document.createElement('p');
    const short = document.createElement('code');
    short.setAttribute('aria-hidden', 'true');
    short.textContent = '0x12…ab';
    const whole = document.createElement('span');
    whole.className = 'sr-only';
    whole.textContent = ' 0x1234abcd';
    p.append('Send  to ', short, whole, '\n now');
    expect(spokenText(p)).toBe('Send to 0x1234abcd now');
    expect(spokenText(null)).toBe('');
  });
});

for (const [name, env] of [
  ['switch off', OFF],
  ['switch on (D1049)', ON],
] as const) {
  describe(`the announcer, ${name}`, () => {
    it('is one empty, polite, screen-reader-only live region outside #app, there before any screen', () => {
      start(env);
      const el = announcer();
      expect(el).not.toBeNull();
      expect(el?.getAttribute('role')).toBe('status');
      expect(el?.getAttribute('aria-live')).toBe('polite');
      expect(el?.getAttribute('aria-atomic')).toBe('true');
      expect(el?.className).toBe('sr-only');
      expect(el?.textContent).toBe('');
      expect(el?.hasAttribute('tabindex')).toBe(false);
      // Outside the screen `d.show` replaces, right after it, so the page's order and layout are as before.
      expect(document.getElementById('app')?.contains(el ?? null)).toBe(false);
      expect(document.getElementById('app')?.nextElementSibling).toBe(el);
      // Starting again (as tests do) keeps one, emptied.
      start(env);
      expect(document.querySelectorAll(`#${ANNOUNCE_ID}`)).toHaveLength(1);
    });

    it('says nothing for the window’s first request (the page is read as it opens)', () => {
      start(env);
      send(coinSend({ position: 1, queued: 3 }));
      expect(said()).toBe('');
      focusOnNoControl();
    });

    it('says the next queued request in its own words after an answer: the title first, then who asks and the count', () => {
      start(env);
      send(coinSend({ position: 1, queued: 3 }));
      arm();
      click(approveBtn());
      expect(results()).toHaveLength(1);
      // The answer empties it: the "Approved" screen is its own status.
      expect(said()).toBe('');
      send(unknownProgram({ position: 2, queued: 3 }));
      const second = said();
      expect(second).toBe(announcementOf(document.querySelector('#app section.panel.approve') as Element));
      // A red window: the red box's lead follows (its words as on screen).
      const redLead = spokenText(document.querySelector('#app .risk-box.danger-box .risk-lead'));
      expect(redLead).not.toBe('');
      expect(second).toBe(`${spokenText(document.querySelector('#app .summary-headline'))}. From Partner App. Request 2 of 3. ${redLead}`);
      click(rejectBtn());
      expect(said()).toBe('');
      send(coinSend({ position: 3, queued: 3 }));
      const third = said();
      expect(third).not.toBe(second);
      // Only words already on the screen: each part is the spoken text of an element in view, title first.
      const onScreen = [document.querySelector('#app .summary-headline'), document.querySelector('#app .app-name'), document.querySelector('#app .queue-pill')].map(spokenText);
      expect(onScreen[0]).not.toBe('');
      expect(third).toBe(onScreen.join('. '));
      expect(third).toMatch(/\. From Partner App\. Request 3 of 3$/u);
      // The screen itself is unchanged by it (nothing new on show).
      expect(pageText()).not.toContain(third);
    });

    it('an amber window: the amber box’s lead is said after the count (the box has no role of its own)', () => {
      start(env);
      send(coinSend());
      send(amber().make());
      const box = document.querySelector('#app .risk-box.warning-box');
      expect(box).not.toBeNull();
      expect(box?.hasAttribute('role')).toBe(false);
      expect(document.querySelector('#app .risk-box.danger-box')).toBeNull();
      const lead = spokenText(box?.querySelector('.risk-lead') ?? null);
      expect(lead).not.toBe('');
      expect(said()).toBe(`${spokenText(document.querySelector('#app .summary-headline'))}. From Partner App. ${lead}`);
    });

    it('a request sent in place of the one on show: said (no pill when nothing is queued), emptied first so the same words are said again', async () => {
      start(env);
      send(coinSend());
      send(coinSend());
      const words = `${spokenText(document.querySelector('#app .summary-headline'))}. From Partner App`;
      expect(said()).toBe(words);
      const changes: string[] = [];
      const record = new MutationObserver((list) => {
        for (const m of list) changes.push(m.addedNodes.length > 0 ? `+${m.addedNodes[0]?.textContent ?? ''}` : '-');
      });
      record.observe(announcer() as Node, { childList: true });
      // The same request again (same words): the region is emptied, then said again.
      send(coinSend());
      await Promise.resolve();
      record.disconnect();
      expect(said()).toBe(words);
      expect(changes[0]).toBe('-');
      expect(changes.at(-1)).toBe(`+${words}`);
    });

    it('a request the window can’t read is said by its refusal line; a refused automatic-approvals screen by its title and refusal', () => {
      start(env);
      send(coinSend());
      send(coinSend({ bytes: new Uint8Array([0x02, 0xc0]), position: 2, queued: 3 }));
      expect(said()).toBe(`${spokenText(document.querySelector('#app .request > .danger'))} From Partner App. Request 2 of 3`);
      // A consent the window checked: its title, then its red lines in view (the fixture's policy can send to anyone).
      send(consentRequest());
      const red = [...document.querySelectorAll('#app .consent .jp-alert-danger')].map(spokenText);
      expect(red).toEqual(['Some actions below can send your money or tokens to anyone. Allow this only if you trust this app completely.']);
      expect(said()).toBe(`Allow automatic approvals? ${red[0]}`);
      // A consent the window refuses (its id isn't the policy's): the title, then the refusal line, word for word.
      send(consentRequest({ policyId: 'f'.repeat(64) }));
      const refusal = spokenText(document.querySelector('#app .consent .jp-alert-danger'));
      expect(refusal).toMatch(/couldn’t check this app’s rules for automatic approvals/u);
      expect(document.querySelector('#app [data-action="approve"], #app .actions.decide button.primary')).toBeNull();
      expect(said()).toBe(`Automatic approvals. ${refusal}`);
    });

    it('a follow-up in a kept-open window is said too', () => {
      start(env);
      send(coinSend());
      arm();
      click(approveBtn());
      vi.advanceTimersByTime(KEEP_OPEN_MS - 1000);
      send(coinSend({ position: 2, queued: 2 }));
      expect(said()).toMatch(/\. From Partner App\. Request 2 of 2$/u);
    });

    it('never moves focus: not onto Approve, not anywhere, after a keyboard answer or a replaced request', () => {
      start(env);
      send(coinSend({ position: 1, queued: 3 }));
      arm();
      // Approve answered from the keyboard: focus was on it, and its screen goes.
      keyClick(approveBtn());
      expect(results()[0]).toMatchObject({ approved: true });
      send(unknownProgram({ position: 2, queued: 3 }));
      expect(said()).not.toBe('');
      expect(document.activeElement).not.toBe(approveBtn());
      focusOnNoControl();
      // Reject focused, then a request in its place: focus is dropped with the old screen, never moved to Approve.
      rejectBtn()?.focus();
      send(coinSend({ position: 3, queued: 3 }));
      expect(document.activeElement).not.toBe(approveBtn());
      focusOnNoControl();
      // The announcer is never focusable; nothing new is.
      expect(focusables().some((e) => e.id === ANNOUNCE_ID)).toBe(false);
    });

    it('activates nothing and leaves the guard as it was: the new request’s Approve is held off and answers only when pressed', () => {
      start(env);
      send(coinSend({ position: 1, queued: 2 }));
      arm();
      click(approveBtn());
      send(coinSend({ position: 2, queued: 2 }));
      expect(said()).not.toBe('');
      expect(approveBtn()?.disabled).toBe(true);
      vi.advanceTimersByTime(KEEP_OPEN_MS);
      expect(results()).toHaveLength(1);
      arm();
      expect(approveBtn()?.disabled).toBe(false);
      expect(results()).toHaveLength(1);
      click(approveBtn());
      expect(results()).toHaveLength(2);
    });
  });
}

it('the red form (switch on) and the plain form (off) say the same words for the same queue', () => {
  const run = (env: HanaEnv): string[] => {
    resetDom();
    start(env);
    send(coinSend({ position: 1, queued: 3 }));
    send(unknownProgram({ position: 2, queued: 3 }));
    const a = said();
    send(coinSend({ position: 3, queued: 3 }));
    return [a, said()];
  };
  expect(run(ON)).toEqual(run(OFF));
});
