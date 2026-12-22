// Step times for the `request` line of google-match, google-record and verify (docs/api.md "Email issuer", "Logs"):
// whole milliseconds and three yes/no answers, nothing else about the request. Nothing here can throw into the request,
// hold it or change the order it works in: a step's own promise is handed back untouched. The Workers clock moves only
// on I/O, so work that is CPU only shows as 0 and is counted in the step or total that next waits for something.
import type { ChainSeen } from './chain.ts';
import type { Step, TimingFields } from './log.ts';

const clock = (): number | null => {
  try {
    return Date.now();
  } catch {
    return null;
  }
};
const since = (from: number | null): number | null => {
  const now = clock();
  return now === null || from === null ? null : Math.max(0, Math.round(now - from));
};

/** Whether this Worker instance has begun one of the timed requests before (its caches then may hold something). */
let begun = false;

export class StepTimes implements ChainSeen {
  private readonly started = clock();
  private readonly phases: Partial<Record<Step, number>> = {};
  private first: boolean | undefined;
  private held: boolean | undefined;
  private failedOver = false;

  /** The request passed the router's checks and its handler starts. */
  begin(): void {
    this.first = !begun;
    begun = true;
  }

  /** A `get_scope` answered from the instance's cache or not: "yes" only when every one of the request's was. */
  scopeRead(held: boolean): void {
    this.held = held && this.held !== false;
  }

  rpcFailover(): void {
    this.failedOver = true;
  }

  /** Adds a finished step's time (a step made more than once is summed). */
  add(step: Step, from: number | null): void {
    const ms = since(from);
    if (ms !== null) this.phases[step] = (this.phases[step] ?? 0) + ms;
  }

  /** What the `request` line carries: the total so far and the steps that have finished. */
  fields(): TimingFields {
    const total = since(this.started);
    return {
      ...(total === null ? {} : { latencyMs: total }),
      ...(Object.keys(this.phases).length > 0 ? { phases: { ...this.phases } } : {}),
      firstInInstance: this.first,
      scopeCached: this.held,
      rpcFailover: this.failedOver,
    };
  }
}

/**
 * Runs `start` and records its time as `step`, from this call to its settling (either way). Returns `start`'s own
 * promise, so the caller waits exactly as without it; a throw of `start` passes through. Without `times`, only `start`.
 */
export function timed<T>(times: StepTimes | undefined, step: Step, start: () => Promise<T>): Promise<T> {
  if (!times) return start();
  const from = clock();
  const stop = (): void => times.add(step, from);
  let p: Promise<T>;
  try {
    p = start();
  } catch (err) {
    stop();
    throw err;
  }
  void p.then(stop, stop);
  return p;
}
