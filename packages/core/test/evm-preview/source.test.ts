// previewSource over two scripted nodes (fake-node.ts): the rounds, the common base block, the call budget, the
// agreement rule, the privacy of the requests, and that `run` never rejects whatever a provider does.
import { describe, expect, it } from 'vitest';
import type { DecodedEvmTx } from '../../src/decode/evm.ts';
import { MAX_CALLS_PER_ENDPOINT, MAX_TOKENS } from '../../src/evm-preview/limits.ts';
import { Endpoint, Stop, previewSource } from '../../src/evm-preview/source.ts';
import type { PreviewRun, PreviewTransport } from '../../src/evm-preview/types.ts';
import { CHAIN, type FakeEndpoint, LISTED_EURC, LISTED_USDC, UNLISTED, USER, fakeEndpoint, header, legacyTxOf, seededRandom, transferLog, txOf, world, type World } from './fake-node.ts';

const signal = () => new AbortController().signal;

function pair(a: Partial<World> = {}, b: Partial<World> = a, tamperB?: FakeEndpoint['tamper']): [FakeEndpoint, FakeEndpoint] {
  return [fakeEndpoint('https://a.example', world(a)), fakeEndpoint('https://b.example', world(b), tamperB)];
}

async function run(eps: [PreviewTransport, PreviewTransport], tx: DecodedEvmTx = txOf(), from = USER): Promise<PreviewRun> {
  return previewSource({ chainId: CHAIN, endpoints: eps, randomBytes: seededRandom() }).run({ chainId: CHAIN, from, tx }, signal());
}

const swap = { change: { [LISTED_USDC]: -25_000_000n, [UNLISTED]: 1234n }, user: { kind: 'ok' as const, gasUsed: 120_000n, logs: [transferLog(LISTED_USDC, USER, '0x9999999999999999999999999999999999999999', 25_000_000n), transferLog(UNLISTED, '0x9999999999999999999999999999999999999999', USER, 1234n)] } };

describe('previewSource', () => {
  it('a plain run: the coin and the listed tokens read in one round (2 calls per provider), the fee charged at the price paid', async () => {
    const eps = pair({ change: { native: -5n } });
    const r = await run(eps);
    expect(r.kind).toBe('ok');
    if (r.kind !== 'ok') return;
    expect(r.baseBlock).toBe(1000n);
    expect(r.gasUsed).toBe(50_000n);
    // base fee 1,000,000 (the header's, under the cap of 3,000,000) + tip 100,000.
    expect(r.feePaidWei).toBe(50_000n * 1_100_000n);
    expect(r.deltas.map((d) => (d.asset.kind === 'native' ? 'native' : d.asset.token.toLowerCase()))).toEqual(['native', LISTED_USDC, LISTED_EURC]);
    const native = r.deltas[0];
    expect(native && native.after - native.before).toBe(-5n - r.feePaidWei);
    expect(eps.map((e) => e.bodies.length)).toEqual([2, 2]);
  });

  it('a swap: the logs nominate an unlisted token, read in a second round (3 calls per provider)', async () => {
    const eps = pair(swap);
    const r = await run(eps);
    expect(r.kind).toBe('ok');
    if (r.kind !== 'ok') return;
    const by = Object.fromEntries(r.deltas.map((d) => [d.asset.kind === 'native' ? 'native' : d.asset.token.toLowerCase(), d.after - d.before]));
    expect(by[LISTED_USDC]).toBe(-25_000_000n);
    expect(by[UNLISTED]).toBe(1234n);
    expect(eps.map((e) => e.bodies.length)).toEqual([3, 3]);
  });

  it('a token nominated by one provider only is read from both, then compared', async () => {
    const eps = pair(swap, { ...swap, user: { ...swap.user, logs: [] } });
    const r = await run(eps);
    expect(r.kind).toBe('ok');
    expect(eps.map((e) => e.bodies.length)).toEqual([3, 3]);
  });

  it('latest blocks one apart: the lower is the base; the one ahead reads it; at most 4 calls each', async () => {
    const eps = pair(swap, { ...swap, latest: 1001n, headers: new Map([...world().headers, [1001n, header(1001n)]]) });
    const r = await run(eps);
    expect(r.kind).toBe('ok');
    expect(r.kind === 'ok' && r.baseBlock).toBe(1000n);
    expect(eps.map((e) => e.bodies.length)).toEqual([3, 4]);
    expect(eps[1].bodies[1]).toContain('"eth_getBlockByNumber","params":["0x3e8",false]');
    for (const e of eps) expect(e.bodies.length).toBeLessThanOrEqual(MAX_CALLS_PER_ENDPOINT);
  });

  it('latest blocks more than 8 apart: stale', async () => {
    const headers = new Map(Array.from({ length: 20 }, (_, i) => [1009n - BigInt(i), header(1009n - BigInt(i))]));
    expect(await run(pair({}, { latest: 1009n, headers }))).toEqual({ kind: 'unavailable', why: 'stale' });
  });

  it('a different block N (a reorganisation, a lagging provider, another chain view): stale, not disagree', async () => {
    const other = new Map([...world().headers].map(([n, h]) => [n, { ...h, hash: header(n, 'c').hash }]));
    expect(await run(pair({}, { headers: other }))).toEqual({ kind: 'unavailable', why: 'stale' });
  });

  it('one provider moves one wei more: disagree', async () => {
    expect(await run(pair({ change: { native: -5n } }, { change: { native: -6n } }))).toEqual({ kind: 'disagree' });
  });

  it('one fails, one succeeds: disagree; both fail: would fail, with the reason both give', async () => {
    const revert = { kind: 'revert' as const, gasUsed: 30_000n, returnData: '0x08c379a000000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000004646f6e6500000000000000000000000000000000000000000000000000000000', message: 'execution reverted' };
    expect(await run(pair({ user: revert }, {}))).toEqual({ kind: 'disagree' });
    expect(await run(pair({ user: revert }))).toEqual({ kind: 'reverted', baseBlock: 1000n, why: 'revert', reason: 'done' });
    expect(await run(pair({ user: revert, dialect: 'anvil' }))).toEqual({ kind: 'reverted', baseBlock: 1000n, why: 'revert', reason: 'done' });
  });

  it('out of gas (geth\'s -32015 message, or all the gas used with no data on anvil): would fail', async () => {
    const oog = { kind: 'revert' as const, gasUsed: 200_000n, returnData: '0x', message: 'out of gas' };
    expect(await run(pair({ user: oog }))).toMatchObject({ kind: 'reverted', why: 'out_of_gas' });
    expect(await run(pair({ user: { ...oog, message: 'execution failed' }, dialect: 'anvil' }))).toMatchObject({ kind: 'reverted', why: 'out_of_gas' });
  });

  it('insufficient funds (the spec\'s -38014, geth\'s -32000, anvil\'s -32003): would fail, short of funds, only when the message names the user', async () => {
    for (const code of [-38014, -32000, -32003]) {
      const named = `insufficient funds for gas * price + value: address ${USER} have 0 want 1`;
      expect(await run(pair({ user: { kind: 'error', code, message: named } }))).toEqual({ kind: 'reverted', baseBlock: 1000n, why: 'insufficient_funds' });
      expect(await run(pair({ user: { kind: 'error', code, message: 'Insufficient funds for gas * price + value' } }))).toEqual({ kind: 'unavailable', why: 'refused' });
    }
  });

  it('a provider without the method, or refusing it: unavailable, even when the other answers', async () => {
    expect(await run(pair({ user: { kind: 'error', code: -32601, message: 'the method eth_simulateV1 does not exist' } }, {}))).toEqual({ kind: 'unavailable', why: 'unsupported' });
    expect(await run(pair({}, { user: { kind: 'error', code: -32005, message: 'rate limited' } }))).toEqual({ kind: 'unavailable', why: 'refused' });
    expect(await run(pair({}, { user: { kind: 'error', code: -38015, message: 'block gas limit' } }))).toEqual({ kind: 'unavailable', why: 'refused' });
  });

  it('a provider that can\'t be reached: network; an aborted signal: timeout', async () => {
    const [a] = pair();
    const down: PreviewTransport = { name: 'https://down.example', send: () => Promise.reject(new Error('ECONNREFUSED')) };
    expect(await run([a, down])).toEqual({ kind: 'unavailable', why: 'network' });
    const ac = new AbortController();
    const slow: PreviewTransport = { name: 'https://slow.example', send: () => new Promise((_, reject) => ac.signal.addEventListener('abort', () => reject(new Error('aborted')))) };
    const p = previewSource({ chainId: CHAIN, endpoints: [a, slow] }).run({ chainId: CHAIN, from: USER, tx: txOf() }, ac.signal);
    ac.abort();
    expect(await p).toEqual({ kind: 'unavailable', why: 'timeout' });
    const aborted = new AbortController();
    aborted.abort();
    expect(await previewSource({ chainId: CHAIN, endpoints: pair() }).run({ chainId: CHAIN, from: USER, tx: txOf() }, aborted.signal)).toEqual({ kind: 'unavailable', why: 'timeout' });
  });

  it('more tokens than it reads: too many, no rows (and no second round)', async () => {
    const logs = Array.from({ length: MAX_TOKENS - 1 }, (_, i) => transferLog(`0x${(i + 1).toString(16).padStart(40, '7')}`, USER, UNLISTED, 1n));
    const eps = pair({ user: { kind: 'ok', gasUsed: 1n, logs } });
    expect(await run(eps)).toEqual({ kind: 'too_many', baseBlock: 1000n });
    expect(eps.map((e) => e.bodies.length)).toEqual([2, 2]);
  });

  it('a token whose balance can\'t be read: unavailable, never a partial list', async () => {
    expect(await run(pair({ ...swap, unreadable: new Set([UNLISTED]) }))).toEqual({ kind: 'unavailable', why: 'unsupported', cause: 'transaction' });
  });

  it('round 2 that differs from round 1 (a new token, or now failing): malformed', async () => {
    let n = 0;
    const eps = pair(swap, swap, (a, body) => {
      if (!body.includes('eth_simulateV1') || ++n < 2) return a;
      const calls = ((a.result as Record<string, unknown>[])[0] as { calls: Record<string, unknown>[] }).calls;
      (calls[1] as { logs: unknown[] }).logs.push({ ...transferLog('0x5555555555555555555555555555555555555555', USER, UNLISTED, 1n) });
      return a;
    });
    expect(await run(eps)).toEqual({ kind: 'unavailable', why: 'malformed' });
  });

  it('refuses requests it doesn\'t cover, without a call: another chain, a mainnet, contract creation', async () => {
    const eps = pair();
    const source = previewSource({ chainId: CHAIN, endpoints: eps });
    expect(await source.run({ chainId: 8453, from: USER, tx: txOf({ chainId: 8453n }) }, signal())).toEqual({ kind: 'unavailable', why: 'chain' });
    expect(await source.run({ chainId: CHAIN, from: USER, tx: txOf({ chainId: 1n }) }, signal())).toEqual({ kind: 'unavailable', why: 'chain' });
    expect(await source.run({ chainId: CHAIN, from: USER, tx: txOf({ to: null }) }, signal())).toEqual({ kind: 'unavailable', why: 'unsupported' });
    expect(await source.run({ chainId: CHAIN, from: 'nope', tx: txOf() }, signal())).toEqual({ kind: 'unavailable', why: 'unsupported' });
    expect(eps.map((e) => e.bodies.length)).toEqual([0, 0]);
    expect(() => previewSource({ chainId: 8453, endpoints: pair() })).toThrow(TypeError);
    expect(() => previewSource({ chainId: 1, endpoints: pair() })).toThrow(TypeError);
    const [a] = pair();
    expect(() => previewSource({ chainId: CHAIN, endpoints: [a, a] })).toThrow(TypeError);
  });

  it('a legacy transaction: its gas price, and the base fee capped at it', async () => {
    const eps = pair();
    const r = await run(eps, legacyTxOf({ gasPrice: 500_000n }));
    expect(r.kind === 'ok' && r.feePaidWei).toBe(50_000n * 500_000n);
    expect(eps[0].bodies[1]).toContain('"baseFeePerGas":"0x7a120"'); // 500,000: the cap, under the header's 1,000,000
  });

  it('privacy: every request carries only the allowed keys, the user\'s address and the transaction\'s own fields', async () => {
    const eps = pair(swap);
    await run(eps, txOf({ data: '0xcafe', value: 5n }));
    const allowed = new Set(['jsonrpc', 'id', 'method', 'params', 'blockStateCalls', 'blockOverrides', 'stateOverrides', 'calls', 'traceTransfers', 'validation', 'returnFullTransactions',
      'number', 'time', 'gasLimit', 'feeRecipient', 'prevRandao', 'baseFeePerGas', 'nonce', 'balance', 'code',
      'from', 'to', 'gas', 'value', 'input', 'chainId', 'maxFeePerGas', 'maxPriorityFeePerGas', 'accessList', 'gasPrice', 'address', 'storageKeys']);
    const keys = (v: unknown, out: string[] = []): string[] => {
      if (Array.isArray(v)) v.forEach((x) => keys(x, out));
      else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) {
        if (!/^0x[0-9a-f]{40}$/u.test(k)) out.push(k); // state overrides are keyed by address
        keys(x, out);
      }
      return out;
    };
    for (const body of eps.flatMap((e) => e.bodies)) for (const k of keys(JSON.parse(body))) expect(allowed, k).toContain(k);
    // The user's balance is never overridden: only their nonce.
    const sim = JSON.parse(eps[0].bodies[1] as string) as { params: [{ blockStateCalls: { stateOverrides: Record<string, unknown> }[] }] };
    expect(sim.params[0].blockStateCalls[0]?.stateOverrides[USER]).toEqual({ nonce: '0x7' });
  });

  it('the same randomness and reader addresses go to both providers', async () => {
    const eps = pair();
    await run(eps);
    const blocks = eps.map((e) => JSON.parse(e.bodies[1] as string).params[0].blockStateCalls[0]);
    expect(blocks[0]).toEqual(blocks[1]);
  });

  it('never rejects: a seeded fuzz of broken answers (cut, changed, wrong types) gives unavailable or disagree, never rows', async () => {
    let seed = 7;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    const mutate = (text: string): string => {
      switch (rnd(7)) {
        case 0:
          return text.slice(0, rnd(text.length));
        case 1: {
          const i = rnd(text.length);
          return text.slice(0, i) + String.fromCharCode(32 + rnd(90)) + text.slice(i + 1);
        }
        case 2:
          return text.replace(/"0x[0-9a-f]+"/u, '"0x00"');
        case 3:
          return text.replace(/"status":"0x1"/u, '"status":"0x2"');
        case 4:
          return text.replace(/"id":\d+/u, '"id":"1"');
        case 5:
          return `${text}${text}`;
        default:
          return text.replace(/"0x([0-9a-f])/u, '"0x0$1');
      }
    };
    const moved = (r: PreviewRun) =>
      r.kind === 'ok' ? Object.fromEntries(r.deltas.filter((d) => d.after !== d.before).map((d) => [d.asset.kind === 'native' ? 'native' : d.asset.token.toLowerCase(), d.after - d.before])) : null;
    const honest = moved(await run(pair(swap, swap)));
    const kinds = new Set<string>();
    for (let i = 0; i < 400; i++) {
      let calls = 0;
      const target = rnd(3);
      const [a, b] = pair(swap, swap);
      b.tamper = (ans) => (calls++ === target ? mutate(JSON.stringify(ans)) : ans);
      const r = await run([a, b]);
      kinds.add(r.kind);
      // A change to a field the engine doesn't read can leave the run as it was; it can never change what it shows.
      if (r.kind === 'ok') expect(moved(r)).toEqual(honest);
      else expect(['unavailable', 'disagree']).toContain(r.kind);
    }
    expect(kinds).toContain('unavailable');
  });
});

describe('the call budget', () => {
  it('a provider gets at most MAX_CALLS_PER_ENDPOINT calls in one run; the next is refused without being sent', async () => {
    const fake = fakeEndpoint('https://a.example', world());
    const ep = new Endpoint(fake);
    for (let i = 0; i < MAX_CALLS_PER_ENDPOINT; i++) await ep.header('latest', signal());
    expect(fake.bodies).toHaveLength(MAX_CALLS_PER_ENDPOINT);
    const over = ep.header('latest', signal());
    await expect(over).rejects.toBeInstanceOf(Stop);
    await expect(over).rejects.toMatchObject({ why: 'refused' });
    expect(fake.bodies).toHaveLength(MAX_CALLS_PER_ENDPOINT);
  });
});
