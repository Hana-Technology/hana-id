// vault/sui-grpc.ts: the Sui network check on two gRPC-web providers (M2e, D1166's Sui note), alone. Both must answer,
// prove the network by its chain identifier every time, read within the checkpoint gap and vouch for every coin;
// one re-ask on a split; anything else fails closed. Hostile cases are marked H.
import { SUI_MAINNET_CHAIN_IDENTIFIER, SUI_TESTNET_CHAIN_IDENTIFIER, type SuiObjectRef } from '@hana-id/core';
import { SUI_MAX_CHECKPOINT_GAP, batchGetObjectsRequest } from '@hana-id/core/sui-preview';
import { base58 } from '@scure/base';
import { describe, expect, it, vi } from 'vitest';
import { coin } from '../../../core/test/sui-coin-object.ts';
import { SUI_GRPC_CHECK_BUDGET_MS, SUI_GRPC_MAX_BYTES, SUI_GRPC_TIMEOUT_MS, SUI_MAINNET_REASK_MS, type SuiGrpcRead, SuiGrpcView } from '../../src/vault/sui-grpc.ts';
import { SuiRpcUnavailable } from '../../src/vault/sui.ts';
import { type GrpcProvider, MYSTEN, OWNER, SUISCAN, errorResult, grpcFake, grpcOk, grpcStatus, held, objectResult, serviceInfo } from './sui-grpc-fake.ts';

const A = MYSTEN;
const B = SUISCAN;
const ref = (seed: number, version = 7n): SuiObjectRef => ({ objectId: `0x${seed.toString(16).padStart(2, '0').repeat(32)}`, version, digest: base58.encode(new Uint8Array(32).fill(seed)) });
const GAS = ref(0x11);
const TOKEN = ref(0x21, 9n);
const BOTH = held(GAS, TOKEN);
const OTHER = `0x${'ef'.repeat(32)}`;

function view(per: Record<string, GrpcProvider>, o: { timeoutMs?: number; network?: 'testnet' | 'mainnet'; onRead?: (r: SuiGrpcRead) => void } = {}) {
  const f = grpcFake(per);
  const waits: number[] = [];
  const v = new SuiGrpcView([A, B], f.fetchFn, o.timeoutMs, {
    network: o.network ?? 'mainnet',
    sleep: async (ms) => {
      waits.push(ms);
    },
    ...(o.onRead ? { onRead: o.onRead } : {}),
  });
  return { v, calls: f.calls, waits };
}
const asked = (calls: { origin: string; method: string }[], origin: string, method: string) => calls.filter((c) => c.origin === origin && c.method.endsWith(`/${method}`)).length;
const unavailable = (p: Promise<unknown>, why?: RegExp) => (why ? expect(p).rejects.toThrow(why) : expect(p).rejects.toBeInstanceOf(SuiRpcUnavailable));

describe('SuiGrpcView: the constants', () => {
  it('a 1,000 ms re-ask, core’s 60-checkpoint gap, 8 s a call, 20 s a check, answers capped at 64 KiB', () => {
    expect(SUI_MAINNET_REASK_MS).toBe(1_000);
    expect(SUI_MAX_CHECKPOINT_GAP).toBe(60n);
    expect(SUI_GRPC_TIMEOUT_MS).toBe(8_000);
    expect(SUI_GRPC_CHECK_BUDGET_MS).toBe(20_000);
    expect(SUI_GRPC_MAX_BYTES).toBe(64 * 1024);
  });
});

describe('SuiGrpcView.coinsOn: honest providers', () => {
  it('valid when both are mainnet and hold every coin as the transaction names it; the chain identifier first, then one batch; no re-ask', async () => {
    const { v, calls, waits } = view({ [A]: { coins: BOTH }, [B]: { coins: BOTH, checkpoint: 1_000_002n } });
    expect(await v.coinsOn([GAS], OWNER, [TOKEN])).toBe('valid');
    for (const origin of [A, B]) {
      const mine = calls.filter((c) => c.origin === origin);
      expect(mine.map((c) => c.method)).toEqual(['sui.rpc.v2.LedgerService/GetServiceInfo', 'sui.rpc.v2.LedgerService/BatchGetObjects']);
      expect(mine[0]?.request).toEqual(new Uint8Array(0));
      expect(mine[1]?.request).toEqual(batchGetObjectsRequest([GAS, TOKEN].map((c) => ({ objectId: c.objectId, version: c.version }))));
    }
    expect(waits).toEqual([]);
  });

  it('asks with the vault’s fetch rules: no credentials, no referrer, no cache, no redirect, CORS, two headers only', async () => {
    const { v, calls } = view({ [A]: { coins: BOTH }, [B]: { coins: BOTH } });
    await v.coinsOn([GAS], OWNER);
    for (const c of calls) {
      expect(c.init).toMatchObject({ method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', redirect: 'error', mode: 'cors' });
      expect(c.init?.headers).toEqual({ 'content-type': 'application/grpc-web+proto', 'x-grpc-web': '1' });
      expect(c.init?.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it('heights exactly SUI_MAX_CHECKPOINT_GAP apart still count, either way round', async () => {
    expect(await view({ [A]: { coins: BOTH, checkpoint: 1_060n }, [B]: { coins: BOTH, checkpoint: 1_000n } }).v.coinsOn([GAS], OWNER)).toBe('valid');
    expect(await view({ [A]: { coins: BOTH, checkpoint: 1_000n }, [B]: { coins: BOTH, checkpoint: 1_060n } }).v.coinsOn([GAS], OWNER)).toBe('valid');
  });

  it('a token coin neither holds: coins_not_valid at once (the same answer from both), no re-ask', async () => {
    const { v, waits } = view({ [A]: { coins: held(GAS) }, [B]: { coins: held(GAS) } });
    expect(await v.coinsOn([GAS], OWNER, [TOKEN])).toBe('coins_not_valid');
    expect(waits).toEqual([]);
  });

  it('no coins at all (the address balance): both asked only their chain identifier; valid', async () => {
    const { v, calls } = view({ [A]: {}, [B]: {} });
    expect(await v.coinsOn([], OWNER)).toBe('valid');
    expect(calls.map((c) => `${c.origin} ${c.method.split('/')[1]}`).sort()).toEqual([`${A} GetServiceInfo`, `${B} GetServiceInfo`].sort());
  });

  it('H no coins, but B is testnet or far behind: unavailable', async () => {
    await unavailable(view({ [A]: {}, [B]: { chain: SUI_TESTNET_CHAIN_IDENTIFIER } }).v.coinsOn([], OWNER), /not on mainnet/u);
    await unavailable(view({ [A]: { checkpoint: 2_000n }, [B]: { checkpoint: 1_939n } }).v.coinsOn([], OWNER), /checkpoints apart/u);
  });

  it('a coin named twice is asked once; the same id at another version can’t stand', async () => {
    const twice = view({ [A]: { coins: BOTH }, [B]: { coins: BOTH } });
    expect(await twice.v.coinsOn([GAS, GAS], OWNER)).toBe('valid');
    expect(twice.calls.filter((c) => c.method.endsWith('BatchGetObjects')).map((c) => c.request)).toEqual([batchGetObjectsRequest([{ objectId: GAS.objectId, version: GAS.version }]), batchGetObjectsRequest([{ objectId: GAS.objectId, version: GAS.version }])]);
    const moved = { ...GAS, version: 8n };
    expect(await view({ [A]: { coins: held(GAS, moved) }, [B]: { coins: held(GAS, moved) } }).v.coinsOn([GAS, moved], OWNER)).toBe('not_valid');
  });

  it('the probe’s hook sees each provider’s height and objects', async () => {
    const reads: SuiGrpcRead[] = [];
    await view({ [A]: { coins: BOTH }, [B]: { coins: held(GAS), checkpoint: 999_999n } }, { onRead: (r) => reads.push(r) }).v.coinsOn([GAS], OWNER, [TOKEN]);
    const b = reads.find((r) => r.provider === B);
    expect(b?.checkpoint).toBe(999_999n);
    expect(b?.objects.map((o) => o.there)).toEqual([true, false]);
  });

  it('a testnet view (the probe’s) proves testnet’s chain identifier and refuses mainnet’s', async () => {
    const t = { chain: SUI_TESTNET_CHAIN_IDENTIFIER, coins: BOTH };
    expect(await view({ [A]: t, [B]: t }, { network: 'testnet' }).v.coinsOn([GAS], OWNER)).toBe('valid');
    await unavailable(view({ [A]: t, [B]: { coins: BOTH } }, { network: 'testnet' }).v.coinsOn([GAS], OWNER), /not on testnet/u);
  });

  it('the providers side by side, each one’s calls in turn', async () => {
    const order: string[] = [];
    let open = 0;
    let most = 0;
    const f = grpcFake({ [A]: { coins: BOTH }, [B]: { coins: BOTH } });
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = new URL(String(input));
      order.push(`${u.origin} ${u.pathname.split('/')[2]}`);
      if (u.origin === A) {
        open++;
        most = Math.max(most, open);
        await new Promise((r) => setTimeout(r, 5));
        open--;
      }
      return f.fetchFn(input, init);
    }) as typeof fetch;
    expect(await new SuiGrpcView([A, B], fetchFn, undefined, { network: 'mainnet' }).coinsOn([GAS], OWNER)).toBe('valid');
    expect(most).toBe(1);
    expect(order.indexOf(`${B} GetServiceInfo`)).toBeLessThan(order.indexOf(`${A} BatchGetObjects`));
  });
});

describe('SuiGrpcView.coinsOn: the re-ask', () => {
  it('H providers disagree: A holds the coin, B answers NOT_FOUND, again after the re-ask: not_valid; one re-ask (1,000 ms), the chain identifier asked again, no third', async () => {
    const { v, calls, waits } = view({ [A]: { coins: BOTH }, [B]: {} });
    expect(await v.coinsOn([GAS], OWNER)).toBe('not_valid');
    expect(waits).toEqual([SUI_MAINNET_REASK_MS]);
    for (const origin of [A, B]) {
      expect(asked(calls, origin, 'GetServiceInfo')).toBe(2);
      expect(asked(calls, origin, 'BatchGetObjects')).toBe(2);
    }
    expect(calls.filter((c) => c.origin === A).map((c) => c.method.split('/')[1])).toEqual(['GetServiceInfo', 'BatchGetObjects', 'GetServiceInfo', 'BatchGetObjects']);
  });

  it('H the same with OUT_OF_RANGE (a version below the node’s earliest), and the other way round', async () => {
    expect(await view({ [A]: { coins: BOTH }, [B]: { missing: 11 } }).v.coinsOn([GAS], OWNER)).toBe('not_valid');
    expect(await view({ [A]: { missing: 11 }, [B]: { coins: BOTH } }).v.coinsOn([GAS], OWNER)).toBe('not_valid');
  });

  it('H a token coin only A holds, again after the re-ask: coins_not_valid', async () => {
    const { v, waits } = view({ [A]: { coins: BOTH }, [B]: { coins: held(GAS) } });
    expect(await v.coinsOn([GAS], OWNER, [TOKEN])).toBe('coins_not_valid');
    expect(waits).toEqual([SUI_MAINNET_REASK_MS]);
  });

  it('A holds it, B doesn’t, then B does on the re-ask: valid (a coin one node saw a moment before the other)', async () => {
    const { v, waits } = view({ [A]: { coins: BOTH }, [B]: { coins: (n) => (n === 0 ? new Map() : BOTH) } });
    expect(await v.coinsOn([GAS], OWNER)).toBe('valid');
    expect(waits).toEqual([SUI_MAINNET_REASK_MS]);
  });

  it('H both refuse: not_valid at once, never re-asked (it can’t turn two refusals into a pass)', async () => {
    const { v, calls, waits } = view({ [A]: { coins: (n) => (n === 0 ? new Map() : BOTH) }, [B]: { coins: (n) => (n === 0 ? new Map() : BOTH) } });
    expect(await v.coinsOn([GAS], OWNER)).toBe('not_valid');
    expect(waits).toEqual([]);
    expect(asked(calls, A, 'BatchGetObjects') + asked(calls, B, 'BatchGetObjects')).toBe(2);
  });

  it('H two different refusals (a gas coin on A, a token coin on B): the stricter (not_valid) at once, no re-ask', async () => {
    const { v, waits } = view({ [A]: { coins: held(TOKEN) }, [B]: { coins: held(GAS) } });
    expect(await v.coinsOn([GAS], OWNER, [TOKEN])).toBe('not_valid');
    expect(waits).toEqual([]);
  });

  it('H a re-ask never softens the first round’s refusal: the strictest of both rounds', async () => {
    // First: valid / not_valid. Re-ask: valid / coins_not_valid. Still not_valid (the first round's).
    expect(await view({ [A]: { coins: BOTH }, [B]: { coins: (n) => (n === 0 ? new Map() : held(GAS)) } }).v.coinsOn([GAS], OWNER, [TOKEN])).toBe('not_valid');
    // First: valid / coins_not_valid. Re-ask: not_valid / valid. not_valid (the re-ask's, stricter).
    expect(await view({ [A]: { coins: (n) => (n === 0 ? BOTH : new Map()) }, [B]: { coins: (n) => (n === 0 ? held(GAS) : BOTH) } }).v.coinsOn([GAS], OWNER, [TOKEN])).toBe('not_valid');
    // First: valid / coins_not_valid. Re-ask: the flip, coins_not_valid / valid: coins_not_valid.
    expect(await view({ [A]: { coins: (n) => (n === 0 ? BOTH : held(GAS)) }, [B]: { coins: (n) => (n === 0 ? held(GAS) : BOTH) } }).v.coinsOn([GAS], OWNER, [TOKEN])).toBe('coins_not_valid');
  });

  it('the re-ask really waits: a real timer of SUI_MAINNET_REASK_MS by default', async () => {
    vi.useFakeTimers();
    try {
      const f = grpcFake({ [A]: { coins: BOTH }, [B]: { coins: (n) => (n === 0 ? new Map() : BOTH) } });
      const p = new SuiGrpcView([A, B], f.fetchFn, undefined, { network: 'mainnet' }).coinsOn([GAS], OWNER);
      await vi.advanceTimersByTimeAsync(SUI_MAINNET_REASK_MS - 1);
      expect(f.calls.filter((c) => c.method.endsWith('BatchGetObjects'))).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(await p).toBe('valid');
      expect(f.calls.filter((c) => c.method.endsWith('BatchGetObjects'))).toHaveLength(4);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('SuiGrpcView.coinsOn: a coin that is not the sender’s as named', () => {
  const bAnswers = (h: { digest?: string; kind?: number; owner?: string | null }) => ({ [A]: { coins: BOTH }, [B]: { coins: new Map([[`${GAS.objectId}@${GAS.version}`, { digest: h.digest ?? GAS.digest, ...(h.kind !== undefined ? { kind: h.kind } : {}), ...(h.owner !== undefined ? { owner: h.owner } : {}) }]]) } });
  it.each<[string, { digest?: string; kind?: number; owner?: string | null }]>([
    ['another digest', { digest: base58.encode(new Uint8Array(32).fill(0x99)) }],
    ['another address as owner', { owner: OTHER }],
    ['an object owner', { kind: 2, owner: OTHER }],
    ['shared', { kind: 3, owner: null }],
    ['immutable', { kind: 4, owner: null }],
    ['a consensus-address owner (even the sender)', { kind: 5, owner: OWNER }],
    ['an unknown owner kind', { kind: 0, owner: null }],
  ])('H B gives %s: not there (not_valid after the re-ask)', async (_, h) => {
    const { v, waits } = view(bAnswers(h));
    expect(await v.coinsOn([GAS], OWNER)).toBe('not_valid');
    expect(waits).toEqual([SUI_MAINNET_REASK_MS]);
  });

  it('H the transaction names a version neither holds: not_valid; a coin of another sender: not_valid', async () => {
    expect(await view({ [A]: { coins: BOTH }, [B]: { coins: BOTH } }).v.coinsOn([{ ...GAS, version: 6n }], OWNER)).toBe('not_valid');
    expect(await view({ [A]: { coins: BOTH }, [B]: { coins: BOTH } }).v.coinsOn([GAS], OTHER)).toBe('not_valid');
  });
});

describe('SuiGrpcView.coinsOn: one silent or out of shape', () => {
  const cut = () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(Uint8Array.of(0, 0, 0, 0, 40, 1, 2));
          c.error(new TypeError('network error'));
        },
      }),
      { status: 200, headers: { 'content-type': 'application/grpc-web+proto' } },
    );
  const batchOf = (...results: Uint8Array[]) => grpcOk(Uint8Array.from(results.flatMap((r) => [...r])));
  const silent: [string, GrpcProvider['answer']][] = [
    ['a network failure (or a redirect: the view asks redirect: error)', () => 'throw'],
    ['HTTP 429', () => new Response('', { status: 429 })],
    ['HTTP 500', () => new Response('', { status: 500 })],
    ['a 3xx answer', () => new Response('', { status: 302, headers: { location: 'https://elsewhere.example' } })],
    ['gRPC status 8 (resource exhausted)', () => grpcStatus(8)],
    ['gRPC status 13', () => grpcStatus(13)],
    ['gRPC status 14', () => grpcStatus(14)],
    ['the batch alone failing with status 14', (m) => (m === 'BatchGetObjects' ? grpcStatus(14) : undefined)],
    ['no trailers (a data frame alone)', (m) => (m === 'BatchGetObjects' ? new Response(Uint8Array.of(0, 0, 0, 0, 0), { status: 200, headers: { 'content-type': 'application/grpc-web+proto' } }) : undefined)],
    ['another content type', () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })],
    ['an answer cut off mid-body', (m) => (m === 'BatchGetObjects' ? cut() : undefined)],
    ['an answer over the byte cap (streamed)', (m) => (m === 'BatchGetObjects' ? grpcOk(new Uint8Array(SUI_GRPC_MAX_BYTES + 1)) : undefined)],
    ['an answer over the byte cap (declared)', (m) => (m === 'BatchGetObjects' ? grpcOk(new Uint8Array(10), { 'content-length': String(SUI_GRPC_MAX_BYTES + 1) }) : undefined)],
    ['a per-object status 3 (neither 5 nor 11)', (m) => (m === 'BatchGetObjects' ? batchOf(errorResult(3)) : undefined)],
    ['a per-object status 14', (m) => (m === 'BatchGetObjects' ? batchOf(errorResult(14)) : undefined)],
    ['a per-object status 8', (m) => (m === 'BatchGetObjects' ? batchOf(errorResult(8)) : undefined)],
    ['no result', (m) => (m === 'BatchGetObjects' ? batchOf() : undefined)],
    ['two results for one coin', (m) => (m === 'BatchGetObjects' ? batchOf(objectResult(GAS.objectId, GAS.version, GAS.digest), errorResult(5)) : undefined)],
    ['a result for another id', (m) => (m === 'BatchGetObjects' ? batchOf(objectResult(TOKEN.objectId, GAS.version, GAS.digest)) : undefined)],
    ['the coin at another version than asked', (m) => (m === 'BatchGetObjects' ? batchOf(objectResult(GAS.objectId, GAS.version + 1n, GAS.digest)) : undefined)],
    ['a digest that is not one', (m) => (m === 'BatchGetObjects' ? batchOf(objectResult(GAS.objectId, GAS.version, 'not-base58!')) : undefined)],
    ['GetServiceInfo without a height', (m) => (m === 'GetServiceInfo' ? grpcOk(serviceInfo(SUI_MAINNET_CHAIN_IDENTIFIER, null)) : undefined)],
    ['GetServiceInfo out of shape', (m) => (m === 'GetServiceInfo' ? grpcOk(Uint8Array.of(0xff, 0xff)) : undefined)],
  ];
  it.each(silent)('H %s from B, A vouching: unavailable, A’s answer never stands alone (either order)', async (_, answer) => {
    await unavailable(view({ [A]: { coins: BOTH }, [B]: { coins: BOTH, answer } }).v.coinsOn([GAS], OWNER));
    await unavailable(view({ [A]: { coins: BOTH, answer }, [B]: { coins: BOTH } }).v.coinsOn([GAS], OWNER));
  });

  it('H the results for two coins in another order: unavailable', async () => {
    const swapped: GrpcProvider['answer'] = (m) => (m === 'BatchGetObjects' ? grpcOk(Uint8Array.from([...objectResult(TOKEN.objectId, TOKEN.version, TOKEN.digest), ...objectResult(GAS.objectId, GAS.version, GAS.digest)])) : undefined);
    await unavailable(view({ [A]: { coins: BOTH }, [B]: { coins: BOTH, answer: swapped } }).v.coinsOn([GAS], OWNER, [TOKEN]));
  });

  it('H A’s coin twice (more results than asked): unavailable', async () => {
    const twice: GrpcProvider['answer'] = (m) => (m === 'BatchGetObjects' ? grpcOk(Uint8Array.from([...objectResult(GAS.objectId, GAS.version, GAS.digest), ...objectResult(GAS.objectId, GAS.version, GAS.digest)])) : undefined);
    await unavailable(view({ [A]: { coins: BOTH }, [B]: { coins: BOTH, answer: twice } }).v.coinsOn([GAS], OWNER));
  });

  it('H one provider failing stops the other’s calls: the in-flight one aborted, the next never sent', async () => {
    const f = grpcFake({ [A]: { coins: BOTH }, [B]: { coins: BOTH, answer: (m) => (m === 'GetServiceInfo' ? 'throw' : undefined) } });
    const signals: AbortSignal[] = [];
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (new URL(String(input)).origin === A) {
        signals.push(init?.signal as AbortSignal);
        await new Promise((r) => setTimeout(r, 20));
      }
      return f.fetchFn(input, init);
    }) as typeof fetch;
    await unavailable(new SuiGrpcView([A, B], fetchFn, undefined, { network: 'mainnet' }).coinsOn([GAS], OWNER));
    await new Promise((r) => setTimeout(r, 40));
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(true);
    expect(f.calls.filter((c) => c.origin === A && c.method.endsWith('BatchGetObjects'))).toEqual([]);
  });

  it('H a coin the batch can’t ask about (an id not canonical): unavailable, no batch sent', async () => {
    const { v, calls } = view({ [A]: { coins: BOTH }, [B]: { coins: BOTH } });
    await unavailable(v.coinsOn([{ ...GAS, objectId: `0x${'AB'.repeat(32)}` }], OWNER), /can't ask about/u);
    expect(calls.filter((c) => c.method.endsWith('BatchGetObjects'))).toEqual([]);
  });

  it('H one silent only on the re-ask: unavailable, not the first round’s answer', async () => {
    const { v, waits } = view({ [A]: { coins: BOTH }, [B]: { answer: (m, n) => (m === 'BatchGetObjects' && n === 1 ? grpcStatus(14) : undefined) } });
    await unavailable(v.coinsOn([GAS], OWNER));
    expect(waits).toEqual([SUI_MAINNET_REASK_MS]);
  });

  it.each(['GetServiceInfo', 'BatchGetObjects'] as const)('H B’s %s hangs, ignoring the abort: unavailable at the call’s limit', async (method) => {
    const hang: GrpcProvider['answer'] = (m) => (m === method ? new Promise<Response>(() => undefined) : undefined);
    await unavailable(view({ [A]: { coins: BOTH }, [B]: { coins: BOTH, answer: hang } }, { timeoutMs: 20 }).v.coinsOn([GAS], OWNER), /timed out/u);
  });

  it('H B’s body never ends, its fetch ignoring the abort: the limit covers the body’s read too', async () => {
    const endless: GrpcProvider['answer'] = (m) =>
      m === 'BatchGetObjects'
        ? new Response(
            new ReadableStream<Uint8Array>({
              start(c) {
                c.enqueue(Uint8Array.of(0, 0, 0, 0, 9));
              },
            }),
            { status: 200, headers: { 'content-type': 'application/grpc-web+proto' } },
          )
        : undefined;
    const started = Date.now();
    await unavailable(view({ [A]: { coins: BOTH }, [B]: { coins: BOTH, answer: endless } }, { timeoutMs: 30 }).v.coinsOn([GAS], OWNER), /timed out/u);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('H the whole check’s budget: slow honest answers, then a re-ask that would run past it, end at SUI_GRPC_CHECK_BUDGET_MS', async () => {
    vi.useFakeTimers();
    try {
      // Every answer takes 7.9 s (inside the call limit); B refuses on the first round, so the re-ask runs into the budget.
      const slow = (p: GrpcProvider): GrpcProvider => ({ ...p, answer: () => undefined });
      const f = grpcFake({ [A]: slow({ coins: BOTH }), [B]: slow({}) });
      const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
        await new Promise((r) => setTimeout(r, 7_900));
        return f.fetchFn(input, init);
      }) as typeof fetch;
      const started = Date.now();
      const p = new SuiGrpcView([A, B], fetchFn, undefined, { network: 'mainnet' }).coinsOn([GAS], OWNER);
      const outcome = p.then(
        () => 'answered',
        (e: unknown) => (e instanceof SuiRpcUnavailable ? `unavailable ${Date.now() - started}` : 'other'),
      );
      await vi.advanceTimersByTimeAsync(SUI_GRPC_CHECK_BUDGET_MS + 10_000);
      const o = await outcome;
      expect(o.startsWith('unavailable')).toBe(true);
      expect(Number(o.split(' ')[1])).toBeLessThanOrEqual(SUI_GRPC_CHECK_BUDGET_MS);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('SuiGrpcView.coinsOn: the wrong network, a moving provider, a lagging one', () => {
  it.each<[string, string]>([
    ['testnet’s chain identifier', SUI_TESTNET_CHAIN_IDENTIFIER],
    ['an empty chain identifier', ''],
    ['mainnet’s in lower case', SUI_MAINNET_CHAIN_IDENTIFIER.toLowerCase()],
    ['another string', 'mainnet'],
  ])('H B gives %s, A right: unavailable, and no batch is sent to B', async (_, chain) => {
    const { v, calls } = view({ [A]: { coins: BOTH }, [B]: { coins: BOTH, chain } });
    await unavailable(v.coinsOn([GAS], OWNER), /not on mainnet/u);
    expect(asked(calls, B, 'BatchGetObjects')).toBe(0);
  });

  it('H both testnet: unavailable, no batch to either', async () => {
    const t = { coins: BOTH, chain: SUI_TESTNET_CHAIN_IDENTIFIER };
    const { v, calls } = view({ [A]: t, [B]: t });
    await unavailable(v.coinsOn([GAS], OWNER), /not on mainnet/u);
    expect(calls.filter((c) => c.method.endsWith('BatchGetObjects'))).toEqual([]);
  });

  it('H a provider re-pointed between two requests (mainnet, then testnet): caught on the second', async () => {
    const { v } = view({ [A]: { coins: BOTH }, [B]: { coins: BOTH, chain: (n) => (n === 0 ? SUI_MAINNET_CHAIN_IDENTIFIER : SUI_TESTNET_CHAIN_IDENTIFIER) } });
    expect(await v.coinsOn([GAS], OWNER)).toBe('valid');
    await unavailable(v.coinsOn([GAS], OWNER), /not on mainnet/u);
  });

  it('H re-pointed between the first ask and the re-ask: unavailable, and its second batch is never sent', async () => {
    const { v, calls, waits } = view({ [A]: { coins: BOTH }, [B]: { coins: (n) => (n === 0 ? new Map() : BOTH), chain: (n) => (n === 0 ? SUI_MAINNET_CHAIN_IDENTIFIER : SUI_TESTNET_CHAIN_IDENTIFIER) } });
    await unavailable(v.coinsOn([GAS], OWNER), /not on mainnet/u);
    expect(waits).toEqual([SUI_MAINNET_REASK_MS]);
    expect(asked(calls, B, 'BatchGetObjects')).toBe(1);
  });

  it('H heights 61 apart (either way), both vouching: unavailable; a split that lags is not re-asked; both refusing but far apart: unavailable', async () => {
    await unavailable(view({ [A]: { coins: BOTH, checkpoint: 1_061n }, [B]: { coins: BOTH, checkpoint: 1_000n } }).v.coinsOn([GAS], OWNER), /checkpoints apart/u);
    await unavailable(view({ [A]: { coins: BOTH, checkpoint: 1_000n }, [B]: { coins: BOTH, checkpoint: 1_061n } }).v.coinsOn([GAS], OWNER), /checkpoints apart/u);
    const split = view({ [A]: { coins: BOTH, checkpoint: 1_061n }, [B]: { checkpoint: 1_000n } });
    await unavailable(split.v.coinsOn([GAS], OWNER), /checkpoints apart/u);
    expect(split.waits).toEqual([]);
    await unavailable(view({ [A]: { checkpoint: 5_000n }, [B]: { checkpoint: 1_000n } }).v.coinsOn([GAS], OWNER), /checkpoints apart/u);
  });

  it('H a lag that opens on the re-ask: unavailable', async () => {
    const { v, waits } = view({ [A]: { coins: BOTH, checkpoint: (n) => (n === 0 ? 1_000n : 1_100n) }, [B]: { coins: (n) => (n === 0 ? new Map() : BOTH), checkpoint: 1_000n } });
    await unavailable(v.coinsOn([GAS], OWNER), /checkpoints apart/u);
    expect(waits).toEqual([SUI_MAINNET_REASK_MS]);
  });
});

describe('SuiGrpcView: the constructor re-checks the pair', () => {
  const fetchFn = grpcFake({}).fetchFn;
  it.each<[string, readonly string[], RegExp]>([
    ['one endpoint', [A], /exactly two providers/u],
    ['three endpoints', [A, B, 'https://c.example'], /exactly two providers/u],
    ['no endpoint', [], /exactly two providers/u],
    ['the same origin twice', [A, A], /two hosts/u],
    ['the same host in capitals', [A, A.toUpperCase()], /two hosts/u],
    ['the same host with its default port spelled out', [A, `${A}:443`], /two hosts/u],
    ['an IPv4 host', [A, 'https://1.2.3.4'], /is an IP address/u],
    ['an IPv4 host in its number spelling', [A, 'https://2130706433'], /is an IP address/u],
    ['an IPv4 host in hex and short spelling', [A, 'https://0x7f.1'], /is an IP address/u],
    ['an IPv6 loopback', [A, 'https://[::1]'], /is an IP address/u],
    ['an IPv6 host', [A, 'https://[2001:db8::1]'], /is an IP address/u],
    ['localhost', [A, 'https://localhost'], /is localhost/u],
    ['a name under localhost', [A, 'https://sui.localhost'], /is localhost/u],
    ['the same host on another port', [A, `${A}:8443`], /names a port/u],
    ['another host on a port', [A, 'https://c.example:8443'], /names a port/u],
    ['a trailing-dot host (the same name)', [A, `${A}.`], /ends in a dot/u],
    ['a trailing-dot host (another name)', [A, 'https://c.example.'], /ends in a dot/u],
    ['plain http', [A, 'http://c.example'], /not https/u],
    ['plain http on the loopback', ['http://127.0.0.1:9000', 'http://localhost:9001'], /not https/u],
    ['another scheme', [A, 'wss://c.example'], /not https/u],
    ['credentials in the URL', [A, 'https://user:pw@c.example'], /credentials/u],
    ['a user name alone', [A, 'https://user@c.example'], /credentials/u],
    ['a path', [A, 'https://c.example/grpc'], /not an origin/u],
    ['a query', [A, 'https://c.example/?key=x'], /not an origin/u],
    ['a bare question mark', [A, 'https://c.example?'], /not an origin/u],
    ['a fragment', [A, 'https://c.example/#x'], /not an origin/u],
    ['a URL that doesn’t parse', [A, 'not a url'], /not a URL/u],
  ])('H %s: throws, saying why', (_, endpoints, why) => {
    expect(() => new SuiGrpcView(endpoints, fetchFn, undefined, { network: 'mainnet' })).toThrow(why);
  });

  it('the IP and localhost reasons, word for word', () => {
    expect(() => new SuiGrpcView([A, 'https://8.8.8.8'], fetchFn, undefined, { network: 'mainnet' })).toThrow('Sui mainnet: a provider host is an IP address');
    expect(() => new SuiGrpcView([A, 'https://localhost'], fetchFn, undefined, { network: 'mainnet' })).toThrow('Sui mainnet: a provider host is localhost');
  });

  it('the reasons name the network', () => {
    expect(() => new SuiGrpcView([A], fetchFn, undefined, { network: 'mainnet' })).toThrow('Sui mainnet: exactly two providers');
    expect(() => new SuiGrpcView([A], fetchFn, undefined, { network: 'testnet' })).toThrow('Sui testnet: exactly two providers');
  });

  it('two https origins on two hosts, with or without a trailing slash: built', () => {
    expect(() => new SuiGrpcView([A, `${B}/`], fetchFn, undefined, { network: 'mainnet' })).not.toThrow();
  });

  it.each(['mainnet-beta', 'Mainnet', 'devnet', '', null, undefined])('H an unknown network (%s): throws', (network) => {
    expect(() => new SuiGrpcView([A, B], fetchFn, undefined, { network: network as never })).toThrow(/testnet or mainnet/u);
  });

  it('nothing is fetched by building it', () => {
    const f = grpcFake({ [A]: {}, [B]: {} });
    new SuiGrpcView([A, B], f.fetchFn, undefined, { network: 'mainnet' });
    expect(f.calls).toEqual([]);
  });
});

// M2g: the test-send check's question, the reverse of coinsOn: is any coin there? Hostile cases are marked H.
describe('SuiGrpcView.anyCoinOn (the test-send check)', () => {
  it('neither provider holds any coin: not_held, one round, both providers asked once each, no wait', async () => {
    const { v, calls, waits } = view({ [A]: {}, [B]: {} });
    expect(await v.anyCoinOn([GAS, TOKEN])).toBe('not_held');
    expect([asked(calls, A, 'GetServiceInfo'), asked(calls, A, 'BatchGetObjects'), asked(calls, B, 'GetServiceInfo'), asked(calls, B, 'BatchGetObjects')]).toEqual([1, 1, 1, 1]);
    expect(waits).toEqual([]);
  });

  it.each<[string, Record<string, GrpcProvider>]>([
    ['both hold every coin', { [A]: { coins: BOTH }, [B]: { coins: BOTH } }],
    ['one holds the gas coin', { [A]: {}, [B]: { coins: held(GAS) } }],
    ['one holds only the token coin', { [A]: { coins: held(TOKEN) }, [B]: {} }],
  ])('H %s: held, never re-asked', async (_, per) => {
    const { v, calls, waits } = view(per);
    expect(await v.anyCoinOn([GAS, TOKEN])).toBe('held');
    expect(asked(calls, A, 'BatchGetObjects') + asked(calls, B, 'BatchGetObjects')).toBe(2);
    expect(waits).toEqual([]);
  });

  it('H a coin named twice (the second at its mainnet version, or as a token coin too): unavailable, nothing asked, never not_held', async () => {
    const real = ref(0x11, 8n);
    const { v, calls } = view({ [A]: { coins: held(real) }, [B]: { coins: held(real) } });
    await unavailable(v.anyCoinOn([GAS, real]), /a coin named twice/u);
    await unavailable(v.anyCoinOn([GAS, GAS]), /a coin named twice/u);
    expect(calls).toEqual([]);
  });

  it('H no coin to ask about, or more than one batch takes: unavailable, nothing asked', async () => {
    const { v, calls } = view({ [A]: {}, [B]: {} });
    await unavailable(v.anyCoinOn([]), /no coin to ask mainnet about/u);
    const many = Array.from({ length: 65 }, (_, i) => ref(i + 1));
    await unavailable(v.anyCoinOn(many), /more coins than one batch/u);
    expect(calls).toEqual([]);
  });

  it.each<[string, Record<string, GrpcProvider>]>([
    ['one silent', { [A]: { answer: () => 'throw' }, [B]: {} }],
    ['one not on mainnet', { [A]: { chain: SUI_TESTNET_CHAIN_IDENTIFIER }, [B]: {} }],
    ['one far behind', { [A]: { checkpoint: 1_000_000n - SUI_MAX_CHECKPOINT_GAP - 1n }, [B]: {} }],
    ['one giving another per-object status', { [A]: { missing: 13 }, [B]: {} }],
    ['one out of shape', { [A]: { answer: (m) => (m === 'BatchGetObjects' ? grpcOk(errorResult(5)) : undefined) }, [B]: {} }],
  ])('H %s: unavailable, never not_held', async (_, per) => {
    const { v } = view(per);
    await unavailable(v.anyCoinOn([GAS, TOKEN]));
  });

  it('H a coin at its id, version and digest owned by another address: held (the owner isn’t asked); another digest: not held', async () => {
    expect(await view({ [A]: { coins: new Map([[`${GAS.objectId}@7`, { digest: GAS.digest, owner: OTHER }]]) }, [B]: {} }).v.anyCoinOn([GAS])).toBe('held');
    expect(await view({ [A]: {}, [B]: { coins: new Map([[`${GAS.objectId}@7`, { digest: TOKEN.digest }]]) } }).v.anyCoinOn([GAS])).toBe('not_held');
  });

  it('an aborted signal: unavailable, the calls in flight stopped', async () => {
    const hang = () => new Promise<Response>(() => undefined);
    const { v, calls } = view({ [A]: { answer: hang }, [B]: { answer: hang } });
    const ctl = new AbortController();
    const p = v.anyCoinOn([GAS], ctl.signal);
    ctl.abort();
    await unavailable(p);
    expect(calls.every((c) => (c.init?.signal as AbortSignal | undefined)?.aborted === true)).toBe(true);
    const before = new AbortController();
    before.abort();
    await unavailable(view({ [A]: {}, [B]: {} }).v.anyCoinOn([GAS], before.signal));
  });
});

describe('SuiGrpcView.wholeCoinTotal (M5g): one provider’s total (totalOf)', () => {
  const c = coin({ objectId: `0x${'31'.repeat(32)}`, version: 12n, owner: OWNER, balance: 1_000_000n });
  const zero = coin({ objectId: `0x${'32'.repeat(32)}`, version: 12n, owner: OWNER, balance: 0n });
  const holding = (x: { ref: SuiObjectRef; bcs: Uint8Array }, digest = x.ref.digest) => new Map([[`${x.ref.objectId}@${x.ref.version}`, { digest, bcs: x.bcs }]]);
  const USDC = '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC';
  it('both providers giving the coin’s own bytes: its balance', async () => {
    const { v } = view({ [A]: { coins: holding(c) }, [B]: { coins: holding(c) } });
    expect(await v.wholeCoinTotal([c.ref], OWNER, USDC)).toBe(1_000_000n);
  });
  it('H a provider naming another digest for the coin (its bytes the same): not_valid after the one re-ask', async () => {
    const { v, calls, waits } = view({ [A]: { coins: holding(c) }, [B]: { coins: holding(c, base58.encode(new Uint8Array(32).fill(9))) } });
    expect(await v.wholeCoinTotal([c.ref], OWNER, USDC)).toBe('not_valid');
    expect(waits).toEqual([SUI_MAINNET_REASK_MS]);
    expect(asked(calls, B, 'BatchGetObjects')).toBe(2);
  });
  it('H both providers naming another digest: not_valid at once, never re-asked', async () => {
    const other = base58.encode(new Uint8Array(32).fill(9));
    const { v, waits } = view({ [A]: { coins: holding(c, other) }, [B]: { coins: holding(c, other) } });
    expect(await v.wholeCoinTotal([c.ref], OWNER, USDC)).toBe('not_valid');
    expect(waits).toEqual([]);
  });
  it('H a total of 0 (both agreeing on a coin of no balance): not_valid', async () => {
    const { v } = view({ [A]: { coins: holding(zero) }, [B]: { coins: holding(zero) } });
    expect(await v.wholeCoinTotal([zero.ref], OWNER, USDC)).toBe('not_valid');
  });
  it('H no coins, or a coin named twice: unavailable, nothing asked', async () => {
    const { v, calls } = view({ [A]: { coins: holding(c) }, [B]: { coins: holding(c) } });
    await unavailable(v.wholeCoinTotal([], OWNER, USDC));
    await unavailable(v.wholeCoinTotal([c.ref, c.ref], OWNER, USDC));
    expect(calls).toEqual([]);
  });
});
