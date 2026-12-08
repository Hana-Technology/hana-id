// D983: checkClientScope's three reads (scope_for_client, get_config, get_scope) start without waiting on each other,
// and are judged exactly as when they ran one after another: the same answers, the same order of failures, no
// get_scope for a client that isn't shared, an early read that failed made again, every early read settled.
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkClientScope } from '../src/handlers.ts';
import { clearViewCaches, getConfig } from '../src/views.ts';
import { type Chain, call, appHeaders, chain, seedApp, sessionBody, uid } from './helpers.ts';

beforeEach(() => clearViewCaches());
afterEach(() => vi.restoreAllMocks());

const SHARED = 'hana-shared.apps.googleusercontent.com';
const newAud = (): string => `${uid()}.apps.googleusercontent.com`;
const scopeId = (): string => `s${uid().replace(/[^a-z0-9]/gu, '')}`.slice(0, 40);
/** The early reads each check hands to waitUntil (D983), in order: awaited to know they have settled. */
let early: Promise<unknown>[] = [];
beforeEach(() => void (early = []));
const collecting = { waitUntil: (p: Promise<unknown>) => void early.push(p), passThroughOnException: () => undefined, props: {} } as unknown as ExecutionContext;
const check = (aud: string, appScope: string, exec: ExecutionContext = collecting): ReturnType<typeof checkClientScope> => checkClientScope(env, 'google', aud, appScope, Date.now(), exec);
const methods = (near: Chain): string[] => near.viewCalls.map((c) => c.method);
/** Waits (event-loop turns, a generous number of them) until `near` has received a call to `method`. */
async function until(near: Chain, method: string): Promise<boolean> {
  for (let i = 0; i < 5000; i++) {
    if (methods(near).includes(method)) return true;
    await new Promise((r) => setTimeout(r, 1));
  }
  return false;
}
/** Waits until every early read the checks so far handed to waitUntil has settled (dropped ones included), so none
 * can reach the next check's caches. Event-based, not timed. */
async function settleLeftovers(): Promise<void> {
  while (early.length) await early.shift();
}
/**
 * Holds every `scope_for_client` answer until the check's early reads have settled (a failing one has failed), so
 * the early failure surely comes before scope_for_client's answer. Event-based: the check hands its early reads to
 * waitUntil in its first synchronous part, before this hold's microtask runs.
 */
function holdOwnUntilEarlySettled(near: Chain): void {
  near.onView = (method) => (method === 'scope_for_client' ? Promise.resolve().then(() => Promise.all([...early])).then(() => undefined) : undefined);
}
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

  it('get_config failing before scope_for_client answered is read again where the sequential check read it', async () => {
    const app = scopeId();
    const near = chain({}, { shared: [SHARED], allowShared: [app] });
    failFirst(near, 'get_config', 1);
    holdOwnUntilEarlySettled(near);
    expect(await check(SHARED, app)).toBeNull();
    expect(methods(near).filter((m) => m === 'get_config')).toHaveLength(2);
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
    await settleLeftovers();
  });

  it('get_scope failing before scope_for_client answered is read again; failing again, its failure is the answer', async () => {
    const app = scopeId();
    const near = chain({}, { shared: [SHARED], allowShared: [app] });
    failFirst(near, 'get_scope', 1);
    holdOwnUntilEarlySettled(near);
    expect(await check(SHARED, app)).toBeNull();
    expect(methods(near).filter((m) => m === 'get_scope')).toHaveLength(2);
    clearViewCaches();
    near.views.get_scope = () => {
      throw new Error('scope down');
    };
    await expect(check(SHARED, app)).rejects.toThrow();
    await settleLeftovers();
  });

  it('a request ending on scope_for_client’s answer does not wait on get_config, and hands it to waitUntil', async () => {
    const app = scopeId();
    const own = newAud();
    const near = chain({ [own]: app }, { shared: [SHARED], allowShared: [app] });
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    near.onView = (method) => (method === 'get_config' ? held : undefined);
    const pending: Promise<unknown>[] = [];
    const exec = { waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException: () => undefined, props: {} } as unknown as ExecutionContext;
    // get_config is held until released below: an answer that waited on it would never come (5 s: only a bound).
    const answer = await Promise.race([check(own, app, exec), new Promise<'waited'>((r) => setTimeout(() => r('waited'), 5_000))]);
    expect(answer).toBeNull();
    // The isolate's shared get_config read is still in flight: the request's waitUntil holds it until it settles.
    expect(pending).toHaveLength(1);
    let settled = false;
    void pending[0]!.then(() => (settled = true));
    await new Promise((r) => setTimeout(r, 20));
    expect(settled).toBe(false);
    release();
    await pending[0];
    expect(settled).toBe(true);
  });
});

/**
 * D983 after the security review of PR 241: a failing early read is never slower to fail than the sequential read.
 * It is read again only when it had already failed by the moment the sequential code would have started it;
 * failing later, its failure is the answer. The read counts decide; the times are real (SLOW ms per held view), with
 * only lower bounds and generous upper ones, as a loaded machine can only make them longer.
 */
describe('D983: the slowest failure is no slower than before', () => {
  const SLOW = 1000;
  /** `method`'s answer comes after `ms` as a failure (a hanging provider that finally gives up). */
  const failsAfter = (near: Chain, method: string, ms: number): void => {
    const before = near.onView;
    near.onView = (m, a) => (m === method ? new Promise<void>((_, reject) => setTimeout(() => reject(new Error(`${method} timed out`)), ms)) : before?.(m, a));
  };
  const count = (near: Chain, method: string): number => methods(near).filter((m) => m === method).length;

  it('get_scope hanging, then failing after scope_for_client answered: its failure, after one read (no re-read)', async () => {
    const app = scopeId();
    const near = chain({}, { shared: [SHARED], allowShared: [app] });
    await getConfig(env); // cached: get_scope starts with scope_for_client, as on a warm isolate
    near.viewCalls.length = 0;
    failsAfter(near, 'get_scope', SLOW);
    const t = Date.now();
    await expect(check(SHARED, app)).rejects.toThrow();
    const elapsed = Date.now() - t;
    expect(count(near, 'get_scope')).toBe(1);
    // About one hanging read, as before D983 (scope_for_client, the cached config, then get_scope): not two.
    expect(elapsed).toBeGreaterThanOrEqual(SLOW - 20);
    expect(elapsed).toBeLessThan(2 * SLOW);
  });

  it('get_config hanging, then failing after scope_for_client answered: its failure, after one read (no re-read)', async () => {
    const app = scopeId();
    const near = chain({}, { shared: [SHARED], allowShared: [app] });
    failsAfter(near, 'get_config', SLOW);
    const t = Date.now();
    await expect(check(SHARED, app)).rejects.toThrow();
    const elapsed = Date.now() - t;
    expect(count(near, 'get_config')).toBe(1);
    expect(count(near, 'get_scope')).toBe(0);
    expect(elapsed).toBeGreaterThanOrEqual(SLOW - 20);
    expect(elapsed).toBeLessThan(2 * SLOW);
  });

  it('a hanging get_scope never delays an answer scope_for_client gives', async () => {
    const app = scopeId();
    const near = chain({ [SHARED]: 'sother' }, { shared: [SHARED], allowShared: [app] });
    await getConfig(env);
    failsAfter(near, 'get_scope', SLOW);
    const t = Date.now();
    expect((await check(SHARED, app))?.code).toBe('scope_mismatch');
    expect(Date.now() - t).toBeLessThan(SLOW);
    await settleLeftovers();
  });
});
