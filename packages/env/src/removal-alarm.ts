// The passkey removal burst alarm's levels (D1060; docs/security.md "Removing a passkey: the burst alarm"). The API
// counts, env-wide, the removal requests (`retire_root`) and cancels (`cancel_retire_root`) it relayed, and writes one
// `passkey_removal_burst` security event when a count reaches a level here, once per level and window (fixed UTC
// windows: the clock hour, the UTC day, the 7-day week the rate limiter counts in). Alert only: nothing is ever refused
// or paused by it.
//
// The manifest's `removalAlarm` sets them per env; absent, `removalAlarmDefaults(network)` (testnet's on testnet, the
// strict mainnet block anywhere else). The API's `gen` always writes the resolved levels as the var `REMOVAL_ALARM`;
// the API reads it with `parseRemovalAlarm`, and anything it can't read gives the strict block: a bad value never
// switches the alarm off. No dependency (no zod): the API's Worker imports this file.
//
// All numbers are provisional until real traffic exists (D1060).

export const REMOVAL_ALARM_WINDOWS = ['hour', 'day', 'week'] as const;
export type RemovalAlarmWindow = (typeof REMOVAL_ALARM_WINDOWS)[number];
/** A level per window: the count of removal requests in that window that raises the event. */
export type RemovalWindowLevels = Partial<Record<RemovalAlarmWindow, number>>;

export interface RemovalAlarmLevels {
  /** Removal requests relayed, env-wide. */
  requests: { warn: RemovalWindowLevels; alarm: RemovalWindowLevels };
  /** Cancels by a different sign-in than the one that asked ("disputed"), env-wide, in a UTC day. */
  disputedCancels: { warn: number; alarm: number };
}

/** The highest level accepted (far above any real count; a level must be reachable). */
export const REMOVAL_ALARM_MAX_LEVEL = 1_000_000;

/**
 * Testnet (sandbox envs, a short removal wait): proves the path and catches a runaway page or script. The day warning
 * (30) is the Tech Lead's addition of 2026-12-14 (D1060); no week level on testnet.
 */
export const REMOVAL_ALARM_TESTNET: RemovalAlarmLevels = Object.freeze({
  requests: Object.freeze({ warn: Object.freeze({ hour: 10, day: 30 }), alarm: Object.freeze({ hour: 30, day: 100 }) }),
  disputedCancels: Object.freeze({ warn: 3, alarm: 10 }),
}) as RemovalAlarmLevels;

/**
 * Mainnet (a 7-day wait): the hour levels catch a fast sweep, the day and week levels a drip paced under them. Also
 * what the API falls back to when its var can't be read.
 */
export const REMOVAL_ALARM_MAINNET: RemovalAlarmLevels = Object.freeze({
  requests: Object.freeze({ warn: Object.freeze({ hour: 5, day: 20 }), alarm: Object.freeze({ hour: 20, day: 50, week: 150 }) }),
  disputedCancels: Object.freeze({ warn: 2, alarm: 5 }),
}) as RemovalAlarmLevels;

/** The levels an env gets when its manifest sets none. */
export function removalAlarmDefaults(network: string): RemovalAlarmLevels {
  return network === 'testnet' ? REMOVAL_ALARM_TESTNET : REMOVAL_ALARM_MAINNET;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isLevel = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 1 && (v as number) <= REMOVAL_ALARM_MAX_LEVEL;
const onlyKeys = (o: Record<string, unknown>, keys: readonly string[]): string[] => Object.keys(o).filter((k) => !keys.includes(k));

/**
 * What is wrong with a `removalAlarm` value, one message each (empty when it is good): exactly the shape above; every
 * level a whole number from 1 to REMOVAL_ALARM_MAX_LEVEL; each request level names at least one window; a warning
 * below its alarm wherever both name the same window (a warning at or past the alarm would never come first).
 */
export function removalAlarmProblems(v: unknown): string[] {
  if (!isObj(v)) return ['removalAlarm must be an object {requests, disputedCancels}'];
  const out: string[] = [];
  for (const k of onlyKeys(v, ['requests', 'disputedCancels'])) out.push(`removalAlarm.${k} is not a field`);
  const r = v.requests;
  if (!isObj(r)) out.push('removalAlarm.requests must be an object {warn, alarm}');
  else {
    for (const k of onlyKeys(r, ['warn', 'alarm'])) out.push(`removalAlarm.requests.${k} is not a field`);
    for (const level of ['warn', 'alarm'] as const) {
      const w = r[level];
      if (!isObj(w)) {
        out.push(`removalAlarm.requests.${level} must be an object of windows (hour, day, week)`);
        continue;
      }
      for (const k of onlyKeys(w, REMOVAL_ALARM_WINDOWS)) out.push(`removalAlarm.requests.${level}.${k} is not a window (hour, day, week)`);
      const named = REMOVAL_ALARM_WINDOWS.filter((k) => Object.hasOwn(w, k));
      if (named.length === 0) out.push(`removalAlarm.requests.${level} names no window`);
      for (const k of named) if (!isLevel(w[k])) out.push(`removalAlarm.requests.${level}.${k} must be a whole number from 1 to ${REMOVAL_ALARM_MAX_LEVEL}`);
    }
    if (isObj(r.warn) && isObj(r.alarm)) {
      for (const k of REMOVAL_ALARM_WINDOWS) {
        const warn = r.warn[k];
        const alarm = r.alarm[k];
        if (isLevel(warn) && isLevel(alarm) && warn >= alarm) out.push(`removalAlarm.requests.warn.${k} must be below removalAlarm.requests.alarm.${k}`);
      }
    }
  }
  const d = v.disputedCancels;
  if (!isObj(d)) out.push('removalAlarm.disputedCancels must be an object {warn, alarm}');
  else {
    for (const k of onlyKeys(d, ['warn', 'alarm'])) out.push(`removalAlarm.disputedCancels.${k} is not a field`);
    for (const level of ['warn', 'alarm'] as const) if (!isLevel(d[level])) out.push(`removalAlarm.disputedCancels.${level} must be a whole number from 1 to ${REMOVAL_ALARM_MAX_LEVEL}`);
    if (isLevel(d.warn) && isLevel(d.alarm) && d.warn >= d.alarm) out.push('removalAlarm.disputedCancels.warn must be below removalAlarm.disputedCancels.alarm');
  }
  return out;
}

/**
 * The API's reading of its var `REMOVAL_ALARM` (the JSON `gen` writes). Anything absent, not JSON or with any problem
 * gives REMOVAL_ALARM_MAINNET whole (the strictest levels; never a mix, never off). Returns a fresh copy.
 */
export function parseRemovalAlarm(text: string | undefined): RemovalAlarmLevels {
  let v: unknown;
  try {
    v = text === undefined ? undefined : JSON.parse(text);
  } catch {
    v = undefined;
  }
  const good = v !== undefined && removalAlarmProblems(v).length === 0 ? (v as RemovalAlarmLevels) : REMOVAL_ALARM_MAINNET;
  return { requests: { warn: { ...good.requests.warn }, alarm: { ...good.requests.alarm } }, disputedCancels: { ...good.disputedCancels } };
}
