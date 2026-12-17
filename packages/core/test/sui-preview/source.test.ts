// The Sui test run's source (D1112): what it asks each provider and in what order, testnet's chain identifier on every
// run, calls to one provider never overlapping, the agreement's one retry a second later, a refused transaction as
// "fails", Approve's re-check, and every failure "unavailable". Scripted transports only: nothing here touches a
// network. And the module's place in the package: workspace only, never published.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GrpcTypes } from '@mysten/sui/grpc';
import { describe, expect, it } from 'vitest';
import { AnswerTooLarge } from '../../src/evm-preview/parse.ts';
import { GRPC, GrpcStatusError, GrpcWebError } from '../../src/sui-preview/grpc-web.ts';
import { SUI_SERVICE_INFO_METHOD, SUI_SIMULATE_METHOD, SuiAnswerError, simulateRequest } from '../../src/sui-preview/messages.ts';
import { SUI_OBJECT_REFUSALS, SUI_RETRY_DELAY_MS, suiObjectRefusal, suiTestRunSource, suiWhyOf } from '../../src/sui-preview/source.ts';
import { GAS_COIN, REQUEST, SEND, TX, failAnswer, infoAnswer, okExecuted, rejected, scripted, simulateAnswer } from './fixtures.ts';
import { PLAIN } from '../sui-fixtures.ts';

const live = () => new AbortController().signal;
const setup = (a: Parameters<typeof scripted>[1] = {}, b: Parameters<typeof scripted>[1] = a) => {
  const sleeps: number[] = [];
  const ta = scripted('https://fullnode.testnet.sui.example', a);
  const tb = scripted('https://testnet.sui.rpcpool.example', b);
  const source = suiTestRunSource({
    endpoints: [ta, tb],
    sleep: async (ms, signal) => {
      if (signal.aborted) throw new Error('aborted');
      sleeps.push(ms);
    }, network: 'testnet',
  });
  return { ta, tb, source, sleeps };
};
const other = (f: (t: ReturnType<typeof okExecuted>) => void) => {
  const t = okExecuted();
  f(t);
  return simulateAnswer(t);
};

describe('what each provider is asked', () => {
  it('GetServiceInfo, then SimulateTransaction of exactly the unsigned bytes: two calls each, never overlapping', async () => {
    const { ta, tb, source, sleeps } = setup();
    const run = await source.run(REQUEST, live());
    expect(run.kind).toBe('run');
    for (const t of [ta, tb]) {
      expect(t.calls.map((c) => c.method)).toEqual([SUI_SERVICE_INFO_METHOD, SUI_SIMULATE_METHOD]);
      expect([...t.calls[0]!.body]).toEqual([]);
      expect([...t.calls[1]!.body]).toEqual([...simulateRequest(TX)]);
      expect(t.calls.some((c) => c.overlapped)).toBe(false);
      const sent = GrpcTypes.SimulateTransactionRequest.fromBinary(t.calls[1]!.body);
      expect(sent.doGasSelection).toBe(false);
      expect(sent.transaction?.bcs?.value).toEqual(TX);
    }
    expect(sleeps).toEqual([]);
  });

  it('the chain identifier on every run; a provider on another network is unavailable (chain), and nothing more is asked of it', async () => {
    const { ta, source } = setup({ info: [infoAnswer({ chainId: '4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S' })] }, {});
    expect(await source.run(REQUEST, live())).toEqual({ kind: 'unavailable', why: 'chain' });
    expect(ta.calls.map((c) => c.method)).toEqual([SUI_SERVICE_INFO_METHOD]);
    const two = setup();
    await two.source.run(REQUEST, live());
    await two.source.run(REQUEST, live());
    expect(two.ta.calls.filter((c) => c.method === SUI_SERVICE_INFO_METHOD)).toHaveLength(2);
  });

  it('refuses a request whose bytes are not the plain send it says, asking no one', async () => {
    const { ta, tb, source } = setup();
    for (const req of [
      { ...REQUEST, send: { ...SEND, mist: SEND.mist + 1n } },
      { ...REQUEST, send: { ...SEND, to: SEND.from } },
      { ...REQUEST, send: { ...SEND, gasBudget: 1n } },
      { ...REQUEST, send: { ...SEND, from: `0x${'99'.repeat(32)}` } },
      { ...REQUEST, txBytes: Uint8Array.of(1, 2, 3) },
    ]) {
      expect(await source.run(req, live())).toEqual({ kind: 'unavailable', why: 'unsupported' });
      expect(await source.recheck(req, live())).toBe('cannot');
    }
    expect(ta.calls.length + tb.calls.length).toBe(0);
  });

  it('the two endpoints must be different', () => {
    const t = scripted('https://a.example');
    expect(() => suiTestRunSource({ endpoints: [t, t], network: 'testnet' })).toThrow(TypeError);
  });
});

describe('the agreement on real calls', () => {
  it('one fails and the other succeeds: both simulate once more a second later; agreeing then is the answer', async () => {
    const { ta, tb, source, sleeps } = setup({ simulate: [rejected(), simulateAnswer()] }, {});
    expect((await source.run(REQUEST, live())).kind).toBe('run');
    expect(sleeps).toEqual([SUI_RETRY_DELAY_MS]);
    expect(SUI_RETRY_DELAY_MS).toBe(1000);
    // Three calls each at most: GetServiceInfo, the simulation, the one retry (the chain is not asked again).
    expect(ta.calls.map((c) => c.method)).toEqual([SUI_SERVICE_INFO_METHOD, SUI_SIMULATE_METHOD, SUI_SIMULATE_METHOD]);
    expect(tb.calls.map((c) => c.method)).toEqual([SUI_SERVICE_INFO_METHOD, SUI_SIMULATE_METHOD, SUI_SIMULATE_METHOD]);
  });

  it('still different after the retry: disagree; never a third simulation', async () => {
    const { ta, source } = setup({ simulate: [failAnswer(8)] }, {});
    expect(await source.run(REQUEST, live())).toEqual({ kind: 'disagree' });
    expect(ta.calls.filter((c) => c.method === SUI_SIMULATE_METHOD)).toHaveLength(2);
    const diff = setup({ simulate: [other((t) => (t.effects!.epoch = 1316n))] }, {});
    expect(await diff.source.run(REQUEST, live())).toEqual({ kind: 'disagree' });
  });

  it('both refuse the transaction (a coin already spent): would fail', async () => {
    const { source } = setup({ simulate: [rejected()] });
    expect(await source.run(REQUEST, live())).toEqual({ kind: 'would_fail', why: 'other', err: 'rejected' });
  });

  it('both fail for want of funds: would fail, funds', async () => {
    const { source } = setup({ simulate: [failAnswer(8, 0n)] });
    expect(await source.run(REQUEST, live())).toEqual({ kind: 'would_fail', why: 'funds', err: 'effects:8:0' });
  });

  it('checkpoints too far apart: unavailable (stale)', async () => {
    const { source } = setup({ info: [infoAnswer({ checkpoint: 1000n })] }, { info: [infoAnswer({ checkpoint: 1100n })] });
    expect(await source.run(REQUEST, live())).toEqual({ kind: 'unavailable', why: 'stale' });
  });

  it('a simulation of another transaction (its digest) is out of shape', async () => {
    const { source } = setup({ simulate: [other((t) => (t.digest = 'H5kWT6f4R3qSzR5ZVNbDwmGJ6SGUYm8d5zYQh2rNfK8x'))] }, {});
    expect(await source.run(REQUEST, live())).toEqual({ kind: 'unavailable', why: 'malformed' });
  });
});

describe('every failure is unavailable, with its reason', () => {
  it.each([
    ['a rate limit (gRPC RESOURCE_EXHAUSTED)', new GrpcStatusError(GRPC.RESOURCE_EXHAUSTED, ''), 'refused'],
    ['a node down (gRPC UNAVAILABLE)', new GrpcStatusError(GRPC.UNAVAILABLE, ''), 'refused'],
    ['no such method (gRPC UNIMPLEMENTED)', new GrpcStatusError(GRPC.UNIMPLEMENTED, ''), 'unsupported'],
    ['HTTP 429', new Error('HTTP 429'), 'refused'],
    ['HTTP 502', new Error('HTTP 502'), 'network'],
    ['a blocked fetch', new TypeError('Failed to fetch'), 'network'],
    ['an answer too large', new AnswerTooLarge(), 'too_large'],
    ['not gRPC-web', new GrpcWebError('x'), 'malformed'],
  ])('%s on GetServiceInfo', async (_n, err, why) => {
    const { source } = setup({ info: [err] }, {});
    expect(await source.run(REQUEST, live())).toEqual({ kind: 'unavailable', why });
  });

  it('the same on the simulation, except INVALID_ARGUMENT, which is the transaction refused', async () => {
    expect(await setup({ simulate: [new GrpcStatusError(GRPC.RESOURCE_EXHAUSTED, '')] }, {}).source.run(REQUEST, live())).toEqual({ kind: 'unavailable', why: 'refused' });
    expect(await setup({ simulate: [Uint8Array.of(0x0b)] }, {}).source.run(REQUEST, live())).toEqual({ kind: 'unavailable', why: 'malformed' });
    expect(await setup({ info: [Uint8Array.of(0x0b)] }, {}).source.run(REQUEST, live())).toEqual({ kind: 'unavailable', why: 'malformed' });
  });

  describe('INVALID_ARGUMENT counts as "fails" only for a stale or missing object, in Sui’s own words', () => {
    const id = GAS_COIN.objectId;
    const refusals = [
      `Could not find the referenced object ${id} at version Some(SequenceNumber(5))`,
      `Transaction needs to be rebuilt because object ${id} version 5 (${GAS_COIN.digest}) is unavailable for consumption, current version: 6`,
      `Invalid Object digest for object ${id}. Expected digest : ${GAS_COIN.digest}`,
      `Object deleted at reference (${id}, SequenceNumber(5), ${GAS_COIN.digest})`,
      // Wrapped by the node: still found.
      `Error checking transaction input objects: [Invalid Object digest for object ${id}. Expected digest : ${GAS_COIN.digest}]`,
    ];
    it.each(refusals)('fails: %s', async (detail) => {
      const e = new GrpcStatusError(GRPC.INVALID_ARGUMENT, detail);
      expect(suiObjectRefusal(e)).toBe(true);
      expect(await setup({ simulate: [e] }, { simulate: [e] }).source.run(REQUEST, live())).toEqual({ kind: 'would_fail', why: 'other', err: 'rejected' });
    });

    it.each([
      [''],
      ['invalid request: missing transaction'],
      ['failed to decode Protobuf message: buffer underflow'],
      ['Transaction gas payment missing'],
      [`Balance of gas object 10 is lower than the needed amount: 5000000`],
      ['Gas budget: 1 is lower than min: 2000'],
      ['Could not find the referenced object at version'],
      ['is unavailable for consumption'],
    ])('anything else is unavailable, never amber: %j', async (detail) => {
      const e = new GrpcStatusError(GRPC.INVALID_ARGUMENT, detail);
      expect(suiObjectRefusal(e)).toBe(false);
      // Both providers answering so still shows nothing: a node update can't turn every send amber.
      expect(await setup({ simulate: [e] }, { simulate: [e] }).source.run(REQUEST, live())).toEqual({ kind: 'unavailable', why: 'refused' });
      expect(await setup({ simulate: [e] }, {}).source.run(REQUEST, live())).toEqual({ kind: 'unavailable', why: 'refused' });
    });

    it('the object texts under another status are not a refusal of the transaction either', () => {
      for (const code of [GRPC.FAILED_PRECONDITION, GRPC.NOT_FOUND, GRPC.UNAVAILABLE]) expect(suiObjectRefusal(new GrpcStatusError(code, refusals[0] as string))).toBe(false);
      expect(suiObjectRefusal(new Error(refusals[0]))).toBe(false);
      expect(SUI_OBJECT_REFUSALS).toHaveLength(4);
    });

    it('a re-check refused for another reason is "cannot", never "fails"', async () => {
      const e = new GrpcStatusError(GRPC.INVALID_ARGUMENT, 'invalid request');
      const { source } = setup({ simulate: [simulateAnswer(), e] }, { simulate: [simulateAnswer(), e] });
      expect((await source.run(REQUEST, live())).kind).toBe('run');
      expect(await source.recheck(REQUEST, live())).toBe('cannot');
    });
  });

  it('the caller’s abort is a timeout', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const { source } = setup();
    expect(await source.run(REQUEST, ctrl.signal)).toEqual({ kind: 'unavailable', why: 'timeout' });
    expect(suiWhyOf(new GrpcStatusError(GRPC.INVALID_ARGUMENT, ''), ctrl.signal)).toBe('timeout');
    expect(suiWhyOf(new SuiAnswerError('x'), live())).toBe('malformed');
  });

  it('an abort during the retry’s wait is a timeout too', async () => {
    const ctrl = new AbortController();
    const ta = scripted('https://a.example', { simulate: [rejected()] });
    const tb = scripted('https://b.example');
    const source = suiTestRunSource({
      endpoints: [ta, tb],
      sleep: async () => {
        ctrl.abort();
        throw new Error('aborted');
      }, network: 'testnet',
    });
    expect(await source.run(REQUEST, ctrl.signal)).toEqual({ kind: 'unavailable', why: 'timeout' });
  });
});

describe('Approve’s re-check', () => {
  it('one simulation per provider: both fail is "fails"; one or none is "ok"', async () => {
    const both = setup({ simulate: [simulateAnswer(), rejected()] }, { simulate: [simulateAnswer(), failAnswer(8)] });
    await both.source.run(REQUEST, live());
    expect(await both.source.recheck(REQUEST, live())).toBe('fails');
    expect(both.ta.calls.map((c) => c.method)).toEqual([SUI_SERVICE_INFO_METHOD, SUI_SIMULATE_METHOD, SUI_SIMULATE_METHOD]);
    const one = setup({ simulate: [simulateAnswer(), rejected()] }, {});
    await one.source.run(REQUEST, live());
    expect(await one.source.recheck(REQUEST, live())).toBe('ok');
    const none = setup();
    await none.source.run(REQUEST, live());
    expect(await none.source.recheck(REQUEST, live())).toBe('ok');
  });

  it('a provider that fails, or that no run has found on testnet, gives "cannot"', async () => {
    const down = setup({ simulate: [simulateAnswer(), new Error('HTTP 503')] }, {});
    await down.source.run(REQUEST, live());
    expect(await down.source.recheck(REQUEST, live())).toBe('cannot');
    const fresh = setup();
    expect(await fresh.source.recheck(REQUEST, live())).toBe('cannot');
    expect(fresh.ta.calls).toHaveLength(0);
    const wrong = setup({ info: [infoAnswer({ chainId: 'x' })] }, {});
    await wrong.source.run(REQUEST, live());
    expect(await wrong.source.recheck(REQUEST, live())).toBe('cannot');
  });

  it('a send built by @mysten/sui itself runs the same', async () => {
    const bytes = await PLAIN();
    const { source } = setup();
    expect((await source.run({ send: SEND, txBytes: bytes }, live())).kind).toBe('run');
  });
});

describe('the module in the package', () => {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { exports: Record<string, string>; publishConfig: { exports: Record<string, unknown> } };
  const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)]));

  it('is a workspace subpath, not published, not in the root entry, and left out of the published build', () => {
    expect(pkg.exports['./sui-preview']).toBe('./src/sui-preview/index.ts');
    expect(pkg.publishConfig.exports).not.toHaveProperty('./sui-preview');
    expect(readFileSync(join(root, 'src', 'index.ts'), 'utf8')).not.toMatch(/sui-preview/u);
    expect(readFileSync(join(root, 'tsconfig.build.json'), 'utf8')).toMatch(/"exclude": \[[^\]]*"src\/sui-preview"/u);
  });

  it('nothing else in src/ imports it', () => {
    const outside = files(join(root, 'src')).filter((f) => !relative(join(root, 'src'), f).startsWith('sui-preview'));
    for (const f of outside.filter((x) => x.endsWith('.ts'))) expect(readFileSync(f, 'utf8'), f).not.toMatch(/sui-preview/u);
  });

  it('nothing in it imports @mysten/sui (the wallet has no Sui SDK, D1095 point 8)', () => {
    for (const f of files(join(root, 'src', 'sui-preview'))) expect(readFileSync(f, 'utf8'), f).not.toMatch(/(?:from|import)\s*\(?\s*['"](?:@mysten|@protobuf-ts)/u);
  });
});

describe('the network the source is asked for (M2a, D1163): testnet by default, or mainnet; each provider must prove it', () => {
  const MAINNET = '4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S';
  const TESTNET = '69WiPg3DAQiwdxfncX6wYQ2siKwAe6L9BZthQea3JNMD';
  const on = (network: 'testnet' | 'mainnet', a: Parameters<typeof scripted>[1], b: Parameters<typeof scripted>[1] = a) => {
    const ta = scripted('https://fullnode.mainnet.sui.example', a);
    const tb = scripted('https://rpc-mainnet.suiscan.example', b);
    const sleep = async (_: number, signal: AbortSignal) => {
      if (signal.aborted) throw new Error('aborted');
    };
    return { ta, tb, source: suiTestRunSource({ endpoints: [ta, tb], sleep, network }) };
  };
  const main = () => ({ info: [infoAnswer({ chainId: MAINNET })] });

  it('mainnet: two providers that name mainnet’s chain identifier run, as testnet’s do', async () => {
    const { ta, source } = on('mainnet', main());
    expect(await source.run(REQUEST, live())).toMatchObject({ kind: 'run' });
    expect(ta.calls.map((c) => c.method)).toEqual([SUI_SERVICE_INFO_METHOD, SUI_SIMULATE_METHOD]);
    expect(await source.recheck(REQUEST, live())).not.toBe('cannot');
  });

  it.each([
    ['testnet’s', TESTNET],
    ['an empty one', ''],
    ['devnet-like text', 'devnet'],
  ])('mainnet asked, a provider names %s: unavailable (chain), nothing more asked of it, and no re-check', async (_, chainId) => {
    const { ta, source } = on('mainnet', { info: [infoAnswer({ chainId })] }, main());
    expect(await source.run(REQUEST, live())).toEqual({ kind: 'unavailable', why: 'chain' });
    expect(ta.calls.map((c) => c.method)).toEqual([SUI_SERVICE_INFO_METHOD]);
    expect(await source.recheck(REQUEST, live())).toBe('cannot');
  });

  it('both on testnet the same way, mainnet asked: unavailable', async () => {
    expect(await on('mainnet', {}).source.run(REQUEST, live())).toEqual({ kind: 'unavailable', why: 'chain' });
  });

  it('a provider re-pointed between two runs (mainnet, then testnet) is caught on the second: the identifier is asked every run', async () => {
    const { ta, source } = on('mainnet', { info: [infoAnswer({ chainId: MAINNET }), infoAnswer({ chainId: TESTNET })] }, main());
    expect(await source.run(REQUEST, live())).toMatchObject({ kind: 'run' });
    expect(await source.run(REQUEST, live())).toEqual({ kind: 'unavailable', why: 'chain' });
    expect(await source.recheck(REQUEST, live())).toBe('cannot');
    expect(ta.calls.filter((c) => c.method === SUI_SERVICE_INFO_METHOD)).toHaveLength(2);
  });

  it('testnet: a mainnet provider is unavailable (chain), the reverse rule; left out is no default (M3c): it throws at once', async () => {
    // @ts-expect-error the network is required (M3c)
    expect(() => suiTestRunSource({ endpoints: [scripted('https://a.example', {}), scripted('https://b.example.net', {})] })).toThrow(TypeError);
    for (const network of ['testnet'] as const) {
      const { ta, source } = on(network, main(), {});
      expect(await source.run(REQUEST, live())).toEqual({ kind: 'unavailable', why: 'chain' });
      expect(ta.calls.map((c) => c.method)).toEqual([SUI_SERVICE_INFO_METHOD]);
      expect(await on(network, {}).source.run(REQUEST, live())).toMatchObject({ kind: 'run' });
    }
  });

  it.each([['mainnet-beta'], ['Mainnet'], ['devnet'], [''], [null], ['toString'], ['__proto__']])('a network that isn’t one (%s) throws at once, before any provider is asked', (network) => {
    const ta = scripted('https://a.example');
    const tb = scripted('https://b.example.net');
    expect(() => suiTestRunSource({ endpoints: [ta, tb], network: network as never })).toThrow(TypeError);
    expect([...ta.calls, ...tb.calls]).toEqual([]);
  });
});
