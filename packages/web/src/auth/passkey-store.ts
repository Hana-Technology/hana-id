// The passkeys this browser made in the sign-in window (docs/passkey-spec.md "Piece 6", 6.4 "The sign-in window", PR
// 6-2): each one's credential id and public key, in the auth origin's `localStorage`, newest first, at most
// PASSKEYS_SAVED_MAX. Two uses only:
//
//  - "not ready yet" (6.3 H): a sign-up whose registering proof never reached the chain can be finished from this
//    browser with a registering prompt (the window needs the key the challenge names);
//  - `excludeCredentials` at Create (6.3 C): a browser that already made a passkey here can't make a second, empty
//    wallet by mistake (threat 18).
//
// Losing it costs only that retry and that guard: a passkey signs in without it (the vault finds the key on chain).
//
// SECURITY: public values only (a passkey's id and public key, which the chain stores too). Never a proof, a challenge,
// a `sub`, a scope or a name. Reads are strict: anything out of shape is dropped, never trusted.
import { base64UrlDecode, base64UrlEncode } from '@hana-id/core';
import { ES256_KEY_BYTES, PASSKEY_ALG_ES256, PASSKEY_ALG_RS256, PASSKEY_CREDENTIAL_ID_MAX_BYTES, type PasskeyAlg, RS256_KEY_BYTES } from '@hana-id/core/passkey';

/** The `localStorage` key (the auth origin's own storage). */
export const PASSKEYS_SAVED_KEY = 'hana.passkeys';
/** At most this many are kept (and listed in `excludeCredentials`), newest first. */
export const PASSKEYS_SAVED_MAX = 20;

/** A saved passkey: its credential id and public key (the identity rule's form), both base64url. */
export interface SavedPasskey {
  id: string;
  alg: PasskeyAlg;
  key: string;
}

const KEY_BYTES: Readonly<Record<number, number>> = Object.freeze({ [PASSKEY_ALG_ES256]: ES256_KEY_BYTES, [PASSKEY_ALG_RS256]: RS256_KEY_BYTES });

/** A base64url text (no padding) of `min` to `max` bytes, in its one spelling. */
function isB64(v: unknown, min: number, max: number): v is string {
  if (typeof v !== 'string' || v.length === 0 || v.length > Math.ceil((max * 4) / 3) || !/^[A-Za-z0-9_-]+$/u.test(v)) return false;
  try {
    const bytes = base64UrlDecode(v);
    return bytes.length >= min && bytes.length <= max && base64UrlEncode(bytes) === v;
  } catch {
    return false;
  }
}

function isSaved(v: unknown): v is SavedPasskey {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  if (Object.keys(o).length !== 3) return false;
  const size = KEY_BYTES[o.alg as number];
  return (o.alg === PASSKEY_ALG_ES256 || o.alg === PASSKEY_ALG_RS256) && size !== undefined && isB64(o.id, 1, PASSKEY_CREDENTIAL_ID_MAX_BYTES) && isB64(o.key, size, size);
}

/** The saved passkeys, newest first (an unreadable or blocked storage reads as none). */
export function readSavedPasskeys(storage: Storage | null): SavedPasskey[] {
  if (!storage) return [];
  try {
    const v: unknown = JSON.parse(storage.getItem(PASSKEYS_SAVED_KEY) ?? 'null');
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return [];
    const o = v as Record<string, unknown>;
    if (o.v !== 1 || !Array.isArray(o.list)) return [];
    const out: SavedPasskey[] = [];
    for (const e of o.list.slice(0, PASSKEYS_SAVED_MAX)) {
      if (isSaved(e) && !out.some((x) => x.id === e.id)) out.push({ id: e.id, alg: e.alg, key: e.key });
    }
    return out;
  } catch {
    return [];
  }
}

/** The saved key of the passkey whose id is `id` (base64url), or null. */
export function savedPasskey(storage: Storage | null, id: string): SavedPasskey | null {
  return readSavedPasskeys(storage).find((p) => p.id === id) ?? null;
}

/**
 * Saves a passkey this window just made, first in the list (the oldest past PASSKEYS_SAVED_MAX goes). False when the
 * storage refused it (the sign-up goes on: only the "not ready yet" retry and the guard are lost).
 */
export function savePasskey(storage: Storage | null, p: { id: Uint8Array; alg: PasskeyAlg; key: Uint8Array }): boolean {
  if (!storage) return false;
  const entry: SavedPasskey = { id: base64UrlEncode(p.id), alg: p.alg, key: base64UrlEncode(p.key) };
  if (!isSaved(entry)) return false;
  const list = [entry, ...readSavedPasskeys(storage).filter((x) => x.id !== entry.id)].slice(0, PASSKEYS_SAVED_MAX);
  try {
    storage.setItem(PASSKEYS_SAVED_KEY, JSON.stringify({ v: 1, list }));
    return true;
  } catch {
    return false;
  }
}
