// Every function the runner hands to the browser (addInitScript, evaluate, waitForFunction): Playwright sends its
// source text into the page, where nothing outside its own body exists. The runner is started with tsx, whose esbuild
// (keepNames) rewrites a function given a name inside another one (`const f = () => …`, `function f() {}`) to
// `__name(…, "f")`, a helper only the runner's own module has: in the page that throws "__name is not defined". So
// here: no named function inside a function, and nothing from outside but the browser's own globals and the argument.
// runner/test/in-page.test.ts compiles this file with tsx and fails on either, and on a function handed to the
// browser from any other file.

/** What the approval window's watcher keeps on the window. */
export interface PreviewWatch {
  /** Set last: false or missing means the watcher threw on its way, and `states` says nothing. */
  started: boolean;
  /** The preview slot's `data-state` values, in the order they appeared. */
  states: string[];
  /** Each connect-src `securitypolicyviolation`'s blocked URL. */
  blocked: string[];
}

type WatchedWindow = { __lsPreview?: PreviewWatch };
type ResultsWindow = { __smokeResults?: Record<string, string[]>; __smokeObservers?: Record<string, MutationObserver> };

/**
 * Init script: runs in every page of the context, acts only in the approval window (`authOrigin`). It records the
 * preview slot's `data-state` changes and the connect-src refusals. It reads the page; it changes nothing.
 */
export function watchPreview(authOrigin: string): void {
  if (location.origin !== authOrigin) return;
  const w = window as unknown as WatchedWindow;
  if (w.__lsPreview) return;
  const state: PreviewWatch = { started: false, states: [], blocked: [] };
  w.__lsPreview = state;
  addEventListener('securitypolicyviolation', (e) => {
    if (e.effectiveDirective === 'connect-src') state.blocked.push(e.blockedURI);
  });
  new MutationObserver(() => {
    const s = document.querySelector('.preview-slot')?.getAttribute('data-state');
    if (s && state.states.at(-1) !== s) state.states.push(s);
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-state'] });
  state.started = true;
}

/** The watcher's record so far; not started when it is missing or threw. */
export function readPreviewWatch(): PreviewWatch {
  const w = (window as unknown as WatchedWindow).__lsPreview;
  return { started: w?.started === true, states: [...(w?.states ?? [])], blocked: [...(w?.blocked ?? [])] };
}

/** The preview slot as it stands: its card, the card's rows, its red and amber lines and its text. */
export function readPreviewSlot() {
  const slot = document.querySelector('.preview-slot');
  const card = slot?.querySelector('section.preview-card') ?? null;
  return {
    card: card !== null,
    complete: card?.getAttribute('data-complete') === 'true',
    rows: [...(card?.querySelectorAll('.preview-row') ?? [])].map((r) => ({
      dir: r.classList.contains('in') ? ('in' as const) : ('out' as const),
      kind: [...(r.querySelector('.tok')?.classList ?? [])].find((c) => c !== 'tok') ?? '',
      label: r.getAttribute('aria-label') ?? '',
    })),
    alerts: [...(slot?.querySelectorAll('.jp-alert-danger, .jp-alert-warning') ?? [])].map((a) => ({
      level: a.classList.contains('jp-alert-danger') ? ('danger' as const) : ('warning' as const),
      code: [...a.classList].find((c) => c !== 'preview-line' && !c.startsWith('jp-')) ?? 'line',
    })),
    text: (slot?.textContent ?? '').replace(/\s+/gu, ' '),
  };
}

/** The test calls page has loaded the client: it left `loading`. */
export function pageLoaded(): boolean {
  const s = document.body?.getAttribute('data-state');
  return s === 'signed-out' || s === 'signed-in' || s === 'error';
}

/** The call's button has a result: it left `idle` and `running`. */
export function callHasResult(id: string): boolean {
  const r = document.querySelector(`button[data-call="${id}"]`)?.getAttribute('data-result');
  return r !== undefined && r !== null && r !== 'idle' && r !== 'running';
}

/** Records every result the call's button reaches from now on (each change of its data-result but idle or running). */
export function recordResults(id: string): void {
  const w = window as unknown as ResultsWindow;
  w.__smokeResults ??= {};
  w.__smokeObservers ??= {};
  w.__smokeObservers[id]?.disconnect();
  const seen: string[] = (w.__smokeResults[id] = []);
  const button = document.querySelector(`button[data-call="${id}"]`);
  if (!button) return;
  w.__smokeObservers[id] = new MutationObserver(() => {
    const r = button.getAttribute('data-result');
    if (r && r !== 'idle' && r !== 'running') seen.push(r);
  });
  w.__smokeObservers[id].observe(button, { attributes: true, attributeFilter: ['data-result'] });
}

/** The results `recordResults` has recorded for the call. */
export function recordedResults(id: string): string[] {
  return (window as unknown as ResultsWindow).__smokeResults?.[id] ?? [];
}
