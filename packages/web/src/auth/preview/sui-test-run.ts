// The Sui test run on the approval window (Sui phase 2, D1112): a plain SUI send is tried out on the build's two
// testnet gRPC providers (`env.suiPreview`, manifest `sui.preview`) while the window is open, and the window stays
// silent unless something is wrong (core sui-preview view.ts: anything but the card's exact change, the send would
// fail, or the two disagree). With the switch off nothing here runs, nothing is fetched and the window has no slot.
//
// The same contract as the EVM preview's and the Solana test run's (window-preview.ts WindowPreview), so the page
// treats them alike: it never holds Approve while the run is out, never changes anything outside its slot, never
// touches what is signed or its digest; it tells the page when the slot gained something to read (a line, so the
// Approve guard restarts) and whether that is red (the buttons turn red, D1049). The slot starts empty and hidden: no
// loading line (silent). Approve's re-check, once the result is older than RECHECK_AFTER_MS: one SimulateTransaction
// per provider within RECHECK_TIMEOUT_MS; if both now say it fails (a coin spent elsewhere while the window was open),
// the window shows "This changed since you opened it" with "This would fail if sent now" and asks again; otherwise, or
// if it can't finish, the press goes through as pressed.
import type { SuiCheckNetwork } from '@hana-id/core';
import type { ApprovalSummary, DecodedApproval } from '@hana-id/core/decode';
import { NO_PREVIEW, type PreviewView } from '@hana-id/core/evm-preview';
import { type SuiTestRun, type SuiTestRunRequest, type SuiTestRunSource, grpcWebTransport, suiTestRunSource, suiTestRunView } from '@hana-id/core/sui-preview';
import type { HanaEnv } from '../../hana-env.ts';
import type { Dom } from '../dom.ts';
import { type PreviewSlot, previewSlot } from './render-preview.ts';
import { type PreviewFetch, RECHECK_AFTER_MS, RECHECK_TIMEOUT_MS, type WindowPreview } from './window-preview.ts';

/**
 * The whole run's limit when the window opens (the EVM preview's 8 s: two calls per provider, the agreement's one retry
 * a second later). After it the run is abandoned, silently.
 */
export const SUI_TEST_RUN_TIMEOUT_MS = 8_000;

/**
 * The build's source for `network` (M2f): testnet's from `env.suiPreview` (manifest `sui.preview`), mainnet's from
 * `env.suiMainnetPreview` (manifest `sui.mainnet.preview`), each over `fetchImpl` and told the network, so each
 * provider must prove it is on that network (its chain identifier, core sui-preview source.ts). Null when that
 * network's providers are absent, for any other network name, or when the transport refuses a URL: then nothing runs.
 */
export function suiWindowSource(env: Pick<HanaEnv, 'suiPreview' | 'suiMainnetPreview'>, fetchImpl: PreviewFetch, network: SuiCheckNetwork = 'testnet'): SuiTestRunSource | null {
  const p = network === 'testnet' ? env.suiPreview : network === 'mainnet' ? env.suiMainnetPreview : undefined;
  if (!p) return null;
  try {
    const f = ((input: RequestInfo | URL, init?: RequestInit) => fetchImpl(String(input), init ?? {})) as typeof fetch;
    return suiTestRunSource({ endpoints: [grpcWebTransport(p.grpc, f), grpcWebTransport(p.grpcFallback, f)], network });
  } catch {
    return null;
  }
}

/** The window's Sui sources, one per network, each built once (M2f). */
export interface SuiWindowSources {
  /** The source for a request's network: testnet's or mainnet's, or null (absent, or any other name: fail closed). */
  forNetwork(network: string): SuiTestRunSource | null;
}

/**
 * One window's Sui sources (M2f): testnet's built at once as before (one per window), mainnet's only when a mainnet
 * request first asks for it, then kept. A given source (tests inject scripted ones) stands in for that network's, but
 * only where the build has that network's providers: without them the network has no source, whatever is given.
 */
// A null result is memoised for the window's life, on purpose, so it fails closed.
export function suiWindowSources(env: Pick<HanaEnv, 'suiPreview' | 'suiMainnetPreview'>, fetchImpl: PreviewFetch, given: { readonly testnet?: SuiTestRunSource | null; readonly mainnet?: SuiTestRunSource | null } = {}): SuiWindowSources {
  const build = (network: SuiCheckNetwork): SuiTestRunSource | null => {
    const has = network === 'testnet' ? env.suiPreview : env.suiMainnetPreview;
    if (!has) return null;
    const g = given[network];
    return g !== undefined ? g : suiWindowSource(env, fetchImpl, network);
  };
  const testnet = build('testnet');
  let mainnet: { readonly source: SuiTestRunSource | null } | null = null;
  return {
    forNetwork(network: string) {
      if (network === 'testnet') return testnet;
      if (network !== 'mainnet') return null;
      if (!mainnet) mainnet = { source: build('mainnet') };
      return mainnet.source;
    },
  };
}

/** `f(signal)` within `ms`: the signal aborts at the limit, and an answer that ignores it can't hold the window. Never rejects. */
async function within<T>(f: (signal: AbortSignal) => Promise<T>, ms: number, late: T, outer: AbortSignal): Promise<T> {
  const ctrl = new AbortController();
  const onOuter = () => ctrl.abort();
  outer.addEventListener('abort', onOuter, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => {
      ctrl.abort();
      resolve(late);
    }, ms);
  });
  try {
    return await Promise.race([f(ctrl.signal).catch(() => late), timeout]);
  } finally {
    clearTimeout(timer);
    outer.removeEventListener('abort', onOuter);
  }
}

export interface SuiWindowPreviewDeps {
  readonly d: Dom;
  readonly decoded: DecodedApproval;
  /** The transaction bytes the request carries (exactly what is signed). */
  readonly txBytes: Uint8Array;
  /** The app's name as the window shows it (`''`: not shown). */
  readonly appName: string;
  /** The build's source, or null (then no slot and nothing runs). */
  readonly source: SuiTestRunSource | null;
  readonly now: () => number;
  /** The slot gained something to read: the page restarts the Approve guard. */
  readonly onAdded: () => void;
}

/** A result that can be compared at Approve: the providers ran the send (it matched, or showed more leaving), or both said it fails. */
const comparable = (run: SuiTestRun): boolean => run.kind === 'run' || run.kind === 'would_fail';

/** One Sui request's test run. */
export function suiWindowPreview(deps: SuiWindowPreviewDeps): WindowPreview {
  const decoded = deps.decoded;
  // A plain SUI send only: a token send has its own check, which holds Approve (sui-token-check.ts; its decode is
  // another shape, and this run would not check what it moves).
  const sui = decoded.kind === 'sui_tx' && decoded.send === 'sui' ? decoded : null;
  const req: SuiTestRunRequest | null = sui ? { send: sui.transfer, txBytes: deps.txBytes } : null;
  let slot: PreviewSlot | null = null;
  let started = false;
  let stopped = false;
  let busy = false;
  const ctrl = new AbortController();
  /** The result on show (comparable at Approve), and when it landed. */
  let shown: { run: SuiTestRun; view: PreviewView; at: number } | null = null;
  /** The view the slot shows now (whether it has a red line). */
  let onShow: PreviewView = NO_PREVIEW;
  const show = (s: PreviewSlot, view: PreviewView, changed = false) => {
    onShow = view;
    if (changed) s.show(view, true);
    else s.show(view);
  };
  const viewOf = (run: SuiTestRun): PreviewView => suiTestRunView((sui as NonNullable<typeof sui>).transfer, run);

  return {
    get busy() {
      return busy;
    },
    place(_summary: ApprovalSummary) {
      if (slot || !sui || !deps.source) return null;
      try {
        slot = previewSlot(deps.d, { appName: deps.appName, nativeSymbol: 'SUI' });
        // Silent: the slot starts empty and hidden, with no loading line.
        show(slot, NO_PREVIEW);
        return { slot: slot.el, fold: slot.fold };
      } catch {
        slot = null;
        return null;
      }
    },
    start() {
      if (started || !slot || stopped || !req || !deps.source) return;
      started = true;
      const s = slot;
      const source = deps.source;
      void within((signal) => source.run(req, signal), SUI_TEST_RUN_TIMEOUT_MS, { kind: 'unavailable', why: 'timeout' } as SuiTestRun, ctrl.signal).then((run) => {
        if (stopped) return;
        const view = viewOf(run);
        show(s, view);
        if (comparable(run)) shown = { run, view, at: deps.now() };
        if (view.lines.length + view.rows.length > 0) deps.onAdded();
      });
    },
    beforeApprove() {
      if (stopped || !slot || !shown || busy || !req || !deps.source) return busy ? Promise.resolve('ask') : null;
      if (deps.now() - shown.at <= RECHECK_AFTER_MS) return null;
      const s = slot;
      const was = shown;
      const source = deps.source;
      busy = true;
      s.rechecking();
      return within((signal) => source.recheck(req, signal), RECHECK_TIMEOUT_MS, 'cannot' as const, ctrl.signal).then((verdict): 'go' | 'ask' => {
        busy = false;
        if (stopped) return 'go';
        // Already showing "would fail", or nothing new: the result on show stays and the press goes through.
        if (verdict !== 'fails' || was.run.kind === 'would_fail') {
          show(s, was.view);
          if (verdict !== 'cannot') shown = { ...was, at: deps.now() };
          return 'go';
        }
        const run: SuiTestRun = { kind: 'would_fail', why: 'other' };
        const view = viewOf(run);
        shown = { run, view, at: deps.now() };
        show(s, view, true);
        deps.onAdded();
        return 'ask';
      });
    },
    danger() {
      return onShow.lines.some((l) => l.level === 'danger');
    },
    stop() {
      stopped = true;
      ctrl.abort();
    },
  };
}
