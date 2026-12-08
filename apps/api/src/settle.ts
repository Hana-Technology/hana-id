// A promise that never rejects (handlers.ts re-exports it): checks and reads started early, then judged in order.

export type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };

/** Never rejects, so a check started early and then not needed can't become an unhandled rejection. */
export const settle = <T>(p: Promise<T>): Promise<Settled<T>> =>
  p.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );

/**
 * D983: a read started before the sequential code would have started it. `failedYet()` tells, at the moment the
 * sequential code would have started the read, whether this one had already failed by then.
 */
export interface EarlyRead<T> {
  readonly done: Promise<Settled<T>>;
  failedYet(): boolean;
}

export function earlyRead<T>(p: Promise<T>): EarlyRead<T> {
  let failed = false;
  const done = settle(p).then((r) => {
    if (!r.ok) failed = true;
    return r;
  });
  return { done, failedYet: () => failed };
}

/**
 * The early read's answer, never slower to fail than the sequential read: its value; or, if it had already failed when
 * the sequential code would have started the read (`failedBefore`), that read made now (`again`); or else its failure,
 * which then comes no later than the sequential read's would have.
 */
export async function useEarly<T>(read: EarlyRead<T>, failedBefore: boolean, again: () => Promise<T>): Promise<T> {
  const r = await read.done;
  if (r.ok) return r.value;
  if (failedBefore) return again();
  throw r.error;
}
