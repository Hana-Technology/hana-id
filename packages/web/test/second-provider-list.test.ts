// The second NEAR provider as a short pinned list (`rpcFallback`, then the manifest's `rpcFallbackSpares`): after the
// second provider answered HTTP 429 for minutes (sandbox-dev, 2026-12-21), every linked sign-in said path_unconfirmed.
// Now a FAILED second-provider read moves to the next entry; an answer never does, whatever it says; `rpc` is never
// replaced; and the whole read keeps one read's time limit (src/path-check.ts `firstAnswerInTurn`, src/near-call.ts
// `secondEndpoints`, src/vault/near.ts and src/auth/near-rpc.ts `independent`). Fakes only: no request leaves the test.
import { type IdentityView, identityKeyHex } from '@hana-id/core';
import { describe, expect, it } from 'vitest';
import { nearReader } from '../src/auth/near-rpc.ts';
import { MAX_SECOND_PROVIDERS, NEAR_RPC_TIMEOUT_MS, NearMalformedAnswer, secondEndpoints } from '../src/near-call.ts';
import { type IndependentViews, NEXT_PROVIDER_MIN_MS, PathCheckError, confirmPath, firstAnswerInTurn } from '../src/path-check.ts';
import { retriedViews } from '../src/vault/login.ts';
import { NearView } from '../src/vault/near.ts';
import { readPasskeySettings } from '../src/vault/passkey.ts';

const RPC = 'https://rpc.fastnear.test';
const DRPC = 'https://near-testnet.drpc.test';
const ZAN = 'https://api.zan.test/near-testnet';
const THIRD = 'https://rpc.third.test';
const ENDS = { rpc: RPC, rpcFallback: DRPC, rpcFallbackSpares: [ZAN] };

describe('secondEndpoints', () => {
  it('rpcFallback first, then the spares in order; nothing without an independent rpcFallback', () => {
    expect(secondEndpoints(ENDS)).toEqual([DRPC, ZAN]);
    expect(secondEndpoints({ rpc: RPC, rpcFallback: DRPC })).toEqual([DRPC]);
    expect(secondEndpoints({ rpc: RPC, rpcFallbackSpares: [ZAN] })).toEqual([]);
    expect(secondEndpoints({ rpc: RPC, rpcFallback: RPC, rpcFallbackSpares: [ZAN] })).toEqual([]);
  });

  it('drops a spare on rpc’s or an earlier entry’s origin (never rpc twice, never one provider asked as two), and caps the list', () => {
    expect(secondEndpoints({ ...ENDS, rpcFallbackSpares: [`${RPC}/other`, `${DRPC}/again`, ZAN, `${ZAN}/x`, 'not a url'] })).toEqual([DRPC, ZAN]);
    // A host a CSP source can't name plainly (a wildcard, a `;` that would split the directive) is never asked.
    expect(secondEndpoints({ ...ENDS, rpcFallbackSpares: ['https://*', 'https://*.zan.test/x', 'https://a;b.zan.test', ZAN] })).toEqual([DRPC, ZAN]);
    const many = Array.from({ length: 5 }, (_, i) => `https://spare-${i}.test`);
    expect(MAX_SECOND_PROVIDERS).toBe(3);
    expect(secondEndpoints({ ...ENDS, rpcFallbackSpares: many })).toEqual([DRPC, many[0], many[1]]);
  });
});

/** A fake clock for `firstAnswerInTurn`. */
const clock = () => {
  const c = { t: 0, now: () => c.t };
  return c;
};
type Try = 'ok' | 'fail' | 'malformed' | { slow: number; then: 'ok' | 'fail' } | { answer: unknown };

/** Tries that go as `steps` says, each recording the time limit it was given. */
function tries(c: ReturnType<typeof clock>, steps: Try[]) {
  const limits: number[] = [];
  const list = steps.map((step, i) => async (timeoutMs: number) => {
    limits[i] = timeoutMs;
    if (step === 'ok') return `answer ${i}`;
    if (step === 'fail') throw new Error('NEAR RPC HTTP 429');
    if (step === 'malformed') throw new NearMalformedAnswer('NEAR RPC: malformed response');
    if ('answer' in step) return step.answer;
    c.t += step.slow;
    if (step.then === 'fail') throw new Error('NEAR RPC: no answer in time');
    return `answer ${i}`;
  });
  return { list, limits, asked: () => limits.filter((l) => l !== undefined).length };
}

describe('firstAnswerInTurn', () => {
  it('a failure moves to the next entry, which gets what is left of the one bound', async () => {
    const c = clock();
    const t = tries(c, [{ slow: 400, then: 'fail' }, 'ok']);
    expect(await firstAnswerInTurn(t.list, { boundMs: 8_000, now: c.now })).toBe('answer 1');
    expect(t.limits).toEqual([8_000, 7_600]);
  });

  it('an answer ends the list, whatever it says: a disagreeing one is the caller’s to judge, never skipped past', async () => {
    const c = clock();
    const t = tries(c, [{ answer: { status: 'own', lie: true } }, 'ok']);
    expect(await firstAnswerInTurn(t.list, { boundMs: 8_000, now: c.now })).toEqual({ status: 'own', lie: true });
    expect(t.asked()).toBe(1);
  });

  it('a malformed answer is final: thrown as it is, no next entry', async () => {
    const c = clock();
    const t = tries(c, ['malformed', 'ok']);
    await expect(firstAnswerInTurn(t.list, { boundMs: 8_000, now: c.now })).rejects.toBeInstanceOf(NearMalformedAnswer);
    expect(t.asked()).toBe(1);
  });

  it('every entry failing fails, with the last failure', async () => {
    const c = clock();
    const t = tries(c, ['fail', { slow: 10, then: 'fail' }, 'fail']);
    await expect(firstAnswerInTurn(t.list, { boundMs: 8_000, now: c.now })).rejects.toThrow('NEAR RPC HTTP 429');
    expect(t.asked()).toBe(3);
    await expect(firstAnswerInTurn([], { boundMs: 8_000, now: c.now })).rejects.toThrow('no second provider');
  });

  it('the time bound holds: a timeout leaves no next entry, and none is asked with less than NEXT_PROVIDER_MIN_MS left', async () => {
    const c = clock();
    const late = tries(c, [{ slow: 8_000, then: 'fail' }, 'ok']);
    await expect(firstAnswerInTurn(late.list, { boundMs: 8_000, now: c.now })).rejects.toThrow('no answer in time');
    expect(late.asked()).toBe(1);
    const d = clock();
    const nearly = tries(d, [{ slow: 8_000 - NEXT_PROVIDER_MIN_MS + 1, then: 'fail' }, 'ok']);
    await expect(firstAnswerInTurn(nearly.list, { boundMs: 8_000, now: d.now })).rejects.toThrow();
    expect(nearly.asked()).toBe(1);
    // Three entries: each later one gets only what is left, and the sum of the limits never passes the bound.
    const e = clock();
    const three = tries(e, [{ slow: 3_000, then: 'fail' }, { slow: 3_000, then: 'fail' }, { slow: 1_500, then: 'ok' }]);
    expect(await firstAnswerInTurn(three.list, { boundMs: 8_000, now: e.now })).toBe('answer 2');
    expect(three.limits).toEqual([8_000, 5_000, 2_000]);
    expect(e.t).toBeLessThanOrEqual(8_000);
  });

  it('an aborted sign-in asks no further entry', async () => {
    const c = clock();
    const ended = new AbortController();
    const t = tries(c, ['fail', 'ok']);
    const first = t.list[0]!;
    t.list[0] = async (ms) => {
      ended.abort();
      return first(ms);
    };
    await expect(firstAnswerInTurn(t.list, { boundMs: 8_000, now: c.now, signal: ended.signal })).rejects.toThrow('429');
    expect(t.asked()).toBe(1);
  });
});

// The readers over fake providers: each answers per endpoint, per view.
const S = 's1';
const G = { provider: 'google', sub: '110248495921238986420' };
const E = { provider: 'email', sub: `e1.${'Q'.repeat(43)}` };
const A = { provider: 'email', sub: `e1.${'A'.repeat(43)}` };
const memberView = { key: identityKeyHex(S, G.provider, G.sub), status: 'member', opened: false, root: E, effective_at_ms: 1, account_epoch: 1 };
const ownView = (who: { provider: string; sub: string }) => ({ key: identityKeyHex(S, who.provider, who.sub), status: 'own', opened: true, account_epoch: 0 });
const member: IdentityView = { key: identityKeyHex(S, G.provider, G.sub), status: 'member', opened: false, root: E, effectiveAtMs: 1, accountEpoch: 1 };

type Behaviour = 'honest' | 'liar' | 'shape' | 429 | 503 | 'html' | 'error-answer' | 'hang' | 'null-error' | 'null-error-liar' | { body: unknown };
const bytes = (v: unknown) => Array.from(new TextEncoder().encode(JSON.stringify(v)));
const PASSKEY_CONFIG = { origins: [['id.example', 'https://id.example']], pending_origins: [] };

/** A fetch over fake providers (`by` endpoint): every request recorded as `endpoint method`. */
function providers(by: Record<string, Behaviour>, onRequest?: (endpoint: string) => void) {
  const asked: string[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const endpoint = Object.keys(by).find((e) => url === e || url.startsWith(`${e}/`)) ?? url;
    const body = JSON.parse(String(init?.body)) as { method: string; params: { method_name?: string; args_base64?: string; request_type?: string; block_id?: string } };
    const method = body.params.method_name ?? body.params.request_type ?? body.method;
    asked.push(`${endpoint} ${method}`);
    onRequest?.(endpoint);
    const how = by[endpoint] ?? 503;
    if (how === 'hang') {
      return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
    }
    if (typeof how === 'number') return new Response('{}', { status: how });
    if (how === 'html') return new Response('<html>rate limited</html>', { status: 200 });
    if (how === 'error-answer') return Response.json({ jsonrpc: '2.0', id: 'x', error: { name: 'HANDLER_ERROR' } });
    if (typeof how === 'object') return Response.json({ jsonrpc: '2.0', id: 'x', ...(how.body as object) });
    // `"error": null` beside the result: some nodes send it, and it is no error.
    const extra = how === 'null-error' || how === 'null-error-liar' ? { error: null } : {};
    const lying = how === 'liar' || how === 'null-error-liar';
    if (method === 'block') return Response.json({ jsonrpc: '2.0', id: 'x', ...extra, result: { header: { hash: body.params.block_id } } });
    if (method === 'view_access_key') return Response.json({ jsonrpc: '2.0', id: 'x', ...extra, result: { nonce: lying ? 9 : 5, block_height: 10 } });
    let value: unknown;
    if (body.params.request_type === 'view_account') value = null;
    if (method === 'get_identity') {
      const args = JSON.parse(atob(body.params.args_base64!)) as { sub: string };
      const lie = lying;
      value = args.sub === G.sub ? (lie ? { ...memberView, root: A } : memberView) : ownView(args.sub === E.sub ? E : A);
      if (how === 'shape') value = { not: 'an identity view' };
    } else if (method === 'get_passkey_config') value = lying ? { origins: [['evil.example', 'https://evil.example']], pending_origins: [] } : PASSKEY_CONFIG;
    else if (method === 'scope_for_client') value = S;
    if (body.params.request_type === 'view_account') {
      return Response.json({ jsonrpc: '2.0', id: 'x', ...extra, result: { code_hash: lying ? 'LIE' : 'HASH', block_height: 1 } });
    }
    return Response.json({ jsonrpc: '2.0', id: 'x', ...extra, result: { result: bytes(value), block_height: 1 } });
  }) as typeof fetch;
  return { fetchFn, asked, to: (endpoint: string) => asked.filter((a) => a.startsWith(`${endpoint} `)) };
}

/** Both readers that confirm a path: the vault's and the export window's / Passport Home's. */
const readers: [string, (f: typeof fetch, signal?: AbortSignal) => IndependentViews][] = [
  ['vault NearView', (f, signal) => new NearView(ENDS, 'signer.test', 'relayer.test', f).independent(signal)!],
  ['auth nearReader', (f) => nearReader(ENDS, f).independent('signer.test')!],
];
const verdict = async (views: IndependentViews) =>
  confirmPath({ scopeId: S, via: G, viaView: member, path: E, views }).then(
    () => 'confirmed',
    (e: unknown) => (e instanceof PathCheckError ? e.reason : e),
  );

describe('a linked identity’s path over the list (confirmPath)', () => {
  for (const [name, make] of readers) {
    it(`${name}: the second provider’s 429, then ZAN agreeing: confirmed`, async () => {
      const p = providers({ [RPC]: 'honest', [DRPC]: 429, [ZAN]: 'honest' });
      expect(await verdict(make(p.fetchFn))).toBe('confirmed');
      // Both views (the member's and the root's) went to dRPC first, then ZAN; rpc was asked once each.
      expect(p.to(DRPC).length).toBe(2);
      expect(p.to(ZAN).length).toBe(2);
      expect(p.to(RPC).length).toBe(2);
    });

    it(`${name}: the same after a 503, an error answer, or no answer in time`, async () => {
      for (const how of [503, 'error-answer'] as const) {
        const p = providers({ [RPC]: 'honest', [DRPC]: how, [ZAN]: 'honest' });
        expect(await verdict(make(p.fetchFn)), String(how)).toBe('confirmed');
      }
    });

    it(`${name}: the second provider disagreeing: disputed, and ZAN is never asked`, async () => {
      const p = providers({ [RPC]: 'honest', [DRPC]: 'liar', [ZAN]: 'honest' });
      expect(await verdict(make(p.fetchFn))).toBe('path_disputed');
      expect(p.to(ZAN)).toEqual([]);
    });

    it(`${name}: the second provider malformed: refused as today, and no fallback to ZAN`, async () => {
      // A shape the parser refuses is disputed; a body that is not JSON is refused unconfirmed, as before the list
      // (confirmPath counts a reader's throw as unreachable). Either way it is final: ZAN is never asked.
      for (const [how, reason] of [['shape', 'path_disputed'], ['html', 'path_unconfirmed']] as const) {
        const p = providers({ [RPC]: 'honest', [DRPC]: how, [ZAN]: 'honest' });
        expect(await verdict(make(p.fetchFn)), how).toBe(reason);
        expect(p.to(ZAN), how).toEqual([]);
      }
    });

    it(`${name}: \`"error": null\` beside a result is an answer, not a failure: never a way past a disagreement`, async () => {
      const lie = providers({ [RPC]: 'honest', [DRPC]: 'null-error-liar', [ZAN]: 'honest' });
      expect(await verdict(make(lie.fetchFn))).toBe('path_disputed');
      expect(lie.to(ZAN)).toEqual([]);
      const ok = providers({ [RPC]: 'honest', [DRPC]: 'null-error', [ZAN]: 'honest' });
      expect(await verdict(make(ok.fetchFn))).toBe('confirmed');
      expect(ok.to(ZAN)).toEqual([]);
    });

    it(`${name}: every second provider failing: path_unconfirmed`, async () => {
      const p = providers({ [RPC]: 'honest', [DRPC]: 429, [ZAN]: 503 });
      expect(await verdict(make(p.fetchFn))).toBe('path_unconfirmed');
    });

    it(`${name}: the primary failing: still unconfirmed, and no second provider stands in for it`, async () => {
      const p = providers({ [RPC]: 429, [DRPC]: 'honest', [ZAN]: 'honest' });
      expect(await verdict(make(p.fetchFn))).toBe('path_unconfirmed');
      // dRPC answered its own reads only (one per view), and ZAN, after an answering dRPC, nothing.
      expect(p.to(DRPC).length).toBe(2);
      expect(p.to(ZAN)).toEqual([]);
      expect(p.to(RPC).length).toBe(2);
    });

    it(`${name}: the list keeps the second provider’s failure from ever replacing rpc`, async () => {
      // A lying rpc beside honest seconds: disputed, as before.
      const p = providers({ [RPC]: 'liar', [DRPC]: 429, [ZAN]: 'honest' });
      expect(await verdict(make(p.fetchFn))).toBe('path_disputed');
    });
  }

  it('the abort signal (the sign-in’s end) stops further tries', async () => {
    const ended = new AbortController();
    const p = providers({ [RPC]: 'honest', [DRPC]: 429, [ZAN]: 'honest' }, (endpoint) => {
      if (endpoint === DRPC) ended.abort();
    });
    expect(await verdict(new NearView(ENDS, 'signer.test', 'relayer.test', p.fetchFn).independent(ended.signal)!)).toBe('path_unconfirmed');
    expect(p.to(ZAN)).toEqual([]);
  });

  it('the time bound holds: a hung second provider uses the read’s limit, leaving nothing for ZAN; a fast failure leaves the rest', async () => {
    const LIMIT = NEXT_PROVIDER_MIN_MS + 200;
    const hung = providers({ [RPC]: 'honest', [DRPC]: 'hang', [ZAN]: 'honest' });
    const began = performance.now();
    expect(await verdict(new NearView(ENDS, 'signer.test', 'relayer.test', hung.fetchFn, LIMIT).independent()!)).toBe('path_unconfirmed');
    expect(performance.now() - began).toBeLessThan(LIMIT + 600);
    expect(hung.to(ZAN)).toEqual([]);
    // The worst case is unchanged: one view's limit (8 s by default), however long the list.
    expect(new NearView(ENDS, 's', 'r', hung.fetchFn).viewTimeoutMs).toBe(NEAR_RPC_TIMEOUT_MS);
    const fast = providers({ [RPC]: 'honest', [DRPC]: 429, [ZAN]: 'honest' });
    expect(await verdict(new NearView(ENDS, 'signer.test', 'relayer.test', fast.fetchFn, LIMIT).independent()!)).toBe('confirmed');
  });

  it('the vault’s retried views: a list that fails as a whole is tried once more from its first entry, in the same bound', async () => {
    let drpc = 0;
    const p = providers({ [RPC]: 'honest', [DRPC]: 'honest', [ZAN]: 503 });
    const flaky = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === DRPC && ++drpc <= 2) return new Response('{}', { status: 429 });
      return p.fetchFn(input, init);
    }) as typeof fetch;
    const t = { setTimeout: (fn: () => void) => globalThis.setTimeout(fn, 0), clearTimeout: (h: unknown) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>) };
    const views = retriedViews({ near: new NearView(ENDS, 'signer.test', 'relayer.test', flaky), timers: t, perfNow: () => performance.now() }, new AbortController().signal)!;
    expect(await verdict(views)).toBe('confirmed');
    // Two views: dRPC 429 and ZAN 503 for each, then the pause, then dRPC answering each.
    expect(drpc).toBe(4);
    expect(p.to(ZAN).length).toBe(2);
  });
});

describe('the other two-provider reads over the list', () => {
  const clockTimers = { setTimeout: (fn: () => void) => globalThis.setTimeout(fn, 0), clearTimeout: (h: unknown) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>) };
  const settings = (near: NearView) =>
    readPasskeySettings(retriedViews({ near, timers: clockTimers, perfNow: () => performance.now() }, new AbortController().signal)!, S, () => 0).then(
      (r) => r,
      (e: { code?: string }) => e.code,
    );

  it('the passkey check: dRPC’s 429, then ZAN agreeing, passes; a disagreeing dRPC never reaches ZAN', async () => {
    const ok = providers({ [RPC]: 'honest', [DRPC]: 429, [ZAN]: 'honest' });
    expect(await settings(new NearView(ENDS, 's', 'r', ok.fetchFn))).toEqual({ origins: [{ rpId: 'id.example', origin: 'https://id.example' }] });
    expect(ok.to(ZAN).length).toBeGreaterThan(0);
    const liar = providers({ [RPC]: 'honest', [DRPC]: 'liar', [ZAN]: 'honest' });
    expect(await settings(new NearView(ENDS, 's', 'r', liar.fetchFn))).toBe('providers_disagree');
    expect(liar.to(ZAN)).toEqual([]);
    const down = providers({ [RPC]: 'honest', [DRPC]: 429, [ZAN]: 429 });
    expect(await settings(new NearView(ENDS, 's', 'r', down.fetchFn))).toBe('chain_unreadable');
  });

  it('a contract’s code on two providers (D900): dRPC failing, ZAN answers as the second; an answer of dRPC’s is final', async () => {
    const p = providers({ [RPC]: 'honest', [DRPC]: 429, [ZAN]: 'honest' });
    expect(await new NearView(ENDS, 's', 'r', p.fetchFn).contractCode('app.test', 2_000)).toEqual([
      { codeHash: 'HASH', global: false },
      { codeHash: 'HASH', global: false },
    ]);
    expect(p.to(ZAN).length).toBe(1);
    const liar = providers({ [RPC]: 'honest', [DRPC]: 'liar', [ZAN]: 'honest' });
    expect((await new NearView(ENDS, 's', 'r', liar.fetchFn).contractCode('app.test', 2_000)).map((c) => c?.codeHash)).toEqual(['HASH', 'LIE']);
    expect(liar.to(ZAN)).toEqual([]);
    const bad = providers({ [RPC]: 'honest', [DRPC]: 'html', [ZAN]: 'honest' });
    await expect(new NearView(ENDS, 's', 'r', bad.fetchFn).contractCode('app.test', 2_000)).rejects.toBeInstanceOf(NearMalformedAnswer);
    expect(bad.to(ZAN)).toEqual([]);
  });

  it('contract code: a no-error body out of shape, or a lie beside `"error": null`, is final; an error body moves on', async () => {
    const near = (p: ReturnType<typeof providers>) => new NearView(ENDS, 's', 'r', p.fetchFn);
    const odd = providers({ [RPC]: 'honest', [DRPC]: { body: { result: { amount: '1' } } }, [ZAN]: 'honest' });
    await expect(near(odd).contractCode('app.test', 2_000)).rejects.toBeInstanceOf(NearMalformedAnswer);
    expect(odd.to(ZAN)).toEqual([]);
    const nullLie = providers({ [RPC]: 'honest', [DRPC]: 'null-error-liar', [ZAN]: 'honest' });
    expect((await near(nullLie).contractCode('app.test', 2_000)).map((c) => c?.codeHash)).toEqual(['HASH', 'LIE']);
    expect(nullLie.to(ZAN)).toEqual([]);
    const errorBody = providers({ [RPC]: 'honest', [DRPC]: { body: { error: { name: 'HANDLER_ERROR', cause: { name: 'INTERNAL_ERROR' } } } }, [ZAN]: 'honest' });
    expect((await near(errorBody).contractCode('app.test', 2_000)).map((c) => c?.codeHash)).toEqual(['HASH', 'HASH']);
    expect(errorBody.to(ZAN).length).toBe(1);
  });

  it('a test app’s block check over the list: a failure moves on; UNKNOWN_BLOCK is an answer; a no-error body out of shape is final', async () => {
    const near = (p: ReturnType<typeof providers>) => new NearView(ENDS, 's', 'r', p.fetchFn);
    const H = 'BLOCKHASH1111111111111111111111111111111111';
    const down = providers({ [RPC]: 'honest', [DRPC]: 429, [ZAN]: 'honest' });
    expect(await near(down).blockExists(H, true)).toEqual([true, true]);
    expect(down.to(ZAN)).toEqual([`${ZAN} block`]);
    const unknown = providers({ [RPC]: 'honest', [DRPC]: { body: { error: { name: 'HANDLER_ERROR', cause: { name: 'UNKNOWN_BLOCK' } } } }, [ZAN]: 'honest' });
    expect(await near(unknown).blockExists(H, true)).toEqual([true, false]);
    expect(unknown.to(ZAN)).toEqual([]);
    for (const odd of [{ result: 'not a block' }, {}]) {
      const p = providers({ [RPC]: 'honest', [DRPC]: { body: odd }, [ZAN]: 'honest' });
      await expect(near(p).blockExists(H, true), JSON.stringify(odd)).rejects.toBeInstanceOf(NearMalformedAnswer);
      expect(p.to(ZAN)).toEqual([]);
    }
    const nullError = providers({ [RPC]: 'honest', [DRPC]: 'null-error', [ZAN]: 'honest' });
    expect(await near(nullError).blockExists(H, true)).toEqual([true, true]);
    expect(nullError.to(ZAN)).toEqual([]);
  });

  it('a test app’s key read over the list: a failure moves on; a string nonce or an unknown "missing" spelling is final', async () => {
    const near = (p: ReturnType<typeof providers>) => new NearView(ENDS, 's', 'r', p.fetchFn);
    const read = (p: ReturnType<typeof providers>) => near(p).accessKey('app.test', 'ed25519:KEY', true).then((r) => r.map((k) => (k === null ? null : Number(k.nonce))));
    const down = providers({ [RPC]: 'honest', [DRPC]: 503, [ZAN]: 'honest' });
    expect(await read(down)).toEqual([5, 5]);
    expect(down.to(ZAN).length).toBe(1);
    const errorAnswer = providers({ [RPC]: 'honest', [DRPC]: 'error-answer', [ZAN]: 'honest' });
    expect(await read(errorAnswer)).toEqual([5, 5]);
    expect(errorAnswer.to(ZAN).length).toBe(1);
    const missing = providers({ [RPC]: 'honest', [DRPC]: { body: { error: { name: 'HANDLER_ERROR', cause: { name: 'UNKNOWN_ACCESS_KEY' } } } }, [ZAN]: 'honest' });
    expect(await read(missing)).toEqual([5, null]);
    expect(missing.to(ZAN)).toEqual([]);
    for (const odd of [{ result: { nonce: '5', block_height: 10 } }, { result: { error: 'no such key here' } }, { result: { amount: '1' } }]) {
      const p = providers({ [RPC]: 'honest', [DRPC]: { body: odd }, [ZAN]: 'honest' });
      await expect(read(p), JSON.stringify(odd)).rejects.toBeInstanceOf(NearMalformedAnswer);
      expect(p.to(ZAN), JSON.stringify(odd)).toEqual([]);
    }
    const nullLie = providers({ [RPC]: 'honest', [DRPC]: 'null-error-liar', [ZAN]: 'honest' });
    expect(await read(nullLie)).toEqual([5, 9]);
    expect(nullLie.to(ZAN)).toEqual([]);
  });

  it('the plain fallback is unchanged: rpc, then rpcFallback, never a spare', async () => {
    const p = providers({ [RPC]: 429, [DRPC]: 503, [ZAN]: 'honest' });
    await expect(new NearView(ENDS, 's', 'r', p.fetchFn).view('get_config', {})).rejects.toThrow();
    await expect(nearReader(ENDS, p.fetchFn).view('s', 'get_config', {})).rejects.toThrow();
    expect(p.to(ZAN)).toEqual([]);
    expect(p.to(DRPC).length).toBe(2);
  });

  it('the warm-up opens rpcFallback alone: no spare hears of a sign-in', async () => {
    const p = providers({ [RPC]: 'honest', [DRPC]: 'honest', [ZAN]: 'honest', [THIRD]: 'honest' });
    expect(await new NearView({ ...ENDS, rpcFallbackSpares: [ZAN, THIRD] }, 's', 'r', p.fetchFn).warmSecond()).toBe(true);
    expect(p.asked).toEqual([`${DRPC} get_config`]);
  });

  it('an env without spares reads exactly as before: one second provider, its failure final', async () => {
    const p = providers({ [RPC]: 'honest', [DRPC]: 429, [ZAN]: 'honest' });
    expect(await verdict(new NearView({ rpc: RPC, rpcFallback: DRPC }, 's', 'r', p.fetchFn).independent()!)).toBe('path_unconfirmed');
    expect(p.to(ZAN)).toEqual([]);
  });
});
