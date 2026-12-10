// D994 (cut 9), the vault's warm-up while the user is at Google (vault/login.ts `warmForToken`, vault/near.ts
// `warmSecond`, vault/issuer.ts `warm`): one request shaped as a `get_config` view to the env's second NEAR provider
// alone, and, in an app with email login, an OPTIONS (no body) to google-match's address at the email issuer. Both
// carry no input (no token, identity, app key or session), neither answer's body is read, parsed or judged (so a
// second provider that answers with another config changes nothing), a failure changes nothing, and each is sent once
// a sign-in. An email sign-in, a link, and an env without a second provider send none. Never retried (D985): a
// request seen on one try and not on the next is a regression.
import { type RelayPayload, base64Decode, followSlot, fromUtf8 } from '@hana-id/core';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { WARM_TIMEOUT_MS, issuerApi } from '../../src/vault/issuer.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { NearView, WARM_SECOND_TIMEOUT_MS, WARM_VIEW } from '../../src/vault/near.ts';
import {
  ACCESS_TOKEN,
  Browser,
  EMAIL_ENV,
  ENV,
  type EmailIssuer,
  type Google,
  RPC_FALLBACK,
  CLIENT_ID,
  type Tab,
  apiError,
  deliverEmailToken,
  deliverToken,
  emailIssuer,
  enableEmail,
  google,
  isRelayCall,
  popupHello,
  readyTab,
  tokenClaims,
} from './harness.ts';

let g: Google;
let issuer: EmailIssuer;
const tabs: Tab[] = [];
beforeAll(async () => {
  [g, issuer] = await Promise.all([google(), emailIssuer()]);
});
afterEach(() => {
  for (const t of tabs.splice(0)) {
    t.close();
    t.browser.timers.dispose();
  }
});

const TWO: HanaEnv = { ...ENV, rpcFallback: RPC_FALLBACK };
const TWO_EMAIL: HanaEnv = { ...EMAIL_ENV, rpcFallback: RPC_FALLBACK };

async function tab(browser: Browser, env: HanaEnv = TWO): Promise<Tab> {
  const t = await readyTab(browser, { googleJwk: g.jwk, env });
  tabs.push(t);
  return t;
}

/** What the second provider was asked, in order. */
const second = (b: Browser) => b.backend.rpcCalls.filter((c) => c.endpoint === RPC_FALLBACK);
const quiet = () => new Promise((r) => setTimeout(r, 60));
const toGoogle = (t: Tab, run: { popup: unknown }) => t.dispatch({ data: { v: 1, t: 'hana:auth-progress', stage: 'google' }, origin: ENV.authOrigin, source: run.popup });

/** A Google sign-in in an app with email login, as the window relays it under token_first. */
async function relayGoogle(t: Tab, run: { params: Record<string, unknown> }): Promise<void> {
  const relayKey = run.params.relayKey as Uint8Array;
  const token = await g.token(tokenClaims(run.params, {}, t.browser.timers.now));
  await t.browser.backend.writeRelay(followSlot(run.params.followKey as Uint8Array, 1).id, relayKey, { accessToken: ACCESS_TOKEN } as RelayPayload);
  await t.browser.backend.writeRelay(run.params.relayId as string, relayKey, { idToken: token, access: 'follow' } as RelayPayload);
}

describe('the second NEAR provider is asked once while the user is at Google', { retry: 0 }, () => {
  it('a Google-only app: one `get_config` view, on the second provider alone, before the token exists; nothing more after it', async () => {
    const b = new Browser();
    const t = await tab(b);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    await t.waitUntil(() => second(b).length === 1, 'the warm-up read');
    const [read] = second(b);
    expect(read!.method).toBe('query');
    expect(read!.params).toMatchObject({ request_type: 'call_function', finality: 'optimistic', account_id: ENV.signer, method_name: WARM_VIEW });
    expect(WARM_VIEW).toBe('get_config');
    // No input: the view's arguments are the empty object, and the request names nothing but the pinned contract.
    expect(fromUtf8(base64Decode(read!.params.args_base64 as string))).toBe('{}');
    expect(Object.keys(read!.params).sort()).toEqual(['account_id', 'args_base64', 'finality', 'method_name', 'request_type']);
    await deliverToken(t, g, run);
    expect((await pending).error).toBeUndefined();
    await quiet();
    expect(second(b)).toHaveLength(1);
    // A Google-only app has no google-match: the issuer hears nothing.
    expect(b.backend.issuerWarms).toEqual([]);
  });

  it('an env with one provider, or the same one named twice: nothing extra is read', async () => {
    // What a sign-in reads by itself (the scope check's views among them), per env, before the token and in all.
    const counts: number[][] = [];
    for (const env of [ENV, { ...ENV, rpcFallback: `${ENV.rpc}/` }, { ...ENV, rpcFallback: 'not a url' }]) {
      const b = new Browser();
      const t = await tab(b, env);
      const pending = t.request('hana_login');
      const run = await popupHello(t);
      await quiet();
      const early = b.backend.rpcCalls.length;
      await deliverToken(t, g, run);
      expect((await pending).error).toBeUndefined();
      await quiet();
      expect(b.backend.rpcCalls.every((c) => c.endpoint === ENV.rpc)).toBe(true);
      counts.push([early, b.backend.rpcCalls.length]);
    }
    expect(counts[1]).toEqual(counts[0]);
    expect(counts[2]).toEqual(counts[0]);
  });

  it.each([
    ['is down', (b: Browser) => b.backend.rpcDown.add(RPC_FALLBACK)],
    ['never answers', (b: Browser) => b.backend.rpcHang.add(RPC_FALLBACK)],
    ['answers with an error', (b: Browser) => b.backend.rpcLies.set(RPC_FALLBACK, () => ({ jsonrpc: '2.0', id: 'x', error: { message: 'no' } }))],
  ])('a second provider that %s changes nothing: the sign-in completes as before', async (_what, breakIt) => {
    const b = new Browser();
    breakIt(b);
    const t = await tab(b);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    await deliverToken(t, g, run);
    const reply = await pending;
    expect(reply.error).toBeUndefined();
    expect(reply.result).toBeTruthy();
  });
});

describe('an app with email login: the warm-up waits for the window to say it is going to Google', { retry: 0 }, () => {
  it('nothing before that; then one read on the second provider and one bare OPTIONS to google-match, before the token', async () => {
    const b = new Browser();
    enableEmail(b.backend, issuer);
    const t = await tab(b, TWO_EMAIL);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    await quiet();
    expect(second(b)).toEqual([]);
    expect(b.backend.issuerWarms).toEqual([]);

    toGoogle(t, run);
    await t.waitUntil(() => second(b).length === 1 && b.backend.issuerWarms.length === 1, 'the two warm-up requests');
    const [warm] = b.backend.issuerWarms;
    // google-match's own address, no body, no credentials, no header at all (so no app key, no token), before any match.
    expect(warm).toEqual({ path: '/v1/email/google-match', headers: {}, hasBody: false, credentials: 'omit', at: 0 });
    expect(second(b)[0]!.params.method_name).toBe(WARM_VIEW);
    expect(b.backend.matchCalls).toEqual([]);

    await relayGoogle(t, run);
    expect((await pending).error).toBeUndefined();
    expect(b.backend.matchCalls).toHaveLength(1);
    expect(b.backend.issuerWarms).toHaveLength(1);
  });

  it('once a sign-in: a second trip to Google (the retry of D273) sends nothing more', async () => {
    const b = new Browser();
    enableEmail(b.backend, issuer);
    const t = await tab(b, TWO_EMAIL);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    toGoogle(t, run);
    await t.waitUntil(() => second(b).length === 1 && b.backend.issuerWarms.length === 1, 'the two warm-up requests');
    toGoogle(t, run);
    toGoogle(t, run);
    await quiet();
    expect(second(b).filter((c) => c.params.method_name === WARM_VIEW)).toHaveLength(1);
    expect(b.backend.issuerWarms).toHaveLength(1);
    await relayGoogle(t, run);
    expect((await pending).error).toBeUndefined();
  });

  it('`method: google` goes straight to Google: warmed as the window opens', async () => {
    const b = new Browser();
    enableEmail(b.backend, issuer);
    const t = await tab(b, TWO_EMAIL);
    const pending = t.request('hana_login', { method: 'google' });
    const run = await popupHello(t);
    await t.waitUntil(() => second(b).length === 1 && b.backend.issuerWarms.length === 1, 'the two warm-up requests');
    await relayGoogle(t, run);
    expect((await pending).error).toBeUndefined();
  });

  it('an email sign-in never warms anything: the second provider and the issuer’s google-match hear nothing', async () => {
    const b = new Browser();
    enableEmail(b.backend, issuer);
    const t = await tab(b, TWO_EMAIL);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    await deliverEmailToken(t, issuer, run);
    expect((await pending).error).toBeUndefined();
    await quiet();
    expect(second(b).filter((c) => c.params.method_name === WARM_VIEW)).toEqual([]);
    expect(b.backend.issuerWarms).toEqual([]);
  });

  it('a warm-up the issuer never takes changes nothing: google-match is asked as before', async () => {
    const b = new Browser();
    enableEmail(b.backend, issuer);
    b.backend.issuerWarmDown = true;
    const t = await tab(b, TWO_EMAIL);
    const pending = t.request('hana_login', { method: 'google' });
    const run = await popupHello(t);
    await t.waitUntil(() => b.backend.issuerWarms.length === 1, 'the warm-up');
    await relayGoogle(t, run);
    expect((await pending).error).toBeUndefined();
    expect(b.backend.matchCalls).toHaveLength(1);
  });

});

/** Holds or replaces the backend's answer to POST /v1/login (its private `route`), counting the calls. */
function onLogin(b: Browser, answer: () => Promise<Response | void>): { calls: () => number } {
  let calls = 0;
  const backend = b.backend as unknown as { route(call: { path: string }, ...rest: unknown[]): Promise<Response> };
  const real = backend.route.bind(backend);
  backend.route = async (call, ...rest) => {
    if (call.path !== '/v1/login') return real(call, ...rest);
    calls++;
    return (await answer()) ?? real(call, ...rest);
  };
  return { calls: () => calls };
}

describe('an app without email login whose sign-in is recorded (D1006): google-record’s address is readied, and nothing else is earlier', { retry: 0 }, () => {
  it('as the window opens: one bare OPTIONS to google-record, before any token; the record itself is still sent only after the sign-in succeeded', async () => {
    const b = new Browser();
    const t = await tab(b, TWO_EMAIL);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    await t.waitUntil(() => second(b).length === 1 && b.backend.issuerWarms.length === 1, 'the two warm-up requests');
    // google-record's own address: no body, no credentials, no header at all (so no app key and no token).
    expect(b.backend.issuerWarms).toEqual([{ path: '/v1/email/google-record', headers: {}, hasBody: false, credentials: 'omit', at: 0 }]);
    expect(b.backend.recordCalls).toEqual([]);
    // The token is here and the sign-in is held at the API: still no record, and slot 1 was not read (D269).
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const login = onLogin(b, () => held);
    await relayGoogle(t, run);
    await t.waitUntil(() => login.calls() === 1, 'POST /v1/login');
    await quiet();
    expect(b.backend.recordCalls).toEqual([]);
    const slot1 = followSlot(run.params.followKey as Uint8Array, 1).id;
    expect(b.backend.calls.filter((c) => isRelayCall(c, slot1, 'GET'))).toEqual([]);
    release();
    expect((await pending).error).toBeUndefined();
    await t.waitUntil(() => b.backend.recordCalls.length === 1, 'google-record');
    expect(b.backend.issuerWarms).toHaveLength(1);
    expect(b.backend.matchCalls).toEqual([]);
  });

  it('a sign-in the API refuses: the issuer got the one empty request and no record', async () => {
    const b = new Browser();
    const t = await tab(b, TWO_EMAIL);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    await t.waitUntil(() => b.backend.issuerWarms.length === 1, 'the warm-up');
    const login = onLogin(b, async () => apiError(403, 'app_suspended'));
    await relayGoogle(t, run);
    expect((await pending).error).toBeTruthy();
    expect(login.calls()).toBe(1);
    await quiet();
    expect(b.backend.recordCalls).toEqual([]);
    expect(b.backend.issuerWarms).toHaveLength(1);
  });

  it('a warm-up the issuer never takes changes nothing: the sign-in succeeds and the record is sent as before', async () => {
    const b = new Browser();
    b.backend.issuerWarmDown = true;
    const t = await tab(b, TWO_EMAIL);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    await t.waitUntil(() => b.backend.issuerWarms.length === 1, 'the warm-up');
    await relayGoogle(t, run);
    expect((await pending).error).toBeUndefined();
    await t.waitUntil(() => b.backend.recordCalls.length === 1, 'google-record');
  });
});

describe('a link opens nothing early', { retry: 0 }, () => {
  it('hana.linkAccount’s window going to Google warms neither the provider nor the issuer', async () => {
    const b = new Browser();
    enableEmail(b.backend, issuer);
    const t = await tab(b, TWO_EMAIL);
    const first = t.request('hana_login', { method: 'google' });
    const run = await popupHello(t);
    await relayGoogle(t, run);
    expect((await first).error).toBeUndefined();
    const reads = second(b).length;
    const warms = b.backend.issuerWarms.length;

    const linking = t.request('hana_linkAccount', { method: 'email' });
    const link = await popupHello(t);
    toGoogle(t, link);
    await quiet();
    expect(second(b).filter((c) => c.params.method_name === WARM_VIEW)).toHaveLength(1);
    expect(second(b).slice(reads).filter((c) => c.params.method_name === WARM_VIEW)).toEqual([]);
    expect(b.backend.issuerWarms).toHaveLength(warms);
    // Signing out ends the link.
    expect((await t.request('hana_logout')).error).toBeUndefined();
    expect((await linking).error).toMatchObject({ code: 'login_cancelled' });
  });
});

describe('the second provider’s answer to the warm-up decides nothing', { retry: 0 }, () => {
  /** The second provider answers `get_config` with a well-formed config that is not the chain's. */
  const lie = (b: Browser, config: Record<string, unknown>) => b.backend.viewLies.set(RPC_FALLBACK, (method) => (method === WARM_VIEW ? config : undefined));

  it('it names the app’s client as shared and links as open; the primary says no shared client is in force: the sign-in is refused, as the primary says', async () => {
    const b = new Browser();
    b.backend.sharedClients = [];
    b.backend.unrecordedWallets = true;
    lie(b, { shared_clients: [['google', CLIENT_ID]], pending_shared_clients: [], unrecorded_wallets: false });
    const t = await tab(b);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    await t.waitUntil(() => second(b).length === 1, 'the warm-up request');
    await deliverToken(t, g, run);
    expect((await pending).error).toMatchObject({ code: 'config_mismatch', data: { reason: 'scope_mismatch' } });
    expect(b.backend.count('/v1/login')).toBe(0);
    // The only thing the second provider was ever sent.
    expect(second(b).map((c) => c.params.method_name)).toEqual([WARM_VIEW]);
  });

  it('it names another client as the only shared one and links as closed; the primary says otherwise: the sign-in completes and a link is still open', async () => {
    const b = new Browser();
    enableEmail(b.backend, issuer);
    lie(b, { shared_clients: [['google', 'another.apps.googleusercontent.com']], pending_shared_clients: [], unrecorded_wallets: true });
    const t = await tab(b, TWO_EMAIL);
    const pending = t.request('hana_login', { method: 'google' });
    const run = await popupHello(t);
    await t.waitUntil(() => second(b).length === 1, 'the warm-up request');
    await relayGoogle(t, run);
    expect((await pending).error).toBeUndefined();
    // Links: the primary's `unrecorded_wallets: false` (open) decides; the link task gets past that check to its window.
    const linking = t.request('hana_linkAccount', { method: 'email' });
    const link = await popupHello(t);
    expect((link.params.task as { kind: string }).kind).toBe('link');
    expect((await t.request('hana_logout')).error).toBeUndefined();
    expect((await linking).error).toMatchObject({ code: 'login_cancelled' });
  });

  it('the reverse for links: the primary says closed, the second provider’s warm answer says open: the link is refused', async () => {
    const b = new Browser();
    enableEmail(b.backend, issuer);
    b.backend.unrecordedWallets = true;
    lie(b, { shared_clients: [['google', CLIENT_ID]], pending_shared_clients: [], unrecorded_wallets: false });
    const t = await tab(b, TWO_EMAIL);
    const pending = t.request('hana_login', { method: 'google' });
    const run = await popupHello(t);
    await t.waitUntil(() => second(b).length === 1, 'the warm-up request');
    await relayGoogle(t, run);
    expect((await pending).error).toBeUndefined();
    expect((await t.request('hana_linkAccount', { method: 'email' })).error).toMatchObject({ code: 'link_refused', data: { reason: 'links_unavailable' } });
  });
});

describe('NearView.warmSecond', () => {
  const ENDS = { rpc: 'https://rpc.test', rpcFallback: 'https://rpc-two.test' };

  it('one POST to the second provider, shaped as the reads are; the answer’s body is neither read nor cancelled', async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    let pulled = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(c) {
          pulled += 1;
          c.enqueue(new TextEncoder().encode('{"jsonrpc":"2.0","result":{"result":[123,125]}}'));
        },
        cancel() {
          cancelled = true;
        },
      },
      // Nothing is asked of the stream until something reads it.
      { highWaterMark: 0 },
    );
    const answer = new Response(body, { status: 200 });
    const near = new NearView(ENDS, 'signer.test', 'relayer.test', async (url, init) => {
      seen.push({ url: String(url), init: init ?? {} });
      return answer;
    });
    await expect(near.warmSecond()).resolves.toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe(ENDS.rpcFallback);
    const { init } = seen[0]!;
    expect(Object.keys(init).sort()).toEqual(['body', 'cache', 'credentials', 'headers', 'method', 'referrerPolicy', 'signal']);
    expect(init).toMatchObject({ method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' });
    const sent = JSON.parse(init.body as string) as { method: string; params: Record<string, unknown> };
    expect(sent.method).toBe('query');
    expect(sent.params).toEqual({ request_type: 'call_function', finality: 'optimistic', account_id: 'signer.test', method_name: 'get_config', args_base64: 'e30=' });
    expect(answer.bodyUsed).toBe(false);
    expect(pulled).toBe(0);
    expect(cancelled).toBe(false);
  });

  it('any answer is the same to it: an error status, a body that is not JSON, a body that never ends', async () => {
    const endless = () => new ReadableStream<Uint8Array>({ pull: (c) => c.enqueue(new Uint8Array(65_536)) }, { highWaterMark: 0 });
    for (const answer of [new Response('no', { status: 500 }), new Response('<html>', { status: 200 }), new Response(endless(), { status: 200 })]) {
      const near = new NearView(ENDS, 'signer.test', 'relayer.test', async () => answer);
      await expect(near.warmSecond()).resolves.toBe(true);
      expect(answer.bodyUsed).toBe(false);
    }
  });

  it(`ends with the caller’s signal, and by itself after WARM_SECOND_TIMEOUT_MS (${WARM_SECOND_TIMEOUT_MS} ms)`, async () => {
    expect(WARM_SECOND_TIMEOUT_MS).toBe(5_000);
    let signal: AbortSignal | undefined;
    const near = new NearView(ENDS, 'signer.test', 'relayer.test', (_url, init) => {
      signal = init!.signal!;
      return new Promise<Response>((_, reject) => signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
    });
    const ctl = new AbortController();
    const warm = near.warmSecond(ctl.signal);
    expect(signal!.aborted).toBe(false);
    ctl.abort();
    await expect(warm).rejects.toThrow();
    expect(signal!.aborted).toBe(true);
  });

  it('no second provider (none named, the same one twice, not a URL): nothing is sent', async () => {
    for (const ends of [{ rpc: ENDS.rpc }, { rpc: ENDS.rpc, rpcFallback: `${ENDS.rpc}/` }, { rpc: ENDS.rpc, rpcFallback: 'not a url' }]) {
      let calls = 0;
      const near = new NearView(ends, 'signer.test', 'relayer.test', async () => {
        calls += 1;
        return new Response('{}');
      });
      await expect(near.warmSecond()).resolves.toBe(false);
      expect(calls).toBe(0);
    }
  });
});

describe('issuerApi.warm', () => {
  it('one OPTIONS to google-match: no body, no headers, no credentials, no referrer; the answer is neither read nor cancelled', async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      cancel() {
        cancelled = true;
      },
    });
    const answer = new Response(body, { status: 200 });
    const api = issuerApi('https://issuer.test/anything', async (url, init) => {
      seen.push({ url: String(url), init: init ?? {} });
      return answer;
    });
    await expect(api.warm!()).resolves.toBeUndefined();
    expect(seen).toHaveLength(1);
    const { url, init } = seen[0]!;
    expect(url).toBe('https://issuer.test/v1/email/google-match');
    expect(Object.keys(init).sort()).toEqual(['cache', 'credentials', 'method', 'referrerPolicy', 'signal']);
    expect(init).toMatchObject({ method: 'OPTIONS', cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
    // Left as it came: a cancelled answer can end the connection the request was sent to open.
    expect(answer.bodyUsed).toBe(false);
    expect(cancelled).toBe(false);
  });

  it('D1006: `google-record` names that address instead, the same request otherwise; anything else is google-match', async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const api = issuerApi('https://issuer.test', async (url, init) => {
      seen.push({ url: String(url), init: init ?? {} });
      return new Response(null, { status: 204 });
    });
    await api.warm!(undefined, 'google-record');
    await api.warm!(undefined, 'google-match');
    await api.warm!(undefined, '../start' as never);
    expect(seen.map((s) => s.url)).toEqual(['https://issuer.test/v1/email/google-record', 'https://issuer.test/v1/email/google-match', 'https://issuer.test/v1/email/google-match']);
    for (const { init } of seen) {
      expect(Object.keys(init).sort()).toEqual(['cache', 'credentials', 'method', 'referrerPolicy', 'signal']);
      expect(init).toMatchObject({ method: 'OPTIONS', cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
    }
  });

  it(`ends with the caller’s signal, and by itself after WARM_TIMEOUT_MS (${WARM_TIMEOUT_MS} ms)`, async () => {
    expect(WARM_TIMEOUT_MS).toBe(5_000);
    const api = issuerApi('https://issuer.test', (_url, init) => new Promise<Response>((_, reject) => init!.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))));
    const ctl = new AbortController();
    const warm = api.warm!(ctl.signal);
    ctl.abort();
    await expect(warm).rejects.toThrow();
  });

  it('a refusal or an error answer is not an error of its own: nothing is read from it', async () => {
    for (const status of [204, 403, 500]) {
      const api = issuerApi('https://issuer.test', async () => new Response(null, { status }));
      await expect(api.warm!()).resolves.toBeUndefined();
    }
  });
});
