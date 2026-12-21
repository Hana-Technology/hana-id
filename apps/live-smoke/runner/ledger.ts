// The request ledger: every request of a browser context (its pages and popups) by host, with counts, statuses and
// timings. It keeps the host only: never a path, a query string, a header or a body, so nothing it holds can carry a
// token or a key. It feeds the budget live (Budget.spend, Budget.refuse) and the report.
import type { SeenFailure, SeenResponse } from './verdicts.ts';

export interface HostTally {
  host: string;
  requests: number;
  /** Answered, by status. */
  statuses: Record<string, number>;
  /** No response, by Playwright's error text (`net::ERR_…`). */
  failures: Record<string, number>;
  limitErrors: number;
  totalMs: number;
  maxMs: number;
}

/** The slice of Playwright's Request the ledger reads. */
export interface LedgerRequest {
  url(): string;
  failure(): { errorText: string } | null;
  response(): Promise<{ status(): number; headerValue?(name: string): Promise<string | null>; text?(): Promise<string> } | null>;
}

/** The slice of Playwright's BrowserContext the ledger listens on. */
export interface LedgerContext {
  on(event: 'request' | 'requestfinished' | 'requestfailed', listener: (r: LedgerRequest) => void): unknown;
}

export interface LedgerSink {
  spend(host: string): void;
  refuse(host: string, reason: string): void;
}

/**
 * A JSON-RPC body naming a provider's limit (some answer 200 with an error on a limit). Not "limit exceeded" alone:
 * a simulation's own answer can say "gas limit exceeded", which is the call's result, not a refusal.
 */
export const LIMIT_ERROR_RE = /rate.?limit|quota|too many requests|request limit|credits? (?:exhausted|exceeded)/iu;

/** The host of a URL the ledger counts: http(s) only (data:, blob:, chrome-extension: are not requests to a host). */
export function hostOf(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.host : null;
  } catch {
    return null;
  }
}

/** Mark of the window a check looks at: the responses and failures since `mark()`. */
export interface LedgerMark {
  responses(): SeenResponse[];
  failures(): SeenFailure[];
}

export class RequestLedger {
  readonly #tallies = new Map<string, HostTally>();
  readonly #started = new WeakMap<object, { host: string; at: number }>();
  readonly #events: ({ host: string; status: number; limitError: boolean } | { host: string; failure: string })[] = [];
  readonly #now: () => number;
  readonly #sink: LedgerSink | null;
  /** Hosts whose JSON answers are read for a limit error (the providers): the text is tested and dropped. */
  readonly #inspect: ReadonlySet<string>;

  constructor(opts: { now?: () => number; sink?: LedgerSink; inspectHosts?: ReadonlySet<string> } = {}) {
    this.#now = opts.now ?? Date.now;
    this.#sink = opts.sink ?? null;
    this.#inspect = opts.inspectHosts ?? new Set();
  }

  #tally(host: string): HostTally {
    let t = this.#tallies.get(host);
    if (!t) {
      t = { host, requests: 0, statuses: {}, failures: {}, limitErrors: 0, totalMs: 0, maxMs: 0 };
      this.#tallies.set(host, t);
    }
    return t;
  }

  /** A request went out. Returns false for one that isn't counted (not http(s)). */
  started(req: object, url: string): boolean {
    const host = hostOf(url);
    if (!host) return false;
    this.#tally(host).requests += 1;
    this.#started.set(req, { host, at: this.#now() });
    this.#sink?.spend(host);
    return true;
  }

  #elapsed(req: object, at: number): { host: string; ms: number } | null {
    const s = this.#started.get(req);
    if (!s) return null;
    this.#started.delete(req);
    const ms = Math.max(0, at - s.at);
    const t = this.#tally(s.host);
    t.totalMs += ms;
    t.maxMs = Math.max(t.maxMs, ms);
    return { host: s.host, ms };
  }

  /** `at`: when it ended (the event's time; reading the answer afterwards takes a moment). */
  answered(req: object, status: number, limitError = false, at = this.#now()): void {
    const e = this.#elapsed(req, at);
    if (!e) return;
    const t = this.#tally(e.host);
    t.statuses[String(status)] = (t.statuses[String(status)] ?? 0) + 1;
    if (limitError) t.limitErrors += 1;
    this.#events.push({ host: e.host, status, limitError });
    if (this.#inspect.has(e.host) && (status === 429 || status === 403 || limitError)) this.#sink?.refuse(e.host, limitError ? 'a limit error' : `HTTP ${status}`);
  }

  failed(req: object, errorText: string, at = this.#now()): void {
    const e = this.#elapsed(req, at);
    if (!e) return;
    const t = this.#tally(e.host);
    // Only the error's kind: Playwright's text is `net::ERR_…`, never a URL; anything longer is cut.
    const kind = errorText.slice(0, 64);
    t.failures[kind] = (t.failures[kind] ?? 0) + 1;
    this.#events.push({ host: e.host, failure: kind });
  }

  count(host: string): number {
    return this.#tallies.get(host)?.requests ?? 0;
  }

  hosts(): HostTally[] {
    return [...this.#tallies.values()].sort((a, b) => a.host.localeCompare(b.host)).map((t) => ({ ...t, statuses: { ...t.statuses }, failures: { ...t.failures } }));
  }

  /** From now on: what a check saw. */
  mark(): LedgerMark {
    const from = this.#events.length;
    const since = () => this.#events.slice(from);
    return {
      responses: () => since().flatMap((e) => ('status' in e ? [{ host: e.host, status: e.status, limitError: e.limitError }] : [])),
      failures: () => since().flatMap((e) => ('failure' in e ? [{ host: e.host, timedOut: /TIMED_OUT|timeout/iu.test(e.failure), cors: /CORS|BLOCKED_BY_RESPONSE/u.test(e.failure) }] : [])),
    };
  }

  /** Listens on a browser context: every request of its pages, frames and popups. */
  attach(context: LedgerContext): void {
    context.on('request', (r) => {
      this.started(r, r.url());
    });
    context.on('requestfinished', (r) => {
      void this.#finished(r);
    });
    context.on('requestfailed', (r) => {
      void this.#failedAfter(r);
    });
  }

  /**
   * A failed request whose answer was not a 2xx is that answer: a page that cancels a refused answer's body (the
   * preview's transport on any non-2xx) makes Chromium report the request as failed (`net::ERR_ABORTED`) after its 429
   * or 403 arrived, and that refusal must count as one. A 2xx that then failed (reset mid-body, or the page's own time
   * limit after the headers) stays a failure: the provider was slow or broke off, it didn't answer.
   */
  async #failedAfter(r: LedgerRequest): Promise<void> {
    const at = this.#now();
    const res = await r.response().catch(() => null);
    const status = res?.status();
    if (status !== undefined && (status < 200 || status > 299)) this.answered(r, status, false, at);
    else this.failed(r, r.failure()?.errorText ?? 'failed', at);
  }

  async #finished(r: LedgerRequest): Promise<void> {
    const at = this.#now();
    const res = await r.response().catch(() => null);
    if (!res) {
      this.failed(r, 'no response', at);
      return;
    }
    const status = res.status();
    let limitError = false;
    const host = hostOf(r.url());
    if (host && this.#inspect.has(host) && status === 200 && res.text && res.headerValue) {
      const type = (await res.headerValue('content-type').catch(() => null)) ?? '';
      // Read only to look for a limit error; the text is dropped here and never stored.
      if (/json/iu.test(type)) limitError = LIMIT_ERROR_RE.test(await res.text().catch(() => ''));
    }
    this.answered(r, status, limitError, at);
  }
}
