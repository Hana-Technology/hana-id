// Where an env landed (D1086): deploy-check's reads, compared with HEAD, origin/develop and the last deploy tag.
import { loadEnv } from '@hana-id/env';
import type { GitRun } from '@hana-id/scripts/lib/deploy-env.ts';
import { describe, expect, it } from 'vitest';
import { readLanded } from '../src/landed.ts';

const m = loadEnv('sandbox-dev');
const LIVE = 'c8ff3d79263eba24ea8dbc9bda3382f6966fff92';
const DEVELOP = '732c8273cdace1c101621e8c56129439448c37c3';
const HEAD = '679858aa791c3d2081df6372bd8bf52270ac84a8';

/** Answers every public build read with `id`, except the URLs in `other` (another id, or a status). */
function fetchAll(id: string, other: Record<string, string | number> = {}): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input);
    const v = Object.entries(other).find(([k]) => url.includes(k))?.[1] ?? id;
    if (typeof v === 'number') return new Response('no', { status: v });
    if (url.endsWith('/vault.js')) return new Response(`/* hana-build ${v} */\n`);
    if (url.endsWith('/login') || url.endsWith('/')) return new Response(`<html><head><meta name="hana-build" content="${v}"></head></html>`);
    return new Response(JSON.stringify({ build: v }), { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}

function fakeGit(o: { ahead?: string } = {}): GitRun {
  const ok = (s: string) => ({ status: 0, stdout: `${s}\n` });
  return (args) => {
    const k = args.join(' ');
    if (k === 'rev-parse --verify HEAD') return ok(HEAD);
    if (k === 'rev-parse --abbrev-ref HEAD') return ok('feat/x');
    if (k.startsWith('status')) return ok('');
    if (k === 'rev-parse --verify --quiet refs/remotes/origin/develop^{commit}') return ok(DEVELOP);
    if (k.startsWith('for-each-ref')) return ok(`sandbox-dev-2026-12-15c\x1f${'f'.repeat(40)}\x1f${LIVE}\x1f2026-12-15T18:35:26+08:00\x1fsandbox-dev deploy 2026-12-15 (third): 19 pull requests merged since x\x1fDecisions: D1, D10\n\x1e`);
    if (k === `rev-parse --verify --quiet ${LIVE.slice(0, 12)}^{commit}`) return ok(LIVE);
    if (k === `rev-list --count ${LIVE}..${DEVELOP}`) return ok(o.ahead ?? '4');
    return { status: 1, stdout: '' };
  };
}

describe('readLanded', () => {
  it('every piece on one build: same, the commit, how many develop commits are not live; each piece against HEAD, develop and the tag', async () => {
    const l = await readLanded(m, { fetch: fetchAll(LIVE.slice(0, 12)), git: fakeGit() });
    expect(l.state).toBe('same');
    expect(l.commit).toBe(LIVE.slice(0, 12));
    expect(l.developAhead).toBe(4);
    expect(l.lastTag).toEqual({ name: 'sandbox-dev-2026-12-15c', commit: LIVE, at: '2026-12-15T18:35:26+08:00' });
    expect(l.pieces.length).toBeGreaterThan(5);
    for (const p of l.pieces) expect(p).toMatchObject({ build: LIVE.slice(0, 12), problem: null, is: { head: false, develop: false, tag: true } });
    // The admin and the watchdog are read through wrangler, on the button.
    expect(l.viaWrangler).toEqual(['admin worker', 'watchdog worker']);
    expect(l.pieces.map((p) => p.name)).not.toContain('admin worker');
    expect(l.failures).toEqual([]);
  });

  it('two builds live: mixed, with deploy-check\'s own failure line', async () => {
    const l = await readLanded(m, { fetch: fetchAll(LIVE.slice(0, 12), { 'hana-id-api-': DEVELOP.slice(0, 12) }), git: fakeGit() });
    expect(l.state).toBe('mixed');
    expect(l.commit).toBeNull();
    expect(l.pieces.find((p) => p.name === 'api')).toMatchObject({ build: DEVELOP.slice(0, 12), is: { develop: true, tag: false } });
    expect(l.failures.join('\n')).toMatch(/the pieces run different commits/u);
  });

  it('a piece that answers 503: unread, with deploy-check\'s phrase', async () => {
    const l = await readLanded(m, { fetch: fetchAll(LIVE.slice(0, 12), { 'hana-id-api-': 503 }), git: fakeGit() });
    expect(l.state).toBe('unread');
    expect(l.pieces.find((p) => p.name === 'api')).toMatchObject({ build: null, problem: 'HTTP 503' });
  });

  it('a network failure is a problem, not a throw', async () => {
    const l = await readLanded(m, { fetch: (async () => Promise.reject(new Error('offline'))) as typeof fetch, git: fakeGit() });
    expect(l.state).toBe('unread');
    expect(l.pieces.every((p) => p.problem === 'unreachable')).toBe(true);
  });
});
