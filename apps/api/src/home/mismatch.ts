// Passport Home's address mismatch report (D967):
//
//   POST /v1/home/address-mismatch  {scopeId, chains, outcome, path, source}  → 200 {reported: true}
//
// Passport Home opened a wallet (for its addresses alone, or to move it) and found that an address on Journear's record
// for it differs from the one the wallet itself gives. The page warns the person and sends this, once; it doesn't wait
// for the answer or depend on it. The report becomes one `home_address_mismatch` security event, which the admin's
// Security & monitoring view shows and its feed emails to staff (playbook `home-address-mismatch`).
//
// What it carries, and only that: the wallet (`scopeId`), which chains differ (1 to 5 of stellar, evm, near, solana,
// sui, each once), whether the page went on with the wallet's own addresses or stopped (`outcome`), on the identity's own path or
// its account root's (`path`), and whether the derive's answer was the API's own or one the page looked up on NEAR
// (`source`). Never an address: the record's address is Journear's own (staff read it from the directory by the
// Support ID), and the wallet's own is the person's, which they didn't ask to send. Never anything of a key.
//
// Who may report: a Home identity (`homeGate`: the auth origin, a fresh Google or email token, the Home key's
// signature, single use) with an active directory row in that scope (anything else answers the same 404, so a scope
// can't be probed). Limits: `homeGate`'s per IP and per Home key, and at most one event per identity, wallet, UTC day
// and outcome (its id is derived from the four; `ON CONFLICT (id) DO NOTHING`, never `INSERT OR IGNORE`, which would
// also swallow the kind's CHECK before migration 0037 and answer 200 for a report nobody gets): a repeat that day answers
// 200 and writes nothing,
// but a `stopped` after a `shown` (or the reverse) is its own event, so the more serious one is never lost behind the
// other (PR 201's second review). The Support ID in the event is read from the directory, never taken from the request.
//
// Not a proof of a real difference: any signed-in person can send one for their own wallets (two a day each at most).
// Staff compare the record with the wallet before acting (playbook `home-address-mismatch`).
//
// SECURITY: a compromised API or database can drop or forge these reports (they are a signal to staff, not a proof).
// Nothing here logs a `sub`, a path, an identity key, an address or the Support ID.
import { formatSupportId } from '@hana-id/console-core';
import { eventId } from '../changes/guard.ts';
import { identityKeyHex } from '../directory/store.ts';
import type { Env } from '../env.ts';
import { done, lap, newCtx, reject } from '../handlers.ts';
import { homeGate } from './identity.ts';

export const HOME_MISMATCH_ENDPOINT = '/v1/home/address-mismatch';

/** Requests a minute (per IP, per Home key). A page sends one per opening that found a difference. */
export const HOME_MISMATCH_PER_IP_MINUTE = 10;
export const HOME_MISMATCH_PER_KEY_MINUTE = 5;

const CHAINS = ['stellar', 'evm', 'near', 'solana', 'sui'] as const;
type Chain = (typeof CHAINS)[number];
const FIELDS = ['scopeId', 'chains', 'outcome', 'path', 'source'] as const;
/** A body is a few dozen bytes; anything much longer isn't a report. */
const MAX_REPORT_BYTES = 512;

export interface HomeMismatchReport {
  scopeId: string;
  chains: Chain[];
  outcome: 'shown' | 'stopped';
  path: 'own' | 'root';
  source: 'api' | 'near';
}

/** Exactly the five fields, each of its own shape; null otherwise. */
export function parseMismatchReport(bytes: Uint8Array): HomeMismatchReport | null {
  if (bytes.length === 0 || bytes.length > MAX_REPORT_BYTES) return null;
  let v: unknown;
  try {
    v = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes));
  } catch {
    return null;
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o);
  if (keys.length !== FIELDS.length || !FIELDS.every((f) => Object.hasOwn(o, f))) return null;
  if (typeof o.scopeId !== 'string' || !/^[a-z0-9]{1,64}$/u.test(o.scopeId)) return null;
  if (!Array.isArray(o.chains) || o.chains.length < 1 || o.chains.length > CHAINS.length) return null;
  if (!o.chains.every((c): c is Chain => typeof c === 'string' && (CHAINS as readonly string[]).includes(c)) || new Set(o.chains).size !== o.chains.length) return null;
  if (o.outcome !== 'shown' && o.outcome !== 'stopped') return null;
  if (o.path !== 'own' && o.path !== 'root') return null;
  if (o.source !== 'api' && o.source !== 'near') return null;
  // In a fixed order, so the same report is the same detail whatever order the page sent.
  const chains = CHAINS.filter((c) => (o.chains as string[]).includes(c));
  return { scopeId: o.scopeId, chains, outcome: o.outcome, path: o.path, source: o.source };
}

const utcDay = (now: number): string => new Date(now).toISOString().slice(0, 10);

export async function handleHomeMismatch(request: Request, env: Env, requestId: string, now: number = Date.now()): Promise<Response> {
  const ctx = newCtx(env, requestId, HOME_MISMATCH_ENDPOINT, request);
  const gate = await homeGate(request, env, ctx, { ipPerMinute: HOME_MISMATCH_PER_IP_MINUTE, keyPerMinute: HOME_MISMATCH_PER_KEY_MINUTE, window: 'mismatch' }, now);
  if (!gate.ok) return gate.response;
  lap(ctx, 'identity');
  const report = parseMismatchReport(gate.body);
  if (!report) return reject(ctx, 400, 'bad_request', 'Body must be {scopeId, chains: 1 to 5 of stellar, evm, near, solana, sui, outcome: shown|stopped, path: own|root, source: api|near}');
  try {
    const key = await identityKeyHex(report.scopeId, gate.identity);
    const row = await env.DB.prepare("SELECT u.support_code FROM end_user_identities i JOIN end_users u ON u.user_id = i.user_id WHERE i.scope_id = ?1 AND i.identity_key = ?2 AND i.status = 'active' LIMIT 1")
      .bind(report.scopeId, key)
      .first<{ support_code: string }>();
    if (!row) return reject(ctx, 404, 'unknown_wallet', 'No wallet of yours in this app');
    const day = utcDay(now);
    const detail = { supportId: formatSupportId(row.support_code), day, chains: report.chains, outcome: report.outcome, path: report.path, source: report.source };
    await env.DB.prepare("INSERT INTO security_events (id, detected_at, kind, scope_id, detail_json) VALUES (?1, ?2, 'home_address_mismatch', ?3, ?4) ON CONFLICT (id) DO NOTHING")
      .bind(await eventId('home_address_mismatch', report.scopeId, key, day, report.outcome), now, report.scopeId, JSON.stringify(detail))
      .run();
    lap(ctx, 'd1');
  } catch {
    return reject(ctx, 503, 'home_directory_unavailable', 'Could not reach the records, try again');
  }
  return done(ctx, 200, { reported: true });
}
