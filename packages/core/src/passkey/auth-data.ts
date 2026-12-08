// The authenticator's signed statement, `authenticatorData` (docs/passkey-spec.md "What the contract verifies" check
// 6): bytes 0–31 are SHA-256 of the passkey domain (`rpIdHash`), byte 32 the flags, bytes 33–36 the sign counter.
// The counter is NOT used (synced passkeys report 0), and nothing after byte 37 is parsed: it is covered by the
// signature. Only the flags the spec names are checked; the others (bits 1 and 5, "attested credential data" 0x40,
// "extension data" 0x80) are not read.
import { bytesEqual, sha256, utf8 } from '../bytes.ts';
import type { PasskeyRefusal } from './errors.ts';

export const AUTH_DATA_MIN_BYTES = 37;
export const AUTH_DATA_MAX_BYTES = 512;
/** User present. */
export const AUTH_FLAG_UP = 0x01;
/** User verified (Face ID, a fingerprint or the device PIN). */
export const AUTH_FLAG_UV = 0x04;
/** Backup eligible: the passkey can be synced. */
export const AUTH_FLAG_BE = 0x08;
/** Backup state: the passkey is synced. */
export const AUTH_FLAG_BS = 0x10;

/** A passkey domain and a web address allowed for it (the contract's owner-set list, at most 4 pairs). */
export interface PasskeyOrigin {
  /** The passkey domain (`rp.id`), e.g. the auth origin's exact host. */
  rpId: string;
  /** A web address whose pages may use it, e.g. `https://` + that host. */
  origin: string;
}

export type AuthDataCheck = { ok: true; rpId: string; backupEligible: boolean; backedUp: boolean } | { ok: false; code: PasskeyRefusal };

/**
 * Check 6: `rpIdHash` is SHA-256 of a passkey domain that `origins` pairs with `origin` (the address the browser's
 * statement named); "user present" and "user verified" are both set; "backed up" only with "can be backed up".
 * Never throws.
 */
export function checkAuthData(authData: Uint8Array, origin: string, origins: readonly PasskeyOrigin[]): AuthDataCheck {
  if (authData.length < AUTH_DATA_MIN_BYTES || authData.length > AUTH_DATA_MAX_BYTES) return { ok: false, code: 'auth_data_size' };
  const rpIdHash = authData.subarray(0, 32);
  const pair = origins.find((o) => o.origin === origin && bytesEqual(sha256(utf8(o.rpId)), rpIdHash));
  if (!pair) return { ok: false, code: 'rp_id_hash' };
  const flags = authData[32]!;
  if ((flags & AUTH_FLAG_UP) === 0) return { ok: false, code: 'user_not_present' };
  if ((flags & AUTH_FLAG_UV) === 0) return { ok: false, code: 'user_not_verified' };
  const backupEligible = (flags & AUTH_FLAG_BE) !== 0;
  const backedUp = (flags & AUTH_FLAG_BS) !== 0;
  if (backedUp && !backupEligible) return { ok: false, code: 'backup_flags' };
  return { ok: true, rpId: pair.rpId, backupEligible, backedUp };
}
