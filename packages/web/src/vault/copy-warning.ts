// D997, after PR 286's re-check (2026-12-09): the copy warning this browser owes, kept across reloads.
//
// From the moment a sign-in's card draws a "Copy" control (signin-card.ts), the user may have a whole address on the
// clipboard that no key has confirmed. The card says so at every end but the key's confirmation, and its warning has
// no clock. But the card lives in the vault document: a reload (common after a `login()` that was refused), a closed
// tab or a destroyed frame took the warning with it. This file makes the warning a debt in the vault's own record
// store, so the next vault that starts in this browser for the same app pays it.
//
//   written   when a sign-in's card first draws a copy control (asked of the store before the control is drawn), under
//             a random id of that sign-in
//   deleted   when the key confirms EVERY address that was offered, or when the user taps the warning (the stop or
//             failure card that carries it, or the notice), here or at a later start
//   shown     at a vault start for the same app (record.ts `copyWarningPrefix`: signer, app, scope): the notice "If you
//             copied an address just now, don’t use it.", until tapped. The existing words; nothing new on screen
//   dropped   unseen and deleted when it is older than COPY_WARNING_MAX_AGE_MS (24 h: "just now" is no longer true,
//             and a clipboard a day later has almost always been written over), or dated ahead of the vault's clock
//
// What an entry is: `{ v, t, sinceMs }` under `copy|<signer>|<appId>|<scopeId>|<random id>`. No address, short or whole,
// no chain, no path, no identity, no session, no page.
//
// A second tab. While the sign-in that wrote an entry is still running in a live tab, that tab holds a Web Lock named
// after the entry: the key may still confirm it, so a vault that starts meanwhile waits behind the lock and shows
// nothing. The lock is let go when the sign-in ends (and by the browser when its document goes away): the entry is
// then read again, and shown if it is still there. So:
//   - another tab's sign-in ends confirmed            → the waiting tab shows nothing
//   - it ends unconfirmed (its own card warns)        → the waiting tab shows the notice too (the clipboard is the
//                                                       device's, not the tab's); each tab's is tapped on its own
//   - its tab is closed or reloaded mid sign-in       → the waiting tab, or the next start, shows the notice
//   - a tab that was already open before the entry    → shows nothing until its next start
// A tap deletes the entry for later starts; a notice already on show in another tab stays until tapped there. Where
// the browser has no Web Locks (runtime.ts `localLocks`), a start during another tab's sign-in shows the notice at
// once: towards the warning.
//
// Storage that is missing or fails: nothing is written or shown, and the warning is the card's alone, as before this
// file (a reload loses it; a closed tab is only counted, `copy_page_closed`). A delete that fails leaves the entry: one
// warning too many at the next start, never one too few.
//
// SECURITY: the store is the vault origin's (IndexedDB, partitioned by the top-level site): the partner's page can
// neither read nor write it, and cannot make an entry except by a sign-in whose card really offers a copy. The page
// learns what it already learns from the card's notice: that the launcher shows, with the notice's fixed words as its
// label. A sign-out does not delete an entry: the warning is about the clipboard, not the session. Someone with the
// browser profile can plant an entry (one notice, once) or delete one (as they could clear the clipboard's warning any
// other way): nothing is decided by it. Nothing here is on the sign-in's path, and nothing derives a key or a path.
import { randomBytes, toHex } from '@hana-id/core';
import { COPY_WARNING_KEY_PREFIX, type CopyWarningRecord, type RecordStore, copyWarningKey, copyWarningPrefix, parseCopyWarning } from './record.ts';
import type { Locks } from './runtime.ts';

/** How long an entry is owed. Older: deleted unseen at the next vault start. */
export const COPY_WARNING_MAX_AGE_MS = 24 * 3_600_000;
/** An entry dated further ahead of the vault's clock than this was not written by this vault: deleted unseen. */
export const COPY_WARNING_CLOCK_LEEWAY_MS = 10 * 60_000;
const ID_BYTES = 16;

/** The Web Lock held while the sign-in that wrote `key` may still confirm it. */
export const copyWarningLock = (key: string): string => `hana-copy-warning:${key}`;

/** Whether an entry written at `sinceMs` is still owed at `now`. */
export const copyWarningFresh = (sinceMs: number, now: number): boolean => sinceMs <= now + COPY_WARNING_CLOCK_LEEWAY_MS && now - sinceMs <= COPY_WARNING_MAX_AGE_MS;

/** One sign-in's debt, as its card settles it. Every method is safe to call more than once, in any order. */
export interface CopyWarningOwed {
  /** The key confirmed every address that was offered: nothing is owed. */
  confirmed(): void;
  /** The sign-in ended with an offered address unconfirmed: the warning is on show here, and stays owed until tapped. */
  ended(): void;
  /** The user tapped the warning. */
  tapped(): void;
}

const NOTHING_OWED: CopyWarningOwed = Object.freeze({ confirmed: () => undefined, ended: () => undefined, tapped: () => undefined });

/** The vault's side (vault.ts wires it). */
export interface CopyWarningHost {
  /** The vault's record store, or null (an app that keeps nothing on the device, or storage that could not be opened). */
  store(): RecordStore | null;
  locks: Locks;
  signer: string;
  appId: string;
  scopeId: string;
  /** The vault's server-corrected clock (ms). */
  now(): number;
  /** Handed each piece of storage work as it starts (tests: an idle barrier). Never a wait behind another tab's lock. */
  track?(work: Promise<unknown>): void;
}

export class CopyWarnings {
  constructor(private readonly host: CopyWarningHost) {}

  private track(work: Promise<unknown>): void {
    try {
      this.host.track?.(work);
    } catch {
      // Tests only.
    }
  }

  /**
   * A sign-in's card is about to draw its first copy control: the debt is written now (the store is asked in this
   * very call, before the control can be tapped), and the lock that says "this sign-in may still confirm it" is asked
   * for first, so a vault that starts and finds the entry queues behind it. Never throws.
   */
  open(): CopyWarningOwed {
    try {
      const store = this.host.store();
      if (!store) return NOTHING_OWED;
      const key = copyWarningKey(this.host.signer, this.host.appId, this.host.scopeId, toHex(randomBytes(ID_BYTES)));
      const record: CopyWarningRecord = { v: 1, t: 'copy-warning', sinceMs: Math.floor(this.host.now()) };
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => (release = resolve));
      void this.host.locks.request(copyWarningLock(key), () => held).catch(() => undefined);
      const written = store.put(key, record).then(
        () => true,
        () => false,
      );
      this.track(written);
      // After the write, whatever it did: a delete may not pass a write still under way. Tried twice.
      const forget = (): Promise<void> => {
        const work = written.then(() => store.delete(key).catch(() => store.delete(key).catch(() => undefined)));
        this.track(work);
        return work;
      };
      let state: 'open' | 'ended' | 'settled' = 'open';
      return {
        confirmed: () => {
          if (state !== 'open') return;
          state = 'settled';
          // The entry goes before the lock: a vault waiting behind it reads again and finds nothing.
          void forget().then(release, release);
        },
        ended: () => {
          if (state !== 'open') return;
          state = 'ended';
          release();
        },
        tapped: () => {
          if (state === 'settled') return;
          state = 'settled';
          release();
          void forget();
        },
      };
    } catch {
      return NOTHING_OWED;
    }
  }

  /**
   * At a vault start: deletes the entries nothing may show any more (expired or dated ahead, of any app; anything
   * under this app's keys that is not an entry), then calls `owe(key)` for each of this app's that is still owed: at
   * once when no live sign-in holds its lock, else when that sign-in ends or its document goes away (see the top of
   * this file), and only if the entry is still there then. Resolves when the store has been read, not when the last
   * lock is had. Rejects only when the store cannot be read (the caller treats that as "nothing owed").
   */
  async atStart(owe: (key: string) => void): Promise<void> {
    const store = this.host.store();
    if (!store) return;
    const mine = copyWarningPrefix(this.host.signer, this.host.appId, this.host.scopeId);
    for (const { key, value } of await store.list(COPY_WARNING_KEY_PREFIX)) {
      const r = parseCopyWarning(value);
      if (!r) {
        // Not an entry at all: only under this app's own keys (nothing else of the store is ever touched).
        if (key.startsWith(mine)) await store.deleteIf(key, (v) => parseCopyWarning(v) === null).catch(() => undefined);
        continue;
      }
      if (!copyWarningFresh(r.sinceMs, this.host.now())) {
        // Only that very value (one written meanwhile under the same key stays).
        await store.deleteIf(key, (v) => parseCopyWarning(v)?.sinceMs === r.sinceMs).catch(() => undefined);
        continue;
      }
      if (!key.startsWith(mine)) continue;
      void this.host.locks
        .request(copyWarningLock(key), async () => {
          const now = parseCopyWarning(await store.get(key));
          if (now && copyWarningFresh(now.sinceMs, this.host.now())) owe(key);
        })
        .catch(() => undefined);
    }
  }

  /** The user tapped the notice a start showed for `keys`: they are owed no more. Never rejects. */
  async forget(keys: readonly string[]): Promise<void> {
    const store = this.host.store();
    if (!store) return;
    const work = Promise.all(keys.map((key) => store.delete(key).catch(() => store.delete(key).catch(() => undefined)))).then(() => undefined);
    this.track(work);
    await work;
  }
}
