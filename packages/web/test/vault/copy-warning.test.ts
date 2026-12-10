// D997's copy warnings still owed, read for one release (D1009 decision 4; copy-warning.ts). Since quiet sign-in
// piece 3 nothing WRITES an entry: the tests of the writing side (`open()`, its confirmation, its tap, the order of
// its lock and its write, a failing write) were deleted with that code. What is held here, against a real record
// store (fake-indexeddb) and the vault's own in-page locks, is the reader: what a vault start shows and deletes (the
// age limit, another app, values that are not entries), what a start does while an older vault's sign-in that wrote
// an entry is still running in another tab, and that a missing or failing store changes nothing. Entries are planted
// as a vault from before piece 3 wrote them (`older`).
// Every test here checks an ordering or a guard: never retried.
import { describe, expect, it } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { readFileSync } from 'node:fs';
import { COPY_WARNING_CLOCK_LEEWAY_MS, COPY_WARNING_MAX_AGE_MS, COPY_WARNING_NOTICE, type CopyWarningHost, CopyWarnings, copyWarningFresh, copyWarningLock } from '../../src/vault/copy-warning.ts';
import { ASK_AGAIN_KEY_PREFIX, type CopyWarningRecord, REMOVED_KEY_PREFIXES, type RecordStore, SAVED_LINES_KEY_PREFIX, copyWarningKey, copyWarningPrefix, openRecordStore, parseCopyWarning, recordKey, rootPinKey } from '../../src/vault/record.ts';
import { type Locks, localLocks } from '../../src/vault/runtime.ts';

const SIGNER = 'signer.test';
const APP = 'app_one';
const SCOPE = 'scope-1';
const NOW = 1_800_000_000_000;
const entry = (sinceMs: number): CopyWarningRecord => ({ v: 1, t: 'copy-warning', sinceMs });
const tick = () => new Promise((res) => setTimeout(res, 0));

interface World {
  store: RecordStore;
  locks: Locks;
  clock: { now: number };
  works: Promise<unknown>[];
  /** A vault of `app` in this browser (one document: its own `CopyWarnings`, the browser's store and locks). */
  vault(app?: string, over?: Partial<CopyWarningHost>): CopyWarnings;
  keys(prefix?: string): Promise<string[]>;
  /** Waits until the storage work handed out so far has settled and no more starts. */
  idle(): Promise<void>;
  /** A vault start: the keys it was told are owed (so far; a wait behind a lock adds later). */
  start(app?: string): Promise<string[]>;
}

async function world(): Promise<World> {
  const store = await openRecordStore(new IDBFactory());
  const locks = localLocks();
  const clock = { now: NOW };
  const works: Promise<unknown>[] = [];
  const w: World = {
    store,
    locks,
    clock,
    works,
    vault: (app = APP, over = {}) => new CopyWarnings({ store: () => store, locks, signer: SIGNER, appId: app, scopeId: SCOPE, now: () => clock.now, track: (p) => void works.push(p), ...over }),
    keys: async (prefix = 'copy|') => (await store.list(prefix)).map((e) => e.key).sort(),
    idle: async () => {
      for (;;) {
        const n = works.length;
        await Promise.allSettled(works);
        await tick();
        if (works.length === n) return;
      }
    },
    start: async (app = APP) => {
      const owed: string[] = [];
      await w.vault(app).atStart((key) => void owed.push(key));
      // A free lock is had within a few turns of the loop; one held by a live sign-in is not.
      for (let k = 0; k < 5; k++) await tick();
      return owed;
    },
  };
  return w;
}

let ids = 0;
/**
 * What a vault from before piece 3 did when its card drew a copy control: the entry, and the Web Lock held while its
 * sign-in could still confirm it. `ended`: that sign-in ended unconfirmed (the lock is let go, the entry stays);
 * `confirmed`: the key confirmed it (the entry is deleted, then the lock let go). `locks`: that tab's own.
 */
async function older(w: World, o: { app?: string; locks?: Locks; live?: boolean } = {}): Promise<{ key: string; ended(): void; confirmed(): Promise<void> }> {
  const key = copyWarningKey(SIGNER, o.app ?? APP, SCOPE, (ids += 1).toString(16).padStart(32, '0'));
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => (release = resolve));
  if (o.live !== false) void (o.locks ?? w.locks).request(copyWarningLock(key), () => held);
  await w.store.put(key, entry(w.clock.now));
  return {
    key,
    ended: () => release(),
    confirmed: async () => {
      await w.store.delete(key);
      release();
    },
  };
}
/** An entry whose sign-in is over (no lock held): what a reload after a stopped sign-in leaves. */
const owedEntry = async (w: World, app = APP): Promise<string> => (await older(w, { app, live: false })).key;

describe('never retried (D997, D1009 decision 4): the copy warnings still owed, read and never written', { retry: 0 }, () => {
  it('nothing here can write an entry: the class has a reader and a delete, and the notice’s words are the approved ones', () => {
    expect(Object.getOwnPropertyNames(CopyWarnings.prototype).sort()).toEqual(['atStart', 'constructor', 'forget', 'track']);
    const code = readFileSync(new URL('../../src/vault/copy-warning.ts', import.meta.url), 'utf8').replace(/^\s*\/\/.*$|\/\*\*[\s\S]*?\*\//gmu, '');
    expect(/\.put\(|\.update\(/u.test(code)).toBe(false);
    expect(COPY_WARNING_NOTICE).toBe('If you copied an address just now, don’t use it.');
  });

  it('an entry an older vault left: every start is told it is owed, until a tap; `forget` deletes exactly the entries tapped', async () => {
    const w = await world();
    const a = await owedEntry(w);
    const b = await owedEntry(w);
    expect((await w.start()).sort()).toEqual([a, b].sort());
    expect((await w.start()).sort()).toEqual([a, b].sort());
    await w.vault().forget([a]);
    expect(await w.keys()).toEqual([b]);
    expect(await w.start()).toEqual([b]);
    await w.vault().forget([b]);
    expect(await w.start()).toEqual([]);
    expect(await w.keys()).toEqual([]);
  });

  it('a start writes nothing and deletes nothing that is still owed', async () => {
    const w = await world();
    const key = await owedEntry(w);
    const puts: string[] = [];
    const store: RecordStore = { ...w.store, put: (k, r) => (puts.push(k), w.store.put(k, r)) };
    const told: string[] = [];
    await w.vault(APP, { store: () => store }).atStart((k) => void told.push(k));
    for (let k = 0; k < 5; k++) await tick();
    expect(told).toEqual([key]);
    expect(puts).toEqual([]);
    expect(await w.store.get(key)).toEqual(entry(NOW));
  });

  it('the age limit is 24 hours: an entry that old to the millisecond is still owed, one a millisecond older is deleted unseen; so is one dated ahead of the clock', async () => {
    expect(COPY_WARNING_MAX_AGE_MS).toBe(24 * 3_600_000);
    expect(copyWarningFresh(NOW - COPY_WARNING_MAX_AGE_MS, NOW)).toBe(true);
    expect(copyWarningFresh(NOW - COPY_WARNING_MAX_AGE_MS - 1, NOW)).toBe(false);
    expect(copyWarningFresh(NOW + COPY_WARNING_CLOCK_LEEWAY_MS, NOW)).toBe(true);
    expect(copyWarningFresh(NOW + COPY_WARNING_CLOCK_LEEWAY_MS + 1, NOW)).toBe(false);
    const w = await world();
    const key = (id: string) => copyWarningKey(SIGNER, APP, SCOPE, id);
    await w.store.put(key('edge'), entry(NOW - COPY_WARNING_MAX_AGE_MS));
    await w.store.put(key('old'), entry(NOW - COPY_WARNING_MAX_AGE_MS - 1));
    await w.store.put(key('ahead'), entry(NOW + COPY_WARNING_CLOCK_LEEWAY_MS + 1));
    expect(await w.start()).toEqual([key('edge')]);
    expect(await w.keys()).toEqual([key('edge')]);
    // A day and a millisecond after it was written, the next start drops it too.
    w.clock.now += 1;
    expect(await w.start()).toEqual([]);
    expect(await w.keys()).toEqual([]);
  });

  it('an entry that grows old while it waits behind a live sign-in’s lock is not shown', async () => {
    const w = await world();
    const old = await older(w);
    const told: string[] = [];
    await w.vault().atStart((k) => void told.push(k));
    w.clock.now += COPY_WARNING_MAX_AGE_MS + 1;
    old.ended();
    for (let k = 0; k < 5; k++) await tick();
    expect(told).toEqual([]);
  });

  it('another app: its entries are never shown here and a fresh one is left alone; its expired ones are deleted (the limit is a deletion limit)', async () => {
    const w = await world();
    const theirs = await owedEntry(w, 'app_two');
    expect(await w.start()).toEqual([]);
    expect(await w.keys()).toEqual([theirs]);
    // The other app's own vault shows it.
    expect(await w.start('app_two')).toEqual([theirs]);
    // Another scope of the same app is another wallet's world too.
    const otherScope = copyWarningKey(SIGNER, APP, 'scope-2', 'aa');
    await w.store.put(otherScope, entry(NOW));
    expect(await w.start()).toEqual([]);
    w.clock.now += COPY_WARNING_MAX_AGE_MS + 1;
    expect(await w.start()).toEqual([]);
    expect(await w.keys()).toEqual([]);
  });

  it('a value that is not an entry: deleted unseen under this app’s keys, left alone anywhere else; an entry has exactly its three fields', async () => {
    for (const bad of [null, 1, 'x', [], {}, { v: 2, t: 'copy-warning', sinceMs: NOW }, { v: 1, t: 'root-pin', sinceMs: NOW }, { v: 1, t: 'copy-warning', sinceMs: -1 }, { v: 1, t: 'copy-warning', sinceMs: 1.5 }, { v: 1, t: 'copy-warning', sinceMs: '1' }, { v: 1, t: 'copy-warning' }, { v: 1, t: 'copy-warning', sinceMs: NOW, address: '0xabc' }]) {
      expect(parseCopyWarning(bad)).toBeNull();
    }
    expect(parseCopyWarning(entry(NOW))).toEqual(entry(NOW));
    const w = await world();
    const mine = copyWarningKey(SIGNER, APP, SCOPE, 'bad');
    const theirs = copyWarningKey(SIGNER, 'app_two', SCOPE, 'bad');
    const withMore = { ...entry(NOW), address: '0xabc' } as unknown as CopyWarningRecord;
    await w.store.put(mine, withMore);
    await w.store.put(theirs, withMore);
    expect(await w.start()).toEqual([]);
    expect(await w.keys()).toEqual([theirs]);
  });

  it('nothing else of the store is read as an entry or touched: the record, the pins and the entries of the removed kinds stay (the vault’s start deletes those, not this)', async () => {
    const w = await world();
    expect(REMOVED_KEY_PREFIXES).toEqual([SAVED_LINES_KEY_PREFIX, ASK_AGAIN_KEY_PREFIX]);
    expect([SAVED_LINES_KEY_PREFIX, ASK_AGAIN_KEY_PREFIX]).toEqual(['own|', 'ask|']);
    const others = [recordKey(SIGNER, APP, SCOPE, 0), rootPinKey(SIGNER, APP, SCOPE, 'ab'.repeat(32)), `${SAVED_LINES_KEY_PREFIX}${SIGNER}|${APP}|${SCOPE}|${'cd'.repeat(32)}`];
    for (const k of others) await w.store.put(k, entry(NOW - 2 * COPY_WARNING_MAX_AGE_MS));
    expect(await w.start()).toEqual([]);
    expect((await w.keys('')).sort()).toEqual([...others].sort());
  });

  describe('a second tab still running a vault from before piece 3', () => {
    it('a start while the sign-in that wrote the entry is still running there: shows nothing; the key then confirms: still nothing, and nothing is left', async () => {
      const w = await world();
      const old = await older(w);
      const told: string[] = [];
      await w.vault().atStart((k) => void told.push(k));
      for (let k = 0; k < 5; k++) await tick();
      expect(told).toEqual([]);
      await old.confirmed();
      for (let k = 0; k < 5; k++) await tick();
      expect(told).toEqual([]);
      expect(await w.keys()).toEqual([]);
    });

    it('that sign-in then ends unconfirmed: the waiting tab is told at that moment, and its tap settles the entry for later starts', async () => {
      const w = await world();
      const old = await older(w);
      const told: string[] = [];
      const second = w.vault();
      await second.atStart((k) => void told.push(k));
      for (let k = 0; k < 5; k++) await tick();
      expect(told).toEqual([]);
      old.ended();
      for (let k = 0; k < 5; k++) await tick();
      expect(told).toEqual([old.key]);
      await second.forget(told);
      expect(await w.keys()).toEqual([]);
    });

    it('that tab’s document went away mid sign-in (its lock went with it): the entry is shown at the next start', async () => {
      const w = await world();
      // The document's lock goes with it: a second set of locks stands for the browser after that.
      const old = await older(w, { locks: localLocks() });
      expect(await w.start()).toEqual([old.key]);
    });

    it('the lock is the entry’s own: a sign-in still running in the old tab holds nothing of another entry, which a start shows at once', async () => {
      const w = await world();
      const over = await owedEntry(w);
      await older(w);
      expect(await w.start()).toEqual([over]);
      expect(copyWarningLock(over)).toBe(`hana-copy-warning:${over}`);
    });
  });

  describe('storage that is missing or fails changes nothing', () => {
    it('no store: nothing is owed at a start, and no call throws', async () => {
      const w = await world();
      const v = w.vault(APP, { store: () => null });
      const told: string[] = [];
      await v.atStart((k) => void told.push(k));
      await v.forget(['x']);
      expect(told).toEqual([]);
      expect(await w.keys('')).toEqual([]);
    });

    it('a delete that fails twice leaves the entry: one warning too many at the next start, never one too few', async () => {
      const w = await world();
      const key = await owedEntry(w);
      let deletes = 0;
      const store: RecordStore = { ...w.store, delete: () => ((deletes += 1), Promise.reject(new Error('blocked'))) };
      await w.vault(APP, { store: () => store }).forget([key]);
      expect(deletes).toBe(2);
      expect(await w.start()).toEqual([key]);
    });

    it('a store that cannot be listed at a start: the start rejects (the vault shows nothing), and nothing is deleted', async () => {
      const w = await world();
      await owedEntry(w);
      const store: RecordStore = { ...w.store, list: () => Promise.reject(new Error('blocked')) };
      await expect(w.vault(APP, { store: () => store }).atStart(() => undefined)).rejects.toThrow('blocked');
      expect(await w.keys()).toHaveLength(1);
    });

    it('a read that fails behind the lock: nothing is shown, nothing is thrown', async () => {
      const w = await world();
      await owedEntry(w);
      const store: RecordStore = { ...w.store, get: () => Promise.reject(new Error('blocked')) };
      const told: string[] = [];
      await w.vault(APP, { store: () => store }).atStart((k) => void told.push(k));
      for (let k = 0; k < 5; k++) await tick();
      expect(told).toEqual([]);
    });
  });
});
