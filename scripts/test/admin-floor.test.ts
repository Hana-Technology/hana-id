// admin <env> floor:refresh (lib/admin-floor.ts, D1077): staff's "refresh now" reaches the admin Worker's
// POST /api/sessions-floor/refresh with the staff member's Access token and the admin Worker's CSRF headers, sends no
// value, reports what the API read and swept, and says what to do when it can't; the token never reaches the terminal.
import type { Manifest } from '@hana-id/env';
import { describe, expect, it } from 'vitest';
import { FLOOR_REFRESH_PATH, type FloorRefreshDeps, floorRefresh, providerLine } from '../lib/admin-floor.ts';
import { CliError } from '../lib/cli.ts';

const TOKEN = 'access-token-for-tests-only-0123456789abcdef';
const ORIGIN = 'https://hana-id-admin-sandbox-test.example.workers.dev';
const m = { name: 'sandbox-test', admin: { origin: ORIGIN } } as unknown as Manifest;
const NOW = Date.UTC(2026, 11, 15, 10, 0);

function deps(answer: (url: string, init: RequestInit) => Response | Promise<Response>, token: string | null = TOKEN) {
  const lines: string[] = [];
  const sent: { url: string; init: RequestInit }[] = [];
  const d: FloorRefreshDeps = {
    fetch: (async (url: string, init: RequestInit) => {
      sent.push({ url, init });
      return answer(url, init);
    }) as unknown as typeof fetch,
    accessToken: () => token,
    log: (line) => void lines.push(line),
    now: () => NOW,
  };
  return { d, lines, sent };
}

const floor = (over: Record<string, unknown> = {}) => Response.json({ floor: { floorMs: NOW - 60_000, checkedAt: NOW, goodReads: 2, failedReads: 1, sharesEnded: 4, sweepDone: true, ...over } });

describe('admin floor:refresh (D1077)', () => {
  it('POSTs an empty body to the admin Worker with the Access token and the CSRF headers, and reports the floor and the sweep', async () => {
    const { d, lines, sent } = deps(() => floor());
    expect(await floorRefresh(m, d)).toMatchObject({ floorMs: NOW - 60_000, sharesEnded: 4 });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe(`${ORIGIN}${FLOOR_REFRESH_PATH}`);
    expect(sent[0]!.init).toMatchObject({ method: 'POST', body: '{}', redirect: 'manual' });
    expect(sent[0]!.init.headers).toEqual({ 'cf-access-token': TOKEN, origin: ORIGIN, 'sec-fetch-site': 'same-origin', 'x-hana-admin': '1', 'content-type': 'application/json' });
    expect(lines.join('\n')).toContain('read now from 2 provider(s), 1 failed');
    expect(lines.join('\n')).toContain('Sweep: 4 share(s) ended, done');
    expect(lines.join('\n')).not.toContain(TOKEN);
  });

  it('says when no sweep was due, and when one goes on at the next run', async () => {
    const none = deps(() => floor({ sharesEnded: 0, sweepDone: null }));
    await floorRefresh(m, none.d);
    expect(none.lines.join('\n')).toContain('No sweep was due');
    const more = deps(() => floor({ sweepDone: false }));
    await floorRefresh(m, more.d);
    expect(more.lines.join('\n')).toContain('more remain');
  });

  it('no good read: the stored floor is unchanged, and it fails with what to do', async () => {
    const { d, lines } = deps(() => floor({ goodReads: 0, failedReads: 3, checkedAt: NOW - 5 * 60_000 }));
    await expect(floorRefresh(m, d)).rejects.toThrow('The chain could not be read');
    expect(lines.join('\n')).toContain('Last good read 300 s ago');
  });

  it('prints each provider\'s result under the summary (D1082): host, and why a read failed', async () => {
    const providers = [
      { host: 'test.rpc.fastnear.com', ok: true, retries: 1 },
      { host: 'near-testnet.drpc.org', ok: false, reason: 'http_429', status: 429, step: 'view', retries: 2 },
      { host: 'api.zan.top', ok: false, reason: 'old_block', blockAgeMs: 75_400 },
      { host: 'testnet-rpc.intea.rs', ok: false, reason: 'timeout', step: 'block' },
    ];
    const { d, lines } = deps(() => floor({ goodReads: 1, failedReads: 3, providers }));
    await floorRefresh(m, d);
    expect(lines).toEqual([
      expect.stringContaining('read now from 1 provider(s), 3 failed'),
      '  test.rpc.fastnear.com: good read, after 1 retry on HTTP 429',
      '  near-testnet.drpc.org: failed (http_429, HTTP 429, at the view call), after 2 retries on HTTP 429',
      '  api.zan.top: failed (old_block, block 75 s old)',
      '  testnet-rpc.intea.rs: failed (timeout, at the block call)',
      'Sweep: 4 share(s) ended, done.',
    ]);
    // No good read: the providers are listed before the failure.
    const none = deps(() => floor({ goodReads: 0, failedReads: 1, providers: [providers[3]] }));
    await expect(floorRefresh(m, none.d)).rejects.toThrow('The chain could not be read');
    expect(none.lines).toContain('  testnet-rpc.intea.rs: failed (timeout, at the block call)');
    // An API before D1082 sends no list: the summary alone, as before.
    const old = deps(() => floor());
    await floorRefresh(m, old.d);
    expect(old.lines.some((l) => l.startsWith('  '))).toBe(false);
  });

  it('prints only host- and code-shaped text from the answer (anything else as ?), and at most 8 providers', async () => {
    expect(providerLine({ host: 'evil.example/path?key=1', ok: false, reason: 'x\u001b[31m', step: 'view; rm -rf', status: -1 })).toBe('  ?: failed (?)');
    expect(providerLine(null)).toBe('  ?: failed (?)');
    expect(providerLine({ host: 'rpc.example:8443', ok: false, reason: 'rpc_error', status: 403 })).toBe('  rpc.example:8443: failed (rpc_error, HTTP 403)');
    const many = Array.from({ length: 12 }, (_, i) => ({ host: `p${i}.example`, ok: true }));
    const { d, lines } = deps(() => floor({ providers: many }));
    await floorRefresh(m, d);
    expect(lines.filter((l) => l.startsWith('  '))).toHaveLength(8);
  });

  it('refuses without an admin Worker or an Access sign-in, before any request; names each refusal; never prints the token', async () => {
    const none = deps(() => floor());
    await expect(floorRefresh({ name: 'local' } as unknown as Manifest, none.d)).rejects.toBeInstanceOf(CliError);
    await expect(floorRefresh(m, deps(() => floor(), null).d)).rejects.toThrow(`cloudflared access login ${ORIGIN}`);
    expect(none.sent).toHaveLength(0);
    for (const [status, text] of [
      [401, 'Access refused'],
      [302, 'Access refused'],
      [403, 'staff list'],
      [404, 'deploy the admin Worker'],
      [503, 'HTTP 503 (upstream_unavailable)'],
    ] as const) {
      const r = deps(() => (status === 503 ? Response.json({ error: { code: 'upstream_unavailable' } }, { status }) : new Response(null, { status })));
      const err = await floorRefresh(m, r.d).catch((e: Error) => e);
      expect((err as Error).message, String(status)).toContain(text);
      expect((err as Error).message).not.toContain(TOKEN);
    }
    const net = deps(() => Promise.reject(new TypeError('fetch failed')));
    await expect(floorRefresh(m, net.d)).rejects.toThrow('Could not reach the admin Worker');
  });
});
