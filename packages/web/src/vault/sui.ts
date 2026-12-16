// The vault's Sui testnet check (Sui phase 1): before any popup, a transaction's gas coins must exist as Sui
// testnet objects on every provider the build names (the manifest's `sui.graphql`, and `graphqlFallback` when set):
// each coin at exactly the version and digest the transaction names, owned by the user's address. A token send's own
// coins (Sui phase 3) are asked the same way in the same query. Each provider must
// first prove it is testnet by its genesis checkpoint's digest (Sui's chain identifier, core's
// SUI_TESTNET_CHAIN_IDENTIFIER), asked in the same query. A Sui transaction names its network only through the objects
// it spends (an expiration may name a chain too; core refuses one that isn't testnet's): an object version and digest
// exist on one network, so a mainnet transaction is refused here and never reaches the window. Public GraphQL only:
// no key, no credentials, no referrer.
import { SUI_TESTNET_CHAIN_IDENTIFIER, type SuiObjectRef } from '@hana-id/core';

type Fetch = typeof fetch;

/** One provider call's time limit. */
export const SUI_GRAPHQL_TIMEOUT_MS = 8_000;
/**
 * The largest answer read (at most 32 gas coins and 32 token coins, each under 300 bytes: well under 24 KiB): a bigger
 * one fails closed before it is parsed.
 */
export const SUI_GRAPHQL_MAX_BYTES = 32 * 1024;

/** Why a token send's coins are refused (`sui_coin_unknown`, approved wording, Sui phase 3). */
export const SUI_COIN_UNKNOWN = 'This transaction’s coins aren’t on Sui testnet: build it again from a testnet RPC';

/**
 * The one query sent: the genesis checkpoint's digest (the chain identifier) and each gas coin, then each of a token
 * send's coins, at exactly its version, with its digest and owner. Fixed text: only the variables change.
 */
export const SUI_GAS_QUERY =
  'query($keys:[ObjectKey!]!){checkpoint(sequenceNumber:0){digest} multiGetObjects(keys:$keys){address version digest owner{__typename ... on AddressOwner{address{address}}}}}';
/**
 * The query when the fee comes from the address balance alone (no coin to look up): the chain identifier only. The
 * reservation itself names testnet offline (core suiCoinReservationId); the provider must still be on testnet.
 */
export const SUI_CHAIN_QUERY = 'query{checkpoint(sequenceNumber:0){digest}}';

/**
 * What a check found: every provider vouched for every coin; or at least one said a gas coin doesn't exist there
 * (`not_valid`); or every gas coin stood and a token send's coin didn't (`coins_not_valid`).
 */
export type SuiGasAnswer = 'valid' | 'not_valid' | 'coins_not_valid';

/** A provider that failed, timed out, answered out of shape, or is not testnet (its chain identifier): fails closed. */
export class SuiRpcUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SuiRpcUnavailable';
  }
}

/**
 * The answer's body as text, read as a stream and given up past `max` bytes (a declared length over it is refused
 * before reading), so a provider can't make the vault hold or parse a large answer. Throws SuiRpcUnavailable.
 */
async function readCapped(res: Response, max: number): Promise<string> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) throw new SuiRpcUnavailable('Sui GraphQL: answer too large');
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
        throw new SuiRpcUnavailable('Sui GraphQL: answer too large');
      }
      chunks.push(value);
    }
  } catch (e) {
    if (e instanceof SuiRpcUnavailable) throw e;
    throw new SuiRpcUnavailable('Sui GraphQL: the answer was cut off');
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
    throw new SuiRpcUnavailable('Sui GraphQL: malformed response');
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export class SuiView {
  private readonly fetchFn: Fetch;

  constructor(
    private readonly endpoints: readonly string[],
    fetchFn?: Fetch,
    private readonly timeoutMs: number = SUI_GRAPHQL_TIMEOUT_MS,
  ) {
    if (endpoints.length === 0) throw new Error('Sui: no provider');
    this.fetchFn = fetchFn ?? ((input, init) => globalThis.fetch(input, init));
  }

  /** The `data` of the query at `url`; throws SuiRpcUnavailable on any failure, error answer or `errors` entry. */
  private async query(url: string, query: string, variables: unknown): Promise<Record<string, unknown>> {
    const ctl = new AbortController();
    const timer = globalThis.setTimeout(() => ctl.abort(), this.timeoutMs);
    try {
      let res: Response;
      try {
        res = await this.fetchFn(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(variables === undefined ? { query } : { query, variables }),
          credentials: 'omit',
          cache: 'no-store',
          redirect: 'error',
          referrerPolicy: 'no-referrer',
          signal: ctl.signal,
        });
      } catch {
        throw new SuiRpcUnavailable('Sui GraphQL: the query failed');
      }
      if (!res.ok) throw new SuiRpcUnavailable(`Sui GraphQL HTTP ${res.status}`);
      const text = await readCapped(res, SUI_GRAPHQL_MAX_BYTES);
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        throw new SuiRpcUnavailable('Sui GraphQL: malformed response');
      }
      if (!isObj(body) || body.errors !== undefined || !isObj(body.data)) throw new SuiRpcUnavailable('Sui GraphQL: the query failed');
      return body.data;
    } finally {
      globalThis.clearTimeout(timer);
    }
  }

  /**
   * One provider's answer: whether every coin exists on it at exactly its version and digest, owned by `owner`. Asked
   * with the chain identifier every time (one query): a provider re-pointed at another network mid-page is caught at
   * the next request, not trusted from an earlier answer.
   */
  private async validOn(url: string, gas: readonly SuiObjectRef[], tokenCoins: readonly SuiObjectRef[], owner: string): Promise<SuiGasAnswer> {
    const all = [...gas, ...tokenCoins];
    const keys = all.map((c) => ({ address: c.objectId, version: Number(c.version) }));
    const data = all.length === 0 ? await this.query(url, SUI_CHAIN_QUERY, undefined) : await this.query(url, SUI_GAS_QUERY, { keys });
    const checkpoint = data.checkpoint;
    if (!isObj(checkpoint) || checkpoint.digest !== SUI_TESTNET_CHAIN_IDENTIFIER) throw new SuiRpcUnavailable('Sui GraphQL: the provider is not on testnet');
    if (all.length === 0) return 'valid';
    const objects = data.multiGetObjects;
    if (!Array.isArray(objects) || objects.length > all.length) throw new SuiRpcUnavailable('Sui GraphQL: multiGetObjects answered out of shape');
    for (const o of objects) if (o !== null && !isObj(o)) throw new SuiRpcUnavailable('Sui GraphQL: multiGetObjects answered out of shape');
    // Each coin must be answered at its own version, with its digest, owned by the user (an object owned by another
    // address, shared, immutable or wrapped is no coin of this sender's). A missing one doesn't exist there. The
    // query is by version, so a version the coin has since moved past still answers: this proves the coin exists on
    // testnet (so the transaction is testnet's), not that it is unspent; a spent one fails on chain, never signs elsewhere.
    const there = (c: SuiObjectRef) =>
      (objects as (Record<string, unknown> | null)[]).some((o) => {
        if (o === null) return false;
        const owned = isObj(o.owner) && o.owner.__typename === 'AddressOwner' && isObj(o.owner.address) && o.owner.address.address === owner;
        return o.address === c.objectId && o.version === Number(c.version) && o.digest === c.digest && owned;
      });
    if (!gas.every(there)) return 'not_valid';
    return tokenCoins.every(there) ? 'valid' : 'coins_not_valid';
  }

  /**
   * Whether every gas coin, and every coin of a token send (`tokenCoins`, Sui phase 3), exists as a Sui testnet coin of
   * `owner`, at its version and digest, on every provider (not whether that version is still the latest), asked in one
   * query a provider: 'valid' only when all of them say so; 'not_valid' when every one answered and one didn't vouch
   * for a gas coin; 'coins_not_valid' when the gas coins stood everywhere and one didn't vouch for a token coin (a
   * version past 2^53 - 1, which no provider can be asked about, is never valid). Throws SuiRpcUnavailable when any
   * provider fails (or is not testnet): no single answer can stand in for a missing one.
   */
  async testnetGasCoins(coins: readonly SuiObjectRef[], owner: string, tokenCoins: readonly SuiObjectRef[] = []): Promise<SuiGasAnswer> {
    // No coins at all: the fee and the send come from the address balance alone (a reservation, checked offline by the
    // rule); every provider must still answer testnet's chain identifier.
    const tooBig = (c: SuiObjectRef) => c.version > BigInt(Number.MAX_SAFE_INTEGER);
    if (coins.some(tooBig)) return 'not_valid';
    if (tokenCoins.some(tooBig)) return 'coins_not_valid';
    const answers = await Promise.all(this.endpoints.map((url) => this.validOn(url, coins, tokenCoins, owner)));
    return answers.includes('not_valid') ? 'not_valid' : answers.includes('coins_not_valid') ? 'coins_not_valid' : 'valid';
  }
}
