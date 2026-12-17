// D1 access to `vault_shares` (migration 0003). Every read and write is scoped to the gate app's id, so one app's
// request can never see or move another app's share. The counter rule (counter = n + 1 only while the share is live)
// is one atomic UPDATE, so of concurrent requests with the same counter exactly one wins.
//
// A share's last use (migration 0038, D971) is two times, each the API's own clock, written only here and in
// consent-store.ts, in the statement the action already runs:
//   - `last_opened_at`: the sign-in and each page load's unlock. A page can cause a page load by itself (a reload, a
//     new frame), so nothing is decided by it; Passport Home shows it.
//   - `last_approved_at`: the sign-in, an approval a person pressed (its touch) and an Allow of auto-approve. Nothing
//     a page does alone moves it. The auto-approve person check reads it (consent-store.ts `consentStatus`).
// A quiet tab's wake (`{ kind: 'wake' }`) writes neither and doesn't slide `idle_until`: it is not a person's use.
//
// D1077: a share's session open time (`session_opened_at`, migration 0050, the chain's clock; NULL when unknown) and the
// owner's "end every session" floor (`sessions_floor`, vault/floor.ts). A share the floor cuts off (floor-sql.ts) is
// never slid or woken: `advanceShare` carries the condition, and `getShare` reads the stored floor in its own statement.
//
// D1162 part B: `session_checked_at` (migration 0057, the API's clock; NULL: never, `created_at` stands for it) is when
// an unlock or wake last claimed the background read of the share's session (session-check.ts), and
// `session_check_counter` the counter of the move that claimed it. The claim is a SET of the counter move itself
// (`advanceShare`, `sessionCheck`), so it costs no statement of its own.
import { cutOffSql, floorSql, notCutOffSql } from './floor-sql.ts';

export interface ShareRow {
  share_id: Uint8Array;
  session_pk: Uint8Array;
  path_hash: Uint8Array;
  partner_origin: string;
  share_enc: Uint8Array;
  kek_id: number;
  counter: number;
  created_at: number;
  idle_until: number;
  abs_expires_at: number;
  revoked_at: number | null;
  /** D1077: the chain's open time of the share's session (ms), or null (a row from before migration 0050, or unread). */
  session_opened_at: number | null;
}

/** A share row with the signer's stored floor beside it (`getShare`): null floor columns when there is no floor row. */
export interface ShareRowWithFloor extends ShareRow {
  floor_ms: number | null;
  floor_checked_at: number | null;
}

/** D1 returns BLOBs as number arrays or ArrayBuffers depending on the runtime version; this accepts both. */
export function blob(v: unknown): Uint8Array {
  if (v instanceof Uint8Array) return v;
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  if (Array.isArray(v)) return Uint8Array.from(v as number[]);
  throw new Error('Expected a BLOB');
}

const SHARE_COLUMNS = 'share_id, session_pk, path_hash, partner_origin, share_enc, kek_id, counter, created_at, idle_until, abs_expires_at, revoked_at, session_opened_at';

function toShareRow(r: Record<string, unknown>): ShareRow {
  return {
    share_id: blob(r.share_id),
    session_pk: blob(r.session_pk),
    path_hash: blob(r.path_hash),
    partner_origin: r.partner_origin as string,
    share_enc: blob(r.share_enc),
    kek_id: r.kek_id as number,
    counter: r.counter as number,
    created_at: r.created_at as number,
    idle_until: r.idle_until as number,
    abs_expires_at: r.abs_expires_at as number,
    revoked_at: (r.revoked_at as number | null) ?? null,
    session_opened_at: (r.session_opened_at as number | null) ?? null,
  };
}

export interface NewShare {
  shareId: Uint8Array;
  appId: string;
  sessionPk: Uint8Array;
  pathHash: Uint8Array;
  partnerOrigin: string;
  shareEnc: Uint8Array;
  kekId: number;
  createdAt: number;
  idleUntil: number;
  absExpiresAt: number;
  /** A coarse "Chrome on macOS" from the vault (D98 item 10), or null. Deleted with the share. */
  deviceLabel: string | null;
  /** D1077: the chain's open time of the session (`get_session_opened`), or null when it couldn't be read. */
  sessionOpenedAt: number | null;
  /** The signer whose stored floor the insert is judged by (env.SIGNER_ACCOUNT). */
  signer: string;
}

/**
 * Inserts a share: `'created'`; `'exists'` if the session key already has one (the UNIQUE `session_pk`); `'cut_off'`
 * when the signer's stored floor already cuts it off (D1077: a raise seen after the session was read).
 */
export async function insertShare(db: D1Database, s: NewShare): Promise<'created' | 'exists' | 'cut_off'> {
  const res = await db
    .prepare(
      // A sign-in is both an opening and a person's own action: the two last-use times start at `created_at`.
      // D1014: `revoked_key` and `revoked_pk` (migration 0044, D996) are no longer written: they stay NULL.
      // The WHERE also keeps SQLite's upsert after an INSERT … SELECT unambiguous.
      `INSERT INTO vault_shares (share_id, app_id, session_pk, path_hash, partner_origin, share_enc, kek_id, counter, created_at, idle_until, abs_expires_at, device_label, last_opened_at, last_approved_at, session_opened_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, ?8, ?9, ?10, ?11, ?8, ?8, ?12
        WHERE NOT ${cutOffSql('?12', '?8', floorSql('?13'))}
       ON CONFLICT (session_pk) DO NOTHING`,
    )
    .bind(s.shareId, s.appId, s.sessionPk, s.pathHash, s.partnerOrigin, s.shareEnc, s.kekId, s.createdAt, s.idleUntil, s.absExpiresAt, s.deviceLabel, s.sessionOpenedAt, s.signer)
    .run();
  if (res.meta.changes === 1) return 'created';
  const existing = await db.prepare('SELECT 1 AS x FROM vault_shares WHERE session_pk = ?1').bind(s.sessionPk).first();
  return existing ? 'exists' : 'cut_off';
}

/**
 * The share, with `signer`'s stored floor and the time of its last good read in the same statement (two sub-selects
 * by primary key: no added round trip, D1077).
 */
export async function getShare(db: D1Database, appId: string, shareId: Uint8Array, signer: string): Promise<ShareRowWithFloor | null> {
  const row = await db
    .prepare(
      `SELECT ${SHARE_COLUMNS},
              (SELECT floor_ms FROM sessions_floor WHERE signer = ?3) AS floor_ms,
              (SELECT checked_at FROM sessions_floor WHERE signer = ?3) AS floor_checked_at
         FROM vault_shares WHERE share_id = ?1 AND app_id = ?2`,
    )
    .bind(shareId, appId, signer)
    .first<Record<string, unknown>>();
  return row ? { ...toShareRow(row), floor_ms: (row.floor_ms as number | null) ?? null, floor_checked_at: (row.floor_checked_at as number | null) ?? null } : null;
}

/**
 * The share of a session key in any app, with its app id, or null (POST /v1/identity/token judges a session's share
 * without moving it, and refuses a key whose share is another app's). `session_pk` is UNIQUE, so there is at most one.
 */
export async function getShareBySessionPk(db: D1Database, sessionPk: Uint8Array): Promise<(ShareRow & { app_id: string }) | null> {
  const row = await db.prepare(`SELECT app_id, ${SHARE_COLUMNS} FROM vault_shares WHERE session_pk = ?1`).bind(sessionPk).first<Record<string, unknown>>();
  return row ? { ...toShareRow(row), app_id: row.app_id as string } : null;
}

/**
 * D1008: what every statement that ends a share for good also sets. The row stays 7 days as the tombstone
 * (cron.ts `SHARE_TOMBSTONE_MS`), and nothing reads a dead share's wrapped key, so it is not kept: the column
 * becomes an empty blob in the revoking statement itself. Every `UPDATE vault_shares SET revoked_at` in the API
 * carries it (a test reads the sources), and the hourly cron does the same for shares that ran out (`blankEndedShares`).
 */
export const BLANK_SHARE = "share_enc = x''";
/** Whether a row's wrapped key was blanked (a revoked or ended share's; never a live one's). */
export const shareBlank = (row: { share_enc: Uint8Array }): boolean => row.share_enc.length === 0;

/**
 * Marks a share revoked (no-op if it already is).
 *
 * A revoking statement that needs to know how many shares it ended counts its own rows with RETURNING (as
 * `revokeAllFrom`, `home/revoke.ts` and `links.ts` do), never with `meta.changes`, which also counts any row a trigger
 * writes (D996's trigger did, until migration 0047 dropped it, D1014).
 */
export async function markRevoked(db: D1Database, appId: string, shareId: Uint8Array, now: number): Promise<void> {
  await db.prepare(`UPDATE vault_shares SET revoked_at = ?3, ${BLANK_SHARE} WHERE share_id = ?1 AND app_id = ?2 AND revoked_at IS NULL`).bind(shareId, appId, now).run();
}

/** Lowers a share's absolute expiry to `capAt` (never raises it), so the hourly cron prunes it on time. */
export async function capExpiry(db: D1Database, appId: string, shareId: Uint8Array, capAt: number): Promise<void> {
  await db.prepare('UPDATE vault_shares SET abs_expires_at = MIN(abs_expires_at, ?3) WHERE share_id = ?1 AND app_id = ?2').bind(shareId, appId, capAt).run();
}

/**
 * D1162 part B: at most one background read of a share's session (`get_session`) per this long, so one RPC view per
 * share per 15 minutes in all, behind the answers of unlocks and wakes (session-check.ts).
 */
export const SESSION_CHECK_EVERY_MS = 15 * 60_000;

export interface Advanced {
  counter: number;
  idleUntil: number;
  absExpiresAt: number;
  /**
   * D1162 part B: this move claimed the share's background session read (an unlock or wake asked with `sessionCheck`,
   * and none was claimed in the last SESSION_CHECK_EVERY_MS, nor the share made then). Absent for every other move.
   */
  sessionCheckDue?: true;
}

/** created_at + the app's current session TTL: a lowered TTL shortens live shares too (it never lengthens them). */
const CAPPED_ABS = 'created_at + (SELECT session_ttl_ms FROM apps WHERE id = ?2)';

export type ShareUpdate =
  /**
   * A person's use, a page load's unlock (`use: 'opened'`) or an approved signature's touch (`use: 'approved'`): only
   * while the app's persistence is 'session'; caps `abs_expires_at` at created_at + the app's current session_ttl_ms,
   * then slides `idle_until` to min(now + its idle_ttl_ms, that cap), and writes that use's time (`last_opened_at` or
   * `last_approved_at`, migration 0038); unlock may re-wrap.
   */
  | { kind: 'slide'; use: 'opened' | 'approved'; rewrap?: { shareEnc: Uint8Array; kekId: number }; sessionCheck?: boolean }
  /**
   * A quiet tab's wake (D971): an unlock that is not a person's use. The same conditions and the same cap of
   * `abs_expires_at` as a slide, but `idle_until` and both last-use times stay as they are, so the app's idle limit
   * goes on counting from the last time the app was opened or an approval pressed, and a page that keeps waking a tab
   * keeps nothing alive. It may re-wrap.
   */
  | { kind: 'wake'; rewrap?: { shareEnc: Uint8Array; kekId: number }; sessionCheck?: boolean }
  /** revoke: end the share. (revoke-all goes through revokeAllFrom.) */
  | { kind: 'revoke' };

/**
 * Sets the share's counter to `counter` if it is `counter - 1` and the share is live at `now`, with the action's
 * other changes, in one statement. Null when nothing changed (wrong counter, expired, revoked, cut off by the floor,
 * or gone). `signer` names the stored floor a slide or wake is judged by (D1077); a revoke never reads it.
 */
export async function advanceShare(db: D1Database, appId: string, shareId: Uint8Array, counter: number, now: number, update: ShareUpdate, signer: string): Promise<Advanced | null> {
  // D1162 part B: only an unlock or wake asks to claim the background session read (a touch and a revoke never do).
  const claims = update.kind !== 'revoke' && update.sessionCheck === true;
  const sets = ['counter = ?3'];
  const binds: unknown[] = [shareId, appId, counter, now];
  const where = ['share_id = ?1', 'app_id = ?2', 'counter = ?3 - 1', '?4 < idle_until', '?4 < abs_expires_at', 'revoked_at IS NULL'];
  if (update.kind === 'slide' || update.kind === 'wake') {
    // The app's settings as they are now, in the same statement (so a change made after the caller's check still
    // applies): only while it keeps logins, and never past created_at + the current session TTL. SQLite evaluates
    // every SET expression against the row as it was, so idle_until is capped by the old and the new limit alike.
    sets.push(`abs_expires_at = MIN(abs_expires_at, ${CAPPED_ABS})`);
    if (update.kind === 'slide') {
      sets.push(
        `idle_until = MIN(?4 + (SELECT idle_ttl_ms FROM apps WHERE id = ?2), abs_expires_at, ${CAPPED_ABS})`,
        // The column name comes from the two literals above, never from a request.
        `${update.use === 'opened' ? 'last_opened_at' : 'last_approved_at'} = ?4`,
      );
    }
    // `length(share_enc) > 0` (D1008): a share whose wrapped key was blanked is dead for good and is never slid or
    // woken, whatever `now` the caller holds (a request in flight past the share's end by more than the cron's margin).
    where.push(`?4 < ${CAPPED_ABS}`, "(SELECT persistence FROM apps WHERE id = ?2) = 'session'", 'length(share_enc) > 0');
    // D1077: the owner's floor as stored now, in the statement itself, so a raise recorded after the caller's first
    // read still refuses. The signer is ?7 whether or not the share is re-wrapped (?5, ?6 are then NULL and unused).
    where.push(notCutOffSql('?7'));
    binds.push(update.rewrap?.shareEnc ?? null, update.rewrap?.kekId ?? null, signer);
    if (update.rewrap) sets.push('share_enc = ?5', 'kek_id = ?6');
    // D1162 part B: claim the background session read when none was claimed for SESSION_CHECK_EVERY_MS (a share never
    // claimed counts from its creation, which read the session live). Of two moves only one can claim: the counter
    // rule orders them, and the second sees the first's time.
    // The claiming move also writes its own counter (`session_check_counter`): each successful move has a counter of its
    // own, so the claim is told apart exactly even when two moves see the same clock (a Worker's clock stands still
    // between I/O, so two requests in one isolate can).
    if (claims) {
      const claim = `COALESCE(session_checked_at, created_at) <= ?4 - ${SESSION_CHECK_EVERY_MS}`;
      sets.push(`session_checked_at = CASE WHEN ${claim} THEN ?4 ELSE session_checked_at END`, `session_check_counter = CASE WHEN ${claim} THEN ?3 ELSE session_check_counter END`);
    }
  } else if (update.kind === 'revoke') {
    sets.push('revoked_at = ?4', BLANK_SHARE);
  }
  const row = await db
    .prepare(`UPDATE vault_shares SET ${sets.join(', ')} WHERE ${where.join(' AND ')} RETURNING counter, idle_until, abs_expires_at${claims ? ', session_check_counter' : ''}`)
    .bind(...binds)
    .first<{ counter: number; idle_until: number; abs_expires_at: number; session_check_counter?: number | null }>();
  if (!row) return null;
  const advanced: Advanced = { counter: row.counter, idleUntil: row.idle_until, absExpiresAt: row.abs_expires_at };
  if (claims && row.session_check_counter === counter) advanced.sessionCheckDue = true;
  return advanced;
}

/**
 * revoke-all: moves the share's counter to `counter` and revokes every other live share of the same user (app, path),
 * in one D1 batch (one transaction), or does neither. The revoke runs first, on the condition the counter move then
 * meets (the share is live with `counter - 1`), so a replayed request revokes nothing. Null when nothing changed.
 */
export async function revokeAllFrom(
  db: D1Database,
  appId: string,
  keepShareId: Uint8Array,
  pathHash: Uint8Array,
  counter: number,
  now: number,
): Promise<{ counter: number; revoked: number } | null> {
  const [revoke, advance] = await db.batch<{ counter: number }>([
    db
      .prepare(
        `UPDATE vault_shares SET revoked_at = ?3, ${BLANK_SHARE}
          WHERE app_id = ?1 AND path_hash = ?2 AND share_id != ?4 AND revoked_at IS NULL AND ?3 < idle_until AND ?3 < abs_expires_at
            AND EXISTS (SELECT 1 FROM vault_shares k
                         WHERE k.share_id = ?4 AND k.app_id = ?1 AND k.counter = ?5 - 1 AND k.revoked_at IS NULL AND ?3 < k.idle_until AND ?3 < k.abs_expires_at)
          RETURNING counter`,
      )
      .bind(appId, pathHash, now, keepShareId, counter),
    db
      .prepare(
        `UPDATE vault_shares SET counter = ?3
          WHERE share_id = ?1 AND app_id = ?2 AND counter = ?3 - 1 AND ?4 < idle_until AND ?4 < abs_expires_at AND revoked_at IS NULL
          RETURNING counter`,
      )
      .bind(keepShareId, appId, counter, now),
  ]);
  const row = advance?.results[0];
  // The shares ended are this statement's own rows (RETURNING, never `meta.changes`: see `markRevoked`).
  return row ? { counter: row.counter, revoked: revoke?.results.length ?? 0 } : null;
}
