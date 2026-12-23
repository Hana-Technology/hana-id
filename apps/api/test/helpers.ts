import { KeyPair } from '@near-js/crypto';
import { baseEncode } from '@near-js/utils';
import { bls12_381 } from '@noble/curves/bls12-381';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { vi } from 'vitest';
import { RateLimiter } from '../src/rate-limiter.ts';
import worker from '../src/index.ts';
import { ckdPayload, createProofPayload, revokePayload, sessionMessage, sessionNonce } from '../src/session-crypto.ts';
import { NearMock, type RsaSigner, rsaSigner } from './near-mock.ts';
import { FINGERPRINT_CHAINS, FINGERPRINT_DERIVATION_VERSIONS, FINGERPRINT_GENERATION, type FingerprintChain, isWeakEd25519PublicKey, verifyWalletFingerprintWrite } from '@hana-id/core/wallet-fingerprint';

export const GOOGLE_ISS = 'https://accounts.google.com';
export const ORIGIN = 'https://wallet.example.com';
/**
 * The claims refused by name (docs/batch-b-spec.md "Claim allow-list"), as @hana-id/core NAMED_PII_CLAIMS; the worker
 * tests can't import core's root (scripts/test/relayed-tokens.test.ts checks the two lists agree).
 */
export const NAMED_PII_CLAIMS: readonly string[] = ['hd', 'email', 'email_verified', 'name', 'picture', 'given_name', 'family_name', 'locale', 'profile'];
/** "Google": the RSA key behind the mock JWKS that every chain() serves. */
export const google = await rsaSigner('google-test-kid');

let counter = 0;
/** Unique-ish suffix so tests don't share rate-limit windows or cache entries. */
export const uid = (): string => `${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
/**
 * A member of a workerd binding object (a D1 database or statement), for a test's Proxy around one: a method comes
 * bound to the real object. workerd keeps D1's state in private fields (`#fetcher`, `#dbSession`; since workerd
 * 1.20261207, wrangler 4.172.1), which a method called on the Proxy itself can't read.
 */
export function bindingMember(target: object, prop: string | symbol): unknown {
  const value = Reflect.get(target, prop, target) as unknown;
  return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
}
/** A valid-looking base58 publishable key. */
export const newKey = (prefix: 'pk_test_' | 'pk_live_' = 'pk_test_'): string => {
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let s = '';
  for (let i = 0; i < 32; i++) s += alphabet[Math.floor(Math.random() * alphabet.length)];
  return prefix + s;
};

export interface SeededApp {
  id: string;
  key: string;
  scope: string;
}

export async function seedPlan(id: string, perMinute: number, perDay: number, perIpMinute: number): Promise<void> {
  await env.DB.prepare('INSERT INTO plans (id, per_minute, per_day, per_ip_minute) VALUES (?1, ?2, ?3, ?4)').bind(id, perMinute, perDay, perIpMinute).run();
}

/**
 * An app as the hot DB holds it after migration 0006: its scope row (created when missing, in `org_legacy`, with the
 * environment its key's prefix names and `first_session_at` set unless `firstSession: null`), the app row, its key in
 * `app_keys`, and its origins in force (`active_from = 0`). A key on a scope of the other environment is refused by
 * the 0006 triggers, as in a deployed env.
 */
export async function seedApp(
  opts: {
    scope?: string;
    key?: string;
    status?: string;
    suspendedBy?: number;
    plan?: string;
    origins?: string[];
    firstSession?: number | null;
    firstLogin?: number | null;
    db?: D1Database;
    /** A new scope row marked as shared by several partners' apps (D915; a test scope). Apps then get their own User IDs (D919). */
    sharedScope?: boolean;
  } = {},
): Promise<SeededApp> {
  const db = opts.db ?? env.DB;
  const id = `app_${uid()}`;
  const key = opts.key ?? newKey();
  const scope = opts.scope ?? `s${uid()}`;
  const now = Date.now();
  const environment = key.startsWith('pk_live_') ? 'live' : 'test';
  // Only when the scope has no row yet (an INSERT OR IGNORE of an unmarked row over a marked scope is refused by 0026's
  // trigger, which runs before the conflict is resolved).
  if (opts.sharedScope) {
    await db
      .prepare("INSERT INTO scopes (scope_id, org_id, environment, first_session_at, created_at, assigned_at, app_user_ids) SELECT ?1, 'org_legacy', ?2, ?3, ?4, ?4, 1 WHERE NOT EXISTS (SELECT 1 FROM scopes WHERE scope_id = ?1)")
      .bind(scope, environment, opts.firstSession === undefined ? now : opts.firstSession, now)
      .run();
  } else {
    await db
      .prepare("INSERT INTO scopes (scope_id, org_id, environment, first_session_at, created_at, assigned_at) SELECT ?1, 'org_legacy', ?2, ?3, ?4, ?4 WHERE NOT EXISTS (SELECT 1 FROM scopes WHERE scope_id = ?1)")
      .bind(scope, environment, opts.firstSession === undefined ? now : opts.firstSession, now)
      .run();
  }
  // A given `db` may predate migration 0030 (no `user_ids`); env.DB has it: the mode from the scope's mark, as the API's
  // createApp writes it (D919).
  if (opts.db) {
    await db.prepare('INSERT INTO apps (id, name, scope_id, publishable_key, status, plan) VALUES (?1, ?2, ?3, ?4, ?5, ?6)')
      .bind(id, `Test ${id}`, scope, key, opts.status ?? 'active', opts.plan ?? 'free')
      .run();
  } else {
    await db
      .prepare(
        `INSERT INTO apps (id, name, scope_id, publishable_key, status, plan, user_ids)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, CASE s.app_user_ids WHEN 1 THEN 'app' WHEN 0 THEN 'scope' END FROM scopes s WHERE s.scope_id = ?3`,
      )
      .bind(id, `Test ${id}`, scope, key, opts.status ?? 'active', opts.plan ?? 'free')
      .run();
  }
  // A given `db` may predate migration 0016 (rpc-issuer's pre-0010 database), so it isn't marked.
  const firstLogin = opts.firstLogin === undefined ? now : opts.firstLogin;
  if (!opts.db && firstLogin !== null) await db.prepare('UPDATE apps SET first_login_at = ?2 WHERE id = ?1').bind(id, firstLogin).run();
  if (opts.suspendedBy) await db.prepare('UPDATE apps SET suspended_by = ?2 WHERE id = ?1').bind(id, opts.suspendedBy).run();
  await db.prepare("INSERT INTO app_keys (id, app_id, key, created_by, created_at) VALUES (?1, ?2, ?3, 'test', ?4)").bind(`key_${uid()}`, id, key, now).run();
  for (const origin of opts.origins ?? [ORIGIN]) await db.prepare('INSERT INTO app_origins (app_id, origin, active_from) VALUES (?1, ?2, 0)').bind(id, origin).run();
  return { id, key, scope };
}

/**
 * Gives the app's key the other environment's prefix by a direct D1 edit (app_keys has no update trigger), so the
 * gate's scope_conflict check, which the 0006 triggers otherwise make unreachable, can be tested.
 */
export async function forgeKeyEnvironment(app: SeededApp): Promise<SeededApp> {
  const key = newKey(app.key.startsWith('pk_live_') ? 'pk_test_' : 'pk_live_');
  await env.DB.prepare('UPDATE app_keys SET key = ?2 WHERE key = ?1').bind(app.key, key).run();
  return { ...app, key };
}

export async function call(
  path: string,
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: unknown;
    rawBody?: string;
    /** Bindings to override for this request (e.g. DO_LOCATION_HINT). */
    env?: Partial<typeof env>;
    /** Incoming `request.cf` (e.g. `{ colo: 'SIN' }`). */
    cf?: Record<string, unknown>;
    /** Execution context to pass instead of a fresh one (its waitUntil promises are then the caller's to await). */
    exec?: ExecutionContext;
  } = {},
): Promise<Response> {
  const headers = new Headers(init.headers ?? {});
  let body: string | undefined;
  if (init.rawBody !== undefined) body = init.rawBody;
  else if (init.body !== undefined) {
    body = JSON.stringify(init.body);
    headers.set('content-type', 'application/json');
  }
  if (!headers.has('cf-connecting-ip')) headers.set('cf-connecting-ip', `10.0.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`);
  const request = new Request(`https://api.test${path}`, { method: init.method ?? (body ? 'POST' : 'GET'), headers, body, cf: init.cf }) as Request<unknown, IncomingRequestCfProperties>;
  const bindings = init.env ? { ...env, ...init.env } : env;
  if (init.exec) return worker.fetch(request, bindings, init.exec);
  const ctx = createExecutionContext();
  const res = await worker.fetch(request, bindings, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

export const appHeaders = (app: { key: string }, origin = ORIGIN): Record<string, string> => ({ 'x-hana-key': app.key, origin });

export const bytes = (n: number, fill: number): number[] => Array.from({ length: n }, (_, i) => (fill + i) % 256);

/** Session key pairs by public key (JSON of the byte array), so bodies can be signed by the right key. */
const sessionKeys = new Map<string, KeyPair>();

/** A fresh Ed25519 session key; returns its 32-byte public key. */
export function newSessionKey(): number[] {
  const kp = KeyPair.fromRandom('ed25519');
  const pk = [...kp.getPublicKey().data];
  sessionKeys.set(JSON.stringify(pk), kp);
  return pk;
}

/** The key pair behind a test session key (tests that sign custom messages). */
export function sessionKeyPair(spk: number[]): KeyPair {
  const kp = sessionKeys.get(JSON.stringify(spk));
  if (!kp) throw new Error('Unknown test session key');
  return kp;
}

/** Ed25519 signature of the session key over sessionMessage(counter, payload). */
export async function signSession(spk: number[], counter: number, payload: Uint8Array): Promise<number[]> {
  return [...sessionKeyPair(spk).sign(await sessionMessage(counter, payload)).signature];
}

/**
 * A /v1/sessions body with a genuine RS256 token (signed by `google`) whose nonce commits to the body for `scope` on
 * SIGNER_ACCOUNT. `overrides` replace body fields after the nonce is computed only when `jwt` is among them; `claims`
 * replace token claims (e.g. `nonce`, `exp`, `aud`); `signer` signs the token (default `google`).
 */
export async function sessionBody(
  scope: string,
  aud: string,
  overrides: Record<string, unknown> = {},
  claims: Record<string, unknown> = {},
  signer: RsaSigner = google,
): Promise<Record<string, unknown>> {
  const body: Record<string, unknown> = {
    sessionPublicKey: newSessionKey(),
    expiresAtMs: Date.now() + 60 * 60 * 1000,
    salt: bytes(16, 3),
    keyIndex: 0,
    maxUses: 10,
    ...overrides,
  };
  if ('jwt' in overrides) return body;
  let nonce = 'unused';
  try {
    const input = {
      signer: env.SIGNER_ACCOUNT,
      scopeId: scope,
      sessionPublicKey: body.sessionPublicKey as number[],
      expiresAtMs: body.expiresAtMs as number,
      keyIndex: body.keyIndex as number,
      maxUses: body.maxUses as number,
      salt: body.salt as number[],
    };
    nonce = await sessionNonce(input);
    // The session key's proof of possession (D137), as POST /v1/sessions requires it (/v1/login replaces it).
    if (!('signature' in overrides)) body.signature = await signSession(input.sessionPublicKey, 0, await createProofPayload(input));
  } catch {
    // Malformed fields (shape tests): any nonce will do, the request is rejected first.
  }
  body.jwt = await signer.sign({ iss: GOOGLE_ISS, aud, sub: '1234567890', nonce, exp: Math.floor(Date.now() / 1000) + 3600, ...claims });
  return body;
}

/** A well-formed BLS app key (3·G1, 3·G2): /v1/derive refuses undecodable points and the identity (APIW-4). */
export const DERIVE_KEY = {
  pk1: `bls12381g1:${baseEncode(bls12_381.G1.ProjectivePoint.BASE.multiply(3n).toRawBytes(true))}`,
  pk2: `bls12381g2:${baseEncode(bls12_381.G2.ProjectivePoint.BASE.multiply(3n).toRawBytes(true))}`,
};

/** A /v1/derive body signed by the session key (unless `signature` is overridden). */
export async function deriveBody(spk: number[], overrides: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const b: Record<string, unknown> = { sessionPublicKey: spk, counter: 1, pk1: DERIVE_KEY.pk1, pk2: DERIVE_KEY.pk2, ...overrides };
  if (!('signature' in overrides)) b.signature = await signSession(spk, b.counter as number, ckdPayload(b.pk1 as string, b.pk2 as string));
  return b;
}

/** A /v1/sessions/revoke body signed by the session key (unless `signature` is overridden). */
export async function revokeBody(spk: number[], overrides: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const b: Record<string, unknown> = { sessionPublicKey: spk, counter: 2, ...overrides };
  if (!('signature' in overrides)) b.signature = await signSession(spk, b.counter as number, revokePayload());
  return b;
}

export interface Chain extends NearMock {
  sessions: Map<string, Record<string, unknown>>;
  /** aud → scope id (registered own clients, provider google). */
  clients: Record<string, string>;
  /** Shared Google client ids in force. */
  shared: string[];
  /** get_config().pending_shared_clients. */
  pendingShared: unknown[];
  /** Exit Google client ids in force; null: a pre-v4 contract (no such fields in get_config). */
  exit: (string | [string, string])[] | null;
  /** get_config().pending_exit_clients (contract v4). */
  pendingExit: unknown[];
  /** Scopes with allow_shared. */
  allowShared: Set<string>;
  /** Scope ids get_scope answers null for. */
  missingScopes: Set<string>;
  /** Google kids active on chain (get_issuer); `google`'s kid by default. */
  activeKids: Set<string>;
  /** get_config().paused. */
  paused: boolean;
  /**
   * Contract v5's session opening times (D982: `created_at_ms`, by JSON of the session key), set by create_session when
   * the chain has the fingerprint methods; a test may set or delete one (a deleted one is a session opened by v1 code).
   */
  opened: Map<string, number>;
  /**
   * Contract v5's wallet fingerprints (D982, PR 244), by `path|derivation_version`: chain → the 32-byte entry. Written
   * only by a successful `record_wallet_fingerprints`, never changed or deleted.
   */
  fingerprints: Map<string, Map<string, number[]>>;
  /**
   * Entries written but not final yet (`path|derivation_version|chain`): a view at final finality doesn't show them (an
   * optimistic one does), as a block not finalised yet or one that is then reverted.
   */
  notFinal: Set<string>;
  /** The events a successful `record_wallet_fingerprints` logged, in order (none for a call that panicked). */
  fingerprintEvents: { event: 'wallet_fingerprint_recorded' | 'wallet_fingerprint_refused'; data: Record<string, unknown> }[];
  /** get_config().sponsors (the relayer account by default); null leaves the field out (an older contract's answer). */
  sponsors: string[] | null;
  /**
   * The owner's `sessions_valid_from_ms` floor (0: none): a session opened before it reads as absent and can't be used
   * (the contract's `in_force`; the opening time is `opened`'s, else expiry minus 24 h, as `opened_no_earlier_than`).
   */
  sessionsValidFromMs: number;
}

/**
 * A NearMock wired with a tiny registry: `clients` maps aud → scope, `shared` lists shared clients, `allowShared` the
 * scopes that allow them. create_session resolves the scope like the contract (own client → its scope, which must be
 * the `scope_id` argument; shared client → `scope_id` if it allows shared login). Sessions are stored and served by
 * get_session and session_key_in_use; derive_key and revoke_session enforce the contract's session-use rules (live
 * session, counter = used + 1, the use limit for derive_key) and revoke_session leaves a tombstone, as on chain.
 * Google's JWKS serves `google`, whose kid is active on chain (`activeKids`, get_issuer); `paused` is get_config's.
 *
 * `opts.fingerprints` (D982): the chain is a v5 contract, with `get_session_opened` as contracts/hana-signer/src/sessions.rs
 * answers it (PR 244). Without it the chain is v4: the view is missing (`MethodNotFound`), as before the upgrade.
 */
export function chain(clients: Record<string, string> = {}, opts: { shared?: string[]; allowShared?: string[]; fingerprints?: boolean } = {}): Chain {
  const near: Chain = Object.assign(new NearMock(), {
    sessions: new Map<string, Record<string, unknown>>(),
    clients,
    shared: opts.shared ?? [],
    pendingShared: [] as unknown[],
    exit: null,
    pendingExit: [] as unknown[],
    allowShared: new Set(opts.allowShared ?? []),
    missingScopes: new Set<string>(),
    activeKids: new Set([google.jwk.kid]),
    paused: false,
    opened: new Map<string, number>(),
    fingerprints: new Map<string, Map<string, number[]>>(),
    notFinal: new Set<string>(),
    fingerprintEvents: [] as Chain['fingerprintEvents'],
    sponsors: [env.RELAYER_ACCOUNT] as string[] | null,
    sessionsValidFromMs: 0,
  });
  /** The contract's in_force: not revoked, and opened no earlier than the floor. */
  const inForce = (k: string, s: Record<string, unknown> | undefined): s is Record<string, unknown> =>
    s !== undefined && !s.revoked && (near.opened.get(k) ?? (s.expires_at_ms as number) - 24 * 60 * 60 * 1000) >= near.sessionsValidFromMs;
  near.jwks = { keys: [google.jwk] };
  near.views.get_issuer = (a) => (a.provider === 'google' ? { provider: 'google', iss_values: [GOOGLE_ISS, 'accounts.google.com'], kids: [...near.activeKids] } : null);
  near.views.scope_for_client = (a) => (a.provider === 'google' ? (near.clients[a.aud as string] ?? null) : null);
  near.views.get_session = (a) => {
    const k = JSON.stringify(a.session_public_key);
    const s = near.sessions.get(k);
    return inForce(k, s) ? s : null;
  };
  near.views.session_key_in_use = (a) => {
    const s = near.sessions.get(JSON.stringify(a.session_public_key));
    return s !== undefined && (s.expires_at_ms as number) > Date.now();
  };
  near.views.get_config = () => ({
    owner: 'admin.test.near',
    console_audiences: [],
    shared_clients: near.shared.map((aud) => ['google', aud]),
    pending_shared_clients: near.pendingShared,
    ...(near.exit ? { exit_clients: near.exit.map((e) => (typeof e === 'string' ? ['google', e] : e)), pending_exit_clients: near.pendingExit } : {}),
    change_delay_ms: 0,
    public_registration: false,
    paused: near.paused,
    // The owner's floor, as the contract's ConfigView has it (D1077: the API's refresher reads it).
    sessions_valid_from_ms: near.sessionsValidFromMs,
    // Links are open and every sign-in has its wallet, as for a returning person: a test about a new one says so.
    unrecorded_wallets: false,
    ...(near.sponsors ? { sponsors: near.sponsors } : {}),
  });
  near.views.get_identity = () => ({ key: 'a'.repeat(64), status: 'own', opened: true, root: null, effective_at_ms: null, account_epoch: 0 });
  near.views.get_scope = (a) => {
    const id = a.scope_id as string;
    if (near.missingScopes.has(id)) return null;
    const own = Object.entries(near.clients).filter(([, s]) => s === id).map(([aud]) => ['google', aud]);
    return { id, owners: [{ Near: { account_id: 'owner.test.near' } }], clients: own, pending: [], action_nonce: 0, created_at_ms: 1, allow_shared: near.allowShared.has(id) };
  };
  near.contract.create_session = (a) => {
    const aud = JSON.parse(atob((a.jwt as string).split('.')[1]!.replace(/-/gu, '+').replace(/_/gu, '/'))).aud as string;
    const scopeId = a.scope_id as string;
    const own = near.clients[aud];
    if (own !== undefined) {
      if (own !== scopeId) throw new Error('Token is for another app');
    } else if (near.shared.includes(aud)) {
      if (!near.allowShared.has(scopeId)) throw new Error('Scope does not allow shared login');
    } else throw new Error('Token is for an unregistered app');
    // D987 (PR 244): a key that isn't 32 bytes, or a weak one (small-order, non-canonical), never opens a session.
    const key = a.session_public_key as number[];
    if (!Array.isArray(key) || key.length !== 32) throw new Error('Session key must be a 32-byte Ed25519 public key');
    if (isWeakEd25519PublicKey(Uint8Array.from(key))) throw new Error('Session key is small-order or not canonical');
    const session = { path: `${scopeId}#google#1234567890#${a.key_index}`, scope_id: scopeId, expires_at_ms: a.expires_at_ms, max_uses: a.max_uses, used: 0 };
    near.sessions.set(JSON.stringify(a.session_public_key), session);
    if (opts.fingerprints) near.opened.set(JSON.stringify(a.session_public_key), Date.now());
    return session;
  };
  if (opts.fingerprints) {
    // get_session_opened: the opening time of a live session only (none, revoked or expired: null; v1-opened: null).
    near.views.get_session_opened = (a) => {
      const k = JSON.stringify(a.session_public_key);
      const s = near.sessions.get(k);
      if (!inForce(k, s) || Date.now() >= (s.expires_at_ms as number)) return null;
      return near.opened.get(k) ?? null;
    };
    // get_wallet_fingerprints (PR 244, fingerprints.rs): `Invalid path` for anything but scope#provider#sub#key_index
    // (key_index plain decimal below 2^31); generation 1; the entries in the fixed chain order, [] when there are none.
    near.views.get_wallet_fingerprints = (a) => {
      const path = a.path as string;
      const parts = typeof path === 'string' ? path.split('#') : [];
      if (parts.length !== 4 || !parts[0] || !/^[a-z][a-z0-9_-]{0,31}$/u.test(parts[1]!) || !parts[2] || !/^(?:0|[1-9]\d{0,9})$/u.test(parts[3]!) || Number(parts[3]) >= 2 ** 31) throw new Error('Invalid path');
      const stored = near.fingerprints.get(`${path}|${a.derivation_version as number}`) ?? new Map<string, number[]>();
      const shown = (c: string) => stored.has(c) && !(near.viewFinality === 'final' && near.notFinal.has(`${path}|${a.derivation_version as number}|${c}`));
      return { generation: FINGERPRINT_GENERATION, entries: FINGERPRINT_CHAINS.filter(shown).map((c) => ({ chain: c, entry: stored.get(c)! })) };
    };
    // record_wallet_fingerprints (PR 244): the contract's checks in its order, each a panic (so nothing is written and
    // nothing logged); then each entry `recorded`, `same` or `different`, written once; the events only on success.
    // The arguments are deserialized before any of its code runs (an entry not 32 bytes, a chain not a string).
    near.contract.record_wallet_fingerprints = (a) => {
      const isBytes = (v: unknown, n?: number) => Array.isArray(v) && (n === undefined || v.length === n) && v.every((b) => Number.isInteger(b) && b >= 0 && b <= 255);
      const shaped =
        isBytes(a.session_public_key) &&
        isBytes(a.signature) &&
        Number.isInteger(a.derivation_version) &&
        (a.derivation_version as number) >= 0 &&
        (a.derivation_version as number) < 2 ** 32 &&
        Array.isArray(a.entries) &&
        (a.entries as unknown[]).every((e) => typeof e === 'object' && e !== null && typeof (e as { chain?: unknown }).chain === 'string' && isBytes((e as { entry?: unknown }).entry, 32));
      if (!shaped) throw new Error('Failed to deserialize input from JSON');
      if (near.paused) throw new Error('Paused');
      const k = JSON.stringify(a.session_public_key);
      const s = near.sessions.get(k);
      if (!inForce(k, s)) throw new Error('No such session');
      if (Date.now() >= (s.expires_at_ms as number)) throw new Error('Session expired');
      if ((s.used as number) < 1) throw new Error('Session has not been used');
      const dv = a.derivation_version as number;
      if (!(FINGERPRINT_DERIVATION_VERSIONS as readonly number[]).includes(dv)) throw new Error('Unknown derivation version');
      const entries = a.entries as { chain: string; entry: number[] }[];
      if (!Array.isArray(entries) || entries.length < 1 || entries.length > 3) throw new Error('A write carries 1 to 3 entries');
      // assert_entries: per entry in order, its rank against the one before it only (as fingerprints.rs does).
      let last = -1;
      for (const e of entries) {
        const i = (FINGERPRINT_CHAINS as readonly string[]).indexOf(e.chain);
        if (i < 0) throw new Error('Unknown chain');
        if (i === last) throw new Error('A chain appears twice');
        if (i < last) throw new Error('Entries out of order (stellar, evm, near)');
        if (e.entry.every((b) => b === 0)) throw new Error("An entry can't be all zeros");
        last = i;
      }
      // verify_session_signature: the key's length, then D987's weak-key refusal, then the signature's length and check.
      const sessionKey = a.session_public_key as number[];
      if (sessionKey.length !== 32) throw new Error('Bad session key');
      if (isWeakEd25519PublicKey(Uint8Array.from(sessionKey))) throw new Error('Session key is small-order or not canonical');
      if (!Array.isArray(a.signature) || (a.signature as number[]).length !== 64) throw new Error('Signature must be 64 bytes');
      const path = s.path as string;
      const write = { signer: env.SIGNER_ACCOUNT, path, generation: FINGERPRINT_GENERATION, derivationVersion: dv, entries: entries.map((e) => ({ chain: e.chain as FingerprintChain, entry: Uint8Array.from(e.entry) })) };
      if (!verifyWalletFingerprintWrite(Uint8Array.from(a.session_public_key as number[]), write, Uint8Array.from(a.signature as number[]))) throw new Error('Invalid session signature');
      // parse_path: a stored path not of the form scope#provider#sub#key_index (canonical, below 2^31).
      const parts = path.split('#');
      if (parts.length !== 4 || !parts[0] || !/^[a-z][a-z0-9_-]{0,31}$/u.test(parts[1]!) || !parts[2] || !/^(?:0|[1-9]\d{0,9})$/u.test(parts[3]!) || Number(parts[3]) >= 2 ** 31) throw new Error('Corrupt session path');
      const key = `${path}|${dv}`;
      const stored = new Map(near.fingerprints.get(key) ?? []);
      const keyIndex = Number(path.split('#')[3]);
      const results: string[] = [];
      const events: Chain['fingerprintEvents'] = [];
      for (const e of entries) {
        const have = stored.get(e.chain);
        const data = { identity_key: '<hex>', key_index: keyIndex, generation: FINGERPRINT_GENERATION, derivation_version: dv, chain: e.chain };
        if (!have) {
          stored.set(e.chain, [...e.entry]);
          results.push('recorded');
          events.push({ event: 'wallet_fingerprint_recorded', data });
        } else if (have.every((b, j) => b === e.entry[j])) results.push('same');
        else {
          results.push('different');
          events.push({ event: 'wallet_fingerprint_refused', data });
        }
      }
      // The last step: state and events together (a panic above leaves both untouched).
      near.fingerprints.set(key, stored);
      near.fingerprintEvents.push(...events);
      return results;
    };
  } else {
    // A v4 contract has no such method: the call fails in the signer's receipt.
    near.contract.record_wallet_fingerprints = () => ({ Failure: { ActionError: { index: 0, kind: { FunctionCallError: { MethodResolveError: 'MethodNotFound' } } } } });
  }
  /** The contract's live_session: the stored session unless missing, revoked or opened before the floor. */
  const live = (a: Record<string, unknown>): Record<string, unknown> => {
    const k = JSON.stringify(a.session_public_key);
    const s = near.sessions.get(k);
    if (!inForce(k, s)) throw new Error('No such session');
    return s;
  };
  // use_session's checks in the contract's order (the signature was checked by the API); a use bumps `used`.
  near.contract.derive_key = (a) => {
    const s = live(a);
    if (Date.now() >= (s.expires_at_ms as number)) throw new Error('Session expired');
    if ((s.used as number) >= (s.max_uses as number)) throw new Error('Session use limit reached');
    if (a.counter !== (s.used as number) + 1) throw new Error('Wrong counter (replayed or out of order)');
    near.sessions.set(JSON.stringify(a.session_public_key), { ...s, used: a.counter });
    return { big_y: 'bls12381g1:Y', big_c: 'bls12381g1:C' };
  };
  near.contract.revoke_session = (a) => {
    // Like the contract: no expiry or use limit check, `used` unchanged, and a revoked session stays as a tombstone
    // until it expires (get_session hides it).
    const s = live(a);
    if (a.counter !== (s.used as number) + 1) throw new Error('Wrong counter (replayed or out of order)');
    near.sessions.set(JSON.stringify(a.session_public_key), { ...s, revoked: true });
    return null;
  };
  near.install();
  return near;
}

/**
 * The instant a test pinned by `startOfMinuteClock` starts at, for a real time `t`: a second into a minute, and never
 * into the last minute of an hour (that one is skipped for the next hour's first), so a fixed minute window has 59 s
 * left and a fixed hour or UTC-day window at least that (every UTC day starts on an hour). Exported for its own test.
 */
export function minuteStartFor(t: number): number {
  const target = t - (t % 60_000) + 1000;
  return 3_600_000 - (target % 3_600_000) < 60_000 ? target + 60_000 : target;
}

/**
 * For tests of fixed windows on RateLimiter objects (minute, hour, UTC day): shifts this isolate's clock (the Worker and
 * its objects share it with the test) to `minuteStartFor(now)`, with time still running, so a run never straddles a
 * window boundary. Call it first in the test, before anything is counted. Undone by vi.restoreAllMocks().
 */
export async function startOfMinuteClock(): Promise<void> {
  await startOfMinuteClockAhead(0);
}

/**
 * `startOfMinuteClock` on this isolate's clock moved `aheadMs` on first (a file's `midDayAhead`): a second into a minute
 * of the moved clock, with time still running. Undone by vi.restoreAllMocks().
 */
export async function startOfMinuteClockAhead(aheadMs: number): Promise<void> {
  const { vi } = await import('vitest');
  // On top of a clock already moved (a second call, or a test's own mock): spying again reuses the same spy, so the
  // clock it moves is the spy's current implementation, never the spy itself (that would recurse).
  const now = Date.now;
  const real = vi.isMockFunction(now) ? (now.getMockImplementation() ?? (() => new Date().getTime())) : now.bind(Date);
  const t = real() + aheadMs;
  const offset = t - minuteStartFor(t);
  vi.spyOn(Date, 'now').mockImplementation(() => real() + aheadMs - offset);
}

/**
 * For a file whose tests reach hours either side of their own time and count UTC-day windows (rows aged an hour back,
 * a reconcile an hour past a deadline, all settled into one day's budget): how far to move the file's clock, 0 or 12
 * hours, so it is at least `marginMs` (under 6 hours) from a UTC midnight at `t`, the file's start. Decided once per
 * file and given to every test's `startOfMinuteClockAhead`, so the file's clock runs on without a jump between its tests;
 * a 12-hour move keeps the minute and the hour boundaries where they were.
 */
export function midDayAhead(marginMs: number, t: number = Date.now()): number {
  const into = t % 86_400_000;
  return into < marginMs || into >= 86_400_000 - marginMs ? 12 * 3_600_000 : 0;
}

/**
 * For long request loops (as the email issuer's test harness, apps/email-issuer/test/helpers.ts): a signal aborted when
 * this try of the test ends. Vitest doesn't stop a try that ran past its time limit: its body keeps sending requests
 * while the retry runs, into the same objects (shown 2026-12-11). A loop that calls `throwIfAborted()` each turn stops
 * instead. Pass the test context's `onTestFinished`; not the context's `signal`, which vitest 4 hands the retry already
 * aborted by the first try's timeout.
 */
export function tryEnded(onTestFinished: (fn: () => void) => void): AbortSignal {
  const ended = new AbortController();
  onTestFinished(() => ended.abort(new Error('this try of the test has ended (its time limit, or a retry started)')));
  return ended.signal;
}

/**
 * For tests of Cloudflare Rate Limiting bindings (their own clock, outside this isolate): waits, if needed, until at
 * least `headroomMs` remain in the current minute, so the counted requests fall into one window.
 */
export async function minuteHeadroom(headroomMs = 8000): Promise<void> {
  // The real clock (`new Date()` doesn't follow a spied Date.now): the windows it waits for are on it.
  const left = 60_000 - (new Date().getTime() % 60_000);
  if (left < headroomMs) await new Promise((r) => setTimeout(r, left + 250));
}

/**
 * The time limit of a test that waits with `minuteHeadroom` for 15 s or more of the minute: up to that long is a real
 * wait, by the clock alone, and the file's usual 30 s must still be there for the test's own requests.
 */
export const MINUTE_WAIT_LIMIT_MS = 60_000;

/**
 * D935 (after PR 161's focused review): every rate limiter object's `reserveFresh` answers `'stale'`, as when a stall
 * after the request's freshness check took the object's clock past it (the objects run in this isolate); undone by
 * `vi.restoreAllMocks()`.
 */
export function staleMarkers(): void {
  vi.spyOn(RateLimiter.prototype, 'reserveFresh').mockResolvedValue('stale');
}
