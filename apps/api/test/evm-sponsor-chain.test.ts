// The sponsorship RPC client (evm/sponsor-chain.ts, D851) against the fake chain: one trusted read endpoint (the keyed
// secret, else `rpc`) with no failover, broadcasts to every configured URL with the same raw, the chain-ID check and
// its expiry, the fetch budget, the body limit, receipt parsing (OP Stack fees) and no URL in any error or log.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EVM_RPC_CHAIN_CHECK_RETRY_MS, EVM_RPC_CHAIN_CHECK_TTL_MS, EvmRpcError, SponsorChain, evmReceiptBatch, classifyRejection, forgetVerifiedChains, receiptCostWei, sponsorRpcEndpoints } from '../src/evm/sponsor-chain.ts';
import { EvmMock, FALLBACK_RPC, type Hex, PRIMARY_RPC } from './evm-mock.ts';
import { CallBudget } from '../src/call-limit.ts';

const KEYED = 'https://keyed.test.invalid/v2/SECRET-PROVIDER-KEY';
const ADDR = '0x1111111111111111111111111111111111111111' as Hex;
const chainCfg = { chainId: 31337, rpc: PRIMARY_RPC, rpcFallback: FALLBACK_RPC };
const client = (opts: { maxRequests?: number } = {}) => new SponsorChain(31337, sponsorRpcEndpoints({}, chainCfg), { timeoutMs: 200, ...opts });

let chain: EvmMock;
let now = 1_800_000_000_000;
beforeEach(() => {
  forgetVerifiedChains();
  now = 1_800_000_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  chain = new EvmMock().install();
});
afterEach(() => vi.restoreAllMocks());

describe('sponsorRpcEndpoints', () => {
  it('reads from the keyed secret when it is an https URL, else from rpc; broadcasts to the read endpoint, then the others, each once', () => {
    expect(sponsorRpcEndpoints({}, chainCfg)).toEqual({ read: PRIMARY_RPC, broadcast: [PRIMARY_RPC, FALLBACK_RPC] });
    expect(sponsorRpcEndpoints({ EVM_SPONSOR_RPC_31337: KEYED }, chainCfg)).toEqual({ read: KEYED, broadcast: [KEYED, FALLBACK_RPC, PRIMARY_RPC] });
    expect(sponsorRpcEndpoints({ EVM_SPONSOR_RPC_31337: 'http://keyed.test.invalid' }, chainCfg).read).toBe(PRIMARY_RPC);
    expect(sponsorRpcEndpoints({ EVM_SPONSOR_RPC_31337: 'not a url' }, chainCfg).read).toBe(PRIMARY_RPC);
    expect(sponsorRpcEndpoints({ EVM_SPONSOR_RPC_84532: KEYED }, chainCfg).read).toBe(PRIMARY_RPC);
    expect(sponsorRpcEndpoints({}, { ...chainCfg, rpcFallback: null }).broadcast).toEqual([PRIMARY_RPC]);
  });
});

describe('reads: the trusted endpoint only', () => {
  it('never read from the fallback, even when the read endpoint fails: unavailable, wrong_chain or bad_response', async () => {
    chain.setMined(ADDR, 4);
    expect(await client().transactionCount(ADDR, 'pending')).toBe(4);
    for (const [mode, kind] of [
      ['down', 'unavailable'],
      ['http503', 'unavailable'],
      ['rate_limited', 'unavailable'],
      ['garbage', 'unavailable'],
    ] as const) {
      chain.modes[0] = mode;
      await expect(client().transactionCount(ADDR, 'latest')).rejects.toMatchObject({ kind });
    }
    expect(chain.calls.filter((c) => c.endpoint === 1)).toEqual([]);
    forgetVerifiedChains();
    chain.modes[0] = 'wrong_chain';
    await expect(client().blockNumber()).rejects.toMatchObject({ kind: 'wrong_chain' });
    expect(chain.calls.filter((c) => c.endpoint === 1)).toEqual([]);
  });

  it('checks eth_chainId once per isolate, again after 10 minutes; a failed check keeps the endpoint out for 30 s', async () => {
    await client().blockNumber();
    await client().blockNumber();
    expect(chain.calls.filter((c) => c.method === 'eth_chainId')).toHaveLength(1);
    now += EVM_RPC_CHAIN_CHECK_TTL_MS;
    await client().blockNumber();
    expect(chain.calls.filter((c) => c.method === 'eth_chainId')).toHaveLength(2);
    forgetVerifiedChains();
    chain.modes[0] = 'down';
    await expect(client().blockNumber()).rejects.toBeInstanceOf(EvmRpcError);
    chain.modes[0] = 'up';
    const before = chain.calls.length;
    await expect(client().blockNumber()).rejects.toMatchObject({ kind: 'unavailable' });
    expect(chain.calls.length).toBe(before);
    now += EVM_RPC_CHAIN_CHECK_RETRY_MS;
    expect(await client().blockNumber()).toBe(100);
  });

  it('a node’s own error is final (rpc_error with its revert data); safe falls back to null when the node has no such tag', async () => {
    await expect(client().call({ to: ADDR, data: '0x' })).rejects.toMatchObject({ kind: 'rpc_error', rpcCode: 3, data: '0x08c379a0' });
    expect(await client().safeBlockNumber()).toBe(98);
    chain.supportsSafe = false;
    expect(await client().safeBlockNumber()).toBeNull();
  });

  it('parses receipts with the OP Stack fees (l1Fee, operator fee) and refuses a receipt of another transaction', async () => {
    const { signSponsorTx } = await import('@hana-id/core/evm-sponsor');
    const key = new Uint8Array(32).fill(7);
    const raw = signSponsorTx(key, { type: 'eip1559', chainId: 31337n, nonce: 0n, maxFeePerGas: 2n, maxPriorityFeePerGas: 1n, gas: 21_000n, to: new Uint8Array(20).fill(1), value: 0n, data: new Uint8Array(), accessList: [] });
    const c = client();
    expect(await c.broadcast(raw)).toMatchObject({ kind: 'accepted', byRead: true });
    const [tx] = chain.mine(chain.broadcasts[0]!.tx.from);
    chain.receiptExtras = { l1Fee: '0x64', operatorFeeScalar: '0xf4240', operatorFeeConstant: '0x5' };
    const r = (await client().receipt(tx!.hash))!;
    expect(r).toMatchObject({ status: 1, gasUsed: 21_000n, effectiveGasPrice: 1_000_000_000n, l1Fee: 100n, operatorFee: 21_005n });
    expect(receiptCostWei(r)).toBe(21_000n * 1_000_000_000n + 100n + 21_005n);
    chain.receiptExtras = { transactionHash: `0x${'ab'.repeat(32)}` };
    await expect(client().receipt(tx!.hash)).rejects.toMatchObject({ kind: 'bad_response' });
    chain.receiptExtras = {};
    expect(await client().receipt(`0x${'cd'.repeat(32)}`)).toBeNull();
  });

  it('makes at most maxRequests fetches, then fails as unavailable (and a broadcast is unsent); a body past 2 MiB is abandoned', async () => {
    const c = client({ maxRequests: 3 });
    await c.blockNumber();
    await c.blockNumber();
    await expect(c.blockNumber()).rejects.toMatchObject({ kind: 'unavailable' });
    expect(await c.broadcast('0x02c0')).toEqual({ kind: 'unsent' });
    chain.hugeResponse = 2 * 1024 * 1024 + 10;
    await expect(client().transactionCount(ADDR, 'latest')).rejects.toMatchObject({ kind: 'unavailable' });
  });
});

describe('broadcast', () => {
  const raw = async (nonce = 0n) => {
    const { signSponsorTx } = await import('@hana-id/core/evm-sponsor');
    return signSponsorTx(new Uint8Array(32).fill(9), { type: 'eip1559', chainId: 31337n, nonce, maxFeePerGas: 2n, maxPriorityFeePerGas: 1n, gas: 21_000n, to: new Uint8Array(20).fill(1), value: 0n, data: new Uint8Array(), accessList: [] });
  };

  it('the same raw to the read endpoint, then the fallback when it gives no answer; accepted or already known; the hash is keccak256 of the raw', async () => {
    const r = await raw();
    chain.onSend = (_tx, endpoint) => (endpoint === 0 ? 'network' : undefined);
    const out = await client().broadcast(r);
    // Taken by the fallback, not the trusted read endpoint (D890 review: `byRead` false).
    expect(out).toEqual({ kind: 'accepted', hash: chain.broadcasts[1]!.tx.hash, byRead: false });
    expect(chain.broadcasts.map((b) => [b.endpoint, b.tx.raw])).toEqual([
      [0, r.toLowerCase()],
      [1, r.toLowerCase()],
    ]);
    chain.onSend = undefined;
    expect(await client().broadcast(r)).toMatchObject({ kind: 'accepted' });
    expect(chain.broadcasts.at(-1)!.outcome).toBe('already_known');
  });

  it('rejected only when every endpoint reached refused it definitely; unknown when any gave no definite answer; unsent when none was reached', async () => {
    const r = await raw();
    chain.onSend = () => ({ error: 'insufficient funds for gas * price + value' });
    expect(await client().broadcast(r)).toEqual({ kind: 'rejected', reason: 'insufficient_funds', byRead: 'insufficient_funds' });
    chain.onSend = (_tx, endpoint) => (endpoint === 0 ? { error: 'insufficient funds' } : 'network');
    expect(await client().broadcast(r)).toEqual({ kind: 'unknown' });
    chain.onSend = undefined;
    chain.modes[0] = 'down';
    chain.modes[1] = 'down';
    forgetVerifiedChains();
    expect(await client().broadcast(r)).toEqual({ kind: 'unsent' });
  });

  it('a classified refusal whose text says "limit" is still definite (only unclassified texts can be transient)', async () => {
    const r = await raw();
    for (const [message, reason] of [
      ['exceeds block gas limit', 'gas_limit'],
      ['in-flight transaction limit reached for delegated accounts', 'sender_restricted'],
    ] as const) {
      chain.onSend = () => ({ error: message });
      expect(await client().broadcast(r)).toEqual({ kind: 'rejected', reason, byRead: reason });
    }
    chain.onSend = () => ({ error: 'rate limit exceeded' });
    expect(await client().broadcast(r)).toEqual({ kind: 'unknown' });
  });

  it('classifies the pools\' 7702 texts (go-ethereum and op-geth txpool)', () => {
    expect(classifyRejection('authority already reserved')).toBe('authority_reserved');
    expect(classifyRejection('in-flight transaction limit reached for delegated accounts')).toBe('sender_restricted');
    expect(classifyRejection('gapped-nonce tx from delegated accounts')).toBe('sender_restricted');
    expect(classifyRejection('address already reserved')).toBe('sender_restricted');
    expect(classifyRejection('transaction gas price below minimum')).toBe('underpriced');
    expect(classifyRejection('exceeds maximum per-transaction gas limit')).toBe('gas_limit');
  });

  it('classifies the nodes’ pool messages', () => {
    expect(classifyRejection('nonce too low: next nonce 5, tx nonce 4')).toBe('nonce_too_low');
    expect(classifyRejection('already known')).toBe('already_known');
    expect(classifyRejection('replacement transaction underpriced')).toBe('replacement_underpriced');
    expect(classifyRejection('max fee per gas less than block base fee')).toBe('fee_below_base_fee');
    expect(classifyRejection('transaction underpriced')).toBe('underpriced');
    expect(classifyRejection('intrinsic gas too low')).toBe('gas_limit');
    expect(classifyRejection('something else')).toBeNull();
  });

  it('classifies anvil’s own wording of the same conditions (captured by the anvil lane, D868)', () => {
    expect(classifyRejection('intrinsic gas too high -- tx.gas_limit > env.block.gas_limit')).toBe('gas_limit');
    expect(classifyRejection('Failed to decode transaction')).toBe('invalid_transaction');
    expect(classifyRejection('transaction already imported')).toBe('already_known');
    expect(classifyRejection('Insufficient funds for gas * price + value')).toBe('insufficient_funds');
    expect(classifyRejection('invalid chain id for signer')).toBe('invalid_transaction');
  });

  it('never puts a URL in an error or a log line', async () => {
    const lines: string[] = [];
    for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')));
    const keyed = new EvmMock({ urls: [KEYED, PRIMARY_RPC, FALLBACK_RPC] }).install();
    keyed.modes[0] = 'wrong_chain';
    const c = new SponsorChain(31337, sponsorRpcEndpoints({ EVM_SPONSOR_RPC_31337: KEYED }, chainCfg));
    const err = (await c.blockNumber().then(() => new Error("no error"), (e: unknown) => e)) as Error;
    await c.broadcast(await raw());
    expect(`${err.message} ${String(err.stack)} ${lines.join('\n')}`).not.toMatch(/test\.invalid|SECRET-PROVIDER-KEY/u);
    expect(lines.length).toBeGreaterThan(0);
  });
});

describe('receiptsBatch: one JSON-RPC batch, all or nothing (the API cron’s receipt reads)', () => {
  const H = (i: number): Hex => `0x${i.toString(16).padStart(64, '0')}` as Hex;
  const mined = (hash: string) => ({ transactionHash: hash, status: '0x1', blockNumber: '0x10', gasUsed: '0x5208', effectiveGasPrice: '0x3b9aca00', logs: [] });
  type Entry = { jsonrpc: string; id: number; method: string; params: [string] };
  /** The read endpoint: eth_chainId for this chain, and `answer` for each batch (its HTTP status `status`). */
  function endpoint(answer: (reqs: Entry[]) => unknown, status = 200): { batches: Entry[][]; urls: string[] } {
    const batches: Entry[][] = [];
    const urls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      urls.push(input instanceof Request ? input.url : String(input));
      const body = JSON.parse(String(init!.body)) as Entry | Entry[];
      if (!Array.isArray(body)) return Response.json({ jsonrpc: '2.0', id: body.id, result: '0x7a69' });
      batches.push(body);
      return new Response(JSON.stringify(answer(body)), { status, headers: { 'content-type': 'application/json' } });
    });
    return { batches, urls };
  }
  const ok = (reqs: Entry[], minedHash?: string) => reqs.map((r) => ({ jsonrpc: '2.0', id: r.id, result: r.params[0] === minedHash ? mined(r.params[0]) : null }));
  beforeEach(() => {
    evmReceiptBatch.gapMs = 0;
  });
  afterEach(() => {
    evmReceiptBatch.gapMs = 1_000;
  });

  it('asks every hash in one fetch to the read endpoint, charged once, and answers in the order asked (ids in any order)', async () => {
    const hashes = Array.from({ length: 20 }, (_, i) => H(i + 1));
    const e = endpoint((reqs) => ok(reqs, H(7)).reverse());
    const budget = new CallBudget(3);
    const c = new SponsorChain(31337, sponsorRpcEndpoints({}, chainCfg), { timeoutMs: 200, budget });
    const got = await c.receiptsBatch(hashes);
    expect(e.batches).toHaveLength(1);
    expect(e.batches[0]!.map((r) => [r.method, r.params[0]])).toEqual(hashes.map((h) => ['eth_getTransactionReceipt', h]));
    expect(e.urls.every((u) => u === PRIMARY_RPC)).toBe(true);
    // The chain-ID check and the batch: two fetches, two calls of the budget.
    expect(budget.used).toBe(2);
    expect(got.map((r) => (r ? r.transactionHash : null))).toEqual(hashes.map((h) => (h === H(7) ? H(7) : null)));
    // More than evmReceiptBatch.size is refused before anything is sent.
    await expect(c.receiptsBatch(Array.from({ length: evmReceiptBatch.size + 1 }, (_, i) => H(i + 1)))).rejects.toThrow('too many');
    expect(e.batches).toHaveLength(1);
  });

  it('any partial or malformed answer throws (never "no receipt"): a missing, extra, repeated or unknown entry, an error entry, a wrong hash, not an array, HTTP 400', async () => {
    const hashes = [H(1), H(2), H(3)];
    const cases: [string, (reqs: Entry[]) => unknown, number?][] = [
      ['an entry missing', (reqs) => ok(reqs).slice(1)],
      ['an extra entry', (reqs) => [...ok(reqs), { jsonrpc: '2.0', id: 999, result: null }]],
      ['a repeated id', (reqs) => ok(reqs).map((x, i) => (i === 2 ? { ...x, id: reqs[0]!.id } : x))],
      ['an unknown id', (reqs) => ok(reqs).map((x, i) => (i === 1 ? { ...x, id: 999 } : x))],
      ['a provider’s per-second limit on one entry', (reqs) => ok(reqs).map((x, i) => (i === 2 ? { jsonrpc: '2.0', id: x.id, error: { code: -32007, message: '25/second request limit reached' } } : x))],
      ['an entry with no result', (reqs) => ok(reqs).map((x, i) => (i === 0 ? { jsonrpc: '2.0', id: x.id } : x))],
      ['a receipt of another transaction', (reqs) => ok(reqs).map((x, i) => (i === 0 ? { ...x, result: mined(H(9)) } : x))],
      ['not jsonrpc 2.0', (reqs) => ok(reqs).map((x) => ({ ...x, jsonrpc: '1.0' }))],
      ['one object, not an array', (reqs) => ({ jsonrpc: '2.0', id: reqs[0]!.id, result: null })],
      ['a string id', (reqs) => ok(reqs).map((x, i) => (i === 1 ? { ...x, id: String(x.id) } : x))],
      ['not JSON', () => 'nope'],
      ['dRPC’s free plan (HTTP 400)', (reqs) => reqs.map((r) => ({ jsonrpc: '2.0', id: r.id, error: { message: 'Batch of more than 3 requests are not allowed on free plan' } })), 400],
    ];
    for (const [what, answer, status] of cases) {
      forgetVerifiedChains();
      endpoint(answer, status ?? 200);
      await expect(client().receiptsBatch(hashes), what).rejects.toBeInstanceOf(EvmRpcError);
      vi.mocked(globalThis.fetch).mockRestore();
    }
  });

  it('an entry with `error: null` and `result: null` is "no receipt" (as for one request); a body over 2 MiB is abandoned', async () => {
    endpoint((reqs) => reqs.map((r) => ({ jsonrpc: '2.0', id: r.id, error: null, result: null })));
    expect(await client().receiptsBatch([H(1), H(2)])).toEqual([null, null]);
    vi.mocked(globalThis.fetch).mockRestore();
    endpoint((reqs) => [...ok(reqs), { jsonrpc: '2.0', id: 0, result: 'x'.repeat(2 * 1024 * 1024 + 1) }]);
    await expect(client().receiptsBatch([H(1)])).rejects.toMatchObject({ kind: 'unavailable' });
  });

  it('waits evmReceiptBatch.gapMs from the end of the last batch to one read endpoint before the next starts, from any client of the isolate, after a failed one too', { retry: 0 }, async () => {
    // Fake clocks (D985 rule: exact, not wall-clock slack): each batch takes 40 ms, the gap is 150 ms.
    vi.mocked(Date.now).mockRestore();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      evmReceiptBatch.gapMs = 150;
      let n = 0;
      const spans: [number, number][] = [];
      const batches: Entry[][] = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init!.body)) as Entry | Entry[];
        if (!Array.isArray(body)) return Response.json({ jsonrpc: '2.0', id: body.id, result: '0x7a69' });
        batches.push(body);
        const start = Date.now();
        await new Promise((r) => setTimeout(r, 40));
        spans.push([start, Date.now()]);
        // The first answer is partial (a provider's per-second limit): it throws, and the gap still holds after it.
        return Response.json(++n === 1 ? ok(body).slice(1) : ok(body));
      });
      const run = (async () => {
        await expect(client().receiptsBatch([H(1), H(2)])).rejects.toBeInstanceOf(EvmRpcError);
        // A new client (the reconciler builds one per row), then two at once: each waits its turn.
        await client().receiptsBatch([H(3)]);
        await Promise.all([client().receiptsBatch([H(4)]), client().receiptsBatch([H(5)])]);
      })();
      await vi.runAllTimersAsync();
      await run;
      expect(batches).toHaveLength(4);
      // Each batch starts exactly gapMs after the one before it ended (never while it is in flight).
      for (let i = 1; i < spans.length; i++) expect(spans[i]![0] - spans[i - 1]![1], `batch ${i + 1}`).toBe(150);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a batch whose end never runs holds its endpoint only until its timeout and the gap have passed', { retry: 0 }, async () => {
    vi.mocked(Date.now).mockRestore();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      evmReceiptBatch.gapMs = 150;
      const starts: number[] = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init!.body)) as Entry | Entry[];
        if (!Array.isArray(body)) return Response.json({ jsonrpc: '2.0', id: body.id, result: '0x7a69' });
        starts.push(Date.now());
        // The first batch never answers (its request was cut off: its finally never runs).
        if (starts.length === 1) return new Promise<Response>(() => undefined);
        return Response.json(ok(body));
      });
      void client().receiptsBatch([H(1)]);
      const second = client().receiptsBatch([H(2)]);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await second).toEqual([null]);
      // The client's timeout is 200 ms.
      expect(starts).toHaveLength(2);
      expect(starts[1]! - starts[0]!).toBe(200 + 150);
    } finally {
      vi.useRealTimers();
    }
  });
});
