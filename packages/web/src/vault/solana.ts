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
import { SOLANA_GENESIS_HASH_OF, type SolanaCheckNetwork, isSolanaCheckNetwork } from '@hana-id/core';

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
  }

  /** The `result` of one JSON-RPC call to `url`; throws SolanaRpcUnavailable on any failure or error answer. */
  private async call(url: string, method: string, params: unknown[]): Promise<unknown> {
    const id = this.nextId++;
    const ctl = new AbortController();
    const timer = globalThis.setTimeout(() => ctl.abort(), this.timeoutMs);
    try {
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
          signal: ctl.signal,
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
      if (!isObj(body) || body.jsonrpc !== '2.0' || body.id !== id || body.error !== undefined || !('result' in body)) throw new SolanaRpcUnavailable(`Solana RPC: ${method} failed`);
      return body.result;
    } finally {
      globalThis.clearTimeout(timer);
    }
  }

  /**
   * One provider's answer: whether `blockhash` is current on it (isBlockhashValid at `processed`). Asked with its
   * genesis hash every time: a provider re-pointed at another cluster mid-page is caught at the next request (or at
   * mainnet's re-ask), not trusted from an earlier answer. The two calls go one after the other, never at once (Solana
   * phase 2: a keyless provider may allow one request at a time and answer a second with 429); the genesis hash
   * first, and nothing else is asked of a provider that isn't on the view's network. On mainnet the answer's
   * `context.slot` is read too (a safe non-negative integer, else out of shape), for the slot-gap rule.
   */
  private async validOn(url: string, blockhash: string): Promise<ProviderAnswer> {
    const genesis = await this.call(url, 'getGenesisHash', []);
    if (genesis !== this.genesisHash) throw new SolanaRpcUnavailable(`Solana RPC: the provider is not on ${this.network}`);
    const r = await this.call(url, 'isBlockhashValid', [blockhash, { commitment: 'processed' }]);
    if (!isObj(r) || typeof r.value !== 'boolean') throw new SolanaRpcUnavailable('Solana RPC: isBlockhashValid answered out of shape');
    if (this.network !== 'mainnet') return { valid: r.value, slot: null };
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
