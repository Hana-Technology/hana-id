// check-instant-signin (D982), against a stub API and stub NEAR providers: with the switch off every check passes and
// proves "off means off" (no early field, an unsigned lookup a "no"); each new route present and refusing `{}`; on both
// providers the v5 state, the canary view, the session-pool keys and the sponsor. Anything else is a failure: an early
// field while expected off, a route missing (404) or answering otherwise, the providers disagreeing, one missing, a v4
// contract, a key without the write, `--d1`'s row or migrations. And what it sends: only reads, and bodies refused
// before anything is written (an empty body, or the unsigned lookup only while the switch is off).
import { describe, expect, it } from 'vitest';
import { type Manifest, loadEnv } from '@hana-id/env';
import { CliError } from '../lib/cli.ts';
import { CANARY_PATH, HOME_ROUTE, SMOKE_ORIGIN, VAULT_ROUTES, checkInstantSignin, checkInstantSigninMain, unsignedLookup } from '../lib/instant-signin-check.ts';
import { endpointLabel } from '../lib/reviewed-near-check.ts';

const env = loadEnv('sandbox-dev');
const KEY = 'pk_test_AbCdEfGhJkMnPqRsTuVw';
const NOW = 1_800_000_000_000;
const PRIMARY = endpointLabel(env.rpc);
const FALLBACK = endpointLabel(env.rpcFallback!);

type Key = { public_key: string; access_key: { nonce: number; permission: 'FullAccess' | { FunctionCall: { receiver_id: string; method_names: string[]; allowance: null } } } };
const SESSION_METHODS = ['create_session', 'create_session_and_derive', 'derive_key', 'revoke_session', 'link_identity', 'cancel_link', 'unlink_identity', 'record_wallet_fingerprints', 'retire_root', 'cancel_retire_root'];
const fc = (pk: string, methods: string[], receiver = env.signer): Key => ({ public_key: pk, access_key: { nonce: 1, permission: { FunctionCall: { receiver_id: receiver, method_names: methods, allowance: null } } } });
const POOL: Key[] = [fc('ed25519:Pool1', SESSION_METHODS), fc('ed25519:Pool2', SESSION_METHODS), fc('ed25519:Owner1', ['propose_change']), { public_key: 'ed25519:Full', access_key: { nonce: 1, permission: 'FullAccess' } }];

interface Provider {
  stateVersion?: number;
  fingerprints?: unknown;
  /** get_wallet_fingerprints doesn't exist (a v4 contract). */
  noView?: boolean;
  keys?: Key[];
  sponsors?: string[];
  down?: boolean;
}
interface Api {
  /** The env's switch, and the app's setting. */
  on?: boolean;
  early?: boolean;
  /** GET /v1/app's own fields, when a test wants something else. */
  appFields?: Record<string, unknown>;
  appStatus?: number;
  missing?: string[];
  /** A route answering something else than its refusal. */
  odd?: Record<string, { status: number; code: string }>;
  lookupAnswer?: { status: number; body: unknown };
}
interface Seen {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string | null;
}

/**
 * The stub: the API answers as the Worker does before anything is read or written (the gate, then the body), and each
 * provider answers `query` calls as nearcore does. Every request is recorded.
 */
function stub(api: Api = {}, per: Record<string, Provider> = {}): { fetch: typeof fetch; seen: Seen[] } {
  const seen: Seen[] = [];
  const fetchFn = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    const body = typeof init?.body === 'string' ? init.body : null;
    seen.push({ method: init?.method ?? 'GET', url: url.toString(), headers, body });
    if (url.origin === new URL(env.apiUrl).origin) {
      const path = url.pathname;
      if (api.missing?.includes(path)) return Response.json({ error: 'Not found', code: 'not_found' }, { status: 404 });
      const odd = api.odd?.[path];
      if (odd) return Response.json({ error: 'x', code: odd.code }, { status: odd.status });
      if (path === '/v1/app') {
        if (api.appStatus) return Response.json({ error: 'x', code: 'unknown_app' }, { status: api.appStatus });
        const fields = api.appFields ?? { ...(api.on && api.early ? { earlyAddresses: true } : {}), ...(api.on ? { instantSignin: true } : {}) };
        return Response.json({ name: 'smoke-a', scopeId: 's1', signer: env.signer, loginMethods: ['google'], ...fields });
      }
      if (path === HOME_ROUTE) return Response.json({ error: 'x-hana-home header is required', code: 'missing_home_identity' }, { status: 401 });
      if ((VAULT_ROUTES as readonly string[]).includes(path)) {
        const parsed = JSON.parse(body ?? 'null') as Record<string, unknown>;
        if (path === VAULT_ROUTES[0] && Object.keys(parsed).length > 0) {
          if (api.lookupAnswer) return Response.json(api.lookupAnswer.body, { status: api.lookupAnswer.status });
          return api.on ? Response.json({ error: 'Invalid token', code: 'invalid_token' }, { status: 401 }) : Response.json({ known: false, requestId: 'a670d980cc7150fc' });
        }
        return Response.json({ error: 'Body must be …', code: 'bad_request' }, { status: 400 });
      }
      return Response.json({ error: 'Not found', code: 'not_found' }, { status: 404 });
    }
    const p = per[url.host] ?? {};
    if (p.down) throw new TypeError('fetch failed');
    const rpc = JSON.parse(body!) as { method: string; params: { request_type: string; method_name?: string; account_id: string; args_base64?: string } };
    const json = (v: unknown) => Response.json({ jsonrpc: '2.0', id: 1, result: { result: [...Buffer.from(JSON.stringify(v), 'utf8')], logs: [], block_height: 1, block_hash: 'B' } });
    if (rpc.params.request_type === 'view_access_key_list') return Response.json({ jsonrpc: '2.0', id: 1, result: { keys: p.keys ?? POOL, block_height: 1, block_hash: 'B' } });
    switch (rpc.params.method_name) {
      case 'get_governance':
        return json({ state_version: p.stateVersion ?? 5, watchdogs: [] });
      case 'get_wallet_fingerprints':
        // nearcore's answer for a view the contract doesn't have.
        if (p.noView) return Response.json({ jsonrpc: '2.0', id: 1, error: { name: 'HANDLER_ERROR', cause: { name: 'CONTRACT_EXECUTION_ERROR', info: {} }, data: 'wasm execution failed with error: MethodResolveError(MethodNotFound)' } });
        return json(p.fingerprints ?? { generation: 1, entries: [] });
      case 'get_config':
        return json({ sponsors: p.sponsors ?? [env.relayer], mpc: env.mpc });
      default:
        throw new Error(`unexpected view ${rpc.params.method_name}`);
    }
  }) as typeof fetch;
  return { fetch: fetchFn, seen };
}

const OPTS = { key: KEY, parentOrigin: SMOKE_ORIGIN, expect: 'off' as const };
const run = (api: Api = {}, per: Record<string, Provider> = {}, o: Partial<typeof OPTS> | { expect: 'on' } = {}, m: Manifest = env) => {
  const s = stub(api, per);
  return checkInstantSignin(m, { ...OPTS, ...o }, { fetch: s.fetch, now: () => NOW }).then((r) => ({ ...r, seen: s.seen }));
};

describe('check-instant-signin: off means off', () => {
  it('the switch off: every check passes; no early field; each route refuses {}; the unsigned lookup is a "no"; both providers on v5 with the canary empty, the pool keys and the sponsor', async () => {
    const r = await run();
    expect(r.failures).toEqual([]);
    const text = r.lines.join('\n');
    expect(text).toContain("GET /v1/app (the vault's read): instantSignin left out (off), earlyAddresses left out");
    for (const path of VAULT_ROUTES) expect(text).toContain(`POST ${path} with {}: 400 bad_request`);
    expect(text).toContain(`POST ${HOME_ROUTE} without a Home identity: 401 missing_home_identity`);
    expect(text).toContain('POST /v1/wallets/lookup, well formed and not signed: 200 {known: false} (off means off)');
    for (const host of [PRIMARY, FALLBACK]) expect(text).toContain(`near ${host}: state_version 5; canary fingerprints generation 1, 0 entries; session-pool keys all may call record_wallet_fingerprints; relayer is a sponsor`);
    // Without --d1 it says what it didn't read.
    expect(r.notes.join('\n')).toContain('not read without --d1');
  });

  it('sends only reads and bodies refused before anything is written: GET /v1/app, {} to each route, one unsigned lookup, and NEAR `query` views on both providers', async () => {
    const { seen } = await run();
    const api = seen.filter((s) => s.url.startsWith(env.apiUrl));
    // The vault's Origin and the app's origin for the vault routes; the sign-in pages' Origin and no Home identity for Home's.
    for (const s of api.filter((x) => !x.url.endsWith(HOME_ROUTE))) {
      expect(s.headers.origin).toBe(env.vaultOrigin);
      expect(s.headers['x-hana-key']).toBe(KEY);
      expect(s.headers['x-hana-parent-origin']).toBe(SMOKE_ORIGIN);
    }
    const home = api.find((x) => x.url.endsWith(HOME_ROUTE))!;
    expect(home.headers.origin).toBe(env.authOrigin);
    expect(home.headers['x-hana-home']).toBeUndefined();
    expect(home.headers['x-hana-key']).toBeUndefined();
    expect(api.map((s) => `${s.method} ${new URL(s.url).pathname} ${s.body === '{}' ? '{}' : s.body === null ? '-' : 'lookup'}`)).toEqual([
      'GET /v1/app -',
      ...VAULT_ROUTES.map((p) => `POST ${p} {}`),
      `POST ${HOME_ROUTE} {}`,
      'POST /v1/wallets/lookup lookup',
    ]);
    // The one well-formed body: the unsigned lookup, a placeholder token, zero key and signature, now's time.
    expect(JSON.parse(api.at(-1)!.body!)).toEqual(unsignedLookup(NOW));
    const lookup = unsignedLookup(NOW);
    expect(lookup.signature).toEqual(new Array(64).fill(0));
    expect(lookup.sessionPublicKey).toEqual(new Array(32).fill(0));
    expect(lookup.jwt).not.toMatch(/^eyJ/u);
    // NEAR: only `query` (views and the key list), never a transaction, on both providers.
    const near = seen.filter((s) => !s.url.startsWith(env.apiUrl));
    const calls = near.map((s) => {
      const b = JSON.parse(s.body!) as { method: string; params: { request_type: string; method_name?: string; finality: string; args_base64?: string } };
      expect(b.method).toBe('query');
      expect(b.params.finality).toBe('final');
      return `${new URL(s.url).host} ${b.params.method_name ?? b.params.request_type}`;
    });
    for (const host of [PRIMARY, FALLBACK]) expect(calls.filter((c) => c.startsWith(`${host} `)).map((c) => c.split(' ')[1])).toEqual(['get_governance', 'get_wallet_fingerprints', 'view_access_key_list', 'get_config']);
    const fpArgs = near.map((s) => JSON.parse(s.body!) as { params: { method_name?: string; args_base64?: string } }).find((b) => b.params.method_name === 'get_wallet_fingerprints')!;
    expect(JSON.parse(Buffer.from(fpArgs.params.args_base64!, 'base64').toString('utf8'))).toEqual({ path: CANARY_PATH, derivation_version: 1 });
  });

  it('the output names no key, no publishable key and nothing from a body', async () => {
    const r = await run();
    const text = [...r.lines, ...r.notes, ...r.failures].join('\n');
    expect(text).not.toContain(KEY);
    expect(text).not.toContain('ed25519:');
    expect(text).not.toContain('smoke-a');
  });

  it('an early field while the switch is expected off fails, and the unsigned lookup is not sent', async () => {
    const r = await run({ on: true });
    expect(r.failures).toContain('GET /v1/app: the env’s switch is expected off (--expect off), but the vault’s read carries early fields');
    expect(r.seen.filter((s) => s.url.endsWith('/v1/wallets/lookup')).map((s) => s.body)).toEqual(['{}']);
    expect(r.notes.join('\n')).toContain('the unsigned lookup was not sent: GET /v1/app did not answer that the switch is off');
  });

  it('the switch turned on between GET /v1/app and the unsigned lookup: named as that (with --expect on), not as a wrong answer', async () => {
    const api: Api = {};
    const s = stub(api);
    const flip = (async (input: string | URL, init?: RequestInit) => {
      // The switch goes on once the routes' {} bodies were sent, before the unsigned lookup.
      if (String(input).endsWith(HOME_ROUTE)) api.on = true;
      return s.fetch(input, init);
    }) as typeof fetch;
    const r = await checkInstantSignin(env, OPTS, { fetch: flip, now: () => NOW });
    expect(r.failures).toEqual(['the switch turned on during the check (GET /v1/app now carries instantSignin); run again with --expect on']);
    // GET /v1/app read again after the lookup's other answer.
    expect(s.seen.map((x) => `${x.method} ${new URL(x.url).pathname}`).filter((x) => x.includes('/v1/app') || x.includes('lookup'))).toEqual(['GET /v1/app', 'POST /v1/wallets/lookup', 'POST /v1/wallets/lookup', 'GET /v1/app']);
  });

  it('a lookup that answers anything but {known: false} with the switch off fails; a stale clock is named', async () => {
    expect((await run({ lookupAnswer: { status: 200, body: { known: true, chains: [] } } })).failures).toEqual(['POST /v1/wallets/lookup, well formed and not signed, the switch off: HTTP 200, not 200 {known: false}']);
    // The deployed API adds `requestId` to every answer (found on sandbox-dev, 2026-12-09): accepted, with or without
    // it; any other field beside `known: false` is not "nothing known".
    expect((await run({ lookupAnswer: { status: 200, body: { known: false } } })).failures).toEqual([]);
    expect((await run({ lookupAnswer: { status: 200, body: { known: false, requestId: 'a670d980cc7150fc' } } })).failures).toEqual([]);
    expect((await run({ lookupAnswer: { status: 200, body: { known: false, path: 'global#google#0#0' } } })).failures).toEqual(['POST /v1/wallets/lookup, well formed and not signed, the switch off: HTTP 200, not 200 {known: false}']);
    expect((await run({ lookupAnswer: { status: 200, body: { known: false, requestId: 7 } } })).failures).toEqual(['POST /v1/wallets/lookup, well formed and not signed, the switch off: HTTP 200, not 200 {known: false}']);
    expect((await run({ lookupAnswer: { status: 400, body: { code: 'stale_lookup' } } })).failures).toEqual(["POST /v1/wallets/lookup: stale_lookup: this machine's clock is more than 5 minutes from the API's"]);
  });
});

describe('check-instant-signin: the switch on (--expect on)', () => {
  it('instantSignin on the vault’s read passes; the app’s earlyAddresses is printed; no unsigned lookup is sent', async () => {
    const r = await run({ on: true, early: true }, {}, { expect: 'on' });
    expect(r.failures).toEqual([]);
    expect(r.lines.join('\n')).toContain('instantSignin true, earlyAddresses true (this app opted in)');
    expect(r.seen.filter((s) => s.url.endsWith('/v1/wallets/lookup')).map((s) => s.body)).toEqual(['{}']);
    expect(r.notes.join('\n')).toContain('the unsigned lookup was not sent: the switch is expected on');
  });

  it('expected on but the read has no instantSignin fails', async () => {
    expect((await run({}, {}, { expect: 'on' })).failures).toEqual(['GET /v1/app: the env’s switch is expected on (--expect on), but the vault’s read has no instantSignin']);
  });

  it('earlyAddresses without instantSignin, or a field that isn’t true, fails', async () => {
    expect((await run({ appFields: { earlyAddresses: true } }, {}, { expect: 'on' })).failures).toContain('GET /v1/app: earlyAddresses without instantSignin (the app’s setting can’t be on while the env’s switch is off)');
    expect((await run({ appFields: { instantSignin: false } })).failures).toContain('GET /v1/app: instantSignin is false, not true or left out');
  });
});

describe('check-instant-signin: the API’s routes', () => {
  it('a route this API doesn’t have (404) fails, naming it; one that answers otherwise fails with its status and code', async () => {
    const r = await run({ missing: ['/v1/wallets/fingerprints/unverified', HOME_ROUTE], odd: { '/v1/wallets/fingerprints/confirm': { status: 403, code: 'origin_not_allowed' } } });
    expect(r.failures).toEqual([
      'POST /v1/wallets/fingerprints/confirm with {}: HTTP 403 origin_not_allowed, not 400 bad_request',
      "POST /v1/wallets/fingerprints/unverified: HTTP 404: this API doesn't have the route",
      `POST ${HOME_ROUTE}: HTTP 404: this API doesn't have the route`,
    ]);
  });

  it('GET /v1/app refused (a wrong key or origin) fails with the hint', async () => {
    const r = await run({ appStatus: 401 });
    expect(r.failures[0]).toBe("GET /v1/app: HTTP 401 unknown_app (the key and --parent-origin must be an active app's and one of its origins)");
  });

  it('a manifest without the vault refuses to check the API', async () => {
    const r = await run({}, {}, {}, { ...env, vaultOrigin: undefined } as unknown as Manifest);
    expect(r.failures[0]).toBe('envs/sandbox-dev.json has no vaultOrigin or authOrigin: no vault to check instant sign-in for');
    expect(r.seen.filter((s) => s.url.startsWith(env.apiUrl))).toEqual([]);
  });
});

describe('check-instant-signin: NEAR on both providers', () => {
  it('a v4 contract (state 4, no fingerprint view) fails on each provider', async () => {
    const v4 = { stateVersion: 4, noView: true };
    const r = await run({}, { [PRIMARY]: v4, [FALLBACK]: v4 });
    expect(r.failures).toEqual([
      `near ${PRIMARY}: get_wallet_fingerprints: the contract has no such view (not the fingerprint upgrade, v5)`,
      `near ${PRIMARY}: state_version 4, not 5 or later (the fingerprint upgrade)`,
      `near ${FALLBACK}: get_wallet_fingerprints: the contract has no such view (not the fingerprint upgrade, v5)`,
      `near ${FALLBACK}: state_version 4, not 5 or later (the fingerprint upgrade)`,
    ]);
  });

  it('a later layout passes (6, the passkey upgrade, keeps the map), the same on both; one provider behind fails', async () => {
    const v6 = { stateVersion: 6 };
    const ok = await run({}, { [PRIMARY]: v6, [FALLBACK]: v6 });
    expect(ok.failures).toEqual([]);
    expect(ok.lines.join('\n')).toContain(`near ${PRIMARY}: state_version 6;`);
    const split = await run({}, { [PRIMARY]: v6 });
    expect(split.failures).toEqual(['near: the two providers disagree about state_version']);
  });

  it('the providers disagreeing fails: the canary view, the state, the keys, the sponsor', async () => {
    const r = await run({}, { [FALLBACK]: { fingerprints: { generation: 2, entries: [] }, stateVersion: 5, keys: POOL.slice(1), sponsors: [] } });
    expect(r.failures).toEqual([
      `near ${FALLBACK}: get_wallet_fingerprints is at generation 2, this build's is 1`,
      `near ${FALLBACK}: the relayer ${env.relayer} is not one of the contract's sponsors`,
      'near: the two providers disagree about get_wallet_fingerprints for the canary path',
      `near: the two providers disagree about ${env.relayer}'s keys for the signer`,
      'near: the two providers disagree about the contract’s sponsors',
    ]);
  });

  it('an entry on the canary path fails (nothing should be able to write it)', async () => {
    const one = { fingerprints: { generation: 1, entries: [{ chain: 'evm', entry: new Array(32).fill(1) }] } };
    expect((await run({}, { [PRIMARY]: one, [FALLBACK]: one })).failures).toEqual([`near ${PRIMARY}: the canary path has 1 entries: nothing should be able to write it`, `near ${FALLBACK}: the canary path has 1 entries: nothing should be able to write it`]);
  });

  it('a session-pool key without the write fails, with the command that swaps them (counted, never named)', async () => {
    const old = [fc('ed25519:Pool1', SESSION_METHODS.filter((x) => x !== 'record_wallet_fingerprints')), ...POOL.slice(1)];
    const r = await run({}, { [PRIMARY]: { keys: old }, [FALLBACK]: { keys: old } });
    expect(r.failures).toEqual([
      `near ${PRIMARY}: 1 session-pool key(s) of ${env.relayer} can't call record_wallet_fingerprints (deploy-contract sandbox-dev --yes swaps them)`,
      `near ${FALLBACK}: 1 session-pool key(s) of ${env.relayer} can't call record_wallet_fingerprints (deploy-contract sandbox-dev --yes swaps them)`,
    ]);
    expect([...r.lines, ...r.failures].join('\n')).not.toContain('ed25519:');
  });

  it('one provider down, or none configured as the fallback, fails', async () => {
    expect((await run({}, { [FALLBACK]: { down: true } })).failures).toEqual([`near ${FALLBACK} get_governance: fetch failed`]);
    const r = await run({}, {}, {}, { ...env, rpcFallback: undefined } as unknown as Manifest);
    expect(r.failures).toEqual(['envs/sandbox-dev.json has no rpcFallback: the check needs both NEAR providers']);
  });
});

describe('check-instant-signin: --d1 (the switch’s row and the migrations, read with wrangler)', () => {
  it('D990: the early close: left out is on, false is off, anything else fails; the row must agree with GET /v1/app', async () => {
    const lines = async (api: Api, rows: Record<string, unknown>[]) => {
      const st = stub(api);
      return checkInstantSignin(env, { ...OPTS, expect: 'off' }, { fetch: st.fetch, now: () => NOW, statusRows: () => rows, pendingMigrations: () => [] });
    };
    const on = await lines({}, []);
    expect(on.failures).toEqual([]);
    expect(on.lines.join('\n')).toContain("api  GET /v1/app (the vault's read): earlyClose left out (on: the window closes at the chain step)");
    expect(on.lines.join('\n')).toContain('d1   env_settings early_close: on (never set: no row)');
    const off = await lines({ appFields: { earlyClose: false } }, [{ name: 'early_close', value: 0 }]);
    expect(off.failures).toEqual([]);
    expect(off.lines.join('\n')).toContain('earlyClose false (staff turned the early close off: the window stays to the last word)');
    expect(off.lines.join('\n')).toContain('d1   env_settings early_close: off');
    const disagree = await lines({}, [{ name: 'early_close', value: 0 }]);
    expect(disagree.failures).toEqual(['d1: the early close is off but GET /v1/app says on (a stale deploy or another database?)']);
    const odd = await lines({ appFields: { earlyClose: true } }, []);
    expect(odd.failures).toEqual(['GET /v1/app: earlyClose is true, not false or left out']);
  });

  it('D995: the late match: left out is on, false is off, anything else fails; the row must agree with GET /v1/app', async () => {
    const lines = async (api: Api, rows: Record<string, unknown>[]) => {
      const st = stub(api);
      return checkInstantSignin(env, { ...OPTS, expect: 'off' }, { fetch: st.fetch, now: () => NOW, statusRows: () => rows, pendingMigrations: () => [] });
    };
    const on = await lines({}, []);
    expect(on.failures).toEqual([]);
    expect(on.lines.join('\n')).toContain("api  GET /v1/app (the vault's read): lateMatch left out (on: a returning Google user’s sign-in doesn’t wait for the email match)");
    expect(on.lines.join('\n')).toContain('d1   env_settings late_match: on (never set: no row)');
    const off = await lines({ appFields: { lateMatch: false } }, [{ name: 'late_match', value: 0 }]);
    expect(off.failures).toEqual([]);
    expect(off.lines.join('\n')).toContain('lateMatch false (staff turned it off: every Google sign-in waits for the email match)');
    expect(off.lines.join('\n')).toContain('d1   env_settings late_match: off');
    // A row of 1 (switched back on) is on, and agrees with a field left out.
    const back = await lines({}, [{ name: 'late_match', value: 1 }]);
    expect(back.failures).toEqual([]);
    expect(back.lines.join('\n')).toContain('d1   env_settings late_match: on (as instant-signin:status reads it)');
    const disagree = await lines({}, [{ name: 'late_match', value: 0 }]);
    expect(disagree.failures).toEqual(['d1: the late match is off but GET /v1/app says on (a stale deploy or another database?)']);
    const stale = await lines({ appFields: { lateMatch: false } }, []);
    expect(stale.failures).toEqual(['d1: the late match is on but GET /v1/app says off (a stale deploy or another database?)']);
    for (const odd of [true, 0, 'false', null]) {
      const r = await lines({ appFields: { lateMatch: odd } }, []);
      expect(r.failures).toEqual([`GET /v1/app: lateMatch is ${JSON.stringify(odd)}, not false or left out`]);
    }
    // The early close's own switch is judged apart.
    const both = await lines({ appFields: { lateMatch: false } }, [{ name: 'late_match', value: 0 }, { name: 'early_close', value: 1 }]);
    expect(both.failures).toEqual([]);
  });

  const d1 = (api: Api, rows: Record<string, unknown>[] | (() => never), pending: string[] | null, expect: 'off' | 'on' = 'off') => {
    const s = stub(api);
    return checkInstantSignin(env, { ...OPTS, expect }, { fetch: s.fetch, now: () => NOW, statusRows: typeof rows === 'function' ? rows : () => rows, pendingMigrations: () => pending });
  };

  it('the row agrees with GET /v1/app and --expect, 0040 to 0045 applied: passes; another pending migration is a note', async () => {
    const r = await d1({}, [{ name: 'instant_signin', value: 0 }, { name: 'member_pin_rule', value: 1 }], ['0099_next.sql']);
    expect(r.failures).toEqual([]);
    expect(r.lines.join('\n')).toContain('d1   env_settings instant_signin: off (as instant-signin:status reads it)');
    expect(r.lines.join('\n')).toContain('d1   migrations 0040, 0041, 0042, 0043, 0044 and 0045: applied');
    expect(r.notes).toEqual(['other migrations of this checkout not applied: 0099_next.sql (deploy-check sandbox-dev --d1 lists them all)']);
    const on = await d1({ on: true }, [{ name: 'instant_signin', value: 1 }], [], 'on');
    expect(on.failures).toEqual([]);
  });

  it('the row disagreeing with GET /v1/app or --expect fails; a migration not applied fails; unreadable output fails', async () => {
    const r = await d1({}, [{ name: 'instant_signin', value: 1 }], ['0041_instant_signin_alerts.sql', '0042_instant_signin_spike_age.sql']);
    expect(r.failures).toEqual([
      "d1: the env's switch is on but GET /v1/app says off (the API reads it on every vault read: a stale deploy or another database?)",
      "d1: the env's switch is on, not off as --expect says",
      'd1: 0041_instant_signin_alerts.sql is not applied',
      'd1: 0042_instant_signin_spike_age.sql is not applied',
    ]);
    // 0044 is still one of them: the list is 0040 to 0045 (0047, D1014, empties its table; not required here).
    expect((await d1({}, [{ name: 'instant_signin', value: 0 }], ['0044_revoked_shares.sql'])).failures).toEqual(['d1: 0044_revoked_shares.sql is not applied']);
    // No row: the switch was never set, which is off (sandbox-dev after its first deploy, 2026-12-09).
    const never = await d1({}, [], []);
    expect(never.failures).toEqual([]);
    expect(never.lines.join('\n')).toContain('d1   env_settings instant_signin: off (never set: no row) (as instant-signin:status reads it)');
    expect((await d1({ on: true }, [], [], 'on')).failures).toEqual([
      "d1: the env's switch is off but GET /v1/app says on (the API reads it on every vault read: a stale deploy or another database?)",
      "d1: the env's switch is off, not on as --expect says",
    ]);
    expect((await d1({}, () => { throw new Error('wrangler d1 execute failed (exit 1):\nnot logged in'); }, null)).failures).toEqual([
      'd1: could not read env_settings (wrangler d1 execute failed (exit 1):)',
      'd1: wrangler d1 migrations list printed something unexpected (is apps/api/wrangler.jsonc generated for this env, and wrangler logged in?)',
    ]);
  });
});

describe('check-instant-signin: the command', () => {
  const main = (argv: string[], api: Api = {}) => {
    const lines: string[] = [];
    const s = stub(api);
    return checkInstantSigninMain(argv, { fetch: s.fetch, log: (l) => lines.push(l), now: () => NOW, statusRows: () => [{ name: 'instant_signin', value: 0 }], pendingMigrations: () => [] }).then((code) => ({ code, lines, seen: s.seen }));
  };

  it('exits 0 when everything is as expected, 1 otherwise; --origin is sent as the parent origin', async () => {
    const ok = await main(['sandbox-dev', '--key', KEY, '--origin', 'https://app.example.com']);
    expect(ok.code).toBe(0);
    expect(ok.lines[0]).toBe('sandbox-dev: instant sign-in, read only (expected off)');
    expect(ok.lines.at(-1)).toBe('OK: instant sign-in on sandbox-dev is as expected (off); nothing was changed');
    expect(ok.seen.find((s) => s.url.endsWith('/v1/app'))!.headers['x-hana-parent-origin']).toBe('https://app.example.com');
    const bad = await main(['sandbox-dev', '--key', KEY], { on: true });
    expect(bad.code).toBe(1);
    expect(bad.lines.at(-1)).toBe('1 failure(s); nothing was changed');
    // --d1 runs the two reads.
    const withD1 = await main(['sandbox-dev', '--key', KEY, '--d1']);
    expect(withD1.lines.join('\n')).toContain('d1   migrations 0040, 0041, 0042, 0043, 0044 and 0045: applied');
  });

  it('refuses a missing or malformed key, a bad origin or --expect, a local env, two envs', async () => {
    await expect(main(['sandbox-dev'])).rejects.toThrow(new CliError('--key is required'));
    await expect(main(['sandbox-dev', '--key', 'sk_test_x'])).rejects.toThrow('--key must be a publishable key');
    await expect(main(['sandbox-dev', '--key', KEY, '--origin', 'https://app.example.com/path'])).rejects.toThrow('--origin must be an origin');
    await expect(main(['sandbox-dev', '--key', KEY, '--expect', 'maybe'])).rejects.toThrow("--expect must be 'off' or 'on'");
    await expect(main(['local', '--key', KEY])).rejects.toThrow('local* envs run on wrangler dev');
    await expect(main(['a', 'b', '--key', KEY])).rejects.toThrow('Name one env');
  });
});
