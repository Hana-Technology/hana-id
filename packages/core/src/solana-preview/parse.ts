// The test run's strict reader of provider answers: the JSON-RPC envelope, getMultipleAccounts and
// simulateTransaction. Anything out of shape is `malformed`, so it is "unavailable" and never shown; a provider's own
// refusal is `refused` (rate limits included), an unknown method or parameter `unsupported`, a node behind the minimum
// slot asked `stale`. Lamports must be exact: a number past 2^53 (which JSON can't carry exactly) is out of shape.
import { base64Decode } from '../bytes.ts';
import { isSolanaAddress } from '../addresses.ts';
import type { PreviewUnavailableWhy, SolanaAccountRead, SolanaSimulation } from './types.ts';

/** A provider answer the test run can't use, with the quiet reason. */
export class SolanaReadError extends Error {
  constructor(
    readonly why: PreviewUnavailableWhy,
    message: string,
  ) {
    super(message);
    this.name = 'SolanaReadError';
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const bad = (message: string): never => {
  throw new SolanaReadError('malformed', message);
};

/** JSON-RPC error codes, by what they mean for the test run. */
const UNSUPPORTED_CODES = new Set([-32601, -32602]);
/** "Minimum context slot has not been reached" (the node lags the slot asked). */
const MIN_SLOT_NOT_REACHED = -32016;

/**
 * The `result` of a JSON-RPC answer `text` to the call with this `id`. Throws SolanaReadError: `malformed` for
 * anything but the envelope exactly (`jsonrpc` "2.0", the same id, a `result` or an `error`); for an `error`, by its
 * code: `unsupported` (method or parameters), `stale` (minimum slot not reached), else `refused`.
 */
export function rpcResult(text: string, id: number): unknown {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return bad('not JSON');
  }
  if (!isObj(body) || body.jsonrpc !== '2.0' || body.id !== id) return bad('not this call’s JSON-RPC answer');
  if (body.error !== undefined) {
    const code = isObj(body.error) && typeof body.error.code === 'number' ? body.error.code : null;
    if (code !== null && UNSUPPORTED_CODES.has(code)) throw new SolanaReadError('unsupported', `JSON-RPC error ${code}`);
    if (code === MIN_SLOT_NOT_REACHED) throw new SolanaReadError('stale', 'the minimum slot is not reached');
    throw new SolanaReadError('refused', `JSON-RPC error ${code ?? '?'}`);
  }
  if (!('result' in body)) return bad('no result');
  return body.result;
}

/** A slot: a safe integer, 0 or more. */
function slotOf(context: unknown): number {
  if (!isObj(context) || !Number.isSafeInteger(context.slot) || (context.slot as number) < 0) return bad('no slot');
  return context.slot as number;
}

/** One account as getMultipleAccounts and simulateTransaction give it in base64: or null for none. */
export function parseAccount(v: unknown): SolanaAccountRead {
  if (v === null) return null;
  if (!isObj(v)) return bad('an account is not an object');
  const { lamports, owner, data, executable, space } = v;
  if (typeof lamports !== 'number' || !Number.isSafeInteger(lamports) || lamports < 0) return bad('lamports not an exact whole number');
  if (!isSolanaAddress(owner)) return bad('owner not an address');
  if (typeof executable !== 'boolean') return bad('executable not a flag');
  if (!Array.isArray(data) || data.length !== 2 || data[1] !== 'base64' || typeof data[0] !== 'string') return bad('data not base64');
  let size: number;
  try {
    size = base64Decode(data[0]).length;
  } catch {
    return bad('data not base64');
  }
  // `space` (newer nodes) must say the same size as the data.
  if (space !== undefined && space !== size) return bad('space is not the data’s size');
  return { lamports: BigInt(lamports), owner, data: data[0], executable };
}

/** getMultipleAccounts' result for `n` addresses: its slot and the accounts in the order asked. */
export function parseAccounts(result: unknown, n: number): { slot: number; accounts: SolanaAccountRead[] } {
  if (!isObj(result) || !Array.isArray(result.value) || result.value.length !== n) return bad('getMultipleAccounts: not one answer per address');
  return { slot: slotOf(result.context), accounts: (result.value as unknown[]).map(parseAccount) };
}

/** Keys sorted, so the same error from two providers is the same text. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (isObj(v)) {
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

/**
 * simulateTransaction's result for `n` watched addresses: its slot, and either the error or the accounts after it (with
 * the run's own starting balances and fee when the provider gives them: newer nodes do). A success must carry one
 * account per address asked, and its pre-balances (when given) exactly one per account key of the message (`keys`); a replacement blockhash (the reader asks for none) is out of shape: that provider didn't
 * run the transaction as given.
 */
export function parseSimulation(result: unknown, n: number, keys: number): { slot: number; simulation: SolanaSimulation } {
  if (!isObj(result) || !isObj(result.value)) return bad('simulateTransaction: no value');
  const slot = slotOf(result.context);
  const v = result.value;
  if (v.replacementBlockhash !== undefined && v.replacementBlockhash !== null) return bad('simulateTransaction: the blockhash was replaced');
  if (!('err' in v)) return bad('simulateTransaction: no err field');
  if (v.err !== null) {
    if (typeof v.err !== 'string' && !isObj(v.err)) return bad('simulateTransaction: err out of shape');
    return { slot, simulation: { ok: false, err: canonicalJson(v.err) } };
  }
  if (!Array.isArray(v.accounts) || v.accounts.length !== n) return bad('simulateTransaction: not one account per address');
  const exact = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;
  let pre: bigint[] | null = null;
  if (v.preBalances !== undefined && v.preBalances !== null) {
    if (!Array.isArray(v.preBalances) || v.preBalances.length !== keys || !v.preBalances.every(exact)) return bad('simulateTransaction: preBalances out of shape');
    pre = (v.preBalances as number[]).map((x) => BigInt(x));
  }
  let fee: bigint | null = null;
  if (v.fee !== undefined && v.fee !== null) {
    if (!exact(v.fee)) return bad('simulateTransaction: fee out of shape');
    fee = BigInt(v.fee);
  }
  return { slot, simulation: { ok: true, after: (v.accounts as unknown[]).map(parseAccount), pre, fee } };
}
