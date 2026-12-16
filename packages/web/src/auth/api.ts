// The Hana API calls the auth pages make (docs/batch-b-spec.md "API changes"). Calls on behalf of a partner carry
// `x-hana-key` (the app's publishable key) and `x-hana-parent-origin` (the partner origin the vault pinned), which
// appGate checks against the app's origins; the browser adds `Origin: authOrigin`.
//
// SECURITY: login bodies carry a Google ID token and relay bodies its ciphertext. Nothing here logs a body or puts one
// in an error message.
import {
  ApiError,
  type AppConfig,
  type LoginBody,
  LOGIN_RELAY_PATH,
  type LoginResponse,
  RELAY_ID_HEADER,
  RELAY_ID_PATTERN,
  type RelayCiphertext,
  type RelayReadResponse,
  type EmailConsentProof,
  isAppConfig,
  isLoginResponse,
  isRelayReadResponse,
  parseApiResponse,
} from '@hana-id/core';

export type Fetch = typeof fetch;

/** D1118: how long writeRelay waits before it sends a write that got no HTTP answer once more. */
export const RELAY_RESEND_WAIT_MS = 1000;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export interface AuthApi {
  /** `GET /v1/app` for the app `pk` serving `parentOrigin`. */
  getApp(pk: string, parentOrigin: string): Promise<AppConfig>;
  /**
   * `POST /v1/login-relay` with the slot's id in `x-hana-relay-id` (callback; D984). Resolves on 204; throws ApiError
   * (409 `relay_used`, …) or a network error. D1118: a send with no HTTP answer at all (fetch rejects) is sent once
   * more, the same body, after RELAY_RESEND_WAIT_MS; an HTTP answer is never sent again. After a first send with no
   * answer, `relay_used` on the second counts as written (the first may have reached the API with only its answer
   * lost); `relay_used` on a first send is still an error.
   */
  writeRelay(relayId: string, value: RelayCiphertext): Promise<void>;
  /** `GET /v1/login-relay?wait=…` with `x-hana-relay-id` (export window; D984): the value, or null if still empty after `waitS`. */
  readRelay(relayId: string, readKey: string, waitS: number): Promise<RelayReadResponse | null>;
  /** `POST /v1/login` (export window). */
  login(pk: string, parentOrigin: string, body: LoginBody): Promise<LoginResponse>;
  /**
   * D411: `POST /v1/identity/email-consent/preview` (the email sharing sheet): the sealed address, opened by the API
   * with the vault's single-use preview proof. Never logged; the caller shows it and drops it.
   */
  emailPreview(pk: string, parentOrigin: string, body: EmailConsentProof & { sealedEmail: string }): Promise<string>;
}

const bad = (what: string): ApiError => new ApiError(502, 'bad_response', `Unexpected ${what} response`, null, null);

export function authApi(apiUrl: string, fetchFn: Fetch = (...args) => fetch(...args), wait: (ms: number) => Promise<void> = sleep): AuthApi {
  const base = new URL(apiUrl).origin;
  const init = (extra: RequestInit): RequestInit => ({ cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', ...extra });
  const appHeaders = (pk: string, parentOrigin: string) => ({ 'x-hana-key': pk, 'x-hana-parent-origin': parentOrigin });
  // D984: one URL for every slot (the browser keeps its preflight for it), the slot's id in a header (in no URL).
  const relayUrl = `${base}${LOGIN_RELAY_PATH}`;
  const relayIdHeader = (relayId: string): Record<string, string> => {
    if (!RELAY_ID_PATTERN.test(relayId)) throw new Error('Malformed relayId');
    return { [RELAY_ID_HEADER]: relayId };
  };

  return {
    async getApp(pk, parentOrigin) {
      const body = await parseApiResponse(await fetchFn(`${base}/v1/app`, init({ headers: { accept: 'application/json', ...appHeaders(pk, parentOrigin) } })));
      if (!isAppConfig(body)) throw bad('/v1/app');
      return body;
    },

    async writeRelay(relayId, value) {
      // keepalive: the callback closes its window right after this resolves, and a navigation must not cancel it.
      // One body for both sends: the same ciphertext, never encrypted again.
      const headers = { 'content-type': 'application/json', ...relayIdHeader(relayId) };
      const body = JSON.stringify({ iv: value.iv, ct: value.ct });
      const send = () => fetchFn(relayUrl, init({ method: 'POST', keepalive: true, headers, body }));
      let resent = false;
      let res: Response;
      try {
        res = await send();
      } catch {
        // D1118: no HTTP answer at all (the network changed, the connection dropped). Once more, after a short wait.
        await wait(RELAY_RESEND_WAIT_MS);
        resent = true;
        res = await send();
      }
      if (res.status === 204) return;
      try {
        await parseApiResponse(res);
      } catch (err) {
        // D1118: the first send may have reached the API with only its answer lost. Its slot then holds this window's
        // ciphertext, or a value the vault can't open under the login's relay key and refuses (token_invalid).
        if (resent && err instanceof ApiError && err.status === 409 && err.code === 'relay_used') return;
        throw err;
      }
      throw bad('relay write');
    },

    async readRelay(relayId, readKey, waitS) {
      const wait = Math.min(25, Math.max(1, Math.floor(waitS)));
      const res = await fetchFn(`${relayUrl}?wait=${wait}`, init({ headers: { accept: 'application/json', ...relayIdHeader(relayId), 'x-hana-relay-key': readKey } }));
      if (res.status === 204) return null;
      const body = await parseApiResponse(res);
      if (!isRelayReadResponse(body)) throw bad('relay read');
      return body;
    },

    async emailPreview(pk, parentOrigin, body) {
      const res = await fetchFn(
        `${base}/v1/identity/email-consent/preview`,
        init({ method: 'POST', headers: { 'content-type': 'application/json', ...appHeaders(pk, parentOrigin) }, body: JSON.stringify(body) }),
      );
      const out = await parseApiResponse(res);
      const email = out.email;
      if (typeof email !== 'string' || email.length < 3 || email.length > 254 || !email.includes('@')) throw bad('email preview');
      return email;
    },

    async login(pk, parentOrigin, body) {
      const res = await fetchFn(
        `${base}/v1/login`,
        init({ method: 'POST', headers: { 'content-type': 'application/json', ...appHeaders(pk, parentOrigin) }, body: JSON.stringify(body) }),
      );
      const out = await parseApiResponse(res);
      if (!isLoginResponse(out)) throw bad('/v1/login');
      return out;
    },
  };
}
