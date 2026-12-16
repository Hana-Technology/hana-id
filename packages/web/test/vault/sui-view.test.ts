// vault/sui.ts: the testnet check's provider reads, alone. Every provider must answer, prove testnet by its genesis
// checkpoint's digest and vouch for every gas coin (its version, digest and owner); anything else fails closed.
import { SUI_TESTNET_CHAIN_IDENTIFIER } from '@hana-id/core';
import { describe, expect, it } from 'vitest';
import { SUI_CHAIN_QUERY, SUI_GAS_QUERY, SUI_GRAPHQL_MAX_BYTES, SuiRpcUnavailable, SuiView } from '../../src/vault/sui.ts';
import { coin } from '../sui-bytes.ts';

const A = 'https://a.example/graphql';
const B = 'https://b.example/graphql';
const OWNER = `0x${'05'.repeat(32)}`;
const COINS = [coin(0x11), coin(0x12, 3n)];
type Keys = { address: string; version: number }[];
type Answer = (keys: Keys) => Response | Promise<Response> | 'throw';
const ok = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200 });
const object = (c: (typeof COINS)[number], over: Record<string, unknown> = {}) => ({ address: c.objectId, version: Number(c.version), digest: c.digest, owner: { __typename: 'AddressOwner', address: { address: OWNER } }, ...over });

function fake(per: Record<string, Answer>) {
  const calls: { url: string; body: { query: string; variables?: { keys: Keys } }; init: RequestInit | undefined }[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body)) as { query: string; variables?: { keys: Keys } };
    calls.push({ url, body, init });
    const r = per[url]!(body.variables?.keys ?? []);
    if (r === 'throw') throw new TypeError('Failed to fetch');
    return r;
  }) as typeof fetch;
  return { fetchFn, calls };
}
/** A testnet provider that knows `known` (every coin by default). */
const testnet =
  (known = COINS.map((c) => object(c))): Answer =>
  () =>
    ok({ checkpoint: { digest: SUI_TESTNET_CHAIN_IDENTIFIER }, multiGetObjects: known });

describe('SuiView.testnetGasCoins', () => {
  it('valid only when every provider is testnet and vouches for every coin', async () => {
    expect(await new SuiView([A, B], fake({ [A]: testnet(), [B]: testnet() }).fetchFn).testnetGasCoins(COINS, OWNER)).toBe('valid');
    expect(await new SuiView([A, B], fake({ [A]: testnet(), [B]: testnet([object(COINS[0]!)]) }).fetchFn).testnetGasCoins(COINS, OWNER)).toBe('not_valid');
    expect(await new SuiView([A], fake({ [A]: testnet([]) }).fetchFn).testnetGasCoins(COINS, OWNER)).toBe('not_valid');
    // A missing coin answered as null (as GraphQL does for a key it doesn't know) is not current either.
    expect(await new SuiView([A], fake({ [A]: testnet([object(COINS[0]!), null as never]) }).fetchFn).testnetGasCoins(COINS, OWNER)).toBe('not_valid');
  });

  it.each([
    ['another version', { version: 8 }],
    ['another digest', { digest: coin(0x22).digest }],
    ['another owner', { owner: { __typename: 'AddressOwner', address: { address: `0x${'09'.repeat(32)}` } } }],
    ['a shared object', { owner: { __typename: 'Shared' } }],
    ['an object owned by an object', { owner: { __typename: 'ObjectOwner', address: { address: OWNER } } }],
    ['another object id', { address: coin(0x33).objectId }],
  ])('a coin answered at %s is not current', async (_, over) => {
    const f = fake({ [A]: testnet([object(COINS[0]!, over), object(COINS[1]!)]) });
    expect(await new SuiView([A], f.fetchFn).testnetGasCoins(COINS, OWNER)).toBe('not_valid');
  });

  it('asks each provider one fixed query: the genesis checkpoint and each coin at its exact version; no credentials, no referrer', async () => {
    const f = fake({ [A]: testnet(), [B]: testnet() });
    await new SuiView([A, B], f.fetchFn).testnetGasCoins(COINS, OWNER);
    expect(f.calls.map((c) => c.url).sort()).toEqual([A, B]);
    for (const c of f.calls) {
      expect(c.body).toEqual({ query: SUI_GAS_QUERY, variables: { keys: COINS.map((x) => ({ address: x.objectId, version: Number(x.version) })) } });
      expect(c.init).toMatchObject({ method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', cache: 'no-store' });
    }
    expect(SUI_GAS_QUERY).toContain('checkpoint(sequenceNumber:0){digest}');
  });

  it('never valid for a version past 2^53 - 1 (no provider is asked)', async () => {
    const f = fake({ [A]: testnet() });
    expect(await new SuiView([A], f.fetchFn).testnetGasCoins([coin(0x11, 2n ** 53n)], OWNER)).toBe('not_valid');
    expect(f.calls).toEqual([]);
  });

  it('no coins (the fee from the address balance alone): every provider asked the chain identifier only, and must be testnet', async () => {
    const f = fake({ [A]: testnet(), [B]: testnet() });
    expect(await new SuiView([A, B], f.fetchFn).testnetGasCoins([], OWNER)).toBe('valid');
    expect(f.calls.map((c) => [c.url, c.body])).toEqual([
      [A, { query: SUI_CHAIN_QUERY }],
      [B, { query: SUI_CHAIN_QUERY }],
    ]);
    const mainnet: Answer = () => ok({ checkpoint: { digest: '4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S' } });
    await expect(new SuiView([A, B], fake({ [A]: testnet(), [B]: mainnet }).fetchFn).testnetGasCoins([], OWNER)).rejects.toBeInstanceOf(SuiRpcUnavailable);
    await expect(new SuiView([A], fake({ [A]: () => 'throw' }).fetchFn).testnetGasCoins([], OWNER)).rejects.toBeInstanceOf(SuiRpcUnavailable);
  });

  it.each<[string, Answer]>([
    ['a network failure', () => 'throw'],
    ['an HTTP error', () => new Response('{}', { status: 429 })],
    ['a body that isn’t JSON', () => new Response('nope', { status: 200 })],
    ['a GraphQL error', () => new Response(JSON.stringify({ data: null, errors: [{ message: 'x' }] }), { status: 200 })],
    ['data beside errors', () => new Response(JSON.stringify({ data: { checkpoint: { digest: SUI_TESTNET_CHAIN_IDENTIFIER }, multiGetObjects: [] }, errors: [] }), { status: 200 })],
    ['no data', () => new Response(JSON.stringify({}), { status: 200 })],
    ['mainnet’s chain', () => ok({ checkpoint: { digest: '4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S' }, multiGetObjects: COINS.map((c) => object(c)) })],
    ['no checkpoint', () => ok({ checkpoint: null, multiGetObjects: COINS.map((c) => object(c)) })],
    ['objects that aren’t a list', () => ok({ checkpoint: { digest: SUI_TESTNET_CHAIN_IDENTIFIER }, multiGetObjects: {} })],
    ['more objects than asked', () => ok({ checkpoint: { digest: SUI_TESTNET_CHAIN_IDENTIFIER }, multiGetObjects: [...COINS, ...COINS].map((c) => object(c)) })],
    ['an object that isn’t one', () => ok({ checkpoint: { digest: SUI_TESTNET_CHAIN_IDENTIFIER }, multiGetObjects: ['x'] })],
  ])('fails closed on %s from any one provider', async (_, bad) => {
    await expect(new SuiView([A, B], fake({ [A]: testnet(), [B]: bad }).fetchFn).testnetGasCoins(COINS, OWNER)).rejects.toBeInstanceOf(SuiRpcUnavailable);
  });

  it('fails closed on an answer over SUI_GRAPHQL_MAX_BYTES, declared or streamed, before parsing it', async () => {
    const pad = 'x'.repeat(SUI_GRAPHQL_MAX_BYTES);
    const big: Answer = () => new Response(JSON.stringify({ data: { checkpoint: { digest: SUI_TESTNET_CHAIN_IDENTIFIER }, multiGetObjects: [], pad } }), { status: 200 });
    await expect(new SuiView([A], fake({ [A]: big }).fetchFn).testnetGasCoins(COINS, OWNER)).rejects.toThrow(/too large/u);
    const declared: Answer = () => new Response(JSON.stringify({ data: {} }), { status: 200, headers: { 'content-length': String(SUI_GRAPHQL_MAX_BYTES + 1) } });
    await expect(new SuiView([A], fake({ [A]: declared }).fetchFn).testnetGasCoins(COINS, OWNER)).rejects.toThrow(/too large/u);
    const under: Answer = () => new Response(JSON.stringify({ data: { checkpoint: { digest: SUI_TESTNET_CHAIN_IDENTIFIER }, multiGetObjects: COINS.map((c) => object(c)), pad: pad.slice(1000) } }), { status: 200 });
    expect(await new SuiView([A], fake({ [A]: under }).fetchFn).testnetGasCoins(COINS, OWNER)).toBe('valid');
  });

  it('gives up on a provider that hangs past its time limit', async () => {
    const fetchFn = (async (_: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_r, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))) as typeof fetch;
    await expect(new SuiView([A], fetchFn, 20).testnetGasCoins(COINS, OWNER)).rejects.toBeInstanceOf(SuiRpcUnavailable);
  });

  it('needs at least one provider', () => {
    expect(() => new SuiView([])).toThrow();
  });
});

describe('SuiView.testnetGasCoins with a token send’s coins (Sui phase 3)', () => {
  const TOKEN = [coin(0x21), coin(0x22, 4n)];
  const all = [...COINS, ...TOKEN].map((c) => object(c));

  it('asks the gas coins and the token’s coins in one query a provider, gas first', async () => {
    const f = fake({ [A]: testnet(all), [B]: testnet(all) });
    expect(await new SuiView([A, B], f.fetchFn).testnetGasCoins(COINS, OWNER, TOKEN)).toBe('valid');
    expect(f.calls).toHaveLength(2);
    for (const c of f.calls) {
      expect(c.body.query).toBe(SUI_GAS_QUERY);
      expect(c.body.variables).toEqual({ keys: [...COINS, ...TOKEN].map((x) => ({ address: x.objectId, version: Number(x.version) })) });
    }
  });

  it('no gas coin (the fee from the address balance): the token’s coins alone are asked, never the chain-only query', async () => {
    const f = fake({ [A]: testnet(TOKEN.map((c) => object(c))) });
    expect(await new SuiView([A], f.fetchFn).testnetGasCoins([], OWNER, TOKEN)).toBe('valid');
    expect(f.calls[0]!.body.query).toBe(SUI_GAS_QUERY);
    expect(f.calls[0]!.body.query).not.toBe(SUI_CHAIN_QUERY);
  });

  it('a token coin missing, of another owner, at another version or digest on any provider: coins_not_valid', async () => {
    const without = all.filter((o) => o.address !== TOKEN[1]!.objectId);
    expect(await new SuiView([A, B], fake({ [A]: testnet(all), [B]: testnet(without) }).fetchFn).testnetGasCoins(COINS, OWNER, TOKEN)).toBe('coins_not_valid');
    for (const over of [{ owner: { __typename: 'AddressOwner', address: { address: `0x${'09'.repeat(32)}` } } }, { version: 9 }, { digest: coin(0x55).digest }, { owner: { __typename: 'Shared' } }]) {
      const changed = [...COINS.map((c) => object(c)), object(TOKEN[0]!, over), object(TOKEN[1]!)];
      expect(await new SuiView([A], fake({ [A]: testnet(changed) }).fetchFn).testnetGasCoins(COINS, OWNER, TOKEN)).toBe('coins_not_valid');
    }
  });

  it('a gas coin missing wins (not_valid), whatever the token’s coins; a version past 2^53 - 1 is never valid, asked of no one', async () => {
    const noGas = all.filter((o) => o.address !== COINS[0]!.objectId);
    expect(await new SuiView([A], fake({ [A]: testnet(noGas) }).fetchFn).testnetGasCoins(COINS, OWNER, TOKEN)).toBe('not_valid');
    expect(await new SuiView([A, B], fake({ [A]: testnet(all), [B]: testnet(noGas.filter((o) => o.address !== TOKEN[0]!.objectId)) }).fetchFn).testnetGasCoins(COINS, OWNER, TOKEN)).toBe('not_valid');
    const f = fake({ [A]: testnet(all) });
    expect(await new SuiView([A], f.fetchFn).testnetGasCoins(COINS, OWNER, [coin(0x21, 2n ** 53n)])).toBe('coins_not_valid');
    expect(f.calls).toHaveLength(0);
  });

  it('more objects answered than asked is out of shape (fails closed)', async () => {
    const extra = [...all, object(coin(0x66))];
    await expect(new SuiView([A], fake({ [A]: testnet(extra) }).fetchFn).testnetGasCoins(COINS, OWNER, TOKEN)).rejects.toBeInstanceOf(SuiRpcUnavailable);
  });

  it('the size cap holds 32 gas coins and 32 token coins with room to spare, and still refuses past it', async () => {
    const gas = Array.from({ length: 32 }, (_, i) => coin(0x80 + i, 2n ** 52n));
    const tok = Array.from({ length: 32 }, (_, i) => coin(0xa0 + i, 2n ** 52n));
    const body = JSON.stringify({ data: { checkpoint: { digest: SUI_TESTNET_CHAIN_IDENTIFIER }, multiGetObjects: [...gas, ...tok].map((c) => object(c)) } });
    expect(body.length).toBeLessThan(SUI_GRAPHQL_MAX_BYTES * 0.75);
    expect(await new SuiView([A], fake({ [A]: () => new Response(body, { status: 200 }) }).fetchFn).testnetGasCoins(gas, OWNER, tok)).toBe('valid');
    const big = `${body.slice(0, -1)}${' '.repeat(SUI_GRAPHQL_MAX_BYTES)}}`;
    await expect(new SuiView([A], fake({ [A]: () => new Response(big, { status: 200 }) }).fetchFn).testnetGasCoins(gas, OWNER, tok)).rejects.toBeInstanceOf(SuiRpcUnavailable);
  });
});
