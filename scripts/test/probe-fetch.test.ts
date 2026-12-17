// The provider probes' fetch (scripts/lib/probe-fetch.ts): the one generic client name on every request, the
// request's own headers kept, and a rate-limit refusal described once per origin. Nothing here talks to a network.
import { describe, expect, it } from 'vitest';
import { PROBE_USER_AGENT, probeFetch } from '../lib/probe-fetch.ts';

function fake(answer: (url: string) => Response) {
  const seen: { url: string; headers: Record<string, string> }[] = [];
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({ url: String(input), headers: init?.headers as Record<string, string> });
    return answer(String(input));
  }) as typeof fetch;
  return { f, seen };
}

describe('probeFetch', () => {
  it('sets the generic User-Agent over any other, keeps the rest, plain object or Headers alike', async () => {
    const { f, seen } = fake(() => new Response('{}'));
    const p = probeFetch(f);
    await p('https://a.example/x', { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': 'someone/1.0' } });
    await p('https://a.example/x', { headers: new Headers({ origin: 'https://auth.example' }) });
    await p('https://a.example/x');
    expect(seen.map((s) => s.headers)).toEqual([{ 'content-type': 'application/json', 'user-agent': PROBE_USER_AGENT }, { origin: 'https://auth.example', 'user-agent': PROBE_USER_AGENT }, { 'user-agent': PROBE_USER_AGENT }]);
  });

  it('a 429: one line per origin, with the limit headers and the start of its text; other statuses say nothing', async () => {
    const { f } = fake((url) =>
      url.includes('limited')
        ? new Response(`limit of 5 requests per minute ${'x'.repeat(400)}`, { status: 429, headers: { 'retry-after': '60', 'x-ratelimit-remaining': '0', 'x-other': 'no' } })
        : url.includes('bare')
          ? new Response(null, { status: 429 })
          : new Response('nope', { status: 403 }),
    );
    const lines: string[] = [];
    const p = probeFetch(f, (l) => lines.push(l));
    const res = await p('https://limited.example/');
    // The caller still reads the whole answer.
    expect((await res.text()).length).toBeGreaterThan(400);
    await p('https://limited.example/again');
    await p('https://bare.example/');
    await p('https://forbidden.example/');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^https:\/\/limited\.example: refused for its rate limit \(HTTP 429; retry-after: 60, x-ratelimit-remaining: 0\): "limit of 5 requests per minute x+"$/u);
    expect((lines[0] as string).length).toBeLessThan(320);
    expect(lines[1]).toBe('https://bare.example: refused for its rate limit (HTTP 429; no limit headers)');
  });
});
