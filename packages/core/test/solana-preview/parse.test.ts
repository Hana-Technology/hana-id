// The Solana test run's strict reader: the JSON-RPC envelope, accounts and simulations, refused out of shape; and the
// real answers devnet's two providers gave the probe on 2026-12-16 (recordings-real.json), each read as the engine
// reads it, the two providers' readings agreeing.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { agreeSolanaReads } from '../../src/solana-preview/agree.ts';
import { SolanaReadError, canonicalJson, parseAccount, parseAccounts, parseSimulation, rpcResult } from '../../src/solana-preview/parse.ts';
import type { SolanaProviderRead } from '../../src/solana-preview/types.ts';
import { SYSTEM, wireAccount } from './fixtures.ts';

const why = (f: () => unknown): string => {
  try {
    f();
  } catch (e) {
    if (e instanceof SolanaReadError) return e.why;
    throw e;
  }
  return 'none';
};

describe('rpcResult: the envelope', () => {
  it('the result of this call', () => {
    expect(rpcResult('{"jsonrpc":"2.0","id":4,"result":"x"}', 4)).toBe('x');
    expect(rpcResult('{"jsonrpc":"2.0","id":4,"result":null}', 4)).toBeNull();
  });

  it('anything else is malformed', () => {
    for (const text of ['', 'nope', '[]', '{"jsonrpc":"2.0","id":5,"result":1}', '{"jsonrpc":"1.0","id":4,"result":1}', '{"jsonrpc":"2.0","id":"4","result":1}', '{"jsonrpc":"2.0","id":4}']) expect(why(() => rpcResult(text, 4)), text).toBe('malformed');
  });

  it('a provider’s error by its code: unsupported, a node behind the slot asked, else refused (rate limits included)', () => {
    const err = (code: number) => JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code, message: 'm' } });
    expect(why(() => rpcResult(err(-32601), 1))).toBe('unsupported');
    expect(why(() => rpcResult(err(-32602), 1))).toBe('unsupported');
    expect(why(() => rpcResult(err(-32016), 1))).toBe('stale');
    // OnFinality's keyless limit (probed 2026-12-16): -32029 "Too Many Requests".
    expect(why(() => rpcResult(err(-32029), 1))).toBe('refused');
    expect(why(() => rpcResult(err(-32005), 1))).toBe('refused');
    expect(why(() => rpcResult('{"jsonrpc":"2.0","id":1,"error":"x"}', 1))).toBe('refused');
  });
});

describe('parseAccount', () => {
  it('a System account as devnet’s nodes send it, and a missing one', () => {
    expect(parseAccount(wireAccount(839393827007))).toEqual({ lamports: 839393827007n, owner: SYSTEM, data: '', executable: false });
    expect(parseAccount({ ...wireAccount(5), space: undefined })).toEqual({ lamports: 5n, owner: SYSTEM, data: '', executable: false });
    expect(parseAccount(wireAccount(5, SYSTEM, 'AAEC'))).toMatchObject({ data: 'AAEC' });
    expect(parseAccount(null)).toBeNull();
  });

  it.each([
    ['lamports past 2^53 (JSON can’t carry them exactly)', { ...wireAccount(0), lamports: 2 ** 53 }],
    ['negative lamports', { ...wireAccount(0), lamports: -1 }],
    ['fractional lamports', { ...wireAccount(0), lamports: 1.5 }],
    ['lamports as text', { ...wireAccount(0), lamports: '1' }],
    ['an owner that isn’t an address', { ...wireAccount(1), owner: 'x' }],
    ['a non-canonical owner', { ...wireAccount(1), owner: `1${SYSTEM}` }],
    ['data in another encoding', { ...wireAccount(1), data: ['', 'base58'] }],
    ['data that isn’t base64', { ...wireAccount(1), data: ['@@@', 'base64'] }],
    ['data as a string', { ...wireAccount(1), data: '' }],
    ['space that isn’t the data’s size', { ...wireAccount(1, SYSTEM, 'AAEC'), space: 2 }],
    ['an executable flag that isn’t one', { ...wireAccount(1), executable: 0 }],
    ['not an object', 5],
    ['a list', []],
  ])('%s: malformed', (_, v) => {
    expect(why(() => parseAccount(v))).toBe('malformed');
  });
});

describe('parseAccounts and parseSimulation', () => {
  const sim = (value: Record<string, unknown>, slot: unknown = 9) => ({ context: { slot }, value: { err: null, accounts: [wireAccount(1), null], replacementBlockhash: null, ...value } });

  it('one account per address asked, and a slot', () => {
    expect(parseAccounts({ context: { slot: 7 }, value: [wireAccount(1), null] }, 2)).toEqual({ slot: 7, accounts: [{ lamports: 1n, owner: SYSTEM, data: '', executable: false }, null] });
    for (const bad of [{ context: { slot: 7 }, value: [wireAccount(1)] }, { context: {}, value: [null, null] }, { context: { slot: -1 }, value: [null, null] }, { context: { slot: 1.5 }, value: [null, null] }, { value: [null, null] }, null]) expect(why(() => parseAccounts(bad, 2))).toBe('malformed');
  });

  it('a success: the accounts after, the run’s own starting balances and fee when given', () => {
    expect(parseSimulation(sim({ preBalances: [3, 0, 1], fee: 5000 }), 2, 3)).toEqual({ slot: 9, simulation: { ok: true, after: [{ lamports: 1n, owner: SYSTEM, data: '', executable: false }, null], pre: [3n, 0n, 1n], fee: 5000n } });
    expect(parseSimulation(sim({}), 2, 3).simulation).toMatchObject({ ok: true, pre: null, fee: null });
  });

  it('a failure: its error as canonical JSON (keys sorted), whatever accounts it carries', () => {
    expect(parseSimulation(sim({ err: 'BlockhashNotFound', accounts: null }), 2, 3).simulation).toEqual({ ok: false, err: '"BlockhashNotFound"' });
    expect(parseSimulation(sim({ err: { InstructionError: [0, { Custom: 1 }] } }), 2, 3).simulation).toEqual({ ok: false, err: '{"InstructionError":[0,{"Custom":1}]}' });
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: 3 }] })).toBe('{"a":[{"c":3,"d":2}],"b":1}');
  });

  it.each([
    ['a replaced blockhash (the reader asks for none)', sim({ replacementBlockhash: { blockhash: 'x', lastValidBlockHeight: 1 } })],
    ['no err field', { context: { slot: 9 }, value: { accounts: [] } }],
    ['an err that is a number', sim({ err: 3 })],
    ['a success with no accounts', sim({ accounts: null })],
    ['a success with one account too few', sim({ accounts: [wireAccount(1)] })],
    ['starting balances out of shape', sim({ preBalances: [1] })],
    ['one starting balance too few (one per key of the message, exactly)', sim({ preBalances: [1, 0] })],
    ['one starting balance too many', sim({ preBalances: [1, 0, 1, 7] })],
    ['starting balances past 2^53', sim({ preBalances: [2 ** 53, 0, 0] })],
    ['a fee out of shape', sim({ fee: -1 })],
    ['no slot', { context: {}, value: { err: null, accounts: [null, null] } }],
    ['no value', { context: { slot: 1 } }],
  ])('%s: malformed', (_, v) => {
    expect(why(() => parseSimulation(v, 2, 3))).toBe('malformed');
  });
});

describe('real answers (recordings-real.json: the Solana Foundation and OnFinality, devnet, 2026-12-16)', () => {
  const rec = JSON.parse(readFileSync(new URL('./recordings-real.json', import.meta.url), 'utf8')) as { real: boolean; records: { url: string; request: { id: number; method: string; params: unknown[] }; answer: string }[] };

  it('are the probe’s, and hold only the two public endpoints, public addresses and chain data', () => {
    expect(rec.real).toBe(true);
    expect(new Set(rec.records.map((r) => r.url))).toEqual(new Set(['https://api.devnet.solana.com', 'https://solana-devnet.api.onfinality.io']));
    expect(new Set(rec.records.map((r) => r.request.method))).toEqual(new Set(['getGenesisHash', 'getLatestBlockhash', 'getMultipleAccounts', 'simulateTransaction']));
  });

  it('every answer reads as the engine reads it', () => {
    for (const r of rec.records) {
      const result = rpcResult(r.answer, r.request.id);
      if (r.request.method === 'getGenesisHash') expect(result).toBe('EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG');
      if (r.request.method === 'getMultipleAccounts') expect(parseAccounts(result, 2).accounts).toHaveLength(2);
      if (r.request.method === 'simulateTransaction') expect(parseSimulation(result, 2, 3).simulation).toMatchObject({ ok: true, fee: 5000n });
    }
  });

  it('the simulations were asked as the engine asks them, and the two providers’ readings agree', () => {
    const sims = rec.records.filter((r) => r.request.method === 'simulateTransaction');
    for (const s of sims) expect(s.request.params[1]).toMatchObject({ encoding: 'base64', sigVerify: false, replaceRecentBlockhash: false, commitment: 'confirmed' });
    const readOf = (url: string): SolanaProviderRead => {
      const accounts = rec.records.filter((r) => r.url === url && r.request.method === 'getMultipleAccounts').at(-1)!;
      const s = sims.filter((r) => r.url === url && (r.request.params[1] as { minContextSlot?: number }).minContextSlot !== undefined).at(-1)!;
      const before = parseAccounts(rpcResult(accounts.answer, accounts.request.id), 2);
      const run = parseSimulation(rpcResult(s.answer, s.request.id), 2, 3);
      return { kind: 'read', beforeSlot: before.slot, slot: run.slot, before: before.accounts, simulation: run.simulation };
    };
    const agreed = agreeSolanaReads(readOf('https://api.devnet.solana.com'), readOf('https://solana-devnet.api.onfinality.io'), false);
    expect(agreed.kind).toBe('run');
  });
});
