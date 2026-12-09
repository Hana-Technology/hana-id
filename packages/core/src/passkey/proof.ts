// A passkey proof's byte form (docs/passkey-spec.md "What the contract verifies"): the text `passkey:` followed by
// ONE borsh structure written as base64url without padding. Borsh has exactly one byte form per value and the text
// one spelling per byte string, so two different texts never carry the same proof. NOT an address input.
//
// The layout, as the spec's "The proof's byte form" has it (written from this file after its review). Each length is
// checked against its bound as soon as it is read, before the field's bytes, so an out-of-bound length is that
// field's refusal and `proof_truncated` only ever means missing bytes:
//
//   version        u8   = 1
//   form           u8     0 = registering, 1 = ordinary
//   [registering]  alg u8 (0x01 ES256, 0x02 RS256) ‖ key (ES256: 33 bytes; RS256: u32le(256) ‖ n ‖ u32le(3) ‖ e):
//                  `alg ‖ key` are exactly the bytes the identity rule and the registering challenge hash
//   cred           32 bytes   SHA-256 of the credential id
//   [ordinary]     key_id 32 bytes   the key's fingerprint (the digest whose hex is the `sub`)
//   reserved       32 bytes   all zero in this version
//   aud            u32le(len) ‖ UTF-8, 1 to 128 bytes
//   expires_at_ms  u64le
//   nonce          32 bytes
//   auth_data      u32le(len) ‖ bytes, 37 to 512
//   client_data    u32le(len) ‖ bytes, at most 1024
//   sig            u32le(len) ‖ bytes: ES256 64 (r ‖ s, low-S), RS256 256
//
// The largest proof is an RS256 registering one with every field at its limit: 2,310 bytes, 3,088 characters.
import { type Bytes, base64UrlDecode, base64UrlEncode, bytesEqual, concatBytes, toBytes, u32le, u64le, utf8, utf8Length } from '../bytes.ts';
import { AUTH_DATA_MAX_BYTES, AUTH_DATA_MIN_BYTES } from './auth-data.ts';
import { PASSKEY_AUD_MAX_BYTES, PASSKEY_CRED_BYTES, PASSKEY_NONCE_BYTES, PASSKEY_PROOF_PREFIX, PASSKEY_RESERVED_BYTES, isPasskeyAud } from './challenge.ts';
import { CLIENT_DATA_MAX_BYTES } from './client-data.ts';
import { type PasskeyRefusal, refusePasskey } from './errors.ts';
import {
  ES256_KEY_BYTES,
  PASSKEY_ALG_ES256,
  PASSKEY_ALG_RS256,
  PASSKEY_KEY_ID_BYTES,
  type PasskeyAlg,
  RS256_EXPONENT,
  RS256_KEY_BYTES,
  RS256_MODULUS_BYTES,
  passkeyKeyProblem,
} from './key.ts';
import { ES256_SIG_BYTES, RS256_SIG_BYTES, es256SigProblem } from './signature.ts';

export const PASSKEY_PROOF_VERSION = 1;
export const PASSKEY_FORM_REGISTERING = 0;
export const PASSKEY_FORM_ORDINARY = 1;
/** The most bytes of the whole text as UTF-8, its `passkey:` prefix included: what the contract counts
 *  (`MAX_PROOF_BYTES` in webauthn.rs). A text that can be accepted is all ASCII, one byte a character. */
export const PASSKEY_PROOF_MAX_BYTES = 4096;

interface ProofFields {
  /** 32 bytes: SHA-256 of the credential id. */
  cred: Uint8Array;
  /** 32 bytes; all zero in this version. */
  reserved: Uint8Array;
  aud: string;
  expiresAtMs: number;
  /** 32 bytes. */
  nonce: Uint8Array;
  /** `authenticatorData`, raw, as returned. */
  authData: Uint8Array;
  /** `clientDataJSON`, raw, as returned. */
  clientData: Uint8Array;
  /** ES256: `r ‖ s`, 64 bytes, low-S. RS256: 256 bytes. */
  sig: Uint8Array;
}

/** A passkey's first proof: it carries the key, and its signature covers the key and the passkey's id. */
export interface RegisteringProof extends ProofFields {
  form: 'registering';
  alg: PasskeyAlg;
  /** The public key in the identity rule's form. */
  key: Uint8Array;
}

/** Every later proof: no key, only the record's place `(cred, key_id)`. */
export interface OrdinaryProof extends ProofFields {
  form: 'ordinary';
  /** 32 bytes: the key's fingerprint. */
  keyId: Uint8Array;
}

export type PasskeyProof = RegisteringProof | OrdinaryProof;

/** Whether `token` is a passkey proof by its first bytes (the contract's funnel tells the three forms apart so). */
export const isPasskeyProofText = (token: string): boolean => typeof token === 'string' && token.startsWith(PASSKEY_PROOF_PREFIX);

/**
 * The proof's borsh bytes. Refuses (PasskeyError) whatever the decoder would refuse, and also a `reserved` that is not
 * all zero: a builder never writes a proof the contract refuses for its form.
 */
export function encodePasskeyProof(p: PasskeyProof): Bytes {
  if (p.cred.length !== PASSKEY_CRED_BYTES || p.nonce.length !== PASSKEY_NONCE_BYTES) refusePasskey('input_invalid');
  if (p.reserved.length !== PASSKEY_RESERVED_BYTES) refusePasskey('input_invalid');
  if (p.reserved.some((b) => b !== 0)) refusePasskey('reserved_not_zero');
  if (!isPasskeyAud(p.aud)) refusePasskey('aud_invalid');
  if (!Number.isSafeInteger(p.expiresAtMs) || p.expiresAtMs < 0) refusePasskey('input_invalid');
  if (p.authData.length < AUTH_DATA_MIN_BYTES || p.authData.length > AUTH_DATA_MAX_BYTES) refusePasskey('auth_data_size');
  if (p.clientData.length > CLIENT_DATA_MAX_BYTES) refusePasskey('client_data_size');
  let head: Bytes;
  let middle: Bytes;
  if (p.form === 'registering') {
    const problem = passkeyKeyProblem(p.alg, p.key) ?? sigProblem(p.sig, p.alg);
    if (problem) refusePasskey(problem);
    head = concatBytes(Uint8Array.of(PASSKEY_PROOF_VERSION, PASSKEY_FORM_REGISTERING, p.alg), p.key);
    middle = new Uint8Array(0);
  } else if (p.form === 'ordinary') {
    if (p.keyId.length !== PASSKEY_KEY_ID_BYTES) refusePasskey('input_invalid');
    const problem = sigProblem(p.sig, null);
    if (problem) refusePasskey(problem);
    head = Uint8Array.of(PASSKEY_PROOF_VERSION, PASSKEY_FORM_ORDINARY);
    middle = toBytes(p.keyId);
  } else {
    return refusePasskey('proof_form');
  }
  const aud = utf8(p.aud);
  return concatBytes(
    head,
    p.cred,
    middle,
    p.reserved,
    u32le(aud.length),
    aud,
    u64le(p.expiresAtMs),
    p.nonce,
    u32le(p.authData.length),
    p.authData,
    u32le(p.clientData.length),
    p.clientData,
    u32le(p.sig.length),
    p.sig,
  );
}

/** The proof as it is sent: `passkey:` ‖ base64url(borsh) without padding. */
export const passkeyProofText = (p: PasskeyProof): string => PASSKEY_PROOF_PREFIX + base64UrlEncode(encodePasskeyProof(p));

/**
 * The signature's form. With the algorithm known (a registering proof) it is that algorithm's; without it (an
 * ordinary proof, whose algorithm is the record's) it is one of the two, and a 64-byte one is held to ES256's rules,
 * since only an ES256 record can accept it.
 */
function sigProblem(sig: Uint8Array, alg: PasskeyAlg | null): PasskeyRefusal | null {
  if (alg === PASSKEY_ALG_RS256) return sig.length === RS256_SIG_BYTES ? null : 'sig_size';
  if (alg === PASSKEY_ALG_ES256) return es256SigProblem(sig);
  if (sig.length === RS256_SIG_BYTES) return null;
  return es256SigProblem(sig);
}

export type PasskeyProofDecode = { ok: true; proof: PasskeyProof } | { ok: false; code: PasskeyRefusal };

class Refused extends Error {
  constructor(readonly code: PasskeyRefusal) {
    super(code);
  }
}
function no(code: PasskeyRefusal): never {
  throw new Refused(code);
}

const utf8Strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function decodeFields(bytes: Uint8Array): PasskeyProof {
  let at = 0;
  const take = (n: number): Bytes => {
    if (at + n > bytes.length) no('proof_truncated');
    const out = toBytes(bytes.subarray(at, at + n));
    at += n;
    return out;
  };
  const u8 = (): number => take(1)[0]!;
  const u32 = (): number => new DataView(take(4).buffer).getUint32(0, true);

  if (u8() !== PASSKEY_PROOF_VERSION) no('proof_version');
  const form = u8();
  if (form !== PASSKEY_FORM_REGISTERING && form !== PASSKEY_FORM_ORDINARY) no('proof_form');

  let alg: PasskeyAlg | null = null;
  let key: Bytes | null = null;
  if (form === PASSKEY_FORM_REGISTERING) {
    const a = u8();
    if (a === PASSKEY_ALG_ES256) {
      alg = a;
      key = take(ES256_KEY_BYTES);
    } else if (a === PASSKEY_ALG_RS256) {
      alg = a;
      // The key's own two length prefixes are fixed in this version; any other length has no form here.
      const nLength = take(4);
      if (!bytesEqual(nLength, u32le(RS256_MODULUS_BYTES))) no('rsa_modulus_size');
      const n = take(RS256_MODULUS_BYTES);
      const eLength = take(4);
      if (!bytesEqual(eLength, u32le(RS256_EXPONENT.length))) no('rsa_exponent');
      key = concatBytes(nLength, n, eLength, take(RS256_EXPONENT.length));
      if (key.length !== RS256_KEY_BYTES) no('key_length');
    } else {
      no('proof_alg');
    }
    const problem = passkeyKeyProblem(alg, key);
    if (problem) no(problem);
  }

  const cred = take(PASSKEY_CRED_BYTES);
  const keyId = form === PASSKEY_FORM_ORDINARY ? take(PASSKEY_KEY_ID_BYTES) : null;
  const reserved = take(PASSKEY_RESERVED_BYTES);

  const audLength = u32();
  if (audLength < 1 || audLength > PASSKEY_AUD_MAX_BYTES) no('aud_invalid');
  const audBytes = take(audLength);
  let aud: string;
  try {
    aud = utf8Strict.decode(audBytes);
  } catch {
    return no('aud_invalid');
  }
  // The challenge is rebuilt from this string, so it must give back exactly the bytes that were sent. A strict decode
  // that keeps a byte-order mark always does; this line is the guard against a decoder that one day does not.
  if (!bytesEqual(utf8(aud), audBytes)) no('aud_invalid');

  const expires = new DataView(take(8).buffer).getBigUint64(0, true);
  // A time no JavaScript number holds exactly is thousands of centuries ahead: refused as the contract's check 3
  // refuses it, only earlier.
  if (expires > BigInt(Number.MAX_SAFE_INTEGER)) no('expires_too_far');
  const expiresAtMs = Number(expires);
  const nonce = take(PASSKEY_NONCE_BYTES);

  const authLength = u32();
  if (authLength < AUTH_DATA_MIN_BYTES || authLength > AUTH_DATA_MAX_BYTES) no('auth_data_size');
  const authData = take(authLength);
  const clientLength = u32();
  if (clientLength > CLIENT_DATA_MAX_BYTES) no('client_data_size');
  const clientData = take(clientLength);
  const sigLength = u32();
  if (sigLength !== ES256_SIG_BYTES && sigLength !== RS256_SIG_BYTES) no('sig_size');
  const sig = take(sigLength);
  if (at !== bytes.length) no('proof_trailing');
  const problem = sigProblem(sig, alg);
  if (problem) no(problem);

  const fields = { cred, reserved, aud, expiresAtMs, nonce, authData, clientData, sig };
  if (alg !== null && key !== null) return { form: 'registering', alg, key, ...fields };
  return { form: 'ordinary', keyId: keyId!, ...fields };
}

/**
 * Reads a proof's borsh bytes: the structure, every size limit, the key's one byte form (a registering proof) and the
 * signature's. `reserved` is returned as sent; the verifier refuses one that is not all zero. Never throws.
 */
export function decodePasskeyProofBytes(bytes: Uint8Array): PasskeyProofDecode {
  try {
    return { ok: true, proof: decodeFields(bytes) };
  } catch (e) {
    if (e instanceof Refused) return { ok: false, code: e.code };
    throw e;
  }
}

/**
 * Whether a text is over the limit, counted as the contract counts it: in the bytes of its UTF-8 form (a Rust `&str`'s
 * length), not in UTF-16 units. `é` is one unit and two bytes, so 2,049 of them are over the limit though they are
 * under it in units. UTF-8 never has fewer bytes than UTF-16 has units, so a text over the limit in units is over it
 * in bytes, and is settled without being encoded: at most 4,096 units are ever encoded here, however long the text.
 * (A lone surrogate, which no UTF-8 text holds, counts as the 3 bytes it would be sent as, U+FFFD.)
 */
const textTooLong = (text: string): boolean => text.length > PASSKEY_PROOF_MAX_BYTES || utf8Length(text) > PASSKEY_PROOF_MAX_BYTES;

/** The borsh bytes of a proof's text, read strictly: the length limit (in bytes), the prefix, canonical base64url. Never throws. */
export function passkeyProofBytes(text: string): { ok: true; bytes: Bytes } | { ok: false; code: PasskeyRefusal } {
  // The limit comes before everything else, as in the contract (`proof_bytes` in webauthn.rs): a text that is too long
  // is refused as too long, whatever else is wrong with it.
  if (typeof text !== 'string' || textTooLong(text)) return { ok: false, code: 'text_too_long' };
  if (!text.startsWith(PASSKEY_PROOF_PREFIX)) return { ok: false, code: 'text_prefix' };
  const body = text.slice(PASSKEY_PROOF_PREFIX.length);
  // The alphabet only (so no padding), a possible length, and the one spelling of its bytes (unused bits zero).
  if (!/^[A-Za-z0-9_-]*$/u.test(body) || body.length % 4 === 1) return { ok: false, code: 'text_base64' };
  const bytes = base64UrlDecode(body);
  if (base64UrlEncode(bytes) !== body) return { ok: false, code: 'text_base64' };
  return { ok: true, bytes };
}

/** Reads a proof's text (`passkey:` ‖ base64url). Never throws. */
export function decodePasskeyProof(text: string): PasskeyProofDecode {
  const b = passkeyProofBytes(text);
  return b.ok ? decodePasskeyProofBytes(b.bytes) : b;
}
