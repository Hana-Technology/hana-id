// POST /v1/login (docs/batch-b-spec.md, "API changes"): one transaction per login. Relays hana-signer's
// create_session_and_derive, a literal composition of create_session and derive_key with counter 1, so a login costs
// one transaction instead of two. Called by the vault (and the export window on authOrigin) with the token it got
// through the relay; the vault computes the path itself and never uses what this returns beyond `result`.
import { appKeyPairs, appKeyProblem } from './bls.ts';
import { isJsonForm } from './email-token.ts';
import { countEmailUsage } from './email-usage.ts';
import { countLinkUsage } from './link-usage.ts';
import { isPasskeyProofText, passkeyCkdPayload, type VerifiedPasskeyProof } from '@hana-id/core/passkey';
import type { Env } from './env.ts';
import { hex, sha256 } from './bytes.ts';
import { type Ctx, appGate, appQuota, chainGate, chainGateResponse, checkClientScope, done, firstLogin, firstSession, lap, lapRelay, limiter, loginTokenRefusal, newCtx, reject, settle, timed, timedCall, unhitAppQuota } from './handlers.ts';
import { readJson } from './http.ts';
import { type LinkRefusal, autoLinkRoot, checkKey, precheckAutoLink, precheckSignupBackup } from './link-precheck.ts';
import { sessionSupportId } from './directory/store.ts';
import { GOOGLE_PROVIDER } from './issuer-keys.ts';
import { inBackground, syncAfterLogin } from './directory/sync.ts';
import { recordKeyExport } from './mainnet-demo.ts';
import { getAccount, getIdentity } from './link-views.ts';
import { type LoginToken, type LoginTokenResult, verifyLoginToken, warmGoogleKeys } from './login-token.ts';
import { appLoginMethods } from './login-methods.ts';
import { NewWalletAttempt, newWalletRefusal, opensWallet, readSwitch, signInToMark } from './one-wallet.ts';
import { log } from './log.ts';
import { signerPanic } from './panics.ts';
import { type FirstTimeHit, type RelaySlot, hitPasskeyFirstTime, passkeyIpBlocked, passkeySeen, passkeySeenKey, passkeyStopped, recordPasskeySuccess, reservePasskeyRelay } from './passkey/limits.ts';
import { lateTicket, settledPasskeyRelayRecorded } from './passkey/relay.ts';
import { passkeyRequestKey, passkeysOn, verifyPasskeyLogin } from './passkey/verify.ts';
import { recalledPanic, rememberPanic, requestKey } from './panic-cache.ts';
import { sessionStanding } from './session-standing.ts';
import { isTestApp } from './origins.ts';
import { PUBLISHABLE_KEY_RE } from './apps.ts';
import type { RelayResult } from './relayer-key.ts';
import { ALREADY_RELAYED } from './relayer-config.ts';
import { type PoolRelayResult, relay, warmRelay } from './relayer-pool.ts';
import { ckdPayload, linkedCkdPayload, sessionNonce, sessionNoncePreimage, verifySessionSignature } from './session-crypto.ts';
import { claimCounter } from './session-use.ts';
import { beginUsage, finishUsageOnThrow, notePath } from './usage/event.ts';
import { type Checked, type CreateSessionRequest, MAX_BODY, isError, isToken, maxSessionMs, toCreateSession, toDeriveKey } from './validate.ts';
import { jwtShape } from './jwt-shape.ts';
import { forgetSession, getConfig, sessionKeyInUse, warmLoginViews, warmScopeView } from './views.ts';
import { solanaWalletsOn } from './solana/switch.ts';
import { suiWalletsOn } from './sui/switch.ts';

export const LOGIN_ENDPOINT = '/v1/login';
/**
 * Key exports (the export window's /v1/login, from authOrigin) per user path per app (docs/batch-b-spec.md Q18): each
 * one is a relayer-paid transaction, so a page that keeps starting exports can't drain the allowance. Counted per
 * `(app, sha256(path))` once the token is verified, before anything is relayed.
 */
export const EXPORTS_PER_PATH_HOUR = 3;
const HOUR = 3_600_000;

/** The rate-limiter subject of a user's exports in one app: the path is hashed (it carries the Google `sub`). */
export async function exportLimiterKey(appId: string, path: string): Promise<string> {
  return `export:${appId}:${hex(await sha256(new TextEncoder().encode(path)))}`;
}
/** The contract's panic when the session key already holds a session (a front-run create_session or a replay). */
export const SESSION_KEY_IN_USE_PANIC = 'Session key already in use';

/** The chains the export window may name (`exportChain`), the `key_exported` event's `chain`. */
export const EXPORT_CHAINS = ['stellar', 'evm', 'near', 'solana', 'sui'] as const;
export type ExportChain = (typeof EXPORT_CHAINS)[number];

const CREATE_FIELDS: ReadonlySet<string> = new Set(['jwt', 'sessionPublicKey', 'expiresAtMs', 'salt', 'keyIndex', 'maxUses']);

export interface LoginCall {
  request: CreateSessionRequest & { signature: number[]; pk1: string; pk2: string; linkJwt: string | null; linkImmediate: boolean; exportChain: ExportChain | null; noGoogleHere: boolean; ahead: boolean };
  method: 'create_session_and_derive';
  args: Record<string, unknown>;
}

/**
 * Checks 2–3: a /v1/sessions body plus `{signature, pk1, pk2}` and, for email login's automatic link, `linkJwt` (an
 * email token) and `linkImmediate` (a boolean, only with `linkJwt`), nothing else, each by the rules of /v1/sessions
 * and /v1/derive (keyIndex < 2^31 included). The scope is the app's (D1), never the client's; the counter is always 1.
 * Without a link the relayed arguments are exactly batch B's (no `link_jwt`, no `link_immediate`). `jwt` may be a
 * passkey proof's text (its outer shape only is checked here).
 *
 * `signupBackups` (the PASSKEYS switch, passed by the handler): a passkey login may carry the backup chosen at sign-up
 * (D1030) as `linkJwt`, a Google or an email token, and never `linkImmediate` (the contract refuses any
 * `link_immediate` with a passkey proof, and the session key signs no mode byte for one); it is relayed as `link_jwt`
 * alone. Without it (switch off, and Passport Home's route) a passkey login with `linkJwt` is refused as before.
 *
 * Two keys are for the check before a new wallet only (one-wallet.ts) and are never relayed: `noGoogleHere: true` (its
 * person answered "No" to "Used Google here before?"; only with an email token, as `jwt` or as `linkJwt`) and `ahead: true` (a Google sign-in the page
 * sent without waiting for `google-match`).
 */
export function toLogin(body: unknown, scopeId: string, now = Date.now(), maxSessionMs?: number, signupBackups = false): Checked<LoginCall> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return { error: 'Body must be a JSON object' };
  const { signature, pk1, pk2, linkJwt, linkImmediate, exportChain, noGoogleHere, ahead, ...rest } = body as Record<string, unknown>;
  // `jwt` may be a passkey proof's text here, and only here (D972): POST /v1/sessions takes tokens only.
  // `maxSessionMs`: the env's longest session (validate.ts `maxSessionMs(env)`); 24 hours when not given.
  const create = toCreateSession(rest, scopeId, now, { passkey: true, ...(maxSessionMs === undefined ? {} : { maxSessionMs }) });
  if (isError(create)) return create;
  const extra = Object.keys(rest).find((k) => !CREATE_FIELDS.has(k));
  if (extra !== undefined) return { error: `Unexpected field ${extra.slice(0, 64)}` };
  const derive = toDeriveKey({ sessionPublicKey: create.request.sessionPublicKey, counter: 1, signature, pk1, pk2 });
  if (isError(derive)) return derive;
  // The sign-up backup (D1030): the one link a passkey login may carry, only with PASSKEYS on. Its token is checked
  // as a token here (a passkey proof is never one: `isToken` takes no `passkey:` text); which kind, and its nonce,
  // once verified (login below).
  const signupBackup = signupBackups && isPasskeyProofText(create.request.jwt) && linkJwt !== undefined;
  if (signupBackup) {
    if (!isToken(linkJwt)) return { error: 'linkJwt must be a Google or email token' };
    if (linkImmediate !== undefined) return { error: 'A sign-up backup takes no linkImmediate' };
  } else {
    if (linkJwt !== undefined && !(isToken(linkJwt) && isJsonForm(linkJwt))) return { error: 'linkJwt must be an email token' };
    if (linkImmediate !== undefined && typeof linkImmediate !== 'boolean') return { error: 'linkImmediate must be a boolean' };
    if (linkImmediate !== undefined && linkJwt === undefined) return { error: 'linkImmediate needs a linkJwt' };
    // With PASSKEYS off (and on Passport Home's route) a passkey login carries no link: refused, never dropped.
    if (isPasskeyProofText(create.request.jwt) && linkJwt !== undefined) return { error: 'A passkey sign-in does not carry linkJwt' };
  }
  // The export window's label for the key_exported event (D430): never relayed, never in the nonce or the CKD payload.
  // 'near' since D755, 'solana' since D1099, 'sui' since Sui phase 1 (an export page sends each only to an API whose
  // GET /v1/app lists it in `walletChains`).
  if (exportChain !== undefined && !(EXPORT_CHAINS as readonly unknown[]).includes(exportChain)) return { error: "exportChain must be 'stellar', 'evm', 'near', 'solana' or 'sui'" };
  if (noGoogleHere !== undefined && !(noGoogleHere === true && (isJsonForm(create.request.jwt) || (typeof linkJwt === 'string' && isJsonForm(linkJwt))))) return { error: 'noGoogleHere is true, with an email token only' };
  if (ahead !== undefined && !(ahead === true && !isJsonForm(create.request.jwt) && !isPasskeyProofText(create.request.jwt))) return { error: 'ahead is true, with a Google sign-in only' };
  const link = linkJwt === undefined ? null : { link_jwt: linkJwt as string, link_immediate: linkImmediate === true };
  // A sign-up backup is relayed as `link_jwt` alone: the contract refuses a passkey proof with any `link_immediate`,
  // false included (`A sign-up backup takes no link_immediate`).
  const linkArgs = link === null ? {} : signupBackup ? { link_jwt: link.link_jwt } : link;
  return {
    request: {
      ...create.request,
      signature: derive.signature,
      pk1: derive.pk1,
      pk2: derive.pk2,
      linkJwt: link?.link_jwt ?? null,
      linkImmediate: link?.link_immediate ?? false,
      exportChain: exportChain === undefined ? null : (exportChain as ExportChain),
      noGoogleHere: noGoogleHere === true,
      ahead: ahead === true,
    },
    method: 'create_session_and_derive',
    args: { ...create.args, signature: derive.signature, pk1: derive.pk1, pk2: derive.pk2, ...linkArgs },
  };
}

type Failure = Extract<RelayResult, { ok: false }>;

/**
 * Which part of the combined call failed, from the failing receipt's executor: the signer (the session was not
 * created, everything reverted), the MPC (the session is committed with `used = 1`, only the CKD failed), or neither
 * (unknown: the caller must look at the transaction).
 */
export function loginFailure(env: Pick<Env, 'SIGNER_ACCOUNT' | 'MPC_ACCOUNT'>, result: Failure): { status: number; body: Record<string, unknown> } {
  const { error, code, nearTx } = result;
  if (code !== 'contract_rejected') return { status: result.status, body: { error, code, nearTx } };
  // The email-login panics (a pending or linked sign-in method, links not open yet, a refused link): panics.ts.
  const mapped = signerPanic(env, result);
  if (mapped) return { status: mapped.status, body: { ...mapped.body, nearTx } };
  if (result.executor === env.SIGNER_ACCOUNT) {
    const reason = error.includes(SESSION_KEY_IN_USE_PANIC) ? { reason: 'session_key_in_use' } : {};
    return { status: 422, body: { error, code: 'contract_rejected', ...reason, nearTx } };
  }
  if (env.MPC_ACCOUNT && result.executor === env.MPC_ACCOUNT) {
    return { status: 422, body: { error: 'The key derivation failed; the session was created and its use spent', code: 'ckd_failed', session: { used: 1 }, nearTx } };
  }
  return { status: 502, body: { error: 'The transaction failed in an unexpected receipt', code: 'near_error', nearTx } };
}

export async function handleLogin(request: Request, env: Env, requestId: string, exec?: ExecutionContext): Promise<Response> {
  const ctx = newCtx(env, requestId, LOGIN_ENDPOINT, request);
  try {
    return await login(request, env, ctx, exec);
  } catch (err) {
    finishUsageOnThrow(ctx);
    throw err;
  }
}

async function login(request: Request, env: Env, ctx: Ctx, exec?: ExecutionContext): Promise<Response> {
  const { requestId } = ctx;
  const now = Date.now();
  // D1006: Google's published keys are fetched beside the gate when this isolate holds none that are fresh, so the
  // token check below does not start that fetch only after the gate's reads (login-token.ts warmGoogleKeys). It takes
  // nothing from the request (only whether the key header is shaped like a publishable key, so a stray request to
  // this route starts nothing) and decides nothing; the gate and every check are what they were.
  // The promise stays in this request: it is handed to this request's token check below and kept nowhere else.
  const keysAhead = PUBLISHABLE_KEY_RE.test(request.headers.get('x-hana-key') ?? '') ? warmGoogleKeys(env, exec, now) : null;
  if (keysAhead) void timed(ctx, 'keysWarm', keysAhead);
  // 1. App, caller (the vault or the export window, for an allowed parent origin), the per-IP limit.
  const gate = await appGate(request, env, ctx, 'relay');
  if (!gate.ok) return gate.response;
  const { app } = gate;
  // Past the gate: every outcome from here on is one usage event (usage/event.ts).
  beginUsage(ctx, { orgId: app.org_id, appId: app.id, scopeId: app.scope_id, exec });
  // Test-scope apps: the success response carries the request's own timings (apps/smoke's login breakdown).
  ctx.exposeTimings = isTestApp(app);

  // 2–3. Size and shape.
  const parsed = await readJson(request, MAX_BODY);
  if (!parsed.ok) return reject(ctx, parsed.status, 'bad_request', parsed.error);
  const call = toLogin(parsed.body, app.scope_id, now, maxSessionMs(env), passkeysOn(env));
  if (isError(call)) return reject(ctx, 400, 'bad_request', call.error);
  const req = call.request;
  // D979: the views the checks below read that take nothing from the request (`get_config`; Google's keys active on
  // chain, `get_issuer`), started now so they run beside the token check (views.ts warmLoginViews). Every read that
  // takes request input (the client's scope, the session key, the identity's standing) still starts only once the
  // token and its nonce passed, and nothing is relayed or counted against the app's quota before every check (D100).
  // Only for a token that looks like a JWT naming a key (a cheap parse, nothing verified; it only chooses whether the
  // fixed views are warmed, and `get_issuer("google")` only for Google's `iss`). Never for a passkey proof: its app
  // stop and address block come before any chain read (D972 rule 16).
  if (!isPasskeyProofText(req.jwt)) {
    const shape = jwtShape(req.jwt);
    if (shape) warmLoginViews(env, exec, shape.google ? GOOGLE_PROVIDER : null);
    // D1040: for an app with no web client of its own (the only kind that signs in through a shared client, as
    // GET /v1/app has it) `get_scope` of the app's scope starts here too, so the scope check no longer reads it only
    // after `get_config` answered. It takes the app's scope (the gate's D1 row), nothing of the request; cached 10 s
    // as before, and judged in the scope check as before.
    if (shape?.google && app.google_web_client_id === null) warmScopeView(env, exec, app.scope_id);
  }

  // 4. A genuine, unexpired token, carrying only allow-listed claims, whose nonce commits to this session in this app's
  //    scope on this signer: a Google ID token, or an email token for an app with email on (login-token.ts). A link
  //    token is an email token too, for the same app.
  //    Or a passkey proof (passkey/verify.ts, behind the PASSKEYS switch): verified as the contract verifies it, for
  //    this app's passkey audience and this session's nonce; its `sub` is computed from the key it verified under.
  const session = { signer: env.SIGNER_ACCOUNT, scopeId: app.scope_id, ...req };
  let passkey: VerifiedPasskeyProof | null = null;
  let pairWasInForce = false;
  let token: LoginToken;
  if (isPasskeyProofText(req.jwt)) {
    // The app's own choice, its stop and this address's block come first, before anything is read from the chain
    // (with the switch off nothing is read at all: verifyPasskeyLogin refuses below). An app signs users in by passkey
    // only when its `login_methods` names `passkey` (P5-a): the scope's passkey client being in force (put there for
    // another app of a shared scope, or by staff) is not the app opting in, as an email token needs `email` there
    // (login-token.ts). Removing a passkey (retire.ts) is not gated on it, as email's removal is not.
    if (passkeysOn(env)) {
      try {
        if (!(await appLoginMethods(env.DB, app.id)).includes('passkey')) return reject(ctx, 403, 'login_method_disabled', 'Passkey sign-in is not turned on for this app');
      } catch {
        return reject(ctx, 503, 'config_unavailable', 'App config is unavailable, try again');
      }
      try {
        if (await passkeyStopped(env.DB, app.id, now)) return reject(ctx, 503, 'passkey_relays_stopped', 'Passkey sign-in is paused for this app, try again later or use another way to sign in');
      } catch {
        return reject(ctx, 503, 'config_unavailable', 'App config is unavailable, try again');
      }
      try {
        if (await passkeyIpBlocked(env, request, now)) return reject(ctx, 429, 'rate_limited', 'Too many passkey sign-ins were refused, try again later');
      } catch {
        return reject(ctx, 503, 'rate_limiter_unavailable', 'Try again');
      }
    }
    const proved = await timed(ctx, 'tokenCheck', verifyPasskeyLogin(env, req.jwt, now, { scopeId: app.scope_id, nonce: await sha256(sessionNoncePreimage(session)) }));
    if (!proved.ok) return loginTokenRefusal(ctx, proved);
    passkey = proved.proof;
    // Whether the pair was accepted from the list in force (not as an addition whose time had just come), as the
    // verifier says of the one read it judged the proof against. Never asked of the shared cache here: other
    // requests replace and drop that while this one waits (an address refusal is settled on this below).
    pairWasInForce = proved.pairInForce;
    token = proved.token;
  } else {
    const verified = await timed(ctx, 'tokenCheck', verifyLoginToken(env, req.jwt, now, { app, exec, keysAhead }));
    if (!verified.ok) return loginTokenRefusal(ctx, verified);
    token = verified.token;
  }
  if (token.nonce === null) return reject(ctx, 400, 'nonce_mismatch', 'The ID token has no nonce');
  const expected = await sessionNonce(session);
  if (token.nonce !== expected) return reject(ctx, 400, 'nonce_mismatch', 'The ID token nonce does not commit to this session');
  // Only the export window labels its login (D430).
  if (req.exportChain !== null && gate.caller.page !== 'auth') return reject(ctx, 400, 'bad_request', 'Only an export carries exportChain');
  // D1099: a Solana export label only where the env's Solana switch is on (GET /v1/app lists it then).
  if (req.exportChain === 'solana' && !solanaWalletsOn(env)) return reject(ctx, 400, 'bad_request', "exportChain 'solana' is off in this environment");
  // A Sui export label likewise only with the env's Sui switch on.
  if (req.exportChain === 'sui' && !suiWalletsOn(env)) return reject(ctx, 400, 'bad_request', "exportChain 'sui' is off in this environment");
  // The switch of the check before a new wallet (one-wallet.ts), read beside the rest and waited for only where a new
  // wallet or a link needs it. A passkey without a link never does: it has no address to compare.
  const switchRead = !passkey || req.linkJwt !== null ? settle(readSwitch(env, app.scope_id)) : null;
  let link: LoginToken | null = null;
  /** The refusal an app with email off would have given, while the check lets its email token through. */
  let emailOff: Extract<LoginTokenResult, { ok: false }> | null = null;
  if (req.linkJwt !== null) {
    // An export window never links (it opens an existing path), and an automatic link comes only from the email
    // issuer. A passkey sign-up's backup (D1030) may be a Google token too: any issuer the scope lists, as the
    // contract's `signup_link` takes (an email token only for an app with email on, as for every email token).
    if (gate.caller.page === 'auth') return reject(ctx, 400, 'bad_request', 'An export does not carry a link');
    let linked = await timed(ctx, 'tokenCheck', verifyLoginToken(env, req.linkJwt, now, { app, exec }));
    // An app with email off still takes the email token that joins a Google sign-in to the wallet that address already
    // has ("Link and continue"): the check has just stopped this person, and the link is the way on. Only while the
    // check decides, and only beside a Google session token: the email token alone, or beside a passkey, opens nothing
    // here. The scope's own email client, the link's rules and the contract still judge it below.
    if (!linked.ok && linked.code === 'login_method_disabled' && token.provider === GOOGLE_PROVIDER) {
      const read = await switchRead;
      if (read?.ok && read.value.state === 'on') {
        emailOff = linked;
        linked = await timed(ctx, 'tokenCheck', verifyLoginToken(env, req.linkJwt, now, { app, anyLoginMethod: true, exec }));
      }
    }
    if (!linked.ok) return loginTokenRefusal(ctx, linked);
    if (!passkey && !linked.token.email) return reject(ctx, 400, 'bad_request', 'linkJwt must be an email token');
    link = linked.token;
  }
  // The same request already panicked for a link state in this isolate (panic-cache.ts): answered from here.
  const panicKey = passkey ? await passkeyRequestKey(call.method, app.scope_id, passkey, req.linkJwt) : await requestKey(call.method, call.args);
  const recalled = recalledPanic(panicKey);
  if (recalled) return done(ctx, recalled.status, { error: recalled.error, code: recalled.code });
  // Whether this passkey has signed in to the app before (passkey/limits.ts): if not, its relay counts against the
  // first-time limit, below.
  let firstTime = false;
  let seenKey: string | null = null;
  if (passkey) {
    seenKey = await passkeySeenKey(app.id, passkey.keyId);
    try {
      firstTime = passkey.form === 'registering' || !(await passkeySeen(env.DB, app.id, seenKey));
    } catch {
      return reject(ctx, 503, 'config_unavailable', 'App config is unavailable, try again');
    }
  }
  // Where the session identity stands (session-standing.ts): a pending member is refused, and a member's login derives
  // its account root's path, the uid's and the export limit's input (kept in memory, never sent or logged). Started
  // now, awaited beside the other chain reads (or here for an export, which needs the path first).
  const standingRead = timed(ctx, 'standing', sessionStanding(env, app.scope_id, token.provider, token.sub, req.keyIndex));

  // An export (the auth origin's window): at most EXPORTS_PER_PATH_HOUR per derived path per app (a member's root's).
  if (gate.caller.page === 'auth') {
    const standing = await standingRead;
    if (standing.pending) return reject(ctx, 409, 'link_pending', 'This sign-in method’s link is pending');
    try {
      const key = await exportLimiterKey(app.id, standing.path);
      const hit = await limiter(env, key).hit([{ name: 'export:hour', windowMs: HOUR, max: EXPORTS_PER_PATH_HOUR }]);
      if (!hit.ok) return reject(ctx, 429, 'rate_limited', 'Too many key exports for this account, try again later', { 'retry-after': String(hit.retryAfterS) });
    } catch {
      return reject(ctx, 503, 'rate_limiter_unavailable', 'Try again');
    }
  }

  // Read beside the chain, only for a page that didn't wait for `google-match`. Unknown counts as "email is on": the
  // page then waits, as it always did.
  const emailOn = req.ahead ? appLoginMethods(env.DB, app.id).then((m) => m.includes('email'), () => true) : Promise.resolve(false);
  // A login uses counter 1: a copy of this request in this isolate waits for this one rather than being relayed
  // beside it (at most one can succeed), and is then refused by session_key_in_use.
  const release = await timed(ctx, 'counter', claimCounter(req.sessionPublicKey, 1));
  let attempt: NewWalletAttempt | null = null;
  try {
    // D1006: the token and its nonce passed: the relayer key object this session's relay will go to is told now, so
    // its cold start and block read run beside the chain reads below instead of after them (relayer-pool.ts
    // warmRelay; RelayerKey `warm`: nothing signed, sent, counted or stored). Never before the token check, so only
    // a genuine token for this very session reaches the object. Not for a passkey proof (its relay has its own slots
    // and deadline, D972). A request refused below leaves the object as it was, only awake.
    if (!passkey && exec) exec.waitUntil(timed(ctx, 'relayWarm', warmRelay(env, 'session', { sessionPublicKey: req.sessionPublicKey, expiresAtMs: req.expiresAtMs, counter: 1 })));
    // 5. Scope, session key, and governance (not paused; the token's kid active on chain, not still in its
    //    issuer-key delay), side by side (all read the chain).
    // A passkey proof names no key; a sign-up's Google backup does, and the contract checks it is active as for any
    // Google token (D1030), so the gate checks the backup's kid then. Every other login gates on its own token's.
    const gateKid = token.kid !== null ? { provider: token.provider, kid: token.kid } : passkey && link?.kid ? { provider: link.provider, kid: link.kid } : null;
    // D1040: the session token's scope check and the chain gate time their own views (`audClient`, `audConfig`,
    // `audScope`, `audIssuer`: parts of `scope` and `chainGate`, not added up; the whole's clock starts first, timedCall).
    // The link token's check is not timed.
    const part = <T>(name: string, p: Promise<T>): Promise<T> => timed(ctx, name, p);
    // What 6b judges about a link, read beside them: it takes only what both tokens' checks have settled. Its answer
    // (never a rejection) counts only at 6b, after every refusal above it, as when it was read there.
    const linkRead = link ? timed(ctx, 'link', passkey ? precheckSignupLink(env, app.scope_id, session, token, link) : precheckLoginLink(env, app.scope_id, session, token, link, req.linkImmediate)) : null;
    const [scope, inUse, gov, linkScope, standing] = await Promise.all([
      settle(timedCall(ctx, 'scope', () => checkClientScope(env, token.provider, token.aud, app.scope_id, now, exec, part))),
      settle(timed(ctx, 'sessionKey', sessionKeyInUse(env, req.sessionPublicKey, now))),
      timedCall(ctx, 'chainGate', () => chainGate(env, gateKid, requestId, part)),
      link ? settle(checkClientScope(env, link.provider, link.aud, app.scope_id, now, exec)) : Promise.resolve(null),
      standingRead,
    ]);
    notePath(ctx, standing.path);
    if (!scope.ok) return reject(ctx, 502, 'near_unavailable', 'Could not read the app registry');
    if (scope.value) return reject(ctx, scope.value.status, scope.value.code, scope.value.error);
    if (linkScope && !linkScope.ok) return reject(ctx, 502, 'near_unavailable', 'Could not read the app registry');
    if (linkScope?.value) return reject(ctx, linkScope.value.status, linkScope.value.code, `The link token: ${linkScope.value.error}`);
    if (!inUse.ok) return reject(ctx, 502, 'near_unavailable', 'Could not read the app registry');
    if (inUse.value) return reject(ctx, 409, 'session_exists', 'This session key is already in use');
    if (gov) return chainGateResponse(ctx, gov);
    if (standing.pending) return reject(ctx, 409, 'link_pending', 'This sign-in method’s link is pending');

    // 6. The session key signed the CKD request with counter 1: with a link, the linked CKD payload, which binds the
    //    link token and its mode (D133), so only the key holder decides whether a link is attached and which.
    //    For a passkey session the payload also covers the proof's exact text (the passkey CKD payload), so a session
    //    key opens a session only with the one proof its vault chose (docs/passkey-spec.md "The session key signs the
    //    proof too").
    //    A passkey sign-up's backup is bound the same way: the passkey CKD payload with `0x01 ‖ sha256(link_jwt)`
    //    (D1030), so nobody who sees the sign-up can add, swap or strip it.
    const payload = passkey ? passkeyCkdPayload(req.jwt, req.pk1, req.pk2, req.linkJwt ?? undefined) : req.linkJwt === null ? ckdPayload(req.pk1, req.pk2) : await linkedCkdPayload(req.pk1, req.pk2, req.linkJwt, req.linkImmediate);
    if (!(await verifySessionSignature(req.sessionPublicKey, 1, req.signature, payload))) {
      return reject(ctx, 401, 'invalid_signature', 'Invalid session signature');
    }
    // 6b. The link the token commits to is the one the contract would make now (link-precheck.ts, D133). It also
    //     says whose account root's path the session opens once linked (the Support ID's input below).
    let linkedRoot: { provider: string; sub: string } | null = null;
    if (linkRead) {
      const judged = await linkRead;
      if ('refusal' in judged) {
        const refusal = judged.refusal;
        return done(ctx, refusal.status, { error: refusal.error, code: refusal.code, ...(refusal.reason ? { reason: refusal.reason } : {}) });
      }
      linkedRoot = judged.root;
      // The way in for an app with email off is for one case: a Google sign-in without a wallet joins the wallet its
      // address already has. Any other link would add an email sign-in to a Google wallet, which such an app doesn't offer.
      if (emailOff && linkedRoot.provider === token.provider && linkedRoot.sub === token.sub) {
        return loginTokenRefusal(ctx, emailOff);
      }
    }
    // 7–8. The app key: well-formed always; its pairing only behind BLS_PRECHECK (CPU-heavy, Workers Paid only).
    const keyProblem = appKeyProblem(req.pk1, req.pk2);
    if (keyProblem) return reject(ctx, 400, 'invalid_app_key', keyProblem);
    if (env.BLS_PRECHECK === '1' && !(await appKeyPairs(req.pk1, req.pk2))) return reject(ctx, 400, 'invalid_app_key', 'pk1 and pk2 are not the same key');
    // `checks` is everything since the gate. Inside it (D979, 2026-12-09; handlers.ts `timed`, each read's own round
    // trip, overlapping, not added up): `tokenCheck` (the token check: a JWKS fetch when the keys aren't cached; a link
    // token's is added to it; never named `token`, a field name the log drops, D473), `standing` (`get_identity`),
    // `counter` (a copy of this request in flight in this isolate), `scope`, `sessionKey`, `chainGate` (the chain reads
    // of step 5) and `link` (the link precheck's reads, beside them). The nonce and the signatures are CPU only: 0 on the Workers
    // clock. `quota` (the app's limiter object) is inside `relay`, which runs from here to the relay's answer.
    lap(ctx, 'checks');
    // 8b. A first-time passkey proof counts against its own limits, per IP address and per app, now that a relay is
    //     about to be attempted (not when it succeeds: a proof the contract then refuses has still used the limit).
    let counted: Extract<FirstTimeHit, { ok: true }> | null = null;
    if (passkey && firstTime) {
      let hit: FirstTimeHit;
      try {
        hit = await hitPasskeyFirstTime(env, request, app, now, requestId);
      } catch {
        return reject(ctx, 503, 'rate_limiter_unavailable', 'Try again');
      }
      if (!hit.ok) {
        const error = hit.limit === 'ip' ? 'Too many new passkeys from this network, try again later' : 'Too many new passkeys for this app right now, try again later';
        return done(ctx, 429, { error, code: 'rate_limited', reason: 'passkey_first_time' }, { 'retry-after': String(hit.retryAfterS) });
      }
      counted = hit;
    }
    // 8c. Every passkey relay takes an open-relay slot for this address and this app before it is sent, given back
    //     unless the relay ends in a verifier mismatch: requests sent side by side cannot outrun the mismatch counts.
    let slot: Extract<RelaySlot, { ok: true }> | null = null;
    if (passkey) {
      let taken: RelaySlot;
      try {
        taken = await reservePasskeyRelay(env, request, app, requestId);
      } catch {
        if (counted) await counted.undo();
        return reject(ctx, 503, 'rate_limiter_unavailable', 'Try again');
      }
      if (!taken.ok) {
        if (counted) await counted.undo();
        const error = taken.limit === 'ip' ? 'Too many passkey sign-ins from this network at once, try again shortly' : 'Too many passkey sign-ins for this app at once, try again shortly';
        return done(ctx, 429, { error, code: 'rate_limited', reason: 'passkey_busy' }, { 'retry-after': '5' });
      }
      slot = taken;
    }
    // 9. The app's quota (plan per_minute / per_day), counted only now that the request passed every check (D100); and
    //    beside it, for a sign-in the chain doesn't confirm a wallet for and for every login that links, the check that
    //    this isn't somebody's second wallet (one-wallet.ts). Its mark is the last thing written before the relay. Both
    //    are waited for, whichever says no first, and nothing is sent unless both said yes. If only the check said no,
    //    the quota's place is given back.
    if (switchRead && (link || !opensWallet(standing))) {
      const signIns = [signInToMark(token), link ? signInToMark(link) : null].filter((x) => x !== null);
      const newWallet = !opensWallet(standing);
      attempt = new NewWalletAttempt(env, exec, { requestId, endpoint: ctx.endpoint, appId: app.id, scopeId: app.scope_id }, switchRead, {
        signIns,
        joins: linkedRoot,
        // A passkey's own standing says nothing about the backup, which the link check has read.
        unread: !passkey && !(standing.confirmed && (standing.member !== undefined || standing.opened !== undefined)),
        noGoogleHere: req.noGoogleHere,
        matchFirst: newWallet ? emailOn : Promise.resolve(false),
        linkWaits: link !== null && !passkey && !req.linkImmediate,
      });
    }
    const quotaAt = Date.now();
    const quotaRead = settle(timed(ctx, 'quota', appQuota(env, ctx, app, quotaAt)));
    const verdict = attempt ? await timed(ctx, 'walletCheck', attempt.verdict) : null;
    const quota = await quotaRead;
    if (verdict) ctx.walletCheck = verdict.open ? verdict.how : verdict.reason;
    if (!quota.ok) {
      // Nothing relayed: the slot goes back whatever was thrown.
      if (slot) await slot.settle(false);
      throw quota.error;
    }
    if (quota.value || (verdict && !verdict.open)) {
      // Not relayed after all: the first-time count and the slot are taken back.
      if (counted) await counted.undo();
      if (slot) await slot.settle(false);
      if (quota.value) return quota.value;
      // Waited for, like the attempt's own clean-up after it: a copy of this request, held back until this one has ended
      // (`claimCounter`), then finds the place free, so one token never holds more than one place in a server. The
      // attempt keeps the request alive until then, also when its caller has gone.
      await unhitAppQuota(env, ctx, app, quotaAt);
      const no = newWalletRefusal(verdict as Extract<typeof verdict, { open: false }>);
      return done(ctx, no.status, no.body, no.headers);
    }

    // A passkey relay carries its slot's deadline (the slot's lease outlasts it); every other login's relay is as before.
    // It also carries the late-outcome ticket (D1097): a refusal this request never hears is recorded by the cron.
    const judge = passkey ? { proof: { rpId: passkey.rpId, origin: passkey.origin }, pairWasInForce } : null;
    const relayed = relay(env, 'session', { method: call.method, args: call.args }, requestId, { sessionPublicKey: req.sessionPublicKey, expiresAtMs: req.expiresAtMs, counter: 1 }, slot && judge ? { notAfterMs: slot.notAfterMs, late: lateTicket(slot, app, judge, { requestId, endpoint: '/v1/login' }) } : {});
    // The wallet exists after a success, and also when only the key step failed: the session is committed then.
    attempt?.sent(relayed, (r) => r.ok || loginFailure(env, r).body.code === 'ckd_failed');
    const noted = firstSession(env, app, ctx, relayed, exec);
    // The user's Support ID (C15, D276 as amended by D346), from the account root whose path the session opens: the
    // link's judged root, else the standing's (a member's root, or the identity itself). Left out when the standing is
    // only the fail-open guess (a member's root unknown) or the env can't write the directory.
    // Worked out while NEAR works (D979, 2026-12-09): it takes only what the checks above already settled (the root)
    // and the env's keys, reads nothing and writes nothing (HMACs in memory), so it is started beside the relay and
    // used only after a successful one, exactly where it was computed before. Started only here, after the quota: a
    // request refused before the relay computes nothing. Settled, so a relay that fails leaves no unhandled rejection;
    // if it threw, it throws where it did before (after the relay's success).
    const root = linkedRoot ?? (standing.confirmed ? (standing.member?.root ?? { provider: token.provider, sub: token.sub }) : null);
    const supportIdRead = root && !passkey ? settle(sessionSupportId(env, app, root)) : null;
    // A passkey relay's slot is settled on every path, and whether or not the caller is still there: the chain
    // "relay, settle, record a mismatch" is handed to waitUntil before it is awaited (settledPasskeyRelay), a relay
    // that throws settles as no verdict, and a slot nothing settles ends with its lease (PASSKEY_OPEN_LEASE_MS).
    // A proof this API verified and the contract refused (passkey/limits.ts): an alarm, a count against this IP
    // address and the app, and a fresh read of the passkey settings for the next proof.
    // Refused for the proof's web address or passkey domain, the text alone is no verdict (this isolate's read of the
    // contract's list may be up to a minute old): passkey/relay.ts `judgePasskeyRelay` looks again, on both providers,
    // BEFORE the slot is settled, so a confirmed address mismatch keeps the address's slot as every other mismatch does.
    let result: RelayResult;
    if (slot && judge) {
      result = await settledPasskeyRelayRecorded(env, request, exec, relayed, { slot, app, ...judge, requestId, endpoint: '/v1/login' });
    } else {
      result = await relayed;
    }
    await noted;
    lapRelay(ctx, result);
    // Whatever happened, the session (if any) is read from chain next time.
    forgetSession(req.sessionPublicKey);
    if (!result.ok && result.code === ALREADY_RELAYED) return reject(ctx, 409, 'session_exists', 'This session key is already in use');
    if (!result.ok) {
      const failure = loginFailure(env, result);
      if (typeof failure.body.code === 'string' && typeof failure.body.error === 'string') rememberPanic(panicKey, { status: failure.status, code: failure.body.code, error: failure.body.error });
      return done(ctx, failure.status, failure.body);
    }
    const r = result.result as { big_y?: unknown; big_c?: unknown } | null;
    if (!r || typeof r.big_y !== 'string' || typeof r.big_c !== 'string') return done(ctx, 502, { error: 'The contract returned no key', code: 'bad_contract_result', nearTx: result.nearTx });
    await firstLogin(env, app, ctx, exec);
    // The passkey is known in this app from now on: its later sign-ins are not first-time.
    if (passkey && seenKey) {
      const key = seenKey;
      await inBackground(exec, () => recordPasskeySuccess(env, app.id, key, Date.now(), requestId));
    }
    // Email logins and new links per app and day (D1 `email_usage`, copied hourly to the ledger, D233).
    // What the transaction did to links (the links view, D445): from the contract's own events, counts only.
    // Written only now, after a successful relay. With an execution context each write runs after the response
    // (`waitUntil`, which keeps the Worker alive until it lands; email-usage.ts, link-usage.ts), as before; without
    // one they are awaited here, side by side (2026-12-09) rather than one after another: they are independent upserts.
    await Promise.all([
      token.email ? countEmailUsage(env, app.id, 'email_sessions', ctx, exec) : null,
      // An email link: every automatic link, and a passkey sign-up's email backup (a Google backup is no email usage).
      link?.email ? countEmailUsage(env, app.id, 'links', ctx, exec) : null,
      countLinkUsage(env, app.id, result.linkTally, ctx, exec),
    ]);
    // The wallet directory (D314): the user seen now, and a member's or a new link's identity rows.
    const linkRef = link ? { provider: link.provider, sub: link.sub } : null;
    // Not from a passkey's own sign-in (D972): this route writes no directory row for it and gives no Support ID
    // (below). The wallet directory still holds a passkey wallet (the Tech Lead's decision, D1047): the vault's wallet
    // record (directory/record.ts) writes its user, its wallets and the passkey as the root row, `sub` in clear, after
    // any sign-in on the path; and a backup's sign-in (a Google or email member) is a token's and is recorded here as
    // any member's, with that user's Support ID in its answer.
    if (!passkey) await inBackground(exec, () => syncAfterLogin(env, app.scope_id, { provider: token.provider, sub: token.sub }, linkRef, standing, { requestId, endpoint: ctx.endpoint, appId: app.id }));
    // The Support ID, worked out beside the relay (above).
    const supportIdDone = supportIdRead ? await supportIdRead : null;
    if (supportIdDone && !supportIdDone.ok) throw supportIdDone.error;
    const supportId = supportIdDone?.value;
    // An export (D430): the key can now reach the export window, so staff see a key_exported event for the account's
    // user (the root whose path the session opened; a member's root when it isn't confirmed yet). No key, token or path.
    if (gate.caller.page === 'auth') {
      const exportRoot = root ?? standing.member?.root ?? { provider: token.provider, sub: token.sub };
      await inBackground(exec, () => recordKeyExport(env, { appId: app.id, scopeId: app.scope_id, root: exportRoot, chain: req.exportChain, requestId }));
    }
    // `tail` (D979, 2026-12-09): from the relay's answer to this one. With an execution context every write above
    // runs after the response (`waitUntil`), so on the Workers clock (which moves only on I/O) this stays 0; a `tail`
    // that isn't 0 means something here started waiting.
    lap(ctx, 'tail');
    return done(ctx, 200, {
      result: { big_y: r.big_y, big_c: r.big_c },
      // Informational: what the session must look like now. The vault reads the chain, never this.
      session: { scope_id: app.scope_id, expires_at_ms: req.expiresAtMs, max_uses: req.maxUses, used: 1 },
      nearTx: result.nearTx,
      ...(supportId ? { supportId } : {}),
    });
  } finally {
    release();
    // Whatever ended this request before its relay, a throw included: nothing was sent, so the mark is taken back.
    attempt?.abandon();
    await attempt?.settled();
  }
}

/**
 * The precheck of a passkey sign-up's backup (link-precheck.ts `precheckSignupBackup`, D1030): links open on chain
 * (the contract's `assert_wallets_recorded`), then the passkey's and the backup's identities and accounts read fresh,
 * then `signup_link`'s rules. `{root}` (the passkey: the session opens its own path) when the login may be relayed;
 * otherwise the refusal (502 when the chain can't be read).
 */
async function precheckSignupLink(
  env: Env,
  scopeId: string,
  session: Parameters<typeof sessionNoncePreimage>[0],
  token: LoginToken,
  link: LoginToken,
): Promise<{ refusal: LinkRefusal } | { root: { provider: string; sub: string } }> {
  const unavailable = { refusal: { status: 502, code: 'near_unavailable', error: 'Could not read the sign-in methods on chain' } satisfies LinkRefusal };
  try {
    const config = await getConfig(env);
    if (!config.links_open) return { refusal: { status: 409, code: 'links_unavailable', error: 'Links wait until the owner accepts the wallets opened before v3' } };
    const [xi, bi, xa, ba] = await Promise.all([
      getIdentity(env, scopeId, token.provider, token.sub),
      getIdentity(env, scopeId, link.provider, link.sub),
      getAccount(env, scopeId, token.provider, token.sub),
      getAccount(env, scopeId, link.provider, link.sub),
    ]);
    const x = { provider: token.provider, sub: token.sub, identity: xi, account: xa };
    const b = { provider: link.provider, sub: link.sub, identity: bi, account: ba };
    if (!(await checkKey(scopeId, x)) || !(await checkKey(scopeId, b))) return unavailable;
    const refusal = await precheckSignupBackup({ signer: env.SIGNER_ACCOUNT, scopeId, sessionHash: await sha256(sessionNoncePreimage(session)), passkey: x, backup: b, linkNonce: link.nonce });
    return refusal ? { refusal } : { root: { provider: token.provider, sub: token.sub } };
  } catch {
    return unavailable;
  }
}

/**
 * The link precheck of a login with `linkJwt` (link-precheck.ts): links open on chain (contract v3, the owner accepted
 * the pre-v3 wallets, D135), then both identities and their accounts read fresh, then the contract's auto_link rules.
 * `{root}` when the login may be relayed (the account root whose path the linked session opens); otherwise the
 * refusal (502 when the chain can't be read).
 */
async function precheckLoginLink(
  env: Env,
  scopeId: string,
  session: Parameters<typeof sessionNoncePreimage>[0],
  token: LoginToken,
  link: LoginToken,
  immediate: boolean,
): Promise<{ refusal: LinkRefusal } | { root: { provider: string; sub: string } }> {
  const unavailable = { refusal: { status: 502, code: 'near_unavailable', error: 'Could not read the sign-in methods on chain' } satisfies LinkRefusal };
  try {
    const config = await getConfig(env);
    if (!config.links_open) return { refusal: { status: 409, code: 'links_unavailable', error: 'Links wait until the owner accepts the wallets opened before v3' } };
    const [xi, ei, xa, ea] = await Promise.all([
      getIdentity(env, scopeId, token.provider, token.sub),
      getIdentity(env, scopeId, link.provider, link.sub),
      getAccount(env, scopeId, token.provider, token.sub),
      getAccount(env, scopeId, link.provider, link.sub),
    ]);
    const x = { provider: token.provider, sub: token.sub, identity: xi, account: xa };
    const e = { provider: link.provider, sub: link.sub, identity: ei, account: ea };
    if (!(await checkKey(scopeId, x)) || !(await checkKey(scopeId, e))) return unavailable;
    const refusal = await precheckAutoLink({ signer: env.SIGNER_ACCOUNT, scopeId, sessionHash: await sha256(sessionNoncePreimage(session)), session: x, link: e, linkNonce: link.nonce, immediate });
    return refusal ? { refusal } : { root: autoLinkRoot(x, e) };
  } catch {
    return unavailable;
  }
}

