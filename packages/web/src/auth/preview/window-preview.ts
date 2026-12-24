// The EVM transaction preview on the approval window (D976 phase 2): when to try a request out, the run with its 8 s
// limit, what the slot shows, and the re-check when Approve is pressed (decision 5 of D976). The approval page
// (approve-page.ts) makes one of these per request it shows, and only when the build has the switch on
// (`env.evmPreview`, manifest `evm.preview`): with the switch off nothing here runs, nothing is fetched and the window
// has no slot. A second table, `env.evmMainnetPreview` (manifest `evm.mainnet.preview`), serves the staff mainnet
// demo's mainnets: a request gets it only through mainnetDemoPreviewWanted's three-part gate (the build, the chain, the
// demo's request as the window itself assesses it), with its own source (windowMainnetPreviewSource) and the engine's
// view told to look in that table only; every other request takes the test networks' path, where a mainnet is never
// tried.
//
// What it never does: hold Approve while the run is out (a slow or broken provider never blocks a user), change
// anything outside its slot, or touch what is signed or its digest. It tells the page when the slot gained something
// to read (rows or a warning): the page then restarts the Approve guard, so a click carried across the change never
// approves. Turning the loading line into the quiet "couldn't" line restarts nothing: it adds nothing to read.
//
// D976 phase 5 (D1096): on a window whose exact card already says what moves (core's `previewKind` 'check') the same
// run is a silent double-check: the slot starts empty and hidden, and only a result with something to read shows
// (and restarts the guard); Approve's re-check works as everywhere, and when the transaction itself now stops the run
// it holds the press with the amber "couldn't try" line (on every window: the security review of PR 455).
import type { DecodedApproval } from '@hana-id/core/decode';
import type { ApprovalSummary } from '@hana-id/core/decode';
import { type PreviewRun, type PreviewSource, type PreviewView, fetchTransport, isPreviewChain, isPreviewMainnetDemoChain, notTriedView, previewKind, previewSource, previewView, silentView } from '@hana-id/core/evm-preview';
import { evmChainInfo } from '@hana-id/core';
import { MAINNET_DEMO_SONIC_CHAIN_ID } from '@hana-id/core/demo-config';
import type { HanaEnv } from '../../hana-env.ts';
import type { Dom } from '../dom.ts';
import { type PreviewSlot, isUnavailableView, previewSlot } from './render-preview.ts';

/** The whole run's limit when the window opens: after it the run is abandoned and the quiet line shows. */
export const PREVIEW_TIMEOUT_MS = 8_000;
/** Approve's re-check waits at most this long; if it can't finish, the press goes through (decision 5). */
export const RECHECK_TIMEOUT_MS = 3_000;
/**
 * D1100: on a double-check window, a press while the first run is still out waits for it at most this long: a result
 * with something to read in that time holds the press (shown, the guard restarted); otherwise the press goes through,
 * the slot as it was.
 */
export const FIRST_RUN_WAIT_MS = 2_000;
/** Approve re-checks only when the result on show is older than this. */
export const RECHECK_AFTER_MS = 10_000;

export type PreviewFetch = (url: string, init: RequestInit) => Promise<Response>;

/**
 * The source for `chainId` from the build's providers: the two of `env.evmPreview` for that chain, over `fetchImpl`
 * (no credentials, no referrer, no cache: core's `fetchTransport`). Null when the chain has none, or the build's URLs
 * aren't ones the engine accepts (the build refuses those, packages/web scripts/gen-envs.ts).
 */
export function windowPreviewSource(env: Pick<HanaEnv, 'evmPreview'>, chainId: number, fetchImpl: PreviewFetch): PreviewSource | null {
  const c = env.evmPreview && Object.hasOwn(env.evmPreview, String(chainId)) ? env.evmPreview[String(chainId)] : undefined;
  if (!c) return null;
  try {
    const f = ((input: RequestInfo | URL, init?: RequestInit) => fetchImpl(String(input), init ?? {})) as typeof fetch;
    return previewSource({ chainId, endpoints: [fetchTransport(c.rpc, f), fetchTransport(c.rpcFallback, f)] });
  } catch {
    return null;
  }
}

/** The chains the build's switch names. */
export const previewChains = (env: Pick<HanaEnv, 'evmPreview'>): number[] => Object.keys(env.evmPreview ?? {}).map(Number);

/**
 * The staff mainnet demo's preview source for `chainId` from the build's `env.evmMainnetPreview`, over `fetchImpl`, as
 * windowPreviewSource. Null unless the build is a testnet dev build (the only one the demo runs in), its block names the
 * chain, and the chain is in the engine's mainnet-demo table and is no test network (a test network asked through the
 * mainnet table gives nothing). The caller asks for it only for a request it has found to be the demo's
 * (mainnetDemoPreviewWanted); nothing here is fetched until the source runs.
 */
export function windowMainnetPreviewSource(env: Pick<HanaEnv, 'evmMainnetPreview' | 'devEnv' | 'network'>, chainId: number, fetchImpl: PreviewFetch): PreviewSource | null {
  if (env.devEnv !== true || env.network !== 'testnet') return null;
  if (!isPreviewMainnetDemoChain(chainId) || isPreviewChain(chainId)) return null;
  const c = env.evmMainnetPreview && Object.hasOwn(env.evmMainnetPreview, String(chainId)) ? env.evmMainnetPreview[String(chainId)] : undefined;
  if (!c) return null;
  try {
    const f = ((input: RequestInfo | URL, init?: RequestInit) => fetchImpl(String(input), init ?? {})) as typeof fetch;
    return previewSource({ chainId, endpoints: [fetchTransport(c.rpc, f), fetchTransport(c.rpcFallback, f)], mainnetDemo: true });
  } catch {
    return null;
  }
}

/** The mainnet-demo chains the build's `evmMainnetPreview` names that the engine's mainnet-demo table has. */
export const mainnetPreviewChains = (env: Pick<HanaEnv, 'evmMainnetPreview'>): number[] =>
  Object.keys(env.evmMainnetPreview ?? {})
    .map(Number)
    .filter((id) => isPreviewMainnetDemoChain(id) && !isPreviewChain(id));

/**
 * Whether the window previews this request on a mainnet (the staff mainnet demo's preview): all of
 *   (a) the build has `evmMainnetPreview` and is a testnet dev build;
 *   (b) the request is an EVM transaction on a chain the block names and the engine's mainnet-demo table has;
 *   (c) the request is the demo's: the vault opened it under the mainnet demo (`mainnetDemo` with `testApp`, the
 *       message its window opens with), its chain is one of the demo's networks, and the window's own
 *       assessment of the bytes (`assessMainnetDemo`) is ok;
 *   (d) on Sonic (146), the request's target is one the demo has pinned (`pinnedTarget`: core sonicPreviewTarget, the
 *       intents contract or a listed token; never a send with no data, which runs any code at its address). Sonic's test run is always 12 s after its base block while
 *       its real blocks come far faster, so a contract that records the time could tell a run from the real send: the
 *       window builds no Sonic source for any other target.
 * Otherwise nothing of the mainnet preview runs and nothing is fetched for it. It decides only whether the preview
 * runs: never Approve, never the demo's decision.
 */
export function mainnetDemoPreviewWanted(
  env: Pick<HanaEnv, 'evmMainnetPreview' | 'devEnv' | 'network'>,
  req: { readonly chainId: number | null; readonly testApp: boolean; readonly mainnetDemo: boolean; readonly demoNetwork: boolean; readonly assessedOk: () => boolean; readonly pinnedTarget?: () => boolean },
): boolean {
  if (env.devEnv !== true || env.network !== 'testnet' || env.evmMainnetPreview === undefined) return false;
  if (req.chainId === null || !mainnetPreviewChains(env).includes(req.chainId)) return false;
  if (req.testApp !== true || req.mainnetDemo !== true || req.demoNetwork !== true) return false;
  try {
    if (req.chainId === MAINNET_DEMO_SONIC_CHAIN_ID && req.pinnedTarget?.() !== true) return false;
    return req.assessedOk() === true;
  } catch {
    return false;
  }
}

/**
 * `source.run` within `ms`: the signal aborts at the limit, and a source that ignores it can't hold the answer. At the
 * limit the source is given one turn of the event loop to say what was out (the engine's own answer to the abort: since
 * D1100 both providers still out on the test run is the transaction's doing, the amber line); a source that doesn't
 * answer by then gives the plain timeout. Never rejects.
 */
export async function runWithin(source: PreviewSource, req: Parameters<PreviewSource['run']>[0], ms: number, outer?: AbortSignal): Promise<PreviewRun> {
  const ctrl = new AbortController();
  const onOuter = () => ctrl.abort();
  outer?.addEventListener('abort', onOuter, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let grace: ReturnType<typeof setTimeout> | undefined;
  const run = source.run(req, ctrl.signal).catch((): PreviewRun => ({ kind: 'unavailable', why: 'network' }));
  const late = new Promise<PreviewRun>((resolve) => {
    timer = setTimeout(() => {
      ctrl.abort();
      grace = setTimeout(() => resolve({ kind: 'unavailable', why: 'timeout' }), 0);
      void run.then(resolve);
    }, ms);
  });
  try {
    return await Promise.race([run, late]);
  } finally {
    clearTimeout(timer);
    clearTimeout(grace);
    outer?.removeEventListener('abort', onOuter);
  }
}

/** A run whose result can be compared at Approve: it said what the transaction would do (or that it would fail). */
const comparable = (run: PreviewRun): boolean => run.kind === 'ok' || run.kind === 'partial' || run.kind === 'reverted';

/** What a row is about: the coin, a token by its contract, or (phase 4) a collectible by its collection AND its item. */
const assetKey = (m: PreviewView['rows'][number]): string =>
  m.token.kind === 'native' ? 'native' : m.token.kind === 'collectible' ? `collectible:${m.token.id.toLowerCase()}:${m.token.item}` : m.token.id.toLowerCase();
/** What a permission is about: how, on what (a single item by its number too, phase 4), for whom. */
const permissionKey = (p: PreviewView['permissions'][number]): string => `${p.via}:${p.token.id.toLowerCase()}${p.token.kind === 'collectible' ? `:${p.token.item}` : ''}:${p.spender.toLowerCase()}`;

/**
 * Approve's re-check verdict (decision 5 of D976), comparing the fresh run with the result on show:
 *   - 'cannot': the re-check gave nothing for a reason of its own (a provider's fault, its 3 s limit included): the
 *     press goes through, the result on show stays (there is no fresh one);
 *   - 'worse' also when the transaction itself now stops the run (`cause: 'transaction'`) and the result on show didn't
 *     already say so (the security review of PR 455: a contract honest at the first run could otherwise switch the
 *     re-check off by blocking it, and the old result would let the press through);
 *   - 'worse': the transaction now behaves differently in a way that can cost the user: it now fails; it now involves
 *     more items than can be listed, or the two providers now disagree (unless the result on show already said so:
 *     one bad provider can then cost an extra press, never an unsafe answer); a red or amber line it didn't have; a
 *     token leaving that wasn't, or more of one; a token arriving that no longer does, or less of one (review M1 of PR
 *     265: a "You get" card must not be approved after what it promised went away); a permission given that wasn't, or
 *     a larger one (D976 phase 3; no limit is the largest), or a Permit2 one lasting longer at the same or a larger
 *     amount (review L2 of PR 270); since phase 4 a collectible is its collection and its item number together, so a
 *     different item of the same collection leaving, or a single item's approval to someone else, is new (worse);
 *   - 'same': not worse (the same, fewer or smaller outflows, more or larger inflows): the press goes through, with the
 *     fresh result on show.
 */
export function recheckVerdict(shown: { run: PreviewRun; view: PreviewView }, next: { run: PreviewRun; view: PreviewView }): 'worse' | 'same' | 'cannot' {
  if (next.run.kind === 'unavailable') return next.run.cause === 'transaction' && !shown.view.lines.some((l) => l.code === 'not_tried') ? 'worse' : 'cannot';
  if (next.run.kind === 'too_many' || next.run.kind === 'disagree') return next.run.kind === shown.run.kind ? 'same' : 'worse';
  if (next.run.kind === 'reverted') return shown.run.kind === 'reverted' ? 'same' : 'worse';
  const codes = new Set(shown.view.lines.map((l) => l.code));
  if (next.view.lines.some((l) => l.level !== 'muted' && !codes.has(l.code))) return 'worse';
  const amounts = (view: PreviewView, dir: 'out' | 'in') => new Map(view.rows.filter((m) => m.direction === dir).map((m) => [assetKey(m), m.units]));
  const outBefore = amounts(shown.view, 'out');
  for (const [k, units] of amounts(next.view, 'out')) {
    const was = outBefore.get(k);
    if (was === undefined || units > was) return 'worse';
  }
  const inNow = amounts(next.view, 'in');
  for (const [k, was] of amounts(shown.view, 'in')) {
    const now = inNow.get(k);
    if (now === undefined || now < was) return 'worse';
  }
  const allowedBefore = new Map(shown.view.permissions.map((p) => [permissionKey(p), p]));
  for (const p of next.view.permissions) {
    const was = allowedBefore.get(permissionKey(p));
    if (was === undefined) return 'worse';
    // Units null: no limit, the most there is.
    const larger = was.units !== null && (p.units === null || p.units > was.units);
    const sameOrLarger = p.units === null || (was.units !== null && p.units >= was.units);
    // Permit2's expiry (not shown): later at the same or a larger amount is more time to take it.
    const later = p.expiration !== null && (was.expiration === null || p.expiration > was.expiration);
    if (larger || (later && sameOrLarger)) return 'worse';
  }
  return 'same';
}

export interface WindowPreviewDeps {
  readonly d: Dom;
  readonly decoded: DecodedApproval;
  /** The user's address (the account that signs). */
  readonly from: string;
  /** The app's name as the window shows it (`''`: not shown). */
  readonly appName: string;
  /** The build's `logos`: the rows' coins by their logo, and the copies by their own name. Absent: letters and symbols. */
  readonly logos?: true;
  /** The chains the build's switch names (`previewChains(env)`; with `mainnetDemo`, `mainnetPreviewChains(env)`). */
  readonly chains: readonly number[];
  /**
   * The staff mainnet demo's preview: `chains` are mainnet-demo chains, and the engine's view looks the request's chain
   * up in that table only (never a test network). Only for a request mainnetDemoPreviewWanted accepted.
   */
  readonly mainnetDemo?: true;
  /** The source for the request's chain, or null (then the quiet line). */
  readonly source: (chainId: number) => PreviewSource | null;
  readonly now: () => number;
  /**
   * The slot gained something to read (rows, or a warning), or its summary row's button moved the page (review L1 of
   * PR 270's note round): the page restarts the Approve guard.
   */
  readonly onAdded: () => void;
}

/** One request's preview. `place` is given to the renderer; `start` runs once the window is on screen. */
export interface WindowPreview {
  /** The slot for this request's summary, or null when the preview doesn't apply (then nothing runs at all). */
  place(summary: ApprovalSummary): { slot: HTMLElement; fold: HTMLElement } | null;
  /** Starts the run (once; nothing when `place` gave no slot). */
  start(): void;
  /**
   * Approve was pressed (decision 5): null when the press may go through now; otherwise a promise of whether it may
   * ('go') or the window must ask again ('ask': the new result is on show with its amber line). While it is out,
   * `busy` is true.
   */
  beforeApprove(): Promise<'go' | 'ask'> | null;
  readonly busy: boolean;
  /**
   * D1049 (simpler approvals, piece 3): whether the result on show has a red line (`more_leaving`, `more_allowed`). The
   * page reads it when the slot gained something (`onAdded`) and, with the build's switch on, turns its buttons to the
   * red form for good. Display only: the engine and what is signed are untouched.
   */
  danger(): boolean;
  /** The window moved on (a new request, an answer, closed): abandons any run. */
  stop(): void;
  /**
   * Solana phase 3b (D1113): whether Approve must stay off now (a token send's check: running, or a result that keeps
   * it off). The page reads it whenever the guard changes and on every press; `onAdded` tells it the hold may have
   * changed. Absent (every other preview): never held.
   */
  holds?(): boolean;
}

export function windowPreview(deps: WindowPreviewDeps): WindowPreview {
  let slot: PreviewSlot | null = null;
  let summary: ApprovalSummary | null = null;
  let started = false;
  let stopped = false;
  let busy = false;
  /** Whether this window is a double-check ('check'), set by `place`. */
  let check = false;
  /** The first run, until its result is on show (D1100's wait at Approve). */
  let first: Promise<void> | null = null;
  const ctrl = new AbortController();
  /** The result on show (a run that can be compared at Approve), and when it landed. */
  let shown: { run: PreviewRun; view: PreviewView; at: number } | null = null;
  /** The view the slot shows now, whatever its run (D1049: whether it has a red line). */
  let onShow: PreviewView | null = null;
  const decoded = deps.decoded;
  const evm = decoded.kind === 'evm_tx' ? decoded : null;
  /** Which of the engine's tables the request's chain is looked up in (core view.ts PreviewViewOptions). */
  const table = deps.mainnetDemo === true ? { mainnetDemo: true } : {};

  const showView = (s: PreviewSlot, given: PreviewView, changed = false) => {
    // A Sodax call in the demo shows one warning at most: "couldn't try this out first" stays out beside its own.
    const view = demo && check && summary?.takes !== undefined && summary.warnings.length > 0 && given.lines.length === 1 && given.lines[0]?.code === 'not_tried' ? silentView() : given;
    onShow = view;
    if (changed) s.show(view, true);
    else s.show(view);
  };
  const request = () => ({ chainId: (evm as NonNullable<typeof evm>).chainId, from: deps.from, tx: (evm as NonNullable<typeof evm>).tx });
  /**
   * The staff mainnet demo (the Tech Lead's answer: amber, never held): a run that couldn't be done (a provider down,
   * refusing or late, one provider only) shows the amber "couldn't try this out first" line rather than the quiet one or
   * nothing, on an estimate and a double-check alike; it never holds Approve (demoNeverHolds). The test networks keep
   * the quiet line.
   */
  const demo = deps.mainnetDemo === true;
  const viewOf = (run: PreviewRun): PreviewView => (demo && run.kind === 'unavailable' ? notTriedView() : previewView(summary as ApprovalSummary, decoded, run, undefined, table));
  /** In the demo, a press is never held because a run couldn't be done: only a run that found something holds it. */
  const demoNeverHolds = (run: PreviewRun | null): boolean => demo && (run === null || run.kind === 'unavailable');
  /** The landed first run, for the press that waited on it (demoNeverHolds). */
  let firstRun: PreviewRun | null = null;

  /** A run's result. `viewFailed`: the run landed with a result but its view couldn't be built (a fault of ours). */
  type Landed = { run: PreviewRun; view: PreviewView; viewFailed?: true };
  async function runOnce(ms: number): Promise<Landed> {
    const source = evm ? deps.source(evm.chainId) : null;
    const run: PreviewRun = source ? await runWithin(source, request(), ms, ctrl.signal) : { kind: 'unavailable', why: 'unsupported' };
    try {
      return { run, view: viewOf(run) };
    } catch (e) {
      // A result we couldn't show is never "no result": it may have found something worse. The amber line, and the
      // press asks once (every caller), in the demo too.
      if (run.kind === 'unavailable') throw e;
      return { run, view: notTriedView(), viewFailed: true };
    }
  }
  /**
   * runOnce, null when it threw before any result (a fault of ours: a source that throws, or no view for a run that
   * couldn't be done). Every caller fails closed on null: the amber "couldn't try" line, the press held once (never in
   * the staff mainnet demo), and `busy` cleared, so a rejected run can never leave a press waiting for ever nor let one
   * through silently.
   */
  const runSafely = (ms: number): Promise<Landed | null> => runOnce(ms).catch(() => null);
  /** A first run whose view couldn't be built: the next press asks once. */
  let askOnce = false;

  return {
    get busy() {
      return busy;
    },
    place(s) {
      if (slot || !evm) return null;
      try {
        const kind = previewKind(s, decoded, deps.chains, table);
        if (kind === null) return null;
        summary = s;
        check = kind === 'check';
        slot = previewSlot(deps.d, { appName: deps.appName, nativeSymbol: evmChainInfo(evm.chainId)?.nativeSymbol ?? 'ETH', ...(deps.logos ? { tokenNetwork: { kind: 'evm' as const, chainId: evm.chainId } } : {}), onJump: () => deps.onAdded(), ...(kind === 'check' ? { quiet: true } : {}) });
        return { slot: slot.el, fold: slot.fold };
      } catch {
        slot = null;
        return null;
      }
    },
    start() {
      if (started || !slot || stopped) return;
      started = true;
      const s = slot;
      first = runSafely(PREVIEW_TIMEOUT_MS).then((r) => {
        first = null;
        if (stopped) return;
        if (r === null) {
          // Failed closed (runSafely): the amber line, nothing comparable on show.
          showView(s, notTriedView());
          deps.onAdded();
          return;
        }
        const { run, view } = r;
        firstRun = run;
        if (r.viewFailed) {
          askOnce = true;
          showView(s, view);
          deps.onAdded();
          return;
        }
        showView(s, view);
        if (comparable(run)) shown = { run, view, at: deps.now() };
        if (!isUnavailableView(view) && view.lines.length + view.rows.length + view.permissions.length > 0) deps.onAdded();
      });
    },
    beforeApprove() {
      if (busy) return Promise.resolve('ask');
      // D1100: a double-check still out: wait for it, at most FIRST_RUN_WAIT_MS ("Checking what this would do…" on
      // show meanwhile). Something to read by then holds the press; nothing (or no result yet) lets it through.
      if (!stopped && slot && check && first) {
        const s = slot;
        const running = first;
        busy = true;
        s.loading();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const waited = new Promise<'late'>((resolve) => {
          timer = setTimeout(() => resolve('late'), FIRST_RUN_WAIT_MS);
        });
        return Promise.race([running.then(() => 'landed' as const), waited]).then((how): 'go' | 'ask' => {
          clearTimeout(timer);
          busy = false;
          if (stopped) return 'go';
          if (how === 'late') {
            // No result yet: the slot as it was (hidden), and the press goes through.
            showView(s, previewView(summary as ApprovalSummary, decoded, 'loading', undefined, table));
            return 'go';
          }
          const v = onShow;
          // A first run whose view couldn't be built: asked once, here.
          if (askOnce) {
            askOnce = false;
            return 'ask';
          }
          // The first run failed closed (null) or couldn't be done: in the demo the amber line is on show, the press goes.
          if (demo && (firstRun === null || demoNeverHolds(firstRun))) return 'go';
          return v !== null && v.lines.length + v.rows.length + v.permissions.length > 0 ? 'ask' : 'go';
        }).catch((): 'go' | 'ask' => {
          // Fails closed: never a press stuck behind `busy`, never one let through by a fault of ours. In the demo the
          // answer comes from the first run when it landed (a fault in showing it never turns it: something to read
          // still asks once more); a fault before any result is a check that couldn't be done: the amber line, and
          // the press goes (demoNeverHolds).
          clearTimeout(timer);
          busy = false;
          if (demo && !stopped) {
            const landed = firstRun;
            if (landed !== null && !demoNeverHolds(landed)) {
              try {
                const v = viewOf(landed);
                return v.lines.length + v.rows.length + v.permissions.length > 0 ? 'ask' : 'go';
              } catch {
                return 'ask';
              }
            }
            try {
              showView(s, notTriedView());
            } catch {
              // The slot is the page's; the press still goes.
            }
            return 'go';
          }
          return 'ask';
        });
      }
      if (askOnce && !stopped) {
        askOnce = false;
        return Promise.resolve('ask');
      }
      if (stopped || !slot || !shown) return null;
      if (deps.now() - shown.at <= RECHECK_AFTER_MS) return null;
      const s = slot;
      const was = shown;
      busy = true;
      s.rechecking();
      // The press's answer, decided from the run before any side effect (showing, onAdded), so that a fault in one of
      // those can never turn it: the demo's `.catch` below returns it as decided, and only a fault before any result
      // (nothing decided) lets the press through there.
      let decided: 'go' | 'ask' | null = null;
      // This re-check's answer is on show (its result, or the amber line): set right after showing it.
      let onShowNow = false;
      return runSafely(RECHECK_TIMEOUT_MS).then((r): 'go' | 'ask' => {
        busy = false;
        if (stopped) return 'go';
        if (r === null) {
          decided = demoNeverHolds(null) ? 'go' : 'ask';
          // Failed closed (runSafely): the amber line, this press held; the next one within 10 s goes through.
          // Nothing changed that we know of, so no "This changed…" lead.
          shown = { ...was, at: deps.now() };
          showView(s, notTriedView());
          onShowNow = true;
          deps.onAdded();
          return decided;
        }
        const { run, view } = r;
        // Decided before anything else can throw (recheckVerdict included): only a run that couldn't be done goes.
        decided = demoNeverHolds(run) ? 'go' : 'ask';
        if (r.viewFailed) {
          // A fresh result we couldn't show: the amber line, the press asked once; the next within 10 s goes through.
          shown = { ...was, at: deps.now() };
          showView(s, view);
          onShowNow = true;
          deps.onAdded();
          return decided;
        }
        const verdict = recheckVerdict(was, { run, view });
        const slowOnly = run.kind === 'unavailable' && run.why === 'timeout';
        decided = verdict === 'cannot' || verdict === 'same' || demoNeverHolds(run) ? 'go' : 'ask';
        if (verdict === 'cannot') {
          // No fresh result: the one on show stays, and the press goes through.
          showView(s, was.view);
          onShowNow = true;
          return 'go';
        }
        // A fresh result is on show from now on, never the older one it replaced; only a worse one holds the press.
        // Blocked by the transaction now (worse, never the same): the amber "couldn't try" line, on any window, so a
        // later press re-checking gets the same answer and goes through.
        const fresh = run.kind === 'unavailable' ? notTriedView() : view;
        shown = { run, view: fresh, at: deps.now() };
        if (verdict === 'same') {
          showView(s, fresh);
          onShowNow = true;
          return 'go';
        }
        // D1100 point 3: blocked only by slowness (both providers still out at the re-check's limit) holds the press
        // with the amber line but without "This changed since you opened it": nothing is known to have changed
        // (`slowOnly`, above). The demo: a re-check that couldn't be done shows the amber line and lets the press through.
        if (demoNeverHolds(run)) {
          showView(s, fresh);
          onShowNow = true;
          deps.onAdded();
          return 'go';
        }
        showView(s, fresh, !slowOnly);
        onShowNow = true;
        deps.onAdded();
        return 'ask';
      }).catch((): 'go' | 'ask' => {
        busy = false;
        // Asked once, not on every press, but only once the user was shown something for it: a press this catch holds
        // whose answer isn't on show yet gets the amber line, and only then does the next press within 10 s go through.
        // Nothing fresh unseen is ever kept: compared again against what was on show. If the amber line can't be shown
        // either, nothing is bumped and the next press re-checks (still failing closed). An answer already on show (a
        // fault after showing it) stays as it is. A window that moved on keeps its answer below.
        const holds = !(demo && !stopped && decided !== 'ask');
        if (holds && !stopped && !onShowNow) {
          shown = was;
          try {
            showView(s, notTriedView());
            shown = { ...was, at: deps.now() };
          } catch {
            // Not shown (or no clock): the next press re-checks.
          }
        }
        // In the demo a fault of ours never holds the press by itself: the answer decided from the run stands (a worse
        // result still asks once more), and with nothing decided yet the amber line is shown and the press goes.
        if (demo && !stopped) {
          if (decided !== null) return decided;
          try {
            showView(s, notTriedView());
          } catch {
            // The slot is the page's; the press still goes.
          }
          return 'go';
        }
        return 'ask';
      });
    },
    danger() {
      return onShow?.lines.some((l) => l.level === 'danger') ?? false;
    },
    stop() {
      stopped = true;
      ctrl.abort();
    },
  };
}
