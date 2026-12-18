// GET /v1/app answers apply in the order their reads were sent (send order, never the clock): two reads sent in the
// same tick of a coarse or unchanged performance.now() are still ordered, so the older one landing later never wins.
// Every test here checks an ordering: never retried.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Browser, type Google, type Tab, google, readyTab, sleepReal } from './harness.ts';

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

/** What the older-sent read says: every switch on, another app on the wallet. */
const OLD = Object.freeze({ instantSignin: true, earlyAddresses: true, otherApps: { count: 1, names: ['Other app'] } });
/** What the newer-sent read says: every switch off, the app alone. */
const NEW = Object.freeze({ instantSignin: true, earlyAddresses: false, earlyClose: false, lateMatch: false, otherApps: { count: 0, names: [] } });

interface Vault {
  readApp(): Promise<unknown>;
  earlyRead: { on: boolean; seq: number } | null;
  earlyCloseRead: { on: boolean; seq: number } | null;
  lateMatchRead: { on: boolean; seq: number } | null;
  labels: { seq: number } | null;
  otherApps: { apps: { count: number }; seq: number } | null;
  appReadSeq: number;
}
const v = (t: Tab) => t.vault as unknown as Vault;

/** A ready tab with a fake monotonic clock that never moves unless the test moves it, its first read landed. */
async function quietTab(): Promise<Tab> {
  const b = new Browser();
  b.backend.app = { ...b.backend.app, ...OLD };
  const t = await readyTab(b, { googleJwk: g.jwk, fakePerf: true });
  tabs.push(t);
  await t.waitUntil(() => b.backend.count('/v1/app') >= 1, 'the first read');
  await sleepReal(20);
  return t;
}

/**
 * Sends two GET /v1/app reads in the same tick (neither clock moves between them) and lands them in `order`
 * ('reversed': the newer-sent first). The older-sent one says OLD, the newer-sent one NEW. Returns the newer's send order.
 */
async function twoReadsOneTick(t: Tab, order: 'reversed' | 'as-sent'): Promise<number> {
  const b = t.browser;
  const held: ((r: Response | undefined) => void)[] = [];
  b.backend.overrides.set('/v1/app', () => new Promise<Response | undefined>((r) => held.push(r)));
  const perf = b.timers.perf;
  const now = b.timers.now;
  const older = v(t).readApp();
  const newer = v(t).readApp();
  const newerSeq = v(t).appReadSeq;
  expect([b.timers.perf, b.timers.now]).toEqual([perf, now]);
  await t.waitUntil(() => held.length === 2, 'both reads');
  b.backend.overrides.delete('/v1/app');
  const land = async (i: 0 | 1, p: Promise<unknown>) => {
    b.backend.app = { ...b.backend.app, ...(i === 0 ? OLD : NEW) };
    held[i]!(undefined);
    await p;
  };
  if (order === 'reversed') {
    await land(1, newer);
    await land(0, older);
  } else {
    await land(0, older);
    await land(1, newer);
  }
  return newerSeq;
}

const SWITCHES = [
  ['instant sign-in (earlyRead)', (t: Tab) => v(t).earlyRead],
  ['early close (earlyCloseRead)', (t: Tab) => v(t).earlyCloseRead],
  ['sign-in step 4 (lateMatchRead)', (t: Tab) => v(t).lateMatchRead],
] as const;

describe('GET /v1/app answers by send order (never retried)', { retry: 0 }, () => {
  for (const [name, read] of SWITCHES) {
    it(`${name}: two reads in one tick, the newer-sent landing first: the newer-sent one's "off" stays`, async () => {
      const t = await quietTab();
      expect(read(t)?.on).toBe(true);
      const seq = await twoReadsOneTick(t, 'reversed');
      expect(read(t)).toEqual(expect.objectContaining({ on: false, seq }));
    });

    it(`${name}: two reads in one tick, landing as sent: the newer-sent one's "off" stays`, async () => {
      const t = await quietTab();
      const seq = await twoReadsOneTick(t, 'as-sent');
      expect(read(t)).toEqual(expect.objectContaining({ on: false, seq }));
    });
  }

  it('partner labels and other apps: two reads in one tick, the newer-sent landing first: the newer-sent one is kept', async () => {
    const t = await quietTab();
    expect(v(t).otherApps?.apps.count).toBe(1);
    const seq = await twoReadsOneTick(t, 'reversed');
    expect(v(t).labels?.seq).toBe(seq);
    expect(v(t).otherApps).toEqual({ apps: { count: 0, names: [] }, seq });
  });

  it('the consent: a read sent in the same tick as a newer one, landing later, is not applied', async () => {
    const t = await quietTab();
    const vault = t.vault as unknown as {
      applyServedConsent(app: unknown, id: string | null, at: number, sent: number, seq: number): void;
      consentRead: { status: string; seq?: number } | null;
    };
    const id = 'ab'.repeat(16);
    vault.applyServedConsent({ consent: 'revoked' }, id, 1, 5, 8);
    vault.applyServedConsent({ consent: 'active' }, id, 1, 5, 7);
    expect(vault.consentRead).toEqual(expect.objectContaining({ status: 'revoked', seq: 8 }));
    // A read sent later on the clock still wins, whatever its order.
    vault.applyServedConsent({ consent: 'idle' }, id, 1, 6, 9);
    expect(vault.consentRead?.status).toBe('idle');
    // A register's answer (no send order) in the same tick as a read: as before, the one that lands later.
    const kept = vault.consentRead!;
    kept.status = 'active';
    delete kept.seq;
    vault.applyServedConsent({ consent: 'revoked' }, id, 1, 6, 10);
    expect(vault.consentRead?.status).toBe('revoked');
  });
});
