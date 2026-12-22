// One wallet per person: the hourly job (ONE_WALLET_MINUTE in cron-schedule.ts).
//
// 1. It sends the wallet directory's sign-ins to the email issuer (`wallet-import`), oldest first, so the wallets opened
//    before the check are known to it, and so an unknown result is settled once the directory lists the wallet. After
//    the first full pass only what is new since; not while the switch is `off`. `one_wallet_import` holds the place.
// 2. It writes how many attempts of the last hour still have no known end (`unknown`, per scope).
// 3. It raises the `one_wallet` security event: a wallet the check never saw, no answers, too few addresses, the check
//    left off, or new wallets kept closed. One event per reason and hour, with counts and scope ids only.
// 4. It drops counts and handed-over list entries after 400 days.
//
// SECURITY: a `sub` or an identity key never goes into a log line, an error or an event here.
import { type WalletImportRequest, WALLET_IMPORT_MAX, WALLET_IMPORT_PATH, WALLET_IMPORT_WAIT_MS, parseWalletImportAnswer, parseWalletImportRequest } from '@hana-id/console-core';
import type { CallBudget } from './call-limit.ts';
import { eventId } from './changes/guard.ts';
import type { Env } from './env.ts';
import { log } from './log.ts';
import { before } from './near/tx.ts';
import { settle } from './settle.ts';
import { type OneWalletState, askIssuer, hourOf } from './one-wallet.ts';
import { dueSignIns } from './one-wallet-page.ts';

/** `wallet-import` calls a run may make (cron-schedule.ts declares them). */
export const ONE_WALLET_IMPORT_CALLS = 5;
/** The directory writes a sign-in after its login has been answered: rows younger than this wait for the next run. */
export const IMPORT_LAG_MS = 2 * 60_000;
export const ONE_WALLET_KEEP_MS = 400 * 86_400_000;
export const OFF_ALERT_MS = 2 * 3_600_000;
/** `closing` turns every new person away. It takes a minute; before the first `on`, and after a reset, 70 minutes and the next run of this job. */
export const CLOSING_ALERT_MS = 10 * 60_000;
export const CLOSING_FIRST_ALERT_MS = 2 * 3_600_000;
export const UNAVAILABLE_ALERT = 10;
/** `no_address` and `unavailable` together: at least this many in the hour, and over this share of the new wallets asked for. */
export const NO_ANSWER_ALERT = { atLeast: 20, share: 0.1 } as const;
/** Scope ids an event may carry. */
const EVENT_SCOPES = 20;
const HOUR_MS = 3_600_000;

interface Place {
  at: number;
  scopeId: string;
  identityKey: string;
}
interface SwitchRow {
  state: OneWalletState;
  changed_at: number;
  ready_at: number | null;
}
interface DirectoryRow {
  scope_id: string;
  identity_key: string;
  provider: 'google' | 'email';
  sub: string;
  first_seen_at: number;
  at: number;
}

const PAGE = `${dueSignIns({ at: '?1', scopeId: '?2', identityKey: '?3', before: '?4' })} ORDER BY at, scope_id, identity_key LIMIT ${WALLET_IMPORT_MAX}`;

/** One run at `at` (the minute's scheduled time). Logs its own failures and never throws. */
export async function oneWalletJob(env: Env, at: number, budget: CallBudget): Promise<void> {
  try {
    const row = await env.DB.prepare('SELECT state, changed_at, ready_at FROM one_wallet WHERE id = 1').first<SwitchRow>();
    if (!row) throw new Error('one_wallet has no row');
    if (row.state !== 'off') await importDirectory(env, at, row, budget);
    await alerts(env, at, row);
    await env.DB.batch([
      env.DB.prepare('DELETE FROM one_wallet_hours WHERE hour_ms < ?1').bind(at - ONE_WALLET_KEEP_MS),
      env.DB.prepare('DELETE FROM one_wallet_unchecked WHERE copied_at IS NOT NULL AND copied_at < ?1').bind(at - ONE_WALLET_KEEP_MS),
    ]);
  } catch {
    log({ event: 'one_wallet_job', outcome: 'error', code: 'internal' }, 'error');
  }
}

/** What a run has handled so far: how far it got, and by scope the wallets the check never saw though it was on when they were first seen. */
interface Handled {
  place: Place | null;
  unseen: Map<string, number>;
}

/**
 * Sends what is due, then keeps the place and raises the alert in one transaction. Whatever fails before that, an answer
 * that never arrived included, only means the same rows go again an hour later: the email service names a wallet the check
 * never saw each time it is sent, as long as the directory is all that ever told of it.
 */
async function importDirectory(env: Env, at: number, row: SwitchRow, budget: CallBudget): Promise<void> {
  const handled: Handled = { place: null, unseen: new Map() };
  try {
    await sendDirectory(env, at, row.ready_at, budget, handled);
  } catch {
    log({ event: 'one_wallet_import', outcome: 'error', code: 'internal' }, 'error');
  }
  if (!handled.place) return;
  const { place, unseen } = handled;
  try {
    // Not once the switch has changed since the run began: a reset forgets the place on purpose, so that everything goes
    // again, and the old place written after it would hide the rows before it from `one-wallet:on`.
    const keep = env.DB.prepare(
      `INSERT INTO one_wallet_import (id, scope_id, identity_key, row_at) SELECT 1, ?1, ?2, ?3 FROM one_wallet WHERE id = 1 AND changed_at = ?4
       ON CONFLICT (id) DO UPDATE SET scope_id = excluded.scope_id, identity_key = excluded.identity_key, row_at = excluded.row_at`,
    ).bind(place.scopeId, place.identityKey, place.at, row.changed_at);
    const wallets = [...unseen.values()].reduce((a, b) => a + b, 0);
    const [kept, raised] = await env.DB.batch([keep, ...(wallets > 0 ? [await alert(env, at, 'unmarked_wallet', hourOf(at), { wallets, scopes: [...unseen.keys()].slice(0, EVENT_SCOPES) })] : [])]);
    if (!kept!.meta.changes) log({ event: 'one_wallet_import', outcome: 'ok', code: 'switch_changed' }, 'warn');
    if (raised?.meta.changes) log({ event: 'one_wallet_alert', outcome: 'ok', code: 'unmarked_wallet' }, 'warn');
  } catch {
    log({ event: 'one_wallet_import', outcome: 'error', code: 'place_not_kept' }, 'error');
  }
}

async function sendDirectory(env: Env, at: number, readyAt: number | null, budget: CallBudget, handled: Handled): Promise<void> {
  const saved = await env.DB.prepare('SELECT scope_id, identity_key, row_at FROM one_wallet_import WHERE id = 1').first<{ scope_id: string; identity_key: string; row_at: number }>();
  let place: Place = saved ? { at: saved.row_at, scopeId: saved.scope_id, identityKey: saved.identity_key } : { at: 0, scopeId: '', identityKey: '' };
  const until = at - IMPORT_LAG_MS;
  let sent = 0;
  let unusable = 0;
  let more = true;
  for (let call = 0; call < ONE_WALLET_IMPORT_CALLS && more; call++) {
    const rows = (await env.DB.prepare(PAGE).bind(place.at, place.scopeId, place.identityKey, until).all<DirectoryRow>()).results;
    more = rows.length === WALLET_IMPORT_MAX;
    // The first call goes out even with nothing to send: it is what counts the attempts with no known end.
    if (rows.length === 0 && call > 0) break;
    const ask = (signIns: WalletImportRequest['signIns'], count: boolean): WalletImportRequest => ({ v: 1, signIns, countFromMs: count ? until - HOUR_MS : until, countToMs: until });
    // One row the contract can't carry would have the whole call refused, every hour: it is left out and counted.
    const usable = rows.filter((r) => parseWalletImportRequest(ask([{ scopeId: r.scope_id, provider: r.provider, sub: r.sub }], false)) !== null);
    unusable += rows.length - usable.length;
    const answer = await callImport(env, ask(usable.map((r) => ({ scopeId: r.scope_id, provider: r.provider, sub: r.sub })), call === 0), budget);
    if (typeof answer === 'string') {
      log({ event: 'one_wallet_import', outcome: 'error', code: answer, records: sent }, 'error');
      return;
    }
    const strangers = answer.unmarked.map((i) => usable[i]).filter((r) => r !== undefined && readyAt !== null && r.first_seen_at > readyAt) as DirectoryRow[];
    for (const r of await notListed(env, strangers)) handled.unseen.set(r.scope_id, (handled.unseen.get(r.scope_id) ?? 0) + 1);
    sent += usable.length;
    const last = rows.at(-1);
    if (last) handled.place = place = { at: last.at, scopeId: last.scope_id, identityKey: last.identity_key };
    if (call === 0) await countUnknown(env, hourOf(until), answer.unknown);
  }
  log({ event: 'one_wallet_import', outcome: 'ok', records: sent, ...(unusable ? { skipped: unusable } : {}), ...(more ? { code: 'more' } : {}) }, unusable ? 'warn' : 'info');
}

async function callImport(env: Env, body: WalletImportRequest, budget: CallBudget): Promise<NonNullable<ReturnType<typeof parseWalletImportAnswer>> | string> {
  if (!env.EMAIL_ISSUER) return 'no_issuer_binding';
  if (!budget.take()) return 'out_of_budget';
  try {
    const res = await before(askIssuer(env.EMAIL_ISSUER, WALLET_IMPORT_PATH, body), Date.now() + WALLET_IMPORT_WAIT_MS);
    if (res.status !== 200) {
      await res.body?.cancel();
      return `issuer_${res.status}`;
    }
    return parseWalletImportAnswer(await res.json()) ?? 'bad_answer';
  } catch {
    return 'issuer_unreachable';
  }
}

/**
 * The rows that aren't on the list of sign-ins sent without a check: those are known, just not handed over yet. One
 * statement however many rows (a run's statements are limited, and many strangers is when the alert matters most), and
 * one pass over the list. A list that can't be read excuses nobody: an alert too many, never one lost.
 */
async function notListed(env: Env, rows: DirectoryRow[]): Promise<DirectoryRow[]> {
  if (rows.length === 0) return [];
  const found = await settle(
    env.DB.prepare('SELECT j.key AS i FROM json_each(?1) AS j WHERE (j.value ->> 0, j.value ->> 1, j.value ->> 2) IN (SELECT scope_id, provider, sub FROM one_wallet_unchecked)')
      .bind(JSON.stringify(rows.map((r) => [r.scope_id, r.provider, r.sub])))
      .all<{ i: number }>(),
  );
  if (!found.ok) return rows;
  const listed = new Set(found.value.results.map((r) => r.i));
  return rows.filter((_, i) => !listed.has(i));
}

/**
 * Set, not added: a run repeated in the same hour counts the same marks again. One statement for every scope. A link that
 * waits its day has no result yet, but nothing about it is unknown: those are taken off.
 */
async function countUnknown(env: Env, hour: number, unknown: readonly { scopeId: string; count: number }[]): Promise<void> {
  const some = unknown.filter((u) => u.count > 0);
  if (some.length === 0) return;
  await env.DB.prepare("INSERT INTO one_wallet_hours (hour_ms, who, metric, count) SELECT ?1, value ->> 0, 'unknown', MAX(0, (value ->> 1) - COALESCE((SELECT h.count FROM one_wallet_hours h WHERE h.hour_ms = ?1 AND h.who = value ->> 0 AND h.metric = 'link_waits'), 0)) FROM json_each(?2) WHERE true ON CONFLICT (hour_ms, who, metric) DO UPDATE SET count = excluded.count")
    .bind(hour, JSON.stringify(some.map((u) => [u.scopeId, u.count])))
    .run();
}

/** One event per reason and hour, however often it is written. */
async function alert(env: Env, at: number, reason: string, hour: number, detail: Record<string, unknown>): Promise<D1PreparedStatement> {
  return env.DB.prepare("INSERT INTO security_events (id, detected_at, kind, detail_json) VALUES (?1, ?2, 'one_wallet', ?3) ON CONFLICT (id) DO NOTHING").bind(
    await eventId('one_wallet', reason, String(hour)),
    at,
    JSON.stringify({ reason, ...detail }),
  );
}

async function alerts(env: Env, at: number, row: SwitchRow): Promise<void> {
  const raise = async (reason: string, hour: number, detail: Record<string, unknown>): Promise<void> => {
    const r = await (await alert(env, at, reason, hour, detail)).run();
    if (r.meta.changes) log({ event: 'one_wallet_alert', outcome: 'ok', code: reason }, 'warn');
  };
  const now = hourOf(at);
  // Only once it had been on: before that, off is where every env starts.
  if (row.state === 'off' && row.ready_at !== null && at - row.changed_at > OFF_ALERT_MS) await raise('off', now, { hours: Math.floor((at - row.changed_at) / HOUR_MS) });
  const closed = at - row.changed_at;
  if (row.state === 'closing' && closed > (row.ready_at === null ? CLOSING_FIRST_ALERT_MS : CLOSING_ALERT_MS)) await raise('closing', now, { minutes: Math.floor(closed / 60_000) });
  // The hour that ended and the one that runs: what is over the line already isn't left for the next run.
  const { results } = await env.DB.prepare("SELECT hour_ms, metric, SUM(count) AS n FROM one_wallet_hours WHERE hour_ms IN (?1, ?2) AND (metric IN ('new', 'link') OR metric LIKE 'refused:%') GROUP BY hour_ms, metric")
    .bind(now - HOUR_MS, now)
    .all<{ hour_ms: number; metric: string; n: number }>();
  for (const hour of [now - HOUR_MS, now]) {
    const n = (metric: string): number => results.find((r) => r.hour_ms === hour && r.metric === metric)?.n ?? 0;
    const asked = results.filter((r) => r.hour_ms === hour).reduce((a, r) => a + r.n, 0);
    const [unavailable, noAddress] = [n('refused:unavailable'), n('refused:no_address')];
    if (unavailable >= UNAVAILABLE_ALERT) await raise('unavailable', hour, { hour: new Date(hour).toISOString(), unavailable });
    if (unavailable + noAddress >= NO_ANSWER_ALERT.atLeast && unavailable + noAddress > asked * NO_ANSWER_ALERT.share) await raise('no_answer', hour, { hour: new Date(hour).toISOString(), unavailable, noAddress, asked });
  }
}
