// Quiet sign-in piece 3 (D1009; docs/quiet-signin-spec.md section 7), through the whole vault: what it removed from
// the browser's storage, and the one thing it still reads.
// - Decision 3: the saved copy of addresses (D992, `own|…`) is gone. Nothing writes one; every entry a browser still
//   holds is deleted when the vault opens its store, whichever app wrote it. D996's "ask again" entries (`ask|…`),
//   which existed only to forget those copies later, go the same way, and a session that runs out asks the API
//   nothing.
// - Decision 4: a copy warning an older vault left owed (D997, `copy|…`, at most 24 h old) is still shown at a vault
//   start, until tapped, and deleted. Nothing writes one.
// These replace the tests of early-saved-copy.test.ts, early-saved.test.ts and saved-lines.test.ts, which were deleted
// with the code they held (the saved copy's format, seal, read, write and forgetting; the copy before the key and
// every warning it led to; the "was this device signed out?" question).
// Every test here checks an ordering or a guard: never retried.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { COPY_WARNING_MAX_AGE_MS, COPY_WARNING_NOTICE } from '../../src/vault/copy-warning.ts';
import { type CopyWarningRecord, type RecordStore, copyWarningKey, openRecordStore, recordKey } from '../../src/vault/record.ts';
import type { VaultOptions } from '../../src/vault/vault.ts';
import { APP_ID, Browser, ENV, type Google, HOUR, SCOPE, type Tab, google, login, makeConfig, persisted, readyTab, sleepReal, waitLauncher } from './harness.ts';

let g: Google;
const tabs: Tab[] = [];
beforeAll(async () => {
  g = await google();
});
afterEach(() => {
  for (const t of tabs.splice(0)) {
    t.close();
    t.browser.timers.dispose();
  }
});

interface Run {
  t: Tab;
  works: Promise<unknown>[];
}

async function tab(b: Browser, o: { sdk?: string; config?: ReturnType<typeof makeConfig>; more?: Partial<VaultOptions> } = {}): Promise<Run> {
  const works: Promise<unknown>[] = [];
  const t = await readyTab(b, { googleJwk: g.jwk, sdk: o.sdk ?? '0.6.0', ...(o.config ? { config: o.config } : {}), options: { ...o.more, earlyTrack: (w) => void works.push(w) } });
  tabs.push(t);
  return { t, works };
}

/** Waits until every piece of background work handed out so far has settled and no more starts (no fixed wait). */
async function idle(r: Run): Promise<void> {
  for (;;) {
    const n = r.works.length;
    await Promise.allSettled(r.works);
    await new Promise((res) => setTimeout(res, 0));
    if (r.works.length === n) return;
  }
}

const store = (b: Browser): Promise<RecordStore> => openRecordStore(b.idb);
const keys = async (b: Browser, prefix = ''): Promise<string[]> => (await (await store(b)).list(prefix)).map((e) => e.key).sort();
/** Any value: the vault never reads these kinds, so what is inside does not matter. */
const plant = async (b: Browser, key: string, value: unknown = { v: 1, t: 'saved-lines', savedAtMs: 1 }): Promise<void> => (await store(b)).put(key, value as never);
const warning = (sinceMs: number): CopyWarningRecord => ({ v: 1, t: 'copy-warning', sinceMs });
const owedKey = (id: string, app = APP_ID) => copyWarningKey(ENV.signer, app, SCOPE, id.padStart(32, '0'));

describe('never retried (D1009 decision 3): the saved copy and the “ask again” entry are gone', { retry: 0 }, () => {
  it('a vault start deletes every `own|` and `ask|` entry, whichever app wrote it, and nothing else', async () => {
    const b = new Browser();
    const mine = `own|${ENV.signer}|${APP_ID}|${SCOPE}|${'ab'.repeat(32)}`;
    const theirs = `own|${ENV.signer}|app_other|${SCOPE}|${'cd'.repeat(32)}`;
    const ask = `ask|${recordKey(ENV.signer, APP_ID, SCOPE, 0)}`;
    const otherAsk = 'ask|something-else';
    const kept = owedKey('1', 'app_other');
    for (const k of [mine, theirs, ask, otherAsk]) await plant(b, k);
    await (await store(b)).put(kept, warning(Math.floor(b.timers.now)));
    const r = await tab(b);
    await idle(r);
    expect(await keys(b, 'own|')).toEqual([]);
    expect(await keys(b, 'ask|')).toEqual([]);
    expect(await keys(b)).toEqual([kept]);
    // Nothing of them was shown, and the page was told nothing.
    expect(r.t.launcher.cards).toEqual([]);
    expect(r.t.events.filter((e) => e.event === 'ui')).toEqual([]);
  });

  it('a delete that fails is tried once more, then left for the next start; the vault starts all the same', async () => {
    const b = new Browser();
    await plant(b, 'own|x');
    const real = await store(b);
    let tries = 0;
    const flaky: RecordStore = { ...real, deleteAll: (prefix) => ((tries += 1), tries <= 3 ? Promise.reject(new Error('blocked')) : real.deleteAll(prefix)) };
    const r = await tab(b, { more: { openStore: () => Promise.resolve(flaky) } });
    await idle(r);
    // Two tries for `own|`, both failed; `ask|` failed once and then went through.
    expect(tries).toBe(4);
    expect(await keys(b, 'own|')).toEqual(['own|x']);
    expect(((await r.t.ready()) as { status: string }).status).toBe('logged_out');
    r.t.close();
    const next = await tab(b);
    await idle(next);
    expect(await keys(b, 'own|')).toEqual([]);
  });

  it('an app that keeps nothing on the device opens no store and deletes nothing', async () => {
    const b = new Browser();
    await plant(b, 'own|x');
    const r = await tab(b, { config: makeConfig({ settings: { persistence: 'none' } }) });
    await idle(r);
    expect(await keys(b)).toEqual(['own|x']);
  });

  it('a whole sign-in, a reload, a session that runs out and a sign-out write no `own|`, `ask|` or `copy|` entry, and the API is never asked whether the device was signed out', async () => {
    const b = new Browser();
    b.backend.serverNow = () => b.timers.now;
    const r = await tab(b);
    expect((await login(r.t, g)).reply.error).toBeUndefined();
    await persisted(r.t);
    await idle(r);
    const record = recordKey(ENV.signer, APP_ID, SCOPE, 0);
    const kinds = async () => [...new Set((await keys(b)).map((k) => k.split('|')[0]))].sort();
    expect(await keys(b)).toContain(record);
    for (const gone of ['own', 'ask', 'copy']) expect(await kinds()).not.toContain(gone);
    // A reload unlocks from the record; then the session runs out with the tab open.
    r.t.close();
    const again = await tab(b);
    expect(((await again.t.ready()) as { status: string }).status).toBe('logged_in');
    const revokes = () => b.backend.calls.filter((c) => c.path === '/v1/vault/revoke');
    const before = revokes().length;
    b.timers.advance(13 * HOUR);
    await again.t.waitUntil(() => again.t.events.some((e) => e.event === 'sessionExpired'), 'the session ran out');
    await idle(again);
    await sleepReal(20);
    // No question to the API (D996's asked with a counter no share can be at).
    expect(revokes().slice(before).filter((c) => (c.body as { counter?: number }).counter === Number.MAX_SAFE_INTEGER)).toEqual([]);
    for (const gone of ['own', 'ask', 'copy']) expect(await kinds()).not.toContain(gone);
    // A load after the record ran out, then a sign-in and a sign-out.
    again.t.close();
    const last = await tab(b);
    expect(((await last.t.ready()) as { status: string }).status).toBe('logged_out');
    expect((await login(last.t, g)).reply.error).toBeUndefined();
    await persisted(last.t);
    expect((await last.t.request('hana_logout')).error).toBeUndefined();
    await idle(last);
    for (const gone of ['own', 'ask', 'copy']) expect(await kinds()).not.toContain(gone);
    expect(revokes().filter((c) => (c.body as { counter?: number }).counter === Number.MAX_SAFE_INTEGER)).toEqual([]);
  });
});

describe('never retried (D997, D1009 decision 4): a copy warning an older vault left owed is still shown, for one release', { retry: 0 }, () => {
  const NOTICE = { state: 'copy-warning', heading: 'If you copied an address just now, don’t use it.' };
  const showsNothing = async (n: Run) => {
    await idle(n);
    await sleepReal(40);
    expect(n.t.launcher.label).toBeNull();
    expect(n.t.launcher.cards).toEqual([]);
    expect(n.t.events.filter((e) => e.event === 'ui')).toEqual([]);
  };

  for (const sdk of ['0.6.0', '0.7.0']) {
    it(`SDK ${sdk}: the notice at the next start, after \`ready\`, until it is tapped; no clock takes it away; the tap deletes the entry; a later start shows nothing`, async () => {
      const b = new Browser();
      const key = owedKey('a');
      await (await store(b)).put(key, warning(Math.floor(b.timers.now) - HOUR));
      const n = await tab(b, { sdk });
      expect(COPY_WARNING_NOTICE).toBe(NOTICE.heading);
      await waitLauncher(n.t, NOTICE.heading);
      expect(n.t.launcher.card).toEqual(NOTICE);
      expect(n.t.launcher.clickable).toBe(true);
      const names = n.t.events.map((e) => e.event);
      expect(names.indexOf('ready')).toBeGreaterThanOrEqual(0);
      expect(names.indexOf('ready')).toBeLessThan(names.indexOf('ui'));
      expect(n.t.events.filter((e) => e.event === 'ui').map((e) => e.data)).toEqual([{ launcher: 'show', label: NOTICE.heading }]);
      for (let k = 0; k < 60; k++) b.timers.advance(1_000);
      n.t.setVisibility('hidden');
      b.timers.advance(6 * HOUR);
      n.t.setVisibility('visible');
      await sleepReal(20);
      expect(n.t.launcher.card).toEqual(NOTICE);
      expect(await keys(b, 'copy|')).toEqual([key]);
      const opened = n.t.opened.length;
      n.t.launcher.click();
      await waitLauncher(n.t, null);
      expect(n.t.opened).toHaveLength(opened);
      await idle(n);
      expect(await keys(b, 'copy|')).toEqual([]);
      n.t.close();
      await showsNothing(await tab(b, { sdk }));
    });
  }

  it('several owed: one notice; the tap deletes them all', async () => {
    const b = new Browser();
    for (const id of ['a', 'b', 'c']) await (await store(b)).put(owedKey(id), warning(Math.floor(b.timers.now)));
    const n = await tab(b);
    await waitLauncher(n.t, NOTICE.heading);
    await idle(n);
    expect(n.t.launcher.cards).toEqual([NOTICE]);
    n.t.launcher.click();
    await waitLauncher(n.t, null);
    await idle(n);
    expect(await keys(b, 'copy|')).toEqual([]);
  });

  it(`the age limit: an entry older than ${COPY_WARNING_MAX_AGE_MS / 3_600_000} h is dropped unseen and deleted; a younger one is shown`, async () => {
    for (const [age, shown] of [
      [COPY_WARNING_MAX_AGE_MS - 60_000, true],
      [COPY_WARNING_MAX_AGE_MS + 60_000, false],
    ] as const) {
      const b = new Browser();
      const key = owedKey('a');
      await (await store(b)).put(key, warning(Math.floor(b.timers.now) - age));
      const n = await tab(b);
      if (shown) {
        await waitLauncher(n.t, NOTICE.heading);
        expect(await keys(b, 'copy|')).toEqual([key]);
      } else {
        await showsNothing(n);
        expect(await keys(b, 'copy|')).toEqual([]);
      }
    }
  });

  it('another app’s entry is not shown here and is left for that app', async () => {
    const b = new Browser();
    const theirs = owedKey('a', 'app_other');
    await (await store(b)).put(theirs, warning(Math.floor(b.timers.now)));
    await showsNothing(await tab(b));
    expect(await keys(b, 'copy|')).toEqual([theirs]);
  });

  it('the notice waits its turn: a sign-in started over it keeps it, and it is still there when the sign-in is done', async () => {
    const b = new Browser();
    const key = owedKey('a');
    await (await store(b)).put(key, warning(Math.floor(b.timers.now)));
    const n = await tab(b);
    await waitLauncher(n.t, NOTICE.heading);
    expect((await login(n.t, g)).reply.error).toBeUndefined();
    await persisted(n.t);
    expect(n.t.launcher.card).toEqual(NOTICE);
    expect((await n.t.request('hana_logout')).error).toBeUndefined();
    expect(n.t.launcher.card).toEqual(NOTICE);
    expect(await keys(b, 'copy|')).toEqual([key]);
  });
});
