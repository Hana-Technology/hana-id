// The Sui token send's check through the source (phase 3b): what each provider is asked and in what order (its chain,
// the run, then the recipient's address), never overlapping; GetObject's request byte for byte against @mysten/sui;
// NOT_FOUND as "no object there", an object as lost, anything else unavailable; the agreement's one retry asking the
// run and the recipient again; a request whose bytes aren't the send it names never asked of anyone. Scripted
// transports only: nothing here touches a network.
import { GrpcTypes } from '@mysten/sui/grpc';
import { describe, expect, it } from 'vitest';
import { GRPC, GrpcStatusError } from '../../src/sui-preview/grpc-web.ts';
import { SUI_GET_OBJECT_METHOD, SUI_GET_OBJECT_READ_MASK, SUI_SERVICE_INFO_METHOD, SUI_SIMULATE_METHOD, SuiAnswerError, getObjectRequest, parseGetObject, simulateRequest } from '../../src/sui-preview/messages.ts';
import { SUI_RETRY_DELAY_MS, suiTestRunSource } from '../../src/sui-preview/source.ts';
import { infoAnswer, notFound, rejected, scripted } from './fixtures.ts';
import { AMOUNT, BALANCE_SEND, BALANCE_TX, COIN_OF_T, RECIPIENT, TOKEN_SEND, TOKEN_TX, type TokenExecuted, USER_ADDRESS, accumulator, objectAnswer, tokenAnswer, tokenExecuted } from './token-fixtures.ts';
import { decodeSuiTransactionData, suiTransactionDigest } from '../../src/sui/codec.ts';
import { suiTransaction } from '../../src/sui/token.ts';
import { COIN_A, COIN_B, edited } from '../sui-token-fixtures.ts';
import { PLAIN_BYTES } from '../sui-fixtures.ts';

const live = () => new AbortController().signal;
const REQ = { send: TOKEN_SEND, txBytes: TOKEN_TX };
const setup = (a: Parameters<typeof scripted>[1] = {}, b: Parameters<typeof scripted>[1] = a) => {
  const sleeps: number[] = [];
  const ta = scripted('https://fullnode.testnet.sui.example', { simulate: [tokenAnswer()], ...a });
  const tb = scripted('https://testnet.sui.rpcpool.example', { simulate: [tokenAnswer()], ...b });
  const source = suiTestRunSource({
    endpoints: [ta, tb],
    sleep: async (ms, signal) => {
      if (signal.aborted) throw new Error('aborted');
      sleeps.push(ms);
    }, network: 'testnet',
  });
  return { ta, tb, source, sleeps };
};
const other = (f: (t: TokenExecuted) => void) => {
  const t = tokenExecuted();
  f(t);
  return tokenAnswer(t);
};

describe('GetObject: the request and its answer', () => {
  it('the request is the official encoder’s: the address and the read mask, nothing else', () => {
    const official = GrpcTypes.GetObjectRequest.toBinary({ objectId: RECIPIENT, readMask: { paths: [...SUI_GET_OBJECT_READ_MASK] } });
    expect([...getObjectRequest(RECIPIENT)]).toEqual([...official]);
    expect(GrpcTypes.GetObjectRequest.fromBinary(getObjectRequest(RECIPIENT)).version).toBeUndefined();
    expect(SUI_GET_OBJECT_READ_MASK).toEqual(['object_id', 'object_type']);
    expect(() => getObjectRequest(RECIPIENT.toUpperCase())).toThrow(TypeError);
  });

  it('an object at that address reads as one; an answer about another object, or none, is out of shape', () => {
    expect(parseGetObject(objectAnswer(RECIPIENT), RECIPIENT)).toEqual({ objectType: COIN_OF_T });
    expect(parseGetObject(GrpcTypes.GetObjectResponse.toBinary({ object: { objectId: RECIPIENT } }), RECIPIENT)).toEqual({ objectType: null });
    expect(() => parseGetObject(objectAnswer(`0x${'09'.repeat(32)}`), RECIPIENT)).toThrow(SuiAnswerError);
    expect(() => parseGetObject(GrpcTypes.GetObjectResponse.toBinary({}), RECIPIENT)).toThrow(SuiAnswerError);
    expect(() => parseGetObject(GrpcTypes.GetObjectResponse.toBinary({ object: { objectType: COIN_OF_T } }), RECIPIENT)).toThrow(SuiAnswerError);
    expect(() => parseGetObject(Uint8Array.of(0x0a, 0x05, 1), RECIPIENT)).toThrow(SuiAnswerError);
  });
});

describe('what each provider is asked', () => {
  it('GetServiceInfo, SimulateTransaction of exactly the unsigned bytes, then GetObject of the recipient: three calls each, never overlapping', async () => {
    const { ta, tb, source, sleeps } = setup();
    expect(await source.tokenCheck(REQ, live())).toEqual({ kind: 'exact' });
    for (const t of [ta, tb]) {
      expect(t.calls.map((c) => c.method)).toEqual([SUI_SERVICE_INFO_METHOD, SUI_SIMULATE_METHOD, SUI_GET_OBJECT_METHOD]);
      expect([...t.calls[1]!.body]).toEqual([...simulateRequest(TOKEN_TX)]);
      expect([...t.calls[2]!.body]).toEqual([...getObjectRequest(RECIPIENT)]);
      expect(t.calls.some((c) => c.overlapped)).toBe(false);
    }
    expect(sleeps).toEqual([]);
  });

  it('the fee from the SUI address balance: the same three calls; exact with its accumulator write', async () => {
    const t = tokenExecuted(suiTransactionDigest(BALANCE_TX));
    t.effects.changedObjects.splice(0, 1, accumulator());
    const { ta, source } = setup({ simulate: [tokenAnswer(t)] });
    expect(await source.tokenCheck({ send: BALANCE_SEND, txBytes: BALANCE_TX }, live())).toEqual({ kind: 'exact' });
    expect(ta.calls.map((c) => c.method)).toEqual([SUI_SERVICE_INFO_METHOD, SUI_SIMULATE_METHOD, SUI_GET_OBJECT_METHOD]);
  });

  it('the chain identifier on every check; a provider on another network is unavailable (chain), and nothing more is asked of it', async () => {
    const { ta, source } = setup({ info: [infoAnswer({ chainId: '4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S' })] }, {});
    expect(await source.tokenCheck(REQ, live())).toEqual({ kind: 'unavailable', why: 'chain' });
    expect(ta.calls.map((c) => c.method)).toEqual([SUI_SERVICE_INFO_METHOD]);
    const two = setup();
    await two.source.tokenCheck(REQ, live());
    await two.source.tokenCheck(REQ, live());
    expect(two.ta.calls.filter((c) => c.method === SUI_SERVICE_INFO_METHOD)).toHaveLength(2);
  });

  it.each([
    ['bytes that aren’t the send it names (another amount)', { send: { ...TOKEN_SEND, amount: AMOUNT + 1n }, txBytes: TOKEN_TX }],
    ['another recipient named', { send: { ...TOKEN_SEND, to: `0x${'09'.repeat(32)}` }, txBytes: TOKEN_TX }],
    ['a coin left out', { send: { ...TOKEN_SEND, coins: TOKEN_SEND.coins.slice(0, 1) }, txBytes: TOKEN_TX }],
    ['a plain SUI send’s bytes', { send: TOKEN_SEND, txBytes: PLAIN_BYTES() }],
    ['bytes that don’t decode', { send: TOKEN_SEND, txBytes: Uint8Array.of(1, 2, 3) }],
    ['another sender', { send: { ...TOKEN_SEND, from: `0x${'09'.repeat(32)}` }, txBytes: TOKEN_TX }],
  ])('%s: unsupported, and no provider is asked anything', async (_, req) => {
    const { ta, tb, source } = setup();
    expect(await source.tokenCheck(req, live())).toEqual({ kind: 'unavailable', why: 'unsupported' });
    expect([...ta.calls, ...tb.calls]).toEqual([]);
  });
});

describe('the recipient', () => {
  it('both find an object there: lost', async () => {
    const { source } = setup({ object: [objectAnswer(RECIPIENT)] });
    expect(await source.tokenCheck(REQ, live())).toEqual({ kind: 'lost' });
  });

  it('one finds an object and the other doesn’t: both asked once more (the run and the recipient), a second later; then disagree', async () => {
    const { ta, tb, source, sleeps } = setup({ object: [objectAnswer(RECIPIENT)] }, {});
    expect(await source.tokenCheck(REQ, live())).toEqual({ kind: 'disagree' });
    expect(sleeps).toEqual([SUI_RETRY_DELAY_MS]);
    for (const t of [ta, tb]) expect(t.calls.map((c) => c.method)).toEqual([SUI_SERVICE_INFO_METHOD, SUI_SIMULATE_METHOD, SUI_GET_OBJECT_METHOD, SUI_SIMULATE_METHOD, SUI_GET_OBJECT_METHOD]);
  });

  it('a lagging node that then agrees: the retry settles it', async () => {
    const { source } = setup({ object: [notFound(), objectAnswer(RECIPIENT)] }, { object: [objectAnswer(RECIPIENT)] });
    expect(await source.tokenCheck(REQ, live())).toEqual({ kind: 'lost' });
  });

  it.each([
    ['another gRPC status', new GrpcStatusError(GRPC.UNAVAILABLE, 'busy'), 'refused'],
    ['INVALID_ARGUMENT', new GrpcStatusError(GRPC.INVALID_ARGUMENT, 'bad'), 'refused'],
    ['a network failure', new Error('fetch failed'), 'network'],
    ['rate limited', new Error('HTTP 429'), 'refused'],
  ])('GetObject answered with %s: unavailable (never read as "no object")', async (_, e, why) => {
    const { source } = setup({ object: [e] }, {});
    expect(await source.tokenCheck(REQ, live())).toEqual({ kind: 'unavailable', why });
  });

  it('an answer about another object: unavailable (malformed)', async () => {
    const { source } = setup({ object: [objectAnswer(`0x${'09'.repeat(32)}`)] }, {});
    expect(await source.tokenCheck(REQ, live())).toEqual({ kind: 'unavailable', why: 'malformed' });
  });
});

describe('the runs', () => {
  it('the same mismatch on both: not exact', async () => {
    const bad = other((t) => (t.balanceChanges[0]!.amount = String(-AMOUNT - 1n)));
    const { source } = setup({ simulate: [bad] });
    expect(await source.tokenCheck(REQ, live())).toEqual({ kind: 'not_exact' });
  });

  it('a stale coin (the node refuses it): both say it fails, would fail', async () => {
    const { source } = setup({ simulate: [rejected()] });
    expect(await source.tokenCheck(REQ, live())).toEqual({ kind: 'would_fail', err: 'rejected' });
  });

  it('runs that differ: once more, a second later; then disagree; or agree on the retry', async () => {
    const differs = other((t) => (t.effects.gasUsed = { ...t.effects.gasUsed, computationCost: 1_000_001n }));
    const a = setup({}, { simulate: [differs] });
    expect(await a.source.tokenCheck(REQ, live())).toEqual({ kind: 'disagree' });
    expect(a.sleeps).toEqual([SUI_RETRY_DELAY_MS]);
    const b = setup({}, { simulate: [differs, tokenAnswer()] });
    expect(await b.source.tokenCheck(REQ, live())).toEqual({ kind: 'exact' });
  });

  it('a simulation of another transaction (its digest not the bytes’ own): unavailable', async () => {
    const { source } = setup({ simulate: [tokenAnswer(tokenExecuted('11111111111111111111111111111111'))] }, {});
    expect(await source.tokenCheck(REQ, live())).toEqual({ kind: 'unavailable', why: 'malformed' });
  });

  it('aborted: unavailable (timeout), never a result', async () => {
    const { source } = setup();
    const ctrl = new AbortController();
    ctrl.abort();
    expect(await source.tokenCheck(REQ, ctrl.signal)).toEqual({ kind: 'unavailable', why: 'timeout' });
  });
});

describe('the network asked for (M2a, D1163): the token check proves it every time', () => {
  const MAINNET = '4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S';
  const on = (network: 'testnet' | 'mainnet', a: Parameters<typeof scripted>[1], b: Parameters<typeof scripted>[1] = a) => {
    const ta = scripted('https://fullnode.mainnet.sui.example', { simulate: [tokenAnswer()], ...a });
    const tb = scripted('https://rpc-mainnet.suiscan.example', { simulate: [tokenAnswer()], ...b });
    const sleep = async (_: number, signal: AbortSignal) => {
      if (signal.aborted) throw new Error('aborted');
    };
    return { ta, source: suiTestRunSource({ endpoints: [ta, tb], sleep, network }) };
  };
  const main = { info: [infoAnswer({ chainId: MAINNET })] };

  // M3c: a mainnet source reads the bytes with mainnet's rule, so testnet USDC (only testnet lists it) is refused there
  // before any provider is asked; the network proof is shown with a coin type neither list names (a fixture's own).
  const UNLISTED = `0x${'5a'.repeat(32)}::points::POINTS`;
  const unlistedReq = () => {
    const txBytes = edited(() => undefined, { coins: [COIN_A, COIN_B], coinType: UNLISTED });
    const r = suiTransaction(decodeSuiTransactionData(txBytes), USER_ADDRESS, 'mainnet');
    if (!r.ok || r.send !== 'token') throw new Error('fixture: the unlisted-type send does not read');
    return { send: r.tokenSend, txBytes };
  };

  it('mainnet: testnet USDC is refused before any provider is asked (M3c, the offline network check)', async () => {
    const { ta, source } = on('mainnet', main);
    expect(await source.tokenCheck(REQ, live())).toEqual({ kind: 'unavailable', why: 'unsupported' });
    expect(ta.calls).toEqual([]);
  });

  it('mainnet: both on mainnet pass the proof and are asked on; a testnet provider is unavailable (chain) and nothing more is asked of it', async () => {
    // The scripted run is testnet USDC's, so its balance changes then name another type: what matters is the proof.
    const proved = on('mainnet', main);
    expect(await proved.source.tokenCheck(unlistedReq(), live())).not.toEqual({ kind: 'unavailable', why: 'chain' });
    expect(proved.ta.calls.map((c) => c.method)[0]).toBe(SUI_SERVICE_INFO_METHOD);
    expect(proved.ta.calls.length).toBeGreaterThan(1);
    const { ta, source } = on('mainnet', {}, main);
    expect(await source.tokenCheck(unlistedReq(), live())).toEqual({ kind: 'unavailable', why: 'chain' });
    expect(ta.calls.map((c) => c.method)).toEqual([SUI_SERVICE_INFO_METHOD]);
  });

  it('testnet: a mainnet provider is unavailable (chain)', async () => {
    expect(await on('testnet', main, {}).source.tokenCheck(REQ, live())).toEqual({ kind: 'unavailable', why: 'chain' });
  });
});
