// Errors the partner client raises (docs/batch-b-spec.md "Envelope" error table, "EIP-1193", "Stellar Wallets Kit
// module"). The vault's replies carry a numeric (EIP-1193 style) or string code; `hana.*` methods reject with a
// HanaError holding that code as is. The EIP-1193 provider must reject with numeric codes only, so string codes are
// mapped there (toProviderRpcError), and the SWK module maps to SWK's `{code, message, ext}` shape (toSwkError).
//
// D405: an error that came from a Hana API answer carries that request's ID in `data.requestId` (from a vault of this
// SDK's version or later), which is what a partner sends Hana's support with the Support ID. It is read only in its
// exact shape (core `isApiRequestId`); a value of any other shape is dropped here.
//
// D1156: a 4001 says why in `data.reason` (`rejected`, `window_closed`, `timed_out`: core USER_REJECTED_REASONS) from
// a vault of this SDK's version or later. Only those three are kept on a 4001; any other value is dropped, so a 4001
// without one (an older vault, or a cause none of them names) is unknown, never a Reject.
import { ErrorCode, type HanaErrorCode, type ProtocolError, isApiRequestId, isUserRejectedReason } from '@hana-id/core';
import { userMessageFor } from './user-messages.ts';

/** JSON-RPC codes the client itself uses (EIP-1474): bad arguments, an internal fault, a rate limit. */
export const RpcCode = {
  invalidParams: -32602,
  internal: -32603,
  limitExceeded: -32005,
} as const;

export type ClientErrorCode = HanaErrorCode | (typeof RpcCode)[keyof typeof RpcCode];

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** `data.requestId` when it is a request ID, else null. */
const requestIdIn = (data: unknown): string | null => (isObj(data) && isApiRequestId(data.requestId) ? data.requestId : null);

/** `data` without a `requestId` that isn't one, and for a 4001 without a `reason` that isn't one; anything else as it came. */
function checkedData(code: unknown, data: unknown): unknown {
  if (!isObj(data)) return data;
  const badId = Object.hasOwn(data, 'requestId') && !isApiRequestId(data.requestId);
  const badReason = code === ErrorCode.userRejected && Object.hasOwn(data, 'reason') && !isUserRejectedReason(data.reason);
  if (!badId && !badReason) return data;
  const rest: Record<string, unknown> = { ...data };
  if (badId) delete rest.requestId;
  if (badReason) delete rest.reason;
  return Object.keys(rest).length === 0 ? undefined : rest;
}

// D871.
/**
 * The errors of a sponsored EVM action (HanaSponsorError marks itself, and toProviderRpcError carries the mark to
 * the EIP-1193 provider's error), so `userMessage` reads a reason name that the NEAR relay shares as the action's. A
 * WeakSet, so the errors' own fields, equality and JSON stay as they are.
 */
const sponsoredErrors = new WeakSet<Error>();
export const markSponsored = <E extends Error>(e: E): E => {
  sponsoredErrors.add(e);
  return e;
};

/** What `hana.*` methods reject with. `code` is the vault's code, or one of RpcCode for a client-side check. */
export class HanaError extends Error {
  override readonly name = 'HanaError';
  readonly code: ClientErrorCode;
  readonly data?: unknown;

  constructor(code: ClientErrorCode, message: string, data?: unknown) {
    super(message);
    this.code = code;
    if (data !== undefined) this.data = data;
  }

  /**
   * The Hana API request this failure came from (`data.requestId`), or null: an error that never reached the API
   * (a check in the SDK or the vault, the user's cancel, a network failure), or from a vault before the field. Send it
   * to Hana with the user's Support ID.
   */
  get requestId(): string | null {
    return requestIdIn(this.data);
  }

  /**
   * A plain sentence to show the user ("You rejected this in Journear Passport, or closed it. Nothing was
   * approved."), worked out from `code` and `data.reason` alone; `message` stays the developer's. A getter, so the
   * error's own fields are as before.
   */
  get userMessage(): string {
    // A plain HanaError's shared reason names are the NEAR relay's; a HanaSponsorError's, the sponsored action's.
    return userMessageFor(this.code, this.data, sponsoredErrors.has(this) ? 'sponsored_action' : 'near_relay');
  }

  static from(e: ProtocolError): HanaError {
    return new HanaError(e.code, e.message, checkedData(e.code, e.data));
  }
}

/** Default messages for the codes the client raises itself. */
const MESSAGES: Partial<Record<ClientErrorCode, string>> = {
  [ErrorCode.disconnected]: 'The Journear Passport vault is disconnected',
  [ErrorCode.chainNotConfigured]: 'This EVM chain is not configured',
  [ErrorCode.unsupportedMethod]: 'Unsupported method',
  [ErrorCode.unauthorized]: 'Not logged in to Journear Passport',
  vault_unavailable: "The Journear Passport vault didn't load (check the page's CSP frame-src and the network)",
  popup_blocked: 'The browser blocked the Journear Passport sign-in window',
  coop_blocks_popup: "The Journear Passport sign-in window closed before it connected (the page's Cross-Origin-Opener-Policy may be same-origin)",
  login_timeout: "The Journear Passport sign-in window didn't connect in time",
  login_cancelled: 'The sign-in was cancelled',
};

export const hanaError = (code: ClientErrorCode, message?: string, data?: unknown): HanaError =>
  new HanaError(code, message ?? MESSAGES[code] ?? String(code), data);

/** Any thrown value as a HanaError (a non-HanaError becomes an internal error; its message is kept, nothing else). */
export function asHanaError(e: unknown): HanaError {
  if (e instanceof HanaError) return e;
  return new HanaError(RpcCode.internal, e instanceof Error ? e.message : 'Internal error');
}

// ---- EIP-1193 ----

/** EIP-1193 `ProviderRpcError`: always a numeric code. */
export class ProviderRpcError extends Error {
  override readonly name = 'ProviderRpcError';
  readonly code: number;
  readonly data?: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.code = code;
    if (data !== undefined) this.data = data;
  }

  /**
   * The plain sentence for the user, as on a HanaError: from the Journear Passport code in `data.code` (and its
   * `data.data.reason`) when there is one, else from this numeric code and `data`.
   */
  get userMessage(): string {
    const d = this.data as { code?: unknown; data?: unknown } | undefined;
    // The provider's errors are EVM ones: a shared reason name reads as a sponsored action's (marked or not).
    const source = sponsoredErrors.has(this) ? 'sponsored_action' : undefined;
    return typeof d === 'object' && d !== null && typeof d.code === 'string' ? userMessageFor(d.code, d.data, source) : userMessageFor(this.code, this.data, source);
  }
}

/**
 * The numeric code an EIP-1193 caller sees for a Hana string code. A sign-in that didn't complete (cancelled, timed
 * out, blocked, closed) is 4001, which wagmi, viem and ethers treat as "user rejected"; a dead vault is 4900; a rate
 * limit is -32005; anything else is -32603. The Hana code is kept in `data.code`, and the API request ID in
 * `data.requestId`, as on a HanaError with a numeric code.
 */
const STRING_TO_NUMERIC: Partial<Record<string, number>> = {
  login_cancelled: ErrorCode.userRejected,
  login_timeout: ErrorCode.userRejected,
  popup_blocked: ErrorCode.userRejected,
  coop_blocks_popup: ErrorCode.userRejected,
  vault_unavailable: ErrorCode.disconnected,
  rate_limited: RpcCode.limitExceeded,
};

export function toProviderRpcError(e: unknown): ProviderRpcError {
  if (e instanceof ProviderRpcError) return e;
  const h = asHanaError(e);
  const out = toProviderRpcErrorOf(h);
  return sponsoredErrors.has(h) ? markSponsored(out) : out;
}

function toProviderRpcErrorOf(h: HanaError): ProviderRpcError {
  if (typeof h.code === 'number') return new ProviderRpcError(h.code, h.message, h.data);
  const requestId = h.requestId;
  const code = STRING_TO_NUMERIC[h.code] ?? RpcCode.internal;
  // D1156: a sign-in whose window the user closed is a 4001 `window_closed`, as a closed approval window is.
  const closed = code === ErrorCode.userRejected && h.code === 'login_cancelled' && isObj(h.data) && h.data.reason === 'popup_closed';
  const data = { code: h.code, ...(closed ? { reason: 'window_closed' } : {}), ...(requestId === null ? {} : { requestId }), ...(h.data === undefined ? {} : { data: h.data }) };
  return new ProviderRpcError(code, h.message, data);
}

// ---- Stellar Wallets Kit ----

/**
 * SWK's error shape (`{code, message, ext?}`): a number code, with the Hana string code in `ext[0]` and the API request
 * ID, when there is one, in `ext[1]`. 4001 is a rejection.
 */
export interface SwkError {
  code: number;
  message: string;
  ext?: string[];
}

export function toSwkError(e: unknown): SwkError {
  const p = toProviderRpcError(e);
  const hanaCode = (p.data as { code?: unknown } | undefined)?.code;
  const requestId = requestIdIn(p.data);
  return typeof hanaCode === 'string' ? { code: p.code, message: p.message, ext: requestId === null ? [hanaCode] : [hanaCode, requestId] } : { code: p.code, message: p.message };
}
