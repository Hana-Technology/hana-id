// D990: the sign-in card (signin-card.ts) over the real Launcher, with manual timers: what it draws in each phase, what
// the page is told (fixed words only), the slow words at 20 s, the ready words for 3 s, the failure cards and their tap,
// and a newer sign-in's card never hidden behind an older one's.
import { describe, expect, it } from 'vitest';
import type { EarlyLine } from '@hana-id/core';
import { Launcher, type LauncherCard, type LauncherView } from '../../src/vault/launcher.ts';
import type { Timers } from '../../src/vault/runtime.ts';
import { CARD_COPIED_MS, CARD_COPY_MARK, CARD_FAILED_MS, CARD_FAILED_TICK_MS, CARD_LINES_MARK, CARD_READY_MS, CARD_SLOW_MS, CARD_TEXT, SigninCard, cardCopiedSpoken, cardCopyLabel } from '../../src/vault/signin-card.ts';

class ManualTimers implements Timers {
  now = 0;
  private seq = 0;
  private readonly due = new Map<number, { at: number; fn: () => void }>();
  setTimeout(fn: () => void, ms: number): unknown {
    const id = ++this.seq;
    this.due.set(id, { at: this.now + ms, fn });
    return id;
  }
  clearTimeout(h: unknown): void {
    this.due.delete(h as number);
  }
  /** The clock jumps by `ms` and each timer that is due fires ONCE (one it arms meanwhile waits for the next call). */
  advance(ms: number): void {
    this.now += ms;
    for (const [id, t] of [...this.due].sort((a, b) => a[1].at - b[1].at)) {
      if (t.at <= this.now && this.due.delete(id)) t.fn();
    }
  }
  /** `ms` of running time, a second at a time: what a page on show gives its timers. */
  run(ms: number): void {
    for (let left = ms; left > 0; left -= 1000) this.advance(Math.min(left, 1000));
  }
  get pending(): number {
    return this.due.size;
  }
}

function make() {
  const timers = new ManualTimers();
  let shown: { label: string; card: LauncherCard | null; click: (() => void) | null } | null = null;
  const view: LauncherView = {
    show: (label, click, card) => {
      shown = { label, card: card ?? null, click };
      if (card?.lines?.some((l) => l.copy)) calls.owed.push('draw');
    },
    hide: () => {
      shown = null;
    },
  };
  const ui: { launcher: string; label: string; clickable: boolean }[] = [];
  const launcher = new Launcher(view, (u) => ui.push(u), timers);
  /** `owed`: what the cards told the vault's store about the copy warning they owe, in order, with the launcher's draws of a copy control (`draw`). */
  const calls = { retry: 0, drawn: 0, marks: [] as string[], copyDrawn: [] as string[], owed: [] as string[] };
  /** The vault document's visibility (a frame's follows its tab). */
  const page = { visible: true };
  const newCard = () =>
    new SigninCard(launcher, timers, {
      retry: () => void (calls.retry += 1),
      drawn: () => void (calls.drawn += 1),
      copyDrawn: (chains) => void calls.copyDrawn.push(chains.join(',')),
      copyOwed: () => {
        calls.owed.push('open');
        return { confirmed: () => void calls.owed.push('confirmed'), ended: () => void calls.owed.push('ended'), tapped: () => void calls.owed.push('tapped') };
      },
      mark: (n) => void calls.marks.push(n),
      visible: () => page.visible,
    });
  return { timers, launcher, ui, calls, page, newCard, shown: () => shown };
}

const LINES: EarlyLine[] = [
  { chain: 'stellar', short: 'GDQP2…7XKA' },
  { chain: 'evm', short: '0x3623…fE72' },
  { chain: 'near', short: '3f2a…9c01' },
];

describe('SigninCard', () => {
  it('draws nothing before the window has left, even with lines offered', () => {
    const m = make();
    const c = m.newCard();
    c.port().lines({ lines: LINES, ready: false });
    expect(m.shown()).toBeNull();
    expect(m.calls.drawn).toBe(0);
    expect(m.ui).toEqual([]);
  });

  it('a returning wallet: “Loading your wallet…”, then its lines with “Still loading”, then the key’s own; ready 3 s; then hidden', () => {
    const m = make();
    const c = m.newCard();
    c.left('found');
    expect(m.shown()).toEqual({ label: CARD_TEXT.loading, card: { state: 'loading', heading: CARD_TEXT.loading }, click: null });
    c.port().lines({ lines: LINES, ready: false });
    const lines = m.shown()!.card!.lines!;
    expect(lines.map((l) => [l.chain, l.name, l.short, l.mark])).toEqual([
      ['stellar', 'Stellar', 'GDQP2…7XKA', CARD_TEXT.stillLoading],
      ['evm', 'Ethereum-style', '0x3623…fE72', CARD_TEXT.stillLoading],
      ['near', 'NEAR', '3f2a…9c01', CARD_TEXT.stillLoading],
    ]);
    expect(lines[1]!.spoken).toBe('Ethereum-style address starting 0x3623, ending fE72, still loading');
    expect(m.calls.drawn).toBe(1);
    expect(m.calls.marks).toEqual([CARD_LINES_MARK]);
    c.port().lines({ lines: LINES, ready: true });
    expect(m.shown()!.card!.lines!.every((l) => l.mark === null)).toBe(true);
    c.succeeded();
    expect(m.shown()!.card).toMatchObject({ state: 'ready', heading: CARD_TEXT.ready });
    expect(m.shown()!.card!.lines!.map((l) => l.short)).toEqual(LINES.map((l) => l.short));
    m.timers.advance(CARD_READY_MS - 1);
    expect(m.shown()!.label).toBe(CARD_TEXT.ready);
    m.timers.advance(1);
    expect(m.shown()).toBeNull();
    // The page was told fixed words only, never a line.
    expect(m.ui.map((u) => u.label)).toEqual([CARD_TEXT.loading, CARD_TEXT.ready, '']);
    expect(m.ui.every((u) => !u.clickable)).toBe(true);
  });

  it('lines taken away (a discard, or the key’s own not held) go back to the words', () => {
    const m = make();
    const c = m.newCard();
    c.left('found');
    c.port().lines({ lines: LINES, ready: false });
    c.port().lines(null);
    expect(m.shown()!.card).toEqual({ state: 'loading', heading: CARD_TEXT.loading });
    c.succeeded();
    expect(m.shown()!.card).toEqual({ state: 'ready', heading: CARD_TEXT.ready });
  });

  it('a first sign-in: “Creating your wallet…” in the frame; the page is told “Loading your wallet…”', () => {
    const m = make();
    const c = m.newCard();
    c.left('new');
    expect(m.shown()!.card).toEqual({ state: 'creating', heading: CARD_TEXT.creating });
    expect(m.ui.at(-1)!.label).toBe(CARD_TEXT.loading);
  });

  it(`slow: after ${CARD_SLOW_MS / 1000} s the slow words over the same lines; the ready words still come`, () => {
    const m = make();
    const c = m.newCard();
    c.left('found');
    c.port().lines({ lines: LINES, ready: false });
    m.timers.advance(CARD_SLOW_MS - 1);
    expect(m.shown()!.card!.state).toBe('loading');
    m.timers.advance(1);
    const slow = m.shown()!;
    expect(slow.label).toBe(CARD_TEXT.slow);
    expect(slow.click).toBeNull();
    expect(slow.card).toMatchObject({ state: 'slow', heading: CARD_TEXT.slowWithLines });
    expect(slow.card!.lines!.map((l) => [l.short, l.mark])).toEqual(LINES.map((l) => [l.short, CARD_TEXT.stillLoading]));
    // The page is told the whole sentence, never a line.
    expect(m.ui.at(-1)).toEqual({ launcher: 'show', label: CARD_TEXT.slow, clickable: false });
    c.succeeded();
    expect(m.shown()!.label).toBe(CARD_TEXT.ready);
  });

  it('slow without lines: the whole sentence as the heading', () => {
    const m = make();
    const c = m.newCard();
    c.left('found');
    m.timers.advance(CARD_SLOW_MS);
    expect(m.shown()).toEqual({ label: CARD_TEXT.slow, card: { state: 'slow', heading: CARD_TEXT.slow }, click: null });
  });

  it('a failure: “Sign-in didn’t finish. Tap to try again.”, clickable; the tap takes it away and asks for a fresh sign-in, once', () => {
    const m = make();
    const c = m.newCard();
    c.left('found');
    c.failed('internal');
    expect(m.shown()!.card).toEqual({ state: 'failed', heading: CARD_TEXT.failed });
    // The page is told the shorter fixed words (partner pages mirror the label); the frame draws the whole sentence.
    expect(m.ui.at(-1)).toEqual({ launcher: 'show', label: CARD_TEXT.failedLabel, clickable: true });
    // Nothing opens by itself, however long it waits.
    m.timers.run(CARD_FAILED_MS - 1);
    expect(m.calls.retry).toBe(0);
    m.shown()!.click!();
    expect(m.calls.retry).toBe(1);
    expect(m.shown()).toBeNull();
  });

  it('the safety stop: heading and button only (“Sign-in stopped”, “Sign in again”); the tap asks for a fresh sign-in', () => {
    const m = make();
    const c = m.newCard();
    c.left('found');
    c.port().lines({ lines: LINES, ready: false });
    c.failed('wallet_check_failed');
    expect(m.shown()!.card).toEqual({ state: 'stopped', heading: CARD_TEXT.stopped, button: CARD_TEXT.stoppedButton });
    expect(m.ui.at(-1)!.label).toBe(CARD_TEXT.stopped);
    m.shown()!.click!();
    expect(m.calls.retry).toBe(1);
  });

  it('a cancel (the app’s or the user’s) and a used-up session show nothing', () => {
    for (const code of ['login_cancelled', 'session_consumed']) {
      const m = make();
      const c = m.newCard();
      c.left('found');
      c.failed(code);
      expect(m.shown()).toBeNull();
    }
  });

  it(`the failure card goes by itself after ${CARD_FAILED_MS / 1000} s on show, untapped (login()'s rejection stays the page's signal)`, () => {
    const m = make();
    const c = m.newCard();
    c.left('found');
    c.failed('internal');
    m.timers.run(CARD_FAILED_MS - 1);
    expect(m.shown()!.card!.state).toBe('failed');
    m.timers.run(1);
    expect(m.shown()).toBeNull();
    expect(m.ui.at(-1)).toEqual({ launcher: 'hide', label: '', clickable: false });
    expect(m.calls.retry).toBe(0);
    expect(m.timers.pending).toBe(0);
  });

  it('the failure card’s time counts only while the document is on show: a tab hidden across the failure keeps the card for when it is looked at', () => {
    const m = make();
    const c = m.newCard();
    c.left('found');
    // The user went to another tab during the wait; the sign-in fails there.
    m.page.visible = false;
    c.failed('internal');
    m.timers.run(10 * 60_000);
    expect(m.shown()!.card).toEqual({ state: 'failed', heading: CARD_TEXT.failed });
    // Back: the whole time starts to count only now (the step under way began hidden: it does not count).
    m.page.visible = true;
    m.timers.run(CARD_FAILED_MS);
    expect(m.shown()!.card!.state).toBe('failed');
    // Hidden again before the last second: it waits.
    m.page.visible = false;
    m.timers.run(60_000);
    expect(m.shown()!.card!.state).toBe('failed');
    m.page.visible = true;
    // The step that began hidden does not count; the next one on show ends it.
    m.timers.run(CARD_FAILED_TICK_MS);
    expect(m.shown()!.card!.state).toBe('failed');
    m.timers.run(CARD_FAILED_TICK_MS);
    expect(m.shown()).toBeNull();
  });

  it('a step counts only if the document was on show at its start AND at its end', () => {
    const m = make();
    const c = m.newCard();
    c.left('found');
    c.failed('internal');
    // All but the last step, on show.
    m.timers.run(CARD_FAILED_MS - CARD_FAILED_TICK_MS);
    expect(m.shown()!.card!.state).toBe('failed');
    // The last step began on show and ends hidden: not counted.
    m.page.visible = false;
    m.timers.advance(CARD_FAILED_TICK_MS);
    expect(m.shown()!.card!.state).toBe('failed');
    // The next began hidden and ends on show: not counted either.
    m.page.visible = true;
    m.timers.advance(CARD_FAILED_TICK_MS);
    expect(m.shown()!.card!.state).toBe('failed');
    // One whole step on show: the card's time is up.
    m.timers.advance(CARD_FAILED_TICK_MS);
    expect(m.shown()).toBeNull();
  });

  it('a frozen page’s timers: however long the clock jumped, one timer counts one step (the card is not gone when the page comes back)', () => {
    const m = make();
    const c = m.newCard();
    c.left('found');
    c.failed('internal');
    m.timers.run(5_000);
    // The page is frozen (a phone's background tab, the back/forward cache) with no visibility event seen; an hour
    // later it resumes and its one pending timer fires, late.
    m.timers.advance(60 * 60_000);
    expect(m.shown()!.card).toEqual({ state: 'failed', heading: CARD_TEXT.failed });
    // 5 s + that one step are counted: the rest of the 30 s still has to pass on show.
    m.timers.run(CARD_FAILED_MS - 5_000 - CARD_FAILED_TICK_MS - 1);
    expect(m.shown()!.card!.state).toBe('failed');
    m.timers.run(1);
    expect(m.shown()).toBeNull();
  });

  it('a visibility read that throws counts as hidden (the card stays)', () => {
    const timers = new ManualTimers();
    let shown = false;
    const launcher = new Launcher({ show: () => void (shown = true), hide: () => void (shown = false) }, () => undefined, timers);
    const c = new SigninCard(launcher, timers, {
      retry: () => undefined,
      drawn: () => undefined,
      visible: () => {
        throw new Error('no document');
      },
    });
    c.left('found');
    c.failed('internal');
    timers.run(10 * CARD_FAILED_MS);
    expect(shown).toBe(true);
    // And a host that gives no visibility at all counts as on show.
    const d = new SigninCard(launcher, timers, { retry: () => undefined, drawn: () => undefined });
    c.dispose();
    d.left('found');
    d.failed('internal');
    timers.run(CARD_FAILED_MS);
    expect(shown).toBe(false);
  });

  it('the failure card goes at a sign-out or when a session starts (clearFailure, dispose)', () => {
    for (const end of ['clearFailure', 'dispose'] as const) {
      const m = make();
      const c = m.newCard();
      c.left('found');
      c.failed('api_unavailable');
      expect(m.shown()!.card!.state).toBe('failed');
      c[end]();
      expect(m.shown()).toBeNull();
      // Its timer is gone too: nothing else is touched later.
      m.launcher.push('Review in Journear Passport', () => undefined);
      m.timers.run(CARD_FAILED_MS);
      expect(m.shown()!.label).toBe('Review in Journear Passport');
      expect(m.timers.pending).toBe(0);
    }
  });

  it('a sign-in whose window was never let go: success and failure draw nothing (the window said it)', () => {
    const m = make();
    const a = m.newCard();
    a.succeeded();
    const b = m.newCard();
    b.failed('internal');
    expect(m.shown()).toBeNull();
    expect(m.ui).toEqual([]);
  });

  it('the vault wrote `leave` but the window has not said it left: a failure still shows the failure card', () => {
    const m = make();
    const c = m.newCard();
    c.released();
    // Nothing is drawn for the release itself (the window may still be on screen).
    expect(m.shown()).toBeNull();
    c.failed('rate_limited');
    expect(m.shown()!.card).toEqual({ state: 'failed', heading: CARD_TEXT.failed });
    expect(m.ui.at(-1)).toEqual({ launcher: 'show', label: CARD_TEXT.failedLabel, clickable: true });
    // A `left` after the failure draws nothing over it.
    c.left('found');
    expect(m.shown()!.card!.state).toBe('failed');
    m.shown()!.click!();
    expect(m.calls.retry).toBe(1);
  });

  it('released, then a cancel or a success before the window says it left: nothing drawn; a late `left` draws nothing', () => {
    for (const end of ['cancel', 'success'] as const) {
      const m = make();
      const c = m.newCard();
      c.released();
      if (end === 'cancel') c.failed('login_cancelled');
      else c.succeeded();
      c.left('found');
      expect(m.shown()).toBeNull();
      expect(m.ui).toEqual([]);
    }
  });

  it('a newer sign-in: the older card’s ready words and failure card go at once', () => {
    const m = make();
    const a = m.newCard();
    a.left('found');
    a.succeeded();
    expect(m.shown()!.label).toBe(CARD_TEXT.ready);
    a.dispose();
    const b = m.newCard();
    b.left('found');
    expect(m.shown()!.label).toBe(CARD_TEXT.loading);
    b.failed('internal');
    expect(m.shown()!.label).toBe(CARD_TEXT.failedLabel);
    b.dispose();
    expect(m.shown()).toBeNull();
  });

  it('the ready words never hide an intent: an approval asked right after login() resolves shows and takes taps', () => {
    const m = make();
    const c = m.newCard();
    c.left('found');
    c.succeeded();
    expect(m.shown()!.label).toBe(CARD_TEXT.ready);
    let taps = 0;
    m.launcher.push('Review in Journear Passport', () => void (taps += 1));
    expect(m.shown()!.label).toBe('Review in Journear Passport');
    m.shown()!.click!();
    expect(taps).toBe(1);
    // The ready words' own timer ends them under the intent, which stays.
    m.timers.advance(CARD_READY_MS);
    expect(m.shown()!.label).toBe('Review in Journear Passport');
  });

  it('another flash (an approval’s) is not ended by an older card’s dispose', () => {
    const m = make();
    const a = m.newCard();
    a.left('found');
    a.succeeded();
    m.launcher.flash('Signed by Journear under Swaps', 3000);
    a.dispose();
    expect(m.shown()!.label).toBe('Signed by Journear under Swaps');
  });
});

// D997: the copy control of a line whose address two sources agree on, and the rule "offered and not confirmed".
const WHOLE = { stellar: `G${'A'.repeat(55)}`, evm: `0x${'ab'.repeat(20)}`, near: 'c'.repeat(64) };

describe('SigninCard, quiet sign-in piece 1 (D1009): the page asked again while the wallet loads', () => {
  it('the words', () => {
    expect(CARD_TEXT.almostReady).toBe('Almost ready…');
  });

  it('a loading card says “Almost ready…”, in the frame and to the page, with no click action; the sign-in carries on and ends as before', () => {
    const t = make();
    const card = t.newCard();
    card.left('found');
    expect(t.shown()!.card!.heading).toBe(CARD_TEXT.loading);
    card.nudge();
    expect(t.shown()).toMatchObject({ label: CARD_TEXT.almostReady, click: null, card: { state: 'almost-ready', heading: CARD_TEXT.almostReady } });
    expect(t.ui.at(-1)).toEqual({ launcher: 'show', label: CARD_TEXT.almostReady, clickable: false });
    expect(card.loading).toBe(true);
    // A second nudge tells the page nothing again.
    const told = t.ui.length;
    card.nudge();
    expect(t.ui).toHaveLength(told);
    card.succeeded();
    expect(t.shown()!.label).toBe(CARD_TEXT.ready);
    t.timers.advance(CARD_READY_MS);
    expect(t.shown()).toBeNull();
  });

  it('a first sign-in says the same words (never “Creating your wallet…” again), and any lines stay under them', () => {
    const t = make();
    const card = t.newCard();
    card.left('new');
    card.port().lines({ lines: LINES, ready: false });
    card.nudge();
    const shown = t.shown()!;
    expect(shown.card!.heading).toBe(CARD_TEXT.almostReady);
    expect(shown.card!.lines!.map((l) => l.short)).toEqual(LINES.map((l) => l.short));
    // The label carries the fixed words only.
    for (const u of t.ui) for (const l of LINES) expect(u.label).not.toContain(l.short);
    // A redraw (lines taken away) keeps the words.
    card.port().lines(null);
    expect(t.shown()!.card!.heading).toBe(CARD_TEXT.almostReady);
  });

  it(`the slow words replace it at ${CARD_SLOW_MS / 1000} s, and a nudge after them changes nothing`, () => {
    const t = make();
    const card = t.newCard();
    card.left('found');
    card.nudge();
    t.timers.advance(CARD_SLOW_MS);
    expect(t.shown()!.label).toBe(CARD_TEXT.slow);
    card.nudge();
    expect(t.shown()!.label).toBe(CARD_TEXT.slow);
  });

  it('a card that is not showing the loading wallet draws nothing for a nudge: the window still open, let go but not left, ended', () => {
    const t = make();
    const open = t.newCard();
    open.nudge();
    expect(t.shown()).toBeNull();
    open.released();
    open.nudge();
    expect(t.shown()).toBeNull();
    // The window then leaves: the nudge before it is not remembered.
    open.left('found');
    expect(t.shown()!.label).toBe(CARD_TEXT.loading);
    open.failed('api_unavailable');
    const failed = t.shown()!.label;
    open.nudge();
    expect(t.shown()!.label).toBe(failed);
    const u = make();
    const done = u.newCard();
    done.left('found');
    done.succeeded();
    done.nudge();
    expect(u.shown()!.label).toBe(CARD_TEXT.ready);
  });

  it('pastWindow: false while the window is in use, true once the vault let it go and while the wallet loads, false once the sign-in ended', () => {
    const t = make();
    const card = t.newCard();
    expect(card.pastWindow).toBe(false);
    card.released();
    expect(card.pastWindow).toBe(true);
    card.left('found');
    expect(card.pastWindow).toBe(true);
    card.succeeded();
    expect(card.pastWindow).toBe(false);
    const failed = t.newCard();
    failed.left('found');
    failed.failed('login_cancelled');
    expect(failed.pastWindow).toBe(false);
    const gone = t.newCard();
    gone.left('found');
    gone.dispose();
    expect(gone.pastWindow).toBe(false);
  });

  it('an intent (an approval’s button) still shows over the words', () => {
    const t = make();
    const card = t.newCard();
    card.left('found');
    card.nudge();
    const intent = t.launcher.push('Review in Journear Passport', () => undefined);
    expect(t.shown()!.label).toBe('Review in Journear Passport');
    intent.remove();
    expect(t.shown()!.label).toBe(CARD_TEXT.almostReady);
  });
});

describe('SigninCard, D997: the copy control', () => {
  /** A loading card whose lines offer the copy for `chains`. */
  const offering = (chains: (keyof typeof WHOLE)[] = ['stellar', 'evm', 'near']) => {
    const m = make();
    const c = m.newCard();
    c.left('found');
    c.port().lines({ lines: LINES, ready: false, copy: Object.fromEntries(chains.map((k) => [k, WHOLE[k]])) });
    return { m, c };
  };
  const line = (m: ReturnType<typeof make>, chain: string) => m.shown()!.card!.lines!.find((l) => l.chain === chain)!;

  it('a line with a copy says “Copy” in place of “Still loading” and still shows the shortened form; the others stay as they were', () => {
    const { m } = offering(['evm']);
    expect(m.shown()!.card!.lines!.map((l) => [l.chain, l.short, l.mark, l.copy?.text])).toEqual([
      ['stellar', 'GDQP2…7XKA', CARD_TEXT.stillLoading, undefined],
      ['evm', '0x3623…fE72', CARD_TEXT.copy, WHOLE.evm],
      ['near', '3f2a…9c01', CARD_TEXT.stillLoading, undefined],
    ]);
    expect(line(m, 'evm').copy).toMatchObject({ label: cardCopyLabel('evm'), copiedSpoken: cardCopiedSpoken('evm') });
    expect(cardCopyLabel('evm')).toBe('Copy your Ethereum-style address');
    expect(cardCopiedSpoken('near')).toBe('NEAR address copied');
    expect(line(m, 'evm').spoken).toBe('Ethereum-style address starting 0x3623, ending fE72');
  });

  it('the page is told the same fixed words as without a copy, and never an address; the drawn controls are reported, with one mark', () => {
    const { m, c } = offering();
    expect(m.ui).toEqual([{ launcher: 'show', label: CARD_TEXT.loading, clickable: false }]);
    expect(JSON.stringify(m.ui)).not.toContain('0x');
    expect(m.calls.copyDrawn).toEqual(['stellar,evm,near']);
    expect(m.calls.marks).toEqual([CARD_LINES_MARK, CARD_COPY_MARK]);
    // A redraw reports again (the early part counts a chain once) and marks nothing new.
    m.timers.advance(CARD_SLOW_MS);
    expect(m.shown()!.card!.state).toBe('slow');
    expect(m.calls.copyDrawn).toEqual(['stellar,evm,near', 'stellar,evm,near']);
    expect(m.calls.marks).toEqual([CARD_LINES_MARK, CARD_COPY_MARK]);
    c.dispose();
  });

  it('nothing is offered, reported or held before the window has left', () => {
    const m = make();
    const c = m.newCard();
    c.port().lines({ lines: LINES, ready: false, copy: WHOLE });
    expect(m.shown()).toBeNull();
    expect(m.calls.copyDrawn).toEqual([]);
    // Ended before it ever drew: no warning.
    c.failed('internal');
    c.dispose();
    expect(m.shown()).toBeNull();
  });

  it(`a copy made: the line says “Copied” for ${CARD_COPIED_MS / 1000} s, one line at a time`, () => {
    const { m } = offering();
    line(m, 'evm').copy!.onCopied();
    expect(m.shown()!.card!.lines!.map((l) => l.mark)).toEqual([CARD_TEXT.copy, CARD_TEXT.copied, CARD_TEXT.copy]);
    m.timers.advance(CARD_COPIED_MS - 1);
    line(m, 'near').copy!.onCopied();
    expect(m.shown()!.card!.lines!.map((l) => l.mark)).toEqual([CARD_TEXT.copy, CARD_TEXT.copy, CARD_TEXT.copied]);
    // The first line's time does not end the second's.
    m.timers.advance(1);
    expect(line(m, 'near').mark).toBe(CARD_TEXT.copied);
    m.timers.advance(CARD_COPIED_MS - 1);
    expect(m.shown()!.card!.lines!.map((l) => l.mark)).toEqual([CARD_TEXT.copy, CARD_TEXT.copy, CARD_TEXT.copy]);
  });

  it('the copy withdrawn while the lines stay: “Still loading” again, no whole address held, and a tap already on its way changes nothing', () => {
    const { m, c } = offering();
    const stale = line(m, 'evm').copy!;
    stale.onCopied();
    expect(line(m, 'evm').mark).toBe(CARD_TEXT.copied);
    // The display offers the same lines without the copy.
    c.port().lines({ lines: LINES, ready: false });
    const plain = [
      [CARD_TEXT.stillLoading, undefined],
      [CARD_TEXT.stillLoading, undefined],
      [CARD_TEXT.stillLoading, undefined],
    ];
    expect(m.shown()!.card!.lines!.map((l) => [l.mark, l.copy])).toEqual(plain);
    stale.onCopied();
    m.timers.advance(CARD_COPIED_MS);
    expect(m.shown()!.card!.lines!.map((l) => [l.mark, l.copy])).toEqual(plain);
  });

  it('the key’s own lines never carry a copy, even if one is passed with them', () => {
    const { m, c } = offering();
    c.port().lines({ lines: LINES, ready: true, copy: WHOLE });
    expect(m.shown()!.card!.lines!.map((l) => [l.mark, l.copy])).toEqual([
      [null, undefined],
      [null, undefined],
      [null, undefined],
    ]);
  });
});

describe('SigninCard, D997: offered and not confirmed', () => {
  const offering = (chains: (keyof typeof WHOLE)[] = ['stellar', 'evm', 'near']) => {
    const m = make();
    const c = m.newCard();
    c.left('found');
    c.port().lines({ lines: LINES, ready: false, copy: Object.fromEntries(chains.map((k) => [k, WHOLE[k]])) });
    return { m, c };
  };
  const NOTICE = { state: 'copy-warning', heading: CARD_TEXT.stoppedCopyLine };
  const ALL = ['stellar', 'evm', 'near'] as const;
  /** Longer than anyone leaves a tab: a warning about a copy has no clock. */
  const DAYS = 3 * 24 * 3_600_000;

  it('the words', () => {
    expect(CARD_TEXT.failedAfterCopy).toBe('Sign-in didn’t finish. Don’t use an address you copied just now.');
    expect(CARD_TEXT.stoppedAfterCopy).toBe('Sign-in stopped. Don’t use an address you copied just now.');
    expect(CARD_TEXT.stoppedCopyLine).toBe('If you copied an address just now, don’t use it.');
  });

  it('the key’s own lines, with the display’s word that the key’s whole addresses are the ones offered: confirmed. The ready words as today; a failure after that is a plain failure', () => {
    const { m, c } = offering();
    c.port().lines({ lines: LINES, ready: true, confirmed: ALL });
    c.succeeded();
    expect(m.shown()!.card).toMatchObject({ state: 'ready', heading: CARD_TEXT.ready });
    m.timers.advance(CARD_READY_MS);
    expect(m.shown()).toBeNull();
    m.timers.run(CARD_FAILED_MS);
    expect(m.ui.map((u) => u.label)).toEqual([CARD_TEXT.loading, CARD_TEXT.ready, '']);

    const b = offering();
    b.c.port().lines({ lines: LINES, ready: true, confirmed: ALL });
    b.c.failed('internal');
    expect(b.m.shown()!.card).toEqual({ state: 'failed', heading: CARD_TEXT.failed });
    b.c.dispose();
    expect(b.m.shown()).toBeNull();
  });

  it.each(['internal', 'login_timeout', 'api_unavailable', 'pairing_failed'])('a failure (%s): “Sign-in didn’t finish. Don’t use an address you copied just now.” with “Sign in again”; the page is told the usual words', (code) => {
    const { m, c } = offering(['evm']);
    c.failed(code);
    expect(m.shown()!.card).toEqual({ state: 'failed', heading: CARD_TEXT.failedAfterCopy, button: CARD_TEXT.stoppedButton });
    expect(m.ui.at(-1)).toEqual({ launcher: 'show', label: CARD_TEXT.failedLabel, clickable: true });
    // No whole address is left anywhere in what is drawn.
    expect(JSON.stringify(m.shown()!.card)).not.toContain(WHOLE.evm);
    // The tap asks for a fresh sign-in and takes the card away; no notice follows (the user saw the warning).
    m.shown()!.click!();
    expect(m.calls.retry).toBe(1);
    expect(m.shown()).toBeNull();
    c.dispose();
    m.timers.run(CARD_FAILED_MS);
    expect(m.shown()).toBeNull();
  });

  it('the safety stop: “Sign-in stopped. Don’t use an address you copied just now.”; the page is told “Sign-in stopped”', () => {
    const { m, c } = offering(['near']);
    // The display takes every line away first, as it does at a refusal.
    c.port().lines(null);
    c.failed('wallet_check_failed');
    expect(m.shown()!.card).toEqual({ state: 'stopped', heading: CARD_TEXT.stoppedAfterCopy, button: CARD_TEXT.stoppedButton });
    expect(m.ui.at(-1)).toEqual({ launcher: 'show', label: CARD_TEXT.stopped, clickable: true });
    m.shown()!.click!();
    expect(m.calls.retry).toBe(1);
  });

  it.each(['login_cancelled', 'session_consumed'])('a cancel (%s): no failure card, but the notice, which a tap only dismisses', (code) => {
    const { m, c } = offering();
    c.failed(code);
    expect(m.shown()!.card).toEqual(NOTICE);
    expect(m.ui.at(-1)).toEqual({ launcher: 'show', label: CARD_TEXT.stoppedCopyLine, clickable: true });
    m.shown()!.click!();
    expect(m.shown()).toBeNull();
    expect(m.calls.retry).toBe(0);
    // Dismissed: nothing brings it back.
    c.dispose();
    m.launcher.push('Review in Journear Passport', () => undefined);
    m.timers.run(CARD_FAILED_MS);
    expect(m.shown()!.label).toBe('Review in Journear Passport');
  });

  it('a newer sign-in or a sign-out (dispose) while the copy is on offer: the notice, until it is tapped, whatever the page does next and however long it takes', () => {
    const { m, c } = offering();
    c.dispose();
    expect(m.shown()!.card).toEqual(NOTICE);
    // The cancel that follows, a session starting, another dispose: none takes it away or shows it twice.
    c.failed('login_cancelled');
    c.clearFailure();
    c.dispose();
    expect(m.shown()!.card).toEqual(NOTICE);
    expect(m.ui.filter((u) => u.label === CARD_TEXT.stoppedCopyLine)).toHaveLength(1);
    // A newer sign-in's own card waits under it.
    const next = m.newCard();
    next.left('found');
    expect(m.shown()!.card).toEqual(NOTICE);
    // No clock takes it away: on show for days, hidden for days, a frozen page's late timers.
    m.timers.run(CARD_FAILED_MS);
    expect(m.shown()!.card).toEqual(NOTICE);
    m.page.visible = false;
    m.timers.advance(DAYS);
    m.page.visible = true;
    m.timers.advance(DAYS);
    m.timers.run(5 * 60_000);
    expect(m.shown()!.card).toEqual(NOTICE);
    // The user's tap: it goes, and what waited under it shows.
    m.shown()!.click!();
    expect(m.shown()!.card).toMatchObject({ state: 'slow' });
    expect(m.calls.retry).toBe(0);
  });

  it('a failure card with the warning, taken away by a newer sign-in, a sign-out or a new session: the notice stays in its place', () => {
    for (const end of ['clearFailure', 'dispose'] as const) {
      for (const code of ['internal', 'wallet_check_failed']) {
        const { m, c } = offering();
        c.failed(code);
        expect(m.shown()!.card!.state).toBe(code === 'internal' ? 'failed' : 'stopped');
        c[end]();
        expect(m.shown()!.card).toEqual(NOTICE);
        // The notice's tap never asks for a sign-in.
        m.shown()!.click!();
        expect(m.calls.retry).toBe(0);
        expect(m.shown()).toBeNull();
      }
    }
  });

  it.each(['internal', 'wallet_check_failed'])('a card that says not to use a copied address (%s) never goes by itself: not on show, not hidden, not after a frozen page’s timers; only the user’s tap', (code) => {
    const { m, c } = offering();
    // The user tapped "Copy" and went to another tab to paste; the sign-in ends there.
    m.page.visible = false;
    c.failed(code);
    const card = { state: code === 'internal' ? 'failed' : 'stopped', heading: code === 'internal' ? CARD_TEXT.failedAfterCopy : CARD_TEXT.stoppedAfterCopy, button: CARD_TEXT.stoppedButton };
    expect(m.shown()!.card).toEqual(card);
    // It arms no timer at all.
    expect(m.timers.pending).toBe(0);
    m.timers.advance(DAYS);
    m.page.visible = true;
    m.timers.run(10 * CARD_FAILED_MS);
    m.timers.advance(DAYS);
    expect(m.shown()!.card).toEqual(card);
    expect(m.calls.retry).toBe(0);
    m.shown()!.click!();
    expect(m.calls.retry).toBe(1);
    expect(m.shown()).toBeNull();
    // Seen and tapped: no notice follows.
    c.clearFailure();
    c.dispose();
    expect(m.shown()).toBeNull();
  });

  it('a failure card without the warning leaves no notice (as before D997)', () => {
    const m = make();
    const c = m.newCard();
    c.left('found');
    c.port().lines({ lines: LINES, ready: false });
    c.failed('internal');
    expect(m.shown()!.card).toEqual({ state: 'failed', heading: CARD_TEXT.failed });
    c.dispose();
    expect(m.shown()).toBeNull();
  });

  it('per chain: only the display’s word confirms, never the shortened form: the same short line with no word, a word for another chain, a word with no key line', () => {
    // The key's own lines are, to the eye, exactly the lines drawn (an address that shares both ends): no word, no
    // confirmation.
    const same = offering();
    same.c.port().lines({ lines: LINES, ready: true });
    same.c.succeeded();
    expect(same.m.shown()!.card).toEqual(NOTICE);
    // Two chains offered; the word names one of them only.
    const a = offering(['stellar', 'evm']);
    a.c.port().lines({ lines: LINES, ready: true, confirmed: ['stellar', 'near'] });
    a.c.succeeded();
    expect(a.m.shown()!.card).toEqual(NOTICE);
    // Both named: confirmed.
    const ok = offering(['stellar', 'evm']);
    ok.c.port().lines({ lines: LINES, ready: true, confirmed: ['stellar', 'evm'] });
    ok.c.succeeded();
    expect(ok.m.shown()!.card).toMatchObject({ state: 'ready' });
    // A word for a chain the key's lines leave out confirms nothing.
    const gone = offering(['near']);
    gone.c.port().lines({ lines: [LINES[0]!, LINES[1]!], ready: true, confirmed: ['near'] });
    gone.c.succeeded();
    expect(gone.m.shown()!.card).toEqual(NOTICE);
    // A word that comes without the key's lines (`ready` false) confirms nothing.
    const early = offering(['near']);
    early.c.port().lines({ lines: LINES, ready: false, confirmed: ['near'] } as never);
    early.c.failed('internal');
    expect(early.m.shown()!.card!.heading).toBe(CARD_TEXT.failedAfterCopy);
    // The key's own lines leave the offered chain out.
    const b = offering(['near']);
    b.c.port().lines({ lines: [LINES[0]!, LINES[1]!], ready: true });
    b.c.failed('internal');
    expect(b.m.shown()!.card).toEqual({ state: 'failed', heading: CARD_TEXT.failedAfterCopy, button: CARD_TEXT.stoppedButton });
    // Lines that are not the key's own confirm nothing.
    const d = offering(['near']);
    d.c.port().lines({ lines: LINES, ready: false });
    d.c.failed('internal');
    expect(d.m.shown()!.card!.heading).toBe(CARD_TEXT.failedAfterCopy);
  });

  it('a sign-in that finished with no key line for an offered address still warns (fail closed)', () => {
    const { m, c } = offering();
    c.port().lines(null);
    c.succeeded();
    // The notice is an intent: it shows over the ready words, which end under it.
    expect(m.shown()!.card).toEqual(NOTICE);
    m.timers.run(CARD_FAILED_MS);
    expect(m.shown()!.card).toEqual(NOTICE);
    m.shown()!.click!();
    expect(m.shown()).toBeNull();
  });

  it('the key’s own lines after the card ended confirm nothing more and draw nothing', () => {
    const { m, c } = offering();
    c.failed('internal');
    c.port().lines({ lines: LINES, ready: true });
    expect(m.shown()!.card!.heading).toBe(CARD_TEXT.failedAfterCopy);
  });
});

// The same warning as a debt in the vault's store (copy-warning.ts), so a reload or a closed tab does not lose it:
// opened before the first copy control is drawn, settled only by the key confirming every offered address or by the
// user's tap. What the store does with it is held in copy-warning.test.ts; here, what the card tells it and when.
describe('SigninCard, D997: the warning is owed across reloads', () => {
  const ALL = ['stellar', 'evm', 'near'] as const;
  const offering = (chains: (keyof typeof WHOLE)[] = ['stellar', 'evm', 'near']) => {
    const m = make();
    const c = m.newCard();
    c.left('found');
    c.port().lines({ lines: LINES, ready: false, copy: Object.fromEntries(chains.map((k) => [k, WHOLE[k]])) });
    return { m, c };
  };
  /** What the store was told, without the draws. */
  const told = (m: ReturnType<typeof make>) => m.calls.owed.filter((x) => x !== 'draw');

  it('opened once, BEFORE the first copy control is drawn, and not again at later redraws', () => {
    const { m, c } = offering(['evm']);
    expect(m.calls.owed.slice(0, 2)).toEqual(['open', 'draw']);
    c.port().lines({ lines: LINES, ready: false, copy: WHOLE });
    m.shown()!.card!.lines!.find((l) => l.chain === 'evm')!.copy!.onCopied();
    m.timers.run(CARD_SLOW_MS);
    expect(told(m)).toEqual(['open']);
    expect(m.calls.owed.filter((x) => x === 'draw').length).toBeGreaterThan(2);
  });

  it('never opened without a copy control: lines with no copy, a copy offered before the window left, the key’s own lines', () => {
    const m = make();
    const c = m.newCard();
    c.port().lines({ lines: LINES, ready: false, copy: WHOLE });
    c.failed('internal');
    const d = m.newCard();
    d.left('found');
    d.port().lines({ lines: LINES, ready: false });
    d.port().lines({ lines: LINES, ready: true, copy: WHOLE } as never);
    d.succeeded();
    expect(m.calls.owed).toEqual([]);
  });

  it('the key confirms every offered address: confirmed, at that moment (before the ready words), and nothing after', () => {
    const { m, c } = offering();
    c.port().lines({ lines: LINES, ready: true, confirmed: ALL });
    expect(told(m)).toEqual(['open', 'confirmed']);
    c.succeeded();
    m.timers.run(CARD_READY_MS);
    c.dispose();
    expect(told(m)).toEqual(['open', 'confirmed']);
  });

  it('the key confirms only some of the offered addresses: not confirmed; the stop that follows leaves it owed', () => {
    const { m, c } = offering(['stellar', 'evm']);
    c.port().lines({ lines: LINES, ready: true, confirmed: ['stellar'] });
    expect(told(m)).toEqual(['open']);
    c.failed('wallet_check_failed');
    expect(told(m)).toEqual(['open', 'ended']);
  });

  it.each(['internal', 'wallet_check_failed'])('a failure card with the warning (%s): owed while it shows; its tap settles it, once, and asks for the sign-in', (code) => {
    const { m, c } = offering();
    c.failed(code);
    expect(told(m)).toEqual(['open', 'ended']);
    m.timers.run(CARD_FAILED_MS);
    expect(told(m)).toEqual(['open', 'ended']);
    m.shown()!.click!();
    expect(told(m)).toEqual(['open', 'ended', 'tapped']);
    expect(m.calls.retry).toBe(1);
    c.dispose();
    expect(told(m)).toEqual(['open', 'ended', 'tapped']);
  });

  it.each(['login_cancelled', 'session_consumed'])('a cancel (%s): owed while the notice shows; the notice’s tap settles it', (code) => {
    const { m, c } = offering();
    c.failed(code);
    expect(told(m)).toEqual(['open', 'ended']);
    m.shown()!.click!();
    expect(told(m)).toEqual(['open', 'ended', 'tapped']);
  });

  it('a newer sign-in, a sign-out or a new session never settles it: the failure card becomes the notice, still owed, until the notice is tapped', () => {
    for (const end of ['clearFailure', 'dispose'] as const) {
      const { m, c } = offering();
      c.failed('internal');
      c[end]();
      c.dispose();
      expect(told(m)).toEqual(['open', 'ended']);
      m.shown()!.click!();
      expect(told(m)).toEqual(['open', 'ended', 'tapped']);
    }
    const { m, c } = offering();
    c.dispose();
    expect(told(m)).toEqual(['open', 'ended']);
  });

  it('a sign-in that finished with no key line for an offered address: owed (fail closed)', () => {
    const { m, c } = offering();
    c.port().lines(null);
    c.succeeded();
    expect(told(m)).toEqual(['open', 'ended']);
  });

  it('a failure card WITHOUT the warning settles nothing by its tap or its time', () => {
    const m = make();
    const c = m.newCard();
    c.left('found');
    c.port().lines({ lines: LINES, ready: false });
    c.failed('internal');
    m.shown()!.click!();
    expect(m.calls.owed).toEqual([]);
    // And one whose copy the key had confirmed: its tap is a plain retry.
    const b = offering();
    b.c.port().lines({ lines: LINES, ready: true, confirmed: ALL });
    b.c.failed('internal');
    b.m.shown()!.click!();
    expect(told(b.m)).toEqual(['open', 'confirmed']);
  });

  it('a store that throws at any call never touches the card: the control is drawn, the warning shows, the tap works', () => {
    const timers = new ManualTimers();
    let shown: { card: LauncherCard | null; click: (() => void) | null } | null = null;
    const launcher = new Launcher({ show: (_l, click, card) => void (shown = { card: card ?? null, click }), hide: () => void (shown = null) }, () => undefined, timers);
    const boom = () => {
      throw new Error('storage');
    };
    let retries = 0;
    const throwing = [() => boom(), () => ({ confirmed: boom, ended: boom, tapped: boom })];
    for (const copyOwed of throwing) {
      const c = new SigninCard(launcher, timers, { retry: () => void (retries += 1), drawn: () => undefined, copyOwed });
      c.left('found');
      c.port().lines({ lines: LINES, ready: false, copy: WHOLE });
      expect(shown!.card!.lines!.every((l) => l.copy)).toBe(true);
      c.failed('internal');
      expect(shown!.card!.heading).toBe(CARD_TEXT.failedAfterCopy);
      shown!.click!();
      expect(shown).toBeNull();
    }
    expect(retries).toBe(2);
    // And a confirmation that throws leaves the ready words as they are.
    const c = new SigninCard(launcher, timers, { retry: () => undefined, drawn: () => undefined, copyOwed: () => ({ confirmed: boom, ended: boom, tapped: boom }) });
    c.left('found');
    c.port().lines({ lines: LINES, ready: false, copy: WHOLE });
    c.port().lines({ lines: LINES, ready: true, confirmed: ALL });
    c.succeeded();
    expect(shown!.card).toMatchObject({ state: 'ready' });
  });
});
