// Quiet sign-in piece 3 (D1009; docs/quiet-signin-spec.md 5.1): the sign-in card (signin-card.ts) over the real
// Launcher, with manual timers, for a page on a NEW SDK (`quiet`: nothing while the wallet loads) and on an OLD one
// (the one line). Every state of the spec's table: what the frame draws, the label the page is told (fixed words
// only), the slow words at 12 s, the failure and stop cards with their button and tap, that success just hides, and
// that a newer sign-in's card is never hidden behind an older one's.
//
// Rewritten for piece 3. The tests of what it removed went with the code: the address lines and "Still loading"
// (D990 step 1b), "Creating your wallet…", "Your wallet is ready" and its 3 s, the copy control, its "Copied" word,
// its three warnings and the stored debt the card opened (D997). "nothing of an address can reach the frame" below
// fails if a line type comes back.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Launcher, type LauncherCard, type LauncherView } from '../../src/vault/launcher.ts';
import type { Timers } from '../../src/vault/runtime.ts';
import { CARD_FAILED_MS, CARD_FAILED_TICK_MS, CARD_MARKS, CARD_SLOW_MS, CARD_TEXT, SESSION_CUT_OFF_REASON, SigninCard } from '../../src/vault/signin-card.ts';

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

function make(quiet: boolean) {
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
  const calls = { retry: 0, marks: [] as string[] };
  /** The vault document's visibility (a frame's follows its tab). */
  const page = { visible: true };
  const newCard = (o: { quiet?: boolean } = {}) =>
    new SigninCard(launcher, timers, {
      retry: () => void (calls.retry += 1),
      quiet: o.quiet ?? quiet,
      mark: (n) => void calls.marks.push(n),
      visible: () => page.visible,
    });
  return { timers, launcher, ui, calls, page, newCard, shown: () => shown };
}

const words = (state: string, text: string) => ({ label: text, card: { state, heading: text }, click: null });
const show = (label: string, clickable = false) => ({ launcher: 'show', label, clickable });
const HIDE = { launcher: 'hide', label: '', clickable: false };

describe('the words (the Tech Lead, 2026-12-10, D1009: the spec’s table in 5.1)', () => {
  it('are exactly the approved ones', () => {
    expect({ ...CARD_TEXT }).toEqual({
      loading: 'Loading your wallet…',
      almostReady: 'Almost ready…',
      slow: 'Taking a bit longer…',
      failed: 'Sign-in didn’t finish.',
      failedButton: 'Try again',
      failedLabel: 'Try signing in again',
      stopped: 'Sign-in stopped.',
      stoppedLabel: 'Sign-in stopped',
      stoppedLine: 'We stopped it to keep your wallet safe. No money was moved.',
      stoppedButton: 'Sign in again',
      removed: 'A sign-in was removed.',
      removedButton: 'Sign in again',
    });
  });

  it('the slow notice is 12 s from the window leaving (decision 6), one constant, inside the 8 to 20 s it may be set to', () => {
    expect(CARD_SLOW_MS).toBe(12_000);
    expect(CARD_SLOW_MS).toBeGreaterThanOrEqual(8_000);
    expect(CARD_SLOW_MS).toBeLessThanOrEqual(20_000);
  });
});

describe('a new SDK (quiet): nothing while the wallet loads', () => {
  it('a normal sign-in draws nothing and tells the page nothing: before the window leaves, while loading, at success', () => {
    const m = make(true);
    const c = m.newCard();
    expect(m.shown()).toBeNull();
    c.released();
    c.left();
    expect(c.loading).toBe(true);
    expect(m.shown()).toBeNull();
    m.timers.run(CARD_SLOW_MS - 1);
    expect(m.shown()).toBeNull();
    c.succeeded();
    expect(m.shown()).toBeNull();
    m.timers.run(60_000);
    expect(m.shown()).toBeNull();
    expect(m.ui).toEqual([]);
    expect(m.timers.pending).toBe(0);
  });

  it('asked again while loading: “Almost ready…”, the same words as the label, no click; it stays until the sign-in ends, then the card just hides', () => {
    const m = make(true);
    const c = m.newCard();
    c.left();
    c.nudge();
    expect(m.shown()).toEqual(words('almost-ready', 'Almost ready…'));
    // A second nudge changes nothing and tells the page nothing more.
    c.nudge();
    m.timers.run(CARD_SLOW_MS - 1_000);
    expect(m.shown()).toEqual(words('almost-ready', 'Almost ready…'));
    c.succeeded();
    expect(m.shown()).toBeNull();
    expect(m.ui).toEqual([show('Almost ready…'), HIDE]);
  });

  it('a nudge shows “Almost ready…” only while loading: not before the window left (and it is not remembered), not after the end', () => {
    const m = make(true);
    const c = m.newCard();
    c.nudge();
    c.released();
    c.nudge();
    expect(m.shown()).toBeNull();
    c.left();
    // The nudges from before the window left draw nothing later.
    expect(m.shown()).toBeNull();
    c.succeeded();
    c.nudge();
    expect(m.shown()).toBeNull();
    const failed = m.newCard();
    failed.left();
    failed.failed('api_unavailable');
    failed.nudge();
    expect(m.shown()!.card!.heading).toBe('Sign-in didn’t finish.');
    expect(m.ui.map((u) => u.label)).toEqual(['Try signing in again']);
  });

  it('still loading at the threshold: “Taking a bit longer…” at exactly 12 s from the window leaving, never before, with no nudge needed', () => {
    const m = make(true);
    const c = m.newCard();
    c.left();
    m.timers.advance(CARD_SLOW_MS - 1);
    expect(m.shown()).toBeNull();
    m.timers.advance(1);
    expect(m.shown()).toEqual(words('slow', 'Taking a bit longer…'));
    expect(m.ui).toEqual([show('Taking a bit longer…')]);
    c.succeeded();
    expect(m.shown()).toBeNull();
  });

  it('the slow words replace “Almost ready…”, and a nudge after them changes nothing', () => {
    const m = make(true);
    const c = m.newCard();
    c.left();
    c.nudge();
    m.timers.advance(CARD_SLOW_MS);
    expect(m.shown()).toEqual(words('slow', 'Taking a bit longer…'));
    c.nudge();
    expect(m.shown()).toEqual(words('slow', 'Taking a bit longer…'));
    expect(m.ui).toEqual([show('Almost ready…'), show('Taking a bit longer…')]);
  });

  it('the clock starts when the window leaves, not when it was let go', () => {
    const m = make(true);
    const c = m.newCard();
    c.released();
    m.timers.advance(CARD_SLOW_MS * 2);
    c.left();
    m.timers.advance(CARD_SLOW_MS - 1);
    expect(m.shown()).toBeNull();
    m.timers.advance(1);
    expect(m.shown()!.label).toBe('Taking a bit longer…');
  });
});

describe('an old SDK: the one line', () => {
  it('“Loading your wallet…” from the moment the window left, no click, and nothing else: no line, no button; success just hides it (no “ready” words)', () => {
    const m = make(false);
    const c = m.newCard();
    expect(m.shown()).toBeNull();
    c.released();
    expect(m.shown()).toBeNull();
    c.left();
    expect(m.shown()).toEqual(words('loading', 'Loading your wallet…'));
    c.succeeded();
    expect(m.shown()).toBeNull();
    m.timers.run(10_000);
    expect(m.ui).toEqual([show('Loading your wallet…'), HIDE]);
    expect(m.timers.pending).toBe(0);
  });

  it('a card made with no word about the SDK is the one-line card (the safe answer)', () => {
    const timers = new ManualTimers();
    const labels: string[] = [];
    const launcher = new Launcher({ show: (l) => void labels.push(l), hide: () => undefined }, () => undefined, timers);
    new SigninCard(launcher, timers, { retry: () => undefined }).left();
    expect(labels).toEqual(['Loading your wallet…']);
  });

  it('the same new slow words at 12 s; a nudge (never sent by an old SDK) would say “Almost ready…”', () => {
    const m = make(false);
    const c = m.newCard();
    c.left();
    m.timers.advance(CARD_SLOW_MS - 1);
    expect(m.shown()!.label).toBe('Loading your wallet…');
    m.timers.advance(1);
    expect(m.shown()).toEqual(words('slow', 'Taking a bit longer…'));
    const d = make(false);
    const n = d.newCard();
    n.left();
    n.nudge();
    expect(d.shown()).toEqual(words('almost-ready', 'Almost ready…'));
  });
});

for (const quiet of [true, false]) {
  describe(`failure and stop, ${quiet ? 'a new SDK' : 'an old SDK'}`, () => {
    it('a failure after the window left: “Sign-in didn’t finish.” with the button “Try again”; the page is told “Try signing in again”; a tap retries once and the card goes', () => {
      const m = make(quiet);
      const c = m.newCard();
      c.left();
      c.failed('api_unavailable');
      expect(m.shown()).toMatchObject({ label: 'Try signing in again', card: { state: 'failed', heading: 'Sign-in didn’t finish.', button: 'Try again' } });
      expect(m.ui.at(-1)).toEqual(show('Try signing in again', true));
      // One change of label for the page: never a hide between the loading words and the failure.
      expect(m.ui.filter((u) => u.launcher === 'hide')).toEqual([]);
      m.shown()!.click!();
      expect(m.calls.retry).toBe(1);
      expect(m.shown()).toBeNull();
      expect(m.timers.pending).toBe(0);
    });

    it('a safety stop: “Sign-in stopped.” with the button “Sign in again”; the page is told “Sign-in stopped”; a tap retries', () => {
      const m = make(quiet);
      const c = m.newCard();
      c.left();
      c.failed('wallet_check_failed');
      expect(m.shown()).toMatchObject({ label: 'Sign-in stopped', card: { state: 'stopped', heading: 'Sign-in stopped.', button: 'Sign in again' } });
      expect(m.ui.at(-1)).toEqual(show('Sign-in stopped', true));
      m.shown()!.click!();
      expect(m.calls.retry).toBe(1);
      expect(m.shown()).toBeNull();
    });

    it('a session cut off by a removal (passkey piece 6-5b): “A sign-in was removed.” with the button “Sign in again” and no “Nothing was moved.”; a tap retries', () => {
      for (const code of ['derive_failed', 'api_unavailable']) {
        const m = make(quiet);
        const c = m.newCard();
        c.left();
        c.failed(code, SESSION_CUT_OFF_REASON);
        expect(m.shown(), code).toEqual({ label: 'Sign in again', card: { state: 'removed', heading: 'A sign-in was removed.', button: 'Sign in again' }, click: expect.any(Function) });
        expect(m.ui.at(-1)).toEqual(show('Sign in again', true));
        m.shown()!.click!();
        expect(m.calls.retry).toBe(1);
        expect(m.shown()).toBeNull();
      }
    });

    it('only that reason draws it: any other reason, or none, is the failure card; a safety stop stays the stop; a cancel draws nothing', () => {
      for (const reason of [undefined, null, '', 'session_cut_off ', 'sign_in_removed', 'identity_linked', true, { reason: SESSION_CUT_OFF_REASON }]) {
        const m = make(quiet);
        const c = m.newCard();
        c.left();
        c.failed('derive_failed', reason);
        expect(m.shown()?.card, String(reason)).toEqual({ state: 'failed', heading: 'Sign-in didn’t finish.', button: 'Try again' });
      }
      // The reason is read only under the two codes a cut-off ends with.
      for (const code of ['token_invalid', 'ckd_failed', 'login_timeout', 'wallet_address_mismatch', '']) {
        const m = make(quiet);
        const c = m.newCard();
        c.left();
        c.failed(code, SESSION_CUT_OFF_REASON);
        expect(m.shown()?.card, code).toEqual({ state: 'failed', heading: 'Sign-in didn’t finish.', button: 'Try again' });
      }
      const stop = make(quiet);
      const s1 = stop.newCard();
      s1.left();
      s1.failed('wallet_check_failed', SESSION_CUT_OFF_REASON);
      expect(stop.shown()?.card?.state).toBe('stopped');
      for (const code of ['login_cancelled', 'session_consumed']) {
        const m = make(quiet);
        const c = m.newCard();
        c.left();
        c.failed(code, SESSION_CUT_OFF_REASON);
        expect(m.shown(), code).toBeNull();
      }
    });

    it('a session cut off before the window left: no card (the window still shows the sign-in)', () => {
      const m = make(quiet);
      const c = m.newCard();
      c.failed('derive_failed', SESSION_CUT_OFF_REASON);
      expect(m.shown()).toBeNull();
      expect(m.timers.pending).toBe(0);
    });

    it('a failure once the vault let the window go, before the window says it left: the card shows it', () => {
      const m = make(quiet);
      const c = m.newCard();
      c.released();
      c.failed('login_timeout');
      expect(m.shown()!.card).toEqual({ state: 'failed', heading: 'Sign-in didn’t finish.', button: 'Try again' });
    });

    it('a failure while the window is still in use draws nothing (the window says it)', () => {
      const m = make(quiet);
      const c = m.newCard();
      c.failed('api_unavailable');
      expect(m.shown()).toBeNull();
      expect(m.ui).toEqual([]);
    });

    it.each(['login_cancelled', 'session_consumed'])('%s after the window left: no failure card; whatever showed goes', (code) => {
      const m = make(quiet);
      const c = m.newCard();
      c.left();
      c.nudge();
      c.failed(code);
      expect(m.shown()).toBeNull();
      expect(m.timers.pending).toBe(0);
    });

    it('a failure or stop card stays 30 s on show, then goes; `clearFailure` (a sign-out, a new session) takes it at once', () => {
      for (const code of ['api_unavailable', 'wallet_check_failed']) {
        const m = make(quiet);
        const c = m.newCard();
        c.left();
        c.failed(code);
        m.timers.run(CARD_FAILED_MS - CARD_FAILED_TICK_MS);
        expect(m.shown()).not.toBeNull();
        m.timers.run(CARD_FAILED_TICK_MS);
        expect(m.shown()).toBeNull();
        const n = make(quiet);
        const d = n.newCard();
        d.left();
        d.failed(code);
        d.clearFailure();
        expect(n.shown()).toBeNull();
        expect(n.timers.pending).toBe(0);
      }
    });

    it('the 30 s count only while the document is on show: a hidden tab, a visibility read that throws and a frozen page’s late timers never take the card away early', () => {
      const m = make(quiet);
      const c = m.newCard();
      c.left();
      c.failed('api_unavailable');
      m.timers.run(10_000);
      m.page.visible = false;
      m.timers.run(120_000);
      expect(m.shown()).not.toBeNull();
      m.page.visible = true;
      // A frozen page: one late timer for a whole minute counts as one step at most.
      m.timers.advance(60_000);
      expect(m.shown()).not.toBeNull();
      m.timers.run(CARD_FAILED_MS - 10_000 - 3 * CARD_FAILED_TICK_MS);
      expect(m.shown()).not.toBeNull();
      m.timers.run(3 * CARD_FAILED_TICK_MS);
      expect(m.shown()).toBeNull();
      const t = make(quiet);
      const d = new SigninCard(t.launcher, t.timers, {
        retry: () => undefined,
        quiet,
        visible: () => {
          throw new Error('no document');
        },
      });
      d.left();
      d.failed('api_unavailable');
      t.timers.run(CARD_FAILED_MS * 3);
      expect(t.shown()).not.toBeNull();
    });

    it('the slow timer ends with the sign-in: nothing appears later, after a success, a failure, a cancel or a dispose', () => {
      for (const end of [(c: SigninCard) => c.succeeded(), (c: SigninCard) => c.failed('login_cancelled'), (c: SigninCard) => c.dispose()]) {
        const m = make(quiet);
        const c = m.newCard();
        c.left();
        end(c);
        m.timers.run(CARD_SLOW_MS * 2);
        expect(m.shown()).toBeNull();
        expect(m.timers.pending).toBe(0);
      }
    });

    it('a newer sign-in: the older card is disposed (its words and its failure go) and never draws again', () => {
      const m = make(quiet);
      const old = m.newCard();
      old.left();
      old.nudge();
      old.dispose();
      expect(m.shown()).toBeNull();
      const failed = m.newCard();
      failed.left();
      failed.failed('api_unavailable');
      failed.dispose();
      expect(m.shown()).toBeNull();
      const next = m.newCard();
      next.left();
      next.nudge();
      // The older cards hear late calls: none of them touches what the newer one shows.
      old.left();
      old.nudge();
      old.succeeded();
      old.failed('api_unavailable');
      failed.clearFailure();
      failed.dispose();
      expect(m.shown()).toEqual(words('almost-ready', 'Almost ready…'));
      expect(m.timers.pending).toBe(1);
    });

    it('an approval’s intent is never hidden by the loading words, and the failure card queues behind it', () => {
      const m = make(quiet);
      const c = m.newCard();
      c.left();
      c.nudge();
      const review = m.launcher.push('Review in Journear Passport', () => undefined);
      expect(m.shown()!.label).toBe('Review in Journear Passport');
      c.failed('api_unavailable');
      expect(m.shown()!.label).toBe('Review in Journear Passport');
      review.remove();
      expect(m.shown()!.label).toBe('Try signing in again');
    });

    it('`pastWindow` (what the nudge answers): false while the window is in use, true once let go and while loading, false once ended', () => {
      const m = make(quiet);
      const c = m.newCard();
      expect(c.pastWindow).toBe(false);
      c.released();
      expect(c.pastWindow).toBe(true);
      c.left();
      expect(c.pastWindow).toBe(true);
      c.succeeded();
      expect(c.pastWindow).toBe(false);
    });

    it('the two marks the slow threshold is measured from: the window left, the wallet arrived after it; none for a sign-in whose window stayed, or that failed', () => {
      const m = make(quiet);
      const c = m.newCard();
      c.left();
      c.succeeded();
      expect(m.calls.marks).toEqual([CARD_MARKS.windowLeft, CARD_MARKS.walletReady]);
      expect(CARD_MARKS).toEqual({ windowLeft: 'hana-early:window-left', walletReady: 'hana-early:wallet-ready' });
      const stayed = make(quiet);
      stayed.newCard().succeeded();
      expect(stayed.calls.marks).toEqual([]);
      const failed = make(quiet);
      const f = failed.newCard();
      f.left();
      f.failed('api_unavailable');
      expect(failed.calls.marks).toEqual([CARD_MARKS.windowLeft]);
      // A mark that throws never touches the card.
      const t = make(quiet);
      const d = new SigninCard(t.launcher, t.timers, {
        retry: () => undefined,
        quiet,
        mark: () => {
          throw new Error('no User Timing');
        },
      });
      d.left();
      d.nudge();
      expect(t.shown()!.label).toBe('Almost ready…');
    });
  });
}

describe('nothing of an address can reach the frame (a test that fails if a line type comes back)', () => {
  const SRC = (name: string) => readFileSync(new URL(`../../src/vault/${name}`, import.meta.url), 'utf8');

  it('every card either SDK can be shown is a state, a heading and at most a button: fixed words, no other field', () => {
    const fixed = new Set<string>(Object.values(CARD_TEXT));
    for (const quiet of [true, false]) {
      const seen: LauncherCard[] = [];
      const timers = new ManualTimers();
      const launcher = new Launcher({ show: (_l, _c, card) => void (card && seen.push(card)), hide: () => undefined }, () => undefined, timers);
      for (const code of ['api_unavailable', 'wallet_check_failed', 'login_cancelled', 'removed', null]) {
        const c = new SigninCard(launcher, timers, { retry: () => undefined, quiet });
        c.released();
        c.left();
        c.nudge();
        timers.run(CARD_SLOW_MS);
        if (code === null) c.succeeded();
        else if (code === 'removed') c.failed('derive_failed', SESSION_CUT_OFF_REASON);
        else c.failed(code);
        c.dispose();
      }
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.some((card) => card.state === 'removed')).toBe(true);
      // The Tech Lead, 2026-12-11: the card never says nothing was moved (the vault can't know).
      expect(JSON.stringify(seen)).not.toMatch(/was moved|money/iu);
      for (const card of seen) {
        expect(Object.keys(card).every((k) => ['state', 'heading', 'button'].includes(k))).toBe(true);
        expect(fixed.has(card.heading)).toBe(true);
        if (card.button !== undefined) expect(fixed.has(card.button)).toBe(true);
      }
    }
  });

  it('the card’s type has no line, and neither file knows an address, a chain name or a copy', () => {
    // A card with a `lines` field does not compile.
    // @ts-expect-error quiet sign-in piece 3 removed the card's address lines
    const withLines: LauncherCard = { state: 'loading', heading: 'x', lines: [] };
    expect(withLines.state).toBe('loading');
    const card = SRC('signin-card.ts').replace(/^\s*\/\/.*$|\/\*\*[\s\S]*?\*\//gmu, '');
    const launcher = SRC('launcher.ts').replace(/^\s*\/\/.*$|\/\*\*[\s\S]*?\*\//gmu, '');
    for (const code of [card, launcher]) {
      for (const gone of [/EarlyLine|LauncherCardLine|\blines\b/u, /shortAddress|shortWalletAddress/u, /Stellar|Ethereum|NEAR/u, /clipboard|execCommand|copyText/iu, /Still loading|wallet is ready|Creating your wallet|Copied/u]) {
        expect(gone.test(code), String(gone)).toBe(false);
      }
    }
    expect(/@hana-id\/core/u.test(card)).toBe(false);
  });
});
