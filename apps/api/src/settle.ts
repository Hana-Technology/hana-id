// A promise that never rejects (handlers.ts re-exports it): checks and reads started early, then judged in order.

export type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };

/** Never rejects, so a check started early and then not needed can't become an unhandled rejection. */
export const settle = <T>(p: Promise<T>): Promise<Settled<T>> =>
  p.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
