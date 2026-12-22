// hana-signer views through the manifest's RPC (and its fallback), read only: the issuer holds no chain-write key.
// Every answer is size-capped and shape-checked; the scope and config reads are cached 60 s per isolate (spec
// "Endpoints": "its scope must hold the email client (cached chain read, 60 s)"). Identity and account reads are never
// cached: the join an auto_link token commits to is read at minting (D133).
import { HOME_EMAIL_AUDIENCE } from '@hana-id/core/home';
import { base64Encode } from './bytes.ts';
import { readCapped, globalFetch } from './http.ts';
import { EMAIL_PROVIDER } from './layouts.ts';

export const RPC_TIMEOUT_MS = 8000;
export const RPC_MAX_RESPONSE_BYTES = 1024 * 1024;
export const VIEW_CACHE_MS = 60_000;

export class ChainUnavailable extends Error {}

/** What a request's reads tell its log line (timing.ts); neither call throws. */
export interface ChainSeen {
  /** A `get_scope` was asked for: answered from the cache, or read from a provider. */
  scopeRead(held: boolean): void;
  /** A provider gave no answer and the next one is asked. */
  rpcFailover(): void;
}

export interface ScopeView {
  clients: [string, string][];
  allowShared: boolean;
  /** The scope's owner-action counter (`get_scope().action_nonce`): a client proof commits to its current value. */
  actionNonce: number;
}

export interface IdentityView {
  key: string;
  status: 'own' | 'member' | 'pending';
  opened: boolean;
  root: { provider: string; sub: string } | null;
  accountEpoch: number;
}

export interface AccountView {
  root: { provider: string; sub: string };
  members: { key: string; provider: string; active: boolean }[];
  epoch: number;
  unlinked: string[];
  /**
   * The removal of the passkey this account was made with (contract layout v7, `retirement`): waiting, or in force.
   * Absent: none, or a contract before v7.
   */
  retirement?: RetirementView;
}

/** A removal as `get_account` shows it (docs/contract-interface.md "Removing a passkey (v7)"). */
export interface RetirementView {
  /** Identity key (hex) of who asked. */
  requestedBy: string;
  requestedAtMs: number;
  /** When it takes force (while it waits); when it took force (once in force). */
  effectiveAtMs: number;
  inForce: boolean;
}

/** The two RPC providers gave different answers for one account: neither is believed (as the vault's notice read, D962). */
export class ChainDisagreement extends ChainUnavailable {}

export interface Chain {
  /** `fresh`: skip the 60 s cache (client proofs read the current `action_nonce`). */
  scope(scopeId: string, fresh?: boolean, seen?: ChainSeen): Promise<ScopeView | null>;
  /** Google clients shared now (`get_config().shared_clients`, matured pending ones included). */
  sharedGoogleClients(seen?: ChainSeen): Promise<string[]>;
  /** `get_config().unrecorded_wallets` (D135): links are refused on chain while it is true. */
  unrecordedWallets(seen?: ChainSeen): Promise<boolean>;
  /**
   * Whether `("email", "hana-home")` is an exit client in force (`get_config().exit_clients`, or a pending addition whose
   * time has come): Hana Home's email route. An older contract, an empty list or a pending entry read as false.
   */
  homeEmailExit(seen?: ChainSeen): Promise<boolean>;
  identity(scopeId: string, provider: string, sub: string, seen?: ChainSeen): Promise<IdentityView>;
  account(scopeId: string, provider: string, sub: string, seen?: ChainSeen): Promise<AccountView | null>;
  /**
   * `get_config().retire_delay_ms`: how long a passkey's removal waits, in force now. Null on a contract before layout
   * v7 (no such field): there the two removal actions do not exist, and everything about them stays off.
   */
  retireDelayMs(seen?: ChainSeen): Promise<number | null>;
  /**
   * `account`, asked of the first two RPC providers side by side, each on its own (no failover inside a read): the
   * two answers must be the same, else `ChainDisagreement`. With one provider configured, that one is asked. A
   * removal notice is sent only on this read (docs/passkey-spec.md "Removing a passkey", section 6).
   */
  accountOnBoth(scopeId: string, provider: string, sub: string): Promise<AccountView | null>;
}

const isU64 = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

/** `get_account`'s answer, shape-checked (`retirement` absent or null reads as none). Throws `ChainUnavailable`. */
export function parseAccount(raw: unknown): AccountView | null {
  if (raw === null) return null;
  if (!isObj(raw) || !isRef(raw.root) || !Array.isArray(raw.members) || !Number.isSafeInteger(raw.epoch)) throw new ChainUnavailable('get_account: unexpected answer');
  const members = raw.members.map((m) => {
    if (!isObj(m) || !isHex32(m.key) || typeof m.provider !== 'string' || typeof m.active !== 'boolean') throw new ChainUnavailable('get_account: unexpected member');
    return { key: m.key, provider: m.provider, active: m.active };
  });
  const unlinked = Array.isArray(raw.unlinked) ? raw.unlinked.filter(isHex32) : [];
  const r = raw.retirement;
  let retirement: RetirementView | undefined;
  if (r !== undefined && r !== null) {
    if (!isObj(r) || !isHex32(r.requested_by) || !isU64(r.requested_at_ms) || !isU64(r.effective_at_ms) || typeof r.in_force !== 'boolean') throw new ChainUnavailable('get_account: unexpected retirement');
    retirement = { requestedBy: r.requested_by, requestedAtMs: r.requested_at_ms, effectiveAtMs: r.effective_at_ms, inForce: r.in_force };
  }
  return { root: { provider: raw.root.provider, sub: raw.root.sub }, members, epoch: raw.epoch as number, unlinked, ...(retirement ? { retirement } : {}) };
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
const isRef = (v: unknown): v is { provider: string; sub: string } => isObj(v) && typeof v.provider === 'string' && typeof v.sub === 'string';
const isHex32 = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/u.test(v);
const isPair = (v: unknown): v is [string, string] => Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && typeof v[1] === 'string';

export class NearChain implements Chain {
  private readonly scopeCache = new Map<string, { v: ScopeView | null; at: number }>();
  private configCache: { v: Record<string, unknown>; at: number } | null = null;

  constructor(
    private readonly rpcs: string[],
    private readonly signer: string,
    private readonly fetcher: typeof fetch = globalFetch,
    private readonly now: () => number = Date.now,
  ) {}

  /** One view call; tries each RPC in turn on a transport failure. A contract panic is not retried. */
  async view(method: string, args: Record<string, unknown>, seen?: ChainSeen): Promise<unknown> {
    return this.viewOn(this.rpcs, method, args, seen);
  }

  /** `view` over the given providers only (one: no failover). */
  private async viewOn(rpcs: readonly string[], method: string, args: Record<string, unknown>, seen?: ChainSeen): Promise<unknown> {
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: 'email-issuer',
      method: 'query',
      params: { request_type: 'call_function', finality: 'final', account_id: this.signer, method_name: method, args_base64: base64Encode(new TextEncoder().encode(JSON.stringify(args))) },
    });
    for (const [i, rpc] of rpcs.entries()) {
      if (i > 0) seen?.rpcFailover();
      let parsed: unknown;
      try {
        const res = await this.fetcher(rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(RPC_TIMEOUT_MS) });
        if (!res.ok) {
          await res.body?.cancel().catch(() => undefined);
          continue;
        }
        parsed = JSON.parse(new TextDecoder().decode(await readCapped(res.body, RPC_MAX_RESPONSE_BYTES, res.headers.get('content-length'))));
      } catch {
        continue;
      }
      const result = isObj(parsed) && isObj(parsed.result) ? parsed.result : null;
      if (!result) continue;
      if (result.error !== undefined || !Array.isArray(result.result)) throw new ChainUnavailable(`view ${method} failed`);
      try {
        return JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(Uint8Array.from(result.result as number[])));
      } catch {
        throw new ChainUnavailable(`view ${method} returned no JSON`);
      }
    }
    throw new ChainUnavailable('no RPC answered');
  }

  async scope(scopeId: string, fresh = false, seen?: ChainSeen): Promise<ScopeView | null> {
    const hit = this.scopeCache.get(scopeId);
    const held = !fresh && !!hit && this.now() - hit.at < VIEW_CACHE_MS;
    seen?.scopeRead(held);
    if (held) return hit.v;
    const raw = await this.view('get_scope', { scope_id: scopeId }, seen);
    let v: ScopeView | null = null;
    if (isObj(raw) && Array.isArray(raw.clients) && Number.isSafeInteger(raw.action_nonce)) {
      v = { clients: raw.clients.filter(isPair), allowShared: raw.allow_shared === true, actionNonce: raw.action_nonce as number };
    }
    else if (raw !== null) throw new ChainUnavailable('get_scope: unexpected answer');
    this.scopeCache.set(scopeId, { v, at: this.now() });
    return v;
  }

  private async config(fresh = false, seen?: ChainSeen): Promise<Record<string, unknown>> {
    if (!fresh && this.configCache && this.now() - this.configCache.at < VIEW_CACHE_MS) return this.configCache.v;
    const raw = await this.view('get_config', {}, seen);
    if (!isObj(raw)) throw new ChainUnavailable('get_config: unexpected answer');
    this.configCache = { v: raw, at: this.now() };
    return raw;
  }

  async sharedGoogleClients(seen?: ChainSeen): Promise<string[]> {
    const c = await this.config(false, seen);
    const now = this.now();
    const out = (Array.isArray(c.shared_clients) ? c.shared_clients.filter(isPair) : []).filter(([p]) => p === 'google').map(([, a]) => a);
    for (const p of Array.isArray(c.pending_shared_clients) ? c.pending_shared_clients : []) {
      if (isObj(p) && p.provider === 'google' && typeof p.aud === 'string' && typeof p.effective_at_ms === 'number' && p.effective_at_ms <= now && !out.includes(p.aud)) out.push(p.aud);
    }
    return out;
  }

  async unrecordedWallets(seen?: ChainSeen): Promise<boolean> {
    // Fresh: it is read right before minting a link token, and a stale `false` would only make the chain refuse.
    const c = await this.config(true, seen);
    return c.unrecorded_wallets !== false;
  }

  async homeEmailExit(seen?: ChainSeen): Promise<boolean> {
    const c = await this.config(false, seen);
    const now = this.now();
    const isHome = (p: string, a: string): boolean => p === EMAIL_PROVIDER && a === HOME_EMAIL_AUDIENCE;
    if ((Array.isArray(c.exit_clients) ? c.exit_clients.filter(isPair) : []).some(([p, a]) => isHome(p, a))) return true;
    return (Array.isArray(c.pending_exit_clients) ? c.pending_exit_clients : []).some(
      (p) => isObj(p) && typeof p.provider === 'string' && typeof p.aud === 'string' && isHome(p.provider, p.aud) && typeof p.effective_at_ms === 'number' && p.effective_at_ms <= now,
    );
  }

  async identity(scopeId: string, provider: string, sub: string, seen?: ChainSeen): Promise<IdentityView> {
    const raw = await this.view('get_identity', { scope_id: scopeId, provider, sub }, seen);
    if (!isObj(raw) || !isHex32(raw.key) || !['own', 'member', 'pending'].includes(raw.status as string) || typeof raw.opened !== 'boolean' || !Number.isSafeInteger(raw.account_epoch)) {
      throw new ChainUnavailable('get_identity: unexpected answer');
    }
    const root = raw.root === null || raw.root === undefined ? null : isRef(raw.root) ? raw.root : undefined;
    if (root === undefined) throw new ChainUnavailable('get_identity: unexpected root');
    return { key: raw.key, status: raw.status as IdentityView['status'], opened: raw.opened, root, accountEpoch: raw.account_epoch as number };
  }

  async account(scopeId: string, provider: string, sub: string, seen?: ChainSeen): Promise<AccountView | null> {
    return parseAccount(await this.view('get_account', { scope_id: scopeId, provider, sub }, seen));
  }

  async retireDelayMs(seen?: ChainSeen): Promise<number | null> {
    const c = await this.config(false, seen);
    return isU64(c.retire_delay_ms) && c.retire_delay_ms > 0 ? c.retire_delay_ms : null;
  }

  async accountOnBoth(scopeId: string, provider: string, sub: string): Promise<AccountView | null> {
    const args = { scope_id: scopeId, provider, sub };
    const urls = this.rpcs.slice(0, 2);
    if (urls.length < 2) return parseAccount(await this.viewOn(urls, 'get_account', args));
    const [a, b] = await Promise.all(urls.map(async (url) => parseAccount(await this.viewOn([url], 'get_account', args))));
    if (JSON.stringify(a ?? null) !== JSON.stringify(b ?? null)) throw new ChainDisagreement('get_account: the providers differ');
    return a ?? null;
  }
}
