// Hourly vault maintenance (the existing cron trigger): prune dead shares and re-wrap shares still under
// VAULT_KEK_PREVIOUS, so a KEK rotation completes even for shares nobody unlocks.
import type { Env } from '../env.ts';
import { log } from '../log.ts';
import { LONG_MAX_SESSION_MS } from '../validate.ts';
import { type Keks, loadKeks, unwrapShareKey, wrapShareKey } from './kek.ts';
import { pruneConsents } from './consent-store.ts';
import { pruneRevokedShares } from './revoked-shares.ts';
import { BLANK_SHARE, blob } from './shares.ts';

/** Rows re-wrapped per run, in pages of REWRAP_PAGE (bounds one run's CPU and D1 time). */
export const REWRAP_PER_RUN = 2000;
const REWRAP_PAGE = 100;

export interface VaultMaintenance {
  pruned: number;
  /** Consents past their expiry, or revoked over an hour ago (consent-store.ts `pruneConsents`). */
  prunedConsents: number;
  /** Records of explicit revokes older than REVOKED_SHARE_KEEP_MS (revoked-shares.ts, D996). */
  prunedRevoked: number;
  /** Dead shares whose wrapped key was blanked this run (D1008, `blankEndedShares`). */
  blanked: number;
  rewrapped: number;
  /** Rows under a KEK id neither configured key has (they can't be unlocked until that key is configured again). */
  unknownKek: number;
}

/**
 * How long a dead share's row is kept, counted from the share's creation: 7 days in every env, which is the longest
 * session this API accepts anywhere (`LONG_MAX_SESSION_MS`, validate.ts: the figure of an env with longer sessions on,
 * and the contract's own cap from layout v6, sessions.rs, D999). It must never be shorter than the longest session the
 * API ACCEPTS (test/session-expiry-margins.test.ts holds that against both figures): a row pruned while its session
 * can still be live would let the session key create a share again (the row is the only "one share per session key"
 * check) and let the identity token's mint take a signed-out device's key. The API refuses a session with more than
 * the env's figure to run wherever it takes one (`sessionTooLong`), which is what keeps this figure enough.
 *
 * It does not follow the env's switch (D1008), on purpose: a row is then long enough before the switch is turned on,
 * and stays long enough for sessions opened while it was on if it is turned off again. Until D1008 it was 24 hours;
 * a row pruned under that rule belonged to a session the API accepted with at most 24 hours to run, so it was gone
 * no earlier than its session.
 */
export const SHARE_TOMBSTONE_MS = LONG_MAX_SESSION_MS;

/**
 * Deletes shares that are revoked or past their absolute expiry, once they are older than SHARE_TOMBSTONE_MS (D178).
 * Until then the row is a tombstone: the session key's on-chain session may still be live, and the identity token's
 * mint refuses a session key whose share is dead or belongs to another app (identity/token.ts), which it can only do
 * while the row exists.
 */
export async function pruneShares(db: D1Database, now: number): Promise<number> {
  const res = await db
    .prepare('DELETE FROM vault_shares WHERE (abs_expires_at < ?1 OR revoked_at IS NOT NULL) AND created_at < ?2')
    .bind(now, now - SHARE_TOMBSTONE_MS)
    .run();
  return res.meta.changes;
}

/** How long after a share ran out its wrapped key is blanked: a margin for a request that read the row a moment before. */
export const BLANK_ENDED_AFTER_MS = 60_000;

/**
 * D1008: blanks the wrapped key of shares that ran out (past `abs_expires_at` or `idle_until`, each of which only
 * ever moves while the share is live, so a share past either never unlocks again). A revoked share's is blanked by
 * the revoking statement itself (shares.ts `BLANK_SHARE`); one revoked by an API from before D1008 is caught here.
 * The row stays as the tombstone until `pruneShares`.
 * Not blanked here: a share only past `created_at + the app's session length` (the length can be raised again).
 */
export async function blankEndedShares(db: D1Database, now: number): Promise<number> {
  const res = await db
    .prepare(`UPDATE vault_shares SET ${BLANK_SHARE} WHERE length(share_enc) > 0 AND (revoked_at IS NOT NULL OR abs_expires_at <= ?1 OR idle_until <= ?1)`)
    .bind(now - BLANK_ENDED_AFTER_MS)
    .run();
  return res.meta.changes;
}

/**
 * Re-wraps up to `limit` rows from the previous KEK to the current one. Each row is updated only if still unchanged.
 * Blanked rows (dead shares, D1008) hold no key and are skipped, here and in the unknown-KEK count below.
 */
export async function rewrapShares(db: D1Database, keks: Keks, limit = REWRAP_PER_RUN): Promise<number> {
  const previous = keks.previous;
  if (!previous) return 0;
  let processed = 0;
  let failed = 0;
  let rewrapped = 0;
  while (processed + failed < limit) {
    const { results } = await db
      .prepare('SELECT share_id, app_id, session_pk, share_enc FROM vault_shares WHERE kek_id = ?1 AND length(share_enc) > 0 LIMIT ?2 OFFSET ?3')
      .bind(previous.id, Math.min(REWRAP_PAGE, limit - processed - failed), failed)
      .all<Record<string, unknown>>();
    if (results.length === 0) break;
    const updates: D1PreparedStatement[] = [];
    for (const r of results) {
      const shareId = blob(r.share_id);
      const binding = { shareId, appId: r.app_id as string, sessionPk: blob(r.session_pk) };
      const oldEnc = blob(r.share_enc);
      const ks = await unwrapShareKey(previous, binding, oldEnc);
      if (!ks) {
        // Left in place, and skipped by the OFFSET from now on: an unreadable row is never overwritten.
        failed++;
        continue;
      }
      const shareEnc = await wrapShareKey(keks.current, binding, ks);
      ks.fill(0);
      updates.push(
        db.prepare('UPDATE vault_shares SET share_enc = ?1, kek_id = ?2 WHERE share_id = ?3 AND kek_id = ?4 AND share_enc = ?5').bind(shareEnc, keks.current.id, shareId, previous.id, oldEnc),
      );
    }
    // A row an unlock re-wrapped meanwhile no longer matches: it is under the current KEK either way.
    if (updates.length > 0) rewrapped += (await db.batch(updates)).reduce((n, r) => n + r.meta.changes, 0);
    processed += updates.length;
  }
  if (failed > 0) log({ event: 'vault_rewrap_unreadable', unreadable: failed }, 'error');
  return rewrapped;
}

export async function vaultMaintenance(env: Env, now: number = Date.now()): Promise<VaultMaintenance> {
  const pruned = await pruneShares(env.DB, now);
  // D1008: a failure is logged and never stops the rest (the rows are dead either way).
  let blanked = 0;
  try {
    blanked = await blankEndedShares(env.DB, now);
  } catch {
    log({ event: 'vault_blank_ended_failed', code: 'internal' }, 'error');
  }
  const prunedConsents = await pruneConsents(env.DB, now);
  // D996: records of explicit revokes, REVOKED_SHARE_KEEP_MS after the revoke. A failure is logged and never stops the rest.
  let prunedRevoked = 0;
  try {
    prunedRevoked = await pruneRevokedShares(env.DB, now);
  } catch {
    log({ event: 'revoked_shares_prune_failed', code: 'internal' }, 'error');
  }
  const keks = await loadKeks(env);
  let rewrapped = 0;
  let unknownKek = 0;
  if (keks) {
    rewrapped = await rewrapShares(env.DB, keks);
    const ids = [keks.current.id, ...(keks.previous ? [keks.previous.id] : [])];
    const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM vault_shares WHERE length(share_enc) > 0 AND kek_id NOT IN (${ids.map((_, i) => `?${i + 1}`).join(', ')})`)
      .bind(...ids)
      .first<{ n: number }>();
    unknownKek = row?.n ?? 0;
  }
  // No VAULT_KEK yet (an env that doesn't serve the vault) is a warning; shares nobody can unlock are an error.
  const level = unknownKek > 0 ? 'error' : keks ? 'info' : 'warn';
  log({ event: 'vault_maintenance', outcome: keks ? 'ok' : 'error', code: keks ? undefined : 'vault_key_unavailable', pruned, prunedConsents, prunedRevoked, blanked, rewrapped, unknownKek }, level);
  return { pruned, prunedConsents, prunedRevoked, blanked, rewrapped, unknownKek };
}
