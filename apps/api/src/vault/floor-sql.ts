// D1077: the share cut-off rule as SQL and as its JS twin (vault/floor.ts has the rest). A module of its own so
// shares.ts and floor.ts can both use it without importing each other.
import { LONG_MAX_SESSION_MS } from '../validate.ts';

/**
 * The safe rule for a share with no recorded open time (every row from before migration 0050, or one whose open time
 * couldn't be read): its session may have been opened up to the longest session before the share was made, so it is
 * cut off while `created_at < floor + this` (7 days + 2 minutes).
 */
export const NULL_OPENED_MARGIN_MS = LONG_MAX_SESSION_MS + 2 * 60_000;
/** The stored floor for the signer bound at `signerParam` (e.g. `?7`), 0 when there is no row. */
export const floorSql = (signerParam: string): string => `COALESCE((SELECT floor_ms FROM sessions_floor WHERE signer = ${signerParam}), 0)`;

/**
 * SQL: true when a share with open time `opened` (NULL: unknown) and creation time `created` is cut off by `floor`
 * (an expression that is never NULL: `floorSql`). The JS twin is `cutOff`; equality is live, as in the contract.
 */
export const cutOffSql = (opened: string, created: string, floor: string): string =>
  `((${opened} IS NOT NULL AND ${opened} < ${floor}) OR (${opened} IS NULL AND ${floor} > 0 AND ${created} < ${floor} + ${NULL_OPENED_MARGIN_MS}))`;

/** The condition every statement that keeps a share alive carries (slide, wake), on `vault_shares`' own columns. */
export const notCutOffSql = (signerParam: string): string => `NOT ${cutOffSql('session_opened_at', 'created_at', floorSql(signerParam))}`;

/** How far past the API's clock a session's open time from the chain may be and still be taken (clock skew). */
export const OPENED_FUTURE_MARGIN_MS = 2 * 60_000;

/**
 * The open time a share stores, from one provider's `get_session_opened` answer (PR 422's review): a value past
 * now + 2 minutes is not taken (null: the safe rule judges the share), and one within the skew is held to now, so no
 * answer from the future can put a share past every floor the owner may set. Never later than the API's clock.
 */
export function trustedOpenedAt(raw: number | null, now: number): number | null {
  if (raw === null || raw > now + OPENED_FUTURE_MARGIN_MS) return null;
  return Math.min(raw, now);
}

/** Whether a share is cut off by `floorMs` (the SQL's twin). */
export function cutOff(row: { session_opened_at: number | null; created_at: number }, floorMs: number): boolean {
  if (row.session_opened_at !== null) return row.session_opened_at < floorMs;
  return floorMs > 0 && row.created_at < floorMs + NULL_OPENED_MARGIN_MS;
}

