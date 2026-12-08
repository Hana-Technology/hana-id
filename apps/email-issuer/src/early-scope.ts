// D983: google-match's gate starts the app's `get_scope` beside the app lookup, for the scope id remembered for the
// key. This module holds that memory and the early read's bookkeeping; handlers.ts `emailApp` decides with them.

/**
 * Publishable key → the scope id its app had the last time google-match's gate passed for it in this isolate. Never
 * decides anything (the app lookup is not cached, and decides every answer as before): it only lets the scope's
 * `get_scope` start beside the lookup, and an early answer for another scope than the lookup's is dropped. No code
 * changes an app's `scope_id` (apps/api: no UPDATE writes it; a key belongs to one app), so a mismatch means a
 * hand-edited row; it costs one read, then the entry follows the lookup. Bounded: the oldest entry goes first.
 */
const MAX_ENTRIES = 1000;
const remembered = new Map<string, string>();

/** The scope id remembered for `pk`, or undefined. */
export const rememberedScope = (pk: string): string | undefined => remembered.get(pk);

/** After a gate that passed for `pk`: its app's scope id. */
export function rememberScope(pk: string, scopeId: string): void {
  remembered.delete(pk);
  if (remembered.size >= MAX_ENTRIES) {
    const oldest = remembered.keys().next();
    if (!oldest.done) remembered.delete(oldest.value);
  }
  remembered.set(pk, scopeId);
}

/** After a gate that refused or failed for `pk`. */
export const forgetScope = (pk: string): void => void remembered.delete(pk);

type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };

/**
 * A read started early. `failedYet()` tells, at the moment the sequential code would have started the read (the
 * lookup's answer), whether this one had already failed by then. Never rejects.
 */
export interface EarlyRead<T> {
  readonly done: Promise<Settled<T>>;
  failedYet(): boolean;
}

/** Starts `read` on the next microtask (a synchronous throw becomes a failure, never an exception here). */
export function startEarly<T>(read: () => Promise<T>): EarlyRead<T> {
  let failed = false;
  const done = Promise.resolve()
    .then(read)
    .then(
      (value): Settled<T> => ({ ok: true, value }),
      (error: unknown): Settled<T> => {
        failed = true;
        return { ok: false, error };
      },
    );
  return { done, failedYet: () => failed };
}

/**
 * The early read's answer, never slower to fail than the sequential read: its value; or, if it had already failed by
 * the lookup's answer (`failedBefore`), the read made now (`again`), as the sequential code made it; or else its
 * failure, which then comes no later than the sequential read's would have (it started earlier).
 */
export async function useEarly<T>(read: EarlyRead<T>, failedBefore: boolean, again: () => Promise<T>): Promise<T> {
  const r = await read.done;
  if (r.ok) return r.value;
  if (failedBefore) return again();
  throw r.error;
}
