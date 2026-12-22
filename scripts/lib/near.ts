// Minimal NEAR JSON-RPC client for the scripts: view calls, account/key queries, and signed transactions.
// Secret keys stay inside KeyPair objects and are never printed; errors carry RPC text only.
import { createHash } from 'node:crypto';
import type { KeyPair, PublicKey } from '@near-js/crypto';
import { type Action, createTransaction, encodeTransaction, Signature, SignedTransaction } from '@near-js/transactions';
import { baseDecode, baseEncode, parseNearAmount } from '@near-js/utils';

export const TGAS = 1_000_000_000_000n;
/** Code hash NEAR reports for an account with no contract. */
export const EMPTY_CODE_HASH = '11111111111111111111111111111111';
/** Storage staking cost: 1e19 yoctoNEAR per byte (0.00001 NEAR). */
export const STORAGE_YOCTO_PER_BYTE = 10_000_000_000_000_000_000n;

interface RpcErrorBody {
  name?: string;
  cause?: { name?: string; info?: unknown };
  data?: unknown;
  message?: string;
}

export class RpcError extends Error {
  constructor(
    message: string,
    readonly rpc: RpcErrorBody,
  ) {
    super(message);
  }
}

function rpcErrorText(e: RpcErrorBody): string {
  return [e.cause?.name ?? e.name, typeof e.data === 'string' ? e.data : JSON.stringify(e.data ?? e.cause?.info ?? e.message)].filter(Boolean).join(': ');
}

export interface AccountView {
  amount: string;
  locked: string;
  code_hash: string;
  storage_usage: number;
}

export interface AccessKeyView {
  nonce: number;
  permission: 'FullAccess' | { FunctionCall: { allowance: string | null; receiver_id: string; method_names: string[] } };
}

export interface AccessKeyListEntry {
  public_key: string;
  access_key: AccessKeyView;
}

/** One receipt's logs and the account that executed it. */
export interface ReceiptLogs {
  executor: string;
  logs: string[];
}

export interface FinalOutcome {
  status: { SuccessValue?: string; Failure?: unknown };
  receipts_outcome: { outcome: { logs: string[]; status: { Failure?: unknown }; executor_id?: string } }[];
  transaction: { hash: string };
}

/** The first failure anywhere in the receipt tree, as readable text (ported from the legacy relayer). */
export function failureText(outcome: FinalOutcome): string | null {
  const failed = outcome.receipts_outcome.find((r) => r.outcome.status.Failure);
  const failure = outcome.status.Failure ?? failed?.outcome.status.Failure;
  if (!failure) return null;
  const text = JSON.stringify(failure);
  const panic = /"panic_msg":"([^"]+)"/u.exec(text)?.[1] ?? /ExecutionError":"([^"]+)"/u.exec(text)?.[1];
  return panic ?? text;
}

/** Decodes a `SuccessValue` (base64 JSON) or returns null for an empty value. */
export function successValue(outcome: FinalOutcome): unknown {
  const v = outcome.status.SuccessValue;
  if (!v) return null;
  const text = Buffer.from(v, 'base64').toString('utf8');
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/** NEAR's account `code_hash` of a wasm: base58(sha256(code)). */
export function codeHashOf(code: Uint8Array): string {
  return baseEncode(new Uint8Array(createHash('sha256').update(code).digest()));
}

/** NEAR amount string ("1", "0.5") → yoctoNEAR. */
export function nearToYocto(amount: string): bigint {
  if (!/^\d+(\.\d+)?$/u.test(amount)) throw new Error(`Invalid NEAR amount: ${amount}`);
  const yocto = parseNearAmount(amount);
  if (yocto === null) throw new Error(`Invalid NEAR amount: ${amount}`);
  return BigInt(yocto);
}

/** yoctoNEAR → "1.2345 NEAR" (4 decimals, rounded down). */
export function formatNear(yocto: bigint): string {
  const whole = yocto / 10n ** 24n;
  const frac = ((yocto % 10n ** 24n) / 10n ** 20n).toString().padStart(4, '0');
  return `${whole}.${frac} NEAR`;
}

/** A read that used up the retries' time limit with no answer (never retried; `sendTx`'s wait treats it as a timeout). */
export class ReadTimeLimit extends Error {}

const isTimeout = (err: unknown) => err instanceof ReadTimeLimit || /TIMEOUT|UNKNOWN_TRANSACTION/u.test((err as Error).message);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface TxSigner {
  accountId: string;
  keyPair: KeyPair;
}

/** What a caller of `sendTx` may learn as it happens (public values only). */
export interface SendTxOptions {
  /**
   * Called once the transaction is signed and before it is sent, with its hash, nonce and public key: from then on
   * it may reach the chain. An error before this call means nothing was signed or sent.
   */
  onSigned?: (t: { hash: string; nonce: string; publicKey: string }) => void;
}

/**
 * The JSON-RPC methods that only read, and so are retried when the node gives no answer (an allow-list: any method not
 * here, `send_tx` and `broadcast_tx_*` first, is sent exactly once). The Tech Lead's 2026-12-18 choice: reads retry
 * for about 20 s, in the terminal commands too; sends never retry automatically.
 */
export const READ_METHODS: ReadonlySet<string> = new Set(['status', 'block', 'query', 'tx']);

/** A read to retry: a READ_METHODS method, and `tx` only as a status read by hash (never with a signed transaction). */
export function isRetriedRead(method: string, params: unknown): boolean {
  if (!READ_METHODS.has(method)) return false;
  if (method !== 'tx') return true;
  const p = params as Record<string, unknown> | null;
  return !!p && typeof p === 'object' && !Array.isArray(p) && typeof p.tx_hash === 'string' && !('signed_tx_base64' in p);
}
/** HTTP statuses that mean "no answer, try again later": too many requests, timeout, the gateway's 502/503/504. */
const RETRY_STATUSES: ReadonlySet<number> = new Set([408, 429, 502, 503, 504]);
export const READ_MAX_TRIES = 4;
/** No wait would end past this since the first try: about 20 s in all. */
export const READ_RETRY_BUDGET_MS = 20_000;
/** A `Retry-After` above this is waited for this long only. */
export const RETRY_AFTER_CAP_MS = 10_000;
const BACKOFF_MS = [1_000, 2_000, 4_000];

export interface RetryDeps {
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** In [0, 1): the jitter. */
  random?: () => number;
  /** One line per retry (default: stderr, so a command's own output is unchanged). */
  log?: (line: string) => void;
  /** A signal that aborts after `ms` (default `AbortSignal.timeout`): the rest of the time limit for one try. */
  timeoutSignal?: (ms: number) => AbortSignal;
}

/** No answer from the node: a status in RETRY_STATUSES or a network failure (not a JSON-RPC error, which is an answer). */
class NoAnswer extends Error {
  constructor(
    /** What the caller gets when no retry follows: the error as it was before retries. */
    readonly original: Error,
    readonly reason: string,
    readonly retryAfterMs?: number,
    /** The HTTP status; undefined for a network failure. */
    readonly status?: number,
  ) {
    super(original.message);
  }
}

const unwrap = (err: unknown) => (err instanceof NoAnswer ? err.original : err);

/** `Retry-After` as seconds or an HTTP date, in ms from `now`; undefined when absent or unreadable. */
export function retryAfterMs(header: string | null, now: number): number | undefined {
  if (!header) return undefined;
  if (/^\d+$/u.test(header.trim())) return Number(header.trim()) * 1000;
  const at = Date.parse(header);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}

/**
 * A fetch rejection that is a network failure: fetch's own `TypeError: fetch failed` only. Not a bad URL, not a
 * caller's timeout abort.
 */
export const isNetworkError = (err: unknown) => err instanceof TypeError && err.message === 'fetch failed';

/**
 * True for an error NearRpc already retried as "no answer" (HTTP 408/429/502/503/504, a network failure, the time limit):
 * a caller's own retry loop should not retry it again. A JSON-RPC answer (`UNKNOWN_BLOCK`, …) is false.
 */
export function isNoAnswerError(err: unknown): boolean {
  if (err instanceof ReadTimeLimit || isNetworkError(err)) return true;
  return err instanceof Error && /^NEAR RPC HTTP (408|429|502|503|504)$/u.test(err.message);
}

export class NearRpc {
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly log: (line: string) => void;
  private readonly timeoutSignal: (ms: number) => AbortSignal;

  /** `timeoutMs`: each request is aborted after it (none by default; an aborted read is not retried). */
  constructor(
    readonly url: string,
    readonly timeoutMs?: number,
    deps: RetryDeps = {},
  ) {
    this.sleep = deps.sleep ?? sleep;
    this.now = deps.now ?? Date.now;
    this.random = deps.random ?? Math.random;
    this.log = deps.log ?? ((line) => console.error(line));
    this.timeoutSignal = deps.timeoutSignal ?? ((ms) => AbortSignal.timeout(ms));
  }

  /**
   * Reads (`isRetriedRead`) are retried on no answer, each try limited to what is left of the 20 s (a try stopped by
   * that limit throws ReadTimeLimit, not retried); anything else is sent once.
   */
  async call<T>(method: string, params: unknown): Promise<T> {
    if (!isRetriedRead(method, params)) return this.once<T>(method, params).catch((err: unknown) => Promise.reject(unwrap(err)));
    const start = this.now();
    for (let attempt = 1; ; attempt++) {
      const limit = this.timeoutSignal(Math.max(1, READ_RETRY_BUDGET_MS - (this.now() - start)));
      try {
        return await this.once<T>(method, params, limit);
      } catch (err) {
        // A JSON-RPC answer that lands as the limit runs out keeps its meaning (an unknown account is still null).
        if (limit.aborted && !(err instanceof RpcError)) throw new ReadTimeLimit(`NEAR RPC gave no answer to ${method} within ${READ_RETRY_BUDGET_MS / 1000} s`);
        if (!(err instanceof NoAnswer) || attempt >= READ_MAX_TRIES) throw unwrap(err);
        const base = BACKOFF_MS[attempt - 1]!;
        const jittered = Math.round(base * (0.8 + 0.4 * this.random()));
        const wait = err.retryAfterMs === undefined ? jittered : Math.min(Math.max(err.retryAfterMs, jittered), RETRY_AFTER_CAP_MS);
        if (this.now() - start + wait > READ_RETRY_BUDGET_MS) throw err.original;
        this.log(`NEAR node busy (${err.reason}): trying again in ${Math.max(1, Math.round(wait / 1000))} s (${attempt + 1} of ${READ_MAX_TRIES})`);
        await this.sleep(wait);
      }
    }
  }

  /** One request. `limit`: the retries' time limit, joined with the caller's own `timeoutMs`. */
  private async once<T>(method: string, params: unknown, limit?: AbortSignal): Promise<T> {
    const signals = [...(this.timeoutMs ? [AbortSignal.timeout(this.timeoutMs)] : []), ...(limit ? [limit] : [])];
    const signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
    let res: Response;
    try {
      res = await fetch(this.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 'hana-id-scripts', method, params }),
        ...(signal ? { signal } : {}),
      });
    } catch (err) {
      if (isNetworkError(err)) throw new NoAnswer(err as Error, (err as Error).message);
      throw err;
    }
    if (RETRY_STATUSES.has(res.status)) {
      throw new NoAnswer(new Error(`NEAR RPC HTTP ${res.status}`), `HTTP ${res.status}`, retryAfterMs(res.headers.get('retry-after'), this.now()), res.status);
    }
    if (!res.ok && res.status !== 400 && res.status !== 500) throw new Error(`NEAR RPC HTTP ${res.status}`);
    const body = (await res.json()) as { result?: T & { error?: string }; error?: RpcErrorBody };
    if (body.error) throw new RpcError(rpcErrorText(body.error), body.error);
    // Query errors (e.g. contract panic in a view) come back as result.error.
    if (body.result && typeof body.result === 'object' && typeof body.result.error === 'string') {
      throw new RpcError(body.result.error, { message: body.result.error });
    }
    return body.result as T;
  }

  async chainId(): Promise<string> {
    const status = await this.call<{ chain_id: string }>('status', []);
    return status.chain_id;
  }

  /** Calls a view method; returns the parsed JSON result. */
  async view<T>(accountId: string, method: string, args: unknown = {}): Promise<T> {
    const result = await this.call<{ result: number[] }>('query', {
      request_type: 'call_function',
      finality: 'final',
      account_id: accountId,
      method_name: method,
      args_base64: Buffer.from(JSON.stringify(args)).toString('base64'),
    });
    const text = Buffer.from(result.result).toString('utf8');
    return (text ? JSON.parse(text) : null) as T;
  }

  /** The account, or null if it doesn't exist. */
  async account(accountId: string): Promise<AccountView | null> {
    try {
      return await this.call<AccountView>('query', { request_type: 'view_account', finality: 'final', account_id: accountId });
    } catch (err) {
      if (/UNKNOWN_ACCOUNT|does not exist/u.test((err as Error).message)) return null;
      throw err;
    }
  }

  /** The size in bytes of the account's contract code (`view_code`), or null when it has none. */
  async codeSize(accountId: string): Promise<number | null> {
    try {
      const r = await this.call<{ code_base64: string }>('query', { request_type: 'view_code', finality: 'final', account_id: accountId });
      return Buffer.from(r.code_base64, 'base64').length;
    } catch (err) {
      if (/NO_CONTRACT_CODE|NoContractCode|CodeDoesNotExist/u.test((err as Error).message)) return null;
      throw err;
    }
  }

  /** The latest final block's time in ms: the clock the contract measures its delays by (`env::block_timestamp_ms`). */
  async blockTimeMs(): Promise<number> {
    const b = await this.call<{ header: { timestamp_nanosec?: string; timestamp?: number } }>('block', { finality: 'final' });
    const ns = b.header.timestamp_nanosec ?? (b.header.timestamp === undefined ? undefined : String(b.header.timestamp));
    if (ns === undefined || !/^\d+$/u.test(ns)) throw new Error('NEAR RPC block answer has no timestamp');
    return Number(BigInt(ns) / 1_000_000n);
  }

  async accessKeys(accountId: string): Promise<AccessKeyListEntry[]> {
    const res = await this.call<{ keys: AccessKeyListEntry[] }>('query', { request_type: 'view_access_key_list', finality: 'final', account_id: accountId });
    return res.keys;
  }

  async accessKey(accountId: string, publicKey: string): Promise<(AccessKeyView & { block_hash: string }) | null> {
    try {
      return await this.call<AccessKeyView & { block_hash: string }>('query', {
        request_type: 'view_access_key',
        finality: 'final',
        account_id: accountId,
        public_key: publicKey,
      });
    } catch (err) {
      if (/UNKNOWN_ACCESS_KEY|does not exist/u.test((err as Error).message)) return null;
      throw err;
    }
  }

  /**
   * Signs and sends one transaction, waits for it to be final, throws on any failure in the receipt tree.
   * `receiptLogs`: each receipt's executor and logs, in the order the RPC lists them (a DAO vote's executed call logs
   * its events there; a reader trusts an event only from the contract it expects, never any receipt's).
   */
  async sendTx(signer: TxSigner, receiverId: string, actions: Action[], timeoutMs = 120_000, o: SendTxOptions = {}): Promise<{ hash: string; value: unknown; receiptLogs?: ReceiptLogs[] }> {
    const publicKey: PublicKey = signer.keyPair.getPublicKey();
    const key = await this.accessKey(signer.accountId, publicKey.toString());
    if (!key) throw new Error(`Key ${publicKey.toString()} is not an access key of ${signer.accountId}`);
    const nonce = BigInt(key.nonce) + 1n;
    const tx = createTransaction(signer.accountId, publicKey, receiverId, nonce, actions, baseDecode(key.block_hash));
    const digest = new Uint8Array(createHash('sha256').update(encodeTransaction(tx)).digest());
    const signed = new SignedTransaction({ transaction: tx, signature: new Signature({ keyType: publicKey.keyType, data: signer.keyPair.sign(digest).signature }) });
    const hash = baseEncode(digest);
    // Signed: from here on the transaction may reach the chain, and every error names it.
    o.onSigned?.({ hash, nonce: nonce.toString(), publicKey: publicKey.toString() });
    try {
      let outcome: FinalOutcome | null = null;
      try {
        // Sent exactly once, never again (not through `call`'s retries).
        outcome = await this.once<FinalOutcome>('send_tx', { signed_tx_base64: Buffer.from(signed.encode()).toString('base64'), wait_until: 'FINAL' });
      } catch (err) {
        // No answer but a 429 (a refusal before it was taken): it may have landed, so wait for it by hash below.
        const unknown = err instanceof NoAnswer && err.status !== 429;
        if (!unknown && !isTimeout(err)) throw new Error(`NEAR rejected transaction ${hash}: ${(unwrap(err) as Error).message}`);
      }
      const deadline = this.now() + timeoutMs;
      const settled = (out: FinalOutcome | null): out is FinalOutcome => !!out && ('SuccessValue' in out.status || 'Failure' in out.status);
      while (!settled(outcome)) {
        if (this.now() > deadline) throw new Error(`Timed out waiting for transaction ${hash}: it may or may not have landed: read the chain before sending again`);
        await this.sleep(1000);
        try {
          outcome = await this.call<FinalOutcome>('tx', { tx_hash: hash, sender_account_id: signer.accountId, wait_until: 'FINAL' });
        } catch (err) {
          if (!isTimeout(err)) throw new Error(`While waiting for transaction ${hash}: ${(err as Error).message}`);
        }
      }
      const failure = failureText(outcome);
      if (failure) throw new Error(`Transaction ${hash} failed: ${failure}`);
      return { hash, value: successValue(outcome), receiptLogs: outcome.receipts_outcome.map((r) => ({ executor: r.outcome.executor_id ?? '', logs: r.outcome.logs ?? [] })) };
    } catch (err) {
      // An answer that can't be read (a malformed outcome) still names the transaction: it may have landed.
      const text = err instanceof Error ? err.message : String(err);
      if (text.includes(hash)) throw err;
      throw new Error(`The answer about transaction ${hash} could not be read (it may have landed: read the chain before sending again): ${text.slice(0, 300)}`);
    }
  }
}

/** True if the key list grants `publicKey` full access. */
export function hasFullAccess(keys: AccessKeyListEntry[], publicKey: string): boolean {
  return keys.some((k) => k.public_key === publicKey && k.access_key.permission === 'FullAccess');
}

/** What an access key may do, for messages: "a full-access key", "a function-call key for x (methods a, b)". */
export function describePermission(permission: AccessKeyView['permission']): string {
  if (permission === 'FullAccess') return 'a full-access key';
  const fc = permission.FunctionCall;
  const methods = fc.method_names.length ? `methods ${fc.method_names.join(', ')}` : 'ANY method';
  return `a function-call key for ${fc.receiver_id} (${methods})`;
}

export function explorerTx(hash: string): string {
  return `https://testnet.nearblocks.io/txns/${hash}`;
}
