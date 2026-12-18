// The read (D982; docs/instant-signin-spec.md "The read: POST /v1/wallets/lookup"):
//
//   POST /v1/wallets/lookup  {jwt, sessionPublicKey, expiresAtMs, salt, keyIndex: 0, maxUses, issuedAtMs, signature}
//     → 200 {known: true, path, generation, entries: [{chain, address, salt, state}], memberPinRule} | {known: false}
//
// `jwt` is the sign-in's ID token, or (D1088, passkey instant sign-in option A) a passkey proof's text, exactly as the
// same sign-in's POST /v1/login carries it (`passkey:…`, its outer shape only checked at step 2). A passkey proof takes
// steps 3 to 5 in its own order (`passkeyToken` below: everything that reads nothing first, the session key's signature
// before any chain read, then the proof verified as the contract verifies it); from 5b on everything is the token's, the
// passkey's identity (`("passkey", sub)`) standing where a token's does, plus one read of its own: a passkey whose
// removal is in force (or due) in the scope gets `{known: false}`. A passkey is only ever its own wallet's root, so its
// path is `{scope}#passkey#{sub}#0`.
//
// Called by the vault beside the sign-in itself: for a token once per sign-in, the moment it has verified the token; for
// a passkey (D1152) the moment the answer reaches the vault, before the vault's own check, once per key the answer's
// ES256 signature verifies under (usually two; the one with no record is answered `{known: false}` at the proof check). The answer
// goes only to the vault's origin (the vault gate's CORS), is never sent to a partner page and never logged. `salt` is
// 64 lowercase hex characters; `state` is `on_chain` or `confirmed` (the vault sends a chain to a partner page only if
// it is `confirmed`; the sign-in window's words take both, its shortened lines only `confirmed`).
//
// In order, cheapest first:
//   1. the vault gate (the app's key, the app active, Origin the vault's, the parent page allowed) and the per-IP limit;
//      NOT the app's vault quota, nor any limit /v1/login uses;
//   2. the body's shape, key index 0, `issuedAtMs` within 5 minutes; with the env's switch off every lookup answers
//      `{known: false}` here, at once (decision 17);
//   3. the token (`verifyLoginToken`, as /v1/login: signature, issuer, expiry, the claim allow-list); beside it, as
//      /v1/login does (D979), the two request-independent views 5b reads (`get_config`, `get_issuer`) are warmed,
//      and, for a Google-shaped token of an app with no web client of its own, `get_scope` of the app's scope (D1040);
//   4. its nonce equals the session nonce of these session parameters (the token is bound to this session key);
//   5. the session key's signature over core `walletLookupMessage` (only the vault that made this session key can sign);
//   For a passkey proof (D1088), steps 3 to 5 are, in this order: passkeys on in the env (PASSKEYS) and the app's
//   `login_methods` naming `passkey` (as /v1/login, P5-a); /v1/login's per-app passkey stop and the address's block
//   after a verifier mismatch (each, or its read failing, a quiet `{known: false}`); the proof read with no chain read (its one byte form, this
//   app's passkey audience `passkey:<scope_id>`, not expired, its nonce this session's); the session key's signature
//   over core `walletLookupMessage` with the proof's text in the token's place; a registering proof (a sign-up: no
//   record, no wallet) is then `{known: false}`, before any chain read or budget; only then the proof verified as /v1/login
//   verifies it (`verifyPasskeyProofAt`: the passkey settings, and an ordinary proof's record on both RPC providers
//   agreeing), with no relay margin (nothing is relayed here). So a copied proof, which is public in its transaction,
//   costs no chain read without the session key it names. An ordinary proof whose key has no record on chain is the
//   quiet `{known: false}` (D1152: the vault's wrong candidate), not /v1/login's 409. Each other "no" so far is the same answer /v1/login gives;
//   then every "no" is the same `{known: false}`, with no reason:
//   5b. the token's audience is a client of the app's scope (`checkClientScope`, a cached chain read) and the chain
//       isn't paused and has the token's key (`chainGate`): read here, after the signature, so a forged request costs
//       no chain read;
//   6. the lookup's own budgets, counted only now (review S7, finding 9): per identity (LOOKUP_IDENTITY_PER_HOUR, the
//      token's identity in the scope, before any chain read of the path), per app (LOOKUP_APP_FACTOR × the app's
//      sign-ins a minute), and at most LOOKUP_PER_SESSION_KEY lookups per session key; past a budget `{known: false}`
//      at once, never 429. Alerts (`lookup_budget_exhausted`): the app's budget once per app and clock hour; the
//      identity budgets once per env and clock hour with no app or organisation on it (one account can't mail every
//      partner hourly through the admin feed: review M3); the session-key cap is logged only (one person's retries);
//   5b and 6 run partly side by side (D982, 2026-12-09, `runBudgets` below): the app's budget beside the session-key
//      count; the per-identity budget beside 5b's chain reads only when the audience is already known good without a
//      chain read (`audienceKnownGood`: the app's own web client, one of Journear's shared clients as the env's
//      config lists them (D1040), or this isolate's cached `scope_for_client` naming
//      the app's scope), else after them as before, so a token for another client never touches the identity's
//      limiter object. Judged in the order above and charged exactly as in that order: an identity count taken beside
//      5b for a request 5b then refuses is given back in the background (`waitUntil`, registered before the first
//      wait; only when it counted, only in its own window); the app's budget is asked only after both 5b and the
//      identity budget passed;
//   7. the path from the chain (`get_identity`: the identity's own, or its account root's for an active member; a
//      pending member, an unread view or links not open on a v2 contract: as session-standing.ts), never from the
//      directory's identity rows; then the per-identity budget once more for the PATH's identity when it isn't the
//      token's (a member's lookups count against its account root's budget too, so an account with N members gets
//      LOOKUP_IDENTITY_PER_HOUR an hour, not N times it: whole-feature review, item 5);
//   8. the rows of that path's wallet (key index 0, the current generation, derivation version 1) in `on_chain` or
//      `confirmed`; none is `{known: false}`. Since 2026-12-09 (D982's dated line) the rows of the wallet the token's
//      own identity roots are read beside 7's `get_identity`, both starting only once 5b and step 6's three budgets
//      (the identity's, the app's, the session-key count) admitted the request. Step 7's second budget, a member's
//      root's (`pathBudget`), is not one of them: it needs the path, so it is judged after this read has started (a
//      member whose root's budget is used up costs one D1 read, behind the token identity's own 30 an hour, the app's
//      budget and the session-key count). The rows are used only when the chain then names that same wallet and the read is no older than
//      EARLY_ROWS_MAX_AGE_MS, else dropped and the path's wallet's rows read as before (`ownRows` below). The API records the lookup (`wallet_lookups`: the session key, the
//      wallet, the chains answered and which of them were `confirmed`), which the confirm and discard routes need; a lookup past the per-session-key cap at that
//      write answers `{known: false}`.
//
// SECURITY: nothing here logs the body, a token, a sub, a path, an address or a salt; the request log has the app,
// the outcome and a code (`lookup_*` for each "no" after step 5, for the operator only).
import {
  FINGERPRINT_GENERATION,
  WALLET_FINGERPRINT_MAX_BODY,
  WALLET_FINGERPRINT_MESSAGE_WINDOW_MS,
  verifyWalletLookup,
} from '@hana-id/core/wallet-fingerprint';
import type { App } from '../apps.ts';
import type { Env } from '../env.ts';
import { type ChainGateRejection, type Ctx, type ScopeRejection, chainGate, checkClientScope, done, lap, limiter, loginTokenRefusal, newCtx, reject, timed as timedPhase, timedCall } from '../handlers.ts';
import { GOOGLE_PROVIDER } from '../issuer-keys.ts';
import { readJson } from '../http.ts';
import { type LoginToken, verifyLoginToken } from '../login-token.ts';
import { log } from '../log.ts';
import { identityKey, sessionNonce, sessionNoncePreimage } from '../session-crypto.ts';
import { directoryUser } from '../directory/store.ts';
import { sessionStanding } from '../session-standing.ts';
import { type Settled, settle } from '../settle.ts';
import { MAX_USES, isPasskeyProofShape, isToken } from '../validate.ts';
import { vaultApp, vaultIpLimit } from '../vault/endpoints.ts';
import { jwtShape } from '../jwt-shape.ts';
import { isTestApp } from '../origins.ts';
import { cachedScopeForClient, warmLoginViews, warmScopeView } from '../views.ts';
import { PASSKEY_PROVIDER, decodePasskeyProof, isPasskeyProofText, passkeyAud } from '@hana-id/core/passkey';
import { hex, sha256 } from '../bytes.ts';
import { appLoginMethods } from '../login-methods.ts';
import { passkeysOn, verifyPasskeyProofAt } from '../passkey/verify.ts';
import { passkeyIpBlocked, passkeyStopped } from '../passkey/limits.ts';
import { SignInRemoved, assertSignInKept } from '../home/root.ts';
import { readInstantSignin } from './settings.ts';
import { type FingerprintRow, bytesOf, exactly, hexOf, hourOf, isObj, isTime, pathWallet, securityEvent, walletRows } from './store.ts';

export const WALLET_LOOKUP_ENDPOINT = '/v1/wallets/lookup';

/** Lookups an identity may make an hour (the re-review's starting point, to tune). */
export const LOOKUP_IDENTITY_PER_HOUR = 30;
/** An app's lookups a minute: this many times its per-minute sign-in limit (a lookup per sign-in, with room for retries). */
export const LOOKUP_APP_FACTOR = 2;
/** Lookups one session key may make (a sign-in makes one; the rest is room for a retry). */
export const LOOKUP_PER_SESSION_KEY = 3;
/**
 * How long before the chain named the path the rows read beside it may have started and still be answered (step 8).
 * Past it (a slow or failed-over `get_identity`: a view read may take 8 s per endpoint) the rows are read again once
 * the path is known, as before, so an answer never carries rows older than this plus one D1 round trip.
 */
export const EARLY_ROWS_MAX_AGE_MS = 1_000;
const MINUTE = 60_000;
const HOUR = 3_600_000;

const NO = { known: false } as const;

interface LookupRequest {
  jwt: string;
  sessionPk: Uint8Array;
  expiresAtMs: number;
  salt: Uint8Array;
  maxUses: number;
  issuedAtMs: number;
  signature: Uint8Array;
}

const FIELDS = ['jwt', 'sessionPublicKey', 'expiresAtMs', 'salt', 'keyIndex', 'maxUses', 'issuedAtMs', 'signature'] as const;

/** Exactly the documented body, key index 0, each field well formed; null otherwise. */
export function toLookupRequest(body: unknown): LookupRequest | null {
  if (!isObj(body) || !exactly(body, FIELDS)) return null;
  const sessionPk = bytesOf(body.sessionPublicKey, 32);
  const signature = bytesOf(body.signature, 64);
  const salt = Array.isArray(body.salt) && body.salt.length >= 16 && body.salt.length <= 64 ? bytesOf(body.salt, body.salt.length) : null;
  const { jwt, expiresAtMs, keyIndex, maxUses, issuedAtMs } = body;
  // `jwt`: an ID token, or a passkey proof's text (D1088; its outer shape only, as /v1/login's step 2 takes it).
  if (!sessionPk || !signature || !salt || !(isToken(jwt) || isPasskeyProofShape(jwt)) || !isTime(expiresAtMs) || !isTime(issuedAtMs)) return null;
  if (keyIndex !== 0) return null;
  if (!Number.isSafeInteger(maxUses) || (maxUses as number) < 1 || (maxUses as number) > MAX_USES) return null;
  return { jwt, sessionPk, expiresAtMs, salt, maxUses: maxUses as number, issuedAtMs, signature };
}

/** Alerts already written in this isolate (`app|budget|hour`), so a flood past a budget writes one row, not one per request. */
const alerted = new Set<string>();

async function budgetExhausted(env: Env, ctx: Ctx, app: App, budget: 'app' | 'identity' | 'session_key', now: number): Promise<Response> {
  const hour = hourOf(now);
  // The session-key cap is one person's retries: logged only (M3).
  if (budget === 'session_key') return no(ctx, `lookup_budget_${budget}`);
  // The identity budget: one alert per env and hour, nobody's app or organisation (M3).
  const envWide = budget === 'identity';
  const memo = envWide ? `env|${budget}|${hour}` : `${app.id}|${budget}|${hour}`;
  if (!alerted.has(memo)) {
    if (alerted.size > 1000) alerted.clear();
    const ok = await securityEvent(env, {
      kind: 'lookup_budget_exhausted',
      idParts: envWide ? ['env', budget, String(hour)] : [app.id, budget, String(hour)],
      now,
      appId: envWide ? null : app.id,
      orgId: envWide ? null : app.org_id,
      scopeId: envWide ? null : app.scope_id,
      detail: { budget, windowStart: hour },
    });
    if (ok) alerted.add(memo);
    else log({ event: 'fingerprint_alert_failed', requestId: ctx.requestId, appId: app.id, code: 'lookup_budget_exhausted' }, 'error');
  }
  return no(ctx, `lookup_budget_${budget}`);
}

/** The one "no" after step 5: the same body whatever the reason; the reason goes to the request log only. */
function no(ctx: Ctx, why: string): Response {
  log({ event: 'wallet_lookup', requestId: ctx.requestId, endpoint: ctx.endpoint, outcome: 'ok', code: why });
  return done(ctx, 200, NO);
}

/** Tests only. */
export function clearLookupAlerts(): void {
  alerted.clear();
}

/** The per-identity budget's one window (the token's identity, and a member's account root's: item 5). */
const IDENTITY_WINDOW = { name: 'lookup:hour', windowMs: HOUR, max: LOOKUP_IDENTITY_PER_HOUR };

/**
 * The env's shared Google clients as its manifest lists them (`SHARED_GOOGLE_CLIENTS`, a JSON array of strings); none
 * when the var is absent or anything else (fail closed: then no token is known good by this list).
 */
export function configuredSharedClients(env: Pick<Env, 'SHARED_GOOGLE_CLIENTS'>): string[] {
  if (!env.SHARED_GOOGLE_CLIENTS) return [];
  try {
    const list: unknown = JSON.parse(env.SHARED_GOOGLE_CLIENTS);
    return Array.isArray(list) && list.every((c) => typeof c === 'string' && c !== '') ? (list as string[]) : [];
  } catch {
    return [];
  }
}

/**
 * Whether the token is the signer-in's own for this sign-in, known without a chain read (D982, after PR 272's
 * security review; the third case D1040, decided by the Tech Lead on 2026-12-11): the token is a Google token for the
 * app's own web client (`google_web_client_id`, one of its scope's clients), or this isolate holds an unexpired
 * `scope_for_client` answer naming the app's scope for it, or the app has no web client of its own and it is a Google token for
 * one of Journear's own shared clients as this env's config lists them (`SHARED_GOOGLE_CLIENTS`: only Journear's sign-in window mints one, with
 * the nonce of the vault's own session key). Only then may the identity budget be asked beside 5b's reads. A token
 * for any other client (anyone running a Google sign-in site holds validly signed tokens of its own users, with its
 * own `aud` and any nonce, and Google's `sub` is the same across clients) is never one of these, so its request never
 * touches the identity's limiter object. The list admits nothing: whether the client is shared on chain and the app's
 * scope allows shared sign-in is still 5b's answer, and a hit taken beside a 5b that then refuses is given back.
 */
export function audienceKnownGood(env: Pick<Env, 'SHARED_GOOGLE_CLIENTS'>, app: Pick<App, 'scope_id' | 'google_web_client_id'>, token: Pick<LoginToken, 'provider' | 'aud'>): boolean {
  // D1088: a verified passkey proof for this app's own passkey audience (only Journear's own pages can ask a passkey,
  // and the proof's nonce is this session's): the signer-in's own. Whether the scope lists that client is still 5b's.
  if (token.provider === PASSKEY_PROVIDER) return token.aud === passkeyAud(app.scope_id);
  if (token.provider === GOOGLE_PROVIDER && app.google_web_client_id !== null && token.aud === app.google_web_client_id) return true;
  // Only for an app with no web client of its own: an app with one keeps the order it had before D1040, exactly.
  if (token.provider === GOOGLE_PROVIDER && app.google_web_client_id === null && configuredSharedClients(env).includes(token.aud)) return true;
  return cachedScopeForClient(token.provider, token.aud) === app.scope_id;
}

/**
 * Steps 5b and 6 (D982; measured 2026-12-09 on sandbox-dev: `budgets` 1244 ms of a 1867 ms lookup, when each read and
 * each budget waited for the one before it).
 *
 *   1. 5b's chain reads (`checkClientScope`, `chainGate`), then the per-identity budget's hit, exactly as before; only
 *      for a token whose audience is known good (`audienceKnownGood`) the hit is sent beside the reads;
 *   2. only when both passed: the app's budget beside the session-key count (a D1 read, which counts nothing).
 *
 * Judged in the documented order (5b, identity, app, session key), with the same "no" for each as before. Charged as
 * before, whatever refuses:
 * - 5b refuses: in the sequential case the identity's object is never touched (as before). In the overlapped case
 *   (known-good audience: the token is for this app's own client or one of Journear's shared clients, so the identity
 *   is the signer-in's own, never someone else's) 5b can still refuse for a reason nobody else can cause (a paused
 *   chain, a Google key not yet on chain, a read that failed, an app row whose client the chain no longer lists, a
 *   scope that doesn't allow shared sign-in, a client the chain no longer lists as shared); the refusal is answered at once,
 *   without waiting on the hit, and the hit's give-back (`unhit`, only when it counted, only in its own window: the
 *   time taken before the hit is handed to both) is registered with `waitUntil` before the first wait, so neither the
 *   answer's timing nor a dropped connection depends on it. A give-back that fails leaves the count (logged): stricter;
 * - the identity budget refuses (or can't answer): the app's budget is never asked, as before;
 * - the app's budget refuses: the identity budget stays counted, as before;
 * - the session-key cap refuses: both stay counted, as before.
 * In the overlapped case the identity's own count is one higher until a give-back lands, which can only refuse that
 * same identity's lookups sooner. The app's budget, shared by everyone on the app, is never counted for a request 5b
 * or the identity budget refuses. Each read's own round trip is a phase of the request log (`audience`,
 * `identityBudget`, `appBudget`, `sessionCount`), and `audience`'s own four reads are too (D1040: `audClient`
 * `scope_for_client`, `audConfig` `get_config`, `audScope` `get_scope`, `audIssuer` `get_issuer`; each the wait this
 * request saw, about 0 for a cached answer).
 */
async function runBudgets(
  env: Env,
  ctx: Ctx,
  app: App,
  token: LoginToken,
  sessionPk: Uint8Array,
  now: number,
  exec: ExecutionContext | undefined,
): Promise<{ ok: true; tokenIk: string } | { ok: false; response: Response }> {
  const timed = <T>(phase: string, p: Promise<T>): Promise<T> => timedPhase(ctx, phase, p);
  const hitIdentity = () =>
    settle(
      timed(
        'identityBudget',
        (async () => {
          const ik = hexOf(await identityKey(app.scope_id, token.provider, token.sub));
          const at = Date.now();
          return { ik, at, hit: await limiter(env, `lookup-id:${ik}`).hit([IDENTITY_WINDOW], at) };
        })(),
      ),
    );
  /** 5b's "no", or null when the audience and the chain gate passed. */
  const refusal = ([scope, gov]: [Settled<ScopeRejection | null>, ChainGateRejection | null]): string | null =>
    !scope.ok || scope.value ? 'lookup_audience' : gov ? 'lookup_chain_gate' : null;
  // Round 1.
  const overlap = exec !== undefined && audienceKnownGood(env, app, token);
  // The audience's clock starts before its four parts' (timedCall), so no part is longer than the whole.
  const reads = timedCall(ctx, 'audience', () => Promise.all([settle(checkClientScope(env, token.provider, token.aud, app.scope_id, now, exec, timed)), chainGate(env, token.kid === null ? null : { provider: token.provider, kid: token.kid }, ctx.requestId, timed)]));
  let id: Awaited<ReturnType<typeof hitIdentity>>;
  if (overlap) {
    const identity = hitIdentity();
    let decide: (giveBack: boolean) => void = () => undefined;
    const decided = new Promise<boolean>((resolve) => (decide = resolve));
    exec.waitUntil(
      Promise.all([identity, decided]).then(async ([r, giveBack]) => {
        if (giveBack && r.ok && r.value.hit.ok) await giveBackIdentity(env, ctx, r.value.ik, r.value.at);
      }),
    );
    let no5b: string | null;
    try {
      no5b = refusal(await reads);
    } catch (e) {
      decide(true);
      throw e;
    }
    decide(no5b !== null);
    if (no5b) return { ok: false, response: no(ctx, no5b) };
    id = await identity;
  } else {
    const no5b = refusal(await reads);
    if (no5b) return { ok: false, response: no(ctx, no5b) };
    id = await hitIdentity();
  }
  // Each refusal (or a limiter that can't answer) is a "no", never a 429 or a 503.
  if (!id.ok) return { ok: false, response: no(ctx, 'lookup_limiter_unavailable') };
  if (!id.value.hit.ok) return { ok: false, response: await budgetExhausted(env, ctx, app, 'identity', now) };
  // Round 2.
  const [perApp, used] = await Promise.all([
    settle(timed('appBudget', (async () => await limiter(env, `app:${app.id}`).hit([{ name: 'lookup:minute', windowMs: MINUTE, max: LOOKUP_APP_FACTOR * app.per_minute }]))())),
    settle(timed('sessionCount', env.DB.prepare('SELECT COUNT(*) AS n FROM wallet_lookups WHERE session_pk = ?1').bind(sessionPk).first<{ n: number }>())),
  ]);
  if (!perApp.ok) return { ok: false, response: no(ctx, 'lookup_limiter_unavailable') };
  if (!perApp.value.ok) return { ok: false, response: await budgetExhausted(env, ctx, app, 'app', now) };
  if (!used.ok) return { ok: false, response: no(ctx, 'lookup_limiter_unavailable') };
  if ((used.value?.n ?? 0) >= LOOKUP_PER_SESSION_KEY) return { ok: false, response: await budgetExhausted(env, ctx, app, 'session_key', now) };
  return { ok: true, tokenIk: id.value.ik };
}

/** Takes back one counted identity-budget hit made at `at`; a failure leaves the count (stricter) and is logged. */
async function giveBackIdentity(env: Env, ctx: Ctx, ik: string, at: number): Promise<void> {
  try {
    await limiter(env, `lookup-id:${ik}`).unhit([IDENTITY_WINDOW], at);
  } catch {
    log({ event: 'rate_limit_unhit_failed', requestId: ctx.requestId, endpoint: ctx.endpoint }, 'warn');
  }
}

/**
 * The rows of the wallet the token's own identity roots, for step 8 (D982, 2026-12-09): the user id is worked out from
 * the verified token with the directory's key (as `pathWallet` does from a path), never from a directory row. Null
 * when the env has no directory keys (nothing is read). Most sign-ins are an identity on its own path, for which these
 * are the rows step 8 answers; for a member (its path is its account root's) they are not, and are dropped unread.
 */
async function ownRows(env: Env, scopeId: string, token: Pick<LoginToken, 'provider' | 'sub'>): Promise<{ userId: string; rows: FingerprintRow[] } | null> {
  const user = await directoryUser(env, scopeId, { provider: token.provider, sub: token.sub });
  if (typeof user === 'string') return null;
  return { userId: user.internalId, rows: await walletRows(env.DB, user.internalId) };
}

type PasskeyTokenResult = { ok: true; token: LoginToken } | { ok: false; response: Response };

/**
 * Steps 3 to 5 for a passkey proof (D1088; the header): what reads nothing first, the session key's signature before
 * any chain read, then the proof verified as /v1/login verifies it. Each refusal is the answer /v1/login would give for
 * that proof (its code and sentence), never a value of the proof. The identity it returns is the verified proof's
 * (`("passkey", sub)`, `sub` computed from the key the signature verified under), its nonce this session's.
 */
async function passkeyToken(
  request: Request,
  env: Env,
  ctx: Ctx,
  app: App,
  req: LookupRequest,
  session: { signer: string; scopeId: string; sessionPublicKey: number[]; expiresAtMs: number; keyIndex: number; maxUses: number; salt: number[] },
  message: Parameters<typeof verifyWalletLookup>[0],
  now: number,
): Promise<PasskeyTokenResult> {
  const refused = (response: Response): PasskeyTokenResult => ({ ok: false, response });
  const invalid = (status: number, reason: string, error: string): PasskeyTokenResult => refused(done(ctx, status, { error, code: 'invalid_passkey_proof', data: { reason } }));
  // Passkeys on in this env, and the app signs users in by passkey (its `login_methods`, P5-a): nothing is read before.
  if (!passkeysOn(env)) return refused(reject(ctx, 403, 'login_method_disabled', 'Passkey sign-in is not turned on'));
  try {
    if (!(await appLoginMethods(env.DB, app.id)).includes('passkey')) return refused(reject(ctx, 403, 'login_method_disabled', 'Passkey sign-in is not turned on for this app'));
  } catch {
    return refused(reject(ctx, 503, 'config_unavailable', 'App config is unavailable, try again'));
  }
  // /v1/login's two passkey stops, before any chain read (D1088 review): the app's passkey stop (set when the API's
  // verifier accepted what the contract refused: the lookup has no contract behind it, so it must stop too) and the
  // address's block after a verifier mismatch. Each, and a read of either that fails, is the quiet `{known: false}`:
  // it tells the caller no more than a wallet with no record does (no "paused", no "rate limited").
  try {
    if (await passkeyStopped(env.DB, app.id, now)) return refused(no(ctx, 'lookup_passkey_stopped'));
  } catch {
    return refused(no(ctx, 'lookup_passkey_stop_unread'));
  }
  try {
    if (await passkeyIpBlocked(env, request, now)) return refused(no(ctx, 'lookup_passkey_ip_blocked'));
  } catch {
    return refused(no(ctx, 'lookup_passkey_block_unread'));
  }
  // The proof read, with no chain read: one byte form, this app's passkey audience, not expired, this session's nonce.
  const decoded = decodePasskeyProof(req.jwt);
  if (!decoded.ok) return invalid(400, decoded.code, 'The passkey sign-in is not valid');
  const p = decoded.proof;
  if (p.aud !== passkeyAud(app.scope_id)) return refused(done(ctx, 403, { error: 'The passkey sign-in is for a different app', code: 'scope_mismatch', data: { reason: 'aud_mismatch' } }));
  if (!(now < p.expiresAtMs)) return invalid(401, 'expired', 'The passkey sign-in took too long, start again');
  const nonce = await sha256(sessionNoncePreimage(session));
  if (hex(p.nonce) !== hex(nonce)) return refused(reject(ctx, 400, 'nonce_mismatch', 'The ID token nonce does not commit to this session'));
  // The session key's signature over the lookup, the proof's text in the token's place: a copied proof (public in its
  // transaction) is worth nothing without the session key it names, and costs no chain read.
  if (!verifyWalletLookup(message, req.jwt, req.signature)) return refused(reject(ctx, 401, 'invalid_signature', 'Invalid session signature'));
  // A registering proof is a sign-up: a passkey with no record on chain yet, so no wallet and nothing to look up. It is
  // answered `{known: false}` here, before any chain read or budget (D1088 review): a fresh key is a free identity, and
  // /v1/login's first-time caps don't apply to the lookup.
  if (p.form === 'registering') return refused(no(ctx, 'lookup_passkey_signup'));
  // Only now the chain: the proof verified as /v1/login verifies it, for this audience and this session's nonce. No
  // relay margin: nothing is relayed here, so the verifier's own `now < expires_at_ms ≤ now + 1 hour` is the rule.
  const proved = await timedPhase(ctx, 'tokenCheck', verifyPasskeyProofAt(env, req.jwt, now, { aud: passkeyAud(app.scope_id), nonce, relayMargin: false }));
  // D1152: an ordinary proof whose key has no record on chain (`no_record`) is the quiet `{known: false}`, not
  // /v1/login's 409. The vault sends one lookup per key its answer's signature verifies under, so every good passkey
  // sign-in has one such candidate; a 409 would be an error in the vault frame each time. It tells the caller nothing
  // more: past the proof's own checks and the session signature, and that (cred, key) has no record is public chain
  // data (`get_passkey`). Before any budget, D1 write or `wallet_lookups` row. Every other refusal stays /v1/login's.
  if (!proved.ok && proved.code === 'passkey_not_set_up') return refused(no(ctx, 'lookup_passkey_no_record'));
  if (!proved.ok) return refused(loginTokenRefusal(ctx, proved));
  return { ok: true, token: proved.token };
}

export async function handleWalletLookup(request: Request, env: Env, requestId: string, exec?: ExecutionContext): Promise<Response> {
  const ctx = newCtx(env, requestId, WALLET_LOOKUP_ENDPOINT, request);
  // 1.
  const gate = await vaultApp(request, env, ctx);
  if (!gate.ok) return gate.response;
  const { app } = gate;
  // The per-IP limit times itself (`ipLimit`, inside `checks`: a local binding, so about 0).
  const ipLimited = await vaultIpLimit(request, env, ctx, app, 'fingerprints');
  if (ipLimited) return ipLimited;
  // 2.
  const parsed = await readJson(request, WALLET_FINGERPRINT_MAX_BODY);
  if (!parsed.ok) return reject(ctx, parsed.status, 'bad_request', parsed.error);
  const req = toLookupRequest(parsed.body);
  if (!req) return reject(ctx, 400, 'bad_request', 'Body must be {jwt, sessionPublicKey: 32 bytes, expiresAtMs, salt: 16 to 64 bytes, keyIndex: 0, maxUses, issuedAtMs, signature: 64 bytes}');
  const isPasskey = isPasskeyProofText(req.jwt);
  const now = Date.now();
  if (Math.abs(now - req.issuedAtMs) > WALLET_FINGERPRINT_MESSAGE_WINDOW_MS) return done(ctx, 400, { error: 'The lookup is too old or too new', code: 'stale_lookup', serverTimeMs: now });
  // `switch`: the env's switch, one D1 statement, read at every lookup (inside `checks`).
  const settings = await timedPhase(ctx, 'switch', readInstantSignin(env));
  if (!settings.on) return no(ctx, 'lookup_off');
  // D979's warm reads, as /v1/login (D982, 2026-12-09): the two views 5b reads that take nothing from the request
  // (`get_config`; Google's keys active on chain, `get_issuer("google")` only for a token whose unverified `iss` is
  // Google's), started now so they run beside the token, nonce and signature checks. Only past everything /v1/login
  // asks first (the vault gate with the app's key, the per-IP limit, the body's shape) and more (`issuedAtMs` fresh,
  // the env's switch on), and only for a token that looks like a JWT naming a key. Each read starts only when this
  // instance holds no unexpired answer (60 s) and none is in flight, and is handed to `waitUntil` (never throws, never
  // an unhandled rejection). Their answers are judged where they always were, in 5b (`checkClientScope`, `chainGate`),
  // which joins the read in flight or finds its answer. Every read that takes request input (the client's scope, the
  // identity's path) still waits for the token and the signature.
  // Never for a passkey proof (it is no JWT): its settings are read only after the session key's signature (D1088).
  const shape = isPasskey ? null : jwtShape(req.jwt);
  if (shape) warmLoginViews(env, exec, shape.google ? GOOGLE_PROVIDER : null);
  // D1040: for an app with no web client of its own (the only kind that signs in through a shared client, as
  // GET /v1/app has it) `get_scope` of the app's scope starts here too, so 5b no longer reads it only after
  // `get_config` answered. It takes the app's scope (the gate's D1 row), nothing of the request; cached 10 s as before.
  if (shape?.google && app.google_web_client_id === null) warmScopeView(env, exec, app.scope_id);
  const session = { signer: env.SIGNER_ACCOUNT, scopeId: app.scope_id, sessionPublicKey: [...req.sessionPk], expiresAtMs: req.expiresAtMs, keyIndex: 0, maxUses: req.maxUses, salt: [...req.salt] };
  const message = { env: env.ENV_NAME, signer: env.SIGNER_ACCOUNT, appId: app.id, scopeId: app.scope_id, sessionPublicKey: req.sessionPk, issuedAtMs: req.issuedAtMs };
  let token: LoginToken;
  if (isPasskey) {
    // 3 to 5 for a passkey proof, in its own order (D1088; the header).
    const passkey = await passkeyToken(request, env, ctx, app, req, session, message, now);
    if (!passkey.ok) return passkey.response;
    token = passkey.token;
  } else {
    // 3.
    // `tokenCheck` (never `token`: the log drops a field of that name, D473): a JWKS fetch when Google's keys aren't
    // cached, else CPU only (0 on the Workers clock).
    const verified = await timedPhase(ctx, 'tokenCheck', verifyLoginToken(env, req.jwt, now, { appId: app.id, exec }));
    if (!verified.ok) return loginTokenRefusal(ctx, verified);
    token = verified.token;
    // 4.
    if (token.nonce === null || token.nonce !== (await sessionNonce(session))) return reject(ctx, 400, 'nonce_mismatch', 'The ID token nonce does not commit to this session');
    // 5.
    if (!verifyWalletLookup(message, req.jwt, req.signature)) return reject(ctx, 401, 'invalid_signature', 'Invalid session signature');
  }
  lap(ctx, 'checks');

  // 5b and 6: the chain reads after the signature, then the budgets, partly side by side (`runBudgets`).
  const budgets = await runBudgets(env, ctx, app, token, req.sessionPk, now, exec);
  if (!budgets.ok) return budgets.response;
  const tokenIk = budgets.tokenIk;
  lap(ctx, 'budgets');

  // 7. The path, from the chain. Beside it (D982, 2026-12-09), step 8's rows for the token's own wallet (`ownRows`):
  // both start here, once 5b and step 6's three budgets (the identity's, the app's, the session-key count) admitted
  // the request, so a request one of those refuses reaches neither the NEAR RPC nor these rows. Not behind the fourth
  // budget: a member's root's (`pathBudget`, below) needs the path, so it is judged after this read has started, and a
  // member whose root's budget is used up has cost one D1 read (behind the token identity's own 30 an hour, the app's
  // budget and the session-key count). Settled (never an unhandled rejection) and handed to `waitUntil`, so a "no"
  // below doesn't leave the read cut off. What it read is used in step 8 only for the wallet the chain names.
  const rowsFrom = Date.now();
  const early = settle(timedPhase(ctx, 'rowsRead', ownRows(env, app.scope_id, token)));
  exec?.waitUntil(early);
  // D1088: a passkey's own removal in the scope, read beside the path on the first two RPC providers (agreeing), never
  // cached: in force (or due) is `{known: false}`, as a read that fails or disagrees is. Nothing for any other provider.
  const kept = token.provider === PASSKEY_PROVIDER ? settle(timedPhase(ctx, 'removal', assertSignInKept(env, app.scope_id, token, now))) : null;
  if (kept) exec?.waitUntil(kept);
  const standing = await timedPhase(ctx, 'standing', sessionStanding(env, app.scope_id, token.provider, token.sub, 0));
  const earlyFresh = Date.now() - rowsFrom <= EARLY_ROWS_MAX_AGE_MS;
  if (!standing.confirmed) return no(ctx, 'lookup_path_unread');
  if (standing.pending) return no(ctx, 'lookup_pending_member');
  if (kept) {
    const k = await kept;
    if (!k.ok) return no(ctx, k.error instanceof SignInRemoved ? 'lookup_sign_in_removed' : 'lookup_removal_unread');
  }
  // The path's identity's budget too, when it isn't the token's (a member's lookups count against its root: item 5).
  try {
    const [, provider, sub] = standing.path.split('#');
    const pathIk = provider && sub ? hexOf(await identityKey(app.scope_id, provider, sub)) : null;
    if (pathIk !== null && pathIk !== tokenIk) {
      const perPath = await timedPhase(ctx, 'pathBudget', (async () => await limiter(env, `lookup-id:${pathIk}`).hit([IDENTITY_WINDOW]))());
      if (!perPath.ok) return await budgetExhausted(env, ctx, app, 'identity', now);
    }
  } catch {
    return no(ctx, 'lookup_limiter_unavailable');
  }
  const wallet = await pathWallet(env, app.scope_id, standing.path);
  if (!wallet) return no(ctx, 'lookup_no_directory');
  lap(ctx, 'path');

  // 8. The rows, then the record of this lookup (guarded by the per-session-key cap). Held reports (D986) don't stop
  // lookups: a held report makes only its own record `disputed`, which no lookup answers.
  // The rows read beside `get_identity` stand only if they are this wallet's (the chain's path gives the same user id:
  // an identity on its own path) and fresh enough; a member's root's rows, a read that failed or one started too long
  // before the chain answered are read now, as before (so a failed early read gets one more try, never a worse answer).
  let entries: { chain: string; address: string; salt: string; state: 'on_chain' | 'confirmed' }[];
  try {
    const own = earlyFresh ? await early : null;
    const all = own?.ok && own.value?.userId === wallet.userId ? own.value.rows : await timedPhase(ctx, 'rowsRead', walletRows(env.DB, wallet.userId));
    const rows = all.filter((r) => r.state === 'on_chain' || r.state === 'confirmed');
    entries = rows.map((r) => ({ chain: r.chain, address: r.address, salt: hexOf(r.salt), state: r.state as 'on_chain' | 'confirmed' }));
    const chains = entries.map((e) => e.chain).join(',');
    const confirmed = entries.filter((e) => e.state === 'confirmed').map((e) => e.chain).join(',');
    const recorded = await timedPhase(
      ctx,
      'record',
      env.DB.prepare(
        'INSERT INTO wallet_lookups (at, app_id, scope_id, session_pk, user_id, chains, confirmed) SELECT ?1, ?2, ?7, ?3, ?4, ?5, ?8 WHERE (SELECT COUNT(*) FROM wallet_lookups WHERE session_pk = ?3) < ?6',
      )
        .bind(now, app.id, req.sessionPk, wallet.userId, chains, LOOKUP_PER_SESSION_KEY, app.scope_id, confirmed)
        .run(),
    );
    if ((recorded.meta.changes ?? 0) !== 1) return await budgetExhausted(env, ctx, app, 'session_key', now);
  } catch {
    return no(ctx, 'lookup_store_unavailable');
  }
  lap(ctx, 'rows');
  if (entries.length === 0) return no(ctx, 'lookup_no_record');
  log({ event: 'wallet_lookup', requestId, endpoint: ctx.endpoint, appId: app.id, outcome: 'ok', code: 'lookup_known' });
  // A pk_test_ app's wallet answer carries the request's own timings (handlers.ts `done`: durations only), as
  // /v1/login's does. Only this answer: every "no" stays the same body, so its phases never tell which step said no.
  ctx.exposeTimings = isTestApp(app);
  return done(ctx, 200, { known: true, path: standing.path, generation: FINGERPRINT_GENERATION, entries, memberPinRule: settings.memberPinRule });
}
