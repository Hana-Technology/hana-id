// The preview source over two JSON-RPC providers that must agree (decisions 1 and 3 of D976). Per provider, at most
// MAX_CALLS_PER_ENDPOINT calls:
//
//   1. its latest block. The lower of the two numbers is the base block N (more than MAX_BLOCK_GAP apart: nothing)
//   2. block N, only from the provider that was ahead. Both must report exactly the same block N, else "stale": a
//      reorganisation or a lagging provider is ordinary, and one provider can always cause it, so it is quiet
//   3. round 1: in one simulated block on N, the reader (the coin and Journear's listed tokens for the chain), the
//      user's transaction, the reader again (request.ts). Its logs nominate further tokens, the permissions they
//      name (D976 phase 3: allowances, Permit2 allowances, collection operators; phase 4: single-item approvals) and
//      the collectible items they move from or to the user (phase 4: ERC-721 owners, ERC-1155 counts; discover.ts)
//   4. round 2, only when either provider's logs nominated a token not yet read, named a permission or moved an item:
//      the same with those too. More than MAX_TOKENS tokens, MAX_PERMISSIONS permissions or MAX_ITEMS items: "too
//      many" only when EACH provider's own nominations are over a cap; when only their union is (one provider
//      nominating what the other doesn't), nothing: one provider can't force the amber line
//   4'. instead of round 2, when round 1 answered "insufficient funds" without naming whose (the spec's and anvil's
//      texts): the user's coin at block N (`eth_getBalance`). Short of the transaction's value plus its gas limit at
//      its fee cap (what every node checks before running it): "would fail, short of funds"; else nothing can be said
//
// The two providers' runs are then combined by agree.ts. `run` never rejects: every failure is an `unavailable` run.
import type { DecodedEvmTx } from '../decode/evm.ts';
import { toHex0x } from '../decode/hex.ts';
import { KNOWN_TOKENS, type KnownTokenList } from '../known-tokens.ts';
import { agreeRuns } from './agree.ts';
import { type ItemQuery, type PermissionQuery, itemKey, permissionKey } from './discover.ts';
import { MAX_BLOCK_GAP, MAX_CALLS_PER_ENDPOINT, MAX_ITEMS, MAX_PERMISSIONS, MAX_TOKENS, PREVIEW_CHAINS, isPreviewChain, readerGas } from './limits.ts';
import { classifyError, readRound, type RoundOutcome, roundQueries } from './measure.ts';
import { type BlockHeader, Malformed, parseEnvelope, parseHeader, parseSimulation, quantity } from './parse.ts';
import { balanceBody, blockBody, feeCap, type RoundPlan, roundBody, roundGasLimits } from './request.ts';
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
      // Raced against the signal: a transport that ignores it can't hold the run past the window's time limit.
      text = await untilAborted(this.t.send(method(id), signal), signal);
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

  async round(plan: RoundPlan, tokens: readonly string[], signal: AbortSignal, soft: ReadonlySet<string> = new Set(), permissions: readonly PermissionQuery[] = [], items: readonly ItemQuery[] = []): Promise<RoundOutcome> {
    const queries = roundQueries(tokens, permissions, items);
    const answer = await this.call((id) => roundBody(id, plan, queries), signal);
    if ('error' in answer) return classifyError(answer.error, plan.user);
    return readRound(parseSimulation(answer.result, roundGasLimits(plan, queries)), plan, tokens, soft, permissions, items);
  }

  /** `address`'s coin at block `n`. */
  async balance(address: string, n: bigint, signal: AbortSignal): Promise<bigint> {
    const answer = await this.call((id) => balanceBody(id, address, n), signal);
    if ('error' in answer) throw new Stop('refused');
    return quantity(answer.result, 'balance');
  }
}

/** `p`, or a rejection as soon as `signal` aborts (whichever comes first). */
function untilAborted<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error('aborted'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error('aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(e);
      },
    );
  });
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
  // Not confirmed by the user's own coin (flow 4' above): nothing can be said.
  if (o.kind === 'maybe_short') return { kind: 'unavailable', why: 'refused' };
  if (o.kind === 'failed') return { kind: 'reverted', baseBlock, why: o.why, ...(o.reason === undefined ? {} : { reason: o.reason }) };
  return { kind: o.unmeasured ? 'partial' : 'ok', baseBlock, gasUsed: o.gasUsed, feePaidWei: o.feePaidWei, deltas: o.deltas, permissions: o.permissions, items: o.items, counts: o.counts };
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
    if (!sameHeader(ha, hb)) return { kind: 'unavailable', why: 'stale' };

    const tx = req.tx as DecodedEvmTx & { readonly to: string };
    // Room for both reads at their largest (every cap full: 13.4 million gas since phase 4) beside the user's call.
    if (tx.gasLimit + 2n * readerGas(MAX_TOKENS + MAX_PERMISSIONS + MAX_ITEMS) > ha.gasLimit) return { kind: 'unavailable', why: 'unsupported' };
    const user = req.from.toLowerCase();
    // The user as the block's fee recipient would get their own call's tip back: a false coin "in" row.
    if (ha.miner === user) return { kind: 'unavailable', why: 'unsupported' };
    const fresh = (n: number): string => {
      const b = random(n);
      if (!(b instanceof Uint8Array) || b.length !== n) throw new Stop('unsupported');
      return toHex0x(b);
    };
    const readers = [fresh(20), fresh(20)] as const;
    const helper = fresh(20);
    const prevRandao = fresh(32);
    // The three random addresses can't be the user, the callee, the fee recipient or each other (a 2^-160 chance,
    // refused anyway).
    const ours = [...readers, helper];
    const taken = new Set([user, tx.to.toLowerCase(), ha.miner]);
    if (ours.some((a) => taken.has(a)) || new Set(ours).size !== ours.length) return { kind: 'unavailable', why: 'unsupported' };
    const plan: RoundPlan = { chainId: req.chainId, user, tx, base: ha, blockSeconds, prevRandao, readers, helper };

    // 3. Round 1: the coin and the listed tokens.
    if (listed.length > MAX_TOKENS) return { kind: 'too_many', baseBlock: n };
    let [ra, rb] = await both(eps, (e) => e.round(plan, listed, signal));
    // 4'. "Insufficient funds" that names no one: is it the user's transaction? Their own coin at N decides.
    if ((ra.kind === 'maybe_short' || rb.kind === 'maybe_short') && ra.kind !== 'unavailable' && rb.kind !== 'unavailable') {
      const need = tx.value + tx.gasLimit * feeCap(tx);
      const first: readonly [RoundOutcome, RoundOutcome] = [ra, rb];
      [ra, rb] = await both(eps, async (e): Promise<RoundOutcome> => {
        const o = first[eps.indexOf(e)] as RoundOutcome;
        if (o.kind !== 'maybe_short') return o;
        return (await e.balance(user, n, signal)) < need ? { kind: 'failed', why: 'insufficient_funds' } : { kind: 'unavailable', why: 'refused' };
      });
    }
    if (ra.kind !== 'ok' || rb.kind !== 'ok') return agreeRuns(asRun(ra, n), asRun(rb, n));
    // Tokens a Transfer log nominated (firm: unreadable means unavailable), then contracts only another log naming the
    // user nominated (soft: unreadable means left out), each provider's own and then both together; the permissions
    // the logs name, and the items they move (unreadable: left out, the run stays partial).
    type Ok = Extract<RoundOutcome, { kind: 'ok' }>;
    const ownFirm = (o: Ok) => o.nominated.filter((t) => !listed.includes(t));
    const ownSoft = (o: Ok) => o.emitters.filter((t) => !listed.includes(t) && !o.nominated.includes(t));
    const firm = [...new Set([...ownFirm(ra), ...ownFirm(rb)])];
    const soft = [...new Set([...ownSoft(ra), ...ownSoft(rb)])].filter((t) => !firm.includes(t));
    const named = new Map<string, PermissionQuery>();
    for (const q of [...ra.named, ...rb.named]) if (!named.has(permissionKey(q))) named.set(permissionKey(q), q);
    const permissions = [...named.values()];
    const namedItems = new Map<string, ItemQuery>();
    for (const q of [...ra.namedItems, ...rb.namedItems]) if (!namedItems.has(itemKey(q))) namedItems.set(itemKey(q), q);
    const items = [...namedItems.values()];

    // 4. Round 2: the nominated tokens, the named permissions and the moved items too. First the caps, before anything
    // can be shown: an ERC-1155 batch of more ids than the cap is too many however few the other nominations (the
    // security review of PR 419: a drain padded with zero-value ids must not lose its row beside a fake "You get").
    const tokens = [...listed, ...firm, ...soft];
    if (tokens.length > MAX_TOKENS || permissions.length > MAX_PERMISSIONS || items.length > MAX_ITEMS || ra.itemsOver || rb.itemsOver) {
      // Too many only when each provider is over a cap on its own; otherwise one of them nominated what the other
      // didn't (their logs differ), which alone can't be allowed to turn into the amber line.
      const over = (o: Ok) => listed.length + new Set([...ownFirm(o), ...ownSoft(o)]).size > MAX_TOKENS || o.named.length > MAX_PERMISSIONS || o.namedItems.length > MAX_ITEMS || o.itemsOver;
      return over(ra) && over(rb) ? { kind: 'too_many', baseBlock: n } : { kind: 'unavailable', why: 'malformed' };
    }
    if (firm.length + soft.length + permissions.length + items.length === 0) return agreeRuns(asRun(ra, n), asRun(rb, n));
    const softSet = new Set(soft);
    const [sa, sb] = await both(eps, (e) => e.round(plan, tokens, signal, softSet, permissions, items));
    const firmRead = [...listed, ...firm];
    for (const [s, r] of [[sa, ra], [sb, rb]] as const) {
      if (s.kind === 'unavailable') return s;
      // The same call on the same state: it can't fail now, nominate a token, name a permission or move an item it
      // didn't before, or change its logs.
      if (
        s.kind !== 'ok' ||
        s.logsOther !== r.logsOther ||
        s.itemsOver !== r.itemsOver ||
        s.nominated.some((t) => !firmRead.includes(t)) ||
        s.emitters.some((t) => !tokens.includes(t)) ||
        s.named.some((q) => !named.has(permissionKey(q))) ||
        s.namedItems.some((q) => !namedItems.has(itemKey(q)))
      ) {
        throw new Malformed('round 2 differs from round 1');
      }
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
