// check-instant-signin <env> --key <pk_…> (D982): a read-only check of instant sign-in on a deployed environment, safe to
// run at any time, the switch on or off. It holds no secret: the app's publishable key (public, as `apps/smoke` uses
// it), the manifest's public URLs and accounts, and, only with `--d1`, the operator's own wrangler login for two reads
// (the same reads `instant-signin:status` and `deploy-check --d1` make). Nothing it sends can write a row, raise an
// alert or relay a transaction; each request says why below.
//
// The API (each request with the vault's or the sign-in pages' Origin, as a person's browser would send it):
//   1. GET /v1/app, the vault's read: `instantSignin` and `earlyAddresses` are there exactly when the switches say
//      (`--expect off`, the default: neither; `--expect on`: `instantSignin: true`). A read, as every vault load makes.
//   2. Each instant sign-in route with an empty body `{}`: POST /v1/wallets/lookup, /v1/wallets/fingerprints,
//      /fingerprints/confirm, /fingerprints/withdraw, /early-addresses/discarded, /fingerprints/unverified answer 400
//      `bad_request`; POST /v1/home/fingerprint-withdraw with no Home identity answers 401 `missing_home_identity`.
//      A 404 means this API doesn't have the route. Side-effect free: each route checks the app (or the Home origin),
//      counts one request on the per-IP limiter (a counter that empties within the minute), then refuses the body's
//      shape (or the missing header) before the clock window, the signature, the switch, any table, alert or relay.
//   3. With the switch off only (`--expect off` and GET /v1/app just said off): a well-formed lookup that is not signed
//      (a placeholder token, an all-zero session key and signature) answers 200 `{known: false}` (the API adds its `requestId`, as on every answer): off means off. The
//      route answers it right after the clock window, before the token, the signature, the budgets (and their alert)
//      and the `wallet_lookups` row. Never sent with the switch on: there it would reach the token check.
//
// NEAR, on BOTH of the manifest's providers (`rpc` and `rpcFallback`; one missing is a failure), read-only views:
//   4. `get_governance().state_version` is 5 (the fingerprint upgrade) or later (6 is the passkey upgrade, which
//      keeps the map), the same on both.
//   5. `get_wallet_fingerprints` for a canary path no wallet can have (its scope can't exist) answers the current
//      generation and no entry, the same on both.
//   6. The relayer account's access keys (`view_access_key_list`): every session-pool key (a function-call key for the
//      signer that may call `derive_key`) may call `record_wallet_fingerprints`; and `get_config().sponsors` names the
//      relayer (the write adds storage, which a non-sponsor would have to attach). The same on both.
//
// With `--d1` (the operator's wrangler login, logged in to the env's Cloudflare account; read-only):
//   7. The env's switch as `instant-signin:status` reads it (`env_settings`) agrees with GET /v1/app.
//   8. `wrangler d1 migrations list` for the API's D1: 0040 to 0045 are applied (0043: the early close's switch,
//      D990; 0044: the record of revoked shares, D996, retired by 0047, D1014; 0045: sign-in step 4's
//      switch, D995).
// Without `--d1` those two are not read (this check has no D1 access of its own), and it says so.
//
// It prints only public values: URLs, account ids, statuses, error codes and counts. Never the key list's keys, a
// body it got back, or the publishable key.
import { spawnSync } from 'node:child_process';
import { FINGERPRINT_GENERATION } from '@hana-id/core/wallet-fingerprint';
import { type Manifest, loadEnv } from '@hana-id/env';
import { type RelayerKeyEntry, STATUS_SQL, sessionKeysMissingWrite } from './admin-instant-signin.ts';
import { CliError, parseCli } from './cli.ts';
import { mainAccountEnv } from './cloudflare-account.ts';
import { apiDir, d1Execute } from './d1.ts';
import { migrationsListArgv, pendingMigrations } from './deploy-check.ts';
import { endpointLabel } from './reviewed-near-check.ts';
import { wranglerChildEnv } from '@hana-id/env/wrangler-env';

export const CHECK_TIMEOUT_MS = 10_000;
/** The most read of an answer (the vault's GET /v1/app and a key list are well under it). */
export const BODY_LIMIT = 262_144;

/** The contract's first state version with the fingerprint map; every later one keeps it (6: passkeys, D998). */
export const V5_STATE_VERSION = 5;
/** A path no wallet can have: the contract's path form, a scope id the registry never issues (`#` and `-` included). */
export const CANARY_PATH = 'journear-check-canary#google#instant-signin-check#0';
/**
 * The migrations that must be applied (apps/api/migrations): 0040 to 0045, one after another. 0044 (D996, the record
 * of revoked shares) was here for the saved copy, which quiet sign-in removed (D1009); its trigger is dropped and its table
 * emptied by 0047 (D1014), and it stays in the list only because 0045 comes after it (a database with 0045 has it anyway).
 * 0045 (D995) is sign-in step 4's staff switch.
 */
export const REQUIRED_MIGRATIONS = ['0040_instant_signin.sql', '0041_instant_signin_alerts.sql', '0042_instant_signin_spike_age.sql', '0043_early_close_switch.sql', '0044_revoked_shares.sql', '0045_late_match_switch.sql'] as const;
/** What the smoke pages register their test apps with (apps/smoke/README.md): the default parent origin. */
export const SMOKE_ORIGIN = 'http://localhost:5173';

/** The vault-only instant sign-in routes, each refused with 400 `bad_request` for `{}`. */
export const VAULT_ROUTES = [
  '/v1/wallets/lookup',
  '/v1/wallets/fingerprints',
  '/v1/wallets/fingerprints/confirm',
  '/v1/wallets/fingerprints/withdraw',
  '/v1/wallets/early-addresses/discarded',
  '/v1/wallets/fingerprints/unverified',
] as const;
export const HOME_ROUTE = '/v1/home/fingerprint-withdraw';

export interface InstantSigninCheckOptions {
  /** The app's publishable key (public). */
  key: string;
  /** One of the app's origins in force: the partner page the vault acts for (`x-hana-parent-origin`). */
  parentOrigin: string;
  /** What `instant-signin:status` says the env's switch is. */
  expect: 'off' | 'on';
}

export interface InstantSigninCheckDeps {
  fetch: typeof fetch;
  now?: () => number;
  /** With `--d1`: `env_settings`'s rows, as `instant-signin:status` reads them (STATUS_SQL). */
  statusRows?: () => Record<string, unknown>[];
  /** With `--d1`: the API D1's migrations not applied yet, or null when wrangler's output can't be read. */
  pendingMigrations?: () => string[] | null;
}

export interface InstantSigninCheckResult {
  lines: string[];
  failures: string[];
  notes: string[];
}

interface Answer {
  status: number;
  body: unknown;
}

async function readBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (text.length > BODY_LIMIT) throw new Error('answer too large');
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

async function call(fetchFn: typeof fetch, url: string, init: RequestInit): Promise<Answer> {
  const res = await fetchFn(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
  return { status: res.status, body: await readBody(res) };
}

const codeOf = (body: unknown): string | null => {
  const c = typeof body === 'object' && body !== null ? (body as { code?: unknown }).code : undefined;
  return typeof c === 'string' ? c : null;
};
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const at = (base: string, path: string) => `${base.replace(/\/+$/u, '')}${path}`;

/** A well-formed lookup that is not signed: a placeholder token, an all-zero session key and signature. */
export function unsignedLookup(now: number): Record<string, unknown> {
  return {
    jwt: 'instant-signin-check.not-a-token.unsigned',
    sessionPublicKey: new Array(32).fill(0),
    expiresAtMs: now + 10 * 60_000,
    salt: new Array(16).fill(0),
    keyIndex: 0,
    maxUses: 1,
    issuedAtMs: now,
    signature: new Array(64).fill(0),
  };
}

// ---- NEAR ----

async function rpc(fetchFn: typeof fetch, url: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
  const what = params.request_type === 'call_function' ? String(params.method_name) : String(params.request_type);
  try {
    const res = await fetchFn(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 'check-instant-signin', method: 'query', params: { finality: 'final', ...params } }),
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await readBody(res)) as { result?: unknown; error?: { name?: string; cause?: { name?: string }; data?: unknown } } | null;
    if (!body) throw new Error('not JSON');
    if (body.error) {
      // A view the contract doesn't have: nearcore names it in the error's data (`MethodResolveError(MethodNotFound)`).
      if (/MethodNotFound|MethodResolveError/u.test(typeof body.error.data === 'string' ? body.error.data : JSON.stringify(body.error.data ?? ''))) throw new Error('method not found');
      throw new Error(`RPC error ${body.error.cause?.name ?? body.error.name ?? ''}`.trim());
    }
    if (!isObj(body.result)) throw new Error('no result');
    // A view that panics or doesn't exist: nearcore answers `result.error` (a string) on some versions.
    if (typeof body.result.error === 'string') throw new Error(/MethodNotFound|MethodResolveError/u.test(body.result.error) ? 'method not found' : 'the view failed');
    return body.result;
  } catch (e) {
    throw new Error(`${endpointLabel(url)} ${what}: ${(e as Error).name === 'TimeoutError' || (e as Error).name === 'AbortError' ? 'timed out' : (e as Error).message}`);
  }
}

async function view(fetchFn: typeof fetch, url: string, account: string, method: string, args: unknown): Promise<unknown> {
  const r = await rpc(fetchFn, url, { request_type: 'call_function', account_id: account, method_name: method, args_base64: Buffer.from(JSON.stringify(args), 'utf8').toString('base64') });
  if (!Array.isArray(r.result)) throw new Error(`${endpointLabel(url)} ${method}: no result bytes`);
  try {
    return JSON.parse(Buffer.from(r.result as number[]).toString('utf8')) as unknown;
  } catch {
    throw new Error(`${endpointLabel(url)} ${method}: the answer is not JSON`);
  }
}

/** One provider's answers for checks 4 to 6. */
interface ChainRead {
  stateVersion: number | null;
  fingerprints: { generation: number; entries: number } | null;
  /** The session-pool keys that can't call the write, null when every one can. */
  missing: string[] | null;
  /** The function-call keys for the signer (public key and methods, sorted), to compare the providers. */
  keysDigest: string;
  sponsor: boolean;
}

async function readChain(fetchFn: typeof fetch, url: string, m: Pick<Manifest, 'signer' | 'relayer'>, failures: string[]): Promise<ChainRead | null> {
  const host = endpointLabel(url);
  try {
    const gov = await view(fetchFn, url, m.signer, 'get_governance', {});
    const sv = isObj(gov) && Number.isSafeInteger(gov.state_version) ? (gov.state_version as number) : null;
    let fingerprints: ChainRead['fingerprints'] = null;
    try {
      const fp = await view(fetchFn, url, m.signer, 'get_wallet_fingerprints', { path: CANARY_PATH, derivation_version: 1 });
      if (isObj(fp) && Number.isSafeInteger(fp.generation) && Array.isArray(fp.entries)) fingerprints = { generation: fp.generation as number, entries: fp.entries.length };
      else failures.push(`near ${host}: get_wallet_fingerprints answered something else than {generation, entries}`);
    } catch (e) {
      failures.push(`near ${host}: get_wallet_fingerprints: ${/method not found/u.test((e as Error).message) ? 'the contract has no such view (not the fingerprint upgrade, v5)' : (e as Error).message}`);
    }
    const list = await rpc(fetchFn, url, { request_type: 'view_access_key_list', account_id: m.relayer });
    if (!Array.isArray(list.keys)) throw new Error(`${host} view_access_key_list: no key list`);
    const keys = list.keys as RelayerKeyEntry[];
    const forSigner = keys
      .flatMap((k) => (k.access_key?.permission !== 'FullAccess' && k.access_key?.permission?.FunctionCall?.receiver_id === m.signer ? [`${k.public_key}:${[...k.access_key.permission.FunctionCall.method_names].sort().join(',')}`] : []))
      .sort();
    const config = await view(fetchFn, url, m.signer, 'get_config', {});
    const sponsors = isObj(config) && Array.isArray(config.sponsors) ? config.sponsors : null;
    if (sponsors === null) failures.push(`near ${host}: get_config has no sponsors list`);
    return { stateVersion: sv, fingerprints, missing: sessionKeysMissingWrite(keys, m.signer), keysDigest: forSigner.join(';'), sponsor: sponsors?.includes(m.relayer) ?? false };
  } catch (e) {
    failures.push(`near ${(e as Error).message.startsWith(host) ? '' : `${host} `}${(e as Error).message}`);
    return null;
  }
}

// ---- the check ----

/** Checks 1 to 8 (see the top of this file). Never throws for what an endpoint answers. */
export async function checkInstantSignin(
  m: Pick<Manifest, 'name' | 'apiUrl' | 'vaultOrigin' | 'authOrigin' | 'rpc' | 'rpcFallback' | 'signer' | 'relayer'>,
  o: InstantSigninCheckOptions,
  deps: InstantSigninCheckDeps,
): Promise<InstantSigninCheckResult> {
  const out: InstantSigninCheckResult = { lines: [], failures: [], notes: [] };
  const fail = (f: string) => out.failures.push(f);
  const now = deps.now ?? Date.now;
  const vault = { 'content-type': 'application/json', 'x-hana-key': o.key, 'x-hana-parent-origin': o.parentOrigin, 'user-agent': 'hana-check-instant-signin' };

  // 1. GET /v1/app, the vault's read.
  let seenOn: boolean | null = null;
  /** D990: what GET /v1/app said of the early close (null: not read). */
  let seenEarlyClose: boolean | null = null;
  /** D995: what GET /v1/app said of sign-in step 4, the email match in the background (null: not read). */
  let seenLateMatch: boolean | null = null;
  if (!m.vaultOrigin || !m.authOrigin) {
    fail(`envs/${m.name}.json has no vaultOrigin or authOrigin: no vault to check instant sign-in for`);
  } else {
    try {
      const r = await call(deps.fetch, at(m.apiUrl, '/v1/app'), { method: 'GET', headers: { ...vault, origin: m.vaultOrigin } });
      if (r.status !== 200 || !isObj(r.body)) {
        fail(`GET /v1/app: HTTP ${r.status}${codeOf(r.body) ? ` ${codeOf(r.body)}` : ''} (the key and --parent-origin must be an active app's and one of its origins)`);
      } else {
        const has = (f: string) => Object.hasOwn(r.body as object, f);
        const instant = (r.body as Record<string, unknown>).instantSignin;
        const early = (r.body as Record<string, unknown>).earlyAddresses;
        if (has('instantSignin') && instant !== true) fail(`GET /v1/app: instantSignin is ${JSON.stringify(instant)}, not true or left out`);
        if (has('earlyAddresses') && early !== true) fail(`GET /v1/app: earlyAddresses is ${JSON.stringify(early)}, not true or left out`);
        if (early === true && instant !== true) fail('GET /v1/app: earlyAddresses without instantSignin (the app’s setting can’t be on while the env’s switch is off)');
        seenOn = instant === true;
        out.lines.push(`  api  GET /v1/app (the vault's read): instantSignin ${seenOn ? 'true' : 'left out (off)'}, earlyAddresses ${early === true ? 'true (this app opted in)' : 'left out'}`);
        if (o.expect === 'off' && (instant !== undefined || early !== undefined)) fail('GET /v1/app: the env’s switch is expected off (--expect off), but the vault’s read carries early fields');
        if (o.expect === 'on' && instant !== true) fail('GET /v1/app: the env’s switch is expected on (--expect on), but the vault’s read has no instantSignin');
        // D990: the early close, its own switch (on unless staff turned it off); only `false` or left out is well formed.
        const close = (r.body as Record<string, unknown>).earlyClose;
        if (has('earlyClose') && close !== false) fail(`GET /v1/app: earlyClose is ${JSON.stringify(close)}, not false or left out`);
        else {
          seenEarlyClose = close !== false;
          out.lines.push(`  api  GET /v1/app (the vault's read): earlyClose ${close === false ? 'false (staff turned the early close off: the window stays to the last word)' : 'left out (on: the window closes at the chain step)'}`);
        }
        // D995: sign-in step 4, its own switch (on unless staff turned it off); only `false` or left out is well formed.
        const late = (r.body as Record<string, unknown>).lateMatch;
        if (has('lateMatch') && late !== false) fail(`GET /v1/app: lateMatch is ${JSON.stringify(late)}, not false or left out`);
        else {
          seenLateMatch = late !== false;
          out.lines.push(`  api  GET /v1/app (the vault's read): lateMatch ${late === false ? 'false (staff turned it off: every Google sign-in waits for the email match)' : 'left out (on: a returning Google user’s sign-in doesn’t wait for the email match)'}`);
        }
      }
    } catch (e) {
      fail(`GET /v1/app: ${(e as Error).name === 'TimeoutError' ? 'timed out' : 'unreachable'}`);
    }

    // 2. Each route with an empty body: its own refusal, nothing else.
    for (const path of VAULT_ROUTES) {
      try {
        const r = await call(deps.fetch, at(m.apiUrl, path), { method: 'POST', headers: { ...vault, origin: m.vaultOrigin }, body: '{}' });
        const code = codeOf(r.body);
        if (r.status === 404) fail(`POST ${path}: HTTP 404: this API doesn't have the route`);
        else if (r.status !== 400 || code !== 'bad_request') fail(`POST ${path} with {}: HTTP ${r.status} ${code ?? '(no code)'}, not 400 bad_request`);
        else out.lines.push(`  api  POST ${path} with {}: 400 bad_request (refused before anything is read or written)`);
      } catch (e) {
        fail(`POST ${path}: ${(e as Error).name === 'TimeoutError' ? 'timed out' : 'unreachable'}`);
      }
    }
    try {
      const r = await call(deps.fetch, at(m.apiUrl, HOME_ROUTE), { method: 'POST', headers: { 'content-type': 'application/json', origin: m.authOrigin, 'user-agent': 'hana-check-instant-signin' }, body: '{}' });
      const code = codeOf(r.body);
      if (r.status === 404) fail(`POST ${HOME_ROUTE}: HTTP 404: this API doesn't have the route`);
      else if (r.status !== 401 || code !== 'missing_home_identity') fail(`POST ${HOME_ROUTE} without a Home identity: HTTP ${r.status} ${code ?? '(no code)'}, not 401 missing_home_identity`);
      else out.lines.push(`  api  POST ${HOME_ROUTE} without a Home identity: 401 missing_home_identity (refused before the token)`);
    } catch (e) {
      fail(`POST ${HOME_ROUTE}: ${(e as Error).name === 'TimeoutError' ? 'timed out' : 'unreachable'}`);
    }

    // 3. Off means off: an unsigned lookup is a "no", only while the switch is off. Any other answer: GET /v1/app is read
    //    again, so a switch turned on between the two reads (the lookup then reaches the token check, 401
    //    invalid_token, still writing nothing) is named as that, not as a wrong answer.
    const switchNowOn = async (): Promise<boolean> => {
      try {
        const again = await call(deps.fetch, at(m.apiUrl, '/v1/app'), { method: 'GET', headers: { ...vault, origin: m.vaultOrigin! } });
        return again.status === 200 && isObj(again.body) && again.body.instantSignin === true;
      } catch {
        return false;
      }
    };
    if (o.expect === 'off' && seenOn === false) {
      try {
        const r = await call(deps.fetch, at(m.apiUrl, VAULT_ROUTES[0]), { method: 'POST', headers: { ...vault, origin: m.vaultOrigin }, body: JSON.stringify(unsignedLookup(Math.floor(now()))) });
        const body = r.body;
        if (r.status === 200 && isObj(body) && body.known === false && Object.keys(body).every((k) => k === 'known' || (k === 'requestId' && typeof body.requestId === 'string'))) out.lines.push(`  api  POST ${VAULT_ROUTES[0]}, well formed and not signed: 200 {known: false} (off means off)`);
        else if (r.status === 400 && codeOf(body) === 'stale_lookup') fail(`POST ${VAULT_ROUTES[0]}: stale_lookup: this machine's clock is more than 5 minutes from the API's`);
        else if (await switchNowOn()) fail('the switch turned on during the check (GET /v1/app now carries instantSignin); run again with --expect on');
        else fail(`POST ${VAULT_ROUTES[0]}, well formed and not signed, the switch off: HTTP ${r.status} ${codeOf(body) ?? ''}`.trim() + ', not 200 {known: false}');
      } catch (e) {
        fail(`POST ${VAULT_ROUTES[0]}: ${(e as Error).name === 'TimeoutError' ? 'timed out' : 'unreachable'}`);
      }
    } else {
      out.notes.push(`the unsigned lookup was not sent: ${o.expect === 'on' ? 'the switch is expected on (there it would reach the token check)' : 'GET /v1/app did not answer that the switch is off'}`);
    }
  }

  // 4 to 6. NEAR, on both providers.
  const urls = [m.rpc, m.rpcFallback].filter((u): u is string => typeof u === 'string' && u !== '');
  if (urls.length < 2) fail(`envs/${m.name}.json has no rpcFallback: the check needs both NEAR providers`);
  const reads: ChainRead[] = [];
  for (const url of urls) {
    const r = await readChain(deps.fetch, url, m, out.failures);
    if (!r) continue;
    reads.push(r);
    const host = endpointLabel(url);
    out.lines.push(
      `  near ${host}: state_version ${r.stateVersion ?? '(none)'}; canary fingerprints ${r.fingerprints ? `generation ${r.fingerprints.generation}, ${r.fingerprints.entries} entr${r.fingerprints.entries === 1 ? 'y' : 'ies'}` : '(none)'}; session-pool keys ${r.missing === null ? `all may call record_wallet_fingerprints` : `${r.missing.length} can't call record_wallet_fingerprints`}; relayer ${r.sponsor ? 'is' : 'is not'} a sponsor`,
    );
    if (r.stateVersion === null || r.stateVersion < V5_STATE_VERSION) fail(`near ${host}: state_version ${r.stateVersion ?? '(none)'}, not ${V5_STATE_VERSION} or later (the fingerprint upgrade)`);
    if (r.fingerprints && r.fingerprints.generation !== FINGERPRINT_GENERATION) fail(`near ${host}: get_wallet_fingerprints is at generation ${r.fingerprints.generation}, this build's is ${FINGERPRINT_GENERATION}`);
    if (r.fingerprints && r.fingerprints.entries !== 0) fail(`near ${host}: the canary path has ${r.fingerprints.entries} entries: nothing should be able to write it`);
    if (r.missing !== null) fail(`near ${host}: ${r.missing.length} session-pool key(s) of ${m.relayer} can't call record_wallet_fingerprints (deploy-contract ${m.name} --yes swaps them)`);
    if (!r.sponsor) fail(`near ${host}: the relayer ${m.relayer} is not one of the contract's sponsors`);
  }
  if (reads.length === 2) {
    const [a, b] = reads as [ChainRead, ChainRead];
    if (a.stateVersion !== b.stateVersion) fail('near: the two providers disagree about state_version');
    if (JSON.stringify(a.fingerprints) !== JSON.stringify(b.fingerprints)) fail('near: the two providers disagree about get_wallet_fingerprints for the canary path');
    if (a.keysDigest !== b.keysDigest) fail(`near: the two providers disagree about ${m.relayer}'s keys for the signer`);
    if (a.sponsor !== b.sponsor) fail('near: the two providers disagree about the contract’s sponsors');
  }

  // 7 and 8. D1, only with --d1.
  if (deps.statusRows) {
    let rows: Record<string, unknown>[] | null = null;
    try {
      rows = deps.statusRows();
    } catch (e) {
      fail(`d1: could not read env_settings (${(e as Error).message.split('\n')[0]})`);
    }
    if (rows) {
      const row = rows.find((r) => r.name === 'instant_signin');
      const value = row === undefined ? null : row.value;
      const on = value === 1 || value === '1';
      // No row is the switch never set, which is off (`instant-signin:status` prints "off (never set)"): migration 0040
      // makes the table empty, and the first `instant-signin:on` writes the row. A missing table fails the read above.
      out.lines.push(`  d1   env_settings instant_signin: ${row === undefined ? 'off (never set: no row)' : on ? 'on' : 'off'} (as instant-signin:status reads it)`);
      if (seenOn !== null && on !== seenOn) fail(`d1: the env's switch is ${on ? 'on' : 'off'} but GET /v1/app says ${seenOn ? 'on' : 'off'} (the API reads it on every vault read: a stale deploy or another database?)`);
      if ((o.expect === 'on') !== on) fail(`d1: the env's switch is ${on ? 'on' : 'off'}, not ${o.expect} as --expect says`);
      // D990: the early close: on unless its row says 0 (`early-close:off`).
      const ec = rows.find((r) => r.name === 'early_close');
      const ecOn = !(ec !== undefined && (ec.value === 0 || ec.value === '0'));
      out.lines.push(`  d1   env_settings early_close: ${ec === undefined ? 'on (never set: no row)' : ecOn ? 'on' : 'off'} (as instant-signin:status reads it)`);
      if (seenEarlyClose !== null && ecOn !== seenEarlyClose) fail(`d1: the early close is ${ecOn ? 'on' : 'off'} but GET /v1/app says ${seenEarlyClose ? 'on' : 'off'} (a stale deploy or another database?)`);
      // D995: sign-in step 4: on unless its row says 0 (`late-match:off`).
      const lm = rows.find((r) => r.name === 'late_match');
      const lmOn = !(lm !== undefined && (lm.value === 0 || lm.value === '0'));
      out.lines.push(`  d1   env_settings late_match: ${lm === undefined ? 'on (never set: no row)' : lmOn ? 'on' : 'off'} (as instant-signin:status reads it)`);
      if (seenLateMatch !== null && lmOn !== seenLateMatch) fail(`d1: the late match is ${lmOn ? 'on' : 'off'} but GET /v1/app says ${seenLateMatch ? 'on' : 'off'} (a stale deploy or another database?)`);
    }
  }
  if (deps.pendingMigrations) {
    const pending = deps.pendingMigrations();
    if (pending === null) fail('d1: wrangler d1 migrations list printed something unexpected (is apps/api/wrangler.jsonc generated for this env, and wrangler logged in?)');
    else {
      const missing = REQUIRED_MIGRATIONS.filter((x) => pending.includes(x));
      const nums = REQUIRED_MIGRATIONS.map((x) => x.slice(0, 4));
      out.lines.push(`  d1   migrations ${nums.slice(0, -1).join(', ')} and ${nums.at(-1)}: ${missing.length === 0 ? 'applied' : `${missing.join(', ')} not applied`}`);
      for (const x of missing) fail(`d1: ${x} is not applied`);
      const others = pending.filter((x) => !(REQUIRED_MIGRATIONS as readonly string[]).includes(x));
      if (others.length) out.notes.push(`other migrations of this checkout not applied: ${others.join(', ')} (deploy-check ${m.name} --d1 lists them all)`);
    }
  }
  if (!deps.statusRows && !deps.pendingMigrations) {
    out.notes.push(`not read without --d1: the switch's own row (instant-signin:status) and migrations 0040 to 0045 (this check has no D1 access of its own; --d1 uses your wrangler login, read only)`);
  }
  return out;
}

export const CHECK_INSTANT_SIGNIN_USAGE = `Usage: check-instant-signin.ts <env> --key <pk_test_…|pk_live_…> [--origin <the app's origin>] [--expect off|on] [--d1]
  Read only, safe at any time. Instant sign-in on a deployed env: GET /v1/app's early fields as the switches say, each
  new route present and refusing an empty body, an unsigned lookup a "no" while the switch is off, and on both NEAR
  providers the contract's state version 5, the fingerprint view for a canary path, and the session-pool keys and
  sponsor the write needs. Exits 1 on any failure.
  --key     an app's publishable key (public; a smoke app's pk_test_… key does: apps/smoke/README.md)
  --origin  one of that app's origins in force (default ${SMOKE_ORIGIN}, the smoke pages' own)
  --expect  what \`admin <env> instant-signin:status --remote\` says the env's switch is (default off)
  --d1      also read the switch's row and the API D1's migrations 0040 to 0045 with wrangler (your login; read
            only). Needs apps/api/wrangler.jsonc generated for <env>.`;

/** `--expect`'s value. */
export function parseExpect(v: string | undefined): 'off' | 'on' {
  if (v === undefined) return 'off';
  if (v !== 'off' && v !== 'on') throw new CliError("--expect must be 'off' or 'on'");
  return v;
}

export interface InstantSigninMainDeps {
  fetch?: typeof fetch;
  log?: (line: string) => void;
  loadManifest?: (name: string) => Manifest;
  now?: () => number;
  /** `--d1`'s two reads (default: wrangler from apps/api, the operator's login). */
  statusRows?: (m: Manifest) => Record<string, unknown>[];
  pendingMigrations?: (m: Manifest) => string[] | null;
}

/** `wrangler d1 migrations list <db> --remote` in apps/api (read only), as deploy-check --d1 runs it, on the manifest's account when it names one. */
export function defaultPending(m: Manifest): string[] | null {
  const res = spawnSync('pnpm', migrationsListArgv(m.cloudflare.d1Name), { cwd: apiDir, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, env: wranglerChildEnv(process.env, { WRANGLER_SEND_METRICS: 'false', CI: '1', ...mainAccountEnv(m) }, apiDir) });
  if (res.error || res.status !== 0) return null;
  return pendingMigrations(`${res.stdout ?? ''}\n${res.stderr ?? ''}`);
}

/** check-instant-signin.ts's body: 0 when every check passes, 1 otherwise. */
export async function checkInstantSigninMain(argv: readonly string[], deps: InstantSigninMainDeps = {}): Promise<number> {
  const args = parseCli(argv, { strings: ['key', 'origin', 'expect'], booleans: ['d1'] });
  if (args.positionals.length !== 1) throw new CliError('Name one env');
  const envName = args.positionals[0]!;
  if (envName.startsWith('local')) throw new CliError('local* envs run on wrangler dev, never deployed: nothing to check (the e2e suite covers the local stack)');
  const key = args.required('key');
  if (!/^pk_(test|live)_[1-9A-HJ-NP-Za-km-z]{16,64}$/u.test(key)) throw new CliError('--key must be a publishable key (pk_test_… or pk_live_…)');
  const origin = args.str('origin') ?? SMOKE_ORIGIN;
  try {
    if (new URL(origin).origin !== origin) throw new Error('not an origin');
  } catch {
    throw new CliError('--origin must be an origin such as https://app.example.com (no path)');
  }
  const expect = parseExpect(args.str('expect'));
  const m = (deps.loadManifest ?? loadEnv)(envName);
  const log = deps.log ?? ((line: string) => console.log(line));
  const d1 = args.flag('d1');
  const r = await checkInstantSignin(
    m,
    { key, parentOrigin: origin, expect },
    {
      fetch: deps.fetch ?? fetch,
      ...(deps.now ? { now: deps.now } : {}),
      ...(d1 ? { statusRows: () => (deps.statusRows ?? ((x: Manifest) => d1Execute(x, STATUS_SQL, { remote: true })))(m), pendingMigrations: () => (deps.pendingMigrations ?? defaultPending)(m) } : {}),
    },
  );
  log(`${m.name}: instant sign-in, read only (expected ${expect})`);
  for (const l of r.lines) log(l);
  for (const n of r.notes) log(`note: ${n}`);
  for (const f of r.failures) log(`FAIL: ${f}`);
  log(r.failures.length === 0 ? `OK: instant sign-in on ${m.name} is as expected (${expect}); nothing was changed` : `${r.failures.length} failure(s); nothing was changed`);
  return r.failures.length === 0 ? 0 : 1;
}
