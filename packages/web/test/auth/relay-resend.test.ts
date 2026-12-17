// D1118 Part B: authApi.writeRelay sends a write that got no HTTP answer once more, the same body, after 1 s. An HTTP
// answer is never sent again. After a first send with no answer, `relay_used` on the second counts as written; on a
// first send it is still an error.
import { ApiError } from '@hana-id/core';
import { describe, expect, it, vi } from 'vitest';
import { RELAY_RESEND_WAIT_MS, authApi } from '../../src/auth/api.ts';

const API = 'https://api.test';
const SLOT = 'a'.repeat(43);
const value = { iv: 'A'.repeat(16), ct: 'B'.repeat(24) };

type Answer = Response | 'reject';
const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const used = (): Response => json(409, { error: 'This relay slot was already written', code: 'relay_used' });
const ok = (): Response => new Response(null, { status: 204 });

/** A fetch answering each send in turn; records each send's body and headers, and the waits. */
function harness(...answers: Answer[]) {
  const sends: { body: string; id: string | null; keepalive: boolean }[] = [];
  const waits: number[] = [];
  const fetchFn = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    sends.push({ body: String(init?.body), id: new Headers(init?.headers).get('x-hana-relay-id'), keepalive: init?.keepalive === true });
    const a = answers.shift();
    if (a === undefined) throw new Error('unexpected send');
    if (a === 'reject') throw new TypeError('Failed to fetch');
    return a;
  }) as unknown as typeof fetch;
  const wait = vi.fn(async (ms: number) => {
    waits.push(ms);
  });
  return { api: authApi(API, fetchFn, wait), sends, waits };
}

const BODY = JSON.stringify(value);

describe('writeRelay: one resend when there is no HTTP answer (D1118)', () => {
  it('waits 1 s', () => {
    expect(RELAY_RESEND_WAIT_MS).toBe(1000);
  });

  it('no answer, then 204: resolves after two sends of the same body to the same slot, 1 s apart', async () => {
    const h = harness('reject', ok());
    await expect(h.api.writeRelay(SLOT, value)).resolves.toBeUndefined();
    expect(h.sends).toEqual([
      { body: BODY, id: SLOT, keepalive: true },
      { body: BODY, id: SLOT, keepalive: true },
    ]);
    expect(h.waits).toEqual([1000]);
  });

  it('no answer twice: rejects with the network error, after two sends (no third)', async () => {
    const h = harness('reject', 'reject');
    await expect(h.api.writeRelay(SLOT, value)).rejects.toThrow(TypeError);
    expect(h.sends).toHaveLength(2);
  });

  it('no answer, then 409 relay_used: counts as written (the first send reached the API, its answer was lost)', async () => {
    const h = harness('reject', used());
    await expect(h.api.writeRelay(SLOT, value)).resolves.toBeUndefined();
    expect(h.sends.map((s) => s.body)).toEqual([BODY, BODY]);
  });

  it('409 relay_used on the first send: still an error, and nothing is sent again', async () => {
    const h = harness(used());
    const err = await h.api.writeRelay(SLOT, value).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe('relay_used');
    expect(h.sends).toHaveLength(1);
    expect(h.waits).toEqual([]);
  });

  it('no answer, then another 409 or another error: still an error (only relay_used after no answer counts)', async () => {
    for (const second of [json(409, { error: 'x', code: 'conflict' }), json(400, { error: 'x', code: 'relay_used' }), json(503, { error: 'x', code: 'unavailable' })]) {
      const h = harness('reject', second);
      await expect(h.api.writeRelay(SLOT, value)).rejects.toBeInstanceOf(ApiError);
      expect(h.sends).toHaveLength(2);
    }
  });

  it.each([
    ['a 5xx', () => json(503, { error: 'x', code: 'unavailable' })],
    ['a 429', () => json(429, { error: 'x', code: 'rate_limited' })],
    ['a 400', () => json(400, { error: 'x', code: 'bad_request' })],
    ['a non-JSON 502', () => new Response('Bad gateway', { status: 502 })],
    ['a 200', () => json(200, {})],
  ])('%s on the first send: an error, never sent again', async (_name, answer) => {
    const h = harness(answer());
    await expect(h.api.writeRelay(SLOT, value)).rejects.toBeInstanceOf(ApiError);
    expect(h.sends).toHaveLength(1);
    expect(h.waits).toEqual([]);
  });

  it('a malformed slot id: refused before any send, never retried', async () => {
    const h = harness();
    await expect(h.api.writeRelay('bad', value)).rejects.toThrow('Malformed relayId');
    expect(h.sends).toEqual([]);
  });

  it('really waits: the second send leaves only after 1 s', async () => {
    vi.useFakeTimers();
    try {
      const sends: number[] = [];
      const answers: Answer[] = ['reject', ok()];
      const fetchFn = (async () => {
        sends.push(Date.now());
        const a = answers.shift();
        if (a === 'reject') throw new TypeError('Failed to fetch');
        return a as Response;
      }) as unknown as typeof fetch;
      const done = authApi(API, fetchFn).writeRelay(SLOT, value);
      await vi.advanceTimersByTimeAsync(999);
      expect(sends).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      await done;
      expect(sends).toHaveLength(2);
      expect((sends[1] as number) - (sends[0] as number)).toBe(1000);
    } finally {
      vi.useRealTimers();
    }
  });
});
