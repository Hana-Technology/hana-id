// The suite's clocks (src/clock-offset.ts, src/server/stack-clock.ts) and the stack's CoinGecko (google-backend.ts
// `coingeckoAnswer`), which keep the mainnet demo's specs independent of today's date.
import { MAINNET_DEMO_PRICE_BOUNDS } from '@hana-id/core/mainnet-demo-prices';
import { beforeAll, describe, expect, it } from 'vitest';
import { CLOCK_HEADER, MAX_CLOCK_OFFSET_MS, applyFakeDate, parseClockOffset, runClockOffsetMs } from '../src/clock-offset.ts';
import { COINGECKO_STUB_USD, coingeckoAnswer } from '../src/server/google-backend.ts';
import { installClockPropagation, installStackClock, pinnedClockOffset, stackNow, withRequestClock } from '../src/server/stack-clock.ts';

const DAY = 86_400_000;

describe('clock offsets', () => {
  it('parses whole ms within ±400 days, and nothing else', () => {
    expect(parseClockOffset('0')).toBe(0);
    expect(parseClockOffset('-86400000')).toBe(-DAY);
    expect(parseClockOffset(String(MAX_CLOCK_OFFSET_MS))).toBe(MAX_CLOCK_OFFSET_MS);
    for (const v of ['', ' 1', '1.5', '1e3', '0x10', String(MAX_CLOCK_OFFSET_MS + 1), '99999999999', undefined, 5]) expect(parseClockOffset(v)).toBeNull();
  });

  it("the run's offset: 0 unset; a malformed one throws rather than run on real time", () => {
    expect(runClockOffsetMs({})).toBe(0);
    expect(runClockOffsetMs({ HANA_E2E_CLOCK_OFFSET_MS: '1234' })).toBe(1234);
    expect(() => runClockOffsetMs({ HANA_E2E_CLOCK_OFFSET_MS: 'soon' })).toThrow(/HANA_E2E_CLOCK_OFFSET_MS/u);
  });

  it('HANA_E2E_FAKE_DATE becomes one offset, set once (a worker re-loading the config keeps the runner’s)', () => {
    const real = Date.UTC(2026, 11, 14);
    const env: Record<string, string | undefined> = { HANA_E2E_FAKE_DATE: '2026-12-22' };
    applyFakeDate(env, real);
    expect(env.HANA_E2E_CLOCK_OFFSET_MS).toBe(String(8 * DAY));
    applyFakeDate(env, real + 5_000);
    expect(env.HANA_E2E_CLOCK_OFFSET_MS).toBe(String(8 * DAY));
    const none: Record<string, string | undefined> = {};
    applyFakeDate(none, real);
    expect(none.HANA_E2E_CLOCK_OFFSET_MS).toBeUndefined();
    expect(() => applyFakeDate({ HANA_E2E_FAKE_DATE: 'next tuesday' }, real)).toThrow(/HANA_E2E_FAKE_DATE/u);
    expect(() => applyFakeDate({ HANA_E2E_FAKE_DATE: '2030-01-01' }, real)).toThrow(/days away/u);
  });
});

describe('the stack clock', () => {
  beforeAll(() => {
    installStackClock({});
    installClockPropagation();
  });

  const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(5_000);

  it('a request with the header runs on its offset, through its awaits and timers; one without, on the run’s', async () => {
    const real = performance.timeOrigin + performance.now();
    const pinned = new Request('http://127.0.0.1:1/x', { headers: { [CLOCK_HEADER]: String(-30 * DAY), 'x-other': 'kept' } });
    const seen = await withRequestClock(pinned, async (r) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      const later = await new Promise<number>((resolve) => setTimeout(() => resolve(Date.now()), 5));
      return { header: r.headers.get(CLOCK_HEADER), other: r.headers.get('x-other'), offset: pinnedClockOffset(), now: Date.now(), date: new Date().getTime(), later };
    });
    expect(seen.header).toBeNull();
    expect(seen.other).toBe('kept');
    expect(seen.offset).toBe(-30 * DAY);
    near(seen.now, real - 30 * DAY);
    near(seen.date, real - 30 * DAY);
    near(seen.later, real - 30 * DAY);
    expect(pinnedClockOffset()).toBeUndefined();
    near(Date.now(), real);
    near(stackNow(), real);
  });

  it('a malformed header is dropped and ignored', async () => {
    const r = new Request('http://127.0.0.1:1/x', { headers: { [CLOCK_HEADER]: 'tomorrow' } });
    expect(await withRequestClock(r, (s) => ({ header: s.headers.get(CLOCK_HEADER), offset: pinnedClockOffset() }))).toEqual({ header: null, offset: undefined });
  });

  it('a body survives the header’s removal', async () => {
    const r = new Request('http://127.0.0.1:1/x', { method: 'POST', body: '{"a":1}', headers: { [CLOCK_HEADER]: '1000', 'content-type': 'application/json' } });
    expect(await withRequestClock(r, (s) => s.text())).toBe('{"a":1}');
  });

  it('CoinGecko answers live prices updated now that the API reads as the fixed table, and is down for a pinned request', async () => {
    const { bookFromCoinGecko } = (await import(new URL('../../api/src/mainnet-demo-prices.ts', import.meta.url).href)) as {
      bookFromCoinGecko(body: Record<string, unknown>, nowMs: number): { atMs: number; assets: Record<string, { usdMicros: string; source: string }> } | null;
    };
    const res = coingeckoAnswer();
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, { usd: number; last_updated_at: number }>;
    expect(Object.keys(body).sort()).toEqual(Object.keys(COINGECKO_STUB_USD).sort());
    for (const row of Object.values(body)) near(row.last_updated_at * 1000, Date.now());
    const book = bookFromCoinGecko(body, Date.now());
    expect(book).not.toBeNull();
    for (const [asset, { ceilingUsdMicros }] of Object.entries(MAINNET_DEMO_PRICE_BOUNDS)) expect(book!.assets[asset]).toEqual({ usdMicros: ceilingUsdMicros.toString(), source: 'live' });

    const down = await withRequestClock(new Request('http://127.0.0.1:1/x', { headers: { [CLOCK_HEADER]: String(DAY) } }), () => coingeckoAnswer());
    expect(down.status).toBe(503);
  });
});
