// Transaction building, signing and outcome decoding (ported from legacy/relayer/embed-relayer.ts).
import { KeyPair, type KeyPairString } from '@near-js/crypto';
import { actionCreators, createTransaction, encodeTransaction, Signature, SignedTransaction } from '@near-js/transactions';
import { baseDecode, baseEncode } from '@near-js/utils';
import { type CallStop, callStop } from '../call-limit.ts';
import { type LinkTally, linkTallyOf } from '../link-usage.ts';
import { failedBlockHash, failedExecutor, failureText, isSettled, statusObject } from './outcome.ts';
import { type FinalOutcome, type Rpc, decodeSuccessValue, isTransient, isUnknownTx } from './rpc.ts';

export { failedExecutor, failureText, isSettled };

/** 300 Tgas, as the legacy relayer (derive_key waits on the MPC through a yield/resume). */
export const RELAY_GAS = 300_000_000_000_000n;
/** How long to wait for an outcome (the MPC answers a few blocks after the request). */
export const OUTCOME_TIMEOUT_MS = 60_000;
const POLL_MS = 400;

export interface ContractCall {
  method: string;
  args: Record<string, unknown>;
  gas?: bigint;
}

export function parseKeyPair(secret: string): KeyPair {
  if (!/^ed25519:[1-9A-HJ-NP-Za-km-z]+$/u.test(secret)) throw new Error('Relayer keys must be ed25519:<base58> secret keys');
  return KeyPair.fromString(secret as KeyPairString);
}

export interface SignedTx {
  bytes: Uint8Array;
  /** base58 sha256 of the borsh-encoded transaction. */
  hash: string;
}

export async function signFunctionCall(opts: {
  keyPair: KeyPair;
  signerId: string;
  receiverId: string;
  nonce: bigint;
  blockHash: string;
  call: ContractCall;
}): Promise<SignedTx> {
  const publicKey = opts.keyPair.getPublicKey();
  const tx = createTransaction(
    opts.signerId,
    publicKey,
    opts.receiverId,
    opts.nonce,
    [actionCreators.functionCall(opts.call.method, opts.call.args, opts.call.gas ?? RELAY_GAS, 0n)],
    baseDecode(opts.blockHash),
  );
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(encodeTransaction(tx))));
  const signed = new SignedTransaction({
    transaction: tx,
    signature: new Signature({ keyType: publicKey.keyType, data: opts.keyPair.sign(hash).signature }),
  });
  return { bytes: signed.encode(), hash: baseEncode(hash) };
}

/** Gas and tokens a settled transaction burnt, summed over the transaction and every receipt (burntGas). */
export interface GasSum {
  gasBurnt: bigint;
  tokensBurnt: bigint;
}

const U64_MAX = (1n << 64n) - 1n;
const U128_MAX = (1n << 128n) - 1n;

/** A u64 `gas_burnt` (a JSON number, or a decimal string) or a u128 `tokens_burnt` (a decimal string), else null. */
function burnt(v: unknown, max: bigint): bigint | null {
  if (typeof v === 'number') return Number.isSafeInteger(v) && v >= 0 ? BigInt(v) : null;
  if (typeof v !== 'string' || !/^(0|[1-9]\d{0,38})$/u.test(v)) return null;
  const n = BigInt(v);
  return n <= max ? n : null;
}

/**
 * The BigInt sums of `gas_burnt` and `tokens_burnt` over `transaction_outcome` and every `receipts_outcome` (refund
 * receipts included), as the ledger records them (docs/batch-c-spec.md "Gas"). Null when the outcome has no
 * transaction outcome or a value isn't a well-formed amount: a guess is never recorded. At EXECUTED_OPTIMISTIC (the
 * relay's wait) the figure is provisional; settlement re-reads the transaction at FINAL.
 */
export function burntGas(outcome: Partial<FinalOutcome>): GasSum | null {
  const steps = outcome.transaction_outcome ? [outcome.transaction_outcome, ...(outcome.receipts_outcome ?? [])] : null;
  if (!steps) return null;
  let gasBurnt = 0n;
  let tokensBurnt = 0n;
  for (const step of steps) {
    const gas = burnt(step?.outcome?.gas_burnt, U64_MAX);
    const tokens = burnt(step?.outcome?.tokens_burnt, U128_MAX);
    if (gas === null || tokens === null) return null;
    gasBurnt += gas;
    tokensBurnt += tokens;
  }
  return { gasBurnt, tokensBurnt };
}

/**
 * A `failure` carries the panic text in `error` and the failed receipt's executor (failedExecutor). A settled outcome
 * (ok, failure, or a value that isn't JSON) also carries what it burnt, when the RPC reported it (burntGas).
 */
export type Outcome =
  | { ok: true; value: unknown; gas?: GasSum | null; linkTally?: LinkTally | null }
  | { ok: false; kind: 'failure'; error: string; executor: string | null; block: string | null; gas?: GasSum | null }
  | { ok: false; kind: 'rpc' | 'timeout' | 'dropped'; error: string; gas?: GasSum | null; stopped?: CallStop };

/** How often (at most) to ask `superseded` while the tx is unknown, and how many answers in a row count. */
export const DROP_CHECK_MS = 2_000;
const DROP_CHECKS = 2;

/** Thrown inside `before` when the instant passes first. */
export class DeadlinePassed extends Error {
  constructor() {
    super('deadline passed');
  }
}

/** `p`, or DeadlinePassed once the clock reaches `notAfterMs` (undefined: `p` as it is). A late rejection of `p` is swallowed. */
export function before<T>(p: Promise<T>, notAfterMs: number | undefined): Promise<T> {
  if (notAfterMs === undefined) return p;
  const left = notAfterMs - Date.now();
  p.catch(() => undefined);
  if (left <= 0) return Promise.reject(new DeadlinePassed());
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new DeadlinePassed()), left)));
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

export interface WaitOptions {
  timeoutMs?: number;
  /**
   * An instant after which the wait is over whatever is in flight (D972, a passkey login's relay): the wait ends at the
   * earlier of this and `timeoutMs`, and a poll (or a `superseded` read) still unanswered at it is abandoned. Absent
   * (every other caller): only `timeoutMs`, checked between polls, as before.
   */
  notAfterMs?: number;
  /** The signer contract: its receipts' NEP-297 `identity_link*` log lines are tallied (counts only, D445). */
  linkEventsFrom?: string;
  /**
   * Asked while the node reports the tx as unknown: true when it can no longer be included (the access key's nonce
   * has already reached the tx's nonce through other txs). Two answers in a row, DROP_CHECK_MS apart, end the wait
   * with `dropped` (never executed: safe to send again with a new nonce).
   */
  superseded?: () => Promise<boolean>;
}

/**
 * Waits for a broadcast tx's outcome by polling `tx` (RELAY_WAIT_UNTIL). Starts from `initial` if send_tx already settled.
 * Transient errors (see isTransient) keep polling until the deadline. Never holds any lock: callers run this outside
 * the nonce critical section.
 */
export async function waitForOutcome(rpc: Rpc, txHash: string, senderId: string, initial?: Partial<FinalOutcome> | null, opts: WaitOptions | number = {}): Promise<Outcome> {
  const { timeoutMs = OUTCOME_TIMEOUT_MS, superseded, linkEventsFrom, notAfterMs } = typeof opts === 'number' ? { timeoutMs: opts, notAfterMs: undefined } : opts;
  let outcome: Partial<FinalOutcome> | null = initial ?? null;
  const deadline = notAfterMs === undefined ? Date.now() + timeoutMs : Math.min(Date.now() + timeoutMs, notAfterMs);
  const timedOut: Outcome = { ok: false, kind: 'timeout', error: 'Timed out waiting for the transaction outcome' };
  let first = true;
  let lastCheck = -Infinity;
  let supersededSeen = 0;
  while (!isSettled(outcome)) {
    if (Date.now() > deadline || (notAfterMs !== undefined && Date.now() >= notAfterMs)) return timedOut;
    if (!first) await new Promise((r) => setTimeout(r, POLL_MS));
    first = false;
    try {
      outcome = await before(rpc.txStatus(txHash, senderId), notAfterMs);
    } catch (err) {
      if (err instanceof DeadlinePassed) return timedOut;
      // D1141: the caller's call budget, or the invocation's subrequests, ran out: the outcome is unknown (as at the
      // deadline), and every later poll would fail the same way, so the wait ends now instead of spinning.
      const stopped = callStop(err);
      if (stopped) return { ...timedOut, stopped };
      if (!isTransient(err)) return { ok: false, kind: 'rpc', error: err instanceof Error ? err.message : String(err) };
      if (superseded && isUnknownTx(err) && Date.now() - lastCheck >= DROP_CHECK_MS) {
        lastCheck = Date.now();
        let gone = false;
        try {
          gone = await before(superseded(), notAfterMs);
        } catch {
          gone = false;
        }
        supersededSeen = gone ? supersededSeen + 1 : 0;
        if (supersededSeen >= DROP_CHECKS) return { ok: false, kind: 'dropped', error: 'The transaction was dropped (its nonce was superseded)' };
      }
    }
  }
  const gas = burntGas(outcome);
  const failure = failureText(outcome);
  if (failure) return { ok: false, kind: 'failure', error: failure, executor: failedExecutor(outcome), block: failedBlockHash(outcome), gas };
  try {
    return { ok: true, value: decodeSuccessValue(statusObject(outcome.status)?.SuccessValue), gas, ...(linkEventsFrom ? { linkTally: linkTallyOf(outcome.receipts_outcome ?? [], linkEventsFrom) } : {}) };
  } catch {
    return { ok: false, kind: 'rpc', error: 'The contract returned a value that is not JSON', gas };
  }
}
