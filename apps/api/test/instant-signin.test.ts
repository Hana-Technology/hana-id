// Instant sign-in, piece 3's API (D982; docs/instant-signin-spec.md): the switches (off by default, and then nothing
// changes), the record's `pending` rows and salts, POST /v1/wallets/lookup with its budgets, the confirm route's six
// rules, the vault's and Passport Home's withdrawals with the threshold and the `disputed` state, the "early addresses
// discarded" report, GET /v1/app's `earlyAddresses`, the hourly prune, and what the logs never carry; the alerts piece's
// "unverified record" report and hourly count of records written (migration 0041). Migration 0040's tables; the chain is test/helpers.ts chain(), a v5 contract with `fingerprints: true` and a v4 one without.
import { formatSupportId } from '@hana-id/console-core';
import { deriveWalletAddresses, withChainKey } from '@hana-id/core/derivation';
import { HOME_EMAIL_AUDIENCE, encodeHomeIdentity, homeMessage, homeNonce } from '@hana-id/core/home';
import { type FingerprintChain, earlyAddressesDiscardedMessage, walletConfirmMessage, walletLookupMessage, walletUnverifiedMessage, walletWithdrawMessage } from '@hana-id/core/wallet-fingerprint';
import { type WalletRecordChain, signWalletRecord, walletRecordSessionMessage, walletRecordStatement } from '@hana-id/core/wallet-record';
import { KeyPair } from '@near-js/crypto';
import { createExecutionContext, createScheduledController, runInDurableObject, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { forgetCachedApps } from '../src/app-cache.ts';
import worker from '../src/index.ts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearFingerprintChainCache } from '../src/fingerprints/chain.ts';
import { EARLY_ROWS_MAX_AGE_MS, LOOKUP_APP_FACTOR, LOOKUP_IDENTITY_PER_HOUR, LOOKUP_PER_SESSION_KEY, audienceKnownGood, clearLookupAlerts, configuredSharedClients } from '../src/fingerprints/lookup.ts';
import { fingerprintSalt, fingerprintSaltInput, fingerprintSaltKey } from '../src/fingerprints/salt.ts';
import { ENV_HOLD, clearInstantSigninCache, earlyCloseOff, holdInstantSignin, lateMatchOff, readInstantSignin, setHold } from '../src/fingerprints/settings.ts';
import { FINGERPRINT_LOG_RETENTION_MS, PRUNE_BATCH, PRUNE_MAX_ROUNDS, PRUNE_TIME_BUDGET_MS, hexOf, pathWallet, pruneFingerprintLogs, pruneLogLine } from '../src/fingerprints/store.ts';
import { CONFIRM_PER_KEY, LOOKUP_FRESH_MS, OPENED_MARGIN_MS } from '../src/fingerprints/confirm.ts';
import { DISCARD_ALERTS_PER_HOUR, DISCARD_STOP_ALERTS_PER_HOUR, DISCARD_STOP_REASONS } from '../src/fingerprints/discarded.ts';
import { UNVERIFIED_ALERTS_PER_HOUR, UNVERIFIED_PER_KEY } from '../src/fingerprints/unverified.ts';
import { RECORD_SPIKE_FACTOR, RECORD_SPIKE_MIN, checkRecordVolume, recordSpikeThreshold } from '../src/fingerprints/volume.ts';
import {
  HOLD_ALL_SCOPES,
  HOLD_SCOPE_MIN,
  HOLD_SHARE,
  MISMATCH_ALERTS_PER_SCOPE_HOUR,
  PENDING_ALERT_MIN,
  SPIKE_FLOOR,
  SPIKE_MIN_WALLETS,
  SPIKE_RECORD_AGE_MS,
  SPIKE_SCOPES,
  SPIKE_SHARE,
  HELD_CTE,
  MAX_ATTEMPTS,
  WITHDRAW_PER_KEY,
  applyWithdrawal,
  holdThreshold,
  isSpikeScope,
} from '../src/fingerprints/withdraw.ts';
import { HOME_FINGERPRINT_WITHDRAW_ENDPOINT } from '../src/home/fingerprint-withdraw.ts';
import { limiter } from '../src/handlers.ts';
import { type HitResult, type Limit, RateLimiter } from '../src/rate-limiter.ts';
import { identityKey } from '../src/session-crypto.ts';
import { SCOPE_WARM_COOLDOWN_MS, cachedScopeForClient, clearViewCaches, forgetScope, getScope, scopeForClient, warmScopeView } from '../src/views.ts';
import { GOOGLE_ISS, type Chain, appHeaders, call, chain, google, minuteHeadroom, newKey, seedApp, sessionBody, sessionKeyPair, startOfMinuteClock, uid } from './helpers.ts';
import { hanaHeaders } from './login-helpers.ts';
import { HOUR, VAULT, pathFor, spentSession, vaultHeaders } from './vault-helpers.ts';

const G_SUB = '1234567890';
const AUTH = env.AUTH_ORIGIN!;

beforeEach(async () => {
  // Every test on this isolate's clock moved a second into a minute, never into an hour's last (helpers.ts): the
  // budgets, alert caps and alert keys here are fixed minute, hour and UTC-day windows (`hourOf`), which a test that
  // straddled a boundary would count twice or find empty (2026-12-09: a run crossed 23:00 between two tests).
  await startOfMinuteClock();
  clearFingerprintChainCache();
  clearLookupAlerts();
  clearInstantSigninCache();
  // The env-wide rows (one D1 for the whole file): every test starts with the switches absent (off) and empty logs. The
  // env-wide alerts too (no scope on them, so no test's own): one an earlier test wrote in another clock hour is a second
  // row beside this test's (2026-12-09: a run that crossed 23:00 counted two `identity` alerts where one was written).
  await env.DB.batch([env.DB.prepare('DELETE FROM env_settings'), env.DB.prepare('DELETE FROM wallet_lookups'), env.DB.prepare('DELETE FROM fingerprint_withdrawals'), env.DB.prepare('DELETE FROM fingerprint_holds'), env.DB.prepare('DELETE FROM fingerprint_hold_releases'), env.DB.prepare('DELETE FROM security_events WHERE scope_id IS NULL')]);
});
afterEach(() => vi.restoreAllMocks());

const json = async (res: Response): Promise<Record<string, unknown>> => {
  const { requestId: _r, ...b } = (await res.json()) as Record<string, unknown>;
  return b;
};

async function setSwitch(name: 'instant_signin' | 'member_pin_rule' | 'early_close' | 'late_match', on: boolean): Promise<void> {
  clearInstantSigninCache();
  await env.DB.prepare("INSERT INTO env_settings (name, value, changed_at, changed_by) VALUES (?1, ?2, ?3, 'test') ON CONFLICT (name) DO UPDATE SET value = excluded.value").bind(name, on ? 1 : 0, Date.now()).run();
}
const switchValue = async (): Promise<number | null> => (await env.DB.prepare("SELECT value FROM env_settings WHERE name = 'instant_signin'").first<{ value: number }>())?.value ?? null;

interface Setup {
  near: Chain;
  app: { id: string; key: string; scope: string };
  aud: string;
  scope: string;
  userId: string;
}

/** A fresh app whose own Google client is `aud`, on a v5 chain (unless `v4`), with the env's switch on (unless `off`). */
async function setup(o: { v4?: boolean; off?: boolean; sub?: string; key?: string } = {}): Promise<Setup> {
  const scope = `s${uid()}`;
  const aud = `${uid()}.apps.googleusercontent.com`;
  const near = chain({ [aud]: scope }, { fingerprints: !o.v4 });
  const app = await seedApp({ scope, ...(o.key ? { key: o.key } : {}) });
  if (!o.off) await setSwitch('instant_signin', true);
  const userId = await walletOf(scope, o.sub ?? G_SUB);
  return { near, app, aud, scope, userId };
}

async function walletOf(scope: string, sub: string): Promise<string> {
  const w = await pathWallet(env, scope, pathFor(scope, sub));
  if (!w) throw new Error('no directory keys');
  return w.userId;
}

const randomPrk = (): Uint8Array => crypto.getRandomValues(new Uint8Array(32));
const addressesOf = (prk = randomPrk()) => deriveWalletAddresses(prk);

type State = 'pending' | 'on_chain' | 'confirmed' | 'disputed' | 'refused' | 'withdrawn';

/** One fingerprint row as the API would have it in `state` (the CHECKs' companion columns filled in). */
async function putRow(userId: string, chain: FingerprintChain, address: string, state: State, o: { writer?: number[]; onChainAt?: number; prior?: State; salt?: Uint8Array } = {}): Promise<void> {
  const now = Date.now();
  const writer = state === 'on_chain' || state === 'confirmed' || o.writer ? Uint8Array.from(o.writer ?? Array(32).fill(9)) : null;
  await env.DB.prepare(
    `INSERT INTO wallet_fingerprints (user_id, key_index, generation, derivation_version, chain, address, salt, state, writer_session_pk, confirmed_by_pk, prior_state, created_at, on_chain_at, confirmed_at, withdrawn_at, disputed_at)
     VALUES (?1, 0, 1, 1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)`,
  )
    .bind(
      userId,
      chain,
      address,
      o.salt ?? crypto.getRandomValues(new Uint8Array(32)),
      state,
      writer,
      state === 'confirmed' ? Uint8Array.from(Array(32).fill(8)) : null,
      state === 'disputed' ? (o.prior ?? 'on_chain') : null,
      now - 3 * HOUR,
      state === 'on_chain' || state === 'confirmed' || o.prior === 'on_chain' || o.prior === 'confirmed' ? (o.onChainAt ?? now - 2 * HOUR) : null,
      state === 'confirmed' ? now - HOUR : null,
      state === 'withdrawn' ? now - HOUR : null,
      state === 'disputed' ? now - HOUR : null,
    )
    .run();
}

interface Row {
  chain: string;
  address: string;
  state: string;
  salt: ArrayBuffer;
  writer_session_pk: ArrayBuffer | null;
  confirmed_by_pk: ArrayBuffer | null;
  prior_state: string | null;
}
const rows = async (userId: string): Promise<Row[]> =>
  (await env.DB.prepare("SELECT chain, address, state, salt, writer_session_pk, confirmed_by_pk, prior_state FROM wallet_fingerprints WHERE user_id = ?1 ORDER BY CASE chain WHEN 'stellar' THEN 0 WHEN 'evm' THEN 1 ELSE 2 END").bind(userId).all<Row>()).results;
const events = async (kind: string, scope?: string) =>
  (await env.DB.prepare(`SELECT id, kind, app_id, org_id, scope_id, detail_json FROM security_events WHERE kind = ?1 ${scope ? 'AND scope_id = ?2' : ''}`).bind(...(scope ? [kind, scope] : [kind])).all<Record<string, unknown>>()).results;
const lookupsOf = async (spk: number[]) => (await env.DB.prepare('SELECT app_id, user_id, chains FROM wallet_lookups WHERE session_pk = ?1').bind(Uint8Array.from(spk)).all<Record<string, unknown>>()).results;

const msgCtx = (app: { id: string; scope: string }, spk: number[], issuedAtMs: number, o: { env?: string; appId?: string } = {}) => ({
  env: o.env ?? env.ENV_NAME,
  signer: env.SIGNER_ACCOUNT,
  appId: o.appId ?? app.id,
  scopeId: app.scope,
  sessionPublicKey: Uint8Array.from(spk),
  issuedAtMs,
});
const sign = (spk: number[], msg: Uint8Array): number[] => [...sessionKeyPair(spk).sign(msg).signature];
/** The signature over `make()`'s text, or 64 zero bytes when core refuses to build it (a body the API refuses by shape first). */
const trySign = (spk: number[], make: () => Uint8Array): number[] => {
  try {
    return sign(spk, make());
  } catch {
    return Array(64).fill(0);
  }
};

// ---- the record (POST /v1/wallets/record) ----

function recordBody(app: { id: string; scope: string }, spk: number[], prk: Uint8Array, o: { near?: boolean; path?: string } = {}): Record<string, unknown> {
  const addresses = deriveWalletAddresses(prk);
  const path = o.path ?? pathFor(app.scope);
  const issuedAtMs = Date.now();
  const ctx = { env: env.ENV_NAME, signer: env.SIGNER_ACCOUNT, appId: app.id, scopeId: app.scope, path, sessionPublicKey: Uint8Array.from(spk), issuedAtMs };
  const wallets = {} as Record<WalletRecordChain, { address: string; signature: number[] }>;
  for (const c of o.near ? (['stellar', 'evm', 'near'] as const) : (['stellar', 'evm'] as const)) {
    wallets[c] = { address: addresses[c], signature: [...withChainKey(prk, c, 0, (k) => signWalletRecord(c, k, walletRecordStatement(ctx, c, addresses[c])))] };
  }
  const proofs = Object.fromEntries(Object.entries(wallets).map(([c, w]) => [c, { address: w.address, signature: Uint8Array.from(w.signature) }])) as never;
  return { sessionPublicKey: spk, issuedAtMs, path, wallets, sessionSignature: sign(spk, walletRecordSessionMessage(ctx, proofs)) };
}
const record = (s: Pick<Setup, 'app'>, spk: number[], prk: Uint8Array, o: { near?: boolean; path?: string; env?: Partial<typeof env> } = {}) =>
  call('/v1/wallets/record', { headers: vaultHeaders(s.app), body: recordBody(s.app, spk, prk, o), env: o.env });

/** env.DB, recording every statement prepared through it; `fail` makes the statements it matches throw `error` when run. */
function countingDb(fail?: { match: string; error: string }): { db: D1Database; sql: string[] } {
  const sql: string[] = [];
  const real = env.DB;
  const db = new Proxy(real, {
    get(t, k) {
      if (k === 'prepare')
        return (q: string) => {
          sql.push(q);
          if (fail && q.includes(fail.match)) {
            const boom = async () => {
              throw new Error(fail.error);
            };
            const fake = { failing: true, first: boom, all: boom, run: boom, raw: boom };
            return { ...fake, bind: () => fake };
          }
          return t.prepare(q);
        };
      if (k === 'batch')
        return async (stmts: D1PreparedStatement[]) => {
          if (fail && stmts.some((x) => (x as unknown as { failing?: boolean }).failing)) throw new Error(fail.error);
          return t.batch(stmts);
        };
      const v = Reflect.get(t, k) as unknown;
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
    },
  });
  return { db: db as D1Database, sql };
}

describe('the switch is off by default: nothing changes', () => {
  it('with the switch off a wallet record reads the switch at most once per 10 s per API instance (no statement more than before)', async () => {
    const s = await setup({ off: true });
    const { db, sql } = countingDb();
    for (let i = 0; i < 3; i++) expect((await record(s, spentSession(s.near, s.scope), randomPrk(), { env: { DB: db } })).status).toBe(200);
    expect(sql.filter((q) => q.includes('env_settings'))).toHaveLength(1);
    expect(sql.filter((q) => /wallet_fingerprints|wallet_lookups|fingerprint_/u.test(q))).toEqual([]);
  });

  it('GET /v1/app still loads without migration 0040 (not applied, or a D1 restored to before it): early addresses off; any other failure still refuses', async () => {
    const s = await setup();
    await env.DB.prepare('UPDATE apps SET early_addresses = 1 WHERE id = ?1').bind(s.app.id).run();
    const missing = countingDb({ match: 'early_addresses', error: 'D1_ERROR: no such column: a.early_addresses: SQLITE_ERROR' });
    const res = await call('/v1/app', { method: 'GET', headers: hanaHeaders(s.app, VAULT), env: { DB: missing.db } });
    expect(res.status).toBe(200);
    expect((await json(res)).earlyAddresses).toBeUndefined();
    const table = countingDb({ match: 'early_addresses', error: 'D1_ERROR: no such table: env_settings: SQLITE_ERROR' });
    expect((await call('/v1/app', { method: 'GET', headers: hanaHeaders(s.app, VAULT), env: { DB: table.db } })).status).toBe(200);
    const down = countingDb({ match: 'early_addresses', error: 'D1_ERROR: Network connection lost.' });
    expect((await call('/v1/app', { method: 'GET', headers: hanaHeaders(s.app, VAULT), env: { DB: down.db } })).status).toBe(503);
  });


  it('the record answers exactly as before and writes no fingerprint row, with the switch absent or off', async () => {
    const s = await setup({ off: true });
    const spk = spentSession(s.near, s.scope);
    const res = await record(s, spk, randomPrk());
    expect(res.status).toBe(200);
    expect(Object.keys(await json(res))).toEqual(['recorded']);
    await setSwitch('instant_signin', false);
    const near = await record(s, spk, randomPrk(), { near: true });
    expect(await json(near)).toEqual({ recorded: true, near: true });
    expect(await rows(s.userId)).toEqual([]);
    // Not even the capability probe: the switch is read first.
    expect(s.near.viewCalls.map((v) => v.method)).not.toContain('get_session_opened');
  });

  it('on a v4 contract (no fingerprint methods) the record is unchanged, nothing is written, and nothing is sent on chain', async () => {
    const s = await setup({ v4: true });
    const spk = spentSession(s.near, s.scope);
    const res = await record(s, spk, randomPrk(), { near: true });
    expect(await json(res)).toEqual({ recorded: true, near: true });
    expect(await rows(s.userId)).toEqual([]);
    expect(s.near.sent).toEqual([]);
    expect(s.near.viewCalls.filter((v) => v.method === 'get_session_opened')).toHaveLength(1);
    // The "no" is kept: a second record doesn't probe again.
    await record(s, spk, randomPrk());
    expect(s.near.viewCalls.filter((v) => v.method === 'get_session_opened')).toHaveLength(1);
  });

  it('without the salt key, or for a key index other than 0, the record is unchanged', async () => {
    const s = await setup();
    const spk = spentSession(s.near, s.scope);
    const res = await record(s, spk, randomPrk(), { env: { FINGERPRINT_SALT_KEY: undefined } });
    expect(Object.keys(await json(res))).toEqual(['recorded']);
    expect(await rows(s.userId)).toEqual([]);
    const path1 = `${s.scope}#google#${G_SUB}#1`;
    const spk1 = spentSession(s.near, s.scope);
    s.near.sessions.set(JSON.stringify(spk1), { ...s.near.sessions.get(JSON.stringify(spk1))!, path: path1 });
    const one = await record(s, spk1, randomPrk(), { path: path1 });
    expect(one.status).toBe(200);
    expect(Object.keys(await json(one))).toEqual(['recorded']);
  });

  it('GET /v1/app leaves `earlyAddresses` out unless the app’s and the env’s switches are both on, and only on the vault’s read', async () => {
    const s = await setup({ off: true });
    const field = async (origin: string) => {
      const res = await call('/v1/app', { method: 'GET', headers: origin === VAULT ? hanaHeaders(s.app, VAULT) : appHeaders(s.app) });
      expect(res.status).toBe(200);
      return (await json(res)).earlyAddresses;
    };
    expect(await field(VAULT)).toBeUndefined();
    await env.DB.prepare('UPDATE apps SET early_addresses = 1 WHERE id = ?1').bind(s.app.id).run();
    expect(await field(VAULT)).toBeUndefined(); // the env's switch still off
    await setSwitch('instant_signin', true);
    expect(await field(VAULT)).toBe(true);
    expect(await field('https://wallet.example.com')).toBeUndefined(); // a partner page's read never has it
    await env.DB.prepare('UPDATE apps SET early_addresses = 0 WHERE id = ?1').bind(s.app.id).run();
    expect(await field(VAULT)).toBeUndefined();
  });

  it('GET /v1/app has `instantSignin: true` on the vault’s read whenever the env’s switch is on, for every app (D988 point 1); never for a partner page; one statement', async () => {
    const s = await setup({ off: true });
    const read = async (origin: string, db?: D1Database) => {
      const res = await call('/v1/app', { method: 'GET', headers: origin === VAULT ? hanaHeaders(s.app, VAULT) : appHeaders(s.app), env: db ? { DB: db } : undefined });
      expect(res.status).toBe(200);
      const b = await json(res);
      return { instantSignin: b.instantSignin, earlyAddresses: b.earlyAddresses };
    };
    expect(await read(VAULT)).toEqual({ instantSignin: undefined, earlyAddresses: undefined });
    await setSwitch('instant_signin', true);
    // The app hasn't opted in: the window checks and shows early addresses; the page gets none.
    expect(await read(VAULT)).toEqual({ instantSignin: true, earlyAddresses: undefined });
    await env.DB.prepare('UPDATE apps SET early_addresses = 1 WHERE id = ?1').bind(s.app.id).run();
    expect(await read(VAULT)).toEqual({ instantSignin: true, earlyAddresses: true });
    expect(await read('https://wallet.example.com')).toEqual({ instantSignin: undefined, earlyAddresses: undefined });
    await setSwitch('instant_signin', false);
    expect(await read(VAULT)).toEqual({ instantSignin: undefined, earlyAddresses: undefined });
    // Both from the settings statement: no statement more than before.
    await setSwitch('instant_signin', true);
    const { db, sql } = countingDb();
    expect(await read(VAULT, db)).toEqual({ instantSignin: true, earlyAddresses: true });
    expect(sql.filter((q) => q.includes('env_settings'))).toHaveLength(1);
    expect(sql.filter((q) => q.includes('env_settings'))[0]).toContain('early_addresses');
    // Without migration 0040: both left out, the app still loads.
    const missing = countingDb({ match: 'early_addresses', error: 'D1_ERROR: no such column: a.early_addresses: SQLITE_ERROR' });
    expect(await read(VAULT, missing.db)).toEqual({ instantSignin: undefined, earlyAddresses: undefined });
  });

  it('GET /v1/app has `earlyClose: false` on the vault’s read only when staff turned the early close off (D990); absent is on; never for a partner page; the same statement', async () => {
    const s = await setup({ off: true });
    const read = async (origin: string, db?: D1Database) => {
      const res = await call('/v1/app', { method: 'GET', headers: origin === VAULT ? hanaHeaders(s.app, VAULT) : appHeaders(s.app), env: db ? { DB: db } : undefined });
      expect(res.status).toBe(200);
      const b = await json(res);
      return 'earlyClose' in b ? b.earlyClose : 'absent';
    };
    try {
      // No row: on, the field left out (an older API never sends it either).
      expect(await read(VAULT)).toBe('absent');
      await setSwitch('early_close', false);
      expect(await read(VAULT)).toBe(false);
      expect(await read('https://wallet.example.com')).toBe('absent');
      // Whatever instant sign-in's own switch says.
      await setSwitch('instant_signin', true);
      expect(await read(VAULT)).toBe(false);
      await setSwitch('early_close', true);
      expect(await read(VAULT)).toBe('absent');
      await setSwitch('early_close', false);
      const { db, sql } = countingDb();
      expect(await read(VAULT, db)).toBe(false);
      expect(sql.filter((q) => q.includes('env_settings'))).toHaveLength(1);
      expect(sql.filter((q) => q.includes('env_settings'))[0]).toContain("'early_close'");
      // A read that fails on the 0040 columns: the read before 0040, the field left out (on).
      const missing = countingDb({ match: 'early_addresses', error: 'D1_ERROR: no such column: a.early_addresses: SQLITE_ERROR' });
      expect(await read(VAULT, missing.db)).toBe('absent');
    } finally {
      await env.DB.prepare("DELETE FROM env_settings WHERE name = 'early_close'").run();
    }
  });

  it('earlyCloseOff: false only for a row of 0', () => {
    expect(earlyCloseOff(null)).toBeUndefined();
    expect(earlyCloseOff({})).toBeUndefined();
    expect(earlyCloseOff({ early_close: null })).toBeUndefined();
    expect(earlyCloseOff({ early_close: 1 })).toBeUndefined();
    expect(earlyCloseOff({ early_close: 0 })).toBe(false);
  });

  it('GET /v1/app has `lateMatch: false` on the vault’s read only when staff turned sign-in step 4 off (D995); absent is on; never for a partner page; the same statement; apart from the early close', async () => {
    const s = await setup({ off: true });
    const read = async (origin: string, db?: D1Database) => {
      const res = await call('/v1/app', { method: 'GET', headers: origin === VAULT ? hanaHeaders(s.app, VAULT) : appHeaders(s.app), env: db ? { DB: db } : undefined });
      expect(res.status).toBe(200);
      const b = await json(res);
      return { lateMatch: 'lateMatch' in b ? b.lateMatch : 'absent', earlyClose: 'earlyClose' in b ? b.earlyClose : 'absent' };
    };
    try {
      // No row: on, the field left out (an older API never sends it either).
      expect(await read(VAULT)).toEqual({ lateMatch: 'absent', earlyClose: 'absent' });
      await setSwitch('late_match', false);
      expect(await read(VAULT)).toEqual({ lateMatch: false, earlyClose: 'absent' });
      expect(await read('https://wallet.example.com')).toEqual({ lateMatch: 'absent', earlyClose: 'absent' });
      // Whatever instant sign-in's own switch and the early close's say.
      await setSwitch('instant_signin', true);
      await setSwitch('early_close', false);
      expect(await read(VAULT)).toEqual({ lateMatch: false, earlyClose: false });
      await setSwitch('late_match', true);
      expect(await read(VAULT)).toEqual({ lateMatch: 'absent', earlyClose: false });
      await setSwitch('late_match', false);
      await setSwitch('early_close', true);
      const { db, sql } = countingDb();
      expect(await read(VAULT, db)).toEqual({ lateMatch: false, earlyClose: 'absent' });
      expect(sql.filter((q) => q.includes('env_settings'))).toHaveLength(1);
      expect(sql.filter((q) => q.includes('env_settings'))[0]).toContain("'late_match'");
      // A read that fails on the 0040 columns: the read before 0040, the field left out (on).
      const missing = countingDb({ match: 'early_addresses', error: 'D1_ERROR: no such column: a.early_addresses: SQLITE_ERROR' });
      expect(await read(VAULT, missing.db)).toEqual({ lateMatch: 'absent', earlyClose: 'absent' });
    } finally {
      await env.DB.prepare("DELETE FROM env_settings WHERE name IN ('late_match', 'early_close')").run();
    }
  });

  it('lateMatchOff: false only for a row of 0', () => {
    expect(lateMatchOff(null)).toBeUndefined();
    expect(lateMatchOff({})).toBeUndefined();
    expect(lateMatchOff({ late_match: null })).toBeUndefined();
    expect(lateMatchOff({ late_match: 1 })).toBeUndefined();
    expect(lateMatchOff({ late_match: 0 })).toBe(false);
    // The early close's row says nothing about it.
    expect(lateMatchOff({ early_close: 0 } as { late_match?: number | null })).toBeUndefined();
  });

  it('the switches read off when their rows are absent, and on only at 1', async () => {
    expect(await readInstantSignin(env)).toEqual({ on: false, memberPinRule: false });
    await setSwitch('member_pin_rule', true);
    expect(await readInstantSignin(env)).toEqual({ on: false, memberPinRule: true });
    await setSwitch('instant_signin', true);
    expect(await readInstantSignin(env)).toEqual({ on: true, memberPinRule: true });
  });
});

describe('the record writes `pending` rows with their salts (switch on, v5)', () => {
  it('Stellar and EVM always, NEAR when its row landed; the salts are HMAC(FINGERPRINT_SALT_KEY, the path and chain); the answer lists them', async () => {
    const s = await setup();
    const spk = spentSession(s.near, s.scope);
    const prk = randomPrk();
    const a = addressesOf(prk);
    const res = await record(s, spk, prk, { near: true });
    expect(res.status).toBe(200);
    const b = await json(res);
    const key = (await fingerprintSaltKey(env))!;
    const salt = async (c: FingerprintChain) => hexOf(await fingerprintSalt(key, { signer: env.SIGNER_ACCOUNT, path: pathFor(s.scope), generation: 1, derivationVersion: 1, chain: c }));
    expect(b).toEqual({
      recorded: true,
      near: true,
      fingerprints: [
        { chain: 'stellar', address: a.stellar, state: 'pending', salt: await salt('stellar') },
        { chain: 'evm', address: a.evm, state: 'pending', salt: await salt('evm') },
        { chain: 'near', address: a.near, state: 'pending', salt: await salt('near') },
      ],
    });
    const stored = await rows(s.userId);
    expect(stored.map((r) => [r.chain, r.address, r.state, hexOf(new Uint8Array(r.salt)), r.writer_session_pk])).toEqual([
      ['stellar', a.stellar, 'pending', await salt('stellar'), null],
      ['evm', a.evm, 'pending', await salt('evm'), null],
      ['near', a.near, 'pending', await salt('near'), null],
    ]);
  });

  it('the salt input is the documented layout, and the same path and chain always give the same salt', async () => {
    const input = fingerprintSaltInput({ signer: 'signer.test.near', path: 's#google#1#0', generation: 1, derivationVersion: 1, chain: 'evm' });
    const te = new TextEncoder();
    const borsh = (t: string) => [...new Uint8Array(new Uint32Array([te.encode(t).length]).buffer), ...te.encode(t)];
    expect([...input]).toEqual([...te.encode('hana-id/wallet-fingerprint-salt/v1'), 0, ...borsh('signer.test.near'), ...borsh('s#google#1#0'), 1, 0, 0, 0, 1, 0, 0, 0, ...borsh('evm')]);
    const key = (await fingerprintSaltKey(env))!;
    const one = { signer: 'x', path: 's#google#1#0', generation: 1, derivationVersion: 1, chain: 'evm' as const };
    expect(hexOf(await fingerprintSalt(key, one))).toBe(hexOf(await fingerprintSalt(key, one)));
    expect(hexOf(await fingerprintSalt(key, one))).not.toBe(hexOf(await fingerprintSalt(key, { ...one, chain: 'stellar' })));
    expect(hexOf(await fingerprintSalt(key, one))).not.toBe(hexOf(await fingerprintSalt(key, { ...one, path: 's#google#2#0' })));
  });

  it('a malformed salt key writes nothing (and is never printed)', async () => {
    const s = await setup();
    const logs = vi.spyOn(console, 'warn');
    const res = await record(s, spentSession(s.near, s.scope), randomPrk(), { env: { FINGERPRINT_SALT_KEY: 'not-base64-of-32-bytes' } });
    expect(Object.keys(await json(res))).toEqual(['recorded']);
    expect(await rows(s.userId)).toEqual([]);
    expect(logs.mock.calls.flat().join('\n')).not.toContain('not-base64-of-32-bytes');
  });

  it('a `pending` row takes the address of the latest record (same salt); a row past `pending` never changes and is listed without a salt', async () => {
    const s = await setup();
    const spk = spentSession(s.near, s.scope);
    const first = addressesOf();
    await putRow(s.userId, 'stellar', first.stellar, 'pending', { writer: Array(32).fill(4) });
    await putRow(s.userId, 'evm', first.evm, 'on_chain');
    const before = await rows(s.userId);
    const prk = randomPrk();
    const second = addressesOf(prk);
    const b = await json(await record(s, spk, prk));
    const after = await rows(s.userId);
    expect(after[0]).toMatchObject({ chain: 'stellar', address: second.stellar, state: 'pending', writer_session_pk: null });
    expect(new Uint8Array(after[0]!.salt)).toEqual(new Uint8Array(before[0]!.salt));
    expect(after[1]).toMatchObject({ chain: 'evm', address: first.evm, state: 'on_chain' });
    expect(b.fingerprints).toEqual([
      { chain: 'stellar', address: second.stellar, state: 'pending', salt: hexOf(new Uint8Array(before[0]!.salt)) },
      { chain: 'evm', address: first.evm, state: 'on_chain' },
    ]);
  });

  it('no NEAR row when the NEAR record didn’t land (`near: false`)', async () => {
    const s = await setup();
    const prk = randomPrk();
    // Another user of the scope already holds this NEAR account: `near_account_taken`.
    const spkOther = spentSession(s.near, s.scope, { sub: '999' });
    expect((await record(s, spkOther, prk, { near: true, path: pathFor(s.scope, '999') })).status).toBe(200);
    const b = await json(await record(s, spentSession(s.near, s.scope), prk, { near: true }));
    expect(b).toMatchObject({ recorded: true, near: false });
    expect((b.fingerprints as { chain: string }[]).map((f) => f.chain)).toEqual(['stellar', 'evm']);
  });
});

// ---- the lookup ----

interface LookupOpts {
  sub?: string;
  issuedAtMs?: number;
  /** Sign the lookup text for another env or app. */
  signEnv?: string;
  signApp?: string;
  claims?: Record<string, unknown>;
  mutate?: (b: Record<string, unknown>) => void;
}
async function lookupBody(s: Pick<Setup, 'app' | 'aud'>, o: LookupOpts = {}): Promise<Record<string, unknown>> {
  const sb = await sessionBody(s.app.scope, s.aud, {}, { ...(o.sub ? { sub: o.sub } : {}), ...(o.claims ?? {}) });
  const spk = sb.sessionPublicKey as number[];
  const issuedAtMs = o.issuedAtMs ?? Date.now();
  const signature = sign(spk, walletLookupMessage(msgCtx(s.app, spk, issuedAtMs, { env: o.signEnv, appId: o.signApp }), sb.jwt as string));
  const b: Record<string, unknown> = { jwt: sb.jwt, sessionPublicKey: spk, expiresAtMs: sb.expiresAtMs, salt: sb.salt, keyIndex: 0, maxUses: sb.maxUses, issuedAtMs, signature };
  o.mutate?.(b);
  return b;
}
const lookup = (s: Pick<Setup, 'app'>, body: Record<string, unknown>, headers = vaultHeaders(s.app)) => call('/v1/wallets/lookup', { headers, body });

describe('POST /v1/wallets/lookup', () => {
  it('a Google token for an app without Google is refused, and tells nothing about the wallet', async () => {
    const s = await setup();
    await putRow(s.userId, 'stellar', addressesOf().stellar, 'confirmed');
    expect((await json(await lookup(s, await lookupBody(s)))).known).toBe(true);
    await env.DB.prepare("UPDATE apps SET login_methods = 'email' WHERE id = ?1").bind(s.app.id).run();
    forgetCachedApps();
    const res = await lookup(s, await lookupBody(s));
    expect(res.status).toBe(403);
    const b = await json(res);
    expect(b.code).toBe('login_method_disabled');
    expect(b).not.toHaveProperty('entries');
  });

  it('answers the wallet’s `on_chain` and `confirmed` rows with their salts, records the lookup, and never answers `pending`, withdrawn or disputed rows', async () => {
    const s = await setup();
    // D988 point 1: with the env's switch on, an app that hasn't opted in (its own setting 0) is answered too.
    expect(await env.DB.prepare('SELECT early_addresses FROM apps WHERE id = ?1').bind(s.app.id).first()).toEqual({ early_addresses: 0 });
    const a = addressesOf();
    const salt = crypto.getRandomValues(new Uint8Array(32));
    await putRow(s.userId, 'stellar', a.stellar, 'confirmed', { salt });
    await putRow(s.userId, 'evm', a.evm, 'on_chain');
    await putRow(s.userId, 'near', a.near, 'pending');
    const body = await lookupBody(s);
    const res = await lookup(s, body);
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe(VAULT);
    const { timings: _t, ...b } = await json(res);
    expect(b).toEqual({
      known: true,
      path: pathFor(s.scope),
      generation: 1,
      entries: [
        { chain: 'stellar', address: a.stellar, salt: hexOf(salt), state: 'confirmed' },
        { chain: 'evm', address: a.evm, salt: expect.stringMatching(/^[0-9a-f]{64}$/u), state: 'on_chain' },
      ],
      memberPinRule: false,
    });
    expect(await lookupsOf(body.sessionPublicKey as number[])).toEqual([{ app_id: s.app.id, user_id: s.userId, chains: 'stellar,evm' }]);

    const s2 = await setup();
    await putRow(s2.userId, 'stellar', a.stellar, 'withdrawn');
    await putRow(s2.userId, 'evm', a.evm, 'disputed');
    await putRow(s2.userId, 'near', a.near, 'refused');
    const body2 = await lookupBody(s2);
    expect(await json(await lookup(s2, body2))).toEqual({ known: false });
    // A "no" for a known wallet is still a lookup of it (with no chains).
    expect(await lookupsOf(body2.sessionPublicKey as number[])).toEqual([{ app_id: s2.app.id, user_id: s2.userId, chains: '' }]);
  });

  it('a pk_test_ app’s wallet answer carries the request’s own timings (durations only); a "no" and a pk_live_ app’s answer carry none', async () => {
    const s = await setup();
    const a = addressesOf();
    await putRow(s.userId, 'stellar', a.stellar, 'confirmed');
    const { timings, ...answer } = await json(await lookup(s, await lookupBody(s)));
    expect(answer).toMatchObject({ known: true, path: pathFor(s.scope) });
    // The shape the vault takes (core `isServerTimings`): exactly a total and the phases.
    expect(Object.keys(timings as object).sort()).toEqual(['phases', 'totalMs']);
    const t = timings as { totalMs: number; phases: Record<string, number> };
    // The phases the vault groups (LOOKUP_SERVER_GROUPS): the gate, the per-IP limit, the token's check, the budgets,
    // `get_identity`, D1's wallet rows and the insert. Numbers only: nothing of the token, the path or a row.
    expect(Object.keys(t.phases)).toEqual(expect.arrayContaining(['app', 'ipLimit', 'tokenCheck', 'budgets', 'standing', 'rowsRead', 'record']));
    for (const ms of [t.totalMs, ...Object.values(t.phases)]) expect(Number.isFinite(ms) && ms >= 0).toBe(true);
    expect(JSON.stringify(timings)).not.toContain(a.stellar);

    // Every "no" stays exactly `{known: false}`: no phases that would tell which step said no.
    const none = await setup();
    expect(await json(await lookup(none, await lookupBody(none)))).toEqual({ known: false });

    // A pk_live_ app never gets them.
    const live = await setup({ key: newKey('pk_live_') });
    await putRow(live.userId, 'stellar', a.stellar, 'confirmed');
    const liveAnswer = await json(await lookup(live, await lookupBody(live)));
    expect(liveAnswer).toMatchObject({ known: true });
    expect(liveAnswer).not.toHaveProperty('timings');
  });

  it('serves the member pin rule as the env sets it', async () => {
    const s = await setup();
    await putRow(s.userId, 'evm', addressesOf().evm, 'confirmed');
    await setSwitch('member_pin_rule', true);
    expect((await json(await lookup(s, await lookupBody(s)))).memberPinRule).toBe(true);
  });

  it('with the switch off: `{known: false}` at once, no token or chain read, nothing recorded', async () => {
    const s = await setup({ off: true });
    await putRow(s.userId, 'evm', addressesOf().evm, 'confirmed');
    const body = await lookupBody(s);
    const reads = s.near.viewCalls.length;
    expect(await json(await lookup(s, body))).toEqual({ known: false });
    expect(s.near.viewCalls.length).toBe(reads);
    expect(await lookupsOf(body.sessionPublicKey as number[])).toEqual([]);
  });

  it('refuses a malformed, stale, mis-signed or unbound request before any budget or record (each its own answer)', async () => {
    const s = await setup();
    await putRow(s.userId, 'evm', addressesOf().evm, 'confirmed');
    const cases: [string, LookupOpts, number, string][] = [
      ['an extra field', { mutate: (b) => (b.path = 'x') }, 400, 'bad_request'],
      ['key index 1', { mutate: (b) => (b.keyIndex = 1) }, 400, 'bad_request'],
      ['a short session key', { mutate: (b) => (b.sessionPublicKey = (b.sessionPublicKey as number[]).slice(1)) }, 400, 'bad_request'],
      ['a 15-byte salt', { mutate: (b) => (b.salt = (b.salt as number[]).slice(1)) }, 400, 'bad_request'],
      ['maxUses 0', { mutate: (b) => (b.maxUses = 0) }, 400, 'bad_request'],
      ['issued 6 minutes ago', { issuedAtMs: Date.now() - 6 * 60_000 }, 400, 'stale_lookup'],
      ['issued 6 minutes ahead', { issuedAtMs: Date.now() + 6 * 60_000 }, 400, 'stale_lookup'],
      ['an expired token', { claims: { exp: Math.floor(Date.now() / 1000) - 3600 } }, 400, 'token_expired'],
      ['a token for other session parameters', { mutate: (b) => (b.maxUses = 9) }, 400, 'nonce_mismatch'],
      ['the lookup signed for another env', { signEnv: 'other-env' }, 401, 'invalid_signature'],
      ['the lookup signed for another app', { signApp: 'app_other' }, 401, 'invalid_signature'],
      ['a zeroed signature', { mutate: (b) => (b.signature = Array(64).fill(0)) }, 401, 'invalid_signature'],
    ];
    for (const [what, o, status, code] of cases) {
      const body = await lookupBody(s, o);
      const res = await lookup(s, body);
      const b = await json(res);
      expect({ what, status: res.status, code: b.code }).toEqual({ what, status, code });
      expect(b.known, what).toBeUndefined();
      expect(await lookupsOf(body.sessionPublicKey as number[]), what).toEqual([]);
    }
  });

  it('refuses a request without the vault’s origin or with an unknown app key (the vault gate)', async () => {
    const s = await setup();
    const body = await lookupBody(s);
    expect((await lookup(s, body, vaultHeaders(s.app, 'https://wallet.example.com', 'https://wallet.example.com'))).status).toBe(403);
    expect((await lookup(s, body, { ...vaultHeaders(s.app), 'x-hana-key': 'pk_test_unknownunknownunknownunknownun' })).status).toBe(401);
    expect(await lookupsOf(body.sessionPublicKey as number[])).toEqual([]);
  });

  it('every “no” after the signature is the same `{known: false}`: another scope’s client, a paused chain, an unread or pending path', async () => {
    const s = await setup();
    await putRow(s.userId, 'evm', addressesOf().evm, 'confirmed');
    // A client registered to another scope.
    const otherAud = `${uid()}.apps.googleusercontent.com`;
    s.near.clients[otherAud] = `s${uid()}`;
    expect(await json(await lookup(s, await lookupBody({ ...s, aud: otherAud })))).toEqual({ known: false });
    // Paused.
    s.near.paused = true;
    const { clearViewCaches } = await import('../src/views.ts');
    clearViewCaches();
    expect(await json(await lookup(s, await lookupBody(s)))).toEqual({ known: false });
    s.near.paused = false;
    clearViewCaches();
    // Links open but the identity view unreadable: the path isn't the chain's, so no answer.
    delete s.near.views.get_identity;
    const config = s.near.views.get_config!;
    s.near.views.get_config = (a) => ({ ...(config(a) as object), unrecorded_wallets: false });
    clearViewCaches();
    expect(await json(await lookup(s, await lookupBody(s)))).toEqual({ known: false });
    // A pending member.
    const { clearLinkViewCaches } = await import('../src/link-views.ts');
    s.near.views.get_identity = () => ({ key: 'ab'.repeat(32), status: 'pending', opened: false, root: { provider: 'google', sub: '42' }, account_epoch: 0, effective_at_ms: null });
    clearLinkViewCaches();
    expect(await json(await lookup(s, await lookupBody(s)))).toEqual({ known: false });
  });

  it('a linked member gets its account root’s wallet (the chain’s path, never its own)', async () => {
    const s = await setup();
    const rootUser = await walletOf(s.scope, '42');
    const a = addressesOf();
    await putRow(rootUser, 'stellar', a.stellar, 'confirmed');
    const config = s.near.views.get_config!;
    s.near.views.get_config = (x) => ({ ...(config(x) as object), unrecorded_wallets: false });
    s.near.views.get_identity = () => ({ key: 'ab'.repeat(32), status: 'member', opened: true, root: { provider: 'google', sub: '42' }, account_epoch: 0, effective_at_ms: 1 });
    const b = await json(await lookup(s, await lookupBody(s)));
    expect(b).toMatchObject({ known: true, path: `${s.scope}#google#42#0`, entries: [{ chain: 'stellar', address: a.stellar, state: 'confirmed' }] });
  });

  it(`item 5: a member’s lookups count against its account root’s budget too: an account’s members share ${LOOKUP_IDENTITY_PER_HOUR} an hour`, async () => {
    const s = await setup();
    const rootUser = await walletOf(s.scope, '42');
    await putRow(rootUser, 'stellar', addressesOf().stellar, 'confirmed');
    const config = s.near.views.get_config!;
    s.near.views.get_config = (x) => ({ ...(config(x) as object), unrecorded_wallets: false });
    s.near.views.get_identity = () => ({ key: 'ab'.repeat(32), status: 'member', opened: true, root: { provider: 'google', sub: '42' }, account_epoch: 0, effective_at_ms: 1 });
    // The root's budget used up by its own lookups (or other members'): a member's lookup is refused, with its own budget untouched.
    const rootIk = hexOf(await identityKey(s.scope, 'google', '42'));
    for (let i = 0; i < LOOKUP_IDENTITY_PER_HOUR; i++) await limiter(env, `lookup-id:${rootIk}`).hit([{ name: 'lookup:hour', windowMs: HOUR, max: LOOKUP_IDENTITY_PER_HOUR }]);
    expect(await json(await lookup(s, await lookupBody(s, { sub: 'member-1' })))).toEqual({ known: false });
    expect(await json(await lookup(s, await lookupBody(s, { sub: 'member-2' })))).toEqual({ known: false });
    // Another account's member, its root's budget free: answered.
    s.near.views.get_identity = () => ({ key: 'cd'.repeat(32), status: 'member', opened: true, root: { provider: 'google', sub: '43' }, account_epoch: 0, effective_at_ms: 1 });
    const other = await walletOf(s.scope, '43');
    await putRow(other, 'evm', addressesOf().evm, 'confirmed');
    expect((await json(await lookup(s, await lookupBody(s, { sub: 'member-3' })))).known).toBe(true);
  });

  it(`at most ${LOOKUP_PER_SESSION_KEY} lookups per session key; past it \`{known: false}\`, logged, no alert (one person’s retries: M3)`, async () => {
    const s = await setup();
    await putRow(s.userId, 'evm', addressesOf().evm, 'confirmed');
    const body = await lookupBody(s);
    for (let i = 0; i < LOOKUP_PER_SESSION_KEY; i++) expect((await json(await lookup(s, body))).known).toBe(true);
    expect(await json(await lookup(s, body))).toEqual({ known: false });
    expect(await json(await lookup(s, body))).toEqual({ known: false });
    expect(await lookupsOf(body.sessionPublicKey as number[])).toHaveLength(LOOKUP_PER_SESSION_KEY);
    expect(await events('lookup_budget_exhausted', s.scope)).toEqual([]);
  });

  it(`the per-identity budget (${LOOKUP_IDENTITY_PER_HOUR} an hour) and the app’s (${LOOKUP_APP_FACTOR}× its sign-ins a minute): past either \`{known: false}\`, never a 429, and an alert naming the budget`, async () => {
    // Fixed windows on RateLimiter objects (an hour's, then a minute's filled by 120 hits one after another): the
    // whole test a second into a minute of this isolate's clock, which the objects share (the file's beforeEach). The
    // describe's `minuteHeadroom` (8 s on the real clock) was not enough on a loaded machine: the test took 8.3 s once
    // (2026-12-09), the app's window turned over before the lookup and it answered `known: true`. The env-wide alerts
    // counted below are this test's own (the file's beforeEach deletes the earlier tests'): an earlier test's alert
    // from the hour before was once a second row (2026-12-09, a run across 23:00).
    const s = await setup();
    await putRow(s.userId, 'evm', addressesOf().evm, 'confirmed');
    const ik = hexOf(await identityKey(s.scope, 'google', G_SUB));
    for (let i = 0; i < LOOKUP_IDENTITY_PER_HOUR; i++) await limiter(env, `lookup-id:${ik}`).hit([{ name: 'lookup:hour', windowMs: HOUR, max: LOOKUP_IDENTITY_PER_HOUR }]);
    const res = await lookup(s, await lookupBody(s));
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ known: false });
    // The identity budget's alert is the env's: no scope, app or organisation on it, once an hour (M3).
    expect(await events('lookup_budget_exhausted', s.scope)).toEqual([]);
    const envAlerts = (await env.DB.prepare("SELECT org_id, app_id, scope_id, detail_json FROM security_events WHERE kind = 'lookup_budget_exhausted' AND scope_id IS NULL").all<Record<string, unknown>>()).results;
    expect(envAlerts.map((e) => [JSON.parse(e.detail_json as string).budget, e.org_id, e.app_id])).toEqual([['identity', null, null]]);
    clearLookupAlerts();
    const ik2 = hexOf(await identityKey(s.scope, 'google', 'another-account'));
    for (let i = 0; i < LOOKUP_IDENTITY_PER_HOUR; i++) await limiter(env, `lookup-id:${ik2}`).hit([{ name: 'lookup:hour', windowMs: HOUR, max: LOOKUP_IDENTITY_PER_HOUR }]);
    expect(await json(await lookup(s, await lookupBody(s, { sub: 'another-account' })))).toEqual({ known: false });
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM security_events WHERE kind = 'lookup_budget_exhausted' AND scope_id IS NULL").first<{ n: number }>())!.n).toBe(1);

    const t = await setup();
    await putRow(t.userId, 'evm', addressesOf().evm, 'confirmed');
    const max = LOOKUP_APP_FACTOR * 60; // the free plan's 60 a minute
    for (let i = 0; i < max; i++) await limiter(env, `app:${t.app.id}`).hit([{ name: 'lookup:minute', windowMs: 60_000, max }]);
    expect(await json(await lookup(t, await lookupBody(t)))).toEqual({ known: false });
    expect((await events('lookup_budget_exhausted', t.scope)).map((e) => JSON.parse(e.detail_json as string).budget)).toEqual(['app']);
    // The budgets are the lookup's own: the app's vault quota window is untouched.
    const quota = await limiter(env, `app:${t.app.id}`).hit([{ name: 'vault:minute', windowMs: 60_000, max: 1 }]);
    expect(quota.ok).toBe(true);
  });
});

// ---- the lookup's budgets (D982, 2026-12-09: `budgets` was 1244 ms of a 1867 ms lookup; PR 272's security review) ----

describe('POST /v1/wallets/lookup: 5b and the budgets, partly side by side, each budget refusing and charged exactly as before', () => {
  const IDENTITY = { name: 'lookup:hour', windowMs: HOUR, max: LOOKUP_IDENTITY_PER_HOUR };
  const identityOf = async (s: Pick<Setup, 'scope'>, sub = G_SUB) => `lookup-id:${hexOf(await identityKey(s.scope, 'google', sub))}`;
  /** What a limiter object holds in `name`'s windows (every window still stored, so a count is never missed). */
  const counted = (subject: string, name: string): Promise<number> =>
    runInDurableObject(limiter(env, subject), (_i, state) => {
      let n = 0;
      for (const [, v] of state.storage.kv.list<number>({ prefix: `${name}@` })) n += v;
      return n;
    });
  const identityCount = async (s: Pick<Setup, 'scope'>, sub = G_SUB) => counted(await identityOf(s, sub), 'lookup:hour');
  const appCount = (s: Pick<Setup, 'app'>) => counted(`app:${s.app.id}`, 'lookup:minute');
  const fillIdentity = async (s: Pick<Setup, 'scope'>, n: number) => {
    const subject = await identityOf(s);
    for (let i = 0; i < n; i++) expect((await limiter(env, subject).hit([IDENTITY])).ok).toBe(true);
  };
  /** The lookup's own log lines: its "no" reason (`wallet_lookup`) and its request line's phases. */
  const logged = (spy: { mock: { calls: unknown[][] } }) => {
    const lines = spy.mock.calls
      .flatMap((c) => {
        try {
          return [JSON.parse(String(c[0])) as Record<string, unknown>];
        } catch {
          return [];
        }
      })
      .filter((l) => l.endpoint === '/v1/wallets/lookup');
    return { code: lines.find((l) => l.event === 'wallet_lookup')?.code, phases: lines.find((l) => l.event === 'request')?.phases as Record<string, number> | undefined };
  };
  /** A client of another scope: any Google sign-in site holds validly signed tokens of its own users for its own `aud`. */
  const otherScopeClient = (s: Setup) => {
    const aud = `${uid()}.apps.googleusercontent.com`;
    s.near.clients[aud] = `s${uid()}`;
    return { ...s, aud };
  };
  /** The app's own Google web client is the token's `aud` (the audience is then known good without a chain read). */
  const ownClient = async (s: Setup) => {
    await env.DB.prepare('UPDATE apps SET google_web_client_id = ?1 WHERE id = ?2').bind(s.aud, s.app.id).run();
  };
  /**
   * Runs `f` while Google's key isn't on chain (a key just rotated, not yet added): 5b's chain gate refuses every
   * token (`issuer_key_pending`) though the token is validly signed and its audience the app's own.
   */
  const keyOffChain = async <T>(s: Setup, f: () => Promise<T>): Promise<T> => {
    s.near.activeKids.delete(google.jwk.kid);
    clearViewCaches();
    try {
      return await f();
    } finally {
      s.near.activeKids.add(google.jwk.kid);
      clearViewCaches();
    }
  };
  const real = RateLimiter.prototype.hit;
  const realUnhit = RateLimiter.prototype.unhit;
  /** Every limiter hit, by window name, in the order they started; `fail` makes the hits of that window throw. */
  function watchHits(fail?: string): string[] {
    const started: string[] = [];
    vi.spyOn(RateLimiter.prototype, 'hit').mockImplementation(function (this: RateLimiter, limits, ...rest) {
      started.push(limits[0]!.name);
      if (limits[0]!.name === fail) throw new Error('limiter down');
      return real.call(this, limits, ...rest);
    });
    return started;
  }
  /** Every limiter hit started is noted in `started`; the identity window's hits wait for `gate` first (the object answers a held call when it settles). */
  function holdIdentityHits(started: string[], gate: () => Promise<unknown> | boolean): void {
    const held = async function (this: RateLimiter, limits: Limit[], caller?: number, n?: number): Promise<HitResult> {
      started.push(limits[0]!.name);
      if (limits[0]!.name === 'lookup:hour') await gate();
      return real.call(this, limits, caller, n);
    };
    vi.spyOn(RateLimiter.prototype, 'hit').mockImplementation(held as unknown as typeof real);
  }
  const until = async (ok: () => boolean, ms = 3000): Promise<boolean> => {
    for (const end = Date.now() + ms; !ok() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 5));
    return ok();
  };
  const lookupWith = (s: Pick<Setup, 'app'>, body: Record<string, unknown>, o: { exec?: ExecutionContext; db?: D1Database } = {}) =>
    call('/v1/wallets/lookup', { headers: vaultHeaders(s.app), body, exec: o.exec, env: o.db ? { DB: o.db } : undefined });

  beforeEach(async () => {
    // The app's window is a minute: no test straddles one (an hour's end is a minute's end too).
    await minuteHeadroom();
    // Every test starts with this isolate's view caches empty, so it says itself which audience is known good.
    clearViewCaches();
  });

  it('a validly signed token for another client never touches the identity’s limiter object (no hit, no give-back, nothing to wait on), cached or not, even for an app with its own web client', async () => {
    const s = await setup();
    await putRow(s.userId, 'evm', addressesOf().evm, 'confirmed');
    await ownClient(s);
    // Any identity hit would never answer: a lookup that sent one would hang here.
    const started: string[] = [];
    holdIdentityHits(started, () => new Promise(() => undefined));
    const unhit = vi.spyOn(RateLimiter.prototype, 'unhit');
    const out = vi.spyOn(console, 'log');
    const other = otherScopeClient(s);
    for (let i = 0; i < 2; i++) {
      out.mockClear();
      expect(await json(await lookup(s, await lookupBody(other)))).toEqual({ known: false });
      expect(logged(out).code).toBe('lookup_audience');
    }
    // The second time this isolate held the other client's scope: not the app's, so still one after the other.
    expect(cachedScopeForClient('google', other.aud)).toBe(s.near.clients[other.aud]);
    // A client registered nowhere.
    expect(await json(await lookup(s, await lookupBody({ ...s, aud: `${uid()}.apps.googleusercontent.com` })))).toEqual({ known: false });
    expect(started).toEqual([]);
    expect(unhit).not.toHaveBeenCalled();
    expect([await identityCount(s), await appCount(s)]).toEqual([0, 0]);
  });

  it('the app’s own web client: the identity budget is asked while 5b’s chain reads are still out, and the session-key count while the app’s budget is; the answer and every count are as before', async () => {
    const s = await setup();
    await putRow(s.userId, 'evm', addressesOf().evm, 'confirmed');
    await ownClient(s);
    const started: string[] = [];
    let identityBeforeScope = false;
    // scope_for_client is held until the identity budget's hit has started (or 3 s): one after the other, it never would.
    s.near.onView = async (method) => {
      if (method === 'scope_for_client') identityBeforeScope = await until(() => started.includes('lookup:hour'));
    };
    const { db, sql } = countingDb();
    let countBeforeApp = false;
    // The app's hit is held until the session-key count has been sent (or 3 s).
    const held = async function (this: RateLimiter, limits: Limit[], caller?: number, n?: number): Promise<HitResult> {
      started.push(limits[0]!.name);
      if (limits[0]!.name === 'lookup:minute') countBeforeApp = await until(() => sql.some((q) => q.startsWith('SELECT COUNT(*) AS n FROM wallet_lookups')));
      return real.call(this, limits, caller, n);
    };
    vi.spyOn(RateLimiter.prototype, 'hit').mockImplementation(held as unknown as typeof real);
    expect((await json(await lookupWith(s, await lookupBody(s), { db }))).known).toBe(true);
    expect({ identityBeforeScope, countBeforeApp }).toEqual({ identityBeforeScope: true, countBeforeApp: true });
    expect(started).toEqual(['lookup:hour', 'lookup:minute']);
    expect([await identityCount(s), await appCount(s)]).toEqual([1, 1]);
  });

  it('this isolate’s cached `scope_for_client` naming the app’s scope: side by side; nothing cached (and no web client): 5b first, then the hit', async () => {
    const s = await setup();
    await putRow(s.userId, 'evm', addressesOf().evm, 'confirmed');
    const started: string[] = [];
    holdIdentityHits(started, () => true);
    let identityDuringIssuerRead = false;
    // The chain gate's get_issuer read is held until the identity's hit has started (or 300 ms).
    s.near.onView = async (method) => {
      if (method === 'get_issuer') identityDuringIssuerRead = await until(() => started.includes('lookup:hour'), 300);
    };
    expect(cachedScopeForClient('google', s.aud)).toBeUndefined();
    expect((await json(await lookup(s, await lookupBody(s)))).known).toBe(true);
    expect(identityDuringIssuerRead).toBe(false);
    // Now only scope_for_client is cached (this isolate read it for this client): the issuer is read again.
    clearViewCaches();
    expect(await scopeForClient(env, 'google', s.aud)).toBe(s.scope);
    started.length = 0;
    expect((await json(await lookup(s, await lookupBody(s)))).known).toBe(true);
    expect(identityDuringIssuerRead).toBe(true);
    expect([await identityCount(s), await appCount(s)]).toEqual([2, 2]);
  });

  // ---- D1040 (decided 2026-12-11): one of Journear's shared clients, as the env's config lists them, is known good too ----

  /** A fresh app with no web client of its own, signing in through the shared client `aud`; its scope allows that unless `allow: false`. */
  async function sharedApp(o: { allow?: boolean } = {}): Promise<Setup> {
    const scope = `s${uid()}`;
    const aud = `${uid()}.apps.googleusercontent.com`;
    const near = chain({}, { shared: [aud], allowShared: o.allow === false ? [] : [scope], fingerprints: true });
    const app = await seedApp({ scope });
    await setSwitch('instant_signin', true);
    return { near, app, aud, scope, userId: await walletOf(scope, G_SUB) };
  }
  const listed = (...auds: string[]) => ({ SHARED_GOOGLE_CLIENTS: JSON.stringify(auds) });
  const lookupIn = (s: Pick<Setup, 'app'>, body: Record<string, unknown>, bindings: Partial<typeof env>, exec?: ExecutionContext) =>
    call('/v1/wallets/lookup', { headers: vaultHeaders(s.app), body, env: bindings, exec });

  it('a shared client the env’s config lists: the identity budget is asked while 5b’s chain reads are still out; the answer and every count are as before. Not listed (or no list): 5b first, then the hit', async () => {
    const s = await sharedApp();
    await putRow(s.userId, 'evm', addressesOf().evm, 'confirmed');
    const started: string[] = [];
    holdIdentityHits(started, () => true);
    let identityBeforeScope = false;
    // scope_for_client is held until the identity budget's hit has started (or 300 ms): one after the other, it never would.
    s.near.onView = async (method) => {
      if (method === 'scope_for_client') identityBeforeScope = await until(() => started.includes('lookup:hour'), 300);
    };
    // No list, then a list naming another client: one after the other, as before.
    expect((await json(await lookup(s, await lookupBody(s)))).known).toBe(true);
    expect(identityBeforeScope).toBe(false);
    clearViewCaches();
    started.length = 0;
    expect((await json(await lookupIn(s, await lookupBody(s), listed(`${uid()}.apps.googleusercontent.com`)))).known).toBe(true);
    expect(identityBeforeScope).toBe(false);
    // Listed: side by side.
    clearViewCaches();
    started.length = 0;
    expect((await json(await lookupIn(s, await lookupBody(s), listed(`${uid()}.apps.googleusercontent.com`, s.aud)))).known).toBe(true);
    expect(identityBeforeScope).toBe(true);
    expect(started).toEqual(['lookup:hour', 'lookup:minute']);
    expect([await identityCount(s), await appCount(s)]).toEqual([3, 3]);
  });

  it('the list admits nothing: a listed client into a scope that doesn’t allow shared sign-in, or that the chain doesn’t list as shared, is 5b’s "no", and the identity’s count is given back; the app’s budget is never asked', async () => {
    for (const how of ['scope closed', 'not shared on chain'] as const) {
      clearViewCaches();
      const s = await sharedApp({ allow: how !== 'scope closed' });
      await putRow(s.userId, 'evm', addressesOf().evm, 'confirmed');
      if (how === 'not shared on chain') s.near.shared = [];
      const started = watchHits();
      const unhit = vi.spyOn(RateLimiter.prototype, 'unhit');
      const out = vi.spyOn(console, 'log');
      const exec = createExecutionContext();
      expect(await json(await lookupIn(s, await lookupBody(s), listed(s.aud), exec)), how).toEqual({ known: false });
      expect(logged(out).code, how).toBe('lookup_audience');
      await waitOnExecutionContext(exec);
      expect(started, how).toEqual(['lookup:hour']);
      expect(unhit.mock.calls.map((c) => c[0]), how).toEqual([[IDENTITY]]);
      expect([await identityCount(s), await appCount(s)], how).toEqual([0, 0]);
      expect(s.near.viewCalls.map((v) => v.method), how).not.toContain('get_identity');
      vi.restoreAllMocks();
    }
  });

  it('with a list, a validly signed token for any other client still never touches the identity’s limiter object; a list that isn’t a JSON array of client ids counts as none', async () => {
    const s = await sharedApp();
    await putRow(s.userId, 'evm', addressesOf().evm, 'confirmed');
    // Any identity hit would never answer: a lookup that sent one would hang here.
    const started: string[] = [];
    holdIdentityHits(started, () => new Promise(() => undefined));
    const unhit = vi.spyOn(RateLimiter.prototype, 'unhit');
    const other = otherScopeClient(s);
    expect(await json(await lookupIn(s, await lookupBody(other), listed(s.aud)))).toEqual({ known: false });
    expect(await json(await lookupIn(s, await lookupBody({ ...s, aud: `${uid()}.apps.googleusercontent.com` }), listed(s.aud)))).toEqual({ known: false });
    expect(started).toEqual([]);
    expect(unhit).not.toHaveBeenCalled();
    expect([await identityCount(s), await appCount(s)]).toEqual([0, 0]);

    for (const bad of ['', 'x', '{"a":1}', '"a"', 'null', '[1]', '["a",""]', '[["google","a"]]']) expect(configuredSharedClients({ SHARED_GOOGLE_CLIENTS: bad }), bad).toEqual([]);
    expect(configuredSharedClients({})).toEqual([]);
    expect(configuredSharedClients(listed('a', 'b'))).toEqual(['a', 'b']);
    const app = { scope_id: s.scope, google_web_client_id: null };
    expect(audienceKnownGood(listed(s.aud), app, { provider: 'google', aud: s.aud })).toBe(true);
    // Only a Google token: another provider's token naming the same audience is not one of them.
    expect(audienceKnownGood(listed(s.aud), app, { provider: 'email', aud: s.aud })).toBe(false);
    expect(audienceKnownGood(listed(s.aud), app, { provider: 'google', aud: `${s.aud}x` })).toBe(false);
    expect(audienceKnownGood({}, app, { provider: 'google', aud: s.aud })).toBe(false);
    // Only for an app with no web client of its own: one that has its own keeps the order it had (its own client only).
    const own = { scope_id: s.scope, google_web_client_id: `${uid()}.apps.googleusercontent.com` };
    expect(audienceKnownGood(listed(s.aud), own, { provider: 'google', aud: s.aud })).toBe(false);
    expect(audienceKnownGood(listed(s.aud), own, { provider: 'google', aud: own.google_web_client_id })).toBe(true);
  });

  it('keeps `budgets` (comparable with before) and adds each read’s own round trip: `audience`, `identityBudget`, `appBudget`, `sessionCount`', async () => {
    const s = await setup();
    await putRow(s.userId, 'evm', addressesOf().evm, 'confirmed');
    for (const own of [false, true]) {
      if (own) await ownClient(s);
      const out = vi.spyOn(console, 'log');
      out.mockClear();
      expect((await json(await lookup(s, await lookupBody(s)))).known).toBe(true);
      const { phases } = logged(out);
      expect(Object.keys(phases ?? {})).toEqual(expect.arrayContaining(['checks', 'audience', 'identityBudget', 'appBudget', 'sessionCount', 'budgets', 'path', 'rows']));
      // 2026-12-09 (the sign-in speed work's cut 16): the parts of `checks`, `path` and `rows` too.
      expect(Object.keys(phases ?? {})).toEqual(expect.arrayContaining(['ipLimit', 'switch', 'tokenCheck', 'standing', 'rowsRead', 'record']));
      // Not a member: no second identity budget, so no `pathBudget`.
      expect(phases).not.toHaveProperty('pathBudget');
      for (const [k, v] of Object.entries(phases!)) expect(/^[a-zA-Z]{1,32}$/u.test(k) && Number.isInteger(v) && v >= 0).toBe(true);
    }
  });

  it('a member’s lookup also times its account root’s budget (`pathBudget`); the log line carries durations under names and nothing else', async () => {
    const s = await setup();
    const rootUser = await walletOf(s.scope, '42');
    await putRow(rootUser, 'stellar', addressesOf().stellar, 'confirmed');
    const config = s.near.views.get_config!;
    s.near.views.get_config = (x) => ({ ...(config(x) as object), unrecorded_wallets: false });
    s.near.views.get_identity = () => ({ key: 'ab'.repeat(32), status: 'member', opened: true, root: { provider: 'google', sub: '42' }, account_epoch: 0, effective_at_ms: 1 });
    const out = vi.spyOn(console, 'log');
    const body = await lookupBody(s, { sub: 'member-1' });
    const answer = await json(await lookup(s, body));
    expect(answer.known).toBe(true);
    const { phases } = logged(out);
    expect(Object.keys(phases ?? {})).toEqual(expect.arrayContaining(['standing', 'pathBudget', 'rowsRead', 'record']));
    // Never a token, a `sub`, a path, an address or a salt in any line of the lookup.
    const text = out.mock.calls.map((c) => String(c[0])).join('\n');
    const entries = answer.entries as { address: string; salt: string }[];
    for (const secret of [body.jwt as string, 'member-1', answer.path as string, entries[0]!.address, entries[0]!.salt]) expect(text).not.toContain(secret);
  });

  it('5b refuses a known-good audience (a Google key not on chain yet, a paused chain): answered without waiting on the hit, which is given back after it lands (registered before the first wait); counts 0', async () => {
    const s = await setup();
    await putRow(s.userId, 'evm', addressesOf().evm, 'confirmed');
    await ownClient(s);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const started: string[] = [];
    holdIdentityHits(started, () => gate);
    const unhit = vi.spyOn(RateLimiter.prototype, 'unhit');
    const out = vi.spyOn(console, 'log');
    // The hit is held: the refusal comes back first, before the hit (or its give-back) has happened.
    const exec = createExecutionContext();
    const body = await lookupBody(s);
    expect(await json(await keyOffChain(s, () => lookupWith(s, body, { exec })))).toEqual({ known: false });
    expect(logged(out).code).toBe('lookup_chain_gate');
    // Answered while the hit is still out (not yet started, or held): nothing counted, nothing given back yet.
    expect(started.filter((n) => n !== 'lookup:hour')).toEqual([]);
    expect(unhit).not.toHaveBeenCalled();
    expect(await identityCount(s)).toBe(0);
    // The connection may be gone; the request's waitUntil still lands the hit and gives it back.
    release();
    await waitOnExecutionContext(exec);
    expect(started).toEqual(['lookup:hour']);
    expect(unhit.mock.calls.map((c) => c[0])).toEqual([[IDENTITY]]);
    expect([await identityCount(s), await appCount(s)]).toEqual([0, 0]);
    // A paused chain: the same. The spies go, the file's clock stays: without it the rest ran on the real clock, an
    // hour away from the pinned one when the test began in an hour's last minute, so the hit landed in one hour's window
    // and was given back (or counted) in another (2026-12-10, a run across 15:00: `[1, 0]`).
    const clock = (Date.now as unknown as { getMockImplementation(): () => number }).getMockImplementation();
    vi.restoreAllMocks();
    vi.spyOn(Date, 'now').mockImplementation(clock);
    const unhit2 = vi.spyOn(RateLimiter.prototype, 'unhit');
    s.near.paused = true;
    clearViewCaches();
    try {
      expect(await json(await lookup(s, await lookupBody(s)))).toEqual({ known: false });
    } finally {
      s.near.paused = false;
      clearViewCaches();
    }
    expect(unhit2.mock.calls.map((c) => c[0])).toEqual([[IDENTITY]]);
    expect([await identityCount(s), await appCount(s)]).toEqual([0, 0]);
  });

  it(`a known-good 5b refusal of an identity already at ${LOOKUP_IDENTITY_PER_HOUR}: nothing is given back (its hit counted nothing), the count stays at the limit`, async () => {
    const s = await setup();
    await ownClient(s);
    await fillIdentity(s, LOOKUP_IDENTITY_PER_HOUR);
    const unhit = vi.spyOn(RateLimiter.prototype, 'unhit');
    const out = vi.spyOn(console, 'log');
    const body = await lookupBody(s);
    expect(await json(await keyOffChain(s, () => lookup(s, body)))).toEqual({ known: false });
    expect(logged(out).code).toBe('lookup_chain_gate');
    expect(unhit).not.toHaveBeenCalled();
    expect(await identityCount(s)).toBe(LOOKUP_IDENTITY_PER_HOUR);
    // Still refused for a lookup 5b passes, with the identity's alert, as before.
    out.mockClear();
    expect(await json(await lookup(s, await lookupBody(s)))).toEqual({ known: false });
    expect(logged(out).code).toBe('lookup_budget_identity');
    expect([await identityCount(s), await appCount(s)]).toEqual([LOOKUP_IDENTITY_PER_HOUR, 0]);
  });

  it(`at ${LOOKUP_IDENTITY_PER_HOUR - 1}, a known-good 5b refusal racing passing lookups never lets a ${LOOKUP_IDENTITY_PER_HOUR + 1}st through: while it holds the last slot they are refused; given back, exactly one more passes`, { retry: 0 }, async () => {
    const s = await setup();
    await putRow(s.userId, 'evm', addressesOf().evm, 'confirmed');
    await ownClient(s);
    await fillIdentity(s, LOOKUP_IDENTITY_PER_HOUR - 1);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    // The refused lookup's give-back waits until the passing lookups have run.
    const held = async function (this: RateLimiter, limits: Limit[], at: number, n?: number): Promise<void> {
      await gate;
      return realUnhit.call(this, limits, at, n);
    };
    vi.spyOn(RateLimiter.prototype, 'unhit').mockImplementation(held as unknown as typeof realUnhit);
    const exec = createExecutionContext();
    const body = await lookupBody(s);
    expect(await json(await keyOffChain(s, () => lookupWith(s, body, { exec })))).toEqual({ known: false });
    for (let i = 0; i < 100 && (await identityCount(s)) < LOOKUP_IDENTITY_PER_HOUR; i++) await new Promise((r) => setTimeout(r, 10));
    expect(await identityCount(s)).toBe(LOOKUP_IDENTITY_PER_HOUR);
    const racing = await Promise.all([0, 1, 2].map(async () => (await json(await lookup(s, await lookupBody(s)))).known));
    expect(racing).toEqual([false, false, false]);
    release();
    await waitOnExecutionContext(exec);
    expect(await identityCount(s)).toBe(LOOKUP_IDENTITY_PER_HOUR - 1);
    const after = await Promise.all([0, 1, 2].map(async () => (await json(await lookup(s, await lookupBody(s)))).known));
    expect(after.filter(Boolean)).toHaveLength(1);
    expect(await identityCount(s)).toBe(LOOKUP_IDENTITY_PER_HOUR);
  });

  it('a give-back that fails leaves the count (stricter, never looser) and logs `rate_limit_unhit_failed`, nothing more', async () => {
    const s = await setup();
    await ownClient(s);
    vi.spyOn(RateLimiter.prototype, 'unhit').mockImplementation(() => {
      throw new Error('limiter down');
    });
    const warn = vi.spyOn(console, 'warn');
    const body = await lookupBody(s);
    expect(await json(await keyOffChain(s, () => lookup(s, body)))).toEqual({ known: false });
    expect(await identityCount(s)).toBe(1);
    const lines = warn.mock.calls.map((c) => JSON.parse(String(c[0])) as Record<string, unknown>).filter((l) => l.event === 'rate_limit_unhit_failed');
    expect(lines).toEqual([expect.objectContaining({ endpoint: '/v1/wallets/lookup', requestId: expect.any(String) })]);
    expect(Object.keys(lines[0]!).sort()).toEqual(['endpoint', 'event', 'level', 'requestId', 'ts']);
  });

  it('a give-back names the window its hit counted in: one naming an hour that has ended frees nothing in the current one', async () => {
    // The limiter's rule (D935, H1; also platform-limits.test.ts "counted, and undone, only in the window now current").
    const subject = `lookup-id:${'ab'.repeat(16)}${uid()}`;
    const t = Date.now();
    for (let i = 0; i < LOOKUP_IDENTITY_PER_HOUR; i++) expect((await limiter(env, subject).hit([IDENTITY], t)).ok).toBe(true);
    expect((await limiter(env, subject).hit([IDENTITY], t)).ok).toBe(false);
    await limiter(env, subject).unhit([IDENTITY], t - HOUR);
    expect((await limiter(env, subject).hit([IDENTITY], t)).ok).toBe(false);
    await limiter(env, subject).unhit([IDENTITY], t);
    expect((await limiter(env, subject).hit([IDENTITY], t)).ok).toBe(true);
    expect((await limiter(env, subject).hit([IDENTITY], t)).ok).toBe(false);
  });

  it('the identity budget refuses or can’t answer: the app’s budget is never asked (count 0); with 5b refusing too, 5b’s reason and nothing given back', async () => {
    const s = await setup();
    await putRow(s.userId, 'evm', addressesOf().evm, 'confirmed');
    await fillIdentity(s, LOOKUP_IDENTITY_PER_HOUR);
    const out = vi.spyOn(console, 'log');
    expect(await json(await lookup(s, await lookupBody(s)))).toEqual({ known: false });
    expect(logged(out).code).toBe('lookup_budget_identity');
    expect(await appCount(s)).toBe(0);

    const t = await setup();
    await putRow(t.userId, 'evm', addressesOf().evm, 'confirmed');
    await ownClient(t);
    const started = watchHits('lookup:hour');
    const unhit = vi.spyOn(RateLimiter.prototype, 'unhit');
    out.mockClear();
    expect(await json(await lookup(t, await lookupBody(t)))).toEqual({ known: false });
    expect(logged(out).code).toBe('lookup_limiter_unavailable');
    expect(started).toEqual(['lookup:hour']);
    expect([await identityCount(t), await appCount(t)]).toEqual([0, 0]);
    // The limiter down and 5b refusing a known-good audience: 5b's reason; nothing given back (nothing known counted).
    out.mockClear();
    const tb = await lookupBody(t);
    expect(await json(await keyOffChain(t, () => lookup(t, tb)))).toEqual({ known: false });
    expect(logged(out).code).toBe('lookup_chain_gate');
    expect(unhit).not.toHaveBeenCalled();
  });

  it('the app’s budget refuses: the identity budget stays counted (as before); the app’s limiter down: the same, `lookup_limiter_unavailable`', async () => {
    const s = await setup();
    await putRow(s.userId, 'evm', addressesOf().evm, 'confirmed');
    const max = LOOKUP_APP_FACTOR * 60;
    for (let i = 0; i < max; i++) await limiter(env, `app:${s.app.id}`).hit([{ name: 'lookup:minute', windowMs: 60_000, max }]);
    const out = vi.spyOn(console, 'log');
    expect(await json(await lookup(s, await lookupBody(s)))).toEqual({ known: false });
    expect(logged(out).code).toBe('lookup_budget_app');
    expect([await identityCount(s), await appCount(s)]).toEqual([1, max]);

    const t = await setup();
    await putRow(t.userId, 'evm', addressesOf().evm, 'confirmed');
    watchHits('lookup:minute');
    out.mockClear();
    expect(await json(await lookup(t, await lookupBody(t)))).toEqual({ known: false });
    expect(logged(out).code).toBe('lookup_limiter_unavailable');
    expect([await identityCount(t), await appCount(t)]).toEqual([1, 0]);
  });

  it(`the session-key cap refuses: both budgets stay counted (as before); the count unreadable: \`lookup_limiter_unavailable\`, both counted`, async () => {
    const s = await setup();
    await putRow(s.userId, 'evm', addressesOf().evm, 'confirmed');
    const body = await lookupBody(s);
    for (let i = 0; i < LOOKUP_PER_SESSION_KEY; i++) expect((await json(await lookup(s, body))).known).toBe(true);
    const out = vi.spyOn(console, 'log');
    expect(await json(await lookup(s, body))).toEqual({ known: false });
    expect(logged(out).code).toBe('lookup_budget_session_key');
    expect([await identityCount(s), await appCount(s)]).toEqual([LOOKUP_PER_SESSION_KEY + 1, LOOKUP_PER_SESSION_KEY + 1]);
    expect(await lookupsOf(body.sessionPublicKey as number[])).toHaveLength(LOOKUP_PER_SESSION_KEY);

    const t = await setup();
    await putRow(t.userId, 'evm', addressesOf().evm, 'confirmed');
    const down = countingDb({ match: 'SELECT COUNT(*) AS n FROM wallet_lookups', error: 'D1_ERROR: Network connection lost.' });
    out.mockClear();
    const tb = await lookupBody(t);
    expect(await json(await lookupWith(t, tb, { db: down.db }))).toEqual({ known: false });
    expect(logged(out).code).toBe('lookup_limiter_unavailable');
    expect([await identityCount(t), await appCount(t)]).toEqual([1, 1]);
    expect(await lookupsOf(tb.sessionPublicKey as number[])).toEqual([]);
  });

  it('the app’s budget refusing and the count unreadable at once: the app’s refusal and its alert, as when the count was read after it', async () => {
    const s = await setup();
    const max = LOOKUP_APP_FACTOR * 60;
    for (let i = 0; i < max; i++) await limiter(env, `app:${s.app.id}`).hit([{ name: 'lookup:minute', windowMs: 60_000, max }]);
    const down = countingDb({ match: 'SELECT COUNT(*) AS n FROM wallet_lookups', error: 'D1_ERROR: Network connection lost.' });
    const out = vi.spyOn(console, 'log');
    expect(await json(await lookupWith(s, await lookupBody(s), { db: down.db }))).toEqual({ known: false });
    expect(logged(out).code).toBe('lookup_budget_app');
    expect((await events('lookup_budget_exhausted', s.scope)).map((e) => JSON.parse(e.detail_json as string).budget)).toEqual(['app']);
  });
});

// ---- the lookup's warm reads (D979's rule, as /v1/login; D982, 2026-12-09) ----

describe('POST /v1/wallets/lookup: the two request-independent views are warmed beside the token check, never earlier than /v1/login warms them', () => {
  const methods = (s: Pick<Setup, 'near'>) => s.near.viewCalls.map((v) => v.method);
  const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/u, '').replace(/\+/gu, '-').replace(/\//gu, '_');
  /** A JWT-shaped token (nothing about it valid): `header` and `payload` as given, a junk signature. */
  const fakeJwt = (header: Record<string, unknown>, payload: Record<string, unknown>) => `${b64(header)}.${b64(payload)}.c2lnbmF0dXJl`;

  beforeEach(() => {
    clearViewCaches();
  });
  /** The app's D1 row names `aud` its scope's own web client (before the app's first request: the gate caches the row). */
  const webClient = async (s: Setup) => {
    await env.DB.prepare('UPDATE apps SET google_web_client_id = ?1 WHERE id = ?2').bind(s.aud, s.app.id).run();
  };

  it('a lookup with a bad session signature still warms `get_config` and `get_issuer` (they start before the signature is checked), but reads nothing that takes request input', async () => {
    const s = await setup();
    await webClient(s);
    const res = await lookup(s, await lookupBody(s, { mutate: (b) => (b.signature = Array(64).fill(0)) }));
    expect(res.status).toBe(401);
    expect(methods(s).sort()).toEqual(['get_config', 'get_issuer']);
    // D1040: an app with no web client of its own warms `get_scope` of its own scope too; still nothing of the request.
    clearViewCaches();
    const bare = await setup();
    expect((await lookup(bare, await lookupBody(bare, { mutate: (b) => (b.signature = Array(64).fill(0)) }))).status).toBe(401);
    expect(methods(bare).sort()).toEqual(['get_config', 'get_issuer', 'get_scope']);
    expect(bare.near.viewCalls.find((v) => v.method === 'get_scope')?.args).toEqual({ scope_id: bare.scope });
  });

  it('a passing lookup reads the two warm views first, then 5b’s request-dependent read, each once, and answers as before', async () => {
    const s = await setup();
    await putRow(s.userId, 'evm', addressesOf().evm, 'confirmed');
    expect((await json(await lookup(s, await lookupBody(s)))).known).toBe(true);
    const m = methods(s);
    expect(m.slice(0, 2).sort()).toEqual(['get_config', 'get_issuer']);
    expect(m.filter((x) => x === 'get_config')).toHaveLength(1);
    expect(m.filter((x) => x === 'get_issuer')).toHaveLength(1);
    expect(m.indexOf('scope_for_client')).toBeGreaterThan(1);
  });

  it('bounded by the 60 s cache: lookups one after another (refused or not) read each view once per instance', { retry: 0 }, async () => {
    const s = await setup();
    for (let i = 0; i < 3; i++) expect((await lookup(s, await lookupBody(s, { mutate: (b) => (b.signature = Array(64).fill(0)) }))).status).toBe(401);
    await Promise.all([0, 1, 2].map(async () => lookup(s, await lookupBody(s, { mutate: (b) => (b.signature = Array(64).fill(0)) }))));
    // D1040: `get_scope` (an app with no web client of its own) once too: its 10 s cache, and one read in flight.
    expect(methods(s).sort()).toEqual(['get_config', 'get_issuer', 'get_scope']);
  });

  it('nothing is read before what /v1/login asks first, nor with the switch off or a stale request: the vault gate, the body’s shape, `issuedAtMs`, the switch', async () => {
    const s = await setup();
    // The vault gate: another origin; an unknown key.
    expect((await lookup(s, await lookupBody(s), vaultHeaders(s.app, 'https://wallet.example.com', 'https://wallet.example.com'))).status).toBe(403);
    expect((await lookup(s, await lookupBody(s), { ...vaultHeaders(s.app), 'x-hana-key': 'pk_test_unknownunknownunknownunknownun' })).status).toBe(401);
    // The body's shape; a stale lookup.
    expect((await lookup(s, await lookupBody(s, { mutate: (b) => (b.path = 'x') }))).status).toBe(400);
    expect((await lookup(s, await lookupBody(s, { issuedAtMs: Date.now() - 6 * 60_000 }))).status).toBe(400);
    expect(methods(s)).toEqual([]);
    // The switch off (env-wide).
    const off = await setup({ off: true });
    await setSwitch('instant_signin', false);
    expect(await json(await lookup(off, await lookupBody(off)))).toEqual({ known: false });
    expect(methods(off)).toEqual([]);
  });

  it('only for a token that looks like a JWT naming a key; `get_issuer` only for Google’s unverified `iss`', async () => {
    const s = await setup();
    const withJwt = (jwt: string) => lookupBody(s, { mutate: (b) => (b.jwt = jwt) });
    // No `kid` in the header: nothing warmed.
    expect((await lookup(s, await withJwt(fakeJwt({ alg: 'RS256' }, { iss: GOOGLE_ISS })))).status).toBeGreaterThanOrEqual(400);
    // Not a JWT at all (the `{…}` form): nothing warmed.
    expect((await lookup(s, await withJwt('{"not":"a jwt"}'))).status).toBeGreaterThanOrEqual(400);
    expect(methods(s)).toEqual([]);
    // A key named, an issuer that isn't Google's: `get_config` only.
    expect((await lookup(s, await withJwt(fakeJwt({ alg: 'RS256', kid: 'k1' }, { iss: 'https://issuer.example' })))).status).toBeGreaterThanOrEqual(400);
    expect(methods(s)).toEqual(['get_config']);
  });

  it('a warm read that fails changes nothing: the refused request answers as before, the next lookup reads afresh and is judged in 5b as before', async () => {
    const s = await setup();
    await putRow(s.userId, 'evm', addressesOf().evm, 'confirmed');
    const config = s.near.views.get_config!;
    s.near.views.get_config = () => {
      throw new Error('node down');
    };
    expect((await lookup(s, await lookupBody(s, { mutate: (b) => (b.signature = Array(64).fill(0)) }))).status).toBe(401);
    s.near.views.get_config = config;
    // Nothing cached from the failure: the next lookup reads get_config again, and 5b judges it.
    expect((await json(await lookup(s, await lookupBody(s)))).known).toBe(true);
    expect(methods(s).filter((m) => m === 'get_config')).toHaveLength(2);
    // A paused chain read by the warm read is still 5b's "no".
    clearViewCaches();
    s.near.paused = true;
    try {
      expect(await json(await lookup(s, await lookupBody(s)))).toEqual({ known: false });
    } finally {
      s.near.paused = false;
      clearViewCaches();
    }
  });
});

// ---- D1040: `get_scope` starts beside the warm views for an app with no web client of its own; `audience`'s reads are timed ----

// Never retried: each test is a rule about which views a lookup reads and when, or about what 5b answers.
describe('POST /v1/wallets/lookup: `get_scope` is started beside the warm views for an app with no web client of its own, and judged in 5b as before (D1040)', { retry: 0 }, () => {
  const count = (s: Pick<Setup, 'near'>, method: string) => s.near.viewCalls.filter((v) => v.method === method).length;
  const until = async (ok: () => boolean, ms = 3000): Promise<boolean> => {
    for (const end = Date.now() + ms; !ok() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 5));
    return ok();
  };
  const badSignature = async (s: Setup) => lookup(s, await lookupBody(s, { mutate: (b) => (b.signature = Array(64).fill(0)) }));
  const lines = (spy: { mock: { calls: unknown[][] } }) =>
    spy.mock.calls
      .flatMap((c) => {
        try {
          return [JSON.parse(String(c[0])) as Record<string, unknown>];
        } catch {
          return [];
        }
      })
      .filter((l) => l.endpoint === '/v1/wallets/lookup');
  const codeOf = (spy: { mock: { calls: unknown[][] } }) => lines(spy).find((l) => l.event === 'wallet_lookup')?.code;
  const phasesOf = (spy: { mock: { calls: unknown[][] } }) => lines(spy).find((l) => l.event === 'request')?.phases as Record<string, number> | undefined;

  /** A fresh app with no web client of its own, signing in through Hana's shared client `aud`; its scope allows that unless `allow: false`. */
  async function sharedSetup(o: { allow?: boolean } = {}): Promise<Setup> {
    const scope = `s${uid()}`;
    const aud = `${uid()}.apps.googleusercontent.com`;
    const near = chain({}, { shared: [aud], allowShared: o.allow === false ? [] : [scope], fingerprints: true });
    const app = await seedApp({ scope });
    await setSwitch('instant_signin', true);
    return { near, app, aud, scope, userId: await walletOf(scope, G_SUB) };
  }

  beforeEach(async () => {
    await minuteHeadroom();
    clearViewCaches();
  });

  it('a sign-in through a shared client: `get_scope` is asked while `get_config` is still out, each view is read once, and the answer is as before', async () => {
    const s = await sharedSetup();
    const a = addressesOf();
    await putRow(s.userId, 'evm', a.evm, 'confirmed');
    let scopeBeforeConfig = false;
    // `get_config` is held until `get_scope` has been asked (or 3 s): read only after it answered, it never would be.
    s.near.onView = async (method) => {
      if (method === 'get_config') scopeBeforeConfig = await until(() => count(s, 'get_scope') > 0);
    };
    const out = vi.spyOn(console, 'log');
    expect(await json(await lookup(s, await lookupBody(s)))).toMatchObject({ known: true, path: pathFor(s.scope), entries: [{ chain: 'evm', address: a.evm, state: 'confirmed' }] });
    expect(scopeBeforeConfig).toBe(true);
    expect(['get_config', 'get_issuer', 'get_scope', 'scope_for_client'].map((m) => count(s, m))).toEqual([1, 1, 1, 1]);
    expect(codeOf(out)).toBe('lookup_known');
  });

  it('5b still decides: a scope that doesn’t allow shared sign-in, a scope the chain doesn’t have, and a client that is neither the scope’s nor shared are each the same "no"', async () => {
    const out = vi.spyOn(console, 'log');
    const closed = await sharedSetup({ allow: false });
    await putRow(closed.userId, 'evm', addressesOf().evm, 'confirmed');
    expect(await json(await lookup(closed, await lookupBody(closed)))).toEqual({ known: false });
    expect(codeOf(out)).toBe('lookup_audience');
    expect(count(closed, 'get_scope')).toBe(1);
    expect(count(closed, 'get_identity')).toBe(0);

    out.mockClear();
    clearViewCaches();
    const gone = await sharedSetup();
    gone.near.missingScopes.add(gone.scope);
    expect(await json(await lookup(gone, await lookupBody(gone)))).toEqual({ known: false });
    expect(codeOf(out)).toBe('lookup_audience');

    out.mockClear();
    clearViewCaches();
    const other = await sharedSetup();
    await putRow(other.userId, 'evm', addressesOf().evm, 'confirmed');
    // A validly signed token of another Google client (anyone's sign-in site): not the scope's, not shared.
    const body = await lookupBody({ app: other.app, aud: `${uid()}.apps.googleusercontent.com` });
    expect(await json(await lookup(other, body))).toEqual({ known: false });
    expect(codeOf(out)).toBe('lookup_audience');
    expect(count(other, 'get_identity')).toBe(0);
    // Its request never reached the identity's limiter object (D982's rule, unchanged).
    const ik = hexOf(await identityKey(other.scope, 'google', G_SUB));
    expect(await runInDurableObject(limiter(env, `lookup-id:${ik}`), async (_o, state) => [...(await state.storage.list()).keys()].length)).toBe(0);
  });

  it('an app with a web client of its own never reads `get_scope`; nor does a token that doesn’t look like Google’s', async () => {
    const s = await setup();
    await env.DB.prepare('UPDATE apps SET google_web_client_id = ?1 WHERE id = ?2').bind(s.aud, s.app.id).run();
    await putRow(s.userId, 'evm', addressesOf().evm, 'confirmed');
    expect((await json(await lookup(s, await lookupBody(s)))).known).toBe(true);
    expect(count(s, 'get_scope')).toBe(0);

    clearViewCaches();
    const bare = await sharedSetup();
    const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/u, '').replace(/\+/gu, '-').replace(/\//gu, '_');
    const jwt = `${b64({ alg: 'RS256', kid: 'k1' })}.${b64({ iss: 'https://issuer.example' })}.c2lnbmF0dXJl`;
    expect((await lookup(bare, await lookupBody(bare, { mutate: (b) => (b.jwt = jwt) }))).status).toBeGreaterThanOrEqual(400);
    expect(bare.near.viewCalls.map((v) => v.method)).toEqual(['get_config']);
  });

  it('bounded as the view’s cache was: one read per scope while an answer is held (10 s) or a warm read is in flight; none once this instance’s `get_config` lists no shared client', async () => {
    const s = await sharedSetup();
    for (let i = 0; i < 3; i++) expect((await badSignature(s)).status).toBe(401);
    await Promise.all([0, 1, 2].map(() => badSignature(s)));
    expect(count(s, 'get_scope')).toBe(1);
    // The answer dropped (as after an owner action relayed here): the next lookup warms it again, once.
    forgetScope(s.scope);
    expect((await badSignature(s)).status).toBe(401);
    expect(count(s, 'get_scope')).toBe(2);

    // An env with no shared client at all: warmed only until `get_config` is held (the first request), then never.
    clearViewCaches();
    const none = await setup();
    expect((await badSignature(none)).status).toBe(401);
    expect(count(none, 'get_scope')).toBe(1);
    forgetScope(none.scope);
    expect((await badSignature(none)).status).toBe(401);
    expect(count(none, 'get_scope')).toBe(1);
  });

  it('a warm read that fails changes nothing: 5b reads the view afresh and the lookup is answered as before', async () => {
    const s = await sharedSetup();
    await putRow(s.userId, 'evm', addressesOf().evm, 'confirmed');
    const view = s.near.views.get_scope!;
    let failed = 0;
    s.near.views.get_scope = (a) => {
      if (failed++ === 0) throw new Error('node down');
      return view(a);
    };
    expect((await json(await lookup(s, await lookupBody(s)))).known).toBe(true);
    expect(count(s, 'get_scope')).toBe(2);
  });

  it('after a warm read failed, no warm read of that scope is started again for SCOPE_WARM_COOLDOWN_MS; the check itself still reads; a read that answers and an owner action both end it', async () => {
    const s = await sharedSetup();
    const view = s.near.views.get_scope!;
    let down = true;
    s.near.views.get_scope = (a) => {
      if (down) throw new Error('node down');
      return view(a);
    };
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const warm = async () => {
        const exec = createExecutionContext();
        warmScopeView(env, exec, s.scope);
        await waitOnExecutionContext(exec);
      };
      await warm();
      expect(count(s, 'get_scope')).toBe(1);
      // Inside the cooldown: asked again and again, nothing is read.
      now += SCOPE_WARM_COOLDOWN_MS - 1;
      await warm();
      await warm();
      expect(count(s, 'get_scope')).toBe(1);
      // The check is not held back: it reads the chain (and fails as the chain does).
      await expect(getScope(env, s.scope)).rejects.toThrow();
      expect(count(s, 'get_scope')).toBe(2);
      // Past it: one more warm read, which fails and starts the cooldown again.
      now += 1;
      await warm();
      expect(count(s, 'get_scope')).toBe(3);
      await warm();
      expect(count(s, 'get_scope')).toBe(3);
      // An owner action for the scope ends it (this instance forgets the scope).
      forgetScope(s.scope);
      down = false;
      await warm();
      expect(count(s, 'get_scope')).toBe(4);
      expect((await getScope(env, s.scope))?.allow_shared).toBe(true);
      expect(count(s, 'get_scope')).toBe(4);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('an owner action relayed while a warm read is out: later callers read the chain themselves, and the earlier answer is not kept', async () => {
    const s = await sharedSetup();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    let held = false;
    s.near.onView = async (method) => {
      if (method === 'get_scope' && !held) {
        held = true;
        await gate;
      }
    };
    const exec = createExecutionContext();
    warmScopeView(env, exec, s.scope);
    // Asked again while it is out: not a second read.
    warmScopeView(env, exec, s.scope);
    expect(await until(() => count(s, 'get_scope') === 1)).toBe(true);
    const joined = getScope(env, s.scope);
    // `fresh` never joins it (the owner and client checks read the chain as it is now).
    expect((await getScope(env, s.scope, { fresh: true }))?.allow_shared).toBe(true);
    expect(count(s, 'get_scope')).toBe(2);
    // The owner action: shared sign-in switched off on chain, and this instance forgets the scope.
    s.near.allowShared.delete(s.scope);
    forgetScope(s.scope);
    expect((await getScope(env, s.scope))?.allow_shared).toBe(false);
    expect(count(s, 'get_scope')).toBe(3);
    release();
    // The caller that had joined before the action gets that read's answer (the chain when it was asked) ...
    expect((await joined)?.allow_shared).toBe(true);
    await waitOnExecutionContext(exec);
    // ... which never replaces the newer one this instance holds.
    expect((await getScope(env, s.scope))?.allow_shared).toBe(false);
    expect(count(s, 'get_scope')).toBe(3);
  });

  it('without an execution context nothing is warmed', async () => {
    const s = await sharedSetup();
    warmScopeView(env, undefined, s.scope);
    await new Promise((r) => setTimeout(r, 20));
    expect(count(s, 'get_scope')).toBe(0);
  });

  it('the request log times `audience`’s own reads (`audClient`, `audConfig`, `audIssuer`, and `audScope` when 5b reads the scope): durations under names, nothing else', async () => {
    const s = await sharedSetup();
    await putRow(s.userId, 'evm', addressesOf().evm, 'confirmed');
    const out = vi.spyOn(console, 'log');
    expect((await json(await lookup(s, await lookupBody(s)))).known).toBe(true);
    const shared = phasesOf(out);
    expect(Object.keys(shared ?? {})).toEqual(expect.arrayContaining(['audience', 'audClient', 'audConfig', 'audScope', 'audIssuer']));
    for (const [k, v] of Object.entries(shared!)) expect(/^[a-zA-Z]{1,32}$/u.test(k) && Number.isInteger(v) && v >= 0).toBe(true);
    // Whole ms from one clock, the whole's started first (timedCall): no part is longer than the whole.
    for (const part of ['audClient', 'audConfig', 'audScope', 'audIssuer']) expect(shared![part]).toBeLessThanOrEqual(shared!.audience!);

    // A client registered to the app's scope: 5b never asks for the scope's view, so there is no `audScope`.
    out.mockClear();
    clearViewCaches();
    const own = await setup();
    await putRow(own.userId, 'evm', addressesOf().evm, 'confirmed');
    expect((await json(await lookup(own, await lookupBody(own)))).known).toBe(true);
    const registered = phasesOf(out);
    expect(Object.keys(registered ?? {})).toEqual(expect.arrayContaining(['audience', 'audClient', 'audConfig', 'audIssuer']));
    expect(registered).not.toHaveProperty('audScope');
  });

  // The busy machine of 2026-12-16 (a part 1 ms longer than the whole), forced: the thread is held for 25 ms right
  // after the scope check started its reads, as it hands them to `waitUntil`. The whole's clock started after its
  // reads, so it missed the hold that `audClient` holds: a part longer than the whole, and a whole that is too short.
  it('a thread held between the reads and the end of the scope check’s start (a busy machine) is inside `audience`: no part is longer than the whole', async () => {
    const s = await sharedSetup();
    await putRow(s.userId, 'evm', addressesOf().evm, 'confirmed');
    const real = createExecutionContext();
    let held = 0;
    const exec = {
      props: real.props,
      passThroughOnException: () => real.passThroughOnException(),
      waitUntil: (p: Promise<unknown>) => {
        if (new Error().stack?.includes('checkClientScope')) {
          held += 1;
          for (const end = Date.now() + 25; Date.now() < end; );
        }
        real.waitUntil(p);
      },
    } as ExecutionContext;
    const out = vi.spyOn(console, 'log');
    expect((await json(await call('/v1/wallets/lookup', { headers: vaultHeaders(s.app), body: await lookupBody(s), exec }))).known).toBe(true);
    await waitOnExecutionContext(real);
    expect(held).toBe(1);
    const shared = phasesOf(out)!;
    expect(shared.audClient).toBeGreaterThanOrEqual(25);
    for (const part of ['audClient', 'audConfig', 'audScope', 'audIssuer']) expect(shared[part], `${part} of ${JSON.stringify(shared)}`).toBeLessThanOrEqual(shared.audience!);
  });
});

// ---- the lookup's rows beside `get_identity` (D982, 2026-12-09: cut 5's part that keeps `get_identity` after 5b and step 6's three budgets) ----

// Never retried: each test is a rule about what a refused request may reach, or about which wallet's rows are answered.
describe('POST /v1/wallets/lookup: the rows of the token’s own wallet are read beside `get_identity`, only once 5b and step 6’s three budgets (identity, app, session key) admitted the request', { retry: 0 }, () => {
  const ROWS = 'FROM wallet_fingerprints';
  const IDENTITY = { name: 'lookup:hour', windowMs: HOUR, max: LOOKUP_IDENTITY_PER_HOUR };
  const ownView = () => ({ key: 'ab'.repeat(32), status: 'own', opened: true, root: null, account_epoch: 0, effective_at_ms: null });
  const memberOf = (sub: string) => () => ({ key: 'ab'.repeat(32), status: 'member', opened: true, root: { provider: 'google', sub }, account_epoch: 0, effective_at_ms: 1 });
  /** Links open on chain, so the path waits for `get_identity` (as on sandbox-dev), which answers `view`. */
  const linksOpen = (s: Setup, view: () => unknown) => {
    const config = s.near.views.get_config!;
    s.near.views.get_config = (x) => ({ ...(config(x) as object), unrecorded_wallets: false });
    s.near.views.get_identity = view;
    clearViewCaches();
  };
  /** The real D1, noting every statement; the first `failFirst` statements containing `match` throw instead. */
  function watchDb(match = ROWS, failFirst = 0): { db: D1Database; sql: string[] } {
    const sql: string[] = [];
    let failed = 0;
    const db = new Proxy(env.DB, {
      get(t, k) {
        if (k === 'prepare')
          return (q: string) => {
            sql.push(q);
            if (q.includes(match) && failed < failFirst) {
              failed++;
              const boom = async () => {
                throw new Error('D1_ERROR: Network connection lost.');
              };
              const fake = { first: boom, all: boom, run: boom, raw: boom };
              return { ...fake, bind: () => fake };
            }
            return t.prepare(q);
          };
        const v = Reflect.get(t, k) as unknown;
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
      },
    });
    return { db: db as D1Database, sql };
  }
  const rowsReads = (sql: string[]) => sql.filter((q) => q.includes(ROWS)).length;
  const identityReads = (s: Setup) => s.near.viewCalls.filter((v) => v.method === 'get_identity').length;
  const until = async (ok: () => boolean, ms = 3000): Promise<boolean> => {
    for (const end = Date.now() + ms; !ok() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 5));
    return ok();
  };
  const ask = (s: Pick<Setup, 'app'>, body: Record<string, unknown>, db: D1Database) => call('/v1/wallets/lookup', { headers: vaultHeaders(s.app), body, env: { DB: db } });
  const codeOf = (spy: { mock: { calls: unknown[][] } }) =>
    spy.mock.calls
      .flatMap((c) => {
        try {
          return [JSON.parse(String(c[0])) as Record<string, unknown>];
        } catch {
          return [];
        }
      })
      .find((l) => l.event === 'wallet_lookup' && l.endpoint === '/v1/wallets/lookup')?.code;
  const real = RateLimiter.prototype.hit;

  beforeEach(async () => {
    await minuteHeadroom();
    clearViewCaches();
  });

  it('an identity on its own path: the rows are asked while `get_identity` is still out, read once, and the answer is as before', async () => {
    const s = await setup();
    const a = addressesOf();
    await putRow(s.userId, 'stellar', a.stellar, 'confirmed');
    await putRow(s.userId, 'evm', a.evm, 'on_chain');
    linksOpen(s, ownView);
    const { db, sql } = watchDb();
    let rowsBeforeChain = false;
    // `get_identity` is held until the rows statement has been sent (or 3 s): one after the other, it never would be.
    s.near.onView = async (method) => {
      if (method === 'get_identity') rowsBeforeChain = await until(() => rowsReads(sql) > 0);
    };
    const body = await lookupBody(s);
    const answer = await json(await ask(s, body, db));
    expect(rowsBeforeChain).toBe(true);
    expect(answer).toMatchObject({ known: true, path: pathFor(s.scope), entries: [{ chain: 'stellar', address: a.stellar, state: 'confirmed' }, { chain: 'evm', address: a.evm, state: 'on_chain' }] });
    expect(rowsReads(sql)).toBe(1);
    expect(identityReads(s)).toBe(1);
    expect(await lookupsOf(body.sessionPublicKey as number[])).toEqual([{ app_id: s.app.id, user_id: s.userId, chains: 'stellar,evm' }]);
  });

  it('a request 5b or a budget refuses reaches neither `get_identity` nor the rows: another client’s token, the identity budget, the app’s budget, the session-key cap, a limiter that can’t answer', async () => {
    const s = await setup();
    await putRow(s.userId, 'evm', addressesOf().evm, 'confirmed');
    linksOpen(s, ownView);
    const out = vi.spyOn(console, 'log');
    const refused = async (t: Setup, body: Record<string, unknown>, code: string) => {
      const { db, sql } = watchDb();
      const before = identityReads(t);
      out.mockClear();
      expect(await json(await ask(t, body, db))).toEqual({ known: false });
      expect(codeOf(out)).toBe(code);
      expect([rowsReads(sql), identityReads(t) - before]).toEqual([0, 0]);
    };
    // 5b: a validly signed token for a client of another scope.
    const otherAud = `${uid()}.apps.googleusercontent.com`;
    s.near.clients[otherAud] = `s${uid()}`;
    await refused(s, await lookupBody({ ...s, aud: otherAud }), 'lookup_audience');
    // The session-key cap (the D1 count), after three lookups that passed.
    const body = await lookupBody(s);
    for (let i = 0; i < LOOKUP_PER_SESSION_KEY; i++) expect((await json(await lookup(s, body))).known).toBe(true);
    await refused(s, body, 'lookup_budget_session_key');
    // The app's budget.
    const max = LOOKUP_APP_FACTOR * 60;
    for (let i = 0; i < max; i++) await limiter(env, `app:${s.app.id}`).hit([{ name: 'lookup:minute', windowMs: 60_000, max }]);
    await refused(s, await lookupBody(s), 'lookup_budget_app');
    // The identity budget.
    const t = await setup();
    linksOpen(t, ownView);
    const ik = hexOf(await identityKey(t.scope, 'google', G_SUB));
    for (let i = 0; i < LOOKUP_IDENTITY_PER_HOUR; i++) await limiter(env, `lookup-id:${ik}`).hit([IDENTITY]);
    await refused(t, await lookupBody(t), 'lookup_budget_identity');
    // A limiter that can't answer (the app's): refused, never let through.
    const u = await setup();
    linksOpen(u, ownView);
    vi.spyOn(RateLimiter.prototype, 'hit').mockImplementation(function (this: RateLimiter, limits, ...rest) {
      if (limits[0]!.name === 'lookup:minute') throw new Error('limiter down');
      return real.call(this, limits, ...rest);
    });
    await refused(u, await lookupBody(u), 'lookup_limiter_unavailable');
  });

  it('a member: the rows answered are its account root’s (the chain’s path); its own wallet’s rows, read beside the chain, are dropped and never answered', async () => {
    const s = await setup({ sub: 'member-1' });
    const own = addressesOf();
    const root = addressesOf();
    // The member's own wallet has a confirmed record too (it signed in alone before it was linked).
    await putRow(s.userId, 'evm', own.evm, 'confirmed');
    const rootUser = await walletOf(s.scope, '42');
    await putRow(rootUser, 'stellar', root.stellar, 'confirmed');
    linksOpen(s, memberOf('42'));
    const { db, sql } = watchDb();
    const body = await lookupBody(s, { sub: 'member-1' });
    const res = await ask(s, body, db);
    const text = await res.clone().text();
    expect(await json(res)).toMatchObject({ known: true, path: `${s.scope}#google#42#0`, entries: [{ chain: 'stellar', address: root.stellar, state: 'confirmed' }] });
    expect(text).not.toContain(own.evm);
    // Two reads: the member's own (dropped) and the root's (answered). The record names the root's wallet.
    expect(rowsReads(sql)).toBe(2);
    expect(await lookupsOf(body.sessionPublicKey as number[])).toEqual([{ app_id: s.app.id, user_id: rootUser, chains: 'stellar' }]);
  });

  it('the "no"s after the budgets are as before, each with at most the one rows read beside the chain (said in D982): a member whose root’s budget is used up, a pending member, an unread path', async () => {
    const s = await setup({ sub: 'member-1' });
    await putRow(s.userId, 'evm', addressesOf().evm, 'confirmed');
    const rootUser = await walletOf(s.scope, '42');
    await putRow(rootUser, 'stellar', addressesOf().stellar, 'confirmed');
    const out = vi.spyOn(console, 'log');
    const no = async (code: string) => {
      const { db, sql } = watchDb();
      out.mockClear();
      const body = await lookupBody(s, { sub: 'member-1' });
      expect(await json(await ask(s, body, db))).toEqual({ known: false });
      expect(codeOf(out)).toBe(code);
      expect(rowsReads(sql)).toBe(1);
      expect(await lookupsOf(body.sessionPublicKey as number[])).toEqual([]);
    };
    // The root's budget used up: the member is refused with the identity budget's "no", as before.
    linksOpen(s, memberOf('42'));
    const rootIk = hexOf(await identityKey(s.scope, 'google', '42'));
    for (let i = 0; i < LOOKUP_IDENTITY_PER_HOUR; i++) await limiter(env, `lookup-id:${rootIk}`).hit([IDENTITY]);
    await no('lookup_budget_identity');
    // A pending member.
    s.near.views.get_identity = () => ({ key: 'ab'.repeat(32), status: 'pending', opened: false, root: { provider: 'google', sub: '43' }, account_epoch: 0, effective_at_ms: null });
    await no('lookup_pending_member');
    // The identity view unreadable.
    s.near.views.get_identity = () => {
      throw new Error('node down');
    };
    await no('lookup_path_unread');
    // The rows read failing beside a path that is refused anyway: the same "no", and no rejection left unhandled
    // (vitest fails the run on one).
    const down = watchDb(ROWS, 1);
    out.mockClear();
    expect(await json(await ask(s, await lookupBody(s, { sub: 'member-1' }), down.db))).toEqual({ known: false });
    expect(codeOf(out)).toBe('lookup_path_unread');
    expect(rowsReads(down.sql)).toBe(1);
  });

  it('a rows read that fails beside the chain is made once more when the path is known (the answer as before); failing again: `lookup_store_unavailable`, nothing recorded', async () => {
    const s = await setup();
    const a = addressesOf();
    await putRow(s.userId, 'evm', a.evm, 'confirmed');
    linksOpen(s, ownView);
    const once = watchDb(ROWS, 1);
    expect(await json(await ask(s, await lookupBody(s), once.db))).toMatchObject({ known: true, entries: [{ chain: 'evm', address: a.evm }] });
    expect(rowsReads(once.sql)).toBe(2);
    const twice = watchDb(ROWS, 2);
    const out = vi.spyOn(console, 'log');
    const body = await lookupBody(s);
    expect(await json(await ask(s, body, twice.db))).toEqual({ known: false });
    expect(codeOf(out)).toBe('lookup_store_unavailable');
    expect(rowsReads(twice.sql)).toBe(2);
    expect(await lookupsOf(body.sessionPublicKey as number[])).toEqual([]);
  });

  it(`rows read more than ${EARLY_ROWS_MAX_AGE_MS} ms before the chain answered are read again: a record withdrawn while a slow get_identity was out is not answered`, async () => {
    const s = await setup();
    const a = addressesOf();
    await putRow(s.userId, 'evm', a.evm, 'confirmed');
    linksOpen(s, ownView);
    const { db, sql } = watchDb();
    // The chain read is slow: the rows are read meanwhile, then the record is taken out of service before the chain answers.
    s.near.onView = async (method) => {
      if (method !== 'get_identity') return;
      await until(() => rowsReads(sql) > 0);
      await new Promise((r) => setTimeout(r, 50));
      await env.DB.prepare("UPDATE wallet_fingerprints SET state = 'withdrawn', withdrawn_at = ?2 WHERE user_id = ?1").bind(s.userId, Date.now()).run();
      await new Promise((r) => setTimeout(r, EARLY_ROWS_MAX_AGE_MS + 100));
    };
    const out = vi.spyOn(console, 'log');
    expect(await json(await ask(s, await lookupBody(s), db))).toEqual({ known: false });
    expect(codeOf(out)).toBe('lookup_no_record');
    expect(rowsReads(sql)).toBe(2);
  });

  it('an env without directory keys reads no rows at all and answers `{known: false}` as before', async () => {
    const s = await setup();
    await putRow(s.userId, 'evm', addressesOf().evm, 'confirmed');
    linksOpen(s, ownView);
    const { db, sql } = watchDb();
    const out = vi.spyOn(console, 'log');
    const res = await call('/v1/wallets/lookup', { headers: vaultHeaders(s.app), body: await lookupBody(s), env: { DB: db, USER_ID_KEY: undefined } });
    expect(await json(res)).toEqual({ known: false });
    expect(codeOf(out)).toBe('lookup_no_directory');
    expect(rowsReads(sql)).toBe(0);
  });
});

// ---- the confirm route ----

interface ConfirmCase {
  near: Chain;
  spk: number[];
  addresses: Partial<Record<FingerprintChain, string>>;
  /** When both rows went on chain: one fixed time, so rule 3's boundary is exact (not two clock reads apart). */
  onChainAt: number;
}

/**
 * The happy case: the wallet's EVM and Stellar rows `on_chain` (written by another session two hours ago), a later
 * session B (live, used once, opened now) that looked them up.
 */
async function confirmReady(s: Setup, o: { confirmerWrote?: boolean } = {}): Promise<ConfirmCase> {
  const a = addressesOf();
  const spk = spentSession(s.near, s.scope);
  // A row's writer is fixed once it is on chain (the migration's triggers): the case where the confirmer wrote it is
  // made so from the start.
  const writer = o.confirmerWrote ? spk : Array(32).fill(1);
  const onChainAt = Date.now() - 2 * HOUR;
  await putRow(s.userId, 'stellar', a.stellar, 'on_chain', { writer, onChainAt });
  await putRow(s.userId, 'evm', a.evm, 'on_chain', { writer, onChainAt });
  s.near.opened.set(JSON.stringify(spk), Date.now());
  await env.DB.prepare("INSERT INTO wallet_lookups (at, app_id, scope_id, session_pk, user_id, chains) VALUES (?1, ?2, ?5, ?3, ?4, 'stellar,evm')").bind(Date.now(), s.app.id, Uint8Array.from(spk), s.userId, s.scope).run();
  return { near: s.near, spk, addresses: { stellar: a.stellar, evm: a.evm }, onChainAt };
}

function confirmBody(s: Pick<Setup, 'app'>, spk: number[], addresses: Partial<Record<FingerprintChain, string>>, o: { issuedAtMs?: number; signAddresses?: Partial<Record<FingerprintChain, string>>; mutate?: (b: Record<string, unknown>) => void } = {}) {
  const issuedAtMs = o.issuedAtMs ?? Date.now();
  const list = (x: Partial<Record<FingerprintChain, string>>) => (['stellar', 'evm', 'near'] as const).filter((c) => x[c] !== undefined).map((c) => ({ chain: c, address: x[c]! }));
  const b: Record<string, unknown> = { sessionPublicKey: spk, issuedAtMs, addresses: { ...addresses }, signature: trySign(spk, () => walletConfirmMessage(msgCtx(s.app, spk, issuedAtMs), list(o.signAddresses ?? addresses))) };
  o.mutate?.(b);
  return b;
}
const confirm = (s: Pick<Setup, 'app'>, body: Record<string, unknown>) => call('/v1/wallets/fingerprints/confirm', { headers: vaultHeaders(s.app), body });

// Never retried: every refusal here is a security rule, and one that passes on its second try has let a confirm through
// once. Rule 3's boundary is set from the rows' own on-chain time, not from a later clock read (it was off by the
// milliseconds between the two, and flaked).
describe('POST /v1/wallets/fingerprints/confirm', { retry: 0 }, () => {
  it('a later, different, used session that looked the rows up and derived the same addresses confirms them (also for an app that hasn’t opted in, D988)', async () => {
    const s = await setup();
    expect(await env.DB.prepare('SELECT early_addresses FROM apps WHERE id = ?1').bind(s.app.id).first()).toEqual({ early_addresses: 0 });
    const c = await confirmReady(s);
    const res = await confirm(s, confirmBody(s, c.spk, c.addresses));
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ confirmed: ['stellar', 'evm'] });
    const r = await rows(s.userId);
    expect(r.map((x) => x.state)).toEqual(['confirmed', 'confirmed']);
    expect([...new Uint8Array(r[0]!.confirmed_by_pk!)]).toEqual(c.spk);
    // Already confirmed: nothing more to confirm.
    expect(await json(await confirm(s, confirmBody(s, c.spk, c.addresses)))).toEqual({ confirmed: [] });
  });

  it('one chain alone is confirmed alone', async () => {
    const s = await setup();
    const c = await confirmReady(s);
    expect(await json(await confirm(s, confirmBody(s, c.spk, { evm: c.addresses.evm })))).toEqual({ confirmed: ['evm'] });
    expect((await rows(s.userId)).map((x) => x.state)).toEqual(['on_chain', 'confirmed']);
  });

  const refusals: [string, (s: Setup, c: ConfirmCase) => Promise<Record<string, unknown> | void> | Record<string, unknown> | void][] = [
    ['rule 1: a session never used (it derived nothing)', (s, c) => void s.near.sessions.set(JSON.stringify(c.spk), { ...s.near.sessions.get(JSON.stringify(c.spk))!, used: 0 })],
    ['rule 2: the session that wrote the row', () => undefined],
    ['rule 3: a session opened before the row went on chain (plus the margin)', (s, c) => void s.near.opened.set(JSON.stringify(c.spk), c.onChainAt + OPENED_MARGIN_MS - 1)],
    ['rule 3: a session opened exactly the margin after the row went on chain', (s, c) => void s.near.opened.set(JSON.stringify(c.spk), c.onChainAt + OPENED_MARGIN_MS)],
    ['rule 3: a session with no opening time (opened by v1 code)', (s, c) => void s.near.opened.delete(JSON.stringify(c.spk))],
    ['rule 4: no lookup by this session key', async (_s, c) => void (await env.DB.prepare('DELETE FROM wallet_lookups WHERE session_pk = ?1').bind(Uint8Array.from(c.spk)).run())],
    ['rule 4: a lookup that didn’t return this chain', async (_s, c) => void (await env.DB.prepare("UPDATE wallet_lookups SET chains = 'stellar' WHERE session_pk = ?1").bind(Uint8Array.from(c.spk)).run())],
    ['rule 4: a lookup of another wallet', async (_s, c) => void (await env.DB.prepare("UPDATE wallet_lookups SET user_id = 'hu_other' WHERE session_pk = ?1").bind(Uint8Array.from(c.spk)).run())],
    ['rule 5: another address than the row’s', (_s, c) => ({ evm: addressesOf().evm, stellar: c.addresses.stellar })],
  ];
  for (const [what, arrange] of refusals) {
    it(`refuses the whole request: ${what}`, async () => {
      const s = await setup();
      const c = await confirmReady(s, { confirmerWrote: what.startsWith('rule 2') });
      const other = await arrange(s, c);
      const res = await confirm(s, confirmBody(s, c.spk, (other as Partial<Record<FingerprintChain, string>>) ?? c.addresses));
      expect(res.status).toBe(200);
      expect(await json(res)).toEqual({ confirmed: [] });
      expect((await rows(s.userId)).every((r) => r.state === 'on_chain')).toBe(true);
    });
  }

  it('rule 3’s boundary: a session opened one millisecond past the margin confirms', async () => {
    const s = await setup();
    const c = await confirmReady(s);
    s.near.opened.set(JSON.stringify(c.spk), c.onChainAt + OPENED_MARGIN_MS + 1);
    expect(await json(await confirm(s, confirmBody(s, c.spk, c.addresses)))).toEqual({ confirmed: ['stellar', 'evm'] });
  });

  it('confirms nothing with the switch off or on a v4 contract', async () => {
    const s = await setup();
    const c = await confirmReady(s);
    await setSwitch('instant_signin', false);
    expect(await json(await confirm(s, confirmBody(s, c.spk, c.addresses)))).toEqual({ confirmed: [] });
    const v4 = await setup({ v4: true });
    const c4 = await confirmReady(v4);
    expect(await json(await confirm(v4, confirmBody(v4, c4.spk, c4.addresses)))).toEqual({ confirmed: [] });
    expect((await rows(v4.userId)).map((r) => r.state)).toEqual(['on_chain', 'on_chain']);
    expect(v4.near.sent).toEqual([]);
  });

  it('held reports (D986) don’t stop confirms: a held scope or env still confirms the records that aren’t disputed', async () => {
    const s = await setup();
    const c = await confirmReady(s);
    await env.DB.prepare("INSERT INTO fingerprint_holds (scope_id, held_at, request_id) VALUES (?1, ?2, 'r'), ('*', ?2, 'r2')").bind(s.scope, Date.now()).run();
    expect(await json(await confirm(s, confirmBody(s, c.spk, c.addresses)))).toEqual({ confirmed: ['stellar', 'evm'] });
    await env.DB.prepare('DELETE FROM fingerprint_holds').run();
  });

  it(`rule 4 needs a recent lookup: one older than ${LOOKUP_FRESH_MS / 60_000} minutes (an unlock of an old session) confirms nothing`, async () => {
    const s = await setup();
    const c = await confirmReady(s);
    await env.DB.prepare('UPDATE wallet_lookups SET at = ?1 WHERE session_pk = ?2').bind(Date.now() - LOOKUP_FRESH_MS - 1000, Uint8Array.from(c.spk)).run();
    expect(await json(await confirm(s, confirmBody(s, c.spk, c.addresses)))).toEqual({ confirmed: [] });
    expect((await rows(s.userId)).map((r) => r.state)).toEqual(['on_chain', 'on_chain']);
    await env.DB.prepare('UPDATE wallet_lookups SET at = ?1 WHERE session_pk = ?2').bind(Date.now() - LOOKUP_FRESH_MS + 60_000, Uint8Array.from(c.spk)).run();
    expect(await json(await confirm(s, confirmBody(s, c.spk, c.addresses)))).toEqual({ confirmed: ['stellar', 'evm'] });
  });

  it('two confirms at once confirm each chain once; a confirm racing a withdrawal leaves one outcome, never a lost report', { retry: 0 }, async () => {
    const s = await setup();
    const c = await confirmReady(s);
    const [x, y] = await Promise.all([confirm(s, confirmBody(s, c.spk, c.addresses)), confirm(s, confirmBody(s, c.spk, c.addresses))]);
    const both = [(await json(x)).confirmed, (await json(y)).confirmed] as string[][];
    expect(both.flat().sort()).toEqual(['evm', 'stellar']);
    expect((await rows(s.userId)).map((r) => r.state)).toEqual(['confirmed', 'confirmed']);
    // A confirm and a withdrawal of the same row at once: the withdrawal is applied whichever lands first (a lost
    // compare-and-swap reads the row again), so the row always ends `withdrawn`.
    const t = await setup();
    const d = await confirmReady(t);
    const [, w] = await Promise.all([confirm(t, confirmBody(t, d.spk, d.addresses)), withdraw(t, withdrawBody(t, spentSession(t.near, t.scope), 'evm', addressesOf().evm))]);
    expect(w.status).toBe(200);
    expect((await rows(t.userId)).find((r) => r.chain === 'evm')!.state).toBe('withdrawn');
  });

  it('refuses a malformed, stale, non-canonical or mis-signed request, a revoked session, and more than its daily count per key', async () => {
    const s = await setup();
    const c = await confirmReady(s);
    const bad: [string, Record<string, unknown>, number, string][] = [
      ['no chains', confirmBody(s, c.spk, {}), 400, 'bad_request'],
      ['an unknown chain', confirmBody(s, c.spk, c.addresses, { mutate: (b) => ((b.addresses as Record<string, string>).sol = 'x') }), 400, 'bad_request'],
      ['stale', confirmBody(s, c.spk, c.addresses, { issuedAtMs: Date.now() - 6 * 60_000 }), 400, 'stale_confirm'],
      ['a lower-case EVM address', confirmBody(s, c.spk, { evm: c.addresses.evm!.toLowerCase() }), 400, 'bad_request'],
      ['signed over other addresses', confirmBody(s, c.spk, c.addresses, { signAddresses: { evm: c.addresses.evm } }), 401, 'invalid_signature'],
    ];
    for (const [what, body, status, code] of bad) {
      const res = await confirm(s, body);
      expect({ what, status: res.status, code: (await json(res)).code }).toEqual({ what, status, code });
    }
    for (let i = 0; i < CONFIRM_PER_KEY; i++) await confirm(s, confirmBody(s, c.spk, { stellar: addressesOf().stellar }));
    const limited = await confirm(s, confirmBody(s, c.spk, c.addresses));
    expect(limited.status).toBe(429);
    expect((await rows(s.userId)).every((r) => r.state === 'on_chain')).toBe(true);

    const t = await setup();
    const d = await confirmReady(t);
    t.near.sessions.set(JSON.stringify(d.spk), { ...t.near.sessions.get(JSON.stringify(d.spk))!, revoked: true });
    const revoked = await confirm(t, confirmBody(t, d.spk, d.addresses));
    expect(revoked.status).toBeGreaterThanOrEqual(400);
    expect((await rows(t.userId)).every((r) => r.state === 'on_chain')).toBe(true);
  });
});

// ---- withdrawals ----

function withdrawBody(s: Pick<Setup, 'app'>, spk: number[], chain: FingerprintChain, address: string, o: { issuedAtMs?: number; sentToPage?: boolean; shownInWindow?: boolean; mutate?: (b: Record<string, unknown>) => void } = {}) {
  const issuedAtMs = o.issuedAtMs ?? Date.now();
  const w = { chain, address, sentToPage: o.sentToPage ?? false, shownInWindow: o.shownInWindow ?? true };
  const b: Record<string, unknown> = { sessionPublicKey: spk, issuedAtMs, ...w, signature: trySign(spk, () => walletWithdrawMessage(msgCtx(s.app, spk, issuedAtMs), w)) };
  o.mutate?.(b);
  return b;
}
const withdraw = (s: Pick<Setup, 'app'>, body: Record<string, unknown>) => call('/v1/wallets/fingerprints/withdraw', { headers: vaultHeaders(s.app), body });

describe('POST /v1/wallets/fingerprints/withdraw (the vault)', () => {
  it('takes a row whose address differs out of service, logs the withdrawal and raises one alert with no address and no sub', async () => {
    const s = await setup();
    const a = addressesOf();
    await putRow(s.userId, 'evm', a.evm, 'confirmed');
    await putRow(s.userId, 'stellar', a.stellar, 'on_chain');
    await env.DB.prepare('UPDATE apps SET early_addresses = 1 WHERE id = ?1').bind(s.app.id).run();
    const spk = spentSession(s.near, s.scope);
    const mine = addressesOf().evm;
    const res = await withdraw(s, withdrawBody(s, spk, 'evm', mine, { sentToPage: true, shownInWindow: false }));
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ reported: true });
    expect((await rows(s.userId)).map((r) => [r.chain, r.state])).toEqual([
      ['stellar', 'on_chain'],
      ['evm', 'withdrawn'],
    ]);
    const alerts = await events('fingerprint_mismatch', s.scope);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ app_id: s.app.id, org_id: 'org_legacy' });
    const detail = alerts[0]!.detail_json as string;
    expect(JSON.parse(detail)).toEqual({ supportId: null, chain: 'evm', source: 'vault', sentToPage: true, shownInWindow: false, priorState: 'confirmed', requestId: expect.any(String) });
    for (const secret of [a.evm, mine, G_SUB, pathFor(s.scope)]) expect(detail).not.toContain(secret);
    expect((await env.DB.prepare('SELECT held, source FROM fingerprint_withdrawals').all()).results).toEqual([{ held: 0, source: 'vault' }]);
  });

  it('an app that hasn’t opted in (D988): its window’s report is taken; a report claiming `sentToPage` is still applied, with sentToPage read as false and the claim logged (never dropped)', async () => {
    const s = await setup();
    const a = addressesOf();
    await putRow(s.userId, 'evm', a.evm, 'confirmed');
    await putRow(s.userId, 'stellar', a.stellar, 'on_chain');
    const spk = spentSession(s.near, s.scope);
    const lines: string[] = [];
    const spy = vi.spyOn(console, 'warn').mockImplementation((line: unknown) => void lines.push(String(line)));
    // E.g. the app's setting was switched off between the page getting addresses and this report.
    const page = await withdraw(s, withdrawBody(s, spk, 'evm', addressesOf().evm, { sentToPage: true, shownInWindow: true }));
    spy.mockRestore();
    expect(await json(page)).toEqual({ reported: true });
    expect((await rows(s.userId)).map((r) => r.state)).toEqual(['on_chain', 'withdrawn']);
    expect(JSON.parse((await events('fingerprint_mismatch', s.scope))[0]!.detail_json as string)).toMatchObject({ sentToPage: false, shownInWindow: true });
    expect(lines.some((l) => l.includes('sent_to_page_not_opted_in'))).toBe(true);
    // The window's own report (stellar) is taken as from any app.
    const shown = await withdraw(s, withdrawBody(s, spk, 'stellar', addressesOf().stellar, { sentToPage: false, shownInWindow: true }));
    expect(await json(shown)).toEqual({ reported: true });
    expect((await rows(s.userId)).map((r) => r.state)).toEqual(['withdrawn', 'withdrawn']);
  });

  it('item 1a: a failed read of the app’s setting doesn’t drop the report: applied with sentToPage read as false', async () => {
    const s = await setup();
    const a = addressesOf();
    await putRow(s.userId, 'evm', a.evm, 'confirmed');
    await env.DB.prepare('UPDATE apps SET early_addresses = 1 WHERE id = ?1').bind(s.app.id).run();
    const spk = spentSession(s.near, s.scope);
    const prepare = env.DB.prepare.bind(env.DB);
    vi.spyOn(env.DB, 'prepare').mockImplementation((q: string) => (q.startsWith('SELECT early_addresses FROM apps') ? prepare('SELECT * FROM no_such_table') : prepare(q)));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const res = await withdraw(s, withdrawBody(s, spk, 'evm', addressesOf().evm, { sentToPage: true, shownInWindow: false }));
    vi.restoreAllMocks();
    expect([res.status, await json(res)]).toEqual([200, { reported: true }]);
    expect((await rows(s.userId)).map((r) => r.state)).toEqual(['withdrawn']);
    expect(JSON.parse((await events('fingerprint_mismatch', s.scope))[0]!.detail_json as string)).toMatchObject({ sentToPage: false });
  });

  it('M4: a report or a confirm with a bad signature costs no chain read', async () => {
    const s = await setup();
    const spk = spentSession(s.near, s.scope);
    s.near.rpcMethods.length = 0;
    const bad = (b: Record<string, unknown>) => ({ ...b, signature: Array(64).fill(1) });
    expect((await withdraw(s, bad(withdrawBody(s, spk, 'evm', addressesOf().evm)))).status).toBe(401);
    expect((await confirm(s, bad(confirmBody(s, spk, { evm: addressesOf().evm })))).status).toBe(401);
    expect(s.near.rpcMethods).toEqual([]);
  });

  it('a `pending` row is deleted (the next proven record makes it again); the row’s own address, a missing, refused or withdrawn row change nothing (same answer)', async () => {
    const s = await setup();
    const a = addressesOf();
    await putRow(s.userId, 'stellar', a.stellar, 'pending');
    await putRow(s.userId, 'evm', a.evm, 'on_chain');
    await putRow(s.userId, 'near', a.near, 'refused');
    const spk = spentSession(s.near, s.scope);
    expect(await json(await withdraw(s, withdrawBody(s, spk, 'evm', a.evm)))).toEqual({ reported: true });
    expect(await json(await withdraw(s, withdrawBody(s, spk, 'near', addressesOf().near)))).toEqual({ reported: true });
    expect(await json(await withdraw(s, withdrawBody(s, spk, 'stellar', addressesOf().stellar)))).toEqual({ reported: true });
    expect((await rows(s.userId)).map((r) => [r.chain, r.state])).toEqual([
      ['evm', 'on_chain'],
      ['near', 'refused'],
    ]);
    // The pending row's withdrawal is quiet: no alert, and it counts towards no hold.
    expect(await events('fingerprint_mismatch', s.scope)).toEqual([]);
    expect((await env.DB.prepare('SELECT held, counted FROM fingerprint_withdrawals').all()).results).toEqual([{ held: 0, counted: 0 }]);
    // The wallet's next proven record makes the row again (review of PR 246, item 3: it is recoverable).
    const prk = randomPrk();
    await record(s, spentSession(s.near, s.scope), prk);
    expect((await rows(s.userId)).map((r) => [r.chain, r.state])).toEqual([
      ['stellar', 'pending'],
      ['evm', 'on_chain'],
      ['near', 'refused'],
    ]);
    const t = await setup();
    expect(await json(await withdraw(t, withdrawBody(t, spentSession(t.near, t.scope), 'evm', a.evm)))).toEqual({ reported: true });
    expect(await rows(t.userId)).toEqual([]);
  });

  it('while its scope’s reports are held, a `pending` row becomes `disputed` (from pending) instead, for staff to resolve', async () => {
    const s = await setup();
    await putRow(s.userId, 'stellar', addressesOf().stellar, 'pending');
    await env.DB.prepare("INSERT INTO fingerprint_holds (scope_id, held_at, request_id) VALUES (?1, ?2, 'r')").bind(s.scope, Date.now()).run();
    await withdraw(s, withdrawBody(s, spentSession(s.near, s.scope), 'stellar', addressesOf().stellar));
    expect((await rows(s.userId)).map((r) => [r.state, r.prior_state])).toEqual([['disputed', 'pending']]);
    expect((await env.DB.prepare('SELECT held, counted FROM fingerprint_withdrawals').all()).results).toEqual([{ held: 1, counted: 0 }]);
    await env.DB.prepare('DELETE FROM fingerprint_holds').run();
  });

  it(`past ${PENDING_ALERT_MIN} pending withdrawals in a scope in an hour, one alert (level pending), however many more`, async () => {
    const scope = `s${uid()}`;
    for (let i = 0; i < PENDING_ALERT_MIN + 5; i++) {
      const u = `hu_${uid()}`;
      await putRow(u, 'evm', addressesOf().evm, 'pending');
      expect(await applyWithdrawal(env, { userId: u, scopeId: scope, chain: 'evm', address: addressesOf().evm, source: 'vault', app: null, sentToPage: false, shownInWindow: false, requestId: `r${uid()}`, now: Date.now() })).toBe('withdrawn');
    }
    const alerts = await events('fingerprint_mismatch', scope);
    expect(alerts).toHaveLength(1);
    expect(JSON.parse(alerts[0]!.detail_json as string)).toMatchObject({ level: 'pending', pendingWithdrawals: PENDING_ALERT_MIN + 1 });
  });

  it(`per-wallet mismatch alerts stop at ${MISMATCH_ALERTS_PER_SCOPE_HOUR} a scope and hour, then one summary; every withdrawal still leaves its trail line (Support ID, no address)`, async () => {
    const lines: string[] = [];
    for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')));
    const scope = `s${uid()}`;
    const reported: string[] = [];
    for (let i = 0; i < MISMATCH_ALERTS_PER_SCOPE_HOUR + 3; i++) {
      const u = `hu_${uid()}`;
      const a = addressesOf();
      await putRow(u, 'evm', a.evm, 'on_chain');
      const mine = addressesOf().evm;
      reported.push(a.evm, mine);
      // Each wallet counts once towards the hold; lookups keep the scope's threshold above these.
      await env.DB.batch(Array.from({ length: 2 }, (_, k) => env.DB.prepare("INSERT INTO wallet_lookups (at, app_id, scope_id, session_pk, user_id, chains) VALUES (?1, 'app_x', ?2, ?3, ?4, 'evm')").bind(Date.now(), scope, new Uint8Array(32), `hu_look_${i}_${k}_${uid()}`)));
      await env.DB.batch(Array.from({ length: 100 }, (_, k) => env.DB.prepare("INSERT INTO wallet_lookups (at, app_id, scope_id, session_pk, user_id, chains) VALUES (?1, 'app_x', ?2, ?3, ?4, 'evm')").bind(Date.now(), scope, new Uint8Array(32), `hu_bulk_${i}_${k}_${uid()}`)));
      expect(await applyWithdrawal(env, { userId: u, scopeId: scope, chain: 'evm', address: mine, source: 'vault', app: null, sentToPage: false, shownInWindow: false, requestId: `r${uid()}`, now: Date.now() })).toBe('withdrawn');
    }
    const details = (await events('fingerprint_mismatch', scope)).map((e) => JSON.parse(e.detail_json as string) as Record<string, unknown>);
    expect(details.filter((d) => d.level === undefined)).toHaveLength(MISMATCH_ALERTS_PER_SCOPE_HOUR);
    expect(details.filter((d) => d.level === 'summary')).toHaveLength(1);
    const trail = lines.filter((l) => l.includes('"fingerprint_withdrawal_trail"'));
    expect(trail).toHaveLength(MISMATCH_ALERTS_PER_SCOPE_HOUR + 3);
    expect(JSON.parse(trail[0]!)).toMatchObject({ scopeId: scope, chain: 'evm', trail: 'withdrawn', source: 'vault' });
    const text = lines.join('\n');
    for (const address of reported) expect(text).not.toContain(address);
  });

  it('is taken with the switch off (it only takes records out of service)', async () => {
    const s = await setup({ off: true });
    await putRow(s.userId, 'evm', addressesOf().evm, 'confirmed');
    await withdraw(s, withdrawBody(s, spentSession(s.near, s.scope), 'evm', addressesOf().evm));
    expect((await rows(s.userId)).map((r) => r.state)).toEqual(['withdrawn']);
  });

  it('a report on a disputed row is logged and changes nothing', async () => {
    const s = await setup();
    await putRow(s.userId, 'evm', addressesOf().evm, 'disputed', { prior: 'confirmed' });
    await withdraw(s, withdrawBody(s, spentSession(s.near, s.scope), 'evm', addressesOf().evm));
    expect((await rows(s.userId)).map((x) => [x.state, x.prior_state])).toEqual([['disputed', 'confirmed']]);
    expect((await env.DB.prepare('SELECT held, counted FROM fingerprint_withdrawals').all()).results).toEqual([{ held: 1, counted: 0 }]);
    expect(await events('fingerprint_mismatch', s.scope)).toEqual([]);
  });
  it('refuses a malformed, stale, non-canonical or mis-signed report, one without a live session, and more than its daily count per key', async () => {
    const s = await setup();
    const a = addressesOf();
    await putRow(s.userId, 'evm', a.evm, 'on_chain');
    const spk = spentSession(s.near, s.scope);
    const other = addressesOf().evm;
    const cases: [string, Record<string, unknown>, number, string][] = [
      ['an extra field', withdrawBody(s, spk, 'evm', other, { mutate: (b) => (b.path = 'x') }), 400, 'bad_request'],
      ['an unknown chain', withdrawBody(s, spk, 'evm', other, { mutate: (b) => (b.chain = 'sol') }), 400, 'bad_request'],
      ['a non-boolean flag', withdrawBody(s, spk, 'evm', other, { mutate: (b) => (b.sentToPage = 1) }), 400, 'bad_request'],
      ['stale', withdrawBody(s, spk, 'evm', other, { issuedAtMs: Date.now() - 6 * 60_000 }), 400, 'stale_report'],
      ['a lower-case EVM address', withdrawBody(s, spk, 'evm', other.toLowerCase()), 400, 'bad_request'],
      ['flags changed after signing', withdrawBody(s, spk, 'evm', other, { mutate: (b) => (b.sentToPage = true) }), 401, 'invalid_signature'],
      ['the address changed after signing', withdrawBody(s, spk, 'evm', other, { mutate: (b) => (b.address = addressesOf().evm) }), 401, 'invalid_signature'],
    ];
    for (const [what, body, status, code] of cases) {
      const res = await withdraw(s, body);
      expect({ what, status: res.status, code: (await json(res)).code }).toEqual({ what, status, code });
    }
    const nobody = (await import('./helpers.ts')).newSessionKey();
    expect((await withdraw(s, withdrawBody(s, nobody, 'evm', other))).status).toBeGreaterThanOrEqual(400);
    expect((await rows(s.userId)).map((r) => r.state)).toEqual(['on_chain']);
    const spam = spentSession(s.near, s.scope);
    for (let i = 0; i < WITHDRAW_PER_KEY; i++) await withdraw(s, withdrawBody(s, spam, 'evm', a.evm));
    expect((await withdraw(s, withdrawBody(s, spam, 'evm', other))).status).toBe(429);
    expect((await rows(s.userId)).map((r) => r.state)).toEqual(['on_chain']);
  });
});

/** A Passport Home identity (as home-mismatch.test.ts): a fresh Home key, a token naming it, one signature a request. */
function homeIdentity(near: Chain, shared: string, sub = `${Date.now()}${Math.floor(Math.random() * 1e6)}`) {
  let counter = 0;
  const kp = KeyPair.fromRandom('ed25519');
  const pub = Uint8Array.from(kp.getPublicKey().data);
  return {
    sub,
    async send(body: unknown, raw?: string): Promise<Response> {
      const expiresAtMs = Date.now() + 15 * 60_000;
      const salt = crypto.getRandomValues(new Uint8Array(32));
      const nonce = homeNonce({ signer: env.SIGNER_ACCOUNT, homePublicKey: pub, expiresAtMs, salt });
      const jwt = await google.sign({ iss: GOOGLE_ISS, aud: shared, sub, nonce, exp: Math.floor(Date.now() / 1000) + 3600 });
      const text = raw ?? JSON.stringify(body);
      const c = ++counter;
      const sig = kp.sign(homeMessage({ signer: env.SIGNER_ACCOUNT, counter: c, method: 'POST', path: HOME_FINGERPRINT_WITHDRAW_ENDPOINT, body: new TextEncoder().encode(text) })).signature;
      void near;
      return call(HOME_FINGERPRINT_WITHDRAW_ENDPOINT, {
        method: 'POST',
        headers: { 'x-hana-home': encodeHomeIdentity({ jwt, key: pub, expiresAtMs, salt, counter: c, sig: Uint8Array.from(sig) }), origin: AUTH, 'content-type': 'application/json' },
        rawBody: text,
      });
    },
  };
}

// ---- the hold rules (D986, refining decision 19: withdraw.ts) ----

describe('held reports (D986): per record, per scope past its threshold; the env switched off only on the traffic-scaled spike rule', () => {
  // The held alert's id is per hour (and scope): earlier tests' alerts would be taken for this one's.
  beforeEach(() => env.DB.prepare("DELETE FROM security_events WHERE kind = 'fingerprint_withdrawals_held'").run());
  const NOW = () => Date.now();
  /**
   * A wallet of `scope` (a made-up internal id) with records on all three chains. Its records went on chain two days ago
   * (a returning person's, old enough for the spike rule) unless `onChainAt` says otherwise.
   */
  async function wallet(scope: string, state: 'on_chain' | 'confirmed' | 'pending' = 'on_chain', onChainAt = Date.now() - 2 * SPIKE_RECORD_AGE_MS): Promise<string> {
    const userId = `hu_${uid()}`;
    const a = addressesOf();
    for (const c of ['stellar', 'evm', 'near'] as const) await putRow(userId, c, a[c], state, { onChainAt });
    return userId;
  }
  /** A wallet whose records went on chain an hour ago (younger than SPIKE_RECORD_AGE_MS). */
  const youngWallet = (scope: string) => wallet(scope, 'on_chain', Date.now() - HOUR);
  const spikeFlags = async (scopeId: string) => (await env.DB.prepare('SELECT counted, spike_counted FROM fingerprint_withdrawals WHERE scope_id = ?1 ORDER BY id').bind(scopeId).all<{ counted: number; spike_counted: number }>()).results;
  const report = (scopeId: string, userId: string, chain: FingerprintChain = 'evm', source: 'vault' | 'home' = 'vault') =>
    applyWithdrawal(env, { userId, scopeId, chain, address: addressesOf()[chain], source, app: null, sentToPage: false, shownInWindow: false, requestId: `r${uid()}`, now: NOW() });
  /**
   * `wallets` distinct wallets looked up in `scope` in the hour, `each` lookups apiece (only distinct wallets count), each
   * answered with an established record unless `chains` is '' (a lookup that found nothing, which never counts: A1).
   */
  const lookups = async (scopeId: string, wallets: number | string[], each = 1, chains = 'evm') => {
    const ids = typeof wallets === 'number' ? Array.from({ length: wallets }, () => `hu_${uid()}`) : wallets;
    const stmts = ids.flatMap((u) => Array.from({ length: each }, () => env.DB.prepare("INSERT INTO wallet_lookups (at, app_id, scope_id, session_pk, user_id, chains) VALUES (?1, 'app_x', ?2, ?3, ?4, ?5)").bind(NOW() - 60_000, scopeId, new Uint8Array(32), u, chains)));
    for (let i = 0; i < stmts.length; i += 500) await env.DB.batch(stmts.slice(i, i + 500));
  };
  const holds = async () => (await env.DB.prepare('SELECT scope_id FROM fingerprint_holds ORDER BY scope_id').all<{ scope_id: string }>()).results.map((r) => r.scope_id);
  const heldAlerts = async () => (await events('fingerprint_withdrawals_held')).map((e) => JSON.parse(e.detail_json as string) as Record<string, unknown>);
  const stateOf = async (userId: string, chain: FingerprintChain = 'evm') => (await rows(userId)).find((r) => r.chain === chain)?.state;

  it('the numbers: a scope holds past max(5, 1% of its wallets looked up); a spike scope has ≥ 50 wallets looked up, ≥ 2 counted and ≥ 10%; three switch the env off; two held scopes hold all', () => {
    expect([HOLD_SCOPE_MIN, HOLD_SHARE, SPIKE_FLOOR, SPIKE_MIN_WALLETS, SPIKE_SHARE, SPIKE_SCOPES, HOLD_ALL_SCOPES]).toEqual([5, 0.01, 50, 2, 0.1, 3, 2]);
    // The spike rule counts only reports on records on chain for a day (the Tech Lead's decision of 2026-12-09).
    expect(SPIKE_RECORD_AGE_MS).toBe(24 * HOUR);
    expect([holdThreshold(0), holdThreshold(599), holdThreshold(600)]).toEqual([5, 5, 6]);
    expect([isSpikeScope(49, 49), isSpikeScope(50, 4), isSpikeScope(50, 5), isSpikeScope(1000, 99), isSpikeScope(1000, 100), isSpikeScope(10, 1)]).toEqual([false, false, true, false, true, false]);
  });

  it('abuse: one person can’t trip anything with their own pending rows, nor by reporting their own wallet again and again', async () => {
    await setSwitch('instant_signin', true);
    const scope = `s${uid()}`;
    for (let i = 0; i < 20; i++) {
      const u = await wallet(scope, 'pending');
      for (const c of ['stellar', 'evm', 'near'] as const) expect(await report(scope, u, c)).toBe('withdrawn');
    }
    const mine = await wallet(scope);
    for (const c of ['stellar', 'evm', 'near'] as const) expect(await report(scope, mine, c)).toBe('withdrawn');
    expect(await holds()).toEqual([]);
    expect(await switchValue()).toBe(1);
    expect(await heldAlerts()).toEqual([]);
    expect((await env.DB.prepare('SELECT COUNT(DISTINCT user_id) AS n FROM fingerprint_withdrawals WHERE counted = 1').first<{ n: number }>())!.n).toBe(1);
  });

  it(`a scope: past ${HOLD_SCOPE_MIN} wallets its reports are held (each later one disputes only its own record), one alert; its other records keep being looked up and confirmed; the env stays on`, async () => {
    const s = await setup();
    const scope = s.scope;
    const other = `s${uid()}`;
    // A bystander in the scope with a confirmed record.
    const bystander = addressesOf();
    await putRow(s.userId, 'evm', bystander.evm, 'confirmed');
    for (let i = 0; i < HOLD_SCOPE_MIN; i++) expect(await report(scope, await wallet(scope))).toBe('withdrawn');
    expect(await holds()).toEqual([]);
    const sixth = await wallet(scope, 'confirmed');
    expect(await report(scope, sixth)).toBe('disputed');
    expect((await rows(sixth)).find((r) => r.chain === 'evm')).toMatchObject({ state: 'disputed', prior_state: 'confirmed' });
    // Only that one record: its other chains are untouched.
    expect(await stateOf(sixth, 'stellar')).toBe('confirmed');
    expect(await holds()).toEqual([scope]);
    expect(await switchValue()).toBe(1);
    const alerts = await heldAlerts();
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ level: 'scope', scopeWallets: HOLD_SCOPE_MIN + 1, scopeThreshold: HOLD_SCOPE_MIN, switchedOff: false });
    const audit = await env.DB.prepare("SELECT name, value, actor, reason FROM env_setting_changes WHERE name = 'withdrawal_hold' ORDER BY seq DESC LIMIT 1").first<Record<string, unknown>>();
    expect(audit).toMatchObject({ name: 'withdrawal_hold', value: 1, actor: 'api' });
    // Later reports in the held scope: disputed, the same one alert; another scope: withdrawn as usual.
    expect(await report(scope, await wallet(scope))).toBe('disputed');
    expect(await heldAlerts()).toHaveLength(1);
    expect(await report(other, await wallet(other))).toBe('withdrawn');
    // The bystander's lookup still answers in the held scope.
    expect(await json(await lookup(s, await lookupBody(s)))).toMatchObject({ known: true, entries: [{ chain: 'evm', address: bystander.evm, state: 'confirmed' }] });
  });

  it('the scope’s threshold scales with distinct wallets looked up, never with raw lookups', async () => {
    await setSwitch('instant_signin', true);
    const busy = `s${uid()}`;
    await lookups(busy, 600);
    for (let i = 0; i < 6; i++) expect(await report(busy, await wallet(busy))).toBe('withdrawn');
    expect(await report(busy, await wallet(busy))).toBe('disputed');
    // 600 lookups by 20 wallets: still the minimum, 5.
    const inflated = `s${uid()}`;
    await lookups(inflated, 20, 30);
    for (let i = 0; i < 5; i++) expect(await report(inflated, await wallet(inflated))).toBe('withdrawn');
    expect(await report(inflated, await wallet(inflated))).toBe('disputed');
  });

  it('abuse that can’t switch the env off, each only disputing its own records: one account in 11 scopes; 4 accounts in 3 scopes; 6 accounts in 3 quiet scopes (with their lookups inflated to the budget)', async () => {
    await setSwitch('instant_signin', true);
    // One account with a wallet in each of 11 scopes (Home's route takes any scope): one wallet a scope, nothing held.
    for (let i = 0; i < 11; i++) {
      const scope = `s${uid()}`;
      const u = await wallet(scope);
      await lookups(scope, [u], 30);
      expect(await report(scope, u, 'evm', 'home')).toBe('withdrawn');
    }
    expect(await holds()).toEqual([]);
    // Four accounts in three scopes: 4 wallets a scope, each below the scope's threshold and no scope busy.
    for (let i = 0; i < 3; i++) {
      const scope = `s${uid()}`;
      const us = [await wallet(scope), await wallet(scope), await wallet(scope), await wallet(scope)];
      await lookups(scope, us, 30);
      for (const u of us) expect(await report(scope, u)).toBe('withdrawn');
    }
    expect(await holds()).toEqual([]);
    // Six accounts in three quiet scopes, each looking up 30 times an hour (LOOKUP_IDENTITY_PER_HOUR): the 6th report in
    // the first two is held (one scope alert each); two scopes held hold every scope's reports (A4: one `all_scopes`
    // alert, nothing switched off), so all six in the third are disputed. 6 wallets looked up is no spike: the env stays on.
    const quiet = [`s${uid()}`, `s${uid()}`, `s${uid()}`];
    const bystanders: string[] = [];
    for (const [k, scope] of quiet.entries()) {
      const b = await wallet(scope, 'confirmed');
      bystanders.push(b);
      const us: string[] = [];
      for (let i = 0; i < 6; i++) us.push(await wallet(scope));
      await lookups(scope, us, 30);
      for (let i = 0; i < 6; i++) expect(await report(scope, us[i]!)).toBe(k < 2 && i < 5 ? 'withdrawn' : 'disputed');
    }
    // The third scope's reports still count, so it crosses its own threshold too (its own alert).
    expect((await holds()).sort()).toEqual([ENV_HOLD, ...quiet].sort());
    expect(await switchValue()).toBe(1);
    expect((await heldAlerts()).map((a) => a.level)).toEqual(['scope', 'scope', 'all_scopes', 'scope']);
    for (const b of bystanders) expect((await rows(b)).map((r) => r.state)).toEqual(['confirmed', 'confirmed', 'confirmed']);
  });

  it('a faulty release across three busy scopes (≥ 50 wallets looked up, ≥ 10% reporting) on returning people’s records (on chain over a day) switches the env off and holds every scope’s reports', async () => {
    await setSwitch('instant_signin', true);
    const [a, b, c, d] = [`s${uid()}`, `s${uid()}`, `s${uid()}`, `s${uid()}`];
    for (const scope of [a, b, c]) await lookups(scope, 60);
    for (const scope of [a, b]) for (let i = 0; i < 6; i++) await report(scope, await wallet(scope));
    expect(await switchValue()).toBe(1);
    // The third busy scope reaches 6 of 60: the third spike scope.
    for (let i = 0; i < 5; i++) await report(c, await wallet(c));
    expect(await switchValue()).toBe(1);
    expect(await report(c, await wallet(c), 'stellar', 'home')).toBe('disputed');
    expect(await holds()).toContain(ENV_HOLD);
    expect(await switchValue()).toBe(0);
    const env_ = (await heldAlerts()).filter((x) => x.level === 'environment');
    expect(env_).toHaveLength(1);
    expect(env_[0]).toMatchObject({ switchedOff: true, spikeScopes: 3, source: 'home' });
    // Every scope's reports are held now.
    expect(await report(d, await wallet(d))).toBe('disputed');
  });

  it('spike rule age (2026-12-09): a report on a record on chain 23 h 59 m doesn’t count towards a spike; one on chain exactly 24 h does', { retry: 0 }, async () => {
    await setSwitch('instant_signin', true);
    // A fixed clock: every report of this test is made at T, and the records' ages are measured from it.
    const T = Date.now();
    const at = (scopeId: string, userId: string, chain: FingerprintChain = 'evm') =>
      applyWithdrawal(env, { userId, scopeId, chain, address: addressesOf()[chain], source: 'vault', app: null, sentToPage: false, shownInWindow: false, requestId: `r${uid()}`, now: T });
    const [a, b, c] = [`s${uid()}`, `s${uid()}`, `s${uid()}`];
    for (const scope of [a, b, c]) await lookups(scope, 60);
    // Two spike scopes: six reports each on day-old records.
    for (const scope of [a, b]) for (let i = 0; i < 6; i++) await at(scope, await wallet(scope, 'on_chain', T - SPIKE_RECORD_AGE_MS));
    // The third: five day-old reports (5 of 60 is under 10%), then one on a record a minute short of a day: it counts
    // towards the scope's hold (disputed) but not towards a spike, so the env stays on.
    for (let i = 0; i < 5; i++) await at(c, await wallet(c, 'on_chain', T - SPIKE_RECORD_AGE_MS));
    expect(await at(c, await wallet(c, 'on_chain', T - SPIKE_RECORD_AGE_MS + 60_000))).toBe('disputed');
    expect((await spikeFlags(c)).at(-1)).toEqual({ counted: 1, spike_counted: 0 });
    expect(await switchValue()).toBe(1);
    expect((await heldAlerts()).filter((x) => x.level === 'environment')).toEqual([]);
    // One on a record exactly a day old: the sixth spike-counted wallet of 60, the third spike scope: switched off.
    expect(await at(c, await wallet(c, 'on_chain', T - SPIKE_RECORD_AGE_MS))).toBe('disputed');
    expect((await spikeFlags(c)).at(-1)).toEqual({ counted: 1, spike_counted: 1 });
    expect(await switchValue()).toBe(0);
    const env_ = (await heldAlerts()).filter((x) => x.level === 'environment');
    expect(env_).toHaveLength(1);
    expect(env_[0]).toMatchObject({ switchedOff: true, spikeScopes: 3, scopeWallets: 7, scopeSpikeWallets: 6 });
  });

  it('the reviewer’s attack (150 wallets, records under a day old, three scopes) no longer switches the env off, but still holds and alerts as before; the same is the rule’s blind spot: in the first day after an env’s first records, nothing counts towards a switch-off', { retry: 0 }, async () => {
    await setSwitch('instant_signin', true);
    const scopes = [`s${uid()}`, `s${uid()}`, `s${uid()}`];
    const bystanders: string[] = [];
    for (const scope of scopes) {
      // 50 wallets made this hour, all looked up (the spike rule's floor), then six of them report (12%: over 10%).
      const us: string[] = [];
      for (let i = 0; i < SPIKE_FLOOR; i++) us.push(await youngWallet(scope));
      await lookups(scope, us);
      bystanders.push(await wallet(scope, 'confirmed'));
      for (let i = 0; i < 6; i++) await report(scope, us[i]!);
    }
    // Every report counted towards the holds, none towards a spike.
    for (const scope of scopes) expect((await spikeFlags(scope)).every((f) => f.counted === 1 && f.spike_counted === 0)).toBe(true);
    // The holds and alerts as before: each scope held at its sixth report, two held scopes hold every scope's.
    expect((await holds()).sort()).toEqual([ENV_HOLD, ...scopes].sort());
    expect((await heldAlerts()).map((a) => a.level)).toEqual(['scope', 'scope', 'all_scopes', 'scope']);
    // Not switched off, and no spike scope seen.
    expect(await switchValue()).toBe(1);
    expect((await heldAlerts()).every((a) => a.spikeScopes === 0 && a.switchedOff === false)).toBe(true);
    for (const b of bystanders) expect((await rows(b)).map((r) => r.state)).toEqual(['confirmed', 'confirmed', 'confirmed']);
  });

  it('a pending record or a report on a disputed one is never spike-counted, whatever its age', { retry: 0 }, async () => {
    const scope = `s${uid()}`;
    expect(await report(scope, await wallet(scope, 'pending'))).toBe('withdrawn');
    const d = `hu_${uid()}`;
    await putRow(d, 'evm', addressesOf().evm, 'disputed', { onChainAt: Date.now() - 2 * SPIKE_RECORD_AGE_MS });
    expect(await report(scope, d)).toBe('counted');
    expect(await spikeFlags(scope)).toEqual([
      { counted: 0, spike_counted: 0 },
      { counted: 0, spike_counted: 0 },
    ]);
  });

  // The staff side of `instant-signin:on` / `release` (scripts/lib/admin-instant-signin.ts), as one transaction: every
  // hold gone, the release remembered, the switch on.
  const staffOn = (at: number) =>
    env.DB.batch([
      env.DB.prepare('DELETE FROM fingerprint_holds'),
      env.DB.prepare("INSERT INTO fingerprint_hold_releases (scope_id, released_at) VALUES ('*', ?1) ON CONFLICT (scope_id) DO UPDATE SET released_at = excluded.released_at").bind(at),
      env.DB.prepare("INSERT INTO env_settings (name, value, changed_at, changed_by) VALUES ('instant_signin', 1, ?1, 'cli:test') ON CONFLICT (name) DO UPDATE SET value = 1").bind(at),
    ]);

  it('M1: switched on again within the hour, the reports from before it are set aside: one more report trips nothing; a real new spike trips again and alerts again in the same hour', { retry: 0 }, async () => {
    await setSwitch('instant_signin', true);
    const busy = [`s${uid()}`, `s${uid()}`, `s${uid()}`];
    for (const scope of busy) await lookups(scope, 60);
    for (const scope of busy) for (let i = 0; i < 6; i++) await report(scope, await wallet(scope));
    expect(await switchValue()).toBe(0);
    expect((await heldAlerts()).filter((a) => a.level === 'environment')).toHaveLength(1);
    // Staff resolve and switch on, within the same hour.
    await staffOn(Date.now() - 1);
    clearInstantSigninCache();
    expect(await switchValue()).toBe(1);
    // One report afterwards: the 18 before the release don't count, so nothing is held and the env stays on.
    expect(await report(busy[0]!, await wallet(busy[0]!))).toBe('withdrawn');
    expect(await holds()).toEqual([]);
    expect(await switchValue()).toBe(1);
    // A real new spike after the release trips the rule again, and its alert is a new one (named by the hold's time).
    for (const scope of busy) for (let i = 0; i < 6; i++) await report(scope, await wallet(scope));
    expect(await switchValue()).toBe(0);
    expect((await heldAlerts()).filter((a) => a.level === 'environment')).toHaveLength(2);
  });

  it('M1: a scope’s own release sets aside only its own earlier reports', { retry: 0 }, async () => {
    await setSwitch('instant_signin', true);
    const [a, b] = [`s${uid()}`, `s${uid()}`];
    for (const scope of [a, b]) for (let i = 0; i < HOLD_SCOPE_MIN; i++) expect(await report(scope, await wallet(scope))).toBe('withdrawn');
    // Staff release scope a (as `instant-signin:release a` does): its five reports no longer count; b's still do.
    await env.DB.prepare('INSERT INTO fingerprint_hold_releases (scope_id, released_at) VALUES (?1, ?2)').bind(a, Date.now() - 1).run();
    for (let i = 0; i < HOLD_SCOPE_MIN; i++) expect(await report(a, await wallet(a))).toBe('withdrawn');
    expect(await report(b, await wallet(b))).toBe('disputed');
    expect(await holds()).toEqual([b]);
    // The scope's alert is named by its hold's time: released and held again, it alerts again.
    await env.DB.batch([env.DB.prepare('DELETE FROM fingerprint_holds WHERE scope_id = ?1').bind(b), env.DB.prepare('INSERT INTO fingerprint_hold_releases (scope_id, released_at) VALUES (?1, ?2)').bind(b, Date.now() - 1)]);
    for (let i = 0; i < HOLD_SCOPE_MIN; i++) expect(await report(b, await wallet(b))).toBe('withdrawn');
    await new Promise((resolve) => setTimeout(resolve, 2));
    expect(await report(b, await wallet(b))).toBe('disputed');
    expect((await heldAlerts()).filter((x) => x.level === 'scope')).toHaveLength(2);
  });

  it('L6: the env-wide alerts carry no app or organisation; a scope’s alert keeps them', { retry: 0 }, async () => {
    await setSwitch('instant_signin', true);
    const busy = [`s${uid()}`, `s${uid()}`, `s${uid()}`];
    for (const scope of busy) await lookups(scope, 60);
    const app = { id: `app_${uid()}`, org_id: `org_${uid()}` };
    for (const scope of busy)
      for (let i = 0; i < 6; i++)
        await applyWithdrawal(env, { userId: await wallet(scope), scopeId: scope, chain: 'evm', address: addressesOf().evm, source: 'vault', app, sentToPage: false, shownInWindow: false, requestId: `r${uid()}`, now: NOW() });
    const all = (await env.DB.prepare("SELECT org_id, app_id, detail_json FROM security_events WHERE kind = 'fingerprint_withdrawals_held'").all<{ org_id: string | null; app_id: string | null; detail_json: string }>()).results;
    const levels = all.map((r) => [JSON.parse(r.detail_json).level as string, r.org_id, r.app_id]);
    expect(levels.filter(([l]) => l === 'environment')).toEqual([['environment', null, null]]);
    expect(levels.filter(([l]) => l === 'all_scopes').every(([, o, a]) => o === null && a === null)).toBe(true);
    expect(levels.filter(([l]) => l === 'scope').every(([, o, a]) => o === app.org_id && a === app.id)).toBe(true);
  });

  it('L3: a withdrawn pending record leaves its address for the write; a report lost to changes three times is logged as an error', { retry: 0 }, async () => {
    const scope = `s${uid()}`;
    const u = await wallet(scope, 'pending');
    const before = (await rows(u)).find((r) => r.chain === 'evm')!;
    expect(await report(scope, u)).toBe('withdrawn');
    expect(await env.DB.prepare("SELECT address FROM fingerprint_pending_withdrawn WHERE user_id = ?1 AND chain = 'evm'").bind(u).first()).toEqual({ address: before.address });
    // Lost to concurrent changes MAX_ATTEMPTS times (each compare-and-swap changing nothing): 'none', and an error log.
    const v = await wallet(scope, 'on_chain');
    const logged: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((line: unknown) => void logged.push(String(line)));
    const realBatch = env.DB.batch.bind(env.DB);
    let raced = 0;
    vi.spyOn(env.DB, 'batch').mockImplementation(async (stmts) => {
      // The established path's batch (five statements): as if another change had won the row each time.
      if (stmts.length === 5) {
        raced++;
        return stmts.map(() => ({ success: true, results: [], meta: { changes: 0 } })) as never;
      }
      return realBatch(stmts);
    });
    expect(await report(scope, v)).toBe('none');
    vi.restoreAllMocks();
    expect(raced).toBe(MAX_ATTEMPTS);
    expect(logged.some((l) => l.includes('"code":"withdrawal_lost"'))).toBe(true);
    expect(await stateOf(v)).toBe('on_chain');
  });

  it('one or two busy spike scopes hold their own reports, never the env', async () => {
    await setSwitch('instant_signin', true);
    const [a, b] = [`s${uid()}`, `s${uid()}`];
    for (const scope of [a, b]) {
      await lookups(scope, 100);
      for (let i = 0; i < 20; i++) await report(scope, await wallet(scope));
    }
    // Two held scopes hold every scope's reports (A4), still without switching off.
    expect((await holds()).sort()).toEqual([ENV_HOLD, a, b].sort());
    expect(await switchValue()).toBe(1);
  });

  it(`lookups that found no record never move a threshold (A1): 45 throwaway accounts' lookups plus 5 reporting wallets in each of 3 quiet scopes trip nothing`, async () => {
    await setSwitch('instant_signin', true);
    for (let k = 0; k < 3; k++) {
      const scope = `s${uid()}`;
      // 45 accounts that only looked up (no record), 1000 more in another form: never counted.
      await lookups(scope, 45, 1, '');
      const us: string[] = [];
      for (let i = 0; i < 5; i++) us.push(await wallet(scope));
      await lookups(scope, us);
      for (const u of us) expect(await report(scope, u)).toBe('withdrawn');
    }
    expect(await holds()).toEqual([]);
    expect(await switchValue()).toBe(1);
    expect(await heldAlerts()).toEqual([]);
    // Nor do they raise a scope's threshold (hiding a faulty release): 1000 no-record lookups, the 6th report is held.
    const busy = `s${uid()}`;
    await lookups(busy, 1000, 1, '');
    for (let i = 0; i < 5; i++) expect(await report(busy, await wallet(busy))).toBe('withdrawn');
    expect(await report(busy, await wallet(busy))).toBe('disputed');
  });

  it('reports held in two scopes within the hour hold every scope’s reports (A4): one alert, nothing switched off, everyone else’s records untouched; the attacker only disputes their own', async () => {
    await setSwitch('instant_signin', true);
    const [a, b, c] = [`s${uid()}`, `s${uid()}`, `s${uid()}`];
    const bystander = await wallet(c, 'confirmed');
    for (const scope of [a, b]) for (let i = 0; i < 6; i++) await report(scope, await wallet(scope));
    expect((await holds()).sort()).toEqual([ENV_HOLD, a, b].sort());
    expect(await switchValue()).toBe(1);
    const all = (await heldAlerts()).filter((x) => x.level === 'all_scopes');
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ switchedOff: false });
    // A report in a third scope now disputes only its own record; the bystander's records there stay confirmed.
    const reporter = await wallet(c);
    expect(await report(c, reporter)).toBe('disputed');
    expect(await stateOf(reporter, 'stellar')).toBe('on_chain');
    expect((await rows(bystander)).map((r) => r.state)).toEqual(['confirmed', 'confirmed', 'confirmed']);
    expect((await heldAlerts()).filter((x) => x.level === 'all_scopes')).toHaveLength(1);
    // A pending row reported now is disputed too (held), never deleted.
    const p = await wallet(c, 'pending');
    expect(await report(c, p)).toBe('disputed');
  });

  it('a failed hold write is logged at error level; the report is still disputed (A3)', async () => {
    await setSwitch('instant_signin', true);
    const lines: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...x: unknown[]) => void lines.push(x.map(String).join(' ')));
    const scope = `s${uid()}`;
    for (let i = 0; i < 5; i++) await report(scope, await wallet(scope));
    const u = await wallet(scope);
    const real = env.DB;
    const failing = new Proxy(real, {
      get(t, k) {
        if (k === 'batch')
          return async (stmts: D1PreparedStatement[]) => {
            const text = stmts.map((x) => String((x as unknown as { statement?: string }).statement ?? '')).join(' ');
            if (/fingerprint_holds \(scope_id, held_at/u.test(text)) throw new Error('D1_ERROR: boom');
            return t.batch(stmts);
          };
        const v = Reflect.get(t, k) as unknown;
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
      },
    });
    expect(await applyWithdrawal({ ...env, DB: failing as D1Database }, { userId: u, scopeId: scope, chain: 'evm', address: addressesOf().evm, source: 'vault', app: null, sentToPage: false, shownInWindow: false, requestId: `r${uid()}`, now: NOW() })).toBe('disputed');
    expect(lines.some((l) => l.includes('instant_signin_hold_failed'))).toBe(true);
  });

  it('count and decide are one step: twenty reports at once in a scope withdraw at most the threshold, the rest are disputed', { retry: 0 }, async () => {
    await setSwitch('instant_signin', true);
    const scope = `s${uid()}`;
    const us = await Promise.all(Array.from({ length: 20 }, () => wallet(scope)));
    const outcomes = await Promise.all(us.map((u) => report(scope, u)));
    expect(outcomes.filter((o) => o === 'withdrawn').length).toBeLessThanOrEqual(HOLD_SCOPE_MIN);
    expect(outcomes.filter((o) => o === 'withdrawn').length + outcomes.filter((o) => o === 'disputed').length).toBe(20);
    const states = await Promise.all(us.map((u) => stateOf(u)));
    expect(states.filter((x) => x === 'withdrawn').length).toBeLessThanOrEqual(HOLD_SCOPE_MIN);
    expect(states.filter((x) => x === 'disputed')).toHaveLength(20 - states.filter((x) => x === 'withdrawn').length);
    // Every counted log row belongs to a row that moved.
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM fingerprint_withdrawals WHERE scope_id = ?1 AND counted = 1').bind(scope).first<{ n: number }>())!.n).toBe(20);
    expect(await heldAlerts()).toHaveLength(1);
  });

  it('setHold writes its audit line once; sets a scope’s and the env’s', async () => {
    const scope = `s${uid()}`;
    expect(await setHold(env, scope, Date.now(), `r${uid()}`, 'test')).toBe(true);
    expect(await setHold(env, scope, Date.now(), `r${uid()}`, 'test')).toBe(false);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM env_setting_changes WHERE name = 'withdrawal_hold' AND reason LIKE ?1").bind(`scope ${scope}:%`).first<{ n: number }>())!.n).toBe(1);
    const held = async () => (await env.DB.prepare('SELECT scope_id FROM fingerprint_holds WHERE scope_id IN (?1, ?2)').bind(scope, ENV_HOLD).all<{ scope_id: string }>()).results.map((r) => r.scope_id).sort();
    expect(await held()).toEqual([scope]);
    expect(await setHold(env, ENV_HOLD, Date.now(), `r${uid()}`, 'test')).toBe(true);
    expect(await held()).toEqual([ENV_HOLD, scope].sort());
  });
});

describe('POST /v1/home/fingerprint-withdraw (Passport Home)', () => {
  const SHARED = 'shared-client.apps.googleusercontent.com';
  async function homeSetup() {
    const scope = `s${uid()}`;
    const near = chain({}, { shared: [SHARED], fingerprints: true });
    near.exit = [];
    void HOME_EMAIL_AUDIENCE;
    const me = homeIdentity(near, SHARED);
    return { scope, near, me, userId: await walletOf(scope, me.sub) };
  }

  it('withdraws the row of the chain whose address differs from the one Home derived, with the same effect as the vault’s', async () => {
    const h = await homeSetup();
    const a = addressesOf();
    await putRow(h.userId, 'stellar', a.stellar, 'confirmed');
    await putRow(h.userId, 'evm', a.evm, 'confirmed');
    const res = await h.me.send({ scopeId: h.scope, chain: 'stellar', address: addressesOf().stellar });
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe(AUTH);
    expect(await json(res)).toEqual({ reported: true });
    expect((await rows(h.userId)).map((r) => r.state)).toEqual(['withdrawn', 'confirmed']);
    const alerts = await events('fingerprint_mismatch', h.scope);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ app_id: null, org_id: null });
    expect(JSON.parse(alerts[0]!.detail_json as string)).toMatchObject({ chain: 'stellar', source: 'home', sentToPage: false, shownInWindow: false });

    // With the wallet's directory row (as every recorded wallet has), the alert carries its Support ID.
    await env.DB.prepare("INSERT INTO end_users (user_id, token_sub, support_code, scope_id, created_at, last_seen_at) VALUES (?1, 'u1_aaaaaaaaaaaaaaaaaaaaaa', 'ABCDEFGH', ?2, 1, 1)").bind(h.userId, h.scope).run();
    await h.me.send({ scopeId: h.scope, chain: 'evm', address: addressesOf().evm });
    const evm = (await events('fingerprint_mismatch', h.scope)).find((e) => (e.detail_json as string).includes('"evm"'))!;
    expect(JSON.parse(evm.detail_json as string).supportId).toBe(formatSupportId('ABCDEFGH'));
    expect((await env.DB.prepare('SELECT source FROM fingerprint_withdrawals').all()).results).toEqual([{ source: 'home' }, { source: 'home' }]);
  });

  it('the row’s own address, another scope or no row change nothing, with the same answer', async () => {
    const h = await homeSetup();
    const a = addressesOf();
    await putRow(h.userId, 'evm', a.evm, 'confirmed');
    expect(await json(await h.me.send({ scopeId: h.scope, chain: 'evm', address: a.evm }))).toEqual({ reported: true });
    expect(await json(await h.me.send({ scopeId: `s${uid()}`, chain: 'evm', address: addressesOf().evm }))).toEqual({ reported: true });
    expect((await rows(h.userId)).map((r) => r.state)).toEqual(['confirmed']);
  });

  it('refuses a malformed body (extra field, unknown chain, non-canonical address, bad scope)', async () => {
    const h = await homeSetup();
    const evm = addressesOf().evm;
    for (const body of [
      { scopeId: h.scope, chain: 'evm', address: evm, path: 'x' },
      { scopeId: h.scope, chain: 'sol', address: evm },
      { scopeId: h.scope, chain: 'evm', address: evm.toLowerCase() },
      { scopeId: 'Bad Scope', chain: 'evm', address: evm },
    ]) {
      const res = await h.me.send(body);
      expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 400, code: 'bad_request' });
    }
  });
});

// ---- the "early addresses discarded" report ----

function discardBody(s: Pick<Setup, 'app'>, spk: number[], chains: FingerprintChain[], reason: string, o: { issuedAtMs?: number; mutate?: (b: Record<string, unknown>) => void } = {}) {
  const issuedAtMs = o.issuedAtMs ?? Date.now();
  const b: Record<string, unknown> = { sessionPublicKey: spk, issuedAtMs, chains, reason, signature: trySign(spk, () => earlyAddressesDiscardedMessage(msgCtx(s.app, spk, issuedAtMs), { chains, reason })) };
  o.mutate?.(b);
  return b;
}
const discard = (s: Pick<Setup, 'app'>, body: Record<string, unknown>) => call('/v1/wallets/early-addresses/discarded', { headers: vaultHeaders(s.app), body });

describe('POST /v1/wallets/early-addresses/discarded', () => {
  /** A lookup by a new session key whose answer had `chains`, of which `confirmed` were `confirmed`. */
  async function looked(s: Setup, chains = 'stellar,evm', confirmed = chains, optedIn = true): Promise<number[]> {
    const spk = (await import('./helpers.ts')).newSessionKey();
    // Only an app that opted in sends addresses to its page (D988): the reports below are from one.
    await env.DB.prepare('UPDATE apps SET early_addresses = ?2 WHERE id = ?1').bind(s.app.id, optedIn ? 1 : 0).run();
    await env.DB.prepare('INSERT INTO wallet_lookups (at, app_id, scope_id, session_pk, user_id, chains, confirmed) VALUES (?1, ?2, ?5, ?3, ?4, ?6, ?7)')
      .bind(Date.now(), s.app.id, Uint8Array.from(spk), s.userId, s.scope, chains, confirmed)
      .run();
    return spk;
  }

  it('from the session key of a lookup: one alert per wallet, reason and day, with the app, the chains and the reason (no address, no sub)', async () => {
    const s = await setup();
    const spk = await looked(s);
    const res = await discard(s, discardBody(s, spk, ['stellar', 'evm'], 'path_moved'));
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ reported: true });
    await discard(s, discardBody(s, spk, ['evm'], 'path_moved'));
    await discard(s, discardBody(s, spk, ['evm'], 'mismatch'));
    const alerts = await events('early_addresses_discarded', s.scope);
    expect(alerts.map((e) => JSON.parse(e.detail_json as string).reason).sort()).toEqual(['mismatch', 'path_moved']);
    expect(JSON.parse(alerts.find((e) => (e.detail_json as string).includes('path_moved'))!.detail_json as string)).toEqual({ chains: ['stellar', 'evm'], sentToPage: true, reason: 'path_moved', supportId: null, requestId: expect.any(String) });
    expect(alerts.map((e) => e.detail_json).join()).not.toContain(G_SUB);
    // With the wallet's directory row, the alert carries its Support ID (for a replay when the withdrawal was lost).
    await env.DB.prepare("INSERT INTO end_users (user_id, token_sub, support_code, scope_id, created_at, last_seen_at) VALUES (?1, 'u1_dddddddddddddddddddddd', 'BCDEFGHJ', ?2, 1, 1)").bind(s.userId, s.scope).run();
    await discard(s, discardBody(s, await looked(s), ['evm'], 'timeout'));
    const t = (await events('early_addresses_discarded', s.scope)).find((e) => (e.detail_json as string).includes('timeout'))!;
    expect(JSON.parse(t.detail_json as string).supportId).toBe(formatSupportId('BCDEFGHJ'));
  });

  it('a session key without a lookup (or another app’s) writes nothing, with the same answer', async () => {
    const s = await setup();
    const spk = (await import('./helpers.ts')).newSessionKey();
    expect(await json(await discard(s, discardBody(s, spk, ['evm'], 'timeout')))).toEqual({ reported: true });
    const t = await setup();
    const theirs = await looked(t);
    expect(await json(await discard(s, discardBody(s, theirs, ['evm'], 'timeout')))).toEqual({ reported: true });
    expect(await events('early_addresses_discarded', s.scope)).toEqual([]);
  });

  it(`past ${DISCARD_ALERTS_PER_HOUR} alerts an hour for one app, one burst alert for that app; another app’s reports still alert`, async () => {
    const s = await setup();
    for (let i = 0; i < DISCARD_ALERTS_PER_HOUR; i++) await limiter(env, `instant-signin:alerts:${s.app.id}`).hit([{ name: 'discarded:hour', windowMs: HOUR, max: DISCARD_ALERTS_PER_HOUR }]);
    await discard(s, discardBody(s, await looked(s), ['evm'], 'timeout'));
    await discard(s, discardBody(s, await looked(s), ['evm'], 'other'));
    const alerts = await events('early_addresses_discarded', s.scope);
    expect(alerts).toHaveLength(1);
    expect(JSON.parse(alerts[0]!.detail_json as string)).toMatchObject({ burst: true, max: DISCARD_ALERTS_PER_HOUR });
    const t = await setup();
    await discard(t, discardBody(t, await looked(t), ['evm'], 'timeout'));
    expect((await events('early_addresses_discarded', t.scope)).map((e) => JSON.parse(e.detail_json as string).reason)).toEqual(['timeout']);
  });

  it('`page_closed` is taken and counted but never alerts alone; past the hour’s budget one burst alert for it; it never uses up the budget real failures alert from', async () => {
    const s = await setup();
    expect(await json(await discard(s, discardBody(s, await looked(s), ['evm'], 'page_closed')))).toEqual({ reported: true });
    expect(await events('early_addresses_discarded', s.scope)).toEqual([]);
    // The rest of the hour's page_closed budget, then one more: one burst alert, reason page_closed; a second, none more.
    for (let i = 1; i < DISCARD_ALERTS_PER_HOUR; i++) await limiter(env, `instant-signin:alerts:${s.app.id}`).hit([{ name: 'discarded_page_closed:hour', windowMs: HOUR, max: DISCARD_ALERTS_PER_HOUR }]);
    expect(await events('early_addresses_discarded', s.scope)).toEqual([]);
    await discard(s, discardBody(s, await looked(s), ['evm'], 'page_closed'));
    await discard(s, discardBody(s, await looked(s), ['evm'], 'page_closed'));
    const alerts = await events('early_addresses_discarded', s.scope);
    expect(alerts).toHaveLength(1);
    expect(JSON.parse(alerts[0]!.detail_json as string)).toMatchObject({ burst: true, reason: 'page_closed', max: DISCARD_ALERTS_PER_HOUR });
    // A real failure in the same hour still raises its own per-wallet alert.
    await discard(s, discardBody(s, await looked(s), ['evm'], 'other'));
    const after = (await events('early_addresses_discarded', s.scope)).map((e) => JSON.parse(e.detail_json as string));
    expect(after.filter((d) => !d.burst)).toEqual([expect.objectContaining({ reason: 'other', sentToPage: true })]);
  });

  it('from an app that hasn’t opted in (D988) a discard report is impossible: refused quietly, no alert', async () => {
    const s = await setup();
    expect(await json(await discard(s, discardBody(s, await looked(s, 'stellar,evm', 'stellar,evm', false), ['evm'], 'timeout')))).toEqual({ reported: true });
    expect(await events('early_addresses_discarded', s.scope)).toEqual([]);
  });

  it('D997, an address the card offered for copying (`copy_` + reason): taken from an app that has not opted in too; the alert says `sentToPage: false, offeredForCopy: true` and the plain reason; no address, no sub', async () => {
    for (const optedIn of [false, true]) {
      const s = await setup();
      const spk = await looked(s, 'stellar,evm', 'stellar,evm', optedIn);
      const res = await discard(s, discardBody(s, spk, ['stellar', 'evm'], 'copy_path_moved'));
      expect(res.status).toBe(200);
      expect(await json(res)).toEqual({ reported: true });
      const alerts = await events('early_addresses_discarded', s.scope);
      expect(alerts.map((e) => JSON.parse(e.detail_json as string))).toEqual([{ chains: ['stellar', 'evm'], sentToPage: false, offeredForCopy: true, reason: 'path_moved', supportId: null, requestId: expect.any(String) }]);
      expect(alerts.map((e) => e.detail_json).join()).not.toContain(G_SUB);
      // One row per wallet, reason and day: the same report again adds none; another reason adds one.
      await discard(s, discardBody(s, spk, ['evm'], 'copy_path_moved'));
      await discard(s, discardBody(s, spk, ['evm'], 'copy_mismatch'));
      expect((await events('early_addresses_discarded', s.scope)).map((e) => JSON.parse(e.detail_json as string).reason).sort()).toEqual(['mismatch', 'path_moved']);
    }
  });

  it('D997: a copy report and a page’s report of the same wallet, reason and day are two rows; each says which it is', async () => {
    const s = await setup();
    const spk = await looked(s);
    await discard(s, discardBody(s, spk, ['evm'], 'timeout'));
    await discard(s, discardBody(s, spk, ['evm'], 'copy_timeout'));
    const details = (await events('early_addresses_discarded', s.scope)).map((e) => JSON.parse(e.detail_json as string));
    expect(details.map((d) => [d.reason, d.sentToPage, d.offeredForCopy ?? false]).sort()).toEqual([
      ['timeout', false, true],
      ['timeout', true, false],
    ]);
  });

  it(`\`mismatch\` and \`path_moved\` (a page’s or a copy’s) have an hourly budget of their own: a burst of the other reasons never costs one its row, and they never spend the others’ budget; past ${DISCARD_STOP_ALERTS_PER_HOUR} of them, one burst row of their own`, async () => {
    expect(DISCARD_STOP_REASONS).toEqual(['mismatch', 'path_moved']);
    const s = await setup();
    // One after another: the hour's count is what matters here, not the order of arrival.
    const hits = async (name: string, n: number): Promise<void> => {
      for (let i = 0; i < n; i++) await limiter(env, `instant-signin:alerts:${s.app.id}`).hit([{ name, windowMs: HOUR, max: 1_000 }]);
    };
    const rows = async () => (await events('early_addresses_discarded', s.scope)).map((e) => JSON.parse(e.detail_json as string));
    // The hour's ordinary budget is spent (failing sign-ins of any app can do that: a copy's report needs no opt-in).
    await hits('discarded:hour', DISCARD_ALERTS_PER_HOUR);
    await discard(s, discardBody(s, await looked(s), ['evm'], 'copy_other'));
    expect(await rows()).toEqual([expect.objectContaining({ burst: true, reason: 'other' })]);
    // Each of the four still gets its own row, with the wallet's Support ID.
    for (const reason of ['mismatch', 'copy_mismatch', 'path_moved', 'copy_path_moved']) await discard(s, discardBody(s, await looked(s), ['evm'], reason));
    const own = (await rows()).filter((d) => !d.burst);
    expect(own.map((d) => [d.reason, d.sentToPage, d.offeredForCopy ?? false])).toEqual([
      ['mismatch', true, false],
      ['mismatch', false, true],
      ['path_moved', true, false],
      ['path_moved', false, true],
    ]);
    for (const d of own) expect(d).toHaveProperty('supportId');
    // And they spent nothing of the ordinary budget: in a fresh app, 4 of them leave all of it to the others.
    const t = await setup();
    for (const reason of ['mismatch', 'copy_mismatch', 'path_moved', 'copy_path_moved']) await discard(t, discardBody(t, await looked(t), ['evm'], reason));
    for (let i = 0; i < DISCARD_ALERTS_PER_HOUR - 1; i++) await limiter(env, `instant-signin:alerts:${t.app.id}`).hit([{ name: 'discarded:hour', windowMs: HOUR, max: DISCARD_ALERTS_PER_HOUR }]);
    await discard(t, discardBody(t, await looked(t), ['evm'], 'timeout'));
    const theirs = (await events('early_addresses_discarded', t.scope)).map((e) => JSON.parse(e.detail_json as string));
    expect(theirs.filter((d) => d.burst)).toEqual([]);
    expect(theirs.map((d) => d.reason).sort()).toEqual(['mismatch', 'mismatch', 'path_moved', 'path_moved', 'timeout']);
    // Past their own budget: one burst row of their own for the app and hour, beside the ordinary one.
    await hits('discarded_stop:hour', DISCARD_STOP_ALERTS_PER_HOUR);
    await discard(s, discardBody(s, await looked(s), ['evm'], 'copy_mismatch'));
    await discard(s, discardBody(s, await looked(s), ['evm'], 'path_moved'));
    const bursts = (await rows()).filter((d) => d.burst);
    expect(bursts).toEqual([
      expect.objectContaining({ burst: true, reason: 'other', max: DISCARD_ALERTS_PER_HOUR }),
      { burst: true, windowStart: expect.any(Number), max: DISCARD_STOP_ALERTS_PER_HOUR, reason: 'mismatch', offeredForCopy: true, requestId: expect.any(String) },
    ]);
    expect((await rows()).filter((d) => !d.burst)).toHaveLength(4);
  });

  it('D997: the same checks as a page’s report: the session key of a lookup of this app, only chains that lookup answered `confirmed`, the same hourly budget; `copy_page_closed` is only counted', async () => {
    const s = await setup();
    // No lookup by this key; another app's lookup.
    const stranger = (await import('./helpers.ts')).newSessionKey();
    expect(await json(await discard(s, discardBody(s, stranger, ['evm'], 'copy_timeout')))).toEqual({ reported: true });
    const t = await setup();
    expect(await json(await discard(s, discardBody(s, await looked(t), ['evm'], 'copy_timeout')))).toEqual({ reported: true });
    // A chain the lookup had only `on_chain` (the card never offers it); a lookup that found nothing.
    expect(await json(await discard(s, discardBody(s, await looked(s, 'stellar,evm', 'stellar', false), ['stellar', 'evm'], 'copy_timeout')))).toEqual({ reported: true });
    expect(await json(await discard(s, discardBody(s, await looked(s, '', '', false), ['evm'], 'copy_timeout')))).toEqual({ reported: true });
    // A closed tab alone never alerts.
    expect(await json(await discard(s, discardBody(s, await looked(s, 'stellar,evm', 'stellar,evm', false), ['evm'], 'copy_page_closed')))).toEqual({ reported: true });
    expect(await events('early_addresses_discarded', s.scope)).toEqual([]);
    expect(await events('early_addresses_discarded', t.scope)).toEqual([]);
    // Past the hour's budget (shared with the page's reports): one burst row, which says it was a copy.
    for (let i = 0; i < DISCARD_ALERTS_PER_HOUR; i++) await limiter(env, `instant-signin:alerts:${s.app.id}`).hit([{ name: 'discarded:hour', windowMs: HOUR, max: DISCARD_ALERTS_PER_HOUR }]);
    await discard(s, discardBody(s, await looked(s, 'stellar,evm', 'stellar,evm', false), ['evm'], 'copy_timeout'));
    await discard(s, discardBody(s, await looked(s, 'stellar,evm', 'stellar,evm', false), ['evm'], 'copy_other'));
    const alerts = (await events('early_addresses_discarded', s.scope)).map((e) => JSON.parse(e.detail_json as string));
    expect(alerts).toEqual([{ burst: true, windowStart: expect.any(Number), max: DISCARD_ALERTS_PER_HOUR, reason: 'timeout', offeredForCopy: true, requestId: expect.any(String) }]);
    // The closed-tab budget is the page's too: past it, one burst row with that reason.
    for (let i = 1; i < DISCARD_ALERTS_PER_HOUR; i++) await limiter(env, `instant-signin:alerts:${s.app.id}`).hit([{ name: 'discarded_page_closed:hour', windowMs: HOUR, max: DISCARD_ALERTS_PER_HOUR }]);
    await discard(s, discardBody(s, await looked(s, 'stellar,evm', 'stellar,evm', false), ['evm'], 'copy_page_closed'));
    const closed = (await events('early_addresses_discarded', s.scope)).map((e) => JSON.parse(e.detail_json as string)).filter((d) => d.reason === 'page_closed');
    expect(closed).toEqual([expect.objectContaining({ burst: true, reason: 'page_closed', offeredForCopy: true })]);
  });

  it('only chains the lookup answered `confirmed` can be reported (the only ones a page was sent); a lookup that found nothing backs no report', async () => {
    const s = await setup();
    // The lookup had evm only `on_chain`: never sent to a page, so a report of it is dropped quietly.
    expect(await json(await discard(s, discardBody(s, await looked(s, 'stellar,evm', 'stellar'), ['stellar', 'evm'], 'timeout')))).toEqual({ reported: true });
    // A lookup that found nothing.
    expect(await json(await discard(s, discardBody(s, await looked(s, '', ''), ['evm'], 'timeout')))).toEqual({ reported: true });
    expect(await events('early_addresses_discarded', s.scope)).toEqual([]);
    // The confirmed chain alone is taken.
    await discard(s, discardBody(s, await looked(s, 'stellar,evm', 'stellar'), ['stellar'], 'timeout'));
    expect(await events('early_addresses_discarded', s.scope)).toHaveLength(1);
  });

  it('refuses chains out of order or repeated, a bad reason, a stale or mis-signed report', async () => {
    const s = await setup();
    const spk = await looked(s);
    const cases: [string, Record<string, unknown>, number, string][] = [
      ['out of order', discardBody(s, spk, ['evm', 'stellar'], 'timeout'), 400, 'bad_request'],
      ['repeated', discardBody(s, spk, ['evm', 'evm'], 'timeout'), 400, 'bad_request'],
      ['no chains', discardBody(s, spk, [], 'timeout'), 400, 'bad_request'],
      ['an upper-case reason', discardBody(s, spk, ['evm'], 'Timeout'), 400, 'bad_request'],
      ['a reason outside the list', discardBody(s, spk, ['evm'], 'please_call_me'), 400, 'bad_request'],
      ['D997: a copy reason outside the list', discardBody(s, spk, ['evm'], 'copy_please_call_me'), 400, 'bad_request'],
      ['D997: the prefix twice', discardBody(s, spk, ['evm'], 'copy_copy_timeout'), 400, 'bad_request'],
      ['D997: the prefix alone', discardBody(s, spk, ['evm'], 'copy_'), 400, 'bad_request'],
      ['D997: a copy reason changed to the page’s after signing', discardBody(s, spk, ['evm'], 'copy_timeout', { mutate: (b) => (b.reason = 'timeout') }), 401, 'invalid_signature'],
      ['stale', discardBody(s, spk, ['evm'], 'timeout', { issuedAtMs: Date.now() - 6 * 60_000 }), 400, 'stale_report'],
      ['the reason changed after signing', discardBody(s, spk, ['evm'], 'timeout', { mutate: (b) => (b.reason = 'mismatch') }), 401, 'invalid_signature'],
    ];
    for (const [what, body, status, code] of cases) {
      const res = await discard(s, body);
      expect({ what, status: res.status, code: (await json(res)).code }).toEqual({ what, status, code });
    }
    expect(await events('early_addresses_discarded', s.scope)).toEqual([]);
  });
});

// ---- routes, the hold, the prune, the logs ----

describe('routes, the API’s hold, the prune and the logs', () => {
  it('the vault routes answer the vault’s preflight and 405 for other methods; Home’s answers the auth origin’s', async () => {
    const s = await setup();
    for (const path of ['/v1/wallets/lookup', '/v1/wallets/fingerprints/confirm', '/v1/wallets/fingerprints/withdraw', '/v1/wallets/early-addresses/discarded']) {
      const pre = await call(path, { method: 'OPTIONS', headers: { origin: VAULT, 'access-control-request-method': 'POST' } });
      expect(pre.headers.get('access-control-allow-origin'), path).toBe(VAULT);
      expect((await call(path, { method: 'GET', headers: vaultHeaders(s.app) })).status, path).toBe(405);
    }
    const home = await call(HOME_FINGERPRINT_WITHDRAW_ENDPOINT, { method: 'OPTIONS', headers: { origin: AUTH, 'access-control-request-method': 'POST' } });
    expect(home.headers.get('access-control-allow-origin')).toBe(AUTH);
    expect((await call(HOME_FINGERPRINT_WITHDRAW_ENDPOINT, { method: 'GET', headers: { origin: AUTH } })).status).toBe(405);
  });

  it('the API sets the switch off only when it is on, with one audit line', async () => {
    expect(await holdInstantSignin(env, Date.now(), `t${uid()}`)).toBe(false);
    expect(await switchValue()).toBeNull();
    await setSwitch('instant_signin', true);
    expect(await holdInstantSignin(env, Date.now(), `t${uid()}`)).toBe(true);
    expect(await switchValue()).toBe(0);
    expect(await holdInstantSignin(env, Date.now(), `t${uid()}`)).toBe(false);
  });

  it('the instant sign-in routes count in their own per-IP bucket, never in the vault’s', async () => {
    const s = await setup();
    const keys: string[] = [];
    const limit = { limit: async ({ key }: { key: string }) => (keys.push(key), { success: true }) };
    await call('/v1/wallets/fingerprints/withdraw', { headers: vaultHeaders(s.app), body: withdrawBody(s, spentSession(s.near, s.scope), 'evm', addressesOf().evm), env: { VAULT_IP_LIMIT: limit as never } });
    await call('/v1/wallets/lookup', { headers: vaultHeaders(s.app), body: await lookupBody(s), env: { VAULT_IP_LIMIT: limit as never } });
    expect(keys.length).toBeGreaterThanOrEqual(2);
    for (const k of keys) expect(k).toContain(':fp-ip:');
    expect(keys.some((k) => k.includes(':vault-ip:'))).toBe(false);
  });

  it('L11: the hold rule counts the hour’s lookups only in scopes with reports, through the (scope, at) index', async () => {
    const plan = (
      await env.DB.prepare(`EXPLAIN QUERY PLAN ${HELD_CTE} SELECT held FROM h`)
        .bind(0, 0, 0, 0, 0, 0, 0, 0, Date.now() - 3_600_000, 'sa', 5, 0.01, 50, 2, 0.1, 3)
        .all<{ detail: string }>()
    ).results.map((r) => r.detail);
    expect(plan.some((d) => /wallet_lookups USING (COVERING )?INDEX wallet_lookups_scope/u.test(d)), plan.join('\n')).toBe(true);
    expect(plan.some((d) => /SCAN wallet_lookups\b/u.test(d)), plan.join('\n')).toBe(false);
  });

  it(`L11: the prune goes on while full batches come back, up to ${PRUNE_MAX_ROUNDS} rounds or ${PRUNE_TIME_BUDGET_MS} ms, and says when rows are left`, async () => {
    let rounds = 0;
    let t = 0;
    const full = { meta: { changes: PRUNE_BATCH } };
    const fake = (stop: number) =>
      ({
        prepare: () => ({ bind: () => ({}) }),
        batch: async () => {
          rounds++;
          return rounds >= stop ? [{ meta: { changes: 3 } }, { meta: { changes: 0 } }] : [full, full];
        },
      }) as unknown as D1Database;
    // 15 full rounds (past the old cap of 10) then a short one: all done, no backlog.
    expect(await pruneFingerprintLogs({ DB: fake(16) }, Date.now(), () => t)).toEqual({ lookups: 15 * PRUNE_BATCH + 3, withdrawals: 15 * PRUNE_BATCH, backlog: false });
    // Never a short batch: stops at the round cap with a backlog.
    rounds = 0;
    expect(await pruneFingerprintLogs({ DB: fake(Infinity) }, Date.now(), () => t)).toMatchObject({ lookups: PRUNE_MAX_ROUNDS * PRUNE_BATCH, backlog: true });
    // A slow D1: stops at the time budget with a backlog.
    rounds = 0;
    const slow = fake(Infinity);
    const batch = slow.batch.bind(slow);
    (slow as unknown as { batch: typeof batch }).batch = async (s) => ((t += PRUNE_TIME_BUDGET_MS / 4), batch(s));
    t = 0;
    expect(await pruneFingerprintLogs({ DB: slow }, Date.now(), () => t)).toEqual({ lookups: 4 * PRUNE_BATCH, withdrawals: 4 * PRUNE_BATCH, backlog: true });
    // The run's log line: a backlog is an error line; a failure a warning; otherwise info.
    expect(pruneLogLine({ lookups: 1, withdrawals: 2, backlog: true })).toEqual([{ event: 'fingerprint_logs_pruned', outcome: 'error', code: 'prune_backlog', pruned: 3 }, 'error']);
    expect(pruneLogLine({ lookups: 1, withdrawals: 2, backlog: false })).toEqual([{ event: 'fingerprint_logs_pruned', outcome: 'ok', pruned: 3 }, 'info']);
    expect(pruneLogLine(null)).toEqual([{ event: 'fingerprint_logs_pruned', outcome: 'error', code: 'internal', pruned: 0 }, 'warn']);
  });

  it(`the prune deletes in batches of ${PRUNE_BATCH}; before migration 0040 it says \`missing\` and logs nothing`, async () => {
    const old = Date.now() - FINGERPRINT_LOG_RETENTION_MS - 1000;
    const stmts = Array.from({ length: PRUNE_BATCH + 5 }, () => env.DB.prepare("INSERT INTO wallet_lookups (at, app_id, scope_id, session_pk, chains) VALUES (?1, 'a', 's', ?2, '')").bind(old, new Uint8Array(32)));
    for (let i = 0; i < stmts.length; i += 500) await env.DB.batch(stmts.slice(i, i + 500));
    expect(await pruneFingerprintLogs(env)).toEqual({ lookups: PRUNE_BATCH + 5, withdrawals: 0, backlog: false });
    const { db, sql } = countingDb({ match: 'wallet_lookups', error: 'D1_ERROR: no such table: wallet_lookups: SQLITE_ERROR' });
    expect(await pruneFingerprintLogs({ DB: db })).toBe('missing');
    expect(sql.length).toBeGreaterThan(0);
  });

  it('the hourly prune deletes lookups and withdrawals past their retention, never a fingerprint row', async () => {
    const s = await setup();
    await putRow(s.userId, 'evm', addressesOf().evm, 'withdrawn');
    const now = Date.now();
    const pk = Uint8Array.from(Array(32).fill(7));
    await env.DB.batch([
      env.DB.prepare("INSERT INTO wallet_lookups (at, app_id, scope_id, session_pk, chains) VALUES (?1, 'a', 's', ?2, '')").bind(now - FINGERPRINT_LOG_RETENTION_MS - 1, pk),
      env.DB.prepare("INSERT INTO wallet_lookups (at, app_id, scope_id, session_pk, chains) VALUES (?1, 'a', 's', ?2, '')").bind(now - 1000, pk),
      env.DB.prepare("INSERT INTO fingerprint_withdrawals (at, held, source, scope_id, user_id, counted) VALUES (?1, 0, 'vault', 's', 'hu_a', 1)").bind(now - FINGERPRINT_LOG_RETENTION_MS - 1),
    ]);
    expect(await pruneFingerprintLogs(env, now)).toEqual({ lookups: 1, withdrawals: 1, backlog: false });
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM wallet_lookups').first<{ n: number }>())!.n).toBe(1);
    expect((await rows(s.userId)).map((r) => r.state)).toEqual(['withdrawn']);
  });

  it('no log line carries an address, a salt, a path, a sub or a token', async () => {
    const lines: string[] = [];
    for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')));
    const s = await setup();
    const a = addressesOf();
    const salt = crypto.getRandomValues(new Uint8Array(32));
    await putRow(s.userId, 'evm', a.evm, 'on_chain', { salt });
    const lb = await lookupBody(s);
    await lookup(s, lb);
    const spk = spentSession(s.near, s.scope);
    const mine = addressesOf().evm;
    await withdraw(s, withdrawBody(s, spk, 'evm', mine));
    const prk = randomPrk();
    await record(s, spentSession(s.near, s.scope), prk);
    const text = lines.join('\n');
    expect(lines.length).toBeGreaterThan(0);
    for (const secret of [a.evm, mine, deriveWalletAddresses(prk).stellar, hexOf(salt), pathFor(s.scope), G_SUB, lb.jwt as string]) expect(text).not.toContain(secret);
  });
});

// ---- the alerts piece (migration 0041): the "unverified record" report and the hourly count of records written ----

function unverifiedBody(s: Pick<Setup, 'app'>, spk: number[], chains: FingerprintChain[], o: { issuedAtMs?: number; mutate?: (b: Record<string, unknown>) => void } = {}) {
  const issuedAtMs = o.issuedAtMs ?? Date.now();
  const b: Record<string, unknown> = { sessionPublicKey: spk, issuedAtMs, chains, signature: trySign(spk, () => walletUnverifiedMessage(msgCtx(s.app, spk, issuedAtMs), chains)) };
  o.mutate?.(b);
  return b;
}
const unverified = (s: Pick<Setup, 'app'>, body: Record<string, unknown>, headers = vaultHeaders(s.app)) => call('/v1/wallets/fingerprints/unverified', { headers, body });

describe('POST /v1/wallets/fingerprints/unverified (the alerts piece)', () => {
  /** A lookup by a new session key (for `user`, default the setup's wallet) whose answer served `chains`. */
  async function served(s: Setup, chains = 'stellar,evm', user = s.userId, at = Date.now()): Promise<number[]> {
    const spk = (await import('./helpers.ts')).newSessionKey();
    await env.DB.prepare('INSERT INTO wallet_lookups (at, app_id, scope_id, session_pk, user_id, chains, confirmed) VALUES (?1, ?2, ?5, ?3, ?4, ?6, ?7)')
      .bind(at, s.app.id, Uint8Array.from(spk), user, s.scope, chains, '')
      .run();
    return spk;
  }
  /** The wallet's person row (as a sign-in makes it), so it has a Support ID; returns the formatted Support ID. */
  const supportOf = async (userId: string, scope: string): Promise<string> => {
    const have = await env.DB.prepare('SELECT support_code FROM end_users WHERE user_id = ?1').bind(userId).first<{ support_code: string }>();
    if (have) return formatSupportId(have.support_code);
    const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    const code = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => letters[b % letters.length]).join('');
    const sub = `u1_${Array.from(crypto.getRandomValues(new Uint8Array(22)), (b) => 'abcdefghijklmnopqrstuvwxyz'[b % 26]).join('')}`;
    await env.DB.prepare('INSERT INTO end_users (user_id, token_sub, support_code, scope_id, created_at, last_seen_at) VALUES (?1, ?2, ?3, ?4, 1, 1)').bind(userId, sub, code, scope).run();
    return formatSupportId(code);
  };
  const details = async (scope: string) => (await events('fingerprint_record_unverified', scope)).map((e) => JSON.parse(e.detail_json as string) as Record<string, unknown>);
  /** env.RATE_LIMITER, recording the name of every limiter the request reaches. */
  function countingLimiter(): { ns: typeof env.RATE_LIMITER; names: string[] } {
    const names: string[] = [];
    const real = env.RATE_LIMITER;
    const ns = new Proxy(real, {
      get(t, k) {
        if (k === 'idFromName') return (n: string) => (names.push(n), t.idFromName(n));
        const v = Reflect.get(t, k) as unknown;
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
      },
    });
    return { ns, names };
  }

  it('from the session key of a recent lookup that served the chains: one alert per wallet, chain and served record, with the app, the scope, the chain and the wallet’s Support ID (no address, no sub, no salt); no row changes', async () => {
    const s = await setup();
    const a = addressesOf();
    await putRow(s.userId, 'evm', a.evm, 'on_chain');
    const support = await supportOf(s.userId, s.scope);
    const res = await unverified(s, unverifiedBody(s, await served(s), ['stellar', 'evm']));
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ reported: true });
    // Another sign-in of the same wallet (a new session key) reports the same records again: nothing new.
    await unverified(s, unverifiedBody(s, await served(s), ['evm']));
    const alerts = await events('fingerprint_record_unverified', s.scope);
    expect((await details(s.scope)).sort((x, y) => String(x.chain).localeCompare(String(y.chain)))).toEqual([
      { chain: 'evm', supportId: support, requestId: expect.any(String) },
      { chain: 'stellar', supportId: support, requestId: expect.any(String) },
    ]);
    for (const e of alerts) expect(e).toMatchObject({ app_id: s.app.id, scope_id: s.scope });
    for (const secret of [G_SUB, a.evm, pathFor(s.scope)]) expect(alerts.map((e) => e.detail_json).join()).not.toContain(secret);
    expect((await rows(s.userId)).map((r) => [r.state, r.address])).toEqual([['on_chain', a.evm]]);
    // Another wallet's report of the same chain is its own alert.
    const other = await walletOf(s.scope, '99887766');
    await unverified(s, unverifiedBody(s, await served(s, 'evm', other), ['evm']));
    expect(await events('fingerprint_record_unverified', s.scope)).toHaveLength(3);
  });

  it('a record changed since the last alert alerts again (the id covers the generation and the served row), so one early report can’t silence a later real one', async () => {
    const s = await setup();
    // A first report while the wallet has no Stellar row (a false report from a linked member, say).
    await unverified(s, unverifiedBody(s, await served(s, 'stellar'), ['stellar']));
    expect(await details(s.scope)).toHaveLength(1);
    // The row appears (a real record now served): the same wallet and chain alert again; the same row again doesn't.
    await putRow(s.userId, 'stellar', addressesOf().stellar, 'on_chain');
    await unverified(s, unverifiedBody(s, await served(s, 'stellar'), ['stellar']));
    await unverified(s, unverifiedBody(s, await served(s, 'stellar'), ['stellar']));
    expect(await details(s.scope)).toHaveLength(2);
    const ids = (await events('fingerprint_record_unverified', s.scope)).map((e) => e.id);
    expect(new Set(ids).size).toBe(2);
  });

  it('fully inert while the env’s switch is off: same answer, no alert, no limiter and no table but the switch', async () => {
    const s = await setup();
    const spk = await served(s);
    await setSwitch('instant_signin', false);
    const { db, sql } = countingDb();
    const { ns, names } = countingLimiter();
    const res = await call('/v1/wallets/fingerprints/unverified', { headers: vaultHeaders(s.app), body: unverifiedBody(s, spk, ['evm']), env: { DB: db, RATE_LIMITER: ns } });
    expect(await json(res)).toEqual({ reported: true });
    expect(await events('fingerprint_record_unverified', s.scope)).toEqual([]);
    expect(sql.some((q) => /wallet_lookups|wallet_fingerprints|security_events/u.test(q))).toBe(false);
    expect(names.filter((n) => n.includes('fingerprint-key:') || n.includes('instant-signin:alerts'))).toEqual([]);
    // The control: with the switch on the same request reaches the per-key limit.
    await setSwitch('instant_signin', true);
    const on = countingLimiter();
    await call('/v1/wallets/fingerprints/unverified', { headers: vaultHeaders(s.app), body: unverifiedBody(s, spk, ['evm']), env: { RATE_LIMITER: on.ns } });
    expect(on.names.some((n) => n.includes('fingerprint-key:'))).toBe(true);
  });

  it('only chains ONE lookup by that session key, for that app, in the last 10 minutes served: otherwise dropped quietly with the same answer', async () => {
    const s = await setup();
    const support = await supportOf(s.userId, s.scope);
    const nobody = (await import('./helpers.ts')).newSessionKey();
    expect(await json(await unverified(s, unverifiedBody(s, nobody, ['evm'])))).toEqual({ reported: true });
    // A chain the lookup didn't serve, a lookup that served nothing, a lookup older than 10 minutes.
    expect(await json(await unverified(s, unverifiedBody(s, await served(s, 'evm'), ['stellar', 'evm'])))).toEqual({ reported: true });
    expect(await json(await unverified(s, unverifiedBody(s, await served(s, ''), ['evm'])))).toEqual({ reported: true });
    expect(await json(await unverified(s, unverifiedBody(s, await served(s, 'evm', s.userId, Date.now() - LOOKUP_FRESH_MS - 1000), ['evm'])))).toEqual({ reported: true });
    // Two lookups by one session key, each serving one of the chains (of two different wallets): no single one covers both.
    const spk = await served(s, 'stellar');
    const other = await walletOf(s.scope, '11223344');
    await env.DB.prepare('INSERT INTO wallet_lookups (at, app_id, scope_id, session_pk, user_id, chains, confirmed) VALUES (?1, ?2, ?5, ?3, ?4, ?6, ?7)')
      .bind(Date.now(), s.app.id, Uint8Array.from(spk), other, s.scope, 'evm', '')
      .run();
    expect(await json(await unverified(s, unverifiedBody(s, spk, ['stellar', 'evm'])))).toEqual({ reported: true });
    // Another app's lookup, reported through this app.
    const t = await setup();
    expect(await json(await unverified(s, unverifiedBody(s, await served(t, 'evm'), ['evm'])))).toEqual({ reported: true });
    expect(await events('fingerprint_record_unverified', s.scope)).toEqual([]);
    expect(await events('fingerprint_record_unverified', t.scope)).toEqual([]);
    // The newest lookup that covers the report names the wallet: here the one that served both.
    await env.DB.prepare('INSERT INTO wallet_lookups (at, app_id, scope_id, session_pk, user_id, chains, confirmed) VALUES (?1, ?2, ?5, ?3, ?4, ?6, ?7)')
      .bind(Date.now() - 1000, s.app.id, Uint8Array.from(spk), s.userId, s.scope, 'stellar,evm', '')
      .run();
    await unverified(s, unverifiedBody(s, spk, ['stellar', 'evm']));
    expect((await details(s.scope)).map((d) => d.supportId)).toEqual([support, support]);
  });

  it('refuses a malformed, stale or mis-signed report, one signed for another message, one without the vault’s gate, and more than its daily count per key', async () => {
    const s = await setup();
    const spk = await served(s, 'stellar,evm,near');
    const cases: [string, Record<string, unknown>, number, string][] = [
      ['an extra field', unverifiedBody(s, spk, ['evm'], { mutate: (b) => (b.address = 'x') }), 400, 'bad_request'],
      ['an unknown chain', unverifiedBody(s, spk, ['evm'], { mutate: (b) => (b.chains = ['sol']) }), 400, 'bad_request'],
      ['no chain', unverifiedBody(s, spk, ['evm'], { mutate: (b) => (b.chains = []) }), 400, 'bad_request'],
      ['out of order', unverifiedBody(s, spk, ['evm'], { mutate: (b) => (b.chains = ['evm', 'stellar']) }), 400, 'bad_request'],
      ['twice', unverifiedBody(s, spk, ['evm'], { mutate: (b) => (b.chains = ['evm', 'evm']) }), 400, 'bad_request'],
      ['stale', unverifiedBody(s, spk, ['evm'], { issuedAtMs: Date.now() - 6 * 60_000 }), 400, 'stale_report'],
      ['chains changed after signing', unverifiedBody(s, spk, ['evm'], { mutate: (b) => (b.chains = ['stellar', 'evm']) }), 401, 'invalid_signature'],
      [
        'a discard report’s signature',
        unverifiedBody(s, spk, ['evm'], { mutate: (b) => (b.signature = sign(spk, earlyAddressesDiscardedMessage(msgCtx(s.app, spk, b.issuedAtMs as number), { chains: ['evm'], reason: 'timeout' }))) }),
        401,
        'invalid_signature',
      ],
      ['another app’s message', unverifiedBody(s, spk, ['evm'], { mutate: (b) => (b.signature = sign(spk, walletUnverifiedMessage(msgCtx(s.app, spk, b.issuedAtMs as number, { appId: 'other' }), ['evm']))) }), 401, 'invalid_signature'],
    ];
    for (const [what, body, status, code] of cases) {
      const res = await unverified(s, body);
      expect({ what, status: res.status, code: (await json(res)).code }).toEqual({ what, status, code });
    }
    expect((await unverified(s, unverifiedBody(s, spk, ['evm']), vaultHeaders(s.app, 'https://wallet.example.com', 'https://wallet.example.com'))).status).toBe(403);
    expect(await events('fingerprint_record_unverified', s.scope)).toEqual([]);
    for (let i = 0; i < UNVERIFIED_PER_KEY; i++) expect((await unverified(s, unverifiedBody(s, spk, ['near']))).status).toBe(200);
    expect((await unverified(s, unverifiedBody(s, spk, ['evm']))).status).toBe(429);
    expect((await details(s.scope)).map((d) => d.chain)).toEqual(['near']);
  });

  it(`past ${UNVERIFIED_ALERTS_PER_HOUR} reports with a new alert an hour for one app, one burst alert for that app and hour (no wallet in it) and a trail line per folded chain with its Support ID; another app’s reports still alert`, async () => {
    const s = await setup();
    for (let i = 0; i < UNVERIFIED_ALERTS_PER_HOUR; i++) await limiter(env, `instant-signin:alerts:${s.app.id}`).hit([{ name: 'unverified:hour', windowMs: HOUR, max: UNVERIFIED_ALERTS_PER_HOUR }]);
    const lines: string[] = [];
    for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')));
    const first = await supportOf(s.userId, s.scope);
    await unverified(s, unverifiedBody(s, await served(s), ['evm']));
    const second = await walletOf(s.scope, '55443322');
    const secondSupport = await supportOf(second, s.scope);
    await unverified(s, unverifiedBody(s, await served(s, 'stellar', second), ['stellar']));
    const alerts = await details(s.scope);
    expect(alerts).toEqual([{ burst: true, windowStart: expect.any(Number), max: UNVERIFIED_ALERTS_PER_HOUR, requestId: expect.any(String) }]);
    const trail = lines.filter((l) => l.includes('fingerprint_unverified_trail'));
    expect(trail).toHaveLength(2);
    expect(trail.join('\n')).toContain(first);
    expect(trail.join('\n')).toContain(secondSupport);
    expect(trail.join('\n')).not.toContain(G_SUB);
    const t = await setup();
    await unverified(t, unverifiedBody(t, await served(t), ['evm']));
    expect((await details(t.scope)).map((d) => d.chain)).toEqual(['evm']);
  });

  it('a repeat (every alert already written) uses none of the hourly budget', async () => {
    const s = await setup();
    const first = await supportOf(s.userId, s.scope);
    await unverified(s, unverifiedBody(s, await served(s), ['evm']));
    // All but the budget's last place, then repeats of the same record by other sign-ins: they use nothing.
    for (let i = 2; i < UNVERIFIED_ALERTS_PER_HOUR; i++) await limiter(env, `instant-signin:alerts:${s.app.id}`).hit([{ name: 'unverified:hour', windowMs: HOUR, max: UNVERIFIED_ALERTS_PER_HOUR }]);
    for (let i = 0; i < 3; i++) await unverified(s, unverifiedBody(s, await served(s), ['evm']));
    // A new record still gets its own alert (the budget's last place), not a burst.
    const second = await walletOf(s.scope, '66554433');
    const secondSupport = await supportOf(second, s.scope);
    await unverified(s, unverifiedBody(s, await served(s, 'evm', second), ['evm']));
    const alerts = await details(s.scope);
    expect(alerts.filter((d) => d.burst)).toEqual([]);
    expect(alerts.map((d) => d.supportId).sort()).toEqual([first, secondSupport].sort());
  });

  it('a failed alert write is logged at error level and still answers `{reported: true}`', async () => {
    const s = await setup();
    const spk = await served(s);
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void errors.push(a.map(String).join(' ')));
    const { db } = countingDb({ match: 'INSERT INTO security_events', error: 'D1_ERROR: boom' });
    const res = await call('/v1/wallets/fingerprints/unverified', { headers: vaultHeaders(s.app), body: unverifiedBody(s, spk, ['evm']), env: { DB: db } });
    expect(await json(res)).toEqual({ reported: true });
    expect(errors.join('\n')).toContain('fingerprint_alert_failed');
  });
});

describe('the hourly count of records written (the alerts piece)', () => {
  // Each test its own day, long ago (rows on chain can't be deleted, and the file shares one D1): at 12:20 the hour checked
  // is 11:00 to 12:00 and the day before it 11:00 to 11:00.
  let day = 0;
  let T = 0;
  let H11 = 0;
  beforeEach(() => {
    day += 3;
    T = Date.UTC(2025, 0, day, 12, 20);
    H11 = Date.UTC(2025, 0, day, 11);
  });
  const volumeEvents = async () => (await events('fingerprint_write_volume')).filter((e) => JSON.parse(e.detail_json as string).windowStart === H11);

  /** `n` records that went on chain at `at` (each its own wallet row; the state now doesn't matter). */
  async function wrote(n: number, at: number, state: 'on_chain' | 'confirmed' = 'on_chain'): Promise<void> {
    const pk = new Uint8Array(32).fill(9);
    const stmts = Array.from({ length: n }, () =>
      env.DB.prepare(
        `INSERT INTO wallet_fingerprints (user_id, key_index, generation, derivation_version, chain, address, salt, state, writer_session_pk, confirmed_by_pk, created_at, on_chain_at, confirmed_at)
         VALUES (?1, 0, 1, 1, 'evm', '0xA', ?2, ?3, ?4, ?5, ?6, ?6, ?7)`,
      ).bind(`hu_${uid()}`, new Uint8Array(32), state, pk, state === 'confirmed' ? pk : null, at, state === 'confirmed' ? at + 1 : null),
    );
    for (let i = 0; i < stmts.length; i += 500) await env.DB.batch(stmts.slice(i, i + 500));
  }

  it(`the threshold is max(${RECORD_SPIKE_MIN}, ${RECORD_SPIKE_FACTOR} × the previous 24 hours’ hourly average)`, () => {
    expect(recordSpikeThreshold(0)).toBe(RECORD_SPIKE_MIN);
    expect(recordSpikeThreshold(RECORD_SPIKE_MIN / RECORD_SPIKE_FACTOR)).toBe(RECORD_SPIKE_MIN);
    expect(recordSpikeThreshold(100)).toBe(100 * RECORD_SPIKE_FACTOR);
    expect(recordSpikeThreshold(40.1)).toBe(201);
  });

  it('inert while the env’s switch is off: nothing read but the switch, no alert', async () => {
    await wrote(RECORD_SPIKE_MIN + 3, H11 + 60_000);
    const { db, sql } = countingDb();
    expect(await checkRecordVolume({ DB: db }, T)).toBe('off');
    expect(sql.length).toBeGreaterThan(0);
    expect(sql.every((q) => q.includes('env_settings'))).toBe(true);
    // An unreadable switch (before migration 0040) is off too.
    expect(await checkRecordVolume({ DB: countingDb({ match: 'env_settings', error: 'D1_ERROR: no such table: env_settings' }).db }, T)).toBe('off');
    expect(await volumeEvents()).toEqual([]);
  });

  it('a quiet hour under the threshold: no alert; past it, one alert for that hour (counts only), never twice', async () => {
    await setSwitch('instant_signin', true);
    await wrote(RECORD_SPIKE_MIN, H11 + 60_000);
    expect(await checkRecordVolume(env, T)).toEqual({ records: RECORD_SPIKE_MIN, baselinePerHour: 0, threshold: RECORD_SPIKE_MIN, alerted: false, windowStart: H11 });
    expect(await volumeEvents()).toEqual([]);
    // One more, already confirmed since (the state now doesn't matter); one at the hour's end belongs to the next hour.
    await wrote(1, H11 + 3_599_999, 'confirmed');
    await wrote(1, H11 + 3_600_000);
    expect(await checkRecordVolume(env, T)).toMatchObject({ records: RECORD_SPIKE_MIN + 1, alerted: true });
    expect(await checkRecordVolume(env, T + 60_000)).toMatchObject({ alerted: true });
    const alerts = await volumeEvents();
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ app_id: null, scope_id: null, org_id: null });
    expect(JSON.parse(alerts[0]!.detail_json as string)).toEqual({ windowStart: H11, records: RECORD_SPIKE_MIN + 1, baselinePerHour: 0, threshold: RECORD_SPIKE_MIN });
  });

  it('a busy day raises the bar: the same hour is no spike after 24 hours averaging more than a fifth of it', async () => {
    await setSwitch('instant_signin', true);
    await wrote(RECORD_SPIKE_MIN + 1, H11 + 60_000);
    // 24 × 50 records in the 24 hours before: an average of 50 an hour, a threshold of 250.
    await wrote(24 * 50, H11 - 12 * HOUR);
    expect(await checkRecordVolume(env, T)).toEqual({ records: RECORD_SPIKE_MIN + 1, baselinePerHour: 50, threshold: 50 * RECORD_SPIKE_FACTOR, alerted: false, windowStart: H11 });
    // Records older than the 24 hours don't count.
    await wrote(24 * 50, H11 - 25 * HOUR);
    expect(await checkRecordVolume(env, T)).toMatchObject({ baselinePerHour: 50 });
    expect(await volumeEvents()).toEqual([]);
  });

  it('the API’s hourly run makes the check for the hour before it (wired in `scheduled`)', async () => {
    await setup();
    const at = Date.UTC(2025, 0, day, 13, 10); // The hourly run at 13:10 (D1141: minute 10 only) checks 12:00 to 13:00.
    await wrote(RECORD_SPIKE_MIN + 1, Date.UTC(2025, 0, day, 12, 30));
    const ctx = createExecutionContext();
    await worker.scheduled(createScheduledController({ cron: '0 * * * *', scheduledTime: at }), env, ctx);
    await waitOnExecutionContext(ctx);
    const alerts = (await events('fingerprint_write_volume')).filter((e) => JSON.parse(e.detail_json as string).windowStart === Date.UTC(2025, 0, day, 12));
    expect(alerts.map((e) => JSON.parse(e.detail_json as string).records)).toEqual([RECORD_SPIKE_MIN + 1]);
  });

  it('the hourly run carries on when the count fails: the failure is logged, the run resolves, the other hourly work still runs', async () => {
    await setup();
    const lines: string[] = [];
    for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')));
    const { db } = countingDb({ match: 'COUNT(*) AS n FROM wallet_fingerprints', error: 'D1_ERROR: boom' });
    const ctx = createExecutionContext();
    await expect(worker.scheduled(createScheduledController({ cron: '0 * * * *', scheduledTime: Date.UTC(2025, 0, day, 14, 10) }), { ...env, DB: db }, ctx)).resolves.toBeUndefined();
    await waitOnExecutionContext(ctx);
    const text = lines.join('\n');
    expect(text).toMatch(/fingerprint_record_volume[^\n]*internal|internal[^\n]*fingerprint_record_volume/u);
    expect(text).toContain('fingerprint_logs_pruned');
  });

  it('a failed read answers null and alerts nothing (the run goes on)', async () => {
    await setSwitch('instant_signin', true);
    expect(await checkRecordVolume({ DB: countingDb({ match: 'FROM wallet_fingerprints', error: 'D1_ERROR: boom' }).db }, T)).toBeNull();
    expect(await volumeEvents()).toEqual([]);
  });
});

// The deployed-env check (scripts/lib/instant-signin-check.ts, `check-instant-signin`) is run against sandbox-dev at any
// time, so what it sends must change nothing there. These are its requests, against this Worker: an empty body to each
// vault route, Home's route without a Home identity, GET /v1/app's vault read, and (the switch off only) a well-formed
// lookup that is not signed. Each is refused, or answered, before any row, alert or relay.
describe('the deployed-env check’s requests change nothing (check-instant-signin)', () => {
  const VAULT_ROUTES = ['/v1/wallets/lookup', '/v1/wallets/fingerprints', '/v1/wallets/fingerprints/confirm', '/v1/wallets/fingerprints/withdraw', '/v1/wallets/early-addresses/discarded', '/v1/wallets/fingerprints/unverified'];
  const TABLES = ['wallet_fingerprints', 'wallet_lookups', 'security_events', 'fingerprint_withdrawals', 'fingerprint_holds', 'fingerprint_hold_releases', 'fingerprint_pending_withdrawn', 'env_settings', 'env_setting_changes', 'user_events'];
  const snapshot = async () => Promise.all(TABLES.map(async (t) => `${t}:${(await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${t}`).first<{ n: number }>())!.n}`));
  /** The check's unsigned lookup (instant-signin-check.ts unsignedLookup): a placeholder token, zero key and signature. */
  const unsignedLookup = (now: number) => ({ jwt: 'instant-signin-check.not-a-token.unsigned', sessionPublicKey: new Array(32).fill(0), expiresAtMs: now + 10 * 60_000, salt: new Array(16).fill(0), keyIndex: 0, maxUses: 1, issuedAtMs: now, signature: new Array(64).fill(0) });

  for (const on of [false, true]) {
    it(`the switch ${on ? 'on' : 'off'}: each route refuses {} (400 bad_request; Home 401 missing_home_identity), GET /v1/app ${on ? 'carries instantSignin' : 'has no early field'}${on ? '' : ', the unsigned lookup is {known: false}'}; no row, no alert, no relay`, async () => {
      const s = await setup({ off: !on });
      if (on) await env.DB.prepare('UPDATE apps SET early_addresses = 1 WHERE id = ?1').bind(s.app.id).run();
      // Rows a real sign-in would have left, so a change to any of them would show.
      await putRow(s.userId, 'evm', addressesOf().evm, 'on_chain');
      const before = await snapshot();
      const sentBefore = s.near.sent.length;

      const app = await call('/v1/app', { method: 'GET', headers: vaultHeaders(s.app) });
      expect(app.status).toBe(200);
      const config = await json(app);
      if (on) expect({ instantSignin: config.instantSignin, earlyAddresses: config.earlyAddresses }).toEqual({ instantSignin: true, earlyAddresses: true });
      else expect(['instantSignin', 'earlyAddresses'].filter((f) => f in config)).toEqual([]);

      for (const path of VAULT_ROUTES) {
        const r = await call(path, { headers: vaultHeaders(s.app), body: {} });
        expect([path, r.status, (await json(r)).code]).toEqual([path, 400, 'bad_request']);
      }
      const home = await call(HOME_FINGERPRINT_WITHDRAW_ENDPOINT, { headers: { origin: AUTH }, body: {} });
      expect([home.status, (await json(home)).code]).toEqual([401, 'missing_home_identity']);
      if (!on) {
        const r = await call('/v1/wallets/lookup', { headers: vaultHeaders(s.app), body: unsignedLookup(Date.now()) });
        expect([r.status, await json(r)]).toEqual([200, { known: false }]);
      }

      expect(await snapshot()).toEqual(before);
      expect(s.near.sent.length).toBe(sentBefore);
      // Nothing on chain was read for a refused body: the requests stop before the switch, the token and the views.
      expect(s.near.viewCalls.filter((v) => ['get_wallet_fingerprints', 'get_session_opened', 'get_session'].includes(v.method))).toEqual([]);
    });
  }

  it('the switch turned on between the check’s GET /v1/app and its unsigned lookup: 401 invalid_token, no row, no alert, no relay, no lookup budget counted', async () => {
    const s = await setup();
    await putRow(s.userId, 'evm', addressesOf().evm, 'on_chain');
    const before = await snapshot();
    const sentBefore = s.near.sent.length;
    // Every rate-limiter object the request asks for, by name (the lookup's budgets are `lookup-id:` and `app:` objects).
    const names: string[] = [];
    const real = env.RATE_LIMITER;
    const RATE_LIMITER = new Proxy(real, {
      get(t, k) {
        if (k === 'idFromName')
          return (n: string) => {
            names.push(n);
            return t.idFromName(n);
          };
        const v = Reflect.get(t, k) as unknown;
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
      },
    });
    const r = await call('/v1/wallets/lookup', { headers: vaultHeaders(s.app), body: unsignedLookup(Date.now()), env: { RATE_LIMITER } });
    expect([r.status, (await json(r)).code]).toEqual([401, 'invalid_token']);
    expect(await snapshot()).toEqual(before);
    expect(s.near.sent.length).toBe(sentBefore);
    expect(names.filter((n) => n.includes('lookup-id:') || n.includes(`app:${s.app.id}`))).toEqual([]);
    // The recorder sees a budget's object when one is asked for (so the empty list above means none was).
    limiter({ ...env, RATE_LIMITER } as typeof env, 'lookup-id:canary');
    expect(names.some((n) => n.includes('lookup-id:canary'))).toBe(true);
  });
});
