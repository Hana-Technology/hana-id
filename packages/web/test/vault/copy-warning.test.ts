// D997, after PR 286's re-check: the copy warning this browser owes, kept in the vault's record store
// (copy-warning.ts). Held here, against a real record store (fake-indexeddb) and the vault's own in-page locks:
// what an entry is (a time, nothing else), when it is written and deleted, what a vault start shows and deletes (the
// age limit, another app, values that are not entries), what a start does while the sign-in that wrote an entry is
// still running, and that a missing or failing store changes nothing.
// Every test here checks an ordering or a guard: never retried.
import { describe, expect, it } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { COPY_WARNING_CLOCK_LEEWAY_MS, COPY_WARNING_MAX_AGE_MS, type CopyWarningHost, CopyWarnings, copyWarningFresh, copyWarningLock } from '../../src/vault/copy-warning.ts';
import { type CopyWarningRecord, type RecordStore, copyWarningKey, copyWarningPrefix, openRecordStore, parseCopyWarning, recordKey, rootPinKey, savedLinesPrefix } from '../../src/vault/record.ts';
import { type Locks, localLocks } from '../../src/vault/runtime.ts';

const SIGNER = 'signer.test';
const APP = 'app_one';
const SCOPE = 'scope-1';
const NOW = 1_800_000_000_000;
const MINE = copyWarningPrefix(SIGNER, APP, SCOPE);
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

describe('never retried (D997): the copy warning owed, in the vault’s own store', { retry: 0 }, () => {
  it('opened: one entry under the app’s keys and a random id, holding a time and nothing else', async () => {
    const w = await world();
    w.vault().open();
    await w.idle();
    const all = await w.store.list('');
    expect(all).toHaveLength(1);
    expect(all[0]!.key).toMatch(new RegExp(`^copy\\|${SIGNER.replace('.', '\\.')}\\|${APP}\\|${SCOPE}\\|[0-9a-f]{32}$`, 'u'));
    expect(all[0]!.value).toEqual({ v: 1, t: 'copy-warning', sinceMs: NOW });
    // A second sign-in's is its own entry (another id).
    w.vault().open();
    await w.idle();
    expect(new Set(await w.keys()).size).toBe(2);
  });

  it('the store is asked in the very call that opens the debt (before the control can be tapped), and the lock before the store', async () => {
    const w = await world();
    const order: string[] = [];
    const store: RecordStore = { ...w.store, put: (key, record) => (order.push(`put ${key.startsWith(MINE)}`), w.store.put(key, record)) };
    const locks: Locks = { ...w.locks, request: (name, cb) => (order.push(`lock ${name.startsWith(`hana-copy-warning:${MINE}`)}`), w.locks.request(name, cb)) };
    w.vault(APP, { store: () => store, locks }).open();
    expect(order).toEqual(['lock true', 'put true']);
  });

  it('the key confirmed every offered address: the entry is deleted, even when that comes before the write has finished; a later start shows nothing', async () => {
    const w = await world();
    w.vault().open().confirmed();
    await w.idle();
    expect(await w.keys()).toEqual([]);
    expect(await w.start()).toEqual([]);
  });

  it('the sign-in ended unconfirmed: the entry stays; every later start is told it is owed, until a tap; the tap deletes it', async () => {
    const w = await world();
    const owed = w.vault().open();
    owed.ended();
    await w.idle();
    const [key] = await w.keys();
    expect(await w.start()).toEqual([key]);
    expect(await w.start()).toEqual([key]);
    // A tap on the warning the card shows.
    owed.tapped();
    await w.idle();
    expect(await w.keys()).toEqual([]);
    expect(await w.start()).toEqual([]);
  });

  it('a tap on the notice a later start showed: `forget` deletes exactly those entries', async () => {
    const w = await world();
    w.vault().open().ended();
    w.vault().open().ended();
    await w.idle();
    const owed = await w.start();
    expect(owed.sort()).toEqual(await w.keys());
    await w.vault().forget([owed[0]!]);
    expect(await w.keys()).toEqual([owed[1]]);
    expect(await w.start()).toEqual([owed[1]]);
  });

  it('settled once: a confirmation after the end, or after a tap, changes nothing; a tap after a confirmation neither', async () => {
    const w = await world();
    const ended = w.vault().open();
    ended.ended();
    ended.confirmed();
    await w.idle();
    expect(await w.keys()).toHaveLength(1);
    const confirmed = w.vault().open();
    confirmed.confirmed();
    confirmed.tapped();
    confirmed.ended();
    await w.idle();
    expect(await w.keys()).toHaveLength(1);
  });

  it('the vault’s document went away mid sign-in (nothing settled the debt): the entry is there for the next start', async () => {
    const w = await world();
    // The document's lock goes with it: a second set of locks stands for the browser after that.
    const gone = localLocks();
    w.vault(APP, { locks: gone }).open();
    await w.idle();
    expect(await w.start()).toEqual(await w.keys());
    expect(await w.keys()).toHaveLength(1);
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
    const owed = w.vault().open();
    await w.idle();
    const told: string[] = [];
    await w.vault().atStart((k) => void told.push(k));
    w.clock.now += COPY_WARNING_MAX_AGE_MS + 1;
    owed.ended();
    for (let k = 0; k < 5; k++) await tick();
    expect(told).toEqual([]);
  });

  it('another app: its entries are never shown here and a fresh one is left alone; its expired ones are deleted (the limit is a deletion limit)', async () => {
    const w = await world();
    w.vault('app_two').open().ended();
    await w.idle();
    const theirs = await w.keys();
    expect(theirs).toHaveLength(1);
    expect(await w.start()).toEqual([]);
    expect(await w.keys()).toEqual(theirs);
    // The other app's own vault shows it.
    expect(await w.start('app_two')).toEqual(theirs);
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

  it('nothing else of the store is read as an entry or touched: the record, the pins and the saved copies stay', async () => {
    const w = await world();
    const others = [recordKey(SIGNER, APP, SCOPE, 0), rootPinKey(SIGNER, APP, SCOPE, 'ab'.repeat(32)), `${savedLinesPrefix(SIGNER, APP, SCOPE)}${'cd'.repeat(32)}`];
    for (const k of others) await w.store.put(k, entry(NOW - 2 * COPY_WARNING_MAX_AGE_MS));
    expect(await w.start()).toEqual([]);
    expect((await w.keys('')).sort()).toEqual([...others].sort());
  });

  describe('a second tab', () => {
    it('starts while the sign-in that wrote the entry is still running: shows nothing; the key then confirms: still nothing, and nothing is left', async () => {
      const w = await world();
      const owed = w.vault().open();
      await w.idle();
      const told: string[] = [];
      await w.vault().atStart((k) => void told.push(k));
      for (let k = 0; k < 5; k++) await tick();
      expect(told).toEqual([]);
      owed.confirmed();
      await w.idle();
      for (let k = 0; k < 5; k++) await tick();
      expect(told).toEqual([]);
      expect(await w.keys()).toEqual([]);
    });

    it('the confirmation deletes the entry BEFORE the lock is let go: a waiting tab never reads an entry the key has confirmed, however slow the delete', async () => {
      const w = await world();
      const slow: RecordStore = { ...w.store, delete: async (key) => (await new Promise((res) => setTimeout(res, 30)), w.store.delete(key)) };
      const owed = w.vault(APP, { store: () => slow }).open();
      await w.idle();
      const told: string[] = [];
      await w.vault().atStart((k) => void told.push(k));
      owed.confirmed();
      await w.idle();
      for (let k = 0; k < 5; k++) await tick();
      expect(told).toEqual([]);
      expect(await w.keys()).toEqual([]);
    });

    it('that sign-in then ends unconfirmed: the waiting tab is told at that moment, and its tap settles the entry for later starts', async () => {
      const w = await world();
      const owed = w.vault().open();
      await w.idle();
      const told: string[] = [];
      const second = w.vault();
      await second.atStart((k) => void told.push(k));
      for (let k = 0; k < 5; k++) await tick();
      expect(told).toEqual([]);
      owed.ended();
      for (let k = 0; k < 5; k++) await tick();
      expect(told).toEqual(await w.keys());
      await second.forget(told);
      expect(await w.keys()).toEqual([]);
      // The first tab's own tap, later, finds nothing to delete and fails nothing.
      owed.tapped();
      await w.idle();
      expect(await w.keys()).toEqual([]);
    });

    it('the lock is the entry’s own: a second sign-in running in another tab holds nothing of the first’s, which a start shows at once', async () => {
      const w = await world();
      w.vault().open().ended();
      w.vault().open();
      await w.idle();
      const keys = await w.keys();
      const told = await w.start();
      expect(told).toHaveLength(1);
      expect(keys).toContain(told[0]);
      expect(copyWarningLock(told[0]!)).toBe(`hana-copy-warning:${told[0]}`);
    });
  });

  describe('storage that is missing or fails changes nothing', () => {
    it('no store: nothing is written, nothing is owed at a start, and no call throws', async () => {
      const w = await world();
      const v = w.vault(APP, { store: () => null });
      const owed = v.open();
      owed.ended();
      owed.tapped();
      owed.confirmed();
      const told: string[] = [];
      await v.atStart((k) => void told.push(k));
      await v.forget(['x']);
      expect(told).toEqual([]);
      expect(await w.keys('')).toEqual([]);
    });

    it('a write that fails: no entry, no throw, and the lock is still let go', async () => {
      const w = await world();
      const store: RecordStore = { ...w.store, put: () => Promise.reject(new Error('quota')) };
      const owed = w.vault(APP, { store: () => store }).open();
      owed.ended();
      owed.tapped();
      await w.idle();
      expect(await w.keys()).toEqual([]);
    });

    it('a store that throws when asked, or a clock that throws: the card gets a debt that does nothing', async () => {
      const w = await world();
      const thrower = w.vault(APP, {
        store: () => {
          throw new Error('gone');
        },
      });
      expect(() => thrower.open().confirmed()).not.toThrow();
      const noClock = w.vault(APP, {
        now: () => {
          throw new Error('no clock');
        },
      });
      expect(() => noClock.open().ended()).not.toThrow();
      await w.idle();
      expect(await w.keys()).toEqual([]);
    });

    it('a delete that fails twice leaves the entry: one warning too many at the next start, never one too few', async () => {
      const w = await world();
      let deletes = 0;
      const store: RecordStore = { ...w.store, delete: () => ((deletes += 1), Promise.reject(new Error('blocked'))) };
      w.vault(APP, { store: () => store }).open().confirmed();
      await w.idle();
      expect(deletes).toBe(2);
      expect(await w.start()).toEqual(await w.keys());
      expect(await w.keys()).toHaveLength(1);
    });

    it('a store that cannot be listed at a start: the start rejects (the vault shows nothing), and nothing is deleted', async () => {
      const w = await world();
      w.vault().open().ended();
      await w.idle();
      const store: RecordStore = { ...w.store, list: () => Promise.reject(new Error('blocked')) };
      await expect(w.vault(APP, { store: () => store }).atStart(() => undefined)).rejects.toThrow('blocked');
      expect(await w.keys()).toHaveLength(1);
    });

    it('a read that fails behind the lock: nothing is shown, nothing is thrown', async () => {
      const w = await world();
      w.vault().open().ended();
      await w.idle();
      const store: RecordStore = { ...w.store, get: () => Promise.reject(new Error('blocked')) };
      const told: string[] = [];
      await w.vault(APP, { store: () => store }).atStart((k) => void told.push(k));
      for (let k = 0; k < 5; k++) await tick();
      expect(told).toEqual([]);
    });
  });
});
