// A failed two-provider read made once more after a short pause (src/path-check.ts `retryAfterPause`, 2026-12-15: a
// passkey sign-in on sandbox-dev said `chain_unreadable` after one provider's per-IP limit answered HTTP 429), and what
// counts as a failed read (src/near-call.ts `NearMalformedAnswer`, `independentViewValue`).
import { describe, expect, it } from 'vitest';
import { nearReader } from '../src/auth/near-rpc.ts';
import { NEAR_RPC_TIMEOUT_MS, NearMalformedAnswer, independentViewValue } from '../src/near-call.ts';
import { type IndependentViews, VIEW_RETRY_JITTER_MS, VIEW_RETRY_MIN_MS, VIEW_RETRY_PAUSE_MS, type ViewRead, type ViewReadOptions, retryAfterPause } from '../src/path-check.ts';
import { NearView } from '../src/vault/near.ts';
import { retriedViews } from '../src/vault/login.ts';
import { readPasskeySettings } from '../src/vault/passkey.ts';

/** A fake clock and timers: a timer fires on the next real tick, and moves the clock to its time. */
function clock() {
  const c = {
    t: 0,
    armed: [] as number[],
    timers: {
      setTimeout: (fn: () => void, ms: number): unknown => {
        c.armed.push(ms);
        const at = c.t + ms;
        return globalThis.setTimeout(() => {
          c.t = Math.max(c.t, at);
          fn();
        }, 0);
      },
      clearTimeout: (h: unknown) => globalThis.clearTimeout(h as ReturnType<typeof globalThis.setTimeout>),
    },
    now: () => c.t,
  };
  return c;
}

type Step = 'ok' | 'fail' | 'malformed' | 'hang' | { slow: number; then: 'ok' | 'fail' };

/** A provider whose reads go as `steps` says, in order (the last repeats); every request recorded with its options. */
function provider(c: ReturnType<typeof clock>, steps: Step[], answer: unknown = 'answer') {
  const calls: (ViewReadOptions | undefined)[] = [];
  const read: ViewRead = async (_m, _a, o) => {
    calls.push(o);
    const step = steps[Math.min(calls.length - 1, steps.length - 1)]!;
    if (step === 'ok') return answer;
    if (step === 'fail') throw new Error('NEAR RPC HTTP 429');
    if (step === 'malformed') throw new NearMalformedAnswer('NEAR RPC: malformed response');
    if (step === 'hang') return new Promise(() => undefined);
    c.t += step.slow;
    if (step.then === 'fail') throw new Error('NEAR RPC: no answer in time');
    return answer;
  };
  return { read, calls };
}

const views = (p: ViewRead, s: ViewRead): IndependentViews => ({ primary: p, second: s });

describe('retryAfterPause', { retry: 0 }, () => {
  it('a failed read (a 429) then an answer: the answer, from the same provider, after a pause with jitter', async () => {
    for (const r of [0, 0.5, 0.9999]) {
      const c = clock();
      const p = provider(c, ['fail', 'ok'], 'from primary');
      const s = provider(c, ['ok'], 'from second');
      const v = retryAfterPause(views(p.read, s.read), { timers: c.timers, now: c.now, random: () => r });
      expect(await v.primary('get_passkey', {})).toBe('from primary');
      expect(p.calls.length).toBe(2);
      // The other provider is never asked in its place.
      expect(s.calls.length).toBe(0);
      const pause = c.armed[0]!;
      expect(pause).toBeGreaterThanOrEqual(VIEW_RETRY_PAUSE_MS);
      expect(pause).toBeLessThan(VIEW_RETRY_PAUSE_MS + VIEW_RETRY_JITTER_MS);
      // The retry gets only what is left of the read's time.
      expect(p.calls[1]!.timeoutMs).toBe(NEAR_RPC_TIMEOUT_MS - pause);
    }
  });

  it('a read that fails twice fails: exactly one more request, never a third', async () => {
    const c = clock();
    const p = provider(c, ['fail']);
    const v = retryAfterPause(views(p.read, p.read), { timers: c.timers, now: c.now });
    await expect(v.second('get_passkey', {})).rejects.toThrow('429');
    expect(p.calls.length).toBe(2);
  });

  it('an answer is never made again, whatever it says; nor a malformed answer', async () => {
    const c = clock();
    const odd = provider(c, ['ok'], { not: 'what the other says' });
    const v = retryAfterPause(views(odd.read, odd.read), { timers: c.timers, now: c.now });
    expect(await v.primary('get_passkey', {})).toEqual({ not: 'what the other says' });
    expect(odd.calls.length).toBe(1);
    const bad = provider(c, ['malformed', 'ok']);
    const w = retryAfterPause(views(bad.read, bad.read), { timers: c.timers, now: c.now });
    await expect(w.primary('get_passkey', {})).rejects.toBeInstanceOf(NearMalformedAnswer);
    expect(bad.calls.length).toBe(1);
  });

  it('nothing is made again once the sign-in ended (before the failure, or during the pause)', async () => {
    const c = clock();
    const p = provider(c, ['fail', 'ok']);
    const ended = new AbortController();
    ended.abort();
    await expect(retryAfterPause(views(p.read, p.read), { timers: c.timers, now: c.now, signal: ended.signal }).primary('m', {})).rejects.toThrow('429');
    expect(p.calls.length).toBe(1);
    const q = provider(c, ['fail', 'ok']);
    const during = new AbortController();
    // The pause never ends by itself: only the sign-in's end does, and then nothing is asked again.
    const stuck = { setTimeout: (): unknown => (queueMicrotask(() => during.abort()), 0), clearTimeout: () => undefined };
    await expect(retryAfterPause(views(q.read, q.read), { timers: stuck, now: c.now, signal: during.signal }).primary('m', {})).rejects.toThrow('429');
    expect(q.calls.length).toBe(1);
  });

  it('the time bound holds: a read that used its time is not made again, and a retry is cut at the time left', async () => {
    // A timeout (the request's own 8 s): nothing is left for a retry.
    const c = clock();
    const late = provider(c, [{ slow: NEAR_RPC_TIMEOUT_MS, then: 'fail' }, 'ok']);
    await expect(retryAfterPause(views(late.read, late.read), { timers: c.timers, now: c.now }).primary('m', {})).rejects.toThrow('no answer');
    expect(late.calls.length).toBe(1);
    // A failure that leaves less than the pause and VIEW_RETRY_MIN_MS: not made again.
    const d = clock();
    const nearly = provider(d, [{ slow: NEAR_RPC_TIMEOUT_MS - VIEW_RETRY_PAUSE_MS - VIEW_RETRY_MIN_MS + 1, then: 'fail' }, 'ok']);
    await expect(retryAfterPause(views(nearly.read, nearly.read), { timers: d.timers, now: d.now, random: () => 0 }).primary('m', {})).rejects.toThrow();
    expect(nearly.calls.length).toBe(1);
    // A retry that hangs (a provider ignoring its limit) is cut here, inside the read's whole bound.
    const e = clock();
    const hang = provider(e, [{ slow: 500, then: 'fail' }, 'hang']);
    await expect(retryAfterPause(views(hang.read, hang.read), { timers: e.timers, now: e.now, random: () => 0 }).primary('m', {})).rejects.toThrow('no answer in time');
    expect(hang.calls.length).toBe(2);
    expect(hang.calls[1]!.timeoutMs).toBe(NEAR_RPC_TIMEOUT_MS - 500 - VIEW_RETRY_PAUSE_MS);
    expect(e.t).toBeLessThanOrEqual(NEAR_RPC_TIMEOUT_MS);
  });

  it('the time left is measured again after the pause: a pause stretched by a throttled timer (a hidden tab) leaves no retry', async () => {
    const c = clock();
    const p = provider(c, ['fail', 'ok']);
    // The pause fires seven seconds late.
    const throttled = { setTimeout: (fn: () => void, ms: number) => c.timers.setTimeout(fn, ms + 7_000), clearTimeout: c.timers.clearTimeout };
    await expect(retryAfterPause(views(p.read, p.read), { timers: throttled, now: c.now, random: () => 0 }).primary('m', {})).rejects.toThrow('429');
    expect(p.calls.length).toBe(1);
    expect(c.t).toBeLessThanOrEqual(NEAR_RPC_TIMEOUT_MS);
    // Stretched, but with enough left: the retry gets only what is really left.
    const d = clock();
    const q = provider(d, ['fail', 'ok']);
    const late = { setTimeout: (fn: () => void, ms: number) => d.timers.setTimeout(fn, ms + 3_000), clearTimeout: d.timers.clearTimeout };
    expect(await retryAfterPause(views(q.read, q.read), { timers: late, now: d.now, random: () => 0 }).primary('m', {})).toBe('answer');
    expect(q.calls[1]!.timeoutMs).toBe(NEAR_RPC_TIMEOUT_MS - VIEW_RETRY_PAUSE_MS - 3_000);
  });

  it('retries of one burst are spread over more than a second, and always leave the retry its least time', () => {
    const pauses = [0, 0.25, 0.5, 0.75, 0.9999].map((r) => VIEW_RETRY_PAUSE_MS + Math.floor(r * VIEW_RETRY_JITTER_MS));
    expect(Math.max(...pauses) - Math.min(...pauses)).toBeGreaterThanOrEqual(1_000);
    expect(VIEW_RETRY_PAUSE_MS + VIEW_RETRY_JITTER_MS + VIEW_RETRY_MIN_MS).toBeLessThan(NEAR_RPC_TIMEOUT_MS);
  });

  it('a shorter bound (a reader built with a shorter limit) is the bound', async () => {
    const c = clock();
    const p = provider(c, ['fail', 'ok']);
    await expect(retryAfterPause(views(p.read, p.read), { timers: c.timers, now: c.now, boundMs: VIEW_RETRY_PAUSE_MS + VIEW_RETRY_MIN_MS - 1, random: () => 0 }).primary('m', {})).rejects.toThrow('429');
    expect(p.calls.length).toBe(1);
    const q = provider(c, ['fail', 'ok']);
    expect(await retryAfterPause(views(q.read, q.read), { timers: c.timers, now: c.now, boundMs: 3_000, random: () => 0 }).primary('m', {})).toBe('answer');
    expect(q.calls[1]!.timeoutMs).toBe(3_000 - VIEW_RETRY_PAUSE_MS);
  });

  it('no second provider stays no second provider', () => {
    expect(retryAfterPause(null)).toBeNull();
  });
});

describe('the passkey settings over retried reads: the two-provider rule is as strong as before', { retry: 0 }, () => {
  const SCOPE = 's1';
  const config = { origins: [['id.example', 'https://id.example']], pending_origins: [] };
  /** A provider answering the settings views; `steps` per method. */
  function chain(c: ReturnType<typeof clock>, steps: Partial<Record<string, Step[]>>, lie: Partial<Record<string, unknown>> = {}) {
    const calls: string[] = [];
    const read: ViewRead = async (method) => {
      calls.push(method);
      const list = steps[method] ?? ['ok'];
      const n = calls.filter((m) => m === method).length;
      const step = list[Math.min(n - 1, list.length - 1)]!;
      if (step === 'fail') throw new Error('NEAR RPC HTTP 429');
      if (step === 'malformed') throw new NearMalformedAnswer('x');
      if (method in lie) return lie[method];
      return method === 'get_passkey_config' ? config : SCOPE;
    };
    return { read, calls };
  }
  const read = (c: ReturnType<typeof clock>, p: ViewRead, s: ViewRead) => readPasskeySettings(retryAfterPause(views(p, s), { timers: c.timers, now: c.now }), SCOPE, () => 0).then((r) => r, (e: { code?: string }) => e.code);

  it('a 429 then an answer passes', async () => {
    const c = clock();
    const p = chain(c, { get_passkey_config: ['fail', 'ok'], scope_for_client: ['fail', 'ok'] });
    const s = chain(c, {});
    expect(await read(c, p.read, s.read)).toEqual({ origins: [{ rpId: 'id.example', origin: 'https://id.example' }] });
    expect(p.calls.length).toBe(4);
    expect(s.calls.length).toBe(2);
  });

  it('a 429 twice is still chain_unreadable', async () => {
    const c = clock();
    const p = chain(c, { get_passkey_config: ['fail'] });
    expect(await read(c, p.read, chain(c, {}).read)).toBe('chain_unreadable');
    expect(p.calls.filter((m) => m === 'get_passkey_config').length).toBe(2);
  });

  it('a disagreement is never made again into a pass, even beside a failed read', async () => {
    const c = clock();
    const p = chain(c, {});
    const s = chain(c, { get_passkey_config: ['fail', 'ok'] }, { get_passkey_config: { origins: [['evil.example', 'https://evil.example']], pending_origins: [] } });
    expect(await read(c, p.read, s.read)).toBe('providers_disagree');
    expect(p.calls.filter((m) => m === 'get_passkey_config').length).toBe(1);
    // The other provider answered (after its own retry): its answer is judged, never asked again.
    expect(s.calls.filter((m) => m === 'get_passkey_config').length).toBe(2);
    const t = chain(c, {}, { scope_for_client: 'other-scope' });
    expect(await read(c, p.read, t.read)).toBe('providers_disagree');
    expect(t.calls.filter((m) => m === 'scope_for_client').length).toBe(1);
  });

  it('a malformed answer, or a shape the parser refuses, is not made again', async () => {
    const c = clock();
    const p = chain(c, { get_passkey_config: ['malformed', 'ok'] });
    expect(await read(c, p.read, chain(c, {}).read)).toBe('chain_unreadable');
    expect(p.calls.filter((m) => m === 'get_passkey_config').length).toBe(1);
    const q = chain(c, {}, { get_passkey_config: { origins: 'not a list' } });
    expect(await read(c, q.read, chain(c, {}).read)).toBe('chain_unreadable');
    expect(q.calls.filter((m) => m === 'get_passkey_config').length).toBe(1);
  });

  it('one provider failing twice never lets the other decide alone', async () => {
    const c = clock();
    const s = chain(c, { get_passkey_config: ['fail'], scope_for_client: ['fail'] });
    expect(await read(c, chain(c, {}).read, s.read)).toBe('chain_unreadable');
  });
});

describe('what a view read alone counts as failed (retried) or malformed (not)', () => {
  const PRIMARY = 'https://rpc.primary.test';
  const FALLBACK = 'https://rpc.fallback.test';
  const ENDS = { rpc: PRIMARY, rpcFallback: FALLBACK };
  const answering = (status: number, body: string) => (async () => new Response(body, { status, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
  const bytes = (v: unknown) => Array.from(new TextEncoder().encode(JSON.stringify(v)));

  it('independentViewValue: an error answer fails; no result bytes, or bytes that are not JSON, are malformed', () => {
    expect(independentViewValue({ result: { result: bytes({ a: 1 }) } }, 'm')).toEqual({ a: 1 });
    // `"error": null` is no error: the result is the answer.
    expect(independentViewValue({ error: null, result: { result: bytes({ a: 1 }) } }, 'm')).toEqual({ a: 1 });
    expect(() => independentViewValue({ error: null, result: {} }, 'm')).toThrow(NearMalformedAnswer);
    expect(() => independentViewValue({ error: { name: 'INTERNAL_ERROR' } }, 'm')).toThrow(Error);
    expect(() => independentViewValue({ error: { name: 'INTERNAL_ERROR' } }, 'm')).not.toThrow(NearMalformedAnswer);
    expect(() => independentViewValue({ result: {} }, 'm')).toThrow(NearMalformedAnswer);
    expect(() => independentViewValue({ result: { result: [300] } }, 'm')).toThrow(NearMalformedAnswer);
    expect(() => independentViewValue({ result: { result: Array.from(new TextEncoder().encode('{not json')) } }, 'm')).toThrow(NearMalformedAnswer);
  });

  it('both readers: an HTTP 429 or 503 is a failed read; a body that is not JSON or not an object is malformed', async () => {
    for (const make of [(f: typeof fetch) => new NearView(ENDS, 's', 'r', f).independent()!, (f: typeof fetch) => nearReader(ENDS, f).independent('s')!]) {
      for (const status of [429, 503]) {
        const e = await make(answering(status, '{}')).primary('m', {}).catch((x: unknown) => x);
        expect(e).toBeInstanceOf(Error);
        expect(e).not.toBeInstanceOf(NearMalformedAnswer);
      }
      expect(await make(answering(200, '<html>')).primary('m', {}).catch((x: unknown) => x)).toBeInstanceOf(NearMalformedAnswer);
      expect(await make(answering(200, '[1]')).primary('m', {}).catch((x: unknown) => x)).toBeInstanceOf(NearMalformedAnswer);
      expect(await make(answering(200, JSON.stringify({ result: { result: bytes('ok') } }))).second('m', {})).toBe('ok');
    }
  });

  it('the vault’s retried views take the NearView’s own limit as their bound when it is shorter', async () => {
    let n = 0;
    const flaky = (async () => {
      n += 1;
      return n % 2 === 1 ? new Response('{}', { status: 429 }) : new Response(JSON.stringify({ result: { result: bytes('ok') } }), { status: 200 });
    }) as unknown as typeof fetch;
    const c = clock();
    const ctx = (near: NearView) => ({ near, timers: c.timers, perfNow: c.now });
    expect(new NearView(ENDS, 's', 'r', flaky).viewTimeoutMs).toBe(NEAR_RPC_TIMEOUT_MS);
    // A NearView whose limit leaves no room for a pause and a retry: not made again.
    const short = new NearView(ENDS, 's', 'r', flaky, VIEW_RETRY_PAUSE_MS + VIEW_RETRY_MIN_MS - 1);
    expect(short.viewTimeoutMs).toBe(VIEW_RETRY_PAUSE_MS + VIEW_RETRY_MIN_MS - 1);
    n = 0;
    await expect(retriedViews(ctx(short), new AbortController().signal)!.primary('m', {})).rejects.toThrow('429');
    expect(n).toBe(1);
    n = 0;
    expect(await retriedViews(ctx(new NearView(ENDS, 's', 'r', flaky)), new AbortController().signal)!.primary('m', {})).toBe('ok');
    expect(n).toBe(2);
  });

  it('a view read takes a shorter limit for its retry, never a longer one', async () => {
    const hang = (async (_i: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))) as typeof fetch;
    for (const pair of [new NearView(ENDS, 's', 'r', hang).independent()!, nearReader(ENDS, hang).independent('s')!]) {
      const began = performance.now();
      await expect(pair.primary('m', {}, { timeoutMs: 30 })).rejects.toThrow();
      expect(performance.now() - began).toBeLessThan(NEAR_RPC_TIMEOUT_MS / 2);
    }
  });
});
