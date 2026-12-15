// Request shape checks (as the legacy relayer did). The contract re-checks everything; these reject junk before it
// costs gas, and make sure only allowlisted methods with well-formed arguments are ever relayed.
import type { ContractCall } from './near/tx.ts';
import { isDevEnv } from './origins.ts';

export const MAX_JWT = 7168;
export const MAX_BODY = 16 * 1024;
/**
 * The longest session this API ACCEPTS when the env has not turned longer sessions on (the default): opens (a new
 * session ends at most this far ahead, less the margin below) and serves (`sessionTooLong`: a session on chain that
 * ends further ahead than the env's figure is refused by every route that takes one). It was the contract's own cap
 * until layout v6, whose cap is 7 days (sessions.rs `MAX_SESSION_MS`, D999): a caller of the contract itself can open
 * a longer session there, and this API refuses it until it has no more than the env's figure left to run.
 */
export const MAX_SESSION_MS = 24 * 60 * 60 * 1000;
/**
 * The longest session this API accepts in an env that turned longer sessions on (manifest `longSessions.enabled` →
 * var `LONG_SESSIONS = "on"`, D1008): the contract's own cap from layout v6. A share's tombstone
 * (`SHARE_TOMBSTONE_MS`, vault/cron.ts) is this long in EVERY env, switch on or off, so the rule "a share's row
 * outlives the longest session the API accepts" holds whichever way the switch stands and whenever it is flipped
 * (test/session-expiry-margins.test.ts fails if the tombstone is ever shorter than this).
 */
export const LONG_MAX_SESSION_MS = 7 * 24 * 60 * 60 * 1000;
/** The vars that decide whether longer sessions are on (D1008, D1074). */
export type LongSessionsVars = { LONG_SESSIONS?: string; ENV_NAME?: string; NETWORK?: string };
/**
 * Whether the env turned longer sessions on (D1008): the var exactly `"on"` (anything else is off), and only in a dev
 * env on testnet (`ENV_NAME` `local*`/`sandbox*` and `NETWORK` `testnet`, D1074), so a var set by hand on any other
 * Worker is ignored. The manifest's schema and both generators refuse the switch elsewhere too.
 */
export const longSessionsOn = (env: LongSessionsVars): boolean => env.LONG_SESSIONS === 'on' && env.NETWORK === 'testnet' && isDevEnv(env.ENV_NAME ?? '');
/** The longest session this API accepts in this env: 24 hours, or 7 days with longer sessions on (D1008). */
export const maxSessionMs = (env: LongSessionsVars): number => (longSessionsOn(env) ? LONG_MAX_SESSION_MS : MAX_SESSION_MS);
/** The refusal of a session on chain that ends further ahead than this API accepts (`403 session_too_long`). */
export const SESSION_TOO_LONG_ERROR = 'This session lasts longer than Journear accepts';
/**
 * Whether a session on chain ends further ahead than this API accepts (D1004), `maxMs` being the env's figure
 * (`maxSessionMs(env)`; 24 hours when not given). No session this API opened under that figure can: it ends at most
 * `maxMs` less SESSION_EDGE_MARGIN_MS after the API's own clock at the time. One opened by a direct call to the
 * contract (v6: up to 7 days) can, and so can one this API opened while longer sessions were on, after they were
 * turned off again: each is refused until it has `maxMs` or less to run. A share's tombstone (SHARE_TOMBSTONE_MS,
 * counted from the share's creation, LONG_MAX_SESSION_MS in every env) therefore always outlives the session the
 * share was made for.
 */
export function sessionTooLong(expiresAtMs: number, now: number, maxMs: number = MAX_SESSION_MS): boolean {
  return expiresAtMs > now + maxMs;
}
/**
 * How far a new session's end is kept from each of the contract's two edges (the Tech Lead, 2026-12-07, D973). The
 * contract takes a session that ends later than the block's time and at most its cap after it (sessions.rs), and
 * judges by the block's clock, a few seconds after this Worker's check: a session ending a second from now, or
 * exactly the cap from now to the second, passes here and is refused there at the relayer's cost. So every sign-in
 * method's session must end at least this long from now and at most the env's figure less this. Journear's own pages
 * are far inside both (the vault asks for the app's session length, at most 10 minutes under the env's figure, and an
 * hour at least, the export pages and Home for 15 minutes, all on the API's clock).
 */
export const SESSION_EDGE_MARGIN_MS = 60_000;
/** The refusal's sentence (developer-facing, `400 bad_request`) with the default 24 hours. */
export const SESSION_EXPIRY_ERROR = 'expiresAtMs must be at least 1 minute and at most 23 hours 59 minutes from now';
/** The same sentence in an env with longer sessions on (7 days less the margin). */
export const LONG_SESSION_EXPIRY_ERROR = 'expiresAtMs must be at least 1 minute and at most 6 days 23 hours 59 minutes from now';
/** The refusal's sentence for the env's figure. */
export const sessionExpiryError = (maxMs: number): string => (maxMs === LONG_MAX_SESSION_MS ? LONG_SESSION_EXPIRY_ERROR : SESSION_EXPIRY_ERROR);
export const MAX_USES = 500;
/** Largest usable `key_index`: values ≥ 2^31 are reserved (the contract, the API and the SDK refuse them). */
export const KEY_INDEX_LIMIT = 0x7fffffff;

type Obj = Record<string, unknown>;
export type Checked<T> = T | { error: string };
export const isError = <T>(v: Checked<T>): v is { error: string } => typeof v === 'object' && v !== null && 'error' in v;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isBytes = (v: unknown, min: number, max: number): v is number[] =>
  Array.isArray(v) && v.length >= min && v.length <= max && v.every((b) => Number.isInteger(b) && b >= 0 && b <= 255);
const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;
const isKeyIndex = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= KEY_INDEX_LIMIT;
const isU64 = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const isJwt = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= MAX_JWT && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u.test(v);
/**
 * A session or link token: a compact JWT (Google), or an email token in the JWS JSON form (`{…}`, printable ASCII, as
 * the issuer writes it; email-token.ts parses it). At most MAX_JWT characters, as the contract's MAX_JWT_BYTES.
 */
export const isToken = (v: unknown): v is string => isJwt(v) || (typeof v === 'string' && v.length <= MAX_JWT && /^\{[\x20-\x7e]+\}$/u.test(v));
/** A passkey proof's text is at most this long, `passkey:` included (docs/passkey-spec.md "What the contract verifies"). */
export const MAX_PASSKEY_PROOF = 4096;
/**
 * The outer shape of a passkey proof (docs/passkey-spec.md "The proof's byte form"): `passkey:` and base64url
 * characters, at most MAX_PASSKEY_PROOF in all. Only the shape: passkey/verify.ts reads and verifies it. Taken only
 * where a caller says so (`toCreateSession`'s `passkey`): everywhere else such a text is not a token.
 */
export const isPasskeyProofShape = (v: unknown): v is string => typeof v === 'string' && v.length <= MAX_PASSKEY_PROOF && /^passkey:[A-Za-z0-9_-]+$/u.test(v);
const isPoint = (v: unknown, prefix: string): v is string => typeof v === 'string' && v.startsWith(prefix) && v.length < 300;
/** Provider names and `sub` must not contain `#` (it separates path parts). */
const utf8Len = (s: string): number => new TextEncoder().encode(s).length;
// Limits as in docs/contract-interface.md.
const isProvider = (v: unknown): v is string => typeof v === 'string' && /^[a-z0-9_-]{1,32}$/u.test(v);
const isSub = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && utf8Len(v) <= 255 && !v.includes('#');
const isAud = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && utf8Len(v) <= 256;
const isScopeId = (v: unknown): v is string => typeof v === 'string' && /^[a-z0-9]{1,64}$/u.test(v);
const isAccountId = (v: unknown): v is string =>
  typeof v === 'string' && /^(?=.{2,64}$)(([a-z\d]+[-_])*[a-z\d]+\.)*([a-z\d]+[-_])*[a-z\d]+$/u.test(v);

/** Exactly these keys (optional ones may be absent or null). */
function onlyKeys(o: Obj, required: string[], optional: string[] = []): boolean {
  const allowed = new Set([...required, ...optional]);
  return required.every((k) => k in o) && Object.keys(o).every((k) => allowed.has(k));
}

// ---- App endpoints (camelCase request bodies, as the legacy client sent) ----

/** The fields of a POST /v1/sessions body. */
const SESSION_FIELDS: ReadonlySet<string> = new Set(['jwt', 'sessionPublicKey', 'expiresAtMs', 'salt', 'keyIndex', 'maxUses', 'signature']);

export interface CreateSessionRequest {
  jwt: string;
  sessionPublicKey: number[];
  expiresAtMs: number;
  salt: number[];
  keyIndex: number;
  maxUses: number;
}

/**
 * `create_session` for the app's `scopeId` (from D1). The client never chooses the scope: a body with `scopeId` (or
 * `scope_id`) is rejected rather than silently ignored. With `proof` (POST /v1/sessions), the body also carries
 * `signature`, the session key's proof of possession (D137), relayed as create_session's `signature` argument: contract
 * v3 requires it, v2 ignores it, so the API sends it either way. With `passkey` (POST /v1/login only), `jwt` may be a
 * passkey proof's text instead of a token.
 */
export function toCreateSession(
  body: unknown,
  scopeId: string,
  now = Date.now(),
  opts: { proof?: boolean; passkey?: boolean; maxSessionMs?: number } = {},
): Checked<ContractCall & { request: CreateSessionRequest & { signature?: number[] } }> {
  if (!isObj(body)) return { error: 'Body must be a JSON object' };
  if ('scopeId' in body || 'scope_id' in body) return { error: 'scopeId is not accepted: the app’s scope is used' };
  const { jwt, sessionPublicKey, expiresAtMs, salt, keyIndex, maxUses } = body;
  if (!isToken(jwt) && !(opts.passkey === true && isPasskeyProofShape(jwt))) return { error: 'jwt must be an ID token' };
  if (!isBytes(sessionPublicKey, 32, 32)) return { error: 'sessionPublicKey must be 32 bytes' };
  if (!isBytes(salt, 16, 64)) return { error: 'salt must be 16 to 64 bytes' };
  if (!isCount(expiresAtMs)) return { error: 'expiresAtMs must be a timestamp in ms' };
  const maxMs = opts.maxSessionMs ?? MAX_SESSION_MS;
  if (expiresAtMs < now + SESSION_EDGE_MARGIN_MS || expiresAtMs > now + maxMs - SESSION_EDGE_MARGIN_MS) return { error: sessionExpiryError(maxMs) };
  if (!isKeyIndex(keyIndex)) return { error: 'keyIndex must be 0 to 2^31 - 1 (2^31 and above are reserved)' };
  if (!isCount(maxUses) || maxUses > MAX_USES) return { error: `maxUses must be 1 to ${MAX_USES}` };
  const args = { jwt, scope_id: scopeId, session_public_key: sessionPublicKey, expires_at_ms: expiresAtMs, salt, key_index: keyIndex, max_uses: maxUses };
  if (opts.proof) {
    // POST /v1/sessions takes exactly these fields (batch 6 review L3): a `linkJwt` or anything else is refused, never
    // silently dropped.
    const extra = Object.keys(body).find((k) => !SESSION_FIELDS.has(k));
    if (extra !== undefined) return { error: `Unexpected field ${extra.slice(0, 64)}` };
    const { signature } = body;
    if (!isBytes(signature, 64, 64)) return { error: 'signature must be the session key’s 64-byte proof of possession' };
    return { request: { jwt, sessionPublicKey, expiresAtMs, salt, keyIndex, maxUses, signature }, method: 'create_session', args: { ...args, signature } };
  }
  return { request: { jwt, sessionPublicKey, expiresAtMs, salt, keyIndex, maxUses }, method: 'create_session', args };
}

export interface SessionSigned {
  sessionPublicKey: number[];
  counter: number;
  signature: number[];
}

export function toDeriveKey(body: unknown): Checked<ContractCall & SessionSigned & { method: 'derive_key'; pk1: string; pk2: string }> {
  if (!isObj(body)) return { error: 'Body must be a JSON object' };
  const { sessionPublicKey, counter, signature, pk1, pk2 } = body;
  if (!isBytes(sessionPublicKey, 32, 32) || !isCount(counter) || !isBytes(signature, 64, 64) || !isPoint(pk1, 'bls12381g1:') || !isPoint(pk2, 'bls12381g2:')) {
    return { error: 'Malformed key request' };
  }
  return { sessionPublicKey, counter, signature, pk1, pk2, method: 'derive_key', args: { session_public_key: sessionPublicKey, counter, signature, pk1, pk2 } };
}

export function toRevokeSession(body: unknown): Checked<ContractCall & SessionSigned & { method: 'revoke_session' }> {
  if (!isObj(body)) return { error: 'Body must be a JSON object' };
  const { sessionPublicKey, counter, signature } = body;
  if (!isBytes(sessionPublicKey, 32, 32) || !isCount(counter) || !isBytes(signature, 64, 64)) return { error: 'Malformed revoke request' };
  return { sessionPublicKey, counter, signature, method: 'revoke_session', args: { session_public_key: sessionPublicKey, counter, signature } };
}

// ---- Owner actions: `{ method, args }`, args exactly as the contract takes them (snake_case, serde enums) ----

export const OWNER_ACTION_METHODS = ['propose_change', 'cancel_change', 'remove_client', 'disable_shared_login', 'execute_change'] as const;

/** Only `{"Oidc":{"jwt":"..."}}`: `"Near"` auth would make the relayer the predecessor, which is never an owner. */
function isOidcAuth(v: unknown): boolean {
  return isObj(v) && onlyKeys(v, ['Oidc']) && isObj(v.Oidc) && onlyKeys(v.Oidc, ['jwt']) && isJwt(v.Oidc.jwt);
}

function isOwner(v: unknown): boolean {
  if (!isObj(v)) return false;
  if ('Near' in v) return onlyKeys(v, ['Near']) && isObj(v.Near) && onlyKeys(v.Near, ['account_id']) && isAccountId(v.Near.account_id);
  if ('Oidc' in v) return onlyKeys(v, ['Oidc']) && isObj(v.Oidc) && onlyKeys(v.Oidc, ['provider', 'sub']) && isProvider(v.Oidc.provider) && isSub(v.Oidc.sub);
  return false;
}

function changeKind(v: unknown): 'AddClient' | 'SetOwners' | 'SetAllowShared' | null {
  if (!isObj(v)) return null;
  if ('AddClient' in v) {
    const c = v.AddClient;
    return onlyKeys(v, ['AddClient']) && isObj(c) && onlyKeys(c, ['provider', 'aud']) && isProvider(c.provider) && isAud(c.aud) ? 'AddClient' : null;
  }
  if ('SetOwners' in v) {
    const c = v.SetOwners;
    return onlyKeys(v, ['SetOwners']) && isObj(c) && onlyKeys(c, ['owners']) && Array.isArray(c.owners) && c.owners.length >= 1 && c.owners.length <= 5 && c.owners.every(isOwner)
      ? 'SetOwners'
      : null;
  }
  if ('SetAllowShared' in v) {
    // Only enabling is a (timelocked) change; disabling is disable_shared_login.
    const c = v.SetAllowShared;
    return onlyKeys(v, ['SetAllowShared']) && isObj(c) && onlyKeys(c, ['allow']) && c.allow === true ? 'SetAllowShared' : null;
  }
  return null;
}

export function toOwnerAction(body: unknown): Checked<ContractCall> {
  if (!isObj(body) || !onlyKeys(body, ['method', 'args'])) return { error: 'Body must be {"method", "args"}' };
  const { method, args } = body;
  if (typeof method !== 'string' || !(OWNER_ACTION_METHODS as readonly string[]).includes(method)) return { error: 'Unsupported owner action' };
  if (!isObj(args) || !isScopeId(args.scope_id)) return { error: 'args.scope_id is required' };
  switch (method) {
    case 'propose_change': {
      if (!onlyKeys(args, ['scope_id', 'auth', 'change'], ['client_proof'])) return { error: 'Unexpected or missing arguments' };
      if (!isOidcAuth(args.auth)) return { error: 'auth must be {"Oidc":{"jwt":...}}' };
      const kind = changeKind(args.change);
      if (!kind) return { error: 'Malformed change' };
      const proof = args.client_proof ?? null;
      // An email client's proof is the issuer's JWS JSON form (D447); every other provider's is a compact JWT.
      if (kind === 'AddClient' && !((args.change as { AddClient: { provider: string } }).AddClient.provider === 'email' ? isToken(proof) : isJwt(proof))) return { error: 'AddClient needs a client_proof token' };
      if (kind !== 'AddClient' && proof !== null) return { error: 'client_proof is only for AddClient' };
      return { method, args: { scope_id: args.scope_id, auth: args.auth, change: args.change, client_proof: proof } };
    }
    case 'cancel_change': {
      if (!onlyKeys(args, ['scope_id', 'auth', 'change_id'])) return { error: 'Unexpected or missing arguments' };
      if (!isOidcAuth(args.auth)) return { error: 'auth must be {"Oidc":{"jwt":...}}' };
      if (!isU64(args.change_id)) return { error: 'change_id must be a u64' };
      return { method, args: { scope_id: args.scope_id, auth: args.auth, change_id: args.change_id } };
    }
    case 'remove_client': {
      if (!onlyKeys(args, ['scope_id', 'auth', 'provider', 'aud'])) return { error: 'Unexpected or missing arguments' };
      if (!isOidcAuth(args.auth)) return { error: 'auth must be {"Oidc":{"jwt":...}}' };
      if (!isProvider(args.provider) || !isAud(args.aud)) return { error: 'Malformed client' };
      return { method, args: { scope_id: args.scope_id, auth: args.auth, provider: args.provider, aud: args.aud } };
    }
    case 'disable_shared_login': {
      if (!onlyKeys(args, ['scope_id', 'auth'])) return { error: 'Unexpected or missing arguments' };
      if (!isOidcAuth(args.auth)) return { error: 'auth must be {"Oidc":{"jwt":...}}' };
      return { method, args: { scope_id: args.scope_id, auth: args.auth } };
    }
    case 'execute_change': {
      if (!onlyKeys(args, ['scope_id', 'change_id'])) return { error: 'Unexpected or missing arguments' };
      if (!isU64(args.change_id)) return { error: 'change_id must be a u64' };
      return { method, args: { scope_id: args.scope_id, change_id: args.change_id } };
    }
    default:
      return { error: 'Unsupported owner action' };
  }
}
