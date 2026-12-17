// @vitest-environment happy-dom
// Sui phase 2 (D1112): the test run of a plain SUI send on the approval window, behind the manifest's `sui.preview`
// switch (off by default). Silent unless something is wrong: nothing on a match, nothing while it runs, nothing when it
// can't run; the red "more leaving" line with its SUI row, "would fail" and "didn't agree" in amber, all in existing
// words. Approve is never held by the run; its re-check stops a press only when both providers now say the send
// fails. The digest and what is signed are never touched; the providers are asked for nothing but the unsigned
// transaction. Scripted sources and a recording fetch: nothing here touches a network.
import { type ApprovalDigestInput, approvalDigest, newRequestId } from '@hana-id/core';
import type { SolanaTestRunSource } from '@hana-id/core/solana-preview';
import type { SuiRecheck, SuiTestRun, SuiTestRunRequest, SuiTestRunSource } from '@hana-id/core/sui-preview';
import { base58 } from '@scure/base';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GUARD_DELAY_MS } from '../../src/auth/approve-guard.ts';
import { startApprovePage } from '../../src/auth/approve-page.ts';
import { connectSources, previewOrigins } from '../../src/auth/pages.ts';
import { PREVIEW_TEXT } from '../../src/auth/preview/render-preview.ts';
import { SUI_TEST_RUN_TIMEOUT_MS, suiWindowSource } from '../../src/auth/preview/sui-test-run.ts';
import { RECHECK_AFTER_MS, RECHECK_TIMEOUT_MS } from '../../src/auth/preview/window-preview.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { coin, suiSend, suiTokenSend } from '../sui-bytes.ts';
import { tokenSendMessage } from '../vault/solana-token-message.ts';
import { ENV, FakeWindow, PARTNER, type RemoteWindow, asWindow, pageText, remoteWindow, resetDom } from './helpers.ts';

const ME = `0x${'05'.repeat(32)}`;
const TO = `0x${'ab'.repeat(32)}`;
const AMOUNT = 500_000_000n;
const FEE = 2_021_880n;
const BYTES = suiSend(ME, { mist: AMOUNT });
const GRPC_A = 'https://fullnode.testnet.sui.example';
const GRPC_B = 'https://testnet.sui.rpcpool.example';
const SUI_BLOCK = Object.freeze({ network: 'testnet' as const, graphql: 'https://graphql.testnet.sui.io/graphql' });
const OFF: HanaEnv = Object.freeze({ ...ENV, sui: SUI_BLOCK });
const ON: HanaEnv = Object.freeze({ ...ENV, sui: SUI_BLOCK, suiPreview: Object.freeze({ grpc: GRPC_A, grpcFallback: GRPC_B }) });
const RED_ON: HanaEnv = Object.freeze({ ...ON, rejectMainOnRed: true as const });
const SUI = '0x2::sui::SUI';

type Req = Record<string, unknown> & { id: string; bytes: Uint8Array };
const suiRequest = (extra: Record<string, unknown> = {}): Req => ({
  v: 1,
  t: 'hana:approve-request',
  id: newRequestId(),
  appName: 'SuiDemo',
  parentOrigin: PARTNER,
  kind: 'sui_tx',
  chain: 'sui',
  address: ME,
  bytes: BYTES,
  context: { suiNetwork: 'testnet' },
  position: 1,
  queued: 1,
  ...extra,
});

const owner = (address: string) => ({ kind: 1, address });
const MATCH: SuiTestRun = {
  kind: 'run',
  epoch: 1315n,
  gas: { computation: 1_000_000n, storage: 2_000_000n, rebate: 978_120n, nonRefundable: 9_880n },
  balanceChanges: [
    { address: ME, coinType: SUI, amount: -(AMOUNT + FEE) },
    { address: TO, coinType: SUI, amount: AMOUNT },
  ],
  changed: [
    { objectId: coin(0x11).objectId, inputState: 2, inputVersion: 7n, inputDigest: null, inputOwner: owner(ME), outputState: 2, outputVersion: 8n, outputDigest: null, outputOwner: owner(ME), idOperation: 1, objectType: null, accumulatorWrite: null },
    { objectId: `0x${'cd'.repeat(32)}`, inputState: 1, inputVersion: null, inputDigest: null, inputOwner: null, outputState: 2, outputVersion: 8n, outputDigest: null, outputOwner: owner(TO), idOperation: 2, objectType: null, accumulatorWrite: null },
  ],
};
const MORE: SuiTestRun = { ...MATCH, balanceChanges: [{ address: ME, coinType: SUI, amount: -(AMOUNT + FEE + 2_000_000_000n) }, { address: TO, coinType: SUI, amount: AMOUNT }] } as SuiTestRun;

interface Scripted extends SuiTestRunSource {
  runs: SuiTestRunRequest[];
  rechecks: number;
  tokenChecks: number;
}
function scripted(run: SuiTestRun | 'never', recheck: SuiRecheck | 'never' = 'ok'): Scripted {
  const s: Scripted = {
    name: 'scripted',
    runs: [],
    rechecks: 0,
    tokenChecks: 0,
    tokenCheck() {
      s.tokenChecks++;
      return new Promise(() => undefined);
    },
    run(req) {
      s.runs.push(req);
      return run === 'never' ? new Promise(() => undefined) : Promise.resolve(run);
    },
    recheck() {
      s.rechecks++;
      return recheck === 'never' ? new Promise(() => undefined) : Promise.resolve(recheck);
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

function start(env: HanaEnv, source?: SuiTestRunSource | null, f?: (url: string, init: RequestInit) => Promise<Response>): void {
  win = new FakeWindow('/approve');
  vault = remoteWindow();
  win.opener = asWindow(vault);
  const recording =
    f ??
    (async (url: string, init: RequestInit) => {
      fetches.push({ url, init });
      return new Response(null, { status: 500 });
    });
  page = startApprovePage({ win, env, isGesture: () => true, fetch: vi.fn(recording), ...(source !== undefined ? { suiTestRun: source } : {}) });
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
  send(suiRequest());
  await vi.advanceTimersByTimeAsync(ms);
  const text = pageText();
  page.stop();
  resetDom();
  return text;
}

describe('switched off (no `sui.preview`: every env today)', () => {
  it('no slot, no source asked, no fetch, however long the window stays open', async () => {
    const source = scripted(MATCH);
    start(OFF, source);
    send(suiRequest());
    expect(slot()).toBeNull();
    await vi.advanceTimersByTimeAsync(SUI_TEST_RUN_TIMEOUT_MS + RECHECK_AFTER_MS);
    expect(source.runs).toEqual([]);
    expect(fetches).toEqual([]);
    arm();
    click(primary());
    expect(results()).toHaveLength(1);
  });

  it('without the Sui switch nothing of it runs either (the request isn’t read at all)', async () => {
    const source = scripted(MATCH);
    start({ ...ENV, suiPreview: ON.suiPreview } as HanaEnv, source);
    send(suiRequest());
    await vi.advanceTimersByTimeAsync(SUI_TEST_RUN_TIMEOUT_MS);
    expect(source.runs).toEqual([]);
    expect(slot()).toBeNull();
  });

  it('a Solana or EVM request never gets the Sui run', async () => {
    const source = scripted(MATCH);
    start({ ...ON, solana: { network: 'devnet', rpc: 'https://api.devnet.solana.com' } }, source);
    send({ ...suiRequest(), kind: 'solana_tx', chain: 'solana', address: '4mdQGkbfrFvo5eG722xCXik4hn3xzu2EJD47g7Hd4HfH', context: { solanaNetwork: 'devnet' } });
    await vi.advanceTimersByTimeAsync(SUI_TEST_RUN_TIMEOUT_MS);
    expect(source.runs).toEqual([]);
  });

  it('a Sui token send never gets the plain send’s run: it is its own shape, with its own check (sui-token-check.ts)', async () => {
    const source = scripted(MATCH);
    start(ON, source);
    send(suiRequest({ bytes: suiTokenSend(ME, { to: TO }) }));
    await vi.advanceTimersByTimeAsync(SUI_TEST_RUN_TIMEOUT_MS);
    expect(source.runs).toEqual([]);
    expect(source.rechecks).toBe(0);
    expect(source.tokenChecks).toBe(1);
    expect(slot()?.classList.contains('sui-token-check')).toBe(true);
    expect(pageText()).toContain('25 USDC');
  });

  it('the source is the build’s two providers, or none', () => {
    expect(suiWindowSource(OFF, vi.fn())).toBeNull();
    expect(suiWindowSource(ON, vi.fn())?.name).toBe(`agree(${GRPC_A}, ${GRPC_B})`);
    // A URL the transport refuses (the build refuses it first): no source, so nothing runs.
    expect(suiWindowSource({ suiPreview: { grpc: 'http://a.example', grpcFallback: GRPC_B } }, vi.fn())).toBeNull();
  });
});

describe('silent unless something is wrong', () => {
  it('a match: nothing at all on the window, before, during or after the run', async () => {
    const quiet = await offText();
    const source = scripted(MATCH);
    start(ON, source);
    send(suiRequest());
    expect(slot()?.dataset.state).toBe('none');
    expect(pageText()).toBe(quiet);
    await vi.advanceTimersByTimeAsync(0);
    expect(source.runs).toHaveLength(1);
    expect(source.runs[0]?.send).toMatchObject({ from: ME, to: TO, mist: AMOUNT, gasBudget: 5_000_000n });
    expect(source.runs[0]?.txBytes).toEqual(BYTES);
    expect(slot()?.dataset.state).toBe('none');
    expect(pageText()).toBe(quiet);
    expect(pageText()).not.toContain(PREVIEW_TEXT.loading);
  });

  it.each([
    ['unavailable', { kind: 'unavailable', why: 'refused' } as SuiTestRun],
    ['a run that never answers', 'never' as const],
  ])('%s: nothing, and Approve is never held', async (_, run) => {
    const quiet = await offText(SUI_TEST_RUN_TIMEOUT_MS + 1);
    start(ON, scripted(run));
    const r = suiRequest();
    send(r);
    await vi.advanceTimersByTimeAsync(SUI_TEST_RUN_TIMEOUT_MS + 1);
    expect(pageText()).toBe(quiet);
    expect(pageText()).not.toContain(PREVIEW_TEXT.unavailable);
    arm();
    click(primary());
    expect(results()).toEqual([{ v: 1, t: 'hana:approve-result', id: r.id, approved: true, digest: digestOf(r) }]);
  });

  it('Approve while the run is still out answers at once, with the same digest', async () => {
    const source = scripted('never');
    start(ON, source);
    const r = suiRequest();
    send(r);
    arm();
    click(primary());
    expect(results()).toEqual([{ v: 1, t: 'hana:approve-result', id: r.id, approved: true, digest: digestOf(r) }]);
    expect(source.rechecks).toBe(0);
  });
});

describe('something is wrong: existing lines only', () => {
  it('more leaving: the red line with the run’s SUI row, and the Approve guard restarts', async () => {
    start(ON, scripted(MORE));
    send(suiRequest());
    arm();
    await vi.advanceTimersByTimeAsync(0);
    expect(slot()?.dataset.state).toBe('result');
    expect(slot()?.textContent).toContain(PREVIEW_TEXT.lines.more_leaving.lead);
    expect(slot()?.textContent).toContain('2.5');
    expect(slot()?.textContent).toContain('SUI');
    // The line came after the guard was armed: a click carried across it never approves.
    click(primary());
    expect(results()).toEqual([]);
    arm();
    click(primary());
    expect(results()).toHaveLength(1);
  });

  it('more leaving, with reject-first on: the buttons turn red', async () => {
    start(RED_ON, scripted(MORE));
    send(suiRequest());
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelector('.actions.decide')?.getAttribute('data-form')).toBe('red');
  });

  it('a match with reject-first on: the buttons stay as they were', async () => {
    start(RED_ON, scripted(MATCH));
    send(suiRequest());
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelector('.actions.decide')?.getAttribute('data-form')).toBe('plain');
  });

  it('would fail: the amber line; for want of funds, its SUI wording', async () => {
    start(ON, scripted({ kind: 'would_fail', why: 'other', err: 'rejected' }));
    send(suiRequest());
    await vi.advanceTimersByTimeAsync(0);
    expect(slot()?.textContent).toContain(PREVIEW_TEXT.lines.would_fail.lead);
    expect(slot()?.textContent).toContain('You may still pay the network fee.');
    page.stop();
    resetDom();
    start(ON, scripted({ kind: 'would_fail', why: 'funds', err: 'effects:8:0' }));
    send(suiRequest());
    await vi.advanceTimersByTimeAsync(0);
    expect(slot()?.textContent).toContain('Your account doesn’t have enough SUI for it and its fee.');
  });

  it('the two disagree: the amber line, no estimate', async () => {
    start(ON, scripted({ kind: 'disagree' }));
    send(suiRequest());
    await vi.advanceTimersByTimeAsync(0);
    expect(slot()?.textContent).toContain(PREVIEW_TEXT.lines.disagree.lead);
    expect(slot()?.querySelector('.preview-row, [data-direction]')).toBeNull();
  });
});

describe('Approve’s re-check', () => {
  it('within RECHECK_AFTER_MS of the result: no re-check, the press goes through', async () => {
    const source = scripted(MATCH, 'fails');
    start(ON, source);
    send(suiRequest());
    await vi.advanceTimersByTimeAsync(0);
    arm();
    click(primary());
    expect(source.rechecks).toBe(0);
    expect(results()).toHaveLength(1);
  });

  it('both now say it fails: the window doesn’t answer, shows that it changed and would fail, and asks again', async () => {
    const source = scripted(MATCH, 'fails');
    start(ON, source);
    const r = suiRequest();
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
    send(suiRequest());
    await vi.advanceTimersByTimeAsync(RECHECK_AFTER_MS + 1);
    arm();
    click(primary());
    await vi.advanceTimersByTimeAsync(0);
    expect(source.rechecks).toBe(1);
    expect(results()).toHaveLength(1);
  });

  it('a re-check that never answers: the press goes through after RECHECK_TIMEOUT_MS', async () => {
    start(ON, scripted(MATCH, 'never'));
    send(suiRequest());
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
    send(suiRequest());
    await vi.advanceTimersByTimeAsync(RECHECK_AFTER_MS + 1);
    arm();
    click(primary());
    await vi.advanceTimersByTimeAsync(0);
    expect(results()).toHaveLength(1);
  });

  it('no re-check after a run that gave nothing to compare (unavailable, disagree)', async () => {
    for (const run of [{ kind: 'unavailable', why: 'network' }, { kind: 'disagree' }] as SuiTestRun[]) {
      const source = scripted(run, 'fails');
      start(ON, source);
      send(suiRequest());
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
  it('every call goes to one of the two providers’ gRPC paths, with no credentials, referrer or cache, and carries nothing of the app’s', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    start(ON, undefined, async (url, init) => {
      calls.push({ url, init });
      return new Response(null, { status: 429 });
    });
    send(suiRequest({ supportId: 'HANA-7Q2M-K9TX', appName: 'Secret App Name', testApp: true }));
    await vi.advanceTimersByTimeAsync(SUI_TEST_RUN_TIMEOUT_MS);
    // Each provider: its chain identifier, refused, and nothing more.
    expect(calls.map((c) => c.url).sort()).toEqual([`${GRPC_A}/sui.rpc.v2.LedgerService/GetServiceInfo`, `${GRPC_B}/sui.rpc.v2.LedgerService/GetServiceInfo`]);
    for (const c of calls) {
      expect(c.init).toMatchObject({ method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', redirect: 'error' });
      expect(c.init.headers).toEqual({ 'content-type': 'application/grpc-web+proto', 'x-grpc-web': '1' });
      const body = new TextDecoder().decode(c.init.body as Uint8Array);
      for (const secret of ['HANA-7Q2M-K9TX', 'Secret App Name', PARTNER, 'partner.example']) expect(body).not.toContain(secret);
    }
    // Unavailable: silent.
    expect(slot()?.dataset.state).toBe('none');
  });

  it('`/approve`’s connect-src names exactly the two providers’ origins with the switch on, none without', () => {
    expect(previewOrigins(ON)).toEqual([GRPC_A, GRPC_B]);
    expect(previewOrigins(OFF)).toEqual([]);
    expect(connectSources(ON, 'approve')).toEqual(expect.arrayContaining([GRPC_A, GRPC_B]));
    expect(connectSources(OFF, 'approve')).not.toEqual(expect.arrayContaining([GRPC_A]));
    // The vault's page never gets them (the vault never calls the test run's providers).
    for (const page of ['login', 'callback', 'export', 'home'] as const) expect(connectSources(ON, page)).not.toContain(GRPC_A);
    // With the Solana test run and the EVM preview on too: all, sorted, each once.
    expect(previewOrigins({ ...ON, solanaPreview: { rpc: 'https://api.devnet.solana.com', rpcFallback: GRPC_B }, evmPreview: { '84532': { rpc: 'https://b.example', rpcFallback: GRPC_A } } })).toEqual(['https://api.devnet.solana.com', 'https://b.example', GRPC_A, GRPC_B]);
  });
});

describe('with the Solana token-send check on in the same build: neither weakens the other’s Approve guard', () => {
  const SOL_ME = base58.encode(new Uint8Array(32).fill(5));
  const BOTH: HanaEnv = Object.freeze({ ...ON, solana: Object.freeze({ network: 'devnet' as const, rpc: 'https://api.devnet.solana.com' }), solanaPreview: Object.freeze({ rpc: 'https://solana-a.example', rpcFallback: 'https://solana-b.example.net' }) });
  const tokenRequest = (): Req => ({ ...suiRequest(), appName: 'SolDemo', kind: 'solana_tx', chain: 'solana', address: SOL_ME, bytes: tokenSendMessage(SOL_ME, base58.encode(new Uint8Array(32).fill(6)), new Uint8Array(32).fill(7)), context: { solanaNetwork: 'devnet' } });
  const solanaNever = () => {
    const s = { tokenChecks: 0, plainRuns: 0 };
    const source: SolanaTestRunSource = {
      name: 'solana-scripted',
      run: () => {
        s.plainRuns++;
        return new Promise(() => undefined);
      },
      recheck: () => Promise.resolve('ok'),
      tokenCheck: () => {
        s.tokenChecks++;
        return new Promise(() => undefined);
      },
    } as SolanaTestRunSource;
    return { s, source };
  };
  function startBoth(sui: SuiTestRunSource, solana: SolanaTestRunSource): void {
    win = new FakeWindow('/approve');
    vault = remoteWindow();
    win.opener = asWindow(vault);
    page = startApprovePage({ win, env: BOTH, isGesture: () => true, fetch: vi.fn(async () => new Response(null, { status: 500 })), suiTestRun: sui, solanaTestRun: solana });
    win.dispatch('focus');
  }
  /** Arms the guard and presses Approve even past `disabled`: whether `r` was approved. */
  async function tryApprove(r: Req): Promise<boolean> {
    arm();
    const b = primary();
    const was = b?.disabled ?? true;
    if (b) b.disabled = false;
    click(b);
    if (b && !results().some((m) => m.id === r.id)) b.disabled = was;
    await vi.advanceTimersByTimeAsync(0);
    return results().some((m) => m.id === r.id && m.approved === true);
  }

  it('a Sui send: only the Sui run, never a token hold; its red line still restarts the guard', async () => {
    const sui = scripted(MORE);
    const sol = solanaNever();
    startBoth(sui, sol.source);
    const r = suiRequest();
    send(r);
    arm();
    await vi.advanceTimersByTimeAsync(0);
    expect(sui.runs).toHaveLength(1);
    expect(sol.s).toEqual({ tokenChecks: 0, plainRuns: 0 });
    expect(slot()?.textContent).toContain(PREVIEW_TEXT.lines.more_leaving.lead);
    // The red line came after the guard was armed: the carried click doesn't approve.
    click(primary());
    expect(results()).toEqual([]);
    arm();
    expect(primary()?.disabled).toBe(false);
    click(primary());
    expect(results()).toEqual([{ v: 1, t: 'hana:approve-result', id: r.id, approved: true, digest: digestOf(r) }]);
  });

  it('a token send: only the token check, which holds Approve while it runs; the Sui run never starts', async () => {
    const sui = scripted(MATCH);
    const sol = solanaNever();
    startBoth(sui, sol.source);
    const r = tokenRequest();
    send(r);
    await vi.advanceTimersByTimeAsync(0);
    expect(sol.s.tokenChecks).toBe(1);
    expect(sui.runs).toEqual([]);
    arm();
    expect(primary()?.disabled).toBe(true);
    expect(await tryApprove(r)).toBe(false);
  });

  it('one window, one after the other: the token check’s hold doesn’t carry to the Sui send, nor the Sui run’s silence to the token send', async () => {
    const sui = scripted(MATCH);
    const sol = solanaNever();
    startBoth(sui, sol.source);
    const token = tokenRequest();
    send(token);
    await vi.advanceTimersByTimeAsync(0);
    expect(await tryApprove(token)).toBe(false);
    click(document.querySelector('button.secondary'));
    expect(results().at(-1)).toMatchObject({ id: token.id, approved: false });
    // The Sui send next, in the same window: not held.
    const s1 = suiRequest();
    send(s1);
    await vi.advanceTimersByTimeAsync(0);
    expect(await tryApprove(s1)).toBe(true);
    // Then another token send: held again, the Sui run on show before it changes nothing.
    const token2 = tokenRequest();
    send(token2);
    await vi.advanceTimersByTimeAsync(0);
    expect(sol.s.tokenChecks).toBe(2);
    expect(await tryApprove(token2)).toBe(false);
  });
});
