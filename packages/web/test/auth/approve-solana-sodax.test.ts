// @vitest-environment happy-dom
// M6h (the Solana and Sui mainnet plan, piece M6h): a Sodax deposit from Solana in the real approval page.
// - Read only for a demo request (the staff switch's `mainnetDemo` on a test app) in a dev testnet build with Solana,
//   its mainnet view, the demo's Solana sends and the window's mainnet check, with the details the vault sent beside
//   the wide ownAddresses; the recipient shown, not bound. Otherwise, or without the details, or with details that
//   don't hash to the signed bytes' hash, it is unreadable: no Approve, and the check never runs.
// - Shown with the demo's banner, the fold's fee and block hash; with the entries live (this test's list) and the
//   vault's wide ownAddresses, the reviewed card: "Move USDC to Base" or "Swap on Sodax".
// - Gate 2 as a held check: Approve stays off until the window's mainnet test run says the deposit is exactly what the
//   window reads (`exact`). Every other result keeps it off, a run that would fail included, with the signed-off line
//   "This would fail if sent now. Check your balance, then check again." and "Check again". The banner's display-only
//   reading (recipients `shown`) never lets Approve on by itself.
// - The window's hello: {own: 2}, then {own: 3}, then the hello, in that order (an older vault keeps 2).
// Scripted sources only: nothing is asked of any network.
import { type ApprovalDigestInput, approvalDigest, newRequestId } from '@hana-id/core';
import { REVIEWED_PROGRAMS, type ReviewedProgramCall, reviewNotePath } from '@hana-id/core/decode';
import type { SolanaDepositCheck, SolanaDepositCheckRequest, SolanaDepositCheckSource, SolanaTestRunSource } from '@hana-id/core/solana-preview';
import { base58 } from '@scure/base';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GUARD_DELAY_MS } from '../../src/auth/approve-guard.ts';
import { MAINNET_DEMO_WHY, startApprovePage } from '../../src/auth/approve-page.ts';
import { DEPOSIT_WOULD_FAIL_REST } from '../../src/auth/preview/solana-deposit-check.ts';
import { PREVIEW_TEXT } from '../../src/auth/preview/render-preview.ts';
import { SOLANA_TOKEN_CHECK_TIMEOUT_MS, SOLANA_TOKEN_RECHECK_TIMEOUT_MS, TOKEN_CHECK_TEXT } from '../../src/auth/preview/solana-token-check.ts';
import { RECHECK_AFTER_MS } from '../../src/auth/preview/window-preview.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { NOW_MS, SOLANA_WALLETS, SOL_SWAP, USDC_BRIDGE } from '../../../core/test/solana-sodax-fixtures.ts';
import { USER_ADDRESS } from '../../../core/test/solana-fixtures.ts';
import { MAINNET_DEMO } from '../../../core/src/mainnet-demo.ts';
import { solanaSodaxTransaction } from '../../../core/src/solana/sodax-transaction.ts';
import { ENV, FakeWindow, type RemoteWindow, asWindow, pageText, remoteWindow, resetDom } from './helpers.ts';

const list = vi.hoisted(() => ({ current: null as readonly unknown[] | null, notes: null as Readonly<Record<string, string>> | null }));
vi.mock('../../src/auth/reviewed-list.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/auth/reviewed-list.ts')>();
  return {
    get WINDOW_REVIEWED_PROGRAMS() {
      return list.current ?? real.WINDOW_REVIEWED_PROGRAMS;
    },
    get WINDOW_REVIEW_NOTES() {
      return list.notes ?? real.WINDOW_REVIEW_NOTES;
    },
  };
});

const DATE = '2026-12-18';
const HASH = 'ab'.repeat(32);
const SIGNED: readonly ReviewedProgramCall[] = REVIEWED_PROGRAMS.map((e) => ({ ...e, waitsOn: [], review: { signer: 'Ting Tze Chuen', date: DATE, note: reviewNotePath(e, DATE), noteSha256: HASH, decision: 'D1', entry: e.id, program: e.program, code: e.code } }));
const NOTES = Object.fromEntries(SIGNED.map((e) => [e.review!.note, HASH]));
const PAIR = { rpc: 'https://solana-main-a.example', rpcFallback: 'https://solana-main-b.example.net' };
const ON: HanaEnv = Object.freeze({
  ...ENV,
  reviewedPrograms: true as const,
  solana: Object.freeze({ network: 'devnet' as const, rpc: 'https://api.devnet.solana.com' }),
  solanaMainnet: PAIR,
  solanaMainnetPreview: PAIR,
  solanaMainnetSends: true as const,
});
const OWN = { evm: SOLANA_WALLETS.evm, stellar: SOLANA_WALLETS.stellar, solana: USER_ADDRESS };
const hex = (b: Uint8Array): string => `0x${Buffer.from(b).toString('hex')}`;

const EXACT: SolanaDepositCheck = { kind: 'exact', fee: 5_000n };

type Answer = SolanaDepositCheck | 'never' | 'throws';
interface Scripted extends SolanaTestRunSource, SolanaDepositCheckSource {
  checks: SolanaDepositCheckRequest[];
  other: number;
}
/** A mainnet source answering deposit checks in turn from `answers` (the last repeats). Nothing else may be asked. */
function scripted(...answers: Answer[]): Scripted {
  const s: Scripted = {
    name: 'scripted',
    checks: [],
    other: 0,
    run() {
      s.other++;
      return new Promise(() => undefined);
    },
    recheck() {
      s.other++;
      return Promise.resolve('ok');
    },
    tokenCheck() {
      s.other++;
      return new Promise(() => undefined);
    },
    depositCheck(req) {
      s.checks.push(req);
      const a = answers[Math.min(s.checks.length - 1, answers.length - 1)] as Answer;
      if (a === 'throws') throw new Error('a source that throws');
      return a === 'never' ? new Promise(() => undefined) : Promise.resolve(a);
    },
  };
  return s;
}

let win: FakeWindow;
let vault: RemoteWindow;
let page: ReturnType<typeof startApprovePage>;
type Req = Record<string, unknown> & { id: string; bytes: Uint8Array };

function start(env: HanaEnv, source: SolanaTestRunSource | null = scripted(EXACT), l: readonly ReviewedProgramCall[] | null = SIGNED): void {
  list.current = l;
  list.notes = l === null ? null : NOTES;
  page?.stop();
  resetDom();
  win = new FakeWindow('/approve');
  vault = remoteWindow();
  win.opener = asWindow(vault);
  page = startApprovePage({ win, env, isGesture: () => true, now: () => Date.now(), fetch: vi.fn(async () => new Response('{}', { status: 503 })), solanaMainnetTestRun: source });
  win.dispatch('focus');
}
function request(d: { bytes: Uint8Array; data: Uint8Array }, over: Record<string, unknown> = {}): Req {
  const m: Record<string, unknown> = {
    v: 1,
    t: 'hana:approve-request',
    id: newRequestId(),
    appName: 'Sodax Sample',
    parentOrigin: 'https://partner.example',
    kind: 'solana_tx',
    chain: 'solana',
    address: USER_ADDRESS,
    bytes: d.bytes,
    context: { solanaNetwork: 'mainnet' },
    position: 1,
    queued: 1,
    testApp: true,
    mainnetDemo: true,
    ownAddresses: OWN,
    sodaxData: hex(d.data),
    ...over,
  };
  for (const [k, v] of Object.entries(m)) if (v === undefined) delete m[k];
  return m as Req;
}
async function show(env: HanaEnv, d: { bytes: Uint8Array; data: Uint8Array }, o: { over?: Record<string, unknown>; source?: SolanaTestRunSource | null; list?: readonly ReviewedProgramCall[] | null } = {}): Promise<Req> {
  start(env, o.source === undefined ? scripted(EXACT) : o.source, o.list === undefined ? SIGNED : o.list);
  const r = request(d, o.over);
  win.message(r, ENV.vaultOrigin, vault);
  await vi.advanceTimersByTimeAsync(0);
  return r;
}

const primary = () => document.querySelector<HTMLButtonElement>('button.primary, .actions.decide button[data-action="approve"]');
const title = () => document.querySelector('h2.summary-headline')?.textContent;
const slot = () => document.querySelector<HTMLElement>('.preview-slot.solana-deposit-check');
const again = () => document.querySelector<HTMLButtonElement>('.token-check-again');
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
  vi.setSystemTime(NOW_MS);
});
afterEach(() => {
  page?.stop();
  list.current = null;
  list.notes = null;
  vi.useRealTimers();
});

describe('a Sodax deposit from Solana in the window', () => {
  it('the bridge, its entries live and the wide ownAddresses: the card, "Move USDC to Base", the fold’s test-key note, fee and block hash', async () => {
    await show(ON, USDC_BRIDGE);
    expect(page.state).toBe('request');
    expect(title()).toBe('Move USDC to Base');
    const text = pageText();
    expect(document.querySelector('details p.test-app-details')?.textContent).toBe(MAINNET_DEMO_WHY);
    expect(text).not.toMatch(/Real money|\$\d/u);
    expect(text).toContain('NetworkSolana mainnet');
    expect(text).toContain(`On BaseToYour account${SOLANA_WALLETS.evm}`);
    expect(text).toContain(`Block hash${base58.encode(USDC_BRIDGE.message.recentBlockhash)}`);
    expect(text).toMatch(/Max fee0\.\d+ SOL \(\d+ lamports\)/u);
  });

  it('the swap: "Swap on Sodax"', async () => {
    await show(ON, SOL_SWAP);
    expect(title()).toBe('Swap on Sodax');
  });

  it('entries as the build has them (unsigned): no card, still read, still held on the check', async () => {
    const source = scripted('never');
    await show(ON, USDC_BRIDGE, { list: null, source });
    expect(page.state).toBe('request');
    expect(title()).not.toBe('Move USDC to Base');
    expect(document.querySelector('details p.test-app-details')?.textContent).toBe(MAINNET_DEMO_WHY);
    expect(source.checks).toHaveLength(1);
  });

  it('H no details: unread with the Tech Lead’s words, no Approve, the check never asked', async () => {
    const source = scripted(EXACT);
    await show(ON, USDC_BRIDGE, { over: { sodaxData: undefined }, source });
    expect(page.state).toBe('request');
    expect(pageText()).toContain('This is missing its details.');
    expect(primary()).toBeNull();
    expect(source.checks).toHaveLength(0);
  });

  it.each<[string, (b: Uint8Array) => Uint8Array]>([
    ['one byte off', (b) => Uint8Array.from(b, (x, i) => (i === b.length - 1 ? x ^ 1 : x))],
    ['one byte short', (b) => b.subarray(0, b.length - 1)],
    ['a byte more', (b) => Uint8Array.from([...b, 0])],
    ['another deposit’s', () => SOL_SWAP.data],
  ])('H details %s: unread, no Approve, the check never asked', async (_name, f) => {
    const source = scripted(EXACT);
    await show(ON, USDC_BRIDGE, { over: { sodaxData: hex(f(USDC_BRIDGE.data)) }, source });
    expect(primary()).toBeNull();
    expect(title()).not.toBe('Move USDC to Base');
    expect(source.checks).toHaveLength(0);
  });

  it.each<[string, HanaEnv, Record<string, unknown>]>([
    ['without the staff switch', ON, { mainnetDemo: undefined }],
    ['for an app that isn’t a test app', ON, { mainnetDemo: undefined, testApp: undefined }],
    // The window message's validator refuses `mainnetDemo` without `testApp`, so the window's own testApp test is a
    // second layer: the whole message is dropped first.
    ['marked for the demo but not a test app', ON, { testApp: undefined }],
    ['in a build without Solana mainnet’s view', { ...ON, solanaMainnet: undefined } as HanaEnv, {}],
    ['in a build without the window’s mainnet check', { ...ON, solanaMainnetPreview: undefined } as HanaEnv, {}],
    ['in a build without the demo’s Solana sends', { ...ON, solanaMainnetSends: undefined } as HanaEnv, {}],
    ['in a production build', { ...ON, devEnv: false } as HanaEnv, {}],
    ['in a mainnet build', { ...ON, network: 'mainnet' } as unknown as HanaEnv, {}],
  ])('H %s: unreadable, no Approve, the check never asked', async (_name, env, over) => {
    const source = scripted(EXACT);
    await show(env, USDC_BRIDGE, { over, source });
    expect(primary()).toBeNull();
    expect(title()).not.toBe('Move USDC to Base');
    expect(source.checks).toHaveLength(0);
  });

  it('H details on a message without the wide ownAddresses, or whose `solana` isn’t the request’s address: the whole message is refused', async () => {
    await show(ON, USDC_BRIDGE, { over: { ownAddresses: undefined } });
    expect(page.state).not.toBe('request');
    await show(ON, USDC_BRIDGE, { over: { ownAddresses: { ...OWN, solana: base58.encode(new Uint8Array(32).fill(9)) } } });
    expect(page.state).not.toBe('request');
  });
});

describe('gate 2: Approve held until the test run is exactly the deposit', () => {
  it('while it runs: the loading line, Approve off however armed; it checks the window’s own reading and the exact bytes', async () => {
    const source = scripted('never');
    const r = await show(ON, USDC_BRIDGE, { source });
    expect(slot()?.dataset.state).toBe('loading');
    expect(slot()?.textContent).toBe(PREVIEW_TEXT.loading);
    arm();
    expect(primary()?.disabled).toBe(true);
    expect(await tryApprove(r)).toBe(false);
    const req = source.checks[0]!;
    expect(req.messageBytes).toEqual(USDC_BRIDGE.bytes);
    expect(req.amount).toBe(1_000_000n);
    expect(req.expected.signer).toBe(USER_ADDRESS);
    // The reading's own facts, exactly: what the decoder reads from these bytes and details.
    const read = solanaSodaxTransaction(USDC_BRIDGE.message, USER_ADDRESS, 'mainnet', { sodax: { listing: MAINNET_DEMO, receivers: 'shown', nowMs: NOW_MS, data: USDC_BRIDGE.data } });
    if (!read.ok || read.send !== 'sodax') throw new Error('the fixture should read as a deposit');
    expect(req.maxFee).toBe(read.deposit.maxFee);
    expect(req.expected).toEqual(read.deposit.solana);
    // Only the deposit check: no plain-send run, no token check.
    expect(source.other).toBe(0);
  });

  it('exact: nothing shown, Approve on; the press goes through with the request’s digest', async () => {
    const r = await show(ON, USDC_BRIDGE, { source: scripted(EXACT) });
    expect(slot()?.dataset.state).toBe('none');
    arm();
    expect(primary()?.disabled).toBe(false);
    expect(await tryApprove(r)).toBe(true);
    expect(results()).toEqual([{ v: 1, t: 'hana:approve-result', id: r.id, approved: true, digest: digestOf(r) }]);
  });

  it('would fail: exactly the signed-off line, "Check again", Approve off (unlike a token send); after "Check again" an exact run lets it on', async () => {
    const source = scripted({ kind: 'would_fail', err: 'InsufficientFundsForFee' }, EXACT);
    const r = await show(ON, USDC_BRIDGE, { source });
    expect(slot()?.textContent).toBe(`${PREVIEW_TEXT.lines.would_fail.lead} ${DEPOSIT_WOULD_FAIL_REST}${TOKEN_CHECK_TEXT.checkAgain}`);
    expect(slot()?.textContent).toContain('This would fail if sent now. Check your balance, then check again.');
    expect(again()?.textContent).toBe('Check again');
    arm();
    expect(primary()?.disabled).toBe(true);
    expect(await tryApprove(r)).toBe(false);
    click(again());
    await vi.advanceTimersByTimeAsync(0);
    expect(source.checks).toHaveLength(2);
    expect(slot()?.dataset.state).toBe('none');
    expect(await tryApprove(r)).toBe(true);
  });

  it('with reject-first on and the card shown: an exact run keeps the plain buttons; a run that isn’t exact turns them red', async () => {
    const RED_ON: HanaEnv = Object.freeze({ ...ON, rejectMainOnRed: true as const });
    await show(RED_ON, USDC_BRIDGE, { source: scripted(EXACT) });
    expect(title()).toBe('Move USDC to Base');
    expect(document.querySelector('.actions.decide')?.getAttribute('data-form')).not.toBe('red');
    await show(RED_ON, USDC_BRIDGE, { source: scripted({ kind: 'not_exact' }) });
    expect(document.querySelector('.actions.decide')?.getAttribute('data-form')).toBe('red');
  });

  it('not exact: the red "more leaving" line, Approve off, no "Check again"', async () => {
    const r = await show(ON, USDC_BRIDGE, { source: scripted({ kind: 'not_exact' }) });
    expect(slot()?.textContent).toContain(PREVIEW_TEXT.lines.more_leaving.lead);
    expect(again()).toBeNull();
    expect(await tryApprove(r)).toBe(false);
  });

  it.each<[string, SolanaDepositCheck, string]>([
    ['the two checks disagree', { kind: 'disagree' }, TOKEN_CHECK_TEXT.disagree],
    ['no answer that can be held to the rule', { kind: 'unavailable', why: 'unsupported' }, TOKEN_CHECK_TEXT.couldntCheck],
  ])('%s: the token check’s words, "Check again", Approve off', async (_name, c, words) => {
    const r = await show(ON, USDC_BRIDGE, { source: scripted(c) });
    expect(slot()?.textContent).toContain(words);
    expect(again()).not.toBeNull();
    expect(await tryApprove(r)).toBe(false);
  });

  it('a check that never answers, or one that throws: "couldn’t check" (at its limit), Approve off', async () => {
    let r = await show(ON, USDC_BRIDGE, { source: scripted('never') });
    await vi.advanceTimersByTimeAsync(SOLANA_TOKEN_CHECK_TIMEOUT_MS + 1);
    expect(slot()?.textContent).toContain(TOKEN_CHECK_TEXT.couldntCheck);
    expect(await tryApprove(r)).toBe(false);
    r = await show(ON, USDC_BRIDGE, { source: scripted('throws') });
    expect(slot()?.textContent).toContain(TOKEN_CHECK_TEXT.couldntCheck);
    expect(await tryApprove(r)).toBe(false);
  });

  it('no source with the deposit check (none given, or one that only runs sends): nothing runs, "couldn’t check", no button, Approve off', async () => {
    const { depositCheck: _gone, ...sendsOnly } = scripted(EXACT);
    for (const source of [null, sendsOnly as SolanaTestRunSource]) {
      const r = await show(ON, USDC_BRIDGE, { source });
      expect(slot()?.textContent).toContain(TOKEN_CHECK_TEXT.couldntCheck);
      expect(again()).toBeNull();
      expect(await tryApprove(r)).toBe(false);
    }
  });

  it('C2: the banner’s display-only reading never lets Approve on: entries live, the card shown, and still off until exact', async () => {
    const r = await show(ON, USDC_BRIDGE, { source: scripted({ kind: 'not_exact' }) });
    expect(title()).toBe('Move USDC to Base');
    expect(await tryApprove(r)).toBe(false);
    expect(results()).toEqual([]);
  });
});

describe('gate 2: Approve’s re-check once the result is old', () => {
  const pressAfter = async (r: Req): Promise<boolean> => {
    await vi.advanceTimersByTimeAsync(RECHECK_AFTER_MS + 1);
    return tryApprove(r);
  };

  it('exact again at the same fee: the press goes through', async () => {
    const source = scripted(EXACT, EXACT);
    const r = await show(ON, USDC_BRIDGE, { source });
    expect(await pressAfter(r)).toBe(true);
    expect(source.checks).toHaveLength(2);
  });

  it.each<[string, SolanaDepositCheck]>([
    ['exact at another fee', { kind: 'exact', fee: 6_000n }],
    ['would fail now', { kind: 'would_fail' }],
    ['not exact now', { kind: 'not_exact' }],
    ['disagree now', { kind: 'disagree' }],
  ])('%s: the press is held, the fresh result on show', async (name, fresh) => {
    const source = scripted(EXACT, fresh);
    const r = await show(ON, USDC_BRIDGE, { source });
    expect(await pressAfter(r)).toBe(false);
    expect(source.checks).toHaveLength(2);
    if (fresh.kind === 'would_fail') expect(slot()?.textContent, name).toContain(DEPOSIT_WOULD_FAIL_REST);
  });

  it('it can’t finish: the press does not go through', async () => {
    const r = await show(ON, USDC_BRIDGE, { source: scripted(EXACT, 'never') });
    await vi.advanceTimersByTimeAsync(RECHECK_AFTER_MS + 1);
    arm();
    click(primary());
    await vi.advanceTimersByTimeAsync(SOLANA_TOKEN_RECHECK_TIMEOUT_MS + 1);
    expect(results().some((m) => m.id === r.id && m.approved === true)).toBe(false);
    expect(slot()?.textContent).toContain(TOKEN_CHECK_TEXT.couldntCheck);
  });
});

describe('the window’s hello (L4)', () => {
  it('says {own: 2}, then {own: 3}, then hello, in that order', () => {
    start(ON);
    const sent = vault.postMessage.mock.calls.map((c) => c[0] as Record<string, unknown>).filter((m) => m.t === 'hana:approve-takes' || m.t === 'hana:approve-hello');
    expect(sent).toEqual([
      { v: 1, t: 'hana:approve-takes', own: 2 },
      { v: 1, t: 'hana:approve-takes', own: 3 },
      { v: 1, t: 'hana:approve-hello' },
    ]);
  });
});
