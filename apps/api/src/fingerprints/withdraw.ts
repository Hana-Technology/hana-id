// The withdrawal (D982; docs/instant-signin-spec.md "The withdrawal" and "Withdrawals held when too many arrive"):
//
//   POST /v1/wallets/fingerprints/withdraw  {sessionPublicKey, issuedAtMs, chain, address, sentToPage, shownInWindow,
//                                            signature}                                         → 200 {reported: true}
//
// Sent by a vault whose own derived address for a chain disagrees with the record (or with what the early check showed).
// Passport Home reports through its own route (home/fingerprint-withdraw.ts), with the same effect (`applyWithdrawal`).
//
// Checks, cheapest first: the vault gate and the per-IP limit, NOT the app's vault quota (counted before a caller proves
// anything, so anyone could use it up and stop reports arriving: review M5); the body; `issuedAtMs` within 5 minutes;
// the address in its chain's canonical form; the session key's signature over its own text (core
// `walletWithdrawMessage`); then its own limit, counted after the signature (WITHDRAW_PER_KEY a day per session key);
// then the session, live on chain in the app's scope. The row changed is that chain's only, under the session's own
// path as the chain stores it (never a path or user named in the body), key index 0, the current generation and
// derivation version 1, and only if the reported address differs from the row's (a report naming the row's own address
// changes nothing: a vault or Home reporting by mistake).
//
// What it changes (the spec's "Record states"): a `pending` row is deleted (nothing was ever on chain or shown, so the
// wallet's next proven record makes it again: review of PR 246, item 3), or → `disputed` while its scope's or the env's
// reports are held; an established record (`on_chain` or `confirmed`) → `withdrawn`, or → `disputed` (keeping the state
// it had in `prior_state`, recoverable by staff) while its scope's or the env's reports are held or when this report
// trips a rule; a report on a `disputed` row is logged and changes nothing; `refused` and `withdrawn` rows and missing
// rows change nothing. Withdrawals are taken whether or not the env's switch is on: they only take records out of
// service. Each report that loses its compare-and-swap to a concurrent change is read again and applied once more.
//
// The hold rules (D986, the Tech Lead's decision of 2026-12-08, refining decision 19). Over a sliding hour, counting
// only established records (a `pending` row never counts) and wallets, not requests (each wallet once per scope however
// many chains or reports), and measuring every share against the distinct wallets looked up in the scope in the hour
// (so lookups beyond the wallets that made them change nothing), and counting as looked up only a wallet whose lookup
// returned an established record (a lookup that found nothing needs no sign-in, so it counts for nothing; re-review A1):
//   - A hold is per record, separate from switching off. Once more than max(HOLD_SCOPE_MIN, HOLD_SHARE of its wallets
//     looked up) of a scope's wallets were reported in the hour, the scope's reports are held (`fingerprint_holds`): each
//     further report makes that one record `disputed` instead of `withdrawn`, and one `fingerprint_withdrawals_held`
//     alert (level `scope`) goes to staff. Nothing else changes: the scope's other records keep being looked up and
//     confirmed, so an abuser can only take away their own early display.
//   - The env is switched off automatically only on a signal that grows with traffic: SPIKE_SCOPES spike scopes in the
//     hour, a spike scope having at least SPIKE_FLOOR wallets looked up, at least SPIKE_MIN_WALLETS spike-counted wallets,
//     and spike-counted wallets at least SPIKE_SHARE of its wallets looked up. Then the env's reports are held (`*`),
//     the API sets the env's switch off (an audit line, actor `api`) and raises one alert (level `environment`). A
//     faulty vault or Home release across busy apps trips this; a faulty release in a quiet env is held and alerted,
//     not switched off, until staff act (accepted in D986). A report is spike-counted only when the reported record
//     had been on chain at least SPIKE_RECORD_AGE_MS (24 h) when reported (`spike_counted`, migration 0042; the Tech
//     Lead's decision of 2026-12-09, D986): it removes the cheapest attack (reporting wallets minutes old) and forces a
//     day of preparation once; it does not slow repeats (a pool of day-old wallets can switch the env off again each
//     time it is switched on, about 15 used up a round), while a faulty release still trips it on returning people's
//     records. Its blind spot: in the first day after an env's first records no report counts towards a switch-off (the
//     holds still work). Only this rule uses the age.
//   - Every scope's reports are held (`*`) without switching anything off once HOLD_ALL_SCOPES scopes' reports were held
//     in the hour (re-review A4, inside D986): each later report disputes only its own record, lookups and confirms go
//     on, one alert (level `all_scopes`). Before any hold, up to max(5, 1%) reports per scope are final.
//   Staff release a scope's held reports (`instant-signin:release <scope>`) or the env's (`release '*'`, or
//   `instant-signin:on` after a switch-off) after
//   resolving its `disputed` records (`instant-signin:resolve-disputed`, the playbook). A release is remembered
//   (`fingerprint_hold_releases`, migration 0041): every rule counts only reports made after the latest release that
//   covers the scope (its own or `*`), so a release within the hour isn't undone by the reports that caused the hold
//   (whole-feature review, M1). Each hold's alert is named by the hold's own time, so a hold set again after a release
//   always alerts again, even in the same hour.
//
// Alerts: the env-wide held alerts (`all_scopes`, `environment`) carry no app and no organisation (an env-wide incident
// is staff's, not the partner's whose app happened to trip it: review L6). `fingerprint_mismatch` once per wallet and chain when an established row becomes `withdrawn` (the wallet's
// Support ID, the app, the chain, `sentToPage`, `shownInWindow`, the request id: never an address or a `sub`), at most
// MISMATCH_ALERTS_PER_SCOPE_HOUR per scope and hour, then one summary; one (level `pending`) when a scope's pending
// withdrawals pass PENDING_ALERT_MIN in an hour; held rows are covered by the held alert. Every withdrawal also leaves a
// `fingerprint_withdrawal_trail` log line (scope, Support ID, chain, outcome), outside the database, for a replay after a
// restore.
// There is no way back for a withdrawn established row but a raised generation (decision 3: no staff restore).
// A deleted `pending` record leaves its address in `fingerprint_pending_withdrawn`, so a write already in flight can't
// bring it back (write.ts; review L3). A report that loses its compare-and-swap MAX_ATTEMPTS times is logged at error
// level (`withdrawal_lost`), for the operator.
//
// The answer is the same `{reported: true}` whatever happened to the row, so a report can't be used to probe a record.
// SECURITY: nothing here logs the body, an address, the path or a sub.
import {
  FINGERPRINT_GENERATION,
  type FingerprintChain,
  WALLET_FINGERPRINT_MAX_BODY,
  WALLET_FINGERPRINT_MESSAGE_WINDOW_MS,
  isCanonicalFingerprintAddress,
  isFingerprintChain,
  verifyWalletWithdraw,
} from '@hana-id/core/wallet-fingerprint';
import { formatSupportId } from '@hana-id/console-core';
import type { App } from '../apps.ts';
import type { Env } from '../env.ts';
import { type Ctx, done, lap, limiter, newCtx, reject } from '../handlers.ts';
import { readJson } from '../http.ts';
import { checkChainSession } from '../identity/token.ts';
import { log } from '../log.ts';
import { vaultApp, vaultIpLimit } from '../vault/endpoints.ts';
import { ENV_HOLD, appSendsToPage, holdInstantSignin, setHold } from './settings.ts';
import { FINGERPRINT_DERIVATION_VERSION, FINGERPRINT_KEY_INDEX, bytesOf, exactly, hexOf, hourOf, isObj, isTime, pathWallet, securityEvent, walletRow } from './store.ts';

export const FINGERPRINT_WITHDRAW_ENDPOINT = '/v1/wallets/fingerprints/withdraw';

/** Withdrawals a session key may send a day (one per chain, with room for a retry). */
export const WITHDRAW_PER_KEY = 5;
/**
 * The hold rules' numbers (D986, refining decision 19; see the top of this file). Every share is of the distinct
 * wallets looked up in the scope in the hour **whose lookup returned an established record** (`wallet_lookups` with
 * `chains` not empty: only `on_chain` and `confirmed` records are ever answered), never of raw lookups and never of
 * lookups that found nothing (re-review of PR 246, A1: a lookup needs only a fresh token, so a no-record lookup is
 * cheap; a wallet with an established record took a full sign-in and a relayed write).
 * - A scope holds its reports (a counted withdrawal there becomes `disputed`, not `withdrawn`) once more than
 *   max(HOLD_SCOPE_MIN, HOLD_SHARE of its wallets looked up) of its wallets had an established record reported in the
 *   hour.
 * - A scope is a spike scope when it had at least SPIKE_FLOOR wallets looked up, at least SPIKE_MIN_WALLETS counted
 *   wallets, and counted wallets at least SPIKE_SHARE of its wallets looked up. SPIKE_SCOPES spike scopes in the hour
 *   switch the env off (and hold its reports).
 * - HOLD_ALL_SCOPES scopes whose reports were held within the hour hold every scope's reports (`*`) without switching
 *   the env off (D986, re-review A4): each later report anywhere disputes only its own record.
 */
export const HOLD_SCOPE_MIN = 5;
export const HOLD_SHARE = 0.01;
export const SPIKE_FLOOR = 50;
export const SPIKE_MIN_WALLETS = 2;
export const SPIKE_SHARE = 0.1;
export const SPIKE_SCOPES = 3;
export const HOLD_ALL_SCOPES = 2;
/**
 * How long a record must have been on chain for a report on it to count towards the spike rule (the automatic
 * switch-off only; the holds count every established record). `on_chain_at` is the chain's block time and the report's
 * time the Worker's clock: any skew between them is seconds, nothing next to a day.
 */
export const SPIKE_RECORD_AGE_MS = 24 * 3_600_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export type WithdrawOutcome = 'none' | 'same' | 'withdrawn' | 'disputed' | 'counted';

export interface Withdrawal {
  userId: string;
  scopeId: string;
  chain: FingerprintChain;
  /** The address the reporter derived for the chain (canonical). */
  address: string;
  source: 'vault' | 'home';
  /** The vault's app; null for Passport Home. */
  app: Pick<App, 'id' | 'org_id'> | null;
  sentToPage: boolean;
  shownInWindow: boolean;
  requestId: string;
  now: number;
}

/** A scope's threshold for holding its reports, for an hour with `looked` distinct wallets looked up. */
export const holdThreshold = (looked: number): number => Math.max(HOLD_SCOPE_MIN, Math.floor(looked * HOLD_SHARE));

/**
 * Whether a scope with `looked` wallets looked up and `counted` spike-counted wallets (reports on records on chain at
 * least SPIKE_RECORD_AGE_MS) in the hour is a spike scope.
 */
export const isSpikeScope = (looked: number, counted: number): boolean => looked >= SPIKE_FLOOR && counted >= SPIKE_MIN_WALLETS && counted >= SPIKE_SHARE * looked;

export interface HoldCounts {
  /** This scope's distinct wallets with an established record withdrawn or held in the hour. */
  scopeWallets: number;
  /** Of those, the wallets whose reported record had been on chain at least SPIKE_RECORD_AGE_MS (the spike rule's). */
  scopeSpikeWallets: number;
  /** This scope's distinct wallets looked up in the hour. */
  scopeLooked: number;
  scopeThreshold: number;
  /** The env's spike scopes in the hour (this one included when it is one). */
  spikeScopes: number;
  /** Scopes whose reports were held within the hour (`fingerprint_holds`, the env's `*` not counted). */
  heldScopes: number;
}

/** A lookup that returned at least one established record (the only lookups the hold rules count, A1). */
const ESTABLISHED_LOOKUP = "chains <> ''";

/**
 * The hold rules' counts for the hour ending at `now` (the same rule HELD_CTE decides with; this one feeds the holds'
 * alerts after the decision). One batch over the `(scope_id, at)` / `at` indexes and two days of rows at most.
 */
export async function holdCounts(env: Pick<Env, 'DB'>, w: Pick<Withdrawal, 'scopeId' | 'now'>): Promise<HoldCounts> {
  const since = w.now - HOUR;
  const [perScope, lookups, heldScopes] = await env.DB.batch([
    env.DB.prepare(
      `SELECT fw.scope_id, COUNT(DISTINCT fw.user_id) AS n, COUNT(DISTINCT CASE WHEN fw.spike_counted = 1 THEN fw.user_id END) AS m FROM fingerprint_withdrawals fw WHERE fw.at > ${countFrom('fw.scope_id', '?1')} AND fw.counted = 1 GROUP BY fw.scope_id`,
    ).bind(since),
    env.DB.prepare(`SELECT scope_id, COUNT(DISTINCT user_id) AS n FROM wallet_lookups WHERE at > ?1 AND ${ESTABLISHED_LOOKUP} GROUP BY scope_id`).bind(since),
    env.DB.prepare("SELECT COUNT(*) AS n FROM fingerprint_holds WHERE scope_id <> '*' AND held_at > ?1").bind(since),
  ]);
  const rows = (perScope?.results ?? []) as { scope_id: string; n: number; m: number }[];
  const wallets = new Map(rows.map((r) => [r.scope_id, Number(r.n)]));
  const spikeWallets = new Map(rows.map((r) => [r.scope_id, Number(r.m)]));
  const looked = new Map(((lookups?.results ?? []) as { scope_id: string; n: number }[]).map((r) => [r.scope_id, Number(r.n)]));
  let spikeScopes = 0;
  for (const [scope, m] of spikeWallets) if (isSpikeScope(looked.get(scope) ?? 0, m)) spikeScopes++;
  const scopeLooked = looked.get(w.scopeId) ?? 0;
  return {
    scopeWallets: wallets.get(w.scopeId) ?? 0,
    scopeSpikeWallets: spikeWallets.get(w.scopeId) ?? 0,
    scopeLooked,
    scopeThreshold: holdThreshold(scopeLooked),
    spikeScopes,
    heldScopes: Number((heldScopes?.results?.[0] as { n?: number } | undefined)?.n ?? 0),
  };
}

/** Pending withdrawals in a scope in an hour past which one `fingerprint_mismatch` alert (level `pending`) is raised. */
export const PENDING_ALERT_MIN = 20;
/** Per-wallet `fingerprint_mismatch` alerts per scope per hour; past it, one summary alert (the log trail goes on). */
export const MISMATCH_ALERTS_PER_SCOPE_HOUR = 10;
/** `fingerprint_withdrawal_trail` log lines per scope per hour; past it, one `fingerprint_withdrawal_trail_capped` line. */
export const TRAIL_PER_SCOPE_HOUR = 200;

const PK = 'user_id = ?1 AND key_index = ?2 AND generation = ?3 AND derivation_version = ?4 AND chain = ?5';
/** Times a report is applied before it is given up as lost to concurrent changes (each loss is a change that won). */
export const MAX_ATTEMPTS = 3;
/**
 * The first moment a scope's reports count from, as SQL over the scope column `col` and the hour's start `since`: the
 * latest of the hour's start and the latest release covering the scope (its own, or `*`).
 */
const countFrom = (col: string, since: string) =>
  `MAX(${since}, COALESCE((SELECT r.released_at FROM fingerprint_hold_releases r WHERE r.scope_id = ${col}), 0), COALESCE((SELECT r.released_at FROM fingerprint_hold_releases r WHERE r.scope_id = '*'), 0))`;
/** A compare-and-swap on the state and address as read: a concurrent change wins (this report is then tried once more). */
const CAS = `${PK} AND state = ?6 AND address = ?7`;

/**
 * Whether a withdrawal counted now in `?10`'s scope is held, as one SQL expression over the rows as they are inside the
 * statement's transaction (D986, see the top of this file): the scope's or the env's reports already held, this scope
 * past its threshold, or SPIKE_SCOPES spike scopes in the hour (each scope's reports counted from its latest release). Binds: ?9 the hour's start (exclusive), ?10 the scope,
 * ?11 HOLD_SCOPE_MIN, ?12 HOLD_SHARE, ?13 SPIKE_FLOOR, ?14 SPIKE_MIN_WALLETS, ?15 SPIKE_SHARE, ?16 SPIKE_SCOPES.
 */
// The hour's lookups are counted only in the scopes that have counted reports (the only ones `s` keeps), through the
// (scope_id, at) index, so a report's transaction never scans every scope's lookups of the hour (review L11).
// `n` (every counted wallet) feeds the scope's hold; `m` (spike-counted wallets only) the spike rule.
export const HELD_CTE = `WITH
  w AS (SELECT fw.scope_id, COUNT(DISTINCT fw.user_id) AS n, COUNT(DISTINCT CASE WHEN fw.spike_counted = 1 THEN fw.user_id END) AS m FROM fingerprint_withdrawals fw WHERE fw.at > ${countFrom('fw.scope_id', '?9')} AND fw.counted = 1 GROUP BY fw.scope_id),
  l AS (SELECT scope_id, COUNT(DISTINCT user_id) AS n FROM wallet_lookups WHERE scope_id IN (SELECT scope_id FROM w) AND at > ?9 AND chains <> '' GROUP BY scope_id),
  s AS (SELECT w.scope_id, w.n, w.m, COALESCE(l.n, 0) AS looked FROM w LEFT JOIN l ON l.scope_id = w.scope_id),
  d AS (SELECT
    EXISTS (SELECT 1 FROM fingerprint_holds WHERE scope_id IN (?10, '*')) AS already,
    COALESCE((SELECT s.n > MAX(?11, CAST(s.looked * ?12 AS INTEGER)) FROM s WHERE s.scope_id = ?10), 0) AS trip_scope,
    (SELECT COUNT(*) FROM s WHERE s.looked >= ?13 AND s.m >= ?14 AND s.m >= ?15 * s.looked) >= ?16 AS trip_env),
  h AS (SELECT (already OR trip_scope OR trip_env) AS held FROM d)`;

/**
 * The effect of one withdrawal report (see the top of this file). A report that loses its compare-and-swap to a
 * concurrent change (another report, a confirm, a record) reads the row again and is applied once more (review of PR
 * 246, item 9). Throws on a failed D1 read or write.
 */
export async function applyWithdrawal(env: Env, w: Withdrawal): Promise<WithdrawOutcome> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const outcome = await withdrawOnce(env, w);
    if (outcome !== 'lost') return outcome;
  }
  log({ event: 'fingerprint_withdrawal', requestId: w.requestId, appId: w.app?.id, scopeId: w.scopeId, outcome: 'error', code: 'withdrawal_lost', what: w.chain, source: w.source }, 'error');
  return 'none';
}

async function withdrawOnce(env: Env, w: Withdrawal): Promise<WithdrawOutcome | 'lost'> {
  const row = await walletRow(env.DB, w.userId, w.chain);
  if (!row || row.state === 'refused' || row.state === 'withdrawn') return 'none';
  if (row.address === w.address) return 'same';
  const since = w.now - HOUR;
  const binds = [w.userId, FINGERPRINT_KEY_INDEX, FINGERPRINT_GENERATION, FINGERPRINT_DERIVATION_VERSION, w.chain, row.state, row.address];
  // Spike-counted (the automatic switch-off's count) only for an established record on chain for SPIKE_RECORD_AGE_MS.
  const spike: 0 | 1 = row.on_chain_at !== null && w.now - row.on_chain_at >= SPIKE_RECORD_AGE_MS ? 1 : 0;
  const insertLog = (held: 0 | 1, counted: 0 | 1, onlyIfChanged: boolean) =>
    env.DB.prepare(`INSERT INTO fingerprint_withdrawals (at, held, source, scope_id, user_id, counted, spike_counted) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7${onlyIfChanged ? ' WHERE changes() = 1' : ''}`).bind(
      w.now,
      held,
      w.source,
      w.scopeId,
      w.userId,
      counted,
      counted === 1 ? spike : 0,
    );
  const scopeHour = env.DB.prepare('SELECT COUNT(*) AS n, SUM(CASE WHEN counted = 0 AND held = 0 THEN 1 ELSE 0 END) AS pending FROM fingerprint_withdrawals WHERE scope_id = ?1 AND at > ?2').bind(w.scopeId, since);
  const tally = (r: D1Result | undefined) => {
    const t = (r?.results?.[0] ?? {}) as { n?: number; pending?: number | null };
    return { n: Number(t.n ?? 0), pending: Number(t.pending ?? 0) };
  };

  if (row.state === 'disputed') {
    const [, t] = await env.DB.batch([insertLog(1, 0, false), scopeHour]);
    await trail(env, w, 'report_on_disputed', tally(t).n);
    return 'counted';
  }

  // A `pending` row: nothing wrote it on chain and nothing ever showed it (a lookup answers only `on_chain` and
  // `confirmed`), so it never counts towards a hold. Not held: deleted, so the wallet's next proven record makes it
  // again (review of PR 246, item 3: a withdrawn pending row would otherwise block the chain for good). While its scope
  // or the env is held: `disputed` like the others, for staff to resolve. All in one batch, so a hold set in between is
  // seen; the log row only when the row moved.
  if (row.state === 'pending') {
    const noHold = "NOT EXISTS (SELECT 1 FROM fingerprint_holds WHERE scope_id IN (?8, '*'))";
    const [deleted, , , disputed, , t] = await env.DB.batch([
      env.DB.prepare(`DELETE FROM wallet_fingerprints WHERE ${CAS} AND ${noHold}`).bind(...binds, w.scopeId),
      insertLog(0, 0, true),
      // The deleted record's address, so a write in flight can't bring it back (L3); only when the log row went in.
      env.DB.prepare(
        'INSERT INTO fingerprint_pending_withdrawn (user_id, key_index, generation, derivation_version, chain, address, withdrawn_at) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7 WHERE changes() = 1 ON CONFLICT DO UPDATE SET address = excluded.address, withdrawn_at = excluded.withdrawn_at',
      ).bind(w.userId, FINGERPRINT_KEY_INDEX, FINGERPRINT_GENERATION, FINGERPRINT_DERIVATION_VERSION, w.chain, row.address, w.now),
      env.DB.prepare(`UPDATE wallet_fingerprints SET state = 'disputed', prior_state = 'pending', disputed_at = ?8 WHERE ${CAS} AND NOT ${noHold.replace('?8', '?9')}`).bind(...binds, w.now, w.scopeId),
      insertLog(1, 0, true),
      scopeHour,
    ]);
    const counts = tally(t);
    if ((deleted?.meta.changes ?? 0) === 1) {
      log({ event: 'fingerprint_withdrawal', requestId: w.requestId, appId: w.app?.id, outcome: 'ok', code: 'withdrawn_pending', what: w.chain });
      await trail(env, w, 'pending_deleted', counts.n);
      if (counts.pending === PENDING_ALERT_MIN + 1) {
        const hour = hourOf(w.now);
        const ok = await securityEvent(env, {
          kind: 'fingerprint_mismatch',
          idParts: ['pending', w.scopeId, String(hour)],
          now: w.now,
          appId: w.app?.id ?? null,
          orgId: w.app?.org_id ?? null,
          scopeId: w.scopeId,
          detail: { level: 'pending', windowStart: hour, pendingWithdrawals: counts.pending, chain: w.chain, source: w.source, requestId: w.requestId },
        });
        if (!ok) log({ event: 'fingerprint_alert_failed', requestId: w.requestId, code: 'fingerprint_mismatch' }, 'error');
      }
      return 'withdrawn';
    }
    if ((disputed?.meta.changes ?? 0) === 1) {
      log({ event: 'fingerprint_withdrawal', requestId: w.requestId, appId: w.app?.id, outcome: 'ok', code: 'held_pending', what: w.chain }, 'warn');
      await trail(env, w, 'pending_disputed', counts.n);
      return 'disputed';
    }
    return 'lost';
  }

  // An established record (`on_chain` or `confirmed`): counted, then decided, in one batch (one transaction), so
  // concurrent withdrawals each see the others' counted rows and at most the threshold's worth are withdrawn before
  // the rest are held (review of PR 246, item 2). The log row goes in first; if the compare-and-swap then changes
  // nothing it is deleted again in the same batch.
  const [, moved, , , t] = await env.DB.batch([
    insertLog(0, 1, false),
    env.DB.prepare(
      `${HELD_CTE}
       UPDATE wallet_fingerprints SET
         state = CASE WHEN (SELECT held FROM h) THEN 'disputed' ELSE 'withdrawn' END,
         prior_state = CASE WHEN (SELECT held FROM h) THEN state ELSE NULL END,
         disputed_at = CASE WHEN (SELECT held FROM h) THEN ?8 ELSE disputed_at END,
         withdrawn_at = CASE WHEN (SELECT held FROM h) THEN withdrawn_at ELSE ?8 END
       WHERE ${CAS}`,
    ).bind(...binds, w.now, since, w.scopeId, HOLD_SCOPE_MIN, HOLD_SHARE, SPIKE_FLOOR, SPIKE_MIN_WALLETS, SPIKE_SHARE, SPIKE_SCOPES),
    env.DB.prepare('DELETE FROM fingerprint_withdrawals WHERE id = last_insert_rowid() AND changes() = 0'),
    env.DB.prepare(`UPDATE fingerprint_withdrawals SET held = 1 WHERE id = last_insert_rowid() AND EXISTS (SELECT 1 FROM wallet_fingerprints WHERE ${PK} AND state = 'disputed' AND disputed_at = ?6)`).bind(
      w.userId,
      FINGERPRINT_KEY_INDEX,
      FINGERPRINT_GENERATION,
      FINGERPRINT_DERIVATION_VERSION,
      w.chain,
      w.now,
    ),
    scopeHour,
  ]);
  if ((moved?.meta.changes ?? 0) !== 1) return 'lost';
  const now = await walletRow(env.DB, w.userId, w.chain);
  const held = now?.state === 'disputed';
  const trailN = tally(t).n;
  const where_ = { appId: w.app?.id ?? null, orgId: w.app?.org_id ?? null, scopeId: w.scopeId };
  // The env-wide alerts belong to no app or organisation (L6).
  const envWide = { appId: null, orgId: null, scopeId: w.scopeId };
  if (held) {
    // The holds themselves (and their alerts) follow the decision: a hold already set changes nothing (`setHold` is
    // true only for the call that set it), so each is set and alerted once however many withdrawals trip it.
    try {
      const counts = await holdCounts(env, w);
      const hour = hourOf(w.now);
      const raise = async (level: 'scope' | 'all_scopes' | 'environment', switchedOff: boolean) => {
        // Named by the hold's own time (M1): a hold set again after a release alerts again, even within the hour.
        const heldAt = await holdTime(env, level === 'scope' ? w.scopeId : ENV_HOLD);
        const ok = await securityEvent(env, {
          kind: 'fingerprint_withdrawals_held',
          idParts: level === 'scope' ? ['scope', w.scopeId, String(heldAt ?? w.now)] : [level, String(heldAt ?? w.now)],
          now: w.now,
          ...(level === 'scope' ? where_ : envWide),
          detail: { level, windowStart: hour, ...counts, switchedOff, chain: w.chain, source: w.source, requestId: w.requestId },
        });
        if (!ok) log({ event: 'fingerprint_alert_failed', requestId: w.requestId, code: 'fingerprint_withdrawals_held' }, 'error');
      };
      let heldScopes = counts.heldScopes;
      if (counts.scopeWallets > counts.scopeThreshold && (await setHold(env, w.scopeId, w.now, w.requestId, 'reports crossed the scope rule (D986)'))) {
        heldScopes++;
        await raise('scope', false);
      }
      if (counts.spikeScopes >= SPIKE_SCOPES) {
        // The spike rule: every scope's reports held, and the env switched off (whether or not `*` was already held by
        // the low signal below).
        const set = await setHold(env, ENV_HOLD, w.now, w.requestId, 'reports crossed the spike rule (D986)');
        const switchedOff = await holdInstantSignin(env, w.now, w.requestId);
        if (set || switchedOff) await raise('environment', switchedOff);
      } else if (heldScopes >= HOLD_ALL_SCOPES && (await setHold(env, ENV_HOLD, w.now, w.requestId, `reports held in ${heldScopes} scopes within the hour (D986)`))) {
        // The low signal (re-review A4): every scope's reports held, nothing switched off.
        await raise('all_scopes', false);
      }
    } catch {
      log({ event: 'instant_signin_hold_failed', requestId: w.requestId, code: 'internal' }, 'error');
    }
    log({ event: 'fingerprint_withdrawal', requestId: w.requestId, appId: w.app?.id, outcome: 'ok', code: 'held', what: w.chain }, 'error');
    await trail(env, w, 'disputed', trailN);
    return 'disputed';
  }
  const supportId = await supportIdOf(env, w.userId);
  // Per-wallet alerts are capped per scope and hour (review of PR 246, item 12): past the cap, one summary alert for the
  // scope's hour; every withdrawal still has its trail line.
  const hour = hourOf(w.now);
  let sent = 0;
  try {
    sent = Number((await env.DB.prepare("SELECT COUNT(*) AS n FROM security_events WHERE kind = 'fingerprint_mismatch' AND scope_id = ?1 AND detected_at >= ?2").bind(w.scopeId, hour).first<{ n: number }>())?.n ?? 0);
  } catch {
    sent = 0;
  }
  const ok =
    sent < MISMATCH_ALERTS_PER_SCOPE_HOUR
      ? await securityEvent(env, {
          kind: 'fingerprint_mismatch',
          idParts: [w.userId, w.chain, String(FINGERPRINT_GENERATION)],
          now: w.now,
          ...where_,
          detail: { supportId, chain: w.chain, source: w.source, sentToPage: w.sentToPage, shownInWindow: w.shownInWindow, priorState: row.state, requestId: w.requestId },
        })
      : await securityEvent(env, {
          kind: 'fingerprint_mismatch',
          idParts: ['summary', w.scopeId, String(hour)],
          now: w.now,
          ...where_,
          detail: { level: 'summary', windowStart: hour, cap: MISMATCH_ALERTS_PER_SCOPE_HOUR, requestId: w.requestId, trail: 'fingerprint_withdrawal_trail log lines' },
        });
  log({ event: 'fingerprint_withdrawal', requestId: w.requestId, appId: w.app?.id, outcome: 'ok', code: 'withdrawn', what: w.chain }, 'warn');
  if (!ok) log({ event: 'fingerprint_alert_failed', requestId: w.requestId, code: 'fingerprint_mismatch' }, 'error');
  await trail(env, w, 'withdrawn', trailN, supportId);
  return 'withdrawn';
}

/** When a hold (a scope's, or `*`) was set, or null (none, or unreadable). */
async function holdTime(env: Pick<Env, 'DB'>, scopeId: string): Promise<number | null> {
  try {
    return (await env.DB.prepare('SELECT held_at FROM fingerprint_holds WHERE scope_id = ?1').bind(scopeId).first<{ held_at: number }>())?.held_at ?? null;
  } catch {
    return null;
  }
}

/** The wallet's Support ID (as Home's mismatch alert has it, D967), or null if unreadable. */
export async function supportIdOf(env: Pick<Env, 'DB'>, userId: string): Promise<string | null> {
  try {
    const u = await env.DB.prepare('SELECT support_code FROM end_users WHERE user_id = ?1').bind(userId).first<{ support_code: string }>();
    return u ? formatSupportId(u.support_code) : null;
  } catch {
    return null;
  }
}

/**
 * The withdrawal's trail outside the database (review of PR 246, item 7): one `fingerprint_withdrawal_trail` log line
 * per withdrawal (Workers Logs), naming the scope, the wallet's Support ID, the chain and what happened, never an
 * address or a `sub`, so a person can replay withdrawals after a D1 restore (`admin instant-signin:replay`, the playbook
 * `instant-signin-after-restore`). Capped at TRAIL_PER_SCOPE_HOUR lines per scope and hour (`n` counts this scope's
 * withdrawals in the hour, this one included), then one `fingerprint_withdrawal_trail_capped` line.
 */
async function trail(env: Env, w: Withdrawal, what: 'withdrawn' | 'disputed' | 'pending_deleted' | 'pending_disputed' | 'report_on_disputed', n: number, supportId?: string | null): Promise<void> {
  if (n > TRAIL_PER_SCOPE_HOUR + 1) return;
  if (n === TRAIL_PER_SCOPE_HOUR + 1) {
    log({ event: 'fingerprint_withdrawal_trail_capped', requestId: w.requestId, scopeId: w.scopeId, windowStart: hourOf(w.now) }, 'warn');
    return;
  }
  const id = supportId === undefined ? await supportIdOf(env, w.userId) : supportId;
  log({ event: 'fingerprint_withdrawal_trail', requestId: w.requestId, scopeId: w.scopeId, supportId: id, chain: w.chain, trail: what, source: w.source, at: w.now }, 'warn');
}

interface WithdrawRequest {
  sessionPk: Uint8Array;
  issuedAtMs: number;
  chain: FingerprintChain;
  address: string;
  sentToPage: boolean;
  shownInWindow: boolean;
  signature: Uint8Array;
}

const FIELDS = ['sessionPublicKey', 'issuedAtMs', 'chain', 'address', 'sentToPage', 'shownInWindow', 'signature'] as const;

/** Exactly the documented body, each field well formed (the address checked for its chain later); null otherwise. */
export function toWithdrawRequest(body: unknown): WithdrawRequest | null {
  if (!isObj(body) || !exactly(body, FIELDS)) return null;
  const sessionPk = bytesOf(body.sessionPublicKey, 32);
  const signature = bytesOf(body.signature, 64);
  const { issuedAtMs, chain, address, sentToPage, shownInWindow } = body;
  if (!sessionPk || !signature || !isTime(issuedAtMs) || !isFingerprintChain(chain)) return null;
  if (typeof address !== 'string' || address.length === 0 || address.length > 64) return null;
  if (typeof sentToPage !== 'boolean' || typeof shownInWindow !== 'boolean') return null;
  return { sessionPk, issuedAtMs, chain, address, sentToPage, shownInWindow, signature };
}

/** A per-session-key count, after the signature: one RateLimiter object per key (`fingerprint-key:<hex>`). */
export async function perKeyLimit(env: Env, ctx: Ctx, sessionPk: Uint8Array, name: 'withdraw' | 'confirm' | 'discard' | 'write' | 'unverified', max: number): Promise<Response | null> {
  try {
    const hit = await limiter(env, `fingerprint-key:${hexOf(sessionPk)}`).hit([{ name, windowMs: DAY, max }]);
    if (!hit.ok) return reject(ctx, 429, 'rate_limited', `Rate limit exceeded (${name} per session key)`, { 'retry-after': String(hit.retryAfterS) });
  } catch {
    return reject(ctx, 503, 'rate_limiter_unavailable', 'Try again');
  }
  return null;
}

export async function handleFingerprintWithdraw(request: Request, env: Env, requestId: string): Promise<Response> {
  const ctx = newCtx(env, requestId, FINGERPRINT_WITHDRAW_ENDPOINT, request);
  const gate = await vaultApp(request, env, ctx);
  if (!gate.ok) return gate.response;
  const { app } = gate;
  const ipLimited = await vaultIpLimit(request, env, ctx, app, 'fingerprints');
  if (ipLimited) return ipLimited;

  const parsed = await readJson(request, WALLET_FINGERPRINT_MAX_BODY);
  if (!parsed.ok) return reject(ctx, parsed.status, 'bad_request', parsed.error);
  const req = toWithdrawRequest(parsed.body);
  if (!req) return reject(ctx, 400, 'bad_request', 'Body must be {sessionPublicKey: 32 bytes, issuedAtMs, chain: stellar|evm|near, address, sentToPage, shownInWindow, signature: 64 bytes}');
  const now = Date.now();
  if (Math.abs(now - req.issuedAtMs) > WALLET_FINGERPRINT_MESSAGE_WINDOW_MS) return done(ctx, 400, { error: 'The report is too old or too new', code: 'stale_report', serverTimeMs: now });
  if (!isCanonicalFingerprintAddress(req.chain, req.address)) return reject(ctx, 400, 'bad_request', "address must be in its chain's canonical form");
  const message = { env: env.ENV_NAME, signer: env.SIGNER_ACCOUNT, appId: app.id, scopeId: app.scope_id, sessionPublicKey: req.sessionPk, issuedAtMs: req.issuedAtMs };
  if (!verifyWalletWithdraw(message, { chain: req.chain, address: req.address, sentToPage: req.sentToPage, shownInWindow: req.shownInWindow }, req.signature)) {
    return reject(ctx, 401, 'invalid_signature', 'Invalid session signature');
  }
  const keyLimited = await perKeyLimit(env, ctx, req.sessionPk, 'withdraw', WITHDRAW_PER_KEY);
  if (keyLimited) return keyLimited;
  lap(ctx, 'checks');

  // One read (M4): a report comes after a full sign-in, so its session is long visible on chain.
  const chain = await checkChainSession(env, ctx, app, req.sessionPk, now, { singleRead: true });
  if (!chain.ok) return chain.response;
  lap(ctx, 'session');
  const wallet = await pathWallet(env, app.scope_id, chain.session.path);
  if (!wallet) return done(ctx, 200, { reported: true });
  try {
    // D988: a partner page gets early addresses only from an app that opted in, so `sentToPage` from any other app
    // can't be taken as said (the app's setting may also have been switched off since the page got them). The report
    // itself is never dropped: "this isn't my address" is applied with `sentToPage` read as false, and the claim is
    // logged (final check of PR 246, item 1).
    // A failed read of the app's setting is read as "not opted in" too: the report is still applied (whole-feature
    // review, item 1a).
    let sentToPage = req.sentToPage;
    if (sentToPage) {
      let optedIn = false;
      try {
        optedIn = await appSendsToPage(env, app.id);
      } catch {
        log({ event: 'fingerprint_withdrawal', requestId, endpoint: ctx.endpoint, appId: app.id, outcome: 'error', code: 'sent_to_page_unreadable', what: req.chain }, 'warn');
      }
      if (!optedIn) {
        log({ event: 'fingerprint_withdrawal', requestId, endpoint: ctx.endpoint, appId: app.id, outcome: 'ok', code: 'sent_to_page_not_opted_in', what: req.chain }, 'warn');
        sentToPage = false;
      }
    }
    await applyWithdrawal(env, { userId: wallet.userId, scopeId: app.scope_id, chain: req.chain, address: req.address, source: 'vault', app, sentToPage, shownInWindow: req.shownInWindow, requestId, now });
  } catch {
    return reject(ctx, 503, 'fingerprints_unavailable', 'Could not record the report, try again');
  }
  lap(ctx, 'd1');
  return done(ctx, 200, { reported: true });
}
