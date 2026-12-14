// The stack's clock (src/clock-offset.ts): this process's `Date` reads real time plus the run's offset plus, while a
// request carrying CLOCK_HEADER is being answered, that test's offset. The request's offset follows everything done for
// it (AsyncLocalStorage: its awaits, timers and waitUntil work), and the stack's own calls to its other loopback servers
// (the mocked NEAR RPC) carry the header on, so a pinned test's Workers, mocks and chain agree on its time while every
// other test, in parallel, keeps the run's. Timers keep real time; only what the code reads as "now" moves.
//
// Installed first by main.ts, before any product module runs (the admin lanes run in worker threads with a clock of
// their own: lane-clock.ts).
import { AsyncLocalStorage } from 'node:async_hooks';
import { CLOCK_HEADER, parseClockOffset, runClockOffsetMs } from '../clock-offset.ts';

const RealDate = Date;
const pinned = new AsyncLocalStorage<number>();
let installed = false;
let runOffset = 0;

/** The test offset of the request being answered, or undefined outside a pinned test's request. */
export const pinnedClockOffset = (): number | undefined => pinned.getStore();

/** This process's "now": real time, plus the run's offset, plus the answered request's own. */
export const stackNow = (): number => RealDate.now() + runOffset + (pinned.getStore() ?? 0);

/** Replaces this process's `Date` with one whose "now" is stackNow (`Date.now()`, `new Date()`, `Date()`); idempotent. */
export function installStackClock(env: Record<string, string | undefined> = process.env): void {
  if (installed) return;
  installed = true;
  runOffset = runClockOffsetMs(env);
  class StackDate extends RealDate {
    constructor(...args: unknown[]) {
      if (args.length === 0) super(stackNow());
      else super(...(args as [string | number | Date]));
    }

    static override now(): number {
      return stackNow();
    }
  }
  globalThis.Date = new Proxy(StackDate, { apply: () => new RealDate(stackNow()).toString() }) as DateConstructor;
}

/**
 * Runs `fn` for `request` on its test's clock when it carries CLOCK_HEADER, with the header removed (no handler sees
 * it); a malformed value is ignored, as if absent. Without the header, `fn` runs on the run's clock.
 */
export function withRequestClock<T>(request: Request, fn: (request: Request) => T): T {
  const raw = request.headers.get(CLOCK_HEADER);
  if (raw === null) return fn(request);
  const headers = new Headers(request.headers);
  headers.delete(CLOCK_HEADER);
  const stripped = new Request(request, { headers });
  const offset = parseClockOffset(raw);
  return offset === null ? fn(stripped) : pinned.run(offset, () => fn(stripped));
}

const isLoopback = (url: string): boolean => {
  try {
    const { hostname } = new URL(url);
    return hostname === '127.0.0.1' || hostname === 'localhost' || hostname.endsWith('.localhost') || hostname === '[::1]';
  } catch {
    return false;
  }
};

/** Wraps `globalThis.fetch` so a pinned request's calls to the stack's own servers carry its offset on. */
export function installClockPropagation(): void {
  const inner = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const offset = pinned.getStore();
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (offset === undefined || !isLoopback(url)) return inner(input, init);
    const request = new Request(input, init);
    const headers = new Headers(request.headers);
    headers.set(CLOCK_HEADER, String(offset));
    return inner(new Request(request, { headers }));
  }) as typeof fetch;
}
