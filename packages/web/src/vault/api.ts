// The vault's Hana API client (docs/batch-b-spec.md "API changes"). Every app-gated call carries `x-hana-key` and
// `x-hana-parent-origin` (the parent pinned at the handshake); the browser sets `Origin: vaultOrigin`, which the API
// checks. Bodies are camelCase JSON with bytes as number arrays. Every response is shape-checked before it is used, and
// nothing the API returns ever chooses a path, session or counter for the vault (it re-syncs those from NEAR).
//
// SECURITY: request bodies carry a Google ID token (/v1/login, /v1/sessions) and responses carry K_s (shares, unlock).
// Nothing here logs a body.
import {
  ApiError,
  LOGIN_RELAY_PATH,
  RELAY_ID_HEADER,
  type AppConfig,
  type CkdResult,
  type CreateSessionBody,
  type CreateShareResponse,
  type DeriveBody,
  type LoginBody,
  type LoginResponse,
  type LinkBody,
  type LinkChangeBody,
  type RelayCiphertext,
  type RevokeBody,
  type RelayReadResponse,
  type RevokeAllResponse,
  type SessionView,
  type ShareActionBody,
  type TouchResponse,
  type UnlockResponse,
  type IdentityTokenBody,
  type IdentityTokenResponse,
  type EmailConsentProof,
  type EmailConsentStateResponse,
  isEmailConsentStateResponse,
  type WalletRecordBody,
  type MainnetDemoEventBody,
  MAINNET_DEMO_EVENTS_ENDPOINT,
  ACTIVITY_ENDPOINT,
  type ActivityBody,
  base64UrlEncode,
  isIdentityTokenResponse,
  isWalletRecordResponse,
  isAppConfig,
  isCkdResult,
  isCreateShareResponse,
  isLoginResponse,
  isRelayReadResponse,
  isRevokeAllResponse,
  isRevokeShareResponse,
  isSessionView,
  isTouchResponse,
  isUnlockResponse,
  parseApiResponse,
  supportIdFrom,
} from '@hana-id/core';
import {
  EARLY_CONFIRM_ENDPOINT,
  EARLY_DISCARDED_ENDPOINT,
  EARLY_UNVERIFIED_ENDPOINT,
  EARLY_LOOKUP_ENDPOINT,
  EARLY_WITHDRAW_ENDPOINT,
  FINGERPRINT_WRITE_ENDPOINT,
  type EarlyConfirmBody,
  type EarlyDiscardedBody,
  type EarlyUnverifiedBody,
  type EarlyLookupBody,
  type EarlyWithdrawBody,
  type FingerprintWriteBody,
} from './early-wire.ts';

type Fetch = typeof fetch;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export interface Relayed<T> {
  result: T;
  nearTx: string | null;
}

export type RelayRead = { kind: 'value'; value: RelayReadResponse } | { kind: 'empty' };

export interface VaultApiOptions {
  apiUrl: string;
  publishableKey: string;
  parentOrigin: string;
  fetch?: Fetch;
  /** Called with every `serverTimeMs` the API returns (the clock's refresh). */
  onServerTime?: (serverTimeMs: number) => void;
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** The proof every consent call carries: `shareId` in 'session' mode; none in 'none' mode (counter 0). */
export interface ConsentProof {
  shareId?: number[];
  sessionPublicKey: number[];
  counter: number;
  signature: number[];
}

export interface ConsentRegisterBody extends ConsentProof {
  consentId: number[];
  policyId: number[];
  expiresAtMs: number;
}

export interface ConsentRevokeBody extends ConsentProof {
  consentId: number[];
}

const isConsentRegistered = (v: unknown): v is { counter: number; grantedAtMs: number; expiresAtMs: number } =>
  isObj(v) && Number.isSafeInteger(v.counter) && Number.isSafeInteger(v.grantedAtMs) && Number.isSafeInteger(v.expiresAtMs);
const isConsentRevoked = (v: unknown): v is { revoked: boolean } => isObj(v) && typeof v.revoked === 'boolean';

/** Instant sign-in's four calls (early-signin.ts). */
export type EarlyApi = Pick<VaultApi, 'earlyLookup' | 'earlyConfirm' | 'earlyWithdraw' | 'earlyDiscarded' | 'earlyUnverified'>;
/** The record write's calls (early-write.ts, D982 piece 4c). */
export type EarlyWriteApi = Pick<VaultApi, 'earlyWrite' | 'earlyWithdraw'>;

export class VaultApi {
  private readonly base: string;
  private readonly fetchFn: Fetch;

  constructor(private readonly o: VaultApiOptions) {
    this.base = o.apiUrl.replace(/\/+$/u, '');
    this.fetchFn = o.fetch ?? ((...args) => fetch(...args));
  }

  private headers(json: boolean): Record<string, string> {
    const h: Record<string, string> = { 'x-hana-key': this.o.publishableKey, 'x-hana-parent-origin': this.o.parentOrigin };
    if (json) h['content-type'] = 'application/json';
    return h;
  }

  private async request(path: string, init: RequestInit): Promise<{ res: Response; body: Record<string, unknown> }> {
    const res = await this.fetchFn(`${this.base}${path}`, { ...init, credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' });
    const body = await parseApiResponse(res);
    return { res, body };
  }

  private async post<T>(
    path: string,
    payload: object,
    check: (v: unknown) => v is T,
    pick: (body: Record<string, unknown>) => unknown = (b) => b,
    extra: Pick<RequestInit, 'signal' | 'keepalive'> = {},
  ): Promise<{ value: T; nearTx: string | null }> {
    const { res, body } = await this.request(path, { method: 'POST', headers: this.headers(true), body: JSON.stringify(payload), ...extra });
    const value = pick(body);
    if (!check(value)) throw new ApiError(res.status, 'bad_response', `Unexpected ${path} response`, str(body.nearTx), str(body.requestId));
    return { value, nearTx: str(body.nearTx) };
  }

  /**
   * GET /v1/app: the scope, signer and Google client (read from chain by the API), plus serverTimeMs. `consentHeader`
   * (base64url of the consent id) also asks for that consent's status; the API honours it only from the vault's origin.
   */
  async app(consentHeader?: string, shareHeader?: string, signal?: AbortSignal): Promise<AppConfig> {
    const headers = this.headers(false);
    if (consentHeader) headers['x-hana-consent'] = consentHeader;
    // The session's share id (base64url): the API answers whether it was taken away, so an open tab ends (H9).
    if (shareHeader) headers['x-hana-share'] = shareHeader;
    const { res, body } = await this.request('/v1/app', { method: 'GET', headers, ...(signal ? { signal } : {}) });
    if (!isAppConfig(body)) throw new ApiError(res.status, 'bad_response', 'Unexpected /v1/app response', null, str(body.requestId));
    if (body.serverTimeMs !== undefined) this.o.onServerTime?.(body.serverTimeMs);
    return body;
  }

  /**
   * POST /v1/vault/share-status: whether the share is still live (a sign-out from Hana Home, D680). Only `live` and
   * `revoked` are answers; anything else (a refusal, a 429 or 5xx, another shape) throws, and the caller counts it as
   * no answer, never as revoked.
   */
  async shareStatus(shareId: Uint8Array, signal?: AbortSignal): Promise<'live' | 'revoked'> {
    const { res, body } = await this.request('/v1/vault/share-status', { method: 'POST', headers: this.headers(true), body: JSON.stringify({ shareId: Array.from(shareId) }), ...(signal ? { signal } : {}) });
    if (body.share !== 'live' && body.share !== 'revoked') throw new ApiError(res.status, 'bad_response', 'Unexpected /v1/vault/share-status response', null, str(body.requestId));
    if (typeof body.serverTimeMs === 'number') this.o.onServerTime?.(body.serverTimeMs);
    return body.share;
  }

  /** POST /v1/login (create_session_and_derive). */
  async login(payload: LoginBody): Promise<LoginResponse> {
    const { value } = await this.post('/v1/login', payload, isLoginResponse);
    return value;
  }

  /**
   * POST /v1/sessions (the split fallback), with the user's Support ID when the API sent one (batch C15; a malformed
   * value is dropped, supportIdFrom).
   */
  async createSession(payload: CreateSessionBody): Promise<Relayed<SessionView> & { supportId: string | null }> {
    let supportId: string | null = null;
    const { value, nearTx } = await this.post('/v1/sessions', payload, isSessionView, (b) => {
      supportId = supportIdFrom(b);
      return b.result;
    });
    return { result: value, nearTx, supportId };
  }

  /** POST /v1/derive. */
  async derive(payload: DeriveBody): Promise<Relayed<CkdResult>> {
    const { value, nearTx } = await this.post('/v1/derive', payload, isCkdResult, (b) => b.result);
    return { result: value, nearTx };
  }

  /**
   * GET /v1/login-relay?wait=… with the slot's id in `x-hana-relay-id` and the read key (D984: one URL for every slot,
   * so the browser keeps its preflight; the id is in no URL). Not app-gated (no x-hana-key). 200 consumes the slot; 204
   * is "still empty"; 403 relay_forbidden and 410 relay_gone throw ApiError.
   */
  async relayRead(relayId: string, relayReadKey: Uint8Array, waitS: number, signal?: AbortSignal): Promise<RelayRead> {
    const res = await this.fetchFn(`${this.base}${LOGIN_RELAY_PATH}?wait=${waitS}`, {
      method: 'GET',
      headers: { [RELAY_ID_HEADER]: relayId, 'x-hana-relay-key': base64UrlEncode(relayReadKey) },
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      ...(signal ? { signal } : {}),
    });
    if (res.status === 204) return { kind: 'empty' };
    const body = await parseApiResponse(res);
    if (!isRelayReadResponse(body)) throw new ApiError(res.status, 'bad_response', 'Unexpected relay response', null, str(body.requestId));
    this.o.onServerTime?.(body.serverTimeMs);
    return { kind: 'value', value: body };
  }

  /**
   * POST /v1/login-relay with the slot's id in `x-hana-relay-id` (D984): the vault's follow-up notice to its login popup
   * (build plan batch 8b), ciphertext under the login's relayKey. Not app-gated. Throws ApiError (409 relay_used, …) or
   * a network error.
   */
  async relayWrite(relayId: string, value: RelayCiphertext): Promise<void> {
    const res = await this.fetchFn(`${this.base}${LOGIN_RELAY_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [RELAY_ID_HEADER]: relayId },
      body: JSON.stringify({ iv: value.iv, ct: value.ct }),
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    });
    if (res.status === 204) return;
    await parseApiResponse(res);
    throw new ApiError(res.status, 'bad_response', 'Unexpected relay write response', null, null);
  }

  /**
   * POST /v1/sessions/revoke (revoke_session; D137's recovery of a session meant to carry a link, D982's refusal).
   * `signal` ends the wait (the refusal gives the call up after EARLY_REVOKE_WAIT_MS).
   */
  async revokeSession(payload: RevokeBody, signal?: AbortSignal): Promise<void> {
    await this.request('/v1/sessions/revoke', { method: 'POST', headers: this.headers(true), body: JSON.stringify(payload), ...(signal ? { signal } : {}) });
  }

  /** POST /v1/link (link_identity): `effectiveAtMs` of the pending link. */
  async link(payload: LinkBody): Promise<Relayed<{ effectiveAtMs: number }>> {
    const isResult = (v: unknown): v is { effectiveAtMs: number } => typeof v === 'object' && v !== null && Number.isSafeInteger((v as { effectiveAtMs?: unknown }).effectiveAtMs);
    const { value, nearTx } = await this.post('/v1/link', payload, isResult, (b) => b.result);
    return { result: value, nearTx };
  }

  /** POST /v1/link/cancel or /v1/link/unlink (cancel_link, unlink_identity). */
  async linkChange(action: 'cancel' | 'unlink', payload: LinkChangeBody): Promise<void> {
    await this.request(`/v1/link/${action}`, { method: 'POST', headers: this.headers(true), body: JSON.stringify(payload) });
  }

  /**
   * POST /v1/link/retire/cancel (cancel_retire_root; piece 6-5): stops a passkey's waiting removal. `jwt` is the
   * passkey's ordinary proof over the `cancel-retire-root` nonce (or a backup's token).
   */
  async retireCancel(payload: { jwt: string; epoch: number; salt: number[] }): Promise<void> {
    await this.request('/v1/link/retire/cancel', { method: 'POST', headers: this.headers(true), body: JSON.stringify(payload) });
  }

  /** `deviceLabel`: the coarse "Chrome on macOS" Hana Home names the device by (device-label.ts), or null to send none. */
  async createShare(sessionPublicKey: Uint8Array, signature: Uint8Array, deviceLabel: string | null = null, signal?: AbortSignal): Promise<CreateShareResponse> {
    const body = { sessionPublicKey: Array.from(sessionPublicKey), signature: Array.from(signature), ...(deviceLabel ? { deviceLabel } : {}) };
    const { value } = await this.post('/v1/vault/shares', body, isCreateShareResponse, undefined, signal ? { signal } : {});
    return value;
  }

  /** POST /v1/vault/unlock. `signal` ends the wait (the vault gives the call up after UNLOCK_TIMEOUT_MS). */
  async unlock(body: ShareActionBody, signal?: AbortSignal): Promise<UnlockResponse> {
    return (await this.post('/v1/vault/unlock', body, isUnlockResponse, undefined, signal ? { signal } : {})).value;
  }

  /** POST /v1/vault/touch. `signal` ends the wait (the vault gives the call up after TOUCH_TIMEOUT_MS). */
  async touch(body: ShareActionBody, signal?: AbortSignal): Promise<TouchResponse> {
    return (await this.post('/v1/vault/touch', body, isTouchResponse, undefined, signal ? { signal } : {})).value;
  }

  /**
   * POST /v1/vault/revoke. `o.signal` ends the wait; `o.keepalive` lets the request finish after this frame is gone (a
   * logout's revoke is not awaited, D949): the body is a few hundred bytes, far under the browser's keepalive cap.
   */
  async revoke(body: ShareActionBody, o: { signal?: AbortSignal; keepalive?: boolean } = {}): Promise<void> {
    await this.post('/v1/vault/revoke', body, isRevokeShareResponse, undefined, { ...(o.signal ? { signal: o.signal } : {}), ...(o.keepalive ? { keepalive: true } : {}) });
  }

  async revokeAll(body: ShareActionBody): Promise<RevokeAllResponse> {
    return (await this.post('/v1/vault/revoke-all', body, isRevokeAllResponse)).value;
  }

  /**
   * POST /v1/wallets/record: the wallet directory's report (wallet-record.ts), in the background after a login. The
   * answer, `{recorded: true, near?}`. Throws ApiError or a network error (the caller drops both).
   */
  async recordWallets(body: WalletRecordBody, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const { res, body: answer } = await this.request('/v1/wallets/record', { method: 'POST', headers: this.headers(true), body: JSON.stringify(body), ...(signal ? { signal } : {}) });
    if (!isWalletRecordResponse(answer)) throw new ApiError(res.status, 'bad_response', 'Unexpected /v1/wallets/record response', null, str(answer.requestId));
    return answer as unknown as Record<string, unknown>;
  }

  // ---- instant sign-in (D982 piece 4a; early-signin.ts). Each answers the response body, unchecked (early-wire.ts
  // parses it); a refusal throws ApiError and a network failure or `signal` throws as fetch does (the caller drops both).
  // The bodies are early-wire.ts's; the lookup carries the ID token, so nothing here logs a body. ----

  /** POST /v1/wallets/lookup: the wallet's checked-record candidates for this sign-in's session. */
  async earlyLookup(body: EarlyLookupBody, signal?: AbortSignal): Promise<Record<string, unknown>> {
    return (await this.request(EARLY_LOOKUP_ENDPOINT, { method: 'POST', headers: this.headers(true), body: JSON.stringify(body), ...(signal ? { signal } : {}) })).body;
  }

  /** POST /v1/wallets/fingerprints/confirm: this full sign-in's key derived the records' addresses. */
  async earlyConfirm(body: EarlyConfirmBody): Promise<Record<string, unknown>> {
    return (await this.request(EARLY_CONFIRM_ENDPOINT, { method: 'POST', headers: this.headers(true), body: JSON.stringify(body) })).body;
  }

  /** POST /v1/wallets/fingerprints/withdraw (keepalive: a sign-in that ends right after may unload the frame). */
  async earlyWithdraw(body: EarlyWithdrawBody): Promise<Record<string, unknown>> {
    return (await this.request(EARLY_WITHDRAW_ENDPOINT, { method: 'POST', headers: this.headers(true), body: JSON.stringify(body), keepalive: true })).body;
  }

  /**
   * POST /v1/wallets/fingerprints (D982 piece 4c, early-write.ts): this sign-in's entries for the wallet's `pending`
   * rows, signed by the session key over the contract's write message. The body carries no address or salt.
   */
  async earlyWrite(body: FingerprintWriteBody, signal?: AbortSignal): Promise<Record<string, unknown>> {
    return (await this.request(FINGERPRINT_WRITE_ENDPOINT, { method: 'POST', headers: this.headers(true), body: JSON.stringify(body), ...(signal ? { signal } : {}) })).body;
  }

  /** POST /v1/wallets/early-addresses/discarded (keepalive, as the withdrawal). */
  async earlyDiscarded(body: EarlyDiscardedBody): Promise<Record<string, unknown>> {
    return (await this.request(EARLY_DISCARDED_ENDPOINT, { method: 'POST', headers: this.headers(true), body: JSON.stringify(body), keepalive: true })).body;
  }

  /** POST /v1/wallets/fingerprints/unverified (the alerts piece): served records both providers contradict (keepalive, as the withdrawal). */
  async earlyUnverified(body: EarlyUnverifiedBody): Promise<Record<string, unknown>> {
    return (await this.request(EARLY_UNVERIFIED_ENDPOINT, { method: 'POST', headers: this.headers(true), body: JSON.stringify(body), keepalive: true })).body;
  }

  /**
   * POST /v1/mainnet-demo/events (D428): one mainnet demo signature, reported after it is made. No key, signature or
   * transaction bytes. Throws ApiError or a network error (the caller drops both).
   */
  async mainnetDemoEvent(body: MainnetDemoEventBody): Promise<void> {
    await this.request(MAINNET_DEMO_EVENTS_ENDPOINT, { method: 'POST', headers: this.headers(true), body: JSON.stringify(body) });
  }

  /**
   * POST /v1/vault/activity: the approval counter's report (activity.ts). `o.keepalive` lets it finish after the page
   * is hidden or gone; the body is at most a few kilobytes, under the browser's keepalive cap.
   */
  async activity(body: ActivityBody, o: { signal: AbortSignal; keepalive: boolean }): Promise<void> {
    await this.request(ACTIVITY_ENDPOINT, { method: 'POST', headers: this.headers(true), body: JSON.stringify(body), signal: o.signal, ...(o.keepalive ? { keepalive: true } : {}) });
  }

  /** POST /v1/identity/token: a partner identity token for the session that signed `body` (identity.ts). */
  async identityToken(body: IdentityTokenBody): Promise<IdentityTokenResponse> {
    return (await this.post('/v1/identity/token', body, isIdentityTokenResponse)).value;
  }

  /**
   * POST /v1/vault/consents or /v1/vault/consents/revoke. An error keeps the response's `Retry-After` as
   * `details.retryAfterS`, for the one code the vault retries (`session_not_visible`).
   */
  private async consentRequest<T>(path: string, payload: object, check: (v: unknown) => v is T, signal?: AbortSignal): Promise<T> {
    const res = await this.fetchFn(`${this.base}${path}`, { method: 'POST', headers: this.headers(true), body: JSON.stringify(payload), credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', ...(signal ? { signal } : {}) });
    let body: Record<string, unknown>;
    try {
      body = await parseApiResponse(res);
    } catch (e) {
      const retryAfterS = Number(res.headers.get('retry-after'));
      if (e instanceof ApiError && Number.isFinite(retryAfterS) && retryAfterS > 0) {
        throw new ApiError(e.status, e.code, e.message, e.nearTx, e.requestId, { ...e.details, retryAfterS });
      }
      throw e;
    }
    if (!check(body)) throw new ApiError(res.status, 'bad_response', `Unexpected ${path} response`, str(body.nearTx), str(body.requestId));
    return body;
  }

  /**
   * POST /v1/vault/consents: records a consent, before the vault uses it. Throws ApiError or a network error; `signal`
   * ends the wait (the vault gives the call up after CONSENT_REGISTER_TIMEOUT_MS).
   */
  registerConsent(body: ConsentRegisterBody, signal?: AbortSignal): Promise<{ counter: number; grantedAtMs: number; expiresAtMs: number }> {
    return this.consentRequest('/v1/vault/consents', body, isConsentRegistered, signal);
  }

  /** POST /v1/vault/consents/revoke: the device stops a consent it holds. Throws ApiError or a network error; `signal` ends the wait. */
  revokeConsent(body: ConsentRevokeBody, signal?: AbortSignal): Promise<{ revoked: boolean }> {
    return this.consentRequest('/v1/vault/consents/revoke', body, isConsentRevoked, signal);
  }

  /**
   * POST /v1/evm/sponsor/prepare or /v1/evm/sponsor/send (D832: the vault's calls only; D856: `body` carries its
   * session proof): the answer's JSON object, unchecked (vault/evm-sponsor.ts reads it strictly). A refusal throws
   * ApiError whose `details` keep the body's extra fields and the `retry-after` header as `retryAfterS` (whole seconds);
   * a network failure or `signal` throws as fetch does.
   */
  async evmSponsor(route: 'prepare' | 'send', body: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const res = await this.fetchFn(`${this.base}/v1/evm/sponsor/${route}`, {
      method: 'POST',
      headers: this.headers(true),
      body: JSON.stringify(body),
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      ...(signal ? { signal } : {}),
    });
    try {
      return await parseApiResponse(res);
    } catch (e) {
      const header = res.headers.get('retry-after');
      const retryAfterS = header !== null && /^(?:0|[1-9][0-9]{0,4})$/u.test(header) ? Number(header) : null;
      if (e instanceof ApiError && retryAfterS !== null && e.details.retryAfterS === undefined) throw new ApiError(e.status, e.code, e.message, e.nearTx, e.requestId, { ...e.details, retryAfterS });
      throw e;
    }
  }

  /** D411: POST /v1/identity/email-consent/state: the app's setting and the session's consent state. */
  async emailConsentState(body: EmailConsentProof & { sealedEmail?: string }): Promise<EmailConsentStateResponse> {
    return (await this.post('/v1/identity/email-consent/state', body, isEmailConsentStateResponse)).value;
  }

  /** D411: POST /v1/identity/email-consent: records a decision for the session's sealed address. */
  async emailConsentDecide(body: EmailConsentProof & { sealedEmail: string; decision: 'granted' | 'declined' }): Promise<'granted' | 'declined'> {
    const isState = (v: unknown): v is { state: 'granted' | 'declined' } => isObj(v) && (v.state === 'granted' || v.state === 'declined');
    return (await this.post('/v1/identity/email-consent', body, isState)).value.state;
  }

  /** D411: POST /v1/identity/email-consent/revoke: every address of this app and account stops being shared. */
  async emailConsentRevoke(body: EmailConsentProof): Promise<void> {
    const isRevoked = (v: unknown): v is { state: 'declined' } => isObj(v) && v.state === 'declined';
    await this.post('/v1/identity/email-consent/revoke', body, isRevoked);
  }
}
