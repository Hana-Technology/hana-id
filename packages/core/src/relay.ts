// Login relay payload (docs/batch-b-spec.md "Login" steps 6 and 7): the callback page encrypts Google's answer under
// `relayKey` (AES-GCM-256, 12-byte random IV, AAD = relayAad(relayId)) and the vault (or the export window) decrypts
// it. The API stores only `{iv, ct}` and can neither read nor replace the token.
//
// SECURITY: the plaintext holds a Google ID token. Never log it; drop it once verified.
import { base64UrlDecode, base64UrlEncode, fromUtf8, toBytes, utf8 } from './bytes.ts';
import { relayAad } from './layouts.ts';
import { type EarlyLine, isEarlyLines } from './early-addresses.ts';
import { isTimings } from './timings.ts';

/**
 * The relay's route: one URL for every slot, so a browser keeps its CORS preflight across sign-ins, with the
 * slot's id in RELAY_ID_HEADER, so the id (also the OAuth `state`) is in no URL. GET adds `?wait=1..25`. The API also
 * still answers `/v1/login-relay/<relayId>`, the route before it, for pages built earlier.
 */
export const LOGIN_RELAY_PATH = '/v1/login-relay';
export const RELAY_ID_HEADER = 'x-hana-relay-id';

export const RELAY_IV_BYTES = 12;
export const RELAY_KEY_BYTES = 32;
/** The relay's body cap (12 KiB, enforced by the API too). */
export const RELAY_MAX_BODY_BYTES = 12_288;
/**
 * The largest plaintext a relay value may have: its ciphertext (plus the 16-byte tag), base64url in `{"iv","ct"}`, then
 * fits RELAY_MAX_BODY_BYTES with room to spare (33 + ⌈4·(9000 + 16)/3⌉ = 12 055 bytes). Every payload the format
 * allows fits: its largest token payload (an ID token of 4096 and an access token of 2048 characters beside it, case
 * B's proof and 8 timings) is about 6.6 KB (G-L7). encryptRelayValue refuses anything larger.
 */
export const RELAY_MAX_PLAINTEXT_BYTES = 9000;
const GOOGLE_ERROR = /^[a-z_]{1,64}$/u;

/**
 * What a login popup relays to the vault: a token (Google's, or an email token), Google's `error` code, or Google's
 * access token. `timings`: pk_test_ apps only, the login popup's stage durations (`authCheck`, `callback*`,
 * timings.ts), which the vault adds to the login's timings.
 *
 * Email login and linking, only in a login whose auth-params carried a `followKey`:
 * - `accessToken`: Google's access token beside the ID token, for the vault's google-match only (one-request mode's
 *   form; no popup sends it since that mode's removal);
 * - `access: 'follow'`: Google's access token is in follow-up slot 1 (second_request's silent request, or
 *   token_first's first request; in a token_first record-only login, `emailRecord`, for google-record);
 * - `caseB`: this popup's email step found the address's Google wallet (`verify` → `linkTicket`, the address's
 *   `sub`), and the user chose "Link and continue" before going to Google;
 * - `as`: what a token answering the vault's follow-up is (`link`: case A's `auto_link` token after the code step;
 *   `session`: an email login's token; `proof`: a link method's proof).
 * - `sealedEmail`: beside an email login's token, the issuer's `verify` answer's sealed address (opaque to the
 *   popup's relay and the vault; only the API opens it).
 */
export type RelayPayload =
  | RelayTokenPayload
  | RelayPasskeyPayload
  | RelayRemovalPayload
  | (({ accessToken: string } | { error: string; claim?: string } | { choice: MemberChoice }) & { timings?: Record<string, number> });

/** The popup's answer to `member_link`: go on with the sign-in, or stop it to remove this sign-in from the wallet. */
/**
 * A window's choice: `keep` and `remove` (a member's notice, a waiting passkey removal's `keep`); `other` only as the
 * answer to a passkey's `passkey_check` ("Use another way": the sign-in goes on with Google or email in a fresh leg,
 * `passkeySwitchLeg`) or to `use_other` (the same, with the method it names); `link` and `no` to `link_ask`; `yes` and
 * `no` to `google_before`. The vault refuses each anywhere else.
 */
export type MemberChoice = 'keep' | 'remove' | 'other' | 'link' | 'yes' | 'no';
const CHOICES: readonly string[] = ['keep', 'remove', 'other', 'link', 'yes', 'no'];

/** A claim name the popup may name beside `{error: 'token_has_pii'}` (the first claim outside the allow-list). */
export const RELAY_CLAIM_NAME = /^[A-Za-z0-9_.:-]{1,64}$/u;

/** A relayed token (RelayPayload's first form). */
export interface RelayTokenPayload {
  idToken: string;
  accessToken?: string;
  access?: 'follow';
  caseB?: CaseBProof;
  as?: 'link' | 'session' | 'proof';
  sealedEmail?: string;
  timings?: Record<string, number>;
}

/** Whether a relay payload is a token (rather than an access token or an error). */
export const isRelayToken = (p: RelayPayload): p is RelayTokenPayload => 'idToken' in p;

/**
 * A passkey's answer, as the sign-in window relays it (only in a sign-in whose auth-params offered `passkey`): the
 * parts of `navigator.credentials.get()`'s answer exactly as the browser returned them, base64url without padding.
 * It carries no claim: the vault builds the proof itself from its own `aud`, the `passkeyExpiresAtMs` it sent and the
 * session nonce, so a challenge the window built from anything else fails the proof's check.
 *
 * - `form`: `registering` for a passkey's first proof (its challenge names the key and the passkey's id, so the
 *   window sends `key`, the public key it read at creation, in the identity rule's form); `ordinary` otherwise (no
 *   key: the vault finds the record).
 * - `id`: the credential's raw id (1 to 1023 bytes); `authData`, `clientData`: the two signed statements;
 *   `sig`: the signature as the authenticator gave it (ES256: DER; RS256: 256 bytes).
 *
 * SECURITY: an answer is a credential while it is fresh. Never log it; drop it once used.
 */
export interface RelayPasskeyAnswer {
  form: 'registering' | 'ordinary';
  id: string;
  authData: string;
  clientData: string;
  sig: string;
  key?: { alg: 1 | 2; key: string };
}

/** A passkey's answer in a relay slot (RelayPayload's passkey form). */
export interface RelayPasskeyPayload {
  passkey: RelayPasskeyAnswer;
  /**
   * The backup chosen at sign-up: an email token for the sign-up's `signup_backup` nonce, only beside a registering
   * answer. The vault judges it and sends it as the passkey login's `linkJwt`, covered by the session key's signature.
   */
  backup?: string;
  timings?: Record<string, number>;
}

/** Whether a relay payload is a passkey's answer. */
export const isRelayPasskey = (p: RelayPayload): p is RelayPasskeyPayload => 'passkey' in p;

/**
 * What the passkey holder chose on a waiting removal's screen, with the passkey's
 * answer to the challenge the window built for it. `keep`: stop the removal (`cancel_retire_root`, the `link_change`
 * action `cancel-retire-root`, the passkey acting as its own root); `unlink`: remove the sign-in that asked
 * (`unlink_identity`, the action `unlink`, that sign-in as the member). The answer is an ordinary one, as the browser
 * gave it; the vault builds the proof from its own claims (the change's nonce it recomputes, the sign-in's end time).
 */
export type PasskeyRemovalAction = 'keep' | 'unlink';
export const PASSKEY_REMOVAL_ACTIONS: readonly PasskeyRemovalAction[] = Object.freeze(['keep', 'unlink']);

/** The window's answer to `passkey_check` `removal_waiting` that changes the removal (RelayPayload's removal form). */
export interface RelayRemovalPayload {
  removal: { action: PasskeyRemovalAction; passkey: RelayPasskeyAnswer };
}

/** Whether a relay payload is a change to a removal (`{removal}`). */
export const isRelayRemoval = (p: RelayPayload): p is RelayRemovalPayload => 'removal' in p;

/** The bounds of a relayed passkey answer's parts, in bytes (each the contract's own, or WebAuthn's). */
export const PASSKEY_ANSWER_LIMITS = Object.freeze({ id: [1, 1023], authData: [37, 512], clientData: [1, 1024], sig: [8, 256] } as const);
/** The public key's one byte form by algorithm (ES256 1: 33 bytes; RS256 2: 267 bytes). */
const PASSKEY_KEY_BYTES: Readonly<Record<number, number>> = Object.freeze({ 1: 33, 2: 267 });

/** A base64url text (no padding) of `min` to `max` bytes, in its one spelling. */
function isB64Bytes(v: unknown, min: number, max: number): v is string {
  if (typeof v !== 'string' || v.length === 0 || v.length > Math.ceil((max * 4) / 3) || !/^[A-Za-z0-9_-]+$/u.test(v)) return false;
  let bytes: Uint8Array;
  try {
    bytes = base64UrlDecode(v);
  } catch {
    return false;
  }
  return bytes.length >= min && bytes.length <= max && base64UrlEncode(bytes) === v;
}

export function isRelayPasskeyAnswer(v: unknown): v is RelayPasskeyAnswer {
  if (!isObj(v)) return false;
  const keys = Object.keys(v);
  if (!keys.every((k) => ['form', 'id', 'authData', 'clientData', 'sig', 'key'].includes(k))) return false;
  const L = PASSKEY_ANSWER_LIMITS;
  if (!isB64Bytes(v.id, L.id[0], L.id[1]) || !isB64Bytes(v.authData, L.authData[0], L.authData[1]) || !isB64Bytes(v.clientData, L.clientData[0], L.clientData[1]) || !isB64Bytes(v.sig, L.sig[0], L.sig[1])) return false;
  if (v.form === 'ordinary') return v.key === undefined;
  if (v.form !== 'registering' || !isObj(v.key) || Object.keys(v.key).length !== 2) return false;
  const size = PASSKEY_KEY_BYTES[v.key.alg as number];
  return (v.key.alg === 1 || v.key.alg === 2) && size !== undefined && isB64Bytes(v.key.key, size, size);
}

/** Case B: proof that this popup ran the email step for the address whose `sub` is `emailSub`. */
export interface CaseBProof {
  linkTicket: string;
  emailSub: string;
}
/** At most this many popup timings ride along in the slot. */
export const RELAY_TIMINGS_MAX_KEYS = 8;
/** Google's access tokens are well under 2 KiB. */
export const ACCESS_TOKEN_MAX = 2048;

/** The relay slot value, base64url. */
export interface RelayCiphertext {
  iv: string;
  ct: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isAccessToken = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= ACCESS_TOKEN_MAX && /^[\x21-\x7e]+$/u.test(v);
const isCaseB = (v: unknown): v is CaseBProof =>
  isObj(v) &&
  Object.keys(v).length === 2 &&
  typeof v.linkTicket === 'string' &&
  /^[A-Za-z0-9_-]{22,64}$/u.test(v.linkTicket) &&
  typeof v.emailSub === 'string' &&
  /^e1\.[A-Za-z0-9_-]{43}$/u.test(v.emailSub);
const TOKEN_EXTRAS: readonly string[] = ['accessToken', 'access', 'caseB', 'as', 'sealedEmail'];
/** The issuer's sealed address (@hana-id/email sealed.ts): `se1.` and base64url, at most 1024 characters. */
export const isSealedEmailText = (v: unknown): v is string => typeof v === 'string' && v.length > 4 && v.length <= 1024 && /^se1\.[A-Za-z0-9_-]+$/u.test(v);

/**
 * True for `{idToken[, accessToken | access, caseB, as]}`, `{passkey}` (RelayPasskeyAnswer), `{accessToken}` or
 * `{error: ^[a-z_]{1,64}$}` (with `claim` only beside `token_has_pii`: the popup refused an ID token before relaying
 * it), each with an optional `timings` record.
 */
export function isRelayPayload(v: unknown): v is RelayPayload {
  if (!isObj(v)) return false;
  const keys = Object.keys(v).filter((k) => k !== 'timings');
  if ('timings' in v && !(isTimings(v.timings) && Object.keys(v.timings).length <= RELAY_TIMINGS_MAX_KEYS)) return false;
  if (keys.includes('idToken')) {
    if (!keys.every((k) => k === 'idToken' || TOKEN_EXTRAS.includes(k))) return false;
    if (typeof v.idToken !== 'string' || v.idToken.length === 0 || v.idToken.length > 4096) return false;
    if (v.accessToken !== undefined && (!isAccessToken(v.accessToken) || v.access !== undefined)) return false;
    if (v.access !== undefined && v.access !== 'follow') return false;
    if (v.caseB !== undefined && !isCaseB(v.caseB)) return false;
    if (v.sealedEmail !== undefined && !isSealedEmailText(v.sealedEmail)) return false;
    return v.as === undefined || v.as === 'link' || v.as === 'session' || v.as === 'proof';
  }
  if (keys.includes('passkey')) {
    if (!isRelayPasskeyAnswer(v.passkey)) return false;
    if (keys.length === 1) return true;
    // A sign-up's backup: an email token (JWS JSON), only with a registering answer.
    return keys.length === 2 && keys.includes('backup') && v.passkey.form === 'registering' && typeof v.backup === 'string' && v.backup.startsWith('{') && v.backup.length <= 4096;
  }
  if (keys.includes('removal')) {
    // A removal's change is answered with an ordinary proof only (the passkey already has its record), and no timings.
    const r = v.removal;
    return (
      keys.length === 1 &&
      !('timings' in v) &&
      isObj(r) &&
      Object.keys(r).length === 2 &&
      (PASSKEY_REMOVAL_ACTIONS as readonly unknown[]).includes(r.action) &&
      isRelayPasskeyAnswer(r.passkey) &&
      r.passkey.form === 'ordinary'
    );
  }
  if (keys.length === 2 && keys.includes('error') && keys.includes('claim')) {
    return v.error === 'token_has_pii' && typeof v.claim === 'string' && RELAY_CLAIM_NAME.test(v.claim);
  }
  if (keys.length !== 1) return false;
  if (keys[0] === 'accessToken') return isAccessToken(v.accessToken);
  if (keys[0] === 'error') return typeof v.error === 'string' && GOOGLE_ERROR.test(v.error);
  if (keys[0] === 'choice') return typeof v.choice === 'string' && CHOICES.includes(v.choice);
  return false;
}

async function importKey(relayKey: Uint8Array, usage: 'encrypt' | 'decrypt'): Promise<CryptoKey> {
  if (relayKey.length !== RELAY_KEY_BYTES) throw new Error(`relayKey must be ${RELAY_KEY_BYTES} bytes`);
  // importKey keeps its own copy: the one made for it is zeroed straight after.
  const raw = toBytes(relayKey);
  try {
    return await crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, [usage]);
  } finally {
    raw.fill(0);
  }
}

/** Encrypts the callback's payload for `relayId`. */
export function encryptRelayPayload(relayKey: Uint8Array, relayId: string, payload: RelayPayload): Promise<RelayCiphertext> {
  if (!isRelayPayload(payload)) throw new Error('Malformed relay payload');
  return encryptRelayValue(relayKey, relayId, payload);
}

/** Decrypts and validates a relay slot value. Throws (without detail) if it doesn't decrypt under `relayKey` for `relayId`. */
export function decryptRelayPayload(relayKey: Uint8Array, relayId: string, value: RelayCiphertext): Promise<RelayPayload> {
  return decryptRelayValue(relayKey, relayId, value, isRelayPayload);
}

// ---- the vault's follow-up notices to the login popup (build plan batch 8b) ----

/**
 * A sign-in the vault asks the popup for: Google with this nonce (and the account to pick, `loginHint`, a Google
 * `sub`), or an email code with this purpose and commitment (the issuer computes the nonce from it). `address`: a Google
 * sign-in being added to a wallet while each address may have one wallet only, so the window first asks Google for the
 * account's address and tells the email service (`google-seen`), then for the token of `nonce` from that same account.
 */
export type FollowProve =
  | { method: 'google'; nonce: string; loginHint: string | null; address?: true }
  | { method: 'email'; purpose: 'session' | 'link_new' | 'link_account' | 'link_change'; commitment: Record<string, unknown> };

/**
 * How long after a sign-in method starts opening a wallet it counts as recent: the sign-in window shows a recent one as
 * a full banner at every sign-in. An older one is still offered to the wallet's own sign-in (its root) with Remove, as
 * one quiet line that each device shows once. The vault (which banners it sends), the sign-in window (how it shows
 * them) and Passport Home (what it tells the user) all read this one value.
 */
export const RECENT_LINK_MS = 7 * 24 * 3_600_000;

/** Whether a member active since `effectiveAtMs` is still recent at `nowMs` (both on the server-corrected clock). */
export const isRecentLink = (effectiveAtMs: number, nowMs: number): boolean => effectiveAtMs > nowMs - RECENT_LINK_MS;

// The spec's "Notices".
/** A link banner: a sign-in method of this wallet's account, and what this popup may do about it. */
export interface LinkBanner {
  provider: string;
  status: 'pending' | 'active';
  /** When the method was (or will be) able to open the wallet. */
  effectiveAtMs: number;
  /** Made by this login. */
  fresh: boolean;
  /**
   * Cancel (pending) or remove (active) it with a fresh sign-in of this login's method, when this identity may: a
   * Google or email sign-in again (FollowProve), or, for the wallet's own passkey, one more prompt of that passkey
   * (PasskeyChangeProve).
   */
  action?: { kind: 'cancel' | 'unlink'; prove: FollowProve | PasskeyChangeProve };
}

/**
 * The passkey's proof for a banner's Cancel or Remove, when the
 * wallet's own passkey signed in (a passkey is only ever a root). The window builds the challenge itself: the nonce
 * is the `link_change` nonce of the action its own button names (`cancel` or `unlink`, core links.ts
 * `linkChangeNonce`) over the auth-params' signer and scope, the root's and the member's identity keys, the epoch and
 * the salt; the audience `passkey:<scope>`; the end time `expiresAtMs`. `credentialId` (base64url) is the passkey that
 * signed in, for the device's sheet only (`allowCredentials`). The commitment names no action: a notice can't make a
 * click on "Cancel this link" sign a removal. The vault recomputes the nonce from its own offer and checks the answer
 * under the record this sign-in was checked under.
 */
export interface PasskeyChangeProve {
  method: 'passkey';
  purpose: 'link_change';
  commitment: { rootIk: string; memberIk: string; epoch: number; salt: number[] };
  expiresAtMs: number;
  credentialId: string;
}

/**
 * What the vault tells the popup after Google's (or the email step's) answer, in the follow-up slots 2, 4, 6, …; the
 * popup answers a notice in slot `n` (a token or `{error}`) in slot `n + 1`.
 * - `link_code`: case A, not Google-hosted: "Link and continue" (google-match prepared a code to `to`, a…@domain,
 *   sent by `resend` after the click) or "Sign in with email".
 * - `use_email`: case A that can't link (the email's account already has a Google sign-in, or is full): only "Sign in
 *   with email" (never a second wallet).
 * - `email_consent`: a Google identity without a wallet whose address google-match couldn't read, because the user
 *   declined Google's email permission (`declined`) or picked another Google account on Google's screen
 *   (`account_mismatch`): the popup explains why it is needed and offers "Sign in with email instead" (an email login,
 *   `as: 'session'`) or "Try Google again" (the access request again, `login_hint` the signed-in `sub`, whose answer,
 *   `{accessToken}` or `{error}`, is the reply). `link`: this Google account is being added to a wallet, and the email
 *   service doesn't know its address yet: Google again, or Cancel; never an email sign-in. Its answer is `{error:
 *   'google_email_unverified'}` when Google says that this account's address isn't confirmed.
 * - `prove`: a link method's proof (`hana.linkAccount`'s two sign-ins).
 * - `done`: the vault's last word: close, or show these banners first.
 * - `stop`: the login ended with `code` (`link_pending`: this method's link activates at `effectiveAtMs`).
 * - `link_waiting`: the login ended `link_pending` because this email sign-in is itself a pending member of an
 *   account whose root signs in with `provider` (`google`, `email`, or `passkey`); the popup
 *   says so, with when the link starts working, and offers to cancel it with `prove` (an email code over the
 *   `link_change` nonce for this member) or to keep it.
 * - `link_cancel`: what became of that cancel (`code`, for support, when it wasn't made or can't be told).
 * - `member_link`: before the sign-in goes on, this sign-in (`method`) is an active member of an account whose root
 *   signs in with `rootProvider`, since `sinceMs`, made as `how` says; the popup asks "That was me" or "Remove this
 *   link" (answered `{choice}`), and skips the question in a browser where the user chose "That was me" (formerly
 *   "Don't ask again on this device") for this link (`linkId`, an opaque hash of the link).
 *   `rootRemoved` (a passkey root only): that passkey's removal is in force since `atMs`, so the popup says the
 *   passkey was removed instead of saying it opens the wallet.
 * - `member_remove`: the removal's proof (a fresh sign-in of this method over the `link_change` "unlink" nonce).
 * - `member_removed`: what became of that removal (`code`, for support, when it wasn't made or can't be told).
 *
 * Four notices need no answer (the popup reads the next notice slot at once) and say how far the wallet has got while
 * its key is still on its way. They carry only shortened addresses (`EarlyLine`), never a whole one:
 * - `early_found`: this sign-in opens a wallet the vault recognised; `lines` are the shortened addresses it may show,
 *   still loading (0 to 3: none when no record may be shown yet);
 * - `early_new`: a first sign-in, the wallet is being created;
 * - `early_confirmed`: the key arrived; `lines` are the shortened forms of the key's own addresses (1 to 3);
 * - `early_discard`: what `early_found` or `early_new` showed no longer holds: back to the plain wait.
 *
 * One notice is a passkey sign-in's, before anything is sent (only in a sign-in that offered `passkey`):
 * - `passkey_check`: the vault could not open a wallet with the passkey's answer yet, and the sign-in waits for the
 *   window. `result`: `not_ready` (no record of this passkey on chain: a sign-up that never finished, or providers a
 *   moment behind); `unchecked` (the chain could not be checked: a provider down, the two disagreeing, or the vault's
 *   own check refused the proof, `code` its refusal); `removed` (a removal of this passkey is in force since
 *   `effectiveAtMs`); `removal_waiting` (a removal takes force at `effectiveAtMs`). With a removal, `waitMs` is its
 *   wait (the time from its request to `effectiveAtMs`: the window writes the date with the time when it is under a
 *   day, core removal-text.ts), and `recorded` says the chain recorded a removal in force. The window answers in the next
 *   slot with another passkey answer (`{passkey}`: try again, or a registering proof that finishes a sign-up), with
 *   `{choice: 'keep'}` after `removal_waiting` only (go on signing in), or with `{error}` (the user stopped).
 *   On `removal_waiting`, `self` says the passkey itself asked (else another sign-in of the wallet did), and
 *   `change` (only when the vault can still relay a change and tell its outcome in this sign-in) holds what the
 *   window's challenges for "Keep this passkey" and "Remove that sign-in" commit to (PasskeyRemovalChange); the window
 *   may then answer `{removal}` (RelayRemovalPayload).
 * - `passkey_removal`: what became of that change. `action` is the window's; `outcome`: `done` (stopped,
 *   or the sign-in removed), `none` (a stop found no removal waiting: someone else stopped it), `refused` (nothing
 *   changed: `code` says why, PasskeyRemovalFailure), `late` (the removal took force first: `effectiveAtMs` is when),
 *   `unknown` (it can't be told whether it was made: `code`). With a removal still waiting, `effectiveAtMs` and `waitMs`
 *   date it. The window answers `{choice: 'keep'}` (go on signing in) or `{error}`; after `late` only `{error}`.
 *
 * A passkey wallet's backup added later: `leave` may carry `backup` (the window stays to
 * offer a backup), `done` then carries the `link_new` proofs for it (`backup`), and the root's own proof is a `prove`
 * notice whose provider is `passkey` (PasskeyProve). A `done` sent instead of the proofs, with nothing added, carries
 * `noBackup: true` when the wallet may still have no backup (a signing call waits, or the account couldn't be read):
 * the window that chose one says "Backup not added." and offers it again at the next sign-in. Without it (the
 * wallet got a backup some other way meanwhile) the window finishes as a plain `done`. `member_link` may name `passkey` as the other sign-in (a passkey is
 * only ever a root).
 *
 * One notice is a backup's (a Google or email sign-in of a wallet made with a passkey), before its wallet opens:
 * - `removal_waiting`: the removal of the wallet's passkey takes force at `effectiveAtMs` (`waitMs`: its wait, for the
 *   date's form). `self`: this very sign-in asked for it (else another sign-in of the wallet did). `prove` (only when
 *   the vault can still relay a stop and tell its outcome in this sign-in): the fresh sign-in of this method that
 *   "Keep this passkey" needs, over the `link_change` nonce of `cancel-retire-root` for this sign-in as the actor
 *   (Google: the nonce and the account; email: a code over the commitment). The window answers `{choice: 'keep'}`
 *   (Continue: go on signing in, the removal left waiting), that proof (`{idToken, as: 'proof'}`), or `{error}` (the
 *   check didn't finish: nothing is sent). After a proof or an error the vault says what became of the stop with
 *   `passkey_removal` (`action: 'keep'`), answered `{choice: 'keep'}` (go on signing in, after `late` too: the
 *   backup itself still opens the wallet) or `{error}`.
 *
 * Three notices belong to a first sign-in here, when the API didn't open a new wallet because the person's other
 * sign-in may already have one (Google and email with the same address open the same wallet):
 * - `link_ask`: only in an app without email login, a Google sign-in whose address already opens a wallet by email. The
 *   window asks "Link and continue" (`{choice: 'link'}`) or "No" (`{choice: 'no'}`, then the sign-in choices in a fresh
 *   leg, `passkeySwitchLeg`). With `challenge` the person has already said yes and the address needs a code first: the
 *   window sends it and answers with the code's token (`as: 'link'`). `canLink: false`: the two can't be joined here, so
 *   the window points to Passport Home; no answer is read.
 * - `use_other`: the sign-in goes on with `method`, in a fresh leg the window opens after `{choice: 'other'}`. `why`:
 *   that method was just used here (`in_use`), or already opens a wallet for this address (`has_wallet`; only Google,
 *   and `root: 'passkey'` when that wallet was made with a passkey).
 * - `google_before`: "Used Google here before?". `{choice: 'yes'}` goes on with Google in a fresh leg (an app without
 *   Google opens none: the vault's next notice says where to go), `{choice: 'no'}` goes on with this sign-in. `backup`:
 *   asked of an email being added to a wallet (a passkey's sign-up with a backup too), where a "yes" opens no leg either:
 *   the vault's next notice is its end. `another` (with `backup` only): that wallet has a Google sign-in already, so the
 *   question is about another Google account. Both name the email being added.
 *
 * One notice lets the window go (instant sign-in's step 1): `leave`, written once the sign-in has reached its
 * `chain` step with no link attached in an app without the `at_login` email sheet, when nothing after that point can
 * need the window. `banners` are the wallet's link banners as the vault read them then, without any action (no proof
 * is asked here): the popup keeps only those worth showing in this browser (an older link already dismissed here is
 * not). None: it says "Signed in" and closes itself (`hana:auth-progress` `left`); some: it stays and reads the next
 * notice as before (the last word, `done`, comes with the banners and their actions). It needs no answer. From the
 * moment it is written, the vault takes a closed window as "left", never as a cancel.
 */
export type FollowNotice =
  | { t: 'link_code'; challengeId: string; expiresAtMs: number; to: string }
  | { t: 'use_email'; reason: 'provider_taken' | 'account_full' | 'unavailable' }
  | { t: 'email_consent'; reason: 'declined' | 'account_mismatch'; loginHint: string; link?: true }
  | { t: 'prove'; why: 'link_new' | 'link_account'; prove: FollowProve | PasskeyProve; provider: string }
  | { t: 'done'; banners: LinkBanner[]; backup?: BackupProves; noBackup?: true }
  | { t: 'stop'; code: string; effectiveAtMs?: number; banners?: LinkBanner[] }
  | { t: 'link_waiting'; provider: string; effectiveAtMs: number; prove: FollowProve }
  | { t: 'link_cancel'; outcome: LinkCancelOutcome; code?: string }
  | { t: 'member_link'; method: string; rootProvider: string; sinceMs: number; linkId: string; how: MemberLinkHow; rootRemoved?: { atMs: number; waitMs: number } }
  | { t: 'member_remove'; prove: FollowProve }
  | { t: 'member_removed'; outcome: MemberRemoveOutcome; code?: string }
  | { t: 'early_found'; lines: EarlyLine[] }
  | { t: 'early_new' }
  | { t: 'early_confirmed'; lines: EarlyLine[] }
  | { t: 'early_discard' }
  | { t: 'leave'; banners: LinkBanner[]; backup?: BackupOffer }
  | { t: 'passkey_check'; result: PasskeyCheckResult; effectiveAtMs?: number; waitMs?: number; recorded?: true; code?: string; self?: true; change?: PasskeyRemovalChange }
  | { t: 'passkey_removal'; action: PasskeyRemovalAction; outcome: PasskeyRemovalOutcome; code?: string; effectiveAtMs?: number; waitMs?: number }
  | { t: 'removal_waiting'; effectiveAtMs: number; waitMs: number; self?: true; prove?: FollowProve }
  // A backup's sign-in to a wallet made with a passkey where the NEAR providers don't agree whether the passkey's
  // removal waits (or one didn't answer) and none shows one to date: said, with Continue only (`{choice: 'keep'}`).
  | { t: 'removal_unchecked' }
  | { t: 'link_ask'; canLink: boolean; challenge?: { challengeId: string; expiresAtMs: number; to: string } }
  | { t: 'use_other'; method: 'google' | 'email'; why: 'in_use' | 'has_wallet'; root?: 'passkey' }
  | { t: 'google_before'; backup?: true; another?: true };

/**
 * What a window's challenge for a change to a waiting removal commits to: the `link_change` nonce's parts
 * the window can't know itself. The window recomputes the nonce (core links.ts `linkChangeNonce`) with the action its
 * own button names, so a notice can't make a click on "Keep this passkey" sign anything else. Identity keys only, never
 * a `sub`: the passkey's own (the account's root), the account's epoch, the vault's fresh salt (32 bytes, base64url),
 * and, only when the passkey may remove it, the sign-in that asked (`by`: its identity key and its kind, for the words).
 */
export interface PasskeyRemovalChange {
  rootIk: string;
  epoch: number;
  salt: string;
  by?: { ik: string; provider: 'google' | 'email' };
}

/** What became of a change to a removal (the `passkey_removal` notice). */
export type PasskeyRemovalOutcome = 'done' | 'none' | 'refused' | 'late' | 'unknown';
export const PASSKEY_REMOVAL_OUTCOMES: readonly PasskeyRemovalOutcome[] = Object.freeze(['done', 'none', 'refused', 'late', 'unknown']);

/**
 * Which of the removal flow's lines a refusal's code takes: H `not_you` (the proof wasn't checked), J `none`, L `late`, M `changed` (the ways to sign in changed), N
 * `busy` (nothing was sent, or nothing executed), O `unknown` (it may have been sent). `code` is the API's code, or a
 * `link_refused` / `contract_rejected` answer's `reason`. Anything not listed can't be told apart from a send: O.
 * I `not_proved` is a backup's only (`removal_waiting`): its fresh sign-in for "Keep this passkey" didn't finish (the
 * code step's own reason, or `google_not_proved`), so the vault got no proof and sent nothing.
 */
export type PasskeyRemovalFailure = 'not_you' | 'none' | 'late' | 'changed' | 'busy' | 'not_proved' | 'unknown';
/** A backup's Google check for "Keep this passkey" that didn't finish (cancelled on Google's screen, or an error). */
export const GOOGLE_NOT_PROVED = 'google_not_proved';
/** The email code step's reasons for a check that didn't finish (auth/email-page.ts `Reason`). */
export const EMAIL_NOT_PROVED: readonly string[] = Object.freeze(['email_cancelled', 'email_code_invalid', 'email_challenge_expired', 'email_rate_limited', 'email_unavailable']);
const REMOVAL_FAILURES: Readonly<Record<string, PasskeyRemovalFailure>> = Object.freeze({
  [GOOGLE_NOT_PROVED]: 'not_proved',
  ...Object.fromEntries(EMAIL_NOT_PROVED.map((c) => [c, 'not_proved' as const])),
  token_invalid: 'not_you',
  scope_mismatch: 'not_you',
  unregistered_client: 'not_you',
  passkey_not_set_up: 'not_you',
  registering_proof: 'not_you',
  no_removal: 'none',
  sign_in_removed: 'late',
  link_mismatch: 'changed',
  stale_epoch: 'changed',
  not_in_account: 'changed',
  not_a_passkey: 'changed',
  last_sign_in: 'changed',
  no_such_member: 'changed',
  cannot_unlink_root: 'changed',
  not_allowed: 'changed',
  removal_waiting: 'changed',
  rate_limited: 'busy',
  rate_limiter_unavailable: 'busy',
  passkey_relays_stopped: 'busy',
  config_unavailable: 'busy',
  contract_paused: 'busy',
  links_unavailable: 'busy',
  link_pending: 'busy',
  bad_request: 'busy',
  nonce_mismatch: 'busy',
  token_expired: 'busy',
  near_unavailable: 'busy',
  near_rejected: 'busy',
  relayer_busy: 'busy',
  relayer_unconfigured: 'busy',
  method_not_allowed: 'busy',
  not_found: 'busy',
});
export const passkeyRemovalFailure = (code: string): PasskeyRemovalFailure => (Object.hasOwn(REMOVAL_FAILURES, code) ? (REMOVAL_FAILURES[code] as PasskeyRemovalFailure) : 'unknown');

/** Why a passkey's answer opened no wallet yet (the `passkey_check` notice). */
export type PasskeyCheckResult = 'not_ready' | 'unchecked' | 'removed' | 'removal_waiting' | 'backup_refused';
export const PASSKEY_CHECK_RESULTS: readonly PasskeyCheckResult[] = Object.freeze(['not_ready', 'unchecked', 'removed', 'removal_waiting', 'backup_refused']);

/** The follow-up notices that need no answer: the popup shows them and reads the next notice slot at once. */
export const isUnansweredNotice = (n: FollowNotice): n is Extract<FollowNotice, { t: 'early_found' | 'early_new' | 'early_confirmed' | 'early_discard' }> =>
  n.t === 'early_found' || n.t === 'early_new' || n.t === 'early_confirmed' || n.t === 'early_discard';

/**
 * How the link was made, as far as the chain and the issuer say: by a choice the user made in a sign-in window
 * (`chosen`: "Link and continue", or an app's add-a-sign-in), or possibly automatically for the same person's Gmail or
 * Google Workspace address, which the vault couldn't rule out (`automatic`: the words then don't push removal).
 */
export type MemberLinkHow = 'chosen' | 'automatic';

/** A member's removal of itself: made, already gone before it was sent, refused (still linked), or not known. */
export type MemberRemoveOutcome = 'removed' | 'already_removed' | 'not_removed' | 'unknown';
const MEMBER_REMOVE_OUTCOMES: readonly string[] = ['removed', 'already_removed', 'not_removed', 'unknown'];

/**
 * A pending link's cancel from the email that is waiting to join: made (`cancelled`), already gone before it
 * was sent (`already_cancelled`), too late because the waiting period ended (`now_active`), refused with the link
 * still waiting (`not_cancelled`), or not known because the chain couldn't be read after a failure (`unknown`).
 */
export type LinkCancelOutcome = 'cancelled' | 'already_cancelled' | 'now_active' | 'not_cancelled' | 'unknown';
const LINK_CANCEL_OUTCOMES: readonly string[] = ['cancelled', 'already_cancelled', 'now_active', 'not_cancelled', 'unknown'];

const isMsValue = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const isShortText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length >= 1 && v.length <= max && !/[\u0000-\u001f\u007f]/u.test(v);
const isProvider = (v: unknown): v is string => v === 'google' || v === 'email';

/**
 * The passkey's proof for a backup added later, `link_account` over the wallet's
 * account. The window builds the challenge itself: the nonce from the commitment (`linkAccountNonce` over
 * the auth-params' signer and scope, the root's and the new identity's keys, the epoch and the salt), the audience
 * `passkey:<scope>`, and the end time `expiresAtMs`; `credentialId` (base64url) is the passkey that signed in, for the
 * device's sheet only (`allowCredentials`). Without it (the session was opened another way, so the vault doesn't
 * know the passkey's id) the sheet lists every passkey of the site, and the vault's check decides: only this wallet's
 * passkey proves it. Only ever in a `prove` notice whose provider is `passkey`.
 */
export interface PasskeyProve {
  method: 'passkey';
  purpose: 'link_account';
  commitment: { rootIk: string; newIk: string; epoch: number; salt: number[] };
  expiresAtMs: number;
  credentialId?: string;
}

/**
 * The later backup the vault offers a passkey wallet with no backup, active or
 * waiting. In `leave` (the window stays to offer it; `deviceBound`: the passkey stays on its device, the authenticator's
 * backup-eligible flag was 0, so the window says so) and in `done`, with the proofs the new sign-in's step needs
 * (`link_new`, one per method offered) and `deviceBound` again (a window that did not leave at `leave` offers it here). The
 * window answers `done` with that step's token (`as: 'proof'`) or `{choice: 'keep'}`.
 */
export interface BackupOffer {
  deviceBound: boolean;
}
export interface BackupProves extends BackupOffer {
  google: Extract<FollowProve, { method: 'google' }>;
  email?: Extract<FollowProve, { method: 'email' }>;
}

const isHex64 = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/u.test(v);
const isSaltArray = (v: unknown): v is number[] => Array.isArray(v) && v.length >= 16 && v.length <= 64 && v.every((b) => Number.isInteger(b) && b >= 0 && b <= 255);

export function isPasskeyProve(v: unknown): v is PasskeyProve {
  if (!isObj(v)) return false;
  const keys = Object.keys(v);
  // `credentialId` may be left out (then exactly four fields), never sent as anything but an id.
  if (keys.length !== (Object.hasOwn(v, 'credentialId') ? 5 : 4) || v.method !== 'passkey' || v.purpose !== 'link_account') return false;
  const c = v.commitment;
  return (
    isObj(c) &&
    Object.keys(c).length === 4 &&
    isHex64(c.rootIk) &&
    isHex64(c.newIk) &&
    c.rootIk !== c.newIk &&
    isMsValue(c.epoch) &&
    isSaltArray(c.salt) &&
    isMsValue(v.expiresAtMs) &&
    (!Object.hasOwn(v, 'credentialId') || (typeof v.credentialId === 'string' && /^[A-Za-z0-9_-]{1,1366}$/u.test(v.credentialId)))
  );
}

export function isPasskeyChangeProve(v: unknown): v is PasskeyChangeProve {
  if (!isObj(v)) return false;
  if (Object.keys(v).length !== 5 || v.method !== 'passkey' || v.purpose !== 'link_change') return false;
  const c = v.commitment;
  return (
    isObj(c) &&
    Object.keys(c).length === 4 &&
    isHex64(c.rootIk) &&
    isHex64(c.memberIk) &&
    c.rootIk !== c.memberIk &&
    isMsValue(c.epoch) &&
    isSaltArray(c.salt) &&
    isMsValue(v.expiresAtMs) &&
    typeof v.credentialId === 'string' &&
    /^[A-Za-z0-9_-]{1,1366}$/u.test(v.credentialId)
  );
}

const isBackupOffer = (v: unknown): v is BackupOffer => isObj(v) && Object.keys(v).length === 1 && typeof v.deviceBound === 'boolean';
const isBackupProves = (v: unknown): v is BackupProves =>
  isObj(v) &&
  Object.keys(v).every((k) => k === 'google' || k === 'email' || k === 'deviceBound') &&
  typeof v.deviceBound === 'boolean' &&
  isFollowProve(v.google) &&
  (v.google as FollowProve).method === 'google' &&
  (v.email === undefined || (isFollowProve(v.email) && (v.email as FollowProve).method === 'email' && (v.email as { purpose: string }).purpose === 'link_new'));

export function isFollowProve(v: unknown): v is FollowProve {
  if (!isObj(v)) return false;
  if (v.method === 'google') {
    // The address is asked for with the account chooser: never beside a named account.
    if (v.address !== undefined && !(v.address === true && v.loginHint === null)) return false;
    return Object.keys(v).length === (v.address === undefined ? 3 : 4) && typeof v.nonce === 'string' && /^[A-Za-z0-9_-]{43}$/u.test(v.nonce) && (v.loginHint === null || isShortText(v.loginHint, 255));
  }
  if (v.method === 'email') {
    return (
      Object.keys(v).length === 3 &&
      (v.purpose === 'session' || v.purpose === 'link_new' || v.purpose === 'link_account' || v.purpose === 'link_change') &&
      isObj(v.commitment) &&
      JSON.stringify(v.commitment).length <= 2048
    );
  }
  return false;
}

function isRemovalChange(v: unknown): v is PasskeyRemovalChange {
  if (!isObj(v) || !Object.keys(v).every((k) => ['rootIk', 'epoch', 'salt', 'by'].includes(k))) return false;
  if (!isHex64(v.rootIk) || !isMsValue(v.epoch) || !isB64Bytes(v.salt, 32, 32)) return false;
  if (v.by === undefined) return true;
  return isObj(v.by) && Object.keys(v.by).length === 2 && isHex64(v.by.ik) && v.by.ik !== v.rootIk && (v.by.provider === 'google' || v.by.provider === 'email');
}

/** A code google-match prepared: its challenge, when it ends, and the masked address (`a…@domain`). */
const isCodeChallenge = (v: Record<string, unknown>): boolean =>
  typeof v.challengeId === 'string' && /^[A-Za-z0-9_-]{16,128}$/u.test(v.challengeId) && isMsValue(v.expiresAtMs) && isShortText(v.to, 260);

const isBanner = (v: unknown): v is LinkBanner =>
  isObj(v) &&
  Object.keys(v).every((k) => ['provider', 'status', 'effectiveAtMs', 'fresh', 'action'].includes(k)) &&
  isProvider(v.provider) &&
  (v.status === 'pending' || v.status === 'active') &&
  isMsValue(v.effectiveAtMs) &&
  typeof v.fresh === 'boolean' &&
  (v.action === undefined || (isObj(v.action) && Object.keys(v.action).length === 2 && (v.action.kind === 'cancel' || v.action.kind === 'unlink') && (isFollowProve(v.action.prove) || isPasskeyChangeProve(v.action.prove))));
const isBanners = (v: unknown): v is LinkBanner[] => Array.isArray(v) && v.length <= 4 && v.every(isBanner);

export function isFollowNotice(v: unknown): v is FollowNotice {
  if (!isObj(v)) return false;
  const keys = Object.keys(v);
  const only = (...allowed: string[]) => keys.every((k) => allowed.includes(k));
  switch (v.t) {
    case 'link_code':
      return only('t', 'challengeId', 'expiresAtMs', 'to') && isCodeChallenge(v);
    case 'use_email':
      return only('t', 'reason') && (v.reason === 'provider_taken' || v.reason === 'account_full' || v.reason === 'unavailable');
    case 'email_consent':
      return only('t', 'reason', 'loginHint', 'link') && (v.link === undefined || (v.link === true && v.reason === 'declined')) && (v.reason === 'declined' || v.reason === 'account_mismatch') && typeof v.loginHint === 'string' && /^[0-9A-Za-z_-]{1,255}$/u.test(v.loginHint);
    case 'prove':
      if (!(keys.length === 4 && only('t', 'why', 'prove', 'provider') && (v.why === 'link_new' || v.why === 'link_account'))) return false;
      // Piece 6-4: a passkey wallet's root proves a later backup's `link_account` with its passkey (the window's prompt).
      if (v.provider === 'passkey') return v.why === 'link_account' && isPasskeyProve(v.prove);
      return isFollowProve(v.prove) && isProvider(v.provider);
    case 'done':
      // D1090: `noBackup` is `true` or absent, never beside the offer's proofs or any banner.
      return (
        only('t', 'banners', 'backup', 'noBackup') &&
        isBanners(v.banners) &&
        (v.backup === undefined || isBackupProves(v.backup)) &&
        (v.noBackup === undefined || (v.noBackup === true && v.backup === undefined && v.banners.length === 0))
      );
    case 'stop':
      return only('t', 'code', 'effectiveAtMs', 'banners') && typeof v.code === 'string' && /^[a-z_]{1,64}$/u.test(v.code) && (v.effectiveAtMs === undefined || isMsValue(v.effectiveAtMs)) && (v.banners === undefined || isBanners(v.banners));
    case 'link_waiting':
      // Passkey linking piece 2 (D1063): the account's root may be a passkey; the proof is still this email's code.
      return keys.length === 4 && only('t', 'provider', 'effectiveAtMs', 'prove') && (isProvider(v.provider) || v.provider === 'passkey') && isMsValue(v.effectiveAtMs) && isFollowProve(v.prove);
    case 'link_cancel':
      return only('t', 'outcome', 'code') && typeof v.outcome === 'string' && LINK_CANCEL_OUTCOMES.includes(v.outcome) && (v.code === undefined || (typeof v.code === 'string' && /^[a-z_]{1,64}$/u.test(v.code)));
    case 'member_link':
      return (
        only('t', 'method', 'rootProvider', 'sinceMs', 'linkId', 'how', 'rootRemoved') &&
        keys.length === (v.rootRemoved === undefined ? 6 : 7) &&
        // D1048: only a passkey root is ever removed (its removal in force): when, and the wait it had (the date's form).
        (v.rootRemoved === undefined ||
          (v.rootProvider === 'passkey' && isObj(v.rootRemoved) && Object.keys(v.rootRemoved).length === 2 && isMsValue(v.rootRemoved.atMs) && isMsValue(v.rootRemoved.waitMs))) &&
        isProvider(v.method) &&
        // Piece 6-4 (6.4 "The notices"): a passkey is only ever a root, never a member, so it can be the other sign-in.
        (isProvider(v.rootProvider) || v.rootProvider === 'passkey') &&
        v.method !== v.rootProvider &&
        isMsValue(v.sinceMs) &&
        typeof v.linkId === 'string' &&
        /^[0-9a-f]{64}$/u.test(v.linkId) &&
        (v.how === 'chosen' || v.how === 'automatic')
      );
    case 'member_remove':
      return keys.length === 2 && only('t', 'prove') && isFollowProve(v.prove);
    case 'member_removed':
      return only('t', 'outcome', 'code') && typeof v.outcome === 'string' && MEMBER_REMOVE_OUTCOMES.includes(v.outcome) && (v.code === undefined || (typeof v.code === 'string' && /^[a-z_]{1,64}$/u.test(v.code)));
    case 'early_found':
      return keys.length === 2 && only('t', 'lines') && isEarlyLines(v.lines);
    case 'early_confirmed':
      return keys.length === 2 && only('t', 'lines') && isEarlyLines(v.lines, 1);
    case 'early_new':
    case 'early_discard':
      return keys.length === 1;
    case 'passkey_check':
      return (
        only('t', 'result', 'effectiveAtMs', 'waitMs', 'recorded', 'code', 'self', 'change') &&
        // Who asked, and a change's parts, only beside a waiting removal.
        (v.self === undefined || (v.self === true && v.result === 'removal_waiting')) &&
        (v.change === undefined || (v.result === 'removal_waiting' && isRemovalChange(v.change))) &&
        typeof v.result === 'string' &&
        (PASSKEY_CHECK_RESULTS as readonly string[]).includes(v.result) &&
        // A date goes with a removal, and only with one; so does its wait (for the date's form), optional.
        (v.result === 'removed' || v.result === 'removal_waiting' ? isMsValue(v.effectiveAtMs) && (v.waitMs === undefined || isMsValue(v.waitMs)) : v.effectiveAtMs === undefined && v.waitMs === undefined) &&
        // `recorded` only on a removal in force that the chain has recorded.
        (v.recorded === undefined || (v.recorded === true && v.result === 'removed')) &&
        (v.code === undefined || ((v.result === 'unchecked' || v.result === 'backup_refused') && typeof v.code === 'string' && /^[a-z0-9_]{1,64}$/u.test(v.code))) &&
        // The sign-up backup the window sent was refused (why, as a code): the sign-up goes on without it if the window says so.
        (v.result !== 'backup_refused' || v.code !== undefined)
      );
    case 'passkey_removal':
      return (
        only('t', 'action', 'outcome', 'code', 'effectiveAtMs', 'waitMs') &&
        (PASSKEY_REMOVAL_ACTIONS as readonly unknown[]).includes(v.action) &&
        (PASSKEY_REMOVAL_OUTCOMES as readonly unknown[]).includes(v.outcome) &&
        (v.code === undefined || (v.outcome !== 'done' && typeof v.code === 'string' && /^[a-z0-9_]{1,64}$/u.test(v.code))) &&
        (v.effectiveAtMs === undefined || isMsValue(v.effectiveAtMs)) &&
        (v.waitMs === undefined || (isMsValue(v.waitMs) && v.effectiveAtMs !== undefined)) &&
        // A removal that took force first is dated.
        (v.outcome !== 'late' || v.effectiveAtMs !== undefined)
      );
    case 'removal_unchecked':
      return only('t');
    case 'google_before':
      return only('t', 'backup', 'another') && (v.backup === undefined || v.backup === true) && (v.another === undefined || (v.another === true && v.backup === true));
    case 'link_ask':
      // A code only where the two can be joined.
      return (
        only('t', 'canLink', 'challenge') &&
        typeof v.canLink === 'boolean' &&
        (v.challenge === undefined || (v.canLink && isObj(v.challenge) && Object.keys(v.challenge).length === 3 && isCodeChallenge(v.challenge)))
      );
    case 'use_other':
      return (
        only('t', 'method', 'why', 'root') &&
        isProvider(v.method) &&
        (v.why === 'in_use' || (v.why === 'has_wallet' && v.method === 'google')) &&
        (v.root === undefined || (v.root === 'passkey' && v.why === 'has_wallet'))
      );
    case 'removal_waiting':
      // A backup's notice: dated, with its wait; the proof (when a stop can be offered) is a `link_change` one only.
      return (
        only('t', 'effectiveAtMs', 'waitMs', 'self', 'prove') &&
        isMsValue(v.effectiveAtMs) &&
        isMsValue(v.waitMs) &&
        (v.self === undefined || v.self === true) &&
        (v.prove === undefined || (isFollowProve(v.prove) && (v.prove.method === 'google' || v.prove.purpose === 'link_change')))
      );
    case 'leave':
      // The banners say only what is there: an action (a proof to ask for) comes with `done`, never here.
      return only('t', 'banners', 'backup') && isBanners(v.banners) && v.banners.every((b) => b.action === undefined) && (v.backup === undefined || isBackupOffer(v.backup));
    default:
      return false;
  }
}

/** Encrypts any JSON value for one relay slot (AES-GCM under relayKey, AAD relayAad(relayId)). */
export async function encryptRelayValue(relayKey: Uint8Array, relayId: string, payload: unknown): Promise<RelayCiphertext> {
  const plain = utf8(JSON.stringify(payload));
  try {
    if (plain.length > RELAY_MAX_PLAINTEXT_BYTES) throw new Error('The relay value is too large');
    const key = await importKey(relayKey, 'encrypt');
    const iv = crypto.getRandomValues(new Uint8Array(RELAY_IV_BYTES));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: relayAad(relayId) }, key, plain));
    return { iv: base64UrlEncode(iv), ct: base64UrlEncode(ct) };
  } finally {
    plain.fill(0);
  }
}

/** Decrypts a relay slot value and checks it with `check`. Throws (without detail) when it doesn't decrypt or check. */
export async function decryptRelayValue<T>(relayKey: Uint8Array, relayId: string, value: RelayCiphertext, check: (v: unknown) => v is T): Promise<T> {
  const key = await importKey(relayKey, 'decrypt');
  let plain: Uint8Array;
  try {
    const iv = base64UrlDecode(value.iv);
    if (iv.length !== RELAY_IV_BYTES) throw new Error('bad iv');
    plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: relayAad(relayId) }, key, base64UrlDecode(value.ct)));
  } catch {
    throw new Error('The relay payload does not decrypt');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fromUtf8(plain));
  } catch {
    parsed = null;
  } finally {
    plain.fill(0);
  }
  if (!check(parsed)) throw new Error('Malformed relay payload');
  return parsed;
}
