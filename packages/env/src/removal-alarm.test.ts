// D1060: the passkey removal burst alarm's levels: the testnet and mainnet blocks the Tech Lead set, the defaults per
// network, the rules a manifest's `removalAlarm` must keep (in the schema too), and the API's reading of its var,
// which never reads a bad value as off.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { manifestSchema, repoRoot } from './index.ts';
import { parseRemovalAlarm, REMOVAL_ALARM_MAINNET, REMOVAL_ALARM_MAX_LEVEL, REMOVAL_ALARM_TESTNET, removalAlarmDefaults, removalAlarmProblems } from './removal-alarm.ts';

const raw = (): Record<string, unknown> => JSON.parse(readFileSync(join(repoRoot, 'envs', 'sandbox-dev.json'), 'utf8')) as Record<string, unknown>;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

describe('the levels (D1060)', () => {
  it('testnet: requests warn at 10 an hour or 30 a day, alarm at 30 an hour or 100 a day; disputed cancels 3 and 10 a day', () => {
    expect(REMOVAL_ALARM_TESTNET).toEqual({ requests: { warn: { hour: 10, day: 30 }, alarm: { hour: 30, day: 100 } }, disputedCancels: { warn: 3, alarm: 10 } });
  });

  it('mainnet: requests warn at 5 an hour or 20 a day, alarm at 20 an hour, 50 a day or 150 a week; disputed cancels 2 and 5', () => {
    expect(REMOVAL_ALARM_MAINNET).toEqual({ requests: { warn: { hour: 5, day: 20 }, alarm: { hour: 20, day: 50, week: 150 } }, disputedCancels: { warn: 2, alarm: 5 } });
  });

  it('both blocks keep their own rules, and neither can be changed in place', () => {
    expect(removalAlarmProblems(REMOVAL_ALARM_TESTNET)).toEqual([]);
    expect(removalAlarmProblems(REMOVAL_ALARM_MAINNET)).toEqual([]);
    expect(() => {
      (REMOVAL_ALARM_MAINNET.requests.warn as Record<string, number>).hour = 1_000;
    }).toThrow();
  });

  it('defaults: testnet’s on testnet, the mainnet block on any other network', () => {
    expect(removalAlarmDefaults('testnet')).toBe(REMOVAL_ALARM_TESTNET);
    expect(removalAlarmDefaults('mainnet')).toBe(REMOVAL_ALARM_MAINNET);
    expect(removalAlarmDefaults('anything')).toBe(REMOVAL_ALARM_MAINNET);
  });
});

describe('removalAlarmProblems', () => {
  const good = () => clone(REMOVAL_ALARM_MAINNET) as unknown as Record<string, Record<string, Record<string, unknown>>>;
  it('refuses another shape, a level that is not a whole number from 1 to the max, a level naming no window, and a warning at or past its alarm', () => {
    const cases: [string, (v: ReturnType<typeof good>) => unknown, RegExp][] = [
      ['not an object', () => 7, /must be an object/u],
      ['an extra field', (v) => ({ ...v, more: 1 }), /removalAlarm\.more is not a field/u],
      ['an extra request level', (v) => ({ ...v, requests: { ...v.requests, page: { hour: 1 } } }), /requests\.page is not a field/u],
      ['an unknown window', (v) => ({ ...v, requests: { ...v.requests, warn: { minute: 3 } } }), /requests\.warn\.minute is not a window/u],
      ['no window', (v) => ({ ...v, requests: { ...v.requests, alarm: {} } }), /requests\.alarm names no window/u],
      ['zero', (v) => ({ ...v, requests: { ...v.requests, warn: { hour: 0 } } }), /requests\.warn\.hour must be a whole number/u],
      ['a fraction', (v) => ({ ...v, disputedCancels: { warn: 1.5, alarm: 5 } }), /disputedCancels\.warn must be a whole number/u],
      ['past the max', (v) => ({ ...v, disputedCancels: { warn: 2, alarm: REMOVAL_ALARM_MAX_LEVEL + 1 } }), /disputedCancels\.alarm must be a whole number/u],
      ['a string', (v) => ({ ...v, requests: { ...v.requests, alarm: { hour: '20' } } }), /requests\.alarm\.hour must be a whole number/u],
      ['warning equal to its alarm', (v) => ({ ...v, requests: { warn: { hour: 20 }, alarm: { hour: 20 } } }), /requests\.warn\.hour must be below requests\.alarm\.hour|removalAlarm\.requests\.warn\.hour must be below/u],
      ['warning past its alarm', (v) => ({ ...v, disputedCancels: { warn: 6, alarm: 5 } }), /disputedCancels\.warn must be below/u],
      ['no disputed levels', (v) => ({ requests: v.requests }), /disputedCancels must be an object/u],
      ['an extra disputed field', (v) => ({ ...v, disputedCancels: { warn: 2, alarm: 5, page: 9 } }), /disputedCancels\.page is not a field/u],
    ];
    for (const [what, make, msg] of cases) expect(removalAlarmProblems(make(good())).join('\n'), what).toMatch(msg);
  });

  it('a warning and an alarm in different windows are not compared; the max itself is a level', () => {
    expect(removalAlarmProblems({ requests: { warn: { day: 50 }, alarm: { hour: 5 } }, disputedCancels: { warn: 1, alarm: REMOVAL_ALARM_MAX_LEVEL } })).toEqual([]);
  });
});

describe('manifestSchema: removalAlarm', () => {
  it('is optional; sandbox-dev sets testnet’s levels; a manifest with a bad one is refused at removalAlarm', () => {
    const base = raw();
    expect((base.removalAlarm as unknown)).toEqual(REMOVAL_ALARM_TESTNET);
    expect(manifestSchema.safeParse(base).success).toBe(true);
    const { removalAlarm: _, ...none } = base;
    expect(manifestSchema.safeParse(none).success).toBe(true);
    expect(manifestSchema.safeParse({ ...base, removalAlarm: REMOVAL_ALARM_MAINNET }).success).toBe(true);
    for (const bad of [
      { ...REMOVAL_ALARM_TESTNET, disputedCancels: { warn: 10, alarm: 10 } },
      { ...REMOVAL_ALARM_TESTNET, requests: { warn: {}, alarm: { hour: 1 } } },
      { ...REMOVAL_ALARM_TESTNET, requests: { warn: { hour: 0 }, alarm: { hour: 1 } } },
      { ...REMOVAL_ALARM_TESTNET, extra: true },
      // The day warning must stay below the day alarm.
      { ...REMOVAL_ALARM_TESTNET, requests: { warn: { hour: 10, day: 100 }, alarm: { hour: 30, day: 100 } } },
      { ...REMOVAL_ALARM_TESTNET, requests: { warn: { hour: 10, day: 0 }, alarm: { hour: 30, day: 100 } } },
    ]) {
      const r = manifestSchema.safeParse({ ...base, removalAlarm: bad });
      expect(r.success, JSON.stringify(bad)).toBe(false);
      expect(r.error!.issues.some((i) => i.path[0] === 'removalAlarm'), JSON.stringify(bad)).toBe(true);
    }
  });
});

describe('the testnet day warning (the Tech Lead, 2026-12-14)', () => {
  it('testnet warns at 30 in a UTC day, below its day alarm of 100, with no week level; mainnet keeps 20 a day', () => {
    expect(REMOVAL_ALARM_TESTNET.requests.warn.day).toBe(30);
    expect(REMOVAL_ALARM_TESTNET.requests.alarm.day).toBe(100);
    expect([REMOVAL_ALARM_TESTNET.requests.warn.week, REMOVAL_ALARM_TESTNET.requests.alarm.week]).toEqual([undefined, undefined]);
    expect(REMOVAL_ALARM_MAINNET.requests.warn.day).toBe(20);
    expect((raw().removalAlarm as { requests: { warn: { day: number } } }).requests.warn.day).toBe(30);
    expect(removalAlarmProblems(REMOVAL_ALARM_TESTNET)).toEqual([]);
    // 29 a day is a valid warning too (a whole number below the alarm); 100 is not.
    expect(removalAlarmProblems({ ...REMOVAL_ALARM_TESTNET, requests: { warn: { hour: 10, day: 29 }, alarm: { hour: 30, day: 100 } } })).toEqual([]);
    expect(removalAlarmProblems({ ...REMOVAL_ALARM_TESTNET, requests: { warn: { hour: 10, day: 100 }, alarm: { hour: 30, day: 100 } } }).join()).toMatch(/requests\.warn\.day must be below/u);
  });
});

describe('parseRemovalAlarm (the API’s reading of REMOVAL_ALARM)', () => {
  it('reads good levels as written, as a copy', () => {
    const own = { requests: { warn: { day: 7 }, alarm: { hour: 9, week: 40 } }, disputedCancels: { warn: 1, alarm: 2 } };
    expect(parseRemovalAlarm(JSON.stringify(own))).toEqual(own);
    const t = parseRemovalAlarm(JSON.stringify(REMOVAL_ALARM_TESTNET));
    expect(t).toEqual(REMOVAL_ALARM_TESTNET);
    t.requests.warn.hour = 1;
    expect(REMOVAL_ALARM_TESTNET.requests.warn.hour).toBe(10);
  });

  it('absent, not JSON, or with any problem: the whole mainnet block, never a mix and never off', () => {
    for (const bad of [undefined, '', 'nope', '[]', 'null', '{}', JSON.stringify({ ...REMOVAL_ALARM_TESTNET, disputedCancels: { warn: 3, alarm: 3 } }), JSON.stringify({ requests: REMOVAL_ALARM_TESTNET.requests })]) {
      expect(parseRemovalAlarm(bad), String(bad)).toEqual(REMOVAL_ALARM_MAINNET);
    }
  });
});
