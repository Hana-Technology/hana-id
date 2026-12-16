// The NEAR meta-transaction relay's billing records (D863), on the pattern of EVM sponsorship's (D852): one permanent
// record per NEAR transaction the relay sent for a user (a relayed delegate action or an account activation), so a
// future billing of partners can count what Journear paid, and a check that none is missing.
//
// - At the relay (near/relay.ts): once the relay has its answer and the transaction may have run, one D1 INSERT OR
//   IGNORE keyed on (network, tx hash), run AFTER the answer (`waitUntil`): the request path waits for nothing and
//   behaves exactly as before. Most records are final at once:
//     · an `ok` relay: the relay waited for every receipt (EXECUTED_OPTIMISTIC) and summed the gas and tokens burnt over
//       the transaction and every receipt (near/tx.ts burntGas; refund receipts burn nothing): those figures are the
//       transaction's, `figures_from: 'relay'`;
//     · a relay that certainly never ran: `near_rejected` (a definite validation refusal before inclusion) and
//       `relayer_busy` with a hash (dropped: a later nonce of the key landed, or the nonce refused): `not_executed`,
//       nothing burnt.
//   Every other result (a contract or delegate failure, whose receipt decides whether the user's own action failed; a
//   timeout; an RPC error; an `ok` without figures) is read again by the cron. A write that fails is parked in a
//   RateLimiter queue (bounded) for the cron to write later; a result that may have been sent but has no hash, or a
//   park that fails, is counted as a miss.
// - The cron (at :01, :16, :31 and :46, D1141; its own budget of NEAR_BILLING_FETCHES outside fetches, its own RPC
//   client and health so it can never mark an endpoint down for the relay): drains the parked records; once a UTC day
//   checks each relay key's nonce on chain against the recorded nonces (a key is done for the day only once its nonce
//   was read: an unread one is logged and read again by the next run); reads due records with `tx` `wait_until: 'NONE'` (an answer at once), final
//   only when the node says FINAL, else tried again later (doubling from a minute); fills block heights and times with
//   whatever budget is left; copies final records to the usage ledger (`usage.near_relayed_txs`, migrations-usage 0010).
//   A record is `unknown` only after GIVE_UP_TRIES actual reads and six hours.
//
// Pseudonymous: no name, email, account id or user id; the receiver is the contract a delegate called (an allowlisted
// receiver), never the user's account; an activation's receiver (the user's account) is not stored. The transaction
// hash and the relay key's nonce are public chain data that can be traced to an account (D863).
//
// SECURITY: nothing here logs a hash, an account or an amount.
import type { App } from '../apps.ts';
import { CallBudget, CronBudget, OutOfBudget, callStop, nearFailureCode } from '../call-limit.ts';
import { eventId } from '../changes/guard.ts';
import type { Env } from '../env.ts';
import { limiter } from '../handlers.ts';
import { log } from '../log.ts';
import { withNeonWake } from '../usage/neon-compute.ts';
import type { RelayResult } from '../relayer-key.ts';
import { classifyWriteError, usageTransport } from '../usage/record.ts';
import { statusObject } from './outcome.ts';
import { nearRelayConfig, nearRelayKeys } from './relay.ts';
import { isUnknownAccessKey } from './relay-chain.ts';
import { type FinalOutcome, RpcError, RpcHealth, nearRpcEndpoint, rpcEndpoints } from './rpc.ts';
import { burntGas } from './tx.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/u;

/** What the relay sent, as the record keeps it (no user data). */
export interface NearRelayFacts {
  kind: 'delegate' | 'activation';
  /** A delegate's receiver contract; null for an activation (its receiver is the user's account). */
  receiver: string | null;
  methods: string[];
  /** NEAR the relay attached or sent on the user's behalf (an activation's transfer; a delegate's deposits, 0 by policy). */
  attachedYocto: bigint;
}

/** The answer's code as the record keeps it (`ok` for a success). */
const relayCode = (r: RelayResult): string => (r.ok ? 'ok' : r.code.slice(0, 40));

/** Relay results that certainly never ran on chain: final at once, nothing burnt. */
const NEVER_RAN: ReadonlySet<string> = new Set(['near_rejected', 'relayer_busy']);

/** The record as the relay's answer makes it: final at once when the answer is complete (see the header). */
export function initialRecord(r: RelayResult): { outcome: 'executed' | 'not_executed' | 'pending'; gas: string | null; tokens: string | null; final: boolean } {
  const gas = r.relayGasBurnt && /^\d{1,20}$/u.test(r.relayGasBurnt) ? r.relayGasBurnt : null;
  const tokens = r.relayTokensBurnt && /^\d{1,40}$/u.test(r.relayTokensBurnt) ? r.relayTokensBurnt : null;
  if (!r.ok && NEVER_RAN.has(r.code)) return { outcome: 'not_executed', gas: '0', tokens: '0', final: true };
  if (r.ok && gas !== null && tokens !== null) return { outcome: 'executed', gas, tokens, final: true };
  return { outcome: 'pending', gas, tokens, final: false };
}

/** Where misses are counted (a RateLimiter `charge` per UTC day: no migration needed) and failed writes parked. */
const BILLING_SUBJECT = 'near-relay:billing';
const MISSES = 'near-relay:billing-misses';
const UNRECORDED_LAST = 'near-relay:billing-unrecorded-last';
const PARKED = 'near-relay-billing';
/** Records parked at most (beyond it a failed write is only counted). */
export const PARK_MAX = 500;
/** The first FINAL read of a record that isn't final at once, and its doubling backoff's ceiling. */
export const FIRST_TRY_MS = MINUTE;
export const MAX_BACKOFF_MS = 6 * HOUR;

const toNonce = (v: string | undefined): number | null => (v && /^\d{1,16}$/u.test(v) && Number.isSafeInteger(Number(v)) ? Number(v) : null);

interface Fields {
  network: string;
  tx_hash: string;
  org_id: string;
  app_id: string;
  environment: string;
  kind: 'delegate' | 'activation';
  relay_code: string;
  outcome: string;
  figures_from: string | null;
  gas_burnt: string | null;
  tokens_burnt: string | null;
  attached_yocto: string;
  receiver: string | null;
  methods_json: string;
  relayer_pk: string | null;
  relayer_nonce: number | null;
  created_at: number;
  final_at: number | null;
  next_try_at: number;
}

const insertSql = `INSERT OR IGNORE INTO near_relay_billing (network, tx_hash, org_id, app_id, environment, kind, relay_code, outcome, figures_from, gas_burnt,
    tokens_burnt, attached_yocto, receiver, methods_json, relayer_pk, relayer_nonce, created_at, final_at, next_try_at)
  VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)`;

const insert = (env: Env, f: Fields) =>
  env.DB.prepare(insertSql).bind(f.network, f.tx_hash, f.org_id, f.app_id, f.environment, f.kind, f.relay_code, f.outcome, f.figures_from, f.gas_burnt, f.tokens_burnt, f.attached_yocto, f.receiver, f.methods_json, f.relayer_pk, f.relayer_nonce, f.created_at, f.final_at, f.next_try_at);

const countMiss = (env: Env, now: number) => limiter(env, BILLING_SUBJECT).charge(MISSES, DAY, '1', now, now).catch(() => undefined);

/**
 * The relay's billing write, to run after its answer, for a result that may have been sent (the caller decides with
 * certainlyNotSent). No hash: nothing on chain can be named, so it counts as a miss. A failed write is parked for the
 * cron (or, the queue full or unreachable, counted). Never throws.
 */
export async function recordNearRelay(env: Env, app: App, result: RelayResult, facts: NearRelayFacts, now: number = Date.now()): Promise<void> {
  const hash = result.nearTx;
  if (typeof hash !== 'string' || !B58.test(hash)) {
    log({ event: 'near_billing_no_hash', code: relayCode(result) }, 'warn');
    await countMiss(env, now);
    return;
  }
  const first = initialRecord(result);
  const f: Fields = {
    network: env.NETWORK ?? 'testnet',
    tx_hash: hash,
    org_id: app.org_id,
    app_id: app.id,
    environment: env.ENV_NAME,
    kind: facts.kind,
    relay_code: relayCode(result),
    outcome: first.outcome,
    figures_from: first.final ? 'relay' : null,
    gas_burnt: first.gas,
    tokens_burnt: first.tokens,
    attached_yocto: facts.attachedYocto.toString(),
    receiver: facts.kind === 'activation' ? null : facts.receiver,
    methods_json: JSON.stringify(facts.methods.slice(0, 8)),
    relayer_pk: typeof result.relayerPk === 'string' && result.relayerPk.length <= 100 ? result.relayerPk : null,
    relayer_nonce: toNonce(result.relayerNonce),
    created_at: now,
    final_at: first.final ? now : null,
    next_try_at: first.final ? now : now + FIRST_TRY_MS,
  };
  try {
    if (!(await writeRecord(env, f))) {
      // The table refused the row for good (parking it would never help).
      log({ event: 'near_billing_write_failed', code: 'refused' }, 'error');
      await countMiss(env, now);
    }
  } catch {
    log({ event: 'near_billing_write_failed', code: 'audit_unavailable' }, 'error');
    const parked = await limiter(env, BILLING_SUBJECT)
      .queuePush(PARKED, f, PARK_MAX, now)
      .catch(() => false);
    if (!parked) await countMiss(env, now);
  }
}

/**
 * Runs the write after the answer when an execution context is given (the request waits for nothing), else in the
 * background. Never throws, never delays or changes the relay's answer.
 */
export function recordAfterAnswer(env: Env, exec: Pick<ExecutionContext, 'waitUntil'> | undefined, app: App, result: RelayResult, facts: NearRelayFacts): void {
  const p = recordNearRelay(env, app, result, facts).catch(() => undefined);
  if (exec) exec.waitUntil(p);
}

// ---- the cron ----

/** Outside fetches one cron run of this job may make (the free plan's 50 a run are shared with the other jobs). */
export const NEAR_BILLING_FETCHES = 10;
/** Ledger connections a run makes besides them: the copy (mirrorNearBilling, one statement of up to MIRROR_BATCH records). */
export const NEAR_BILLING_LEDGER_CALLS = 1;
/** A run's outside calls at most (docs/operations.md "The API cron's call budget"). */
export const nearBillingRunCalls = (): number => NEAR_BILLING_FETCHES + NEAR_BILLING_LEDGER_CALLS;
/**
 * The day's nonce check's reservation (D1141, phase 2): one read per relay key, at most NEAR_BILLING_FETCHES (a key it
 * has no room for is read by the next run). Reserved with the safety checks; what it doesn't use (every run but the
 * day's first) goes back to the pool for the backlogs.
 */
export function nearBillingNonceCalls(env: Env): number {
  const keys = nearRelayKeys(env);
  return nearRelayConfig(env) && keys.state === 'ok' ? Math.min(keys.publicKeys.length, NEAR_BILLING_FETCHES) : 0;
}
/** Actual FINAL reads, and age, before a record is given up as `unknown` (its provisional figures kept). */
export const GIVE_UP_TRIES = 8;
export const FINALIZE_GIVE_UP_MS = 6 * HOUR;
export const NEAR_BILLING_LATE_MS = HOUR;
export const RECORD_NEAR_RELAYED_SQL = 'SELECT usage.record_near_relayed($1::jsonb) AS n';
export const MIRROR_BATCH = 200;
/** One attempt's limit: `wait_until: 'NONE'` answers at once, so a slow node is simply asked again later. */
const READ_TIMEOUT_MS = 5_000;

/**
 * The cron's own NEAR client: at most `budget` fetches a run (a number, or the run's share: D1141; each call is exactly
 * one: one endpoint, no failover inside, taken in near/rpc.ts callOne before the fetch), its own RpcHealth (it never
 * marks an endpoint down for the relay), the next endpoint after one that gave no answer. A call past the budget throws
 * OutOfBudget (nothing sent). The platform's limit (D1141) spends what is left, and the run's every other share: every
 * later fetch of the invocation would fail the same way, and no endpoint is blamed for it.
 */
export class BudgetedRpc {
  private at = 0;
  private readonly health = new RpcHealth();
  private readonly budget: CallBudget;
  /** Why the run's reads stopped early: the platform's limit, or null. */
  stopped: 'subrequest_limit' | null = null;

  constructor(
    private readonly urls: readonly string[],
    budget: number | CallBudget,
  ) {
    this.budget = typeof budget === 'number' ? new CallBudget(budget) : budget;
  }

  get left(): number {
    return this.budget.left;
  }

  /** Whether one more read fits; a no is counted as work left for the next run (the share's `refused`). */
  fits(): boolean {
    return this.budget.fits(1);
  }

  get fetches(): number {
    return this.budget.used;
  }

  async call<T>(method: string, params: unknown): Promise<T> {
    if (!this.budget.fits(1)) throw new OutOfBudget();
    const url = this.urls[this.at % this.urls.length] as string;
    try {
      return await nearRpcEndpoint(url, { health: this.health, viewTimeoutMs: READ_TIMEOUT_MS, txTimeoutMs: READ_TIMEOUT_MS, budget: this.budget }).call<T>(method, params, READ_TIMEOUT_MS);
    } catch (e) {
      // The platform's limit: Rpc.call already spent the budget (and the run's); nothing more is read.
      if (callStop(e) === 'subrequest_limit') {
        this.stopped = 'subrequest_limit';
        throw e;
      }
      // No JSON-RPC answer (network, timeout, 5xx): the next call asks the next endpoint.
      if (!(e instanceof RpcError) || e.rpc === null) this.at++;
      throw e;
    }
  }
}

interface Row extends Fields {
  had_failed_receipt: number;
  block_hash: string | null;
  block_height: string | null;
  block_time: number | null;
  mirrored_at: number | null;
  tries: number;
}

interface Receipt {
  id?: string;
  outcome: { status: { Failure?: unknown } | string; receipt_ids?: string[] };
}

const failedStatus = (s: unknown): boolean => typeof s === 'object' && s !== null && 'Failure' in s && Boolean((s as { Failure?: unknown }).Failure);

/**
 * A settled outcome's status. `failed` when the transaction itself or one of the user's own action's receipts failed:
 * for an activation the transaction's first receipt (the transfer); for a delegate the first receipt (the delegate
 * action) and the receipts it produced (the user's calls). A failure only in a later receipt (a callback of a call that
 * itself succeeded) is `executed` with `hadFailedReceipt`. Without receipt ids, the first one or two receipts are the
 * user's. Amounts are the same either way.
 */
export function finalStatus(o: FinalOutcome, kind: 'delegate' | 'activation' = 'delegate'): { outcome: 'executed' | 'failed'; hadFailedReceipt: boolean } {
  const receipts = (o.receipts_outcome ?? []) as Receipt[];
  const txFailed = 'Failure' in (statusObject(o.status) ?? {});
  const byId = new Map(receipts.filter((r) => typeof r.id === 'string').map((r) => [r.id as string, r]));
  const firstId = (o.transaction_outcome as { outcome?: { receipt_ids?: string[] } } | undefined)?.outcome?.receipt_ids?.[0];
  let own: Receipt[];
  const first = firstId ? byId.get(firstId) : undefined;
  if (first) own = kind === 'delegate' ? [first, ...(first.outcome.receipt_ids ?? []).map((id) => byId.get(id)).filter((r): r is Receipt => r !== undefined)] : [first];
  else own = receipts.slice(0, kind === 'delegate' ? 2 : 1);
  const failed = txFailed || own.some((r) => failedStatus(r.outcome.status));
  const anyFailed = receipts.some((r) => failedStatus(r.outcome.status));
  return { outcome: failed ? 'failed' : 'executed', hadFailedReceipt: !failed && anyFailed };
}

/** A block's height and time (ms) from nearcore's `block` answer: `header.height`, `header.timestamp_nanosec` (else `timestamp`, ns). */
export function blockFigures(b: unknown): { height: string | null; time: number | null } {
  const h = (b as { header?: { height?: unknown; timestamp?: unknown; timestamp_nanosec?: unknown } } | null)?.header;
  const height = typeof h?.height === 'number' && Number.isSafeInteger(h.height) && h.height >= 0 ? String(h.height) : null;
  let time: number | null = null;
  if (typeof h?.timestamp_nanosec === 'string' && /^\d{1,25}$/u.test(h.timestamp_nanosec)) time = Number(BigInt(h.timestamp_nanosec) / 1_000_000n);
  else if (typeof h?.timestamp === 'number' && Number.isFinite(h.timestamp) && h.timestamp > 0) time = Math.floor(h.timestamp / 1_000_000);
  return { height, time };
}

/**
 * D1's refusal of the row itself (a constraint error, or a value of a type D1 can't bind), as opposed to a failure to
 * reach the database: retrying it can never succeed.
 */
export const isRowRefused = (e: unknown): boolean => /SQLITE_CONSTRAINT|constraint failed|D1_TYPE_ERROR/u.test(e instanceof Error ? e.message : String(e));

/**
 * Writes one record: true when it is in the table afterwards. INSERT OR IGNORE skips a row that breaks a CHECK or NOT
 * NULL constraint without an error, so a write that changed nothing looks the row up: there (a duplicate) is fine,
 * absent means the table refused it for good. Throws only when D1 couldn't be used.
 */
async function writeRecord(env: Env, f: Fields): Promise<boolean> {
  const r = await insert(env, f).run();
  if ((r.meta.changes ?? 0) > 0) return true;
  const there = await env.DB.prepare('SELECT 1 AS n FROM near_relay_billing WHERE network = ?1 AND tx_hash = ?2').bind(f.network, f.tx_hash).first();
  return there !== null;
}

/**
 * Writes the parked records into D1 (no fetch), oldest first. A row the table refuses for good (or not a record at all)
 * would block the queue for ever: it is counted as a miss and acknowledged, and the drain goes on. Anything else (D1
 * down, no table yet) stops the drain until the next run.
 */
async function drainParked(env: Env, now: number): Promise<number> {
  let parked: [string, unknown][];
  try {
    parked = await limiter(env, BILLING_SUBJECT).queuePeek(PARKED, 50);
  } catch {
    return 0;
  }
  const done: string[] = [];
  for (const [key, item] of parked) {
    let written: boolean;
    try {
      written = typeof item === 'object' && item !== null && (await writeRecord(env, item as Fields));
    } catch (e) {
      if (!isRowRefused(e)) break;
      written = false;
    }
    if (!written) {
      log({ event: 'near_billing_parked_refused', code: 'refused' }, 'error');
      await countMiss(env, now);
    }
    done.push(key);
  }
  if (done.length) await limiter(env, BILLING_SUBJECT).queueAck(PARKED, done).catch(() => undefined);
  return done.length;
}

/**
 * Once a UTC day, per relay key (one `view_access_key` each, inside the budget): the key's nonce on chain is the nonce of
 * the last transaction of that key the chain included. Unchanged since the last check: nothing was included, nothing to
 * check. Changed: that transaction must have a record (any outcome but `not_executed`, which says it never ran); if none
 * has its nonce, ONE "last included transaction has no record" is counted for the key that day.
 *
 * A key is done for the day only once its nonce was read (D1141): its day's marker is set after the read, never before,
 * so a read that failed, that the budget had no room for or that the platform's limit refused is read again by the
 * next run, and logged (`near_billing_nonce_unread`, warn, with the count and why) rather than skipped in silence.
 *
 * What it can't prove: it looks only at the most recent included transaction per key per day, so an unrecorded one
 * followed by a recorded one the same day goes unseen. Nonces themselves jump (the relay key object reserves them in
 * blocks and resumes past its reservation after a restart; a refused transaction's nonce is skipped), so counting the
 * gap between two nonces says nothing. An exact count would need a counter inside the relay key object, deliberately
 * not built so the live relay is untouched (D863). The first run only starts the watermark.
 *
 * Returns the day's gaps and `unchecked`: the keys this run left unread that were also due and unread all of yesterday,
 * so a key the check keeps missing reaches `near_billing_late` (D1141) after a day, never on one failed read; a key
 * first seen unread today (no marker for yesterday) waits for tomorrow. A key the relay account no longer holds is
 * logged by its own code (`near_billing_key_missing`, error) and stays unchecked.
 */
async function checkNonces(env: Env, rpc: BudgetedRpc, now: number): Promise<{ unrecorded: number; unchecked: number }> {
  const none = { unrecorded: 0, unchecked: 0 };
  const config = nearRelayConfig(env);
  const keys = nearRelayKeys(env);
  if (!config || keys.state !== 'ok') return none;
  const day = Math.floor(now / DAY);
  const store = limiter(env, BILLING_SUBJECT);
  const markOf = (d: number, pk: string): string => `near-billing-nonce:${d}:${pk}`;
  const mark = (pk: string): string => markOf(day, pk);
  /** Set on a day the key was due and left unread (cleared by nothing: it lapses after two days). */
  const unreadOf = (d: number, pk: string): string => `near-billing-nonce-unread:${d}:${pk}`;
  let due: string[];
  try {
    // Nothing recorded yet (or no table before migration 0023): nothing to compare, no chain read.
    const any = await env.DB.prepare('SELECT EXISTS (SELECT 1 FROM near_relay_billing) AS n').first<{ n: number }>();
    if (any?.n !== 1) return none;
    due = [];
    for (const pk of keys.publicKeys) if (!(await store.marked(mark(pk), now))) due.push(pk);
  } catch {
    log({ event: 'near_billing_nonce_unread', outcome: 'error', code: 'store_unavailable', deferred: keys.publicKeys.length }, 'warn');
    return none;
  }
  let unrecorded = 0;
  let unread = 0;
  let missing = 0;
  let why: string | null = null;
  const left: string[] = [];
  for (const pk of due) {
    if (!rpc.fits()) {
      unread++;
      left.push(pk);
      why ??= rpc.stopped ?? 'out_of_budget';
      continue;
    }
    let onChain: bigint;
    try {
      const view = await rpc.call<{ nonce?: number | string; error?: unknown }>('query', { request_type: 'view_access_key', finality: 'final', account_id: config.account, public_key: pk });
      // A node answers a missing key either as a JSON-RPC error or as a result carrying `error` text (relay-chain.ts).
      if (typeof view.error === 'string') throw new RpcError(view.error, null);
      if (!(typeof view.nonce === 'number' && Number.isSafeInteger(view.nonce)) && !(typeof view.nonce === 'string' && /^\d{1,20}$/u.test(view.nonce))) throw new Error('Unreadable access key view');
      onChain = BigInt(view.nonce);
    } catch (e) {
      left.push(pk);
      // The relay account doesn't hold the key (removed, or never added): not an outage, and not to be retried quietly.
      if (isUnknownAccessKey(e)) missing++;
      else {
        unread++;
        why ??= nearFailureCode(e);
      }
      continue;
    }
    try {
      const last = BigInt(await store.floor(`near-billing:seen:${pk}`));
      if (last > 0n && onChain > last && onChain <= BigInt(Number.MAX_SAFE_INTEGER)) {
        const hit = await env.DB.prepare('SELECT 1 AS n FROM near_relay_billing WHERE relayer_pk = ?1 AND relayer_nonce = ?2 AND outcome <> ?3 LIMIT 1')
          .bind(pk, Number(onChain), 'not_executed')
          .first<{ n: number }>();
        if (!hit) unrecorded++;
      }
      await store.raiseFloor(`near-billing:seen:${pk}`, onChain.toString());
      await store.reserve(mark(pk), (day + 2) * DAY, now);
    } catch {
      // Read but not compared or not marked (D1 or the store failed): the next run checks it again (the marker is set
      // last). Said, never swallowed.
      left.push(pk);
      log({ event: 'near_billing_nonce_unread', outcome: 'error', code: 'store_unavailable', deferred: 1 }, 'warn');
    }
  }
  if (unread > 0) log({ event: 'near_billing_nonce_unread', outcome: 'error', code: why ?? 'near_unavailable', deferred: unread }, why === 'subrequest_limit' ? 'error' : 'warn');
  if (missing > 0) log({ event: 'near_billing_key_missing', outcome: 'error', code: 'relay_key_missing', deferred: missing }, 'error');
  if (unrecorded > 0) await store.charge(UNRECORDED_LAST, DAY, String(unrecorded), now, now).catch(() => undefined);
  // Of the keys still unread today, those that went the whole of yesterday unread too: due yesterday (an "unread"
  // marker of yesterday's) and never read then (no day's marker). A key with neither marker for yesterday (a new relay
  // key, the env's first billing record, a cron gap over a day) is first seen unread today: it gets today's "unread"
  // marker and raises nothing until it is still unread tomorrow (PR 503's re-check: one failed read raised it before).
  // The one marker for all keys before D1141 (`near-billing-nonces:<day>`) counts as read yesterday.
  let unchecked = 0;
  if (left.length > 0) {
    try {
      const legacy = await store.marked(`near-billing-nonces:${day - 1}`, now);
      for (const pk of left) {
        // Today's "unread" marker first, whatever yesterday was: a key read yesterday and unread all of today is late
        // tomorrow.
        await store.reserve(unreadOf(day, pk), (day + 2) * DAY, now);
        if (legacy || (await store.marked(markOf(day - 1, pk), now))) continue;
        if (await store.marked(unreadOf(day - 1, pk), now)) unchecked++;
      }
    } catch {
      // The store can't say: counted, so a check that keeps failing is never silent.
      unchecked = left.length;
    }
  }
  return { unrecorded, unchecked };
}

/**
 * Reads the due records (oldest `next_try_at` first) with `tx` `wait_until: 'NONE'`: final only when the node says
 * FINAL (the settled gas and tokens burnt, the status and the block's hash); else tried again later, doubling from a
 * minute. After GIVE_UP_TRIES actual reads and FINALIZE_GIVE_UP_MS a record keeps its relay figures as `unknown`. A
 * starved record (never read for want of budget) is never given up, only late. Returns the records finalised.
 */
export async function finalizeNearBilling(env: Env, rpc: BudgetedRpc, now: number = Date.now()): Promise<number> {
  const config = nearRelayConfig(env);
  if (!config) return 0;
  let rows: Row[];
  try {
    // One more than fits: a due record the budget has no room for is counted as left for the next run (D1141).
    rows = (
      await env.DB.prepare('SELECT * FROM near_relay_billing WHERE mirrored_at IS NULL AND final_at IS NULL AND next_try_at <= ?1 ORDER BY next_try_at LIMIT ?2').bind(now, rpc.left + 1).all<Row>()
    ).results;
  } catch {
    return 0; // before migration 0023 there is no table
  }
  let done = 0;
  for (const r of rows) {
    if (!rpc.fits()) break;
    let o: FinalOutcome | null = null;
    try {
      o = await rpc.call<FinalOutcome>('tx', { tx_hash: r.tx_hash, sender_account_id: config.account, wait_until: 'NONE' });
    } catch (e) {
      // D1141: the platform's limit (or the budget) means the record was never read: no try counted, no wait doubled.
      if (callStop(e)) break;
      o = null;
    }
    const gas = o && o.final_execution_status === 'FINAL' ? burntGas(o) : null;
    const tries = r.tries + 1;
    if (!o || !gas) {
      const giveUp = tries >= GIVE_UP_TRIES && now - r.created_at >= FINALIZE_GIVE_UP_MS;
      const next = now + Math.min(FIRST_TRY_MS * 2 ** tries, MAX_BACKOFF_MS);
      await env.DB.prepare(giveUp ? "UPDATE near_relay_billing SET outcome = 'unknown', tries = ?3, final_at = ?4 WHERE network = ?1 AND tx_hash = ?2 AND final_at IS NULL" : 'UPDATE near_relay_billing SET tries = ?3, next_try_at = ?4 WHERE network = ?1 AND tx_hash = ?2 AND final_at IS NULL')
        .bind(r.network, r.tx_hash, tries, giveUp ? now : next)
        .run()
        .catch(() => undefined);
      if (giveUp) done++;
      continue;
    }
    const status = finalStatus(o, r.kind);
    const blockHash = (o.transaction_outcome as { block_hash?: unknown } | undefined)?.block_hash;
    try {
      await env.DB.prepare(
        `UPDATE near_relay_billing SET outcome = ?3, had_failed_receipt = ?4, figures_from = 'final', gas_burnt = ?5, tokens_burnt = ?6, block_hash = ?7, tries = ?8, final_at = ?9
          WHERE network = ?1 AND tx_hash = ?2 AND final_at IS NULL`,
      )
        .bind(r.network, r.tx_hash, status.outcome, status.hadFailedReceipt ? 1 : 0, gas.gasBurnt.toString(), gas.tokensBurnt.toString(), typeof blockHash === 'string' && B58.test(blockHash) ? blockHash : null, tries, now)
        .run();
      done++;
    } catch {
      // the next run
    }
  }
  return done;
}

/** With budget left: the block height and time of final records not yet copied (one `block` read each). */
async function fillBlocks(env: Env, rpc: BudgetedRpc): Promise<number> {
  let rows: { network: string; tx_hash: string; block_hash: string }[];
  try {
    // One more than fits: a block the budget has no room for is counted as left for the next run (D1141).
    rows = (
      await env.DB.prepare('SELECT network, tx_hash, block_hash FROM near_relay_billing WHERE mirrored_at IS NULL AND final_at IS NOT NULL AND block_hash IS NOT NULL AND block_height IS NULL ORDER BY next_try_at LIMIT ?1')
        .bind(rpc.left + 1)
        .all<{ network: string; tx_hash: string; block_hash: string }>()
    ).results;
  } catch {
    return 0;
  }
  let filled = 0;
  for (const r of rows) {
    if (!rpc.fits()) break;
    try {
      const b = blockFigures(await rpc.call('block', { block_id: r.block_hash }));
      if (b.height === null) continue;
      await env.DB.prepare('UPDATE near_relay_billing SET block_height = ?3, block_time = ?4 WHERE network = ?1 AND tx_hash = ?2').bind(r.network, r.tx_hash, b.height, b.time).run();
      filled++;
    } catch (e) {
      // the money is what matters; the ledger can take the block later (after the platform's limit, nothing more)
      if (callStop(e)) break;
    }
  }
  return filled;
}

/** A final record as the ledger function takes it. */
export function nearLedgerRow(r: Row): Record<string, unknown> {
  let methods: unknown = [];
  try {
    methods = JSON.parse(r.methods_json);
  } catch {
    methods = [];
  }
  return {
    network: r.network,
    tx_hash: r.tx_hash,
    org_id: r.org_id,
    app_id: r.app_id,
    environment: r.environment,
    kind: r.kind,
    relay_code: r.relay_code,
    outcome: r.outcome,
    had_failed_receipt: r.had_failed_receipt === 1,
    figures_from: r.figures_from,
    block_hash: r.block_hash,
    block_height: r.block_height,
    block_time: r.block_time === null ? null : new Date(r.block_time).toISOString(),
    gas_burnt: r.gas_burnt,
    tokens_burnt_yocto: r.tokens_burnt,
    attached_yocto: r.attached_yocto,
    receiver: r.receiver,
    methods,
    created_at: new Date(r.created_at).toISOString(),
    final_at: r.final_at === null ? null : new Date(r.final_at).toISOString(),
  };
}

/**
 * Copies final records the ledger doesn't have yet into `usage.near_relayed_txs` (idempotent there), MIRROR_BATCH a
 * statement and at most NEAR_BILLING_LEDGER_CALLS statements a run (D1141), marking each batch in one UPDATE. Without
 * `USAGE_DB` nothing is sent and the records wait in D1. Never throws.
 */
export async function mirrorNearBilling(env: Env, now: number = Date.now(), budget?: CallBudget): Promise<number> {
  const binding = env.USAGE_DB;
  if (!binding) return 0;
  let synced = 0;
  for (let call = 0; call < NEAR_BILLING_LEDGER_CALLS; call++) {
    let rows: Row[];
    try {
      rows = (await env.DB.prepare('SELECT * FROM near_relay_billing WHERE mirrored_at IS NULL AND final_at IS NOT NULL ORDER BY next_try_at LIMIT ?1').bind(MIRROR_BATCH).all<Row>()).results;
    } catch {
      break;
    }
    if (rows.length === 0) break;
    // D1141: the run's share has no connection left: the records wait in D1 for the next run.
    if (budget && !budget.take()) {
      log({ event: 'near_billing_mirror', outcome: 'ok', code: 'out_of_budget', deferred: rows.length }, 'warn');
      break;
    }
    try {
      await withNeonWake(env, () => usageTransport.query(binding, RECORD_NEAR_RELAYED_SQL, [JSON.stringify(rows.map(nearLedgerRow))]));
    } catch (err) {
      log({ event: 'near_billing_mirror_failed', code: classifyWriteError(err).code }, 'error');
      break;
    }
    const marked = await env.DB.prepare("UPDATE near_relay_billing SET mirrored_at = ?1 WHERE mirrored_at IS NULL AND (network || ' ' || tx_hash) IN (SELECT value FROM json_each(?2))")
      .bind(now, JSON.stringify(rows.map((r) => `${r.network} ${r.tx_hash}`)))
      .run()
      .then(() => true)
      .catch(() => false);
    synced += rows.length;
    // A batch it couldn't mark would only be sent again (idempotent): leave it for the next run.
    if (!marked || rows.length < MIRROR_BATCH) break;
  }
  if (synced > 0) log({ event: 'near_billing_mirror', outcome: 'ok', synced });
  return synced;
}

/**
 * What's late, once a UTC day with the counts (`near_billing_late`): today's misses (no hash, a write neither made nor
 * parked), records still parked, records not final past the give-up time, records not copied to the ledger an hour on,
 * and today's nonce gaps (transactions of a relay key without a record). Logs when the event can't be written (the
 * event's CHECK before migration 0023). Never throws.
 */
export async function checkNearBillingLate(
  env: Env,
  now: number = Date.now(),
  uncheckedKeys = 0,
): Promise<{ misses: number; parked: number; notFinal: number; unmirrored: number; unrecordedLast: number; uncheckedKeys: number }> {
  const store = limiter(env, BILLING_SUBJECT);
  const read = async (p: Promise<string | number>): Promise<number> => {
    try {
      return Number(await p);
    } catch {
      return 0;
    }
  };
  const [misses, parked, unrecordedLast] = await Promise.all([read(store.spent(MISSES, DAY, now)), read(store.queueLength(PARKED)), read(store.spent(UNRECORDED_LAST, DAY, now))]);
  let notFinal = 0;
  let unmirrored = 0;
  try {
    notFinal = (await env.DB.prepare('SELECT COUNT(*) AS n FROM near_relay_billing WHERE mirrored_at IS NULL AND final_at IS NULL AND created_at <= ?1').bind(now - FINALIZE_GIVE_UP_MS).first<{ n: number }>())?.n ?? 0;
    if (env.USAGE_DB) unmirrored = (await env.DB.prepare('SELECT COUNT(*) AS n FROM near_relay_billing WHERE mirrored_at IS NULL AND final_at IS NOT NULL AND final_at <= ?1').bind(now - NEAR_BILLING_LATE_MS).first<{ n: number }>())?.n ?? 0;
  } catch {
    // no table yet: the misses tell
  }
  const counts = { misses, parked, notFinal, unmirrored, unrecordedLast, uncheckedKeys };
  if (Object.values(counts).some((n) => n > 0)) {
    try {
      await env.DB.prepare("INSERT INTO security_events (id, detected_at, kind, detail_json) VALUES (?1, ?2, 'near_billing_late', ?3) ON CONFLICT (id) DO NOTHING")
        .bind(await eventId('near_billing_late', String(Math.floor(now / DAY) * DAY)), now, JSON.stringify(counts))
        .run();
    } catch {
      log({ event: 'near_billing_alert_failed', code: 'near_billing_late' }, 'error');
    }
  }
  return counts;
}

/** TESTS ONLY: a fault thrown inside the job (its isolation from the other cron jobs is tested). */
export const nearBillingFaults: { throwAt: 'start' | null } = { throwAt: null };

/**
 * The cron's part (every run): parked records, the daily nonce check, the FINAL reads, block figures, the ledger copy,
 * lateness; at most NEAR_BILLING_FETCHES outside fetches. Isolated: never throws (anything thrown inside is logged), so
 * no other cron job is affected. Returns the fetches made.
 */
/** What the safety phase's part (nonceCheck) hands the backlog's part (billingBacklog). */
export interface NonceCheckDone {
  /** The relay keys still unread whose nonce went a whole day unread (near_billing_late's `uncheckedKeys`). */
  unchecked: number;
  /** NEAR reads it made (the backlog's reads have NEAR_BILLING_FETCHES less these). */
  fetches: number;
  stopped: 'subrequest_limit' | null;
}

/**
 * The billing job's safety part (D1141, phase 2: the cron runs it with the safety checks, on its share of
 * nearBillingNonceCalls): drains the parked records (D1 and the store only) and runs the day's nonce check. Null after
 * an unexpected failure (logged): the backlog part is then skipped this run, as before the split. Never throws.
 */
export async function nearBillingNonceCheck(env: Env, now: number, budget: CallBudget): Promise<NonceCheckDone | null> {
  const rpc = new BudgetedRpc(rpcEndpoints(env), budget);
  try {
    if (nearBillingFaults.throwAt === 'start') throw new Error('test fault');
    await drainParked(env, now);
    const { unchecked } = await checkNonces(env, rpc, now);
    return { unchecked, fetches: rpc.fetches, stopped: rpc.stopped };
  } catch {
    log({ event: 'near_billing_maintenance', outcome: 'error', code: 'internal' }, 'error');
    return null;
  } finally {
    if (rpc.stopped) log({ event: 'near_billing_maintenance', outcome: 'error', code: rpc.stopped }, 'error');
  }
}

/** The backlog part's ceiling after the nonce check: its reads (NEAR_BILLING_FETCHES less the nonces') and the copy. */
export const nearBillingBacklogCalls = (nonces: NonceCheckDone): number => Math.max(0, NEAR_BILLING_FETCHES - nonces.fetches) + NEAR_BILLING_LEDGER_CALLS;

/**
 * The billing job's backlog part (D1141, phase 2: after the safety checks, on what is left of the run): the due records'
 * FINAL reads, the block fills, the ledger copy and the lateness check. `budget`: at most nearBillingBacklogCalls; the
 * reads take all of it but the copy's statement. Returns its NEAR reads. Never throws.
 */
export async function nearBillingBacklog(env: Env, now: number, nonces: NonceCheckDone, budget: CallBudget): Promise<number> {
  const reads = new CallBudget(Math.max(0, budget.max - NEAR_BILLING_LEDGER_CALLS), budget);
  const rpc = new BudgetedRpc(rpcEndpoints(env), reads);
  try {
    await finalizeNearBilling(env, rpc, now);
    await fillBlocks(env, rpc);
    await mirrorNearBilling(env, now, budget);
    await checkNearBillingLate(env, now, nonces.unchecked);
  } catch {
    log({ event: 'near_billing_maintenance', outcome: 'error', code: 'internal' }, 'error');
  }
  // D1141: reads the platform refused are said by name; the records they would have read wait with their tries intact.
  if (rpc.stopped) log({ event: 'near_billing_maintenance', outcome: 'error', code: rpc.stopped }, 'error');
  return rpc.fetches;
}

/**
 * One whole run of the job on its own budget (NEAR_BILLING_FETCHES reads and the copy), both parts one after the
 * other: what the cron does (cron-run.ts runs the parts in its two phases). Returns its NEAR reads. Never throws.
 */
export async function nearBillingMaintenance(env: Env, now: number = Date.now()): Promise<number> {
  const run = new CronBudget(nearBillingRunCalls());
  const nonces = await nearBillingNonceCheck(env, now, run.share('near_billing_nonces', nearBillingNonceCalls(env)));
  if (!nonces) return 0;
  // After the platform's limit the backlog part reads nothing (its share is spent) but still checks lateness.
  run.settle();
  return nonces.fetches + (await nearBillingBacklog(env, now, nonces, run.share('near_billing', nearBillingBacklogCalls(nonces))));
}
