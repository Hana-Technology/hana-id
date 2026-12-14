// The sign-in window's WebAuthn calls (docs/passkey-spec.md "Piece 6", 6.3 and 6.4, PR 6-2): the options of
// `navigator.credentials.create()` and `.get()`, the challenges, the device's answer in the relay's form, and what a
// refusal of the device means for the window. No screen and no network here: passkey-page.ts calls these from a click.
//
// SECURITY (6.7, the web's part):
//  1. The window signs only challenges it built: an ordinary one from the audience `passkey:<scope>`, the proof's end
//     time from the vault's authenticated auth-params and the session nonce's hash, which the window recomputes from
//     the same parameters it already checked against the vault's nonce; a registering one also names the passkey's id
//     and the key read at its creation in this window. Never a value from a message, a URL or a server.
//     Piece 6-5: a change to a waiting removal signs a `link_change` nonce the window recomputes too (core links.ts
//     `linkChangeNonce`), its action named by the window's own button; only the parts it can't know (identity keys,
//     the epoch, the salt) come from the vault's notice, on the same authenticated channel as auth-params.
//     Passkey linking piece 1 (D1059): a banner's Cancel or Remove signs the `link_change` nonce of the action its own
//     button names (`cancel` or `unlink`), recomputed here the same way; the notice's commitment names no action.
//  4. `userVerification: "required"`, `residentKey: "required"`, `attestation: "none"`, `rp.id` the auth origin's exact
//     host (the env's passkey domain, which the manifest pins to it), pinned in tests.
//  6. The user handle is 32 random bytes; the passkey's name holds the product's name and the time it was made, never
//     an email, a name or an app.
// There is no Signal API call anywhere (no way to ask the browser to forget a passkey), and a test fails on one.
import { type PasskeyChangeProve, type PasskeyProve, type PasskeyRemovalAction, type PasskeyRemovalChange, type RelayPasskeyAnswer, base64UrlDecode, base64UrlEncode, fromHex, linkAccountNonce, linkChangeNonce } from '@hana-id/core';
import {
  PASSKEY_ALG_ES256,
  PASSKEY_ALG_RS256,
  type PasskeyAlg,
  type PasskeyClaims,
  ordinaryChallenge,
  passkeyAud,
  passkeyCred,
  passkeyKeyFromSpki,
  passkeySessionNonce,
  registeringChallenge,
} from '@hana-id/core/passkey';
import { BRAND } from '@hana-id/brand';

/** COSE algorithm numbers (WebAuthn `pubKeyCredParams`): ES256 then RS256, in that order of preference. */
export const COSE_ES256 = -7;
export const COSE_RS256 = -257;
const ALG_OF_COSE: Readonly<Record<number, PasskeyAlg>> = Object.freeze({ [COSE_ES256]: PASSKEY_ALG_ES256, [COSE_RS256]: PASSKEY_ALG_RS256 });

/** The browser's credential calls, as the window uses them (`navigator.credentials`; tests give their own). */
export interface PasskeyCredentials {
  create(options: CredentialCreationOptions): Promise<Credential | null>;
  get(options: CredentialRequestOptions): Promise<Credential | null>;
}

/**
 * Whether this browser can ask for a passkey at all: `PublicKeyCredential` exists and `navigator.credentials` has both
 * calls. Many in-app browsers and old browsers have neither (6.3 F): the window then draws no passkey button.
 */
export function webAuthnIn(win: { PublicKeyCredential?: unknown; navigator?: { credentials?: unknown } }): PasskeyCredentials | null {
  try {
    if (typeof win.PublicKeyCredential !== 'function') return null;
    const c = win.navigator?.credentials as Partial<PasskeyCredentials> | undefined;
    if (!c || typeof c.create !== 'function' || typeof c.get !== 'function') return null;
    return { create: (o) => (c.create as PasskeyCredentials['create']).call(c, o), get: (o) => (c.get as PasskeyCredentials['get']).call(c, o) };
  } catch {
    return null;
  }
}

/** The values a sign-in's passkey challenges commit to, from the vault's authenticated auth-params. */
export interface PasskeySession {
  signer: string;
  scopeId: string;
  sessionPublicKey: Uint8Array;
  expiresAtMs: number;
  keyIndex: number;
  maxUses: number;
  salt: Uint8Array;
  /** The passkey proof's end time (auth-params `passkeyExpiresAtMs`). */
  passkeyExpiresAtMs: number;
}

/** The claims of every proof of this sign-in: the app's passkey audience, the end time, the session nonce's hash. */
function claimsOf(s: PasskeySession): PasskeyClaims {
  const nonce = passkeySessionNonce({ signer: s.signer, scopeId: s.scopeId, sessionPublicKey: s.sessionPublicKey, expiresAtMs: s.expiresAtMs, keyIndex: s.keyIndex, maxUses: s.maxUses, salt: s.salt });
  return { aud: passkeyAud(s.scopeId), expiresAtMs: s.passkeyExpiresAtMs, nonce };
}

/** The challenge of an ordinary proof (sign in with a passkey the chain holds). */
export function signInChallenge(s: PasskeySession): Uint8Array {
  const c = claimsOf(s);
  try {
    return ordinaryChallenge(c);
  } finally {
    c.nonce.fill(0);
  }
}

/**
 * Piece 6-4 (passkey-spec.md 6.3 E): the ordinary challenge of a later backup's `link_account` proof, built here from the
 * vault's commitment and this build's own signer and the login's scope (6.7 item 1: the nonce is recomputed, never
 * taken): the audience `passkey:<scope>`, the vault's end time, and `linkAccountNonce`'s 32 bytes, which the API and the
 * contract check against the account's root, the new sign-in, the epoch and the salt.
 */
export function linkAccountChallenge(signer: string, scopeId: string, p: PasskeyProve): Uint8Array {
  const c = p.commitment;
  const salt = Uint8Array.from(c.salt);
  const nonce = base64UrlDecode(linkAccountNonce(signer, scopeId, fromHex(c.rootIk), fromHex(c.newIk), c.epoch, salt));
  salt.fill(0);
  try {
    return ordinaryChallenge({ aud: passkeyAud(scopeId), expiresAtMs: p.expiresAtMs, nonce });
  } finally {
    nonce.fill(0);
  }
}

/**
 * Passkey linking piece 1 (D1059): the challenge of the ordinary proof for a banner's Cancel or Remove, when the
 * wallet's own passkey signed in: the passkey audience, the vault's end time and, as the nonce, the `link_change`
 * nonce of `action` (the window's button: `cancel` for a waiting sign-in, `unlink` for an active one) over the
 * commitment's root and member, epoch and salt, recomputed here.
 */
export function linkChangeChallenge(signer: string, scopeId: string, p: PasskeyChangeProve, action: 'cancel' | 'unlink'): Uint8Array {
  const c = p.commitment;
  const salt = Uint8Array.from(c.salt);
  const nonce = base64UrlDecode(linkChangeNonce(signer, scopeId, action, fromHex(c.rootIk), fromHex(c.memberIk), c.epoch, salt));
  salt.fill(0);
  try {
    return ordinaryChallenge({ aud: passkeyAud(scopeId), expiresAtMs: p.expiresAtMs, nonce });
  } finally {
    nonce.fill(0);
  }
}

/**
 * Piece 6-5: the challenge of the ordinary proof that changes a waiting removal: the sign-in's audience and end time,
 * and as its nonce the `link_change` nonce of `action` (`keep`: `cancel-retire-root`, the passkey acting as its own
 * root; `unlink`: the sign-in that asked as the member), recomputed here. Throws when `unlink` names nobody.
 */
export function removalChallenge(s: PasskeySession, change: PasskeyRemovalChange, action: PasskeyRemovalAction): Uint8Array {
  const member = action === 'keep' ? change.rootIk : change.by?.ik;
  if (!member) throw new Error('Nobody to remove');
  const salt = base64UrlDecode(change.salt);
  const nonce = base64UrlDecode(linkChangeNonce(s.signer, s.scopeId, action === 'keep' ? 'cancel-retire-root' : 'unlink', fromHex(change.rootIk), fromHex(member), change.epoch, salt));
  try {
    return ordinaryChallenge({ aud: passkeyAud(s.scopeId), expiresAtMs: s.passkeyExpiresAtMs, nonce });
  } finally {
    nonce.fill(0);
    salt.fill(0);
  }
}

/** A passkey this window made: its raw id, and its public key in the identity rule's form. */
export interface MadePasskey {
  id: Uint8Array;
  alg: PasskeyAlg;
  key: Uint8Array;
}

/**
 * Piece 6-4: whether a passkey just made stays on its device: the authenticator data's backup-eligible flag (BE, bit 3
 * of the flags byte after the 32-byte RP id hash) is 0. False (the general line, W13) when the browser doesn't say.
 */
export function madeDeviceBound(c: Credential | null): boolean {
  const r = (c as { response?: { getAuthenticatorData?: () => ArrayBuffer } } | null)?.response;
  if (!r || typeof r.getAuthenticatorData !== 'function') return false;
  try {
    const data = new Uint8Array(r.getAuthenticatorData());
    return data.length >= 37 && (data[32]! & 0x08) === 0;
  } catch {
    return false;
  }
}

/** The challenge of a registering proof (a passkey's first: it names its own id and key). */
export function registeringChallengeFor(s: PasskeySession, p: MadePasskey): Uint8Array {
  const c = claimsOf(s);
  try {
    return registeringChallenge(c, { cred: passkeyCred(p.id), alg: p.alg, key: p.key });
  } finally {
    c.nonce.fill(0);
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/**
 * The passkey's name in the device's list (W26): "Journear Passport · 11 Dec 2026, 14:05", the device's own time, so
 * two passkeys made here can be told apart. Written out without locale data, so every browser gives the same text.
 */
export function passkeyName(at: Date): string {
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${BRAND.product} · ${at.getDate()} ${MONTHS[at.getMonth()]!} ${at.getFullYear()}, ${two(at.getHours())}:${two(at.getMinutes())}`;
}

/** A buffer the browser takes (a copy, so the caller's bytes can be zeroed independently). */
const buf = (b: Uint8Array): ArrayBuffer => Uint8Array.from(b).buffer;

/**
 * `navigator.credentials.create()`'s options (6.3 C): the passkey domain `rpId` exactly; a random 32-byte user handle;
 * the name W26; ES256 then RS256; a discoverable passkey with user verification, no attestation; and
 * `excludeCredentials` the passkeys this browser made here before, so the device refuses a second one
 * (`InvalidStateError`). The challenge is random: the proof is the next prompt's, which names this passkey.
 */
export function createOptions(i: { rpId: string; excludeIds: readonly Uint8Array[]; userHandle: Uint8Array; challenge: Uint8Array; now: Date; timeout: number }): CredentialCreationOptions {
  const name = passkeyName(i.now);
  return {
    publicKey: {
      rp: { id: i.rpId, name: BRAND.product },
      user: { id: buf(i.userHandle), name, displayName: name },
      challenge: buf(i.challenge),
      timeout: i.timeout,
      pubKeyCredParams: [
        { type: 'public-key', alg: COSE_ES256 },
        { type: 'public-key', alg: COSE_RS256 },
      ],
      authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
      attestation: 'none',
      excludeCredentials: i.excludeIds.map((id) => ({ type: 'public-key' as const, id: buf(id) })),
    },
  };
}

/**
 * `navigator.credentials.get()`'s options: the passkey domain `rpId`, the challenge this window built, user
 * verification required. `allow`: the one passkey a registering prompt must use (its challenge names it); none for a
 * sign-in, so the device offers whichever passkey it holds for this domain (or another device's, by QR code).
 */
export function getOptions(i: { rpId: string; challenge: Uint8Array; timeout: number; allow?: Uint8Array }): CredentialRequestOptions {
  return {
    publicKey: {
      rpId: i.rpId,
      challenge: buf(i.challenge),
      timeout: i.timeout,
      userVerification: 'required',
      ...(i.allow ? { allowCredentials: [{ type: 'public-key' as const, id: buf(i.allow) }] } : {}),
    },
  };
}

/** No device sheet waits less than this, or longer than PROMPT_TIMEOUT_MAX_MS (WebAuthn's `timeout`, a hint). */
export const PROMPT_TIMEOUT_MIN_MS = 30_000;
export const PROMPT_TIMEOUT_MAX_MS = 300_000;
/** Time kept after a sheet for the relay and the vault's check, before the proof's end time (`passkeyExpiresAtMs`). */
export const PROMPT_MARGIN_MS = 30_000;

/**
 * How long the device's sheet may wait: the time left before the proof's end time, less PROMPT_MARGIN_MS, held to
 * PROMPT_TIMEOUT_MIN_MS … PROMPT_TIMEOUT_MAX_MS. Null when that time is already gone: the window then stops rather
 * than ask for a proof the vault would refuse.
 */
export function promptTimeout(passkeyExpiresAtMs: number, nowMs: number): number | null {
  const left = passkeyExpiresAtMs - nowMs - PROMPT_MARGIN_MS;
  if (!Number.isFinite(left) || left <= 0) return null;
  return Math.min(PROMPT_TIMEOUT_MAX_MS, Math.max(PROMPT_TIMEOUT_MIN_MS, Math.floor(left)));
}

/** What a refused device call means for the window (6.3 F, G). */
export type DeviceRefusal =
  /** The person closed the sheet, its time ran out, or the device has no passkey here (`NotAllowedError`, `AbortError`). */
  | 'cancelled'
  /** Create: this device already made a passkey here (`excludeCredentials`: `InvalidStateError`). */
  | 'exists'
  /** Create: the device can't make one (`NotSupportedError`, `ConstraintError`, or no public key read from it). */
  | 'unsupported'
  /** The page's domain isn't allowed (`SecurityError`): a set-up fault, never the person's. */
  | 'security'
  /** Anything else (`UnknownError`, a malformed answer): the same screens as a cancel, with the error's name kept. */
  | 'failed';

/** The window's reading of a device error. `call`: which call it came from (a create's other errors mean it can't make one). */
export function deviceRefusal(e: unknown, call: 'create' | 'get'): DeviceRefusal {
  const name = typeof e === 'object' && e !== null && typeof (e as { name?: unknown }).name === 'string' ? (e as { name: string }).name : '';
  if (name === 'NotAllowedError' || name === 'AbortError') return 'cancelled';
  if (name === 'SecurityError') return 'security';
  if (call === 'create' && name === 'InvalidStateError') return 'exists';
  if (call === 'create' && (name === 'NotSupportedError' || name === 'ConstraintError')) return 'unsupported';
  return call === 'create' ? 'unsupported' : 'failed';
}

/**
 * A code for the window's report: the device error's name, letters only, or `unknown`. Never its message. The window
 * shows it only as the support line ("Error code (for support): …", D853's form), never as words of its own.
 */
export function deviceErrorCode(e: unknown): string {
  const name = typeof e === 'object' && e !== null && typeof (e as { name?: unknown }).name === 'string' ? (e as { name: string }).name : '';
  return /^[A-Za-z]{1,40}$/u.test(name) ? `webauthn_${name.replace(/Error$/u, '').toLowerCase()}` : 'webauthn_unknown';
}

interface PublicKeyCredentialLike {
  type: string;
  rawId: ArrayBuffer;
  response: unknown;
}

const isPkc = (c: unknown): c is PublicKeyCredentialLike =>
  typeof c === 'object' && c !== null && (c as { type?: unknown }).type === 'public-key' && (c as { rawId?: unknown }).rawId instanceof ArrayBuffer && typeof (c as { response?: unknown }).response === 'object';

const bytes = (b: unknown): Uint8Array | null => (b instanceof ArrayBuffer ? new Uint8Array(b) : ArrayBuffer.isView(b) ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength) : null);

/**
 * The passkey a `create()` made: its raw id and the public key it reports (`getPublicKey()`, SPKI, read into the
 * identity rule's form; its algorithm must be the one `getPublicKeyAlgorithm()` names). Null when the device gave no
 * key this window can read (6.3 F: "This device can't make a passkey").
 */
export function madePasskey(c: Credential | null): MadePasskey | null {
  if (!isPkc(c)) return null;
  const r = c.response as { getPublicKey?: () => ArrayBuffer | null; getPublicKeyAlgorithm?: () => number };
  if (typeof r.getPublicKey !== 'function' || typeof r.getPublicKeyAlgorithm !== 'function') return null;
  let spki: Uint8Array | null;
  let cose: number;
  try {
    spki = bytes(r.getPublicKey());
    cose = r.getPublicKeyAlgorithm();
  } catch {
    return null;
  }
  const alg = ALG_OF_COSE[cose];
  if (!spki || alg === undefined) return null;
  let read: { alg: PasskeyAlg; key: Uint8Array };
  try {
    read = passkeyKeyFromSpki(spki);
  } catch {
    return null;
  }
  if (read.alg !== alg) return null;
  const id = new Uint8Array(c.rawId.slice(0));
  if (id.length < 1 || id.length > 1023) return null;
  return { id, alg, key: read.key };
}

/**
 * A `get()`'s answer in the relay's form (core relay.ts RelayPasskeyAnswer): the parts exactly as the browser returned
 * them. `registering`: the passkey this window made, whose key the vault needs (the challenge named it); the answer
 * must then be that passkey's. Null for anything that isn't an assertion of a public-key credential.
 */
export function relayAnswer(c: Credential | null, registering: MadePasskey | null): RelayPasskeyAnswer | null {
  if (!isPkc(c)) return null;
  const r = c.response as { authenticatorData?: unknown; clientDataJSON?: unknown; signature?: unknown };
  const authData = bytes(r.authenticatorData);
  const clientData = bytes(r.clientDataJSON);
  const sig = bytes(r.signature);
  if (!authData || !clientData || !sig) return null;
  const id = new Uint8Array(c.rawId);
  if (registering && (id.length !== registering.id.length || !id.every((b, i) => b === registering.id[i]))) return null;
  return {
    form: registering ? 'registering' : 'ordinary',
    id: base64UrlEncode(id),
    authData: base64UrlEncode(authData),
    clientData: base64UrlEncode(clientData),
    sig: base64UrlEncode(sig),
    ...(registering ? { key: { alg: registering.alg, key: base64UrlEncode(registering.key) } } : {}),
  };
}
