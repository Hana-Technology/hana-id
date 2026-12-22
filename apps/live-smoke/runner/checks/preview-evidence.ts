// The preview checks' evidence, as plain data, and what it means (plan section 3, "Telling refusals apart"). No
// Playwright here: the check (preview.ts) collects, these functions judge, so every verdict is unit-tested.
import type { Budget } from '../budget.ts';
import { classify, type Evidence, type Verdict } from '../verdicts.ts';

/** What the approval window's preview slot did, as the watcher (in-page.ts) saw it. */
export interface WindowSnapshot {
  /** The slot's `data-state` values in the order they appeared (`loading`, `result`, `none`, `unavailable`, …). */
  states: readonly string[];
  /** False: the watcher didn't start, so `states` says nothing. */
  watching?: boolean;
  /** The "Test run" card is in the slot. */
  card: boolean;
  /** The card's `data-complete`: every change of the run was measured. */
  complete: boolean;
  /** The card's rows: leaving or arriving, the token's kind (`native`, `listed`, `unlisted`, …) and the row's label. */
  rows: readonly { dir: 'out' | 'in'; kind: string; label: string }[];
  /** Red (`danger`) and amber (`warning`) lines inside the slot, as their class names' code. */
  alerts: readonly { level: 'danger' | 'warning'; code: string }[];
  /** The slot's whole text, for the "couldn't try this out first" line. */
  text: string;
}

export const LOADING_TEXT = 'Checking what this would do…';
export const COULDNT_TRY_TEXT = 'Journear couldn’t try this out first.';

export interface Expectation {
  met: boolean;
  expectation: string;
  /** Not met by something seen without the watcher's states (a line, a card, a result): it stands when they are missing. */
  plain?: boolean;
}

/** Hosts named in a policy's `connect-src` (host and port, as the ledger keys them); `'self'` and schemes dropped. */
export function connectSrcHosts(csp: string): string[] {
  const directive = csp
    .split(';')
    .map((d) => d.trim().split(/\s+/u))
    .find((parts) => parts[0]?.toLowerCase() === 'connect-src');
  if (!directive) return [];
  const hosts: string[] = [];
  for (const source of directive.slice(1)) {
    try {
      const u = new URL(source);
      if (u.protocol === 'http:' || u.protocol === 'https:') hosts.push(u.host);
    } catch {
      // 'self', 'none', a bare scheme: not a provider.
    }
  }
  return hosts;
}

/** The chain's providers the `/approve` response's `connect-src` doesn't list (all of them when there was no header). */
export function connectSrcMissing(csp: string | null, providers: readonly string[]): string[] {
  if (csp === null) return [...providers];
  const listed = new Set(connectSrcHosts(csp));
  return providers.filter((h) => !listed.has(h));
}

/**
 * Hosts a CSP refused, from the window's console lines ("Refused to connect to 'https://host/…' because it violates
 * … Content Security Policy") and its `securitypolicyviolation` events' blocked URLs.
 */
export function cspBlockedHosts(consoleLines: readonly string[], blockedUris: readonly string[]): string[] {
  const hosts = new Set<string>();
  const add = (url: string) => {
    try {
      const u = new URL(url);
      if (u.protocol === 'http:' || u.protocol === 'https:') hosts.add(u.host);
    } catch {
      hosts.add(url || 'an unnamed host');
    }
  };
  for (const line of consoleLines) {
    if (!/Content Security Policy/iu.test(line)) continue;
    // Chromium's wording varies ("Refused to connect to '…'", "Connecting to '…' violates …", "Fetch API cannot load
    // … . Refused to connect …"): the blocked URL comes before the policy's own text, so the first URL is it.
    const named = /https?:\/\/[^\s'"]+/u.exec(line)?.[0]?.replace(/\.$/u, '');
    add(named ?? '');
  }
  for (const uri of blockedUris) add(uri);
  return [...hosts].sort();
}

/**
 * The sign-in page's policy (`GET {authOrigin}/login`, once per run): it must name none of the preview's providers,
 * which only the approval window may reach.
 */
export function loginPolicyVerdict(csp: string | null, status: number, previewProviders: readonly string[]): Verdict {
  if (status !== 200) return { kind: 'ours', reason: `/login answered HTTP ${status}` };
  if (csp === null) return { kind: 'ours', reason: '/login has no Content Security Policy' };
  const named = connectSrcHosts(csp).filter((h) => previewProviders.includes(h));
  return named.length ? { kind: 'ours', reason: `/login's Content Security Policy names ${named.join(', ')}` } : { kind: 'passed' };
}

const shown = (s: WindowSnapshot) => `slot ${s.watching === false ? 'not watched' : s.states.length ? s.states.join(' → ') : 'never shown'}${s.alerts.length ? `, lines ${s.alerts.map((a) => `${a.level} ${a.code}`).join(', ')}` : ''}`;

/** The two ways an expectation fails: by the watcher's states, or by something plainly in the window (`plain`). */
const failing = (want: string, s: WindowSnapshot) => ({
  fail: (why: string): Expectation => ({ met: false, expectation: `${want}; ${why} (${shown(s)})` }),
  plainly: (why: string): Expectation => ({ met: false, plain: true, expectation: `${want}; ${why} (${shown(s)})` }),
});

/**
 * The unknown call (1 wei into the chain's pinned WETH9): the loading line first, then the "Test run" card, complete,
 * with two rows, the coin leaving and an unlisted token (WETH9 is on no token list) arriving, and no line; never
 * "couldn't try this out first".
 */
export function expectUnknownCall(s: WindowSnapshot): Expectation {
  const want = `"${LOADING_TEXT}", then the "Test run" card, complete, with the coin leaving and an unlisted token arriving, and no line`;
  const { fail, plainly } = failing(want, s);
  if (s.text.includes(COULDNT_TRY_TEXT)) return plainly(`it said "${COULDNT_TRY_TEXT}"`);
  if (s.alerts.length) return plainly('the window has a line');
  if (s.states.includes('unavailable') || s.states.includes('not-tried')) return fail(`it said "${COULDNT_TRY_TEXT}"`);
  if (s.states[0] !== 'loading') return fail('the loading line never showed first');
  if (!s.card || s.states.at(-1) !== 'result') return fail('no "Test run" card');
  const rows = s.rows.map((r) => `${r.dir} ${r.kind}`).join(', ');
  if (rows !== 'out native, in unlisted') return fail(`rows: ${rows || 'none'}`);
  if (!s.complete) return fail('the card is not complete');
  return { met: true, expectation: want };
}

/**
 * The plain send (1 wei to the burn address): the window as without the preview, no line and no card, never red or amber,
 * while both of the chain's providers got a POST of `eth_simulateV1`. A coin send with a value has an exact card, so
 * the preview is a silent check: the slot stays empty (its one state is `none`) unless the run finds more leaving or
 * would fail. A run that couldn't finish for a reason of its own (a provider's answer it can't use) also stays silent,
 * so a pass means "asked, and showed nothing", not "tried out and found as expected".
 */
export function expectPlainSend(s: WindowSnapshot, simulatePosts: Readonly<Record<string, number>>, providers: readonly string[]): Expectation {
  const want = 'no preview line or card, and an eth_simulateV1 POST to each of the chain’s providers';
  const { fail, plainly } = failing(want, s);
  if (s.alerts.length || s.text.includes(COULDNT_TRY_TEXT)) return plainly('a preview line showed');
  if (s.states.some((st) => st === 'unavailable' || st === 'not-tried' || st === 'changed')) return fail('a preview line showed');
  if (s.card) return plainly('a "Test run" card showed');
  if (s.states.some((st) => st !== 'none')) return fail('the slot left its quiet state');
  if (s.states.length === 0) return fail('the slot was never in the window');
  const missed = providers.filter((h) => !(simulatePosts[h] ?? 0));
  if (missed.length) return plainly(`no eth_simulateV1 POST to ${missed.join(', ')}`);
  return { met: true, expectation: want };
}

/** The send to yourself's card text: nothing moved but the fee (render-preview.ts `nothingFound`). */
export const NOTHING_FOUND_TEXT = 'In the test run none of your coins or tokens moved, apart from the network fee.';

/**
 * The send to yourself (0, the demo's test send): no red or amber line, ever, and both of the chain's providers got a
 * POST of `eth_simulateV1`. A send to your own address moves nothing, so it has no exact card and core tries it out as
 * an estimate: the loading line, then the "Test run" card with no row and its quiet "nothing moved" text.
 */
export function expectSelfSend(s: WindowSnapshot, simulatePosts: Readonly<Record<string, number>>, providers: readonly string[]): Expectation {
  const want = `no red or amber line; the "Test run" card with no row ("${NOTHING_FOUND_TEXT}"); an eth_simulateV1 POST to each of the chain’s providers`;
  const { fail, plainly } = failing(want, s);
  if (s.alerts.length || s.text.includes(COULDNT_TRY_TEXT)) return plainly('a preview line showed');
  if (s.states.some((st) => st === 'unavailable' || st === 'not-tried' || st === 'changed')) return fail('a preview line showed');
  if (s.rows.length) return plainly(`the card has rows: ${s.rows.map((r) => `${r.dir} ${r.kind}`).join(', ')}`);
  if (!s.card || s.states.at(-1) !== 'result' || !s.text.includes(NOTHING_FOUND_TEXT)) return fail('no "nothing moved" card');
  const missed = providers.filter((h) => !(simulatePosts[h] ?? 0));
  if (missed.length) return plainly(`no eth_simulateV1 POST to ${missed.join(', ')}`);
  return { met: true, expectation: want };
}

/** Each provider's answers in the window: count, statuses and the slowest, never a body (the "ours" verdict's note). */
export interface ProviderAnswers {
  host: string;
  answered: number;
  statuses: readonly number[];
  /** The answers' sizes in bytes, summed. */
  bytes: number;
  /** An answer lacked `access-control-allow-origin` for the window's origin: the browser refused it (CORS). */
  corsRefused?: boolean;
  maxMs: number;
}

export interface PreviewEvidence {
  /** The `/approve` response's policy; null: it had none; undefined: no window opened, so nothing to read. */
  csp: string | null | undefined;
  providers: readonly string[];
  consoleLines: readonly string[];
  blockedUris: readonly string[];
  /** The watcher ran in the window; false: it didn't start, so the slot's states are unknown; undefined: no window. */
  watching?: boolean | undefined;
  base: Omit<Evidence, 'cspBlocked' | 'connectSrcMissing' | 'expectationMet' | 'expectation'>;
  expectation: Expectation;
  answers: readonly ProviderAnswers[];
}

/**
 * Providers a console line says CORS refused ("Access to fetch at 'https://host/' from origin … has been blocked by
 * CORS policy"): the failed request itself only says `net::ERR_FAILED`.
 */
export function corsBlockedHosts(consoleLines: readonly string[], providers: readonly string[]): string[] {
  const hosts = new Set<string>();
  for (const line of consoleLines) {
    if (!/CORS policy|Access-Control-Allow-Origin/iu.test(line)) continue;
    const url = /https?:\/\/[^\s'"]+/u.exec(line)?.[0];
    if (!url) continue;
    try {
      const host = new URL(url).host;
      if (providers.includes(host)) hosts.add(host);
    } catch {
      // Not a URL: not a provider.
    }
  }
  return [...hosts].sort();
}

/** The failures, each marked CORS when the console said so for its host; a CORS line with no failure seen adds one. */
function withCors(failures: Evidence['failures'], cors: readonly string[]): NonNullable<Evidence['failures']> {
  const marked = (failures ?? []).map((f) => (cors.includes(f.host) ? { ...f, cors: true } : f));
  for (const host of cors) if (!marked.some((f) => f.host === host)) marked.push({ host, timedOut: false, cors: true });
  return marked;
}

/** The harness verdict's reason when the in-page watcher left no sign of having started. */
export const WATCHER_MISSING = 'the watcher in the approval window didn’t start, so what the preview showed is unknown';

/** The verdict: section 3's table in order (the runner's `classify`), with each provider's answers on an "ours". */
export function previewVerdict(e: PreviewEvidence): Verdict {
  const v = classify({
    ...e.base,
    failures: withCors(e.base.failures, [...new Set([...corsBlockedHosts(e.consoleLines, e.providers), ...e.answers.filter((a) => a.corsRefused).map((a) => a.host)])]),
    cspBlocked: cspBlockedHosts(e.consoleLines, e.blockedUris),
    connectSrcMissing: e.csp === undefined ? [] : connectSrcMissing(e.csp, e.providers),
    expectationMet: e.expectation.met,
    expectation: e.expectation.expectation,
  });
  // Without the watcher nothing passes, and a failure that rests on its states is unknown. What was seen without it
  // still stands: a refusal, a provider's or a Worker's answer, and what is plainly in the window or on the page.
  if (e.watching === false && (v.kind === 'passed' || (v.kind === 'ours' && v.reason.startsWith('expected ') && !e.expectation.plain))) return { kind: 'harness', reason: WATCHER_MISSING };
  // Only the last row ("both answered and the window still disagrees") carries the answers.
  if (v.kind !== 'ours' || !v.reason.startsWith('expected ') || !e.answers.length) return v;
  const answers = e.answers.map((a) => `${a.host} ${a.answered}× [${[...new Set(a.statuses)].join(',') || 'none'}] ${a.bytes} B, max ${a.maxMs} ms`).join('; ');
  return { kind: 'ours', reason: `${v.reason}; providers: ${answers}` };
}

/**
 * A provider CORS verdict stops that host for the rest of the run, as a 429 does: a refusal without
 * `access-control-allow-origin` reaches the browser as `net::ERR_FAILED`, so the ledger never sees its 429 or 403.
 */
export function refuseOnCors(v: Verdict, budget: Pick<Budget, 'refuse'>): void {
  if (v.kind === 'provider' && v.cause === 'cors') budget.refuse(v.host, 'CORS');
}
