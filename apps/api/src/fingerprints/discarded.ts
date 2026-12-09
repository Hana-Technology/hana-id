// The "early addresses discarded" report (D982; docs/instant-signin-spec.md "The event", decision 15):
//
//   POST /v1/wallets/early-addresses/discarded  {sessionPublicKey, issuedAtMs, chains, reason, signature}
//     → 200 {reported: true}
//
// After a partner page was sent early addresses, every exit of the sign-in other than `confirmed` or the user's cancel
// raises a staff alert (`early_addresses_discarded`: the app, the chains, `sentToPage: true`, the wallet's Support ID, the reason: `mismatch`,
// `path_moved`, `pairing_failed`, `identity_unchecked`, `timeout`, `page_closed` or `other`, a closed list: core
// `EARLY_DISCARD_REASONS`; never an address or a `sub`). `page_closed` (the tab closed mid sign-in, from the vault
// review) never raises a per-wallet alert: it is counted in its own hourly bucket per app, and only past
// DISCARD_ALERTS_PER_HOUR of them does one `burst` alert (reason `page_closed`) say so. Its own bucket, so closed tabs
// never use up the budget that real failures (`other` and the rest) alert from.
// A moved path is not silent once a page had addresses: it is what two lying providers would cause.
//
// D997: the same report for a sign-in whose page was sent nothing, but whose card (Journear's own, in the vault's
// frame) had offered a whole address for copying before the key, where this browser's saved copy and the on-chain
// check agreed. Its reason is one of the same with `copy_` before it (core `EARLY_COPY_DISCARD_PREFIX`), its chains are
// the ones offered. It needs no opt-in of the app (the card is Journear's, shown for every app whose early check is
// on); every other check is the same, and so is the rating (`copy_page_closed` is counted with `page_closed`, and a
// copy report uses the same hourly budget as a page's). The alert then says `sentToPage: false, offeredForCopy: true`
// and the plain reason; its own row per wallet, reason and day (a page's report of the same day has another).
//
// Who may report: the vault that made the lookup of this sign-in. The session may never have reached the chain (the
// sign-in failed before it opened), so the proof is the session key's signature over core
// `earlyAddressesDiscardedMessage` and the API's own record that this session key made a lookup for this app in the
// last day (`wallet_lookups`), which also names the wallet, and whose answer had every reported chain `confirmed` (the
// only chains a vault sends to a page: review of PR 246, item 6); otherwise the report is dropped quietly. Checks: the vault gate and the per-IP limit (not the app's
// quota); the body; `issuedAtMs` within 5 minutes; the signature; DISCARD_PER_KEY a day per session key.
//
// Rated like the mismatch alert: once per wallet, reason and UTC day; and per app at most DISCARD_ALERTS_PER_HOUR a
// clock hour, after which one `burst` alert for that app and hour says more were dropped (counted, not written), so one
// broken build can't email staff once per user, and one app's reports can't bury another's (a per-env budget could). The answer is `{reported: true}` whether or not an alert was written.
//
// `mismatch` and `path_moved` (a page's or a copy's: what was shown or offered was not the wallet this sign-in opened)
// have an hourly budget of their own per app (DISCARD_STOP_ALERTS_PER_HOUR, PR 286's review item 3): the other
// reasons come from any app and any failing sign-in (a `copy_` report needs no opt-in), and a burst of those must not
// leave a real one counted in the burst row instead of written. Past their own budget, one `burst` row of their own.
import {
  EARLY_DISCARD_REASON_RE,
  FINGERPRINT_CHAINS,
  type FingerprintChain,
  WALLET_FINGERPRINT_MAX_BODY,
  WALLET_FINGERPRINT_MESSAGE_WINDOW_MS,
  earlyDiscardReasonParts,
  isEarlyDiscardReason,
  isFingerprintChain,
  verifyEarlyAddressesDiscarded,
} from '@hana-id/core/wallet-fingerprint';
import type { Env } from '../env.ts';
import { done, lap, limiter, newCtx, reject } from '../handlers.ts';
import { readJson } from '../http.ts';
import { log } from '../log.ts';
import { vaultApp, vaultIpLimit } from '../vault/endpoints.ts';
import { bytesOf, exactly, hourOf, isObj, isTime, securityEvent } from './store.ts';
import { appSendsToPage } from './settings.ts';
import { perKeyLimit, supportIdOf } from './withdraw.ts';

export const EARLY_DISCARDED_ENDPOINT = '/v1/wallets/early-addresses/discarded';

export const DISCARD_PER_KEY = 3;
/** Individual alerts an app's reports write a clock hour; past it one `burst` alert for the app and hour. */
export const DISCARD_ALERTS_PER_HOUR = 20;
/** The reason never alerted alone (see the top of this file). */
export const PAGE_CLOSED = 'page_closed';
/** The reasons with a budget of their own: the key contradicted what was shown, or the wallet opened on another path. */
export const DISCARD_STOP_REASONS: readonly string[] = ['mismatch', 'path_moved'];
/** Their individual alerts an app's reports write a clock hour; past it one `burst` alert of their own. */
export const DISCARD_STOP_ALERTS_PER_HOUR = 20;
const DAY = 24 * 3_600_000;
const HOUR = 3_600_000;

interface DiscardRequest {
  sessionPk: Uint8Array;
  issuedAtMs: number;
  chains: FingerprintChain[];
  reason: string;
  signature: Uint8Array;
}

/** Exactly the documented body: 1 to 3 chains in the fixed order, each once, and a short reason code; null otherwise. */
export function toDiscardRequest(body: unknown): DiscardRequest | null {
  if (!isObj(body) || !exactly(body, ['sessionPublicKey', 'issuedAtMs', 'chains', 'reason', 'signature'])) return null;
  const sessionPk = bytesOf(body.sessionPublicKey, 32);
  const signature = bytesOf(body.signature, 64);
  const { issuedAtMs, chains, reason } = body;
  if (!sessionPk || !signature || !isTime(issuedAtMs) || !isEarlyDiscardReason(reason) || !EARLY_DISCARD_REASON_RE.test(reason)) return null;
  if (!Array.isArray(chains) || chains.length < 1 || chains.length > FINGERPRINT_CHAINS.length || !chains.every(isFingerprintChain)) return null;
  const ordered = FINGERPRINT_CHAINS.filter((c) => chains.includes(c));
  if (ordered.length !== chains.length || ordered.some((c, i) => c !== chains[i])) return null;
  return { sessionPk, issuedAtMs, chains: ordered, reason, signature };
}

export async function handleEarlyDiscarded(request: Request, env: Env, requestId: string): Promise<Response> {
  const ctx = newCtx(env, requestId, EARLY_DISCARDED_ENDPOINT, request);
  const gate = await vaultApp(request, env, ctx);
  if (!gate.ok) return gate.response;
  const { app } = gate;
  const ipLimited = await vaultIpLimit(request, env, ctx, app, 'fingerprints');
  if (ipLimited) return ipLimited;

  const parsed = await readJson(request, WALLET_FINGERPRINT_MAX_BODY);
  if (!parsed.ok) return reject(ctx, parsed.status, 'bad_request', parsed.error);
  const req = toDiscardRequest(parsed.body);
  if (!req) return reject(ctx, 400, 'bad_request', 'Body must be {sessionPublicKey: 32 bytes, issuedAtMs, chains: 1 to 3 of stellar, evm, near in that order, reason, signature: 64 bytes}');
  const now = Date.now();
  if (Math.abs(now - req.issuedAtMs) > WALLET_FINGERPRINT_MESSAGE_WINDOW_MS) return done(ctx, 400, { error: 'The report is too old or too new', code: 'stale_report', serverTimeMs: now });
  const message = { env: env.ENV_NAME, signer: env.SIGNER_ACCOUNT, appId: app.id, scopeId: app.scope_id, sessionPublicKey: req.sessionPk, issuedAtMs: req.issuedAtMs };
  if (!verifyEarlyAddressesDiscarded(message, { chains: req.chains, reason: req.reason }, req.signature)) return reject(ctx, 401, 'invalid_signature', 'Invalid session signature');
  const keyLimited = await perKeyLimit(env, ctx, req.sessionPk, 'discard', DISCARD_PER_KEY);
  if (keyLimited) return keyLimited;
  lap(ctx, 'checks');

  // D997: a report of an address offered for copying (nothing was sent to the page), and its plain reason.
  const { copy, reason } = earlyDiscardReasonParts(req.reason);
  // D988: only an app that opted in ever sends addresses to its page; from any other app the report is impossible.
  // D997: the card's copy needs no opt-in: its report is taken from any app.
  try {
    if (!copy && !(await appSendsToPage(env, app.id))) {
      log({ event: 'early_addresses_discarded', requestId, endpoint: ctx.endpoint, appId: app.id, outcome: 'rejected', code: 'discard_not_opted_in' });
      return done(ctx, 200, { reported: true });
    }
  } catch {
    return reject(ctx, 503, 'fingerprints_unavailable', 'Could not record the report, try again');
  }
  // This session key's lookups for this app in the last day (at most LOOKUP_PER_SESSION_KEY rows): every reported
  // chain must have been answered `confirmed` by one of them.
  let lookup: { user_id: string } | null = null;
  try {
    const rows = (
      await env.DB.prepare('SELECT user_id, confirmed FROM wallet_lookups WHERE session_pk = ?1 AND app_id = ?2 AND user_id IS NOT NULL AND at > ?3 ORDER BY at DESC')
        .bind(req.sessionPk, app.id, now - DAY)
        .all<{ user_id: string; confirmed: string }>()
    ).results;
    const shown = new Set(rows.flatMap((r) => (r.confirmed === '' ? [] : r.confirmed.split(','))));
    if (rows.length && req.chains.every((c) => shown.has(c))) lookup = rows[0]!;
    else if (rows.length) {
      log({ event: 'early_addresses_discarded', requestId, endpoint: ctx.endpoint, appId: app.id, outcome: 'rejected', code: 'discard_not_shown' });
      return done(ctx, 200, { reported: true });
    }
  } catch {
    return reject(ctx, 503, 'fingerprints_unavailable', 'Could not record the report, try again');
  }
  if (!lookup) {
    log({ event: 'early_addresses_discarded', requestId, endpoint: ctx.endpoint, appId: app.id, outcome: 'rejected', code: 'discard_no_lookup' });
    return done(ctx, 200, { reported: true });
  }

  const day = new Date(now).toISOString().slice(0, 10);
  const hour = hourOf(now);
  const closed = reason === PAGE_CLOSED;
  // Their own budget and burst row: never spent by, or lost to, the other reasons' reports.
  const stop = DISCARD_STOP_REASONS.includes(reason);
  const max = stop ? DISCARD_STOP_ALERTS_PER_HOUR : DISCARD_ALERTS_PER_HOUR;
  let individual = true;
  try {
    const hit = await limiter(env, `instant-signin:alerts:${app.id}`).hit([{ name: closed ? 'discarded_page_closed:hour' : stop ? 'discarded_stop:hour' : 'discarded:hour', windowMs: HOUR, max }]);
    individual = hit.ok;
  } catch {
    individual = true;
  }
  if (closed && individual) {
    // Counted, never alerted alone: a tab closing mid sign-in must not page staff.
    log({ event: 'early_addresses_discarded', requestId, endpoint: ctx.endpoint, appId: app.id, outcome: 'ok', code: 'page_closed_counted' });
    return done(ctx, 200, { reported: true });
  }
  const where = { appId: app.id, orgId: app.org_id, scopeId: app.scope_id };
  // The wallet's Support ID (null without a directory row), so staff can replay a withdrawal whose own report was lost
  // (playbook `early-addresses-discarded`, PR 258's review item 3); as the mismatch alert carries it.
  const ok = individual
    ? await securityEvent(env, { kind: 'early_addresses_discarded', idParts: [lookup.user_id, req.reason, day], now, ...where, detail: { chains: req.chains, sentToPage: !copy, ...(copy ? { offeredForCopy: true } : {}), reason, supportId: await supportIdOf(env, lookup.user_id), requestId } })
    : await securityEvent(env, { kind: 'early_addresses_discarded', idParts: closed ? ['burst', PAGE_CLOSED, app.id, String(hour)] : stop ? ['burst', 'stop', app.id, String(hour)] : ['burst', app.id, String(hour)], now, ...where, detail: { burst: true, windowStart: hour, max, reason, ...(copy ? { offeredForCopy: true } : {}), requestId } });
  if (!ok) log({ event: 'fingerprint_alert_failed', requestId, appId: app.id, code: 'early_addresses_discarded' }, 'error');
  log({ event: 'early_addresses_discarded', requestId, endpoint: ctx.endpoint, appId: app.id, outcome: 'ok', code: individual ? req.reason : 'burst' }, 'warn');
  return done(ctx, 200, { reported: true });
}
