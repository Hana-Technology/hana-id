// The preview source over two JSON-RPC providers that must agree (decisions 1 and 3 of D976). Per provider, at most
// MAX_CALLS_PER_ENDPOINT calls:
//
//   1. its latest block. The lower of the two numbers is the base block N (more than MAX_BLOCK_GAP apart: nothing)
//   2. block N, only from the provider that was ahead. Both must report exactly the same block N (else they disagree)
//   3. round 1: in one simulated block on N, the reader (the coin and Journear's listed tokens for the chain), the
//      user's transaction, the reader again (request.ts). Its logs nominate further tokens (discover.ts)
//   4. round 2, only when either provider's logs nominated a token not yet read: the same with those tokens too
//
// The two providers' runs are then combined by agree.ts. `run` never rejects: every failure is an `unavailable` run.
import type { DecodedEvmTx } from '../decode/evm.ts';
import { toHex0x } from '../decode/hex.ts';
import { KNOWN_TOKENS, type KnownTokenList } from '../known-tokens.ts';
import { agreeRuns } from './agree.ts';
import { MAX_BLOCK_GAP, MAX_CALLS_PER_ENDPOINT, MAX_TOKENS, PREVIEW_CHAINS, isPreviewChain, readerGas } from './limits.ts';
import { classifyError, readRound, type RoundOutcome } from './measure.ts';
import { type BlockHeader, Malformed, parseEnvelope, parseHeader, parseSimulation } from './parse.ts';
import { blockBody, type RoundPlan, roundBody, roundGasLimits } from './request.ts';
import type { PreviewRequest, PreviewRun, PreviewSource, PreviewTransport, PreviewUnavailableWhy } from './types.ts';

export interface PreviewSourceOptions {
  /** The one chain this source answers for: one of PREVIEW_CHAINS. */
  readonly chainId: number;
  /** Two providers, run by different companies (checked where they are configured); different origins here. */
  readonly endpoints: readonly [PreviewTransport, PreviewTransport];
  /** Random bytes for the reader's addresses and the block's randomness. Tests pass a seeded one. */
  readonly randomBytes?: (n: number) => Uint8Array;
  /** Journear's token list (tests). */
  readonly tokens?: KnownTokenList;
}

/** A step that can't go on, with the reason the run reports. Exported for tests. */
export class Stop extends Error {
  constructor(readonly why: PreviewUnavailableWhy) {
    super(why);
  }
}

/**
 * One provider, with its call budget for one run. The flow above never needs more than the budget; the budget holds
 * even if a later change to the flow would (exported for the test that checks it).
 */
export class Endpoint {
  private calls = 0;
  constructor(private readonly t: PreviewTransport) {}

  private async call(method: (id: number) => string, signal: AbortSignal): Promise<ReturnType<typeof parseEnvelope>> {
    if (this.calls >= MAX_CALLS_PER_ENDPOINT) throw new Stop('refused');
    const id = ++this.calls;
    let text: string;
    try {
      text = await this.t.send(method(id), signal);
    } catch {
      throw new Stop(signal.aborted ? 'timeout' : 'network');
    }
    if (signal.aborted) throw new Stop('timeout');
    return parseEnvelope(text, id);
  }

  async header(which: 'latest' | bigint, signal: AbortSignal): Promise<BlockHeader> {
    const answer = await this.call((id) => blockBody(id, which), signal);
    if ('error' in answer) throw new Stop(answer.error.code === -32601 ? 'unsupported' : 'refused');
    const h = parseHeader(answer.result);
    if (which !== 'latest' && h.number !== which) throw new Malformed('block number');
    return h;
  }

  async round(plan: RoundPlan, tokens: readonly string[], signal: AbortSignal): Promise<RoundOutcome> {
    const answer = await this.call((id) => roundBody(id, plan, tokens), signal);
    if ('error' in answer) return classifyError(answer.error);
    return readRound(parseSimulation(answer.result, roundGasLimits(plan, tokens)), plan, tokens);
  }
}

/** Both providers' step, side by side; the first failure stops the run. */
async function both<T>(eps: readonly [Endpoint, Endpoint], step: (e: Endpoint) => Promise<T>): Promise<[T, T]> {
  const [a, b] = await Promise.allSettled([step(eps[0]), step(eps[1])]);
  if (a.status === 'rejected') throw a.reason;
  if (b.status === 'rejected') throw b.reason;
  return [a.value, b.value];
}

const sameHeader = (a: BlockHeader, b: BlockHeader): boolean =>
  a.number === b.number && a.hash === b.hash && a.timestamp === b.timestamp && a.gasLimit === b.gasLimit && a.miner === b.miner && a.baseFee === b.baseFee;

/** One provider's round as a run on its own. */
function asRun(o: RoundOutcome, baseBlock: bigint): PreviewRun {
  if (o.kind === 'unavailable') return o;
  if (o.kind === 'failed') return { kind: 'reverted', baseBlock, why: o.why, ...(o.reason === undefined ? {} : { reason: o.reason }) };
  return { kind: 'ok', baseBlock, gasUsed: o.gasUsed, feePaidWei: o.feePaidWei, deltas: o.deltas };
}

/** Journear's listed tokens on the chain (tokens, not collectibles), lowercase, sorted. */
export function listedTokens(chainId: number, list: KnownTokenList = KNOWN_TOKENS): string[] {
  const table = Object.hasOwn(list.evm, chainId) ? list.evm[chainId] : undefined;
  return Object.entries(table ?? {})
    .filter(([, e]) => e.kind === 'token')
    .map(([a]) => a.toLowerCase())
    .sort();
}

const isAddress = (s: unknown): s is string => typeof s === 'string' && /^0x[0-9a-fA-F]{40}$/u.test(s);

/** Why the engine won't run this request, or null. */
function refusal(req: PreviewRequest, chainId: number): PreviewUnavailableWhy | null {
  if (req.chainId !== chainId || !isPreviewChain(req.chainId) || req.tx.chainId !== BigInt(req.chainId)) return 'chain';
  if (!isAddress(req.from) || req.tx.to === null || !isAddress(req.tx.to)) return 'unsupported';
  return null;
}

const defaultRandom = (n: number): Uint8Array => globalThis.crypto.getRandomValues(new Uint8Array(n));

/** The preview source over two providers. Throws (at once, not in `run`) if the options are wrong. */
export function previewSource(opts: PreviewSourceOptions): PreviewSource {
  const [ta, tb] = opts.endpoints;
  if (!isPreviewChain(opts.chainId)) throw new TypeError('evm-preview: chain not covered');
  if (opts.endpoints.length !== 2 || !ta || !tb || ta.name === tb.name) throw new TypeError('evm-preview: two different endpoints are needed');
  const random = opts.randomBytes ?? defaultRandom;
  const listed = listedTokens(opts.chainId, opts.tokens);
  const blockSeconds = (PREVIEW_CHAINS[opts.chainId] as { blockSeconds: number }).blockSeconds;

  async function attempt(req: PreviewRequest, signal: AbortSignal): Promise<PreviewRun> {
    const refused = refusal(req, opts.chainId);
    if (refused) return { kind: 'unavailable', why: refused };
    if (signal.aborted) return { kind: 'unavailable', why: 'timeout' };
    const eps: [Endpoint, Endpoint] = [new Endpoint(ta as PreviewTransport), new Endpoint(tb as PreviewTransport)];

    // 1-2. The common base block.
    const latest = await both(eps, (e) => e.header('latest', signal));
    const [la, lb] = latest;
    const gap = la.number > lb.number ? la.number - lb.number : lb.number - la.number;
    if (gap > MAX_BLOCK_GAP) return { kind: 'unavailable', why: 'stale' };
    const n = la.number < lb.number ? la.number : lb.number;
    const [ha, hb] = await both(eps, (e) => {
      const own = latest[eps.indexOf(e)] as BlockHeader;
      return own.number === n ? Promise.resolve(own) : e.header(n, signal);
    });
    if (!sameHeader(ha, hb)) return { kind: 'disagree' };

    const tx = req.tx as DecodedEvmTx & { readonly to: string };
    if (tx.gasLimit + 2n * readerGas(MAX_TOKENS) > ha.gasLimit) return { kind: 'unavailable', why: 'unsupported' };
    const user = req.from.toLowerCase();
    const fresh = (n: number): string => {
      const b = random(n);
      if (!(b instanceof Uint8Array) || b.length !== n) throw new Stop('unsupported');
      return toHex0x(b);
    };
    const reader = fresh(20);
    const helper = fresh(20);
    const prevRandao = fresh(32);
    // The reader's two random addresses can't be the user, the callee or each other (a 2^-160 chance, refused anyway).
    const taken = new Set([user, tx.to.toLowerCase()]);
    if (taken.has(reader) || taken.has(helper) || reader === helper) return { kind: 'unavailable', why: 'unsupported' };
    const plan: RoundPlan = { chainId: req.chainId, user, tx, base: ha, blockSeconds, prevRandao, reader, helper };

    // 3. Round 1: the coin and the listed tokens.
    if (listed.length > MAX_TOKENS) return { kind: 'too_many', baseBlock: n };
    const [ra, rb] = await both(eps, (e) => e.round(plan, listed, signal));
    if (ra.kind !== 'ok' || rb.kind !== 'ok') return agreeRuns(asRun(ra, n), asRun(rb, n));
    const extra = [...new Set([...ra.nominated, ...rb.nominated])].filter((t) => !listed.includes(t));
    if (extra.length === 0) return agreeRuns(asRun(ra, n), asRun(rb, n));

    // 4. Round 2: the nominated tokens too.
    const tokens = [...listed, ...extra];
    if (tokens.length > MAX_TOKENS) return { kind: 'too_many', baseBlock: n };
    const [sa, sb] = await both(eps, (e) => e.round(plan, tokens, signal));
    for (const s of [sa, sb]) {
      if (s.kind === 'unavailable') return s;
      // The same call on the same state: it can't fail now or nominate a token it didn't before.
      if (s.kind !== 'ok' || s.nominated.some((t) => !tokens.includes(t))) throw new Malformed('round 2 differs from round 1');
    }
    return agreeRuns(asRun(sa, n), asRun(sb, n));
  }

  return {
    name: `agree(${ta.name}, ${tb.name})`,
    async run(req, signal) {
      try {
        return await attempt(req, signal);
      } catch (e) {
        if (signal.aborted) return { kind: 'unavailable', why: 'timeout' };
        if (e instanceof Stop) return { kind: 'unavailable', why: e.why };
        if (e instanceof Malformed) return { kind: 'unavailable', why: 'malformed' };
        return { kind: 'unavailable', why: 'malformed' };
      }
    },
  };
}
