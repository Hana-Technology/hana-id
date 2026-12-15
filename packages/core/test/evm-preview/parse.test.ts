// The strict readers of provider answers: envelopes, values, headers, simulations; and the recorded answer shapes
// (recordings.json: synthetic, shaped per the execution-apis spec and anvil 1.5.1's observed answers).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MAX_ANSWER_BYTES } from '../../src/evm-preview/limits.ts';
import { Malformed, address, data, hash32, parseEnvelope, parseHeader, parseSimulation, quantity, utf8Bytes } from '../../src/evm-preview/parse.ts';

const RECORDINGS = JSON.parse(readFileSync(new URL('./recordings.json', import.meta.url), 'utf8')) as Record<string, { answer: unknown; note: string }>;
const rec = (name: string) => JSON.stringify((RECORDINGS[name] as { answer: unknown }).answer);
const env = (body: Record<string, unknown>) => JSON.stringify({ jsonrpc: '2.0', id: 3, ...body });

describe('values', () => {
  it('quantities: 0x, no leading zeros, at most 256 bits', () => {
    expect(quantity('0x0', 'x')).toBe(0n);
    expect(quantity('0x1F', 'x')).toBe(31n);
    expect(quantity(`0x${'f'.repeat(64)}`, 'x')).toBe((1n << 256n) - 1n);
    for (const bad of ['0x', '0x01', '1', '0x1g', `0x1${'0'.repeat(64)}`, ' 0x1', null, 1, undefined]) expect(() => quantity(bad as never, 'x'), String(bad)).toThrow(Malformed);
  });
  it('data, addresses and hashes: exact lengths, lowercased', () => {
    expect(data('0xABcd', 'x')).toBe('0xabcd');
    expect(data('0x', 'x')).toBe('0x');
    expect(() => data('0xabc', 'x')).toThrow(Malformed);
    expect(address(`0x${'A'.repeat(40)}`, 'x')).toBe(`0x${'a'.repeat(40)}`);
    for (const bad of [`0x${'a'.repeat(39)}`, `0x${'a'.repeat(41)}`, `${'a'.repeat(42)}`]) expect(() => address(bad, 'x')).toThrow(Malformed);
    expect(() => hash32(`0x${'a'.repeat(62)}`, 'x')).toThrow(Malformed);
  });
  it('utf8Bytes counts bytes as UTF-8 does', () => {
    for (const s of ['', 'abc', 'é', '€', '😀', 'a😀é€']) expect(utf8Bytes(s)).toBe(new TextEncoder().encode(s).length);
  });
});

describe('parseEnvelope', () => {
  it('reads a result or an error for the right id', () => {
    expect(parseEnvelope(env({ result: '0x1' }), 3)).toEqual({ result: '0x1' });
    expect(parseEnvelope(env({ result: null }), 3)).toEqual({ result: null });
    expect(parseEnvelope(env({ error: { code: -32601, message: 'Method not found' } }), 3)).toEqual({ error: { code: -32601, message: 'Method not found' } });
  });
  it('refuses anything else', () => {
    const bad = [
      'not json',
      env({ result: '0x1' }).replace('"id":3', '"id":4'),
      env({ result: '0x1' }).replace('"id":3', '"id":"3"'),
      env({ result: '0x1' }).replace('"2.0"', '"1.0"'),
      env({ result: '0x1', error: { code: 1, message: 'x' } }),
      env({}),
      env({ result: '0x1', extra: true }),
      env({ error: { code: 'x', message: 'm' } }),
      env({ error: { code: 1.5, message: 'm' } }),
      env({ error: { code: 1 } }),
      '{"jsonrpc":"2.0","id":3,"result":"0x1","result":"0x2"}', // duplicate key
      `${env({ result: '0x1' })} trailing`,
      '[]',
      env({ result: 'x'.repeat(MAX_ANSWER_BYTES) }),
    ];
    for (const b of bad) expect(() => parseEnvelope(b, 3), b.slice(0, 80)).toThrow(Malformed);
  });
});

describe('parseHeader', () => {
  it('reads a recorded block', () => {
    const a = parseEnvelope(rec('geth-block'), 1);
    if (!('result' in a)) throw new Error('expected a result');
    const h = parseHeader(a.result);
    expect(h.number).toBe(0x1d4c0fn);
    expect(h.miner).toBe('0x4200000000000000000000000000000000000011');
    expect(h.baseFee).toBe(0xfcn);
  });
  it('refuses a missing block, or one without a base fee or with a bad field', () => {
    expect(() => parseHeader(null)).toThrow(Malformed);
    const a = parseEnvelope(rec('geth-block'), 1);
    if (!('result' in a)) throw new Error('expected a result');
    const block = a.result as Record<string, unknown>;
    for (const k of ['number', 'hash', 'timestamp', 'gasLimit', 'miner', 'baseFeePerGas']) {
      const { [k]: _, ...rest } = block;
      expect(() => parseHeader(rest as never), k).toThrow(Malformed);
      expect(() => parseHeader({ ...block, [k]: '0xzz' } as never), k).toThrow(Malformed);
    }
  });
});

describe('parseSimulation', () => {
  const sim = (name: string) => {
    const a = parseEnvelope(rec(name), 2);
    if (!('result' in a)) throw new Error('expected a result');
    return a.result;
  };
  const limits = [200_000n, 300_000n, 200_000n];

  it('reads the recorded success (geth: maxUsedGas and log positions beside the fields read)', () => {
    const b = parseSimulation(sim('geth-simulate-ok'), limits);
    expect(b.calls.map((c) => c.ok)).toEqual([true, true, true]);
    expect(b.calls[1]?.logs[0]?.address).toBe('0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee');
  });
  it('reads the recorded failures: geth\'s revert (code 3), geth\'s out of gas (-32015), anvil\'s -3200', () => {
    for (const name of ['geth-simulate-revert', 'geth-simulate-out-of-gas', 'anvil-simulate-revert']) {
      const b = parseSimulation(sim(name), limits);
      expect(b.calls[1]?.ok, name).toBe(false);
      expect(typeof b.calls[1]?.errorMessage, name).toBe('string');
    }
  });
  it('reads the recorded top-level errors as errors', () => {
    expect(parseEnvelope(rec('spec-insufficient-funds'), 2)).toEqual({ error: { code: -38014, message: expect.any(String) } });
    expect(parseEnvelope(rec('anvil-insufficient-funds'), 2)).toEqual({ error: { code: -32003, message: expect.any(String) } });
    expect(parseEnvelope(rec('method-not-found'), 2)).toEqual({ error: { code: -32601, message: expect.any(String) } });
  });
  it('refuses another number of blocks or calls, a bad status, gas over the limit, logs on a failed call, an error on a success, more than 4 topics', () => {
    const base = sim('geth-simulate-ok') as Record<string, unknown>[];
    const block = base[0] as Record<string, unknown>;
    const calls = block.calls as Record<string, unknown>[];
    const withCall = (i: number, c: Record<string, unknown>) => [{ ...block, calls: calls.map((x, j) => (j === i ? { ...x, ...c } : x)) }];
    const bad: [string, unknown][] = [
      ['no blocks', []],
      ['two blocks', [block, block]],
      ['two calls', [{ ...block, calls: calls.slice(0, 2) }]],
      ['status 0x2', withCall(1, { status: '0x2' })],
      ['status 1', withCall(1, { status: 1 })],
      ['gas over limit', withCall(0, { gasUsed: '0x30d41' })],
      ['logs on a failure', withCall(1, { status: '0x0' })],
      ['error on a success', withCall(1, { error: { code: 3, message: 'x' } })],
      ['five topics', withCall(1, { logs: [{ address: `0x${'1'.repeat(40)}`, topics: Array(5).fill(`0x${'0'.repeat(64)}`), data: '0x' }] })],
      ['bad log address', withCall(1, { logs: [{ address: '0x1', topics: [], data: '0x' }] })],
      ['odd return data', withCall(0, { returnData: '0x123' })],
      ['not an object', ['x']],
      ['block number missing', [{ ...block, number: undefined }]],
    ];
    for (const [what, v] of bad) expect(() => parseSimulation(JSON.parse(JSON.stringify(v)), limits), what).toThrow(Malformed);
  });
});

// Real answers (review L4 of PR 265): recordings.json is synthetic, and says so; real ones come only from a person
// running `scripts/evm-preview-probe.ts --record` against public endpoints. recordings-real.json is the Tech Lead's
// probe run of 2026-12-15 against sandbox-dev's providers (both chains passed): the two bundles the probe wrote, merged
// as they were, each record tagged with its chain (operations.md "EVM transaction preview").
const REAL = new URL('./recordings-real.json', import.meta.url);

interface RealRecord { chainId: number; url: string; request: { jsonrpc: string; id: number; method: string; params: unknown[] }; answer: string }
interface RealBundle { real: unknown; _about: string; chains: Record<string, { _about: string; origin: string; cors: Record<string, unknown> }>; records: RealRecord[] }

/** Every string in a value that isn't 0x-hex, with its path. */
function nonHex(v: unknown, path: string, out: string[]): string[] {
  if (typeof v === 'string') {
    if (!/^0x[0-9a-fA-F]*$/u.test(v)) out.push(`${path}=${v}`);
  } else if (Array.isArray(v)) v.forEach((x) => nonHex(x, `${path}[]`, out));
  else if (v !== null && typeof v === 'object') for (const [k, x] of Object.entries(v)) nonHex(x, `${path}.${k}`, out);
  return out;
}

describe('recorded answers', () => {
  it('recordings.json says it is synthetic (it is: no answer in it was recorded from a provider)', () => {
    expect((RECORDINGS._about as unknown as string).startsWith('SYNTHETIC')).toBe(true);
    expect(RECORDINGS).not.toHaveProperty('real');
  });

  const bundle = JSON.parse(readFileSync(REAL, 'utf8')) as RealBundle;

  it('recordings-real.json is a record the probe wrote, for both preview chains and two endpoints each', () => {
    // Only a bundle the probe wrote counts as real.
    expect(bundle.real).toBe(true);
    expect(bundle._about).toMatch(/^REAL answers recorded by scripts\/evm-preview-probe\.ts --record on \d{4}-\d{2}-\d{2}/u);
    expect(Object.keys(bundle.chains).sort()).toEqual(['11155111', '84532']);
    for (const [id, chain] of Object.entries(bundle.chains)) {
      expect(chain._about).toMatch(new RegExp(`^REAL answers recorded by scripts/evm-preview-probe\\.ts --record on \\d{4}-\\d{2}-\\d{2} \\(chain ${id};`, 'u'));
      const urls = [...new Set(bundle.records.filter((r) => String(r.chainId) === id).map((r) => r.url))].sort();
      expect(urls).toHaveLength(2);
      expect(Object.keys(chain.cors).sort()).toEqual(urls);
      for (const url of urls) expect(new URL(url).origin).toBe(url);
    }
  });

  it('it holds public chain data only: every string is hex but the JSON-RPC words, and every user call is from the burn address', () => {
    const words = new Set(['jsonrpc=2.0', 'method=eth_getBlockByNumber', 'method=eth_simulateV1', 'params[]=latest']);
    for (const r of bundle.records) {
      const odd = [...nonHex(r.request, '', []), ...nonHex(JSON.parse(r.answer), '', [])].map((x) => x.replace(/^\./u, ''));
      expect(odd.filter((x) => !words.has(x)), `${r.url} #${r.request.id}`).toEqual([]);
      if (r.request.method !== 'eth_simulateV1') continue;
      // The run's own call (the one the probe asked about) is the burn address's; the others are the engine's reader,
      // from fresh random addresses.
      const calls = (r.request.params[0] as { blockStateCalls: { calls: { from: string; to: string }[] }[] }).blockStateCalls.flatMap((b) => b.calls);
      expect(calls.some((c) => c.from === '0x000000000000000000000000000000000000dead'), `${r.url} #${r.request.id}`).toBe(true);
    }
  });

  it('every real recorded answer reads as the engine reads it, with a result (no provider error in this run)', () => {
    expect(bundle.records.length).toBeGreaterThan(0);
    const seen = { header: 0, simulation: 0 };
    for (const r of bundle.records) {
      const env = parseEnvelope(r.answer, r.request.id);
      expect('result' in env, `${r.url} #${r.request.id}`).toBe(true);
      if (!('result' in env)) continue;
      if (r.request.method === 'eth_getBlockByNumber') {
        parseHeader(env.result);
        seen.header++;
      } else if (r.request.method === 'eth_simulateV1') {
        const calls = (r.request.params[0] as { blockStateCalls: { calls: { gas: string }[] }[] }).blockStateCalls[0]?.calls ?? [];
        const block = parseSimulation(env.result, calls.map((c) => BigInt(c.gas)));
        expect(block.calls).toHaveLength(calls.length);
        seen.simulation++;
      } else throw new Error(`unexpected method ${r.request.method}`);
    }
    expect(seen.header).toBeGreaterThan(0);
    expect(seen.simulation).toBeGreaterThan(0);
  });
});
