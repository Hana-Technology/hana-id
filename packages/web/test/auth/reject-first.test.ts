// @vitest-environment happy-dom
// D1049 (simpler approvals, piece 3): on a window with a red box, "Reject" is the main button and the other reads
// "Approve anyway" ("Don't allow" and "Allow anyway" on the automatic-approvals window), behind the build's switch
// (`HanaEnv.rejectMainOnRed`, manifest `approvalWindow.rejectMainOnRed`, off in every env). Held here, through the real
// approval page: the rule over every fixture (red form exactly when a red box is in view), the switch off (the page as
// before, element for element), fail closed, the test run's one-way flip, the guard unchanged on a red window (keys,
// first second, the arming click), focus, the answers and their digests, screen-reader names and descriptions, the
// queue, and the automatic-approvals window. The buttons never move: the same two elements, in the same order.
import { type ApprovalDigestInput, approvalDigest, consentDigest, newRequestId } from '@hana-id/core';
import { type PreviewRun, type PreviewSource } from '@hana-id/core/evm-preview';
import { policyId, validateAutoApprovePolicy } from '@hana-id/core/policy';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GUARD_DELAY_MS, KEYBOARD_DWELL_MS } from '../../src/auth/approve-guard.ts';
import { DECIDE_TEXT, startApprovePage, viewIsPlain } from '../../src/auth/approve-page.ts';
import { GUARD_HINT_TEXT } from '../../src/auth/guard-hint.ts';
import { RED_REASON_ID, renderApproval } from '../../src/auth/render-approval.ts';
import { renderConsent } from '../../src/auth/render-consent.ts';
import { RECHECK_AFTER_MS } from '../../src/auth/preview/window-preview.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { policyJson } from '../../../core/test/policy-fixtures.ts';
import { ENV, FakeWindow, PARTNER, type RemoteWindow, asWindow, flush, resetDom } from './helpers.ts';
import { remoteWindow } from './helpers.ts';
import { FIXTURES, type Fixture, type Req, SPONSOR_ENV, SPONSOR_NOW_MS, coinSend, evmTx, unknownProgram } from './reject-first-fixtures.ts';
import { goldenOffWindows } from './reject-first-golden.ts';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const T0 = 1_800_000_000_000;
const ON: HanaEnv = Object.freeze({ ...ENV, rejectMainOnRed: true as const });
const OFF: HanaEnv = ENV;

let win: FakeWindow;
let vault: RemoteWindow;
let page: ReturnType<typeof startApprovePage> | null = null;

function start(env: HanaEnv, extra: Partial<Parameters<typeof startApprovePage>[0]> = {}): void {
  page?.stop();
  win = new FakeWindow('/approve');
  vault = remoteWindow();
  win.opener = asWindow(vault);
  page = startApprovePage({ win, env, isGesture: () => true, ...extra });
  win.dispatch('focus');
}
const send = (m: unknown) => win.message(m, ENV.vaultOrigin, vault);
const app = () => document.getElementById('app') as HTMLElement;
const row = () => document.querySelector<HTMLElement>('.actions.decide');
const rejectBtn = () => row()?.children[0] as HTMLButtonElement | undefined;
const approveBtn = () => (row()?.children[1] as HTMLButtonElement | undefined) ?? null;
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
const keyClick = (b: Element | null | undefined, key = 'Enter') => {
  if (!b) return;
  win.dispatch('keydown', { key });
  b.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
};
const digestInput = (r: Req): ApprovalDigestInput => ({ id: r.id, kind: r.kind as never, chain: r.chain as never, address: r.address as string, parentOrigin: r.parentOrigin as string, context: r.context as never, bytes: r.bytes as Uint8Array });
/** A red box in view: any danger alert outside the fold, except the real-money demo's banner (D428: about the test system). */
const redInView = () => [...app().querySelectorAll('.jp-alert-danger:not(.mainnet-demo)')].some((e) => !e.closest('details'));
/** Shows `f` in a fresh window of `env` (its clock and sponsor chains when it needs them). */
function showFixture(f: Fixture, env: HanaEnv): Req {
  resetDom();
  vi.setSystemTime(f.sponsor ? SPONSOR_NOW_MS : T0);
  start(f.sponsor ? { ...env, ...SPONSOR_ENV } : env);
  const m = f.make();
  m.id = 'f'.repeat(32);
  send(m);
  return m;
}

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

describe('the words (D1049: "Approve anyway" decided in D1007; "Allow anyway" approved by the Tech Lead on 2026-12-14)', () => {
  it('exactly these, and no other new wording', () => {
    expect(DECIDE_TEXT).toEqual({
      request: { reject: 'Reject', approve: 'Approve', approveRed: 'Approve anyway' },
      consent: { reject: 'Don’t allow', approve: 'Allow', approveRed: 'Allow anyway' },
    });
    expect(Object.isFrozen(DECIDE_TEXT) && Object.isFrozen(DECIDE_TEXT.request) && Object.isFrozen(DECIDE_TEXT.consent)).toBe(true);
  });

  it('the guard’s line names the button as it reads (the D878 sentences, unchanged)', () => {
    const n = [DECIDE_TEXT.request.approveRed];
    expect(GUARD_HINT_TEXT.mouse(n)).toBe('Approve anyway turns on when you move your mouse.');
    expect(GUARD_HINT_TEXT.touch(n)).toBe('Approve anyway turns on after one tap on the screen.');
    expect(GUARD_HINT_TEXT.keyboard(n)).toBe('Approve anyway turns on when you press Tab. Wait a moment on it before pressing Enter.');
    expect(GUARD_HINT_TEXT.away(n)).toBe('Approve anyway is off while this window isn’t in front.');
    expect(GUARD_HINT_TEXT.dwell(n[0] as string)).toBe('Enter works on Approve anyway after a moment.');
    expect(GUARD_HINT_TEXT.mouse([DECIDE_TEXT.consent.approveRed])).toBe('Allow anyway turns on when you move your mouse.');
  });
});

describe('switch on: the rule over every fixture', () => {
  for (const f of FIXTURES) {
    it(f.name, () => {
      showFixture(f, ON);
      // The fixture's expectation and the page's own red box agree; the row follows it.
      expect(redInView(), 'a red box in view').toBe(f.red);
      expect(row()?.getAttribute('data-form')).toBe(f.red ? 'red' : 'plain');
      const reject = rejectBtn() as HTMLButtonElement;
      const ok = approveBtn();
      // The same two elements in the same order, the hook classes on the same buttons (they name the role).
      expect(reject.classList.contains('secondary')).toBe(true);
      expect(reject.getAttribute('data-action')).toBe('reject');
      expect(reject.textContent).toBe('Reject');
      if (f.unreadable) expect(ok).toBeNull();
      else {
        expect(ok?.classList.contains('primary')).toBe(true);
        expect(ok?.getAttribute('data-action')).toBe('approve');
      }
      if (f.red) {
        expect(reject.className).toBe('secondary jp-btn jp-btn-primary jp-btn-lg');
        if (ok) {
          expect(ok.className).toBe('primary jp-btn jp-btn-secondary jp-btn-lg');
          expect(ok.textContent).toBe('Approve anyway');
        }
        // No window has a red box and a filled approving button.
        expect(app().querySelector('[data-action="approve"].jp-btn-primary')).toBeNull();
      } else {
        expect(reject.className).toBe('secondary jp-btn jp-btn-secondary jp-btn-lg');
        expect(ok?.className).toBe('primary jp-btn jp-btn-primary jp-btn-lg');
        expect(ok?.textContent).toBe('Approve');
        // No window without a red box says "anyway".
        expect(app().textContent).not.toMatch(/anyway/iu);
      }
      // Exactly one main button in the row; the approving button still the guard's (held off at first).
      expect(row()?.querySelectorAll('.jp-btn-primary')).toHaveLength(1);
      if (ok) expect(ok.disabled).toBe(true);
      // Names are exactly the visible words; the page focuses neither button.
      for (const b of [reject, ok]) if (b) expect(b.hasAttribute('aria-label')).toBe(false);
      expect(document.activeElement?.tagName).not.toBe('BUTTON');
      // The view says what it is (only with the switch on).
      const view = app().querySelector('div.request');
      if (!f.unreadable) expect(view?.getAttribute('data-red')).toBe(String(f.red));
    });
  }

  it('the fixtures cover every kind of request window, red and not red', () => {
    const kinds = (red: boolean) => new Set(FIXTURES.filter((f) => f.red === red && !f.unreadable).map((f) => (f.make().kind as string)));
    for (const k of ['evm_tx', 'evm_sponsored', 'eip712', 'near_tx', 'near_delegate', 'near_message', 'stellar_tx']) {
      expect(kinds(true).has(k), `red ${k}`).toBe(true);
      expect(kinds(false).has(k), `plain ${k}`).toBe(true);
    }
    for (const k of ['raw', 'stellar_auth_entry']) expect(kinds(true).has(k), `red ${k}`).toBe(true);
    for (const k of ['personal_sign', 'stellar_message']) expect(kinds(false).has(k), `plain ${k}`).toBe(true);
  });
});

describe('switch off (every env today): the page as before', () => {
  /** The switch-on page with the switch's own additions undone: the marks, the description, and on red the look and the name. */
  const undo = (html: string, red: boolean): string => {
    const box = document.createElement('div');
    box.innerHTML = html;
    for (const el of box.querySelectorAll('[data-form]')) el.removeAttribute('data-form');
    for (const el of box.querySelectorAll('[data-action]')) el.removeAttribute('data-action');
    for (const el of box.querySelectorAll('[data-red]')) el.removeAttribute('data-red');
    for (const el of box.querySelectorAll(`#${RED_REASON_ID}`)) el.removeAttribute('id');
    const ok = box.querySelector<HTMLButtonElement>('.actions.decide > button.primary');
    if (ok?.getAttribute('aria-describedby')) ok.setAttribute('aria-describedby', 'guard-hint');
    if (red) {
      box.querySelector('.actions.decide > button.secondary')?.classList.replace('jp-btn-primary', 'jp-btn-secondary');
      if (ok) {
        ok.classList.replace('jp-btn-secondary', 'jp-btn-primary');
        ok.textContent = 'Approve';
      }
      for (const n of box.querySelectorAll('.guard-hint-box *')) if (n.childElementCount === 0 && n.textContent?.includes('Approve anyway')) n.textContent = n.textContent.replace('Approve anyway', 'Approve');
    }
    return box.innerHTML;
  };

  for (const f of FIXTURES) {
    it(`${f.name}: today’s buttons, no mark; and the only difference the switch makes is the rule’s`, () => {
      showFixture(f, OFF);
      const off = app().innerHTML;
      expect(off).not.toMatch(/\bdata-(?:form|action|red)=|anyway/u);
      expect(app().querySelector(`#${RED_REASON_ID}`)).toBeNull();
      expect(rejectBtn()?.className).toBe('secondary jp-btn jp-btn-secondary jp-btn-lg');
      expect(rejectBtn()?.textContent).toBe('Reject');
      if (!f.unreadable) {
        expect(approveBtn()?.className).toBe('primary jp-btn jp-btn-primary jp-btn-lg');
        expect(approveBtn()?.textContent).toBe('Approve');
        expect(approveBtn()?.getAttribute('aria-describedby')).toBe('guard-hint');
      }
      page?.stop();
      showFixture(f, ON);
      expect(undo(app().innerHTML, f.red)).toBe(off);
    });
  }
});

/** The golden file (happy-dom replaces `URL`: the path from node's own helpers). */
const GOLDEN_PATH = fileURLToPath(import.meta.url).replace(/reject-first\.test\.ts$/u, 'reject-first-golden.json');
const GOLDEN = JSON.parse(readFileSync(GOLDEN_PATH, 'utf8')) as Record<string, string>;

describe('switch off: byte for byte the page before piece 3 (golden HTML written from next @ 54b91303)', () => {
  let now: Record<string, string> | null = null;
  const today = () => (now ??= goldenOffWindows());
  // The golden file was written on a device eight hours ahead of UTC, in Australian English: its times are local
  // ("01:46 (your time; unix 1900000000)") and the consent's end is in the device's own words ("15 Jan 2027, 5:00 pm").
  // So the page is drawn in that zone and that language here too, whatever the machine's own (in UTC and en-US they read
  // 17:46 and "Jan 15, 2027, 9:00 AM").
  let zone: string | undefined;
  beforeAll(() => {
    zone = process.env.TZ;
    process.env.TZ = 'Asia/Kuala_Lumpur';
    const toLocaleString = Date.prototype.toLocaleString;
    vi.spyOn(Date.prototype, 'toLocaleString').mockImplementation(function (this: Date, locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
      return toLocaleString.call(this, locales ?? 'en-AU', options);
    });
  });
  afterAll(() => {
    vi.mocked(Date.prototype.toLocaleString).mockRestore();
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  it('the golden file holds every fixture and the three automatic-approvals windows, none with a piece 3 mark', () => {
    expect(Object.keys(GOLDEN).sort()).toEqual([...FIXTURES.map((f) => f.name), 'consent: a red line', 'consent: no red line', 'consent: a policy the window couldn’t check'].sort());
    for (const [name, html] of Object.entries(GOLDEN)) expect(html, name).not.toMatch(/\bdata-(?:form|action|red)=|anyway|red-reason/u);
    expect(Object.keys(today()).sort()).toEqual(Object.keys(GOLDEN).sort());
  });

  for (const name of Object.keys(GOLDEN)) {
    it(name, () => {
      expect(today()[name]).toBe(GOLDEN[name]);
    });
  }
});

describe('a fault while turning the row shows the refusal, never a blank window', () => {
  /** The DOM's class lists (happy-dom has no global DOMTokenList): the row's looks go through its `replace`. */
  const tokens = () => Object.getPrototypeOf(document.createElement('div').classList) as DOMTokenList;
  const failOnce = () => {
    const proto = tokens();
    const real = proto.replace;
    let thrown = false;
    return vi.spyOn(proto, 'replace').mockImplementation(function (this: DOMTokenList, a: string, b: string) {
      if (!thrown) {
        thrown = true;
        throw new Error('fault');
      }
      return real.call(this, a, b);
    });
  };
  const failAlways = () => vi.spyOn(tokens(), 'replace').mockImplementation(() => {
    throw new Error('fault');
  });

  for (const [what, spy] of [['once', failOnce], ['every time', failAlways]] as const) {
    it(`a request on a red window (the fault ${what}): the refusal and Reject alone, which answers`, () => {
      start(ON);
      const m = unknownProgram();
      const s = spy();
      try {
        send(m);
      } finally {
        s.mockRestore();
      }
      expect(app().textContent).toContain('The request could not be shown.');
      expect(approveBtn()).toBeNull();
      expect(rejectBtn()?.textContent).toBe('Reject');
      // Once: the refusal's row turned red (Reject filled); every time: as built, still Reject.
      if (what === 'once') expect(row()?.getAttribute('data-form')).toBe('red');
      click(rejectBtn());
      expect(results()).toEqual([expect.objectContaining({ id: m.id, approved: false })]);
    });

    it(`the automatic-approvals window with a red line (the fault ${what}): the refusal and "Don’t allow" alone`, () => {
      const v = validateAutoApprovePolicy(policyJson());
      if (!v.ok) throw new Error('fixture policy is invalid');
      start(ON);
      const m = { v: 1, t: 'hana:consent-request', id: newRequestId(), appName: 'Partner App', parentOrigin: PARTNER, policy: v.policy, policyId: policyId(v.policy), expiresAtMs: T0 + 3_600_000, position: 1, queued: 1 };
      const s = spy();
      try {
        send(m);
      } finally {
        s.mockRestore();
      }
      expect(approveBtn()).toBeNull();
      expect(rejectBtn()?.textContent).toBe('Don’t allow');
      expect(app().textContent).toContain('couldn’t check this app’s rules for automatic approvals, so they can’t be allowed.');
      if (what === 'once') expect(row()?.getAttribute('data-form')).toBe('red');
      click(rejectBtn());
      expect(results()).toEqual([expect.objectContaining({ id: m.id, allowed: false })]);
    });
  }
});

describe('fail closed: a view that doesn’t say it is plain is red', () => {
  it('viewIsPlain: only data-red="false"', () => {
    const el = (v: string | null) => {
      const e = document.createElement('div');
      if (v !== null) e.setAttribute('data-red', v);
      return e;
    };
    expect(viewIsPlain(el('false'))).toBe(true);
    for (const v of [null, 'true', '', 'False', 'false ', '0', 'no']) expect(viewIsPlain(el(v)), String(v)).toBe(false);
    expect(viewIsPlain(null)).toBe(false);
    const broken = { getAttribute: () => { throw new Error('no'); } } as unknown as Element;
    expect(viewIsPlain(broken)).toBe(false);
  });

  it('a renderer that sets no mark: the red form, though the request has no red box', () => {
    const render: typeof renderApproval = (d, decoded, appName, ctx) => {
      const v = renderApproval(d, decoded, appName, ctx);
      v.removeAttribute('data-red');
      return v;
    };
    start(ON, { render });
    send(coinSend());
    expect(redInView()).toBe(false);
    expect(row()?.getAttribute('data-form')).toBe('red');
    expect(approveBtn()?.textContent).toBe('Approve anyway');
    // Nothing to describe it by but the guard's line.
    expect(approveBtn()?.getAttribute('aria-describedby')).toBe('guard-hint');
  });

  it('a renderer that fails: “can’t be shown”, the lone Reject in the main look', () => {
    start(ON, {
      render: () => {
        throw new Error('broken');
      },
    });
    const m = coinSend();
    send(m);
    expect(approveBtn()).toBeNull();
    expect(rejectBtn()?.className).toBe('secondary jp-btn jp-btn-primary jp-btn-lg');
    expect(row()?.getAttribute('data-form')).toBe('red');
    click(rejectBtn());
    expect(results()).toEqual([{ v: 1, t: 'hana:approve-result', id: m.id, approved: false, digest: approvalDigest(digestInput(m)) }]);
  });

  it('a request the window can’t read: no approving button; the lone Reject in the main look', () => {
    start(ON);
    send(FIXTURES.find((f) => f.unreadable)!.make());
    expect(app().textContent).toContain('can’t read this request');
    expect(row()?.children).toHaveLength(1);
    expect(rejectBtn()?.classList.contains('jp-btn-primary')).toBe(true);
  });
});

describe('screen readers: names are the visible words; "Approve anyway" is described by the red box’s reason, then the guard’s line', () => {
  it('a red window: the bold first sentence of the red box (role alert, above the buttons), then the hint', () => {
    start(ON);
    send(unknownProgram());
    const ok = approveBtn() as HTMLButtonElement;
    expect(ok.getAttribute('aria-describedby')).toBe(`${RED_REASON_ID} guard-hint`);
    const reason = document.getElementById(RED_REASON_ID);
    expect(reason?.matches('.danger-box strong.risk-title')).toBe(true);
    expect(reason?.textContent).toBe('Journear can’t check what this does.');
    expect(reason?.closest('[role="alert"]')).not.toBeNull();
    expect(reason!.compareDocumentPosition(ok) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(document.getElementById('guard-hint')).not.toBeNull();
    // One id on the page.
    expect(app().querySelectorAll(`#${RED_REASON_ID}`)).toHaveLength(1);
  });

  it('NEAR’s banner and raw signing: their own bold leads', () => {
    for (const name of ['NEAR transaction: a full-control key', 'raw signing']) {
      showFixture(FIXTURES.find((f) => f.name === name)!, ON);
      const reason = document.getElementById(RED_REASON_ID);
      expect(reason?.matches('.danger-box .risk-title, .danger-box .risk-lead'), name).toBe(true);
      expect(approveBtn()?.getAttribute('aria-describedby')).toBe(`${RED_REASON_ID} guard-hint`);
    }
  });

  it('a plain window: the guard’s line only, as before', () => {
    start(ON);
    send(coinSend());
    expect(approveBtn()?.getAttribute('aria-describedby')).toBe('guard-hint');
    expect(app().querySelector(`#${RED_REASON_ID}`)).toBeNull();
  });

  it('the guard’s line names "Approve anyway" while it holds it, and the kept space fits its longest sentence', () => {
    start(ON);
    send(unknownProgram());
    const line = () => document.getElementById('guard-hint')?.textContent;
    expect(line()).toBe('One moment…');
    vi.advanceTimersByTime(GUARD_DELAY_MS);
    expect(line()).toBe('Approve anyway turns on when you move your mouse.');
    const kept = [...document.querySelectorAll('.guard-hint-box [aria-hidden="true"]')].map((n) => n.textContent);
    expect(kept).toContain(GUARD_HINT_TEXT.keyboard(['Approve anyway']));
    win.dispatch('pointermove', { pointerType: 'mouse', movementX: 3, movementY: 1 });
    expect(line()).toBe('');
  });
});

describe('the guard on a red window: unchanged (approve-guard.ts untouched)', () => {
  it('Enter, Space and Escape on the page, on "More details" and on Reject never approve; nothing is focused by the page', () => {
    start(ON);
    const m = unknownProgram();
    send(m);
    expect(document.activeElement?.tagName).not.toBe('BUTTON');
    const more = app().querySelector<HTMLElement>('summary.details-toggle')!;
    for (const key of ['Enter', ' ', 'Escape']) {
      win.dispatch('keydown', { key });
      more.focus();
      win.dispatch('keydown', { key });
      rejectBtn()!.focus();
      win.dispatch('keydown', { key });
    }
    vi.advanceTimersByTime(5 * GUARD_DELAY_MS);
    win.dispatch('keydown', { key: 'Escape' });
    expect(results()).toEqual([]);
    expect(page?.state).toBe('request');
  });

  it('a held Enter never approves; Tab then Enter at once does nothing (D113); after the dwell, a fresh Enter approves', () => {
    start(ON);
    const m = unknownProgram();
    send(m);
    vi.advanceTimersByTime(GUARD_DELAY_MS);
    win.dispatch('keydown', { key: 'Tab' });
    const ok = approveBtn() as HTMLButtonElement;
    expect(ok.disabled).toBe(false);
    ok.focus();
    keyClick(ok);
    expect(results()).toEqual([]);
    // Held down past the dwell: repeats never count.
    vi.advanceTimersByTime(KEYBOARD_DWELL_MS);
    win.dispatch('keydown', { key: 'Enter', repeat: true });
    ok.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
    expect(results()).toEqual([]);
    keyClick(ok);
    expect(results()).toEqual([{ v: 1, t: 'hana:approve-result', id: m.id, approved: true, digest: approvalDigest(digestInput(m)) }]);
  });

  it('a click on "Approve anyway" in its first second does nothing; the click that arms it does not approve', () => {
    start(ON);
    const m = unknownProgram();
    send(m);
    const ok = approveBtn() as HTMLButtonElement;
    vi.advanceTimersByTime(GUARD_DELAY_MS - 1);
    win.dispatch('pointermove', { pointerType: 'mouse', movementX: 3, movementY: 1 });
    click(ok);
    expect(results()).toEqual([]);
    vi.advanceTimersByTime(1);
    // A touch tap's pointerdown arms the guard; its own click never approves.
    ok.disabled = false;
    win.dispatch('pointerdown', { pointerType: 'touch' });
    ok.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    expect(results()).toEqual([]);
  });
});

describe('the answers: the same as before, whatever the buttons look like', () => {
  it('Reject on a red window: approved false, with the request’s digest (the vault gives the partner 4001)', () => {
    start(ON);
    const m = unknownProgram();
    send(m);
    click(rejectBtn());
    expect(results()).toEqual([{ v: 1, t: 'hana:approve-result', id: m.id, approved: false, digest: approvalDigest(digestInput(m)) }]);
    expect(app().textContent).toContain('Rejected');
  });

  it('"Approve anyway": approved true, with the same digest a plain Approve on the switch-off page answers', () => {
    const m = unknownProgram();
    start(OFF);
    send(m);
    arm();
    click(approveBtn());
    const before = results();
    resetDom();
    start(ON);
    send(m);
    expect(approveBtn()?.textContent).toBe('Approve anyway');
    arm();
    click(approveBtn());
    expect(results()).toEqual(before);
    expect(results()).toEqual([{ v: 1, t: 'hana:approve-result', id: m.id, approved: true, digest: approvalDigest(digestInput(m)) }]);
  });
});

describe('the test run: a red line it brings turns the buttons in place, for good', () => {
  const ME = '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23';
  const USDC = '0x036cbd53842c5426634e7929541ec2318f3dcf7e';
  const FEE = 42_000_000_000_000n;
  const okRun = (deltas: [string, bigint][]): PreviewRun => ({
    kind: 'ok',
    permissions: [],
    items: [],
    counts: [],
    baseBlock: 1000n,
    gasUsed: 42_000n,
    feePaidWei: FEE,
    deltas: [{ asset: { kind: 'native' }, before: 10n ** 18n, after: 10n ** 18n - FEE + (deltas.find(([a]) => a === 'native')?.[1] ?? 0n) }, ...deltas.filter(([a]) => a !== 'native').map(([token, change]) => ({ asset: { kind: 'erc20' as const, token }, before: 10n ** 12n, after: 10n ** 12n + change }))],
  });
  const scripted = (...runs: PreviewRun[]): PreviewSource => {
    let n = 0;
    return { name: 'scripted', run: () => Promise.resolve(runs[Math.min(n++, runs.length - 1)] as PreviewRun) };
  };
  const PREVIEW_ON: HanaEnv = Object.freeze({ ...ON, evmPreview: Object.freeze({ '84532': Object.freeze({ rpc: 'https://preview-a.example', rpcFallback: 'https://preview-b.example.net' }) }) });
  /**
   * Every request the run can turn red today already has a red box (an unknown program sent coin, "and maybe more"),
   * so these tests' renderer marks that view plain, as a request with no red box of its own would be: the flip is
   * then the test run's alone.
   */
  const asPlain: typeof renderApproval = (d, decoded, appName, ctx) => {
    const v = renderApproval(d, decoded, appName, ctx);
    v.querySelector('.danger-box')?.remove();
    if (v.hasAttribute('data-red')) v.setAttribute('data-red', 'false');
    return v;
  };
  const request = () => evmTx({ chainId: '0x14a34', to: '0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD', value: '0x16345785d8a0000', data: '0xdeadbeef' }, { address: ME, context: { chainId: 84532 } });
  const MORE_LEAVING = okRun([['native', -(10n ** 17n)], [USDC, -500_000_000n]]);

  it('plain, then the run’s red line lands: the same two buttons turn red in place; the guard restarts; described by the run’s line', async () => {
    start(PREVIEW_ON, { render: asPlain, previewSource: () => scripted(MORE_LEAVING) });
    send(request());
    const [reject, ok] = [rejectBtn(), approveBtn()];
    expect(row()?.getAttribute('data-form')).toBe('plain');
    expect(ok?.textContent).toBe('Approve');
    arm();
    expect(ok?.disabled).toBe(false);
    await flush();
    expect(app().querySelector('.preview-line.jp-alert-danger')).not.toBeNull();
    // The same elements, in the same places: only the look and the words changed.
    expect(rejectBtn()).toBe(reject);
    expect(approveBtn()).toBe(ok);
    expect(row()?.getAttribute('data-form')).toBe('red');
    expect(reject?.className).toBe('secondary jp-btn jp-btn-primary jp-btn-lg');
    expect(ok?.className).toBe('primary jp-btn jp-btn-secondary jp-btn-lg');
    expect(ok?.textContent).toBe('Approve anyway');
    expect(ok?.disabled).toBe(true);
    expect(document.getElementById(RED_REASON_ID)?.closest('.preview-line')).not.toBeNull();
    expect(ok?.getAttribute('aria-describedby')).toBe(`${RED_REASON_ID} guard-hint`);
    vi.advanceTimersByTime(GUARD_DELAY_MS);
    expect(document.getElementById('guard-hint')?.textContent).toBe('Approve anyway turns on when you move your mouse.');
  });

  it('a later re-check without the red line never turns it back', async () => {
    // First the red line; at the press, a failure (worse, so the window asks again) whose view has no red line.
    const reverted: PreviewRun = { kind: 'reverted', baseBlock: 1000n, why: 'revert', reason: 'nope' };
    const source = scripted(MORE_LEAVING, reverted);
    start(PREVIEW_ON, { render: asPlain, previewSource: () => source });
    const m = request();
    send(m);
    await flush();
    expect(row()?.getAttribute('data-form')).toBe('red');
    await vi.advanceTimersByTimeAsync(RECHECK_AFTER_MS + 1);
    arm();
    click(approveBtn());
    await flush();
    expect(results()).toEqual([]);
    expect(app().querySelector('.preview-line.jp-alert-danger')).toBeNull();
    expect(row()?.getAttribute('data-form')).toBe('red');
    expect(approveBtn()?.textContent).toBe('Approve anyway');
    arm();
    click(approveBtn());
    expect(results()[0]).toMatchObject({ id: m.id, approved: true });
  });

  it('switch off: the run’s red line changes no button', async () => {
    start({ ...PREVIEW_ON, rejectMainOnRed: undefined } as HanaEnv, { render: asPlain, previewSource: () => scripted(MORE_LEAVING) });
    send(request());
    await flush();
    expect(app().querySelector('.preview-line.jp-alert-danger')).not.toBeNull();
    expect(approveBtn()?.textContent).toBe('Approve');
    expect(approveBtn()?.className).toBe('primary jp-btn jp-btn-primary jp-btn-lg');
  });

  it('a run with no red line leaves a plain window plain', async () => {
    start(PREVIEW_ON, { render: asPlain, previewSource: () => scripted(okRun([['native', -(10n ** 17n)]])) });
    send(request());
    await flush();
    expect(app().querySelector('.preview-card')).not.toBeNull();
    expect(row()?.getAttribute('data-form')).toBe('plain');
    expect(approveBtn()?.textContent).toBe('Approve');
  });
});

describe('the queue: each request gets its own form; the places are the same', () => {
  it('a plain request, then a red one, then a plain one in the same window; "2 of 3" as before', () => {
    start(ON);
    const forms: (string | null | undefined)[] = [];
    const shapes: string[] = [];
    for (const [i, r] of [coinSend({ position: 1, queued: 3 }), unknownProgram({ position: 2, queued: 3 }), coinSend({ position: 3, queued: 3 })].entries()) {
      send(r);
      forms.push(row()?.getAttribute('data-form'));
      shapes.push([...(row()?.children ?? [])].map((b) => b.getAttribute('data-action')).join(','));
      expect(app().querySelector('.queue-pill')?.textContent).toBe(`Request ${i + 1} of 3`);
    }
    expect(forms).toEqual(['plain', 'red', 'plain']);
    expect(shapes).toEqual(['reject,approve', 'reject,approve', 'reject,approve']);
    // The plain one replaced an unanswered red one: that one was rejected first (as before).
    expect(results().map((x) => x.approved)).toEqual([false, false]);
  });
});

describe('the automatic-approvals window ("Don’t allow" main and "Allow anyway" when it has a red line)', () => {
  const P = validateAutoApprovePolicy(policyJson());
  if (!P.ok) throw new Error('fixture policy is invalid');
  const red = JSON.parse(JSON.stringify(P.policy)) as Record<string, unknown>;
  const plainPolicy = JSON.parse(JSON.stringify(red).replace(/"addressArgs":"any"/gu, '"addressArgs":"self-or-listed"')) as Record<string, unknown>;
  const idOf = (pol: Record<string, unknown>) => {
    const v = validateAutoApprovePolicy(pol);
    if (!v.ok) throw new Error('invalid');
    return policyId(v.policy);
  };
  const consent = (pol: Record<string, unknown>, over: Record<string, unknown> = {}): Req => ({ v: 1, t: 'hana:consent-request', id: newRequestId(), appName: 'Partner App', parentOrigin: PARTNER, policy: pol, policyId: idOf(pol), expiresAtMs: T0 + 3_600_000, position: 1, queued: 1, ...over });

  it('a red line (a rule that can send to anyone): "Don’t allow" main, "Allow anyway" outlined, described by the whole red line', () => {
    start(ON);
    const m = consent(red);
    send(m);
    expect(redInView()).toBe(true);
    expect(row()?.getAttribute('data-form')).toBe('red');
    expect(rejectBtn()?.textContent).toBe('Don’t allow');
    expect(rejectBtn()?.className).toBe('secondary jp-btn jp-btn-primary jp-btn-lg');
    expect(approveBtn()?.textContent).toBe('Allow anyway');
    expect(approveBtn()?.className).toBe('primary jp-btn jp-btn-secondary jp-btn-lg');
    expect(approveBtn()?.getAttribute('aria-describedby')).toBe(`${RED_REASON_ID} guard-hint`);
    expect(document.getElementById(RED_REASON_ID)?.textContent).toBe('Some actions below can send your money or tokens to anyone. Allow this only if you trust this app completely.');
    expect(app().querySelector('div.consent')?.getAttribute('data-red')).toBe('true');
    // The answer is as before.
    arm();
    click(approveBtn());
    expect(results()).toEqual([{ v: 1, t: 'hana:consent-result', id: m.id, allowed: true, digest: consentDigest({ id: m.id, policyId: m.policyId as string, parentOrigin: PARTNER, expiresAtMs: m.expiresAtMs as number }) }]);
  });

  it('no red line: "Don’t allow" / "Allow" as before', () => {
    start(ON);
    send(consent(plainPolicy));
    expect(redInView()).toBe(false);
    expect(row()?.getAttribute('data-form')).toBe('plain');
    expect(approveBtn()?.textContent).toBe('Allow');
    expect(approveBtn()?.className).toBe('primary jp-btn jp-btn-primary jp-btn-lg');
    expect(app().textContent).not.toMatch(/anyway/iu);
  });

  it('a policy the window couldn’t check: "Don’t allow" alone, in the main look', () => {
    start(ON);
    const m = consent(plainPolicy, { policyId: 'a'.repeat(64) });
    send(m);
    expect(approveBtn()).toBeNull();
    expect(rejectBtn()?.textContent).toBe('Don’t allow');
    expect(rejectBtn()?.classList.contains('jp-btn-primary')).toBe(true);
    click(rejectBtn());
    expect(results()[0]).toMatchObject({ t: 'hana:consent-result', id: m.id, allowed: false });
  });

  it('a renderer that sets no mark: red (fail closed); one that fails: the refusal, "Don’t allow" alone, main', () => {
    start(ON, {
      renderConsentScreen: (d, v) => {
        const el = renderConsent(d, v);
        el.removeAttribute('data-red');
        return el;
      },
    });
    send(consent(plainPolicy));
    expect(approveBtn()?.textContent).toBe('Allow anyway');
    start(ON, {
      renderConsentScreen: () => {
        throw new Error('broken');
      },
    });
    send(consent(plainPolicy));
    expect(approveBtn()).toBeNull();
    expect(rejectBtn()?.classList.contains('jp-btn-primary')).toBe(true);
  });

  it('switch off: "Don’t allow" / "Allow" on a red policy too, as before', () => {
    start(OFF);
    send(consent(red));
    expect(approveBtn()?.textContent).toBe('Allow');
    expect(rejectBtn()?.className).toBe('secondary jp-btn jp-btn-secondary jp-btn-lg');
    expect(app().innerHTML).not.toMatch(/\bdata-(?:form|action|red)=|anyway/u);
  });
});
