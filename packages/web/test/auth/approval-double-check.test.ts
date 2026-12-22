// @vitest-environment happy-dom
// D976 phase 5 (D1096): on windows whose exact card already says what moves (a plain coin send, a listed token's
// transfer or approval), the test run is a silent double-check. The slot starts empty and hidden and stays so for an
// honest run, a wait, or a provider's fault; it shows the red line with the run's rows on a mismatch, "would fail",
// "too many" and "didn't agree" as elsewhere, and the amber "couldn't try this out first" line when the transaction
// itself stopped the run. Approve's re-check stays. With the switch off nothing of it runs. And the window's safety
// rules (R1 additive only, R2 never softer, R3 estimate and exact never mixed, the digest untouched) over these
// windows and every outcome. Scripted sources only: nothing here touches a network. (approval-preview.test.ts has the
// estimate's windows; this file is apart because that one's heap is near vitest's default limit.)
import { type ApprovalDigestInput, approvalDigest, evmTxSigningPayload, newRequestId, parseEvmTxRequest } from '@hana-id/core';
import { type ApprovalSummary, type DecodedApproval, decodeApprovalRequest, parseFunctionSignature } from '@hana-id/core/decode';
import { MAX_TX_GAS, PREVIEW_CANDIDATE_CHAINS, type PermissionChange, type PreviewRun, type PreviewSource, previewKind, previewView } from '@hana-id/core/evm-preview';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GUARD_DELAY_MS } from '../../src/auth/approve-guard.ts';
import { startApprovePage } from '../../src/auth/approve-page.ts';
import { dom } from '../../src/auth/dom.ts';
import { renderApproval } from '../../src/auth/render-approval.ts';
import { PREVIEW_TEXT, previewSlot } from '../../src/auth/preview/render-preview.ts';
import { FIRST_RUN_WAIT_MS, PREVIEW_TIMEOUT_MS, RECHECK_AFTER_MS, windowPreview } from '../../src/auth/preview/window-preview.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { ENV, FakeWindow, PARTNER, type RemoteWindow, asWindow, flush, remoteWindow, resetDom } from './helpers.ts';
import { jargonWatch } from './plain-words.ts';

const ME = '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23';
const OTHER = '0x4444444444444444444444444444444444444444';
const SPENDER = '0x3333333333333333333333333333333333333333';
const SECOND = '0x5555555555555555555555555555555555555555';
/** Circle's USDC on Base Sepolia (core known-tokens.ts). */
const USDC = '0x036cbd53842c5426634e7929541ec2318f3dcf7e';
const PREVIEW_ENV: HanaEnv = Object.freeze({ ...ENV, evmPreview: Object.freeze({ '84532': Object.freeze({ rpc: 'https://preview-a.example', rpcFallback: 'https://preview-b.example.net' }), '11155111': Object.freeze({ rpc: 'https://preview-a.example/sepolia', rpcFallback: 'https://preview-b.example.net/sepolia' }) }) });
const T0 = 1_800_000_000_000;

const word = (v: bigint | string) => (typeof v === 'string' ? v.slice(2).toLowerCase().padStart(64, '0') : v.toString(16).padStart(64, '0'));
const call = (sig: string, ...args: (bigint | string)[]) => `${parseFunctionSignature(sig).selector}${args.map(word).join('')}`;
const txOf = (over: Record<string, string> = {}, chainId = 84532) => ({ chainId: `0x${chainId.toString(16)}`, nonce: '0x1', gas: '0x30d40', maxFeePerGas: '0x3b9aca00', maxPriorityFeePerGas: '0x1', to: OTHER, value: '0x16345785d8a0000', data: '0x', ...over });
const bytesOf = (over: Record<string, string> = {}, chainId = 84532) => evmTxSigningPayload(parseEvmTxRequest(txOf(over, chainId)));
const decode = (over: Record<string, string> = {}, chainId = 84532): DecodedApproval => decodeApprovalRequest({ kind: 'evm_tx', chain: 'evm', address: ME, context: { chainId }, bytes: bytesOf(over, chainId) });

/** The plain coin send: 0.1 ETH to OTHER, no data. */
const COIN = 10n ** 17n;
type Req = Record<string, unknown> & { id: string };
const evmRequest = (over: Record<string, string> = {}, chainId = 84532, extra: Record<string, unknown> = {}): Req => ({
  v: 1,
  t: 'hana:approve-request',
  id: newRequestId(),
  appName: 'SwapDemo',
  parentOrigin: PARTNER,
  kind: 'evm_tx',
  chain: 'evm',
  address: ME,
  bytes: bytesOf(over, chainId),
  context: { chainId },
  position: 1,
  queued: 1,
  ...extra,
});

// ---- scripted runs ----
const FEE = 42_000_000_000_000n;
const ok = (deltas: [string, bigint][], kind: 'ok' | 'partial' = 'ok', permissions: PermissionChange[] = []): PreviewRun => ({
  kind,
  permissions,
  items: [],
  counts: [],
  baseBlock: 1000n,
  gasUsed: 42_000n,
  feePaidWei: FEE,
  deltas: [
    { asset: { kind: 'native' }, before: 10n ** 18n, after: 10n ** 18n - FEE + (deltas.find(([a]) => a === 'native')?.[1] ?? 0n) },
    ...deltas.filter(([a]) => a !== 'native').map(([token, change]) => ({ asset: { kind: 'erc20' as const, token }, before: 10n ** 12n, after: 10n ** 12n + change })),
  ],
});
/** The coin send as its card says: 0.1 ETH out, nothing else. */
const HONEST = ok([['native', -COIN]]);
/** The same send to a contract whose receive code also pulls 500 USDC the user approved earlier. */
const PULLS_USDC = ok([['native', -COIN], [USDC, -500_000_000n]]);
const GIVES_ALLOWANCE = ok([['native', -COIN]], 'ok', [{ kind: 'erc20_allowance', token: USDC, spender: SPENDER, before: 0n, after: 2n ** 256n - 1n }]);
const NOT_TRIED: PreviewRun = { kind: 'unavailable', why: 'unsupported', cause: 'transaction' };
const RUNS: Readonly<Record<string, PreviewRun>> = {
  honest: HONEST,
  honestPartial: ok([['native', -COIN]], 'partial'),
  lessLeaving: ok([['native', -1n]]),
  moreArriving: ok([['native', -COIN], [USDC, 9n]]),
  pullsUsdc: PULLS_USDC,
  pullsPartial: ok([['native', -COIN], [USDC, -500_000_000n]], 'partial'),
  givesAllowance: GIVES_ALLOWANCE,
  reverted: { kind: 'reverted', baseBlock: 1000n, why: 'revert', reason: 'Paused' },
  funds: { kind: 'reverted', baseBlock: 1000n, why: 'insufficient_funds' },
  disagree: { kind: 'disagree' },
  tooMany: { kind: 'too_many', baseBlock: 1000n },
  timeout: { kind: 'unavailable', why: 'timeout' },
  refused: { kind: 'unavailable', why: 'refused' },
  notTried: NOT_TRIED,
};

function scripted(...runs: (PreviewRun | 'never')[]): PreviewSource & { calls: number; signals: AbortSignal[]; requests: unknown[] } {
  const s = {
    name: 'scripted',
    calls: 0,
    signals: [] as AbortSignal[],
    requests: [] as unknown[],
    run(req: unknown, signal: AbortSignal): Promise<PreviewRun> {
      const r = runs[Math.min(s.calls, runs.length - 1)] as PreviewRun | 'never';
      s.calls++;
      s.signals.push(signal);
      s.requests.push(req);
      return r === 'never' ? new Promise(() => undefined) : Promise.resolve(r);
    },
  };
  return s;
}

// ---- the page ----
let win: FakeWindow;
let vault: RemoteWindow;
let page: ReturnType<typeof startApprovePage>;

const primary = () => document.querySelector<HTMLButtonElement>('button.primary');
const click = (b: Element | null) => {
  if (!b) return;
  win.dispatch('pointerdown', { pointerType: 'mouse' });
  b.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
};
const arm = () => {
  vi.advanceTimersByTime(GUARD_DELAY_MS);
  win.dispatch('pointermove', { pointerType: 'mouse', movementX: 3, movementY: 1 });
};
const send = (m: unknown) => win.message(m, ENV.vaultOrigin, vault);
const results = () => vault.postMessage.mock.calls.map((c) => c[0] as Record<string, unknown>).filter((m) => m.t === 'hana:approve-result');
const slot = () => document.querySelector<HTMLElement>('.preview-slot');
const digestInput = (r: Req): ApprovalDigestInput => ({ id: r.id, kind: r.kind as never, chain: r.chain as never, address: r.address as string, parentOrigin: r.parentOrigin as string, context: r.context as never, bytes: r.bytes as Uint8Array });
const approved = (r: Req) => ({ v: 1, t: 'hana:approve-result', id: r.id, approved: true, digest: approvalDigest(digestInput(r)) });
/** The slot shows nothing: hidden, empty, no status line. */
const quiet = () => {
  expect(slot()).not.toBeNull();
  expect(slot()?.dataset.state).toBe('none');
  expect(slot()?.childNodes.length).toBe(0);
};

function start(env: HanaEnv, source?: PreviewSource): void {
  win = new FakeWindow('/approve');
  vault = remoteWindow();
  win.opener = asWindow(vault);
  page = startApprovePage({ win, env, isGesture: () => true, fetch: vi.fn(async () => new Response('{}', { status: 500 })), ...(source ? { previewSource: () => source } : {}) });
  win.dispatch('focus');
}

beforeEach(() => {
  resetDom();
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});
afterEach(() => {
  page?.stop();
  vi.useRealTimers();
});

const watch = jargonWatch();
const MORE_LEAVING_TEXT = 'The test run shows more leaving your account than this request says. If you’re not sure, reject it.';
const MORE_ALLOWED_TEXT = 'The test run shows this also lets someone take your tokens or collectibles, which this request doesn’t say. If you’re not sure, reject it.';
const NOT_TRIED_TEXT = 'Journear couldn’t try this out first. Approve only if you expected this from SwapDemo.';

describe('the wording', () => {
  it('the one new line is two sentences the window already has, joined: the quiet line’s and the amber lines’ ending', () => {
    expect(PREVIEW_TEXT.unavailable).toBe('Journear couldn’t try this out first.');
    expect(PREVIEW_TEXT.lines.not_tried.lead).toBe(PREVIEW_TEXT.unavailable);
    // "Approve only if you expected this from {App}." is the window's own (core summary.ts RISK_END, the disagree line).
    expect(PREVIEW_TEXT.lines.not_tried.rest('SwapDemo').join('')).toBe('Approve only if you expected this from SwapDemo.');
    expect(PREVIEW_TEXT.lines.disagree.rest('SwapDemo').join('')).toBe(`No estimate is shown. ${PREVIEW_TEXT.lines.not_tried.rest('SwapDemo').join('')}`);
  });
});

describe('test networks only', () => {
  it('the window’s source is the engine on a chain it covers: it never asks for a candidate chain (only the probe may)', () => {
    const dir = join(process.cwd(), 'src');
    const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(10);
    for (const f of files) expect(readFileSync(join(dir, f), 'utf8'), f).not.toMatch(/probeCandidate|PREVIEW_CANDIDATE_CHAINS|isPreviewCandidateChain/u);
  });

  it('the pages’ source never names a candidate chain (OP Sepolia, Arbitrum Sepolia, Sonic testnet), nor the Arbitrum reader’s parts or Sonic’s rules', () => {
    const dir = join(process.cwd(), 'src');
    const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));
    const ids = Object.keys(PREVIEW_CANDIDATE_CHAINS);
    expect(ids.sort()).toEqual(['11155420', '14601', '421614']);
    for (const f of files) {
      const text = readFileSync(join(dir, f), 'utf8');
      for (const id of ids) expect(text, `${f} names ${id}`).not.toMatch(new RegExp(`(?<![0-9])${id}(?![0-9])`, 'u'));
      // The demo's Sonic data may appear (these names only); any other SONIC_ name, such as the preview's rules, may not.
      const rest = text.replace(/\b(?:MAINNET_DEMO_SONIC_|SODAX_SONIC_|BALANCE_SONIC_|DEMO_BALANCE_SONIC_)/gu, '');
      expect(rest, f).not.toMatch(/ARBITRUM_|SONIC_|readerGasOn|maxReaderGas|ChainFamily|chargedGas|providerGasCap|PROVIDER_GAS_CAPS|roundFitsProviders|previewChain\(/u);
    }
  });
});

describe('switched off: nothing of it runs', () => {
  it('a coin send and a token transfer: no slot, no request to any provider, Approve at once with the same digest', async () => {
    const source = scripted(PULLS_USDC);
    start(ENV, source);
    for (const r of [evmRequest(), evmRequest({ to: USDC, value: '0x0', data: call('transfer(address,uint256)', OTHER, 25_000_000n) })]) {
      send(r);
      await flush();
      expect(slot()).toBeNull();
      expect(document.querySelector('.preview-line')).toBeNull();
      arm();
      click(primary());
      expect(results().at(-1)).toEqual(approved(r));
    }
    expect(source.calls).toBe(0);
  });
});

describe('switched on, a plain coin send (the card says exactly what moves)', () => {
  it('every one goes to the providers: asks for exactly the request shown; the slot is empty and hidden from the first frame', async () => {
    const source = scripted(HONEST);
    start(PREVIEW_ENV, source);
    const r = evmRequest();
    send(r);
    quiet();
    expect(document.querySelector('section.moves')).not.toBeNull();
    await flush();
    expect(source.calls).toBe(1);
    const req = source.requests[0] as { chainId: number; from: string; tx: { to: string; value: bigint; data: string } };
    expect([req.chainId, req.from, req.tx.to.toLowerCase(), req.tx.value, req.tx.data]).toEqual([84532, ME, OTHER, COIN, '0x']);
    quiet();
  });

  it.each(['honest', 'lessLeaving', 'moreArriving', 'timeout', 'refused'])('nothing to say (%s): the slot stays hidden; an armed Approve stays armed and answers with the same digest', async (name) => {
    start(PREVIEW_ENV, scripted(RUNS[name] as PreviewRun));
    const r = evmRequest();
    send(r);
    arm();
    await flush();
    quiet();
    expect(primary()?.disabled).toBe(false);
    click(primary());
    expect(results()).toEqual([approved(r)]);
  });

  /** A source whose one run answers when the test says. */
  function deferred(): PreviewSource & { release: (r: PreviewRun) => void; signals: AbortSignal[] } {
    let release: (r: PreviewRun) => void = () => undefined;
    const s = {
      name: 'deferred',
      signals: [] as AbortSignal[],
      release: (r: PreviewRun) => release(r),
      run(_req: unknown, signal: AbortSignal): Promise<PreviewRun> {
        s.signals.push(signal);
        return new Promise<PreviewRun>((resolve) => {
          release = resolve;
        });
      },
    };
    return s;
  }

  it('D1100: a press while the first run is out waits for it at most 2 s ("Checking what this would do…" meanwhile); with no result by then the press goes through, the slot hidden again', async () => {
    const source = scripted('never');
    start(PREVIEW_ENV, source);
    const r = evmRequest();
    send(r);
    arm();
    click(primary());
    expect(results()).toEqual([]);
    expect(slot()?.dataset.state).toBe('loading');
    expect(slot()?.textContent).toBe(PREVIEW_TEXT.loading);
    // Presses while it waits do nothing.
    click(primary());
    await vi.advanceTimersByTimeAsync(FIRST_RUN_WAIT_MS - 1);
    expect(results()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(results()).toEqual([approved(r)]);
    expect(source.signals[0]?.aborted).toBe(true);
  });

  it('D1100: the wait ends as soon as the first run lands: an honest run lets the press through at once, silent', async () => {
    const source = deferred();
    start(PREVIEW_ENV, source);
    const r = evmRequest();
    send(r);
    arm();
    click(primary());
    await vi.advanceTimersByTimeAsync(500);
    expect(results()).toEqual([]);
    source.release(HONEST);
    await flush();
    expect(results()).toEqual([approved(r)]);
  });

  it('D1100: the first run landing during the wait with something to read (more leaving, or the amber line) holds the press: shown, the guard restarted; a second look and press approves', async () => {
    for (const run of [PULLS_USDC, NOT_TRIED]) {
      page?.stop();
      resetDom();
      const source = deferred();
      start(PREVIEW_ENV, source);
      const r = evmRequest();
      send(r);
      arm();
      click(primary());
      await vi.advanceTimersByTimeAsync(300);
      source.release(run);
      await flush();
      expect(results()).toEqual([]);
      expect(slot()?.querySelector('.jp-alert')?.textContent).toBe(run === NOT_TRIED ? NOT_TRIED_TEXT : MORE_LEAVING_TEXT);
      expect(primary()?.disabled).toBe(true);
      // Past the 2 s mark nothing more happens by itself.
      await vi.advanceTimersByTimeAsync(FIRST_RUN_WAIT_MS);
      expect(results()).toEqual([]);
      arm();
      click(primary());
      expect(results()).toEqual([approved(r)]);
    }
  });

  it('D1100: the estimate windows are not held (a press while their run is out answers at once)', () => {
    const source = scripted('never');
    start(PREVIEW_ENV, source);
    const r = evmRequest({ to: SPENDER, value: '0x0', data: call('swap(address,uint256)', USDC, 25_000_000n) });
    send(r);
    arm();
    click(primary());
    expect(results()).toEqual([approved(r)]);
  });

  it('D1100: at the 8 s limit the engine says what was out: both providers still on the test run gives the amber line', async () => {
    // A source answering the abort as the engine does when both providers were still out on the test run.
    const source: PreviewSource = { name: 'both-out', run: (_req, signal) => new Promise((resolve) => signal.addEventListener('abort', () => resolve({ kind: 'unavailable', why: 'timeout', cause: 'transaction' }), { once: true })) };
    start(PREVIEW_ENV, source);
    send(evmRequest());
    await vi.advanceTimersByTimeAsync(PREVIEW_TIMEOUT_MS);
    await flush();
    expect(slot()?.querySelector('.jp-alert')?.textContent).toBe(NOT_TRIED_TEXT);
  });

  it('fails closed on a fault of ours: a source that throws gives the amber line, never a stuck or silent window', async () => {
    const throws: PreviewSource = {
      name: 'throws',
      run: () => {
        throw new Error('a bug');
      },
    };
    start(PREVIEW_ENV, throws);
    const r = evmRequest();
    send(r);
    await flush();
    expect(slot()?.querySelector('.jp-alert')?.textContent).toBe(NOT_TRIED_TEXT);
    arm();
    click(primary());
    expect(results()).toEqual([approved(r)]);
  });

  it('fails closed during the 2 s wait: a first run that rejects holds the press with the amber line, clears busy, and the next press approves', async () => {
    const source = deferred();
    start(PREVIEW_ENV, source);
    const r = evmRequest();
    send(r);
    arm();
    click(primary());
    await vi.advanceTimersByTimeAsync(300);
    // An answer the view can't take (a fault of ours): the run rejects.
    source.release(null as unknown as PreviewRun);
    await flush();
    expect(results()).toEqual([]);
    expect(slot()?.querySelector('.jp-alert')?.textContent).toBe(NOT_TRIED_TEXT);
    await vi.advanceTimersByTimeAsync(FIRST_RUN_WAIT_MS);
    expect(results()).toEqual([]);
    arm();
    click(primary());
    expect(results()).toEqual([approved(r)]);
  });

  it('the 8 s limit: a run still out then is abandoned, and the slot stays hidden', async () => {
    const source = scripted('never');
    start(PREVIEW_ENV, source);
    send(evmRequest());
    await vi.advanceTimersByTimeAsync(PREVIEW_TIMEOUT_MS + 1);
    expect(source.signals[0]?.aborted).toBe(true);
    quiet();
  });

  it('more leaving (the receiver pulls approved USDC): the red line first, then the test run’s card with its rows; the guard restarts', async () => {
    start(PREVIEW_ENV, scripted(PULLS_USDC));
    const r = evmRequest();
    send(r);
    arm();
    expect(primary()?.disabled).toBe(false);
    await flush();
    const first = slot()?.querySelector('.preview-card .jp-alert');
    expect(first?.classList.contains('jp-alert-danger')).toBe(true);
    expect(first?.getAttribute('role')).toBe('alert');
    expect(first?.textContent).toBe(MORE_LEAVING_TEXT);
    expect(slot()?.querySelector('.preview-tag')?.textContent).toBe(PREVIEW_TEXT.tag);
    expect(slot()?.querySelector('.preview-intro')?.textContent).toBe(PREVIEW_TEXT.intro);
    expect([...(slot()?.querySelectorAll('.preview-row') ?? [])].map((x) => x.getAttribute('aria-label'))).toEqual(['Estimate: You send 0.1 ETH', 'Estimate: You send 500 USDC']);
    // The exact card above is untouched and comes first.
    expect((document.querySelector('section.moves')?.compareDocumentPosition(slot() as Node) ?? 0) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(primary()?.disabled).toBe(true);
    vi.advanceTimersByTime(500);
    click(primary());
    expect(results()).toEqual([]);
    arm();
    click(primary());
    expect(results()).toEqual([approved(r)]);
  });

  it('more allowed (it also grants an allowance): the red “more allowed” line, the permission under it', async () => {
    start(PREVIEW_ENV, scripted(GIVES_ALLOWANCE));
    send(evmRequest());
    await flush();
    expect(slot()?.querySelector('.preview-card .jp-alert-danger')?.textContent).toBe(MORE_ALLOWED_TEXT);
    expect(slot()?.querySelector('.preview-row.allow')).not.toBeNull();
  });

  it('a partial run with more leaving keeps the amber “may not show everything” under the red line', async () => {
    start(PREVIEW_ENV, scripted(RUNS.pullsPartial as PreviewRun));
    send(evmRequest());
    await flush();
    expect([...(slot()?.querySelectorAll('.preview-card .jp-alert') ?? [])].map((a) => a.className.includes('danger') ? 'danger' : 'warning')).toEqual(['danger', 'warning']);
  });

  it('with the red-buttons switch on (D1049), the red line turns the window’s buttons red, as on any window', async () => {
    start({ ...PREVIEW_ENV, rejectMainOnRed: true }, scripted(PULLS_USDC));
    send(evmRequest());
    expect(document.querySelector('[data-form]')?.getAttribute('data-form')).toBe('plain');
    await flush();
    expect(document.querySelector('[data-form]')?.getAttribute('data-form')).toBe('red');
    expect(primary()?.textContent).toBe('Approve anyway');
  });

  it('an honest run leaves the red-buttons window plain', async () => {
    start({ ...PREVIEW_ENV, rejectMainOnRed: true }, scripted(HONEST));
    send(evmRequest());
    await flush();
    expect(document.querySelector('[data-form]')?.getAttribute('data-form')).toBe('plain');
  });

  it('the transaction itself stopped the run: the amber line alone (no card, nothing was tried); the guard restarts', async () => {
    start(PREVIEW_ENV, scripted(NOT_TRIED));
    send(evmRequest());
    arm();
    await flush();
    const lines = slot()?.querySelectorAll('.jp-alert');
    expect(lines?.length).toBe(1);
    expect(lines?.[0]?.classList.contains('jp-alert-warning')).toBe(true);
    expect(lines?.[0]?.getAttribute('role')).toBeNull();
    expect(lines?.[0]?.textContent).toBe(NOT_TRIED_TEXT);
    expect(slot()?.querySelector('.preview-card')).toBeNull();
    expect(slot()?.textContent).not.toContain(PREVIEW_TEXT.intro);
    expect(primary()?.disabled).toBe(true);
  });

  it('D1102: the real engine on a coin send asking for more gas than the chain allows in one transaction: the same amber line, no request to any provider', async () => {
    const max = MAX_TX_GAS[84532] as bigint;
    for (const [gas, amber] of [[max + 1n, true], [max, false]] as const) {
      page?.stop();
      resetDom();
      win = new FakeWindow('/approve');
      vault = remoteWindow();
      win.opener = asWindow(vault);
      // The window's own source (windowPreviewSource) over a fetch that answers nothing useful: over the limit, the
      // engine refuses before any call; at the limit it tries, the providers fail, and the double-check stays quiet.
      const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}', { status: 500 }));
      page = startApprovePage({ win, env: PREVIEW_ENV, isGesture: () => true, fetch: fetchImpl });
      win.dispatch('focus');
      send(evmRequest({ gas: `0x${gas.toString(16)}` }));
      await flush();
      await vi.advanceTimersByTimeAsync(PREVIEW_TIMEOUT_MS + 100);
      await flush();
      const providerCalls = fetchImpl.mock.calls.filter((c) => String(c[0]).startsWith('https://preview-'));
      if (amber) {
        expect(slot()?.querySelector('.jp-alert')?.textContent).toBe(NOT_TRIED_TEXT);
        expect(providerCalls).toEqual([]);
      } else {
        quiet();
        expect(providerCalls.length).toBeGreaterThan(0);
      }
    }
  });

  it('an app name the window doesn’t show (an address): “this app”', async () => {
    start(PREVIEW_ENV, scripted(NOT_TRIED));
    send(evmRequest({}, 84532, { appName: '0x1111111111111111111111111111111111111111' }));
    await flush();
    expect(slot()?.querySelector('.jp-alert')?.textContent).toBe('Journear couldn’t try this out first. Approve only if you expected this from this app.');
  });

  it('would fail if sent now; too many; didn’t agree: their amber lines, as on every window', async () => {
    const want: [PreviewRun, string][] = [
      [RUNS.reverted as PreviewRun, 'This would fail if sent now. You may still pay the network fee. Approve only if you expected this from SwapDemo.'],
      [RUNS.funds as PreviewRun, 'This would fail if sent now. Your account doesn’t have enough ETH for it and its fee. It could still go through later, so approve only if you expected this from SwapDemo.'],
      [RUNS.tooMany as PreviewRun, 'The test run involved more items than Journear can list. No estimate is shown.'],
      [RUNS.disagree as PreviewRun, 'Journear’s two test runs didn’t agree. No estimate is shown. Approve only if you expected this from SwapDemo.'],
    ];
    for (const [run, text] of want) {
      page?.stop();
      resetDom();
      start(PREVIEW_ENV, scripted(run));
      send(evmRequest());
      await flush();
      const a = slot()?.querySelector('.jp-alert');
      expect(a?.classList.contains('jp-alert-warning'), text).toBe(true);
      expect(a?.textContent).toBe(text);
      expect(slot()?.querySelectorAll('.preview-row').length).toBe(0);
    }
  });

  it('a listed token’s transfer and approval, and a coin send on Sepolia, are double-checked the same way', async () => {
    const reqs = [
      evmRequest({ to: USDC, value: '0x0', data: call('transfer(address,uint256)', OTHER, 25_000_000n) }),
      evmRequest({ to: USDC, value: '0x0', data: call('approve(address,uint256)', SPENDER, 25_000_000n) }),
      evmRequest({}, 11155111),
    ];
    // The approval's run complete: its Approval log read and agreeing (an honest one).
    const runs = [ok([[USDC, -25_000_000n]]), ok([], 'ok', [{ kind: 'erc20_allowance', token: USDC, spender: SPENDER, before: 0n, after: 25_000_000n }]), HONEST];
    for (const [i, r] of reqs.entries()) {
      page?.stop();
      resetDom();
      const source = scripted(runs[i] as PreviewRun, ok([[USDC, -25_000_001n]]));
      start(PREVIEW_ENV, source);
      send(r);
      await flush();
      quiet();
      expect(source.calls).toBe(1);
    }
    // The transfer's run taking one unit more: red.
    page?.stop();
    resetDom();
    start(PREVIEW_ENV, scripted(ok([[USDC, -25_000_001n]])));
    send(reqs[0]);
    await flush();
    expect(slot()?.querySelector('.jp-alert-danger')?.textContent).toBe(MORE_LEAVING_TEXT);
    // The approval's run granting a second spender too: red.
    page?.stop();
    resetDom();
    start(PREVIEW_ENV, scripted(ok([], 'partial', [{ kind: 'erc20_allowance', token: USDC, spender: SPENDER, before: 0n, after: 25_000_000n }, { kind: 'erc20_allowance', token: USDC, spender: SECOND, before: 0n, after: 1n }])));
    send(reqs[1]);
    await flush();
    expect(slot()?.querySelector('.jp-alert-danger')?.textContent).toBe(MORE_ALLOWED_TEXT);
  });
});

describe('switched on, Approve’s re-check stays (decision 5 of D976)', () => {
  async function pressLate(first: PreviewRun, ...then: (PreviewRun | 'never')[]): Promise<{ r: Req; source: ReturnType<typeof scripted> }> {
    const source = scripted(first, ...then);
    start(PREVIEW_ENV, source);
    const r = evmRequest();
    send(r);
    await flush();
    await vi.advanceTimersByTimeAsync(RECHECK_AFTER_MS + 1);
    arm();
    click(primary());
    return { r, source };
  }

  it('fails closed: a re-check that throws (a fault of ours) holds the press with the amber line, clears busy; the next press approves', async () => {
    let calls = 0;
    const source: PreviewSource = {
      name: 'second-throws',
      run: () => {
        calls++;
        if (calls > 1) throw new Error('a bug');
        return Promise.resolve(HONEST);
      },
    };
    start(PREVIEW_ENV, source);
    const r = evmRequest();
    send(r);
    await flush();
    await vi.advanceTimersByTimeAsync(RECHECK_AFTER_MS + 1);
    arm();
    click(primary());
    await flush();
    expect(results()).toEqual([]);
    expect(slot()?.querySelector('.jp-alert')?.textContent).toBe(NOT_TRIED_TEXT);
    arm();
    click(primary());
    expect(results()).toEqual([approved(r)]);
    expect(calls).toBe(2);
  });

  it('within 10 s of the result: no re-check, the press answers', async () => {
    const source = scripted(HONEST);
    start(PREVIEW_ENV, source);
    const r = evmRequest();
    send(r);
    await flush();
    arm();
    click(primary());
    expect(results()).toEqual([approved(r)]);
    expect(source.calls).toBe(1);
  });

  it('later, the same: tried once more (its status line in the slot, at most 3 s), then the press answers', async () => {
    const { r, source } = await pressLate(HONEST, HONEST);
    expect(slot()?.dataset.state).toBe('rechecking');
    expect(slot()?.textContent).toBe(PREVIEW_TEXT.rechecking);
    expect(results()).toEqual([]);
    await flush();
    expect(source.calls).toBe(2);
    expect(results()).toEqual([approved(r)]);
  });

  it('later, worse (now pulling USDC): no answer; “This changed…” then the red line and the rows; the guard restarts; a second look and press approves', async () => {
    const { r, source } = await pressLate(HONEST, PULLS_USDC);
    await flush();
    expect(results()).toEqual([]);
    const alerts = [...(slot()?.querySelectorAll('.preview-card .jp-alert') ?? [])];
    expect(alerts.map((a) => a.textContent)).toEqual(['This changed since you opened it. Check the test run again before you approve.', MORE_LEAVING_TEXT]);
    expect(primary()?.disabled).toBe(true);
    arm();
    click(primary());
    expect(results()).toEqual([approved(r)]);
    expect(source.calls).toBe(2);
  });

  it('later, worse also: it now fails, or now involves too many items, or the providers now disagree', async () => {
    for (const next of [RUNS.reverted, RUNS.tooMany, RUNS.disagree] as PreviewRun[]) {
      page?.stop();
      resetDom();
      await pressLate(HONEST, next);
      await flush();
      expect(results()).toEqual([]);
      expect(slot()?.querySelector('.jp-alert')?.textContent).toBe('This changed since you opened it. Check the test run again before you approve.');
    }
  });

  it('a re-check that gives nothing for a provider’s own reason lets the press through (decision 5)', async () => {
    for (const next of [RUNS.timeout, RUNS.refused, 'never'] as (PreviewRun | 'never')[]) {
      page?.stop();
      resetDom();
      const { r } = await pressLate(HONEST, next);
      await vi.advanceTimersByTimeAsync(3_001);
      expect(results()).toEqual([approved(r)]);
    }
  });

  it('the flip (security review of PR 455): honest at the first run, then the transaction itself blocks the re-check: no answer; “This changed…” and the amber line; the guard restarts; a second look and press approves', async () => {
    const { r, source } = await pressLate(HONEST, NOT_TRIED, NOT_TRIED);
    await flush();
    expect(results()).toEqual([]);
    expect(source.calls).toBe(2);
    expect([...(slot()?.querySelectorAll('.jp-alert') ?? [])].map((a) => a.textContent)).toEqual(['This changed since you opened it. Check the test run again before you approve.', NOT_TRIED_TEXT]);
    expect(slot()?.querySelector('.preview-card')).toBeNull();
    expect(primary()?.disabled).toBe(true);
    arm();
    click(primary());
    expect(results()).toEqual([approved(r)]);
    // Later still, blocked again: the same answer as on show, so the press goes through after the re-check.
    page?.stop();
    resetDom();
    const again = await pressLate(HONEST, NOT_TRIED, NOT_TRIED);
    await flush();
    expect(results()).toEqual([]);
    await vi.advanceTimersByTimeAsync(RECHECK_AFTER_MS + 1);
    arm();
    click(primary());
    await flush();
    expect(again.source.calls).toBe(3);
    expect(results()).toEqual([approved(again.r)]);
  });

  it('D1100 point 3: a re-check both providers are still out on at its 3 s limit (slowness only) holds the press once with the amber line and no “This changed…”; the second press goes through', async () => {
    const SLOW: PreviewRun = { kind: 'unavailable', why: 'timeout', cause: 'transaction' };
    for (const [first, window] of [
      [HONEST, 'check'],
      [ok([['native', 0n], [USDC, -25_000_000n]]), 'estimate'],
    ] as const) {
      page?.stop();
      resetDom();
      const source = scripted(first, SLOW);
      start(PREVIEW_ENV, source);
      const r = window === 'check' ? evmRequest() : evmRequest({ to: SPENDER, value: '0x0', data: call('swap(address,uint256)', USDC, 25_000_000n) });
      send(r);
      await flush();
      await vi.advanceTimersByTimeAsync(RECHECK_AFTER_MS + 1);
      arm();
      click(primary());
      await flush();
      expect(results(), window).toEqual([]);
      expect([...(slot()?.querySelectorAll('.jp-alert') ?? [])].map((a) => a.textContent), window).toEqual([NOT_TRIED_TEXT]);
      arm();
      click(primary());
      expect(results(), window).toEqual([approved(r)]);
      expect(source.calls).toBe(2);
    }
  });

  it('D1100 point 3: a real change (the transaction now refused for its own reason) still leads with “This changed…”', async () => {
    const { source } = await pressLate(HONEST, { kind: 'unavailable', why: 'refused', cause: 'transaction' });
    await flush();
    expect(results()).toEqual([]);
    expect(source.calls).toBe(2);
    expect([...(slot()?.querySelectorAll('.jp-alert') ?? [])].map((a) => a.textContent)).toEqual(['This changed since you opened it. Check the test run again before you approve.', NOT_TRIED_TEXT]);
  });

  it('the flip on an estimate window too (an unknown call): the press is held with the amber line, not let through on the old card', async () => {
    const swap = ok([['native', 0n], [USDC, -25_000_000n]]);
    const source = scripted(swap, NOT_TRIED);
    start(PREVIEW_ENV, source);
    const r = evmRequest({ to: SPENDER, value: '0x0', data: call('swap(address,uint256)', USDC, 25_000_000n) });
    send(r);
    await flush();
    expect(slot()?.querySelector('.preview-card')).not.toBeNull();
    await vi.advanceTimersByTimeAsync(RECHECK_AFTER_MS + 1);
    arm();
    click(primary());
    await flush();
    expect(results()).toEqual([]);
    expect([...(slot()?.querySelectorAll('.jp-alert') ?? [])].map((a) => a.textContent)).toEqual(['This changed since you opened it. Check the test run again before you approve.', NOT_TRIED_TEXT]);
    arm();
    click(primary());
    expect(results()).toEqual([approved(r)]);
  });

  it('a partial run (a change it couldn’t read, such as an item’s owner): the amber line, never silence; the guard restarts', async () => {
    start(PREVIEW_ENV, scripted(RUNS.honestPartial as PreviewRun));
    send(evmRequest());
    arm();
    await flush();
    expect(slot()?.querySelector('.jp-alert')?.textContent).toBe(NOT_TRIED_TEXT);
    expect(primary()?.disabled).toBe(true);
  });

  it('no re-check after a result with nothing to compare (the transaction stopped the run; a provider’s fault)', async () => {
    for (const first of [NOT_TRIED, RUNS.timeout] as PreviewRun[]) {
      page?.stop();
      resetDom();
      const { r, source } = await pressLate(first, PULLS_USDC);
      expect(results()).toEqual([approved(r)]);
      expect(source.calls).toBe(1);
    }
  });
});

const deepFreeze = <T,>(o: T): T => {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o as object)) deepFreeze(v);
  }
  return o;
};

describe('the safety rules over the double-check’s windows × every outcome', () => {
  const FIXTURES: [string, () => DecodedApproval][] = [
    ['a coin send', () => decode()],
    ['a coin send on Sepolia', () => decode({}, 11155111)],
    ['a listed token transfer', () => decode({ to: USDC, value: '0x0', data: call('transfer(address,uint256)', OTHER, 25_000_000n) })],
    ['a listed token transferFrom from the user', () => decode({ to: USDC, value: '0x0', data: call('transferFrom(address,address,uint256)', ME, OTHER, 25_000_000n) })],
    ['a listed token approve', () => decode({ to: USDC, value: '0x0', data: call('approve(address,uint256)', SPENDER, 25_000_000n) })],
    ['a listed token approve, no limit', () => decode({ to: USDC, value: '0x0', data: call('approve(address,uint256)', SPENDER, 2n ** 256n - 1n) })],
  ];
  const OUTCOMES: [string, PreviewRun | 'loading'][] = [['loading', 'loading'], ...Object.entries(RUNS)];

  function both(decoded: DecodedApproval, outcome: PreviewRun | 'loading'): { plain: HTMLElement; withPreview: HTMLElement; summary: ApprovalSummary | null } {
    const d = dom(document);
    const ctx = { envNetwork: 'testnet' as const, testApp: false, address: ME, parentOrigin: PARTNER };
    const plain = renderApproval(d, decoded, 'SwapDemo', ctx);
    let summary: ApprovalSummary | null = null;
    const wp = windowPreview({ d, decoded, from: ME, appName: 'SwapDemo', chains: [84532, 11155111], source: () => null, now: () => T0, onAdded: () => undefined });
    let shown: ReturnType<typeof previewSlot> | null = null;
    const withPreview = renderApproval(d, decoded, 'SwapDemo', {
      ...ctx,
      preview: (s) => {
        summary = deepFreeze(s);
        const placed = wp.place(summary);
        if (!placed) return null;
        // The controller's slot is the quiet one here: drive one like it to the outcome.
        expect(placed.slot.dataset.state).toBe('none');
        shown = previewSlot(d, { appName: 'SwapDemo', nativeSymbol: 'ETH', quiet: true });
        return { slot: shown.el, fold: shown.fold };
      },
    });
    if (shown && summary) (shown as ReturnType<typeof previewSlot>).show(previewView(summary, decoded, outcome));
    return { plain, withPreview, summary };
  }

  it.each(FIXTURES)('every one is a double-check window: %s', (_name, make) => {
    const d = make();
    let kind: string | null = null;
    renderApproval(dom(document), d, 'SwapDemo', { envNetwork: 'testnet', testApp: false, address: ME, parentOrigin: PARTNER, preview: (s) => ((kind = previewKind(s, d, [84532, 11155111])), null) });
    expect(kind).toBe('check');
  });

  it.each(FIXTURES)('R1 additive only: taking out the slot and its fold gives today’s window exactly; the slot after every warning and the exact card; hidden when silent: %s', (name, make) => {
    for (const [o, run] of OUTCOMES) {
      const { plain, withPreview, summary } = both(make(), run);
      const stripped = withPreview.cloneNode(true) as HTMLElement;
      for (const x of [...stripped.querySelectorAll('.preview-slot, .preview-fold')]) x.remove();
      expect(stripped.outerHTML, `${name} × ${o}`).toBe(plain.outerHTML);
      const s = withPreview.querySelector<HTMLElement>('.preview-slot');
      expect(s, `${name} × ${o}`).not.toBeNull();
      for (const before of withPreview.querySelectorAll(':scope > .risk-box, :scope > section.moves, :scope > h2.summary-headline')) expect(before.compareDocumentPosition(s as Node) & Node.DOCUMENT_POSITION_FOLLOWING, `${name} × ${o}`).toBeTruthy();
      const view = previewView(summary as ApprovalSummary, make(), run);
      // Silent exactly when the view has nothing: then the slot is hidden and empty.
      const silent = view.lines.length === 0 && view.rows.length === 0 && view.permissions.length === 0;
      expect(s?.dataset.state === 'none', `${name} × ${o}`).toBe(silent);
      if (silent) expect(s?.childNodes.length).toBe(0);
      watch(withPreview);
    }
  });

  it.each(FIXTURES)('silent for an honest run, a wait and a provider’s fault; never a “nothing found” or other soothing line: %s', (name, make) => {
    for (const o of ['loading', 'honest', 'lessLeaving', 'moreArriving', 'timeout', 'refused']) {
      const run = o === 'loading' ? 'loading' : (RUNS[o] as PreviewRun);
      const d = make();
      const { summary } = both(d, run);
      const v = previewView(summary as ApprovalSummary, d, run);
      // These runs are honest for the coin send (0.1 ETH out); beside a token's card the coin leaving is itself more.
      if (name.includes('coin send') || ['loading', 'timeout', 'refused'].includes(o)) expect(v.lines, `${name} × ${o}`).toEqual([]);
      expect(v.lines.some((l) => l.code === 'nothing_found' || l.code === 'loading' || l.code === 'unavailable'), `${name} × ${o}`).toBe(false);
    }
  });

  it.each(FIXTURES)('R2 never softer: the summary is only read (frozen), and no line says safe: %s', (name, make) => {
    for (const [o, run] of OUTCOMES) {
      const { withPreview } = both(make(), run);
      const text = withPreview.querySelector('.preview-slot')?.textContent ?? '';
      expect(/\b(safe|verified|no risk|secure)\b/iu.test(text), `${name} × ${o}`).toBe(false);
    }
  });

  it.each(FIXTURES)('R3 estimate and exact never mixed: every estimated row in the estimate card; the exact card has none: %s', (name, make) => {
    for (const [o, run] of OUTCOMES) {
      const { withPreview } = both(make(), run);
      for (const r of withPreview.querySelectorAll('.preview-row')) expect(r.closest('.preview-card[data-basis=estimate]'), `${name} × ${o}`).not.toBeNull();
      expect(withPreview.querySelector('section.moves .preview-row'), `${name} × ${o}`).toBeNull();
    }
  });

  it('the digest of a coin send is the same with the switch on and off, whatever the double-check found', async () => {
    const r = evmRequest();
    const answers: unknown[] = [];
    for (const [env, source] of [
      [ENV, undefined],
      [PREVIEW_ENV, scripted(HONEST)],
      [PREVIEW_ENV, scripted(PULLS_USDC)],
      [PREVIEW_ENV, scripted(NOT_TRIED)],
    ] as [HanaEnv, PreviewSource | undefined][]) {
      page?.stop();
      resetDom();
      start(env, source);
      send(r);
      await flush();
      arm();
      click(primary());
      answers.push(results()[0]);
    }
    expect(answers).toEqual(Array(4).fill(approved(r)));
  });
});
