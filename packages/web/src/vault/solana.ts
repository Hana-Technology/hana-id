// The vault's Solana network check. Before any popup, a transaction's recent blockhash must be a current blockhash of
// the network it is checked for, on providers that first prove that network by its genesis hash (core's
// SOLANA_GENESIS_HASH_OF). A Solana message names no network: the blockhash is what ties it to one, so this check is
// the binding (the signer's own `'devnet'` only picks a token list), and a mainnet-valid message checked as devnet is
// refused here and never reaches the window. Public JSON-RPC only: no key, no credentials, no referrer.
//
// - devnet (Solana phase 1, unchanged): every provider the build names (the manifest's `solana.rpc`, and
//   `rpcFallback` when set) must vouch;
// - mainnet (M2d, D1166): exactly two providers from two companies (`solana.mainnet`, D1164) must both answer, prove
//   mainnet, vouch, and read within SOLANA_MAX_SLOT_GAP slots of each other; one re-ask on a split answer. No request
//   reaches it in M2: the port takes only devnet (core isSolanaNetwork), and the view is built only in a demo build.
// - mainnet on one provider (D1173): only when the vault says it is a demo build (`demoBuild: true`, the same gate that
//   builds the view): the staff mainnet demo runs on PublicNode alone. That provider must prove mainnet every time and
//   say `true` itself: no re-ask, no second word. The accepted risk (D1173 point 2): a lying provider could fake it,
//   bounded by the demo wallet's Solana balance. Every other build still needs two (mainnet-readiness row 7.31).
// - the test-send check (M2g, chain-network.ts): in a demo build a devnet request's blockhash is also asked of the
//   mainnet view, the reverse question (blockhashOnAny): refused if any mainnet provider calls it current, or if the
//   view can't answer. One provider (the demo) or two, within SOLANA_MAINNET_CHECK_BUDGET_MS.
// - the Sodax upgrade check (M6g, chain-network.ts checkSodaxSolanaUpgrade): before a Sodax deposit's popup and again
//   just before its key is used, every mainnet provider must prove mainnet, read the reviewed programs and the asset
//   manager's config (one sliced getMultipleAccounts, core sodaxSolanaUpgradeParams) as exactly the pins, at a slot it
//   proves fresh; one provider (the demo) or two, within SOLANA_MAINNET_CHECK_BUDGET_MS.
import { SOLANA_GENESIS_HASH_OF, type SodaxSolanaUpgradeVerdict, type SolanaCheckNetwork, isSolanaCheckNetwork, parseSodaxSolanaUpgradeAnswer, sodaxSolanaUpgradeCheck, sodaxSolanaUpgradeParams } from '@hana-id/core';

type Fetch = typeof fetch;

/** One provider call's time limit. */
export const SOLANA_RPC_TIMEOUT_MS = 8_000;
/** The largest answer read (both calls answer well under 1 KiB): a bigger one fails closed before it is parsed. */
export const SOLANA_RPC_MAX_BYTES = 16 * 1024;

/**
 * Mainnet (D1166): the most context slots the two providers' isBlockhashValid answers may be apart (about 13 s at
 * 400 ms a slot); further apart, the one behind can't vouch and the check is unavailable. A blockhash stays valid for
 * 150 slots, so a fresh one is well inside it on both.
 */
export const SOLANA_MAX_SLOT_GAP = 32;
/**
 * The test-send check (M2g): the whole of blockhashOnAny's time, every provider's calls included, as Sui's
 * SUI_GRPC_CHECK_BUDGET_MS; past it, unavailable. Each call still has its own SOLANA_RPC_TIMEOUT_MS: a provider asks
 * two calls (a "current"), or four (a "no", with the freshness proof), one after the other, so four slow calls would
 * reach 32 s; the budget is what bounds the whole.
 */
export const SOLANA_MAINNET_CHECK_BUDGET_MS = 20_000;
/**
 * The test-send check (M2g, L1): a provider's "no" counts only when its own state is fresh. Its finalized slot (asked
 * after its answer, and no later than the answer's slot) must have a block time within this of the vault's clock
 * (either way), so a node stuck behind, which answers "no" to everything, is unavailable. Finalized runs about 13 s
 * behind the tip, so 30 s lets a node lag the tip by roughly 15-20 s at most.
 */
export const SOLANA_MAINNET_MAX_STATE_AGE_MS = 30_000;
/**
 * The test-send check (M2g): when a provider answers getBlockTime of its latest finalized slot with a JSON-RPC error
 * (a load-balanced node that doesn't have that block yet, or a skipped slot), it is asked once more about the slot
 * this many before it, under the same age rule.
 */
export const SOLANA_BLOCK_TIME_FALLBACK_SLOTS = 4;
/**
 * The wait before the one re-ask of a provider whose answer was read behind its own finalized slot (a load-balanced
 * endpoint: the node that answered lags the one that gave the finalized slot by a slot or two).
 */
export const SOLANA_MIN_SLOT_REASK_MS = 800;
/** Mainnet (D1166): the wait before the one re-ask of both providers when exactly one said `false` (the keyless spacing). */
export const SOLANA_MAINNET_REASK_MS = 1_200;

/** What a check found: every provider vouched for the blockhash, or at least one said it is not current on the network. */
export type SolanaBlockhashAnswer = 'valid' | 'not_valid';

/**
 * A provider that failed, timed out, answered out of shape, or is not on the view's network (its genesis hash), or
 * (mainnet) two providers too many slots apart: the check fails closed.
 */
export class SolanaRpcUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SolanaRpcUnavailable';
  }
}

/** A well-formed JSON-RPC error answer (the provider answered, and said it couldn't): still a SolanaRpcUnavailable. */
export class SolanaRpcErrorAnswer extends SolanaRpcUnavailable {
  constructor(method: string) {
    super(`Solana RPC: ${method} answered an error`);
    this.name = 'SolanaRpcErrorAnswer';
  }
}

/**
 * The answer's body as text, read as a stream and given up past `max` bytes (a declared length over it is refused
 * before reading), so a provider can't make the vault hold or parse a large answer. Throws SolanaRpcUnavailable.
 */
async function readCapped(res: Response, max: number): Promise<string> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) throw new SolanaRpcUnavailable('Solana RPC: answer too large');
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        void reader.cancel().catch(() => undefined);
        throw new SolanaRpcUnavailable('Solana RPC: answer too large');
      }
      chunks.push(value);
    }
  } catch (e) {
    if (e instanceof SolanaRpcUnavailable) throw e;
    throw new SolanaRpcUnavailable('Solana RPC: the answer was cut off');
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(all);
  } catch {
    throw new SolanaRpcUnavailable('Solana RPC: malformed response');
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** What the view needs beyond its endpoints and fetch: the network (default devnet) and, for tests, the re-ask's wait. */
export interface SolanaViewOptions {
  /** The network every provider must prove by its genesis hash (core's SOLANA_GENESIS_HASH_OF). Default `devnet`. */
  readonly network?: SolanaCheckNetwork;
  /** Tests only: the wait before mainnet's one re-ask (default a real timer of SOLANA_MAINNET_REASK_MS). */
  readonly sleep?: (ms: number) => Promise<void>;
  /**
   * Whether the vault is a demo build (a test app in a dev testnet env, the vault's `demoBuild`): only then may a
   * mainnet view rest on one provider (D1173). Exactly `true`; anything else (absent, false, a truthy non-boolean)
   * keeps mainnet at exactly two.
   */
  readonly demoBuild?: boolean;
  /** Tests only: the clock blockhashOnAny's freshness proof compares a block time with (default Date.now). */
  readonly now?: () => number;
}

/** blockhashOnAny's limits on one call: the check's deadline (performance.now()) and its stop signal. */
interface CallLimits {
  readonly deadline: number;
  readonly signal: AbortSignal;
}

/** One provider's answer: whether it called the blockhash current, and the slot its answer was read at. */
interface ProviderAnswer {
  readonly valid: boolean;
  /** `context.slot` (a safe non-negative integer), read on mainnet only; null on devnet, where nothing compares it. */
  readonly slot: number | null;
}

export class SolanaView {
  private readonly fetchFn: Fetch;
  private readonly network: SolanaCheckNetwork;
  private readonly genesisHash: string;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private nextId = 1;

  /** The providers, copied at construction: the caller's array can't change what was checked. */
  private readonly endpoints: readonly string[];

  constructor(
    endpointsIn: readonly string[],
    fetchFn?: Fetch,
    private readonly timeoutMs: number = SOLANA_RPC_TIMEOUT_MS,
    options: SolanaViewOptions = {},
  ) {
    // Only a missing network means devnet: anything else that isn't a check network (null included) throws (D1163).
    const endpoints: readonly string[] = Object.freeze([...endpointsIn]);
    this.endpoints = endpoints;
    const network: unknown = options.network === undefined ? 'devnet' : options.network;
    if (!isSolanaCheckNetwork(network)) throw new Error('Solana: the network is devnet or mainnet');
    if (endpoints.length === 0) throw new Error('Solana: no provider');
    // Mainnet (D1166): exactly two https providers on two hosts. The manifest schema already asks for more (D1164: two
    // registrable domains, no shared hosting suffix, which needs the Public Suffix List this page doesn't carry); the
    // view checks again what it can without it, so a mainnet answer can never rest on one host asked twice (the same
    // URL, another path, another port, or a trailing-dot spelling of the same name). D1173: one provider, with the
    // same refusals, only in a demo build (`demoBuild === true`); every other build still needs exactly two.
    if (network === 'mainnet') {
      const one = options.demoBuild === true && endpoints.length === 1;
      if (!one && endpoints.length !== 2) throw new Error(options.demoBuild === true ? 'Solana mainnet: one provider (the staff demo, D1173) or two' : 'Solana mainnet: exactly two providers');
      const hosts = endpoints.map((u) => {
        let url: URL;
        try {
          url = new URL(u);
        } catch {
          throw new Error('Solana mainnet: a provider is not a URL');
        }
        if (url.protocol !== 'https:') throw new Error('Solana mainnet: a provider is not https');
        if (url.username !== '' || url.password !== '') throw new Error('Solana mainnet: a provider URL carries credentials');
        if (url.hostname === '' || url.hostname.endsWith('.')) throw new Error('Solana mainnet: a provider host ends in a dot');
        // A provider is a company's named host: no IP literal (the parser turns every IPv4 spelling into dotted
        // decimal; IPv6 is bracketed) and no loopback name.
        if (url.hostname.startsWith('[') || /^\d{1,3}(?:\.\d{1,3}){3}$/u.test(url.hostname)) throw new Error('Solana mainnet: a provider host is an IP address');
        if (url.hostname === 'localhost' || url.hostname.endsWith('.localhost')) throw new Error('Solana mainnet: a provider host is localhost');
        return url.hostname;
      });
      if (!one && hosts[0] === hosts[1]) throw new Error('Solana mainnet: the two providers must be on two hosts');
    }
    this.network = network;
    this.genesisHash = SOLANA_GENESIS_HASH_OF[network];
    this.fetchFn = fetchFn ?? ((input, init) => globalThis.fetch(input, init));
    this.sleep = options.sleep ?? ((ms) => new Promise<void>((r) => globalThis.setTimeout(r, ms)));
    this.now = options.now ?? (() => Date.now());
  }

  /**
   * The `result` of one JSON-RPC call to `url`; throws SolanaRpcUnavailable on any failure or error answer. With
   * `limits` (the test-send check only), the call is given up after the smaller of the call limit and what is left of
   * the check's deadline, or as soon as `limits.signal` aborts, its whole answer included (body and all), whatever the
   * fetch does with the abort; without them it is exactly as before.
   */
  private async call(url: string, method: string, params: unknown[], limits?: CallLimits): Promise<unknown> {
    let limit = this.timeoutMs;
    if (limits) {
      if (limits.signal.aborted) throw new SolanaRpcUnavailable(`Solana RPC: ${method} stopped`);
      limit = Math.min(limit, limits.deadline - performance.now());
      if (limit <= 0) throw new SolanaRpcUnavailable(`Solana RPC: ${method} out of time`);
    }
    const id = this.nextId++;
    const ctl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stop: (() => void) | undefined;
    const ended = new Promise<never>((_, reject) => {
      timer = globalThis.setTimeout(() => {
        ctl.abort();
        if (limits) reject(new SolanaRpcUnavailable(`Solana RPC: ${method} timed out`));
      }, limit);
      if (limits) {
        stop = () => {
          ctl.abort();
          reject(new SolanaRpcUnavailable(`Solana RPC: ${method} stopped`));
        };
        limits.signal.addEventListener('abort', stop, { once: true });
      }
    });
    try {
      const work = this.exchange(url, method, params, id, ctl.signal);
      return limits ? await Promise.race([work, ended]) : await work;
    } finally {
      globalThis.clearTimeout(timer);
      if (stop) limits?.signal.removeEventListener('abort', stop);
    }
  }

  /** One JSON-RPC exchange with `url` under `signal`: call's body. */
  private async exchange(url: string, method: string, params: unknown[], id: number, signal: AbortSignal): Promise<unknown> {
    let res: Response;
    try {
      res = await this.fetchFn(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        signal,
      });
    } catch {
      throw new SolanaRpcUnavailable(`Solana RPC: ${method} failed`);
    }
    if (!res.ok) throw new SolanaRpcUnavailable(`Solana RPC HTTP ${res.status}`);
    const text = await readCapped(res, SOLANA_RPC_MAX_BYTES);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new SolanaRpcUnavailable('Solana RPC: malformed response');
    }
    if (isObj(body) && body.jsonrpc === '2.0' && body.id === id && isObj(body.error)) throw new SolanaRpcErrorAnswer(method);
    if (!isObj(body) || body.jsonrpc !== '2.0' || body.id !== id || body.error !== undefined || !('result' in body)) throw new SolanaRpcUnavailable(`Solana RPC: ${method} failed`);
    return body.result;
  }

  /**
   * One provider's answer: whether `blockhash` is current on it (isBlockhashValid at `processed`). Asked with its
   * genesis hash every time: a provider re-pointed at another cluster mid-page is caught at the next request (or at
   * mainnet's re-ask), not trusted from an earlier answer. The two calls go one after the other, never at once (Solana
   * phase 2: a keyless provider may allow one request at a time and answer a second with 429); the genesis hash
   * first, and nothing else is asked of a provider that isn't on the view's network. On mainnet the answer's
   * `context.slot` is read too (a safe non-negative integer, else out of shape), for the slot-gap rule.
   */
  private async validOn(url: string, blockhash: string, limits?: CallLimits): Promise<ProviderAnswer> {
    const genesis = await this.call(url, 'getGenesisHash', [], limits);
    if (genesis !== this.genesisHash) throw new SolanaRpcUnavailable(`Solana RPC: the provider is not on ${this.network}`);
    const r = await this.call(url, 'isBlockhashValid', [blockhash, { commitment: 'processed' }], limits);
    if (!isObj(r) || typeof r.value !== 'boolean') throw new SolanaRpcUnavailable('Solana RPC: isBlockhashValid answered out of shape');
    if (this.network !== 'mainnet') return { valid: r.value, slot: null };
    const slot = isObj(r.context) ? r.context.slot : undefined;
    if (typeof slot !== 'number' || !Number.isSafeInteger(slot) || slot < 0) throw new SolanaRpcUnavailable('Solana RPC: isBlockhashValid answered no slot');
    return { valid: r.value, slot };
  }

  /** isBlockhashValid on one mainnet provider at `minContextSlot` or later (its genesis hash already proved). */
  private async validAt(url: string, blockhash: string, minContextSlot: number, limits: CallLimits): Promise<{ readonly valid: boolean; readonly slot: number }> {
    const r = await this.call(url, 'isBlockhashValid', [blockhash, { commitment: 'processed', minContextSlot }], limits);
    if (!isObj(r) || typeof r.value !== 'boolean') throw new SolanaRpcUnavailable('Solana RPC: isBlockhashValid answered out of shape');
    const slot = isObj(r.context) ? r.context.slot : undefined;
    if (typeof slot !== 'number' || !Number.isSafeInteger(slot) || slot < 0) throw new SolanaRpcUnavailable('Solana RPC: isBlockhashValid answered no slot');
    return { valid: r.value, slot };
  }

  /** Every provider's answer, the providers side by side (each one's calls in turn); throws when any fails. */
  private answers(blockhash: string): Promise<ProviderAnswer[]> {
    return Promise.all(this.endpoints.map((url) => this.validOn(url, blockhash)));
  }

  /**
   * Whether `blockhash` is a current blockhash of the view's network.
   *
   * Devnet (unchanged from Solana phase 1): every provider the build names must prove devnet and vouch: 'valid' only
   * when all of them say so; 'not_valid' when every one answered and one said no.
   *
   * Mainnet (D1166): both providers must prove mainnet and say `true`, at context slots at most SOLANA_MAX_SLOT_GAP
   * apart (a provider that far behind the other can't vouch: unavailable). Both `false`: 'not_valid' at once. Exactly
   * one `false`: both are asked once more (their genesis hash too), after SOLANA_MAINNET_REASK_MS, and only two `true`
   * then is 'valid' (a hash one node saw a moment before the other); it can never turn two `false` into a pass.
   *
   * Mainnet on one provider (D1173, a demo build only): that provider must prove mainnet and say `true` itself, with a
   * slot in shape: 'valid'; `false`: 'not_valid' at once, never re-asked (a re-ask of the same node is no second word).
   *
   * Throws SolanaRpcUnavailable when any provider fails, times out, answers out of shape or is not on the network: no
   * single answer can stand in for a missing one.
   */
  async currentBlockhash(blockhash: string): Promise<SolanaBlockhashAnswer> {
    if (this.network !== 'mainnet') {
      const answers = await this.answers(blockhash);
      return answers.every((a) => a.valid) ? 'valid' : 'not_valid';
    }
    if (this.endpoints.length === 1) {
      const [only] = await this.answers(blockhash);
      return (only as ProviderAnswer).valid === true ? 'valid' : 'not_valid';
    }
    const first = await this.mainnetAnswers(blockhash);
    const yes = first.filter((a) => a.valid).length;
    if (yes === 2) return 'valid';
    if (yes === 0) return 'not_valid';
    await this.sleep(SOLANA_MAINNET_REASK_MS);
    const again = await this.mainnetAnswers(blockhash);
    return again.every((a) => a.valid) ? 'valid' : 'not_valid';
  }

  /**
   * A provider's finalized slot, proved fresh (M2g, L1): a safe non-negative integer whose block time is within
   * SOLANA_MAINNET_MAX_STATE_AGE_MS of the vault's clock. A JSON-RPC error answer for the block time (the node lacks
   * that block, or the slot was skipped) is asked once more about the slot SOLANA_BLOCK_TIME_FALLBACK_SLOTS before it,
   * under the same rule. Else unavailable. An answer read at this slot or later (atOrAfter) is then fresh.
   */
  private async freshFinalized(url: string, limits: CallLimits): Promise<number> {
    const finalized = await this.call(url, 'getSlot', [{ commitment: 'finalized' }], limits);
    if (typeof finalized !== 'number' || !Number.isSafeInteger(finalized) || finalized < 0) throw new SolanaRpcUnavailable('Solana RPC: getSlot answered out of shape');
    let time: unknown;
    try {
      time = await this.call(url, 'getBlockTime', [finalized], limits);
    } catch (e) {
      if (!(e instanceof SolanaRpcErrorAnswer) || finalized < SOLANA_BLOCK_TIME_FALLBACK_SLOTS) throw e;
      time = await this.call(url, 'getBlockTime', [finalized - SOLANA_BLOCK_TIME_FALLBACK_SLOTS], limits);
    }
    if (typeof time !== 'number' || !Number.isSafeInteger(time)) throw new SolanaRpcUnavailable('Solana RPC: getBlockTime answered no time');
    if (Math.abs(this.now() - time * 1000) > SOLANA_MAINNET_MAX_STATE_AGE_MS) throw new SolanaRpcUnavailable('Solana RPC: the provider’s state is not fresh');
    return finalized;
  }

  /**
   * `ask`'s answer read at `minSlot` or later: `ask` passes it as `minContextSlot`, and the answer's own slot must be
   * at least it. A load-balanced endpoint may route the ask to a node a slot or two behind the one that gave `minSlot`:
   * that node refuses with a JSON-RPC error (-32016) or answers from an earlier slot, and the provider is asked again
   * after SOLANA_MIN_SLOT_REASK_MS, `asks` times in all (an earlier plain ask that came back behind counts as one: pass
   * 1). Any well-formed JSON-RPC error answer counts as behind, whatever its code, not only -32016. Behind every time:
   * unavailable. Only a failure without such an answer (no answer, an HTTP error, too large, out of time, malformed, or
   * an answer `ask` finds out of shape) is thrown as it is, never asked again.
   */
  private async atOrAfter<T extends { readonly slot: number }>(minSlot: number, asks: 1 | 2, ask: (minContextSlot: number) => Promise<T>): Promise<T> {
    for (let left = asks; ; left--) {
      if (left < asks || asks === 1) await this.sleep(SOLANA_MIN_SLOT_REASK_MS);
      try {
        const a = await ask(minSlot);
        if (a.slot >= minSlot) return a;
      } catch (e) {
        if (!(e instanceof SolanaRpcErrorAnswer)) throw e;
      }
      if (left <= 1) throw new SolanaRpcUnavailable('Solana RPC: the answer was read behind the provider’s own finalized slot');
    }
  }

  /**
   * The test-send check (M2g; a demo build: a Solana devnet request is also asked of the mainnet view, so a lying
   * devnet provider can't get a mainnet transaction signed as a test one): whether `blockhash` is current on the
   * view's network on any of its providers. The reverse of currentBlockhash, so its agreement is the reverse too:
   * 'current' as soon as any provider proved the network by its genesis hash and called the blockhash current
   * (whatever the other answered, or if it failed: no answer can soften it); 'not_current' only when every provider
   * proved the network and answered `false` (two: within SOLANA_MAX_SLOT_GAP slots of each other, as a provider that
   * far behind may not have seen a fresh blockhash), and each "no" proved fresh (read at or after the provider's own finalized slot, that
   * block no older than SOLANA_MAINNET_MAX_STATE_AGE_MS, so a node stuck behind can't answer "no"). One provider (the
   * staff demo, D1173) or two. Each provider's genesis hash is asked first, every time; one round, never re-asked (a
   * split is already 'current'), except a "no" read behind the provider's own finalized slot, asked once more at that
   * slot or later (`minContextSlot`, atOrAfter); the whole check within SOLANA_MAINNET_CHECK_BUDGET_MS. A point in time: 'not_current'
   * means no provider calls it current now; a provider up to roughly 15-20 s behind the tip (its finalized block under 30 s old) may not have seen a very fresh blockhash
   * yet (the vault asks again just before signing, chain-network.ts).
   *
   * Throws SolanaRpcUnavailable (fail closed) when no provider said 'current' and any failed, timed out, answered out
   * of shape or is not on the network, a "no" isn't proved fresh, or the two are too far apart; also when `signal` aborts (every call in flight
   * stopped; the caller no longer needs the answer). Asked of a devnet view, it throws a plain Error (a caller's
   * mistake, never "can't answer").
   */
  async blockhashOnAny(blockhash: string, signal?: AbortSignal): Promise<'current' | 'not_current'> {
    // A mainnet view's question (each answer carries its slot): asked of another view, it is a caller's mistake.
    if (this.network !== 'mainnet') throw new Error('Solana: blockhashOnAny asks a mainnet view');
    const deadline = performance.now() + SOLANA_MAINNET_CHECK_BUDGET_MS;
    const stop = new AbortController();
    const onAbort = (): void => stop.abort();
    if (signal?.aborted) stop.abort();
    else signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const limits = { deadline, signal: stop.signal };
      const settled = await Promise.allSettled(
        this.endpoints.map(async (url): Promise<ProviderAnswer> => {
          const a = await this.validOn(url, blockhash, limits);
          if (a.valid) return a;
          // A "no" counts only when fresh: read at or after the provider's own finalized slot, proved fresh. Read
          // before it (a node behind a balancer), it is asked again at that slot or later (atOrAfter).
          const finalized = await this.freshFinalized(url, limits);
          if ((a.slot as number) >= finalized) return a;
          return this.atOrAfter(finalized, 1, (min) => this.validAt(url, blockhash, min, limits));
        }),
      );
      if (stop.signal.aborted) throw new SolanaRpcUnavailable('Solana RPC: the check was stopped');
      if (settled.some((r) => r.status === 'fulfilled' && r.value.valid)) return 'current';
      const answers: ProviderAnswer[] = [];
      for (const r of settled) {
        if (r.status === 'rejected') throw r.reason;
        answers.push(r.value);
      }
      if (answers.length === 2) {
        const [a, b] = answers as [ProviderAnswer, ProviderAnswer];
        if (a.slot === null || b.slot === null || Math.abs(a.slot - b.slot) > SOLANA_MAX_SLOT_GAP) throw new SolanaRpcUnavailable('Solana RPC: the two providers are too many slots apart');
      }
      return 'not_current';
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  }

  /**
   * The Sodax upgrade check (the first of a Solana Sodax deposit's two gates) on one provider: it proves mainnet by its
   * genesis hash, then its finalized slot fresh (freshFinalized: that block under SOLANA_MAINNET_MAX_STATE_AGE_MS old),
   * then answers the sliced getMultipleAccounts (core sodaxSolanaUpgradeParams) at that slot or later (atOrAfter:
   * `minContextSlot`, one re-ask when the node that answered is behind or answered any JSON-RPC error), so a node stuck
   * before an upgrade can't vouch for the old code. Its verdict is core's (sodaxSolanaUpgradeCheck). Throws
   * SolanaRpcUnavailable when it can't answer.
   */
  private async upgradeOn(url: string, limits: CallLimits): Promise<SodaxSolanaUpgradeVerdict> {
    const genesis = await this.call(url, 'getGenesisHash', [], limits);
    if (genesis !== this.genesisHash) throw new SolanaRpcUnavailable(`Solana RPC: the provider is not on ${this.network}`);
    const finalized = await this.freshFinalized(url, limits);
    const { result } = await this.atOrAfter(finalized, 2, async (min) => {
      const r = await this.call(url, 'getMultipleAccounts', sodaxSolanaUpgradeParams(min), limits);
      const at = isObj(r) && isObj(r.context) ? r.context.slot : undefined;
      if (typeof at !== 'number' || !Number.isSafeInteger(at) || at < 0) throw new SolanaRpcUnavailable('Solana RPC: getMultipleAccounts answered no slot');
      return { result: r, slot: at };
    });
    const verdict = sodaxSolanaUpgradeCheck(parseSodaxSolanaUpgradeAnswer(result));
    if (verdict === 'unavailable') throw new SolanaRpcUnavailable('Solana RPC: getMultipleAccounts answered out of shape');
    return verdict;
  }

  /**
   * The Sodax upgrade check (M6g) on the mainnet view: 'unchanged' only when every provider (one in the staff demo,
   * else both) proved mainnet and read every pinned account exactly as pinned, at or after its own finalized slot
   * proved fresh; 'changed' as soon as any provider that proved mainnet read any account
   * otherwise (whatever the other answered: no answer can soften a change). Throws SolanaRpcUnavailable (fail closed)
   * otherwise: a provider that failed, timed out, answered out of shape or over the size cap, isn't on mainnet, or
   * whose state isn't fresh, or whose answer stayed behind its own finalized slot; the whole check within SOLANA_MAINNET_CHECK_BUDGET_MS. Asked of a
   * devnet view, a plain Error (a caller's mistake). Read only: nothing is signed or sent.
   */
  async sodaxUpgradeCheck(): Promise<'unchanged' | 'changed'> {
    if (this.network !== 'mainnet') throw new Error('Solana: the Sodax upgrade check asks a mainnet view');
    const limits = { deadline: performance.now() + SOLANA_MAINNET_CHECK_BUDGET_MS, signal: new AbortController().signal };
    const settled = await Promise.allSettled(this.endpoints.map((url) => this.upgradeOn(url, limits)));
    if (settled.some((r) => r.status === 'fulfilled' && r.value === 'changed')) return 'changed';
    const answers: SodaxSolanaUpgradeVerdict[] = [];
    for (const r of settled) {
      if (r.status === 'rejected') throw r.reason instanceof SolanaRpcUnavailable ? r.reason : new SolanaRpcUnavailable('Solana RPC: the Sodax upgrade check failed');
      answers.push(r.value);
    }
    // No slot-gap rule between the two: each answer was read at or after its own provider's finalized slot, proved
    // under SOLANA_MAINNET_MAX_STATE_AGE_MS old, which bounds how old either state can be. A SOLANA_MAX_SLOT_GAP rule
    // here refused 1 check in 20 in the mainnet runs measured for it, and that one because one provider answered
    // slowly, not because either was behind.
    if (answers.length === 0 || !answers.every((a) => a === 'unchanged')) throw new SolanaRpcUnavailable('Solana RPC: the Sodax upgrade check has no answer');
    return 'unchanged';
  }

  /**
   * Both mainnet providers' answers, refused (unavailable) when their slots are more than SOLANA_MAX_SLOT_GAP apart.
   * Each slot is the provider's own word: the gap stops an honest node that lags, not a lying one (a liar can give any
   * slot); the defence against a liar is that both must prove mainnet and vouch.
   */
  private async mainnetAnswers(blockhash: string): Promise<[ProviderAnswer, ProviderAnswer]> {
    const [a, b] = (await this.answers(blockhash)) as [ProviderAnswer, ProviderAnswer];
    if (Math.abs((a.slot as number) - (b.slot as number)) > SOLANA_MAX_SLOT_GAP) throw new SolanaRpcUnavailable('Solana RPC: the two providers are too many slots apart');
    return [a, b];
  }
}
