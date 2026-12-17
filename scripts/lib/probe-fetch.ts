// The provider probes' fetch (Solana and Sui): every request carries one generic client name and nothing else of
// ours beyond what the probe means to send (the window's own headers, and `Origin` for the CORS checks). No account,
// key, user or machine name goes to a provider. A provider's first refusal for its rate limit (HTTP 429) is reported
// once per origin with the limit headers it gave and the start of its own text, so a person can write the limit down.

/** The User-Agent every provider probe request carries: generic, the same for everyone who runs it. */
export const PROBE_USER_AGENT = 'chain-provider-probe';

/** Answer headers worth writing down when a provider refuses for its limit. */
const LIMIT_HEADER = /^(retry-after|x-ratelimit-[a-z-]+|ratelimit(-[a-z]+)?|x-rate-limit-[a-z-]+)$/u;
/** How much of a refusal's own text is shown. */
const LIMIT_TEXT_CHARS = 200;

/**
 * `fetchImpl` with the generic User-Agent set on every request (headers passed on as a plain object, keys in lower
 * case). With `onLimit`, the first HTTP 429 from each origin is described in one line.
 */
export function probeFetch(fetchImpl: typeof fetch, onLimit?: (line: string) => void): typeof fetch {
  const reported = new Set<string>();
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => {
      headers[k] = v;
    });
    headers['user-agent'] = PROBE_USER_AGENT;
    const res = await fetchImpl(input, { ...init, headers });
    const origin = new URL(input instanceof Request ? input.url : String(input)).origin;
    if (res.status === 429 && onLimit && !reported.has(origin)) {
      reported.add(origin);
      const limits: string[] = [];
      res.headers.forEach((v, k) => {
        if (LIMIT_HEADER.test(k)) limits.push(`${k}: ${v}`);
      });
      const text = (await res.clone().text().catch(() => '')).replace(/\s+/gu, ' ').trim().slice(0, LIMIT_TEXT_CHARS);
      onLimit(`${origin}: refused for its rate limit (HTTP 429; ${limits.length > 0 ? limits.sort().join(', ') : 'no limit headers'})${text ? `: ${JSON.stringify(text)}` : ''}`);
    }
    return res;
  }) as typeof fetch;
}
