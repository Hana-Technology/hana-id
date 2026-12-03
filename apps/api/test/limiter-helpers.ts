// The rate limiter's long simulated-time tests (D953): platform-limits, console-kill-limits and surface-buckets.
//
// A test of hundreds to tens of thousands of calls runs them inside the object, straight to the instance: the same
// methods on the same storage, in the same order and at the same simulated times as through the stub, without a Worker
// round trip per call. The round trips were these tests' whole cost (0.25–0.4 ms each on a quiet machine, about
// 0.007 ms a call inside), and under the API suite's own load they grew 30-fold and more ("six orgs …": 1.7 s alone,
// 48 s in a full run of the suite, past its 120 s once). The tests of a few calls, and the real handlers', still go
// through the stub.
import { runInDurableObject } from 'cloudflare:test';
import { CONSOLE_LIMITS } from '../src/changes/guard.ts';
import { PLATFORM_LIMITS } from '../src/platform/request.ts';
import type { RateLimiter } from '../src/rate-limiter.ts';

/** Runs `body` inside the limiter object behind `stub`, with the instance and its state. */
export const inside = <R>(stub: DurableObjectStub<RateLimiter>, body: (o: RateLimiter, st: DurableObjectState) => R): Promise<R> =>
  runInDurableObject(stub, (o: RateLimiter, st) => body(o, st));

/** A platform call made inside the object (`inside`), ordinary or a kill switch, at the platform's limits. */
export const platformIn = {
  ordinary: (o: RateLimiter, org: string, cost: number, at: number) => o.platformAdmit({ org, cost, limits: PLATFORM_LIMITS }, at),
  kill: (o: RateLimiter, org: string, cost: number, at: number) => o.platformAdmit({ org, cost, killSwitch: true, limits: PLATFORM_LIMITS }, at),
};

/** A console call made inside the object (`inside`), ordinary or a kill switch, at the console's limits. */
export const consoleIn = {
  ordinary: (o: RateLimiter, org: string, cost: number, at: number) => o.consoleAdmit({ org, cost, limits: CONSOLE_LIMITS }, at),
  kill: (o: RateLimiter, org: string, cost: number, at: number) => o.consoleAdmit({ org, cost, killSwitch: true, limits: CONSOLE_LIMITS }, at),
};
