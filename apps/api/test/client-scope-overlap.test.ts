// D983: checkClientScope's three reads (scope_for_client, get_config, get_scope) start without waiting on each other,
// and are judged exactly as when they ran one after another: the same answers, the same order of failures, no
// get_scope for a client that isn't shared, an early read that failed made again, every early read settled.
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkClientScope } from '../src/handlers.ts';
import { clearViewCaches } from '../src/views.ts';
import { type Chain, call, appHeaders, chain, seedApp, sessionBody, uid } from './helpers.ts';

beforeEach(() => clearViewCaches());
afterEach(() => vi.restoreAllMocks());

const SHARED = 'hana-shared.apps.googleusercontent.com';
const newAud = (): string => `${uid()}.apps.googleusercontent.com`;
const scopeId = (): string => `s${uid().replace(/[^a-z0-9]/gu, '')}`.slice(0, 40);
const check = (aud: string, appScope: string): ReturnType<typeof checkClientScope> => checkClientScope(env, 'google', aud, appScope, Date.now());
const methods = (near: Chain): string[] => near.viewCalls.map((c) => c.method);
/** Waits (a few event-loop turns) until `near` has received a call to `method`. */
async function until(near: Chain, method: string): Promise<boolean> {
  for (let i = 0; i < 200; i++) {
    if (methods(near).includes(method)) return true;
    await new Promise((r) => setTimeout(r, 1));
  }
  return false;
}
/** Lets reads a check left behind (dropped early reads) finish, so they can't reach the next check's caches. */
const settleLeftovers = (): Promise<void> => new Promise((r) => setTimeout(r, 20));
/** Holds every `scope_for_client` answer until `get_scope` was asked, so the early get_scope surely starts. */
function holdOwnUntilScope(near: Chain): void {
  near.onView = (method) => (method === 'scope_for_client' ? until(near, 'get_scope').then(() => undefined) : undefined);
}
/** `view`, failing its first `n` calls (an RPC that answers an error, then recovers). */
function failFirst(near: Chain, method: string, n: number): void {
  const view = near.views[method]!;
  let left = n;
  near.views[method] = (a) => {
    if (left > 0) {
      left -= 1;
      throw new Error(`${method} down`);
    }
    return view(a);
  };
}

describe('D983: the same answers as the sequential check', () => {
  it('every outcome: own client, another scope’s client, unregistered, shared allowed, shared disabled, unknown scope', async () => {
    const app = scopeId();
    const own = newAud();
    const other = newAud();
    const near = chain({ [own]: app, [other]: 'sother' }, { shared: [SHARED], allowShared: [app] });
    expect(await check(own, app)).toBeNull();
    expect((await check(other, app))?.code).toBe('scope_mismatch');
    expect((await check(newAud(), app))?.code).toBe('unregistered_client');
    expect(await check(SHARED, app)).toBeNull();
    const closed = scopeId();
    expect((await check(SHARED, closed))?.code).toBe('shared_login_disabled');
    const ghost = scopeId();
    near.missingScopes.add(ghost);
    expect((await check(SHARED, ghost))?.code).toBe('unknown_scope');
  });

  it('a shared client: get_scope starts while scope_for_client is still unanswered, and the answer waits for it', async () => {
    const app = scopeId();
    const near = chain({}, { shared: [SHARED], allowShared: [app] });
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    near.onView = (method) => (method === 'scope_for_client' ? held : undefined);
    let answered = false;
    const result = check(SHARED, app).finally(() => (answered = true));
    expect(await until(near, 'get_scope')).toBe(true);
    expect(answered).toBe(false);
    release();
    expect(await result).toBeNull();
    expect(methods(near)).toEqual(['scope_for_client', 'get_config', 'get_scope']);
  });

  it('a cached shared config: get_scope goes out with scope_for_client, before its answer', async () => {
    const app = scopeId();
    const second = 'hana-shared-2.apps.googleusercontent.com';
    const near = chain({}, { shared: [SHARED, second], allowShared: [app] });
    expect(await check(SHARED, app)).toBeNull();
    // Another shared client of another app: scope_for_client's "no scope" and get_scope are not cached for them,
    // get_config (60 s) is.
    const other = scopeId();
    near.allowShared.add(other);
    near.viewCalls.length = 0;
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    near.onView = (method) => (method === 'scope_for_client' ? held : undefined);
    const result = check(second, other);
    expect(await until(near, 'get_scope')).toBe(true);
    release();
    expect(await result).toBeNull();
    expect(methods(near)).toEqual(['scope_for_client', 'get_scope']);
  });
});

describe('D983: no get_scope for a request the sequential check refused before it', () => {
  it('own client, another scope’s client, an unregistered client: scope_for_client and get_config only', async () => {
    const app = scopeId();
    const own = newAud();
    const other = newAud();
    const near = chain({ [own]: app, [other]: 'sother' }, { shared: [SHARED], allowShared: [app] });
    expect(await check(own, app)).toBeNull();
    expect((await check(other, app))?.code).toBe('scope_mismatch');
    expect((await check(newAud(), app))?.code).toBe('unregistered_client');
    expect(methods(near)).not.toContain('get_scope');
    expect(new Set(methods(near))).toEqual(new Set(['scope_for_client', 'get_config']));
  });

  it('a /v1/sessions request refused before the scope check (a nonce for another session) reads none of the three', async () => {
    const app = await seedApp();
    const near = chain({}, { shared: [SHARED], allowShared: [app.scope] });
    const res = await call('/v1/sessions', { headers: appHeaders(app), body: await sessionBody(app.scope, SHARED, {}, { nonce: 'A'.repeat(43) }) });
    expect([res.status, ((await res.json()) as { code: string }).code]).toEqual([400, 'nonce_mismatch']);
    for (const m of ['scope_for_client', 'get_config', 'get_scope']) expect(methods(near)).not.toContain(m);
  });
});

describe('D983: an early read is dropped or made again, never changing the answer', () => {
  it('a client both shared and registered (stale caches): the early get_scope is dropped, scope_for_client decides', async () => {
    const app = scopeId();
    const near = chain({ [SHARED]: 'sother' }, { shared: [SHARED], allowShared: [app] });
    holdOwnUntilScope(near);
    // get_scope would say "allowed": the answer is still scope_for_client's.
    expect((await check(SHARED, app))?.code).toBe('scope_mismatch');
    expect(methods(near)).toContain('get_scope');
    await settleLeftovers();
    clearViewCaches();
    near.viewCalls.length = 0;
    near.clients[SHARED] = app;
    near.missingScopes.add(app);
    // get_scope would say "unknown scope": the registered client is the app's own, so it is allowed, as before.
    expect(await check(SHARED, app)).toBeNull();
    expect(methods(near)).toContain('get_scope');
    await settleLeftovers();
  });

  it('scope_for_client failing is the answer whatever get_config and get_scope do, and nothing is left unsettled', async () => {
    const app = scopeId();
    const near = chain({}, { shared: [SHARED], allowShared: [app] });
    near.views.scope_for_client = () => {
      throw new Error('registry down');
    };
    holdOwnUntilScope(near);
    await expect(check(SHARED, app)).rejects.toThrow();
    await settleLeftovers();
    // The get_scope it started once get_config named the client shared: dropped, and settled.
    expect(methods(near)).toContain('get_scope');
    near.views.get_scope = () => {
      throw new Error('scope down');
    };
    near.views.get_config = () => {
      throw new Error('config down');
    };
    clearViewCaches();
    await expect(check(SHARED, app)).rejects.toThrow();
    await settleLeftovers();
  });

  it('get_config failing early is read again where the sequential check read it', async () => {
    const app = scopeId();
    const near = chain({}, { shared: [SHARED], allowShared: [app] });
    failFirst(near, 'get_config', 1);
    expect(await check(SHARED, app)).toBeNull();
    expect(methods(near).filter((m) => m === 'get_config').length).toBeGreaterThanOrEqual(2);
    // Failing both times: its failure is the answer, after scope_for_client's miss (as before).
    clearViewCaches();
    near.viewCalls.length = 0;
    near.views.get_config = () => {
      throw new Error('config down');
    };
    await expect(check(SHARED, app)).rejects.toThrow();
    // An own client never needed get_config: its failure changes nothing.
    const own = newAud();
    near.clients[own] = app;
    expect(await check(own, app)).toBeNull();
  });

  it('get_scope failing early is read again; failing again, its failure is the answer', async () => {
    const app = scopeId();
    const near = chain({}, { shared: [SHARED], allowShared: [app] });
    failFirst(near, 'get_scope', 1);
    expect(await check(SHARED, app)).toBeNull();
    expect(methods(near).filter((m) => m === 'get_scope').length).toBeGreaterThanOrEqual(2);
    clearViewCaches();
    near.views.get_scope = () => {
      throw new Error('scope down');
    };
    await expect(check(SHARED, app)).rejects.toThrow();
  });

  it('a request ending on scope_for_client’s answer leaves the dropped get_scope settled (no unhandled rejection)', async () => {
    const app = scopeId();
    const near = chain({ [SHARED]: 'sother' }, { shared: [SHARED], allowShared: [app] });
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    near.onView = (method) => (method === 'get_scope' ? held : undefined);
    near.views.get_scope = () => {
      throw new Error('scope down');
    };
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown): void => void unhandled.push(e);
    globalThis.addEventListener?.('unhandledrejection', onUnhandled);
    try {
      expect((await check(SHARED, app))?.code).toBe('scope_mismatch');
      release();
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).toEqual([]);
    } finally {
      globalThis.removeEventListener?.('unhandledrejection', onUnhandled);
    }
  });
});
