// Vault endpoints (docs/batch-b-spec.md "Share creation", "Unlock", "Logout and lost device", "Vault endpoints").
// Called only by the vault page (`Origin: VAULT_ORIGIN`) on behalf of the parent it serves (`x-hana-parent-origin`).
// A share is the server half of a persisted login: the vault stores PRK encrypted under K_s, and the API hands K_s
// back only for a signed, in-order, unexpired and unrevoked request whose session the owner's "end every session" floor
// doesn't cut off (D1077, vault/floor.ts). No endpoint here makes a chain transaction. Share creation reads the chain;
// unlock, wake and touch read the floor from D1, and read the chain themselves only when that row is stale. After an
// unlock or wake has answered, the share's session is read on the chain behind the answer at most once per 15 minutes,
// and a session the chain no longer has ends the share (D1162 part B, vault/session-check.ts).
import { getAppForPage } from '../app-cache.ts';
import { type App, PUBLISHABLE_KEY_RE, appSuspended } from '../apps.ts';
import { hex, sha256 } from '../bytes.ts';
import type { Env } from '../env.ts';
import { type Ctx, done, lap, limiter, newCtx, reject, settle, timed } from '../handlers.ts';
import { type Headers_, corsHeaders, readJson } from '../http.ts';
import { log } from '../log.ts';
import { ipSubject } from '../ip.ts';
import { readSessionOpened } from '../fingerprints/chain.ts';
import { nearRpc } from '../near/rpc.ts';
import type { Limit } from '../rate-limiter.ts';
import { SESSION_TOO_LONG_ERROR, maxSessionMs, sessionTooLong } from '../validate.ts';
import { type SessionView, isSessionView } from '../views.ts';
import { type Keks, SHARE_KEY_BYTES, kekFor, loadKeks, unwrapShareKey, wrapShareKey } from './kek.ts';
import { SHARE_PER_MINUTE, VAULT_LIMIT_PERIOD_S, VAULT_PER_IP_MINUTE, fingerprintIpKey, vaultIpKey, vaultShareKey } from './limits.ts';
import { NO_SHARE_ID, SHARE_ID_BYTES, type ShareAction, actionPayload, createSharePayload, verifyVaultSignature } from './message.ts';
import { isTestApp } from '../origins.ts';
import { beginUsage, finishUsageOnThrow } from '../usage/event.ts';
import { parentOriginAllowed } from './origins.ts';
import { type SettingsRow, effectiveSettings, getSettingsRow, sessionTtlMaxMs } from './settings.ts';
import { cutOff, floorWaits, judgeFloor } from './floor.ts';
import { trustedOpenedAt } from './floor-sql.ts';
import { checkShareSessionLater } from './session-check.ts';
import { type ShareRow, type ShareUpdate, advanceShare, capExpiry, getShare, insertShare, markRevoked, revokeAllFrom, shareBlank } from './shares.ts';

export const VAULT_ENDPOINTS = ['/v1/vault/shares', '/v1/vault/unlock', '/v1/vault/touch', '/v1/vault/revoke', '/v1/vault/revoke-all'] as const;
export type VaultEndpoint = (typeof VAULT_ENDPOINTS)[number];
export const isVaultEndpoint = (path: string): path is VaultEndpoint => (VAULT_ENDPOINTS as readonly string[]).includes(path);

const ACTIONS: Record<Exclude<VaultEndpoint, '/v1/vault/shares'>, ShareAction> = {
  '/v1/vault/unlock': 'unlock',
  '/v1/vault/touch': 'touch',
  '/v1/vault/revoke': 'revoke',
  '/v1/vault/revoke-all': 'revoke-all',
};

const VAULT_ALLOW_HEADERS = 'content-type, x-hana-key, x-hana-parent-origin';
const VAULT_METHODS = 'POST, OPTIONS';
const MINUTE = 60_000;
/** Vault bodies are a few byte arrays. */
const MAX_VAULT_BODY = 4096;

/**
 * The `'vault'` gate's windows (starting values). They never touch the relay counters (`<appId>:minute` per IP,
 * `minute`/`day` per app), so page reloads never use up the login quota. Per IP and per share: Rate Limiting
 * bindings (limits.ts, D95); per app: `VAULT_APP_MINUTE_FACTOR × per_minute` on the RateLimiter object `app:<id>`.
 */
export { SHARE_PER_MINUTE, VAULT_PER_IP_MINUTE };
export const VAULT_APP_MINUTE_FACTOR = 10;
/** Share creation re-reads a lagging session (POST /v1/login answers at EXECUTED_OPTIMISTIC) this often, for this long. */
export const SESSION_RETRY_INTERVAL_MS = 300;
export const SESSION_RETRY_FOR_MS = 2000;
/** revoke-all needs a share this young: it proves a fresh Google login (R12). */
export const REVOKE_ALL_FRESH_MS = 5 * 60_000;

// ---- Preflight ----

/** Only the vault origin calls these endpoints, so preflight needs no app lookup. */
export function vaultPreflight(request: Request, env: Env): Response {
  const origin = request.headers.get('origin');
  if (origin && env.VAULT_ORIGIN && origin === env.VAULT_ORIGIN) return new Response(null, { status: 204, headers: corsHeaders(origin, VAULT_ALLOW_HEADERS, VAULT_METHODS) });
  return new Response(null, { status: 403, headers: { vary: 'Origin' } });
}

// ---- Gate ----

export type VaultGate = { ok: true; app: App; parentOrigin: string } | { ok: false; response: Response };

/**
 * Checks 1 and 2 of the `'vault'` kind of the app gate: the app exists and is active, the caller is the vault origin,
 * the parent it serves is allowed for the app (dev-env loopback rule included). The app comes from this isolate's
 * cache when it was read from D1 in the last APP_CACHE_TTL_MS (app-cache.ts, D78), so a warm request makes no D1 read
 * here. Also the gate of POST /v1/identity/token (identity/token.ts).
 */
export async function vaultApp(request: Request, env: Env, ctx: Ctx, opts: { parent: 'allowed' | 'any' } = { parent: 'allowed' }): Promise<VaultGate> {
  const fail = (status: number, code: string, error: string, extra: Headers_ = {}): VaultGate => ({ ok: false, response: reject(ctx, status, code, error, extra) });
  const fromVault = vaultCors(request, env, ctx);

  const key = request.headers.get('x-hana-key');
  if (!key) return fail(401, 'missing_key', 'x-hana-key header is required');
  if (!PUBLISHABLE_KEY_RE.test(key)) return fail(401, 'unknown_app', 'Unknown publishable key');
  const parentOrigin = request.headers.get('x-hana-parent-origin') ?? '';
  let app: App | null;
  try {
    // A page the cached app doesn't list may have been added since: D1 is asked again before the refusal (app-cache.ts).
    app = await getAppForPage(env.DB, key, fromVault && opts.parent === 'allowed' && parentOrigin ? (a) => parentOriginAllowed(env.ENV_NAME, a, parentOrigin) : null);
  } catch {
    return fail(503, 'config_unavailable', 'App config is unavailable, try again');
  }
  lap(ctx, 'app');
  if (!app) return fail(401, 'unknown_app', 'Unknown publishable key');
  ctx.appId = app.id;
  if (appSuspended(app)) return fail(403, 'app_suspended', 'This app is suspended');
  if (!fromVault) return fail(403, 'origin_not_allowed', 'Origin not allowed for this endpoint');
  // `any` (POST /v1/vault/share-status, D690): its answer depends on the share's own recorded origin, not on the caller's.
  if (opts.parent === 'allowed' && (!parentOrigin || !parentOriginAllowed(env.ENV_NAME, app, parentOrigin))) return fail(403, 'origin_not_allowed', 'Parent origin not allowed for this app');
  if (app.scope_conflict) return fail(403, 'scope_conflict', 'This key’s environment is not its scope’s');
  return { ok: true, app, parentOrigin };
}

/**
 * Whether the request comes from the vault origin; if so its answers carry the vault's CORS headers, so the vault can
 * read every answer, the refusals before the app lookup included. (Only a browser sets Origin honestly.)
 */
export function vaultCors(request: Request, env: Env, ctx: Ctx): boolean {
  const origin = request.headers.get('origin');
  const fromVault = !!env.VAULT_ORIGIN && origin === env.VAULT_ORIGIN;
  if (fromVault) ctx.cors = corsHeaders(origin, VAULT_ALLOW_HEADERS, VAULT_METHODS);
  return fromVault;
}

/** The bindings say only yes or no; a refusal's `retry-after` is their whole period (an upper bound). */
const bindingRefusal = (ctx: Ctx, which: string): Response =>
  reject(ctx, 429, 'rate_limited', `Rate limit exceeded (${which} per minute)`, { 'retry-after': String(VAULT_LIMIT_PERIOD_S) });

/**
 * The vault gate's per-IP flood limit alone (`VAULT_IP_LIMIT`, D95), for POST /v1/identity/token, which counts its app
 * quota in windows of its own (identity/limits.ts, D176). Null when it accepts; a limiter that fails refuses (503).
 */
export async function vaultIpLimit(request: Request, env: Env, ctx: Ctx, app: App, bucket: 'vault' | 'fingerprints' = 'vault'): Promise<Response | null> {
  try {
    const subject = ipSubject(request.headers.get('cf-connecting-ip'));
    const key = bucket === 'vault' ? vaultIpKey(env.ENV_NAME, app.id, subject) : fingerprintIpKey(env.ENV_NAME, app.id, subject);
    const ip = await timed(ctx, 'ipLimit', (async () => await env.VAULT_IP_LIMIT.limit({ key }))());
    return ip.success ? null : bindingRefusal(ctx, 'per IP');
  } catch {
    return reject(ctx, 503, 'rate_limiter_unavailable', 'Try again');
  }
}

/**
 * Check 3, the IP and app limits, asked in turn: the per-IP flood limit (`VAULT_IP_LIMIT` binding, counted in this
 * location with no network hop, D95), then the app's vault quota (RateLimiter object `app:<id>`, exact and global)
 * only once the IP accepted, so a request the IP limit refuses never uses up the app's shared quota (one client could
 * otherwise lock out every user). Null when both accept. A limiter that fails refuses (503), never lets through.
 *
 * Each limit's own time is a phase of the request log (`ipLimit`, `appLimit`; the share's is `shareLimit`), inside
 * `limits` (parts of it, not added up). They stay one after the other (2026-12-09, D78's dated line): the two
 * bindings answer from a local count with no network hop (D95), so there is no wait to overlap, and asking the app's
 * object beside the IP limit would let a client the IP limit refuses hold the app's shared quota while its requests
 * are in flight (D78 rejected it for that). The share's rows are not read beside the app's quota either: a request
 * the quota refuses would then reach D1.
 */
export async function vaultLimits(request: Request, env: Env, ctx: Ctx, app: App): Promise<Response | null> {
  try {
    const ip = await timed(ctx, 'ipLimit', (async () => await env.VAULT_IP_LIMIT.limit({ key: vaultIpKey(env.ENV_NAME, app.id, ipSubject(request.headers.get('cf-connecting-ip'))) }))());
    if (!ip.success) return bindingRefusal(ctx, 'per IP');
    const appLimits: Limit[] = [{ name: 'vault:minute', windowMs: MINUTE, max: VAULT_APP_MINUTE_FACTOR * app.per_minute }];
    const appHit = await timed(ctx, 'appLimit', (async () => await limiter(env, `app:${app.id}`).hit(appLimits))());
    if (!appHit.ok) return reject(ctx, 429, 'rate_limited', 'Rate limit exceeded (app per minute)', { 'retry-after': String(appHit.retryAfterS) });
  } catch {
    return reject(ctx, 503, 'rate_limiter_unavailable', 'Try again');
  }
  return null;
}

/**
 * The share actions' last limit, once the IP and app limits accepted and the body names a share: the per-share flood
 * limit (`VAULT_SHARE_LIMIT` binding, D95), so it counts only requests that passed the others. Null when it accepts.
 */
export async function shareLimit(env: Env, ctx: Ctx, app: App, shareId: Uint8Array): Promise<Response | null> {
  try {
    const hit = await timed(ctx, 'shareLimit', (async () => await env.VAULT_SHARE_LIMIT.limit({ key: vaultShareKey(env.ENV_NAME, app.id, hex(shareId)) }))());
    return hit.success ? null : bindingRefusal(ctx, 'share');
  } catch {
    return reject(ctx, 503, 'rate_limiter_unavailable', 'Try again');
  }
}

// ---- Bodies ----

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const exactKeys = (o: Obj, keys: string[]): boolean => Object.keys(o).length === keys.length && keys.every((k) => k in o);
const toBytes = (v: unknown, n: number): Uint8Array | null =>
  Array.isArray(v) && v.length === n && v.every((b) => Number.isInteger(b) && b >= 0 && b <= 255) ? Uint8Array.from(v as number[]) : null;

/**
 * A coarse "Chrome on macOS" (D98 item 10): letters, digits and a little punctuation, at most 40 characters. It only ever
 * names the device in Hana Home, as text. Anything else is dropped (stored as null), never refused: no login may fail
 * over a label, and a vault that doesn't send one (every build before H5) is the normal case (D512).
 */
const DEVICE_LABEL_RE = /^[A-Za-z0-9][A-Za-z0-9 .()/_-]{0,39}$/u;
const toDeviceLabel = (v: unknown): string | null => (typeof v === 'string' && DEVICE_LABEL_RE.test(v) ? v : null);

function toCreateShare(body: unknown): { sessionPk: Uint8Array; signature: Uint8Array; deviceLabel: string | null } | null {
  if (!isObj(body)) return null;
  if (!exactKeys(body, 'deviceLabel' in body ? ['sessionPublicKey', 'signature', 'deviceLabel'] : ['sessionPublicKey', 'signature'])) return null;
  const sessionPk = toBytes(body.sessionPublicKey, 32);
  const signature = toBytes(body.signature, 64);
  return sessionPk && signature ? { sessionPk, signature, deviceLabel: toDeviceLabel(body.deviceLabel) } : null;
}

interface ShareRequest {
  shareId: Uint8Array;
  counter: number;
  signature: Uint8Array;
  /** Only on `/v1/vault/unlock`: the vault says this unlock is a quiet tab's wake, not a page load (D971). */
  wake: boolean;
}

/**
 * `wake`, when present, must be exactly `true` and is accepted on unlock only (`allowWake`): the signature is then
 * checked under the action `wake`, so the field can't be added to or taken off a signed request.
 */
function toShareRequest(body: unknown, allowWake: boolean): ShareRequest | null {
  if (!isObj(body)) return null;
  const wake = 'wake' in body;
  if (wake && (!allowWake || body.wake !== true)) return null;
  if (!exactKeys(body, wake ? ['shareId', 'counter', 'signature', 'wake'] : ['shareId', 'counter', 'signature'])) return null;
  const shareId = toBytes(body.shareId, SHARE_ID_BYTES);
  const signature = toBytes(body.signature, 64);
  const { counter } = body;
  if (!shareId || !signature || !Number.isSafeInteger(counter) || (counter as number) < 1) return null;
  return { shareId, counter: counter as number, signature, wake };
}

const arr = (b: Uint8Array): number[] => [...b];

// ---- Handlers ----

export async function handleVaultEndpoint(request: Request, env: Env, endpoint: VaultEndpoint, requestId: string, exec?: ExecutionContext): Promise<Response> {
  const ctx = newCtx(env, requestId, endpoint, request);
  const gate = await vaultApp(request, env, ctx);
  if (!gate.ok) return gate.response;
  // Limits before the body: a malformed body still counts against the IP and app limits.
  const limited = await vaultLimits(request, env, ctx, gate.app);
  if (limited) return limited;
  // An unlock past the vault gate (app, origins, limits) is one usage event, whatever its outcome (usage/event.ts).
  if (endpoint === '/v1/vault/unlock') beginUsage(ctx, { orgId: gate.app.org_id, appId: gate.app.id, scopeId: gate.app.scope_id, exec });
  try {
    return await vaultRequest(request, env, endpoint, ctx, gate, exec);
  } catch (err) {
    finishUsageOnThrow(ctx);
    throw err;
  }
}

async function vaultRequest(request: Request, env: Env, endpoint: VaultEndpoint, ctx: Ctx, gate: Extract<VaultGate, { ok: true }>, exec?: ExecutionContext): Promise<Response> {
  // pk_test_ apps: share creation and unlock answer with the request's own timings (apps/smoke's breakdowns).
  ctx.exposeTimings = (endpoint === '/v1/vault/shares' || endpoint === '/v1/vault/unlock') && isTestApp(gate.app);
  const parsed = await readJson(request, MAX_VAULT_BODY);
  if (!parsed.ok) return reject(ctx, parsed.status, 'bad_request', parsed.error);
  if (endpoint === '/v1/vault/shares') {
    lap(ctx, 'limits');
    return createShare(env, ctx, gate.app, gate.parentOrigin, parsed.body);
  }
  const unlocks = endpoint === '/v1/vault/unlock';
  const shareReq = toShareRequest(parsed.body, unlocks);
  if (!shareReq) {
    return reject(ctx, 400, 'bad_request', `Body must be {shareId: 16 bytes, counter: integer ≥ 1, signature: 64 bytes${unlocks ? ', wake?: true' : ''}}`);
  }
  const shareLimited = await shareLimit(env, ctx, gate.app, shareReq.shareId);
  if (shareLimited) return shareLimited;
  lap(ctx, 'limits');
  return shareAction(env, ctx, gate.app, shareReq.wake ? 'wake' : ACTIONS[endpoint], shareReq, exec);
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

type SpentSession = { ok: true; session: SessionView } | { ok: false; status: number; code: string; error: string };

/**
 * The session for `sessionPk`, read fresh from chain (never the cache), if it is live, in `scopeId` and used up
 * (`used === max_uses`): then the share is the only way back to the key. A session that ends further ahead than this
 * API accepts is refused (`session_too_long`). A missing or not-yet-spent session is
 * re-read for a while, since the node that answers may be a block behind the login that created it.
 */
async function spentSession(env: Env, sessionPk: Uint8Array, scopeId: string): Promise<SpentSession> {
  const deadline = Date.now() + SESSION_RETRY_FOR_MS;
  let last: 'missing' | 'not_spent' | 'error' = 'missing';
  for (;;) {
    let session: SessionView | null = null;
    try {
      // Straight from the node, bypassing the session cache and the use counts this isolate merges into it.
      const view = await nearRpc(env).view<unknown>(env.SIGNER_ACCOUNT, 'get_session', { session_public_key: [...sessionPk] });
      session = isSessionView(view) ? view : null;
      last = session ? 'not_spent' : 'missing';
    } catch {
      last = 'error';
    }
    if (session) {
      if (session.scope_id !== scopeId) return { ok: false, status: 403, code: 'scope_mismatch', error: 'The session is for another scope' };
      // get_session still returns an expired session until it is pruned; it can't come back to life.
      if (session.expires_at_ms <= Date.now()) return { ok: false, status: 404, code: 'unknown_session', error: 'No live session for this key' };
      // A share's row is kept SHARE_TOMBSTONE_MS from its creation, and "one share per session key" holds only
      // while the row exists: so no share for a session that could outlive it (validate.ts sessionTooLong, D1004).
      // The env's figure is never over the tombstone (24 hours, or 7 days with longer sessions on, D1008).
      if (sessionTooLong(session.expires_at_ms, Date.now(), maxSessionMs(env))) return { ok: false, status: 403, code: 'session_too_long', error: SESSION_TOO_LONG_ERROR };
      if (session.used === session.max_uses) return { ok: true, session };
    }
    if (Date.now() + SESSION_RETRY_INTERVAL_MS > deadline) break;
    await sleep(SESSION_RETRY_INTERVAL_MS);
  }
  if (last === 'error') return { ok: false, status: 502, code: 'near_unavailable', error: 'Could not read the session' };
  if (last === 'missing') return { ok: false, status: 404, code: 'unknown_session', error: 'No live session for this key' };
  return { ok: false, status: 409, code: 'session_not_spent', error: 'The session can still derive: a share needs a used-up session' };
}

/** POST /v1/vault/shares: after a login in 'session' mode, store a new share for its (used-up) session key. */
async function createShare(env: Env, ctx: Ctx, app: App, parentOrigin: string, body: unknown): Promise<Response> {
  const req = toCreateShare(body);
  if (!req) return reject(ctx, 400, 'bad_request', 'Body must be {sessionPublicKey: 32 bytes, signature: 64 bytes, deviceLabel?: string}');
  const keks = await loadKeks(env);
  if (!keks) return vaultKeyUnavailable(ctx);

  // 1. (after the gate) The app keeps logins across reloads.
  let settings;
  try {
    const row = await getSettingsRow(env.DB, app.id);
    if (!row) return reject(ctx, 401, 'unknown_app', 'Unknown publishable key');
    settings = await effectiveSettings(row, app.id, Date.now(), sessionTtlMaxMs(env));
  } catch {
    return reject(ctx, 503, 'config_unavailable', 'App config is unavailable, try again');
  }
  lap(ctx, 'settings');
  if (settings.persistence !== 'session') return reject(ctx, 409, 'persistence_off', 'This app does not keep logins across reloads');

  // 2. The session key signed the create-share message for this app and this parent.
  const signed = await verifyVaultSignature(req.sessionPk, req.signature, {
    signer: env.SIGNER_ACCOUNT,
    appId: app.id,
    shareId: NO_SHARE_ID,
    counter: 0,
    payload: createSharePayload(parentOrigin),
  });
  if (!signed) return reject(ctx, 401, 'invalid_signature', 'Invalid session signature');

  // 3. The session is live, in the app's scope and used up. (4, the parent origin, was checked by the gate.)
  // D1077: the session's open time on the chain's clock, read beside it (no added wait in the normal case). Read again
  // once after a session the first reads didn't show yet; a failed read, or a value from the future
  // (`trustedOpenedAt`), stores NULL, which the safe rule judges. That never fails the request by itself, but for
  // 7 days + 2 minutes after a raise of the owner's floor the safe rule cuts such a share off, so the insert below
  // refuses it (404 `unknown_session`): the sign-in then stays in its tab only, with nothing saved for a reload.
  const openedRead = sessionOpenedAt(env, req.sessionPk);
  const spent = await spentSession(env, req.sessionPk, app.scope_id);
  lap(ctx, 'session');
  if (!spent.ok) return reject(ctx, spent.status, spent.code, spent.error);
  const { session } = spent;
  const openedRaw = (await openedRead) ?? (await sessionOpenedAt(env, req.sessionPk));

  // 5. One share per session key (the insert is the check, so two concurrent requests can't both create one).
  const now = Date.now();
  const sessionOpened = trustedOpenedAt(openedRaw, now);
  if (openedRaw !== null && sessionOpened === null) log({ event: 'session_opened_future', requestId: ctx.requestId, appId: ctx.appId, endpoint: ctx.endpoint, code: 'future_value' }, 'warn');
  const shareId = crypto.getRandomValues(new Uint8Array(SHARE_ID_BYTES));
  const ks = crypto.getRandomValues(new Uint8Array(SHARE_KEY_BYTES));
  const absExpiresAt = Math.min(session.expires_at_ms, now + settings.sessionTtlMs);
  const idleUntil = Math.min(now + settings.idleTtlMs, absExpiresAt);
  try {
    const shareEnc = await wrapShareKey(keks.current, { shareId, appId: app.id, sessionPk: req.sessionPk }, ks);
    const created = await insertShare(env.DB, {
      shareId,
      appId: app.id,
      sessionPk: req.sessionPk,
      pathHash: await sha256(new TextEncoder().encode(session.path)),
      partnerOrigin: parentOrigin,
      shareEnc,
      kekId: keks.current.id,
      createdAt: now,
      idleUntil,
      absExpiresAt,
      deviceLabel: req.deviceLabel,
      sessionOpenedAt: sessionOpened,
      signer: env.SIGNER_ACCOUNT,
    });
    lap(ctx, 'insert');
    if (created === 'exists') return reject(ctx, 409, 'share_exists', 'This session key already has a share');
    // The owner's floor, recorded since the session was read, already cuts this session off: on chain it is gone.
    if (created === 'cut_off') return reject(ctx, 404, 'unknown_session', 'No live session for this key');
    return done(ctx, 201, { shareId: arr(shareId), ks: arr(ks), absExpiresAtMs: absExpiresAt, idleUntilMs: idleUntil });
  } catch {
    return reject(ctx, 503, 'config_unavailable', 'Vault storage is unavailable, try again');
  } finally {
    ks.fill(0);
  }
}

/** D1077: `get_session_opened` for the key, or null (none yet, a v4 contract, or a failed read: never throws). */
async function sessionOpenedAt(env: Env, sessionPk: Uint8Array): Promise<number | null> {
  try {
    return await readSessionOpened(env, sessionPk);
  } catch {
    return null;
  }
}

function vaultKeyUnavailable(ctx: Ctx): Response {
  log({ event: 'vault_kek_unavailable', requestId: ctx.requestId, appId: ctx.appId, endpoint: ctx.endpoint }, 'error');
  return reject(ctx, 503, 'vault_key_unavailable', 'The vault is unavailable, try again later');
}

/**
 * unlock and touch keep a share alive, so they follow the app's settings as they are now, not as they were when the
 * share was made: an app that no longer keeps logins (`persistence = 'none'`) gets its share revoked, and the share
 * never outlives created_at + the current session TTL (a lowered TTL shortens it; the stored limit is lowered too).
 * Null when the share may go on. advanceShare applies the same rules in its statement, against a change made since.
 * `settings` is the app's settings row as just read (`getSettingsRow`; null when the app has none).
 */
async function settingsRefusal(env: Env, ctx: Ctx, app: App, row: ShareRow, now: number, settings: SettingsRow | null): Promise<Response | null> {
  if (!settings) return reject(ctx, 401, 'unknown_app', 'Unknown publishable key');
  if (settings.persistence !== 'session') {
    await markRevoked(env.DB, app.id, row.share_id, now);
    return reject(ctx, 410, 'share_revoked', 'This share was revoked: the app no longer keeps logins across reloads');
  }
  const capAt = row.created_at + settings.session_ttl_ms;
  if (capAt < row.abs_expires_at) await capExpiry(env.DB, app.id, row.share_id, capAt);
  if (now >= capAt) return reject(ctx, 410, 'share_expired', 'This share has expired');
  return null;
}

/**
 * Why an advance changed nothing: re-read the share (and, for unlock and touch, the settings) and name the first
 * reason. A share with no row any more (the cron may have pruned it between the action's first read and this one) is
 * `404 unknown_share`, as at the first read; a row that is still there answers by its own state, so a revoked share is
 * `410 share_revoked` for as long as its row is kept (SHARE_TOMBSTONE_MS, cron.ts).
 */
export async function refusal(env: Env, ctx: Ctx, app: App, shareId: Uint8Array, now: number, checkSettings = false, checkFloor = checkSettings): Promise<Response> {
  const row = await getShare(env.DB, app.id, shareId, env.SIGNER_ACCOUNT);
  if (!row) return reject(ctx, 404, 'unknown_share', 'Unknown share');
  if (row.revoked_at !== null) return reject(ctx, 410, 'share_revoked', 'This share was revoked');
  if (now >= row.abs_expires_at || now >= row.idle_until) return reject(ctx, 410, 'share_expired', 'This share has expired');
  // D1077 (unlock, wake, touch and a consent's register only: a sign-out never depends on the floor): a share the
  // owner's stored floor cuts off, which the statement's own condition refused.
  if (checkFloor && row.floor_ms !== null && cutOff(row, row.floor_ms)) return floorRevoked(env, ctx, app, shareId, now);
  const refused = checkSettings ? await settingsRefusal(env, ctx, app, row, now, await timed(ctx, 'settingsRow', getSettingsRow(env.DB, app.id))) : null;
  if (refused) return refused;
  return done(ctx, 409, { error: 'Wrong counter (replayed or out of order)', code: 'bad_counter', expected: row.counter + 1 });
}

/**
 * D1077: a share the owner's floor cuts off ends for good, as any revoked share does (the wrapped key blanked in the
 * revoking statement) and with the same answer, so nothing tells this cause from another sign-out.
 */
async function floorRevoked(env: Env, ctx: Ctx, app: App, shareId: Uint8Array, now: number): Promise<Response> {
  await markRevoked(env.DB, app.id, shareId, now);
  return reject(ctx, 410, 'share_revoked', 'This share was revoked');
}

/**
 * POST /v1/vault/unlock (a page load's, or a `wake`), /touch, /revoke, /revoke-all: one signed, in-order use of a
 * share (its body and the share's rate limit already checked, in handleVaultEndpoint).
 */
async function shareAction(env: Env, ctx: Ctx, app: App, action: ShareAction, req: ShareRequest, exec?: ExecutionContext): Promise<Response> {
  // A wake is an unlock in everything but what it leaves behind (D971): the same checks, the same answer.
  const unlocks = action === 'unlock' || action === 'wake';
  const keks = unlocks ? await loadKeks(env) : null;
  if (unlocks && !keks) return vaultKeyUnavailable(ctx);
  const keepsAlive = unlocks || action === 'touch';

  // The share row and, for unlock and touch, the app's settings row are read side by side (2026-12-09, D78's dated
  // line): the settings statement takes only the app's id, which the gate already has, so it doesn't wait for the
  // share. Both start here, after every limit (IP, app quota, share) accepted the request. They are judged in the
  // order they were read in before: the share first (unknown, or made for an origin since removed), then the
  // settings; a settings read that fails counts only where it was read before (a share that exists, for an allowed
  // origin). Settled, and handed to `waitUntil`, so an answer that doesn't need it leaves no unhandled rejection and
  // no read cut off. Started inside an async call, as the limiter calls are: a statement that throws as it is made
  // (not as a rejection) is then a failed read like any other, never a 500 and never ahead of the share's "no".
  const settingsRead = keepsAlive ? settle(timed(ctx, 'settingsRow', (async () => await getSettingsRow(env.DB, app.id))())) : null;
  if (settingsRead) exec?.waitUntil(settingsRead);
  try {
    // Another app's share (same scope or not) is unknown here, as is one whose row the cron has pruned (D1014: the
    // record of explicit revokes that used to answer for a pruned one, D996, is retired).
    const row = await timed(ctx, 'shareRow', getShare(env.DB, app.id, req.shareId, env.SIGNER_ACCOUNT));
    if (!row) return reject(ctx, 404, 'unknown_share', 'Unknown share');
    let now = Date.now();
    // Removing an origin from the app kills the shares made for it, for good.
    if (!parentOriginAllowed(env.ENV_NAME, app, row.partner_origin)) {
      await markRevoked(env.DB, app.id, req.shareId, now);
      return reject(ctx, 410, 'share_revoked', 'This share was revoked');
    }
    // D1077: the owner's "end every session" floor, for the actions that keep a share alive (a sign-out never waits
    // for it). The floor came with the share's row; only a stale row makes this request read the chain itself.
    if (keepsAlive) {
      const stored = { floorMs: row.floor_ms, checkedAt: row.floor_checked_at };
      // A fresh row is judged in place (no chain call, no added phase); so is a stale one inside the grace, whose refresh
      // runs behind the answer (`waitUntil`). Only a read the request must wait for (past the grace, or no row) is the
      // `floorRead` part.
      const background = exec ? (p: Promise<unknown>) => exec.waitUntil(p) : undefined;
      const floor = floorWaits(stored, now) ? await timed(ctx, 'floorRead', judgeFloor(env, stored, now, undefined, background)) : await judgeFloor(env, stored, now, undefined, background);
      if (floor.readChain) now = Date.now();
      if (!floor.ok) {
        // Nobody is signed out for a read failure: the share is untouched and the vault keeps the session.
        log({ event: 'sessions_floor_unavailable', requestId: ctx.requestId, appId: app.id, endpoint: ctx.endpoint, code: 'near_unavailable' }, 'error');
        return reject(ctx, 503, 'sessions_floor_unavailable', 'Could not check the session, try again');
      }
      if (cutOff(row, floor.floorMs)) return await floorRevoked(env, ctx, app, req.shareId, now);
    }
    if (settingsRead) {
      const settings = await settingsRead;
      // As when it was read here: a failed read is the catch's 503.
      if (!settings.ok) throw settings.error;
      const refused = await settingsRefusal(env, ctx, app, row, now, settings.value);
      if (refused) return refused;
    }
    lap(ctx, 'share');
    const signed = await verifyVaultSignature(row.session_pk, req.signature, {
      signer: env.SIGNER_ACCOUNT,
      appId: app.id,
      shareId: req.shareId,
      counter: req.counter,
      payload: actionPayload(action),
    });
    if (!signed) return reject(ctx, 401, 'invalid_signature', 'Invalid session signature');

    if (unlocks) return await unlock(env, ctx, app, row, req.counter, now, keks!, action === 'wake', exec);
    if (action === 'revoke-all') {
      if (now - row.created_at >= REVOKE_ALL_FRESH_MS) {
        return reject(ctx, 403, 'share_not_fresh', 'Revoking other devices needs a share from a login in the last 5 minutes');
      }
      const result = await revokeAllFrom(env.DB, app.id, req.shareId, row.path_hash, req.counter, now);
      if (!result) return await refusal(env, ctx, app, req.shareId, now);
      return done(ctx, 200, { revoked: result.revoked });
    }
    // A touch follows a signature a person approved in Journear's window: the one thing here that proves a person.
    const update: ShareUpdate = action === 'touch' ? { kind: 'slide', use: 'approved' } : { kind: 'revoke' };
    const advanced = await advanceShare(env.DB, app.id, req.shareId, req.counter, now, update, env.SIGNER_ACCOUNT);
    if (!advanced) return await refusal(env, ctx, app, req.shareId, now, keepsAlive);
    if (action === 'touch') return done(ctx, 200, { counter: advanced.counter, idleUntilMs: advanced.idleUntil });
    return done(ctx, 200, { revoked: true });
  } catch {
    return reject(ctx, 503, 'config_unavailable', 'Vault storage is unavailable, try again');
  }
}

/**
 * Unwraps K_s before the counter moves (a share this API can't read never burns a counter), re-wrapping it under the
 * current KEK in the same statement when the row is still under the previous one. Its usage event is the request's.
 *
 * A page load's unlock counts as opening the app: it slides the idle limit (D55) and writes `last_opened_at`. A
 * `wake` (D971) is the unlock of a tab that was already open and dropped its key after 2 hours unused: nobody need be
 * there (the partner page's next request causes it), so it slides nothing and writes no time. It is refused, as any
 * unlock is, once `idle_until` has passed, and that now moves only when the app is opened or an approval is pressed.
 * SECURITY: `wake` is the vault's word, signed by the session key. A page can still cause a page load by itself (a
 * reload, a new frame), which is why `last_opened_at` decides nothing and the auto-approve check reads
 * `last_approved_at` alone (consent-store.ts).
 */
async function unlock(env: Env, ctx: Ctx, app: App, row: ShareRow, counter: number, now: number, keks: Keks, wake: boolean, exec?: ExecutionContext): Promise<Response> {
  // D1008: a revoked or ended share's wrapped key is blanked (shares.ts `BLANK_SHARE`, cron.ts `blankEndedShares`).
  // Such a row is answered as it always was, by the share's own state (`refusal`: 410 share_revoked or share_expired),
  // before any key is looked for. A blank on a row that is neither falls through to "unreadable" below.
  if (shareBlank(row) && (row.revoked_at !== null || now >= row.abs_expires_at || now >= row.idle_until)) return await refusal(env, ctx, app, row.share_id, now, true);
  const kek = kekFor(keks, row.kek_id);
  if (!kek) return vaultKeyUnavailable(ctx);
  const binding = { shareId: row.share_id, appId: app.id, sessionPk: row.session_pk };
  const ks = await unwrapShareKey(kek, binding, row.share_enc);
  if (!ks) {
    log({ event: 'vault_share_unreadable', requestId: ctx.requestId, appId: app.id, endpoint: ctx.endpoint }, 'error');
    return reject(ctx, 500, 'internal', 'Internal error');
  }
  try {
    const rewrap = kek === keks.current ? undefined : { shareEnc: await wrapShareKey(keks.current, binding, ks), kekId: keks.current.id };
    // D1162 part B: claim the background read only where it can run (an execution context to hand it to), so no claim
    // is spent with no read behind it.
    const sessionCheck = exec !== undefined;
    const advanced = await advanceShare(env.DB, app.id, row.share_id, counter, now, wake ? { kind: 'wake', rewrap, sessionCheck } : { kind: 'slide', use: 'opened', rewrap, sessionCheck }, env.SIGNER_ACCOUNT);
    lap(ctx, 'advance');
    if (!advanced) return await refusal(env, ctx, app, row.share_id, now, true);
    // D1162 part B: when this move claimed it (once per share per 15 minutes), the share's session is read on the chain
    // behind this answer; a `null` ends the share, so the next unlock is refused. Nothing here waits for it.
    if (advanced.sessionCheckDue) checkShareSessionLater(env, exec, { appId: app.id, shareId: row.share_id, sessionPk: row.session_pk, createdAt: row.created_at }, ctx);
    return done(ctx, 200, { ks: arr(ks), counter: advanced.counter, idleUntilMs: advanced.idleUntil, absExpiresAtMs: advanced.absExpiresAt });
  } finally {
    ks.fill(0);
  }
}
