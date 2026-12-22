// D1056's proof that the switch off changes nothing: the approval page's windows at four places in a queue ((1,1),
// (1,3), (2,3), (3,3): the vault's `position` and `queued`), and the screens after an answer, drawn as HTML. The golden
// file `queue-line-golden.json` was written by `goldenQueueOff()` running over the page's code before piece 7 (`next`
// @ 440e7c9b: approve-page.ts as it was there), so this file imports nothing piece 7 added. Besides every reject-first
// fixture it holds the header's other forms (`VARIANTS`: a test app's badge, a framed page, a shared wallet, the
// automatic-approvals notes and "Stop auto-approving"). queue-line.test.ts
// compares today's switch-off page with it. Full HTML is kept for every fixture at (2,3), for every answered screen and
// for the coin send at every place; the other windows are kept as the SHA-256 of their HTML (the same byte-for-byte
// check, a smaller file).
//
// To write it again (only ever from code without piece 7): put approve-page.ts back as it was at 440e7c9b, run a test
// that writes `JSON.stringify(goldenQueueOff(), null, 1)` to the file, then restore it.
import { createHash } from 'node:crypto';
import { policyId, validateAutoApprovePolicy } from '@hana-id/core/policy';
import { vi } from 'vitest';
import { GUARD_DELAY_MS } from '../../src/auth/approve-guard.ts';
import { startApprovePage } from '../../src/auth/approve-page.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { policyJson } from '../../../core/test/policy-fixtures.ts';
import { ENV, FakeWindow, PARTNER, asWindow, remoteWindow, resetDom } from './helpers.ts';
import { FIXTURES, SPONSOR_ENV, SPONSOR_NOW_MS, coinSend } from './reject-first-fixtures.ts';

const T0 = 1_800_000_000_000;

/** The four places in a queue every window is drawn at: [position, queued]. */
export const PLACES: readonly (readonly [number, number])[] = [
  [1, 1],
  [1, 3],
  [2, 3],
  [3, 3],
];
/**
 * The header's other forms (and the notes and controls around it), each on a coin send: a test app (the badge, class
 * `with-badge`), a framed page (the frame note), a wallet other apps use (the shared-wallet line under the header), an
 * out-of-policy request with automatic approvals on (its note and "Stop auto-approving"), and auto-approve paused.
 */
export const VARIANTS: readonly { readonly name: string; readonly over: Record<string, unknown> }[] = [
  { name: 'variant: a test app', over: { testApp: true } },
  { name: 'variant: a framed page', over: { frame: { top: 'https://coffeeclub.example' } } },
  { name: 'variant: a wallet other apps use', over: { otherApps: { count: 2, names: ['Coffee Club', 'Shop'] } } },
  { name: 'variant: out of policy, automatic approvals on', over: { autoApprove: { label: 'Swaps', active: true, reason: 'daily_count_reached' } } },
  { name: 'variant: auto-approve paused', over: { autoApprovePaused: true } },
  { name: 'variant: a framed test app other apps use', over: { testApp: true, frame: { top: 'https://coffeeclub.example' }, otherApps: { count: 2, names: ['Coffee Club', 'Shop'] } } },
];
export const placeName = (name: string, [p, q]: readonly [number, number]): string => `${name} @ ${p} of ${q}`;

/** An automatic-approvals request (a policy the window checks) at `position` of `queued`. */
export function consentAt(position: number, queued: number): Record<string, unknown> {
  const v = validateAutoApprovePolicy(policyJson());
  if (!v.ok) throw new Error('fixture policy is invalid');
  return { v: 1, t: 'hana:consent-request', id: 'c'.repeat(32), appName: 'Partner App', parentOrigin: PARTNER, policy: JSON.parse(JSON.stringify(v.policy)), policyId: policyId(v.policy), expiresAtMs: T0 + 3_600_000, position, queued };
}

/**
 * Draws `msg` in a fresh window with `over` on top of the test env, and returns `#app`'s HTML; with `answer`, after a
 * guarded Approve (or Allow) or a Reject (or Don't allow): the screen after the answer. Uses fake timers itself.
 */
export function drawWindow(msg: Record<string, unknown>, opts: { sponsor?: boolean; over?: Partial<HanaEnv>; answer?: 'approve' | 'reject' } = {}): string {
  resetDom();
  vi.setSystemTime(opts.sponsor ? SPONSOR_NOW_MS : T0);
  const win = new FakeWindow('/approve');
  const vault = remoteWindow();
  win.opener = asWindow(vault);
  const env = { ...ENV, ...(opts.sponsor ? SPONSOR_ENV : {}), ...(opts.over ?? {}) } as HanaEnv;
  const page = startApprovePage({ win, env, isGesture: () => true });
  win.dispatch('focus');
  win.message(msg, ENV.vaultOrigin, vault);
  if (opts.answer) {
    const row = document.querySelector('.actions.decide') as HTMLElement;
    const btn = row.children[opts.answer === 'approve' ? 1 : 0] as HTMLButtonElement;
    vi.advanceTimersByTime(GUARD_DELAY_MS);
    win.dispatch('pointermove', { pointerType: 'mouse', movementX: 3, movementY: 1 });
    win.dispatch('pointerdown', { pointerType: 'mouse' });
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
  }
  const html = (document.getElementById('app') as HTMLElement).innerHTML;
  page.stop();
  return html;
}

/** The names `queueWindows` draws, in its order: every fixture, every variant, then the automatic-approvals window. */
export const queueSources = (): readonly string[] => [...FIXTURES.map((f) => f.name), ...VARIANTS.map((v) => v.name), 'consent'];

/**
 * Every fixture at every place, by `placeName`: `#app`'s HTML with `over` on top of the test env. `only`: one of
 * `queueSources()`, for a test that takes them one at a time.
 */
export function queueWindows(over: Partial<HanaEnv> = {}, only?: string): Record<string, string> {
  const out: Record<string, string> = {};
  const wanted = (name: string): boolean => only === undefined || only === name;
  vi.useFakeTimers();
  try {
    for (const f of FIXTURES.filter((x) => wanted(x.name)))
      for (const place of PLACES) {
        const m = f.make();
        m.id = 'f'.repeat(32);
        m.position = place[0];
        m.queued = place[1];
        out[placeName(f.name, place)] = drawWindow(m, { sponsor: f.sponsor === true, over });
      }
    for (const v of VARIANTS.filter((x) => wanted(x.name)))
      for (const place of PLACES) out[placeName(v.name, place)] = drawWindow(coinSend({ ...v.over, id: 'f'.repeat(32), position: place[0], queued: place[1] }), { over });
    if (wanted('consent')) for (const place of PLACES) out[placeName('consent', place)] = drawWindow(consentAt(place[0], place[1]), { over });
  } finally {
    vi.useRealTimers();
  }
  return out;
}

/** The screens after an answer, by name, with `over` on top of the test env. */
export function answeredScreens(over: Partial<HanaEnv> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  vi.useFakeTimers();
  try {
    for (const place of PLACES)
      for (const answer of ['approve', 'reject'] as const) {
        const m = coinSend({ id: 'f'.repeat(32), position: place[0], queued: place[1] });
        out[placeName(`answered: a coin send, ${answer}`, place)] = drawWindow(m, { over, answer });
        out[placeName(`answered: automatic approvals, ${answer}`, place)] = drawWindow(consentAt(place[0], place[1]), { over, answer });
      }
    const unreadable = FIXTURES.find((f) => f.unreadable === true);
    if (!unreadable) throw new Error('no unreadable fixture');
    for (const place of PLACES) {
      const m = unreadable.make();
      m.id = 'f'.repeat(32);
      m.position = place[0];
      m.queued = place[1];
      out[placeName('answered: a request the window can’t read, reject', place)] = drawWindow(m, { over, answer: 'reject' });
    }
  } finally {
    vi.useRealTimers();
  }
  return out;
}

export const sha256 = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');

/** Whether a window's HTML is kept whole in the golden file (else as its SHA-256). */
export const keptWhole = (name: string): boolean => name.startsWith('answered: ') || name.endsWith(' @ 2 of 3') || name.startsWith('EVM transaction: a coin send @ ');

/** The golden file's content: the switch-off windows (`over` empty), whole or hashed (`keptWhole`). */
export function goldenQueueOff(over: Partial<HanaEnv> = {}): { whole: Record<string, string>; sha256: Record<string, string> } {
  const all = { ...queueWindows(over), ...answeredScreens(over) };
  const whole: Record<string, string> = {};
  const hashed: Record<string, string> = {};
  for (const [name, html] of Object.entries(all)) {
    if (keptWhole(name)) whole[name] = html;
    else hashed[name] = sha256(html);
  }
  return { whole, sha256: hashed };
}
