// @vitest-environment happy-dom
// Sui phase 3b: the token-send check on the approval window. Unlike a plain SUI send's test run it HOLDS Approve, and
// with the vault's gate set (a build with `sui.preview`) it is the only stop before signing (the window's decode and
// the signer take a token send with no gate of their own). So every state is tested: off while it runs, on only for an
// exact send or one that would fail; off on a mismatch, a recipient that is an object, a disagreement or no answer,
// with "Check again" for the last two; Approve's re-check runs the whole check again and the press goes through only
// when it is exact again, and never when it can't finish. A plain SUI send stays silent and never held. Scripted
// sources only.
import { type ApprovalDigestInput, approvalDigest, newRequestId } from '@hana-id/core';
import type { SuiTestRunSource, SuiTokenCheck, SuiTokenCheckRequest } from '@hana-id/core/sui-preview';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GUARD_DELAY_MS } from '../../src/auth/approve-guard.ts';
import { startApprovePage } from '../../src/auth/approve-page.ts';
import { TOKEN_CHECK_TEXT } from '../../src/auth/preview/held-check.ts';
import { PREVIEW_TEXT } from '../../src/auth/preview/render-preview.ts';
import { SUI_TOKEN_CHECK_TIMEOUT_MS, SUI_TOKEN_RECHECK_TIMEOUT_MS } from '../../src/auth/preview/sui-token-check.ts';
import { RECHECK_AFTER_MS } from '../../src/auth/preview/window-preview.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { TESTNET_USDC, coin, suiSend, suiTokenSend } from '../sui-bytes.ts';
import { ENV, FakeWindow, PARTNER, type RemoteWindow, asWindow, remoteWindow, resetDom } from './helpers.ts';

const ME = `0x${'05'.repeat(32)}`;
const TO = `0x${'ab'.repeat(32)}`;
const TOKEN_BYTES = suiTokenSend(ME, { to: TO, tokenCoins: [coin(0x21), coin(0x22)] });
const SUI_BLOCK = Object.freeze({ network: 'testnet' as const, graphql: 'https://graphql.testnet.sui.io/graphql' });
const ON: HanaEnv = Object.freeze({ ...ENV, sui: SUI_BLOCK, suiPreview: Object.freeze({ grpc: 'https://sui-a.example', grpcFallback: 'https://sui-b.example.net' }) });
const NO_PREVIEW: HanaEnv = Object.freeze({ ...ENV, sui: SUI_BLOCK });
const RED_ON: HanaEnv = Object.freeze({ ...ON, rejectMainOnRed: true as const });

type Req = Record<string, unknown> & { id: string; bytes: Uint8Array };
const request = (bytes: Uint8Array = TOKEN_BYTES): Req => ({
  v: 1,
  t: 'hana:approve-request',
  id: newRequestId(),
  appName: 'SuiDemo',
  parentOrigin: PARTNER,
  kind: 'sui_tx',
  chain: 'sui',
  address: ME,
  bytes,
  context: { suiNetwork: 'testnet' },
  position: 1,
  queued: 1,
});

const EXACT: SuiTokenCheck = { kind: 'exact' };

interface Scripted extends SuiTestRunSource {
  checks: SuiTokenCheckRequest[];
  plainRuns: number;
}
type Answer = SuiTokenCheck | 'never' | 'throws' | 'rejects';
/** A source answering token checks in turn from `answers` (the last repeats; 'never' never answers; 'throws' throws
 * before returning a promise; 'rejects' returns a rejected one). */
function scripted(...answers: Answer[]): Scripted {
  const s: Scripted = {
    name: 'scripted',
    checks: [],
    plainRuns: 0,
    run() {
      s.plainRuns++;
      return new Promise(() => undefined);
    },
    recheck: () => Promise.resolve('ok'),
    tokenCheck(req) {
      s.checks.push(req);
      const a = answers[Math.min(s.checks.length - 1, answers.length - 1)] as Answer;
      if (a === 'throws') throw new Error('a source that throws');
      if (a === 'rejects') return Promise.reject(new Error('a source that rejects'));
      return a === 'never' ? new Promise(() => undefined) : Promise.resolve(a);
    },
  };
  return s;
}

let win: FakeWindow;
let vault: RemoteWindow;
let page: ReturnType<typeof startApprovePage>;
const primary = () => document.querySelector<HTMLButtonElement>('button.primary, .actions.decide button[data-action="approve"]');
const slot = () => document.querySelector<HTMLElement>('.preview-slot');
const again = () => document.querySelector<HTMLButtonElement>('.token-check-again');
const send = (m: unknown) => win.message(m, ENV.vaultOrigin, vault);
const results = () => vault.postMessage.mock.calls.map((c) => c[0] as Record<string, unknown>).filter((m) => m.t === 'hana:approve-result');
const click = (b: Element | null) => {
  if (!b) return;
  win.dispatch('pointerdown', { pointerType: 'mouse' });
  b.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
};
const arm = () => {
  vi.advanceTimersByTime(GUARD_DELAY_MS);
  win.dispatch('pointermove', { pointerType: 'mouse', movementX: 3, movementY: 1 });
};
const digestOf = (r: Req) => approvalDigest({ id: r.id, kind: r.kind, chain: r.chain, address: r.address, parentOrigin: r.parentOrigin, context: r.context, bytes: r.bytes } as ApprovalDigestInput);
const approved = (r: Req) => [{ v: 1, t: 'hana:approve-result', id: r.id, approved: true, digest: digestOf(r) }];

function start(env: HanaEnv, source?: SuiTestRunSource | null): void {
  win = new FakeWindow('/approve');
  vault = remoteWindow();
  win.opener = asWindow(vault);
  page = startApprovePage({ win, env, isGesture: () => true, fetch: vi.fn(async () => new Response('{}', { status: 500 })), ...(source !== undefined ? { suiTestRun: source } : {}) });
  win.dispatch('focus');
}

/** Arms the guard and presses Approve, even past `disabled` (a stale event, a script): whether it went through. */
async function tryApprove(r: Req): Promise<boolean> {
  arm();
  const b = primary();
  const was = b?.disabled ?? true;
  if (b) b.disabled = false;
  click(b);
  if (b && results().length === 0) b.disabled = was;
  await vi.advanceTimersByTimeAsync(0);
  return results().some((m) => m.id === r.id && m.approved === true);
}

beforeEach(() => {
  resetDom();
  vi.useFakeTimers();
  vi.setSystemTime(1_800_000_000_000);
});
afterEach(() => {
  page?.stop();
  vi.useRealTimers();
});

describe('while the check runs: Approve off', () => {
  it('the loading line, Approve disabled however armed, and a press (even past `disabled`) does nothing', async () => {
    const source = scripted('never');
    start(ON, source);
    const r = request();
    send(r);
    await vi.advanceTimersByTimeAsync(0);
    expect(slot()?.classList.contains('sui-token-check')).toBe(true);
    expect(slot()?.dataset.state).toBe('loading');
    expect(slot()?.textContent).toBe(PREVIEW_TEXT.loading);
    arm();
    expect(primary()?.disabled).toBe(true);
    expect(await tryApprove(r)).toBe(false);
    // The request it checked is the window's own: the decoded send and the exact bytes.
    expect(source.checks[0]?.txBytes).toEqual(TOKEN_BYTES);
    expect(source.checks[0]?.send).toMatchObject({ from: ME, to: TO, coinType: TESTNET_USDC, amount: 25_000_000n, coins: [{ objectId: coin(0x21).objectId }, { objectId: coin(0x22).objectId }] });
    expect(source.plainRuns).toBe(0);
  });

  it('a check that never answers: "couldn’t check" at its limit, Approve still off', async () => {
    start(ON, scripted('never'));
    const r = request();
    send(r);
    await vi.advanceTimersByTimeAsync(SUI_TOKEN_CHECK_TIMEOUT_MS + 1);
    expect(slot()?.textContent).toContain(TOKEN_CHECK_TEXT.couldntCheck);
    expect(again()).not.toBeNull();
    expect(await tryApprove(r)).toBe(false);
  });
});

describe('exact: Approve on', () => {
  it('nothing shown; the press goes through with the same digest', async () => {
    start(ON, scripted(EXACT));
    const r = request();
    send(r);
    await vi.advanceTimersByTimeAsync(0);
    expect(slot()?.dataset.state).toBe('none');
    expect(slot()?.textContent).toBe('');
    arm();
    expect(primary()?.disabled).toBe(false);
    expect(await tryApprove(r)).toBe(true);
    expect(results()).toEqual(approved(r));
  });

  it('a press carried across the result never approves: the guard restarts when it lands', async () => {
    let land: (c: SuiTokenCheck) => void = () => undefined;
    const source = scripted('never');
    source.tokenCheck = () => new Promise((res) => (land = res));
    start(ON, source);
    const r = request();
    send(r);
    arm();
    land(EXACT);
    await vi.advanceTimersByTimeAsync(0);
    click(primary());
    expect(results()).toEqual([]);
    expect(await tryApprove(r)).toBe(true);
  });
});

describe('would fail: the amber line, Approve on (as for a plain send)', () => {
  it('existing words, naming the app', async () => {
    start(ON, scripted({ kind: 'would_fail', err: 'effects:8:1' }));
    const r = request();
    send(r);
    await vi.advanceTimersByTimeAsync(0);
    expect(slot()?.textContent).toContain(PREVIEW_TEXT.lines.would_fail.lead);
    expect(slot()?.textContent).toContain('SuiDemo');
    expect(again()).toBeNull();
    expect(await tryApprove(r)).toBe(true);
  });
});

describe('red, Approve off', () => {
  it.each([
    ['anything but the exact send', { kind: 'not_exact' } as SuiTokenCheck, PREVIEW_TEXT.lines.more_leaving.lead],
    ['a recipient address that is an object (tokens sent there are lost)', { kind: 'lost' } as SuiTokenCheck, 'This isn’t a wallet address. Tokens sent to it would be lost.'],
  ])('%s', async (_, check, words) => {
    start(ON, scripted(check));
    const r = request();
    send(r);
    await vi.advanceTimersByTimeAsync(0);
    expect(slot()?.textContent).toContain(words);
    expect(slot()?.querySelector('[role="alert"]')).not.toBeNull();
    expect(again()).toBeNull();
    arm();
    expect(primary()?.disabled).toBe(true);
    expect(await tryApprove(r)).toBe(false);
  });

  it('with reject-first on, the buttons turn red', async () => {
    start(RED_ON, scripted({ kind: 'lost' }));
    send(request());
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelector('.actions.decide')?.getAttribute('data-form')).toBe('red');
  });
});

describe('didn’t agree, or couldn’t check: Approve off, “Check again”', () => {
  it.each([
    ['couldn’t check', { kind: 'unavailable', why: 'refused' } as SuiTokenCheck, TOKEN_CHECK_TEXT.couldntCheck],
    ['didn’t agree', { kind: 'disagree' } as SuiTokenCheck, TOKEN_CHECK_TEXT.disagree],
  ])('%s: the line and the button; “Check again” runs it again, and an exact answer then turns Approve on', async (_, first, words) => {
    const source = scripted(first, EXACT);
    start(ON, source);
    const r = request();
    send(r);
    await vi.advanceTimersByTimeAsync(0);
    expect(slot()?.textContent).toContain(words);
    expect(again()?.textContent).toBe('Check again');
    arm();
    expect(primary()?.disabled).toBe(true);
    expect(await tryApprove(r)).toBe(false);
    click(again());
    expect(slot()?.textContent).toBe(PREVIEW_TEXT.loading);
    await vi.advanceTimersByTimeAsync(0);
    expect(source.checks).toHaveLength(2);
    expect(await tryApprove(r)).toBe(true);
  });

  it('“Check again” turns Approve off at once, and a second press of it while it runs does nothing more', async () => {
    let land: (c: SuiTokenCheck) => void = () => undefined;
    const source = scripted({ kind: 'unavailable', why: 'refused' });
    start(ON, source);
    const r = request();
    send(r);
    await vi.advanceTimersByTimeAsync(0);
    source.tokenCheck = (req) => {
      source.checks.push(req);
      return new Promise((res) => (land = res));
    };
    click(again());
    click(again());
    expect(source.checks).toHaveLength(2);
    expect(await tryApprove(r)).toBe(false);
    land(EXACT);
    await vi.advanceTimersByTimeAsync(0);
    expect(await tryApprove(r)).toBe(true);
  });

  it('a build with no providers (no `sui.preview`; the vault refuses those first): nothing runs, “couldn’t check”, no button, Approve off', async () => {
    start(NO_PREVIEW);
    const r = request();
    send(r);
    await vi.advanceTimersByTimeAsync(0);
    expect(slot()?.textContent).toContain(TOKEN_CHECK_TEXT.couldntCheck);
    expect(again()).toBeNull();
    arm();
    expect(primary()?.disabled).toBe(true);
    expect(await tryApprove(r)).toBe(false);
  });
});

describe('a source that throws or rejects: “couldn’t check”, never stuck on “Checking…”', () => {
  it.each(['throws', 'rejects'] as const)('the check %s: “couldn’t check” with “Check again”, Approve off', async (how) => {
    const source = scripted(how, EXACT);
    start(ON, source);
    const r = request();
    send(r);
    await vi.advanceTimersByTimeAsync(0);
    expect(slot()?.textContent).toContain(TOKEN_CHECK_TEXT.couldntCheck);
    expect(again()).not.toBeNull();
    arm();
    expect(primary()?.disabled).toBe(true);
    expect(await tryApprove(r)).toBe(false);
    click(again());
    await vi.advanceTimersByTimeAsync(0);
    expect(await tryApprove(r)).toBe(true);
  });

  it.each(['throws', 'rejects'] as const)('Approve’s re-check %s: the press does not go through; “couldn’t check”', async (how) => {
    start(ON, scripted(EXACT, how));
    const r = request();
    send(r);
    await vi.advanceTimersByTimeAsync(RECHECK_AFTER_MS + 1);
    arm();
    click(primary());
    await vi.advanceTimersByTimeAsync(0);
    expect(results()).toEqual([]);
    expect(slot()?.textContent).toContain(TOKEN_CHECK_TEXT.couldntCheck);
    expect(await tryApprove(r)).toBe(false);
  });
});

describe('Approve’s re-check: the whole check again, more than 10 s after the result', () => {
  it('exact again: the press goes through', async () => {
    const source = scripted(EXACT, EXACT);
    start(ON, source);
    const r = request();
    send(r);
    await vi.advanceTimersByTimeAsync(RECHECK_AFTER_MS + 1);
    expect(await tryApprove(r)).toBe(true);
    expect(source.checks).toHaveLength(2);
  });

  it('within 10 s: no re-check', async () => {
    const source = scripted(EXACT);
    start(ON, source);
    const r = request();
    send(r);
    await vi.advanceTimersByTimeAsync(0);
    expect(await tryApprove(r)).toBe(true);
    expect(source.checks).toHaveLength(1);
  });

  it('a coin spent in another tab meanwhile (now it would fail): the press is held with the amber line; the next press goes', async () => {
    start(ON, scripted(EXACT, { kind: 'would_fail', err: 'rejected' }));
    const r = request();
    send(r);
    await vi.advanceTimersByTimeAsync(RECHECK_AFTER_MS + 1);
    expect(await tryApprove(r)).toBe(false);
    expect(slot()?.textContent).toContain(PREVIEW_TEXT.lines.would_fail.lead);
    expect(await tryApprove(r)).toBe(true);
  });

  it.each([
    ['now not exact', { kind: 'not_exact' } as SuiTokenCheck, PREVIEW_TEXT.lines.more_leaving.lead],
    ['now disagree', { kind: 'disagree' } as SuiTokenCheck, TOKEN_CHECK_TEXT.disagree],
    ['now unavailable', { kind: 'unavailable', why: 'refused' } as SuiTokenCheck, TOKEN_CHECK_TEXT.couldntCheck],
    ['now lost', { kind: 'lost' } as SuiTokenCheck, TOKEN_CHECK_TEXT.lost.lead],
  ])('%s: held, and Approve stays off', async (_, fresh, words) => {
    start(ON, scripted(EXACT, fresh));
    const r = request();
    send(r);
    await vi.advanceTimersByTimeAsync(RECHECK_AFTER_MS + 1);
    expect(await tryApprove(r)).toBe(false);
    expect(slot()?.textContent).toContain(words);
    expect(await tryApprove(r)).toBe(false);
  });

  it.each([
    ['not exact', { kind: 'not_exact' } as SuiTokenCheck],
    ['lost', { kind: 'lost' } as SuiTokenCheck],
  ])('the re-check turns red (%s): the red line and buttons, Approve disabled however armed, no “Check again”, nothing signed', async (_, fresh) => {
    start(RED_ON, scripted(EXACT, fresh));
    const r = request();
    send(r);
    await vi.advanceTimersByTimeAsync(0);
    arm();
    expect(primary()?.disabled).toBe(false);
    await vi.advanceTimersByTimeAsync(RECHECK_AFTER_MS + 1);
    arm();
    click(primary());
    await vi.advanceTimersByTimeAsync(0);
    expect(results()).toEqual([]);
    expect(slot()?.querySelector('[role="alert"]')).not.toBeNull();
    expect(document.querySelector('.actions.decide')?.getAttribute('data-form')).toBe('red');
    expect(again()).toBeNull();
    arm();
    expect(primary()?.disabled).toBe(true);
    expect(await tryApprove(r)).toBe(false);
    expect(results()).toEqual([]);
  });

  it('it can’t finish: the press does not go through; “couldn’t check” with “Check again”', async () => {
    start(ON, scripted(EXACT, 'never'));
    const r = request();
    send(r);
    await vi.advanceTimersByTimeAsync(RECHECK_AFTER_MS + 1);
    arm();
    click(primary());
    await vi.advanceTimersByTimeAsync(0);
    expect(slot()?.textContent).toBe(PREVIEW_TEXT.rechecking);
    // A second press while it runs does nothing.
    expect(await tryApprove(r)).toBe(false);
    await vi.advanceTimersByTimeAsync(SUI_TOKEN_RECHECK_TIMEOUT_MS + 1);
    expect(results()).toEqual([]);
    expect(slot()?.textContent).toContain(TOKEN_CHECK_TEXT.couldntCheck);
    expect(again()).not.toBeNull();
    expect(await tryApprove(r)).toBe(false);
  });
});

describe('a plain SUI send is unchanged: silent, never held', () => {
  it('no token check asked, Approve answers at once', async () => {
    const source = scripted(EXACT);
    start(ON, source);
    const r = request(suiSend(ME));
    send(r);
    expect(await tryApprove(r)).toBe(true);
    expect(source.checks).toEqual([]);
    expect(source.plainRuns).toBe(1);
  });

  it('one window, one after the other: the token check’s hold doesn’t carry to the plain send, and comes back for the next token send', async () => {
    const source = scripted('never');
    start(ON, source);
    const token = request();
    send(token);
    await vi.advanceTimersByTimeAsync(0);
    expect(await tryApprove(token)).toBe(false);
    click(document.querySelector('button.secondary'));
    expect(results().at(-1)).toMatchObject({ id: token.id, approved: false });
    const plain = request(suiSend(ME));
    send(plain);
    await vi.advanceTimersByTimeAsync(0);
    expect(await tryApprove(plain)).toBe(true);
    const token2 = request();
    send(token2);
    await vi.advanceTimersByTimeAsync(0);
    expect(source.checks).toHaveLength(2);
    expect(await tryApprove(token2)).toBe(false);
  });
});
