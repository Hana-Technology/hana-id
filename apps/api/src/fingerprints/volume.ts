// The hourly count of records written (D982, the alerts piece; docs/instant-signin-spec.md "What changes where", the
// watchdog row "a count of entries recorded per hour, for a spike", done here on the API side).
//
// Once an hour (index.ts `scheduled`), while the environment's switch is on, the API counts the fingerprint records that
// went on chain in the last full clock hour (`wallet_fingerprints.on_chain_at`, whatever their state now) and compares
// the count with the hourly average of the 24 hours before it. Past max(RECORD_SPIKE_MIN, RECORD_SPIKE_FACTOR × that
// average) it writes one `fingerprint_write_volume` security event for that hour (counts only: no wallet, address, salt
// or path), which the admin feed emails with the playbook `fingerprint-write-volume`. A partner launch looks the same as
// an abuse of the write: the playbook says how to tell them apart.
//
// What it can't see: a record written to the contract directly (by a holder of a live, used session on the path, not
// through the API's relay) has no row here. Counting those needs a counter view on the contract (like
// `get_link_stats`), a contract change left for later (security.md, "Instant sign-in: alerts").
//
// Inert while the switch is off (no read but the switch itself; an unreadable switch, as before migration 0040, is off).
import type { Env } from '../env.ts';
import { readInstantSignin } from './settings.ts';
import { hourOf, securityEvent } from './store.ts';

/** The count an hour must pass before it can be a spike (whatever the average). */
export const RECORD_SPIKE_MIN = 200;
/** How many times the previous 24 hours' hourly average an hour must pass. */
export const RECORD_SPIKE_FACTOR = 5;
const HOUR = 3_600_000;

export type RecordVolume = { records: number; baselinePerHour: number; threshold: number; alerted: boolean; windowStart: number };

/** The spike rule: true when `records` in an hour passes max(RECORD_SPIKE_MIN, RECORD_SPIKE_FACTOR × the average). */
export function recordSpikeThreshold(baselinePerHour: number): number {
  return Math.max(RECORD_SPIKE_MIN, Math.ceil(RECORD_SPIKE_FACTOR * baselinePerHour));
}

/**
 * The hourly check (see the top of this file). `off` while the switch is off (or unreadable); null when a read or the
 * alert's write failed (the next hour checks its own hour; an hour is never alerted twice).
 */
export async function checkRecordVolume(env: Pick<Env, 'DB'>, now: number = Date.now()): Promise<RecordVolume | 'off' | null> {
  if (!(await readInstantSignin(env)).on) return 'off';
  const end = hourOf(now);
  const start = end - HOUR;
  let records: number;
  let before: number;
  try {
    const count = (from: number, to: number) => env.DB.prepare('SELECT COUNT(*) AS n FROM wallet_fingerprints WHERE on_chain_at >= ?1 AND on_chain_at < ?2').bind(from, to).first<{ n: number }>();
    const [hour, day] = await Promise.all([count(start, end), count(start - 24 * HOUR, start)]);
    records = Number(hour?.n ?? 0);
    before = Number(day?.n ?? 0);
  } catch {
    return null;
  }
  const baselinePerHour = before / 24;
  const threshold = recordSpikeThreshold(baselinePerHour);
  const result = { records, baselinePerHour: Math.round(baselinePerHour * 100) / 100, threshold, alerted: false, windowStart: start };
  if (records <= threshold) return result;
  const ok = await securityEvent(env, { kind: 'fingerprint_write_volume', idParts: ['hour', String(start)], now, detail: { windowStart: start, records, baselinePerHour: result.baselinePerHour, threshold } });
  return ok ? { ...result, alerted: true } : null;
}
