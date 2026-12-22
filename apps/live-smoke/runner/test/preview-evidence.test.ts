// The preview checks' verdicts (plan section 3, "Telling refusals apart"): each row of the evidence table, in order,
// and what the window must and must not show for each call.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { WATCHER_MISSING, COULDNT_TRY_TEXT, LOADING_TEXT, NOTHING_FOUND_TEXT, expectSelfSend, corsBlockedHosts, loginPolicyVerdict, refuseOnCors, connectSrcHosts, connectSrcMissing, cspBlockedHosts, expectPlainSend, expectUnknownCall, previewVerdict, type PreviewEvidence, type WindowSnapshot } from '../checks/preview-evidence.ts';
import { KIND_PLANS, PLANNED_CALLS, loginPolicyCheck, previewChecks } from '../checks/preview.ts';
import { defaultChecks } from '../checks/index.ts';
import { Budget, readBudgetFile } from '../budget.ts';

const A = 'rpc-a.example';
const B = 'rpc-b.example';
const OURS = 'auth.example';
const POLICY = `default-src 'none'; script-src 'self'; connect-src 'self' https://${A} https://${B}; frame-ancestors 'none'`;

const card: WindowSnapshot = { states: ['loading', 'result'], card: true, complete: true, rows: [{ dir: 'out', kind: 'native', label: 'Estimate: You send less than 0.000001 ETH' }, { dir: 'in', kind: 'unlisted', label: 'Estimate: You get 1 unit of an unlisted token' }], alerts: [], text: 'Test run Estimate …' };

const evidence = (over: Partial<PreviewEvidence> = {}): PreviewEvidence => ({
  csp: POLICY,
  providers: [A, B],
  consoleLines: [],
  blockedUris: [],
  base: { responses: [{ host: A, status: 200 }, { host: B, status: 200 }], failures: [], ourHosts: new Set([OURS]), providerHosts: new Set([A, B]) },
  expectation: { met: true, expectation: 'the card' },
  answers: [
    { host: A, answered: 3, statuses: [200, 200, 200], bytes: 900, maxMs: 120 },
    { host: B, answered: 3, statuses: [200, 200, 200], bytes: 910, maxMs: 140 },
  ],
  ...over,
});

describe('the /approve policy', () => {
  it('reads connect-src hosts, ignoring keywords; a provider left out, or no header, is missing', () => {
    expect(connectSrcHosts(POLICY)).toEqual([A, B]);
    expect(connectSrcHosts("default-src 'self'")).toEqual([]);
    expect(connectSrcMissing(POLICY, [A, B])).toEqual([]);
    expect(connectSrcMissing(`connect-src 'self' https://${A}`, [A, B])).toEqual([B]);
    expect(connectSrcMissing(null, [A, B])).toEqual([A, B]);
  });

  it('names the hosts a console line or a securitypolicyviolation refused; other console lines are not CSP', () => {
    const line = `Refused to connect to 'https://${B}/' because it violates the following Content Security Policy directive: "connect-src 'self'".`;
    expect(cspBlockedHosts([line, 'Uncaught TypeError: x'], [`https://${A}/`])).toEqual([A, B]);
    expect(cspBlockedHosts([`Connecting to 'https://${A}/' violates the following Content Security Policy directive: "connect-src 'self'".`], [])).toEqual([A]);
    expect(cspBlockedHosts([`Fetch API cannot load https://${B}/. Refused to connect because it violates the document's Content Security Policy.`], [])).toEqual([B]);
    expect(cspBlockedHosts(['Failed to fetch'], [])).toEqual([]);
  });
});

describe('the verdict, row by row', () => {
  it('both providers answered and the window is as expected: passed', () => {
    expect(previewVerdict(evidence())).toEqual({ kind: 'passed' });
  });

  it('a console CSP violation is ours, even when the window looks right', () => {
    const line = `Refused to connect to 'https://${A}/' because it violates the following Content Security Policy directive`;
    expect(previewVerdict(evidence({ consoleLines: [line] }))).toEqual({ kind: 'ours', reason: `Content Security Policy refused ${A}` });
  });

  it('connect-src missing a provider is ours, before any provider trouble', () => {
    const v = previewVerdict(evidence({ csp: `connect-src https://${A}`, base: { ...evidence().base, responses: [{ host: A, status: 429 }] } }));
    expect(v).toEqual({ kind: 'ours', reason: `Content Security Policy refused ${B}` });
  });

  it('no window opened: the policy is not judged (nothing was read), the window is', () => {
    expect(previewVerdict(evidence({ csp: undefined, expectation: { met: false, expectation: 'an approval window' } }))).toMatchObject({ kind: 'ours', reason: expect.stringContaining('an approval window') });
  });

  it('a console CORS line and a bare net::ERR_FAILED: provider cors, not slow or down', () => {
    const line = `Access to fetch at 'https://${B}/' from origin 'https://${OURS}' has been blocked by CORS policy: No 'Access-Control-Allow-Origin' header is present on the requested resource.`;
    expect(corsBlockedHosts([line, `Access to fetch at 'https://elsewhere.example/' has been blocked by CORS policy`], [A, B])).toEqual([B]);
    const failed = { ...evidence().base, failures: [{ host: B, timedOut: false, cors: false }] };
    expect(previewVerdict(evidence({ base: failed }))).toMatchObject({ kind: 'provider', host: B, cause: 'slow-or-down' });
    expect(previewVerdict(evidence({ base: failed, consoleLines: [line] }))).toMatchObject({ kind: 'provider', host: B, cause: 'cors' });
    // An answer without access-control-allow-origin for the window: CORS, though it read as a 200.
    const answers = evidence().answers.map((a) => (a.host === A ? { ...a, corsRefused: true } : a));
    expect(previewVerdict(evidence({ answers, expectation: { met: false, expectation: 'the card' } }))).toMatchObject({ kind: 'provider', host: A, cause: 'cors' });
    // The console line alone (the failure not seen yet): still CORS.
    expect(previewVerdict(evidence({ consoleLines: [line] }))).toMatchObject({ kind: 'provider', host: B, cause: 'cors' });
  });

  it('a provider CORS verdict refuses that host for the rest of the run (its 429 may hide behind CORS); no other verdict does', () => {
    const budget = new Budget(new Map([[A, 12], [B, 12]]));
    refuseOnCors({ kind: 'provider', host: A, cause: 'slow-or-down', reason: 'x' }, budget);
    refuseOnCors({ kind: 'ours', reason: 'x' }, budget);
    expect(budget.refusedOf(A)).toBeNull();
    const line = `Access to fetch at 'https://${B}/' from origin 'https://${OURS}' has been blocked by CORS policy`;
    refuseOnCors(previewVerdict(evidence({ consoleLines: [line] })), budget);
    expect(budget.refusedOf(B)).toBe('CORS');
    expect(budget.deny({ [B]: 4 })).toMatchObject({ host: B, why: 'refused' });
    expect(budget.refusedOf(A)).toBeNull();
  });

  it('CORS from a provider: provider, the host named', () => {
    expect(previewVerdict(evidence({ base: { ...evidence().base, failures: [{ host: B, timedOut: false, cors: true }] } }))).toMatchObject({ kind: 'provider', host: B, cause: 'cors' });
  });

  it.each([429, 403])('HTTP %i from a provider: provider quota, never retried', (status) => {
    const v = previewVerdict(evidence({ base: { ...evidence().base, responses: [{ host: A, status }, { host: B, status: 200 }] }, expectation: { met: false, expectation: 'the card' } }));
    expect(v).toMatchObject({ kind: 'provider', host: A, cause: 'quota' });
  });

  it('a JSON-RPC limit body: provider quota', () => {
    expect(previewVerdict(evidence({ base: { ...evidence().base, responses: [{ host: B, status: 200, limitError: true }] } }))).toMatchObject({ kind: 'provider', host: B, cause: 'quota', reason: expect.stringContaining('a limit error') });
  });

  it('a timeout or a 5xx from a provider: slow or down, named', () => {
    expect(previewVerdict(evidence({ base: { ...evidence().base, failures: [{ host: A, timedOut: true }] } }))).toMatchObject({ kind: 'provider', host: A, cause: 'slow-or-down', reason: `${A}: a timeout` });
    expect(previewVerdict(evidence({ base: { ...evidence().base, responses: [{ host: B, status: 502 }] } }))).toMatchObject({ kind: 'provider', host: B, cause: 'slow-or-down', reason: `${B}: HTTP 502` });
  });

  it('a 5xx from a Worker of ours: ours', () => {
    expect(previewVerdict(evidence({ base: { ...evidence().base, responses: [{ host: OURS, status: 500 }] } }))).toEqual({ kind: 'ours', reason: `${OURS} answered HTTP 500` });
  });

  it('the watcher didn’t start: never a pass; a failure that rests on its states is the harness’s', () => {
    const missing = { kind: 'harness', reason: WATCHER_MISSING };
    const unwatched = { ...card, states: [], watching: false };
    expect(previewVerdict(evidence({ watching: false }))).toEqual(missing);
    expect(previewVerdict(evidence({ watching: false, expectation: expectUnknownCall(unwatched) }))).toEqual(missing);
    expect(previewVerdict(evidence({ watching: true }))).toEqual({ kind: 'passed' });
    const quiet: WindowSnapshot = { states: [], watching: false, card: false, complete: false, rows: [], alerts: [], text: '' };
    expect(previewVerdict(evidence({ watching: false, expectation: expectPlainSend(quiet, { [A]: 1, [B]: 1 }, [A, B]) }))).toEqual(missing);
  });

  it('the watcher didn’t start, but what is plainly seen is still ours, with the lines in the reason', () => {
    const posts = { [A]: 1, [B]: 1 };
    const seen: WindowSnapshot = { states: [], watching: false, card: false, complete: false, rows: [], alerts: [{ level: 'warning', code: 'not-tried' }], text: 'x' };
    for (const e of [expectPlainSend(seen, posts, [A, B]), expectSelfSend(seen, posts, [A, B]), expectUnknownCall(seen)]) {
      expect(previewVerdict(evidence({ watching: false, expectation: e }))).toMatchObject({ kind: 'ours', reason: expect.stringContaining('(slot not watched, lines warning not-tried)') });
    }
    const said = { ...seen, alerts: [], text: COULDNT_TRY_TEXT };
    expect(previewVerdict(evidence({ watching: false, expectation: expectUnknownCall(said) })).kind).toBe('ours');
    expect(previewVerdict(evidence({ watching: false, expectation: expectPlainSend({ ...seen, alerts: [], card: true }, posts, [A, B]) }))).toMatchObject({ kind: 'ours', reason: expect.stringContaining('card showed') });
    expect(previewVerdict(evidence({ watching: false, expectation: { met: false, plain: true, expectation: 'data-result "rejected" after Reject, got "signed"' } })).kind).toBe('ours');
    expect(previewVerdict(evidence({ watching: false, csp: `connect-src https://${A}` }))).toMatchObject({ kind: 'ours', reason: expect.stringContaining(B) });
    expect(previewVerdict(evidence({ watching: false, base: { ...evidence().base, responses: [{ host: A, status: 429 }] } }))).toMatchObject({ kind: 'provider', host: A });
  });

  it('both answered 200 and the window still disagrees: ours, with each provider’s answers (counts, sizes, times; never bodies)', () => {
    const v = previewVerdict(evidence({ expectation: { met: false, expectation: 'the card; it said nothing' } }));
    expect(v).toEqual({ kind: 'ours', reason: `expected the card; it said nothing; providers: ${A} 3× [200] 900 B, max 120 ms; ${B} 3× [200] 910 B, max 140 ms` });
  });
});

describe('the unknown call’s window', () => {
  it('the loading line, then the complete card: the coin leaving, an unlisted token (WETH9) arriving: met', () => {
    expect(expectUnknownCall(card).met).toBe(true);
  });

  it.each<[string, Partial<WindowSnapshot>, RegExp]>([
    ['"couldn’t try this out first"', { states: ['loading', 'unavailable'], card: false, rows: [], text: COULDNT_TRY_TEXT }, /couldn’t try/u],
    ['the amber "not tried" line', { states: ['loading', 'not-tried'], card: false, rows: [] }, /couldn’t try/u],
    ['no loading line first', { states: ['result'] }, /loading line/u],
    ['no card', { states: ['loading', 'none'], card: false, rows: [] }, /no "Test run" card/u],
    ['a line in the card', { alerts: [{ level: 'warning', code: 'not-measured' }] }, /has a line/u],
    ['no row', { rows: [] }, /rows: none/u],
    ['nothing arriving', { rows: [{ dir: 'out', kind: 'native', label: 'ETH' }] }, /rows: out native \(/u],
    ['a listed token arriving instead', { rows: [{ dir: 'out', kind: 'native', label: 'ETH' }, { dir: 'in', kind: 'listed', label: 'USDC' }] }, /rows: out native, in listed/u],
    ['not complete', { complete: false }, /not complete/u],
    ['"couldn’t try this out first" in the text alone', { text: `Test run ${COULDNT_TRY_TEXT}` }, /couldn’t try/u],
    ['an extra row', { rows: [{ dir: 'out', kind: 'native', label: 'ETH' }, { dir: 'in', kind: 'unlisted', label: 'Unlisted token' }, { dir: 'in', kind: 'unlisted', label: 'Unlisted token' }] }, /rows: out native, in unlisted, in unlisted/u],
    ['a not-tried state with no line', { states: ['loading', 'not-tried', 'result'] }, /couldn’t try/u],
    ['a changed state with no line', { states: ['loading', 'changed'] }, /no "Test run" card/u],
    ['a card while the last state isn’t result', { states: ['loading', 'result', 'rechecking'] }, /no "Test run" card/u],
  ])('%s: not met', (_name, over, why) => {
    const e = expectUnknownCall({ ...card, ...over });
    expect(e.met).toBe(false);
    expect(e.expectation).toMatch(why);
  });
});

describe('the plain send’s window', () => {
  const quiet: WindowSnapshot = { states: ['none'], card: false, complete: false, rows: [], alerts: [], text: '' };

  it('no line, no card, and both providers got eth_simulateV1: met', () => {
    expect(expectPlainSend(quiet, { [A]: 2, [B]: 2 }, [A, B]).met).toBe(true);
  });

  it.each<[string, Partial<WindowSnapshot>, Record<string, number>, RegExp]>([
    ['a provider not asked', {}, { [A]: 2 }, new RegExp(`no eth_simulateV1 POST to ${B.replace('.', '\\.')}`, 'u')],
    ['an amber line', { states: ['none', 'not-tried'], alerts: [{ level: 'warning', code: 'not-tried' }] }, { [A]: 1, [B]: 1 }, /a preview line showed/u],
    // Sepolia on 2026-12-22, the first live run, as reported (its watcher had recorded no state).
    ['the amber line alone, no state recorded', { alerts: [{ level: 'warning', code: 'not-tried' }], states: [] }, { [A]: 3, [B]: 3 }, /a preview line showed/u],
    ['a red line', { states: ['none', 'result'], card: true, alerts: [{ level: 'danger', code: 'more-leaving' }] }, { [A]: 1, [B]: 1 }, /a preview line showed/u],
    ['"couldn’t try this out first"', { states: ['none', 'unavailable'], text: COULDNT_TRY_TEXT }, { [A]: 1, [B]: 1 }, /a preview line showed/u],
    ['the "nothing moved" card (a send of 0)', { states: ['loading', 'result'], card: true, complete: true, text: 'Test run Estimate In the test run none of your coins or tokens moved' }, { [A]: 1, [B]: 1 }, /card showed/u],
    ['no slot in the window at all', { states: [] }, { [A]: 1, [B]: 1 }, /never in the window/u],
    ['the loading line', { states: ['loading', 'none'] }, { [A]: 1, [B]: 1 }, /quiet state/u],
  ])('%s: not met', (_name, over, posts, why) => {
    const e = expectPlainSend({ ...quiet, ...over }, posts, [A, B]);
    expect(e.met).toBe(false);
    expect(e.expectation).toMatch(why);
  });
});

describe('/login’s policy, once per run', () => {
  it('names no preview provider: passed; one named, none at all, or not a 200: ours', () => {
    expect(loginPolicyVerdict("frame-ancestors 'none'", 200, [A, B])).toEqual({ kind: 'passed' });
    expect(loginPolicyVerdict(`default-src 'self'; connect-src 'self' https://${OURS}`, 200, [A, B])).toEqual({ kind: 'passed' });
    expect(loginPolicyVerdict(`connect-src https://${OURS} https://${B}`, 200, [A, B])).toEqual({ kind: 'ours', reason: `/login's Content Security Policy names ${B}` });
    expect(loginPolicyVerdict(null, 200, [A, B])).toEqual({ kind: 'ours', reason: '/login has no Content Security Policy' });
    expect(loginPolicyVerdict(POLICY, 302, [A, B])).toEqual({ kind: 'ours', reason: '/login answered HTTP 302' });
  });

  it('runs in one engine only and plans no provider call', () => {
    expect(loginPolicyCheck.engines).toEqual(['chromium']);
    expect(loginPolicyCheck.uses).toBeUndefined();
  });
});

describe('the send to yourself’s window', () => {
  const nothing: WindowSnapshot = { states: ['loading', 'result'], card: true, complete: true, rows: [], alerts: [], text: `Test run Estimate ${NOTHING_FOUND_TEXT} It can’t see every kind of change.` };

  it('the "nothing moved" card with no row, and both providers got eth_simulateV1: met', () => {
    expect(expectSelfSend(nothing, { [A]: 2, [B]: 2 }, [A, B]).met).toBe(true);
  });

  it.each<[string, Partial<WindowSnapshot>, Record<string, number>, RegExp]>([
    ['a provider not asked', {}, { [A]: 2 }, new RegExp(`no eth_simulateV1 POST to ${B.replace('.', '\\.')}`, 'u')],
    ['an amber line', { alerts: [{ level: 'warning', code: 'not-measured' }] }, { [A]: 1, [B]: 1 }, /a preview line showed/u],
    ['a red line', { alerts: [{ level: 'danger', code: 'more-leaving' }] }, { [A]: 1, [B]: 1 }, /a preview line showed/u],
    ['"couldn’t try this out first"', { states: ['loading', 'unavailable'], card: false, text: COULDNT_TRY_TEXT }, { [A]: 1, [B]: 1 }, /a preview line showed/u],
    ['a not-tried state with no line', { states: ['loading', 'not-tried', 'result'] }, { [A]: 1, [B]: 1 }, /a preview line showed/u],
    ['a row', { rows: [{ dir: 'out', kind: 'native', label: 'ETH' }] }, { [A]: 1, [B]: 1 }, /has rows: out native/u],
    ['no card (the window as without the preview)', { states: ['none'], card: false, text: '' }, { [A]: 1, [B]: 1 }, /no "nothing moved" card/u],
    ['a card without the "nothing moved" text', { text: 'Test run Estimate' }, { [A]: 1, [B]: 1 }, /no "nothing moved" card/u],
    ['a card while the last state isn’t result', { states: ['loading', 'result', 'rechecking'] }, { [A]: 1, [B]: 1 }, /no "nothing moved" card/u],
  ])('%s: not met', (_name, over, posts, why) => {
    const e = expectSelfSend({ ...nothing, ...over }, posts, [A, B]);
    expect(e.met).toBe(false);
    expect(e.expectation).toMatch(why);
  });
});

describe('what each kind presses, and the result it then needs', () => {
  it('only the plain send may end its wait on the providers’ silence; both cards are waited for', () => {
    expect(Object.fromEntries(Object.entries(KIND_PLANS).map(([k, p]) => [k, p.silent]))).toEqual({ 'unknown-call': false, 'plain-send': true, 'self-send': false });
  });

  it('only the unknown call approves and must be signed; both sends reject and must be rejected', () => {
    expect(Object.fromEntries(Object.entries(KIND_PLANS).map(([k, p]) => [k, [p.decision, p.want]]))).toEqual({
      'unknown-call': ['Approve', 'signed'],
      'plain-send': ['Reject', 'rejected'],
      'self-send': ['Reject', 'rejected'],
    });
  });

  it('each kind judges its window with its own expectation', () => {
    const quiet: WindowSnapshot = { states: ['none'], card: false, complete: false, rows: [], alerts: [], text: '' };
    const nothing: WindowSnapshot = { states: ['loading', 'result'], card: true, complete: true, rows: [], alerts: [], text: `Test run ${NOTHING_FOUND_TEXT}` };
    const posts = { [A]: 1, [B]: 1 };
    // The unknown call's card passes only its own; the plain send's quiet window only its own; the self-send's card only its own.
    expect([card, quiet, nothing].map((s) => KIND_PLANS['unknown-call'].expect(s, posts, [A, B]).met)).toEqual([true, false, false]);
    expect([card, quiet, nothing].map((s) => KIND_PLANS['plain-send'].expect(s, posts, [A, B]).met)).toEqual([false, true, false]);
    expect([card, quiet, nothing].map((s) => KIND_PLANS['self-send'].expect(s, posts, [A, B]).met)).toEqual([false, false, true]);
  });
});

describe('the checks', () => {
  it('six, per chain the unknown call, the plain send, then the send to yourself, registered last, after the checks that call no provider', () => {
    expect(previewChecks.map((c) => c.id)).toEqual(['unknown-call-84532', 'plain-send-84532', 'self-send-84532', 'unknown-call-11155111', 'plain-send-11155111', 'self-send-11155111']);
    expect(defaultChecks().select().map((c) => c.id)).toEqual(['personal-sign', 'window-reload', 'window-close', 'window-try-again', 'login-policy', ...previewChecks.map((c) => c.id)]);
  });

  it('each plans its calls on its own chain’s two providers only, and a chain’s two windows fit the cap per provider', () => {
    const origins = { previewHosts: { '84532': [A, B], '11155111': ['s-a.example', 's-b.example'] } } as never;
    expect(previewChecks[0]?.uses?.(origins)).toEqual({ [A]: PLANNED_CALLS['unknown-call'], [B]: PLANNED_CALLS['unknown-call'] });
    expect(previewChecks[4]?.uses?.(origins)).toEqual({ 's-a.example': PLANNED_CALLS['plain-send'], 's-b.example': PLANNED_CALLS['plain-send'] });
    expect(previewChecks[5]?.uses?.(origins)).toEqual({ 's-a.example': PLANNED_CALLS['self-send'], 's-b.example': PLANNED_CALLS['self-send'] });
    const cap = readBudgetFile().caps.evmPreviewProvider;
    expect(PLANNED_CALLS['unknown-call'] + PLANNED_CALLS['plain-send']).toBeLessThanOrEqual(cap);
    // 14 planned for a chain's three windows, over the cap: the send to yourself runs last and the budget gates it on
    // what was really spent (run.test.ts: at the first two windows' whole plan it is "not run: budget").
    expect(PLANNED_CALLS['unknown-call'] + PLANNED_CALLS['plain-send'] + PLANNED_CALLS['self-send']).toBe(14);
  });

  it('the window’s words it looks for are the window’s own (render-preview.ts)', () => {
    const src = readFileSync(new URL('../../../../packages/web/src/auth/preview/render-preview.ts', import.meta.url), 'utf8');
    expect(src).toContain(`loading: '${LOADING_TEXT}'`);
    expect(COULDNT_TRY_TEXT).toBe('Journear couldn’t try this out first.');
    expect(src).toContain(`nothingFound: '${NOTHING_FOUND_TEXT}`);
    expect(src).toContain('couldn’t try this out first.`');
  });
});
