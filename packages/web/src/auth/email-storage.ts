// The email step's storage on authOrigin (docs/email-login-spec.md "Vault, popup and SDK changes", "Codes, attempts,
// expiry, replay"; build plan batch 8a):
//
// - The email context, in sessionStorage under `hana.email.<relayId>`: /login writes it when the user picks email
//   (beside the relay key entry of login-storage.ts), /login/email reads it in the same browsing context. It holds the
//   public facts the vault sent (app, parent origin, scope, the session commitment, the Google client for the case-B
//   "Continue with Google"), and, once a code was sent, the `challengeId`. Never the relay key, an address, a code or a
//   token. Deleted when the step ends, and pruned after 10 min like the relay key entry.
// - Device tickets, in localStorage (the popup is top-level, so first-party), one per address under
//   `hana.dt.<b64url(sha256(trimmed lowercased address))>`: the issuer's owner proof of an earlier verified code at that
//   exact address (`dt2.…`, 30 days, D198), sent with the next `start`. The key is a hash so the store lists no address.
//   A ticket can't sign anyone in: it only lets its owner's code mail past the shared limits. At most 5 are kept.
// - A staff unlock (D866), in localStorage under `hana.ug`: one entry, the token of the unlock link this browser's
//   `/email/unlock` page pressed (`ug1.…`), a hash of the address the issuer said it is for (as the tickets' keys: the
//   store holds no address), and when it lapses (24 h after the mail). /login/email sends it with each `start` while it lasts: the issuer counts it only for that exact address,
//   once, and ignores it otherwise. It can't sign anyone in either. Dropped after a sign-in with that address, or once
//   it lapsed.
import { type FrameSite, RELAY_ID_PATTERN, type LoginMethod, type OtherApps, base64UrlDecode, base64UrlEncode, isEmailHint, isFrameSite, isLogoUrl, isOtherApps, sha256, utf8 } from '@hana-id/core';
import { LOGIN_ENTRY_MAX_AGE_MS } from './login-storage.ts';

export const EMAIL_ENTRY_PREFIX = 'hana.email.';
/**
 * How long /login/email keeps going after /login stored its context: the vault's pending limit (vault/login.ts
 * LOGIN_PENDING_MS, 5 min from hana_login) less the popup's connect window (the SDK's 15 s), so the page never outlives
 * the vault's wait. Tested against LOGIN_PENDING_MS.
 */
export const EMAIL_STEP_LIMIT_MS = 5 * 60_000 - 15_000;
export const DEVICE_TICKET_PREFIX = 'hana.dt.';
/** The issuer's device tickets live 30 days (D198); one older than that is dropped unsent. */
export const DEVICE_TICKET_MAX_AGE_MS = 30 * 24 * 3_600_000;
export const DEVICE_TICKETS_KEPT = 5;
/** `dt2.` + 75 base64url characters (apps/email-issuer keys.ts). */
export const DEVICE_TICKET_RE = /^dt2\.[A-Za-z0-9_-]{75}$/u;
/** The issuer's challengeId: 32 bytes, base64url (D197). */
export const CHALLENGE_ID_RE = /^[A-Za-z0-9_-]{43}$/u;

export type OpenerKind = 'partner' | 'vault';

/** What /login hands /login/email for one login. */
export interface EmailContext {
  pk: string;
  appName: string;
  /** Batch C11: the app's logo URL as auth-params carried it (shown only from the build's files origin, logo.ts). */
  logoUrl?: string;
  /** D912: the other apps that use this wallet, as auth-params carried them (shown under who is asking). */
  otherApps?: OtherApps;
  /** D912: the vault had no answer about the other apps (the line says the wallet may be shared). */
  otherAppsUnknown?: true;
  parentOrigin: string;
  /** P11 (D934): where the page asking sits, as auth-params carried it (the vault checked it). */
  frame?: FrameSite;
  scopeId: string;
  sessionPublicKey: Uint8Array;
  expiresAtMs: number;
  salt: Uint8Array;
  keyIndex: number;
  maxUses: number;
  /** The session nonce (for the case-B Google step, which needs it in Google's request). */
  nonce: string;
  /** The Google client, for the case-B "Continue with Google"; null when the app offers no Google. */
  clientId: string | null;
  methods: LoginMethod[];
  /**
   * D348: the method the partner named (`hana.login({method})`), when it did. After a cancel on Google's screen the
   * chooser then offers that method only.
   */
  method?: LoginMethod;
  /** How /login was opened, so /login/email can tell the vault the code was sent (`hana:auth-progress`). */
  opener: OpenerKind;
  vaultFrame: string | null;
  /**
   * The partner's `emailHint`: stored only for the navigation from /login, then dropped from storage by /login/email on
   * load (kept in its memory).
   */
  emailHint: string | null;
  /** The live challenge, once `start` answered (resend and verify need only this). */
  challengeId: string | null;
  /**
   * `hana.linkAccount({method: 'email'})` (build plan batch 8b): the first sign-in is the new address's code over this
   * purpose and commitment (`link_new`), not a login's `session`.
   */
  proof?: { purpose: 'link_new' | 'signup_backup'; commitment: Record<string, unknown> } | null;
  /** The export window's email re-authentication (export mode): no follow-up channel, no case B link. */
  exportMode?: boolean;
  /**
   * D881: a banner's Remove or Cancel this window started, so the vault's next word (in `slot`) is that change's
   * outcome, also after the proof's Google round trip: `kind` the change, `provider` the sign-in it changes (named by
   * its kind only), `method` the proof's (this login's), `signedIn` whether the sign-in itself finished. Kinds only:
   * no address, key or token. An older page reads it along with the rest (the read spreads the stored object), keeps
   * it and stores it again unused.
   */
  bannerAction?: BannerAction | null;
  /**
   * Piece 6-4: the later backup this window started for a passkey wallet: the new sign-in's kind and the slot of the
   * vault's `done` that offered it, so its outcome (slot + 2: a refusal or the passkey's `prove`; slot + 4: the last
   * word) shows as the backup's, also after the Google round trip. A kind and a slot only. Slot 0 (passkey linking
   * piece 4): `hana.linkAccount()`'s window for a passkey wallet, whose first notice is at slot 2.
   */
  backup?: BackupStarted | null;
  /**
   * Piece 6-4 (D1038): the passkey this window just made, whose sign-up waits for its backup's email code (`proof` is
   * then `signup_backup`). Public values only (as passkey-store.ts keeps them), and whether it stays on its device.
   */
  signup?: SignupPasskey | null;
  /**
   * Passkey piece 6-5b: this window started "Keep this passkey" from a backup's `removal_waiting` notice, so the vault's
   * next word (in `slot`) is that stop's outcome, also after the proof's Google round trip. `method` is the proof's
   * (this sign-in's), `effectiveAtMs` and `waitMs` the removal's date as the notice gave it (public chain facts). No
   * address, key or token. An older page keeps it and stores it again unused, as it does `bannerAction`.
   */
  removalKeep?: RemovalKeep | null;
}

/** Passkey piece 6-5b: the stop of a waiting removal this window started, and where its outcome arrives. */
export interface RemovalKeep {
  slot: number;
  method: LoginMethod;
  effectiveAtMs: number;
  waitMs: number;
}

/** Piece 6-4: the passkey a sign-up made (`EmailContext.signup`): base64url id and key, its algorithm, its BE flag, the proof's end. */
export interface SignupPasskey {
  id: string;
  alg: 1 | 2;
  key: string;
  deviceBound: boolean;
  /** The passkey proof's end (auth-params `passkeyExpiresAtMs`): the sign-up's registering prompt waits no longer. */
  passkeyExpiresAtMs: number;
}

const B64U = /^[A-Za-z0-9_-]+$/u;
/** A stored SignupPasskey: exactly its five fields, of bounded sizes. */
export const isSignupPasskey = (v: unknown): v is SignupPasskey =>
  isObj(v) &&
  Object.keys(v).length === 5 &&
  typeof v.id === 'string' &&
  v.id.length >= 2 &&
  v.id.length <= 1400 &&
  B64U.test(v.id) &&
  (v.alg === 1 || v.alg === 2) &&
  typeof v.key === 'string' &&
  v.key.length >= 40 &&
  v.key.length <= 400 &&
  B64U.test(v.key) &&
  typeof v.deviceBound === 'boolean' &&
  Number.isSafeInteger(v.passkeyExpiresAtMs) &&
  (v.passkeyExpiresAtMs as number) > 0;

/** Piece 6-4: a later backup this window started (`EmailContext.backup`). */
export interface BackupStarted {
  provider: 'google' | 'email';
  at: number;
  /** One question came before the vault's last word, which is one notice later then. */
  asked?: true;
}

/** A stored BackupStarted: a kind and a follow-up slot (2..12), or 0 for a link task's backup. */
export const isBackupStarted = (v: unknown): v is BackupStarted =>
  isObj(v) && Object.keys(v).length === (v.asked === true ? 3 : 2) && (v.provider === 'google' || v.provider === 'email') && Number.isInteger(v.at) && (v.at === 0 || ((v.at as number) >= 2 && (v.at as number) <= 12));

/**
 * D881: what a banner's Remove or Cancel changes, and where its outcome arrives. `method`: how it is proved (this
 * sign-in's kind: a fresh Google or email sign-in, or, D1059, one more prompt of the wallet's own passkey).
 */
export interface BannerAction {
  kind: 'unlink' | 'cancel';
  provider: LoginMethod;
  method: LoginMethod | 'passkey';
  slot: number;
  signedIn: boolean;
}

const isMethod = (v: unknown): v is LoginMethod => v === 'google' || v === 'email';

/** A stored BannerAction, checked field by field (the follow-up slots run 2..12, as the login entry's `next`). */
export const isBannerAction = (v: unknown): v is BannerAction =>
  isObj(v) &&
  Object.keys(v).every((k) => ['kind', 'provider', 'method', 'slot', 'signedIn'].includes(k)) &&
  (v.kind === 'unlink' || v.kind === 'cancel') &&
  isMethod(v.provider) &&
  (isMethod(v.method) || v.method === 'passkey') &&
  isInt(v.slot) &&
  (v.slot as number) >= 2 &&
  (v.slot as number) <= 12 &&
  typeof v.signedIn === 'boolean';

/** A stored RemovalKeep, checked field by field (the follow-up slots run 2..12, as the login entry's `next`). */
export const isRemovalKeep = (v: unknown): v is RemovalKeep =>
  isObj(v) &&
  Object.keys(v).every((k) => ['slot', 'method', 'effectiveAtMs', 'waitMs'].includes(k)) &&
  isInt(v.slot) &&
  (v.slot as number) >= 2 &&
  (v.slot as number) <= 12 &&
  isMethod(v.method) &&
  Number.isSafeInteger(v.effectiveAtMs) &&
  (v.effectiveAtMs as number) >= 0 &&
  Number.isSafeInteger(v.waitMs) &&
  (v.waitMs as number) >= 0;

interface Stored {
  v: 1;
  createdAt: number;
  c: Omit<EmailContext, 'sessionPublicKey' | 'salt'> & { sessionPublicKey: string; salt: string };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isInt = (v: unknown): v is number => Number.isSafeInteger(v);

function decode(raw: string | null): Stored | null {
  try {
    const v: unknown = JSON.parse(raw ?? 'null');
    if (!isObj(v) || v.v !== 1 || !isInt(v.createdAt) || !isObj(v.c)) return null;
    const c = v.c;
    const ok =
      typeof c.pk === 'string' &&
      typeof c.appName === 'string' &&
      (c.logoUrl === undefined || isLogoUrl(c.logoUrl)) &&
      (c.otherApps === undefined || isOtherApps(c.otherApps)) &&
      (c.otherAppsUnknown === undefined || (c.otherAppsUnknown === true && c.otherApps === undefined)) &&
      typeof c.parentOrigin === 'string' &&
      (c.frame === undefined || isFrameSite(c.frame, c.parentOrigin)) &&
      typeof c.scopeId === 'string' &&
      typeof c.sessionPublicKey === 'string' &&
      isInt(c.expiresAtMs) &&
      typeof c.salt === 'string' &&
      isInt(c.keyIndex) &&
      isInt(c.maxUses) &&
      typeof c.nonce === 'string' &&
      (c.clientId === null || typeof c.clientId === 'string') &&
      Array.isArray(c.methods) &&
      c.methods.every((m) => m === 'google' || m === 'email') &&
      (c.method === undefined || c.method === 'google' || c.method === 'email') &&
      (c.emailHint === null || isEmailHint(c.emailHint)) &&
      (c.opener === 'partner' || c.opener === 'vault') &&
      (c.vaultFrame === null || typeof c.vaultFrame === 'string') &&
      (c.challengeId === null || (typeof c.challengeId === 'string' && CHALLENGE_ID_RE.test(c.challengeId))) &&
      (c.proof === undefined || c.proof === null || (isObj(c.proof) && (c.proof.purpose === 'link_new' || c.proof.purpose === 'signup_backup') && isObj(c.proof.commitment))) &&
      // A sign-up's passkey goes with its backup's purpose, and only with it.
      (c.signup === undefined || c.signup === null ? !(isObj(c.proof) && c.proof.purpose === 'signup_backup') : isSignupPasskey(c.signup) && isObj(c.proof) && c.proof.purpose === 'signup_backup') &&
      (c.exportMode === undefined || typeof c.exportMode === 'boolean') &&
      (c.bannerAction === undefined || c.bannerAction === null || isBannerAction(c.bannerAction)) &&
      (c.backup === undefined || c.backup === null || isBackupStarted(c.backup)) &&
      (c.removalKeep === undefined || c.removalKeep === null || isRemovalKeep(c.removalKeep));
    return ok ? (v as unknown as Stored) : null;
  } catch {
    return null;
  }
}

/** Deletes every `hana.email.*` entry older than 10 min, or unreadable. */
export function pruneEmailEntries(storage: Storage, now: number): void {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const k = storage.key(i);
    if (k?.startsWith(EMAIL_ENTRY_PREFIX)) keys.push(k);
  }
  for (const k of keys) {
    const e = decode(storage.getItem(k));
    if (!e || now - e.createdAt > LOGIN_ENTRY_MAX_AGE_MS || e.createdAt > now + LOGIN_ENTRY_MAX_AGE_MS) storage.removeItem(k);
  }
}

/** Stores the context for `relayId` (pruning old entries first). Throws if storage is unavailable. */
export function storeEmailContext(storage: Storage, relayId: string, c: EmailContext, now: number, createdAt: number = now): void {
  if (!RELAY_ID_PATTERN.test(relayId)) throw new Error('Malformed relayId');
  pruneEmailEntries(storage, now);
  const stored: Stored = { v: 1, createdAt, c: { ...c, sessionPublicKey: base64UrlEncode(c.sessionPublicKey), salt: base64UrlEncode(c.salt) } };
  storage.setItem(EMAIL_ENTRY_PREFIX + relayId, JSON.stringify(stored));
}

/** The context for `relayId` with its creation time, or null (none, malformed, older than 10 min, storage error). */
export function readEmailContext(storage: Storage, relayId: string, now: number): { context: EmailContext; createdAt: number } | null {
  if (!RELAY_ID_PATTERN.test(relayId)) return null;
  try {
    const e = decode(storage.getItem(EMAIL_ENTRY_PREFIX + relayId));
    if (!e || now - e.createdAt > LOGIN_ENTRY_MAX_AGE_MS || e.createdAt > now + LOGIN_ENTRY_MAX_AGE_MS) return null;
    const sessionPublicKey = base64UrlDecode(e.c.sessionPublicKey);
    const salt = base64UrlDecode(e.c.salt);
    if (sessionPublicKey.length !== 32) return null;
    return { context: { ...e.c, sessionPublicKey, salt }, createdAt: e.createdAt };
  } catch {
    return null;
  }
}

export function dropEmailContext(storage: Storage, relayId: string): void {
  try {
    storage.removeItem(EMAIL_ENTRY_PREFIX + relayId);
  } catch {
    // Nothing else to do: it is pruned after 10 min.
  }
}

// ---- device tickets ----

/** The ticket store key of an address (a hash of it, trimmed and lowercased: the issuer checks the exact address). */
export const deviceTicketKey = (email: string): string => DEVICE_TICKET_PREFIX + base64UrlEncode(sha256(utf8(email.trim().toLowerCase())));

interface StoredTicket {
  t: string;
  at: number;
}

function readTicket(raw: string | null): StoredTicket | null {
  try {
    const v: unknown = JSON.parse(raw ?? 'null');
    return isObj(v) && typeof v.t === 'string' && DEVICE_TICKET_RE.test(v.t) && isInt(v.at) ? { t: v.t, at: v.at } : null;
  } catch {
    return null;
  }
}

/** This device's ticket for `email`, or null (none, expired, malformed, or storage unavailable). */
export function deviceTicketFor(storage: Storage | null, email: string, now: number): string | null {
  if (!storage) return null;
  try {
    const t = readTicket(storage.getItem(deviceTicketKey(email)));
    return t && now - t.at < DEVICE_TICKET_MAX_AGE_MS && t.at <= now + 60_000 ? t.t : null;
  } catch {
    return null;
  }
}

/**
 * Keeps the ticket `verify` returned for `email`, dropping expired and malformed entries and, past 5, the oldest. A
 * storage failure is ignored: the next login just sends no ticket.
 */
export function saveDeviceTicket(storage: Storage | null, email: string, ticket: string, now: number): void {
  if (!storage || !DEVICE_TICKET_RE.test(ticket)) return;
  try {
    const key = deviceTicketKey(email);
    const others: { k: string; at: number }[] = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (!k?.startsWith(DEVICE_TICKET_PREFIX) || k === key) continue;
      const t = readTicket(storage.getItem(k));
      others.push({ k, at: t && now - t.at < DEVICE_TICKET_MAX_AGE_MS ? t.at : -1 });
    }
    for (const o of others.filter((o) => o.at < 0)) storage.removeItem(o.k);
    const live = others.filter((o) => o.at >= 0).sort((a, b) => a.at - b.at);
    while (live.length >= DEVICE_TICKETS_KEPT) storage.removeItem((live.shift() as { k: string }).k);
    storage.setItem(key, JSON.stringify({ t: ticket, at: now } satisfies StoredTicket));
  } catch {
    // Storage full or blocked: no ticket next time.
  }
}

// ---- a staff unlock (D866) ----

export const UNLOCK_TOKEN_KEY = 'hana.ug';
/** `ug1.` + 43 base64url characters (apps/email-issuer support-link.ts). */
export const UNLOCK_TOKEN_RE = /^ug1\.[A-Za-z0-9_-]{43}$/u;
/** The issuer's grant lasts 24 h from its mail: an entry claiming more is refused. */
const UNLOCK_MAX_MS = 24 * 3_600_000 + 60_000;

interface StoredUnlock {
  t: string;
  /** b64url(sha256(the address, trimmed and lowercased)): never the address itself. */
  h: string;
  until: number;
}

const addressHash = (email: string): string => base64UrlEncode(sha256(utf8(email.trim().toLowerCase())));

function readUnlock(raw: string | null): StoredUnlock | null {
  try {
    const v: unknown = JSON.parse(raw ?? 'null');
    return isObj(v) && typeof v.t === 'string' && UNLOCK_TOKEN_RE.test(v.t) && typeof v.h === 'string' && /^[A-Za-z0-9_-]{43}$/u.test(v.h) && isInt(v.until) ? { t: v.t, h: v.h, until: v.until } : null;
  } catch {
    return null;
  }
}

/** Keeps the pressed unlock (replacing an older one). False when storage refused it: the page then says so. */
export function saveUnlockToken(storage: Storage | null, token: string, email: string, untilMs: number, now: number): boolean {
  if (!storage || !UNLOCK_TOKEN_RE.test(token) || untilMs <= now || untilMs > now + UNLOCK_MAX_MS) return false;
  try {
    storage.setItem(UNLOCK_TOKEN_KEY, JSON.stringify({ t: token, h: addressHash(email), until: untilMs } satisfies StoredUnlock));
    return readUnlock(storage.getItem(UNLOCK_TOKEN_KEY))?.t === token;
  } catch {
    return false;
  }
}

/** The live unlock token, or null (none, lapsed, malformed, storage unavailable). A lapsed one is dropped. */
export function liveUnlockToken(storage: Storage | null, now: number): string | null {
  if (!storage) return null;
  try {
    const u = readUnlock(storage.getItem(UNLOCK_TOKEN_KEY));
    if (u && u.until > now && u.until <= now + UNLOCK_MAX_MS) return u.t;
    storage.removeItem(UNLOCK_TOKEN_KEY);
    return null;
  } catch {
    return null;
  }
}

/** After a sign-in with `email`: its unlock was used (or not needed), so it is dropped. Other addresses keep it. */
export function dropUnlockTokenFor(storage: Storage | null, email: string): void {
  if (!storage) return;
  try {
    const u = readUnlock(storage.getItem(UNLOCK_TOKEN_KEY));
    if (u && u.h === addressHash(email)) storage.removeItem(UNLOCK_TOKEN_KEY);
  } catch {
    // Nothing to do: it lapses in 24 h.
  }
}
