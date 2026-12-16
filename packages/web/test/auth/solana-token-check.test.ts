// @vitest-environment happy-dom
// Solana phase 3b (D1113): the token-send check on the approval window. Unlike a plain send's test run it HOLDS
// Approve, and with the vault's gate set (a build with `solana.preview`) it is the only stop before signing (PR 470's
// review: the window's decode and the signer take a token send with no gate of their own). So every state is tested:
// off while it runs, on only for an exact send (with the setup-fee row when an account is opened) or one that would
// fail; off on a mismatch (point 7), a lost-tokens recipient, a disagreement or no answer (point 5), with "Check again"
// for the last two; Approve's re-check runs the whole check again and the press goes through only when it says the
// same, and never when it can't finish. A plain SOL send stays silent and never held. Scripted sources only.
import { type ApprovalDigestInput, approvalDigest, newRequestId, solanaTokenAccount } from '@hana-id/core';
import type { SolanaTokenCheck, SolanaTokenCheckRequest, SolanaTestRunSource } from '@hana-id/core/solana-preview';
import { base58 } from '@scure/base';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GUARD_DELAY_MS } from '../../src/auth/approve-guard.ts';
import { startApprovePage } from '../../src/auth/approve-page.ts';
import { PREVIEW_TEXT } from '../../src/auth/preview/render-preview.ts';
import { SOLANA_TOKEN_CHECK_TIMEOUT_MS, SOLANA_TOKEN_RECHECK_TIMEOUT_MS, TOKEN_CHECK_TEXT } from '../../src/auth/preview/solana-token-check.ts';
import { RECHECK_AFTER_MS } from '../../src/auth/preview/window-preview.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { DEVNET_USDC, tokenSendMessage } from '../vault/solana-token-message.ts';
import { ENV, FakeWindow, PARTNER, type RemoteWindow, asWindow, pageText, remoteWindow, resetDom } from './helpers.ts';

const ME = base58.encode(new Uint8Array(32).fill(5));
const TO = base58.encode(new Uint8Array(32).fill(6));
const TOKEN_BYTES = tokenSendMessage(ME, TO, new Uint8Array(32).fill(7));
const UNLISTED = base58.encode(new Uint8Array(32).fill(8));
const u64 = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
};
const PLAIN_BYTES = Uint8Array.from([1, 0, 1, 3, ...base58.decode(ME), ...base58.decode(TO), ...new Uint8Array(32), ...new Uint8Array(32).fill(7), 1, 2, 2, 0, 1, 12, 2, 0, 0, 0, ...u64(500_000_000n)]);
const SOLANA = Object.freeze({ network: 'devnet' as const, rpc: 'https://api.devnet.solana.com' });
const ON: HanaEnv = Object.freeze({ ...ENV, solana: SOLANA, solanaPreview: Object.freeze({ rpc: 'https://solana-a.example', rpcFallback: 'https://solana-b.example.net' }) });
const NO_PREVIEW: HanaEnv = Object.freeze({ ...ENV, solana: SOLANA });
const RED_ON: HanaEnv = Object.freeze({ ...ON, rejectMainOnRed: true as const });

type Req = Record<string, unknown> & { id: string; bytes: Uint8Array };
const request = (bytes: Uint8Array = TOKEN_BYTES): Req => ({
  v: 1,
  t: 'hana:approve-request',
  id: newRequestId(),
  appName: 'SolDemo',
  parentOrigin: PARTNER,
  kind: 'solana_tx',
  chain: 'solana',
  address: ME,
  bytes,
  context: { solanaNetwork: 'devnet' },
  position: 1,
  queued: 1,
});

const EXACT_NEW: SolanaTokenCheck = { kind: 'exact', setupFee: 754_475n, opened: true, recipient: 'wallet' };
const EXACT_OLD: SolanaTokenCheck = { kind: 'exact', setupFee: 0n, opened: false, recipient: 'wallet' };

interface Scripted extends SolanaTestRunSource {
  checks: SolanaTokenCheckRequest[];
  plainRuns: number;
}
type Answer = SolanaTokenCheck | 'never' | 'throws' | 'rejects';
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

function start(env: HanaEnv, source?: SolanaTestRunSource | null): void {
  win = new FakeWindow('/approve');
  vault = remoteWindow();
  win.opener = asWindow(vault);
  page = startApprovePage({ win, env, isGesture: () => true, fetch: vi.fn(async () => new Response('{}', { status: 500 })), ...(source !== undefined ? { solanaTestRun: source } : {}) });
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
    expect(slot()?.dataset.state).toBe('loading');
    expect(slot()?.textContent).toBe(PREVIEW_TEXT.loading);
    arm();
    expect(primary()?.disabled).toBe(true);
    expect(await tryApprove(r)).toBe(false);
    // The request it checked is the window's own: the decoded send and the exact bytes.
    expect(source.checks[0]?.messageBytes).toEqual(TOKEN_BYTES);
    expect(source.checks[0]?.send).toMatchObject({ from: ME, to: TO, mint: DEVNET_USDC, amount: 25_000_000n, decimals: 6, source: solanaTokenAccount(ME, DEVNET_USDC), destination: solanaTokenAccount(TO, DEVNET_USDC) });
    expect(source.plainRuns).toBe(0);
  });

  it('a check that never answers: "couldn’t check" at its limit, Approve still off', async () => {
    start(ON, scripted('never'));
    const r = request();
    send(r);
    await vi.advanceTimersByTimeAsync(SOLANA_TOKEN_CHECK_TIMEOUT_MS + 1);
    expect(slot()?.textContent).toContain(TOKEN_CHECK_TEXT.couldntCheck);
    expect(await tryApprove(r)).toBe(false);
  });
});

describe('exact: Approve on', () => {
  it('a new account: the setup-fee row to the lamport, with its line; the press goes through with the same digest', async () => {
    start(ON, scripted(EXACT_NEW));
    const r = request();
    send(r);
    await vi.advanceTimersByTimeAsync(0);
    expect(slot()?.textContent).toContain(TOKEN_CHECK_TEXT.setupFee);
    expect(slot()?.textContent).toContain('0.000754475 SOL');
    expect(slot()?.textContent).toContain('Opens the recipient’s USDC account');
    arm();
    expect(primary()?.disabled).toBe(false);
    expect(await tryApprove(r)).toBe(true);
    expect(results()).toEqual(approved(r));
  });

  it('an existing account: nothing shown, Approve on', async () => {
    start(ON, scripted(EXACT_OLD));
    const r = request();
    send(r);
    await vi.advanceTimersByTimeAsync(0);
    expect(slot()?.dataset.state).toBe('none');
    expect(pageText()).not.toContain(TOKEN_CHECK_TEXT.setupFee);
    expect(await tryApprove(r)).toBe(true);
  });

  it('an unlisted token’s setup-fee line says “token”', async () => {
    start(ON, scripted(EXACT_NEW));
    send(request(tokenSendMessage(ME, TO, new Uint8Array(32).fill(7), { mint: UNLISTED, decimals: 2 })));
    await vi.advanceTimersByTimeAsync(0);
    expect(slot()?.textContent).toContain('Opens the recipient’s token account');
  });

  it('a recipient that isn’t a plain wallet: the amber line naming the app, Approve on', async () => {
    start(ON, scripted({ ...EXACT_OLD, recipient: 'other' }));
    const r = request();
    send(r);
    await vi.advanceTimersByTimeAsync(0);
    expect(slot()?.textContent).toContain('This isn’t a normal wallet. Check the address with SolDemo.');
    expect(await tryApprove(r)).toBe(true);
  });

  it('a press carried across the result never approves: the guard restarts when it lands', async () => {
    let land: (c: SolanaTokenCheck) => void = () => undefined;
    const source = scripted('never');
    source.tokenCheck = () => new Promise((res) => (land = res));
    start(ON, source);
    const r = request();
    send(r);
    arm();
    land(EXACT_OLD);
    await vi.advanceTimersByTimeAsync(0);
    click(primary());
    expect(results()).toEqual([]);
    expect(await tryApprove(r)).toBe(true);
  });
});

describe('would fail: the amber line, Approve on (as for a plain send)', () => {
  it('existing words', async () => {
    start(ON, scripted({ kind: 'would_fail', recipient: 'wallet', err: '"X"' }));
    const r = request();
    send(r);
    await vi.advanceTimersByTimeAsync(0);
    expect(slot()?.textContent).toContain(PREVIEW_TEXT.lines.would_fail.lead);
    expect(await tryApprove(r)).toBe(true);
  });
});

describe('red, Approve off (D1113 point 7)', () => {
  it.each([
    ['anything but the exact send', { kind: 'not_exact', recipient: 'wallet' } as SolanaTokenCheck, PREVIEW_TEXT.lines.more_leaving.lead],
    ['a recipient that is a mint or token account (also one not in the request: PR 470’s review)', { kind: 'lost' } as SolanaTokenCheck, 'This isn’t a wallet address. Tokens sent to it would be lost.'],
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

describe('didn’t agree, or couldn’t check: Approve off, “Check again” (D1113 point 5)', () => {
  it.each([
    ['couldn’t check', { kind: 'unavailable', why: 'refused' } as SolanaTokenCheck, TOKEN_CHECK_TEXT.couldntCheck],
    ['didn’t agree', { kind: 'disagree' } as SolanaTokenCheck, TOKEN_CHECK_TEXT.disagree],
  ])('%s: the line and the button; “Check again” runs it again, and an exact answer then turns Approve on', async (_, first, words) => {
    const source = scripted(first, EXACT_OLD);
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
    let land: (c: SolanaTokenCheck) => void = () => undefined;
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
    land(EXACT_OLD);
    await vi.advanceTimersByTimeAsync(0);
    expect(await tryApprove(r)).toBe(true);
  });

  it('a build with no providers (no `solana.preview`; the vault refuses those first): nothing runs, “couldn’t check”, no button, Approve off', async () => {
    start(NO_PREVIEW);
    const r = request();
    send(r);
    await vi.advanceTimersByTimeAsync(0);
    expect(slot()?.textContent).toContain(TOKEN_CHECK_TEXT.couldntCheck);
    expect(again()).toBeNull();
    expect(await tryApprove(r)).toBe(false);
  });
});

describe('a source that throws or rejects: “couldn’t check”, never stuck on “Checking…”', () => {
  it.each(['throws', 'rejects'] as const)('the check %s: “couldn’t check” with “Check again”, Approve off', async (how) => {
    const source = scripted(how, EXACT_OLD);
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
    start(ON, scripted(EXACT_OLD, how));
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
  it('the same result: the press goes through', async () => {
    const source = scripted(EXACT_NEW, EXACT_NEW);
    start(ON, source);
    const r = request();
    send(r);
    await vi.advanceTimersByTimeAsync(RECHECK_AFTER_MS + 1);
    expect(await tryApprove(r)).toBe(true);
    expect(source.checks).toHaveLength(2);
  });

  it('within 10 s: no re-check', async () => {
    const source = scripted(EXACT_OLD);
    start(ON, source);
    const r = request();
    send(r);
    await vi.advanceTimersByTimeAsync(0);
    expect(await tryApprove(r)).toBe(true);
    expect(source.checks).toHaveLength(1);
  });

  it('a setup fee appears (the recipient’s account closed in between): the press is held, the new row on show, the next press goes', async () => {
    const source = scripted(EXACT_OLD, EXACT_NEW);
    start(ON, source);
    const r = request();
    send(r);
    await vi.advanceTimersByTimeAsync(RECHECK_AFTER_MS + 1);
    expect(await tryApprove(r)).toBe(false);
    expect(slot()?.textContent).toContain('0.000754475 SOL');
    expect(await tryApprove(r)).toBe(true);
  });

  it.each([
    ['now not exact', { kind: 'not_exact', recipient: 'wallet' } as SolanaTokenCheck, PREVIEW_TEXT.lines.more_leaving.lead],
    ['now disagree', { kind: 'disagree' } as SolanaTokenCheck, TOKEN_CHECK_TEXT.disagree],
    ['now unavailable', { kind: 'unavailable', why: 'refused' } as SolanaTokenCheck, TOKEN_CHECK_TEXT.couldntCheck],
    ['now lost', { kind: 'lost' } as SolanaTokenCheck, TOKEN_CHECK_TEXT.lost.lead],
  ])('%s: held, and Approve stays off', async (_, fresh, words) => {
    start(ON, scripted(EXACT_OLD, fresh));
    const r = request();
    send(r);
    await vi.advanceTimersByTimeAsync(RECHECK_AFTER_MS + 1);
    expect(await tryApprove(r)).toBe(false);
    expect(slot()?.textContent).toContain(words);
    expect(await tryApprove(r)).toBe(false);
  });

  it.each([
    ['not exact', { kind: 'not_exact', recipient: 'wallet' } as SolanaTokenCheck],
    ['lost', { kind: 'lost' } as SolanaTokenCheck],
  ])('PR 472’s review: the re-check turns red (%s): the red line and buttons, Approve disabled however armed, no “Check again”, nothing signed', async (_, fresh) => {
    start(RED_ON, scripted(EXACT_OLD, fresh));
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

  it('PR 472’s review: the re-check disagrees: “didn’t agree” with “Check again”, Approve disabled; only an exact answer after “Check again” lets the press go', async () => {
    const source = scripted(EXACT_OLD, { kind: 'disagree' }, EXACT_OLD);
    start(ON, source);
    const r = request();
    send(r);
    await vi.advanceTimersByTimeAsync(RECHECK_AFTER_MS + 1);
    arm();
    click(primary());
    await vi.advanceTimersByTimeAsync(0);
    expect(results()).toEqual([]);
    expect(slot()?.textContent).toContain(TOKEN_CHECK_TEXT.disagree);
    expect(again()?.textContent).toBe('Check again');
    arm();
    expect(primary()?.disabled).toBe(true);
    expect(await tryApprove(r)).toBe(false);
    click(again());
    await vi.advanceTimersByTimeAsync(0);
    expect(source.checks).toHaveLength(3);
    expect(await tryApprove(r)).toBe(true);
  });

  it('it can’t finish: the press does not go through; “couldn’t check” with “Check again”', async () => {
    start(ON, scripted(EXACT_OLD, 'never'));
    const r = request();
    send(r);
    await vi.advanceTimersByTimeAsync(RECHECK_AFTER_MS + 1);
    arm();
    click(primary());
    await vi.advanceTimersByTimeAsync(0);
    expect(slot()?.textContent).toBe(PREVIEW_TEXT.rechecking);
    // A second press while it runs does nothing.
    expect(await tryApprove(r)).toBe(false);
    await vi.advanceTimersByTimeAsync(SOLANA_TOKEN_RECHECK_TIMEOUT_MS + 1);
    expect(results()).toEqual([]);
    expect(slot()?.textContent).toContain(TOKEN_CHECK_TEXT.couldntCheck);
    expect(again()).not.toBeNull();
    expect(await tryApprove(r)).toBe(false);
  });
});

describe('a plain SOL send is unchanged: silent, never held', () => {
  it('no token check asked, Approve answers at once', async () => {
    const source = scripted(EXACT_OLD);
    start(ON, source);
    const r = request(PLAIN_BYTES);
    send(r);
    expect(await tryApprove(r)).toBe(true);
    expect(source.checks).toEqual([]);
    expect(source.plainRuns).toBe(1);
  });
});
