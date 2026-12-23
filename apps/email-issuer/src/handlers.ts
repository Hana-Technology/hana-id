// The issuer's endpoints (docs/email-login-spec.md "Endpoints"; docs/api.md "Email issuer"). POST JSON, CORS for one
// Hana origin each (start, resend, verify: authOrigin; google-match, google-record: the vault's origin, D199), no cookies, every
// response `Cache-Control: no-store`; of the browser routes only `start` carries an address. Enumeration-safe: `start`
// answers 202 with the same body for every valid address (suppressed included) and the same generic 429, with one
// `retry-after`, for every mailbox-level limit; the provider's send happens after the response, in waitUntil. Every
// limit decision is one atomic Durable Object call, and the checks run so that a requester pays before a partner's
// quota or the global budget is touched (D198).
import { BRAND } from '@hana-id/brand';
import { base64UrlDecode, base64UrlEncode, sha256, toHex, utf8 } from './bytes.ts';
import { BUILD_ID_RE } from '@hana-id/env/build-id';
import { emailSub, isDisposableDomain, isGoogleHosted, normalizeEmail, sealEmail, type SealedEmailSource } from '@hana-id/email';
import { WALLET_CHECK_PATH, WALLET_IMPORT_PATH, WALLET_RESULT_PATH, type PartnerClientProof, parseWalletCheckRequest, parseWalletImportRequest, parseWalletResultRequest } from '@hana-id/console-core';
import { HOME_EMAIL_AUDIENCE, HOME_RETIRE_JTI_PREFIX } from '@hana-id/core/home';
import { ApiUnavailable, type IssuerApp, appById, appByKey, isGoogleClient, isPublishableKey, scopeHasEmailApp } from './apps.ts';
import { forgetScope, rememberScope, rememberedScope, startEarly, useEarly } from './early-scope.ts';
import type { ChallengeRecord, TicketRecord } from './challenge.ts';
import { type ChallengeId, decryptEmail, encryptEmail, newChallengeId, parseChallengeId } from './challenge-id.ts';
import { type AccountView, ChainUnavailable } from './chain.ts';
import {
  HOME_RETIRE_KIND,
  type HomePurpose,
  MALFORMED_LINK_CHANGE,
  type Purpose,
  commitmentNonce,
  homeCommitmentNonce,
  homeRetireNonce,
  isHomePurpose,
  isScopeId,
  maxSessionMs,
  parseHomeRetireCommitment,
  parseSessionCommitment,
} from './commitment.ts';
import { type Judgement, type Side, judge, reaches, rootIk } from './decide.ts';
import type { Deps } from './deps.ts';
import { recordUserEmailLater } from './directory.ts';
import { isExemptDomain, registrableDomain } from './domain.ts';
import { countDaily, countRefusal, dayOf, raiseAlert, webhookCountStatements } from './daily.ts';
import { dailySendBudget } from './env.ts';
import { EMAIL_NOT_SHARED, GoogleUnavailable, type UserInfo } from './google.ts';
import { corsHeaders, error, isObj, json, onlyKeys, readJson } from './http.ts';
import { ipAggregates, ipSubject, isClientIp } from './ip.ts';
import { type EmailClaims, TOKEN_LIFETIME_S, mintJws } from './jws.ts';
import { CODE_RE, KeysUnavailable, codeMac, domainKey, issueDeviceTicket, mailboxKey, newCode, randomId, readDeviceTicket, requesterKey, suppressionKey } from './keys.ts';
import { CLIENT_PROOF_SUB, clientProofNonce, emailClient, emailClientAud } from './client-proof.ts';
import { autoLinkPreimage, EMAIL_PROVIDER, identityKey, nonceOf, PASSKEY_PROVIDER, RETIRE_ROOT_ACTION, sessionPreimage, type SessionCommitment } from './layouts.ts';
import {
  CHALLENGE_TTL_MS,
  CONFIRM_TTL_MS,
  OWNER_AGED_TICKET_MS,
  IP_MATCH_LIMITS,
  IP_RECORD_LIMITS,
  IP_RESEND_LIMITS,
  IP_SEEN_LIMITS,
  SEEN_LIMITS,
  IP_WEBHOOK_LIMITS,
  IP_LINK_LIMITS,
  LINK_TICKET_TTL_MS,
  LINK_TOKEN_LIMITS,
  UNLOCK_GRANT_TTL_MS,
  MAILBOX_RETRY_AFTER_S,
  RESEND_SPACING_MS,
  STAFF_LIMITS,
  HOME_BUDGET_SHARE,
  HOME_RESERVE_SHARE,
  IP_AGGREGATE_HOME_LIMITS,
  appBudgetShare,
  namedAppShare,
  parseAppShares,
  parseTighterLimits,
  appStartLimits,
  generalPool,
  limitsFor,
  type Limits,
  type TighterLimits,
} from './limits.ts';
import { log, type LogFields } from './log.ts';
import { addressStatements, emailMarksStatement, googleAccountsAt, hintedAccounts, matchCheck, walletCheck, walletImport, walletResult } from './one-wallet.ts';
import { codeMail, confirmMail, linkNoticeMail, mailLook, removalNoticeMail, unlockMail } from './mail.ts';
import type { BudgetKind, Limit, OwnerClaim, OwnerRef, Reservation } from './rate-limiter.ts';
import { SignerUnavailable, verifyRs256 } from './signer.ts';
import { readWebhookBody, SIGNATURE_HEADER, suppressionsOf, TIMESTAMP_HEADER, verifyWebhook, webhookHeadersOk } from './webhook.ts';
import { StepTimes, timed } from './timing.ts';
import { type SupportAction, isSupportToken, newSupportToken, openLinkEmail, sealLinkEmail, supportLinkName, tokenHash, UNLOCK_TOKEN_RE } from './support-link.ts';

export const MAX_BODY = 8 * 1024;
/** The audit `staff` of a partner client proof (D447): not an email, so it can't be a staff member's row. */
export const PARTNER_PROOF_STAFF = 'partner-console';
const PARTNER_PROOF_LIMITS: Limit[] = [{ name: 'partner-proof:1d', windowMs: 86_400_000, max: 20 }];
/** The `sub` of a staff client proof (client-proof.ts): not an `e1.` sub, so it can never be an email user's identity. */
export { CLIENT_PROOF_SUB } from './client-proof.ts';
/** Google accounts of one address that verify reads on NEAR (`judgeGoogleAccounts`). */
export const MAX_GOOGLE_ACCOUNTS = 10;
/** A wallet-import body: 200 sign-ins of at most 255 characters each, with their scopes. */
const MAX_IMPORT_BODY = 128 * 1024;
/** A bounce suppresses for 30 days; a complaint until a staff unsuppress (M3). */
export const BOUNCE_SUPPRESSION_MS = 30 * 86_400_000;
/** `email_complaint_rate` is logged when the complaints of the last 24 h pass this (M4). */
export const COMPLAINT_ALERT_PER_DAY = 5;
/**
 * The audit `staff` of a support link's press (D866): the mailbox's holder pressed the support page's button for the
 * staff action a staff row already recorded (same action and ticket). Not an email, so it can't be a staff member's row.
 */
export const LINK_PRESS_STAFF = 'email-link';
const SUPPORT_TICKET_RE = /^[A-Za-z0-9._#:-]{1,64}$/u;

/** `limits`: the env's limit set (`limitsFor(ENV_NAME)`: dev or production, D340; lowered by EMAIL_TIGHTER_LIMITS, D793), picked once per request. `times`: the step times of a route in TIMED_ROUTES. */
type Ctx = { deps: Deps; requestId: string; endpoint: string; cors: Record<string, string>; limits: Limits; times?: StepTimes };

const respond = (ctx: Ctx, res: Response): Response => {
  for (const [k, v] of Object.entries(ctx.cors)) res.headers.set(k, v);
  return res;
};
const fail = (ctx: Ctx, status: number, code: string, message: string, data?: Record<string, unknown>, extra: Record<string, string> = {}): Response => {
  log({ event: 'request', requestId: ctx.requestId, endpoint: ctx.endpoint, outcome: status >= 500 ? 'error' : 'rejected', status, code, ...ctx.times?.fields() }, status >= 500 ? 'error' : 'info');
  return respond(ctx, error(status, code, message, data, extra));
};
const ok = (ctx: Ctx, status: number, body: unknown, fields: Pick<LogFields, 'appId' | 'scopeId' | 'purpose' | 'jti' | 'decision' | 'code' | 'count' | 'complete' | 'google'> = {}): Response => {
  log({ event: 'request', requestId: ctx.requestId, endpoint: ctx.endpoint, outcome: 'ok', status, ...fields, ...ctx.times?.fields() });
  return respond(ctx, json(status, body));
};

/**
 * `{sealedEmail}` for an answer (D438, docs/email-sharing-spec.md "Where the address comes from"): the verified address
 * sealed under IDENTITY_SEAL_KEY for this app and session, until the session's expiry; `{}` when the env has no seal
 * key or the address can't be sealed (logged as a code). Never fails the answer; the address and the blob are never
 * logged.
 */
async function sealedFor(ctx: Ctx, appId: string, session: { sessionPublicKey: Uint8Array; expiresAtMs: number }, email: string, src: SealedEmailSource): Promise<{ sealedEmail?: string }> {
  const key = await ctx.deps.sealKey();
  if (!key) return {};
  try {
    return { sealedEmail: await sealEmail(key, { appId, sessionPublicKey: session.sessionPublicKey, notAfterMs: session.expiresAtMs, email, src }) };
  } catch {
    log({ event: 'seal_failed', requestId: ctx.requestId, endpoint: ctx.endpoint, outcome: 'error', code: 'seal_failed', appId }, 'error');
    return {};
  }
}

/** A Google sign-in's `{sealedEmail}`: userinfo's address lowercased (as the user directory keeps it), when Google verified it. */
const sealedGoogle = (ctx: Ctx, s: { app: IssuerApp; commitment: SessionCommitment; info: UserInfo }): Promise<{ sealedEmail?: string }> =>
  s.info.emailVerified && normalizeEmail(s.info.email).ok ? sealedFor(ctx, s.app.id, s.commitment, s.info.email.toLowerCase(), 'google') : Promise.resolve({});

const limiter = (deps: Deps, subject: string) => deps.env.RATE_LIMITER.get(deps.env.RATE_LIMITER.idFromName(`${deps.env.ENV_NAME}:${subject}`));
const challengeStub = (deps: Deps, name: string) => deps.env.EMAIL_CHALLENGE.get(deps.env.EMAIL_CHALLENGE.idFromName(name));
const ticketName = (ticket: string): string => `t:${base64UrlEncode(sha256(new TextEncoder().encode(ticket)))}`;
const rawIp = (request: Request): string | null => request.headers.get('cf-connecting-ip');
const ipOf = (request: Request): string => ipSubject(rawIp(request));
const isId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{43}$/u.test(v);
const retryHeader = (ms: number): Record<string, string> => ({ 'retry-after': String(Math.max(1, Math.ceil(ms / 1000))) });
const tooMany = (ctx: Ctx, ms: number): Response => fail(ctx, 429, 'rate_limited', 'Too many requests, try again later', undefined, retryHeader(ms));

async function ipLimit(ctx: Ctx, request: Request, limits: readonly Limit[]): Promise<Response | null> {
  const r = await timed(ctx.times, 'limit', async () => limiter(ctx.deps, `ip:${ipOf(request)}`).hit(limits, ctx.deps.now()));
  if (r.ok) return null;
  log({ event: 'limit', requestId: ctx.requestId, endpoint: ctx.endpoint, limit: r.limit });
  countRefusal(ctx.deps, null, r.limit);
  return tooMany(ctx, r.retryAfterMs);
}

/** Hana Home's own aggregate prefix windows (limits.ts IP_AGGREGATE_HOME_LIMITS), after `start`'s. */
async function homeAggregateLimits(ctx: Ctx, request: Request): Promise<Response | null> {
  for (const agg of ipAggregates(rawIp(request))) {
    const r = await limiter(ctx.deps, `ip:${agg}`).hit(IP_AGGREGATE_HOME_LIMITS, ctx.deps.now());
    if (!r.ok) {
      log({ event: 'limit', requestId: ctx.requestId, endpoint: ctx.endpoint, limit: `${agg.split(':')[0]}:${r.limit}` });
      countRefusal(ctx.deps, null, `${agg.split(':')[0]}:${r.limit}`);
      return tooMany(ctx, r.retryAfterMs);
    }
  }
  return null;
}

/** `start`'s aggregate prefix limits (IPv4 /24, IPv6 /56 and /48); skipped for a valid ticket or grant (abuse review M2). */
async function aggregateLimits(ctx: Ctx, request: Request): Promise<Response | null> {
  for (const agg of ipAggregates(rawIp(request))) {
    const r = await limiter(ctx.deps, `ip:${agg}`).hit(ctx.limits.ipAggStart, ctx.deps.now());
    if (!r.ok) {
      log({ event: 'limit', requestId: ctx.requestId, endpoint: ctx.endpoint, limit: `${agg.split(':')[0]}:${r.limit}` });
      countRefusal(ctx.deps, null, `${agg.split(':')[0]}:${r.limit}`);
      return tooMany(ctx, r.retryAfterMs);
    }
  }
  return null;
}

/**
 * The generic refusal for a mailbox-level limit (the mailbox's limits and locks, the recipient domain's cap): the same
 * body as every other 429 and one fixed `retry-after`, so neither says which limit refused (D198, L1).
 */
const tryLater = (ctx: Ctx, why: string): Response => {
  log({ event: 'limit', requestId: ctx.requestId, endpoint: ctx.endpoint, limit: `mailbox:${why}` });
  countRefusal(ctx.deps, null, `mailbox:${why}`);
  return fail(ctx, 429, 'rate_limited', 'Too many requests, try again later', undefined, { 'retry-after': String(MAILBOX_RETRY_AFTER_S) });
};

/**
 * D979: a promise that never rejects, so reads started side by side are all settled (never an unhandled rejection)
 * however the request ends; `valueOf` then gives the value or throws the error, in the order the caller judges them.
 */
type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };
const settled = <T>(p: Promise<T>): Promise<Settled<T>> =>
  p.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
const valueOf = <T>(r: Settled<T>): T => {
  if (!r.ok) throw r.error;
  return r.value;
};

/**
 * The app behind `pk` (an unrevoked or in-grace key of an undeleted app, apps.ts), with email on: active (no
 * suspension bit), `login_methods` lists email, and its scope holds the email client
 * `("email", "email:" + scope_id)` on chain (cached 60 s). `earlyScope` (google-match only, D983): the scope read may
 * start beside the lookup, for the scope id remembered for `pk` (early-scope.ts); the checks, their order and their
 * answers are the same, and a failing early read is never slower to fail than the read made after the lookup.
 * `emailOptional` (google-match only): while the wallet check is on, an app without email login passes too, with no word
 * about its scope's email client. While it isn't on, such an app is refused as ever. `onApp`: called once the app itself
 * has passed, before its scope is waited for (what the caller can start beside that read).
 */
async function emailApp(ctx: Ctx, pk: unknown, opts: { earlyScope?: boolean; emailOptional?: boolean; onApp?: () => void } = {}): Promise<{ ok: true; app: IssuerApp } | { ok: false; response: Response }> {
  if (!isPublishableKey(pk)) return { ok: false, response: fail(ctx, 401, 'invalid_key', 'Unknown publishable key') };
  // D983 (google-match only): the scope this key's app had when its gate last passed here starts reading beside the
  // lookup. The lookup still decides everything; the early answer is used only for the very scope id the lookup names.
  // A refusal answers without waiting for it (the read is left to finish on its own: `chain.scope` shares no read in
  // flight with other requests, so nothing else waits on it).
  const remembered = opts.earlyScope ? rememberedScope(pk) : undefined;
  const readScope = (scopeId: string) => timed(ctx.times, 'scope', () => ctx.deps.chain.scope(scopeId, false, ctx.times));
  const early = remembered === undefined ? null : { scopeId: remembered, read: startEarly(() => readScope(remembered)) };
  let passed: string | null = null;
  try {
    const app = await timed(ctx.times, 'app', () => appByKey(ctx.deps.env.API, pk));
    // The moment the sequential code started the scope read: an early read that had already failed is read again;
    // one that fails later is the answer (it comes no later than that read's failure would have).
    const failedBefore = early?.read.failedYet() ?? false;
    if (!app) return { ok: false, response: fail(ctx, 401, 'invalid_key', 'Unknown publishable key') };
    if (!app.active) return { ok: false, response: fail(ctx, 403, 'app_suspended', 'The app is suspended') };
    if (!app.emailOn && !(opts.emailOptional && app.oneWallet?.on === true)) return { ok: false, response: fail(ctx, 403, 'email_not_enabled', 'Email login is not enabled for this app') };
    opts.onApp?.();
    const scope =
      early && early.scopeId === app.scopeId ? await useEarly(early.read, failedBefore, () => readScope(app.scopeId)) : await readScope(app.scopeId);
    if (app.emailOn && !scope?.clients.some(([p, a]) => p === EMAIL_PROVIDER && a === emailClientAud(app.scopeId))) return { ok: false, response: fail(ctx, 409, 'no_email_client', 'The app’s scope has no email client on chain') };
    passed = app.scopeId;
    return { ok: true, app };
  } finally {
    // Remembered only after a gate that passed; any refusal or failure forgets the key, so a key whose app was
    // suspended, deleted or turned off starts at most one early read here before it is forgotten.
    if (opts.earlyScope) {
      if (passed === null) forgetScope(pk);
      else rememberScope(pk, passed);
    }
  }
}

/**
 * A token's audience, of one of exactly two forms: a scope's email client `email:{scope_id}`, or Hana Home's
 * `hana-home` (the exit list's email entry, on no scope). Nothing else can be minted: no audience is ever taken from a
 * request.
 */
export type TokenAudience = { kind: 'scope'; scopeId: string } | { kind: 'home' };
const scopeAudience = (scopeId: string): TokenAudience => ({ kind: 'scope', scopeId });
const HOME_AUDIENCE: TokenAudience = Object.freeze({ kind: 'home' });

/** `mintToken`, timed as `sign`: in practice the issuance row's write, since signing is CPU only. */
const mint = (...args: Parameters<typeof mintToken>): ReturnType<typeof mintToken> => timed(args[0].times, 'sign', () => mintToken(...args));

/** Mints one email token: the issuance row first (so every signature has a row), then the JWS with its self-check. */
async function mintToken(ctx: Ctx, app: { id: string } | null, audience: TokenAudience, sub: string, nonce: string, purpose: Purpose | 'client_proof', jti: string = randomId(16)): Promise<{ token: string; jti: string }> {
  const { deps } = ctx;
  const signers = await deps.signers();
  const iat = Math.floor(deps.now() / 1000);
  const aud = audience.kind === 'home' ? HOME_EMAIL_AUDIENCE : emailClientAud(audience.scopeId);
  const claims: EmailClaims = { iss: deps.env.EMAIL_ISS, aud, sub, iat, exp: iat + TOKEN_LIFETIME_S, nonce, jti };
  const kid = signers[0]!.kid;
  await deps.env.DB.prepare('INSERT INTO email_issuance (jti, app_id, purpose, kid, iat) VALUES (?1, ?2, ?3, ?4, ?5)').bind(jti, app?.id ?? null, purpose, kid, iat).run();
  const token = await mintJws(claims, signers, await deps.publicKeys());
  log({ event: 'token_minted', requestId: ctx.requestId, endpoint: ctx.endpoint, jti, purpose, ...(app ? { appId: app.id } : {}), ...(audience.kind === 'scope' ? { scopeId: audience.scopeId } : { aud }), kid });
  return { token, jti };
}

// ---- sending ----

/** A bounce suppresses for 30 days, a complaint until a staff unsuppress (M3). */
const isSuppressed = async (deps: Deps, key: string): Promise<boolean> =>
  !!(await deps.env.DB.prepare("SELECT 1 AS x FROM email_suppressions WHERE email_key = ?1 AND (reason = 'complaint' OR at_ms > ?2)").bind(key, deps.now() - BOUNCE_SUPPRESSION_MS).first());

/**
 * One user mail against the global budget (H1, abuse review H1): an owner's (`owner`: a valid ticket's or grant's
 * challenge, a staff unlock/unsuppress mail) from the owner pool, whatever the app's share; any other from the general
 * pool within the app's `share`. Logs `email_budget` when this mail reached 50% or 80% of a pool or of the app's share,
 * and `send_budget_exhausted` when refused (`unconfigured`: no `dailySendBudget` outside `local*`, every mail refused).
 */
async function reserveBudget(ctx: Ctx, appId: string | null, share: number, kind: BudgetKind): Promise<Reservation | null> {
  const budget = dailySendBudget(ctx.deps.env);
  const r = await limiter(ctx.deps, 'global').reserveBudget(appId, budget, share, kind, ctx.deps.now());
  const appField = appId ? { appId } : {};
  if (!r.ok) {
    log({ event: 'send_budget_exhausted', requestId: ctx.requestId, endpoint: ctx.endpoint, outcome: 'error', code: budget > 0 ? r.limit : 'unconfigured', ...appField }, 'error');
    raiseAlert(ctx.deps, ctx.requestId, 'send_budget_exhausted', budget > 0 ? r.limit : 'unconfigured', appId);
    return null;
  }
  for (const c of r.crossed) {
    log({ event: c.startsWith('owner_') ? 'email_owner_pool' : 'email_budget', requestId: ctx.requestId, endpoint: ctx.endpoint, code: c, ...appField }, 'warn');
    raiseAlert(ctx.deps, ctx.requestId, c.startsWith('owner_') ? 'email_owner_pool' : 'email_budget', c, appId);
  }
  return r.reservation;
}

/** The pool an owner's mail draws on: a grant or a ticket ≥ 7 days old is `owner_aged` (final check M1). */
const ownerBudgetKind = (owner: OwnerRef | null, now: number): BudgetKind =>
  !owner ? 'user' : owner.kind === 'grant' || now - owner.issuedAtMs >= OWNER_AGED_TICKET_MS ? 'owner_aged' : 'owner';

/** Testnet-only overrides (D793) set but not used: logged once per isolate and reason, the var's name only, never its value. */
const ignoredConfig = new Set<string>();
function configIgnored(name: 'EMAIL_APP_SHARES' | 'EMAIL_TIGHTER_LIMITS', reason: 'malformed' | 'not_testnet'): void {
  const code = `${name}:${reason}`;
  if (ignoredConfig.has(code)) return;
  ignoredConfig.add(code);
  log({ event: 'config_ignored', code }, 'warn');
}
const NO_SHARES: ReadonlyMap<string, number> = new Map();
/** EMAIL_APP_SHARES, only on testnet (`NEAR_NETWORK`, which gen always writes): it can raise one app's share. */
function appSharesOf(env: Deps['env']): ReadonlyMap<string, number> {
  if (!env.EMAIL_APP_SHARES) return NO_SHARES;
  if (env.NEAR_NETWORK !== 'testnet') {
    configIgnored('EMAIL_APP_SHARES', 'not_testnet');
    return NO_SHARES;
  }
  const shares = parseAppShares(env.EMAIL_APP_SHARES);
  if (!shares) configIgnored('EMAIL_APP_SHARES', 'malformed');
  return shares ?? NO_SHARES;
}
/** EMAIL_TIGHTER_LIMITS on any network: it can only lower a limit (`tighten`), so no network gate is needed. */
function tighterLimitsOf(env: Deps['env']): TighterLimits | null {
  const t = parseTighterLimits(env.EMAIL_TIGHTER_LIMITS);
  if (env.EMAIL_TIGHTER_LIMITS && !t) configIgnored('EMAIL_TIGHTER_LIMITS', 'malformed');
  return t;
}

/** The app's share of the general pool: its own from `appShares` (testnet, D793) if named there, else its plan's (D198). */
const shareOf = (ctx: Ctx, app: { id: string; perDay: number }): number => {
  const budget = dailySendBudget(ctx.deps.env);
  const named = appSharesOf(ctx.deps.env).get(app.id);
  return named === undefined ? appBudgetShare(app.perDay, budget) : namedAppShare(named, budget);
};

/**
 * One staff-triggered mail to the address itself (unlock, unsuppress confirmation): from the owner pool, never the
 * address in a log. Returns whether the provider accepted it.
 */
async function mailOwner(ctx: Ctx, message: ReturnType<typeof unlockMail>): Promise<MailOutcome> {
  const budget = await reserveBudget(ctx, null, 0, 'staff');
  if (!budget) return 'refused';
  try {
    const res = await ctx.deps.sender.send(message);
    // Only an HTTP answer refusing it says the mail never left (D866 review); a timeout or a network error may have
    // sent it, so its budget place and the staff place stay counted.
    const outcome: MailOutcome = res.ok ? 'sent' : res.providerStatus !== undefined || res.reason === 'misconfigured' ? 'refused' : 'unsure';
    if (outcome === 'refused') await limiter(ctx.deps, 'global').refund(budget);
    log({ event: 'staff_mail', requestId: ctx.requestId, endpoint: ctx.endpoint, outcome: res.ok ? 'ok' : 'error', code: res.ok ? message.kind : res.reason }, res.ok ? 'info' : 'error');
    return outcome;
  } catch {
    log({ event: 'staff_mail', requestId: ctx.requestId, endpoint: ctx.endpoint, outcome: 'error', code: 'internal' }, 'error');
    return 'unsure';
  }
}

/** A staff mail: the provider took it, clearly refused it (an HTTP error answer, or no key), or can't be told. */
type MailOutcome = 'sent' | 'refused' | 'unsure';

/**
 * One code mail to a recipient domain, within its day and the requester prefixes' shares of it (scan finding 2).
 * Nothing is counted for an exempt provider (`key` ''), or a ticketed (or unlock-grant) challenge: the owner's mail
 * never waits on a domain someone else filled. `ok: false` when refused; logs `email_domain_cap` when this mail
 * filled the domain's day.
 */
async function reserveDomain(ctx: Ctx, key: string, request: Request, now: number, owner: boolean): Promise<{ ok: boolean; r: Reservation | null }> {
  if (!key || owner) return { ok: true, r: null };
  const prefixes = ipAggregates(rawIp(request)).map(requesterKey);
  const d = await limiter(ctx.deps, `dom:${key}`).reserveDomain(prefixes, now);
  if (!d.ok) return { ok: false, r: null };
  if (d.filled) {
    log({ event: 'email_domain_cap', requestId: ctx.requestId, endpoint: ctx.endpoint, outcome: 'rejected', subject: key.slice(0, 12) }, 'warn');
    raiseAlert(ctx.deps, ctx.requestId, 'email_domain_cap', '', null, key.slice(0, 12));
  }
  return { ok: true, r: d.reservation };
}
const releaseDomain = async (deps: Deps, key: string, r: Reservation | null): Promise<void> => {
  if (key && r) await limiter(deps, `dom:${key}`).refund(r);
};

/** The domain cap's subject of a normalized address's domain: '' for an exempt provider. */
async function domainSubject(deps: Deps, domain: string): Promise<string> {
  const reg = registrableDomain(domain);
  return isExemptDomain(reg) ? '' : domainKey(await deps.keys(), reg);
}

/**
 * Sends one code mail whose send was already reserved (mailbox, domain, budget, in the response path); after the
 * response, so the provider's latency never shows. A provider refusal takes the reservations back. Never throws.
 */
async function deliver(ctx: Ctx, rec: ChallengeRecord, to: string, code: string, undo: () => Promise<void>): Promise<void> {
  const { deps } = ctx;
  try {
    const res = await deps.sender.send(codeMail({ to, code, appName: rec.appName, authOrigin: deps.env.AUTH_ORIGIN, purpose: rec.purpose, action: rec.action, appId: rec.appId, look: mailLook(deps.env) }));
    if (!res.ok) {
      await undo();
      log({ event: 'code_mail', requestId: ctx.requestId, endpoint: ctx.endpoint, outcome: 'error', code: res.reason, appId: rec.appId, ...(res.providerStatus ? { providerStatus: res.providerStatus } : {}) }, 'error');
      return;
    }
    log({ event: 'code_mail', requestId: ctx.requestId, endpoint: ctx.endpoint, outcome: 'ok', appId: rec.appId, purpose: rec.purpose });
    countDaily(deps, rec.appId, 'sent');
  } catch {
    log({ event: 'code_mail', requestId: ctx.requestId, endpoint: ctx.endpoint, outcome: 'error', code: 'internal', appId: rec.appId }, 'error');
  }
}

/** The mailbox's limiter. */
const mailboxLimiter = (deps: Deps, key: string) => limiter(deps, `mbx:${key}`);

/**
 * A link notice to the joining address (spec "Notices"); against the budget only (the app's share). Never throws.
 * `other`: what the address was joined with: a Google account, or a passkey (the sign-up backup, D1034).
 */
async function notify(ctx: Ctx, to: string, appName: string, pending: boolean, appId: string, share: number, other: 'google' | 'passkey' = 'google'): Promise<void> {
  const { deps } = ctx;
  try {
    if (await isSuppressed(deps, await suppressionKey(await deps.keys(), to))) return;
    const budget = await reserveBudget(ctx, appId, share, 'user');
    if (!budget) return;
    const res = await deps.sender.send(linkNoticeMail({ to, appName, pending, other, appId, look: mailLook(deps.env) }));
    if (!res.ok) await limiter(deps, 'global').refund(budget);
    log({ event: 'link_notice', requestId: ctx.requestId, outcome: res.ok ? 'ok' : 'error', appId, ...(res.ok ? {} : { code: res.reason }) }, res.ok ? 'info' : 'error');
    if (res.ok) countDaily(deps, appId, 'sent');
  } catch {
    log({ event: 'link_notice', requestId: ctx.requestId, outcome: 'error', code: 'internal', appId }, 'error');
  }
}

// ---- removal notices ----
//
// docs/passkey-spec.md "Removing a passkey: the design of its own piece", section 6 "Who is told". When a passkey's
// removal is asked for, every OTHER active email sign-in of the wallet gets one mail (mail.ts removalNoticeMail): at
// the moment the API has relayed the request (POST /v1/email/removal-notice, below), and at the moment this issuer
// mints a token whose declared action is `retire-root` (`noticeOnIssue`). A Google sign-in and the passkey itself have
// no address here and learn of it at their next sign-in.
//
// What decides who is told is the chain, never the caller: the account is read from both RPC providers (they must
// agree, chain.ts `accountOnBoth`), its members are the chain's, and the one who asked is the removal's own
// `requested_by`. A member's address is found from its identity key in this issuer's own D1 (`email_identity_keys`,
// written when that address verified a code for the scope, then `user_emails`); the API holds neither. One notice per
// wallet, sign-in and request: `removal_notices` (migration 0006), written before the send and taken back when the
// provider refuses it.
//
// Nothing here logs or returns an address, a `sub`, an identity key or a path: a log line carries an outcome word.

/** How a removal notice's chain read is retried when the request is not final on both providers yet. */
export const removalNoticeTiming = { attempts: 4, retryWaitMs: 1_500 };
/** Notice requests a minute, across every caller (the route has no client address: it is reached only from the API). */
export const REMOVAL_NOTICE_LIMITS: readonly Limit[] = Object.freeze([{ name: 'removal-notice:1m', windowMs: 60_000, max: 120 }]);
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Records which identity key `sub` is in `scopeId`, after the answer; a failure is logged as a code and never thrown. */
function recordIdentityKeyLater(deps: Deps, scopeId: string, sub: string, now: number): void {
  const fail = (): void => log({ event: 'identity_key_write_failed', outcome: 'error', scopeId }, 'warn');
  let p: Promise<unknown>;
  try {
    p = deps.env.DB.prepare('INSERT INTO email_identity_keys (scope_id, identity_key, sub, first_seen_ms) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (scope_id, identity_key) DO NOTHING')
      .bind(scopeId, toHex(identityKey(scopeId, EMAIL_PROVIDER, sub)), sub, now)
      .run();
  } catch {
    fail();
    return;
  }
  deps.waitUntil(p.catch(fail));
}

interface NoticeTarget {
  scopeId: string;
  /** Identity keys, hex: the root being removed and the member told. */
  rootKey: string;
  memberKey: string;
  /** The account's epoch the request was made at. */
  epoch: number;
  /** The removal's `requested_at_ms` on chain; 0 for a notice sent when the token was issued (nothing is on chain yet). */
  requestedAtMs: number;
  effectiveAtMs: number;
}

type NoticeOutcome = 'sent' | 'duplicate' | 'unknown_address' | 'suppressed' | 'budget' | 'error';

/** One notice to one member, at most once per request (see the header). Never throws. */
async function sendRemovalNotice(ctx: Ctx, t: NoticeTarget, retireDelayMs: number, appId: string | undefined): Promise<NoticeOutcome> {
  const { deps } = ctx;
  const db = deps.env.DB;
  let claimed = false;
  const unclaim = async (): Promise<void> => {
    if (!claimed) return;
    await db.prepare('DELETE FROM removal_notices WHERE scope_id = ?1 AND root_key = ?2 AND member_key = ?3 AND epoch = ?4 AND requested_at_ms = ?5').bind(t.scopeId, t.rootKey, t.memberKey, t.epoch, t.requestedAtMs).run().catch(() => undefined);
  };
  try {
    const known = await db.prepare('SELECT sub FROM email_identity_keys WHERE scope_id = ?1 AND identity_key = ?2').bind(t.scopeId, t.memberKey).first<{ sub: string }>();
    // The row is believed only when its `sub` really is that key's (the key is a hash over the scope and the `sub`).
    if (!known || toHex(identityKey(t.scopeId, EMAIL_PROVIDER, known.sub)) !== t.memberKey) return 'unknown_address';
    const row = await db.prepare("SELECT email FROM user_emails WHERE provider = 'email' AND sub = ?1").bind(known.sub).first<{ email: string }>();
    if (!row) return 'unknown_address';
    if (await isSuppressed(deps, await suppressionKey(await deps.keys(), row.email))) return 'suppressed';
    // One notice per wallet, sign-in and request. A request on chain is the same request only by its own
    // `requested_at_ms`; a notice sent at issue (0: nothing on chain yet) is the same only as another at issue at that
    // epoch. So a notice at issue NEVER stands in for the notice of a real request: whoever asks for a code, lets the
    // others find nothing to stop, and then removes the passkey at the same epoch does not do it in silence.
    const seen = await db
      .prepare('SELECT 1 AS x FROM removal_notices WHERE scope_id = ?1 AND root_key = ?2 AND member_key = ?3 AND requested_at_ms = ?5 AND (?5 > 0 OR epoch = ?4) LIMIT 1')
      .bind(t.scopeId, t.rootKey, t.memberKey, t.epoch, t.requestedAtMs)
      .first();
    if (seen) return 'duplicate';
    const taken = await db
      .prepare('INSERT INTO removal_notices (scope_id, root_key, member_key, epoch, requested_at_ms, sent_at_ms) VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT (scope_id, root_key, member_key, epoch, requested_at_ms) DO NOTHING RETURNING 1 AS x')
      .bind(t.scopeId, t.rootKey, t.memberKey, t.epoch, t.requestedAtMs, deps.now())
      .all();
    if (taken.results.length === 0) return 'duplicate';
    claimed = true;
    // The mailbox owner's own pool (as a ticketed owner's code): a notice must not wait on a general pool that
    // whoever asked for the removal could have used up first.
    const budget = await reserveBudget(ctx, null, 0, 'owner_aged');
    if (!budget) {
      await unclaim();
      return 'budget';
    }
    const res = await deps.sender.send(removalNoticeMail({ to: row.email, effectiveAtMs: t.effectiveAtMs, retireDelayMs, authOrigin: deps.env.AUTH_ORIGIN, ...(appId ? { appId } : {}), look: mailLook(deps.env) }));
    if (!res.ok) {
      await limiter(deps, 'global').refund(budget);
      await unclaim();
      return 'error';
    }
    countDaily(deps, appId ?? null, 'sent');
    return 'sent';
  } catch {
    await unclaim();
    return 'error';
  }
}

/** Notices to every active email member of `account` other than `askerKey`; logs one line of counts. */
async function noticeMembers(ctx: Ctx, account: AccountView, askerKey: string, at: Omit<NoticeTarget, 'memberKey'>, retireDelayMs: number, appId: string | undefined): Promise<number> {
  const tally: Partial<Record<NoticeOutcome, number>> = {};
  for (const m of account.members) {
    if (!m.active || m.provider !== EMAIL_PROVIDER || m.key === askerKey) continue;
    const o = await sendRemovalNotice(ctx, { ...at, memberKey: m.key }, retireDelayMs, appId);
    tally[o] = (tally[o] ?? 0) + 1;
  }
  const failed = (tally.error ?? 0) + (tally.budget ?? 0) + (tally.unknown_address ?? 0);
  // `count`: notices sent; `code`: why any was not (the first reason found), never who.
  const why = tally.error ? 'send_failed' : tally.budget ? 'budget' : tally.unknown_address ? 'unknown_address' : tally.suppressed ? 'suppressed' : tally.duplicate ? 'duplicate' : undefined;
  log({ event: 'removal_notice', requestId: ctx.requestId, endpoint: ctx.endpoint, outcome: failed ? 'error' : 'ok', scopeId: at.scopeId, count: tally.sent ?? 0, ...(why ? { code: why } : {}), ...(appId ? { appId } : {}) }, failed ? 'error' : 'info');
  return tally.sent ?? 0;
}

/**
 * The notices owed when this issuer mints a `retire-root` token for the email identity `sub` (the asker). The account
 * is the one the chain says `sub` is in, never the commitment's word: the commitment's root and epoch must be that
 * account's (else the contract will refuse the token and nobody is told). The date is `now + retire_delay_ms`: nothing
 * is on chain yet. Never throws.
 */
async function noticeOnIssue(ctx: Ctx, scopeId: string, sub: string, removal: { rootIk: string; epoch: number }, appId: string): Promise<void> {
  const { deps } = ctx;
  try {
    const delay = await deps.chain.retireDelayMs();
    if (delay === null) return;
    const account = await deps.chain.accountOnBoth(scopeId, EMAIL_PROVIDER, sub);
    if (!account || account.retirement) return;
    const own = toHex(identityKey(scopeId, EMAIL_PROVIDER, sub));
    const rootKey = toHex(identityKey(scopeId, account.root.provider, account.root.sub));
    if (rootKey !== removal.rootIk || account.epoch !== removal.epoch || !account.members.some((m) => m.key === own && m.active)) return;
    await noticeMembers(ctx, account, own, { scopeId, rootKey, epoch: account.epoch, requestedAtMs: 0, effectiveAtMs: deps.now() + delay }, delay, appId);
  } catch {
    log({ event: 'removal_notice', requestId: ctx.requestId, endpoint: ctx.endpoint, outcome: 'error', code: 'chain', scopeId }, 'error');
  }
}

/** The passkey `sub` of a root: 64 lowercase hex characters (the hash of its key). */
const PASSKEY_SUB_RE = /^[0-9a-f]{64}$/u;

/**
 * POST /v1/email/removal-notice `{scopeId, rootSub}`: the API's word that it relayed a `retire_root` for the wallet
 * whose root is the passkey `rootSub` in `scopeId`. No browser calls it and it carries no secret: it is reached only
 * through the API Worker's service binding (a request with a client address came from outside and is answered as an
 * unknown path), and what it does is decided by the chain alone. On a contract before layout v7 it is an unknown
 * path too. `202 {sent}`: how many notices were sent now.
 */
export async function handleRemovalNotice(request: Request, ctx: Ctx): Promise<Response> {
  const { deps } = ctx;
  if (rawIp(request) !== null || request.headers.get('origin') !== null) return fail(ctx, 404, 'not_found', 'Not found');
  const delay = await deps.chain.retireDelayMs();
  if (delay === null) return fail(ctx, 404, 'not_found', 'Not found');
  const parsed = await readJson(request, MAX_BODY);
  if (!parsed.ok) return fail(ctx, parsed.status, 'bad_request', parsed.message);
  const b = parsed.body;
  if (!isObj(b) || !onlyKeys(b, ['scopeId', 'rootSub']) || !isScopeId(b.scopeId) || typeof b.rootSub !== 'string' || !PASSKEY_SUB_RE.test(b.rootSub)) return fail(ctx, 400, 'bad_request', 'Body must be {scopeId, rootSub}');
  const hit = await limiter(deps, 'removal-notice').hit(REMOVAL_NOTICE_LIMITS, deps.now());
  if (!hit.ok) return tooMany(ctx, hit.retryAfterMs);
  const scopeId = b.scopeId;
  const root = { provider: PASSKEY_PROVIDER, sub: b.rootSub };
  // The request may not be final on both providers the moment the API's relay answers: read again a few times.
  let account: AccountView | null = null;
  for (let i = 0; i < removalNoticeTiming.attempts; i++) {
    if (i > 0) await sleep(removalNoticeTiming.retryWaitMs);
    try {
      account = await deps.chain.accountOnBoth(scopeId, root.provider, root.sub);
    } catch (err) {
      if (!(err instanceof ChainUnavailable) || i === removalNoticeTiming.attempts - 1) throw err;
      continue;
    }
    if (account?.retirement) break;
  }
  const removal = account?.retirement;
  // Nothing to tell: no such wallet, no removal waiting (never asked, cancelled, or already in force).
  if (!account || !removal || removal.inForce || account.root.provider !== root.provider || account.root.sub !== root.sub) return ok(ctx, 202, { sent: 0 }, { scopeId });
  const rootKey = toHex(identityKey(scopeId, root.provider, root.sub));
  // The epoch the request was made at: the request itself moved it by one.
  const sent = await noticeMembers(ctx, account, removal.requestedBy, { scopeId, rootKey, epoch: Math.max(0, account.epoch - 1), requestedAtMs: removal.requestedAtMs, effectiveAtMs: removal.effectiveAtMs }, delay, undefined);
  return ok(ctx, 202, { sent }, { scopeId });
}

/** The passkey provider's name (layouts.ts), exported here too for the removal notices' tests. */
export { PASSKEY_PROVIDER };

// ---- start ----

/** `signup_backup` where the app (or the API's `PASSKEYS`) doesn't take a passkey sign-up's backup (D1034). */
export const SIGNUP_BACKUP_DISABLED = 'signup_backup_disabled';
const SIGNUP_BACKUP_DISABLED_MESSAGE = 'A backup at sign-up is not turned on for this app';

export async function handleStart(request: Request, ctx: Ctx): Promise<Response> {
  const { deps } = ctx;
  const parsed = await readJson(request, MAX_BODY);
  if (!parsed.ok) return fail(ctx, parsed.status, 'bad_request', parsed.message);
  const b = parsed.body;
  if (!isObj(b) || !onlyKeys(b, ['pk', 'email', 'purpose', 'commitment'], ['deviceTicket', 'unlockToken'])) return fail(ctx, 400, 'bad_request', 'Body must be {pk, email, purpose, commitment, deviceTicket?, unlockToken?}');
  // The requester pays first: its IP subject's limits count before anything else.
  const limited = await ipLimit(ctx, request, ctx.limits.ipStart);
  if (limited) return limited;
  if (typeof b.email !== 'string' || b.email.length > 1024) return fail(ctx, 400, 'invalid_email', 'Not a valid email address');
  const r = normalizeEmail(b.email);
  if (!r.ok) return fail(ctx, 400, 'invalid_email', 'Not a valid email address');
  const now = deps.now();
  const keys = await deps.keys();
  const mbx = await mailboxKey(keys, r.mailbox);
  const addrKey = await suppressionKey(keys, r.email);
  const box = mailboxLimiter(deps, mbx);
  // The owner's proof, checked before the prefix limits (abuse review M2): a device ticket for this exact address (D198),
  // or a mailed unlock token. A valid one never waits on a pool an attacker fills cheaply: it skips the prefix limits,
  // the app's quota, the domain cap and the general budget pool. An invalid one is ignored, never an error.
  const ticket = await readDeviceTicket(keys, b.deviceTicket, addrKey, now);
  // A grant counts only once its holder pressed the support page's button, and only for the exact address (D866).
  // When both come (a returning browser with a pressed unlock), an active grant for this address decides: the ticket's
  // own slot is what a locked owner has already used up, and the grant is what staff sent for that (D866 review).
  const grantHash = typeof b.unlockToken === 'string' && UNLOCK_TOKEN_RE.test(b.unlockToken) ? tokenHash(b.unlockToken) : null;
  const grantClaim: OwnerClaim | null = grantHash ? { kind: 'grant', hash: grantHash, addrKey } : null;
  const ticketClaim: OwnerClaim | null = ticket ? { kind: 'ticket', id: ticket.id, addrKey, issuedAtMs: ticket.issuedAtMs, untagged: r.email === r.mailbox } : null;
  const grantOk = grantClaim !== null && (await box.checkOwner(grantClaim, now));
  const claim: OwnerClaim | null = grantOk ? grantClaim : ticketClaim;
  const claimOk = grantOk || (ticketClaim !== null && (await box.checkOwner(ticketClaim, now)));
  if (!claimOk) {
    const agg = await aggregateLimits(ctx, request);
    if (agg) return agg;
  }
  const gate = await emailApp(ctx, b.pk);
  if (!gate.ok) return gate.response;
  const { app } = gate;
  if (b.purpose === 'auto_link') return fail(ctx, 400, 'bad_request', 'auto_link codes are started by google-match');
  const c = commitmentNonce(deps.env.SIGNER_ACCOUNT, b.purpose, b.commitment, now, maxSessionMs(deps.env));
  if (!c.ok) return fail(ctx, 400, 'bad_request', c.message);
  if (c.value.scopeId !== app.scopeId) return fail(ctx, 400, 'scope_mismatch', 'The commitment is for another app’s scope');
  // The backup chosen at a passkey's sign-up (D1034) only where the API would take that sign-up: its `PASSKEYS` on and
  // the app naming `passkey` (`signupBackupOn`; absent from an older API: off). Before the mailbox's and app's limits.
  if (c.value.purpose === 'signup_backup' && app.signupBackupOn !== true) return fail(ctx, 403, SIGNUP_BACKUP_DISABLED, SIGNUP_BACKUP_DISABLED_MESSAGE);
  // A code that removes a passkey, or cancels its removal, exists only where the contract has those two methods
  // (layout v7: `get_config` then lists `retire_delay_ms`, read here from the 60 s cache). On an older contract the
  // answer is the one an unknown action has always had, before any limit is counted or anything is mailed.
  if (c.value.removal && (await deps.chain.retireDelayMs()) === null) return fail(ctx, 400, 'bad_request', MALFORMED_LINK_CHANGE);
  if (isDisposableDomain(r.domain)) return fail(ctx, 400, 'email_domain_not_allowed', 'Addresses on this domain can’t be used to sign in');

  const ip = requesterKey(ipOf(request));
  const expiresAtMs = now + CHALLENGE_TTL_MS;
  // A suppressed address takes exactly the same path, limits counted and never refunded, so no limiter answer tells it
  // apart (D198); only the provider call is skipped, and its challenge holds no address and no code.
  const suppressed = await isSuppressed(deps, addrKey);
  const dKey = await domainSubject(deps, r.domain);
  const share = shareOf(ctx, app);

  // 1. The mailbox (one atomic call): locks, live challenges, the day's challenge cap, the first code's limits (an
  // owner's: its ticket's allowance; a grant is used up here and given back if the start fails later).
  const adm = await box.admit(ip, expiresAtMs, true, now, claimOk ? claim : null, ctx.limits.mailbox);
  if (!adm.ok) return tryLater(ctx, adm.reason);
  const owner = adm.owner;
  // The unlock's one start (D866): when it was used, by a pseudonymous mailbox key prefix (never the address or token).
  if (owner?.kind === 'grant') log({ event: 'unlock_grant_used', requestId: ctx.requestId, endpoint: ctx.endpoint, outcome: 'ok', subject: mbx.slice(0, 12) }, 'warn');
  const undoMailbox = async (alsoLive: boolean) => {
    if (adm.send) await box.refund(adm.send);
    await box.unadmit(adm.created, alsoLive ? expiresAtMs : null, now, owner);
  };
  // 2. The recipient domain's day (an owner's start skips it).
  const dom = await reserveDomain(ctx, dKey, request, now, owner !== null);
  if (!dom.ok) {
    await undoMailbox(true);
    return tryLater(ctx, 'domain');
  }
  // 3. The partner's quota, only for a start every requester-side limit accepted (an owner's start skips it).
  const appLimits = appStartLimits(app);
  const appLimit = owner ? ({ ok: true } as const) : await limiter(deps, `app:${app.id}`).hit(appLimits, now);
  if (!appLimit.ok) {
    await undoMailbox(true);
    await releaseDomain(deps, dKey, dom.r);
    log({ event: 'limit', requestId: ctx.requestId, endpoint: ctx.endpoint, appId: app.id, limit: appLimit.limit });
    countRefusal(deps, app.id, appLimit.limit);
    return tooMany(ctx, appLimit.retryAfterMs);
  }
  const undoApp = async () => {
    if (!owner) await limiter(deps, `app:${app.id}`).unhit(appLimits, now);
  };
  // 4. The global budget: the owner pool for an owner's start, else the app's share of the general pool.
  const budget = await reserveBudget(ctx, app.id, share, ownerBudgetKind(owner, now));
  if (!budget) {
    await undoMailbox(true);
    await releaseDomain(deps, dKey, dom.r);
    await undoApp();
    return tooMany(ctx, 60_000);
  }

  const id = newChallengeId();
  const code = newCode();
  const rec: ChallengeRecord = {
    appId: app.id,
    appName: app.name,
    scopeId: app.scopeId,
    purpose: c.value.purpose,
    nonce: c.value.nonce,
    autoLink: null,
    ...(c.value.action ? { action: c.value.action } : {}),
    ...(c.value.action === RETIRE_ROOT_ACTION && c.value.removal ? { removal: { rootIk: c.value.removal.rootIk, epoch: c.value.removal.epoch } } : {}),
    seal: c.value.session ? { sessionPublicKey: [...c.value.session.sessionPublicKey], expiresAtMs: c.value.session.expiresAtMs } : null,
    silent: suppressed,
    emailEnc: suppressed ? '' : await encryptEmail(id, r.email),
    mailboxKey: mbx,
    domainKey: dKey,
    owner,
    budgetShare: share,
    domainRes: dom.r ? [dom.r] : [],
    // A suppressed challenge's MAC is of a random value nobody holds: every code is wrong.
    codeMac: await codeMac(keys, id.id, suppressed ? randomId() : code),
    attempts: 0,
    createdAtMs: now,
    expiresAtMs,
    lastSentAtMs: now,
    resends: 0,
  };
  if (!(await challengeStub(deps, id.name).create(rec))) {
    await undoMailbox(true);
    await releaseDomain(deps, dKey, dom.r);
    await undoApp();
    await limiter(deps, 'global').refund(budget);
    return fail(ctx, 500, 'internal', 'Could not start the challenge');
  }
  if (!suppressed) {
    deps.waitUntil(
      deliver(ctx, rec, r.email, code, async () => {
        // The challenge stays (a resend may still deliver), but its first code's places are taken back.
        await undoMailbox(false);
        await releaseDomain(deps, dKey, dom.r);
        if (dom.r) await challengeStub(deps, id.name).forgetDomain(dom.r);
        await limiter(deps, 'global').refund(budget);
      }),
    );
  } else log({ event: 'code_mail', requestId: ctx.requestId, endpoint: ctx.endpoint, outcome: 'suppressed', code: 'suppressed', appId: app.id, purpose: rec.purpose });
  return ok(ctx, 202, { challengeId: id.id, expiresAtMs, resendAfterMs: now + RESEND_SPACING_MS }, { appId: app.id, purpose: rec.purpose });
}

// ---- resend ----

export async function handleResend(request: Request, ctx: Ctx): Promise<Response> {
  const { deps } = ctx;
  const parsed = await readJson(request, MAX_BODY);
  if (!parsed.ok) return fail(ctx, parsed.status, 'bad_request', parsed.message);
  const b = parsed.body;
  const cid = isObj(b) && onlyKeys(b, ['challengeId']) ? parseChallengeId(b.challengeId) : null;
  if (!cid) return fail(ctx, 400, 'bad_request', 'Body must be {challengeId}');
  const limited = await ipLimit(ctx, request, ctx.limits.ipResend);
  if (limited) return limited;
  const now = deps.now();
  const stub = challengeStub(deps, cid.name);
  const gone = () => fail(ctx, 410, 'challenge_expired', 'The code expired, was used or ran out of attempts: start again');
  const st = await stub.peek(now);
  if (!st) return gone();
  if (st.send.result === 'limit') return fail(ctx, 429, 'resend_limit', 'No more codes for this challenge: start again');
  if (st.send.result === 'too_soon') return fail(ctx, 429, 'rate_limited', 'Wait before asking for another code', { resendAfterMs: now + st.send.retryAfterMs }, retryHeader(st.send.retryAfterMs));
  // A Hana Home code is mailed only while its route still stands (the exit removed, the scope gone: nothing is sent).
  const home = isHomePurpose(st.purpose);
  if (home) {
    const route = await homeAudience(ctx, st.purpose as HomePurpose, st.scopeId);
    if (!route.ok) return route.response;
  }
  // A Home removal code (D1046) is mailed again only while the wallet still stands as it did when the code was asked.
  const homeRetire = fromHomeRetire(st);
  if (homeRetire) {
    const refused = await homeRetireStands(ctx, cid, st);
    if (refused) return refused;
  }
  // Reserved before the code changes, in the order start uses; a silent (suppressed) challenge takes the same path.
  const box = mailboxLimiter(deps, st.mailboxKey);
  const res = await box.reserveSend(requesterKey(ipOf(request)), now, st.owner, ctx.limits.mailbox);
  if (!res.ok) return tryLater(ctx, res.reason);
  const send = res.reservation;
  // What the challenge's owner proof counts as now (a ticket revoked since counts as nothing), for every later step.
  const isOwner = res.owner !== null;
  const dom = await reserveDomain(ctx, st.domainKey, request, now, isOwner);
  if (!dom.ok) {
    await box.refund(send);
    return tryLater(ctx, 'domain');
  }
  const budget = home || homeRetire ? await homeBudget(ctx, box) : await reserveBudget(ctx, st.appId, st.budgetShare, isOwner ? ownerBudgetKind(st.owner, now) : 'user');
  if (!budget) {
    await box.refund(send);
    await releaseDomain(deps, st.domainKey, dom.r);
    return tooMany(ctx, 60_000);
  }
  const undoAll = async () => {
    await box.refund(send);
    await releaseDomain(deps, st.domainKey, dom.r);
    await limiter(deps, 'global').refund(budget);
  };
  const keys = await deps.keys();
  const code = newCode();
  const r = await stub.newCode(await codeMac(keys, cid.id, code), now, dom.r);
  if (r.result !== 'ok') {
    await undoAll();
    if (r.result === 'gone') return gone();
    if (r.result === 'limit') return fail(ctx, 429, 'resend_limit', 'No more codes for this challenge: start again');
    return fail(ctx, 429, 'rate_limited', 'Wait before asking for another code', { resendAfterMs: now + r.retryAfterMs }, retryHeader(r.retryAfterMs));
  }
  if (!st.silent) {
    const to = await decryptEmail(cid, r.record.emailEnc);
    if (to === null) {
      await undoAll();
      return gone();
    }
    const previous = r.previous;
    deps.waitUntil(
      deliver(ctx, r.record, to, code, async () => {
        await undoAll();
        await stub.undoSend(previous, dom.r);
      }),
    );
  }
  return ok(ctx, 202, { challengeId: cid.id, expiresAtMs: r.record.expiresAtMs, resendAfterMs: now + RESEND_SPACING_MS }, { appId: r.record.appId, purpose: r.record.purpose });
}

// ---- verify ----

/**
 * These Google accounts, the latest first, judged with the address; `opens`: it opens a wallet here, or waits to be
 * linked; `waits`: it waits to be linked to another account than the address's own, and the email sign-in has no wallet and
 * waits for none itself. Two calls each and two for the address, every one made again when the first NEAR provider is down, and a request may make 50 outside calls:
 * so only the latest ten are read, 44 calls at worst. A request that ran out of calls would keep
 * the owner of an email wallet out for good. Nobody gets a second wallet through the rest: the check right before a login
 * is sent looks at every account, and refuses if it can't read them all.
 */
async function judgeGoogleAccounts({ deps, times }: Ctx, scopeId: string, known: readonly string[], emailSubValue: string): Promise<{ googleSub: string; judged: Judgement; opens: boolean; waits: boolean }[]> {
  if (known.length === 0) return [];
  const [email, ...accounts] = await timed(times, 'identities', () =>
    Promise.all([readSide(deps, times, scopeId, EMAIL_PROVIDER, emailSubValue), ...known.slice(0, MAX_GOOGLE_ACCOUNTS).map((sub) => readSide(deps, times, scopeId, 'google', sub))]),
  );
  const unopened = email.identity.status === 'own' && !email.identity.opened;
  return accounts.map((google) => {
    const pending = google.identity.status === 'pending';
    return { googleSub: google.sub, judged: judge(scopeId, google, email), opens: reaches(google.identity) || pending, waits: pending && unopened && rootIk(scopeId, google) !== email.identity.key };
  });
}

/** Reads G, E and their accounts and judges the case (spec "The four cases"). */
async function judgeChain({ deps, times }: Ctx, scopeId: string, googleSub: string, emailSubValue: string): Promise<Judgement> {
  const [google, email] = await timed(times, 'identities', () => Promise.all([readSide(deps, times, scopeId, 'google', googleSub), readSide(deps, times, scopeId, EMAIL_PROVIDER, emailSubValue)]));
  return judge(scopeId, google, email);
}

async function readSide(deps: Deps, times: Ctx['times'], scopeId: string, provider: string, sub: string): Promise<Side> {
  const [identity, account] = await Promise.all([deps.chain.identity(scopeId, provider, sub, times), deps.chain.account(scopeId, provider, sub, times)]);
  // The identity key each view reports must be the one computed here (as the API's `checkKey`): a lying or broken RPC
  // that answers another identity's key (a passkey root's, say) would otherwise steer the join the token commits to.
  // Fails closed (`near_unavailable`), nothing minted.
  if (identity.key !== toHex(identityKey(scopeId, provider, sub))) throw new ChainUnavailable('get_identity: another identity');
  return { sub, identity, account };
}

export async function handleVerify(request: Request, ctx: Ctx): Promise<Response> {
  const { deps } = ctx;
  const parsed = await readJson(request, MAX_BODY);
  if (!parsed.ok) return fail(ctx, parsed.status, 'bad_request', parsed.message);
  const b = parsed.body;
  const cid = isObj(b) && onlyKeys(b, ['challengeId', 'code']) ? parseChallengeId(b.challengeId) : null;
  if (!cid || !isObj(b) || typeof b.code !== 'string' || !CODE_RE.test(b.code)) return fail(ctx, 400, 'bad_request', 'Body must be {challengeId, code} with a 6-digit code');
  const limited = await ipLimit(ctx, request, ctx.limits.ipVerify);
  if (limited) return limited;
  const now = deps.now();
  const stub = challengeStub(deps, cid.name);
  const gone = () => fail(ctx, 410, 'challenge_expired', 'The code expired, was used or ran out of attempts: start again');
  const live = await stub.peek(now);
  if (!live) return gone();
  // A Hana Home challenge: its route is read before the code is compared, so a refusal (or a chain that can't be read)
  // never spends the single-use code; the token is minted on this reading.
  let homeRoute: TokenAudience | null = null;
  if (isHomePurpose(live.purpose)) {
    const route = await homeAudience(ctx, live.purpose, live.scopeId);
    if (!route.ok) return route.response;
    homeRoute = route.aud;
  }
  // A Home removal code (D1046): the wallet is read again, on both providers, before the code is compared, so a
  // refusal (or a chain that can't be read) never spends it; the token is minted on this reading.
  if (fromHomeRetire(live)) {
    const refused = await homeRetireStands(ctx, cid, live);
    if (refused) return refused;
  }
  // The check is reserved in the mailbox limiter before the code is compared (one atomic call), so concurrent guesses
  // can't all pass a lock check before any is counted; it is refunded when the code was right. The challenge counts
  // its own attempts atomically too.
  const ip = requesterKey(ipOf(request));
  const box = mailboxLimiter(deps, live.mailboxKey);
  const guess = await box.reserveGuess(ip, now, live.owner, ctx.limits.mailbox);
  if (!guess.ok) return tryLater(ctx, guess.reason);
  // A mailbox whose backstop tripped or that reached its ceiling is being guessed at: logged at error level, once per
  // trip, with a pseudonymous prefix of its key (an HMAC under K_rl, never the address) so staff can see targeted
  // mailboxes. Until the UTC day ends it answers "try again later" (D198).
  if (guess.tripped) {
    log({ event: 'mailbox_guess_limit', requestId: ctx.requestId, endpoint: ctx.endpoint, outcome: 'error', code: guess.tripped, subject: live.mailboxKey.slice(0, 12) }, 'error');
    raiseAlert(deps, ctx.requestId, 'mailbox_guess_limit', guess.tripped, null, live.mailboxKey.slice(0, 12));
  }
  const keys = await deps.keys();
  const v = await stub.verify(await codeMac(keys, cid.id, b.code), now);
  if (v.result === 'gone') {
    await box.refundGuess(ip, guess.reservation, now, ctx.limits.mailbox);
    return gone();
  }
  if (v.result === 'wrong') {
    if (v.attemptsLeft === 0) await box.releaseLive(v.expiresAtMs, now);
    return fail(ctx, 400, 'code_invalid', 'Wrong code', { attemptsLeft: v.attemptsLeft });
  }
  // The code was right: the challenge is gone (single use). At most one token is minted from it.
  const rec = v.record;
  // The app is looked up beside the counts below: a read only, and its answer or its failure counts after them, as when
  // it was read after. Hana Home's codes have no app.
  const lookUp = () => settled(timed(ctx.times, 'app', () => appById(deps.env.API, rec.appId)));
  const appRead = isHomePurpose(rec.purpose) || fromHomeRetire(rec) ? null : lookUp();
  await box.refundGuess(ip, guess.reservation, now, ctx.limits.mailbox);
  await box.releaseLive(rec.expiresAtMs, now);
  // The mailbox now counts as returning for Hana Home's reserve (a time only, in its own object).
  await box.noteVerified(now);
  // A verified login at a capped domain gives its mails' places back and raises the domain's cap (abuse review M1).
  if (rec.domainKey) await limiter(deps, `dom:${rec.domainKey}`).domainVerified(rec.domainRes, rec.mailboxKey, now);
  // Hana Home's challenges (handleHomeStart): no app, no device ticket, no directory row, no case B.
  if (isHomePurpose(rec.purpose) && homeRoute) return homeVerified(ctx, cid, rec, rec.purpose, homeRoute);
  // Passport Home's removal code (D1046): no app either; one token, marked as Home's.
  if (fromHomeRetire(rec)) return homeRetireVerified(ctx, cid, rec);
  const app = valueOf(await (appRead ?? lookUp()));
  // A link that a Google sign-in of an app without email login started needs its code read here, whatever the app's own
  // methods are: it joins that Google sign-in to the wallet and signs nobody in with email. Only while the check is on.
  const linkOnly = rec.purpose === 'auto_link' && rec.autoLink?.emailOff === true && app?.oneWallet?.on === true;
  if (!app?.active || !(app.emailOn || linkOnly) || app.scopeId !== rec.scopeId) return fail(ctx, 403, 'email_not_enabled', 'Email login is not enabled for this app');
  // Checked again at minting (D1034): a switch turned off since `start` mints nothing and mails no notice.
  if (rec.purpose === 'signup_backup' && app.signupBackupOn !== true) return fail(ctx, 403, SIGNUP_BACKUP_DISABLED, SIGNUP_BACKUP_DISABLED_MESSAGE);
  const email = await decryptEmail(cid, rec.emailEnc);
  if (email === null) return gone();
  const sub = await emailSub(keys.sub, email);
  // Proof that this browser read a code at this exact address: the owner's way past a code drain (D198). Registered in
  // the mailbox object: at most 5 live per address, a newer one revoking the oldest.
  const addrKey = await suppressionKey(keys, email);
  const issued = await issueDeviceTicket(keys, addrKey, now);
  // Whose Google sign-in showed this address, and what NEAR says of it (reads only), beside that write; judged below.
  const oneWalletOn = app.oneWallet?.on === true;
  const { DB: db } = deps.env;
  const googleRead =
    rec.purpose === 'session' || (rec.purpose === 'signup_backup' && oneWalletOn)
      ? settled(
          // While the wallet check is on, an account counts however long ago it was and in whichever app: a wallet doesn't
          // go away, so the address still leads to it. Otherwise the match records decide, with their 180 days. Nobody
          // known: nothing is read on NEAR.
          timed(ctx.times, 'hint', () => (oneWalletOn ? googleAccountsAt(db, sub) : hintedAccounts(db, rec.scopeId, sub, now))).then((known) => judgeGoogleAccounts(ctx, rec.scopeId, known, sub)),
        )
      : null;
  // Every other code needs `unrecorded_wallets`, read anew; and case A's link its judgement (D133: read at minting).
  const linkRead = rec.purpose === 'auto_link' ? settled(judgeChain(ctx, rec.scopeId, rec.autoLink!.googleSub, sub)) : null;
  const unrecordedRead = rec.purpose === 'session' ? null : settled(timed(ctx.times, 'config', () => deps.chain.unrecordedWallets(ctx.times)));
  await box.registerTicket(addrKey, issued.id, issued.issuedAtMs, now);
  const owner = issued.ticket;
  // The user directory (D269): every answer below that carries a 200 proved control of this address for this app and
  // scope (case B included: no token, but the code was right), so each records the email identity, after the answer
  // (waitUntil) and never failing or slowing it. Refusals (`409 links_unavailable`, `409 link_refused`) and errors
  // record nothing.
  const recorded = (res: Response): Response => {
    recordUserEmailLater(deps.env.DB, deps.waitUntil, { provider: 'email', sub, email, emailVerified: true, hosted: null, appId: app.id, scopeId: rec.scopeId, nowMs: now });
    // And which identity key this `sub` is in this scope: the one way a removal notice finds an email sign-in from
    // the key the chain lists (removal notices, below).
    recordIdentityKeyLater(deps, rec.scopeId, sub, now);
    return res;
  };

  if (rec.purpose === 'session') {
    // Case B lookup: a Google account that showed this address as its own, verified, has the wallet here.
    const accounts = valueOf(await googleRead!);
    const caseB: string[] = [];
    let googleWallet = false;
    // D1061: a Google identity that is a backup of a wallet made with a passkey: never linkable (decide.ts), so no
    // ticket for it; the answer says `root: 'passkey'` so the window draws that wallet's own sentence.
    let passkeyRoot = false;
    for (const { googleSub, judged: j } of accounts) {
      if (j.decision === 'case_b') {
        googleWallet = true;
        if (j.linkable) caseB.push(googleSub);
        if (j.root === 'passkey') passkeyRoot = true;
      }
    }
    if (googleWallet) {
      // No session token for the identity without a wallet (D122, tokens review L1): "no case D" holds on the server.
      // The popup continues with Google; a ticket, bound to this address and to the hinted Google identities, lets
      // that Google step join the email identity.
      let linkTicket: string | undefined;
      if (caseB.length > 0) {
        linkTicket = randomId();
        const t: TicketRecord = { appId: app.id, scopeId: rec.scopeId, sub, googleSubs: caseB, expiresAtMs: now + LINK_TICKET_TTL_MS };
        if (!(await challengeStub(deps, ticketName(linkTicket)).putTicket(t))) linkTicket = undefined;
      }
      // With the ticket goes this address's `sub` (a pseudonym, never the address): the vault signs the case-B link
      // only for a link token of this `sub`, so it needs this popup's own email step (D139, D256).
      // `root` only when no hinted wallet takes the link: with a ticket the window offers "Link and continue", which the
      // passkey wallet's sentence must never sit beside.
      return recorded(ok(ctx, 200, { googleWallet: true, deviceTicket: owner, ...(linkTicket ? { linkTicket, sub } : {}), ...(passkeyRoot && caseB.length === 0 ? { root: 'passkey' } : {}) }, { appId: app.id, purpose: rec.purpose, decision: 'case_b' }));
    }
    // The Google account at this address waits to be linked to a wallet, which the address will then open: no token, or it
    // would open a second one meanwhile. An email sign-in that waits itself still gets its token: it opens nothing (the API
    // and the contract refuse it), and it is what the window needs to offer "cancel this link".
    if (oneWalletOn && accounts.some((a) => a.waits)) return fail(ctx, 409, 'link_pending', 'The Google sign-in with this address waits to be linked to a wallet');
    const { token: idToken } = await mint(ctx, app, scopeAudience(rec.scopeId), sub, rec.nonce!, 'session');
    // The login address, sealed for the session the challenge was started for (D438); none for a record from before.
    const sealed = rec.seal ? await sealedFor(ctx, app.id, { sessionPublicKey: Uint8Array.from(rec.seal.sessionPublicKey), expiresAtMs: rec.seal.expiresAtMs }, email, 'email') : {};
    return recorded(ok(ctx, 200, { idToken, googleWallet: false, deviceTicket: owner, ...sealed }, { appId: app.id, purpose: rec.purpose }));
  }

  if (valueOf(await unrecordedRead!)) return fail(ctx, 409, 'links_unavailable', 'Links wait until the owner accepts the wallets opened before v3');

  if (rec.purpose === 'auto_link') {
    // Case A, not Google-hosted, after the code (D195), on the chain as just read again.
    const a = rec.autoLink!;
    const j = valueOf(await linkRead!);
    if (j.decision !== 'case_a' || !j.join) return fail(ctx, 409, 'link_refused', 'The sign-in methods can no longer be linked', { decision: j.decision });
    const sessionIk = identityKey(rec.scopeId, 'google', a.googleSub);
    const nonce = nonceOf(autoLinkPreimage(deps.env.SIGNER_ACCOUNT, rec.scopeId, base64UrlDecode(a.sessionHash), sessionIk, { ...j.join, mode: 1 }));
    const { token: idToken } = await mint(ctx, app, scopeAudience(rec.scopeId), sub, nonce, 'auto_link');
    deps.waitUntil(notify(ctx, email, app.name, false, app.id, rec.budgetShare));
    return recorded(ok(ctx, 200, { idToken, googleWallet: false, decision: 'case_a', linkImmediate: true, deviceTicket: owner }, { appId: app.id, purpose: rec.purpose, decision: 'case_a' }));
  }

  // The backup chosen at a passkey's sign-up (D1034): the token's nonce is the `signup_backup` nonce the issuer
  // computed from the commitment, so it is usable only as that one sign-up's `linkJwt`. The address is told at
  // minting, as the automatic link's notice is (the Tech Lead's choice, 2026-12-11): the backup is active the moment
  // the sign-up lands, with no wait to cancel in. Only this verified address is mailed.
  if (rec.purpose === 'signup_backup') {
    // One wallet per person: a Google account at this address that opens a wallet here, or waits to be linked to one,
    // would leave the address with two. No token, so no such backup; the window says to use another address.
    if (googleRead && valueOf(await googleRead).some((x) => x.opens)) {
      return recorded(ok(ctx, 200, { googleWallet: true, deviceTicket: owner }, { appId: app.id, purpose: rec.purpose, decision: 'google_wallet' }));
    }
    const { token: idToken } = await mint(ctx, app, scopeAudience(rec.scopeId), sub, rec.nonce!, 'signup_backup');
    deps.waitUntil(notify(ctx, email, app.name, false, app.id, rec.budgetShare, 'passkey'));
    return recorded(ok(ctx, 200, { idToken, googleWallet: false, deviceTicket: owner }, { appId: app.id, purpose: rec.purpose }));
  }

  // A token that asks for a passkey's removal: the wallet's other active email sign-ins are told now, before the
  // token leaves the issuer, whatever is then done with it (it may be sent straight to the contract, where the API
  // sees nothing). Started before the mint and finished after the answer; it never fails or slows the answer.
  if (rec.purpose === 'link_change' && rec.action === RETIRE_ROOT_ACTION && rec.removal) deps.waitUntil(noticeOnIssue(ctx, rec.scopeId, sub, rec.removal, app.id));
  const { token: idToken } = await mint(ctx, app, scopeAudience(rec.scopeId), sub, rec.nonce!, rec.purpose);
  return recorded(ok(ctx, 200, { idToken, googleWallet: false, deviceTicket: owner }, { appId: app.id, purpose: rec.purpose }));
}

// ---- Hana Home ----

/**
 * What stands for the app in a Hana Home challenge (the budget's share, the daily counts, the issuance rows and the
 * logs): not an app id (`app_…`), so it can never be taken for one, and no app is read for it.
 */
export const HOME_ISSUER_APP = 'hana-home';
/** The name a Home challenge carries (its mails ignore it: they name Passport Home in their own words). */
const HOME_APP_NAME = BRAND.home;
/** The reserve part of Hana Home's mail (limits.ts HOME_RESERVE_SHARE): counted under its own name. */
export const HOME_RESERVE_APP = 'hana-home-returning';
/** A part of the daily budget, in mails: at least one, never more than the general pool. */
function shareOf_(ctx: Ctx, part: number): number {
  const budget = dailySendBudget(ctx.deps.env);
  return Math.max(1, Math.min(generalPool(budget), Math.floor(budget * part)));
}
const homeShare = (ctx: Ctx): number => shareOf_(ctx, HOME_BUDGET_SHARE);

/**
 * One Hana Home mail against the general pool (H10's review, D617 as amended): the open share first; once it is used up,
 * the reserve, only for a returning mailbox (one that verified a code within 30 days, read from its own object). A
 * flood of fresh addresses stops at the open share; users who already signed in somewhere still get their code. Reaching
 * half of either share raises `email_budget` (`app_50`, at most one mail a day) through reserveBudget.
 */
async function homeBudget(ctx: Ctx, box: ReturnType<typeof mailboxLimiter>): Promise<Reservation | null> {
  const open = await reserveBudget(ctx, HOME_ISSUER_APP, homeShare(ctx), 'user');
  if (open) return open;
  if (!(await box.returning(ctx.deps.now()))) return null;
  return reserveBudget(ctx, HOME_RESERVE_APP, shareOf_(ctx, HOME_RESERVE_SHARE), 'user');
}

/** Hana Home's identity token the issuer itself minted (`purpose = 'home'`, audience `hana-home`), checked as below. */
const IDENTITY_SKEW_S = 60;

/**
 * The check that a `derive` code is asked for by someone signed in to Hana Home as this address (H10's review): `token`
 * must be a JWS this issuer signed (a published key, RS256), with `iss` this issuer's, audience `hana-home`, not expired
 * (60 s of skew, as the API), its issuance row's purpose `home` (a derive's `hana-home` token or a scope's token is
 * refused), and `sub` the address's own. False on anything else; never throws on input.
 */
async function homeIdentityHolds(ctx: Ctx, token: unknown, email: string): Promise<boolean> {
  const { deps } = ctx;
  if (typeof token !== 'string' || token.length > 6000 || !token.startsWith('{')) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(token);
  } catch {
    return false;
  }
  if (!isObj(parsed) || typeof parsed.payload !== 'string' || !Array.isArray(parsed.signatures) || parsed.signatures.length < 1 || parsed.signatures.length > 3) return false;
  const payload = parsed.payload;
  let claims: Record<string, unknown>;
  try {
    const c: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(base64UrlDecode(payload)));
    if (!isObj(c)) return false;
    claims = c;
  } catch {
    return false;
  }
  const keys = await deps.publicKeys();
  let signed = false;
  for (const sig of parsed.signatures as unknown[]) {
    if (!isObj(sig) || typeof sig.protected !== 'string' || typeof sig.signature !== 'string') return false;
    let header: unknown;
    try {
      header = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(base64UrlDecode(sig.protected)));
    } catch {
      return false;
    }
    if (!isObj(header) || header.alg !== 'RS256' || typeof header.kid !== 'string') return false;
    const key = keys.find((k) => k.kid === header.kid);
    if (key && (await verifyRs256(key, utf8(`${sig.protected}.${payload}`), base64UrlDecode(sig.signature)))) signed = true;
  }
  if (!signed) return false;
  const nowS = Math.floor(deps.now() / 1000);
  if (claims.iss !== deps.env.EMAIL_ISS || claims.aud !== HOME_EMAIL_AUDIENCE || typeof claims.sub !== 'string' || typeof claims.jti !== 'string' || !Number.isSafeInteger(claims.exp) || (claims.exp as number) + IDENTITY_SKEW_S <= nowS) return false;
  if (claims.sub !== (await emailSub((await deps.keys()).sub, email))) return false;
  const row = await deps.env.DB.prepare('SELECT purpose FROM email_issuance WHERE jti = ?1').bind(claims.jti).first<{ purpose: string }>();
  return row?.purpose === 'home';
}

/**
 * The audience a Hana Home token gets, read from the chain alone (no app and no IssuerRpc read, D434: a suspended or
 * deleted app's users keep their route):
 * - the Home identity (`home`): `hana-home`, only while `("email", "hana-home")` is an exit client in force, since the API
 *   accepts a Home identity only then (and the council's emergency removal must stop it here too);
 * - one app's wallet (`home_session`): the scope's own email client `email:{scope}` while the chain lists it (the normal
 *   route, so the exit counter stays a signal of real exits), else `hana-home` while it is in force, for a registered
 *   scope that dropped its email client (the email exit); else nothing.
 */
async function homeAudience(ctx: Ctx, purpose: HomePurpose, scopeId: string): Promise<{ ok: true; aud: TokenAudience } | { ok: false; response: Response }> {
  const { chain } = ctx.deps;
  if (purpose === 'home') {
    if (await timed(ctx.times, 'config', () => chain.homeEmailExit(ctx.times))) return { ok: true, aud: HOME_AUDIENCE };
    return { ok: false, response: fail(ctx, 409, 'home_email_unavailable', `Email sign-in to ${BRAND.home} is not available`) };
  }
  const notCovered = () => ({ ok: false as const, response: fail(ctx, 409, 'not_covered', `${BRAND.home} can’t open a wallet of this scope with email`) });
  const scope = await timed(ctx.times, 'scope', () => chain.scope(scopeId, false, ctx.times));
  if (!scope) return notCovered();
  if (scope.clients.some(([p, a]) => p === EMAIL_PROVIDER && a === emailClientAud(scopeId))) return { ok: true, aud: scopeAudience(scopeId) };
  return (await timed(ctx.times, 'config', () => chain.homeEmailExit(ctx.times))) ? { ok: true, aud: HOME_AUDIENCE } : notCovered();
}

/** The one refusal of a Home removal code whose wallet doesn't stand as the request says (see `homeRetireGate`). */
export const HOME_RETIRE_REFUSED = 'retire_refused';

/**
 * Whether a challenge is Passport Home's removal code (D1046): started by `home/start` (`hana-home`, which is no app's
 * id) as a `link_change` code. Its shape is checked where it is used (`homeRetireStands`, `homeRetireVerified`): a
 * record under Home's name that isn't a whole removal code mints nothing.
 */
const fromHomeRetire = (rec: { appId: string; purpose: Purpose }): boolean => rec.appId === HOME_ISSUER_APP && rec.purpose === 'link_change';

/**
 * The gate of a Home removal code (D1046), the chain's alone (no app is read, as every Home code): the contract has
 * removals, the scope lists its own email client (the token's only audience: never `hana-home`), and the account the
 * email identity `sub` is in, read from both RPC providers (they must agree), is a passkey's with exactly the root and
 * epoch the request names, no removal waiting or in force, and this identity an ACTIVE member of it (a backup; never
 * the root). Null when it stands. Every way it doesn't is one answer, `409 retire_refused`, in one sentence: nothing
 * says which rule refused, so the route tells nobody whether an address is in a wallet (the caller has already shown
 * a live Passport Home sign-in of this very address). A chain that can't be read, or providers that differ, throw (502).
 */
async function homeRetireGate(ctx: Ctx, scopeId: string, sub: string, removal: { rootIk: string; epoch: number }): Promise<Response | null> {
  const { chain } = ctx.deps;
  const refused = (): Response => fail(ctx, 409, HOME_RETIRE_REFUSED, `${BRAND.home} can’t send a code to remove that passkey`);
  if ((await timed(ctx.times, 'config', () => chain.retireDelayMs(ctx.times))) === null) return refused();
  // Home's email sign-in itself must still be in force (`("email", "hana-home")` on the exit list): the council's
  // emergency removal of it (D483) stops this code and its mail as it stops every other Home code.
  if (!(await timed(ctx.times, 'config', () => chain.homeEmailExit(ctx.times)))) return refused();
  const scope = await timed(ctx.times, 'scope', () => chain.scope(scopeId, false, ctx.times));
  if (!scope?.clients.some(([p, a]) => p === EMAIL_PROVIDER && a === emailClientAud(scopeId))) return refused();
  const account = await timed(ctx.times, 'identities', () => chain.accountOnBoth(scopeId, EMAIL_PROVIDER, sub));
  if (!account || account.retirement || account.root.provider !== PASSKEY_PROVIDER) return refused();
  const own = toHex(identityKey(scopeId, EMAIL_PROVIDER, sub));
  const rootKey = toHex(identityKey(scopeId, account.root.provider, account.root.sub));
  if (rootKey !== removal.rootIk || rootKey === own || account.epoch !== removal.epoch) return refused();
  if (!account.members.some((m) => m.key === own && m.provider === EMAIL_PROVIDER && m.active)) return refused();
  return null;
}

/**
 * `homeRetireGate` for a live challenge (`resend`, and `verify` before the code is compared). A suppressed address's
 * challenge holds no address: it passes here, since nothing is ever mailed for it and every code is wrong.
 */
async function homeRetireStands(ctx: Ctx, cid: ChallengeId, live: { scopeId: string; silent: boolean; emailEnc: string; action?: string; removal?: { rootIk: string; epoch: number } }): Promise<Response | null> {
  const gone = (): Response => fail(ctx, 410, 'challenge_expired', 'The code expired, was used or ran out of attempts: start again');
  if (live.action !== RETIRE_ROOT_ACTION || !live.removal) return gone();
  if (live.silent) return null;
  const email = await decryptEmail(cid, live.emailEnc);
  if (email === null) return gone();
  return homeRetireGate(ctx, live.scopeId, await emailSub((await ctx.deps.keys()).sub, email), live.removal);
}

/**
 * A Home removal code that was right (handleVerify, after `homeRetireStands` read the wallet): one token of the
 * address's own `sub`, for the scope's own email client (`email:{scope}`, what the contract's `retire_root` takes),
 * with the `retire-root` nonce `home/start` computed, and a `jti` marked as Home's (`HOME_RETIRE_JTI_PREFIX`: the
 * API's Home route takes an email proof only with it, and no app flow mints it). The wallet's other email sign-ins
 * are told as the token leaves, as for an app's removal code. `{idToken}` only, as every Home code: no device ticket,
 * no directory row.
 */
async function homeRetireVerified(ctx: Ctx, cid: ChallengeId, rec: ChallengeRecord): Promise<Response> {
  const gone = (): Response => fail(ctx, 410, 'challenge_expired', 'The code expired, was used or ran out of attempts: start again');
  if (rec.action !== RETIRE_ROOT_ACTION || !rec.removal || typeof rec.nonce !== 'string') return gone();
  const email = await decryptEmail(cid, rec.emailEnc);
  if (email === null) return gone();
  const sub = await emailSub((await ctx.deps.keys()).sub, email);
  ctx.deps.waitUntil(noticeOnIssue(ctx, rec.scopeId, sub, rec.removal, HOME_ISSUER_APP));
  const { token: idToken } = await mint(ctx, { id: HOME_ISSUER_APP }, scopeAudience(rec.scopeId), sub, rec.nonce, 'link_change', `${HOME_RETIRE_JTI_PREFIX}${randomId(16)}`);
  return ok(ctx, 200, { idToken }, { appId: HOME_ISSUER_APP, purpose: rec.purpose });
}

/**
 * `POST /v1/email/home/start` (D463): Hana Home's email code, for its own sign-in (`kind: 'identity'`) or for opening
 * one app's wallet (`kind: 'derive'`). `{email, kind, commitment}` and nothing else: no publishable key (Hana Home is
 * for no app) and no nonce: the issuer computes it from the commitment's typed fields (commitment.ts
 * homeCommitmentNonce). The gate is the chain's (homeAudience), never an app's. Every requester-side and mailbox limit
 * of `start` applies, in its order: the IP's start windows, the aggregate prefixes, the mailbox, the recipient domain,
 * the general budget pool within Hana Home's share. There is no owner path (Hana Home keeps no device ticket) and no
 * partner quota (there is no partner). The code mail names the action and Hana Home, never an app. Enumeration-safe as
 * `start`: every valid address gets the same 202, a suppressed one included.
 */
export async function handleHomeStart(request: Request, ctx: Ctx): Promise<Response> {
  const { deps } = ctx;
  const parsed = await readJson(request, MAX_BODY);
  if (!parsed.ok) return fail(ctx, parsed.status, 'bad_request', parsed.message);
  const b = parsed.body;
  if (!isObj(b) || !onlyKeys(b, ['email', 'kind', 'commitment'], ['identity'])) return fail(ctx, 400, 'bad_request', 'Body must be {email, kind, commitment, identity?}');
  const IDENTITY_RULE = 'identity is required for kind derive and refused otherwise';
  const asksRetire = b.kind === HOME_RETIRE_KIND;
  // A derive code needs the caller's Hana Home sign-in (`identity`); the sign-in's own code takes none.
  if (!asksRetire && (b.kind === 'derive') !== (b.identity !== undefined)) return fail(ctx, 400, 'bad_request', IDENTITY_RULE);
  const limited = (await ipLimit(ctx, request, ctx.limits.ipStart)) ?? (await ipLimit(ctx, request, ctx.limits.ipHomeStart));
  if (limited) return limited;
  // A removal code (D1046) exists only where the contract has removals (layout v7: `get_config` lists
  // `retire_delay_ms`, read from the 60 s cache, after the requester's own limits counted). On an older contract
  // `retire` is the unknown kind it has always been, answered in the same words; a chain that can't be read answers 502.
  // The address and the body's shape come first, with no chain read (review of PR 366): a malformed `retire` body is
  // answered in the words an older contract's issuer has always used for it (an unknown kind; `identity` sent where
  // none is taken), whichever contract is deployed, so those answers never depend on the chain being readable.
  if (typeof b.email !== 'string' || b.email.length > 1024) return fail(ctx, 400, 'invalid_email', 'Not a valid email address');
  const r = normalizeEmail(b.email);
  if (!r.ok) return fail(ctx, 400, 'invalid_email', 'Not a valid email address');
  const now = deps.now();
  const parsedRetire = asksRetire ? parseHomeRetireCommitment(b.commitment) : null;
  if (asksRetire && (!parsedRetire?.ok || b.identity === undefined)) {
    if (b.identity !== undefined) return fail(ctx, 400, 'bad_request', IDENTITY_RULE);
    const unknown = homeCommitmentNonce(deps.env.SIGNER_ACCOUNT, b.kind, b.commitment, now);
    return fail(ctx, 400, 'bad_request', unknown.ok ? 'Malformed commitment' : unknown.message);
  }
  const retire = asksRetire && (await deps.chain.retireDelayMs()) !== null;
  if (asksRetire && !retire) return fail(ctx, 400, 'bad_request', IDENTITY_RULE);
  let c: { purpose: Purpose; scopeId: string | null; nonce: string };
  let removal: { rootIk: string; epoch: number } | null = null;
  /** A removal code only: the address's own `sub` (the actor), never logged. */
  let actorSub = '';
  if (retire && parsedRetire?.ok) {
    // Only someone signed in to Passport Home as this very address can have a removal code mailed to it.
    if (!(await homeIdentityHolds(ctx, b.identity, r.email))) return fail(ctx, 401, 'home_identity_invalid', `Sign in to ${BRAND.home} with this email first`);
    // The actor is this address's own email identity in that scope, computed here: never a key the page sent.
    actorSub = await emailSub((await deps.keys()).sub, r.email);
    const actorIk = toHex(identityKey(parsedRetire.value.scopeId, EMAIL_PROVIDER, actorSub));
    removal = { rootIk: parsedRetire.value.rootIk, epoch: parsedRetire.value.epoch };
    c = { purpose: 'link_change', scopeId: parsedRetire.value.scopeId, nonce: homeRetireNonce(deps.env.SIGNER_ACCOUNT, parsedRetire.value, actorIk) };
  } else {
    const checked = homeCommitmentNonce(deps.env.SIGNER_ACCOUNT, b.kind, b.commitment, now);
    if (!checked.ok) return fail(ctx, 400, 'bad_request', checked.message);
    // Only someone signed in to Hana Home as this very address can have a "open one of your wallets" code mailed to it.
    if (checked.value.purpose === 'home_session' && !(await homeIdentityHolds(ctx, b.identity, r.email))) return fail(ctx, 401, 'home_identity_invalid', `Sign in to ${BRAND.home} with this email first`);
    c = checked.value;
  }
  const agg = (await aggregateLimits(ctx, request)) ?? (await homeAggregateLimits(ctx, request));
  if (agg) return agg;
  if (removal) {
    // The gate is the chain's: this address is an active backup of that passkey's wallet, as both providers have it now.
    const refused = await homeRetireGate(ctx, c.scopeId ?? '', actorSub, removal);
    if (refused) return refused;
  } else {
    const route = await homeAudience(ctx, c.purpose as HomePurpose, c.scopeId ?? '');
    if (!route.ok) return route.response;
  }
  if (isDisposableDomain(r.domain)) return fail(ctx, 400, 'email_domain_not_allowed', 'Addresses on this domain can’t be used to sign in');

  const keys = await deps.keys();
  const mbx = await mailboxKey(keys, r.mailbox);
  const addrKey = await suppressionKey(keys, r.email);
  const box = mailboxLimiter(deps, mbx);
  const ip = requesterKey(ipOf(request));
  const expiresAtMs = now + CHALLENGE_TTL_MS;
  // As `start`: a suppressed address takes the same path, its limits counted, only the provider call skipped.
  const suppressed = await isSuppressed(deps, addrKey);
  const dKey = await domainSubject(deps, r.domain);
  const share = homeShare(ctx);

  // 1. The mailbox (one atomic call): locks, live challenges, the day's cap, the first code's limits. No owner claim.
  const adm = await box.admit(ip, expiresAtMs, true, now, null, ctx.limits.mailbox);
  if (!adm.ok) return tryLater(ctx, adm.reason);
  const undoMailbox = async (alsoLive: boolean) => {
    if (adm.send) await box.refund(adm.send);
    await box.unadmit(adm.created, alsoLive ? expiresAtMs : null, now, null);
  };
  // 2. The recipient domain's day.
  const dom = await reserveDomain(ctx, dKey, request, now, false);
  if (!dom.ok) {
    await undoMailbox(true);
    return tryLater(ctx, 'domain');
  }
  // 3. The global budget: the general pool, within Hana Home's open share, then its reserve for a returning mailbox.
  const budget = await homeBudget(ctx, box);
  if (!budget) {
    await undoMailbox(true);
    await releaseDomain(deps, dKey, dom.r);
    return tooMany(ctx, 60_000);
  }

  const id = newChallengeId();
  const code = newCode();
  const rec: ChallengeRecord = {
    appId: HOME_ISSUER_APP,
    // A removal code's mail names nothing (mail.ts: an empty name is no app), Passport Home's own codes ignore it.
    appName: removal ? '' : HOME_APP_NAME,
    scopeId: c.scopeId ?? '',
    purpose: c.purpose,
    nonce: c.nonce,
    autoLink: null,
    // A removal code: the declared action picks the mail's words (the removal's own, which name no app) and the
    // root and epoch the notices at minting are checked against.
    ...(removal ? { action: RETIRE_ROOT_ACTION, removal } : {}),
    seal: null,
    silent: suppressed,
    emailEnc: suppressed ? '' : await encryptEmail(id, r.email),
    mailboxKey: mbx,
    domainKey: dKey,
    owner: null,
    budgetShare: share,
    domainRes: dom.r ? [dom.r] : [],
    codeMac: await codeMac(keys, id.id, suppressed ? randomId() : code),
    attempts: 0,
    createdAtMs: now,
    expiresAtMs,
    lastSentAtMs: now,
    resends: 0,
  };
  if (!(await challengeStub(deps, id.name).create(rec))) {
    await undoMailbox(true);
    await releaseDomain(deps, dKey, dom.r);
    await limiter(deps, 'global').refund(budget);
    return fail(ctx, 500, 'internal', 'Could not start the challenge');
  }
  if (!suppressed) {
    deps.waitUntil(
      deliver(ctx, rec, r.email, code, async () => {
        await undoMailbox(false);
        await releaseDomain(deps, dKey, dom.r);
        if (dom.r) await challengeStub(deps, id.name).forgetDomain(dom.r);
        await limiter(deps, 'global').refund(budget);
      }),
    );
  } else log({ event: 'code_mail', requestId: ctx.requestId, endpoint: ctx.endpoint, outcome: 'suppressed', code: 'suppressed', appId: HOME_ISSUER_APP, purpose: rec.purpose });
  return ok(ctx, 202, { challengeId: id.id, expiresAtMs, resendAfterMs: now + RESEND_SPACING_MS }, { appId: HOME_ISSUER_APP, purpose: rec.purpose });
}

/**
 * A Hana Home challenge whose code was right (handleVerify), with the audience handleVerify read from the chain before
 * comparing the code (the scope may have dropped its email client since the code was sent, or the council removed the
 * email exit; a chain that can't be read then leaves the code unspent), then one token of the
 * address's own `sub` (the same as any email login's: `HMAC(K_sub, address)`, with no audience input) and the nonce the
 * start computed. `{idToken}` only: no device ticket (Hana Home keeps none, and a new one would push out one of the
 * user's devices'), no user-directory row (it is no app's login), no sealed address, no case B.
 */
async function homeVerified(ctx: Ctx, cid: ChallengeId, rec: ChallengeRecord, purpose: HomePurpose, aud: TokenAudience): Promise<Response> {
  const email = await decryptEmail(cid, rec.emailEnc);
  if (email === null) return fail(ctx, 410, 'challenge_expired', 'The code expired, was used or ran out of attempts: start again');
  const sub = await emailSub((await ctx.deps.keys()).sub, email);
  const { token: idToken } = await mint(ctx, { id: HOME_ISSUER_APP }, aud, sub, rec.nonce as string, purpose);
  return ok(ctx, 200, { idToken }, { appId: HOME_ISSUER_APP, purpose });
}

// ---- google-match ----

/** "a…@domain": what the popup shows of the address a case-A code goes to. */
export const maskEmail = (normalized: string): string => {
  const at = normalized.lastIndexOf('@');
  return `${normalized.slice(0, 1)}…${normalized.slice(at)}`;
};

/** What google-match and google-record establish before they act: the app, the session, the Google account. */
interface GoogleSignIn {
  app: IssuerApp;
  commitment: SessionCommitment;
  googleSub: string;
  info: UserInfo;
  now: number;
  /** The scope lists its email client on chain now, so an email token can be used there. */
  emailClient: boolean;
}

/**
 * google-match's and google-record's shared checks, in order: the per-IP limit, the app (`gate`), the session
 * commitment and its scope, the app's Google clients, the ID token (RS256 against Google's JWKS, iss, aud, exp) and
 * its nonce over the commitment, the access token's tokeninfo (its client and `sub` must be the ID token's) and
 * userinfo (the same `sub`). A token of another Google account is `google_account_mismatch` (D264). D979: `get_config`
 * and Google's public keys are read beside `get_scope`, and userinfo beside tokeninfo (after the ID token passed); each
 * answer is judged in the order above, so a failure gives the code it gave when the reads ran one after another.
 */
async function checkGoogleSignIn(
  ctx: Ctx,
  request: Request,
  b: Record<string, unknown>,
  accessToken: string,
  limits: readonly Limit[],
  /** Calls `onApp` once the app has passed, before it waits for anything on NEAR. */
  gate: (ctx: Ctx, pk: unknown, onApp: () => void) => Promise<{ ok: true; app: IssuerApp } | { ok: false; response: Response }>,
  /** The answer when everything holds but Google doesn't share the address; null: refused as any other missing address. */
  notShared: (app: IssuerApp) => Response | null = () => null,
): Promise<{ ok: true; value: GoogleSignIn } | { ok: false; response: Response }> {
  const { deps } = ctx;
  const refuse = (response: Response) => ({ ok: false as const, response });
  const limited = await ipLimit(ctx, request, limits);
  if (limited) return refuse(limited);
  // What the checks below read that takes nothing from the request: `get_config` (its shared clients; cached) and Google's
  // public keys (cached). Started as soon as the app has passed, so on an instance that holds neither they run beside
  // `get_scope`, also where the gate itself waits for that. An unknown key, or an app that is off, starts neither.
  const ahead: { shared: Promise<Settled<string[]>>; keys: ReturnType<Deps['google']['keysAhead']> }[] = [];
  const g = await gate(ctx, b.pk, () => void ahead.push({ shared: settled(timed(ctx.times, 'config', () => deps.chain.sharedGoogleClients(ctx.times))), keys: deps.google.keysAhead() }));
  if (!g.ok) return g;
  const { app } = g;
  const now = deps.now();
  const sc = parseSessionCommitment(b.commitment, now, maxSessionMs(deps.env));
  if (!sc.ok) return refuse(fail(ctx, 400, 'bad_request', sc.message));
  if (sc.value.scopeId !== app.scopeId) return refuse(fail(ctx, 400, 'scope_mismatch', 'The commitment is for another app’s scope'));

  // The app's Google clients: its scope's own (only its web client when it set one), shared ones when allowed.
  // `get_config`'s answer, or its failure, counts only when the scope allows shared login, as when it was read after.
  // `get_scope`'s failure is the answer first.
  const { shared: sharedRead, keys: keysRead } = ahead[0]!;
  const scope = await timed(ctx.times, 'scope', () => deps.chain.scope(app.scopeId, false, ctx.times));
  const own = (scope?.clients ?? []).filter(([p, a]) => p === 'google' && (app.googleWebClientId === null || a === app.googleWebClientId)).map(([, a]) => a);
  const audiences = [...own, ...(scope?.allowShared ? valueOf(await sharedRead) : [])];
  if (audiences.length === 0) return refuse(fail(ctx, 409, 'no_google_client', 'The app has no Google client'));

  const id = await timed(ctx.times, 'keys', () => deps.google.verifyIdToken(b.googleIdToken as string, audiences, keysRead));
  if (!id.ok) return refuse(fail(ctx, 400, 'google_token_invalid', 'The Google ID token is not valid for this app'));
  if (id.value.nonce !== sessionNonceOf(deps, sc.value)) return refuse(fail(ctx, 400, 'nonce_mismatch', 'The Google ID token nonce does not commit to this session'));
  // D979: tokeninfo and userinfo side by side, only once the ID token and its nonce passed (both take its `sub`).
  // Judged in the order they were asked: tokeninfo's outcome (an error thrown, a refusal) is the answer before
  // anything userinfo said, so userinfo's answer is used only when tokeninfo passed.
  const [tiRead, uiRead] = await Promise.all([
    settled(timed(ctx.times, 'tokeninfo', () => deps.google.checkAccessToken(accessToken, id.value.aud, id.value.sub))),
    settled(timed(ctx.times, 'userinfo', () => deps.google.userInfo(accessToken, id.value.sub))),
  ]);
  const ti = valueOf(tiRead);
  // Another Google account's token (the user picked another account on Google's permission screen): its own code,
  // so the popup can say so (D264).
  if (!ti.ok && ti.reason === 'tokeninfo_sub') return refuse(fail(ctx, 400, 'google_account_mismatch', 'The Google access token is another Google account’s'));
  if (!ti.ok) return refuse(fail(ctx, 400, 'google_token_invalid', 'The Google access token is not for this sign-in'));
  const ui = valueOf(uiRead);
  if (!ui.ok && ui.reason === 'userinfo_sub') return refuse(fail(ctx, 400, 'google_account_mismatch', 'The Google access token is another Google account’s'));
  const unshared = !ui.ok && ui.reason === EMAIL_NOT_SHARED ? notShared(app) : null;
  if (unshared) return refuse(unshared);
  if (!ui.ok) return refuse(fail(ctx, 400, 'google_token_invalid', 'Google did not return the account’s address'));
  const emailClient = scope?.clients.some(([p, a]) => p === EMAIL_PROVIDER && a === emailClientAud(app.scopeId)) === true;
  return { ok: true, value: { app, commitment: sc.value, googleSub: id.value.sub, info: ui.value, now, emailClient } };
}

/** The access token of a google-match or google-record body, or null when it is missing or oversized. */
const accessTokenOf = (b: Record<string, unknown>): string | null => (typeof b.accessToken === 'string' && b.accessToken.length > 0 && b.accessToken.length <= 4096 ? b.accessToken : null);

/**
 * The user directory's row for a checked Google sign-in (D269), after the answer and best effort
 * (directory.ts recordUserEmailLater): userinfo's address, whether Google verified it, and whether it is Google-hosted
 * (D158; false when unverified or not a valid address).
 */
function recordGoogleSignIn(ctx: Ctx, s: GoogleSignIn): void {
  const r = s.info.emailVerified ? normalizeEmail(s.info.email) : null;
  const hosted = r?.ok ? isGoogleHosted({ email: r.email, emailVerified: true, hd: s.info.hd }) : false;
  recordUserEmailLater(ctx.deps.env.DB, ctx.deps.waitUntil, {
    provider: 'google',
    sub: s.googleSub,
    email: s.info.email,
    emailVerified: s.info.emailVerified,
    hosted,
    appId: s.app.id,
    scopeId: s.app.scopeId,
    nowMs: s.now,
  });
}

/**
 * The access token is never revoked here (D265, amending D254): Google's revocation ends the user's whole grant to the
 * client, so the email consent would come back at every login, and on Hana's shared client it would cancel the grant
 * other apps of that client rely on (and two logins at once would revoke each other's token). The token is
 * email-scope only, expires within the hour, is never stored or logged, and reaches the issuer once per login through
 * a single-use relay slot. Once the checks pass, the Google identity's address goes to the user directory (D269).
 */
export async function handleGoogleMatch(request: Request, ctx: Ctx): Promise<Response> {
  const { deps } = ctx;
  const parsed = await readJson(request, MAX_BODY);
  if (!parsed.ok) return fail(ctx, parsed.status, 'bad_request', parsed.message);
  const b = parsed.body;
  if (!isObj(b) || !onlyKeys(b, ['pk', 'accessToken', 'googleIdToken', 'commitment', 'link'], ['linkTicket', 'confirmed'])) {
    return fail(ctx, 400, 'bad_request', 'Body must be {pk, accessToken, googleIdToken, commitment, linkTicket?, link, confirmed?}');
  }
  const accessToken = accessTokenOf(b);
  if (!accessToken || typeof b.googleIdToken !== 'string' || typeof b.link !== 'boolean' || (b.linkTicket !== undefined && !isId(b.linkTicket)) || (b.confirmed !== undefined && b.confirmed !== true)) {
    return fail(ctx, 400, 'bad_request', 'Malformed google-match request');
  }
  // D983: the gate's scope read may start beside the app lookup (after the per-IP limit, as the lookup does).
  // An address Google doesn't share is told as such only while the API refuses a new wallet without one. Otherwise it stays
  // the refusal it always was: the wallet page reads "no match" as leave to open a wallet.
  const checked = await checkGoogleSignIn(
    ctx,
    request,
    b,
    accessToken,
    IP_MATCH_LIMITS,
    (c, pk, onApp) => emailApp(c, pk, { earlyScope: true, emailOptional: true, onApp }),
    (a) => (a.oneWallet?.on === true ? ok(ctx, 200, { decision: 'none', googleHosted: false, linkable: false, check: 'unsure', address: 'not_shared' }, { appId: a.id, decision: 'none' }) : null),
  );
  if (!checked.ok) return checked.response;
  const { app, commitment: sc, googleSub, info, now, emailClient } = checked.value;
  // Written here, whatever becomes of the login: google-match runs before or beside it. "A refused or cancelled login is
  // never recorded" holds for google-record only, which the wallet page sends after a login that succeeded. One exception:
  // an issuer older than the wallet page refuses google-match in an app without email login, and the page then sends
  // google-record at once, beside the login.
  recordGoogleSignIn(ctx, checked.value);

  // Only a Google-verified address can match (D119); the address lives in this call (and the directory) only.
  const r = info.emailVerified ? normalizeEmail(info.email) : null;
  if (!r?.ok) return ok(ctx, 200, { decision: 'none', googleHosted: false, linkable: false, check: 'unsure', address: 'not_verified' }, { appId: app.id, decision: 'none' });
  const googleHosted = isGoogleHosted({ email: r.email, emailVerified: info.emailVerified, hd: info.hd });
  const keys = await deps.keys();
  const sub = await emailSub(keys.sub, r.email);
  // The address is stored for the wallet check (`google_addresses`), and the match record beside it for one more release,
  // so the version before can be deployed again, and because an email login goes by it until the check is on. In the same trip: the marks of the
  // email sign-in, which say whether it was just used here.
  // This write and the chain's judgement run side by side (neither reads what the other does); both are awaited
  // before any answer, and the write's failure is the answer before the judgement's, as when it came first.
  const { DB: db } = deps.env;
  const written = settled(
    timed(ctx.times, 'hint', () =>
      db.batch([
        db
          .prepare(
            'INSERT INTO email_hints (scope_id, email_sub, google_sub, hosted, updated_at_ms) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT (scope_id, email_sub, google_sub) DO UPDATE SET hosted = excluded.hosted, updated_at_ms = excluded.updated_at_ms',
          )
          .bind(app.scopeId, sub, googleSub, googleHosted ? 1 : 0, now),
        ...addressStatements(db, googleSub, sub, googleHosted, now),
        emailMarksStatement(db, app.scopeId, sub),
      ]),
    ),
  );
  // Where every wallet has a mark, no mark means the address has no other wallet here, and NEAR has nothing to add.
  // Not for a sign-in that comes from the email step (its ticket names a wallet), nor for the background match, whose
  // reads are also staff's check that the two views of the chain agree.
  if (app.oneWallet?.on === true && app.oneWallet.complete && b.link && b.linkTicket === undefined && valueOf(await written).at(-1)!.results.length === 0) {
    return ok(ctx, 200, { decision: 'none', googleHosted, linkable: false, check: 'clear', address: 'known', ...(await sealedGoogle(ctx, checked.value)) }, { appId: app.id, decision: 'none' });
  }
  // A link needs `unrecorded_wallets` too, read anew: asked for beside the judgement, waited for only if there is a link
  // to offer. Not for the background match, which offers none.
  const readUnrecorded = () => settled(timed(ctx.times, 'config', () => deps.chain.unrecordedWallets(ctx.times)));
  const unrecordedRead = b.link && emailClient ? readUnrecorded() : null;
  const judged = settled(judgeChain(ctx, app.scopeId, googleSub, sub));
  const marks = valueOf(await written).at(-1)!.results;
  const j = valueOf(await judged);
  // A ticket is single use: any google-match that presents it spends it. It counts only for this address and for one
  // of the Google identities the email step found (tokens review L2).
  let ticketValid = false;
  if (b.linkTicket !== undefined) {
    const t = await challengeStub(deps, ticketName(b.linkTicket)).takeTicket(app.id, now);
    ticketValid = !!t && t.scopeId === app.scopeId && t.sub === sub && t.googleSubs.includes(googleSub);
  }
  let linkable = j.linkable && emailClient;
  if (linkable && (j.decision === 'case_a' || j.decision === 'case_b') && valueOf(await (unrecordedRead ?? readUnrecorded()))) linkable = false;
  // Every answer from here carries the sealed address (D438), whatever the decision and the app's setting.
  const base = { decision: j.decision, googleHosted, linkable, check: j.joinsGoogle ? 'clear' : matchCheck(j.decision, marks, now), address: 'known', ...(await sealedGoogle(ctx, checked.value)) };
  const sessionHash = sha256(sessionPreimage(deps.env.SIGNER_ACCOUNT, sc));
  const sessionIk = identityKey(app.scopeId, 'google', googleSub);

  // D995 (sign-in step 4): `link: false` is the vault's background match of a sign-in that already went ahead to the
  // Google identity's own wallet (both NEAR providers said it has one). It gets the decision and the sealed address
  // and nothing else: no link token, no notice mail, and no code challenge (no mailbox slot is taken for a link that
  // will not be made). Everything above still ran: the directory row, the hint, the judgement.
  if (!b.link) {
    // `case_a` here means the issuer's chain reads say this Google identity has NO wallet while the vault's two
    // providers said it has: staff's signal that the two views of the chain disagree (docs/operations.md "Sign-in
    // step 4: the email match in the background"). Anyone who sends `link: false` for an identity in case A can cause
    // the line, so it is a signal to look, never a proof. Ids and the decision only.
    if (j.decision === 'case_a') log({ event: 'late_match_disagrees', requestId: ctx.requestId, endpoint: ctx.endpoint, outcome: 'ok', appId: app.id, decision: j.decision }, 'warn');
    return ok(ctx, 200, base, { appId: app.id, decision: j.decision });
  }

  // An app without email login never showed an email step, so its person is asked first: no token, no code and no mail
  // until the window sends `confirmed`, after "Link and continue".
  if (!app.emailOn && b.confirmed !== true) return ok(ctx, 200, base, { appId: app.id, decision: j.decision });

  if (j.decision === 'case_a' && linkable && j.join) {
    if (googleHosted) {
      const nonce = nonceOf(autoLinkPreimage(deps.env.SIGNER_ACCOUNT, app.scopeId, sessionHash, sessionIk, { ...j.join, mode: 1 }));
      const { token: emailToken } = await mint(ctx, app, scopeAudience(app.scopeId), sub, nonce, 'auto_link');
      deps.waitUntil(notify(ctx, r.email, app.name, false, app.id, shareOf(ctx, app)));
      return ok(ctx, 200, { ...base, emailToken, linkImmediate: true }, { appId: app.id, decision: j.decision });
    }
    // Not Google-hosted: a code to that address first (D195). The challenge is prepared here, where the verified
    // address is known; its first code goes out when the popup calls `resend` after "Link and continue".
    // Admitted like any challenge (the live cap, the requester's lock); a suppressed or limited mailbox gets none.
    const mbx = await mailboxKey(keys, r.mailbox);
    const expiresAtMs = now + CHALLENGE_TTL_MS;
    const adm = (await isSuppressed(deps, await suppressionKey(keys, r.email))) ? null : await mailboxLimiter(deps, mbx).admit(requesterKey(ipOf(request)), expiresAtMs, false, now, null, ctx.limits.mailbox);
    if (!adm?.ok) return ok(ctx, 200, base, { appId: app.id, decision: j.decision, code: 'challenge_unavailable' });
    const cid = newChallengeId();
    const rec: ChallengeRecord = {
      appId: app.id,
      appName: app.name,
      scopeId: app.scopeId,
      purpose: 'auto_link',
      nonce: null,
      autoLink: { googleSub, sessionHash: base64UrlEncode(sessionHash), ...(app.emailOn ? {} : { emailOff: true as const }) },
      seal: null,
      silent: false,
      emailEnc: await encryptEmail(cid, r.email),
      mailboxKey: mbx,
      domainKey: await domainSubject(deps, r.domain),
      owner: null,
      budgetShare: shareOf(ctx, app),
      domainRes: [],
      codeMac: null,
      attempts: 0,
      createdAtMs: now,
      expiresAtMs,
      lastSentAtMs: null,
      resends: 0,
    };
    if (!(await challengeStub(deps, cid.name).create(rec))) {
      await mailboxLimiter(deps, mbx).unadmit(adm.created, expiresAtMs, now);
      return fail(ctx, 500, 'internal', 'Could not prepare the challenge');
    }
    return ok(ctx, 200, { ...base, challenge: { challengeId: cid.id, expiresAtMs: rec.expiresAtMs, to: maskEmail(r.email) } }, { appId: app.id, decision: j.decision });
  }

  if (j.decision === 'case_b' && linkable && j.join && ticketValid) {
    const mode = googleHosted ? 1 : 0;
    const nonce = nonceOf(autoLinkPreimage(deps.env.SIGNER_ACCOUNT, app.scopeId, sessionHash, sessionIk, { ...j.join, mode }));
    const { token: emailToken } = await mint(ctx, app, scopeAudience(app.scopeId), sub, nonce, 'auto_link');
    deps.waitUntil(notify(ctx, r.email, app.name, !googleHosted, app.id, shareOf(ctx, app)));
    return ok(ctx, 200, { ...base, emailToken, linkImmediate: mode === 1 }, { appId: app.id, decision: j.decision });
  }
  return ok(ctx, 200, base, { appId: app.id, decision: j.decision });
}

const sessionNonceOf = (deps: Deps, c: SessionCommitment): string => nonceOf(sessionPreimage(deps.env.SIGNER_ACCOUNT, c));

// ---- google-record ----

/** google-record's gate: any active app (email login need not be on: D270 asks every Google login for the email). */
async function activeApp(ctx: Ctx, pk: unknown, onApp: () => void): Promise<{ ok: true; app: IssuerApp } | { ok: false; response: Response }> {
  if (!isPublishableKey(pk)) return { ok: false, response: fail(ctx, 401, 'invalid_key', 'Unknown publishable key') };
  const app = await timed(ctx.times, 'app', () => appByKey(ctx.deps.env.API, pk));
  if (!app) return { ok: false, response: fail(ctx, 401, 'invalid_key', 'Unknown publishable key') };
  if (!app.active) return { ok: false, response: fail(ctx, 403, 'app_suspended', 'The app is suspended') };
  onApp();
  return { ok: true, app };
}

/**
 * `POST /v1/email/google-record` (D269, D270): under token_first, a Google login of an app without email login sends
 * its access token here only to record the address in the user directory. The same authentication and checks as
 * google-match (checkGoogleSignIn: the ID token, its nonce over the session commitment, tokeninfo, userinfo) and the
 * same CORS (the vault's origin); its own per-IP limit (IP_RECORD_LIMITS). It answers `{accepted: true}`, with no
 * match data (no decision, no hint, no token; only `sealedEmail` for a Google-verified address, D438), then records
 * after the answer. The address is stored too (`google_addresses`): before the answer while the wallet check is on, because
 * the page may ask for a link right after it, else after the answer. Nothing is matched, minted or mailed; the access token is never revoked or stored (D265).
 */
export async function handleGoogleRecord(request: Request, ctx: Ctx): Promise<Response> {
  const parsed = await readJson(request, MAX_BODY);
  if (!parsed.ok) return fail(ctx, parsed.status, 'bad_request', parsed.message);
  const b = parsed.body;
  if (!isObj(b) || !onlyKeys(b, ['pk', 'accessToken', 'googleIdToken', 'commitment'])) return fail(ctx, 400, 'bad_request', 'Body must be {pk, accessToken, googleIdToken, commitment}');
  const accessToken = accessTokenOf(b);
  if (!accessToken || typeof b.googleIdToken !== 'string') return fail(ctx, 400, 'bad_request', 'Malformed google-record request');
  const checked = await checkGoogleSignIn(ctx, request, b, accessToken, IP_RECORD_LIMITS, activeApp);
  if (!checked.ok) return checked.response;
  recordGoogleSignIn(ctx, checked.value);
  const { info, googleSub, now, app } = checked.value;
  const store = async (): Promise<void> => {
    try {
      await storeAddress(ctx.deps, googleSub, info, now);
    } catch {
      log({ event: 'address_write_failed', requestId: ctx.requestId, endpoint: ctx.endpoint, outcome: 'error', appId: app.id }, 'warn');
    }
  };
  // Only the check needs the address this early; while it isn't on, nobody waits for the write.
  if (app.oneWallet?.on === true) await timed(ctx.times, 'hint', store);
  else ctx.deps.waitUntil(store());
  return ok(ctx, 200, { accepted: true, ...(await sealedGoogle(ctx, checked.value)) }, { appId: checked.value.app.id });
}

/**
 * Stores Google's own word about an account's address, as `google_addresses` keeps it: verified and valid, or nothing is
 * written. Anything else must leave what is known alone, or a token without the email permission could wipe it.
 */
async function storeAddress(deps: Deps, googleSub: string, info: UserInfo, askedAtMs: number): Promise<boolean> {
  const r = info.emailVerified ? normalizeEmail(info.email) : null;
  if (!r?.ok) return false;
  await deps.env.DB.batch(addressStatements(deps.env.DB, googleSub, await emailSub((await deps.keys()).sub, r.email), isGoogleHosted({ email: r.email, emailVerified: true, hd: info.hd }), askedAtMs));
  return true;
}

// ---- google-seen ----

/**
 * `POST /v1/email/google-seen` `{accessToken}`: the sign-in window's head start. Google's first answer reaches the window
 * a second before the wallet page signs in, so the address can be known by the time a new wallet needs it. Nobody waits
 * for this and nobody is told anything: once the shape and the limit pass the answer is always the same, and the work
 * runs after it. Google itself says whose token it is and for which client; only a client in force on chain as shared, or
 * one an app of ours set as its own, is believed. Past what all IPs together may ask, Google isn't asked. Nothing goes into the user directory: this person hasn't signed in yet.
 */
export async function handleGoogleSeen(request: Request, ctx: Ctx): Promise<Response> {
  const startedAtMs = ctx.deps.now();
  const parsed = await readJson(request, MAX_BODY);
  if (!parsed.ok) return fail(ctx, parsed.status, 'bad_request', parsed.message);
  const b = parsed.body;
  const accessToken = isObj(b) && onlyKeys(b, ['accessToken']) ? accessTokenOf(b) : null;
  if (!accessToken) return fail(ctx, 400, 'bad_request', 'Body must be {accessToken}');
  const limited = await ipLimit(ctx, request, IP_SEEN_LIMITS);
  if (limited) return limited;
  ctx.deps.waitUntil(googleSeen(ctx, accessToken, startedAtMs));
  return ok(ctx, 202, { accepted: true });
}

/** google-seen's work. Never throws; its own log line says how it ended in one word, and how long each step took. */
async function googleSeen(ctx: Ctx, accessToken: string, startedAtMs: number): Promise<void> {
  const { deps } = ctx;
  const done = (outcome: 'ok' | 'rejected' | 'error', decision: string): void =>
    log({ event: 'google_seen', requestId: ctx.requestId, endpoint: ctx.endpoint, outcome, decision, ...ctx.times?.fields() }, outcome === 'error' ? 'warn' : 'info');
  try {
    const all = await timed(ctx.times, 'limit', async () => limiter(deps, 'google-seen').hit(SEEN_LIMITS, deps.now()));
    if (!all.ok) {
      countRefusal(deps, null, all.limit);
      return done('rejected', 'limit');
    }
    // The shared clients take nothing from the request, so they are read (cached) beside Google's first answer.
    const sharedRead = settled(timed(ctx.times, 'config', () => deps.chain.sharedGoogleClients(ctx.times)));
    const owner = await timed(ctx.times, 'tokeninfo', () => deps.google.tokenOwner(accessToken));
    if (!owner.ok) return done('rejected', 'token');
    const { sub, aud } = owner.value;
    const shared = await sharedRead;
    if (!(shared.ok && shared.value.includes(aud)) && !(await timed(ctx.times, 'app', () => isGoogleClient(deps.env.API, aud)))) return done('rejected', 'client');
    const info = await timed(ctx.times, 'userinfo', () => deps.google.userInfo(accessToken, sub));
    if (!info.ok) return done('rejected', info.reason === EMAIL_NOT_SHARED ? 'not_shared' : 'account');
    const stored = await timed(ctx.times, 'hint', () => storeAddress(deps, sub, info.value, startedAtMs));
    done(stored ? 'ok' : 'rejected', stored ? 'stored' : 'not_verified');
  } catch {
    done('error', 'unavailable');
  }
}

// ---- one wallet per person: the API's private calls ----

/**
 * The three calls the API makes over its service binding, never a page: a request with a client address or an `Origin`
 * came from outside and is answered as an unknown path. No limit per IP (there is none) and none for the environment: a
 * refused check would refuse a person's wallet. What they do is in one-wallet.ts; the lines here log the scope and the
 * answer's own words only.
 */
const fromOutside = (request: Request): boolean => rawIp(request) !== null || request.headers.get('origin') !== null;

export async function handleWalletCheck(request: Request, ctx: Ctx): Promise<Response> {
  if (fromOutside(request)) return fail(ctx, 404, 'not_found', 'Not found');
  const parsed = await readJson(request, MAX_BODY);
  const req = parsed.ok ? parseWalletCheckRequest(parsed.body) : null;
  if (!req) return fail(ctx, 400, 'bad_request', 'Malformed wallet-check request');
  const answer = await walletCheck(ctx.deps, ctx.times, req);
  const code = answer.result === 'refused' ? answer.reason : answer.would;
  // A trial's line has its own word: its `identities` is how long the check would have waited for NEAR, had it decided.
  // `complete` and `google` say which kind of check it was, as each kind waits for something else.
  const kind = { complete: req.complete, google: req.marks.some((m) => m.provider === 'google') };
  return ok(ctx, 200, answer, { scopeId: req.scopeId, decision: req.mode === 'trial' ? 'trial' : answer.result, ...(code ? { code } : {}), ...kind });
}

export async function handleWalletResult(request: Request, ctx: Ctx): Promise<Response> {
  if (fromOutside(request)) return fail(ctx, 404, 'not_found', 'Not found');
  const parsed = await readJson(request, MAX_BODY);
  const req = parsed.ok ? parseWalletResultRequest(parsed.body) : null;
  if (!req) return fail(ctx, 400, 'bad_request', 'Malformed wallet-result request');
  await walletResult(ctx.deps, req);
  log({ event: 'request', requestId: ctx.requestId, endpoint: ctx.endpoint, outcome: 'ok', status: 204, scopeId: req.scopeId, decision: req.outcome });
  return respond(ctx, new Response(null, { status: 204 }));
}

export async function handleWalletImport(request: Request, ctx: Ctx): Promise<Response> {
  if (fromOutside(request)) return fail(ctx, 404, 'not_found', 'Not found');
  const parsed = await readJson(request, MAX_IMPORT_BODY);
  const req = parsed.ok ? parseWalletImportRequest(parsed.body) : null;
  if (!req) return fail(ctx, 400, 'bad_request', 'Malformed wallet-import request');
  const answer = await walletImport(ctx.deps, req);
  return ok(ctx, 200, answer, { count: answer.unmarked.length });
}

// ---- staff (admin/*) ----

/**
 * Every staff route: Cloudflare Access plus the issuer's staff allowlist (D88), the shared staff bucket (20 actions an
 * hour each), a support reference (`ticket`) in the body; the router has already refused an `Origin` header and a
 * non-JSON body (M2).
 */
async function staffGate(request: Request, ctx: Ctx, fields: string[]): Promise<{ ok: true; staff: string; body: Record<string, unknown> } | { ok: false; response: Response }> {
  const { deps } = ctx;
  if (!deps.access) return { ok: false, response: fail(ctx, 404, 'not_found', 'Not found') };
  const staff = await deps.access.staff(request);
  if (!staff) return { ok: false, response: fail(ctx, 403, 'forbidden', 'Staff access required') };
  const parsed = await readJson(request, MAX_BODY);
  if (!parsed.ok) return { ok: false, response: fail(ctx, parsed.status, 'bad_request', parsed.message) };
  const b = parsed.body;
  if (!isObj(b) || !onlyKeys(b, [...fields, 'ticket']) || typeof b.ticket !== 'string' || !SUPPORT_TICKET_RE.test(b.ticket)) {
    return { ok: false, response: fail(ctx, 400, 'bad_request', `Body must be {${[...fields, 'ticket'].join(', ')}} (ticket: the support reference)`) };
  }
  const staffKey = toHex(sha256(new TextEncoder().encode(staff)));
  const lim = await limiter(deps, `staff:${staffKey}`).hit(STAFF_LIMITS, deps.now());
  if (!lim.ok) return { ok: false, response: tooMany(ctx, lim.retryAfterMs) };
  return { ok: true, staff, body: b };
}

/** The audit row, written before the action it records (M2). */
const auditStatement = (deps: Deps, row: { staff: string; action: string; ticket: string; scopeId?: string; actionNonce?: number; jti?: string; subject?: string; detail?: Record<string, unknown> }) =>
  deps.env.DB.prepare('INSERT INTO email_admin_audit (at_ms, staff, action, ticket, scope_id, action_nonce, jti, subject, detail) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)').bind(
    deps.now(),
    row.staff,
    row.action,
    row.ticket,
    row.scopeId ?? null,
    row.actionNonce ?? null,
    row.jti ?? null,
    row.subject ?? null,
    row.detail ? JSON.stringify(row.detail) : null,
  );
const audit = (deps: Deps, row: Parameters<typeof auditStatement>[1]) => auditStatement(deps, row).run();

/**
 * `{scopeId, actionNonce, ticket}` → a client proof for `("email", "email:" + scopeId)`: only for a registered scope
 * whose current `action_nonce` is `actionNonce` and that has an active app with email on (tokens review L6).
 */
/**
 * A partner console's client proof (ConsoleIssuerRpc, D447): the same checks and the same audit table as the staff
 * route, for the owner action the console is building. A proof is bound to one scope and action nonce and does nothing
 * without an on-chain owner (the contract checks the owner's token). The console checked the member is an owner of the
 * org holding this scope; this route has no Access gate of its own (the service binding is the only way in, bound only
 * by the console Worker).
 */
export async function mintPartnerClientProof(deps: Deps, requestId: string, i: { scopeId: string; actionNonce: number; orgId: string; actorId: string }): Promise<PartnerClientProof> {
  const ctx: Ctx = { deps, requestId, endpoint: 'ConsoleIssuerRpc.clientProof', cors: {}, limits: limitsFor(deps.env.ENV_NAME, tighterLimitsOf(deps.env)) };
  if (!isScopeId(i.scopeId)) return { ok: false, code: 'bad_request', error: 'Malformed scope id' };
  let scope;
  try {
    scope = await deps.chain.scope(i.scopeId, true);
  } catch (err) {
    if (err instanceof ChainUnavailable) return { ok: false, code: 'unavailable', error: 'The chain could not be read' };
    throw err;
  }
  if (!scope) return { ok: false, code: 'unknown_scope', error: 'The scope is not registered on chain' };
  if (scope.actionNonce !== i.actionNonce) return { ok: false, code: 'stale_action_nonce', error: 'actionNonce is not the scope’s current action_nonce' };
  let hasEmailApp: boolean;
  try {
    hasEmailApp = await scopeHasEmailApp(deps.env.API, i.scopeId);
  } catch (err) {
    if (err instanceof ApiUnavailable) return { ok: false, code: 'unavailable', error: 'The API could not be read' };
    throw err;
  }
  if (!hasEmailApp) return { ok: false, code: 'email_not_enabled', error: 'No active app of this scope has email on' };
  const lim = await limiter(deps, `partner-proof:${i.scopeId}`).hit(PARTNER_PROOF_LIMITS, deps.now());
  if (!lim.ok) return { ok: false, code: 'rate_limited', error: 'Too many proofs for this scope today' };
  const jti = randomId(16);
  await deps.env.DB.prepare('INSERT INTO email_admin_audit (at_ms, staff, action, ticket, scope_id, action_nonce, jti, subject, detail) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL, ?8)')
    .bind(deps.now(), PARTNER_PROOF_STAFF, 'client_proof', i.orgId.slice(0, 64), i.scopeId, i.actionNonce, jti, JSON.stringify({ org: i.orgId, actor: i.actorId, requestId }))
    .run();
  const { token } = await mint(ctx, null, scopeAudience(i.scopeId), CLIENT_PROOF_SUB, clientProofNonce(deps.env.SIGNER_ACCOUNT, i.scopeId, i.actionNonce), 'client_proof', jti);
  return { ok: true, token, client: emailClient(i.scopeId) as [string, string] };
}

export async function handleClientProof(request: Request, ctx: Ctx): Promise<Response> {
  const { deps } = ctx;
  const gate = await staffGate(request, ctx, ['scopeId', 'actionNonce']);
  if (!gate.ok) return gate.response;
  const { scopeId, actionNonce, ticket } = gate.body as { scopeId: unknown; actionNonce: unknown; ticket: string };
  if (!isScopeId(scopeId) || !Number.isSafeInteger(actionNonce) || (actionNonce as number) < 0) return fail(ctx, 400, 'bad_request', 'scopeId and actionNonce are malformed');
  const scope = await deps.chain.scope(scopeId, true);
  if (!scope) return fail(ctx, 404, 'unknown_scope', 'The scope is not registered on chain');
  if (scope.actionNonce !== actionNonce) return fail(ctx, 409, 'stale_action_nonce', 'actionNonce is not the scope’s current action_nonce', { actionNonce: scope.actionNonce });
  if (!(await scopeHasEmailApp(deps.env.API, scopeId))) return fail(ctx, 409, 'email_not_enabled', 'No active app of this scope has email on');
  const jti = randomId(16);
  await audit(deps, { staff: gate.staff, action: 'client_proof', ticket, scopeId, actionNonce: actionNonce as number, jti });
  const { token } = await mint(ctx, null, scopeAudience(scopeId), CLIENT_PROOF_SUB, clientProofNonce(deps.env.SIGNER_ACCOUNT, scopeId, actionNonce as number), 'client_proof', jti);
  return ok(ctx, 200, { token, client: emailClient(scopeId) }, { scopeId, purpose: 'client_proof', jti });
}

/**
 * What staff are told (D866), in plain words, beside `mailed`: what the user gets and does next. Fixed sentences, no
 * address and no token.
 */
export const STAFF_NOTES = Object.freeze({
  unlockMailed:
    'We emailed the user a link to unlock sign-in with this email. They open it, press “Unlock my email”, then sign in again in the same browser. The link works once, for 24 hours. It works for signing in to an app, not to Passport Home yet.',
  unsuppressMailed:
    'We emailed the user a link to confirm this email is theirs. They open it and press “Yes, this is my email”. Then we send sign-in codes to it again. The link works once, for 24 hours.',
  suppressed: 'Nothing was sent: we don’t send emails to this address now (an earlier email bounced or was marked as spam). Use admin/unsuppress first. Once the user has confirmed, unlock again.',
  notSuppressed: 'Nothing was sent: emails to this address aren’t stopped, so there is nothing to confirm.',
  notMailed: 'The email couldn’t be sent just now. Nothing changed for the user. Try again in a few minutes.',
  unsure:
    'We couldn’t tell whether the email was sent. Ask the user to check their inbox and spam folder. If nothing arrives within an hour, try again tomorrow.',
});

/** The staff answer for a support mail's outcome: `mailed`, and an `unsure` reason when the provider couldn't be read. */
const staffAnswer = (m: MailOutcome, sentNote: string): Record<string, unknown> =>
  m === 'sent' ? { mailed: true, note: sentNote } : m === 'refused' ? { mailed: false, note: STAFF_NOTES.notMailed } : { mailed: false, reason: 'unsure', note: STAFF_NOTES.unsure };

/** A support link's record and mail (D866): the link record first, then the mail; the token goes only into the mail. */
async function mailSupportLink(
  ctx: Ctx,
  action: SupportAction,
  i: { email: string; emailKey: string; mailboxKey: string | null; ticket: string; token: string; now: number },
): Promise<MailOutcome | null> {
  const { deps } = ctx;
  const record = {
    action,
    emailKey: i.emailKey,
    mailboxKey: i.mailboxKey,
    emailEnc: await sealLinkEmail(action, i.token, i.email),
    ticket: i.ticket,
    expiresAtMs: i.now + (action === 'unlock' ? UNLOCK_GRANT_TTL_MS : CONFIRM_TTL_MS),
    auditedAtMs: null,
  };
  if (!(await challengeStub(deps, supportLinkName(action, i.token)).putSupportLink(record))) return null;
  const look = mailLook(deps.env);
  return mailOwner(ctx, action === 'unlock' ? unlockMail({ to: i.email, token: i.token, authOrigin: deps.env.AUTH_ORIGIN, look }) : confirmMail({ to: i.email, token: i.token, authOrigin: deps.env.AUTH_ORIGIN, look }));
}

/**
 * `{email, ticket}` (the address the user gave support) → a one-time unlock grant for that exact address, its token
 * **mailed to the address** (abuse review M3): only the mailbox's holder gets it, never staff, never whoever asks. The
 * grant does nothing until its holder presses the button on `{authOrigin}/email/unlock` (D866); then the one start
 * that presents it counts as an owner's (D198). Clears nothing: the shared guess counters and every lock stay. At most
 * 1 a day and 3 in 30 days per mailbox (a mail the provider refused gives its place back). Audited first (staff,
 * ticket, a 12-character prefix of the mailbox key). A suppressed address gets no mail and uses no place.
 */
export async function handleUnlock(request: Request, ctx: Ctx): Promise<Response> {
  const { deps } = ctx;
  const gate = await staffGate(request, ctx, ['email']);
  if (!gate.ok) return gate.response;
  const r = typeof gate.body.email === 'string' ? normalizeEmail(gate.body.email) : null;
  if (!r?.ok) return fail(ctx, 400, 'invalid_email', 'Not a valid email address');
  const keys = await deps.keys();
  const mbx = await mailboxKey(keys, r.mailbox);
  const box = mailboxLimiter(deps, mbx);
  const ticket = gate.body.ticket as string;
  const emailKey = await suppressionKey(keys, r.email);
  await audit(deps, { staff: gate.staff, action: 'unlock', ticket, subject: mbx.slice(0, 12) });
  // A suppressed address gets no mail (unsuppress first, with its own mailed confirmation); checked before the cap,
  // so the unlock after the user confirmed can still go out the same day.
  if (await isSuppressed(deps, emailKey)) return ok(ctx, 200, { mailed: false, reason: 'suppressed', note: STAFF_NOTES.suppressed }, { code: 'suppressed' });
  const at = deps.now();
  if (!(await box.staffAction('unlock', at))) return fail(ctx, 429, 'staff_cap', 'This mailbox was unlocked already today, or 3 times in 30 days');
  const token = newSupportToken('unlock');
  await box.issueGrant(tokenHash(token), emailKey, at);
  const mailed = await mailSupportLink(ctx, 'unlock', { email: r.email, emailKey, mailboxKey: mbx, ticket, token, now: at });
  if (mailed === null) {
    await box.unstaffAction('unlock', at);
    return fail(ctx, 500, 'internal', 'Could not store the unlock');
  }
  if (mailed === 'refused') await box.unstaffAction('unlock', at);
  log({ event: 'mailbox_unlocked', requestId: ctx.requestId, endpoint: ctx.endpoint, outcome: mailed === 'sent' ? 'ok' : 'error', subject: mbx.slice(0, 12) }, 'warn');
  return ok(ctx, 200, staffAnswer(mailed, STAFF_NOTES.unlockMailed), { code: mailed === 'sent' ? 'mailed' : `not_mailed:${mailed}` });
}

/**
 * `{email, ticket}` → mails the address a one-time confirmation (abuse review M3); its suppression (a bounce, or a
 * complaint the user withdrew) is removed only when the mailbox's holder presses the button on
 * `{authOrigin}/email/confirm` (`POST /v1/email/confirm`, D866). Capped and audited as unlock; an address that isn't
 * suppressed gets no mail and uses no place. SendGrid keeps its own suppression list: the runbook removes the address
 * there first.
 */
export async function handleUnsuppress(request: Request, ctx: Ctx): Promise<Response> {
  const { deps } = ctx;
  const gate = await staffGate(request, ctx, ['email']);
  if (!gate.ok) return gate.response;
  const r = typeof gate.body.email === 'string' ? normalizeEmail(gate.body.email) : null;
  if (!r?.ok) return fail(ctx, 400, 'invalid_email', 'Not a valid email address');
  const keys = await deps.keys();
  const box = mailboxLimiter(deps, await mailboxKey(keys, r.mailbox));
  const key = await suppressionKey(keys, r.email);
  const ticket = gate.body.ticket as string;
  await audit(deps, { staff: gate.staff, action: 'unsuppress', ticket, subject: key.slice(0, 12) });
  const row = await deps.env.DB.prepare('SELECT 1 AS x FROM email_suppressions WHERE email_key = ?1').bind(key).first();
  if (!row) return ok(ctx, 200, { mailed: false, reason: 'not_suppressed', note: STAFF_NOTES.notSuppressed }, { code: 'not_suppressed' });
  const at = deps.now();
  if (!(await box.staffAction('unsuppress', at))) return fail(ctx, 429, 'staff_cap', 'This mailbox was unsuppressed already today, or 3 times in 30 days');
  const mailed = await mailSupportLink(ctx, 'unsuppress', { email: r.email, emailKey: key, mailboxKey: null, ticket, token: newSupportToken('unsuppress'), now: at });
  if (mailed === null) {
    await box.unstaffAction('unsuppress', at);
    return fail(ctx, 500, 'internal', 'Could not store the confirmation');
  }
  if (mailed === 'refused') await box.unstaffAction('unsuppress', at);
  return ok(ctx, 200, staffAnswer(mailed, STAFF_NOTES.unsuppressMailed), { code: mailed === 'sent' ? 'mailed' : `not_mailed:${mailed}` });
}

/**
 * `{email, ticket}` → revokes every device ticket of that exact address issued until now (a lost or shared device).
 * Capped and audited as unlock.
 */
export async function handleRevokeTickets(request: Request, ctx: Ctx): Promise<Response> {
  const { deps } = ctx;
  const gate = await staffGate(request, ctx, ['email']);
  if (!gate.ok) return gate.response;
  const r = typeof gate.body.email === 'string' ? normalizeEmail(gate.body.email) : null;
  if (!r?.ok) return fail(ctx, 400, 'invalid_email', 'Not a valid email address');
  const keys = await deps.keys();
  const box = mailboxLimiter(deps, await mailboxKey(keys, r.mailbox));
  if (!(await box.staffAction('revoke', deps.now()))) return fail(ctx, 429, 'staff_cap', 'This mailbox’s tickets were revoked already today, or 3 times in 30 days');
  const key = await suppressionKey(keys, r.email);
  await audit(deps, { staff: gate.staff, action: 'revoke_tickets', ticket: gate.body.ticket as string, subject: key.slice(0, 12) });
  await box.revokeTickets(key, deps.now());
  log({ event: 'device_tickets_revoked', requestId: ctx.requestId, endpoint: ctx.endpoint, outcome: 'ok', subject: key.slice(0, 12) }, 'warn');
  return ok(ctx, 200, { revoked: true });
}

// ---- the support pages' presses (D866) ----

/**
 * The checks both presses share: the body `{token}` of the action's form, the IP's limit, then the token's own. A
 * token of the wrong form (another action's included) is `400 link_invalid`; the answers say only what the token's
 * holder already knows (its own state), never whether another address exists.
 */
async function linkPress(request: Request, ctx: Ctx, action: SupportAction): Promise<{ ok: true; token: string } | { ok: false; response: Response }> {
  const parsed = await readJson(request, MAX_BODY);
  if (!parsed.ok) return { ok: false, response: fail(ctx, parsed.status, 'bad_request', parsed.message) };
  const b = parsed.body;
  if (!isObj(b) || !onlyKeys(b, ['token'])) return { ok: false, response: fail(ctx, 400, 'bad_request', 'Body must be {token}') };
  const limited = await ipLimit(ctx, request, IP_LINK_LIMITS);
  if (limited) return { ok: false, response: limited };
  if (!isSupportToken(action, b.token)) return { ok: false, response: linkInvalid(ctx) };
  const t = await limiter(ctx.deps, `link:${tokenHash(b.token)}`).hit(LINK_TOKEN_LIMITS, ctx.deps.now());
  if (!t.ok) {
    log({ event: 'limit', requestId: ctx.requestId, endpoint: ctx.endpoint, limit: t.limit });
    return { ok: false, response: tooMany(ctx, t.retryAfterMs) };
  }
  return { ok: true, token: b.token };
}

const linkInvalid = (ctx: Ctx): Response => fail(ctx, 400, 'link_invalid', 'The link is not valid');
const linkUsed = (ctx: Ctx): Response => fail(ctx, 410, 'link_used', 'The link was already used');
const linkExpired = (ctx: Ctx): Response => fail(ctx, 410, 'link_expired', 'The link expired');

/**
 * `POST /v1/email/unlock {token}` (from `{authOrigin}/email/unlock`, after the user pressed "Unlock my email"): the
 * staff unlock's grant becomes usable (`activateGrant`) for the exact address it was mailed to. `200 {unlocked: true,
 * email, expiresAtMs}`: the address the mail went to (the page keeps the token for the next sign-in with it, in this
 * browser) and when the grant lapses. Pressing again while the grant is unused answers the same. `410 link_used` once a
 * start took the grant, `410 link_expired` after 24 h, `400 link_invalid` for an unknown token. Every press writes an
 * audit row (`staff` LINK_PRESS_STAFF, the staff row's action and ticket) before the grant changes, until one was
 * written; the first is logged `unlock_link_pressed`.
 */
export async function handleUnlockLink(request: Request, ctx: Ctx): Promise<Response> {
  const { deps } = ctx;
  const p = await linkPress(request, ctx, 'unlock');
  if (!p.ok) return p.response;
  const now = deps.now();
  const stub = challengeStub(deps, supportLinkName('unlock', p.token));
  const link = await stub.pressSupportLink(false, now);
  if (link.state === 'unknown') return linkInvalid(ctx);
  if (link.state === 'used') return linkUsed(ctx);
  if (link.state === 'expired') return linkExpired(ctx);
  const rec = link.record;
  const email = rec.action === 'unlock' && rec.mailboxKey ? await openLinkEmail('unlock', p.token, rec.emailEnc) : null;
  if (email === null || !rec.mailboxKey) return linkInvalid(ctx);
  // An audit row before the grant changes: every press writes one until one was written (two presses at once may both
  // write one; neither changes anything without it). If it can't be written, nothing changed and the next press retries.
  let first = false;
  if (!link.audited) {
    await audit(deps, { staff: LINK_PRESS_STAFF, action: 'unlock', ticket: rec.ticket, subject: rec.mailboxKey.slice(0, 12), detail: { step: 'link_pressed' } });
    first = await stub.markSupportAudited(now);
  }
  const g = await mailboxLimiter(deps, rec.mailboxKey).activateGrant(tokenHash(p.token), rec.emailKey, now);
  if (g === 'used') {
    await stub.markSupportUsed(now);
    return linkUsed(ctx);
  }
  if (g === 'expired') return linkExpired(ctx);
  if (g === 'unknown') return linkInvalid(ctx);
  if (first) log({ event: 'unlock_link_pressed', requestId: ctx.requestId, endpoint: ctx.endpoint, outcome: 'ok', subject: rec.mailboxKey.slice(0, 12) }, 'warn');
  return ok(ctx, 200, { unlocked: true, email, expiresAtMs: rec.expiresAtMs });
}

/**
 * `POST /v1/email/confirm {token}` (from `{authOrigin}/email/confirm`, after the user pressed "Yes, this is my email"):
 * the exact address's suppression is removed, nothing else. Single use: the press uses the link up (atomically, in its
 * object); the audit row (`staff` LINK_PRESS_STAFF, action `unsuppress`, the staff row's ticket) and the removal are one
 * D1 batch, and if that fails the link is live again. `200 {confirmed: "unsuppress", email}`; `410 link_used`, `410
 * link_expired`, `400 link_invalid` as for unlock.
 */
export async function handleConfirm(request: Request, ctx: Ctx): Promise<Response> {
  const { deps } = ctx;
  const p = await linkPress(request, ctx, 'unsuppress');
  if (!p.ok) return p.response;
  const now = deps.now();
  const stub = challengeStub(deps, supportLinkName('unsuppress', p.token));
  const link = await stub.pressSupportLink(true, now);
  if (link.state === 'unknown') return linkInvalid(ctx);
  if (link.state === 'used') return linkUsed(ctx);
  if (link.state === 'expired') return linkExpired(ctx);
  const rec = link.record;
  const email = rec.action === 'unsuppress' ? await openLinkEmail('unsuppress', p.token, rec.emailEnc) : null;
  if (email === null) return linkInvalid(ctx);
  let removed = false;
  try {
    const db = deps.env.DB;
    const [, del] = await db.batch([
      auditStatement(deps, { staff: LINK_PRESS_STAFF, action: 'unsuppress', ticket: rec.ticket, subject: rec.emailKey.slice(0, 12), detail: { step: 'confirmed' } }),
      db.prepare('DELETE FROM email_suppressions WHERE email_key = ?1').bind(rec.emailKey),
    ]);
    removed = (del?.meta.changes ?? 0) > 0;
  } catch (err) {
    await stub.restoreSupportLink(rec);
    throw err;
  }
  log({ event: 'suppression_removed', requestId: ctx.requestId, endpoint: ctx.endpoint, outcome: 'ok', subject: rec.emailKey.slice(0, 12), count: removed ? 1 : 0 }, 'warn');
  return ok(ctx, 200, { confirmed: rec.action, email }, { count: removed ? 1 : 0 });
}

// ---- JWKS and discovery ----

export async function handleJwks(ctx: Ctx): Promise<Response> {
  return ok(ctx, 200, { keys: await ctx.deps.publicKeys() });
}

export function handleOpenIdConfiguration(ctx: Ctx): Response {
  const iss = ctx.deps.env.EMAIL_ISS;
  return ok(ctx, 200, {
    issuer: iss,
    jwks_uri: `${iss}/jwks.json`,
    id_token_signing_alg_values_supported: ['RS256'],
    response_types_supported: ['id_token'],
    subject_types_supported: ['public'],
    claims_supported: ['iss', 'aud', 'sub', 'iat', 'exp', 'nonce', 'jti'],
  });
}

// ---- Health ----

/**
 * `GET /v1/email/health` (D384): `build` is the build id this Worker was deployed with (the HANA_BUILD var that
 * `pnpm --filter @hana-id/email-issuer run deploy` sets from git), or null, for `deploy-check` to compare with the
 * API's and the page Workers'. Public: nothing in it is secret.
 */
export function handleHealth(ctx: Ctx): Response {
  const build = ctx.deps.env.HANA_BUILD;
  return ok(ctx, 200, { ok: true, env: ctx.deps.env.ENV_NAME, build: build !== undefined && BUILD_ID_RE.test(build) ? build : null });
}

// ---- SendGrid event webhook ----

export async function handleSendgridWebhook(request: Request, ctx: Ctx): Promise<Response> {
  const { deps } = ctx;
  const key = deps.env.SENDGRID_WEBHOOK_PUBLIC_KEY;
  if (!key) return fail(ctx, 404, 'not_found', 'Not found');
  const limited = await ipLimit(ctx, request, IP_WEBHOOK_LIMITS);
  if (limited) return limited;
  const sig = request.headers.get(SIGNATURE_HEADER) ?? '';
  const ts = request.headers.get(TIMESTAMP_HEADER) ?? '';
  const nowS = Math.floor(deps.now() / 1000);
  // The headers are checked before a byte of the body is read (L5).
  if (!webhookHeadersOk(ts, sig, nowS)) return fail(ctx, 401, 'bad_signature', 'Invalid webhook signature');
  const body = await readWebhookBody(request);
  if (!body) return fail(ctx, 413, 'bad_request', 'Body too large');
  if (!(await verifyWebhook(key, ts, body, sig, nowS))) return fail(ctx, 401, 'bad_signature', 'Invalid webhook signature');
  let events: unknown;
  try {
    events = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(body));
  } catch {
    return fail(ctx, 400, 'bad_request', 'Body must be JSON');
  }
  const list = await suppressionsOf(await deps.keys(), events);
  if (!list) return fail(ctx, 400, 'bad_request', 'Body must be an array of at most 1000 events');
  // One D1 batch, so one query of the invocation's limit (D446 as amended) and all or nothing: the suppressions, the
  // counts and the events' dedupe keys land together. A failure answers 500 with nothing written, SendGrid retries, and
  // an event already counted finds its key and adds nothing. The complaint rate is read in the same batch.
  const now = deps.now();
  if (list.length > 0) {
    const db = deps.env.DB;
    const complaints = list.some((s) => s.reason === 'complaint');
    const results = await db.batch([
      ...list.map((s) =>
        db.prepare(
          "INSERT INTO email_suppressions (email_key, reason, at_ms) VALUES (?1, ?2, ?3) ON CONFLICT (email_key) DO UPDATE SET reason = CASE WHEN excluded.reason = 'complaint' THEN 'complaint' ELSE email_suppressions.reason END, at_ms = excluded.at_ms",
        ).bind(s.emailKey, s.reason, now),
      ),
      ...webhookCountStatements(db, dayOf(now), now, list),
      ...(complaints ? [db.prepare("SELECT COUNT(*) AS n FROM email_suppressions WHERE reason = 'complaint' AND at_ms > ?1").bind(now - 86_400_000)] : []),
    ]);
    if (complaints) {
      const n = (results[results.length - 1]!.results[0] as { n?: number } | undefined)?.n ?? 0;
      if (n > COMPLAINT_ALERT_PER_DAY) log({ event: 'email_complaint_rate', requestId: ctx.requestId, endpoint: ctx.endpoint, outcome: 'error', code: 'complaints_24h', count: n }, 'error');
    }
  }
  return ok(ctx, 200, { stored: list.length }, { count: list.length });
}

// ---- router ----

export const ROUTES = {
  start: '/v1/email/start',
  resend: '/v1/email/resend',
  verify: '/v1/email/verify',
  homeStart: '/v1/email/home/start',
  googleMatch: '/v1/email/google-match',
  googleRecord: '/v1/email/google-record',
  googleSeen: '/v1/email/google-seen',
  clientProof: '/v1/email/admin/client-proof',
  unlock: '/v1/email/admin/unlock',
  unsuppress: '/v1/email/admin/unsuppress',
  revokeTickets: '/v1/email/admin/revoke-tickets',
  unlockLink: '/v1/email/unlock',
  confirm: '/v1/email/confirm',
  jwks: '/v1/email/jwks.json',
  openid: '/v1/email/.well-known/openid-configuration',
  health: '/v1/email/health',
  sendgridWebhook: '/v1/email/webhooks/sendgrid',
  removalNotice: '/v1/email/removal-notice',
  walletCheck: WALLET_CHECK_PATH,
  walletResult: WALLET_RESULT_PATH,
  walletImport: WALLET_IMPORT_PATH,
} as const;

/** Routes whose limits key on the client's IP: refused without a usable `cf-connecting-ip` (L4). */
const IP_ROUTES: ReadonlySet<string> = new Set([ROUTES.start, ROUTES.homeStart, ROUTES.resend, ROUTES.verify, ROUTES.unlockLink, ROUTES.confirm, ROUTES.googleMatch, ROUTES.googleRecord, ROUTES.googleSeen, ROUTES.sendgridWebhook]);
/** Routes whose `request` line carries step times (timing.ts). */
const TIMED_ROUTES: ReadonlySet<string> = new Set([ROUTES.googleMatch, ROUTES.googleRecord, ROUTES.verify, ROUTES.googleSeen, ROUTES.walletCheck]);
const isStaffRoute = (path: string): boolean => path.startsWith('/v1/email/admin/');

/** Which browser origin may call a POST route (null: no browser caller, no CORS). */
function allowedOrigin(deps: Deps, path: string): string | null {
  if (path === ROUTES.start || path === ROUTES.homeStart || path === ROUTES.resend || path === ROUTES.verify || path === ROUTES.unlockLink || path === ROUTES.confirm || path === ROUTES.googleSeen) return deps.env.AUTH_ORIGIN;
  if (path === ROUTES.googleMatch || path === ROUTES.googleRecord) return deps.env.VAULT_ORIGIN;
  return null;
}

const isJson = (request: Request): boolean => (request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json');

export async function route(request: Request, deps: Deps): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const times = TIMED_ROUTES.has(path) && request.method === 'POST' ? new StepTimes() : undefined;
  const requestId = randomId(12);
  const base: Ctx = { deps, requestId, endpoint: path, cors: {}, limits: limitsFor(deps.env.ENV_NAME, tighterLimitsOf(deps.env)), ...(times ? { times } : {}) };
  try {
    if (path === ROUTES.jwks || path === ROUTES.openid || path === ROUTES.health) {
      const ctx = { ...base, cors: corsHeaders('*') };
      if (request.method === 'OPTIONS') return respond(ctx, new Response(null, { status: 204 }));
      if (request.method !== 'GET') return fail(ctx, 405, 'method_not_allowed', 'GET only');
      if (path === ROUTES.health) return handleHealth(ctx);
      return path === ROUTES.jwks ? await handleJwks(ctx) : handleOpenIdConfiguration(ctx);
    }
    const handlers: Record<string, (r: Request, c: Ctx) => Promise<Response>> = {
      [ROUTES.start]: handleStart,
      [ROUTES.resend]: handleResend,
      [ROUTES.verify]: handleVerify,
      [ROUTES.homeStart]: handleHomeStart,
      [ROUTES.googleMatch]: handleGoogleMatch,
      [ROUTES.googleRecord]: handleGoogleRecord,
      [ROUTES.googleSeen]: handleGoogleSeen,
      [ROUTES.clientProof]: handleClientProof,
      [ROUTES.unlock]: handleUnlock,
      [ROUTES.unsuppress]: handleUnsuppress,
      [ROUTES.revokeTickets]: handleRevokeTickets,
      [ROUTES.unlockLink]: handleUnlockLink,
      [ROUTES.confirm]: handleConfirm,
      [ROUTES.sendgridWebhook]: handleSendgridWebhook,
      [ROUTES.removalNotice]: handleRemovalNotice,
      [ROUTES.walletCheck]: handleWalletCheck,
      [ROUTES.walletResult]: handleWalletResult,
      [ROUTES.walletImport]: handleWalletImport,
    };
    const handler = handlers[path];
    if (!handler) return fail(base, 404, 'not_found', 'Not found');
    const allowed = allowedOrigin(deps, path);
    const origin = request.headers.get('origin');
    let ctx = base;
    if (allowed !== null) {
      // Browser routes: only the one Hana origin, and only with an Origin header (no cookie-less script relays).
      if (origin !== allowed) return fail(base, 403, 'origin_not_allowed', 'Origin not allowed');
      ctx = { ...base, cors: corsHeaders(allowed) };
      if (request.method === 'OPTIONS') return respond(ctx, new Response(null, { status: 204 }));
    } else if (isStaffRoute(path) && origin !== null) {
      // Staff routes are called by staff tooling, never by a page: any Origin (a cross-site request) is refused (M2).
      return fail(base, 403, 'origin_not_allowed', 'Staff routes take no browser requests');
    }
    if (request.method !== 'POST') return fail(ctx, 405, 'method_not_allowed', 'POST only');
    if ((allowed !== null || isStaffRoute(path)) && !isJson(request)) return fail(ctx, 415, 'bad_request', 'Content-Type must be application/json');
    if (IP_ROUTES.has(path) && !isClientIp(rawIp(request))) {
      log({ event: 'missing_client_ip', requestId, endpoint: path, outcome: 'rejected' }, 'warn');
      return fail(ctx, 400, 'missing_client_ip', 'The request has no client address');
    }
    times?.begin();
    return await handler(request, ctx);
  } catch (err) {
    if (err instanceof SignerUnavailable) return failSafe(base, 503, 'signer_unavailable', 'The email issuer can’t sign right now', err.reason);
    if (err instanceof KeysUnavailable) return failSafe(base, 503, 'issuer_unavailable', 'The email issuer is not configured', 'keys');
    if (err instanceof ChainUnavailable) return failSafe(base, 502, 'near_unavailable', 'Could not read the chain, try again', 'chain');
    if (err instanceof GoogleUnavailable) return failSafe(base, 502, 'google_unavailable', 'Could not reach Google, try again', 'google');
    if (err instanceof ApiUnavailable) return failSafe(base, 503, 'api_unavailable', 'Could not read the app, try again', err.reason);
    return failSafe(base, 500, 'internal', 'Internal error', 'internal');
  }
}

/** An error response for a thrown failure: logs only a fixed reason word, never the error's message. */
function failSafe(ctx: Ctx, status: number, code: string, message: string, reason: string): Response {
  log({ event: 'request', requestId: ctx.requestId, endpoint: ctx.endpoint, outcome: 'error', status, code: `${code}:${reason}`, ...ctx.times?.fields() }, 'error');
  const origin = allowedOriginSafe(ctx);
  return origin ? respond({ ...ctx, cors: corsHeaders(origin) }, error(status, code, message)) : error(status, code, message);
}

const allowedOriginSafe = (ctx: Ctx): string | null => {
  try {
    return allowedOrigin(ctx.deps, ctx.endpoint);
  } catch {
    return null;
  }
};

/** Exported for tests. */
export type { ChallengeId };
