// The record of explicitly revoked vault shares (migration 0045, D996).
//
// Why. A share's row is pruned once it is revoked or past its end and 24 hours old (cron.ts `pruneShares`). After that
// every share action got `404 unknown_share`, whatever had happened to the share, so a browser that came back later
// could no longer learn that its device had been signed out (Passport Home's "Sign out this device", a sign-out
// elsewhere): this browser's saved copy of the wallet's short addresses (D992) then stayed until its 90 days. The
// record outlives the row, so the answer `410 share_revoked` does too.
//
// The record. `revoked_shares (share_key, app_id, session_pk, revoked_at)`:
//   - `share_key` = HMAC-SHA256(FINGERPRINT_SALT_KEY, "hana-id/revoked-share/v1" ‖ 0x00 ‖ borsh(appId) ‖ shareId (16)).
//     The share id itself is not kept: it is the handle of the unsigned status read and of Passport Home's device
//     list, and a table of ids kept for months would be a list of them. The key is worked out when the share is made
//     and stored on its row (`vault_shares.revoked_key`); the table's trigger copies it, with the row's app, session
//     public key and revoke time, in the very statement that gives the share its revoke time, whichever path that is
//     (the migration lists them). The secret is instant sign-in's, under a label of its own (HMAC inputs under
//     different labels are unrelated; the fingerprint salt's is "hana-id/wallet-fingerprint-salt/v1" ‖ 0x00), so no
//     new secret is deployed. Without it a share gets no `revoked_key` and leaves no record: it is then answered only
//     while its row exists, as before.
//   - `session_pk`: the share's Ed25519 session public key, so that a share action about a pruned share is still
//     checked against the share's own key before anything is said (below). It is a public key: it was public on chain
//     for as long as its session lived there. Kept here it is the one thing in the record that is not a hash or a
//     time; without it the record could only be an unsigned "was share X revoked" answer, which is not acceptable.
//   - nothing else: no path, no path hash, no site, no device label, no counter, no wrapped key.
//
// Its one use (endpoints.ts `shareAction`): a share action whose share has no row. The record is looked up by the HMAC
// of (app, share id); if there is one AND the request's signature verifies under the record's session key (the same
// message a live share's action signs: this app, this share id, the request's counter, the action's name), the answer
// is `410 share_revoked`. Otherwise it is `404 unknown_share`, exactly as with no record: without the share's own key
// pair nobody learns that a record exists. Nothing is written. The request has already passed the vault gate and the
// same limits as any share action (per IP, the app's vault quota, 10 a minute per share).
import { borshString, concatBytes } from '../bytes.ts';
import type { Env } from '../env.ts';
import { fingerprintSaltKey } from '../fingerprints/salt.ts';
import { SHARE_ID_BYTES } from './message.ts';
import { blob } from './shares.ts';

export const REVOKED_SHARE_DOMAIN = 'hana-id/revoked-share/v1';
/**
 * How long a record is kept after the revoke: the saved copy's life in a browser (90 days from the sign-in that wrote
 * it, `SAVED_COPY_MAX_AGE_MS` in packages/web saved-lines.ts; a share is never revoked before its sign-in) and a
 * day's margin. After it the copy is past its own limit and is deleted the next time the vault runs there, whatever
 * the answer.
 */
export const REVOKED_SHARE_KEEP_MS = 91 * 24 * 60 * 60 * 1000;

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

/** The HMAC's input (layout in the header). */
export function revokedShareInput(appId: string, shareId: Uint8Array): Uint8Array {
  if (shareId.length !== SHARE_ID_BYTES) throw new Error('A share id is 16 bytes');
  return concatBytes(utf8(REVOKED_SHARE_DOMAIN), Uint8Array.of(0), borshString(appId), shareId);
}

/**
 * The record key of a share, or null when the API has no secret to make it with (then the share leaves no record,
 * and none can be found). Never logged and never in a response.
 */
export async function revokedShareKey(env: Pick<Env, 'FINGERPRINT_SALT_KEY'>, appId: string, shareId: Uint8Array): Promise<Uint8Array | null> {
  const key = await fingerprintSaltKey(env);
  if (!key) return null;
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, revokedShareInput(appId, shareId)));
}

/** The session public key of the app's revoked share with this record key, or null when there is no such record. */
export async function revokedShareSessionPk(db: D1Database, appId: string, shareKey: Uint8Array): Promise<Uint8Array | null> {
  const row = await db.prepare('SELECT session_pk FROM revoked_shares WHERE share_key = ?1 AND app_id = ?2').bind(shareKey, appId).first<{ session_pk: unknown }>();
  return row ? blob(row.session_pk) : null;
}

/** Deletes the records whose revoke is more than REVOKED_SHARE_KEEP_MS ago (the vault cron). */
export async function pruneRevokedShares(db: D1Database, now: number): Promise<number> {
  const res = await db.prepare('DELETE FROM revoked_shares WHERE revoked_at < ?1').bind(now - REVOKED_SHARE_KEEP_MS).run();
  return res.meta.changes;
}
