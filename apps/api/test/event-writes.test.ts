// Security event writers ignore a repeat of the event's id only (`ON CONFLICT (id) DO NOTHING`, as PR 201 made the
// address mismatch report's): `INSERT OR IGNORE` also skipped a row the table refuses (a CHECK, a NOT NULL) without an
// error, so a writer ahead of its migration, or with a bad value, recorded nothing and said nothing. The same for the
// issuer key sync's two tables. Each writer below runs against a database whose tables refuse every row (as one whose
// kind CHECK doesn't list the kind yet), and must log the failure and carry on exactly as its caller did before: a
// best-effort alert never fails the request or the job that raised it; a write the event is part of fails as a whole.
import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { detectDrift } from '../src/changes/drift.ts';
import { breakerEvent } from '../src/changes/guard.ts';
import { prepare } from '../src/changes/sql.ts';
import { volumeEvent } from '../src/directory/link.ts';
import { noteEvent } from '../src/evm/sponsor-settle.ts';
import { type CapRefusal, ownerCapEvent } from '../src/handlers.ts';
import { noteBudgetHigh as homeBudgetHigh } from '../src/home/login.ts';
import { dueForRemoval, reconcileProposals } from '../src/issuer-keys.ts';
import { detectLabelDrift } from '../src/labels/drift.ts';
import { labelEvent } from '../src/labels/store.ts';
import { FINALIZE_GIVE_UP_MS, checkNearBillingLate } from '../src/near/relay-billing.ts';
import { checkNearRelayFunds } from '../src/near/relay-funds.ts';
import { noteBudgetHigh as nearBudgetHigh } from '../src/near/relay.ts';
import { checkOwnerPoolAllowance } from '../src/owner-pool.ts';
import { platformSecurityEvent } from '../src/platform/events.ts';
import { noteNeonWake } from '../src/usage/neon-compute.ts';
import { NearMock } from './near-mock.ts';

const db = env.EVENTS_DB;
/** The API's env on the refusing database. */
const refusing = { ...env, DB: db };
const DAY = 86_400_000;
const NOW = Date.UTC(2031, 4, 2, 10);

beforeAll(async () => {
  await applyD1Migrations(db, env.TEST_MIGRATIONS);
  // Each table as it is, plus a CHECK no row meets. No trigger or view names these tables (0037's note).
  await db.batch([
    db.prepare(
      "CREATE TABLE refusing_events (id TEXT PRIMARY KEY, detected_at INTEGER NOT NULL, kind TEXT NOT NULL CHECK (kind = 'none'), org_id TEXT, app_id TEXT, scope_id TEXT, detail_json TEXT NOT NULL CHECK (json_valid(detail_json)), notified_at INTEGER)",
    ),
    db.prepare('DROP TABLE security_events'),
    db.prepare('ALTER TABLE refusing_events RENAME TO security_events'),
    db.prepare("CREATE TABLE refusing_missing (provider TEXT NOT NULL, kid TEXT NOT NULL CHECK (kid = ''), first_missing_at INTEGER NOT NULL, PRIMARY KEY (provider, kid))"),
    db.prepare('DROP TABLE issuer_key_missing'),
    db.prepare('ALTER TABLE refusing_missing RENAME TO issuer_key_missing'),
    db.prepare(
      "CREATE TABLE refusing_proposals (provider TEXT NOT NULL, kid TEXT NOT NULL, op TEXT NOT NULL CHECK (op = 'none'), change_id INTEGER, proposed_at INTEGER NOT NULL, cancelled_seen_at INTEGER, PRIMARY KEY (provider, kid, op))",
    ),
    db.prepare('DROP TABLE issuer_key_proposals'),
    db.prepare('ALTER TABLE refusing_proposals RENAME TO issuer_key_proposals'),
  ]);
});

afterEach(() => vi.restoreAllMocks());

/** The structured log lines written while `fn` runs. */
async function logged(fn: () => Promise<unknown>): Promise<{ result: unknown; lines: Record<string, unknown>[] }> {
  const lines: Record<string, unknown>[] = [];
  const keep = (l: unknown) => {
    try {
      lines.push(JSON.parse(String(l)) as Record<string, unknown>);
    } catch {
      // not a structured line
    }
  };
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(keep);
  const result = await fn();
  vi.restoreAllMocks();
  return { result, lines };
}

const count = async (d: D1Database, table: string) => (await d.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n;

describe('the statement: a repeat of the id is ignored, a refused row is an error', () => {
  it('INSERT OR IGNORE swallowed a CHECK and a NOT NULL failure; ON CONFLICT (id) DO NOTHING raises both and still ignores a repeat', async () => {
    const values = "VALUES ('se_a', 1, 'drift', '{}')";
    // The old form: a row the table refuses is skipped, no error, nothing written.
    expect((await db.prepare(`INSERT OR IGNORE INTO security_events (id, detected_at, kind, detail_json) ${values}`).run()).meta.changes).toBe(0);
    await expect(db.prepare(`INSERT INTO security_events (id, detected_at, kind, detail_json) ${values} ON CONFLICT (id) DO NOTHING`).run()).rejects.toThrow(/CHECK constraint failed/u);
    await expect(db.prepare("INSERT INTO security_events (id, detected_at, kind, detail_json) VALUES ('se_b', NULL, 'none', '{}') ON CONFLICT (id) DO NOTHING").run()).rejects.toThrow(/NOT NULL constraint failed/u);
    // The INSERT … SELECT … WHERE form (the label events') behaves the same.
    await expect(db.prepare("INSERT INTO security_events (id, detected_at, kind, detail_json) SELECT 'se_c', 1, 'drift', '{}' WHERE 1 ON CONFLICT (id) DO NOTHING").run()).rejects.toThrow(/CHECK constraint failed/u);
    expect(await count(db, 'security_events')).toBe(0);
    // A row the table takes, twice: written once, the repeat a no-op without an error.
    const ok = db.prepare("INSERT INTO security_events (id, detected_at, kind, detail_json) VALUES ('se_d', 1, 'none', '{}') ON CONFLICT (id) DO NOTHING");
    expect((await ok.run()).meta.changes).toBe(1);
    expect((await ok.run()).meta.changes).toBe(0);
    await db.prepare("DELETE FROM security_events WHERE id = 'se_d'").run();
  });
});

describe('best-effort alerts: the failure is logged, the caller carries on', () => {
  it('breaker (console RPC): logged breaker_event_failed, never thrown', async () => {
    const { result, lines } = await logged(() => breakerEvent(db, 'org_a', NOW));
    expect(result).toBeUndefined();
    expect(lines).toContainEqual(expect.objectContaining({ event: 'console_rpc', code: 'breaker_event_failed' }));
    // On the real table a repeat of the hour is quiet.
    const before = await count(env.DB, 'security_events');
    const twice = await logged(async () => {
      await breakerEvent(env.DB, 'org_events_test', NOW);
      await breakerEvent(env.DB, 'org_events_test', NOW + 1);
    });
    expect(twice.lines.filter((l) => l.code === 'breaker_event_failed')).toEqual([]);
    expect(await count(env.DB, 'security_events')).toBe(before + 1);
  });

  it('link_lookup_volume: logged volume_event_failed and false (the window is not marked, the next look-up tries again)', async () => {
    const { result, lines } = await logged(() => volumeEvent(db, { limit: 'org_day', orgId: 'org_a', memberId: null, windowMs: DAY, threshold: 10 }, NOW));
    expect(result).toBe(false);
    expect(lines).toContainEqual(expect.objectContaining({ event: 'console_rpc', method: 'linkUser', code: 'volume_event_failed' }));
  });

  it('owner_cap: logged owner_cap_event_failed; not remembered as written, so the next refusal tries again', async () => {
    const refusal: CapRefusal = { window: { subject: 'owner:events-test', label: 'owner', limits: [{ name: 'minute', windowMs: 60_000, max: 1 }] }, limit: 'minute', retryAfterS: 1, at: NOW };
    const c = { method: 'propose_change', scopeId: 's_events_test' };
    const { lines } = await logged(async () => {
      await ownerCapEvent(refusing, refusal, c);
      await ownerCapEvent(refusing, refusal, c);
    });
    expect(lines.filter((l) => l.event === 'owner_cap_event_failed')).toHaveLength(2);
  });

  it('EVM sponsorship events: logged evm_sponsor_alert_failed with the kind', async () => {
    const { result, lines } = await logged(() => noteEvent(refusing, { requestId: 'req_events', endpoint: '/v1/evm/sponsor' }, 'evm_relay_budget_high', ['1', 'day'], { chainId: 1 }, NOW));
    expect(result).toBeUndefined();
    expect(lines).toContainEqual(expect.objectContaining({ event: 'evm_sponsor_alert_failed', code: 'evm_relay_budget_high', requestId: 'req_events' }));
  });

  it('home_budget_high (Passport Home sign-in): logged home_budget_alert_failed, the sign-in goes on', async () => {
    const { result, lines } = await logged(() => homeBudgetHigh(refusing, '2031-05-02', 90, 100, 'req_home'));
    expect(result).toBeUndefined();
    expect(lines).toContainEqual(expect.objectContaining({ event: 'home_budget_alert_failed', requestId: 'req_home' }));
  });

  it('near_relay_budget_high (the NEAR relay): logged near_relay_alert_failed, the relay goes on', async () => {
    const ctx = { requestId: 'req_near', endpoint: '/v1/near/relay' } as unknown as Parameters<typeof nearBudgetHigh>[1];
    const { result, lines } = await logged(() => nearBudgetHigh(refusing, ctx, 9n, 10n, NOW));
    expect(result).toBeUndefined();
    expect(lines).toContainEqual(expect.objectContaining({ event: 'near_relay_alert_failed', code: 'near_relay_budget_high', requestId: 'req_near' }));
  });

  it('platform API events: logged <kind>_event_failed', async () => {
    const { result, lines } = await logged(() => platformSecurityEvent(refusing, 'platform_quota', ['org_a', 'minute', '0'], 'org_a', { limit: 'minute' }, NOW));
    expect(result).toBeUndefined();
    expect(lines).toContainEqual(expect.objectContaining({ event: 'platform', code: 'platform_quota_event_failed' }));
  });

  it('near_billing_late (cron): logged near_billing_alert_failed, the counts still returned', async () => {
    // A record not final past the give-up time: one late count.
    await db
      .prepare(
        "INSERT INTO near_relay_billing (network, tx_hash, org_id, app_id, environment, kind, relay_code, outcome, attached_yocto, receiver, methods_json, created_at, next_try_at) VALUES ('testnet', ?1, 'org_a', 'app_a', 'sandbox-test', 'delegate', 'ok', 'pending', '0', 'guestbook.test.near', '[]', ?2, ?2)",
      )
      .bind('1'.repeat(44), NOW - FINALIZE_GIVE_UP_MS - 1)
      .run();
    const { result, lines } = await logged(() => checkNearBillingLate(refusing, NOW));
    expect(result).toMatchObject({ notFinal: 1 });
    expect(lines).toContainEqual(expect.objectContaining({ event: 'near_billing_alert_failed', code: 'near_billing_late' }));
  });

  it('near_relay_balance_low (cron): logged event_write_failed, 0 written', async () => {
    const n = new NearMock();
    n.install();
    n.missingAccounts.add('near-relay.test.near');
    const { result, lines } = await logged(() => checkNearRelayFunds(refusing, NOW));
    expect(result).toBe(0);
    expect(lines).toContainEqual(expect.objectContaining({ event: 'near_relay_funds_check', outcome: 'error', code: 'event_write_failed' }));
  });

  it('owner_allowance_low (cron): logged event_write_failed per key, 0 written', async () => {
    const n = new NearMock();
    n.install();
    // No owner-pool key on the account: every key is reported missing.
    n.accessKeyList = [];
    const { result, lines } = await logged(() => checkOwnerPoolAllowance(refusing, NOW));
    expect(result).toBe(0);
    expect(lines.filter((l) => l.event === 'owner_allowance_check' && l.code === 'event_write_failed').length).toBeGreaterThan(0);
  });

  it('neon_compute_high: logged neon_wake_failed; the month’s alert level is not moved on, so the next wake-up tries again', async () => {
    // Within 48 h of the 1st on a plan of one compute-hour at 4 CU: both thresholds at once.
    const t = Date.UTC(2031, 5, 2, 0);
    const plan = { ...refusing, NEON_PLAN: '{"computeHoursPerMonth":1,"computeUnits":4}' };
    const { lines } = await logged(() => noteNeonWake(plan, t, t, t));
    expect(lines).toContainEqual(expect.objectContaining({ event: 'neon_wake_failed' }));
    expect(await db.prepare("SELECT alerted FROM neon_compute WHERE month = '2031-06'").first()).toEqual({ alerted: 0 });
  });
});

describe('the issuer key sync’s own records', () => {
  it('a missing kid the table refuses: logged missing_kids_unavailable, nothing removed', async () => {
    const { result, lines } = await logged(() => dueForRemoval(db, 'google', ['kid_events'], NOW));
    expect(result).toEqual([]);
    expect(lines).toContainEqual(expect.objectContaining({ event: 'jwks_sync_failed', code: 'missing_kids_unavailable' }));
  });

  it('an adopted proposal the table refuses: logged proposals_unavailable, nothing held', async () => {
    const change = { id: 7, provider: 'google', kid: 'kid_events', op: 'Add' as const, n: 'n', e: 'AQAB', by: 'updater.test.near', proposed_at_ms: NOW - 1, executable_at_ms: NOW + DAY };
    const { result, lines } = await logged(() => reconcileProposals(db, 'google', 'updater.test.near', new Set(), [change], NOW));
    expect(result).toEqual({ held: new Set(), cancelled: [] });
    expect(lines).toContainEqual(expect.objectContaining({ event: 'jwks_sync_failed', code: 'proposals_unavailable' }));
  });
});

describe('writes the event is part of: the failure fails the write, as the ledger row would', () => {
  it('drift (hourly): a finding the table refuses fails the run (the cron logs drift_detection error), never a silent 0', async () => {
    // A scope the ledger marked as shared whose row says otherwise (no row at all here): one finding.
    await db
      .prepare(
        "INSERT INTO app_changes (at, org_id, app_id, scope_id, kind, detail_json, actor_kind, actor_id, request_id) VALUES (?1, 'org_a', NULL, 's_events_drift', 'scope.app_user_ids', '{}', 'hana', 'x', 'req_events_drift')",
      )
      .bind(NOW)
      .run();
    await expect(detectDrift(refusing, NOW)).rejects.toThrow(/CHECK constraint failed/u);
  });

  it('label drift (hourly): the same', async () => {
    await db.prepare("INSERT INTO label_controls (target, labels_off, review_required, updated_at, updated_by) VALUES ('*', 1, 0, ?1, 'staff')").bind(NOW).run();
    await expect(detectLabelDrift(refusing, NOW)).rejects.toThrow(/CHECK constraint failed/u);
  });

  it('a label version’s event (proposed, blocked, live): refused, it fails the batch; on the real table a replay of the write is a no-op', async () => {
    const w = { now: NOW, requestId: 'req_events_label', actor: { kind: 'hana', id: 'x' } } as unknown as Parameters<typeof labelEvent>[0];
    const c = { id: 'lc_events', labelId: 'pl_events', orgId: 'org_a', scopeId: 's_events' };
    for (const target of [db, env.DB]) {
      await target
        .prepare("INSERT INTO app_changes (at, org_id, app_id, scope_id, kind, detail_json, actor_kind, actor_id, request_id) VALUES (?1, 'org_a', NULL, 's_events', 'labels.proposed', '{}', 'hana', 'x', ?2)")
        .bind(NOW, w.requestId)
        .run();
    }
    const stmt = await labelEvent(w, 'label_proposed', c, {});
    await expect(db.batch([prepare(db, stmt)])).rejects.toThrow(/CHECK constraint failed/u);
    expect(await count(db, 'security_events')).toBe(0);
    const [first] = await env.DB.batch([prepare(env.DB, stmt)]);
    const [again] = await env.DB.batch([prepare(env.DB, stmt)]);
    expect([first!.meta.changes, again!.meta.changes]).toEqual([1, 0]);
    // Only once the write committed (its ledger row): another request id writes nothing.
    const other = await labelEvent({ ...w, requestId: 'req_events_none' }, 'label_proposed', { ...c, id: 'lc_events_2' }, {});
    expect((await env.DB.batch([prepare(env.DB, other)]))[0]!.meta.changes).toBe(0);
  });
});
