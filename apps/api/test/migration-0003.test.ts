import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';

const db = env.MIGRATION_DB;

/** Runs a statement and reports whether SQLite accepted it. */
const accepted = async (sql: string, ...binds: unknown[]): Promise<boolean> =>
  db
    .prepare(sql)
    .bind(...binds)
    .run()
    .then(
      () => true,
      () => false,
    );

beforeAll(async () => {
  // Rows written before 0003 (as a deployed env has them), then 0003 (and later migrations) on top.
  const migrations = env.TEST_MIGRATIONS;
  // Every file to 0056 by name; after it only the name order and 0057 (D1144), 0058 (D1158), D1162's 0059, part B's 0060 M3b's 0061 and one wallet's 0062,
  // in any merge order.
  const names = migrations.map((m) => m.name);
  const through0056 = names.indexOf('0056_evm_sponsor_polls.sql') + 1;
  expect(names.slice(through0056)).toEqual([...names.slice(through0056)].sort());
  expect(names.slice(through0056)).toEqual(expect.arrayContaining(['0057_app_activity_days.sql', '0058_app_usage_pilot.sql', '0059_passkey_removals.sql', '0060_share_session_checked.sql', '0061_solana_sui_mainnet_signatures.sql', '0062_one_wallet.sql']));
  expect(names.slice(0, through0056)).toEqual(['0001_init.sql', '0002_issuer_key_missing.sql', '0003_vault.sql', '0004_issuer_key_observations.sql', '0005_issuer_key_sync.sql', '0006_dashboard_expand.sql', '0008_identity_token.sql', '0009_session_markers.sql', '0010_login_methods.sql', '0011_wallet_directory.sql', '0012_issuer_key_last_token.sql', '0013_mainnet_demo_events.sql', '0014_email_sharing.sql', '0015_link_usage.sql', '0016_home_apps.sql', '0017_vault_consents.sql', '0018_home_usage.sql', '0019_near_wallets.sql', '0020_near_relay_events.sql', '0021_profile_names.sql', '0022_evm_sponsor.sql', '0023_near_relay_billing.sql', '0024_evm_relay_auto_resumed.sql', '0025_partner_labels.sql', '0026_shared_scope_rules.sql', '0027_platform_actor.sql', '0028_platform_keys.sql', '0030_app_user_ids.sql', '0031_end_user_apps_recent.sql', '0032_platform_calls.sql', '0033_platform_ops.sql', '0034_origin_confirmations.sql', '0035_frame_only_origins.sql', '0036_longer_stay_unlocked.sql', '0037_home_address_mismatch.sql', '0038_share_last_use.sql', '0039_passkey_limits.sql', '0040_instant_signin.sql', '0041_instant_signin_alerts.sql', '0042_instant_signin_spike_age.sql', '0043_early_close_switch.sql', '0044_revoked_shares.sql', '0045_late_match_switch.sql', '0046_session_ttl_week.sql', '0047_empty_revoked_shares.sql', '0048_passkey_login_method.sql',
      // D1060's migration, on a line of its own (gitleaks' generic rule reads a name after `…key…sql', ` as a key).
      '0049_removal_burst_alarm.sql',
      '0050_sessions_floor.sql',
      '0051_passkey_late_outcomes.sql',
      '0052_solana_wallets.sql',
      '0053_sui_wallets.sql',
      '0054_app_usage_days.sql',
      '0055_platform_apps_index.sql',
      '0056_evm_sponsor_polls.sql',
  ]);
  await applyD1Migrations(db, migrations.slice(0, 2));
  await db.prepare("INSERT INTO apps (id, name, scope_id, publishable_key) VALUES ('old', 'Old', 's1', 'pk_test_old')").run();
  await db.prepare("INSERT INTO usage (app_id, day, sessions, derives) VALUES ('old', '2026-10-01', 3, 4)").run();
  await applyD1Migrations(db, migrations);
});

describe('migration 0003_vault', () => {
  it('gives existing apps and usage rows the defaults', async () => {
    expect(await db.prepare("SELECT persistence, session_ttl_ms, idle_ttl_ms, raw_sign, raw_sign_pending, raw_sign_effective_at, auto_approve_policy, auto_approve_pending, auto_approve_effective_at, google_web_client_id FROM apps WHERE id = 'old'").first()).toEqual({
      persistence: 'session',
      // 0003's column DEFAULTs were 12 h and 2 h; every migration is applied here, and 0036 (D967) moves each app
      // that isn't deleted to 23 h 50 min for both (migration-0036.test.ts).
      session_ttl_ms: 85_800_000,
      idle_ttl_ms: 85_800_000,
      raw_sign: 'off',
      raw_sign_pending: null,
      raw_sign_effective_at: null,
      auto_approve_policy: null,
      auto_approve_pending: null,
      auto_approve_effective_at: null,
      google_web_client_id: null,
    });
    expect(await db.prepare("SELECT sessions, derives, unlocks FROM usage WHERE app_id = 'old'").first()).toEqual({ sessions: 3, derives: 4, unlocks: 0 });
  });

  const update = (set: string, ...binds: unknown[]): Promise<boolean> => accepted(`UPDATE apps SET ${set} WHERE id = 'old'`, ...binds);

  it('checks persistence and raw_sign values', async () => {
    expect(await update("persistence = 'none'")).toBe(true);
    expect(await update("persistence = 'session'")).toBe(true);
    expect(await update("persistence = 'local'")).toBe(false);
    expect(await update("raw_sign = 'approval'")).toBe(true);
    expect(await update("raw_sign = 'off'")).toBe(true);
    expect(await update("raw_sign = 'app_signed'")).toBe(false);
    expect(await update("raw_sign_pending = 'approval', raw_sign_effective_at = 1")).toBe(true);
    expect(await update("raw_sign_pending = 'off', raw_sign_effective_at = 1")).toBe(false);
    // A pending value always comes with its effective time, and vice versa.
    expect(await update('raw_sign_pending = NULL')).toBe(false);
    expect(await update('raw_sign_effective_at = NULL')).toBe(false);
    expect(await update('raw_sign_pending = NULL, raw_sign_effective_at = NULL')).toBe(true);
  });

  it('checks the TTL ranges at their bounds (the session length up to 7 days less 10 minutes since migration 0046, D1008)', async () => {
    expect(await update('session_ttl_ms = 3600000, idle_ttl_ms = 900000')).toBe(true);
    expect(await update('session_ttl_ms = 3599999')).toBe(false);
    expect(await update('session_ttl_ms = 85800000')).toBe(true);
    expect(await update('session_ttl_ms = 85800001')).toBe(true);
    expect(await update('session_ttl_ms = 604200000')).toBe(true);
    expect(await update('session_ttl_ms = 604200001')).toBe(false);
    expect(await update('idle_ttl_ms = 899999')).toBe(false);
    expect(await update('idle_ttl_ms = 604200000')).toBe(true);
    expect(await update('idle_ttl_ms = 604200001')).toBe(false);
    // idle ≤ session, whichever changes.
    expect(await update('session_ttl_ms = 3600000')).toBe(false);
    expect(await update('idle_ttl_ms = 3600001, session_ttl_ms = 3600000')).toBe(false);
    expect(await update('idle_ttl_ms = 7200000, session_ttl_ms = 43200000')).toBe(true);
    expect(await update('session_ttl_ms = NULL')).toBe(false);
  });

  it('auto-approve columns hold JSON, pending with its effective time', async () => {
    expect(await update('auto_approve_policy = ?1', '{"v":1}')).toBe(true);
    expect(await update('auto_approve_policy = ?1', '{not json')).toBe(false);
    expect(await update('auto_approve_pending = ?1, auto_approve_effective_at = 5', '{"v":1}')).toBe(true);
    expect(await update('auto_approve_pending = ?1', 'nope')).toBe(false);
    expect(await update('auto_approve_effective_at = NULL')).toBe(false);
    expect(await update('auto_approve_policy = NULL, auto_approve_pending = NULL, auto_approve_effective_at = NULL')).toBe(true);
  });

  it('vault_shares: one share per session key, cascades with its app', async () => {
    const insert = (shareId: number, sessionPk: number, appId = 'old'): Promise<boolean> =>
      accepted(
        `INSERT INTO vault_shares (share_id, app_id, session_pk, path_hash, partner_origin, share_enc, kek_id, created_at, idle_until, abs_expires_at)
         VALUES (?1, ?2, ?3, ?4, 'https://a.example', ?5, 1, 1, 2, 3)`,
        new Uint8Array(16).fill(shareId),
        appId,
        new Uint8Array(32).fill(sessionPk),
        new Uint8Array(32),
        new Uint8Array(60),
      );
    expect(await insert(1, 1)).toBe(true);
    expect(await insert(2, 1)).toBe(false);
    expect(await insert(1, 2)).toBe(false);
    expect(await insert(3, 3, 'missing-app')).toBe(false);
    const row = await db.prepare('SELECT counter, revoked_at FROM vault_shares').first();
    expect(row).toEqual({ counter: 0, revoked_at: null });
    await db.prepare("DELETE FROM apps WHERE id = 'old'").run();
    expect((await db.prepare('SELECT COUNT(*) AS n FROM vault_shares').first<{ n: number }>())!.n).toBe(0);
  });
});
