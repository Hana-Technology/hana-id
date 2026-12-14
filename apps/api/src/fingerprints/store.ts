// The fingerprint rows (migration 0040's `wallet_fingerprints`; docs/instant-signin-spec.md "Record states") and the
// helpers every instant sign-in route shares. Each route names the states it reads or moves, and the migration's two
// triggers refuse any other move. Nothing here logs a row, a salt, an address, a path or a sub.
import { identityRoot } from '@hana-id/core/identity';
import { FINGERPRINT_CHAINS, FINGERPRINT_GENERATION, type FingerprintChain, isFingerprintChain } from '@hana-id/core/wallet-fingerprint';
import { eventId } from '../changes/guard.ts';
import { directoryUser } from '../directory/store.ts';
import type { Env } from '../env.ts';

/** The only derivation version the API writes and serves (DERIVATION_V1.version; the contract's list). */
export const FINGERPRINT_DERIVATION_VERSION = 1;
/** The only key index the API relays fingerprints for (the vault's). */
export const FINGERPRINT_KEY_INDEX = 0;

export type FingerprintState = 'pending' | 'on_chain' | 'confirmed' | 'disputed' | 'refused' | 'withdrawn';

export interface FingerprintRow {
  user_id: string;
  chain: FingerprintChain;
  address: string;
  salt: Uint8Array;
  state: FingerprintState;
  writer_session_pk: Uint8Array | null;
  confirmed_by_pk: Uint8Array | null;
  prior_state: FingerprintState | null;
  created_at: number;
  on_chain_at: number | null;
}

type RawRow = Omit<FingerprintRow, 'salt' | 'writer_session_pk' | 'confirmed_by_pk'> & { salt: ArrayBuffer | Uint8Array | number[]; writer_session_pk: ArrayBuffer | Uint8Array | number[] | null; confirmed_by_pk: ArrayBuffer | Uint8Array | number[] | null };

const blob = (v: ArrayBuffer | Uint8Array | number[] | null): Uint8Array | null => (v === null ? null : v instanceof Uint8Array ? new Uint8Array(v) : Array.isArray(v) ? Uint8Array.from(v) : new Uint8Array(v));

const COLUMNS = 'user_id, chain, address, salt, state, writer_session_pk, confirmed_by_pk, prior_state, created_at, on_chain_at';

/** A wallet's rows at the current generation and derivation version, key index 0, in the fixed chain order. */
export async function walletRows(db: D1Database, userId: string): Promise<FingerprintRow[]> {
  const raw = (
    await db
      .prepare(`SELECT ${COLUMNS} FROM wallet_fingerprints WHERE user_id = ?1 AND key_index = ?2 AND generation = ?3 AND derivation_version = ?4`)
      .bind(userId, FINGERPRINT_KEY_INDEX, FINGERPRINT_GENERATION, FINGERPRINT_DERIVATION_VERSION)
      .all<RawRow>()
  ).results;
  return raw
    .filter((r) => isFingerprintChain(r.chain))
    .map((r) => ({ ...r, salt: blob(r.salt)!, writer_session_pk: blob(r.writer_session_pk), confirmed_by_pk: blob(r.confirmed_by_pk) }))
    .sort((a, b) => FINGERPRINT_CHAINS.indexOf(a.chain) - FINGERPRINT_CHAINS.indexOf(b.chain));
}

/** One chain's row, or null. */
export async function walletRow(db: D1Database, userId: string, chain: FingerprintChain): Promise<FingerprintRow | null> {
  return (await walletRows(db, userId)).find((r) => r.chain === chain) ?? null;
}

export const hexOf = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

export const sameBytes = (a: Uint8Array | null, b: Uint8Array | null): boolean => !!a && !!b && a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * The wallet a session path belongs to: its account root (the path's own identity; a member's session already carries
 * its root's path) and the directory's internal id for it, worked out with USER_ID_KEY. Null for a path that isn't of
 * the scope or not at key index 0, or when the env has no directory keys.
 */
export async function pathWallet(env: Pick<Env, 'USER_ID_KEY' | 'IDENTITY_SUB_KEY'>, scopeId: string, path: string): Promise<{ userId: string; root: { provider: string; sub: string } } | null> {
  const root = identityRoot(path, scopeId);
  if (!root) return null;
  if (path.slice(path.lastIndexOf('#') + 1) !== String(FINGERPRINT_KEY_INDEX)) return null;
  const user = await directoryUser(env, scopeId, root);
  if (typeof user === 'string') return null;
  return { userId: user.internalId, root };
}

export type InstantSigninEventKind = 'fingerprint_mismatch' | 'fingerprint_conflict' | 'fingerprint_withdrawals_held' | 'lookup_budget_exhausted' | 'early_addresses_discarded' | 'fingerprint_record_unverified' | 'fingerprint_write_volume';
/** The kinds `securityEvent` writes: instant sign-in's, and D1060's passkey removal burst alarm (removal-alarm.ts, migration 0049). */
export type SecurityEventWriteKind = InstantSigninEventKind | 'passkey_removal_burst';

/**
 * One security event (the admin's Security & monitoring view and its feed email them). `idParts` make its id, so a
 * repeat of the same event is written once (`ON CONFLICT (id) DO NOTHING`, never `INSERT OR IGNORE`, which would also
 * swallow the kind's CHECK before migration 0040). Never an address, a salt, a path or a `sub` in `detail`. True when
 * written (or already there); false when the write failed (the caller logs it).
 */
export async function securityEvent(
  env: Pick<Env, 'DB'>,
  e: { kind: SecurityEventWriteKind; idParts: string[]; now: number; appId?: string | null; scopeId?: string | null; orgId?: string | null; detail: Record<string, unknown> },
): Promise<boolean> {
  try {
    await env.DB.prepare('INSERT INTO security_events (id, detected_at, kind, org_id, app_id, scope_id, detail_json) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) ON CONFLICT (id) DO NOTHING')
      .bind(await eventId(e.kind, ...e.idParts), e.now, e.kind, e.orgId ?? null, e.appId ?? null, e.scopeId ?? null, JSON.stringify(e.detail))
      .run();
    return true;
  } catch {
    return false;
  }
}

/** The start of `now`'s clock hour (ms). */
export const hourOf = (now: number): number => Math.floor(now / 3_600_000) * 3_600_000;

// ---- request bodies ----

export type Obj = Record<string, unknown>;
export const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
export const exactly = (o: Obj, keys: readonly string[]): boolean => Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));
export const bytesOf = (v: unknown, n: number): Uint8Array | null => (Array.isArray(v) && v.length === n && v.every((b) => Number.isInteger(b) && b >= 0 && b <= 255) ? Uint8Array.from(v as number[]) : null);
export const isTime = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

/** How long lookups and withdrawals are kept: the threshold reads one hour, the confirm and discard routes one day. */
export const FINGERPRINT_LOG_RETENTION_MS = 2 * 24 * 3_600_000;

/**
 * The hourly prune's log line (index.ts): `ok`; `prune_backlog` at error level when rows were left past the run's rounds
 * or time (the next run goes on, but staff look: review L11); `internal` at warn level when a statement failed.
 */
export function pruneLogLine(r: { lookups: number; withdrawals: number; backlog: boolean } | null): [{ event: string; outcome: 'ok' | 'error'; code?: string; pruned: number }, 'info' | 'warn' | 'error'] {
  if (!r) return [{ event: 'fingerprint_logs_pruned', outcome: 'error', code: 'internal', pruned: 0 }, 'warn'];
  const pruned = r.lookups + r.withdrawals;
  return r.backlog ? [{ event: 'fingerprint_logs_pruned', outcome: 'error', code: 'prune_backlog', pruned }, 'error'] : [{ event: 'fingerprint_logs_pruned', outcome: 'ok', pruned }, 'info'];
}

/** Rows the prune deletes per table per statement (so no one statement holds D1 for long). */
export const PRUNE_BATCH = 2_000;
/** The most rounds a run sends: 200,000 rows per table an hour, far above the busiest hour the budgets allow. */
export const PRUNE_MAX_ROUNDS = 100;
/** A run stops starting rounds after this long (the cron run has minutes; the other hourly jobs share it). */
export const PRUNE_TIME_BUDGET_MS = 20_000;

/**
 * The hourly prune (index.ts `scheduled`): lookups and withdrawals older than FINGERPRINT_LOG_RETENTION_MS, PRUNE_BATCH
 * rows per table per statement, round after round while a full batch came back, up to PRUNE_MAX_ROUNDS rounds and
 * PRUNE_TIME_BUDGET_MS (review L11: a fixed 20,000 rows per table a run could fall behind a busy hour for good).
 * `backlog: true` when it stopped with old rows left (index.ts logs it as an error; the next run goes on).
 * `missing` before migration 0040 (the tables don't exist: nothing to do, no warning); null when a statement failed.
 * The fingerprint rows themselves are never pruned (a withdrawn row keeps its chain from being written again at this
 * generation).
 */
export async function pruneFingerprintLogs(
  env: Pick<Env, 'DB'>,
  now: number = Date.now(),
  clock: () => number = Date.now,
): Promise<{ lookups: number; withdrawals: number; backlog: boolean } | 'missing' | null> {
  const cutoff = now - FINGERPRINT_LOG_RETENTION_MS;
  const total = { lookups: 0, withdrawals: 0, backlog: false };
  const start = clock();
  try {
    for (let round = 0; ; round++) {
      if (round >= PRUNE_MAX_ROUNDS || clock() - start >= PRUNE_TIME_BUDGET_MS) {
        total.backlog = true;
        break;
      }
      const [a, b] = await env.DB.batch([
        env.DB.prepare('DELETE FROM wallet_lookups WHERE id IN (SELECT id FROM wallet_lookups WHERE at < ?1 LIMIT ?2)').bind(cutoff, PRUNE_BATCH),
        env.DB.prepare('DELETE FROM fingerprint_withdrawals WHERE id IN (SELECT id FROM fingerprint_withdrawals WHERE at < ?1 LIMIT ?2)').bind(cutoff, PRUNE_BATCH),
      ]);
      const la = a?.meta.changes ?? 0;
      const wb = b?.meta.changes ?? 0;
      total.lookups += la;
      total.withdrawals += wb;
      if (la < PRUNE_BATCH && wb < PRUNE_BATCH) break;
    }
    return total;
  } catch (e) {
    return e instanceof Error && /no such (column|table)/iu.test(e.message) ? 'missing' : null;
  }
}
