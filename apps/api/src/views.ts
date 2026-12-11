// On-chain views used for the API's early scope checks, with small per-isolate caches.
import { hex } from './bytes.ts';
import type { Env } from './env.ts';
import { issuerKids } from './issuer-keys.ts';
import { nearRpc, VIEW_TIMEOUT_MS } from './near/rpc.ts';

export class TtlCache<V> {
  private readonly map = new Map<string, { value: V; until: number }>();
  constructor(
    private readonly ttlMs: number,
    private readonly maxEntries = 2000,
  ) {}

  get(key: string, now = Date.now()): V | undefined {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (hit.until <= now) {
      this.map.delete(key);
      return undefined;
    }
    return hit.value;
  }

  /** `ttlMs` overrides the cache's TTL for this entry. */
  set(key: string, value: V, now = Date.now(), ttlMs = this.ttlMs): void {
    if (this.map.size >= this.maxEntries) {
      const oldest = this.map.keys().next();
      if (!oldest.done) this.map.delete(oldest.value);
    }
    this.map.set(key, { value, until: now + ttlMs });
  }

  /** Replaces an unexpired entry's value, keeping its expiry. Does nothing if there is none. */
  update(key: string, change: (value: V) => V, now = Date.now()): void {
    const hit = this.map.get(key);
    if (hit && hit.until > now) hit.value = change(hit.value);
  }

  delete(key: string): void {
    this.map.delete(key);
  }

  /** Drops every entry whose value matches. */
  deleteWhere(match: (value: V) => boolean): void {
    for (const [key, hit] of this.map) if (match(hit.value)) this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }
}

/** Session as returned by `get_session`. */
export interface SessionView {
  path: string;
  scope_id: string;
  expires_at_ms: number;
  max_uses: number;
  used: number;
}

/**
 * (provider, aud) → scope id, ≤ 60 s; "no scope" (null) only ≤ 10 s, like the scope view, so a client added by an
 * executed AddClient is usable as soon as /v1/app reports it. Entries for a scope (and all nulls) are dropped after
 * every owner action relayed in this isolate.
 */
const scopeCache = new TtlCache<string | null>(60_000);
const NO_SCOPE_TTL_MS = 10_000;
/**
 * session public key → session, ≤ 10 s. Misses (null) are not cached: a session may have just been created. `used` is
 * kept in step with this isolate's own successful derives on that same session (recordSessionUse); other isolates'
 * uses are not seen.
 */
const sessionCache = new TtlCache<SessionView>(10_000);

/** A shared-client addition still in its timelock (`set_shared_clients` additions wait `change_delay_ms`). */
export interface PendingSharedClient {
  client: [string, string];
  effective_at_ms: number;
}

/** `get_config()`: only the fields the API uses. */
export interface ConfigView {
  console_audiences: [string, string][];
  /** Hana's shared login clients `[provider, aud]` in force when read (matured pending additions included). */
  shared_clients: [string, string][];
  /** Additions not in force when read; one counts as shared once `effective_at_ms` has passed (the view may be cached). */
  pending_shared_clients: PendingSharedClient[];
  /** The contract is paused (governance batch): token paths, derive_key and the executors panic `Paused`. */
  paused: boolean;
  /** Hana Home's exit clients in force when read (contract v4, D468; empty on an older contract: fail closed). */
  exit_clients: [string, string][];
  /** Exit-client additions not in force when read; one counts once `effective_at_ms` has passed (the view may be cached). */
  pending_exit_clients: PendingSharedClient[];
  /**
   * Links can be made (contract v3, `unrecorded_wallets` false; D135). False on a contract before v3 (no such field)
   * and while the owner hasn't accepted the wallets opened before v3: every link panics then.
   */
  links_open: boolean;
  /**
   * The wait of a passkey's removal, ms (contract layout v7: `retire_root`, `cancel_retire_root`). Null on a contract
   * before v7, which has no such field and neither method: everything about removing a passkey is then off (retire.ts).
   */
  retire_delay_ms: number | null;
}

export interface PendingChangeView {
  id: number;
  change: unknown;
  unlock_at_ms: number;
}

/** `get_scope(scope_id)`: only the fields the API uses. */
export interface ScopeView {
  id: string;
  owners: unknown[];
  clients: [string, string][];
  pending: PendingChangeView[];
  action_nonce: number;
  /** Users may log in through Hana's shared clients into this scope. */
  allow_shared: boolean;
}

export { VIEW_TIMEOUT_MS };
/** A shared get_config read older than this is dropped (it should have settled or timed out by then). */
export const CONFIG_READ_STALE_MS = VIEW_TIMEOUT_MS + 2_000;

/** get_config, ≤ 60 s; ≤ 10 s while it says paused, so an unpause reaches logins quickly. */
const configCache = new TtlCache<ConfigView>(60_000, 1);
const PAUSED_CONFIG_TTL_MS = 10_000;
/** scope id → scope (or null), ≤ 10 s; dropped after every owner action relayed for that scope. */
const scopeViewCache = new TtlCache<ScopeView | null>(10_000);

const isPair = (v: unknown): v is [string, string] => Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && typeof v[1] === 'string';

/**
 * `get_config().pending_shared_clients`: `[{provider, aud, effective_at_ms}]`, additions still in their timelock.
 * Malformed entries are ignored (fail closed: an unreadable addition is not treated as shared).
 */
export function parsePendingShared(raw: unknown): PendingSharedClient[] {
  return parsePendingClients((raw as { pending_shared_clients?: unknown } | null)?.pending_shared_clients);
}

/** `get_config().pending_exit_clients` (contract v4): absent on an older contract, so no pending exit client (fail closed). */
export function parsePendingExit(raw: unknown): PendingSharedClient[] {
  return parsePendingClients((raw as { pending_exit_clients?: unknown } | null)?.pending_exit_clients);
}

function parsePendingClients(list: unknown): PendingSharedClient[] {
  if (!Array.isArray(list)) return [];
  return list.flatMap((e: unknown) => {
    const o = e as { provider?: unknown; aud?: unknown; effective_at_ms?: unknown } | null;
    return o && typeof o.provider === 'string' && typeof o.aud === 'string' && typeof o.effective_at_ms === 'number'
      ? [{ client: [o.provider, o.aud] as [string, string], effective_at_ms: o.effective_at_ms }]
      : [];
  });
}

/**
 * A get_config read in flight: concurrent misses (a login's scope and governance checks) share it. Self-healing: a
 * read that hasn't settled within CONFIG_READ_STALE_MS (one whose request was cancelled before its fetch answered, so
 * neither the answer nor the timeout ever arrives) is no longer shared, and the next caller reads again.
 */
let configRead: Promise<ConfigView> | null = null;
let configReadAt = 0;

/**
 * `fresh`: skip the cache and any read in flight (the guarded-change and owner-action checks read the console audiences
 * as they are now, so a console audience the owner just dropped stops counting at once).
 */
export async function getConfig(env: Env, opts: { fresh?: boolean } = {}): Promise<ConfigView> {
  const cached = opts.fresh ? undefined : configCache.get('config');
  if (cached) return cached;
  if (configRead && !opts.fresh && Date.now() - configReadAt < CONFIG_READ_STALE_MS) return configRead;
  configReadAt = Date.now();
  const read = (async () => {
    const raw = await nearRpc(env).view<{ console_audiences?: unknown; shared_clients?: unknown; paused?: unknown; unrecorded_wallets?: unknown } | null>(env.SIGNER_ACCOUNT, 'get_config', {});
    const value: ConfigView = {
      console_audiences: Array.isArray(raw?.console_audiences) ? raw.console_audiences.filter(isPair) : [],
      shared_clients: Array.isArray(raw?.shared_clients) ? raw.shared_clients.filter(isPair) : [],
      pending_shared_clients: parsePendingShared(raw),
      // Only what the contract lists: an older contract has no such field and no exit client in force (fail closed).
      exit_clients: Array.isArray((raw as { exit_clients?: unknown } | null)?.exit_clients) ? ((raw as { exit_clients: unknown[] }).exit_clients).filter(isPair) : [],
      pending_exit_clients: parsePendingExit(raw),
      // Only an explicit true pauses (a v1 contract has no such field and is never paused).
      paused: raw?.paused === true,
      // Only an explicit false opens links (a pre-v3 contract has no such field: fail closed).
      links_open: raw?.unrecorded_wallets === false,
      // Only a whole, positive number: anything else is a contract before v7 (fail closed).
      retire_delay_ms: Number.isSafeInteger((raw as { retire_delay_ms?: unknown } | null)?.retire_delay_ms) && ((raw as { retire_delay_ms: number }).retire_delay_ms) > 0 ? (raw as { retire_delay_ms: number }).retire_delay_ms : null,
    };
    configCache.set('config', value, Date.now(), value.paused ? PAUSED_CONFIG_TTL_MS : undefined);
    return value;
  })();
  configRead = read;
  try {
    return await read;
  } finally {
    if (configRead === read) configRead = null;
  }
}

/**
 * provider → the kids active on chain (`get_issuer`), ≤ 60 s. A kid not in the cached set re-reads the view, at
 * most once per ISSUER_REFETCH_MIN_MS per provider and isolate (concurrent misses share one read), so a key that
 * just went live is seen within seconds while a burst of tokens with a pending kid costs one view call.
 */
const issuerCache = new TtlCache<{ kids: ReadonlySet<string>; readAt: number }>(60_000, 16);
const issuerReads = new Map<string, Promise<ReadonlySet<string>>>();
export const ISSUER_REFETCH_MIN_MS = 10_000;

async function readIssuerKids(env: Env, provider: string): Promise<ReadonlySet<string>> {
  const inFlight = issuerReads.get(provider);
  if (inFlight) return inFlight;
  const read = (async () => {
    // An issuer the contract doesn't know has no active key: every token of it would fail on chain.
    const kids = new Set(issuerKids(await nearRpc(env).view<unknown>(env.SIGNER_ACCOUNT, 'get_issuer', { provider })) ?? []);
    issuerCache.set(provider, { kids, readAt: Date.now() });
    return kids;
  })();
  issuerReads.set(provider, read);
  try {
    return await read;
  } finally {
    issuerReads.delete(provider);
  }
}

/**
 * Whether `kid` is an active key of `provider` on chain, i.e. whether `verify_token` would find it (a key still in
 * its governance delay is not). Throws when the view can't be read.
 */
export async function isIssuerKeyActive(env: Env, provider: string, kid: string, now: number = Date.now()): Promise<boolean> {
  const cached = issuerCache.get(provider, now);
  if (cached?.kids.has(kid)) return true;
  if (cached && now - cached.readAt < ISSUER_REFETCH_MIN_MS) return false;
  return (await readIssuerKids(env, provider)).has(kid);
}

/**
 * D979: /v1/login's request-independent views, started before its token check so they run beside it: `get_config`
 * and `get_issuer` of `provider`, each only when this isolate holds no unexpired answer (the caches and their 60 s are
 * unchanged; the checks that use them later join the read in flight, or find its answer). Neither takes anything from
 * the request. Only with an execution context: each read is handed to `waitUntil`, so a request that ends before it
 * (a refused token) can't leave the shared in-flight read unsettled for the isolate's later requests. Never throws. A
 * check that joins a read still in flight gets its answer, a failure included (as two requests sharing one read do);
 * a failed read caches nothing, so a check that starts after it reads the view afresh. `provider` null: `get_config`
 * alone (a token whose unverified `iss` isn't Google's).
 */
export function warmLoginViews(env: Env, exec: ExecutionContext | undefined, provider: string | null): void {
  if (!exec) return;
  const quiet = (p: () => Promise<unknown>): void => exec.waitUntil(Promise.resolve().then(p).then(() => undefined, () => undefined));
  if (!configCache.get('config')) quiet(() => getConfig(env));
  if (provider !== null && !issuerCache.get(provider)) quiet(() => readIssuerKids(env, provider));
}

/** Shared clients in force at `now`: the listed ones plus pending additions that matured since the (cached) read. */
export function effectiveSharedClients(config: ConfigView, now: number = Date.now()): [string, string][] {
  const out = [...config.shared_clients];
  for (const p of config.pending_shared_clients) {
    if (p.effective_at_ms <= now && !out.some(([a, b]) => a === p.client[0] && b === p.client[1])) out.push(p.client);
  }
  return out;
}

/** Exit clients in force at `now`: the listed ones plus pending additions that matured since the (cached) read. */
export function effectiveExitClients(config: ConfigView, now: number = Date.now()): [string, string][] {
  const out = [...config.exit_clients];
  for (const p of config.pending_exit_clients) {
    if (p.effective_at_ms <= now && !out.some(([a, b]) => a === p.client[0] && b === p.client[1])) out.push(p.client);
  }
  return out;
}

/** An exit client in force (D468). Partner logins never reach this: `checkClientScope` stays closed to it. */
export const isExitClient = (config: ConfigView, provider: string, aud: string, now: number = Date.now()): boolean =>
  effectiveExitClients(config, now).some(([p, a]) => p === provider && a === aud);

export const isSharedClient = (config: ConfigView, provider: string, aud: string, now: number = Date.now()): boolean =>
  effectiveSharedClients(config, now).some(([p, a]) => p === provider && a === aud);

/** Shared now or still pending (a client being added as shared can't also be a scope's own client). */
export const isSharedOrPending = (config: ConfigView, provider: string, aud: string): boolean =>
  config.shared_clients.some(([p, a]) => p === provider && a === aud) || config.pending_shared_clients.some(({ client: [p, a] }) => p === provider && a === aud);

/**
 * `get_scope` reads started by `warmScopeView` and still in flight, by scope id (D1040): the check that needs the view
 * moments later (`checkClientScope`) joins the read instead of starting a second one. Only warm reads are shared (each
 * is handed to `waitUntil`, so it settles); one older than CONFIG_READ_STALE_MS is no longer joined (as `getConfig`'s).
 * `forgetScope` drops the entry, so no caller after an owner action joins a read that started before it, and that
 * read's answer is then not cached either.
 */
const scopeWarm = new Map<string, { read: Promise<ScopeView | null>; at: number }>();
/**
 * After a warm `get_scope` read failed, no new warm read of that scope for this long (the warm read starts before the
 * token is checked, so a provider that is failing must not be asked again by every request that reaches it). Only the
 * warm read: `getScope` itself (the check) reads as before, and a read that answers clears it.
 */
export const SCOPE_WARM_COOLDOWN_MS = 5_000;
const scopeWarmFailed = new Map<string, number>();

function toScopeView(raw: Record<string, unknown> | null, scopeId: string): ScopeView | null {
  if (!(raw && typeof raw === 'object' && Array.isArray(raw.owners) && Array.isArray(raw.clients) && Array.isArray(raw.pending))) return null;
  return {
    id: typeof raw.id === 'string' ? raw.id : scopeId,
    owners: raw.owners,
    clients: raw.clients.filter(isPair),
    pending: raw.pending.filter(
      (p): p is PendingChangeView => typeof p === 'object' && p !== null && Number.isSafeInteger((p as PendingChangeView).id) && typeof (p as PendingChangeView).unlock_at_ms === 'number',
    ),
    // -1 when unreadable: the owner-action precheck then fails closed rather than computing a nonce at 0.
    action_nonce: typeof raw.action_nonce === 'number' ? raw.action_nonce : -1,
    allow_shared: raw.allow_shared === true,
  };
}

const viewScope = async (env: Env, scopeId: string): Promise<ScopeView | null> =>
  toScopeView(await nearRpc(env).view<Record<string, unknown> | null>(env.SIGNER_ACCOUNT, 'get_scope', { scope_id: scopeId }), scopeId);

/**
 * `fresh`: skip the cache and any warm read in flight (the RPC's owner and client checks read uncached,
 * docs/batch-c-spec.md "Apps, scopes"). Otherwise: the cached answer (≤ 10 s), else a warm read in flight for this
 * scope (`warmScopeView`; its answer, a failure included, as two callers sharing `getConfig`'s read), else the chain.
 */
export async function getScope(env: Env, scopeId: string, opts: { fresh?: boolean } = {}): Promise<ScopeView | null> {
  const cached = opts.fresh ? undefined : scopeViewCache.get(scopeId);
  if (cached !== undefined) return cached;
  const warm = opts.fresh ? undefined : scopeWarm.get(scopeId);
  if (warm && Date.now() - warm.at < CONFIG_READ_STALE_MS) return warm.read;
  const value = await viewScope(env, scopeId);
  scopeViewCache.set(scopeId, value);
  return value;
}

/**
 * D1040: `get_scope(scopeId)` started early for the wallet lookup, beside `warmLoginViews`' two reads, so a sign-in
 * through a shared client no longer reads it only after `get_config` answered (one NEAR round trip sooner). `scopeId`
 * is the app's own (its D1 row, behind the vault gate), never anything of the token. Only with an execution context
 * (the read is handed to `waitUntil`), and only when this isolate holds no unexpired answer (the cache and its 10 s
 * are unchanged), no warm read is in flight, and its unexpired `get_config`, if it has one, lists a shared client
 * (in force or pending: without one `checkClientScope` never reads the view for a sign-in). Never throws. The answer
 * is judged where it always was (`checkClientScope`), which joins the read or finds its answer; a failed read caches
 * nothing, so a check that starts after it reads the view afresh, and no warm read of that scope is started again for
 * SCOPE_WARM_COOLDOWN_MS.
 */
export function warmScopeView(env: Env, exec: ExecutionContext | undefined, scopeId: string): void {
  if (!exec) return;
  // This isolate's unexpired `get_config` lists no shared client, in force or pending: no shared sign-in can pass.
  const config = configCache.get('config');
  if (config && config.shared_clients.length === 0 && config.pending_shared_clients.length === 0) return;
  if (scopeViewCache.get(scopeId) !== undefined) return;
  const inFlight = scopeWarm.get(scopeId);
  if (inFlight && Date.now() - inFlight.at < CONFIG_READ_STALE_MS) return;
  const failedAt = scopeWarmFailed.get(scopeId);
  if (failedAt !== undefined) {
    if (Date.now() - failedAt < SCOPE_WARM_COOLDOWN_MS) return;
    scopeWarmFailed.delete(scopeId);
  }
  const entry: { read: Promise<ScopeView | null>; at: number } = {
    at: Date.now(),
    read: Promise.resolve().then(async () => {
      let value: ScopeView | null;
      try {
        value = await viewScope(env, scopeId);
      } catch (e) {
        scopeWarmFailed.set(scopeId, Date.now());
        throw e;
      }
      // Not after `forgetScope` (an owner action relayed meanwhile), nor when a newer warm read replaced this one.
      if (scopeWarm.get(scopeId) === entry) scopeViewCache.set(scopeId, value);
      return value;
    }),
  };
  scopeWarm.set(scopeId, entry);
  const forget = (): void => {
    if (scopeWarm.get(scopeId) === entry) scopeWarm.delete(scopeId);
  };
  exec.waitUntil(entry.read.then(forget, forget));
}

/**
 * Hana Home's copy of `get_scope` for its app list (docs/hana-home-spec.md "API changes"): ≤ 60 s, "no such scope" ≤ 10 s,
 * and dropped with the scope's other views after an owner action in this isolate. Display only: the login route and the
 * contract check for themselves.
 */
const homeScopeCache = new TtlCache<ScopeView | null>(60_000);

/** The cached entry, or undefined when none (null: the chain had no such scope). Costs no read. */
export const cachedHomeScope = (scopeId: string): ScopeView | null | undefined => homeScopeCache.get(scopeId);

/** `get_scope`, remembered for Home's list. Throws when the view can't be read. */
export async function readHomeScope(env: Env, scopeId: string): Promise<ScopeView | null> {
  const value = await getScope(env, scopeId);
  homeScopeCache.set(scopeId, value, Date.now(), value === null ? NO_SCOPE_TTL_MS : undefined);
  return value;
}

/** After an owner action for `scopeId`: its view, its clients and every cached "no scope" may have changed. */
export function forgetScope(scopeId: string): void {
  scopeViewCache.delete(scopeId);
  scopeWarm.delete(scopeId);
  scopeWarmFailed.delete(scopeId);
  homeScopeCache.delete(scopeId);
  scopeCache.deleteWhere((s) => s === null || s === scopeId);
}

/** This isolate's unexpired `scope_for_client` answer for (provider, aud), or undefined when none. Costs no read. */
export const cachedScopeForClient = (provider: string, aud: string): string | null | undefined => scopeCache.get(JSON.stringify([provider, aud]));

export async function scopeForClient(env: Env, provider: string, aud: string): Promise<string | null> {
  const key = JSON.stringify([provider, aud]);
  const cached = scopeCache.get(key);
  if (cached !== undefined) return cached;
  const scope = await nearRpc(env).view<string | null>(env.SIGNER_ACCOUNT, 'scope_for_client', { provider, aud });
  const value = typeof scope === 'string' ? scope : null;
  scopeCache.set(key, value, Date.now(), value === null ? NO_SCOPE_TTL_MS : undefined);
  return value;
}

/** A `get_session` answer, and whether it came from this isolate's cache rather than the chain. */
export interface SessionRead {
  session: SessionView | null;
  cached: boolean;
}

/**
 * `get_session`, from the cache unless `fresh`. A fresh read replaces the cached entry (or drops it when the session is
 * gone), except that a higher `used` cached for the same session when the answer arrives is kept: it counts a derive
 * this isolate saw executed on that session (recordSessionUse), possibly while the read was in flight, which the node
 * that answered may not show yet (`used` only grows). Such a merge keeps the entry's expiry, so a kept count lasts at
 * most 10 s past the read that cached the entry and is then re-read from chain.
 */
export async function getSession(env: Env, sessionPublicKey: number[], opts: { fresh?: boolean } = {}): Promise<SessionRead> {
  const key = hex(new Uint8Array(sessionPublicKey));
  const cached = sessionCache.get(key);
  if (cached && !opts.fresh) return { session: cached, cached: true };
  const view = await nearRpc(env).view<unknown>(env.SIGNER_ACCOUNT, 'get_session', { session_public_key: sessionPublicKey });
  if (!isSessionView(view)) {
    sessionCache.delete(key);
    return { session: null, cached: false };
  }
  // The entry as it is now, not as it was before the await: a derive of ours may have been counted meanwhile.
  const now = Date.now();
  const latest = sessionCache.get(key, now);
  if (latest && sameSession(latest, view) && latest.used > view.used) {
    const session = { ...view, used: latest.used };
    sessionCache.update(key, () => session, now);
    return { session, cached: false };
  }
  sessionCache.set(key, view, now);
  return { session: view, cached: false };
}

/** The same session, not a newer one for the same key (a key is reusable once its session expired). */
const sameSession = (a: SessionView, b: SessionView): boolean => a.path === b.path && a.scope_id === b.scope_id && a.expires_at_ms === b.expires_at_ms && a.max_uses === b.max_uses;

/**
 * Whether create_session would refuse this key ("Session key already in use"): an unexpired session holds it, revoked
 * or not. A cached unexpired session answers yes without a view call; "no" is always read fresh from chain.
 */
export async function sessionKeyInUse(env: Env, sessionPublicKey: number[], now: number): Promise<boolean> {
  const cached = sessionCache.get(hex(new Uint8Array(sessionPublicKey)));
  if (cached && cached.expires_at_ms > now) return true;
  const inUse = await nearRpc(env).view<boolean>(env.SIGNER_ACCOUNT, 'session_key_in_use', { session_public_key: sessionPublicKey });
  return inUse === true;
}

/** After our own create_session succeeds, remember the session so the first derive skips the view call. */
export function rememberSession(sessionPublicKey: number[], session: SessionView): void {
  sessionCache.set(hex(new Uint8Array(sessionPublicKey)), session);
}

/**
 * After our own derive_key with `counter`, judged against session `judged`, succeeded: if the session still cached for
 * the key is that one, it has used `counter`. Its expiry is kept, so a revocation from elsewhere is still seen within
 * 10 s of the read. `used` never goes down, so derives that complete out of order leave the highest. If another
 * session is cached for the key now (the judged one expired and the key opened a new one while the derive was in
 * flight), the use can't be attributed to it: the entry is dropped and the next request reads the chain.
 */
export function recordSessionUse(sessionPublicKey: number[], counter: number, judged: SessionView): void {
  const key = hex(new Uint8Array(sessionPublicKey));
  const now = Date.now();
  const cached = sessionCache.get(key, now);
  if (!cached) return;
  if (!sameSession(cached, judged)) {
    sessionCache.delete(key);
    return;
  }
  sessionCache.update(key, (s) => ({ ...s, used: Math.max(s.used, counter) }), now);
}

export function forgetSession(sessionPublicKey: number[]): void {
  sessionCache.delete(hex(new Uint8Array(sessionPublicKey)));
}

export function isSessionView(v: unknown): v is SessionView {
  if (typeof v !== 'object' || v === null) return false;
  const s = v as Record<string, unknown>;
  return typeof s.path === 'string' && typeof s.scope_id === 'string' && typeof s.expires_at_ms === 'number' && Number.isSafeInteger(s.max_uses) && Number.isSafeInteger(s.used);
}

/** Tests only. */
export function clearViewCaches(): void {
  scopeCache.clear();
  sessionCache.clear();
  configCache.clear();
  scopeViewCache.clear();
  homeScopeCache.clear();
  issuerCache.clear();
  issuerReads.clear();
  scopeWarm.clear();
  scopeWarmFailed.clear();
  configRead = null;
}
