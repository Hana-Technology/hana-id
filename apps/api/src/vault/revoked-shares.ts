// The record of explicitly revoked vault shares (migration 0045, D996) and the vault's signed question about it,
// POST /v1/vault/share-revoked (its handler is share-revoked.ts; the record, its key and the message are here).
//
// Why: a share's row is pruned 24 hours after the share was made, revoked or not (cron.ts `pruneShares`). A browser
// whose session ran out before it next spoke to the API, and that returns later than that, could no longer learn that
// its device had been signed out (Passport Home's "Sign out this device", a sign-out elsewhere), so this browser's
// saved copy of the wallet's short addresses (D992) stayed until its 90 days. The record outlives the row.
//
// The record. `revoked_shares (share_key, app_id, revoked_at)`: `share_key` is
//
//   HMAC-SHA256(FINGERPRINT_SALT_KEY, "hana-id/revoked-share/v1" ‖ 0x00 ‖ borsh(appId) ‖ shareId (16) ‖ sessionPk (32))
//
// worked out when the share is made and stored on its row (`vault_shares.revoked_key`); a trigger copies it into
// `revoked_shares` in the very statement that gives the share its revoke time, whichever path that is (the migration
// lists them). Neither the share id nor the session public key is kept, and nothing about the person. The key is the
// instant sign-in secret under a label of its own (HMAC inputs under different labels are unrelated; the fingerprint
// salt's label is "hana-id/wallet-fingerprint-salt/v1" ‖ 0x00), so no new secret is deployed. Without the secret a
// share gets no `revoked_key` and leaves no record: its question is then answered only while its row exists.
//
// The question. Only the holder of the share's own session key can ask, about that share only:
//   - body `{shareId, sessionPublicKey, issuedAtMs, signature}` (exactly); the signature is the session key's over
//     vaultMessage(signer, appId, shareId, counter 0, "revoked?" ‖ u64le(issuedAtMs)). No other vault message has a
//     real share id with counter 0, and the payload's label is its own, so it can't be replayed as anything else, nor
//     anything else as it. `issuedAtMs` must be within SHARE_REVOKED_MAX_AGE_MS of the API's clock: a captured request
//     answers for five minutes at most, and its answer is one bit about a share its sender already held.
//   - the signature is checked against the key the request names BEFORE any row or record is read, so `401
//     invalid_signature` says nothing about any share. Then: the share's row, if the API still has it and its session
//     key is that key, answers from its `revoked_at`; with no row, the record is looked up by the HMAC of exactly (app,
//     share id, that key). Everything else is the one answer `{revoked: false}`: a share never made, another app's,
//     another key's, one that ran out, one that is live, one revoked before this migration. So there is no "was share X
//     revoked" answer for anyone without X's key pair, and no way to tell "unknown" from "not revoked".
//   - it reads only: no counter, no `idle_until`, no last-use time, no usage event, no app quota. Flood limits as POST
//     /v1/vault/share-status (the same Rate Limiting bindings, under keys of its own): a per-IP ceiling before any D1
//     read, then per share.
import { borshString, concatBytes, u64le } from '../bytes.ts';
import type { Env } from '../env.ts';
import { fingerprintSaltKey } from '../fingerprints/salt.ts';
import { SHARE_ID_BYTES } from './message.ts';

export const SHARE_REVOKED_ENDPOINT = '/v1/vault/share-revoked';
export const REVOKED_SHARE_DOMAIN = 'hana-id/revoked-share/v1';
/** How far `issuedAtMs` may be from the API's clock, either way. */
export const SHARE_REVOKED_MAX_AGE_MS = 5 * 60_000;
/**
 * How long a record is kept after the revoke: the saved copy's life in a browser (90 days from the sign-in that wrote
 * it, `SAVED_COPY_MAX_AGE_MS` in packages/web saved-lines.ts; the revoke is never before that sign-in) and a day's
 * margin. After it the copy is past its own limit and is deleted the next time the vault runs there, whatever the
 * answer.
 */
export const REVOKED_SHARE_KEEP_MS = 91 * 24 * 60 * 60 * 1000;
const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

/** The question's payload: utf8("revoked?") ‖ u64le(issuedAtMs). */
export const shareRevokedPayload = (issuedAtMs: number): Uint8Array => concatBytes(utf8('revoked?'), u64le(issuedAtMs));

/** The HMAC's input (layout in the header). */
export function revokedShareInput(appId: string, shareId: Uint8Array, sessionPk: Uint8Array): Uint8Array {
  if (shareId.length !== SHARE_ID_BYTES || sessionPk.length !== 32) throw new Error('A share id is 16 bytes and a session key 32');
  return concatBytes(utf8(REVOKED_SHARE_DOMAIN), Uint8Array.of(0), borshString(appId), shareId, sessionPk);
}

/**
 * The record key of a share, or null when the API has no secret to make it with (then the share leaves no record).
 * Never logged and never in a response.
 */
export async function revokedShareKey(env: Pick<Env, 'FINGERPRINT_SALT_KEY'>, appId: string, shareId: Uint8Array, sessionPk: Uint8Array): Promise<Uint8Array | null> {
  const key = await fingerprintSaltKey(env);
  if (!key) return null;
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, revokedShareInput(appId, shareId, sessionPk)));
}

/** Whether a record with this key exists for the app. */
export async function revokedRecorded(db: D1Database, appId: string, shareKey: Uint8Array): Promise<boolean> {
  return (await db.prepare('SELECT 1 AS hit FROM revoked_shares WHERE share_key = ?1 AND app_id = ?2').bind(shareKey, appId).first<{ hit: number }>()) !== null;
}

/** Deletes the records whose revoke is more than REVOKED_SHARE_KEEP_MS ago (the vault cron). */
export async function pruneRevokedShares(db: D1Database, now: number): Promise<number> {
  const res = await db.prepare('DELETE FROM revoked_shares WHERE revoked_at < ?1').bind(now - REVOKED_SHARE_KEEP_MS).run();
  return res.meta.changes;
}
