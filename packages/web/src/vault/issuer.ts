// The vault's calls to the email issuer (docs/email-login-spec.md "How the popup gets Google's verified email";
// build plan batch 8b; D269, D270): `POST {issuer}/v1/email/google-match` and, under token_first in an app without
// email login, `POST {issuer}/v1/email/google-record` (the user directory only: the issuer runs google-match's checks,
// answers `{accepted: true}` and nothing else, then records). CORS for vaultOrigin only (D199), no cookies. The vault
// sends Google's access token (which the issuer uses for tokeninfo and userinfo, and never stores or revokes: it is
// email-scope only and expires within the hour, D265) with the login's Google ID token and session commitment; the
// issuer answers the case it judged from the chain and, when the case and `link` allow it, an `auto_link` email token.
// The vault re-judges everything from its own RPC before it uses that token (D133), but which email identity the
// Google address matches is the issuer's word alone (K_sub is the issuer's): see D266.
//
// A 429 or 503 is MatchBusy (with the `retry-after`, when sent; the issuer's CORS exposes it): the login retries it
// (G-M3). The request gives up after MATCH_TIMEOUT_MS (G-L5), or when the login's own signal aborts.
//
// D438: both answers may carry `sealedEmail`, the verified address sealed for the API (the vault keeps it with the
// session for the identity token and the email sharing sheet; it can't open it). A malformed one is dropped (no address),
// never a reason to refuse the answer.
//
// SECURITY: the body carries Google's ID and access tokens; the answer may carry an email token. Nothing here logs a
// body or puts one in an error; the address never reaches the vault (the issuer reads it from Google and drops it).
import { ApiError, isSealedEmailText, parseApiResponse } from '@hana-id/core';

type Fetch = typeof fetch;

export const MATCH_DECISIONS = ['none', 'linked', 'pending', 'both_wallets', 'unlinked', 'case_a', 'case_b'] as const;
export type MatchDecision = (typeof MATCH_DECISIONS)[number];

/** Whether another sign-in with this address stands in a new wallet's way. Never permission: POST /v1/login decides. */
export const MATCH_CHECKS = ['clear', 'match', 'in_use', 'pending', 'unsure'] as const;
export type MatchCheck = (typeof MATCH_CHECKS)[number];
/** What Google said about the account's address. */
export const MATCH_ADDRESSES = ['known', 'not_shared', 'not_verified'] as const;
export type MatchAddress = (typeof MATCH_ADDRESSES)[number];

export interface GoogleMatch {
  decision: MatchDecision;
  googleHosted: boolean;
  /** False when the account is full, has the joiner's provider, the joiner is linked elsewhere, or links are closed. */
  linkable: boolean;
  /** An `auto_link` email token (Google-hosted case A; case B with this popup's ticket). */
  emailToken: string | null;
  linkImmediate: boolean | null;
  /** Case A, not Google-hosted: the code challenge google-match prepared (its first code goes out with `resend`). */
  challenge: { challengeId: string; expiresAtMs: number; to: string } | null;
  /** D438: the Google address sealed for the API and this session, or null (unverified, or an issuer without the key). */
  sealedEmail: string | null;
  check: MatchCheck | null;
  address: MatchAddress | null;
}

export interface MatchRequest {
  pk: string;
  accessToken: string;
  googleIdToken: string;
  commitment: { scopeId: string; sessionPublicKey: number[]; expiresAtMs: number; keyIndex: number; maxUses: number; salt: number[] };
  link: boolean;
  linkTicket?: string;
  /** An app without email login: the person chose "Link and continue", so the link's token or code may be made now. */
  confirmed?: true;
}

/** How long google-match gets before the vault gives up on it (it calls Google twice and the chain a few times). */
export const MATCH_TIMEOUT_MS = 30_000;

/** google-match answered 429 or 503: try again after `retryAfterMs` (its `retry-after` header), when it said. */
export class MatchBusy extends Error {
  constructor(
    readonly status: number,
    readonly retryAfterMs: number | null,
  ) {
    super(`google-match is busy (${status})`);
  }
}

/** `retry-after` in seconds (1..3600) as ms; null when absent or not a number of seconds. */
function retryAfterMs(res: Response): number | null {
  const raw = res.headers.get('retry-after');
  if (raw === null || !/^\d{1,4}$/u.test(raw.trim())) return null;
  const s = Number(raw.trim());
  return s >= 1 && s <= 3600 ? s * 1000 : null;
}

const bad = (): ApiError => new ApiError(502, 'bad_response', 'Unexpected google-match response', null, null);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function parseGoogleMatch(body: Record<string, unknown>): GoogleMatch {
  const { decision, googleHosted, linkable, emailToken, linkImmediate, challenge } = body;
  if (!(MATCH_DECISIONS as readonly unknown[]).includes(decision) || typeof googleHosted !== 'boolean' || typeof linkable !== 'boolean') throw bad();
  if (emailToken !== undefined && (typeof emailToken !== 'string' || !emailToken.startsWith('{') || emailToken.length > 7168)) throw bad();
  if (linkImmediate !== undefined && typeof linkImmediate !== 'boolean') throw bad();
  if ((emailToken === undefined) !== (linkImmediate === undefined)) throw bad();
  let c: GoogleMatch['challenge'] = null;
  if (challenge !== undefined) {
    if (
      !isObj(challenge) ||
      typeof challenge.challengeId !== 'string' ||
      !/^[A-Za-z0-9_-]{43}$/u.test(challenge.challengeId) ||
      !Number.isSafeInteger(challenge.expiresAtMs) ||
      typeof challenge.to !== 'string' ||
      challenge.to.length > 260 ||
      !/^.…@[^\s@]+$/u.test(challenge.to)
    ) {
      throw bad();
    }
    c = { challengeId: challenge.challengeId, expiresAtMs: challenge.expiresAtMs as number, to: challenge.to };
  }
  return {
    decision: decision as MatchDecision,
    googleHosted,
    linkable,
    emailToken: (emailToken as string | undefined) ?? null,
    linkImmediate: (linkImmediate as boolean | undefined) ?? null,
    challenge: c,
    sealedEmail: isSealedEmailText(body.sealedEmail) ? body.sealedEmail : null,
    // An issuer before them, or a value this build doesn't know: none, and the window waits for the sign-in's own answer.
    check: (MATCH_CHECKS as readonly unknown[]).includes(body.check) ? (body.check as MatchCheck) : null,
    address: (MATCH_ADDRESSES as readonly unknown[]).includes(body.address) ? (body.address as MatchAddress) : null,
  };
}

/** google-record's body: google-match's, without `link` and `linkTicket`. */
export type RecordRequest = Omit<MatchRequest, 'link' | 'linkTicket' | 'confirmed'>;

/** How long google-record gets (it runs in the background; the caller's signal bounds it too). */
export const RECORD_REQUEST_TIMEOUT_MS = 15_000;

export interface IssuerApi {
  /** `signal` (the login's) ends the request early, beside MATCH_TIMEOUT_MS. */
  googleMatch(r: MatchRequest, signal?: AbortSignal): Promise<GoogleMatch>;
  /**
   * token_first's record (D269, D270): resolves when the issuer took it (`{accepted: true}`), with its sealed address
   * (D438) or null; throws on anything else (an ApiError, MatchBusy on 429 or 503, a network error or timeout). Callers
   * treat every failure as "not recorded".
   */
  googleRecord(r: RecordRequest, signal?: AbortSignal): Promise<{ sealedEmail: string | null }>;
  /**
   * D994 (cut 9): readies the next google-match while the user is at Google: one `OPTIONS` to google-match's own
   * address. `OPTIONS` is not a method a browser sends across origins unasked, so on a browser that holds no
   * preflight answer for this address the issuer sees two requests: the browser's own preflight, then this one. Both
   * are answered before any handler runs (204, the CORS headers, no limit counted, nothing read). It does two things,
   * both on purpose: the connection is open when the token arrives (DNS and TLS paid early), and the browser's
   * preflight cache holds this address's answer (`access-control-max-age`, CORS_MAX_AGE_S at the issuer), which also
   * allows the POST, so google-match goes out at once. A plain GET (the issuer's health line) would need no preflight
   * but would do only the first. It sends no app key, no token and no body; the vault reads nothing of the answer and
   * decides nothing from it; a failure changes nothing. Bounded by WARM_TIMEOUT_MS and the caller's signal.
   *
   * D1006: `route` names the address: google-match's (the default) or google-record's, for an app without email
   * login, whose sign-in sends the issuer only its record, after the sign-in has succeeded (D269). The same request
   * in every other way: nothing of the sign-in is in it, and the issuer learns only that a browser asked.
   */
  warm?(signal?: AbortSignal, route?: WarmRoute): Promise<void>;
}

/** The issuer addresses a warm-up may name (IssuerApi `warm`). */
export type WarmRoute = 'google-match' | 'google-record';

/** How long the warm-up request gets: it only opens a connection, and nothing waits for it. */
export const WARM_TIMEOUT_MS = 5_000;

export function issuerApi(issuerUrl: string, fetchFn: Fetch = (...args) => fetch(...args)): IssuerApi {
  const base = `${new URL(issuerUrl).origin}/v1/email`;
  return {
    async googleMatch(r, signal) {
      const res = await fetchFn(`${base}/google-match`, {
        method: 'POST',
        cache: 'no-store',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(r),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(MATCH_TIMEOUT_MS)]) : AbortSignal.timeout(MATCH_TIMEOUT_MS),
      });
      if (res.status === 429 || res.status === 503) {
        const after = retryAfterMs(res);
        await res.body?.cancel().catch(() => undefined);
        throw new MatchBusy(res.status, after);
      }
      return parseGoogleMatch(await parseApiResponse(res));
    },
    async googleRecord(r, signal) {
      const timeout = AbortSignal.timeout(RECORD_REQUEST_TIMEOUT_MS);
      const res = await fetchFn(`${base}/google-record`, {
        method: 'POST',
        cache: 'no-store',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pk: r.pk, accessToken: r.accessToken, googleIdToken: r.googleIdToken, commitment: r.commitment }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (res.status === 429 || res.status === 503) {
        const after = retryAfterMs(res);
        await res.body?.cancel().catch(() => undefined);
        throw new MatchBusy(res.status, after);
      }
      const body = await parseApiResponse(res);
      if (body.accepted !== true) throw bad();
      return { sealedEmail: isSealedEmailText(body.sealedEmail) ? body.sealedEmail : null };
    },
    async warm(signal, route = 'google-match') {
      const timeout = AbortSignal.timeout(WARM_TIMEOUT_MS);
      // The same address and fetch options as google-match's (no credentials): one connection, one preflight answer.
      // The answer (204, no body) is left untouched: not read, and not cancelled either, which in some browsers ends
      // the connection this request was sent to open.
      await fetchFn(`${base}/${route === 'google-record' ? 'google-record' : 'google-match'}`, { method: 'OPTIONS', cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    },
  };
}
