// The Solana test run on the approval window (Solana phase 2): a plain SOL send is tried out on the build's two devnet
// providers (`env.solanaPreview`, manifest `solana.preview`) while the window is open, and the window stays silent
// unless something is wrong (core solana-preview view.ts: anything but the card's exact change, the send would fail, or the
// two disagree). With the switch off nothing here runs, nothing is fetched and the window has no slot.
//
// The same contract as the EVM preview's (window-preview.ts WindowPreview), so the page treats both alike: it never
// holds Approve while the run is out, never changes anything outside its slot, never touches what is signed or its
// digest; it tells the page when the slot gained something to read (a line, so the Approve guard restarts) and whether
// that is red (the buttons turn red, D1049). The slot starts empty and hidden: no loading line (silent). Approve's
// re-check, once the result is older than RECHECK_AFTER_MS: one simulateTransaction per provider within
// RECHECK_TIMEOUT_MS; if both now say it fails (a Solana blockhash lives about a minute, so a window left open goes
// stale), the window shows "This changed since you opened it" with "This would fail if sent now" and asks again;
// otherwise, or if it can't finish, the press goes through as pressed.
import type { ApprovalSummary, DecodedApproval } from '@hana-id/core/decode';
import type { SolanaCheckNetwork } from '@hana-id/core';
import { NO_PREVIEW, type PreviewView } from '@hana-id/core/evm-preview';
import { type SolanaTestRun, type SolanaTestRunRequest, type SolanaTestRunSource, type SolanaDepositCheckSource, fetchTransport, solanaTestRunSource, solanaTestRunView } from '@hana-id/core/solana-preview';
import type { HanaEnv } from '../../hana-env.ts';
import type { Dom } from '../dom.ts';
import { type PreviewSlot, previewSlot } from './render-preview.ts';
import { type PreviewFetch, RECHECK_AFTER_MS, RECHECK_TIMEOUT_MS, type WindowPreview } from './window-preview.ts';

/**
 * The whole run's limit when the window opens (longer than the EVM preview's 8 s: each provider's calls are spaced
 * over a second apart, and the agreement may read once more). After it the run is abandoned, silently.
 */
export const SOLANA_TEST_RUN_TIMEOUT_MS = 10_000;

/** What the window's Solana sources read of the build: the providers, and (D1173) whether it is a demo build. */
export type SolanaWindowEnv = Pick<HanaEnv, 'solanaPreview' | 'solanaMainnetPreview'> & Partial<Pick<HanaEnv, 'devEnv' | 'network'>>;

/**
 * Whether a request's window is the demo build's (D1173): a dev env on testnet, from the build's own constants, and the
 * request from a test app (the vault's `testApp: true`, its `pk_test_` check), as the vault's `demoBuild` reads them
 * (a test app in a dev testnet env). Only there may the mainnet test run rest on one provider.
 */
export const solanaWindowDemoBuild = (env: Partial<Pick<HanaEnv, 'devEnv' | 'network'>>, testApp: boolean): boolean => env.devEnv === true && env.network === 'testnet' && testApp === true;

/**
 * The build's source for `network` (M2f): devnet's from `env.solanaPreview` (manifest `solana.preview`), mainnet's from
 * `env.solanaMainnetPreview` (manifest `solana.mainnet.preview`), each over `fetchImpl` and told the network, so each
 * provider must prove it is on that network (its genesis hash, core solana-preview source.ts). Null when that
 * network's providers are absent, for any other network name, or when the transport refuses a URL: then nothing runs.
 * D1173: mainnet's may name one provider (`rpcFallback` absent) only for a test app's request in a demo build
 * (solanaWindowDemoBuild, `o.testApp`); one provider anywhere else is null, as is a devnet pair missing its second (the
 * manifest refuses both).
 */
export function solanaWindowSource(env: SolanaWindowEnv, fetchImpl: PreviewFetch, network: SolanaCheckNetwork = 'devnet', o: { readonly testApp?: boolean } = {}): (SolanaTestRunSource & SolanaDepositCheckSource) | null {
  const p = network === 'devnet' ? env.solanaPreview : network === 'mainnet' ? env.solanaMainnetPreview : undefined;
  if (!p) return null;
  const second: unknown = (p as { rpcFallback?: unknown }).rpcFallback;
  if (second === undefined && !(network === 'mainnet' && solanaWindowDemoBuild(env, o.testApp === true))) return null;
  try {
    const f = ((input: RequestInfo | URL, init?: RequestInit) => fetchImpl(String(input), init ?? {})) as typeof fetch;
    if (second === undefined) return solanaTestRunSource({ endpoints: [fetchTransport(p.rpc, f)], network, oneProvider: true });
    if (typeof second !== 'string') return null;
    return solanaTestRunSource({ endpoints: [fetchTransport(p.rpc, f), fetchTransport(second, f)], network });
  } catch {
    return null;
  }
}

/** The window's Solana sources, one per network, each built once (M2f). */
export interface SolanaWindowSources {
  /**
   * The source for a request's network: devnet's or mainnet's, or null (absent, or any other name: fail closed).
   * `testApp`: the request's own mark (the vault's `testApp: true`); mainnet's one-provider source (D1173) is only for it.
   */
  forNetwork(network: string, o?: { readonly testApp?: boolean }): SolanaTestRunSource | null;
}

/**
 * One window's Solana sources (M2f): devnet's built at once as before (one per window, so each provider's calls stay
 * spaced across the requests it shows), mainnet's only when a mainnet request first asks for it, then kept. A given
 * source (tests inject scripted ones) stands in for that network's, but only where the build has that network's
 * providers: without them the network has no source, whatever is given.
 */
// A null result is memoised for the window's life, on purpose, so it fails closed.
export function solanaWindowSources(env: SolanaWindowEnv, fetchImpl: PreviewFetch, given: { readonly devnet?: SolanaTestRunSource | null; readonly mainnet?: SolanaTestRunSource | null } = {}): SolanaWindowSources {
  /** Whether that network's providers are one (`rpcFallback` absent: D1173), two, or a shape that builds nothing. */
  const shape = (network: SolanaCheckNetwork): 'none' | 'one' | 'two' => {
    const has = network === 'devnet' ? env.solanaPreview : env.solanaMainnetPreview;
    if (!has) return 'none';
    const second: unknown = (has as { rpcFallback?: unknown }).rpcFallback;
    if (second === undefined) return 'one';
    return typeof second === 'string' ? 'two' : 'none';
  };
  // `testApp` reaches the build only once its gate passed (one provider: a test app's request in a demo build).
  const build = (network: SolanaCheckNetwork): SolanaTestRunSource | null => {
    const g = given[network];
    return g !== undefined ? g : solanaWindowSource(env, fetchImpl, network, { testApp: true });
  };
  const devShape = shape('devnet');
  // Devnet never runs on one provider (the manifest's pair rule), a given source included.
  const devnet = devShape === 'two' ? build('devnet') : null;
  let mainnet: { readonly source: SolanaTestRunSource | null } | null = null;
  return {
    forNetwork(network: string, o: { readonly testApp?: boolean } = {}) {
      if (network === 'devnet') return devnet;
      if (network !== 'mainnet') return null;
      const s = shape('mainnet');
      if (s === 'none') return null;
      // D1173: one provider only for a test app's request in a demo build (checked on every request, a given source
      // included); a refusal is not memoised, so a later test app's request still gets the source.
      if (s === 'one' && !solanaWindowDemoBuild(env, o.testApp === true)) return null;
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

export interface SolanaWindowPreviewDeps {
  readonly d: Dom;
  readonly decoded: DecodedApproval;
  /** The message bytes the request carries (exactly what is signed). */
  readonly messageBytes: Uint8Array;
  /** The app's name as the window shows it (`''`: not shown). */
  readonly appName: string;
  /** The build's source, or null (then no slot and nothing runs). */
  readonly source: SolanaTestRunSource | null;
  readonly now: () => number;
  /** The slot gained something to read: the page restarts the Approve guard. */
  readonly onAdded: () => void;
}

/** A result that can be compared at Approve: the providers ran the send (it matched, or showed more leaving), or both said it fails. */
const comparable = (run: SolanaTestRun): boolean => run.kind === 'run' || run.kind === 'would_fail';

/** One Solana request's test run. */
export function solanaWindowPreview(deps: SolanaWindowPreviewDeps): WindowPreview {
  const decoded = deps.decoded;
  // A plain SOL send only: a token send has its own check, which holds Approve (solana-token-check.ts).
  const sol = decoded.kind === 'solana_tx' && decoded.send === 'sol' ? decoded : null;
  const req: SolanaTestRunRequest | null = sol ? { transfer: sol.transfer, messageBytes: deps.messageBytes } : null;
  let slot: PreviewSlot | null = null;
  let started = false;
  let stopped = false;
  let busy = false;
  const ctrl = new AbortController();
  /** The result on show (comparable at Approve), and when it landed. */
  let shown: { run: SolanaTestRun; view: PreviewView; at: number } | null = null;
  /** The view the slot shows now (whether it has a red line). */
  let onShow: PreviewView = NO_PREVIEW;
  const show = (s: PreviewSlot, view: PreviewView, changed = false) => {
    onShow = view;
    if (changed) s.show(view, true);
    else s.show(view);
  };
  const viewOf = (run: SolanaTestRun): PreviewView => solanaTestRunView((sol as NonNullable<typeof sol>).transfer, run);

  return {
    get busy() {
      return busy;
    },
    place(_summary: ApprovalSummary) {
      if (slot || !sol || !deps.source) return null;
      try {
        slot = previewSlot(deps.d, { appName: deps.appName, nativeSymbol: 'SOL' });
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
      void within((signal) => source.run(req, signal), SOLANA_TEST_RUN_TIMEOUT_MS, { kind: 'unavailable', why: 'timeout' } as SolanaTestRun, ctrl.signal).then((run) => {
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
        const run: SolanaTestRun = { kind: 'would_fail', why: 'other' };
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
