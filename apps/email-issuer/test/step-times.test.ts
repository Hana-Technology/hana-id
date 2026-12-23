// The step times on the `request` line of google-match, google-record and verify (src/timing.ts, src/log.ts): what each
// step holds, on a simulated clock (`Slow`) that moves only when a faked outside answer arrives, as the Workers clock
// does; the reads that ran side by side still do; a failed request logs the steps it reached; nothing but named steps,
// whole milliseconds and true or false can be written; a broken clock changes no answer.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { emailSub } from '@hana-id/email';
import { NearChain } from '../src/chain.ts';
import type { Env } from '../src/env.ts';
import { GOOGLE_JWKS_URL } from '@hana-id/jwks';
import { Google } from '../src/google.ts';
import { type LogFields, STEPS, log } from '../src/log.ts';
import { StepTimes, timed } from '../src/timing.ts';
import { GOOGLE_CLIENT, type GoogleAccount, type Harness, type TestApp, captureLogs, env, harness, nonceFor, seedApp, sessionCommitment, uid } from './helpers.ts';

afterEach(() => void vi.restoreAllMocks());

/** Simulated time: `wait(ms)` ends when every wait due before it has, and `Date.now` reads the last one's end. */
class Slow {
  t = 1_800_000_000_000;
  private waits: { due: number; go: () => void }[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  constructor() {
    vi.spyOn(Date, 'now').mockImplementation(() => this.t);
  }
  wait(ms: number): Promise<void> {
    return new Promise((go) => {
      this.waits.push({ due: this.t + ms, go });
      this.arm();
    });
  }
  private arm(): void {
    if (this.timer) clearTimeout(this.timer);
    // Real time enough for every read started side by side to have asked for its own wait.
    this.timer = setTimeout(() => {
      this.waits.sort((a, b) => a.due - b.due);
      const next = this.waits.shift();
      if (!next) return;
      this.t = Math.max(this.t, next.due);
      next.go();
      if (this.waits.length > 0) this.arm();
    }, 25);
  }
}

const MS = { limit: 44, app: 45, get_scope: 238, get_config: 200, jwks: 60, tokeninfo: 100, userinfo: 130, hint: 45, get_identity: 233, get_account: 340, signers: 7 };

/** A harness whose outside answers take `MS`, read through the real NearChain over two providers. */
async function slow(): Promise<{ h: Harness; clock: Slow; down: Set<string>; ms: typeof MS }> {
  const h0 = await harness();
  const clock = new Slow();
  const ms = { ...MS };
  const down = new Set<string>();
  const { chain, google } = h0;
  const views: Record<string, (a: Record<string, string>) => Promise<unknown>> = {
    get_scope: async (a) => {
      const s = await chain.scope(a.scope_id!);
      return s && { clients: s.clients, allow_shared: s.allowShared, action_nonce: s.actionNonce };
    },
    get_config: async () => ({ shared_clients: chain.shared.map((c) => ['google', c]), unrecorded_wallets: chain.unrecorded }),
    get_identity: async (a) => {
      const i = await chain.identity(a.scope_id!, a.provider!, a.sub!);
      return { key: i.key, status: i.status, opened: i.opened, root: i.root, account_epoch: i.accountEpoch };
    },
    get_account: (a) => chain.account(a.scope_id!, a.provider!, a.sub!),
  };
  const rpc = (async (url: string, init: RequestInit) => {
    const { params } = JSON.parse(init.body as string) as { params: { method_name: keyof typeof views & keyof typeof MS; args_base64: string } };
    if (down.has(url) || down.has(params.method_name)) return new Response('', { status: 503 });
    await clock.wait(ms[params.method_name]);
    const answer = await views[params.method_name]!(JSON.parse(atob(params.args_base64)) as Record<string, string>);
    return Response.json({ result: { result: [...new TextEncoder().encode(JSON.stringify(answer))] } });
  }) as unknown as typeof fetch;
  const googleFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    await clock.wait(url.includes('tokeninfo') ? ms.tokeninfo : url.includes('userinfo') ? ms.userinfo : ms.jwks);
    return google.fetch(input, init);
  }) as typeof fetch;
  const real = h0.deps.env;
  const slowCall = <T extends object>(target: T, names: Partial<Record<string, number>>): T =>
    new Proxy(target, {
      get: (t, p) => {
        const f = (t as Record<string | symbol, unknown>)[p];
        if (typeof f !== 'function') return f;
        const wait = names[String(p)];
        const run = (...a: unknown[]): unknown => (t as Record<string | symbol, (...x: unknown[]) => unknown>)[p]!(...a);
        return wait === undefined ? run : async (...a: unknown[]) => (await clock.wait(wait), run(...a));
      },
    });
  const slowEnv = {
    ...real,
    API: { appByKey: async (i: { pk: string }) => (await clock.wait(ms.app), real.API!.appByKey(i)), appById: async (i: { appId: string }) => (await clock.wait(ms.app), real.API!.appById(i)) },
    DB: slowCall(real.DB, { batch: ms.hint }),
    RATE_LIMITER: { idFromName: (n: string) => real.RATE_LIMITER.idFromName(n), get: (id: DurableObjectId) => slowCall(real.RATE_LIMITER.get(id), { hit: ms.limit }) },
  } as unknown as Env;
  Object.assign(h0.deps, {
    env: slowEnv,
    now: () => clock.t,
    chain: new NearChain(['https://one.test', 'https://two.test'], env.SIGNER_ACCOUNT, rpc, () => clock.t),
    google: new Google(googleFetch, () => clock.t),
    signers: ((signers) => async () => (await clock.wait(ms.signers), signers()))(h0.deps.signers),
  });
  h0.clock.now = clock.t;
  return { h: h0, clock, down, ms };
}

type Line = Record<string, unknown> & { phases?: Record<string, number> };
const requestLines = (lines: string[]): Line[] => lines.map((l) => JSON.parse(l) as Line).filter((l) => l.event === 'request');

async function google(h: Harness, clock: Slow, app: TestApp, acc: GoogleAccount, o: { path?: 'match' | 'record'; pk?: string; nonce?: string } = {}) {
  const c = sessionCommitment(app.scope, clock.t);
  const nowS = Math.floor(clock.t / 1000);
  const googleIdToken = await h.google.idToken(acc, GOOGLE_CLIENT, o.nonce ?? nonceFor(c), { iat: nowS, exp: nowS + 3600 });
  const b = { pk: o.pk ?? app.pk, accessToken: h.google.accessToken(acc, GOOGLE_CLIENT), googleIdToken, commitment: c.json };
  const record = o.path === 'record';
  const { result, lines } = await captureLogs(() => h.call(`/v1/email/google-${record ? 'record' : 'match'}`, record ? b : { ...b, link: true }));
  const [line] = requestLines(lines);
  return { res: result, body: (await result.json()) as Record<string, unknown>, line: line! };
}
const SHARED = { scope: { google: [GOOGLE_CLIENT], allowShared: true } };
const account = (): GoogleAccount => ({ sub: `1${Math.floor(Math.random() * 1e15)}`, email: `t${uid().replace(/[^a-z0-9]/gu, '')}@gmail.com` });

// First in this file: `firstInInstance` is this instance's own memory.
describe('google-match', () => {
  it('a first sign-in: every step, the reads side by side counted once in the total; then a second one, its caches held', async () => {
    const { h, clock } = await slow();
    // Shared Google clients: `get_config` is needed. It and Google's keys start once the app has passed, beside `get_scope`.
    const app = await seedApp(h, SHARED);
    const first = await google(h, clock, app, account());
    expect(first.res.status).toBe(200);
    expect(first.line).toEqual({
      level: 'info', ts: expect.any(String), service: 'email-issuer', event: 'request', requestId: expect.any(String), endpoint: '/v1/email/google-match', outcome: 'ok', status: 200, appId: app.id, decision: first.body.decision,
      latencyMs: 44 + 45 + 238 + 130 + 340,
      phases: { limit: 44, app: 45, scope: 238, keys: 0, tokeninfo: 100, userinfo: 130, hint: 45, identities: 340, config: 200 + 200 },
      firstInInstance: true, scopeCached: false, rpcFailover: false,
    });
    const second = await google(h, clock, app, account());
    expect(second.line).toMatchObject({ latencyMs: 44 + 45 + 130 + 340, firstInInstance: false, scopeCached: true, rpcFailover: false });
    expect(second.line.phases).toEqual({ limit: 44, app: 45, scope: 0, keys: 0, tokeninfo: 100, userinfo: 130, hint: 45, identities: 340, config: 200 });
    // The cache ran out: the scope is read beside the app lookup, so the two overlap in the total; `get_config` starts after it.
    clock.t += 61_000;
    const third = await google(h, clock, app, account());
    expect(third.line).toMatchObject({ latencyMs: 44 + 45 + 200 + 130 + 340, scopeCached: false });
    expect(third.line.phases).toMatchObject({ app: 45, scope: 238, config: 200 + 200 });
  });

  it('an app with no shared Google clients does not wait for `get_config`; still on its way at the answer, it is left out', async () => {
    const { h, clock, ms } = await slow();
    const app = await seedApp(h);
    const r = await google(h, clock, app, account());
    expect([r.line.latencyMs, r.line.phases!.config]).toEqual([44 + 45 + 238 + 130 + 340, 200 + 200]);
    clock.t += 61_000;
    ms.get_config = 5000;
    const late = await google(h, clock, app, account());
    expect(late.line.latencyMs).toBe(44 + 238 + 130 + 340);
    expect(late.line.phases).not.toHaveProperty('config');
  });

  it('a match that links: the second get_config runs beside the judgement and adds to `config`; then `sign`', async () => {
    const { h, clock } = await slow();
    const app = await seedApp(h);
    const acc = account();
    h.chain.open(app.scope, 'email', await emailSub((await h.deps.keys()).sub, acc.email));
    const r = await google(h, clock, app, acc);
    expect(r.body).toMatchObject({ decision: 'case_a', emailToken: expect.any(String) });
    expect(r.line.phases).toMatchObject({ config: 200 + 200, sign: 7 });
    expect(r.line.latencyMs).toBe(44 + 45 + 238 + 130 + 340 + 7);
  });

  it('`rpcFailover` when the first provider fails and the second answers', async () => {
    const { h, clock, down } = await slow();
    const app = await seedApp(h);
    down.add('https://one.test');
    const r = await google(h, clock, app, account());
    expect([r.res.status, r.line.rpcFailover]).toEqual([200, true]);
    down.clear();
    expect((await google(h, clock, app, account())).line.rpcFailover).toBe(false);
  });

  it('Google’s keys are fetched once per sign-in that needs them, never for an unknown app, and a failed fetch is not tried twice', async () => {
    const { h, clock } = await slow();
    const app = await seedApp(h, SHARED);
    // The stand-in for Google is shared by this file's tests: only what this one adds counts.
    const all = (): number => h.google.requests.filter((r) => r.url === GOOGLE_JWKS_URL).length;
    const before = all();
    const fetches = (): number => all() - before;
    await google(h, clock, app, account(), { pk: 'pk_test_1111111111111111' });
    expect([fetches(), h.chain.sharedReads]).toEqual([0, 0]);
    await google(h, clock, app, account());
    await google(h, clock, app, account());
    expect(fetches()).toBe(1);
    let asked = 0;
    h.deps.google = new Google((async () => (asked++, new Response('', { status: 503 }))) as unknown as typeof fetch, () => clock.t);
    const down = await google(h, clock, app, account());
    expect([down.res.status, down.line.code, asked]).toEqual([502, 'google_unavailable:google', 1]);
  });

  it('a failed request logs the steps it reached, and only those', async () => {
    const { h, clock, down } = await slow();
    const app = await seedApp(h, SHARED);
    const steps = (l: Line): string[] => Object.keys(l.phases ?? {}).sort();
    const unknown = await google(h, clock, app, account(), { pk: 'pk_test_1111111111111111' });
    expect([unknown.line.status, unknown.line.code, unknown.line.phases, unknown.line.latencyMs]).toEqual([401, 'invalid_key', { limit: 44, app: 45 }, 89]);
    expect(unknown.line).not.toHaveProperty('scopeCached');
    const nonce = await google(h, clock, app, account(), { nonce: 'A'.repeat(43) });
    expect([nonce.line.code, steps(nonce.line)]).toEqual(['nonce_mismatch', ['app', 'config', 'keys', 'limit', 'scope']]);
    down.add('get_identity');
    const chain = await google(h, clock, app, account());
    expect([chain.res.status, chain.line.level, chain.line.code]).toEqual([502, 'error', 'near_unavailable:chain']);
    expect(steps(chain.line)).toEqual(['app', 'config', 'hint', 'identities', 'keys', 'limit', 'scope', 'tokeninfo', 'userinfo']);
    expect(chain.line.rpcFailover).toBe(true);
    // Refused before any step: a total, no `phases`; refused by the router: no handler, so no `firstInInstance`.
    const bad = requestLines((await captureLogs(() => h.call('/v1/email/google-match', {}))).lines)[0]!;
    expect([bad.status, bad.latencyMs, bad.firstInInstance, 'phases' in bad]).toEqual([400, 0, false, false]);
    const origin = requestLines((await captureLogs(() => h.call('/v1/email/google-match', {}, { origin: 'https://evil.example' }))).lines)[0]!;
    expect([origin.status, origin.latencyMs, 'firstInInstance' in origin]).toEqual([403, 0, false]);
  });
});

it('google-record: its own steps only', async () => {
  const { h, clock } = await slow();
  const app = await seedApp(h, { methods: 'google' });
  const r = await google(h, clock, app, account(), { path: 'record' });
  expect(r.body).toMatchObject({ accepted: true });
  expect(r.line).toMatchObject({ latencyMs: 44 + 45 + 238 + 130, scopeCached: false });
  expect(r.line.phases).toEqual({ limit: 44, app: 45, scope: 238, keys: 0, tokeninfo: 100, userinfo: 130, config: 200 });
});

it('google-record while the wallet check is on: the address is stored before the answer (`hint`), so a link asked for right after it finds it', async () => {
  const { h, clock } = await slow();
  const app = await seedApp(h, { methods: 'google' });
  const api = h.deps.env.API!;
  h.deps.env = {
    ...h.deps.env,
    API: {
      ...api,
      appByKey: async (i: { pk: string }) => {
        const r = await api.appByKey(i);
        return r.ok && r.app ? { ...r, app: { ...r.app, oneWallet: { on: true, complete: true } } } : r;
      },
    },
  };
  const r = await google(h, clock, app, account(), { path: 'record' });
  expect(r.line).toMatchObject({ latencyMs: 44 + 45 + 238 + 130 + 45, scopeCached: false });
  expect(r.line.phases).toEqual({ limit: 44, app: 45, scope: 238, keys: 0, tokeninfo: 100, userinfo: 130, hint: 45, config: 200 });
});

describe('verify', () => {
  const verifyLine = async (h: Harness, app: TestApp, email: string) => {
    const s = await h.call('/v1/email/start', { pk: app.pk, email, purpose: 'session', commitment: sessionCommitment(app.scope, h.clock.now).json });
    const { challengeId } = (await s.json()) as { challengeId: string };
    const { result, lines } = await captureLogs(() => h.call('/v1/email/verify', { challengeId, code: h.sender.codeFor(email) }));
    return { status: result.status, line: requestLines(lines)[0]! };
  };

  it('the limit, the app, the Google records and the signing; however many Google records are found, they are read side by side', async () => {
    const { h, clock } = await slow();
    const app = await seedApp(h);
    const acc = account();
    const plain = await verifyLine(h, app, acc.email);
    expect(plain.status).toBe(200);
    expect(plain.line.phases).toEqual({ limit: 44, app: 45, hint: 0, sign: 7 });
    expect(plain.line).not.toHaveProperty('scopeCached');
    await google(h, clock, app, acc);
    await google(h, clock, app, { ...account(), email: acc.email });
    expect((await verifyLine(h, app, acc.email)).line.phases).toEqual({ limit: 44, app: 45, hint: 0, identities: 340, sign: 7 });
  });

  it('the app is looked up beside the mailbox’s counts, and the Google accounts are read beside the device ticket’s registration', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const acc = account();
    const c = sessionCommitment(app.scope, h.clock.now);
    const match = { pk: app.pk, accessToken: h.google.accessToken(acc, GOOGLE_CLIENT), googleIdToken: await h.google.idToken(acc, GOOGLE_CLIENT, nonceFor(c)), commitment: c.json, link: true };
    expect((await h.call('/v1/email/google-match', match)).status).toBe(200);
    // Each write waits until the read beside it was asked for: made one after the other, the request would never end.
    const gate = () => {
      let open!: () => void;
      const asked = new Promise<void>((r) => (open = r));
      return { asked, open };
    };
    const [appAsked, googleAsked] = [gate(), gate()];
    const waitsFor: Record<string, Promise<void>> = { refundGuess: appAsked.asked, registerTicket: googleAsked.asked };
    const waited: string[] = [];
    const real = h.deps.env;
    h.deps.env = {
      ...real,
      API: { appByKey: (i: { pk: string }) => real.API!.appByKey(i), appById: (i: { appId: string }) => (appAsked.open(), real.API!.appById(i)) },
      RATE_LIMITER: {
        idFromName: (n: string) => real.RATE_LIMITER.idFromName(n),
        get: (id: DurableObjectId) =>
          new Proxy(real.RATE_LIMITER.get(id), {
            get: (t, p) => async (...a: unknown[]) => {
              const before = waitsFor[String(p)];
              if (before) waited.push((await before, String(p)));
              return (t as unknown as Record<string | symbol, (...x: unknown[]) => unknown>)[p]!(...a);
            },
          }),
      },
    } as unknown as Env;
    const identity = h.chain.identity.bind(h.chain);
    h.chain.identity = (scope, provider, sub, ...rest) => {
      if (provider === 'google' && sub === acc.sub) googleAsked.open();
      return identity(scope, provider, sub, ...rest);
    };
    expect((await verifyLine(h, app, acc.email)).status).toBe(200);
    expect(waited).toEqual(['refundGuess', 'registerTicket']);
  });
});

it('other routes carry no times', async () => {
  const h = await harness();
  const app = await seedApp(h);
  const { lines } = await captureLogs(() => h.call('/v1/email/start', { pk: app.pk, email: `o${uid()}@example.com`, purpose: 'session', commitment: sessionCommitment(app.scope, h.clock.now).json }));
  const [line] = requestLines(lines);
  for (const k of ['latencyMs', 'phases', 'firstInInstance', 'scopeCached', 'rpcFailover']) expect(line).not.toHaveProperty(k);
});

describe('what the timing fields can hold', () => {
  const written = async (fields: Record<string, unknown>): Promise<Line> => JSON.parse((await captureLogs(async () => log({ event: 'request', ...fields } as LogFields))).lines[0]!) as Line;

  it('named steps, whole milliseconds, true or false: anything else is dropped', async () => {
    const secret = 'someone@example.com';
    for (const bad of [secret, { [secret]: 1 }, [secret], null, -1, 1.5, NaN, Infinity, 2 ** 60, true, { toJSON: () => secret }]) {
      const l = await written({ latencyMs: bad, phases: Object.fromEntries([...STEPS.map((s) => [s, bad]), [secret, 5], ['email', secret]]) });
      expect(l).toEqual({ level: 'info', ts: expect.any(String), service: 'email-issuer', event: 'request' });
    }
    for (const phases of [secret, [secret], 7, null, { toJSON: () => secret }, Object.create({ limit: 3 })]) expect(await written({ phases })).not.toHaveProperty('phases');
    for (const bad of [secret, 1, 0, null, { a: secret }]) {
      const l = await written({ firstInInstance: bad, scopeCached: bad, rpcFailover: bad, complete: bad, google: bad });
      for (const k of ['firstInInstance', 'scopeCached', 'rpcFailover', 'complete', 'google']) expect(l).not.toHaveProperty(k);
    }
    const good = Object.fromEntries(STEPS.map((s, i) => [s, i]));
    expect(await written({ latencyMs: 9, phases: { ...good, [secret]: 5 }, firstInInstance: true, scopeCached: false, rpcFailover: false })).toMatchObject({ latencyMs: 9, phases: good, firstInInstance: true, scopeCached: false, rpcFailover: false });
    expect(Object.keys((await written({ phases: { ...good, [secret]: 5 } })).phases!)).toEqual([...STEPS]);
  });
});

describe('the timing never touches the request', () => {
  it('hands back the step’s own promise, value, rejection or throw, with or without times', async () => {
    const t = new StepTimes();
    const p = Promise.resolve(1);
    expect(timed(t, 'app', () => p)).toBe(p);
    expect(timed(undefined, 'app', () => p)).toBe(p);
    const err = new Error('x');
    await expect(timed(t, 'keys', () => Promise.reject(err))).rejects.toBe(err);
    expect(() => timed(t, 'sign', () => { throw err; })).toThrow(err);
    expect(Object.keys(t.fields().phases!).sort()).toEqual(['app', 'keys', 'sign']);
  });

  it('a clock that throws: the same answer, no times', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const real = Date.now.bind(Date);
    let thrown = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => {
      if (/timing\.ts/u.test(new Error().stack ?? '')) {
        thrown += 1;
        throw new Error('no clock');
      }
      return real();
    });
    const c = sessionCommitment(app.scope, h.clock.now);
    const acc = account();
    const body = { pk: app.pk, accessToken: h.google.accessToken(acc, GOOGLE_CLIENT), googleIdToken: await h.google.idToken(acc, GOOGLE_CLIENT, nonceFor(c)), commitment: c.json, link: true };
    const { result, lines } = await captureLogs(() => h.call('/v1/email/google-match', body));
    expect(result.status).toBe(200);
    expect(thrown).toBeGreaterThan(5);
    const [line] = requestLines(lines);
    expect(line).toMatchObject({ outcome: 'ok', rpcFailover: false });
    expect(line).not.toHaveProperty('latencyMs');
    expect(line).not.toHaveProperty('phases');
  });

  it('a clock set back reads 0, never a negative time', async () => {
    let now = 1000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const t = new StepTimes();
    await timed(t, 'app', async () => void (now = 400));
    expect(t.fields()).toMatchObject({ latencyMs: 0, phases: { app: 0 } });
  });
});
