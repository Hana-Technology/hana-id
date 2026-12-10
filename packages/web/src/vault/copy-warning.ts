// D997's copy warnings still owed, read for ONE release (D1009 decision 4; docs/quiet-signin-spec.md section 7).
//
// Until quiet sign-in piece 3, a sign-in's card could offer the wallet's whole address for copying before the key
// (D997), and from that moment the vault kept a debt in its record store: `{ v, t, sinceMs }` under
// `copy|<signer>|<appId>|<scopeId>|<random id>`, deleted when the key confirmed the address or the user tapped the
// warning, and otherwise shown at the next vault start as the notice "If you copied an address just now, don’t use
// it.". Piece 3 removed the copy control, so NOTHING WRITES AN ENTRY ANY MORE. A browser may still hold one that a
// vault deployed before piece 3 wrote, at most COPY_WARNING_MAX_AGE_MS (24 h) old: a warning that was promised is
// still given. So this file only reads:
//
//   shown     at a vault start for the same app (record.ts `copyWarningPrefix`: signer, app, scope): the notice,
//             until tapped; the tap deletes the entries
//   dropped   unseen and deleted when older than COPY_WARNING_MAX_AGE_MS ("just now" is no longer true), or dated
//             ahead of the vault's clock
//
// A second tab. A tab opened before the deploy still runs the old vault, and while its sign-in may still confirm an
// entry it holds a Web Lock named after it: a vault that starts meanwhile waits behind the lock and shows nothing,
// then reads the entry again when the lock is let go (the sign-in ended, or its document went away) and shows the
// notice if it is still there. Where the browser has no Web Locks (runtime.ts `localLocks`), the notice shows at
// once: towards the warning.
//
// TO REMOVE in the release after the one that ships piece 3 (decision 4): this file, `showOwedCopyWarnings` in
// vault.ts and record.ts's copy-warning part; that release deletes any entry left (`deleteAll(COPY_WARNING_KEY_PREFIX)`
// at a vault start) instead of reading it.
//
// SECURITY: the store is the vault origin's (IndexedDB, partitioned by the top-level site): the partner's page can
// neither read nor write it. An entry holds no address, chain, path, identity or session. The page learns only that
// the launcher shows, with the notice's fixed words as its label. Someone with the browser profile can plant an entry
// (one notice, once) or delete one: nothing is decided by it. Nothing here is on the sign-in's path, and nothing
// derives a key or a path.
import { COPY_WARNING_KEY_PREFIX, type RecordStore, copyWarningPrefix, parseCopyWarning } from './record.ts';
import type { Locks } from './runtime.ts';

/** The notice's words (D997, approved by the Tech Lead on 2026-12-10; kept for the owed warnings only). */
export const COPY_WARNING_NOTICE = 'If you copied an address just now, don’t use it.';

/** How long an entry is owed. Older: deleted unseen at the next vault start. */
export const COPY_WARNING_MAX_AGE_MS = 24 * 3_600_000;
/** An entry dated further ahead of the vault's clock than this was not written by this vault: deleted unseen. */
export const COPY_WARNING_CLOCK_LEEWAY_MS = 10 * 60_000;

/** The Web Lock a vault from before piece 3 holds while the sign-in that wrote `key` may still confirm it. */
export const copyWarningLock = (key: string): string => `hana-copy-warning:${key}`;

/** Whether an entry written at `sinceMs` is still owed at `now`. */
export const copyWarningFresh = (sinceMs: number, now: number): boolean => sinceMs <= now + COPY_WARNING_CLOCK_LEEWAY_MS && now - sinceMs <= COPY_WARNING_MAX_AGE_MS;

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
