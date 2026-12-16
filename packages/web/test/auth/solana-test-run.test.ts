// @vitest-environment happy-dom
// Solana phase 2: the test run of a plain SOL send on the approval window, behind the manifest's `solana.preview`
// switch (off by default). Silent unless something is wrong: nothing on a match, nothing while it runs, nothing when it
// can't run; the red "more leaving" line with its row, "would fail" and "didn't agree" in amber, all in existing words.
// Approve is never held by the run; its re-check stops a press only when both providers now say the send fails. The
// digest and what is signed are never touched; the providers are asked for nothing but the two addresses and the
// unsigned transaction. Scripted sources and a recording fetch: nothing here touches a network.
import { type ApprovalDigestInput, approvalDigest, newRequestId } from '@hana-id/core';
import type { SolanaRecheck, SolanaTestRun, SolanaTestRunRequest, SolanaTestRunSource } from '@hana-id/core/solana-preview';
import { base58 } from '@scure/base';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GUARD_DELAY_MS } from '../../src/auth/approve-guard.ts';
import { startApprovePage } from '../../src/auth/approve-page.ts';
import { connectSources, previewOrigins } from '../../src/auth/pages.ts';
import { PREVIEW_TEXT } from '../../src/auth/preview/render-preview.ts';
import { SOLANA_TEST_RUN_TIMEOUT_MS, solanaWindowSource } from '../../src/auth/preview/solana-test-run.ts';
import { RECHECK_AFTER_MS, RECHECK_TIMEOUT_MS } from '../../src/auth/preview/window-preview.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { ENV, FakeWindow, PARTNER, type RemoteWindow, asWindow, pageText, remoteWindow, resetDom } from './helpers.ts';
import { tokenSendMessage } from '../vault/solana-token-message.ts';

const ME = new Uint8Array(32).fill(5);
const TO = new Uint8Array(32).fill(6);
const AMOUNT = 500_000_000n;
const FEE = 5_000n;
const START = 10_000_000_000n;
const u64 = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
};
const BYTES = Uint8Array.from([1, 0, 1, 3, ...ME, ...TO, ...new Uint8Array(32), ...new Uint8Array(32).fill(7), 1, 2, 2, 0, 1, 12, 2, 0, 0, 0, ...u64(AMOUNT)]);
const RPC_A = 'https://solana-a.example';
const RPC_B = 'https://solana-b.example.net/public';
const SOLANA = Object.freeze({ network: 'devnet' as const, rpc: 'https://api.devnet.solana.com' });
const OFF: HanaEnv = Object.freeze({ ...ENV, solana: SOLANA });
const ON: HanaEnv = Object.freeze({ ...ENV, solana: SOLANA, solanaPreview: Object.freeze({ rpc: RPC_A, rpcFallback: RPC_B }) });
const RED_ON: HanaEnv = Object.freeze({ ...ON, rejectMainOnRed: true as const });

type Req = Record<string, unknown> & { id: string; bytes: Uint8Array };
const solanaRequest = (extra: Record<string, unknown> = {}): Req => ({
  v: 1,
  t: 'hana:approve-request',
  id: newRequestId(),
  appName: 'SolDemo',
  parentOrigin: PARTNER,
  kind: 'solana_tx',
  chain: 'solana',
  address: base58.encode(ME),
  bytes: BYTES,
  context: { solanaNetwork: 'devnet' },
  position: 1,
  queued: 1,
  ...extra,
});

const acct = (lamports: bigint) => ({ lamports, owner: '11111111111111111111111111111111', data: '', executable: false });
const MATCH: SolanaTestRun = { kind: 'run', slot: 9, before: [acct(START), acct(0n)], after: [acct(START - AMOUNT - FEE), acct(AMOUNT)], pre: [START, 0n, 1n], fee: FEE };
const MORE: SolanaTestRun = { ...MATCH, after: [acct(START - AMOUNT - FEE - 2_000_000_000n), acct(AMOUNT)] };

interface Scripted extends SolanaTestRunSource {
  runs: SolanaTestRunRequest[];
  rechecks: number;
}
function scripted(run: SolanaTestRun | 'never', recheck: SolanaRecheck | 'never' = 'ok'): Scripted {
  const s: Scripted = {
    name: 'scripted',
    runs: [],
    rechecks: 0,
    run(req) {
      s.runs.push(req);
      return run === 'never' ? new Promise(() => undefined) : Promise.resolve(run);
    },
    recheck() {
      s.rechecks++;
      return recheck === 'never' ? new Promise(() => undefined) : Promise.resolve(recheck);
    },
    // A plain send never asks the token check (solana-token-check.test.ts covers it).
    tokenCheck() {
      throw new Error('a plain send asked the token check');
    },
  };
  return s;
}

let win: FakeWindow;
let vault: RemoteWindow;
let page: ReturnType<typeof startApprovePage>;
let fetches: { url: string; init: RequestInit }[];
const primary = () => document.querySelector<HTMLButtonElement>('button.primary, .actions.decide button[data-action="approve"]');
const slot = () => document.querySelector<HTMLElement>('.preview-slot');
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

function start(env: HanaEnv, source?: SolanaTestRunSource | null, f?: (url: string, init: RequestInit) => Promise<Response>): void {
  win = new FakeWindow('/approve');
  vault = remoteWindow();
  win.opener = asWindow(vault);
  const recording =
    f ??
    (async (url: string, init: RequestInit) => {
      fetches.push({ url, init });
      return new Response('{}', { status: 500 });
    });
  page = startApprovePage({ win, env, isGesture: () => true, fetch: vi.fn(recording), ...(source !== undefined ? { solanaTestRun: source } : {}) });
  win.dispatch('focus');
}

beforeEach(() => {
  resetDom();
  fetches = [];
  vi.useFakeTimers();
  vi.setSystemTime(1_800_000_000_000);
});
afterEach(() => {
  page?.stop();
  vi.useRealTimers();
});

/** The page's text for the same request with the switch off: the silent window must read exactly so. */
async function offText(ms = 0): Promise<string> {
  start(OFF);
  send(solanaRequest());
  await vi.advanceTimersByTimeAsync(ms);
  const text = pageText();
  page.stop();
  resetDom();
  return text;
}

describe('switched off (no `solana.preview`: every env today)', () => {
  it('no slot, no source asked, no fetch, however long the window stays open', async () => {
    const source = scripted(MATCH);
    start(OFF, source);
    send(solanaRequest());
    expect(slot()).toBeNull();
    await vi.advanceTimersByTimeAsync(SOLANA_TEST_RUN_TIMEOUT_MS + RECHECK_AFTER_MS);
    expect(source.runs).toEqual([]);
    expect(fetches).toEqual([]);
    arm();
    click(primary());
    expect(results()).toHaveLength(1);
  });

  it('without the Solana switch nothing of it runs either (the request isn’t read at all)', async () => {
    const source = scripted(MATCH);
    start({ ...ENV, solanaPreview: ON.solanaPreview } as HanaEnv, source);
    send(solanaRequest());
    await vi.advanceTimersByTimeAsync(SOLANA_TEST_RUN_TIMEOUT_MS);
    expect(source.runs).toEqual([]);
    expect(slot()).toBeNull();
  });

  it('a token send gets no plain-send test run, even with the switch on: its check is phase 3b’s (D1113)', async () => {
    const source = scripted(MATCH);
    start(ON, source);
    send(solanaRequest({ bytes: tokenSendMessage(base58.encode(ME), base58.encode(TO), new Uint8Array(32).fill(7)) }));
    await vi.advanceTimersByTimeAsync(SOLANA_TEST_RUN_TIMEOUT_MS + RECHECK_AFTER_MS);
    expect(source.runs).toEqual([]);
    expect(fetches).toEqual([]);
  });

  it('the source is the build’s two providers, or none', () => {
    expect(solanaWindowSource(OFF, vi.fn())).toBeNull();
    expect(solanaWindowSource(ON, vi.fn())?.name).toBe(`agree(${RPC_A}, https://solana-b.example.net)`);
  });
});

describe('silent unless something is wrong', () => {
  it('a match: nothing at all on the window, before, during or after the run', async () => {
    const quiet = await offText();
    const source = scripted(MATCH);
    start(ON, source);
    send(solanaRequest());
    expect(slot()?.dataset.state).toBe('none');
    expect(pageText()).toBe(quiet);
    await vi.advanceTimersByTimeAsync(0);
    expect(source.runs).toHaveLength(1);
    expect(source.runs[0]?.transfer).toMatchObject({ from: base58.encode(ME), to: base58.encode(TO), lamports: AMOUNT, feeLamports: FEE });
    expect(source.runs[0]?.messageBytes).toEqual(BYTES);
    expect(slot()?.dataset.state).toBe('none');
    expect(pageText()).toBe(quiet);
    expect(pageText()).not.toContain(PREVIEW_TEXT.loading);
  });

  it.each([
    ['unavailable', { kind: 'unavailable', why: 'refused' } as SolanaTestRun],
    ['a run that never answers', 'never' as const],
  ])('%s: nothing, and Approve is never held', async (_, run) => {
    const quiet = await offText(SOLANA_TEST_RUN_TIMEOUT_MS + 1);
    start(ON, scripted(run));
    const r = solanaRequest();
    send(r);
    await vi.advanceTimersByTimeAsync(SOLANA_TEST_RUN_TIMEOUT_MS + 1);
    expect(pageText()).toBe(quiet);
    expect(pageText()).not.toContain(PREVIEW_TEXT.unavailable);
    arm();
    click(primary());
    expect(results()).toEqual([{ v: 1, t: 'hana:approve-result', id: r.id, approved: true, digest: digestOf(r) }]);
  });

  it('Approve while the run is still out answers at once, with the same digest', async () => {
    const source = scripted('never');
    start(ON, source);
    const r = solanaRequest();
    send(r);
    arm();
    click(primary());
    expect(results()).toEqual([{ v: 1, t: 'hana:approve-result', id: r.id, approved: true, digest: digestOf(r) }]);
    expect(source.rechecks).toBe(0);
  });
});

describe('something is wrong: existing lines only', () => {
  it('more leaving: the red line with the run’s row, and the Approve guard restarts', async () => {
    start(ON, scripted(MORE));
    send(solanaRequest());
    arm();
    await vi.advanceTimersByTimeAsync(0);
    expect(slot()?.dataset.state).toBe('result');
    expect(slot()?.textContent).toContain(PREVIEW_TEXT.lines.more_leaving.lead);
    expect(slot()?.textContent).toContain('2.5');
    expect(slot()?.textContent).toContain('SOL');
    // The line came after the guard was armed: a click carried across it never approves.
    click(primary());
    expect(results()).toEqual([]);
    arm();
    click(primary());
    expect(results()).toHaveLength(1);
  });

  it('more leaving, with reject-first on: the buttons turn red', async () => {
    start(RED_ON, scripted(MORE));
    send(solanaRequest());
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelector('.actions.decide')?.getAttribute('data-form')).toBe('red');
  });

  it('a match with reject-first on: the buttons stay as they were', async () => {
    start(RED_ON, scripted(MATCH));
    send(solanaRequest());
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelector('.actions.decide')?.getAttribute('data-form')).toBe('plain');
  });

  it('would fail: the amber line; for want of funds, its SOL wording', async () => {
    start(ON, scripted({ kind: 'would_fail', why: 'other' }));
    send(solanaRequest());
    await vi.advanceTimersByTimeAsync(0);
    expect(slot()?.textContent).toContain(PREVIEW_TEXT.lines.would_fail.lead);
    expect(slot()?.textContent).toContain('You may still pay the network fee.');
    page.stop();
    resetDom();
    start(ON, scripted({ kind: 'would_fail', why: 'funds', err: '"InsufficientFundsForFee"' }));
    send(solanaRequest());
    await vi.advanceTimersByTimeAsync(0);
    expect(slot()?.textContent).toContain('Your account doesn’t have enough SOL for it and its fee.');
  });

  it('the two disagree: the amber line, no estimate', async () => {
    start(ON, scripted({ kind: 'disagree' }));
    send(solanaRequest());
    await vi.advanceTimersByTimeAsync(0);
    expect(slot()?.textContent).toContain(PREVIEW_TEXT.lines.disagree.lead);
    expect(slot()?.querySelector('.preview-row, [data-direction]')).toBeNull();
  });
});

describe('Approve’s re-check', () => {
  it('within RECHECK_AFTER_MS of the result: no re-check, the press goes through', async () => {
    const source = scripted(MATCH, 'fails');
    start(ON, source);
    send(solanaRequest());
    await vi.advanceTimersByTimeAsync(0);
    arm();
    click(primary());
    expect(source.rechecks).toBe(0);
    expect(results()).toHaveLength(1);
  });

  it('both now say it fails: the window doesn’t answer, shows that it changed and would fail, and asks again', async () => {
    const source = scripted(MATCH, 'fails');
    start(ON, source);
    const r = solanaRequest();
    send(r);
    await vi.advanceTimersByTimeAsync(RECHECK_AFTER_MS + 1);
    arm();
    click(primary());
    expect(source.rechecks).toBe(1);
    expect(slot()?.textContent).toContain(PREVIEW_TEXT.rechecking);
    await vi.advanceTimersByTimeAsync(0);
    expect(results()).toEqual([]);
    expect(slot()?.textContent).toContain(PREVIEW_TEXT.lines.changed.lead);
    expect(slot()?.textContent).toContain(PREVIEW_TEXT.lines.would_fail.lead);
    // Pressed again (the result on show is fresh): it goes through, as pressed.
    arm();
    click(primary());
    expect(results()).toEqual([{ v: 1, t: 'hana:approve-result', id: r.id, approved: true, digest: digestOf(r) }]);
  });

  it.each([
    ['ok', 'ok' as const],
    ['cannot', 'cannot' as const],
  ])('%s: the press goes through, the window still silent', async (_, verdict) => {
    const source = scripted(MATCH, verdict);
    start(ON, source);
    send(solanaRequest());
    await vi.advanceTimersByTimeAsync(RECHECK_AFTER_MS + 1);
    arm();
    click(primary());
    await vi.advanceTimersByTimeAsync(0);
    expect(source.rechecks).toBe(1);
    expect(results()).toHaveLength(1);
  });

  it('a re-check that never answers: the press goes through after RECHECK_TIMEOUT_MS', async () => {
    start(ON, scripted(MATCH, 'never'));
    send(solanaRequest());
    await vi.advanceTimersByTimeAsync(RECHECK_AFTER_MS + 1);
    arm();
    click(primary());
    await vi.advanceTimersByTimeAsync(RECHECK_TIMEOUT_MS - 1);
    expect(results()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(results()).toHaveLength(1);
  });

  it('a result already saying it would fail: no second stop for the same thing', async () => {
    start(ON, scripted({ kind: 'would_fail', why: 'other' }, 'fails'));
    send(solanaRequest());
    await vi.advanceTimersByTimeAsync(RECHECK_AFTER_MS + 1);
    arm();
    click(primary());
    await vi.advanceTimersByTimeAsync(0);
    expect(results()).toHaveLength(1);
  });

  it('no re-check after a run that gave nothing to compare (unavailable, disagree)', async () => {
    for (const run of [{ kind: 'unavailable', why: 'network' }, { kind: 'disagree' }] as SolanaTestRun[]) {
      const source = scripted(run, 'fails');
      start(ON, source);
      send(solanaRequest());
      await vi.advanceTimersByTimeAsync(RECHECK_AFTER_MS + 1);
      arm();
      click(primary());
      expect(source.rechecks).toBe(0);
      expect(results()).toHaveLength(1);
      page.stop();
      resetDom();
    }
  });
});

describe('the build’s providers, the CSP', () => {
  it('every call goes to one of the two providers, with no credentials, referrer or cache, and carries nothing of the app’s', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    start(ON, undefined, async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32029, message: 'Too Many Requests' } }), { status: 429 });
    });
    send(solanaRequest({ supportId: 'HANA-7Q2M-K9TX', appName: 'Secret App Name', testApp: true }));
    await vi.advanceTimersByTimeAsync(SOLANA_TEST_RUN_TIMEOUT_MS);
    expect(calls.length).toBeGreaterThan(0);
    // Each provider: its genesis hash, tried once more after the 429, and nothing after a second failure.
    expect(calls.length).toBeLessThanOrEqual(4);
    for (const c of calls) {
      expect([`${RPC_A}/`, RPC_B]).toContain(c.url);
      expect(c.init).toMatchObject({ method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', redirect: 'error' });
      for (const secret of ['HANA-7Q2M-K9TX', 'Secret App Name', PARTNER, 'partner.example']) expect(String(c.init.body)).not.toContain(secret);
    }
    // Unavailable: silent.
    expect(slot()?.dataset.state).toBe('none');
  });

  it('`/approve`’s connect-src names exactly the two providers’ origins with the switch on, none without', () => {
    expect(previewOrigins(ON)).toEqual([RPC_A, 'https://solana-b.example.net']);
    expect(previewOrigins(OFF)).toEqual([]);
    expect(connectSources(ON, 'approve')).toEqual(expect.arrayContaining([RPC_A, 'https://solana-b.example.net']));
    expect(connectSources(OFF, 'approve')).not.toEqual(expect.arrayContaining([RPC_A]));
    // The vault's page never gets them (the vault never calls the test run's providers).
    for (const page of ['login', 'callback', 'export', 'home'] as const) expect(connectSources(ON, page)).not.toContain(RPC_A);
    // With the EVM preview on too: both, sorted, each once.
    expect(previewOrigins({ ...ON, evmPreview: { '84532': { rpc: 'https://b.example', rpcFallback: RPC_A } } })).toEqual(['https://b.example', RPC_A, 'https://solana-b.example.net']);
  });
});
