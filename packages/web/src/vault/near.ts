// The vault's own NEAR reads (docs/batch-b-spec.md "Failure handling"): it re-syncs a session from the chain with
// `get_session` (optimistic, as apps/smoke's syncCounter), checks the app's scope in the on-chain registry at login
// (`scope_for_client`, `get_scope`; Q7), and polls a login transaction with `EXPERIMENTAL_tx_status`,
// `sender_account_id` the pinned RELAYER. It never takes session state from the API. Each read goes to the manifest
// `rpc`, and to `rpcFallback` only when the primary fails (../near-call.ts), one endpoint per answer. One request is
// outside that rule, and is not a read: D994's warm-up (`warmSecond`), sent to `rpcFallback` once per Google sign-in
// to open its connection, its answer never read.
//
// What a lying RPC can do: fail or delay a login, refuse one with a wrong registry answer, and forge a CKD answer for a
// path whose secret S the liar knows. The pairing check against the pinned key catches a forgery for the identity's
// own path (only the MPC can answer that one), but not for a path a `get_identity` view of the liar's chose (a
// "member" of the liar's own account): so a path that is not the signed-in identity's own is confirmed on both
// providers separately (`independent()`, ../path-check.ts, D263) before the vault derives it. The second provider
// there is the first of the env's pinned list (`rpcFallback`, then `rpcFallbackSpares`) to answer, each asked only
// after the one before failed (../path-check.ts `firstAnswerInTurn`); the warm-up opens the list's first alone.
import {
  type AccountView,
  type CkdResult,
  type EmailChainKey,
  type EmailSignerPolicy,
  type IdentityView,
  type SessionView,
  base64Decode,
  base64Encode,
  fromUtf8,
  isCkdResult,
  isSessionView,
  parseAccountView,
  parseIdentityView,
  parseIssuerKeysView,
  parseSelfIssuedView,
  utf8,
} from '@hana-id/core';
import { NEAR_RPC_TIMEOUT_MS, type NearEndpoints, hasRpcError, independentEndpoints, independentViewValue, isPendingTxError, nearCall, nearCallAt, secondEndpoints, usableOrMalformed } from '../near-call.ts';
import { type IndependentViews, type ViewRead, firstAnswerInTurn } from '../path-check.ts';

type Fetch = typeof fetch;

/** A transaction's outcome: its decoded SuccessValue (JSON), a failure, or pending (unknown to the node, or not executed yet). */
export type TxOutcome = { kind: 'success'; value: unknown } | { kind: 'failure' } | { kind: 'pending' };

/** The CKD result of a successful login or derive outcome, or null. */
export const ckdResultOf = (o: TxOutcome): CkdResult | null => (o.kind === 'success' && isCkdResult(o.value) ? { big_y: o.value.big_y, big_c: o.value.big_c } : null);

/** The fields of `get_scope` the vault checks. */
export interface ScopeView {
  id: string;
  allow_shared: boolean;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const viewAnswered = (body: Record<string, unknown>): boolean => !hasRpcError(body) && isObj(body.result) && Array.isArray(body.result.result);

/** D994 (cut 9): the view the warm-up names on the second NEAR provider: the contract's public config, no arguments. */
export const WARM_VIEW = 'get_config';
/** How long the warm-up request gets: it only opens a connection, and nothing waits for it. */
export const WARM_SECOND_TIMEOUT_MS = 5_000;

export class NearView {
  private readonly fetchFn: Fetch;

  constructor(
    private readonly endpoints: NearEndpoints,
    private readonly signer: string,
    private readonly relayer: string,
    fetchFn?: Fetch,
    private readonly timeoutMs?: number,
  ) {
    this.fetchFn = fetchFn ?? ((...args) => fetch(...args));
  }

  private call(method: string, params: unknown, usable?: (body: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> {
    return nearCall(this.endpoints, this.fetchFn, method, params, { id: 'hana-vault', ...(usable ? { usable } : {}), ...(this.timeoutMs ? { timeoutMs: this.timeoutMs } : {}) });
  }

  private viewParams(methodName: string, args: unknown): Record<string, unknown> {
    return { request_type: 'call_function', finality: 'optimistic', account_id: this.signer, method_name: methodName, args_base64: base64Encode(utf8(JSON.stringify(args))) };
  }

  /** One view request's time limit: the one this reader was built with, else NEAR_RPC_TIMEOUT_MS. */
  get viewTimeoutMs(): number {
    return this.timeoutMs || NEAR_RPC_TIMEOUT_MS;
  }

  /** A view of the pinned signer contract at optimistic finality, as parsed JSON. Throws when no endpoint answers. */
  async view(methodName: string, args: unknown): Promise<unknown> {
    const body = await this.call('query', this.viewParams(methodName, args), viewAnswered);
    const raw = (body.result as { result: number[] }).result;
    return JSON.parse(fromUtf8(Uint8Array.from(raw))) as unknown;
  }

  /**
   * The env's two providers, each read alone (no fallback from one to the other), for confirming a path that isn't
   * the signed-in identity's own (D263); null without a second provider. `primary` is `rpc` alone; `second` is the
   * env's second providers in turn, the next asked only after the one before failed, all within one view's time
   * limit (../path-check.ts `firstAnswerInTurn`). `signal` (the login's) ends the reads early, and asks no further
   * provider.
   */
  independent(signal?: AbortSignal): IndependentViews | null {
    const ends = independentEndpoints(this.endpoints);
    if (!ends) return null;
    const at =
      (url: string): ViewRead =>
      async (method, args, o) => {
        const limit = Math.min(this.viewTimeoutMs, o?.timeoutMs ?? Number.POSITIVE_INFINITY);
        const body = await nearCallAt(url, this.fetchFn, 'query', this.viewParams(method, args), { id: 'hana-vault', timeoutMs: limit, ...(signal ? { signal } : {}) });
        return independentViewValue(body, method);
      };
    const seconds = secondEndpoints(this.endpoints).map(at);
    const second: ViewRead = (method, args, o) =>
      firstAnswerInTurn(
        seconds.map((read) => (timeoutMs: number) => read(method, args, { timeoutMs })),
        { boundMs: Math.min(this.viewTimeoutMs, o?.timeoutMs ?? Number.POSITIVE_INFINITY), ...(signal ? { signal } : {}) },
      );
    return { primary: at(ends[0]), second };
  }

  /**
   * D994 (cut 9): one request to the env's second provider alone (`rpcFallback`, the first of the list: the spares are
   * asked only when it fails, so they are not warmed, and no third operator hears of every sign-in), sent while the user is at Google so that its
   * connection (DNS, TLS) and the browser's preflight answer for it are ready when the sign-in reads it. It is shaped
   * as the reads are (the same POST, content type and options, so the browser keeps the same connection and the same
   * preflight answer), with a `get_config` view of the pinned contract and no arguments as its body: no input of the
   * sign-in. It is NOT a read: the answer's body is never read, parsed or kept, whatever it is (a lying or slow
   * provider gets no work out of the vault and can change nothing), and it is not cancelled either, which in some
   * browsers ends the connection this request was sent to open. A body that never ends is cut off with the request,
   * at WARM_SECOND_TIMEOUT_MS or the caller's signal. Resolves once the headers arrived; false without a second
   * provider (nothing is sent). Rejects on a network failure: callers ignore it.
   */
  async warmSecond(signal?: AbortSignal): Promise<boolean> {
    const ends = independentEndpoints(this.endpoints);
    if (!ends) return false;
    const timeout = AbortSignal.timeout(WARM_SECOND_TIMEOUT_MS);
    await this.fetchFn(ends[1], {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 'hana-vault', method: 'query', params: this.viewParams(WARM_VIEW, {}) }),
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    return true;
  }

  /** The session of a session key, or null (optimistic finality, so a just-executed login shows up). */
  async getSession(sessionPublicKey: Uint8Array): Promise<SessionView | null> {
    const value = await this.view('get_session', { session_public_key: Array.from(sessionPublicKey) });
    if (value === null) return null;
    if (!isSessionView(value)) throw new Error('NEAR RPC: malformed session');
    return value;
  }

  /** `scope_for_client(provider, aud)`: the scope a client belongs to, or null. */
  async scopeForClient(provider: string, aud: string): Promise<string | null> {
    const value = await this.view('scope_for_client', { provider, aud });
    if (value !== null && typeof value !== 'string') throw new Error('NEAR RPC: malformed scope_for_client');
    return value;
  }

  /** `get_scope(scope_id)`: the scope's id and shared-login flag, or null when it isn't registered. */
  async getScope(scopeId: string): Promise<ScopeView | null> {
    const value = await this.view('get_scope', { scope_id: scopeId });
    if (value === null) return null;
    if (!isObj(value) || typeof value.id !== 'string' || typeof value.allow_shared !== 'boolean') throw new Error('NEAR RPC: malformed scope');
    return { id: value.id, allow_shared: value.allow_shared };
  }

  /** `get_config().shared_clients`: Hana's shared login clients in force, as `[provider, aud]` pairs. */
  async sharedClients(): Promise<readonly (readonly [string, string])[]> {
    const value = await this.view('get_config', {});
    const list = isObj(value) ? value.shared_clients : undefined;
    if (!Array.isArray(list) || !list.every((c) => Array.isArray(c) && c.length === 2 && typeof c[0] === 'string' && typeof c[1] === 'string')) {
      throw new Error('NEAR RPC: malformed config');
    }
    return list as [string, string][];
  }

  /** `get_issuer_keys(provider)`: the provider's active keys with their material (`{kid, n, e}`), or null for none. */
  async issuerKeys(provider: string): Promise<EmailChainKey[] | null> {
    return parseIssuerKeysView(await this.view('get_issuer_keys', { provider }));
  }

  /** `get_self_issued(provider)`: the signer policy, or null (not a self-issued provider; a contract before v3 throws). */
  async selfIssued(provider: string): Promise<EmailSignerPolicy | null> {
    return parseSelfIssuedView(await this.view('get_self_issued', { provider }));
  }

  /**
   * `get_identity(scope_id, provider, sub)` (contract v3): where the identity stands, for the path it derives (batch 7)
   * and the link judgements. Throws when no endpoint answers or the answer isn't the v3 shape (a v2 contract has no
   * such view).
   */
  async identity(scopeId: string, provider: string, sub: string): Promise<IdentityView> {
    return parseIdentityView(await this.view('get_identity', { scope_id: scopeId, provider, sub }));
  }

  /** `get_account(scope_id, provider, sub)`: the account the identity is in (as root or member), or null. */
  async account(scopeId: string, provider: string, sub: string): Promise<AccountView | null> {
    return parseAccountView(await this.view('get_account', { scope_id: scopeId, provider, sub }));
  }

  /**
   * Whether links are open on chain: `get_config().unrecorded_wallets` is exactly `false` (D135; a pre-v3 contract has
   * no field, so links stay closed there, as at the API, D232).
   */
  async linksOpen(): Promise<boolean> {
    const value = await this.view('get_config', {});
    return isObj(value) && value.unrecorded_wallets === false;
  }

  /** Whether the env has two independent providers (`rpc` and a different `rpcFallback`). */
  independentProviders(): boolean {
    return independentEndpoints(this.endpoints) !== null;
  }

  /**
   * One read, from the primary with the fallback (`independent` false), or from each of the env's two providers
   * separately (`independent` true, when the env has two; D263's rule for answers a lying provider could forge): every
   * provider must answer, and the caller gets each answer to check them all. The second provider there is the env's
   * list in turn, as in `independent()`: the next asked only after the one before failed (a body the caller can't use
   * is a failure, as in the plain fallback), within the one request's time limit.
   */
  private async reads(method: string, params: unknown, usable: (b: Record<string, unknown>) => boolean, independent: boolean, timeoutMs = this.timeoutMs): Promise<Record<string, unknown>[]> {
    const ends = independent ? independentEndpoints(this.endpoints) : null;
    if (!ends) return [await nearCall(this.endpoints, this.fetchFn, method, params, { id: 'hana-vault', usable, ...(timeoutMs ? { timeoutMs } : {}) })];
    const o = { id: 'hana-vault', usable, ...(timeoutMs ? { timeoutMs } : {}) };
    const bound = timeoutMs || NEAR_RPC_TIMEOUT_MS;
    // Each second provider's body judged alone: an error body moves on, a no-error body out of shape is final.
    const seconds = secondEndpoints(this.endpoints).map((url) => async (t: number) => usableOrMalformed(await nearCallAt(url, this.fetchFn, method, params, { id: 'hana-vault', timeoutMs: t }), usable, method));
    return Promise.all([nearCallAt(ends[0], this.fetchFn, method, params, o), firstAnswerInTurn(seconds, { boundMs: bound })]);
  }

  /**
   * D900: a contract account's code as each of the env's two providers reports it, at final finality, one answer per
   * provider (each read alone: see `reads`; one provider when the env has only one): its `code_hash` (as sent, checked
   * by the caller's `agreedCodeHash`) and whether it names a global contract, or null when the account doesn't exist.
   * Throws when a provider gives neither answer within `timeoutMs`. Only decides whether a partner's words may show.
   */
  async contractCode(accountId: string, timeoutMs: number): Promise<({ codeHash: unknown; global: boolean } | null)[]> {
    const missing = (b: Record<string, unknown>) => isObj(b.error) && isObj(b.error.cause) && b.error.cause.name === 'UNKNOWN_ACCOUNT';
    const answered = (b: Record<string, unknown>) => !hasRpcError(b) && isObj(b.result) && 'code_hash' in b.result;
    const bodies = await this.reads('query', { request_type: 'view_account', finality: 'final', account_id: accountId }, (b) => answered(b) || missing(b), true, timeoutMs);
    return bodies.map((body) => {
      if (missing(body)) return null;
      const r = body.result as Record<string, unknown>;
      const named = (v: unknown) => v !== undefined && v !== null;
      return { codeHash: r.code_hash, global: named(r.global_contract_hash) || named(r.global_contract_account_id) };
    });
  }

  /**
   * Whether `blockHash` (base58) is a block of this env's network (D726), as each provider asked says (one answer per
   * provider; see `reads`): a NEAR transaction is valid only with a recent block hash of the network it is sent to, so
   * the block hash is what ties it to one. True when the node returns that block, false when it says it doesn't know it
   * (UNKNOWN_BLOCK); throws when a provider gives neither answer. A block is unknown to a node once it has
   * garbage-collected it (after about five epochs, longer than a transaction's validity), so a valid one never is.
   *
   * What a lying RPC can do here: say a mainnet block is a testnet one (the user is then shown "checked on testnet"
   * for a transaction valid on mainnet), or refuse a good one. For a test app the vault asks both providers
   * (`independent`), so one lying provider alone can't do the first.
   */
  async blockExists(blockHash: string, independent = false): Promise<boolean[]> {
    const unknown = (b: Record<string, unknown>) => isObj(b.error) && isObj(b.error.cause) && b.error.cause.name === 'UNKNOWN_BLOCK';
    const bodies = await this.reads('block', { block_id: blockHash }, (b) => (!hasRpcError(b) && isObj(b.result)) || unknown(b), independent);
    return bodies.map((body) => {
      if (unknown(body)) return false;
      const header = isObj(body.result) ? body.result.header : undefined;
      return isObj(header) && header.hash === blockHash;
    });
  }

  /**
   * `view_access_key` at final finality, one answer per provider asked (see `reads`): the key's nonce and the height it
   * was read at, or null when the account or the key doesn't exist on this env's network. Throws when a provider gives
   * neither answer. A lying provider could report a height or nonce that lets a test app's delegate action through on
   * mainnet: for test apps the vault asks both providers and checks every answer. `finality` 'optimistic' is only for
   * D941's question "is a new key on its way?" (vault.ts `nearKeySettling`), never for a check; `timeoutMs` bounds each
   * provider's answer (D941's wait gives a short one).
   */
  async accessKey(accountId: string, publicKey: string, independent = false, finality: 'final' | 'optimistic' = 'final', timeoutMs?: number): Promise<({ nonce: bigint; blockHeight: bigint } | null)[]> {
    const missing = (b: Record<string, unknown>) =>
      (isObj(b.error) && isObj(b.error.cause) && (b.error.cause.name === 'UNKNOWN_ACCESS_KEY' || b.error.cause.name === 'UNKNOWN_ACCOUNT')) ||
      // Older nodes answer a missing key inside `result`.
      (isObj(b.result) && typeof b.result.error === 'string' && /does not exist/u.test(b.result.error));
    const answered = (b: Record<string, unknown>) => !hasRpcError(b) && isObj(b.result) && Number.isSafeInteger(b.result.nonce) && Number.isSafeInteger(b.result.block_height);
    const bodies = await this.reads('query', { request_type: 'view_access_key', finality, account_id: accountId, public_key: publicKey }, (b) => answered(b) || missing(b), independent, timeoutMs ?? this.timeoutMs);
    return bodies.map((body) => {
      if (missing(body)) return null;
      const r = body.result as { nonce: number; block_height: number };
      return { nonce: BigInt(r.nonce), blockHeight: BigInt(r.block_height) };
    });
  }

  /** The outcome of a relayed transaction (sender: the pinned RELAYER). Network errors throw. */
  async txOutcome(txHash: string): Promise<TxOutcome> {
    const body = await this.call('EXPERIMENTAL_tx_status', { tx_hash: txHash, sender_account_id: this.relayer, wait_until: 'EXECUTED_OPTIMISTIC' }, (b) => !hasRpcError(b) || isPendingTxError(b.error));
    if (hasRpcError(body)) return { kind: 'pending' };
    const result = body.result;
    const status = isObj(result) ? result.status : undefined;
    if (!isObj(status)) return { kind: 'pending' };
    if ('Failure' in status) return { kind: 'failure' };
    if (typeof status.SuccessValue !== 'string') return { kind: 'pending' };
    if (status.SuccessValue === '') return { kind: 'success', value: null };
    try {
      return { kind: 'success', value: JSON.parse(fromUtf8(base64Decode(status.SuccessValue))) as unknown };
    } catch {
      return { kind: 'failure' };
    }
  }
}
