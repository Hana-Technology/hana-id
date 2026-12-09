// D990: the sign-in card (signin-card.ts) over the real Launcher, with manual timers: what it draws in each phase, what
// the page is told (fixed words only), the slow words at 20 s, the ready words for 3 s, the failure cards and their tap,
// and a newer sign-in's card never hidden behind an older one's.
import { describe, expect, it } from 'vitest';
import type { EarlyLine } from '@hana-id/core';
import { Launcher, type LauncherCard, type LauncherView } from '../../src/vault/launcher.ts';
import type { Timers } from '../../src/vault/runtime.ts';
import { CARD_LINES_MARK, CARD_READY_MS, CARD_SLOW_MS, CARD_TEXT, SigninCard } from '../../src/vault/signin-card.ts';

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
  advance(ms: number): void {
    this.now += ms;
    for (const [id, t] of [...this.due].sort((a, b) => a[1].at - b[1].at)) {
      if (t.at <= this.now && this.due.delete(id)) t.fn();
    }
  }
}

function make() {
  const timers = new ManualTimers();
  let shown: { label: string; card: LauncherCard | null; click: (() => void) | null } | null = null;
  const view: LauncherView = {
    show: (label, click, card) => {
      shown = { label, card: card ?? null, click };
    },
    hide: () => {
      shown = null;
    },
  };
  const ui: { launcher: string; label: string; clickable: boolean }[] = [];
  const launcher = new Launcher(view, (u) => ui.push(u), timers);
  const calls = { retry: 0, drawn: 0, marks: [] as string[] };
  const newCard = () => new SigninCard(launcher, timers, { retry: () => void (calls.retry += 1), drawn: () => void (calls.drawn += 1), mark: (n) => void calls.marks.push(n) });
  return { timers, launcher, ui, calls, newCard, shown: () => shown };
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

  it(`slow: after ${CARD_SLOW_MS / 1000} s the slow words (no lines); the ready words still come`, () => {
    const m = make();
    const c = m.newCard();
    c.left('found');
    c.port().lines({ lines: LINES, ready: false });
    m.timers.advance(CARD_SLOW_MS - 1);
    expect(m.shown()!.card!.state).toBe('loading');
    m.timers.advance(1);
    expect(m.shown()).toEqual({ label: CARD_TEXT.slow, card: { state: 'slow', heading: CARD_TEXT.slow }, click: null });
    c.succeeded();
    expect(m.shown()!.label).toBe(CARD_TEXT.ready);
  });

  it('a failure: “Sign-in didn’t finish. Tap to try again.”, clickable; the tap takes it away and asks for a fresh sign-in, once', () => {
    const m = make();
    const c = m.newCard();
    c.left('found');
    c.failed('internal');
    expect(m.shown()!.card).toEqual({ state: 'failed', heading: CARD_TEXT.failed });
    expect(m.ui.at(-1)).toEqual({ launcher: 'show', label: CARD_TEXT.failed, clickable: true });
    // Nothing happens by itself, however long it waits.
    m.timers.advance(10 * CARD_SLOW_MS);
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

  it('a sign-in whose window never left: success and failure draw nothing (the window said it)', () => {
    const m = make();
    const a = m.newCard();
    a.succeeded();
    const b = m.newCard();
    b.failed('internal');
    expect(m.shown()).toBeNull();
    expect(m.ui).toEqual([]);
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
    expect(m.shown()!.label).toBe(CARD_TEXT.failed);
    b.dispose();
    expect(m.shown()).toBeNull();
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
