// The usage ledger as the API tests see it: the writer's transport (src/usage/record.ts usageTransport) is replaced
// by an in-memory ledger that keeps what the Worker sent, as `usage.record_event`, `usage.record_identity_tokens` and `usage.record_email_counts`
// would receive it. Every test runs with a USAGE_DB binding (vitest.config.ts: a fake Hyperdrive whose connection
// string is never dialled, because nothing reaches pg), so capture runs beside every existing test. No network, no
// Postgres: the functions themselves are tested on PGlite (test-usage/). `realTransport` is pg itself, for the tests
// that point USAGE_DB at a refusing server.
import type { UsageEventV1 } from '@hana-id/console-core';
import { RECORD_EVM_SPONSORED_SQL } from '../src/evm/sponsor-billing.ts';
import { RECORD_EMAIL_SQL } from '../src/usage/email-sync.ts';
import { RECORD_IDENTITY_SQL } from '../src/usage/identity-sync.ts';
import { ENSURE_PARTITIONS_SQL } from '../src/usage/partitions.ts';
import { RECORD_EVENT_SQL, type UsageTransport, usageTransport } from '../src/usage/record.ts';
import { reportTransport } from '../src/usage/reports.ts';
import { ROLLUP_SQL } from '../src/usage/rollup.ts';

export const realTransport: UsageTransport['query'] = usageTransport.query;
/** The reports' real transport (pg), for the tests that point USAGE_DB at a refusing server. */
export const realReportRows = reportTransport.rows;

export interface IdentityRow {
  app_id: string;
  day: string;
  org_id: string;
  scope_id: string;
  tokens: number;
}

export interface EmailRow {
  app_id: string;
  day: string;
  org_id: string;
  scope_id: string;
  email_sessions: number;
  links: number;
}

export const ledger = {
  events: [] as UsageEventV1[],
  identity: [] as IdentityRow[],
  email: [] as EmailRow[],
  /** `months_ahead` of each `usage.ensure_partitions` call. */
  partitionCalls: [] as number[],
  /** The EVM billing records each `usage.record_evm_sponsored` call copied (their keys). */
  evmCopies: [] as string[][],
  /** Every statement the writer ran, in order (one per attempt). */
  calls: [] as { sql: string; at: number }[],
  /** When set, an attempt throws what it returns, unless undefined (e.g. a pg error with a SQLSTATE, a connection error). */
  fail: null as null | ((sql: string, attempt: number) => unknown),
  /** D1132: the roll-up's ledger statements (reportTransport.rows with ROLLUP_SQL), with their parameters. */
  rollupCalls: [] as { sql: string; params: unknown[] }[],
  /** What the roll-up's statement answers (default: no rows, as an empty ledger); may throw. */
  rollupRows: (() => []) as (params: unknown[]) => Record<string, unknown>[],
};

export const fakeRollupRows = async (_binding: Hyperdrive, sql: string, params: unknown[]): Promise<Record<string, unknown>[]> => {
  ledger.rollupCalls.push({ sql, params });
  return ledger.rollupRows(params);
};

export const fakeTransport: UsageTransport['query'] = async (_binding, sql, params) => {
  ledger.calls.push({ sql, at: Date.now() });
  const failure = ledger.fail?.(sql, ledger.calls.length);
  if (failure !== undefined) throw failure;
  const value = sql === ENSURE_PARTITIONS_SQL ? null : (JSON.parse(String(params[0])) as unknown);
  if (sql === RECORD_EVENT_SQL) {
    const e = value as UsageEventV1;
    // As the function: a retry with the same (request_id, at) is ignored.
    if (!ledger.events.some((x) => x.request_id === e.request_id && x.at_ms === e.at_ms)) ledger.events.push(e);
  } else if (sql === RECORD_IDENTITY_SQL) {
    for (const r of value as IdentityRow[]) {
      const i = ledger.identity.findIndex((x) => x.app_id === r.app_id && x.day === r.day);
      if (i < 0) ledger.identity.push(r);
      else ledger.identity[i] = { ...ledger.identity[i]!, tokens: Math.max(ledger.identity[i]!.tokens, r.tokens) };
    }
  } else if (sql === RECORD_EMAIL_SQL) {
    for (const r of value as EmailRow[]) {
      const i = ledger.email.findIndex((x) => x.app_id === r.app_id && x.day === r.day);
      if (i < 0) ledger.email.push(r);
      else ledger.email[i] = { ...ledger.email[i]!, email_sessions: Math.max(ledger.email[i]!.email_sessions, r.email_sessions), links: Math.max(ledger.email[i]!.links, r.links) };
    }
  } else if (sql === ENSURE_PARTITIONS_SQL) {
    ledger.partitionCalls.push(Number(params[0]));
  } else if (sql === RECORD_EVM_SPONSORED_SQL) {
    // As the function: idempotent on (chain, key), so only what was sent is kept here.
    ledger.evmCopies.push((value as { record_key: string }[]).map((r) => r.record_key));
  } else throw new Error(`unexpected ledger statement ${sql}`);
};

export function resetLedger(): void {
  ledger.events = [];
  ledger.identity = [];
  ledger.email = [];
  ledger.partitionCalls = [];
  ledger.evmCopies = [];
  ledger.calls = [];
  ledger.fail = null;
  ledger.rollupCalls = [];
  ledger.rollupRows = () => [];
  usageTransport.query = fakeTransport;
  // The reports' transport: the roll-up's statement answered here, any other as before (pg; rpc-reports.test.ts fakes its own).
  reportTransport.rows = (binding, sql, params) => (sql === ROLLUP_SQL ? fakeRollupRows(binding, sql, params) : realReportRows(binding, sql, params));
}

/** The events recorded for an app (or, with `scope:`, a scope's owner actions), in the order they were sent. */
export function usageOf(appId: string): UsageEventV1[] {
  return ledger.events.filter((e) => e.app_id === appId);
}

export function ownerActionUsage(scopeId: string): UsageEventV1[] {
  return ledger.events.filter((e) => e.endpoint === 'owner_action' && e.scope_id === scopeId);
}

export const eventFor = (requestId: string): UsageEventV1 | undefined => ledger.events.find((e) => e.request_id === requestId);
