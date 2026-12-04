// Batch C3 source checks (docs/batch-c-spec.md tests "Hot DB and gate"): after migration 0006 the gate reads keys from
// app_keys and scopes, so no code reads `apps.publishable_key` outside the migration and its triggers (it stays only
// as the legacy column every new app still fills); and the API's copy of the guarded-change delay bounds equals the
// manifest package's.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { MAX_APP_CHANGE_DELAY_MS, MIN_APP_CHANGE_DELAY_MS, PRODUCTION_APP_CHANGE_DELAY_MS, repoRoot } from '@hana-id/env';
import { PLATFORM_MIN_DELAY_MS } from '@hana-id/console-core';
import { describe, expect, it } from 'vitest';
import * as apiConfig from '../../src/guarded/config.ts';

/** Every .ts source file under `dir`, tests and dependencies excluded. */
function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'test' || name === 'dist' || name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...sources(p));
    else if (/\.(ts|mts|tsx)$/u.test(name) && !/\.test\.ts$/u.test(name)) out.push(p);
  }
  return out;
}

/** A read of the legacy column: qualified, compared, or selected from `apps`. Writes (INSERT INTO apps) are fine. */
const READS = [/\b(?:a|l|apps)\.publishable_key\b/u, /\bpublishable_key\s*(?:=|LIKE\b|IS\b|IN\b)/iu, /SELECT\b[^`'";]*\bpublishable_key\b[^`'";]*\bFROM\s+apps\b/iu];
/**
 * The only expressions allowed to name the column outside an INSERT: the alias of app_keys.key in the gate, and the
 * RPC's two assignments that keep the legacy column on a valid key or a tombstone (changes/keys.ts syncLegacyKey,
 * changes/suspension.ts deleteApp; D225). Both write it; neither reads it.
 */
const ALLOWED = ['k.key AS publishable_key', 'UPDATE apps SET publishable_key = COALESCE(', 'publishable_key = ${legacyKeyTombstone('];

/**
 * Packages still allowed to read the legacy column, each with the batch that must remove it. None: `apps/email-issuer`
 * moved to the gate's model (`app_keys` revoked or in its grace, `deleted_at IS NULL`, `suspended_by = 0`) in email
 * login batch 6 (D206, D225), so it is scanned like every other package.
 */
const ALLOWLIST = new Set<string>();

describe('no code reads apps.publishable_key (it stays only for the legacy column)', () => {
  it('every apps/*/src and scripts', () => {
    const apps = readdirSync(join(repoRoot, 'apps')).filter((d) => !ALLOWLIST.has(`apps/${d}`));
    const roots = [...apps.map((d) => `apps/${d}/src`), 'scripts'].map((d) => join(repoRoot, d));
    const offenders: string[] = [];
    let scanned = 0;
    for (const root of roots) {
      let files: string[];
      try {
        files = sources(root);
      } catch {
        continue; // a package this checkout doesn't have
      }
      for (const file of files) {
        scanned++;
        readFileSync(file, 'utf8')
          .split('\n')
          .forEach((line, i) => {
            // Comments may name the column (to say it isn't read).
            if (/^\s*(\/\/|\/\*|\*)/u.test(line)) return;
            const text = ALLOWED.reduce((t, a) => t.replaceAll(a, ''), line);
            if (READS.some((re) => re.test(text))) offenders.push(`${relative(repoRoot, file)}:${i + 1}: ${line.trim()}`);
          });
      }
    }
    expect(scanned).toBeGreaterThan(50);
    expect(offenders).toEqual([]);
    // The email issuer is scanned too (it reads the API's D1).
    expect(roots.some((r) => r.endsWith(join('apps', 'email-issuer', 'src')))).toBe(true);
  });

  it('the check catches the batch B reads it replaced', () => {
    for (const old of [
      "WHERE a.publishable_key = ?1",
      "AND a.publishable_key LIKE 'pk\\\\_test\\\\_%'",
      "SELECT id, name, scope_id, publishable_key, status, plan FROM apps WHERE id = ${idOrKey}",
      "SELECT id FROM apps WHERE publishable_key = ?",
    ]) {
      expect(READS.some((re) => re.test(old)), old).toBe(true);
    }
    expect(READS.some((re) => re.test('INSERT INTO apps (id, name, scope_id, org_id, publishable_key, status) VALUES'))).toBe(false);
  });
});

/** SQL on the legacy D1 `usage` table (its own name, not `usage.` of the Neon schema nor `identity_usage`). */
const LEGACY_USAGE = [/\b(?:FROM|INTO|UPDATE|JOIN)\s+usage\b(?!\.)/iu];

describe('no code reads or writes the legacy D1 usage table (batch C4: usage goes to the Neon ledger; C4b drops it)', () => {
  it('every apps/*/src and scripts', () => {
    const roots = [...readdirSync(join(repoRoot, 'apps')).map((d) => `apps/${d}/src`), 'scripts'].map((d) => join(repoRoot, d));
    const offenders: string[] = [];
    for (const root of roots) {
      let files: string[];
      try {
        files = sources(root);
      } catch {
        continue;
      }
      for (const file of files) {
        readFileSync(file, 'utf8')
          .split('\n')
          .forEach((line, i) => {
            if (/^\s*(\/\/|\/\*|\*|--)/u.test(line)) return;
            if (LEGACY_USAGE.some((re) => re.test(line))) offenders.push(`${relative(repoRoot, file)}:${i + 1}: ${line.trim()}`);
          });
      }
    }
    expect(offenders).toEqual([]);
  });

  it('the check catches the batch B writes and the waiver read it replaced, and not the Neon schema', () => {
    for (const old of ['INSERT INTO usage (app_id, day, sessions, derives)', 'AND NOT EXISTS (SELECT 1 FROM usage WHERE app_id IN x)', 'UPDATE usage SET unlocks = unlocks + 1']) {
      expect(LEGACY_USAGE.some((re) => re.test(old)), old).toBe(true);
    }
    for (const fine of ['SELECT usage.record_event($1::jsonb)', 'FROM usage.events', 'FROM identity_usage u JOIN apps a']) expect(LEGACY_USAGE.some((re) => re.test(fine)), fine).toBe(false);
  });
});

/** Every `INSERT … INTO apps (columns)` in a source text: its column list (D967). An insert with no list has none. */
function appInserts(text: string): { columns: string[] | null; at: number }[] {
  const out: { columns: string[] | null; at: number }[] = [];
  for (const m of text.matchAll(/INSERT(?:\s+OR\s+\w+)?\s+INTO\s+apps\b\s*(?:\(([^)]*)\))?/giu)) {
    out.push({ columns: m[1] === undefined ? null : m[1].split(',').map((c) => c.trim()), at: text.slice(0, m.index).split('\n').length });
  }
  return out;
}

const namesSessionLimits = (columns: string[] | null): boolean => columns !== null && columns.includes('session_ttl_ms') && columns.includes('idle_ttl_ms');

describe('D967: every writer that inserts an app names its session limits (never the columns’ DEFAULTs of migration 0003)', () => {
  it('every apps/*/src and scripts: each INSERT INTO apps lists session_ttl_ms and idle_ttl_ms, with console-core’s defaults', () => {
    // apps/e2e is the Playwright harness: its seeds are fixtures, as the tests' own inserts are.
    const apps = readdirSync(join(repoRoot, 'apps')).filter((d) => d !== 'e2e');
    const roots = [...apps.map((d) => `apps/${d}/src`), 'scripts'].map((d) => join(repoRoot, d));
    const found: string[] = [];
    const offenders: string[] = [];
    for (const root of roots) {
      let files: string[];
      try {
        files = sources(root);
      } catch {
        continue;
      }
      for (const file of files) {
        const text = readFileSync(file, 'utf8');
        const inserts = appInserts(text);
        if (inserts.length === 0) continue;
        const name = relative(repoRoot, file);
        for (const i of inserts) {
          found.push(`${name}:${i.at}`);
          if (!namesSessionLimits(i.columns)) offenders.push(`${name}:${i.at}: INSERT INTO apps without session_ttl_ms and idle_ttl_ms`);
        }
        // The values are the shared constants, never numbers typed here.
        if (!/\bDEFAULT_SESSION_TTL_MS\b/u.test(text) || !/\bDEFAULT_IDLE_TTL_MS\b/u.test(text)) offenders.push(`${name}: inserts an app without DEFAULT_SESSION_TTL_MS and DEFAULT_IDLE_TTL_MS`);
      }
    }
    expect(offenders).toEqual([]);
    // The writers there are today: AdminRpc.createApp, the platform's createApp, and the CLI's two forms. A new one
    // is held to the same rule by the scan; one that goes away fails here, so this list stays what the docs say.
    expect(found.map((f) => f.replace(/:\d+$/u, '')).sort()).toEqual(['apps/api/src/changes/admin.ts', 'apps/api/src/platform/ops.ts', 'scripts/lib/admin-sql.ts', 'scripts/lib/admin-sql.ts']);
  });

  it('the check catches an insert that leaves a limit to its DEFAULT, in any form', () => {
    for (const bad of [
      'INSERT INTO apps (id, name, scope_id, org_id, publishable_key, status, plan, created_at, origins_version, user_ids) SELECT 1',
      'INSERT INTO apps (id, name, session_ttl_ms) VALUES (1, 2, 3)',
      'INSERT INTO apps (id, name, idle_ttl_ms) VALUES (1, 2, 3)',
      'INSERT OR REPLACE INTO apps (id, name) VALUES (1, 2)',
      'insert into apps\n  (id,\n   name)\n values (1, 2)',
      'INSERT INTO apps VALUES (1, 2)',
      'INSERT INTO apps SELECT * FROM other',
    ]) {
      const inserts = appInserts(bad);
      expect(inserts.length, bad).toBe(1);
      expect(namesSessionLimits(inserts[0]!.columns), bad).toBe(false);
    }
    const good = appInserts('INSERT INTO apps (id, name,\n  session_ttl_ms, idle_ttl_ms, user_ids)\n SELECT 1');
    expect(good.length).toBe(1);
    expect(namesSessionLimits(good[0]!.columns)).toBe(true);
    // Other tables whose names start the same, and reads, are not inserts of an app.
    for (const fine of ['INSERT INTO apps_archive (id) VALUES (1)', 'INSERT INTO app_keys (id, app_id) VALUES (1, 2)', 'SELECT id FROM apps WHERE id = 1', 'UPDATE apps SET name = 1']) expect(appInserts(fine), fine).toEqual([]);
  });

  it('the defaults are the longest an app may choose, 23 h 50 min, and the API, the CLI and the console agree on that bound', async () => {
    const { DEFAULT_IDLE_TTL_MS, DEFAULT_SESSION_TTL_MS } = await import('@hana-id/console-core');
    const api = await import('../../src/vault/settings.ts');
    expect(DEFAULT_SESSION_TTL_MS).toBe(23 * 3_600_000 + 50 * 60_000);
    expect(DEFAULT_SESSION_TTL_MS).toBe(api.SESSION_TTL_MAX_MS);
    expect(DEFAULT_IDLE_TTL_MS).toBe(DEFAULT_SESSION_TTL_MS);
    expect(DEFAULT_IDLE_TTL_MS).toBeGreaterThanOrEqual(api.IDLE_TTL_MIN_MS);
  });
});

describe('guarded/config.ts', () => {
  it('has the manifest package’s appChangeDelayMs bounds', () => {
    expect(apiConfig.MIN_APP_CHANGE_DELAY_MS).toBe(MIN_APP_CHANGE_DELAY_MS);
    expect(apiConfig.MAX_APP_CHANGE_DELAY_MS).toBe(MAX_APP_CHANGE_DELAY_MS);
    expect(apiConfig.PRODUCTION_APP_CHANGE_DELAY_MS).toBe(PRODUCTION_APP_CHANGE_DELAY_MS);
  });

  it('D918: console-core’s platform minimum; four eyes and the 24 h minimum on every mainnet manifest, the 24 h on every env but a local* one on testnet', () => {
    expect(apiConfig.PLATFORM_MIN_DELAY_MS).toBe(PLATFORM_MIN_DELAY_MS);
    const dir = join(repoRoot, 'envs');
    const manifests = readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as { name: string; network: string });
    expect(manifests.length).toBeGreaterThan(0);
    for (const m of manifests) {
      // Fails closed (D918 after PR 149's review): four eyes on every network but testnet.
      expect(apiConfig.fourEyesNetwork(m.network), m.name).toBe(m.network !== 'testnet');
      expect(apiConfig.platformMinDelayMs({ ENV_NAME: m.name, NETWORK: m.network }), m.name).toBe(/^local/u.test(m.name) && m.network === 'testnet' ? 0 : PLATFORM_MIN_DELAY_MS);
    }
    expect(apiConfig.fourEyesNetwork('mainnet')).toBe(true);
    expect(apiConfig.fourEyesNetwork('devnet')).toBe(true);
    expect(apiConfig.fourEyesNetwork(undefined)).toBe(true);
    expect(apiConfig.fourEyesNetwork('testnet')).toBe(false);
  });
});
