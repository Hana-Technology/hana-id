// @vitest-environment happy-dom
// D1056 (simpler approvals, piece 7): the line for queued requests, behind the build's switch (`HanaEnv.queueLine`,
// manifest `approvalWindow.queueLine`, on in sandbox-dev's manifest only, D1070). Held here, through the real
// approval page: the switch off is byte for byte the page before piece 7 (golden HTML), the words, the element (the header's last row, plain text, no
// control), nothing hidden (the request's view, its red mark and the buttons are the same with the line on or off,
// piece 3's switch on or off), nothing moves after the window is drawn, the guard unchanged in a queue, a request the
// window can't read or show, a fault while building the line, the automatic-approvals window untouched, and the
// screen between two requests.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { type PreviewRun, type PreviewSource } from '@hana-id/core/evm-preview';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GUARD_DELAY_MS } from '../../src/auth/approve-guard.ts';
import { ANSWERED_BACK, ANSWER_WAIT_MS, KEEP_OPEN_MS, NOT_APPROVED_TEXT, QUEUE_LINE_TEXT, STILL_CHECKING_TEXT, queueLineParts, startApprovePage } from '../../src/auth/approve-page.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { ENV, FakeWindow, type RemoteWindow, asWindow, flush, remoteWindow, resetDom } from './helpers.ts';
import { onGoldenDevice } from './golden-device.ts';
import { withoutLogos } from './without-logos.ts';
import { jargonWatch } from './plain-words.ts';
import { FIXTURES, SPONSOR_ENV, SPONSOR_NOW_MS, coinSend, evmTx, unknownProgram } from './reject-first-fixtures.ts';
import { PLACES, VARIANTS, answeredScreens, consentAt, drawWindow, keptWhole, placeName, queueSources, queueWindows, sha256 } from './queue-line-golden.ts';

const T0 = 1_800_000_000_000;
const ON: HanaEnv = Object.freeze({ ...ENV, queueLine: true as const });
const OFF: HanaEnv = ENV;
const plain = jargonWatch();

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
const header = () => document.querySelector<HTMLElement>('header.app');
const line = () => document.querySelector<HTMLElement>('p.queue-line');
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
/** The page's HTML without the queue line: what the window would be with the switch off. */
const withoutLine = (html: string) => html.replace(/<p class="queue-line">.*?<\/p>/u, '');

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

describe('the words (the Tech Lead’s wording of 2026-12-14, D1056)', () => {
  it('exactly these, frozen', () => {
    expect(QUEUE_LINE_TEXT.next).toBe('New request.');
    expect(QUEUE_LINE_TEXT.more(1)).toBe('1 more after this.');
    expect(QUEUE_LINE_TEXT.more(2)).toBe('2 more after this.');
    expect(QUEUE_LINE_TEXT.loading).toBe('Loading the request…');
    expect(Object.isFrozen(QUEUE_LINE_TEXT)).toBe(true);
  });

  const table: [number, number, string | null][] = [
    [1, 1, null],
    [1, 2, '1 more after this.'],
    [1, 3, '2 more after this.'],
    [2, 3, 'New request. 1 more after this.'],
    [2, 2, 'New request.'],
    [3, 3, 'New request.'],
    [1, 1000, '999 more after this.'],
    [1000, 1000, 'New request.'],
    [5, 105, 'New request. 100 more after this.'],
  ];
  for (const [position, queued, words] of table) {
    it(`${position} of ${queued}: ${words ?? 'no line'}`, () => {
      const parts = queueLineParts(position, queued);
      expect([parts.next, parts.more].filter(Boolean).join(' ') || null).toBe(words);
      start(ON);
      send(coinSend({ position, queued }));
      expect(line()?.textContent ?? null).toBe(words);
      // "New request." in bold, its own element; the count a plain text node after it.
      expect(line()?.querySelector('strong')?.textContent ?? null).toBe(position > 1 ? 'New request.' : null);
      // The pill is as before, before the line.
      if (position > 1 || queued > 1) expect(header()?.querySelector('.queue-pill')?.textContent).toBe(`Request ${position} of ${queued}`);
      else expect(header()?.querySelector('.queue-pill')).toBeNull();
      plain(app());
    });
  }
});

describe('the element: the header’s last row, a plain paragraph', () => {
  it('a `p`, the last child of the header, after the pill; no button, link, focus, role or live region', () => {
    start(ON);
    send(unknownProgram({ position: 2, queued: 3 }));
    const el = line() as HTMLElement;
    expect(el.tagName).toBe('P');
    expect(el.parentElement).toBe(header());
    expect(header()?.lastElementChild).toBe(el);
    expect(el.previousElementSibling?.classList.contains('queue-pill')).toBe(true);
    expect(el.querySelector('button, a, input, [tabindex], [role], [aria-live]')).toBeNull();
    for (const a of ['tabindex', 'role', 'aria-live', 'aria-hidden', 'id', 'style']) expect(el.hasAttribute(a), a).toBe(false);
    expect([...el.childNodes].map((n) => n.nodeName)).toEqual(['STRONG', '#text', '#text']);
    expect(el.closest('.request, .decide-group, .actions, .jp-alert, .danger-box, details')).toBeNull();
    // The request's view, the red box and the buttons hold no part of it.
    expect(document.querySelector('.request')?.textContent).not.toContain('more after this');
    expect(document.querySelectorAll('p.queue-line')).toHaveLength(1);
  });

  for (const v of VARIANTS) {
    it(`${v.name}: still the header's last child, after the pill; nothing else in the header changed`, () => {
      start(ON);
      send(coinSend({ ...v.over, position: 2, queued: 3 }));
      expect(header()?.lastElementChild).toBe(line());
      expect(line()?.previousElementSibling?.classList.contains('queue-pill')).toBe(true);
      expect(line()?.textContent).toBe('New request. 1 more after this.');
      plain(app());
    });
  }

  it('a lone request: no line; the header as before', () => {
    start(ON);
    send(coinSend());
    expect(line()).toBeNull();
    expect(header()?.className).toBe('app app-head');
  });
});

// Every window drawn in the golden file's zone and language, whatever the machine's (golden-device.ts).
onGoldenDevice();

/** The golden file (happy-dom replaces `URL`: the path from node's own helpers). */
const GOLDEN_PATH = fileURLToPath(import.meta.url).replace(/queue-line\.test\.ts$/u, 'queue-line-golden.json');
const GOLDEN = JSON.parse(readFileSync(GOLDEN_PATH, 'utf8')) as { whole: Record<string, string>; sha256: Record<string, string> };
const goldenNames = () => [...Object.keys(GOLDEN.whole), ...Object.keys(GOLDEN.sha256)].sort();
const matchesGolden = (name: string, drawn: string, html = withoutLogos(drawn)) => (keptWhole(name) ? expect(html, name).toBe(GOLDEN.whole[name]) : expect(sha256(html), name).toBe(GOLDEN.sha256[name]));

describe('switch off: byte for byte the page before piece 7 (golden HTML written from next @ 440e7c9b)', () => {
  let now: Record<string, string> | null = null;
  const today = () => (now ??= { ...queueWindows(), ...answeredScreens() });

  it('the golden file holds every fixture at every place, the automatic-approvals window and the answered screens; none says the line', () => {
    const expected = [...FIXTURES.map((f) => f.name), ...VARIANTS.map((v) => v.name), 'consent'].flatMap((n) => PLACES.map((p) => placeName(n, p)));
    expect(goldenNames().filter((n) => !n.startsWith('answered: '))).toEqual(expected.sort());
    expect(goldenNames().filter((n) => n.startsWith('answered: '))).toHaveLength(PLACES.length * 5);
    for (const [name, html] of Object.entries(GOLDEN.whole)) expect(html, name).not.toMatch(/queue-line|more after this|New request\./u);
    expect(Object.keys(today()).sort()).toEqual(goldenNames());
  });

  it('every window and every answered screen, as the golden file has it', () => {
    for (const [name, html] of Object.entries(today())) matchesGolden(name, html);
  });

  it('`queueLine` absent and the env as it is: the same page as the golden file (the switch is the only way in)', () => {
    expect(OFF).not.toHaveProperty('queueLine');
    const m = coinSend({ id: 'f'.repeat(32), position: 2, queued: 3 });
    matchesGolden(placeName(FIXTURES[0]!.name, [2, 3]), drawWindow(m, { over: { queueLine: undefined } }));
  });
});

describe('switch on: nothing hidden (the request’s view, its red mark and the buttons are the same)', () => {
  for (const rejectMainOnRed of [undefined, true] as const) {
    // One test per fixture (its windows at every place, drawn with the switch off and on): all of them in one test
    // took over 2 s on a CI runner.
    it.each(queueSources())(`every fixture at every place, piece 3’s switch ${rejectMainOnRed ? 'on' : 'off'}: the page without the line is the page with the switch off: %s`, (source) => {
      const over = rejectMainOnRed ? { rejectMainOnRed } : {};
      const off = queueWindows(over, source);
      const on = queueWindows({ ...over, queueLine: true }, source);
      expect(Object.keys(on)).toEqual(PLACES.map((p) => placeName(source, p)));
      for (const [name, html] of Object.entries(on)) {
        const queued = !name.endsWith(' @ 1 of 1') && !name.startsWith('consent @ ');
        expect(html.includes('class="queue-line"'), name).toBe(queued);
        expect(withoutLine(html), name).toBe(off[name]);
      }
    });
  }

  it('the `data-red` mark and the decision row’s form are the same with the line on and off (piece 3 on)', () => {
    for (const f of FIXTURES) {
      const forms: (string | null)[][] = [];
      for (const env of [{ ...ENV, rejectMainOnRed: true as const }, { ...ENV, rejectMainOnRed: true as const, queueLine: true as const }]) {
        resetDom();
        vi.setSystemTime(f.sponsor ? SPONSOR_NOW_MS : T0);
        start((f.sponsor ? { ...env, ...SPONSOR_ENV } : env) as HanaEnv);
        const m = f.make();
        m.position = 2;
        m.queued = 3;
        send(m);
        forms.push([document.querySelector('[data-red]')?.getAttribute('data-red') ?? null, row()?.getAttribute('data-form') ?? null, approveBtn()?.textContent ?? null, approveBtn()?.className ?? null]);
      }
      expect(forms[1], f.name).toEqual(forms[0]);
      expect(forms[0]?.[1], f.name).toBe(f.red ? 'red' : 'plain');
    }
  });
});

describe('switch on: nothing moves once the window is drawn', () => {
  const ME = '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23';
  const FEE = 42_000_000_000_000n;
  const run: PreviewRun = { kind: 'ok', permissions: [], items: [], counts: [], baseBlock: 1000n, gasUsed: 42_000n, feePaidWei: FEE, deltas: [{ asset: { kind: 'native' }, before: 10n ** 18n, after: 10n ** 18n - FEE - 10n ** 17n }] };
  const source: PreviewSource = { name: 'scripted', run: () => Promise.resolve(run) };
  const PREVIEW_ON: HanaEnv = Object.freeze({ ...ON, rejectMainOnRed: true as const, evmPreview: Object.freeze({ '84532': Object.freeze({ rpc: 'https://preview-a.example', rpcFallback: 'https://preview-b.example.net' }) }) });

  it('the header sees no change through the guard’s second, the arming gesture, the hint, a blur and focus, and a test run', async () => {
    start(PREVIEW_ON, { previewSource: () => source });
    send(evmTx({ chainId: '0x14a34', to: '0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD', value: '0x16345785d8a0000', data: '0xdeadbeef' }, { address: ME, context: { chainId: 84532 }, position: 2, queued: 3 }));
    const head = header() as HTMLElement;
    const before = head.outerHTML;
    expect(line()?.textContent).toBe('New request. 1 more after this.');
    const seen = new MutationObserver(() => undefined);
    seen.observe(head, { subtree: true, childList: true, attributes: true, characterData: true });
    vi.advanceTimersByTime(GUARD_DELAY_MS / 2);
    win.dispatch('blur');
    win.dispatch('focus');
    vi.advanceTimersByTime(GUARD_DELAY_MS);
    win.dispatch('pointermove', { pointerType: 'mouse', movementX: 3, movementY: 1 });
    // The test run: its rows land and the guard restarts (onAdded).
    await flush();
    expect(app().querySelector('.preview-card, .preview-line')).not.toBeNull();
    arm();
    expect(approveBtn()?.disabled).toBe(false);
    expect(seen.takeRecords()).toEqual([]);
    seen.disconnect();
    expect(header()).toBe(head);
    expect(head.outerHTML).toBe(before);
  });
});

describe('switch on: the guard in a queue (approve-guard.ts untouched)', () => {
  it('held for its second, a click in place never approves, armed, approved; the next request resets it and says "New request."', () => {
    start(ON);
    const first = coinSend({ position: 1, queued: 3 });
    send(first);
    expect(line()?.textContent).toBe('2 more after this.');
    const firstOk = approveBtn() as HTMLButtonElement;
    expect(firstOk.disabled).toBe(true);
    click(firstOk);
    expect(results()).toEqual([]);
    vi.advanceTimersByTime(GUARD_DELAY_MS);
    // The click that arms it does not approve.
    click(firstOk);
    expect(results()).toEqual([]);
    arm();
    click(firstOk);
    expect(results()).toEqual([expect.objectContaining({ id: first.id, approved: true })]);
    // The vault sends the next one: a fresh guard, "New request.".
    const second = unknownProgram({ position: 2, queued: 3 });
    send(second);
    expect(line()?.textContent).toBe('New request. 1 more after this.');
    const secondOk = approveBtn() as HTMLButtonElement;
    expect(secondOk).not.toBe(firstOk);
    expect(secondOk.disabled).toBe(true);
    // A press on the first request's button answers nothing.
    click(firstOk);
    click(secondOk);
    expect(results()).toHaveLength(1);
    click(rejectBtn());
    expect(results()[1]).toMatchObject({ id: second.id, approved: false });
    const third = coinSend({ position: 3, queued: 3 });
    send(third);
    expect(line()?.textContent).toBe('New request.');
    expect(approveBtn()?.disabled).toBe(true);
    arm();
    click(approveBtn());
    expect(results().map((r) => [r.id, r.approved])).toEqual([
      [first.id, true],
      [second.id, false],
      [third.id, true],
    ]);
  });
});

describe('switch on: a request the window can’t read, or can’t show', () => {
  it('can’t read: the line is there; Reject alone', () => {
    start(ON);
    const m = FIXTURES.find((f) => f.unreadable)!.make();
    m.position = 2;
    m.queued = 3;
    send(m);
    expect(app().textContent).toContain('can’t read this request');
    expect(line()?.textContent).toBe('New request. 1 more after this.');
    expect(row()?.children).toHaveLength(1);
  });

  it('can’t show (the renderer fails): the line is there; Reject alone', () => {
    start(ON, {
      render: () => {
        throw new Error('broken');
      },
    });
    send(coinSend({ position: 1, queued: 2 }));
    expect(app().textContent).toContain('The request could not be shown.');
    expect(line()?.textContent).toBe('1 more after this.');
    expect(approveBtn()).toBeNull();
    expect(rejectBtn()?.textContent).toBe('Reject');
  });
});

describe('switch on: a fault while building the line shows the refusal, never the previous screen', () => {
  it('the refusal and Reject alone, which answers; the earlier request is gone', () => {
    start(ON);
    send(coinSend({ position: 1, queued: 1 }));
    const earlier = approveBtn();
    const real = document.createTextNode.bind(document);
    const s = vi.spyOn(document, 'createTextNode').mockImplementation((t: string) => {
      if (/more after this/u.test(t)) throw new Error('fault');
      return real(t);
    });
    const m = coinSend({ position: 2, queued: 3 });
    try {
      send(m);
    } finally {
      s.mockRestore();
    }
    expect(app().textContent).toContain('The request could not be shown.');
    expect(approveBtn()).toBeNull();
    expect(app().contains(earlier)).toBe(false);
    click(rejectBtn());
    expect(results().at(-1)).toMatchObject({ id: m.id, approved: false });
  });
});

describe('switch on: the automatic-approvals window is not touched (piece 5’s)', () => {
  it('no line at any place; its windows and answered screens as the golden file has them', () => {
    // Only this window's own (the other fixtures' windows are drawn above, one test each).
    const windows = queueWindows({ queueLine: true }, 'consent');
    expect(Object.keys(windows)).toEqual(PLACES.map((p) => placeName('consent', p)));
    const answered = Object.entries(answeredScreens({ queueLine: true })).filter(([name]) => name.startsWith('answered: automatic approvals'));
    expect(answered).toHaveLength(PLACES.length * 2);
    for (const [name, html] of [...Object.entries(windows), ...answered]) {
      expect(html, name).not.toContain('queue-line');
      matchesGolden(name, html);
    }
  });
});

describe('switch on: the screen between two requests', () => {
  const screen = (msg: Record<string, unknown>, answer: 'approve' | 'reject') => {
    start(ON);
    send(msg);
    if (answer === 'approve') {
      arm();
      click(approveBtn());
    } else click(rejectBtn());
    return app().querySelector('section.answered') as HTMLElement;
  };

  it('Approve with more waiting: "Approved", "Loading the request…", the countdown and Close now; no "Go back to", no "it’ll appear here"', () => {
    const el = screen(coinSend({ position: 1, queued: 3 }), 'approve');
    expect(el.querySelector('h1')?.textContent).toBe('Approved');
    const status = el.querySelector('[role="status"]') as HTMLElement;
    expect([...status.querySelectorAll('p')].map((p) => [p.className, p.textContent])).toEqual([['muted', 'Loading the request…']]);
    expect(el.textContent).not.toContain(ANSWERED_BACK.request[0].trim());
    expect(el.textContent).not.toContain('it’ll appear here');
    expect(el.querySelector('.countdown')?.textContent).toBe('Closing in 15 s');
    plain(el);
  });

  it('Reject with more waiting: "Nothing was sent or approved." then "Loading the request…"', () => {
    const el = screen(unknownProgram({ position: 2, queued: 3 }), 'reject');
    expect(el.querySelector('h1')?.textContent).toBe('Rejected');
    expect([...el.querySelectorAll('[role="status"] p')].map((p) => p.textContent)).toEqual(['Nothing was sent or approved.', 'Loading the request…']);
    plain(el);
  });

  it('Close now keeps its 1 s rule; nothing arriving still closes the window after 15 s', () => {
    screen(coinSend({ position: 1, queued: 2 }), 'approve');
    const closeNow = document.getElementById('approve-close') as HTMLButtonElement;
    click(closeNow);
    expect(win.closed).toBe(false);
    vi.advanceTimersByTime(KEEP_OPEN_MS);
    expect(win.closed).toBe(true);
  });

  it('the next request replaces it at once, with "New request."', () => {
    screen(coinSend({ position: 1, queued: 2 }), 'approve');
    send(coinSend({ position: 2, queued: 2 }));
    expect(app().querySelector('section.answered')).toBeNull();
    expect(line()?.textContent).toBe('New request.');
  });

  it('the last of a queue and a lone request: today’s screens', () => {
    for (const [p, q] of [
      [3, 3],
      [1, 1],
    ]) {
      const ok = screen(coinSend({ position: p, queued: q }), 'approve');
      expect([...ok.querySelectorAll('[role="status"] p')].map((x) => x.textContent)).toEqual(['Go back to Partner App.', 'If it needs another approval, it’ll appear here.']);
      const no = screen(coinSend({ position: p, queued: q }), 'reject');
      expect([...no.querySelectorAll('[role="status"] p')].map((x) => x.textContent)).toEqual(['Nothing was sent or approved.']);
    }
  });

  it('the automatic-approvals window with more waiting: today’s screens (piece 5’s)', () => {
    const ok = screen(consentAt(1, 3), 'approve');
    expect(ok.textContent).toContain('You can go back to');
    expect(ok.textContent).not.toContain('Loading the request…');
    const no = screen(consentAt(1, 3), 'reject');
    expect(no.textContent).not.toContain('Loading the request…');
  });

  it('switch off with more waiting: today’s screens', () => {
    start(OFF);
    send(coinSend({ position: 1, queued: 3 }));
    arm();
    click(approveBtn());
    expect(app().textContent).toContain('Go back to Partner App.');
    expect(app().textContent).not.toContain('Loading the request…');
  });
});

describe('switch on, a vault that gives its word (D1054, D1055): the queue line and the screen between two requests', () => {
  /** Approve on a request with more waiting, from a vault that said it confirms; the window then waits for its word. */
  const pressed = (msg: Record<string, unknown>) => {
    start(ON);
    send(msg);
    send({ v: 1, t: 'hana:approve-confirms' });
    arm();
    click(approveBtn());
    expect(page!.state).toBe('answering');
  };
  const answered = (id: unknown, outcome: string) => send({ v: 1, t: 'hana:approve-answered', id, outcome });
  const heading = () => app().querySelector('h1')?.textContent ?? '';
  const statusLines = () => [...app().querySelectorAll('[role="status"] p')].map((p) => p.textContent);

  it('the word "approved" → "Approved" with "Loading the request…" (no "Go back to"); then the next request with "New request."', () => {
    const first = coinSend({ position: 1, queued: 2 });
    pressed(first);
    expect(app().querySelector('section.answered')).toBeNull();
    answered(first.id, 'approved');
    expect(heading()).toBe('Approved');
    expect(statusLines()).toEqual([QUEUE_LINE_TEXT.loading]);
    send(coinSend({ position: 2, queued: 2 }));
    expect(app().querySelector('section.answered')).toBeNull();
    expect(line()?.textContent).toBe('New request.');
  });

  it('a silent vault with more waiting: "Still checking. See {App}." (no loading line, no "Go back to"); its later word → "Approved" and the loading line; then the next request', () => {
    const first = coinSend({ position: 1, queued: 3 });
    pressed(first);
    vi.advanceTimersByTime(ANSWER_WAIT_MS);
    expect(heading()).toBe(STILL_CHECKING_TEXT.heading);
    expect(app().textContent).not.toContain(QUEUE_LINE_TEXT.loading);
    expect(app().textContent).not.toContain(ANSWERED_BACK.request[0].trim());
    // The vault wakes: its word for the first, then (as it always sends them) the next request.
    answered(first.id, 'approved');
    expect(heading()).toBe('Approved');
    expect(statusLines()).toEqual([QUEUE_LINE_TEXT.loading]);
    send(coinSend({ position: 2, queued: 3 }));
    expect(line()?.textContent).toBe('New request. 1 more after this.');
    expect(page!.state).not.toBe('answering');
  });

  it('the next request arriving while "Still checking" shows (no word yet) replaces it; a late word for the first then changes nothing', () => {
    const first = coinSend({ position: 1, queued: 2 });
    pressed(first);
    vi.advanceTimersByTime(ANSWER_WAIT_MS);
    expect(heading()).toBe(STILL_CHECKING_TEXT.heading);
    send(coinSend({ position: 2, queued: 2 }));
    expect(app().querySelector('section.answered')).toBeNull();
    expect(line()?.textContent).toBe('New request.');
    answered(first.id, 'approved');
    expect(app().querySelector('section.answered')).toBeNull();
    expect(approveBtn()).not.toBeNull();
  });

  it('the vault’s "rejected" with more waiting: "Not approved" with its own line only (no loading line); the next request replaces it', () => {
    const first = coinSend({ position: 1, queued: 2 });
    pressed(first);
    answered(first.id, 'rejected');
    expect(heading()).toBe(NOT_APPROVED_TEXT.heading);
    expect(statusLines()).toEqual([NOT_APPROVED_TEXT.line]);
    send(coinSend({ position: 2, queued: 2 }));
    expect(line()?.textContent).toBe('New request.');
  });

  it('Close now on "Still checking" with more waiting: its 1 s rule, then bye and close (the vault queues again a request that crossed it)', () => {
    const first = coinSend({ position: 1, queued: 2 });
    pressed(first);
    vi.advanceTimersByTime(ANSWER_WAIT_MS);
    const closeNow = document.getElementById('approve-close') as HTMLButtonElement;
    click(closeNow);
    expect(win.closed).toBe(false);
    vi.advanceTimersByTime(GUARD_DELAY_MS);
    click(closeNow);
    expect(win.closed).toBe(true);
    expect(vault.postMessage.mock.calls.map((c) => (c[0] as { t: string }).t)).toContain('hana:approve-bye');
  });
});
