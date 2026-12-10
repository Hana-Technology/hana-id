// The record of explicitly revoked vault shares (migration 0044, D996).
//
// Why. A share's row is pruned once it is revoked or past its end and 7 days old (cron.ts `pruneShares` and
// `SHARE_TOMBSTONE_MS`: 24 hours until D1008). After that
// every share action got `404 unknown_share`, whatever had happened to the share, so a browser that came back later
// could no longer learn that its device had been signed out (Passport Home's "Sign out this device", a sign-out
// elsewhere): this browser's saved copy of the wallet's short addresses (D992) then stayed until its 90 days. The
// record outlives the row, so the answer `410 share_revoked` does too.
//
// The record. `revoked_shares (share_key, app_id, masked_pk, revoked_at)`:
//   - `share_key` = HMAC-SHA256(FINGERPRINT_SALT_KEY, "hana-id/revoked-share/v1" ‖ 0x00 ‖ borsh(appId) ‖ shareId (16)).
//     The share id itself is not kept: it is the handle of the unsigned status read and of Passport Home's device
//     list, and a table of ids kept for months would be a list of them. The secret is instant sign-in's, under labels
//     of its own (HMAC inputs under different labels are unrelated; the fingerprint salt's is
//     "hana-id/wallet-fingerprint-salt/v1" ‖ 0x00), so no new secret is deployed. Without it a share leaves no
//     record: it is then answered only while its row exists, as before.
//   - `masked_pk` = the share's Ed25519 session public key XOR
//     HMAC-SHA256(FINGERPRINT_SALT_KEY, "hana-id/revoked-share-mask/v1" ‖ 0x00 ‖ borsh(appId) ‖ shareId (16)).
//     The key is needed so that a share action about a pruned share is still checked against the share's own key
//     before anything is said (below): without it the record could only be an unsigned "was share X revoked" answer,
//     which is not acceptable.
//     PERSONAL DATA. A session public key links to a person: the contract call that opened the session
//     (`create_session(jwt, scope_id, session_public_key, …)`, or `login`) is a public, permanent transaction that
//     carries the key next to the sign-in token, so anyone holding the key can find the account in chain history,
//     and with this table would learn, per signed-out device, who, which app and when, for 91 days. So the key is
//     stored masked. What the mask does: the database alone gives no key, and neither does the database together
//     with the secret, because the mask also needs the share's id, 16 random bytes that are in no table once the
//     share's row is pruned (the browser holds them, and sends them with the question). What it does not do: it does
//     not help against someone who has the secret AND the share id (a copy of the database from while the share's
//     row still existed has ids and keys in the clear, as `vault_shares` always had: D1's 30 days of time travel are
//     such a copy), and it hides neither the app nor the time, so the table still says how many devices were signed
//     out of which app and when. An erasure request does not reach these rows (they are not keyed by person: finding
//     a person's rows needs their share ids, which are gone); they are deleted 91 days after the revoke
//     (docs/mainnet-readiness.md lists this). The Tech Lead accepted this on 2026-12-09 (D996, choice 2).
//   - nothing else: no path, no path hash, no site, no device label, no counter, no wrapped key.
//   Both values are worked out when the share is made and stored on its row (`vault_shares.revoked_key`,
//   `revoked_pk`); the table's trigger copies them, with the row's app and revoke time, in the very statement that
//   gives the share its revoke time, whichever path that is (the migration lists them).
//
// Replacing FINGERPRINT_SALT_KEY (docs/operations.md, the playbook `fingerprint-salt-key-leaked`) orphans all of this:
// no record written under the old secret can be found again, and every live share still carries the old secret's
// values on its row, so a revoke after the replacement writes a record nobody can find either. Those browsers get
// `404 unknown_share` once their row is pruned and keep their saved copy until its 90 days.
//
// Its one use (endpoints.ts `goneShare`): a share action whose share has no row. The record is looked up by the HMAC
// of (app, share id); if there is one AND the request's signature verifies under the record's session key, unmasked
// with the request's share id (the same message a live share's action signs: this app, this share id, the request's
// counter, the action's name), the answer is `410 share_revoked`. Otherwise it is `404 unknown_share`, exactly as with
// no record: without the share's own key pair nobody learns that a record exists. A record that cannot be read (the
// database, the HMAC) is `503`, never the final `404`. Nothing is written. The request has already passed the vault
// gate and the same limits as any share action (per IP, the app's vault quota, 10 a minute per share).
import { borshString, concatBytes } from '../bytes.ts';
import type { Env } from '../env.ts';
import { fingerprintSaltKey } from '../fingerprints/salt.ts';
import { SHARE_ID_BYTES } from './message.ts';
import { blob } from './shares.ts';

export const REVOKED_SHARE_DOMAIN = 'hana-id/revoked-share/v1';
/** The label of the mask over the stored session public key: another input than the record key's, so another value. */
export const REVOKED_SHARE_MASK_DOMAIN = 'hana-id/revoked-share-mask/v1';
/**
 * How long a record is kept after the revoke: the saved copy's life in a browser (90 days from the sign-in that wrote
 * it, `SAVED_COPY_MAX_AGE_MS` in packages/web saved-lines.ts; a share is never revoked before its sign-in) and a
 * day's margin. After it the copy is past its own limit and is deleted the next time the vault runs there, whatever
 * the answer.
 */
export const REVOKED_SHARE_KEEP_MS = 91 * 24 * 60 * 60 * 1000;
const PK_BYTES = 32;

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

/** An HMAC's input (layout in the header): `domain` ‖ 0x00 ‖ borsh(appId) ‖ shareId. */
export function revokedShareInput(appId: string, shareId: Uint8Array, domain: string = REVOKED_SHARE_DOMAIN): Uint8Array {
  if (shareId.length !== SHARE_ID_BYTES) throw new Error('A share id is 16 bytes');
  return concatBytes(utf8(domain), Uint8Array.of(0), borshString(appId), shareId);
}

/** What a share's row carries for its record: the record's key, and the session public key under its mask. */
export interface RevokedShareValues {
  key: Uint8Array;
  maskedPk: Uint8Array;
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

/** The mask of a share's stored session public key (32 bytes), or null without the secret. Never logged or returned. */
export async function revokedShareMask(env: Pick<Env, 'FINGERPRINT_SALT_KEY'>, appId: string, shareId: Uint8Array): Promise<Uint8Array | null> {
  const key = await fingerprintSaltKey(env);
  if (!key) return null;
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, revokedShareInput(appId, shareId, REVOKED_SHARE_MASK_DOMAIN)));
}

/** `pk` XOR `mask` (both 32 bytes): masks a key, and unmasks a masked one. */
export function maskSessionPk(pk: Uint8Array, mask: Uint8Array): Uint8Array {
  if (pk.length !== PK_BYTES || mask.length !== PK_BYTES) throw new Error('A session public key and its mask are 32 bytes');
  return pk.map((b, i) => b ^ mask[i]!);
}

/** What a new share's row carries for its record (above), or null when the API has no secret. */
export async function revokedShareValues(env: Pick<Env, 'FINGERPRINT_SALT_KEY'>, appId: string, shareId: Uint8Array, sessionPk: Uint8Array): Promise<RevokedShareValues | null> {
  const [key, mask] = [await revokedShareKey(env, appId, shareId), await revokedShareMask(env, appId, shareId)];
  return key && mask ? { key, maskedPk: maskSessionPk(sessionPk, mask) } : null;
}

/**
 * The session public key of the app's revoked share `shareId`, from its record, or null: no secret, or no such
 * record. Throws when the record cannot be read (the caller answers 503, never "unknown").
 */
export async function revokedShareSessionPk(env: Pick<Env, 'FINGERPRINT_SALT_KEY' | 'DB'>, appId: string, shareId: Uint8Array): Promise<Uint8Array | null> {
  // Both HMACs before the read, record or not: the work done says nothing about whether one exists.
  const [key, mask] = [await revokedShareKey(env, appId, shareId), await revokedShareMask(env, appId, shareId)];
  if (!key || !mask) return null;
  const row = await env.DB.prepare('SELECT masked_pk FROM revoked_shares WHERE share_key = ?1 AND app_id = ?2').bind(key, appId).first<{ masked_pk: unknown }>();
  return row ? maskSessionPk(blob(row.masked_pk), mask) : null;
}

/** Deletes the records whose revoke is more than REVOKED_SHARE_KEEP_MS ago (the vault cron). */
export async function pruneRevokedShares(db: D1Database, now: number): Promise<number> {
  const res = await db.prepare('DELETE FROM revoked_shares WHERE revoked_at < ?1').bind(now - REVOKED_SHARE_KEEP_MS).run();
  return res.meta.changes;
}
