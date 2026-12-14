// The passkey removal burst alarm, phase 1 (D1060; docs/security.md "Removing a passkey: the burst alarm"; playbook
// `passkey-removal-burst`). The API counts, across the whole env, every removal request (`retire_root`) and every
// cancel (`cancel_retire_root`) it relayed, and writes one `passkey_removal_burst` security event when a count reaches
// a level of the manifest's `removalAlarm` (the var REMOVAL_ALARM), once per level, window and window start. The admin
// feed emails it to the security alias (no org: an env-wide count belongs to no partner).
//
// - What counts: only a relay that succeeded (retire.ts calls this after `relay` answered ok). A refusal before the
//   relay, a relay that failed or was certainly not executed, and a route that doesn't exist (passkeys off, a contract
//   before layout v7: `removalOn`) count nothing.
// - A DISPUTED cancel is one whose sign-in (the actor's identity key) is not the one that asked
//   (`retirement.requestedBy` on chain when the API checked the cancel). An honest removal is almost never cancelled by
//   another sign-in, and an attacker can't hold the victims' cancels back, so its levels are low. A disputed cancel is
//   a cancel too.
// - Windows are the rate limiter's fixed ones in UTC: the clock hour, the UTC day, the 7-day week (from the epoch). A
//   burst that straddles a window's edge is split between two windows: the hour levels sit well under the day levels
//   for that reason, and phase 2's contract counter (the watchdog, any window) replaces this for mainnet.
// - One env-wide RateLimiter object (REMOVAL_ALARM_OBJECT) holds plain counters (`requests:hour`, `cancels:day`,
//   `disputed:day`, …). Its `tally` counts one and names each level the counter has reached whose alert is not yet
//   marked in that window; the event is written, then marked (`markAlerted`), so a failed write is retried by the next
//   count and a written one is never repeated in the window. The event's id (kind, counter, level, window, start)
//   makes a repeat a no-op either way. A level reads the counter itself, so a level changed mid-window (a redeploy)
//   judges that whole window's count.
// - Never a refusal and never a pause (a pause also stops every cancel): a limiter or D1 failure is a log line, and
//   the route's answer is the same either way.
//
// What it can't see: a removal sent straight to the contract (a Google token or the passkey's own proof, with the
// sender's own gas). That needs the contract counter (phase 2, layout v8, the next upgrade that happens anyway: D1060).
//
// SECURITY: counts only. Nothing here names a wallet, a root, a `sub`, an identity key, an address, a path or a proof.
import { type RemovalAlarmLevels, type RemovalAlarmWindow, parseRemovalAlarm } from '@hana-id/env/removal-alarm';
import type { Env } from './env.ts';
import { securityEvent } from './fingerprints/store.ts';
import { limiter } from './handlers.ts';
import { log } from './log.ts';
import type { Limit } from './rate-limiter.ts';

/** The env-wide object every count lives in. */
export const REMOVAL_ALARM_OBJECT = 'removal-alarm';
export const REMOVAL_BURST_KIND = 'passkey_removal_burst';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
export const WINDOW_MS: Readonly<Record<RemovalAlarmWindow, number>> = Object.freeze({ hour: HOUR, day: DAY, week: 7 * DAY });

const counter = (name: string, w: RemovalAlarmWindow): Limit => ({ name: `${name}:${w}`, windowMs: WINDOW_MS[w], max: Number.MAX_SAFE_INTEGER });
/** Plain counts, never refused: requests by hour, day and week; cancels by hour and day; disputed cancels by day. */
export const REQUEST_COUNTS: readonly Limit[] = (['hour', 'day', 'week'] as const).map((w) => counter('requests', w));
export const CANCEL_COUNTS: readonly Limit[] = (['hour', 'day'] as const).map((w) => counter('cancels', w));
export const DISPUTED_COUNTS: readonly Limit[] = [counter('disputed', 'day')];

type Counter = 'requests' | 'disputed';
type Level = 'warn' | 'alarm';

/** One level: its name (`requests:alarm:hour`), the counter it reads (`requests:hour`) and the count that reaches it. */
export interface RemovalLevel {
  name: string;
  counter: string;
  windowMs: number;
  at: number;
  what: Counter;
  level: Level;
  window: RemovalAlarmWindow;
}

/** The manifest's levels, as the limiter reads them (only the levels set). */
export function levelsOf(levels: RemovalAlarmLevels): { requests: RemovalLevel[]; disputed: RemovalLevel[] } {
  const requests: RemovalLevel[] = [];
  for (const level of ['warn', 'alarm'] as const) {
    for (const w of ['hour', 'day', 'week'] as const) {
      const at = levels.requests[level][w];
      if (at !== undefined) requests.push({ name: `requests:${level}:${w}`, counter: `requests:${w}`, windowMs: WINDOW_MS[w], at, what: 'requests', level, window: w });
    }
  }
  const disputed = (['warn', 'alarm'] as const).map((level): RemovalLevel => ({ name: `disputed:${level}:day`, counter: 'disputed:day', windowMs: DAY, at: levels.disputedCancels[level], what: 'disputed', level, window: 'day' }));
  return { requests, disputed };
}

export interface RemovalCounted {
  /** False when the limiter could not be reached (nothing counted, logged). */
  counted: boolean;
  /** The level windows whose event this call wrote (`requests:alarm:hour`, …). */
  written: string[];
}

/**
 * Counts one relayed removal request or cancel (see the top of this file) and writes the events of any level it
 * reached. Never throws. `subject`: the object's name (tests give each case its own).
 */
export async function countRemoval(env: Env, e: { action: 'request' | 'cancel'; disputed: boolean; requestId: string; endpoint: string }, now: number, subject: string = REMOVAL_ALARM_OBJECT): Promise<RemovalCounted> {
  const lv = levelsOf(parseRemovalAlarm(env.REMOVAL_ALARM));
  const request = e.action === 'request';
  const counters = request ? REQUEST_COUNTS : [...CANCEL_COUNTS, ...(e.disputed ? DISPUTED_COUNTS : [])];
  const levels = request ? lv.requests : e.disputed ? lv.disputed : [];
  const all = [...REQUEST_COUNTS, ...CANCEL_COUNTS, ...DISPUTED_COUNTS];
  const fail = (code: string): void => log({ event: 'passkey_removal_alarm', outcome: 'error', requestId: e.requestId, endpoint: e.endpoint, code }, 'error');
  const stub = limiter(env, subject);
  let counts: Record<string, number>;
  let reached: string[];
  try {
    ({ counts, reached } = await stub.tally([...counters], levels.map(({ name, counter, windowMs, at }) => ({ name, counter, windowMs, at })), all, now));
  } catch {
    fail('limiter_unavailable');
    return { counted: false, written: [] };
  }
  if (reached.length === 0) return { counted: true, written: [] };

  const n = (k: string): number => counts[k] ?? 0;
  const written: RemovalLevel[] = [];
  for (const v of levels.filter((l) => reached.includes(l.name))) {
    const windowStart = Math.floor(now / v.windowMs) * v.windowMs;
    const ok = await securityEvent(env, {
      kind: REMOVAL_BURST_KIND,
      idParts: [v.what, v.level, v.window, String(windowStart)],
      now,
      detail: {
        counter: v.what === 'requests' ? 'requests' : 'disputed_cancels',
        level: v.level,
        window: v.window,
        windowStart,
        windowMs: v.windowMs,
        threshold: v.at,
        // What the API relayed in the windows current now (not removals sent straight to the contract).
        source: 'api_relay',
        requests: { hour: n('requests:hour'), day: n('requests:day'), week: n('requests:week') },
        cancels: { hour: n('cancels:hour'), day: n('cancels:day') },
        disputedCancels: { day: n('disputed:day') },
      },
    });
    if (!ok) {
      fail('event_write_failed');
      continue;
    }
    written.push(v);
    log({ event: 'passkey_removal_burst', requestId: e.requestId, endpoint: e.endpoint, code: `${v.what}_${v.level}_${v.window}`, windowStart }, v.level === 'alarm' ? 'error' : 'warn');
  }
  if (written.length > 0) {
    try {
      await stub.markAlerted(written.map((v) => ({ name: v.name, windowMs: v.windowMs, max: v.at - 1, soft: true })), written.map((v) => v.name), now);
    } catch {
      // Not marked: the next count past the level writes again, a no-op by the event's id, and marks it then.
      fail('mark_failed');
    }
  }
  return { counted: true, written: written.map((v) => v.name) };
}

