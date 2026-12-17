// The approval counter (D1144, the partner usage report's phase 3): the vault frame counts its own approval windows by
// chain, kind and outcome (shown, approved, rejected, auto) and reports the counts, signed by the live session's key,
// to POST /v1/vault/activity. The API adds them to the app's daily row; the platform's usage report shows them marked
// "reported by the browser": the browser's word, an estimate, never billed on.
//
// What it never does (the rules of this file, each tested in test/vault/activity.test.ts):
// - delay or block an approval window or a signature: counting is a map update in a try; a report is sent later, from
//   a timer or the page going away, never awaited by a request, its failures swallowed;
// - send anything about a person or a request: a report holds only chain, kind, outcome and a count (no address, no
//   bytes, no message, no amount, no origin), plus the session's public key and its signature, which the API needs to
//   check it;
// - grow without bound: at most MAX_KEYS keys, each at most MAX_COUNT, and at most SENDS_PER_HOUR reports an hour;
// - retry: a report is sent once; its counts leave the tab when its request is issued (after it is signed), and
//   whatever the answer (or none), they are gone. A report never issued (its signing failed) leaves them waiting.
//
// The report on the page going away is best effort: the signing is asynchronous, so a page closed before it ends sends
// nothing (and its counts are lost with the page); a tab only hidden sends it, or keeps the counts for the next.
import { ACTIVITY_LIMITS, type ActivityBody, type ActivityEntry, type ActivityOutcome, activityKeyFits, activityMessage } from '@hana-id/core';
import type { Timers } from './runtime.ts';

/** How long counts wait for a report after the first of them: 5 minutes (the page going away reports at once). */
export const ACTIVITY_FLUSH_MS = 300_000;
/**
 * Reports an hour, at most: 12 on the timer plus the tab hidden or closed now and then (the API allows 40 a session, so
 * two tabs of one session stay under it).
 */
export const ACTIVITY_SENDS_PER_HOUR = 20;
/** How long a report may take before it is given up (its counts are gone either way). */
export const ACTIVITY_SEND_TIMEOUT_MS = 10_000;
/** Keys (chain, kind, outcome) held at once; a new key past it isn't counted. */
export const ACTIVITY_MAX_KEYS = 64;
/** One key's count, at most, while it waits. */
export const ACTIVITY_MAX_COUNT = 10_000;
const HOUR = 3_600_000;

/** What a report is signed with: the live session's key. */
export interface ActivitySession {
  privateKey: CryptoKey;
  sessionPublicKey: Uint8Array;
}

export interface ActivityReporterDeps {
  signer: string;
  appId: string;
  timers: Timers;
  /** The server-corrected time (the report's `issuedAtMs`). */
  now(): number;
  /** The live session, or null (counts then wait for one). */
  session(): ActivitySession | null;
  /** Sends one report (the vault's API). */
  send(body: ActivityBody, o: { keepalive: boolean; signal: AbortSignal }): Promise<void>;
}

const SEP = '\u0000';

export class ActivityReporter {
  private readonly counts = new Map<string, number>();
  private timer: unknown = null;
  private inFlight = false;
  private readonly sent: number[] = [];
  /** The report in flight, settled once its counts are taken and the next timer armed. */
  private flight: Promise<void> | null = null;

  constructor(private readonly d: ActivityReporterDeps) {}

  /** Counts one outcome of a request of `subject`'s chain and kind. Never throws. */
  count(subject: { chain: unknown; kind: unknown }, outcome: ActivityOutcome): void {
    try {
      const { chain, kind } = subject;
      if (!activityKeyFits(chain, kind, outcome)) return;
      const key = `${chain as string}${SEP}${kind as string}${SEP}${outcome}`;
      const had = this.counts.get(key);
      if (had === undefined && this.counts.size >= ACTIVITY_MAX_KEYS) return;
      this.counts.set(key, Math.min(ACTIVITY_MAX_COUNT, (had ?? 0) + 1));
      this.arm(ACTIVITY_FLUSH_MS);
    } catch {
      // Counting never costs a request.
    }
  }

  /** The page is hidden or going away: what waits is reported now (keepalive). Never throws. */
  pageHidden(): void {
    try {
      this.flush(true);
    } catch {
      // Never.
    }
  }

  /** Counts waiting (tests). */
  pending(): number {
    let n = 0;
    for (const v of this.counts.values()) n += v;
    return n;
  }

  /** Resolves once no report is in flight (tests): its counts taken, its send settled or timed out, the next timer armed. */
  settled(): Promise<void> {
    return this.flight ?? Promise.resolve();
  }

  private arm(ms: number): void {
    if (this.timer !== null) return;
    this.timer = this.d.timers.setTimeout(() => {
      this.timer = null;
      try {
        this.flush(false);
      } catch {
        // Never.
      }
    }, ms);
  }

  private flush(keepalive: boolean): void {
    if (this.inFlight || this.counts.size === 0) return;
    const now = this.d.now();
    while (this.sent.length > 0 && now - this.sent[0]! >= HOUR) this.sent.shift();
    if (this.sent.length >= ACTIVITY_SENDS_PER_HOUR) {
      // Over this tab's own limit: the counts wait for the oldest report to leave the hour.
      this.arm(Math.max(1000, this.sent[0]! + HOUR - now));
      return;
    }
    const session = this.d.session();
    // No session: the counts wait for one (the next count arms the timer again).
    if (!session) return;
    const entries: ActivityEntry[] = [];
    for (const [key, n] of this.counts) {
      if (entries.length >= ACTIVITY_LIMITS.maxEntries) break;
      const [chain, kind, outcome] = key.split(SEP) as [ActivityEntry['chain'], ActivityEntry['kind'], ActivityOutcome];
      entries.push({ chain, kind, outcome, n: Math.min(n, ACTIVITY_LIMITS.maxN) });
    }
    this.sent.push(now);
    this.inFlight = true;
    this.flight = this.report(session, entries, now, keepalive)
      .catch(() => undefined)
      .finally(() => {
        this.inFlight = false;
        this.flight = null;
        // What is left (counted since, past one report's most, or not issued) waits for the next.
        if (this.counts.size > 0) this.arm(ACTIVITY_FLUSH_MS);
      });
  }

  /** The report's counts out of the tab, as its request is issued: never sent again, whatever the answer. */
  private take(entries: readonly ActivityEntry[]): void {
    for (const e of entries) {
      const key = `${e.chain}${SEP}${e.kind}${SEP}${e.outcome}`;
      const left = (this.counts.get(key) ?? 0) - e.n;
      if (left > 0) this.counts.set(key, left);
      else this.counts.delete(key);
    }
  }

  private async report(session: ActivitySession, entries: ActivityEntry[], issuedAtMs: number, keepalive: boolean): Promise<void> {
    const nonce = crypto.getRandomValues(new Uint8Array(ACTIVITY_LIMITS.nonceBytes));
    const sessionPublicKey = Uint8Array.from(session.sessionPublicKey);
    const message = activityMessage({ signer: this.d.signer, appId: this.d.appId, sessionPublicKey, issuedAtMs, nonce, entries });
    const signature = new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, session.privateKey, message));
    const body: ActivityBody = { sessionPublicKey: Array.from(sessionPublicKey), issuedAtMs, nonce: Array.from(nonce), entries, signature: Array.from(signature) };
    const abort = new AbortController();
    // Settles at the timeout whatever the send does (a fetch that ignores its signal never holds the next report).
    await new Promise<void>((resolve) => {
      const timer = this.d.timers.setTimeout(() => {
        abort.abort();
        resolve();
      }, ACTIVITY_SEND_TIMEOUT_MS);
      Promise.resolve()
        .then(() => {
          this.take(entries);
          return this.d.send(body, { keepalive, signal: abort.signal });
        })
        .catch(() => undefined)
        .finally(() => {
          this.d.timers.clearTimeout(timer);
          resolve();
        });
    });
  }
}
