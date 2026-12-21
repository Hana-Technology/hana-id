import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { Budget } from '../budget.ts';
import { hostOf, LIMIT_ERROR_RE, RequestLedger, type LedgerContext, type LedgerRequest } from '../ledger.ts';

function fakeRequest(url: string, res: { status: number; type?: string; body?: string } | null, failure: string | null = null): LedgerRequest {
  return {
    url: () => url,
    failure: () => (failure ? { errorText: failure } : null),
    response: async () => (res ? { status: () => res.status, headerValue: async (n: string) => (n === 'content-type' ? (res.type ?? null) : null), text: async () => res.body ?? '' } : null),
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('the request ledger', () => {
  it('counts by host with statuses and timings, keeping no path, query, header or body', async () => {
    let now = 1_000;
    const ledger = new RequestLedger({ now: () => now });
    const ctx = new EventEmitter();
    ledger.attach(ctx as unknown as LedgerContext);
    const a = fakeRequest('https://vault.ours.test/v1/unlock?token=SECRET#frag', { status: 200 });
    const b = fakeRequest('https://vault.ours.test/other', { status: 500 });
    const c = fakeRequest('https://sep-two.test/', null, 'net::ERR_TIMED_OUT');
    ctx.emit('request', a);
    ctx.emit('request', b);
    ctx.emit('request', c);
    now = 1_250;
    ctx.emit('requestfinished', a);
    ctx.emit('requestfailed', c);
    now = 1_400;
    ctx.emit('requestfinished', b);
    await flush();
    const hosts = ledger.hosts();
    expect(hosts).toEqual([
      { host: 'sep-two.test', requests: 1, statuses: {}, failures: { 'net::ERR_TIMED_OUT': 1 }, limitErrors: 0, totalMs: 250, maxMs: 250 },
      { host: 'vault.ours.test', requests: 2, statuses: { '200': 1, '500': 1 }, failures: {}, limitErrors: 0, totalMs: 650, maxMs: 400 },
    ]);
    expect(JSON.stringify(hosts)).not.toMatch(/SECRET|unlock|frag|other/u);
  });

  it('a request reported failed after its answer came (a 429 whose body the page cancelled) counts as that answer, and refuses the host', async () => {
    const budget = new Budget(new Map([['sep-one.test', 10]]));
    const ledger = new RequestLedger({ sink: budget, inspectHosts: new Set(['sep-one.test']) });
    const ctx = new EventEmitter();
    ledger.attach(ctx as unknown as LedgerContext);
    const cancelled = fakeRequest('https://sep-one.test/', { status: 429 }, 'net::ERR_ABORTED');
    const m = ledger.mark();
    ctx.emit('request', cancelled);
    ctx.emit('requestfailed', cancelled);
    await flush();
    expect(m.responses()).toEqual([{ host: 'sep-one.test', status: 429, limitError: false }]);
    expect(m.failures()).toEqual([]);
    expect(budget.refusedOf('sep-one.test')).toBe('HTTP 429');
  });

  it('a 200 that then failed (reset mid-body, or the page’s own time limit after the headers) stays a failure, not an answer', async () => {
    const budget = new Budget(new Map([['sep-one.test', 10]]));
    const ledger = new RequestLedger({ sink: budget, inspectHosts: new Set(['sep-one.test']) });
    const ctx = new EventEmitter();
    ledger.attach(ctx as unknown as LedgerContext);
    const reset = fakeRequest('https://sep-one.test/', { status: 200 }, 'net::ERR_INCOMPLETE_CHUNKED_ENCODING');
    const aborted = fakeRequest('https://sep-one.test/', { status: 200 }, 'net::ERR_ABORTED');
    const m = ledger.mark();
    for (const r of [reset, aborted]) {
      ctx.emit('request', r);
      ctx.emit('requestfailed', r);
    }
    await flush();
    expect(m.responses()).toEqual([]);
    expect(m.failures()).toEqual([
      { host: 'sep-one.test', timedOut: false, cors: false },
      { host: 'sep-one.test', timedOut: false, cors: false },
    ]);
    expect(budget.refusedOf('sep-one.test')).toBeNull();
  });

  it('skips what is not an http(s) request', () => {
    const ledger = new RequestLedger();
    expect(ledger.started({}, 'data:text/plain,hi')).toBe(false);
    expect(ledger.started({}, 'blob:https://x.test/1')).toBe(false);
    expect(hostOf('not a url')).toBeNull();
    expect(ledger.hosts()).toEqual([]);
  });

  it('feeds the budget live and refuses a provider on 429, 403 or a limit error in its JSON', async () => {
    const budget = new Budget(new Map([['sep-two.test', 10], ['base-one.test', 10], ['near-one.test', 10]]));
    const ledger = new RequestLedger({ sink: budget, inspectHosts: new Set(['sep-two.test', 'base-one.test', 'near-one.test']) });
    const ctx = new EventEmitter();
    ledger.attach(ctx as unknown as LedgerContext);
    const reqs = [
      fakeRequest('https://sep-two.test/', { status: 429 }),
      fakeRequest('https://base-one.test/', { status: 200, type: 'application/json', body: '{"error":{"message":"Rate limit reached for this IP"}}' }),
      fakeRequest('https://near-one.test/', { status: 200, type: 'application/json', body: '{"result":{"error":"gas limit exceeded"}}' }),
    ];
    for (const r of reqs) ctx.emit('request', r);
    expect(budget.spentOf('sep-two.test')).toBe(1);
    for (const r of reqs) ctx.emit('requestfinished', r);
    await flush();
    await flush();
    expect(budget.refusedOf('sep-two.test')).toBe('HTTP 429');
    expect(budget.refusedOf('base-one.test')).toBe('a limit error');
    expect(budget.refusedOf('near-one.test')).toBeNull();
    expect(ledger.hosts().find((h) => h.host === 'base-one.test')?.limitErrors).toBe(1);
  });

  it('a 403 from a host that is not inspected (ours) does not refuse it', () => {
    const budget = new Budget(new Map());
    const ledger = new RequestLedger({ sink: budget });
    const r = {};
    ledger.started(r, 'https://auth.ours.test/x');
    ledger.answered(r, 403);
    expect(budget.refusedOf('auth.ours.test')).toBeNull();
  });

  it('a mark sees only what came after it', () => {
    const ledger = new RequestLedger();
    const one = {};
    ledger.started(one, 'https://a.test/');
    ledger.answered(one, 200);
    const mark = ledger.mark();
    const two = {};
    const three = {};
    ledger.started(two, 'https://b.test/');
    ledger.answered(two, 502);
    ledger.started(three, 'https://c.test/');
    ledger.failed(three, 'net::ERR_FAILED (CORS)');
    expect(mark.responses()).toEqual([{ host: 'b.test', status: 502, limitError: false }]);
    expect(mark.failures()).toEqual([{ host: 'c.test', timedOut: false, cors: true }]);
  });

  it('the limit pattern names provider limits, not a call\'s own gas limit', () => {
    for (const t of ['Too Many Requests', 'daily quota used', 'rate-limited', 'request limit for free tier', 'credits exhausted']) expect(LIMIT_ERROR_RE.test(t), t).toBe(true);
    for (const t of ['gas limit exceeded', 'execution reverted', 'out of gas']) expect(LIMIT_ERROR_RE.test(t), t).toBe(false);
  });

  it('never reads the answer of a host that is not inspected (ours), even a JSON 200', async () => {
    let reads = 0;
    const ledger = new RequestLedger({ sink: new Budget(new Map()), inspectHosts: new Set(['sep-two.test']) });
    const ctx = new EventEmitter();
    ledger.attach(ctx as unknown as LedgerContext);
    const req: LedgerRequest = {
      url: () => 'https://vault.ours.test/v1/unlock',
      failure: () => null,
      response: async () => ({ status: () => 200, headerValue: async () => 'application/json', text: async () => (reads++, '{"error":"rate limit"}') }),
    };
    ctx.emit('request', req);
    ctx.emit('requestfinished', req);
    await flush();
    await flush();
    expect(reads).toBe(0);
    expect(ledger.hosts()[0]?.limitErrors).toBe(0);
  });

  it('a provider 403 is a refusal: the budget stops that host', async () => {
    const budget = new Budget(new Map([['sep-two.test', 10]]));
    const ledger = new RequestLedger({ sink: budget, inspectHosts: new Set(['sep-two.test']) });
    const ctx = new EventEmitter();
    ledger.attach(ctx as unknown as LedgerContext);
    const req = fakeRequest('https://sep-two.test/', { status: 403 });
    ctx.emit('request', req);
    ctx.emit('requestfinished', req);
    await flush();
    expect(budget.refusedOf('sep-two.test')).toBe('HTTP 403');
    expect(budget.deny({ 'sep-two.test': 1 })).toMatchObject({ why: 'refused' });
    expect(budget.take('sep-two.test')).toBe(false);
  });
});
