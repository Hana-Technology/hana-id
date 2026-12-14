// The passkey removal burst alarm's counter (src/removal-alarm.ts, D1060): every level's edge (one below writes
// nothing, the level writes one event), the hour, day and week windows, a window's rollover, disputed cancels against
// plain ones, one event per level and window however many requests pass it, a failed write retried by the next count,
// a limiter that can't be reached, the levels read from the var (a bad one is the strict mainnet block), and an event
// that holds counts only. Each case counts in an object of its own and in weeks of its own (event ids are per window).
import { REMOVAL_ALARM_MAINNET, REMOVAL_ALARM_TESTNET, type RemovalAlarmLevels } from '@hana-id/env/removal-alarm';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { REMOVAL_BURST_KIND, countRemoval, levelsOf } from '../src/removal-alarm.ts';
import { limiter } from '../src/handlers.ts';
import { uid } from './helpers.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
type Json = Record<string, unknown>;

// Fixed 7-day windows start on a Thursday 00:00 UTC (the epoch's weekday); each case takes two fresh weeks.
let nextWeek = Math.ceil(Date.UTC(2031, 0, 1) / WEEK) * WEEK + Math.floor(Math.random() * 1000) * 2 * WEEK;
const freshWeek = (): number => {
  const w = nextWeek;
  nextWeek += 2 * WEEK;
  return w;
};

interface Case {
  subject: string;
  bindings: typeof env;
  request: (now: number) => Promise<string[]>;
  cancel: (now: number, disputed: boolean) => Promise<string[]>;
  /** This case's events (from `since`, its own weeks). */
  events: (from: number, to: number) => Promise<{ id: string; kind: string; org_id: unknown; app_id: unknown; scope_id: unknown; detail: Json }[]>;
}

function setup(levels: RemovalAlarmLevels | string | undefined, over: Partial<typeof env> = {}): Case {
  const subject = `removal-alarm-test:${uid()}`;
  const bindings = { ...env, ...(levels === undefined ? { REMOVAL_ALARM: undefined } : { REMOVAL_ALARM: typeof levels === 'string' ? levels : JSON.stringify(levels) }), ...over } as typeof env;
  const ctx = { requestId: 'r', endpoint: '/v1/link/retire' };
  return {
    subject,
    bindings,
    request: async (now) => (await countRemoval(bindings, { action: 'request', disputed: false, ...ctx }, now, subject)).written,
    cancel: async (now, disputed) => (await countRemoval(bindings, { action: 'cancel', disputed, ...ctx }, now, subject)).written,
    events: async (from, to) => {
      const { results } = await env.DB.prepare('SELECT id, kind, org_id, app_id, scope_id, detail_json FROM security_events WHERE kind = ?1 ORDER BY detected_at, id').bind(REMOVAL_BURST_KIND).all<Json>();
      return results
        .map((r) => ({ id: r.id as string, kind: r.kind as string, org_id: r.org_id, app_id: r.app_id, scope_id: r.scope_id, detail: JSON.parse(r.detail_json as string) as Json }))
        .filter((e) => (e.detail.windowStart as number) >= from && (e.detail.windowStart as number) < to);
    },
  };
}

/** `n` requests a minute apart from `at`; the names each one wrote. */
async function requests(c: Case, at: number, n: number, gapMs = 60_000): Promise<string[][]> {
  const out: string[][] = [];
  for (let i = 0; i < n; i++) out.push(await c.request(at + i * gapMs));
  return out;
}

describe('requests: the levels and their windows', () => {
  it('testnet: the 9th request in an hour writes nothing, the 10th one warning, the 29th nothing more, the 30th the hour alarm and the day warning; nothing after', async () => {
    const c = setup(REMOVAL_ALARM_TESTNET);
    const w = freshWeek();
    const written = await requests(c, w, 40, 30_000);
    expect(written.slice(0, 9).flat()).toEqual([]);
    expect(written[9]).toEqual(['requests:warn:hour']);
    expect(written.slice(10, 29).flat()).toEqual([]);
    expect(written[29]!.sort()).toEqual(['requests:alarm:hour', 'requests:warn:day']);
    expect(written.slice(30).flat()).toEqual([]);
    const events = await c.events(w, w + WEEK);
    expect(events.map((e) => [e.detail.level, e.detail.window, e.detail.threshold, e.detail.windowStart]).sort()).toEqual([
      ['alarm', 'hour', 30, w],
      ['warn', 'day', 30, w],
      ['warn', 'hour', 10, w],
    ]);
    // The env-wide count belongs to no org, app or scope: the feed sends it to the security alias alone.
    for (const e of events) expect([e.org_id, e.app_id, e.scope_id]).toEqual([null, null, null]);
    expect(events.find((e) => e.detail.threshold === 10)!.detail).toEqual({ counter: 'requests', level: 'warn', window: 'hour', windowStart: w, windowMs: HOUR, threshold: 10, count: 10, source: 'api_relay', requests: { hour: 10, day: 10, week: 10 }, cancels: { hour: 0, day: 0 }, disputedCancels: { day: 0 } });
    expect(events.find((e) => e.detail.threshold === 30 && e.detail.window === 'hour')!.detail.requests).toEqual({ hour: 30, day: 30, week: 30 });
  });

  it('testnet day warning (the Tech Lead, 2026-12-14): 29 in a UTC day writes nothing, the 30th one warning, once for the day', async () => {
    const c = setup(REMOVAL_ALARM_TESTNET);
    const w = freshWeek();
    // 5 an hour, evenly (no hour level reached), for 8 hours: 40 in the day.
    const all: string[][] = [];
    for (let h = 0; h < 8; h++) all.push(...(await requests(c, w + h * HOUR, 5, 12 * 60_000)));
    expect(all.slice(0, 29).flat()).toEqual([]);
    expect(all[29]).toEqual(['requests:warn:day']);
    expect(all.slice(30).flat()).toEqual([]);
    const events = await c.events(w, w + WEEK);
    expect(events.map((e) => [e.detail.level, e.detail.window, e.detail.windowStart, e.detail.count])).toEqual([['warn', 'day', w, 30]]);
  });

  it('testnet day warning across UTC midnight, on the sliding sum: 29.96 writes nothing, 30.75 one warning, in the new day', async () => {
    const c = setup(REMOVAL_ALARM_TESTNET);
    const w = freshWeek();
    // 25 in the day's last 5 hours (5 an hour, 12 minutes apart: no hour level), then 12 minutes apart from 00:00.
    for (let h = 19; h < 24; h++) expect((await requests(c, w + h * HOUR, 5, 12 * 60_000)).flat()).toEqual([]);
    const next = await requests(c, w + DAY, 10, 12 * 60_000);
    // The k-th of the new day (at 12·k minutes): k + 1 + 25 × (1 − 12·k / 1440). k = 5: 29.96, nothing; k = 6: 30.75.
    expect(next.slice(0, 6).flat()).toEqual([]);
    expect(next[6]).toEqual(['requests:warn:day']);
    expect(next.slice(7).flat()).toEqual([]);
    const days = (await c.events(w, w + WEEK)).filter((x) => x.detail.window === 'day');
    expect(days.map((e) => [e.detail.level, e.detail.windowStart, e.detail.threshold, e.detail.count, (e.detail.requests as Json).day])).toEqual([['warn', w + DAY, 30, 30, 7]]);
  });

  it('a drip under the hour levels: 8 an hour, evenly, writes no hour event; the day warning at its 30th, the day alarm at its 100th', async () => {
    const c = setup(REMOVAL_ALARM_TESTNET);
    const w = freshWeek();
    const all: string[][] = [];
    for (let h = 0; h < 13; h++) all.push(...(await requests(c, w + h * HOUR, 8, 450_000)));
    // 104 requests: no hour level; the 30th warns for the day, the 100th alarms for it.
    expect(all.flat().filter((n) => n.endsWith(':hour'))).toEqual([]);
    expect(all[29]).toEqual(['requests:warn:day']);
    expect(all[99]).toEqual(['requests:alarm:day']);
    expect(all.flat()).toHaveLength(2);
    const e = (await c.events(w, w + WEEK)).find((x) => x.detail.level === 'alarm')!;
    expect(e.detail).toMatchObject({ counter: 'requests', level: 'alarm', window: 'day', windowStart: w, windowMs: DAY, threshold: 100, count: 100, requests: { hour: 4, day: 100, week: 100 } });
  });

  it('mainnet: warning at 5 an hour or 20 a day, alarm at 20 an hour, 50 a day or 150 in the week; a slow drip trips only the day and week levels', async () => {
    const c = setup(REMOVAL_ALARM_MAINNET);
    const w = freshWeek();
    const all: string[][] = [];
    // 3 an hour, evenly, 8 hours a day, for 7 days: 24 a day, 168 in the week, the hour levels never reached.
    for (let d = 0; d < 7; d++) for (let h = 0; h < 8; h++) all.push(...(await requests(c, w + d * DAY + h * HOUR, 3, 20 * 60_000)));
    const flat = all.flat();
    expect(flat.filter((n) => n.endsWith(':hour'))).toEqual([]);
    // Each day warns once (7 events; from day 1 on early, the sliding sum carrying the day before); 50 a day is never
    // reached; the 150th of the week alarms once.
    expect(flat.filter((n) => n === 'requests:warn:day')).toHaveLength(7);
    expect(flat.filter((n) => n === 'requests:alarm:day')).toEqual([]);
    expect(flat.filter((n) => n === 'requests:alarm:week')).toEqual(['requests:alarm:week']);
    expect(all.findIndex((x) => x.includes('requests:alarm:week'))).toBe(149);
    const events = await c.events(w, w + WEEK);
    expect(events.filter((e) => e.detail.window === 'week').map((e) => [e.detail.level, e.detail.threshold, e.detail.windowStart, (e.detail.requests as Json).week])).toEqual([['alarm', 150, w, 150]]);
    expect(new Set(events.filter((e) => e.detail.window === 'day').map((e) => e.detail.windowStart)).size).toBe(7);
  });

  it('mainnet: 5 in an hour warns, 20 in that hour alarms (and the 20th of the day warns on the same request)', async () => {
    const c = setup(REMOVAL_ALARM_MAINNET);
    const w = freshWeek();
    const written = await requests(c, w, 20, 10_000);
    expect(written.slice(0, 4).flat()).toEqual([]);
    expect(written[4]).toEqual(['requests:warn:hour']);
    expect(written[19]!.sort()).toEqual(['requests:alarm:hour', 'requests:warn:day']);
  });

  it('straddling an hour: 29 at the end of one and 29 at the start of the next reach the alarm (review of PR 390)', async () => {
    const c = setup(REMOVAL_ALARM_TESTNET);
    const w = freshWeek();
    const end = await requests(c, w + HOUR - 29_000, 29, 1000);
    expect(end.flat().filter((n) => n === 'requests:alarm:hour')).toEqual([]);
    const start = await requests(c, w + HOUR, 29, 1000);
    // The first of the new hour: 1 + 29 × (almost all of the hour left) ≥ 30.
    expect(start[0]).toContain('requests:alarm:hour');
    const alarm = (await c.events(w, w + WEEK)).filter((e) => e.detail.level === 'alarm' && e.detail.window === 'hour');
    expect(alarm.map((e) => e.detail.windowStart)).toEqual([w + HOUR]);
  });

  it('straddling UTC midnight: 99 before and 99 after reach the day alarm', async () => {
    const c = setup({ requests: { warn: { hour: 1_000 }, alarm: { day: 100 } }, disputedCancels: { warn: 3, alarm: 10 } });
    const w = freshWeek();
    expect((await requests(c, w + DAY - 99_000, 99, 1000)).flat()).toEqual([]);
    const after = await requests(c, w + DAY, 99, 1000);
    expect(after[0]).toEqual(['requests:alarm:day']);
    expect(after.slice(1).flat()).toEqual([]);
    expect((await c.events(w, w + WEEK)).map((e) => e.detail.windowStart)).toEqual([w + DAY]);
  });

  it('a quiet previous window weighs only its share: 29 early in one hour and 1 near the end of the next stay under 30', async () => {
    const c = setup(REMOVAL_ALARM_TESTNET);
    const w = freshWeek();
    await requests(c, w, 9, 1000);
    expect(await c.request(w + 2 * HOUR - 60_000)).toEqual([]);
  });

  it('rollover: after a quiet hour a new hour counts from zero; a burst going on into the next hour is reported again in it', async () => {
    const c = setup(REMOVAL_ALARM_TESTNET);
    const w = freshWeek();
    expect((await requests(c, w, 10)).flat()).toEqual(['requests:warn:hour']);
    // Hour 1 empty; hour 2 starts from zero: its 10th warns, with a window of its own.
    const later = await requests(c, w + 2 * HOUR, 10);
    expect(later.slice(0, 9).flat()).toEqual([]);
    expect(later[9]).toEqual(['requests:warn:hour']);
    // Hour 3, straight after hour 2's burst: the sliding sum reaches 10 at its first request.
    expect(await c.request(w + 3 * HOUR)).toEqual(['requests:warn:hour']);
    const events = (await c.events(w, w + WEEK)).filter((e) => e.detail.window === 'hour');
    expect(events.map((e) => [e.detail.windowStart, (e.detail.requests as Json).hour])).toEqual([
      [w, 10],
      [w + 2 * HOUR, 10],
      [w + 3 * HOUR, 1],
    ]);
    expect(new Set(events.map((e) => e.id)).size).toBe(3);
  });

  it('rollover of a day and a week: a later UTC day and the next week count from zero', async () => {
    const c = setup({ requests: { warn: { day: 3 }, alarm: { week: 5 } }, disputedCancels: { warn: 1, alarm: 2 } });
    const w = freshWeek();
    // Day 0: 3 (warn day). Day 1, late (the day before weighs 1/24): 2, the week reaches 5 (alarm). Day 2, late: 1.
    expect((await requests(c, w, 3)).flat()).toEqual(['requests:warn:day']);
    expect((await requests(c, w + DAY + 23 * HOUR, 2)).flat()).toEqual(['requests:alarm:week']);
    expect((await requests(c, w + 2 * DAY + 23 * HOUR, 1)).flat()).toEqual([]);
    // The next week's last day (the week before weighs under 1/7, the day before is empty): 3 warn the day, 4 stay
    // under the week's 5.
    expect((await requests(c, w + WEEK + 6 * DAY + HOUR, 3)).flat()).toEqual(['requests:warn:day']);
    expect((await requests(c, w + WEEK + 6 * DAY + 2 * HOUR, 1)).flat()).toEqual([]);
    const events = await c.events(w, w + 2 * WEEK);
    expect(events.map((e) => [e.detail.level, e.detail.window, e.detail.windowStart])).toEqual([
      ['warn', 'day', w],
      ['alarm', 'week', w],
      ['warn', 'day', w + WEEK + 6 * DAY],
    ]);
  });

  it('a level of 1: the first request writes it', async () => {
    const c = setup({ requests: { warn: { hour: 1 }, alarm: { hour: 2 } }, disputedCancels: { warn: 1, alarm: 2 } });
    const w = freshWeek();
    expect(await c.request(w)).toEqual(['requests:warn:hour']);
    expect(await c.request(w + 1)).toEqual(['requests:alarm:hour']);
    expect(await c.request(w + 2)).toEqual([]);
  });

  it('the window is the limiter’s, not the request’s start: a request begun at hh:59:59 and counted in the next hour writes that hour’s event (review of PR 390, HIGH)', async () => {
    const c = setup({ requests: { warn: { hour: 3 }, alarm: { hour: 1_000 } }, disputedCancels: { warn: 1, alarm: 2 } });
    const w = freshWeek();
    expect((await requests(c, w + 10 * 60_000, 3)).flat()).toEqual(['requests:warn:hour']);
    // The object's clock moves into the next hour (another request's time), then a request that began in hour w is counted.
    await limiter(c.bindings, c.subject).count([], w + HOUR + 1000);
    expect(await c.request(w + HOUR - 1000)).toEqual(['requests:warn:hour']);
    const events = await c.events(w, w + WEEK);
    expect(events.map((e) => e.detail.windowStart)).toEqual([w, w + HOUR]);
    // Marked for the hour it was judged in (w + HOUR), and only that one: the next hour is not silenced.
    expect(await c.request(w + HOUR + 2000)).toEqual([]);
    expect(await c.request(w + 3 * HOUR)).toEqual([]);
    expect((await requests(c, w + 3 * HOUR + 1000, 2)).flat()).toEqual(['requests:warn:hour']);
  });
});

describe('cancels', () => {
  it('cancels by the sign-in that asked are counted and never alarm, however many; disputed ones warn at 3 and alarm at 10 in a UTC day', async () => {
    const c = setup(REMOVAL_ALARM_TESTNET);
    const w = freshWeek();
    for (let i = 0; i < 50; i++) expect(await c.cancel(w + i * 1000, false)).toEqual([]);
    const disputed: string[][] = [];
    for (let i = 0; i < 12; i++) disputed.push(await c.cancel(w + HOUR + i * 1000, true));
    expect(disputed.slice(0, 2).flat()).toEqual([]);
    expect(disputed[2]).toEqual(['disputed:warn:day']);
    expect(disputed.slice(3, 9).flat()).toEqual([]);
    expect(disputed[9]).toEqual(['disputed:alarm:day']);
    expect(disputed.slice(10).flat()).toEqual([]);
    const events = await c.events(w, w + WEEK);
    expect(events.map((e) => [e.detail.counter, e.detail.level, e.detail.window, e.detail.threshold])).toEqual([
      ['disputed_cancels', 'warn', 'day', 3],
      ['disputed_cancels', 'alarm', 'day', 10],
    ]);
    // A disputed cancel is a cancel too; cancels never count as requests.
    expect(events[1]!.detail).toMatchObject({ requests: { hour: 0, day: 0, week: 0 }, cancels: { hour: 10, day: 60 }, disputedCancels: { day: 10 } });
  });

  it('a later UTC day’s disputed cancels count from zero', async () => {
    const c = setup(REMOVAL_ALARM_TESTNET);
    const w = freshWeek();
    for (let i = 0; i < 3; i++) await c.cancel(w + i, true);
    // Day 1 empty; day 2 from zero.
    expect(await c.cancel(w + 2 * DAY, true)).toEqual([]);
    expect(await c.cancel(w + 2 * DAY + 1, true)).toEqual([]);
    expect(await c.cancel(w + 2 * DAY + 2, true)).toEqual(['disputed:warn:day']);
    expect((await c.events(w, w + WEEK)).map((e) => e.detail.windowStart)).toEqual([w, w + 2 * DAY]);
  });

  it('disputed cancels straddling UTC midnight: 9 before and 9 after reach the alarm of 10', async () => {
    const c = setup(REMOVAL_ALARM_TESTNET);
    const w = freshWeek();
    const before = [];
    for (let i = 0; i < 9; i++) before.push(await c.cancel(w + DAY - 9_000 + i * 1000, true));
    expect(before.flat()).toEqual(['disputed:warn:day']);
    const after = [];
    for (let i = 0; i < 9; i++) after.push(await c.cancel(w + DAY + i * 1000, true));
    expect(after[0]!.sort()).toEqual(['disputed:alarm:day', 'disputed:warn:day']);
    expect(after.slice(1).flat()).toEqual([]);
    expect((await c.events(w, w + WEEK)).filter((e) => e.detail.level === 'alarm').map((e) => e.detail.windowStart)).toEqual([w + DAY]);
  });

  it('requests and cancels share nothing: cancels never bring the requests to a level', async () => {
    const c = setup(REMOVAL_ALARM_TESTNET);
    const w = freshWeek();
    for (let i = 0; i < 9; i++) await c.request(w + i);
    for (let i = 0; i < 20; i++) expect(await c.cancel(w + 100 + i, false)).toEqual([]);
    expect(await c.request(w + 200)).toEqual(['requests:warn:hour']);
  });
});

describe('once per window, and failures', () => {
  it('a failed write is not marked: the next count past the level writes it, once; nothing more after', async () => {
    let fail = true;
    const db = { prepare: (q: string) => (fail && q.startsWith('INSERT INTO security_events') ? { bind: () => ({ run: () => Promise.reject(new Error('d1 down')) }) } : env.DB.prepare(q)) } as unknown as D1Database;
    const c = setup(REMOVAL_ALARM_TESTNET, { DB: db });
    const w = freshWeek();
    const first = await requests(c, w, 10);
    expect(first.flat()).toEqual([]);
    expect(await c.events(w, w + WEEK)).toEqual([]);
    fail = false;
    expect(await c.request(w + HOUR / 2)).toEqual(['requests:warn:hour']);
    expect((await requests(c, w + HOUR / 2 + 1, 5)).flat()).toEqual([]);
    const events = (await c.events(w, w + WEEK)).filter((e) => e.detail.counter === 'requests');
    expect(events).toHaveLength(1);
    expect(events[0]!.detail.requests).toEqual({ hour: 11, day: 11, week: 11 });
  });

  it('a level’s event that can’t be written fails loud: one `unavailable` event for the hour, however many fail', async () => {
    // Only the level's own row fails (its id names the requests counter); the `unavailable` row goes through.
    const db = {
      prepare: (q: string) => {
        const real = env.DB.prepare(q);
        if (!q.startsWith('INSERT INTO security_events')) return real;
        return { bind: (...a: unknown[]) => (a.some((x) => typeof x === 'string' && x.includes('"counter":"requests"')) ? { run: () => Promise.reject(new Error('d1 down')) } : real.bind(...a)) };
      },
    } as unknown as D1Database;
    const c = setup(REMOVAL_ALARM_TESTNET, { DB: db });
    const w = freshWeek();
    await requests(c, w, 15, 1000);
    const events = await c.events(w, w + WEEK);
    expect(events.map((e) => [e.detail.counter, e.detail.level, e.detail.window, e.detail.windowStart, e.detail.reason])).toEqual([['unavailable', 'alarm', 'hour', w, 'event_write_failed']]);
    expect([events[0]!.org_id, events[0]!.app_id, events[0]!.scope_id]).toEqual([null, null, null]);
  });

  it('the same event written twice (a marker lost) stays one row: its id is the window’s', async () => {
    const c = setup(REMOVAL_ALARM_TESTNET);
    const w = freshWeek();
    await requests(c, w, 10);
    // A second object (as if the marker were lost) crossing the same level in the same hour writes no second row.
    const again = setup(REMOVAL_ALARM_TESTNET);
    expect((await requests(again, w, 10)).flat()).toEqual(['requests:warn:hour']);
    expect(await c.events(w, w + WEEK)).toHaveLength(1);
  });

  it('a limiter that can’t be reached counts nothing and never throws', async () => {
    const ns = { idFromName: (n: string) => n, get: () => ({ tally: () => Promise.reject(new Error('do down')) }) } as unknown as typeof env.RATE_LIMITER;
    const c = setup(REMOVAL_ALARM_TESTNET, { RATE_LIMITER: ns });
    const w = freshWeek();
    expect(await countRemoval(c.bindings, { action: 'request', disputed: false, requestId: 'r', endpoint: '/v1/link/retire' }, w, c.subject)).toEqual({ counted: false, written: [] });
    expect(await countRemoval(c.bindings, { action: 'cancel', disputed: true, requestId: 'r', endpoint: '/v1/link/retire/cancel' }, w, c.subject)).toEqual({ counted: false, written: [] });
    // It fails loud: one `unavailable` event for the hour (to the alias: no org), however many removals came.
    const events = await c.events(w, w + WEEK);
    expect(events.map((e) => e.detail)).toEqual([{ counter: 'unavailable', level: 'alarm', window: 'hour', windowStart: w, windowMs: HOUR, reason: 'limiter_unavailable', source: 'api_relay', note: 'The passkey removal alarm could not count. Removals may go unseen until it works again.' }]);
    expect([events[0]!.org_id, events[0]!.app_id, events[0]!.scope_id]).toEqual([null, null, null]);
    // The next hour gets one of its own.
    await countRemoval(c.bindings, { action: 'request', disputed: false, requestId: 'r', endpoint: '/v1/link/retire' }, w + HOUR, c.subject);
    expect((await c.events(w, w + WEEK)).map((e) => e.detail.windowStart)).toEqual([w, w + HOUR]);
  });

  it('a level set mid-window judges the whole window: requests counted before it still count', async () => {
    const c = setup({ requests: { warn: { hour: 100 }, alarm: { hour: 200 } }, disputedCancels: { warn: 1, alarm: 2 } });
    const w = freshWeek();
    expect((await requests(c, w, 6)).flat()).toEqual([]);
    // A redeploy lowers the warning to 5: the 7th request of the hour is past it, and writes it once.
    const lower = setup({ requests: { warn: { hour: 5 }, alarm: { hour: 200 } }, disputedCancels: { warn: 1, alarm: 2 } });
    expect(await countRemoval(lower.bindings, { action: 'request', disputed: false, requestId: 'r', endpoint: '/v1/link/retire' }, w + 10 * 60_000, c.subject)).toEqual({ counted: true, written: ['requests:warn:hour'] });
    expect(await countRemoval(lower.bindings, { action: 'request', disputed: false, requestId: 'r', endpoint: '/v1/link/retire' }, w + 11 * 60_000, c.subject)).toEqual({ counted: true, written: [] });
  });
});

describe('the levels', () => {
  it('read from REMOVAL_ALARM; absent or unreadable, the strict mainnet block (the 5th request in an hour warns), never off', async () => {
    for (const bad of [undefined, 'not json', '{}', JSON.stringify({ ...REMOVAL_ALARM_TESTNET, disputedCancels: { warn: 0, alarm: 1 } }), JSON.stringify({ ...REMOVAL_ALARM_TESTNET, extra: 1 })]) {
      const c = setup(bad);
      const w = freshWeek();
      const written = await requests(c, w, 5);
      expect(written.slice(0, 4).flat(), String(bad)).toEqual([]);
      expect(written[4], String(bad)).toEqual(['requests:warn:hour']);
    }
  });

  it('each level reads its counter and is reached at its own count; only the levels set are read', () => {
    const short = (l: RemovalAlarmLevels) => {
      const v = levelsOf(l);
      return [...v.requests, ...v.disputed].map((x) => [x.name, x.counter, x.at]);
    };
    expect(short(REMOVAL_ALARM_TESTNET)).toEqual([
      ['requests:warn:hour', 'requests:hour', 10],
      ['requests:warn:day', 'requests:day', 30],
      ['requests:alarm:hour', 'requests:hour', 30],
      ['requests:alarm:day', 'requests:day', 100],
      ['disputed:warn:day', 'disputed:day', 3],
      ['disputed:alarm:day', 'disputed:day', 10],
    ]);
    expect(short(REMOVAL_ALARM_MAINNET)).toEqual([
      ['requests:warn:hour', 'requests:hour', 5],
      ['requests:warn:day', 'requests:day', 20],
      ['requests:alarm:hour', 'requests:hour', 20],
      ['requests:alarm:day', 'requests:day', 50],
      ['requests:alarm:week', 'requests:week', 150],
      ['disputed:warn:day', 'disputed:day', 2],
      ['disputed:alarm:day', 'disputed:day', 5],
    ]);
  });

  it('an event holds counts only: no hex key, no sub, no path, no address', async () => {
    const c = setup(REMOVAL_ALARM_TESTNET);
    const w = freshWeek();
    await requests(c, w, 10);
    for (let i = 0; i < 3; i++) await c.cancel(w + 1000 + i, true);
    const events = await c.events(w, w + WEEK);
    expect(events).toHaveLength(2);
    for (const e of events) {
      const text = JSON.stringify(e.detail);
      expect(text).not.toMatch(/[0-9a-f]{32}|#|0x|passkey|google|email|sub/iu);
      expect(Object.keys(e.detail).sort()).toEqual(['cancels', 'count', 'counter', 'disputedCancels', 'level', 'requests', 'source', 'threshold', 'window', 'windowMs', 'windowStart']);
    }
  });
});
