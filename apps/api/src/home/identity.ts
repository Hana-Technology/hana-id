// Hana Home's identity verifier (docs/hana-home-spec.md "Identity without a user database", D463, D473): every Home API
// call carries `x-hana-home`, a token whose nonce commits to a key only the /home page holds, and a fresh signature by
// that key over the request. `homeGate` answers who the user is, or the refusal, as `appGate` does for app endpoints:
// `{provider, sub}` with no chain transaction, no cookie (D70) and no stored account. Nothing here derives a key.
//
// The API checks, in the spec's order: `Origin === AUTH_ORIGIN`; the per-IP limit; the token (signature, `iss`, `exp`
// with 60 s skew, the claim allow-list, login-token.ts); `aud` is a shared or exit Google client in force or the email issuer's
// Home audience while it is on the chain's exit list, never a scope client (a partner-held client could mint a Home token
// for its users and read or revoke their consents in every app, since `sub` is global); nonce = `homeNonce`; `now < expiresAtMs ≤ now + 20 min`; the Home
// key's signature; the per-Home-key limit; then `(sha256(hk_pub), counter)` is marked single use until `expiresAtMs` in
// the RateLimiter object's `mark:` store. A failed check spends nothing that a later check would use.
//
// A PASSKEY (docs/passkey-spec.md "Passport Home", piece 6 row P5-c; only with the PASSKEYS switch on, else such a
// header is malformed, exactly as before): the header's `jwt` is the passkey's ORDINARY proof for `aud` `hana-home`
// whose 32 nonce bytes are the Home nonce's. In order: the proof's bytes (its form, `aud`, the nonce: home/passkey.ts,
// no chain read); `("passkey", "hana-home")` on the exit list in force; the header's times; the Home key's signature;
// only then the proof itself as the contract checks it (the record on both RPC providers) and that the browser signed it
// on this request's Origin; then the per-key limit and single use, as for a token. The identity is
// `{provider: "passkey", sub}`, `sub` computed from the key the proof verified under. An app's `passkey:<scope_id>`
// proof, a registering proof and a proof for another Home key are never a Home identity.
//
// SECURITY: nothing here logs or returns the header, the token, a `sub` or a path hash; a refusal carries a fixed error
// and code only.
import { decodeHomeIdentity, HOME_EMAIL_AUDIENCE, HOME_IDENTITY_HEADER, HOME_IDENTITY_MAX_LIFETIME_MS, homeMessage, homeNonce, homeRequestPath } from '@hana-id/core/home';
import { PASSKEY_HOME_AUD, PASSKEY_PROVIDER, isPasskeyProofText } from '@hana-id/core/passkey';
import { GOOGLE_PROVIDER } from '@hana-id/jwks';
import { hex, sha256 } from '../bytes.ts';
import { EMAIL_PROVIDER } from '../email-token.ts';
import type { Env } from '../env.ts';
import { type Ctx, ipKey, limiter, reject } from '../handlers.ts';
import { corsHeaders, readBody } from '../http.ts';
import { type LoginToken, type LoginTokenResult, verifyLoginToken } from '../login-token.ts';
import { hanaPage } from '../origins.ts';
import { passkeyIpBlocked } from '../passkey/limits.ts';
import { passkeysOn } from '../passkey/verify.ts';
import type { Limit } from '../rate-limiter.ts';
import { MAX_BODY, isToken } from '../validate.ts';
import { type ConfigView, getConfig, isExitClient, isSharedClient } from '../views.ts';
import { homeProofProblem, verifyHomeGatePasskey } from './passkey.ts';

const HOME_ALLOW_HEADERS = `content-type, ${HOME_IDENTITY_HEADER}`;
const HOME_METHODS = 'GET, POST, OPTIONS';
const MINUTE = 60_000;
const HOUR = 3_600_000;
const NO_BODY = new Uint8Array(0);

/** Whether the request comes from the Hana auth origin, the only origin Home runs on (spec item 15; the API's origin rule, origins.ts). */
export const isHomeOrigin = (request: Request, env: Env): boolean => hanaPage(env, request.headers.get('origin')) === 'auth';

/** CORS for a Home response; only ever echoes `AUTH_ORIGIN`, which `isHomeOrigin` has just matched. */
export const homeCors = (origin: string): Record<string, string> => corsHeaders(origin, HOME_ALLOW_HEADERS, HOME_METHODS);

/** `OPTIONS` on a Home endpoint: `AUTH_ORIGIN` only (the browser doesn't send `x-hana-home` on a preflight). */
export function homePreflight(request: Request, env: Env): Response {
  const origin = request.headers.get('origin');
  if (origin && isHomeOrigin(request, env)) return new Response(null, { status: 204, headers: homeCors(origin) });
  return new Response(null, { status: 403, headers: { vary: 'Origin' } });
}

export type HomeRoute = 'shared' | 'email' | 'exit';

/**
 * Which route a token's audience makes it a Home identity through, or null: an exit Google client in force (D468,
 * only where a scope's normal route is gone, D490) or a shared Google client in force (retired and still-pending ones
 * refused), or the email issuer's Home audience while `("email", HOME_EMAIL_AUDIENCE)` is on the exit list in force (the
 * council's emergency removal stops email Home as it stops Google's exit, D483). Never a scope client: the contract keeps
 * exit, shared and scope clients disjoint (`exit.rs` `set_exit_clients`, registry.rs `assert_client_available`, lib.rs
 * `set_shared_clients`), and a retired shared or exit client can never be claimed by a scope. A partner login never reaches
 * this: `checkClientScope` stays closed to exit clients. No config, an old contract (no list), or an empty list reads as no
 * exit client, so those clients and the email audience are refused (fail closed): "never listed" and "removed in an
 * emergency" look the same here, and refusing is right for both.
 */
export function homeAudienceRoute(config: ConfigView | null, provider: string, aud: string, now: number): HomeRoute | null {
  if (provider === EMAIL_PROVIDER) return aud === HOME_EMAIL_AUDIENCE && config && isExitClient(config, provider, aud, now) ? 'email' : null;
  if (provider === GOOGLE_PROVIDER && config) {
    if (isExitClient(config, provider, aud, now)) return 'exit';
    if (isSharedClient(config, provider, aud, now)) return 'shared';
  }
  return null;
}

/**
 * Whether a passkey proof can be a Home identity: only while `("passkey", "hana-home")` is on the contract's exit list
 * in force (the contract lets no other passkey audience on it, `exit.rs`). No config, an old contract or an empty list
 * reads as no (fail closed), as for the email audience. The proof's own `aud` is held to `hana-home` before this
 * (home/passkey.ts), so an app's `passkey:<scope_id>` proof is never a Home identity.
 */
export function homePasskeyRoute(config: ConfigView | null, now: number): HomeRoute | null {
  return config && isExitClient(config, PASSKEY_PROVIDER, PASSKEY_HOME_AUD, now) ? 'exit' : null;
}

/** Who a verified Home request is for. `{provider, sub}` is the user's global identity (`sub` is the same across clients). */
export interface HomeIdentity {
  provider: string;
  sub: string;
  /** Which route admitted the token (`homeAudienceRoute`). */
  route: HomeRoute;
  expiresAtMs: number;
  /** hex(sha256(hk_pub)): names this Home key's limiter object. Internal, never logged or returned. */
  keyHash: string;
}

export type HomeGate = { ok: true; identity: HomeIdentity; body: Uint8Array } | { ok: false; response: Response };

export type HomeGateOptions = HomeIpLimit & {
  /** Requests a minute per Home key, counted once the signature checks out. */
  keyPerMinute: number;
  /** Names the two windows, so endpoints with limits of their own don't share them (e.g. `apps`). */
  window: string;
  /**
   * The route relays a transaction (Home's derive, Home's removal cancel): an address blocked for refused passkey
   * proofs (passkey/limits.ts) is refused before a passkey identity is read from the chain (D972 rule 16), as the
   * route's own body proof is. Not for routes that only read D1: the block is a brake on the relayer's gas.
   */
  passkeyBrake?: boolean;
};

/** Requests per IP (the spec's table), counted before anything is parsed: a minute's, or for `/v1/home/login` an hour's. */
type HomeIpLimit = { ipPerMinute: number; ipPerHour?: undefined } | { ipPerHour: number; ipPerMinute?: undefined };

/**
 * The gate of every Home endpoint that needs an identity (see the top of this file). A POST's body is read here (at most
 * MAX_BODY) because the signature covers it; the raw bytes come back with the identity for the handler to parse.
 */
export async function homeGate(request: Request, env: Env, ctx: Ctx, opts: HomeGateOptions, now: number = Date.now()): Promise<HomeGate> {
  const fail = (status: number, code: string, error: string, extra: Record<string, string> = {}): HomeGate => ({ ok: false, response: reject(ctx, status, code, error, extra) });

  // 1. Origin: AUTH_ORIGIN only. The answer is readable only by it (no CORS headers until this passes).
  if (!isHomeOrigin(request, env)) return fail(403, 'origin_not_allowed', 'Origin not allowed');
  const origin = request.headers.get('origin') as string;
  ctx.cors = homeCors(origin);

  // 2. Per-IP limit, before any work on the request (as appGate).
  try {
    const hit = await limiter(env, ipKey(request)).hit([opts.ipPerHour !== undefined ? { name: `home:${opts.window}:ip`, windowMs: HOUR, max: opts.ipPerHour } : { name: `home:${opts.window}:ip`, windowMs: MINUTE, max: opts.ipPerMinute }], now);
    if (!hit.ok) return fail(429, 'rate_limited', `Rate limit exceeded (per IP per ${opts.ipPerHour !== undefined ? 'hour' : 'minute'})`, { 'retry-after': String(hit.retryAfterS) });
  } catch {
    return fail(503, 'rate_limiter_unavailable', 'Try again');
  }

  // 3. The header: its shape and sizes, without touching the token yet. A passkey proof's text is a credential here only
  // with the PASSKEYS switch on; with it off it is a malformed header, exactly as before passkeys.
  const headerValue = request.headers.get(HOME_IDENTITY_HEADER);
  if (headerValue === null) return fail(401, 'missing_home_identity', 'x-hana-home header is required');
  const header = decodeHomeIdentity(headerValue);
  const passkey = header !== null && passkeysOn(env) && isPasskeyProofText(header.jwt);
  if (!header || (!passkey && !isToken(header.jwt))) return fail(401, 'invalid_home_identity', 'Malformed x-hana-home header');
  // A credential problem is a 401 for the page ("sign in again"); only an outage stays 5xx. Never `data`.
  const credentialFail = (r: Extract<LoginTokenResult, { ok: false }>): HomeGate => fail(r.status >= 500 ? r.status : 401, r.code, r.error, r.retryAfterS !== undefined ? { 'retry-after': String(r.retryAfterS) } : {});

  // 6 (first, for a passkey). The nonce = homeNonce(key, expiresAtMs, salt): the token or proof commits to this Home key.
  const nonce = homeNonce({ signer: env.SIGNER_ACCOUNT, homePublicKey: header.key, expiresAtMs: header.expiresAtMs, salt: header.salt });

  // `token`: a token's verified claims (null for a passkey, whose identity is known only at 8'). `who`: the identity.
  let token: LoginToken | null = null;
  let who: { provider: string; sub: string } | null = null;
  if (!passkey) {
    // 4. The token: signature, iss, exp (60 s skew), the claim allow-list.
    const verified = await verifyLoginToken(env, header.jwt, now, { anyLoginMethod: true });
    if (!verified.ok) return credentialFail(verified);
    token = verified.token;
    who = verified.token;
  } else {
    // 4'. A passkey proof's bytes alone (home/passkey.ts): the ordinary form, `aud` `hana-home`, this Home key's nonce.
    // No chain read and no signature check yet: a proof meant for an app, a sign-up or another Home key costs none.
    const problem = homeProofProblem(header.jwt, nonce);
    if (problem) return credentialFail(problem);
    if (opts.passkeyBrake) {
      try {
        if (await passkeyIpBlocked(env, request, now)) return fail(429, 'rate_limited', 'Too many passkey sign-ins were refused, try again later');
      } catch {
        return fail(503, 'rate_limiter_unavailable', 'Try again');
      }
    }
  }

  // 5. aud: a shared or exit Google client in force, or the issuer's Home audience while the exit list has it, or for a
  // passkey `("passkey", "hana-home")` while the exit list has it (the cached `get_config`, so a client removed in an
  // emergency can pass for up to 60 s more on an isolate, as for Google).
  let config: ConfigView;
  try {
    config = await getConfig(env);
  } catch {
    return fail(502, 'near_unavailable', 'Could not read the Home clients');
  }
  const route = token ? homeAudienceRoute(config, token.provider, token.aud, now) : homePasskeyRoute(config, now);
  if (!route) return fail(401, 'not_a_home_client', 'The token is not for a client Passport Home accepts');

  // 6. The token's nonce (a passkey proof's was compared in 4').
  if (token && token.nonce !== nonce) return fail(401, 'nonce_mismatch', 'The token’s nonce is not this Home key’s');

  // 7. now < expiresAtMs ≤ now + 20 min.
  if (header.expiresAtMs <= now) return fail(401, 'home_identity_expired', 'The Home sign-in has ended, sign in again');
  if (header.expiresAtMs > now + HOME_IDENTITY_MAX_LIFETIME_MS) return fail(401, 'invalid_home_identity', 'The Home sign-in lasts too long');

  // 8. The Home key's signature over this request.
  let body: Uint8Array = NO_BODY;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    const read = await readBody(request, MAX_BODY);
    if (!read.ok) return fail(read.status, 'bad_request', read.error);
    body = read.bytes;
  }
  const url = new URL(request.url);
  const message = homeMessage({ signer: env.SIGNER_ACCOUNT, counter: header.counter, method: request.method, path: homeRequestPath(url), body });
  if (!(await verifyHomeSignature(header.key, header.sig, message))) return fail(401, 'invalid_signature', 'Invalid Home key signature');

  // 8'. A passkey proof, now that the Home key signed this request: the whole check the contract makes (the passkey
  // domain and address pairs, the record on both RPC providers, the signature) and the address the browser signed is
  // this request's Origin (home/passkey.ts). Nothing is relayed here, so no relay margin. A proof that passed is
  // remembered for at most a minute (home/passkey.ts "The gate's cache"). Whether the passkey's removal is in force is a
  // question per scope: root.ts asks it before any route acts on a scope.
  if (passkey) {
    const proved = await verifyHomeGatePasskey(env, header.jwt, now, { nonce, origin });
    if (!proved.ok) return credentialFail(proved);
    who = proved.who;
  }
  if (!who) return fail(401, 'invalid_home_identity', 'Malformed x-hana-home header');

  // 9. The per-Home-key limit: only signed requests count, and a refused one doesn't spend its counter.
  const keyHash = hex(await sha256(header.key));
  const keyLimiter = limiter(env, `home-key:${keyHash}`);
  const keyWindow: Limit[] = [{ name: `home:${opts.window}:key`, windowMs: MINUTE, max: opts.keyPerMinute }];
  try {
    const hit = await keyLimiter.hit(keyWindow, now);
    if (!hit.ok) return fail(429, 'rate_limited', 'Rate limit exceeded (per Home key per minute)', { 'retry-after': String(hit.retryAfterS) });
  } catch {
    return fail(503, 'rate_limiter_unavailable', 'Try again');
  }

  // 10. Single use: (sha256(hk_pub), counter) until expiresAtMs (a counter is any unused u64, so concurrent calls work).
  try {
    const fresh = await keyLimiter.reserveFresh(`counter:${header.counter}`, header.expiresAtMs, header.expiresAtMs, now);
    if (fresh === 'stale') return fail(401, 'home_identity_expired', 'The Home sign-in has ended, sign in again');
    if (fresh === 'used') return fail(409, 'counter_reused', 'This Home request was already sent');
  } catch {
    return fail(503, 'rate_limiter_unavailable', 'Try again');
  }

  return { ok: true, identity: { provider: who.provider, sub: who.sub, route, expiresAtMs: header.expiresAtMs, keyHash }, body };
}

/** Ed25519 (WebCrypto, native: well inside sandbox-dev's 10 ms CPU, D417) over the Home message. False on any malformed key or signature. */
async function verifyHomeSignature(publicKey: Uint8Array, signature: Uint8Array, message: Uint8Array): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey('raw', publicKey as BufferSource, { name: 'Ed25519' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'Ed25519' }, key, signature as BufferSource, message as BufferSource);
  } catch {
    return false;
  }
}
