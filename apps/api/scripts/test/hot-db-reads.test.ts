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

/**
 * Every statement that inserts a row into `apps` in a source text (D967): `INSERT [OR …] INTO` or `REPLACE INTO`, the
 * table bare, quoted (`"apps"`, `[apps]`, backticks) or schema-qualified (`main.apps`). Its column list (none when the
 * insert has no list) and the statement's text: up to the next insert of any table or the end of the source statement
 * (a line ending in `;`), which takes in the values a template interpolates and the ones bound right after it.
 */
const INSERT_INTO = String.raw`(?:\bINSERT(?:\s+OR\s+\w+)?|\bREPLACE)\s+INTO\s+`;
const APPS_TABLE = String.raw`(?:main\s*\.\s*)?(?:"apps"|\[apps\]|\x60apps\x60|'apps'|apps\b)`;
function appInserts(text: string): { columns: string[] | null; statement: string; at: number }[] {
  const out: { columns: string[] | null; statement: string; at: number }[] = [];
  for (const m of text.matchAll(new RegExp(`${INSERT_INTO}${APPS_TABLE}\\s*(?:\\(([^)]*)\\))?`, 'giu'))) {
    const rest = text.slice(m.index + m[0].length);
    const ends = [rest.search(new RegExp(INSERT_INTO, 'iu')), rest.search(/;[ \t]*(?:\r?\n|$)/u)].filter((n) => n >= 0);
    const statement = m[0] + rest.slice(0, ends.length ? Math.min(...ends) : rest.length);
    out.push({ columns: m[1] === undefined ? null : m[1].split(',').map((c) => c.trim().replace(/^["[\x60]|["\]\x60]$/gu, '')), statement, at: text.slice(0, m.index).split('\n').length });
  }
  return out;
}

const namesSessionLimits = (columns: string[] | null): boolean => columns !== null && columns.includes('session_ttl_ms') && columns.includes('idle_ttl_ms');

/**
 * What is wrong with one insert of an app, or nothing: it must list both columns, and give them console-core's
 * constants in the same statement, never a number typed there (the old 12 h and 2 h in any spelling) nor SQL's DEFAULT.
 */
function insertProblems(i: { columns: string[] | null; statement: string }): string[] {
  const out: string[] = [];
  if (!namesSessionLimits(i.columns)) out.push('no session_ttl_ms and idle_ttl_ms in its column list');
  if (!/\bDEFAULT_SESSION_TTL_MS\b/u.test(i.statement) || !/\bDEFAULT_IDLE_TTL_MS\b/u.test(i.statement)) out.push('no DEFAULT_SESSION_TTL_MS and DEFAULT_IDLE_TTL_MS in the statement');
  if (/\b(?:43_?200_?000|7_?200_?000)\b/u.test(i.statement)) out.push('the old limits as numbers');
  if (/\bdefault\b/iu.test(i.statement)) out.push('SQL DEFAULT');
  return out;
}

/** As `sources`, with plain JavaScript too (a script may write SQL). */
function scanned(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'test' || name === 'tests' || name === 'dist' || name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...scanned(p));
    else if (/\.(?:ts|mts|cts|tsx|js|mjs|cjs)$/u.test(name) && !/\.test\.[cm]?[jt]sx?$/u.test(name)) out.push(p);
  }
  return out;
}

describe('D967: every writer that inserts an app names its session limits (never the columns’ DEFAULTs of migration 0003)', () => {
  it('every apps/*/src, apps/*/scripts, packages/* and scripts: each insert into apps lists session_ttl_ms and idle_ttl_ms and gives them console-core’s defaults in the same statement', () => {
    const dirs = (parent: string, ...subs: string[]) => readdirSync(join(repoRoot, parent)).flatMap((d) => (subs.length ? subs.map((sub) => join(repoRoot, parent, d, sub)) : [join(repoRoot, parent, d)]));
    const roots = [...dirs('apps', 'src', 'scripts'), ...dirs('packages'), join(repoRoot, 'scripts')];
    const found: string[] = [];
    const offenders: string[] = [];
    let files = 0;
    for (const root of roots) {
      let list: string[];
      try {
        list = scanned(root);
      } catch {
        continue;
      }
      files += list.length;
      for (const file of list) {
        const name = relative(repoRoot, file);
        for (const i of appInserts(readFileSync(file, 'utf8'))) {
          found.push(name);
          for (const problem of insertProblems(i)) offenders.push(`${name}:${i.at}: ${problem}`);
        }
      }
    }
    // The scan saw the trees it names (a moved folder must not turn it into a check of nothing).
    expect(files).toBeGreaterThan(500);
    expect(offenders).toEqual([]);
    // The writers there are today: AdminRpc.createApp, the platform's createApp, the CLI's two forms, and the
    // Playwright stack's two seeds (which take the same constants, so the suite runs on a new app's limits). A new one
    // is held to the same rule by the scan; one that goes away fails here, so this list stays what the docs say.
    expect(found.sort()).toEqual([
      'apps/api/src/changes/admin.ts',
      'apps/api/src/platform/ops.ts',
      'apps/e2e/src/server/admin-lane-worker.ts',
      'apps/e2e/src/server/api.ts',
      'scripts/lib/admin-sql.ts',
      'scripts/lib/admin-sql.ts',
    ]);
  });

  it('the check catches an insert that leaves a limit to its DEFAULT, in any form', () => {
    const COLS = 'id, name, session_ttl_ms, idle_ttl_ms';
    const OK = '${DEFAULT_SESSION_TTL_MS}, ${DEFAULT_IDLE_TTL_MS}';
    for (const bad of [
      'INSERT INTO apps (id, name, scope_id, org_id, publishable_key, status, plan, created_at, origins_version, user_ids) SELECT 1',
      `INSERT INTO apps (id, name, session_ttl_ms) VALUES (1, 2, \${DEFAULT_SESSION_TTL_MS})`,
      `INSERT INTO apps (id, name, idle_ttl_ms) VALUES (1, 2, \${DEFAULT_IDLE_TTL_MS})`,
      'INSERT OR REPLACE INTO apps (id, name) VALUES (1, 2)',
      'insert into apps\n  (id,\n   name)\n values (1, 2)',
      'INSERT INTO apps VALUES (1, 2)',
      'INSERT INTO apps SELECT * FROM other',
      // The table quoted or schema-qualified, and REPLACE.
      'INSERT INTO "apps" (id, name) VALUES (1, 2)',
      'INSERT INTO main.apps (id, name) VALUES (1, 2)',
      'INSERT INTO main."apps" (id, name) VALUES (1, 2)',
      'INSERT INTO [apps] (id, name) VALUES (1, 2)',
      'REPLACE INTO apps (id, name) VALUES (1, 2)',
      // Both columns named, but not with the constants in that statement: numbers, SQL's DEFAULT, or only one of them.
      `INSERT INTO apps (${COLS}) VALUES (1, 2, 43200000, 7200000)`,
      `INSERT INTO apps (${COLS}) VALUES (1, 2, 43_200_000, 7_200_000)`,
      `INSERT INTO apps (${COLS}) VALUES (1, 2, DEFAULT, DEFAULT)`,
      `INSERT INTO apps (${COLS}) VALUES (1, 2, \${DEFAULT_SESSION_TTL_MS}, 7200000)`,
      `INSERT INTO apps (${COLS}) VALUES (1, 2, \${DEFAULT_SESSION_TTL_MS}, default)`,
      `INSERT INTO apps (${COLS}) VALUES (1, 2, ?, ?)`,
      // The constants in another statement of the same file don't count.
      `INSERT INTO apps (${COLS}) VALUES (1, 2, 3, 4);\nconst other = [${OK}];`,
      `INSERT INTO apps (${COLS}) VALUES (1, 2, 3, 4)\`, q\`INSERT INTO app_keys (id) VALUES (${OK})`,
    ]) {
      const inserts = appInserts(bad);
      expect(inserts.length, bad).toBe(1);
      expect(insertProblems(inserts[0]!), bad).not.toEqual([]);
    }
    for (const good of [
      `INSERT INTO apps (id, name,\n  session_ttl_ms, idle_ttl_ms, user_ids)\n SELECT 1, 2, ${OK}, 'app'`,
      `REPLACE INTO main."apps" ("id", "session_ttl_ms", "idle_ttl_ms") VALUES (1, ${OK})`,
      // Bound right after the SQL, before the source statement ends.
      `db.prepare('INSERT INTO apps (${COLS}) VALUES (?, ?, ?, ?)')\n  .run(id, name, s.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS, s.idleTtlMs ?? DEFAULT_IDLE_TTL_MS);\nconst limit = 7200000;`,
    ]) {
      const inserts = appInserts(good);
      expect(inserts.length, good).toBe(1);
      expect(insertProblems(inserts[0]!), good).toEqual([]);
    }
    // Other tables whose names start the same, and reads, are not inserts of an app.
    for (const fine of ['INSERT INTO apps_archive (id) VALUES (1)', 'INSERT INTO app_keys (id, app_id) VALUES (1, 2)', 'INSERT INTO main.app_origins (id) VALUES (1)', 'SELECT id FROM apps WHERE id = 1', 'UPDATE apps SET name = 1'])
      expect(appInserts(fine), fine).toEqual([]);
  });

  it('the defaults are 23 h 50 min for both (that they are the API’s upper bound: apps/api/test/vault.test.ts, "D967")', async () => {
    const { DEFAULT_IDLE_TTL_MS, DEFAULT_SESSION_TTL_MS } = await import('@hana-id/console-core');
    expect(DEFAULT_SESSION_TTL_MS).toBe(23 * 3_600_000 + 50 * 60_000);
    expect(DEFAULT_IDLE_TTL_MS).toBe(DEFAULT_SESSION_TTL_MS);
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
