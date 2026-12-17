// D1152 (amends D1088): a passkey sign-in's early lookup, sent while the vault's own passkey check runs, and held.
//
// The lookup (POST /v1/wallets/lookup) carries the exact proof text /v1/login gets. An ordinary passkey proof names the
// record's key, which the vault's check learns only from the chain (passkey.ts `findRecord`). So the lookup is sent
// once for each key the answer's ES256 signature verifies under (`passkeyCandidateProofs`: two, at most
// HELD_CANDIDATES_MAX), each signed by this sign-in's session key; the API verifies each proof as it always does (a
// candidate with no record is answered `{known: false}` there, before any budget). Nothing else moves: the early check, its reads, the
// release at `chain`, the confirm, the withdrawal and the record write all wait for the vault's check as before.
//
// The rules (the Tech Lead, 2026-12-17):
//   - Held, never seen. No answer leaves this object until `take` names the proof the vault's check passed, and then
//     only that proof's answer, to the early part (early-signin.ts `EarlyStartInput.held`), which treats it as its own
//     lookup. Every other candidate is aborted and its answer dropped.
//   - Dropped unseen on everything else: a failed check, a refused or removed passkey, a removal waiting, a sign-up, a
//     retry with another answer, an abort, a stopped page (`drop`, or `take` of a proof it doesn't hold). Nothing is
//     marked, observed, timed or told to the page for a dropped lookup, so a page can't tell it from no lookup.
//   - No vault write. No confirm, withdrawal, report or record write starts here. The server is another matter
//     (D1152 point 5, accepted by the Tech Lead): for the candidate whose record exists it counts the identity's
//     lookup budget (30 an hour), the app's lookup budget and the session key's count, and, for a wallet with rows,
//     inserts a `wallet_lookups` row (what the confirm, discard and unverified routes accept as proof of a lookup,
//     and what the withdrawal alarm counts). Now that happens before the vault's check, also for a sign-in the vault
//     then refuses or holds back (a waiting removal, a removed passkey, a refusal only the vault makes, a retried
//     answer, an abort). The candidate with no record is answered `{known: false}` before any of it.
//   - Proofs leave the browser, and the session key signs the lookup, before the vault has judged the answer: the
//     same API and the same domain-separated lookup message as before. A lookup signature can't stand in for
//     `/v1/login`'s own signature (the session key's counter-1 signature over the CKD payload).
//
// SECURITY: holds proofs (credentials while fresh) and their answers only in memory, never logs or marks them; the
// answers are not reachable from outside but through `take`. Address impact: none (nothing here is a derivation input).
import type { EarlyLookupAnswer } from './early-wire.ts';
import { EARLY_LOOKUP_TIMEOUT_MS } from './early-check.ts';
import type { HeldAnswer } from './early-signin.ts';
import { type Timers, realTimers } from './runtime.ts';

/** At most this many candidate proofs are sent (ES256's usual two; the rare four are not worth four lookups). */
export const HELD_CANDIDATES_MAX = 2;

interface Entry {
  readonly proof: string;
  readonly ctl: AbortController;
  readonly answer: Promise<EarlyLookupAnswer | null>;
}

export interface HeldLookupDeps {
  /** One signed lookup for `proof` (early-signin.ts `signedLookup`); never rejects. */
  send(proof: string, signal: AbortSignal): Promise<EarlyLookupAnswer | null>;
  /** The sign-in's signal: its end aborts every request. */
  signal: AbortSignal;
  timers?: Timers;
  /** The page's monotonic clock, for `startedAt`. */
  perfNow(): number;
  /** Handed each request as it starts (tests wait on them). */
  track?(work: Promise<unknown>): void;
}

export class HeldLookup {
  /** When the requests were sent, on the page's monotonic clock (the `earlyLead` timing counts from here). */
  readonly startedAt: number;
  private entries: Entry[];

  constructor(proofs: readonly string[], deps: HeldLookupDeps) {
    const timers = deps.timers ?? realTimers;
    this.startedAt = deps.perfNow();
    this.entries = [...new Set(proofs)].map((proof) => {
      const ctl = new AbortController();
      // A sign-in already ended sends nothing.
      if (deps.signal.aborted) {
        ctl.abort();
        return { proof, ctl, answer: Promise.resolve(null) };
      }
      const stop = () => ctl.abort();
      deps.signal.addEventListener('abort', stop, { once: true });
      const timer = timers.setTimeout(stop, EARLY_LOOKUP_TIMEOUT_MS);
      const answer = deps
        .send(proof, ctl.signal)
        .catch(() => null)
        .then((a) => {
          timers.clearTimeout(timer);
          deps.signal.removeEventListener('abort', stop);
          return ctl.signal.aborted ? null : a;
        });
      try {
        deps.track?.(answer);
      } catch {
        // Tests only.
      }
      return { proof, ctl, answer };
    });
  }

  /** How many requests were sent (tests). */
  get sent(): number {
    return this.entries.length;
  }

  /**
   * The vault's check passed for `proof`: that proof's answer, once; every other request is aborted and forgotten.
   * Null (and everything dropped) when `proof` is null or not one this object holds.
   */
  take(proof: string | null): HeldAnswer | null {
    const entries = this.entries;
    this.entries = [];
    let kept: Entry | null = null;
    for (const e of entries) {
      if (kept === null && proof !== null && e.proof === proof) kept = e;
      else e.ctl.abort();
    }
    if (kept === null) return null;
    const { ctl, answer } = kept;
    return { answer, abort: () => ctl.abort() };
  }

  /** Every request aborted and its answer forgotten, unseen. Idempotent. */
  drop(): void {
    this.take(null);
  }
}
