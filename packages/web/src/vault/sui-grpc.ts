// The vault's Sui network check on two gRPC-web providers (M2e, D1166's Sui note): the mainnet twin of sui.ts's
// testnet SuiView (GraphQL, unchanged). Before any popup, a transaction's gas coins, and a token send's own coins,
// must exist on the network it is checked for, on BOTH of two providers from two companies (`sui.mainnet`, D1164),
// each first proving that network by its chain identifier (core's SUI_CHAIN_IDENTIFIER_OF): each coin at exactly the
// version and digest the transaction names, owned by the sender's address. A Sui transaction names its network only
// through the objects it spends, so this check is what ties it to one.
//
// Per provider, one call after the other (the providers side by side), every time (the re-ask included):
//   1. LedgerService/GetServiceInfo: the chain identifier must be the view's network's, else unavailable and nothing
//      more is asked of it; its checkpoint height is kept;
//   2. when there are coins, one LedgerService/BatchGetObjects for all of them at their versions, with
//      SUI_COIN_REF_READ_MASK (core parseBatchGetObjects, strict). A per-object NOT_FOUND (5) or OUT_OF_RANGE (11) is
//      "not there"; any other per-object status, or any failure of a call, is unavailable.
// The two heights must be within core's SUI_MAX_CHECKPOINT_GAP (checked before the answers are read). One re-ask after
// SUI_MAINNET_REASK_MS when exactly one provider vouched; after it only two `valid` pass, and a refusal is the
// strictest either round gave. The whole check has SUI_GRPC_CHECK_BUDGET_MS. Public gRPC-web only: no key, no
// credentials, no referrer, no cache, no redirect (core grpcWebTransport).
//
// Since M3e a Sui mainnet request reaches coinsOn only under the staff mainnet demo's rule (vault.ts suiMainnetRules),
// and the vault builds the mainnet view only in a demo build whose env has `suiMainnet` (no manifest has it). In such a build each testnet
// request asks it the reverse question, anyCoinOn (M2g, the test-send check in chain-network.ts): any coin on mainnet,
// on either provider, refuses the request. The probe (scripts/lib/sui-vault-probe.ts) runs coinsOn on either network.
import { SUI_CHAIN_IDENTIFIER_OF, type SuiCheckNetwork, type SuiObjectRef, isSuiCheckNetwork, suiCoinObjectBalance } from '@hana-id/core';
import {
  GRPC,
  GrpcStatusError,
  OWNER_ADDRESS,
  SUI_BATCH_GET_OBJECTS_METHOD,
  SUI_MAX_ANSWER_BYTES,
  SUI_MAX_BATCH_OBJECTS,
  SUI_MAX_CHECKPOINT_GAP,
  SUI_SERVICE_INFO_METHOD,
  type SuiBatchObject,
  type SuiGrpcTransport,
  type SuiVersionedId,
  batchGetObjectsRequest,
  grpcWebTransport,
  parseBatchGetObjects,
  parseServiceInfo,
  serviceInfoRequest,
} from '@hana-id/core/sui-preview';
import { type SuiGasAnswer, SuiRpcUnavailable } from './sui.ts';

type Fetch = typeof fetch;

/** One provider call's time limit, the body's read included. */
export const SUI_GRPC_TIMEOUT_MS = 8_000;
/** The largest answer read (64 coins at under 300 bytes each is under 20 KiB): a bigger one fails closed before it is parsed. */
export const SUI_GRPC_MAX_BYTES = SUI_MAX_ANSWER_BYTES;
/** The wait before the one re-ask of both providers when exactly one vouched (D1166's Sui note). */
export const SUI_MAINNET_REASK_MS = 1_000;
/**
 * The whole check's time (both rounds and the wait): each call's limit is the smaller of SUI_GRPC_TIMEOUT_MS and what
 * is left of it, so a slow provider can hold the user before the popup at most this long, never two rounds of 8 s calls.
 */
export const SUI_GRPC_CHECK_BUDGET_MS = 20_000;

/** One provider's read, for the probe's report (public chain data only). */
export interface SuiGrpcRead {
  /** The provider's origin. */
  readonly provider: string;
  /** Its checkpoint height (self-reported). */
  readonly checkpoint: bigint;
  /** What it said of each object asked, in the order asked (empty when no coin was asked about). */
  readonly objects: readonly SuiBatchObject[];
}

export interface SuiGrpcViewOptions {
  /** The network both providers must prove by their chain identifier (core's SUI_CHAIN_IDENTIFIER_OF). */
  readonly network: SuiCheckNetwork;
  /** Tests only: the wait before the one re-ask (default a real timer of SUI_MAINNET_REASK_MS). */
  readonly sleep?: (ms: number) => Promise<void>;
  /** The probe only: each provider's read once it is parsed (before the agreement rules). */
  readonly onRead?: (read: SuiGrpcRead) => void;
}

/** The strictest of two answers: a gas coin not there, then a token coin not there, then valid. */
function stricter(a: SuiGasAnswer, b: SuiGasAnswer): SuiGasAnswer {
  if (a === 'not_valid' || b === 'not_valid') return 'not_valid';
  if (a === 'coins_not_valid' || b === 'coins_not_valid') return 'coins_not_valid';
  return 'valid';
}

/** Why a call failed, for the probe's lines (a gRPC status keeps its code). */
function failure(e: unknown): string {
  if (e instanceof GrpcStatusError) return `gRPC status ${e.code}`;
  return e instanceof Error && e.message ? e.message : 'failed';
}

export class SuiGrpcView {
  private readonly network: SuiCheckNetwork;
  private readonly chainId: string;
  private readonly transports: readonly [SuiGrpcTransport, SuiGrpcTransport];
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly onRead: ((read: SuiGrpcRead) => void) | undefined;

  constructor(
    endpoints: readonly string[],
    fetchFn: Fetch | undefined,
    private readonly timeoutMs: number = SUI_GRPC_TIMEOUT_MS,
    options: SuiGrpcViewOptions,
  ) {
    const network: unknown = options?.network;
    if (!isSuiCheckNetwork(network)) throw new Error('Sui: the network is testnet or mainnet');
    // Exactly two https origins on two hosts. The manifest schema already asks for more (D1164: two registrable
    // domains, no shared hosting suffix, which needs the Public Suffix List this page doesn't carry); the view checks
    // again what it can without it, so an answer can never rest on one host asked twice (the same origin, another
    // port, another letter case, or a trailing-dot spelling of the same name).
    if (!Array.isArray(endpoints) || endpoints.length !== 2) throw new Error(`Sui ${network}: exactly two providers`);
    const hosts = endpoints.map((u) => {
      let url: URL;
      try {
        url = new URL(u);
      } catch {
        throw new Error(`Sui ${network}: a provider is not a URL`);
      }
      if (url.protocol !== 'https:') throw new Error(`Sui ${network}: a provider is not https`);
      if (url.username !== '' || url.password !== '') throw new Error(`Sui ${network}: a provider URL carries credentials`);
      if (url.hostname === '' || url.hostname.endsWith('.')) throw new Error(`Sui ${network}: a provider host ends in a dot`);
      // A provider is a company's named host: no IP literal (the parser turns every IPv4 spelling into dotted
      // decimal; IPv6 is bracketed) and no loopback name.
      if (url.hostname.startsWith('[') || /^\d{1,3}(?:\.\d{1,3}){3}$/u.test(url.hostname)) throw new Error(`Sui ${network}: a provider host is an IP address`);
      if (url.hostname === 'localhost' || url.hostname.endsWith('.localhost')) throw new Error(`Sui ${network}: a provider host is localhost`);
      if (url.port !== '') throw new Error(`Sui ${network}: a provider names a port`);
      if (url.pathname !== '/' || url.search !== '' || url.hash !== '' || /[?#]/u.test(u)) throw new Error(`Sui ${network}: a provider is not an origin (a path, query or fragment)`);
      return url.hostname;
    });
    if (hosts[0] === hosts[1]) throw new Error(`Sui ${network}: the two providers must be on two hosts`);
    const fetchImpl: Fetch = fetchFn ?? ((input, init) => globalThis.fetch(input, init));
    this.transports = endpoints.map((u) => grpcWebTransport(u, fetchImpl, SUI_GRPC_MAX_BYTES)) as unknown as [SuiGrpcTransport, SuiGrpcTransport];
    this.network = network;
    this.chainId = SUI_CHAIN_IDENTIFIER_OF[network];
    this.sleep = options.sleep ?? ((ms) => new Promise<void>((r) => globalThis.setTimeout(r, ms)));
    this.onRead = options.onRead;
  }

  /**
   * One unary call, given up after the smaller of the call limit and what is left of the check's budget (a monotonic
   * clock), or as soon as the round is stopped (the other provider failed: its answer can't stand alone, so nothing
   * more is asked). The limit covers the whole call, the answer's body included, whatever the fetch does with the
   * abort. Every failure is SuiRpcUnavailable.
   */
  private async call(t: SuiGrpcTransport, method: string, request: Uint8Array, deadline: number, round: AbortSignal): Promise<Uint8Array> {
    const what = `Sui gRPC ${t.name}: ${method.split('/')[1] ?? method}`;
    if (round.aborted) throw new SuiRpcUnavailable(`${what}: stopped, the other provider failed`);
    const limit = Math.min(this.timeoutMs, deadline - performance.now());
    if (limit <= 0) throw new SuiRpcUnavailable(`${what}: out of time`);
    const ctl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stop: (() => void) | undefined;
    const ended = new Promise<never>((_, reject) => {
      timer = globalThis.setTimeout(() => {
        ctl.abort();
        reject(new SuiRpcUnavailable(`${what} timed out`));
      }, limit);
      stop = () => {
        ctl.abort();
        reject(new SuiRpcUnavailable(`${what}: stopped, the other provider failed`));
      };
      round.addEventListener('abort', stop, { once: true });
    });
    try {
      return await Promise.race([t.unary(method, request, ctl.signal), ended]);
    } catch (e) {
      if (e instanceof SuiRpcUnavailable) throw e;
      throw new SuiRpcUnavailable(`${what} failed (${failure(e)})`);
    } finally {
      globalThis.clearTimeout(timer);
      if (stop) round.removeEventListener('abort', stop);
    }
  }

  /**
   * One provider's read: its chain identifier first (asked every time: a provider re-pointed at another network
   * mid-page, or between the first ask and the re-ask, is caught, not trusted from an earlier answer), and nothing
   * else is asked of one that isn't on the view's network; then, when `refs` isn't empty, one batch for them all.
   */
  private async read(t: SuiGrpcTransport, refs: readonly SuiVersionedId[], deadline: number, round: AbortSignal, withBcs = false): Promise<SuiGrpcRead> {
    const infoBytes = await this.call(t, SUI_SERVICE_INFO_METHOD, serviceInfoRequest(), deadline, round);
    let info: ReturnType<typeof parseServiceInfo>;
    try {
      info = parseServiceInfo(infoBytes);
    } catch {
      throw new SuiRpcUnavailable(`Sui gRPC ${t.name}: GetServiceInfo answered out of shape`);
    }
    if (info.chainId !== this.chainId) throw new SuiRpcUnavailable(`Sui gRPC ${t.name}: the provider is not on ${this.network}`);
    let objects: readonly SuiBatchObject[] = [];
    if (refs.length > 0) {
      let request: Uint8Array;
      try {
        request = batchGetObjectsRequest(refs, withBcs);
      } catch {
        // A coin core's batch can't ask about (an id that isn't canonical, say): no answer, so no check.
        throw new SuiRpcUnavailable(`Sui gRPC ${t.name}: a coin the batch can't ask about`);
      }
      const bytes = await this.call(t, SUI_BATCH_GET_OBJECTS_METHOD, request, deadline, round);
      try {
        objects = parseBatchGetObjects(bytes, refs, withBcs);
      } catch {
        throw new SuiRpcUnavailable(`Sui gRPC ${t.name}: BatchGetObjects answered out of shape`);
      }
    }
    const read: SuiGrpcRead = { provider: t.name, checkpoint: info.checkpoint, objects };
    this.onRead?.(read);
    // Only "no such version here" means not there; any other per-object status is the provider failing.
    for (const o of objects) if (!o.there && o.code !== GRPC.NOT_FOUND && o.code !== GRPC.OUT_OF_RANGE) throw new SuiRpcUnavailable(`Sui gRPC ${t.name}: BatchGetObjects gave status ${o.code} for an object`);
    return read;
  }

  /**
   * Whether one provider's read holds a coin: at exactly its version and digest and, unless `owner` is null, owned by
   * the sender's address (an object, shared, immutable, consensus or unknown owner, or another address, is no coin of
   * this sender's; null is anyCoinOn's: any owner, the stricter refusal). The batch
   * is by version, so a version the coin has since moved past may still answer: this proves the coin exists on the
   * network (so the transaction is that network's), not that it is unspent; a spent one fails on chain.
   */
  private static holder(read: SuiGrpcRead, refs: readonly SuiVersionedId[], owner: string | null): (c: SuiObjectRef) => boolean {
    const byId = new Map<string, SuiBatchObject>();
    refs.forEach((r, i) => byId.set(r.objectId, read.objects[i] as SuiBatchObject));
    return (c) => {
      const o = byId.get(c.objectId);
      const same = o !== undefined && o.there && o.version === c.version && o.digest === c.digest;
      return same && (owner === null || (o.ownerKind === OWNER_ADDRESS && o.ownerAddress === owner));
    };
  }

  /** What one provider's read says of the coins: every gas coin there, then every token coin there. */
  private static answerOf(read: SuiGrpcRead, refs: readonly SuiVersionedId[], gas: readonly SuiObjectRef[], tokenCoins: readonly SuiObjectRef[], owner: string): SuiGasAnswer {
    const there = SuiGrpcView.holder(read, refs, owner);
    if (!gas.every(there)) return 'not_valid';
    return tokenCoins.every(there) ? 'valid' : 'coins_not_valid';
  }

  /**
   * Both providers' answers, refused (unavailable) when their checkpoint heights are more than SUI_MAX_CHECKPOINT_GAP
   * apart, before the answers are read: a provider that far behind can't vouch, nor cause a re-ask. Each height is the
   * provider's own word: the gap stops an honest node that lags, not a lying one (a liar can give any height); the
   * defence against a liar is that both of two providers must prove the network and vouch.
   */
  private async reads(refs: readonly SuiVersionedId[], deadline: number, signal?: AbortSignal, withBcs = false): Promise<[SuiGrpcRead, SuiGrpcRead]> {
    // One controller per round: the first provider to fail stops the other's calls (in flight, and any not yet sent);
    // so does the caller's `signal` (the test-send check's, when the testnet check has already refused).
    const round = new AbortController();
    if (signal?.aborted) round.abort();
    else signal?.addEventListener('abort', () => round.abort(), { once: true });
    const reads = this.transports.map((t) =>
      this.read(t, refs, deadline, round.signal, withBcs).catch((e: unknown) => {
        round.abort();
        throw e;
      }),
    );
    const [a, b] = (await Promise.all(reads)) as [SuiGrpcRead, SuiGrpcRead];
    const gap = a.checkpoint > b.checkpoint ? a.checkpoint - b.checkpoint : b.checkpoint - a.checkpoint;
    if (gap > SUI_MAX_CHECKPOINT_GAP) throw new SuiRpcUnavailable('Sui gRPC: the two providers are too many checkpoints apart');
    return [a, b];
  }

  /** One round of both providers' answers (reads, with its gap check). */
  private async round(refs: readonly SuiVersionedId[], gas: readonly SuiObjectRef[], tokenCoins: readonly SuiObjectRef[], owner: string, deadline: number): Promise<[SuiGasAnswer, SuiGasAnswer]> {
    const [a, b] = await this.reads(refs, deadline);
    return [SuiGrpcView.answerOf(a, refs, gas, tokenCoins, owner), SuiGrpcView.answerOf(b, refs, gas, tokenCoins, owner)];
  }

  /** Each object once, at the version first named; a coin named again at another version or digest can't stand. */
  private static refsOf(coins: readonly SuiObjectRef[]): SuiVersionedId[] {
    const refs: SuiVersionedId[] = [];
    const seen = new Set<string>();
    for (const c of coins) {
      if (seen.has(c.objectId)) continue;
      seen.add(c.objectId);
      refs.push({ objectId: c.objectId, version: c.version });
    }
    return refs;
  }

  /**
   * Whether every gas coin, and every coin of a token send (`tokenCoins`), exists on the view's network as a coin of
   * `owner` at its version and digest, on both providers: 'valid' only when both say so; 'not_valid' when one didn't
   * vouch for a gas coin; 'coins_not_valid' when the gas coins stood and one didn't vouch for a token coin.
   *
   * Agreement (D1166's Sui note): the same answer from both is the answer. Exactly one `valid`: both are asked once
   * more (their chain identifier too), after SUI_MAINNET_REASK_MS; then only two `valid` pass, and otherwise the
   * answer is the strictest of both rounds (a re-ask never softens a refusal of the first round). Two refusals are
   * the stricter at once, never re-asked. No coins at all (the fee and the send from the address balance alone): both
   * must still answer the network's chain identifier, within the checkpoint gap; nothing else can be asked.
   *
   * Throws SuiRpcUnavailable when either provider fails, times out, answers out of shape, is not on the network, or
   * the two are too far apart: no single answer can stand in for a missing one.
   */
  async coinsOn(coins: readonly SuiObjectRef[], owner: string, tokenCoins: readonly SuiObjectRef[] = []): Promise<SuiGasAnswer> {
    const deadline = performance.now() + SUI_GRPC_CHECK_BUDGET_MS;
    const refs = SuiGrpcView.refsOf([...coins, ...tokenCoins]);
    // More than one batch may ask about (the transaction rules allow no more): refused, nothing asked.
    if (refs.length > SUI_MAX_BATCH_OBJECTS) return 'not_valid';
    const [a, b] = await this.round(refs, coins, tokenCoins, owner, deadline);
    if (a === b) return a;
    if (a !== 'valid' && b !== 'valid') return stricter(a, b);
    await this.sleep(SUI_MAINNET_REASK_MS);
    const [c, d] = await this.round(refs, coins, tokenCoins, owner, deadline);
    if (c === 'valid' && d === 'valid') return 'valid';
    return stricter(stricter(a, b), stricter(c, d));
  }

  /**
   * One provider's total for a whole-coin deposit's coins (`coins`, each named once): each at exactly its version, its
   * BCS hashing to the digest the transaction names and reading as a `Coin<coinType>` of `owner` (core
   * suiCoinObjectBalance); null when any coin isn't so, or the total is 0 or past a u64.
   */
  private static totalOf(read: SuiGrpcRead, coins: readonly SuiObjectRef[], coinType: string, owner: string): bigint | null {
    let total = 0n;
    for (const [i, c] of coins.entries()) {
      const o = read.objects[i];
      if (!o || !o.there || o.version !== c.version || o.digest !== c.digest || o.bcs === undefined) return null;
      const balance = suiCoinObjectBalance(o.bcs, c, coinType, owner);
      if (balance === null) return null;
      total += balance;
    }
    return total === 0n || total > 0xffff_ffff_ffff_ffffn ? null : total;
  }

  /**
   * M5g: the amount of a Sodax deposit that hands over whole coins (its amount isn't in the signed bytes): the coins'
   * balances at exactly the versions the transaction names, read from both providers, which must agree. Each provider
   * gives each coin's BCS (SUI_COIN_BCS_READ_MASK), and a balance counts only when those bytes hash to the coin's
   * digest in the transaction, are a `Coin<coinType>` at that version and are owned by `owner`: so a provider can't
   * change the amount, only fail to give it. A number only when both providers give the same total; 'not_valid' when
   * either doesn't vouch for a coin (not there at that version, another digest, type or owner) or the two totals
   * differ. As coinsOn: exactly one vouching is asked once more after SUI_MAINNET_REASK_MS, and then only two agreeing
   * totals pass. Throws SuiRpcUnavailable as coinsOn does, and when `coins` is empty, names a coin twice or is more
   * than one batch.
   */
  async wholeCoinTotal(coins: readonly SuiObjectRef[], owner: string, coinType: string): Promise<bigint | 'not_valid'> {
    const deadline = performance.now() + SUI_GRPC_CHECK_BUDGET_MS;
    const refs = SuiGrpcView.refsOf(coins);
    if (refs.length === 0 || refs.length !== coins.length || refs.length > SUI_MAX_BATCH_OBJECTS) throw new SuiRpcUnavailable('Sui gRPC: a whole coin’s coins can’t be asked about');
    const round = async (): Promise<[bigint | null, bigint | null]> => {
      const [a, b] = await this.reads(refs, deadline, undefined, true);
      return [SuiGrpcView.totalOf(a, coins, coinType, owner), SuiGrpcView.totalOf(b, coins, coinType, owner)];
    };
    const agreed = ([a, b]: [bigint | null, bigint | null]): bigint | null => (a !== null && a === b ? a : null);
    const first = await round();
    const one = agreed(first);
    if (one !== null) return one;
    // Two that vouch and differ can't be: each total is bound to the same digests. Refused, never re-asked.
    if ((first[0] === null) === (first[1] === null)) return 'not_valid';
    await this.sleep(SUI_MAINNET_REASK_MS);
    return agreed(await round()) ?? 'not_valid';
  }

  /**
   * The test-send check (a demo build: a Sui testnet request is also asked of mainnet's pair, so a lying testnet
   * provider can't get a mainnet transaction signed as a test one): whether any of the coins (gas and a token send's)
   * exists on the view's network at its id, version and digest, whoever owns it (stricter than coinsOn's owner rule,
   * and free for a genuine test send: its objects aren't on mainnet at all). The reverse of coinsOn, so its
   * agreement is the reverse too: 'held' as soon as either provider holds any one coin (a disagreement is 'held', never
   * re-asked: no answer can soften it); 'not_held' only when both answered, both proved the network, they are within
   * SUI_MAX_CHECKPOINT_GAP, and neither holds any. A Sui transaction runs only when every object it names is there at
   * exactly its version and digest, so one coin not there on the network is enough to say it can't run there. One
   * round, within SUI_GRPC_CHECK_BUDGET_MS. A point in time: 'not_held' means neither provider holds one now.
   *
   * Throws SuiRpcUnavailable (fail closed) when either provider fails, times out, answers out of shape, is not on the
   * network, or the two are too far apart; when `signal` aborts (every call in flight stopped); also when there is no
   * coin to ask about (nothing could prove the transaction isn't the network's: the caller doesn't ask then), a coin
   * is named twice, or more than one batch takes.
   */
  async anyCoinOn(all: readonly SuiObjectRef[], signal?: AbortSignal): Promise<'held' | 'not_held'> {
    const deadline = performance.now() + SUI_GRPC_CHECK_BUDGET_MS;
    const refs = SuiGrpcView.refsOf(all);
    if (refs.length === 0) throw new SuiRpcUnavailable(`Sui gRPC: no coin to ask ${this.network} about`);
    // A coin named twice is asked about once, at its first version: the other copy would go unasked. The rules refuse
    // one before this (the network does too); here it is "can't answer", never "not there".
    if (refs.length !== all.length) throw new SuiRpcUnavailable('Sui gRPC: a coin named twice');
    if (refs.length > SUI_MAX_BATCH_OBJECTS) throw new SuiRpcUnavailable('Sui gRPC: more coins than one batch asks about');
    const reads = await this.reads(refs, deadline, signal);
    return reads.some((r) => all.some(SuiGrpcView.holder(r, refs, null))) ? 'held' : 'not_held';
  }
}
